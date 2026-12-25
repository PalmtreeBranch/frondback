import { KINDS, type Context, type Kind, type LogLine, type Screenshot } from "./store.ts";
import { normalizeEmail } from "./crypto.ts";
import { cleanUrl, redact } from "./widget/redact.ts";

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

/** Where the form was opened. The product sets it, so it is kept for ideas too. */
const parseSource = (value: unknown): Context => {
  const source = text((value as { source?: unknown } | null)?.source, 80);
  return source ? { source } : {};
};

function parseContext(value: unknown): Context {
  if (!value || typeof value !== "object") return {};
  const raw = value as Record<string, unknown>;
  const context: Context = parseSource(raw);
  const page = text(raw.page, 2000);
  if (/^https?:\/\//i.test(page)) context.page = cleanUrl(page).slice(0, 2000);
  for (const [key, max] of [["browser", 400], ["screen", 60], ["language", 40], ["version", 120], ["question", 200]] as const) {
    const part = text(raw[key], max);
    if (part) context[key] = part;
  }
  if (raw.details && typeof raw.details === "object") {
    const details = Object.entries(raw.details).slice(0, 20).flatMap(([name, detail]) => {
      const key = text(name, 60);
      const value = text(["string", "number", "boolean"].includes(typeof detail) ? redact(String(detail)) : "", 500);
      return key && value ? [[key, value] as const] : [];
    });
    if (details.length) context.details = Object.fromEntries(details);
  }
  if (Array.isArray(raw.logs)) {
    context.logs = raw.logs.slice(-20).flatMap((entry): LogLine[] => {
      if (!entry || typeof entry !== "object") return [];
      const line = entry as Record<string, unknown>;
      const message = redact(text(line.message, 2000)).slice(0, 2000);
      return message ? [{ level: text(line.level, 20) || "error", message, at: text(line.at, 40) }] : [];
    });
  }
  return context;
}

/** The first line becomes the title when the person only wrote one block of text. */
export function splitTitle(title: string, body: string): { title: string; body: string } {
  if (title) return { title, body };
  const lines = body.split("\n");
  let firstLine = "";
  let index = 0;
  while (index < lines.length && firstLine.length < 3) {
    const next = lines[index++]!.trim();
    if (next) firstLine = firstLine ? `${firstLine} ${next}` : next;
  }
  const rest = lines.slice(index).join("\n").trim();
  if (firstLine.length <= 100) return { title: firstLine, body: rest };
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
  const kind = KINDS.find((each) => each === raw.kind);
  if (!kind) throw new InvalidInput('"kind" must be "bug", "idea" or "comment".');
  const { title, body } = splitTitle(text(raw.title, 140), text(raw.body, 5000));
  if (title.length < 3) throw new InvalidInput("Write a few words first.");

  const rawEmail = text(raw.email, 254);
  const email = rawEmail ? normalizeEmail(rawEmail) : null;
  if (rawEmail && !email) throw new InvalidInput("That email address doesn't look right.");

  return {
    kind,
    title,
    body,
    email,
    publicName: kind === "idea" ? text(raw.name, 60) || null : null,
    // Ideas are public, so nothing private is collected with them.
    context: kind === "idea" ? parseSource(raw.context) : parseContext(raw.context),
    screenshot: kind === "idea" ? null : parseScreenshot(raw.screenshot),
  };
}
