import type { Context, Kind, LogLine, Screenshot } from "./store.ts";
import { normalizeEmail } from "./crypto.ts";

export class InvalidInput extends Error {}

const text = (value: unknown, max: number) =>
  typeof value === "string" ? value.replace(/\u0000/g, "").replace(/\r\n?/g, "\n").trim().slice(0, max) : "";

const MAX_SCREENSHOT = 2_500_000;

/** Trusts the bytes, not the declared type. */
function imageType(data: Buffer): string | null {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

function parseScreenshot(value: unknown): Screenshot | null {
  if (value == null || value === "") return null;
  const match = typeof value === "string" ? /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(value) : null;
  if (!match) throw new InvalidInput("The screenshot must be a PNG, JPEG or WebP image.");
  const data = Buffer.from(match[1]!, "base64");
  if (data.length > MAX_SCREENSHOT) throw new InvalidInput("The screenshot is too large. The limit is 2.5 MB.");
  const mime = imageType(data);
  if (!mime) throw new InvalidInput("The screenshot must be a PNG, JPEG or WebP image.");
  return { mime, data };
}

function parseContext(value: unknown): Context {
  if (!value || typeof value !== "object") return {};
  const raw = value as Record<string, unknown>;
  const context: Context = {};
  const page = text(raw.page, 2000);
  if (/^https?:\/\//i.test(page)) context.page = page;
  for (const [key, max] of [["browser", 400], ["screen", 60], ["language", 40], ["version", 120]] as const) {
    const part = text(raw[key], max);
    if (part) context[key] = part;
  }
  if (Array.isArray(raw.logs)) {
    context.logs = raw.logs.slice(-20).flatMap((entry): LogLine[] => {
      if (!entry || typeof entry !== "object") return [];
      const line = entry as Record<string, unknown>;
      const message = text(line.message, 2000);
      return message ? [{ level: text(line.level, 20) || "error", message, at: text(line.at, 40) }] : [];
    });
  }
  return context;
}

/** The first line becomes the title when the person only wrote one block of text. */
export function splitTitle(title: string, body: string): { title: string; body: string } {
  if (title) return { title, body };
  const firstLine = body.split("\n")[0]!.trim();
  if (firstLine.length <= 100) return { title: firstLine, body: body.slice(body.indexOf("\n") === -1 ? body.length : body.indexOf("\n")).trim() };
  const cut = firstLine.slice(0, 90);
  return { title: `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 60))}…`, body };
}

export const cleanLabels = (values: string[]) =>
  [...new Set(values.map((value) => value.trim().toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 12);

export type Submission = {
  kind: Kind;
  title: string;
  body: string;
  email: string | null;
  publicName: string | null;
  context: Context;
  screenshot: Screenshot | null;
};

export function parseSubmission(input: unknown): Submission {
  if (!input || typeof input !== "object") throw new InvalidInput("Send a JSON object.");
  const raw = input as Record<string, unknown>;
  if (raw.kind !== "bug" && raw.kind !== "idea") throw new InvalidInput('"kind" must be "bug" or "idea".');
  const { title, body } = splitTitle(text(raw.title, 140), text(raw.body, 5000));
  if (title.length < 3) throw new InvalidInput("Write a few words about what happened or what you would like.");

  const rawEmail = text(raw.email, 254);
  const email = rawEmail ? normalizeEmail(rawEmail) : null;
  if (rawEmail && !email) throw new InvalidInput("That email address doesn't look right.");

  return {
    kind: raw.kind,
    title,
    body,
    email,
    publicName: raw.kind === "idea" ? text(raw.name, 60) || null : null,
    // Ideas are public, so nothing private is collected with them.
    context: raw.kind === "idea" ? {} : parseContext(raw.context),
    screenshot: raw.kind === "idea" ? null : parseScreenshot(raw.screenshot),
  };
}
