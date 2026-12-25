import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const hmac = (key: string, data: string) => createHmac("sha256", key).update(data).digest();

export function safeEqual(a: string, b: string) {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

export const randomToken = () => randomBytes(32).toString("base64url");
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
export const pseudonym = (secret: string, value: string) => hmac(secret, `limit:${value}`).toString("base64url").slice(0, 22);

/** A key for one project, made from the install's secret, so the database never holds one. */
export const deriveKey = (secret: string, purpose: string) => hmac(secret, `key:${purpose}`).toString("base64url");

/** Signs a session cookie value. */
export function seal(secret: string, payload: object): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${hmac(secret, `session:${body}`).toString("base64url")}`;
}

export function unseal<T extends { exp: number }>(secret: string, value: string | undefined): T | null {
  const parts = (value ?? "").split(".");
  if (parts.length !== 2) return null;
  const [body, signature] = parts as [string, string];
  if (!body || !signature) return null;
  if (!safeEqual(signature, hmac(secret, `session:${body}`).toString("base64url"))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString()) as T;
    return typeof payload?.exp === "number" && payload.exp > Date.now() / 1000 ? payload : null;
  } catch {
    return null;
  }
}

export type Identity = { id: string; email: string | null; name: string | null };

const MAX_LIFETIME = 24 * 60 * 60;

/**
 * Checks the token your backend signs for a logged-in user: a standard HS256
 * JWT with "sub", "exp" and optionally "email" and "name".
 */
export function verifyIdentity(key: string, token: string): Identity | null {
  const parts = token.split(".");
  if (parts.length !== 3 || token.length > 4096) return null;
  const [head, body, signature] = parts as [string, string, string];
  if (!safeEqual(signature, hmac(key, `${head}.${body}`).toString("base64url"))) return null;
  try {
    const header = JSON.parse(Buffer.from(head, "base64url").toString());
    const claims = JSON.parse(Buffer.from(body, "base64url").toString());
    const now = Date.now() / 1000;
    if (header.alg !== "HS256") return null;
    // Many products number their users, and 41 and "41" are the same person.
    const id = Number.isSafeInteger(claims.sub) ? String(claims.sub) : claims.sub;
    if (typeof id !== "string" || !id || id.length > 200) return null;
    if (typeof claims.exp !== "number" || claims.exp <= now || claims.exp > now + MAX_LIFETIME) return null;
    return {
      id,
      email: typeof claims.email === "string" ? normalizeEmail(claims.email) : null,
      name: typeof claims.name === "string" ? claims.name.trim().slice(0, 80) || null : null,
    };
  } catch {
    return null;
  }
}

export function normalizeEmail(value: string): string | null {
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(email) ? email : null;
}
