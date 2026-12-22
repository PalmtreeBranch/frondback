export type Config = {
  databaseUrl: string;
  /** Where this install lives, e.g. https://feedback.example.com (no trailing slash). */
  url: string;
  /** The product people are giving feedback on. */
  name: string;
  /** Sites allowed to submit through the widget. */
  siteOrigins: string[];
  ownerEmails: string[];
  secret: string;
  identityKey: string | null;
  agentKey: string | null;
  email: { from: string; resendKey: string | null; smtpUrl: string | null } | null;
  /** Set when a reverse proxy in front of this server sets x-forwarded-for. */
  trustProxy: boolean;
  onVercel: boolean;
  sourceUrl: string;
  production: boolean;
};

const list = (value: string | undefined) =>
  (value ?? "").split(",").map((part) => part.trim()).filter(Boolean);

function origin(value: string, key: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${key} must be a full URL such as https://example.com, got "${value}"`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`${key} must start with https://`);
  return url.origin;
}

function key(env: Record<string, string | undefined>, name: string, required: true): string;
function key(env: Record<string, string | undefined>, name: string, required: false): string | null;
function key(env: Record<string, string | undefined>, name: string, required: boolean): string | null {
  const value = env[name]?.trim();
  if (!value) {
    if (required) throw new Error(`${name} is missing. Run "npm run setup" to generate one.`);
    return null;
  }
  if (value.length < 32) throw new Error(`${name} must be at least 32 characters. Run "npm run setup" to generate one.`);
  return value;
}

export function readConfig(env: Record<string, string | undefined> = process.env): Config {
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error("DATABASE_URL is missing. Any Postgres connection string works.");
  if (!env.FRONDBACK_URL) throw new Error("FRONDBACK_URL is missing, e.g. https://feedback.example.com");
  const ownerEmails = list(env.FRONDBACK_OWNER_EMAILS).map((email) => email.toLowerCase());
  if (!ownerEmails.length) throw new Error("FRONDBACK_OWNER_EMAILS is missing. Without it nobody can open the inbox.");

  const secret = key(env, "FRONDBACK_SECRET", true);
  const identityKey = key(env, "FRONDBACK_IDENTITY_KEY", false);
  const agentKey = key(env, "FRONDBACK_AGENT_KEY", false);
  const keys = [secret, identityKey, agentKey].filter(Boolean);
  if (new Set(keys).size !== keys.length) {
    throw new Error("FRONDBACK_SECRET, FRONDBACK_IDENTITY_KEY and FRONDBACK_AGENT_KEY must all be different.");
  }

  const resendKey = env.RESEND_API_KEY?.trim() || null;
  const smtpUrl = env.SMTP_URL?.trim() || null;
  const from = env.FRONDBACK_EMAIL_FROM?.trim();
  if ((resendKey || smtpUrl) && !from) throw new Error("FRONDBACK_EMAIL_FROM is missing, e.g. Feedback <feedback@example.com>");

  return {
    databaseUrl,
    url: origin(env.FRONDBACK_URL, "FRONDBACK_URL"),
    name: env.FRONDBACK_NAME?.trim() || "this product",
    siteOrigins: list(env.FRONDBACK_SITE_URL).map((site) => origin(site, "FRONDBACK_SITE_URL")),
    ownerEmails,
    secret,
    identityKey,
    agentKey,
    email: from && (resendKey || smtpUrl) ? { from, resendKey, smtpUrl } : null,
    trustProxy: env.FRONDBACK_TRUST_PROXY === "1",
    onVercel: Boolean(env.VERCEL),
    sourceUrl: env.FRONDBACK_SOURCE_URL?.trim() || "https://github.com/PalmtreeBranch/frondback",
    production: env.NODE_ENV === "production" || Boolean(env.VERCEL),
  };
}
