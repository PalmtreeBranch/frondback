const SENSITIVE = /token|key|secret|password|passwd|auth|code|session|signature|sig|email|jwt|otp/i;

/** Removes what should never leave the page: secrets, sign-in tokens and email addresses. */
export function redact(text: string): string {
  return text
    .replace(/\bBearer\s+[\w.~+/=-]+/gi, "Bearer [removed]")
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, "[removed]")
    .replace(/\b(?:sk|pk|rk|sb|ghp|gho|xox[a-z])[_-][\w-]{12,}/g, "[removed]")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
    .replace(/([?&#;]([\w.-]+)=)[^&#\s"']+/g, (match, start: string, name: string) => (SENSITIVE.test(name) ? `${start}[removed]` : match));
}

/** The page address without sign-in tokens, and without the fragment, which often holds them. */
export function cleanUrl(href: string): string {
  const url = new URL(href);
  url.hash = "";
  url.username = "";
  url.password = "";
  for (const name of [...url.searchParams.keys()]) if (SENSITIVE.test(name)) url.searchParams.set(name, "removed");
  return redact(url.href);
}
