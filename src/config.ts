import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deriveKey } from "./crypto.ts";
import { ONLY_PROJECT } from "./store.ts";

/** What the server itself needs. */
export type Server = {
  databaseUrl: string;
  /** Where this install lives, e.g. https://feedback.example.com (no trailing slash). */
  url: string;
  secret: string;
  email: { from: string; resendKey: string | null; smtpUrl: string | null } | null;
  /** Set when a reverse proxy in front of this server sets x-forwarded-for. */
  trustProxy: boolean;
  /** Number of trusted reverse-proxy hops appending to x-forwarded-for. */
  trustProxyHops?: number;
  sourceUrl: string;
  production: boolean;
  /** One address per customer, with sign-up on the main one. */
  hosted: boolean;
  /** Optional default outbound webhook URL configured via environment. */
  webhookUrl?: string | null;
};

/** What one product's board, inbox and widget need. */
export type Config = Server & {
  projectId: string;
  /** The product people are giving feedback on. */
  name: string;
  /** Sites or wildcard preview patterns allowed to submit through the widget. */
  siteOrigins: string[];
  ownerEmails: string[];
  identityKey: string | null;
  agentKey: string | null;
};

type Env = Record<string, string | undefined>;

export const list = (value: string | undefined) =>
  (value ?? "").split(/[,\n]/).map((part) => part.trim()).filter(Boolean);

export function origin(value: string, key: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${key} must be a full URL such as https://example.com, got "${value}"`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`${key} must start with https://`);
  if ((url.pathname && url.pathname !== "/") || url.search || url.hash) {
    throw new Error(`${key} must be an origin without a path, such as ${url.origin}`);
  }
  return url.origin;
}

/** Validates an exact origin or a single-label wildcard preview origin like https://*-team.vercel.app or https://*.example.com. */
export function siteOriginPattern(value: string, key: string): string {
  if (!value.includes("*")) return origin(value, key);
  const match = /^(https?):\/\/([a-z0-9*-]+)\.([a-z0-9-]+(?:\.[a-z0-9-]+)+)(:\d{1,5})?\/?$/i.exec(value.trim());
  if (!match) throw new Error(`${key} wildcard "${value}" must look like https://*.example.com or https://*-team.vercel.app`);
  const [, proto, firstLabel, restHost, port = ""] = match;
  if ((firstLabel!.match(/\*/g) ?? []).length !== 1) {
    throw new Error(`${key} wildcard "${value}" may only use one * in the subdomain`);
  }
  return `${proto!.toLowerCase()}://${firstLabel!.toLowerCase()}.${restHost!.toLowerCase()}${port}`;
}

export function matchesSiteOrigin(candidate: string, allowed: string[]): boolean {
  if (allowed.includes(candidate)) return true;
  for (const pattern of allowed) {
    if (!pattern.includes("*")) continue;
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[a-z0-9-]+");
    if (new RegExp(`^${escaped}$`).test(candidate)) return true;
  }
  return false;
}

function key(env: Env, name: string, required: true): string;
function key(env: Env, name: string, required: false): string | null;
function key(env: Env, name: string, required: boolean): string | null {
  const value = env[name]?.trim();
  if (!value) {
    if (required) throw new Error(`${name} is missing. Run "npm run setup" to generate one.`);
    return null;
  }
  if (value.length < 32) throw new Error(`${name} must be at least 32 characters. Run "npm run setup" to generate one.`);
  return value;
}

function resolveSecret(env: Env): string {
  const configured = key(env, "FRONDBACK_SECRET", false);
  if (configured) return configured;
  const dataDir = env.DATA_DIR?.trim();
  if (dataDir) {
    const secretFile = join(dataDir, "secret");
    if (existsSync(secretFile)) {
      const saved = readFileSync(secretFile, "utf8").trim();
      if (saved.length >= 32) return saved;
    }
    mkdirSync(dataDir, { recursive: true });
    const generated = randomBytes(32).toString("base64url");
    writeFileSync(secretFile, `${generated}\n`, { mode: 0o600 });
    return generated;
  }
  return key(env, "FRONDBACK_SECRET", true);
}

export function parseProxyHops(env: Env): number {
  const raw = (env.TRUSTED_PROXY_HOPS ?? env.FRONDBACK_TRUST_PROXY ?? "").trim().toLowerCase();
  if (!raw || raw === "0" || raw === "false") return 0;
  if (raw === "true") return 1;
  const hops = Number(raw);
  return Number.isInteger(hops) && hops > 0 ? Math.min(hops, 10) : 0;
}

export function parseWebhookUrl(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`FRONDBACK_WEBHOOK_URL must be a full https:// URL, got "${trimmed}"`);
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname))) {
    throw new Error("FRONDBACK_WEBHOOK_URL must use https://");
  }
  return url.href;
}

export function readConfig(env: Env = process.env): Config | Server {
  const databaseUrl = (env.DATABASE_URL ?? env.POSTGRES_URL)?.trim();
  if (!databaseUrl) throw new Error("DATABASE_URL is missing. Any Postgres connection string works.");
  if (!env.FRONDBACK_URL) throw new Error("FRONDBACK_URL is missing, e.g. https://feedback.example.com");
  const secret = resolveSecret(env);

  const resendKey = env.RESEND_API_KEY?.trim() || null;
  const smtpUrl = env.SMTP_URL?.trim() || null;
  const from = env.FRONDBACK_EMAIL_FROM?.trim();
  if ((resendKey || smtpUrl) && !from) throw new Error("FRONDBACK_EMAIL_FROM is missing, e.g. Feedback <feedback@example.com>");

  const trustProxyHops = parseProxyHops(env);
  const webhookUrl = parseWebhookUrl(env.FRONDBACK_WEBHOOK_URL);
  const server: Server = {
    databaseUrl,
    url: origin(env.FRONDBACK_URL, "FRONDBACK_URL"),
    secret,
    email: from && (resendKey || smtpUrl) ? { from, resendKey, smtpUrl } : null,
    trustProxy: trustProxyHops > 0,
    trustProxyHops,
    sourceUrl: env.FRONDBACK_SOURCE_URL?.trim() || "https://github.com/PalmtreeBranch/frondback",
    production: env.NODE_ENV === "production" || Boolean(env.VERCEL),
    hosted: env.FRONDBACK_HOSTED === "1",
    webhookUrl,
  };
  // Projects are created on the site and kept in the database.
  if (server.hosted) return server;

  const ownerEmails = list(env.FRONDBACK_OWNER_EMAILS).map((email) => email.toLowerCase());
  if (!ownerEmails.length) throw new Error("FRONDBACK_OWNER_EMAILS is missing. Without it nobody can open the inbox.");
  const explicitIdentityKey = key(env, "FRONDBACK_IDENTITY_KEY", false);
  const explicitAgentKey = key(env, "FRONDBACK_AGENT_KEY", false);
  const explicitKeys = [secret, explicitIdentityKey, explicitAgentKey].filter(Boolean);
  if (new Set(explicitKeys).size !== explicitKeys.length) {
    throw new Error("FRONDBACK_SECRET, FRONDBACK_IDENTITY_KEY and FRONDBACK_AGENT_KEY must all be different.");
  }
  const identityKey = explicitIdentityKey ?? deriveKey(secret, "self:identity");
  const agentKey = explicitAgentKey ?? deriveKey(secret, "self:agent");
  return {
    ...server,
    projectId: ONLY_PROJECT,
    name: env.FRONDBACK_NAME?.trim() || "this product",
    siteOrigins: list(env.FRONDBACK_SITE_URL).map((site) => siteOriginPattern(site, "FRONDBACK_SITE_URL")),
    ownerEmails,
    identityKey,
    agentKey,
  };
}
