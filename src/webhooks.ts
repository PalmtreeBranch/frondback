import { createHmac } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import type { Config } from "./config.ts";
import { deriveKey } from "./crypto.ts";
import type { Item, Proposal, Status } from "./store.ts";
import { InvalidInput } from "./submission.ts";

export type WebhookEvent = "item.created" | "item.status_changed" | "item.proposal_created";
export type ResolvedAddress = { address: string; family: 4 | 6 };
export type WebhookLookup = (hostname: string) => Promise<ResolvedAddress[]>;

const NATIVE_FETCH = globalThis.fetch;

let customLookup: WebhookLookup | null = null;

/** Overrides DNS resolution for webhook SSRF checks in tests; pass null to restore system DNS. */
export function setWebhookLookup(fn: WebhookLookup | null) {
  customLookup = fn;
}

async function resolveHostname(hostname: string): Promise<ResolvedAddress[]> {
  if (customLookup) return customLookup(hostname);
  const rows = await dnsLookup(hostname, { all: true, verbatim: true });
  return rows
    .filter((row): row is { address: string; family: 4 | 6 } => row.family === 4 || row.family === 6)
    .map((row) => ({ address: row.address, family: row.family }));
}

function isPrivateIpv4Octets(a: number, b: number, c: number): boolean {
  return (
    a === 0 || // 0.0.0.0/8
    a === 10 || // 10.0.0.0/8
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 (CGNAT)
    a === 127 || // 127.0.0.0/8 (loopback)
    (a === 169 && b === 254) || // 169.254.0.0/16 (link-local & cloud metadata)
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12
    (a === 192 && b === 0 && c === 0) || // 192.0.0.0/24
    (a === 192 && b === 168) || // 192.168.0.0/16
    (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15
    a >= 224 // multicast & reserved/broadcast
  );
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  if (isIP(ip) !== 4) return null;
  const parts = ip.split(".").map(Number);
  return parts.length === 4 ? (parts as [number, number, number, number]) : null;
}

function expandIpv6Words(ip: string): number[] | null {
  let normalized = ip.toLowerCase();
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.includes(".", lastColon)) {
    const octets = parseIpv4Octets(normalized.slice(lastColon + 1));
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const parseSide = (part: string) => (part ? part.split(":").map((w) => Number.parseInt(w, 16)) : []);
  const left = parseSide(halves[0]!);
  const right = halves.length === 2 ? parseSide(halves[1]!) : [];
  if ([...left, ...right].some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  const fill = halves.length === 2 ? 8 - left.length - right.length : 0;
  if ((halves.length === 2 && fill < 1) || (halves.length === 1 && left.length !== 8)) return null;
  return [...left, ...Array<number>(fill).fill(0), ...right];
}

function isPrivateWordsIpv4(hi: number, lo: number): boolean {
  return isPrivateIpv4Octets((hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff);
}

/** Returns true for loopback, RFC1918, CGNAT, link-local/metadata, ULA, NAT64-private, and mapped IPv6 addresses. */
export function isPrivateIp(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, "").split("%")[0]!;
  const family = isIP(ip);
  if (family === 4) {
    const octets = parseIpv4Octets(ip);
    return !octets || isPrivateIpv4Octets(octets[0], octets[1], octets[2]);
  }
  if (family === 6) {
    const words = expandIpv6Words(ip);
    if (!words) return true;
    const [w0, w1, w2, w3, w4, w5, w6, w7] = words as [number, number, number, number, number, number, number, number];
    const zeroPrefix5 = w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0;
    if (zeroPrefix5 && w5 === 0 && w6 === 0 && (w7 === 0 || w7 === 1)) return true; // :: and ::1
    if (zeroPrefix5 && w5 === 0xffff) return isPrivateWordsIpv4(w6, w7); // ::ffff:a.b.c.d
    if (zeroPrefix5 && w5 === 0) return true; // ::/96 deprecated IPv4-compatible
    if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0xffff && w5 === 0) return isPrivateWordsIpv4(w6, w7);
    if (w0 === 0x0064 && w1 === 0xff9b) return isPrivateWordsIpv4(w6, w7); // NAT64 64:ff9b::/96 & /48
    if (w0 === 0x2002) return isPrivateWordsIpv4(w1, w2); // 6to4 2002::/16
    if ((w0 & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((w0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((w0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (w0 === 0x2001 && w1 === 0x0db8) return true; // 2001:db8::/32 documentation
    return false;
  }
  return true;
}

export function isBlockedHostname(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host || !host.includes(".")) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa")
  ) {
    return true;
  }
  if (isIP(host)) return isPrivateIp(host);
  return false;
}

/** Synchronous syntax and literal-host validation for webhook URLs entered through the web settings form. */
export function cleanWebhookInput(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new InvalidInput("Enter a full https:// webhook address.");
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new InvalidInput("Webhook addresses must start with https://.");
  }
  if (isBlockedHostname(url.hostname)) {
    throw new InvalidInput("Webhook addresses must point to a public host.");
  }
  return url.href;
}

async function resolvePublicTarget(url: URL, allowOperatorLoopback: boolean): Promise<ResolvedAddress> {
  const unbracketed = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (allowOperatorLoopback && url.protocol === "http:" && /^(localhost|127\.0\.0\.1|::1)$/.test(unbracketed)) {
    return unbracketed === "::1"
      ? { address: "::1", family: 6 }
      : { address: "127.0.0.1", family: 4 };
  }
  if (url.protocol !== "https:" || url.username || url.password || isBlockedHostname(url.hostname)) {
    throw new InvalidInput("Webhook addresses must point to a public host.");
  }
  const ipFamily = isIP(unbracketed);
  if (ipFamily === 4 || ipFamily === 6) {
    if (isPrivateIp(unbracketed)) throw new InvalidInput("Webhook addresses must point to a public host.");
    return { address: unbracketed, family: ipFamily };
  }
  let records: ResolvedAddress[];
  try {
    records = await resolveHostname(unbracketed);
  } catch {
    throw new InvalidInput("Webhook host could not be resolved.");
  }
  if (!records.length || records.some((record) => isPrivateIp(record.address))) {
    throw new InvalidInput("Webhook addresses must point to a public host.");
  }
  return records[0]!;
}

/** Full async validation (syntax + DNS private-IP check) for webhook URLs saved via /settings/webhook. */
export async function validateWebhookInput(value: string): Promise<string | null> {
  const cleaned = cleanWebhookInput(value);
  if (!cleaned) return null;
  await resolvePublicTarget(new URL(cleaned), false);
  return cleaned;
}

function postPinned(url: URL, pinned: ResolvedAddress, headers: Record<string, string>, body: string): Promise<number> {
  const reqFn = url.protocol === "https:" ? httpsRequest : httpRequest;
  const unbracketed = url.hostname.replace(/^\[|\]$/g, "");
  return new Promise((resolve, reject) => {
    const req = reqFn(
      {
        protocol: url.protocol,
        hostname: unbracketed,
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: "POST",
        headers: { ...headers, "content-length": String(Buffer.byteLength(body)) },
        ...(url.protocol === "https:" && !isIP(unbracketed) ? { servername: unbracketed } : {}),
        lookup: (_host, options, callback) => {
          const all = typeof options === "object" && options !== null && "all" in options && Boolean(options.all);
          if (all) {
            (callback as (err: NodeJS.ErrnoException | null, addresses: ResolvedAddress[]) => void)(null, [pinned]);
          } else {
            (callback as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(
              null,
              pinned.address,
              pinned.family,
            );
          }
        },
        timeout: 5_000,
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      },
    );
    req.on("timeout", () => req.destroy(new Error("Webhook timed out")));
    req.on("error", reject);
    req.end(body);
  });
}

export const webhookSecret = (config: Config) =>
  process.env.FRONDBACK_WEBHOOK_SECRET?.trim() || deriveKey(config.secret, `webhook:${config.projectId}`);

export function signWebhook(secret: string, timestamp: number, body: string): string {
  const digest = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

export async function dispatchWebhook(
  config: Config,
  webhookUrl: string | null | undefined,
  event: WebhookEvent,
  item: Item,
  extra: { previousStatus?: Status; proposal?: Proposal } = {},
): Promise<boolean> {
  if (!webhookUrl) return false;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(webhookUrl);
  } catch {
    return false;
  }
  const allowOperatorLoopback = webhookUrl === config.webhookUrl && !config.hosted;
  let pinned: ResolvedAddress;
  try {
    pinned = await resolvePublicTarget(parsedUrl, allowOperatorLoopback);
  } catch (error) {
    console.error(`Webhook ${event} blocked:`, error instanceof Error ? error.message : error);
    return false;
  }

  const now = new Date();
  const timestamp = Math.floor(now.getTime() / 1000);
  const body = JSON.stringify({
    event,
    timestamp: now.toISOString(),
    project: { name: config.name, url: config.url },
    item: {
      number: item.number,
      kind: item.kind,
      status: item.status,
      ...(extra.previousStatus ? { previous_status: extra.previousStatus } : {}),
      title: item.title,
      body: item.body,
      labels: item.labels,
      votes: item.kind === "idea" ? item.votes : undefined,
      created_at: item.created_at,
      url: `${config.url}/inbox/${item.number}`,
      ...(item.kind === "idea" && item.confirmed && !item.hidden ? { public_url: `${config.url}/ideas/${item.number}` } : {}),
      ...(extra.proposal ? { proposal: extra.proposal } : {}),
    },
  });
  const headers = {
    "content-type": "application/json",
    "user-agent": "Frondback-Webhook/0.1",
    "x-frondback-event": event,
    "x-frondback-timestamp": String(timestamp),
    "x-frondback-signature": signWebhook(webhookSecret(config), timestamp, body),
  };

  try {
    if (globalThis.fetch !== NATIVE_FETCH) {
      const response = await fetch(webhookUrl, {
        method: "POST",
        redirect: "error",
        headers,
        body,
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        console.error(`Webhook ${event} answered ${response.status}`);
        return false;
      }
      return true;
    }
    const status = await postPinned(parsedUrl, pinned, headers, body);
    if (status < 200 || status >= 300) {
      console.error(`Webhook ${event} answered ${status}`);
      return false;
    }
    return true;
  } catch (error) {
    console.error(`Webhook ${event} failed:`, error instanceof Error ? error.message : error);
    return false;
  }
}
