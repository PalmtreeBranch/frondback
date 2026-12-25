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
};

/** What one product's board, inbox and widget need. */
export type Config = Server & {
  projectId: string;
  /** The product people are giving feedback on. */
  name: string;
  /** Sites allowed to submit through the widget. */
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
  return url.origin;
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

export function parseProxyHops(env: Env): number {
  const raw = (env.TRUSTED_PROXY_HOPS ?? env.FRONDBACK_TRUST_PROXY ?? "").trim().toLowerCase();
  if (!raw || raw === "0" || raw === "false") return 0;
  if (raw === "true") return 1;
  const hops = Number(raw);
  return Number.isInteger(hops) && hops > 0 ? Math.min(hops, 10) : 0;
}

export function readConfig(env: Env = process.env): Config | Server {
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error("DATABASE_URL is missing. Any Postgres connection string works.");
  if (!env.FRONDBACK_URL) throw new Error("FRONDBACK_URL is missing, e.g. https://feedback.example.com");
  const secret = key(env, "FRONDBACK_SECRET", true);

  const resendKey = env.RESEND_API_KEY?.trim() || null;
  const smtpUrl = env.SMTP_URL?.trim() || null;
  const from = env.FRONDBACK_EMAIL_FROM?.trim();
  if ((resendKey || smtpUrl) && !from) throw new Error("FRONDBACK_EMAIL_FROM is missing, e.g. Feedback <feedback@example.com>");

  const trustProxyHops = parseProxyHops(env);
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
  };
  // Projects are created on the site and kept in the database.
  if (server.hosted) return server;

  const ownerEmails = list(env.FRONDBACK_OWNER_EMAILS).map((email) => email.toLowerCase());
  if (!ownerEmails.length) throw new Error("FRONDBACK_OWNER_EMAILS is missing. Without it nobody can open the inbox.");
  const identityKey = key(env, "FRONDBACK_IDENTITY_KEY", false);
  const agentKey = key(env, "FRONDBACK_AGENT_KEY", false);
  const keys = [secret, identityKey, agentKey].filter(Boolean);
  if (new Set(keys).size !== keys.length) {
    throw new Error("FRONDBACK_SECRET, FRONDBACK_IDENTITY_KEY and FRONDBACK_AGENT_KEY must all be different.");
  }
  return {
    ...server,
    projectId: ONLY_PROJECT,
    name: env.FRONDBACK_NAME?.trim() || "this product",
    siteOrigins: list(env.FRONDBACK_SITE_URL).map((site) => origin(site, "FRONDBACK_SITE_URL")),
    ownerEmails,
    identityKey,
    agentKey,
  };
}
