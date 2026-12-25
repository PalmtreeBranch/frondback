/**
 * @license MIT
 * Copyright (c) PalmtreeBranch. Host products may embed or bundle this widget under the MIT License.
 */
const SENSITIVE_WORDS = new Set([
  "token",
  "tokens",
  "key",
  "keys",
  "apikey",
  "passkey",
  "secret",
  "secrets",
  "password",
  "passwords",
  "passwd",
  "pwd",
  "passcode",
  "auth",
  "authorization",
  "oauth",
  "session",
  "signature",
  "sig",
  "email",
  "jwt",
  "otp",
  "credential",
  "credentials",
]);
const BENIGN_CODE_PREFIXES = new Set(["country", "postal", "zip", "area", "status", "error", "lang", "language", "currency", "color", "product", "item"]);

function isSensitiveParam(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (words.some((word) => SENSITIVE_WORDS.has(word))) return true;
  const codeIndex = words.indexOf("code");
  if (codeIndex === -1) return false;
  return words.length === 1 || !words.slice(0, codeIndex).some((word) => BENIGN_CODE_PREFIXES.has(word));
}

/** Removes what should never leave the page: secrets, sign-in tokens and email addresses. */
export function redact(text: string): string {
  return text
    .replace(/\bBearer\s+[\w.~+/=-]+/gi, "Bearer [removed]")
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, "[removed]")
    .replace(/\b(?:(?:sk|pk|rk|sb|ghp|gho|ghu|ghs|ghr|xox[a-z]|re|whsec)[_-][\w-]{12,}|github_pat_[\w]{20,}|glpat-[\w-]{16,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35})/g, "[removed]")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
    .replace(/([?&#;]([\w.-]+)=)[^&#\s"']+/g, (match, start: string, name: string) => (isSensitiveParam(name) ? `${start}[removed]` : match));
}

/** The page address without sign-in tokens, and without the fragment, which often holds them. */
export function cleanUrl(href: string): string {
  try {
    const url = new URL(href);
    url.hash = "";
    url.username = "";
    url.password = "";
    for (const name of [...url.searchParams.keys()]) if (isSensitiveParam(name)) url.searchParams.set(name, "removed");
    return redact(url.href);
  } catch {
    return redact(href);
  }
}
