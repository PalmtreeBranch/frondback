// Creates .env from .env.example with fresh keys. Never overwrites an existing value.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const file = existsSync(".env") ? ".env" : ".env.example";
let made = 0;
const text = readFileSync(file, "utf8").replace(/^(FRONDBACK_(?:SECRET|IDENTITY_KEY|AGENT_KEY))=[ \t]*$/gm, (_, name) => {
  made++;
  return `${name}=${randomBytes(32).toString("base64url")}`;
});
writeFileSync(".env", text, { mode: 0o600 });
console.log(made ? `Wrote .env with ${made} new keys.` : ".env already has its keys. Nothing changed.");
