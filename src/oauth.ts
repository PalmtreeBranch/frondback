import { createHash, createHmac, randomBytes } from "node:crypto";
import type { Hono } from "hono";
import type { Config } from "./config.ts";
import { hashToken, randomToken, safeEqual } from "./crypto.ts";
import type { Sql } from "./db.ts";
import type { Ctx, Env } from "./http.ts";
import type { Store } from "./store.ts";

export const OAUTH_SCOPE = "inbox";
const ACCESS_TTL_SECONDS = 3600;

export class Refusal extends Error {
  readonly kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
  }
}

export type McpAuth =
  | { kind: "oauth"; grantId: string; clientId: string; ownerEmail: string; rateKey: string }
  | { kind: "agent_key"; rateKey: string };

export type ConnectedApp = {
  id: string;
  client_id: string;
  name: string;
  redirect_uri: string;
  host: string;
  local: boolean;
  owner_email: string;
  created_at: Date;
  last_used_at: Date | null;
};

export type AuthorizeAsk = {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state?: string;
  codeChallenge: string;
};

export type AuthorizeReadResult =
  | { ask: AuthorizeAsk; back: string; problem?: undefined }
  | { ask?: undefined; problem: string; back?: string };

export type OAuthTokens = {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
};

export const mcpAddress = (origin: string) => `${origin}/api/mcp`;

export const resourceMetadata = (origin: string, productName?: string) => ({
  resource: mcpAddress(origin),
  authorization_servers: [origin],
  scopes_supported: [OAUTH_SCOPE],
  bearer_methods_supported: ["header"],
  resource_name: productName ? `${productName} feedback (Frondback)` : "Frondback",
});

export const serverMetadata = (origin: string) => ({
  issuer: origin,
  authorization_endpoint: `${origin}/oauth/authorize`,
  token_endpoint: `${origin}/api/oauth/token`,
  registration_endpoint: `${origin}/api/oauth/register`,
  revocation_endpoint: `${origin}/api/oauth/revoke`,
  response_types_supported: ["code"],
  response_modes_supported: ["query"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none"],
  revocation_endpoint_auth_methods_supported: ["none"],
  scopes_supported: [OAUTH_SCOPE],
  client_id_metadata_document_supported: false,
  authorization_response_iss_parameter_supported: true,
});

export const mcpChallenge = (origin: string, invalidToken = false) =>
  `Bearer ${invalidToken ? 'error="invalid_token", error_description="Sign in again, or use FRONDBACK_AGENT_KEY.", ' : ""}resource_metadata="${origin}/.well-known/oauth-protected-resource/api/mcp", scope="${OAUTH_SCOPE}"`;

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
const EDITORS = [
  "cursor:",
  "vscode:",
  "vscode-insiders:",
  "windsurf:",
  "zed:",
  "antigravity:",
  "claude:",
  "chatgpt:",
  "copilot:",
];

/** Validates an allowed OAuth 2.1 redirect URI: https://, loopback http://, known AI/editor schemes, or reverse-DNS custom schemes. */
export function checkRedirect(value: unknown): string {
  const wrong = new Refusal(
    "invalid_redirect_uri",
    "Use an https:// address, http:// on localhost/127.0.0.1/[::1], or a dedicated app scheme such as cursor:// or com.example.app:/callback.",
  );
  if (typeof value !== "string" || value.length < 4 || value.length > 500 || /[^\x21-\x7e]|[\\#]/.test(value)) {
    throw wrong;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw wrong;
  }
  if (url.username || url.password) throw wrong;
  if (url.protocol === "https:" || url.protocol === "http:") {
    if (!/^https?:\/\/[^/]/i.test(value) || (url.protocol === "http:" && !LOOPBACK.includes(url.hostname))) {
      throw wrong;
    }
  } else if (!EDITORS.includes(url.protocol) && !/^[a-z0-9-]+(\.[a-z0-9-]+)+:$/.test(url.protocol)) {
    throw wrong;
  }
  return value;
}

function loopbackKey(value: string): string | undefined {
  const url = new URL(value);
  return url.protocol === "http:" && LOOPBACK.includes(url.hostname) ? `${url.hostname}${url.pathname}${url.search}` : undefined;
}

/** Exact match required, except dynamic port numbers on loopback http:// per RFC 8252 §7.3. */
export function isRegistered(registered: string[], asked: string): boolean {
  if (registered.includes(asked)) return true;
  try {
    const local = loopbackKey(checkRedirect(asked));
    return local !== undefined && registered.some((item) => loopbackKey(item) === local);
  } catch {
    return false;
  }
}

export function receiver(redirect: string): { host: string; local: boolean } {
  const url = new URL(redirect);
  if (url.protocol === "https:") return { host: url.host, local: false };
  return { host: url.protocol === "http:" ? url.hostname : url.protocol.slice(0, -1), local: true };
}

export function isHere(resource: string | undefined, origin: string): boolean {
  if (resource === undefined || resource === "") return true;
  try {
    const url = new URL(resource);
    return url.origin === new URL(origin).origin && /^(\/api\/mcp)?\/?$/.test(url.pathname) && !url.search && !url.hash;
  } catch {
    return false;
  }
}

function validScope(scope: string | undefined): boolean {
  if (!scope || !scope.trim()) return true;
  return scope
    .trim()
    .split(/\s+/)
    .every((part) => part === OAUTH_SCOPE);
}

const cleanClientName = (value: unknown) =>
  typeof value === "string"
    ? [...value.slice(0, 1000).normalize("NFKC").replace(/[\p{C}\p{Z}\s]+/gu, " ").trim()].slice(0, 80).join("")
    : "";

const answerAt = (redirect: string, origin: string, state: string | undefined, values: Record<string, string>) =>
  `${redirect}${redirect.includes("?") ? "&" : "?"}${new URLSearchParams({
    ...values,
    ...(state === undefined ? {} : { state }),
    iss: origin,
  })}`;

export async function dropOldOAuth(store: Store) {
  await store.sql`
    delete from frondback.oauth_grants
    where project_id = ${store.project}
      and ((turn = 0 and code_expires_at < now() - interval '1 hour') or refresh_expires_at < now())`;
  await store.sql`
    delete from frondback.oauth_clients c
    where c.project_id = ${store.project}
      and not exists (select 1 from frondback.oauth_grants g where g.project_id = c.project_id and g.client_id = c.id)
      and (
        coalesce(c.used_at, c.created_at) < now() - interval '90 days'
        or (
          c.created_at < now() - interval '1 hour'
          and c.id in (
            select id from frondback.oauth_clients
            where project_id = ${store.project} and used_at is null
            order by created_at desc offset 500
          )
        )
      )`;
}

export async function registerOAuthClient(store: Store, body: unknown) {
  const payload = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const asked = payload?.redirect_uris;
  if (!Array.isArray(asked) || !asked.length || asked.length > 10) {
    throw new Refusal("invalid_redirect_uri", "Provide between 1 and 10 redirect_uris.");
  }
  const addresses = [...new Set(asked.map(checkRedirect))];
  const id = `fb_client_${randomBytes(16).toString("base64url")}`;
  const name = cleanClientName(payload?.client_name);
  if (Math.random() < 0.05) await dropOldOAuth(store);
  const [row] = await store.sql<{ created_at: Date }[]>`
    insert into frondback.oauth_clients (id, project_id, name, redirect_uris)
    values (${id}, ${store.project}, ${name}, ${addresses})
    returning created_at`;
  return {
    client_id: id,
    client_id_issued_at: Math.floor(row!.created_at.getTime() / 1000),
    ...(name ? { client_name: name } : {}),
    redirect_uris: addresses,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    scope: OAUTH_SCOPE,
  };
}

export async function readAuthorizeAsk(
  store: Store,
  params: URLSearchParams,
  origin: string,
): Promise<AuthorizeReadResult> {
  const word = (key: string): string | undefined | null => {
    const all = params.getAll(key);
    if (all.length > 1) return null;
    return all[0] || undefined;
  };
  const id = word("client_id");
  if (!id || id.length > 100) {
    return { problem: "Frondback doesn't recognize this app. Remove the connection in the app, then add it again." };
  }
  const [client] = await store.sql<{ id: string; name: string; redirect_uris: string[] }[]>`
    select id, name, redirect_uris from frondback.oauth_clients
    where project_id = ${store.project} and id = ${id}`;
  if (!client) {
    return { problem: "Frondback doesn't recognize this app. Remove the connection in the app, then add it again." };
  }

  const rawRedirect = word("redirect_uri");
  if (rawRedirect === null) {
    return { problem: "The app sent duplicate redirect_uri parameters." };
  }
  const redirect = rawRedirect ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);
  if (!redirect || !isRegistered(client.redirect_uris, redirect)) {
    return {
      problem: "This app asked to send the answer to an address it didn't register, so Frondback stopped here.",
    };
  }

  const state = word("state");
  if (state === null || (state?.length ?? 0) > 1000) {
    return { problem: "The app sent an invalid state parameter. Try connecting again from the app." };
  }
  const refuse = (kind: string, problem: string): AuthorizeReadResult => ({
    problem,
    back: answerAt(redirect, origin, state ?? undefined, { error: kind, error_description: problem }),
  });

  if (word("response_type") !== "code") {
    return refuse("unsupported_response_type", "Use response_type=code.");
  }
  const method = word("code_challenge_method");
  const challenge = word("code_challenge");
  if (method !== "S256" || !challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
    return refuse("invalid_request", "PKCE with code_challenge_method=S256 is required.");
  }
  const scope = word("scope");
  if (scope === null || !validScope(scope)) {
    return refuse("invalid_scope", `Only the "${OAUTH_SCOPE}" scope is supported.`);
  }
  const resource = word("resource");
  if (resource === null || !isHere(resource, origin)) {
    return refuse("invalid_target", `Connect to ${mcpAddress(origin)}.`);
  }

  return {
    ask: {
      clientId: client.id,
      clientName: client.name,
      redirectUri: redirect,
      state: state ?? undefined,
      codeChallenge: challenge,
    },
    back: answerAt(redirect, origin, state ?? undefined, {
      error: "access_denied",
      error_description: "The owner declined the connection.",
    }),
  };
}

export async function issueAuthorizationCode(
  store: Store,
  ask: AuthorizeAsk,
  origin: string,
  ownerEmail: string,
): Promise<string> {
  const code = `fb_code_${randomToken()}`;
  await store.sql`
    insert into frondback.oauth_grants (
      project_id, client_id, owner_email, code_hash, code_expires_at, code_challenge, redirect_uri
    ) values (
      ${store.project}, ${ask.clientId}, ${ownerEmail}, ${hashToken(code)},
      now() + interval '5 minutes', ${ask.codeChallenge}, ${ask.redirectUri}
    )`;
  return answerAt(ask.redirectUri, origin, ask.state, { code });
}

function tokenPair(secret: string, grantId: string, turn: number) {
  const access = `fb_app_${createHmac("sha256", secret).update(`oauth:access:${grantId}:${turn}`).digest("base64url")}`;
  const refresh = `fb_renew_${createHmac("sha256", secret).update(`oauth:refresh:${grantId}:${turn}`).digest("base64url")}`;
  return { access, refresh };
}

async function handOut(
  config: Config,
  tx: Sql,
  grant: { id: string; project_id: string; client_id: string },
  turn: number,
): Promise<OAuthTokens> {
  const { access, refresh } = tokenPair(config.secret, grant.id, turn);
  await tx`
    update frondback.oauth_grants set
      access_hash = ${hashToken(access)},
      access_expires_at = now() + interval '1 hour',
      old_refresh_hash = case when turn > 0 and turn < ${turn} then refresh_hash else old_refresh_hash end,
      turned_at = case when turn < ${turn} then now() else turned_at end,
      refresh_hash = ${hashToken(refresh)},
      refresh_expires_at = now() + interval '90 days',
      turn = ${turn},
      used = false
    where id = ${grant.id} and project_id = ${grant.project_id}`;
  await tx`
    update frondback.oauth_clients set used_at = now()
    where project_id = ${grant.project_id} and id = ${grant.client_id}`;
  return {
    access_token: access,
    token_type: "Bearer",
    expires_in: ACCESS_TTL_SECONDS,
    refresh_token: refresh,
    scope: OAUTH_SCOPE,
  };
}

type GrantRow = {
  id: string;
  project_id: string;
  client_id: string;
  owner_email: string;
  code_challenge: string;
  redirect_uri: string;
  refresh_hash: string | null;
  old_refresh_hash: string | null;
  turn: number;
  late: boolean;
};

export async function exchangeCodeForTokens(
  config: Config,
  store: Store,
  given: { clientId: string; code: string; redirectUri?: string; codeVerifier: string },
): Promise<OAuthTokens> {
  if (!given.code) {
    throw new Refusal("invalid_grant", "Authorization code is missing.");
  }
  const tokens = (await store.sql.begin(async (rawTx) => {
    const tx = rawTx as unknown as Sql;
    const [grant] = await tx<GrantRow[]>`
      select id, project_id, client_id, owner_email, code_challenge, redirect_uri, refresh_hash, old_refresh_hash, turn,
        (code_expires_at is null or code_expires_at < now()) as late
      from frondback.oauth_grants
      where project_id = ${store.project} and code_hash = ${hashToken(given.code)}
      for update`;
    if (!grant || grant.client_id !== given.clientId) return null;
    if (!config.ownerEmails.includes(grant.owner_email)) {
      await tx`delete from frondback.oauth_grants where id = ${grant.id}`;
      return null;
    }
    if (given.redirectUri !== undefined) {
      if (given.redirectUri !== grant.redirect_uri) return null;
    } else {
      const [client] = await tx<{ redirect_uris: string[] }[]>`
        select redirect_uris from frondback.oauth_clients where project_id = ${store.project} and id = ${grant.client_id}`;
      if (!client || client.redirect_uris.length !== 1) return null;
    }
    if (
      !/^[A-Za-z0-9._~-]{43,128}$/.test(given.codeVerifier) ||
      !safeEqual(createHash("sha256").update(given.codeVerifier).digest("base64url"), grant.code_challenge)
    ) {
      return null;
    }
    // Single-use authorization code: replaying an already-exchanged code revokes the entire grant.
    if (grant.turn > 0) {
      await tx`delete from frondback.oauth_grants where id = ${grant.id}`;
      return null;
    }
    if (grant.late) return null;

    await tx`
      delete from frondback.oauth_grants
      where project_id = ${store.project}
        and client_id = ${grant.client_id}
        and owner_email = ${grant.owner_email}
        and id <> ${grant.id}`;
    return handOut(config, tx, grant, 1);
  })) as OAuthTokens | null;

  if (!tokens) {
    throw new Refusal("invalid_grant", "The authorization code is wrong, expired, or has already been used.");
  }
  return tokens;
}

export async function refreshOAuthTokens(
  config: Config,
  store: Store,
  given: { clientId: string; refreshToken: string },
): Promise<OAuthTokens> {
  if (!given.refreshToken) {
    throw new Refusal("invalid_grant", "Refresh token is missing.");
  }
  const hash = hashToken(given.refreshToken);
  const tokens = (await store.sql.begin(async (rawTx) => {
    const tx = rawTx as unknown as Sql;
    const [grant] = await tx<GrantRow[]>`
      select id, project_id, client_id, owner_email, code_challenge, redirect_uri, refresh_hash, old_refresh_hash, turn,
        (refresh_expires_at is null or refresh_expires_at < now()) as late
      from frondback.oauth_grants
      where project_id = ${store.project} and (refresh_hash = ${hash} or old_refresh_hash = ${hash})
      for update`;
    if (!grant || grant.client_id !== given.clientId || grant.late) return null;
    if (!config.ownerEmails.includes(grant.owner_email)) {
      await tx`delete from frondback.oauth_grants where id = ${grant.id}`;
      return null;
    }
    if (grant.refresh_hash === hash) {
      return handOut(config, tx, grant, grant.turn + 1);
    }
    // Replay of a rotated-out refresh token: immediately revoke the entire grant per OAuth 2.1.
    await tx`delete from frondback.oauth_grants where id = ${grant.id}`;
    return null;
  })) as OAuthTokens | null;

  if (!tokens) {
    throw new Refusal("invalid_grant", "This refresh token is invalid, expired, or has already been used.");
  }
  return tokens;
}

export async function isKnownClient(store: Store, clientId: string | undefined): Promise<boolean> {
  if (!clientId || clientId.length > 100) return false;
  const [row] = await store.sql<{ ok: number }[]>`
    select 1 as ok from frondback.oauth_clients where project_id = ${store.project} and id = ${clientId}`;
  return Boolean(row);
}

export async function revokeOAuthToken(store: Store, given: { clientId?: string; token: string }) {
  if (given.clientId !== undefined && !(await isKnownClient(store, given.clientId))) {
    throw new Refusal("invalid_client", "Unknown client_id.");
  }
  if (!given.token) return;
  const hash = hashToken(given.token);
  if (given.clientId) {
    await store.sql`
      delete from frondback.oauth_grants
      where project_id = ${store.project}
        and client_id = ${given.clientId}
        and (access_hash = ${hash} or refresh_hash = ${hash} or old_refresh_hash = ${hash})`;
  } else {
    await store.sql`
      delete from frondback.oauth_grants
      where project_id = ${store.project}
        and (access_hash = ${hash} or refresh_hash = ${hash} or old_refresh_hash = ${hash})`;
  }
}

export async function listConnectedApps(store: Store): Promise<ConnectedApp[]> {
  const rows = await store.sql<{
    id: string;
    client_id: string;
    name: string;
    redirect_uri: string;
    owner_email: string;
    created_at: Date;
    last_used_at: Date | null;
  }[]>`
    select g.id, g.client_id, c.name, g.redirect_uri, g.owner_email, g.created_at, g.last_used_at
    from frondback.oauth_grants g
    join frondback.oauth_clients c on c.project_id = g.project_id and c.id = g.client_id
    where g.project_id = ${store.project} and g.turn > 0 and g.refresh_expires_at > now()
    order by g.created_at desc, g.id`;
  return rows.map((row) => ({ ...row, ...receiver(row.redirect_uri) }));
}

export async function revokeConnectedApp(store: Store, grantId: string): Promise<boolean> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(grantId)) return false;
  const removed = await store.sql`
    delete from frondback.oauth_grants where project_id = ${store.project} and id = ${grantId}::uuid`;
  return removed.count > 0;
}

/** Dual auth for /api/mcp: OAuth 2.1 access token (fb_app_*) OR constant-time FRONDBACK_AGENT_KEY fallback. */
export async function authorizeMcp(headers: Headers, config: Config, store: Store): Promise<McpAuth | null> {
  const raw = headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(raw.trim());
  const token = match?.[1];
  if (!token) return null;

  if (token.startsWith("fb_app_")) {
    const [grant] = await store.sql<{
      id: string;
      client_id: string;
      owner_email: string;
      stale: boolean;
    }[]>`
      select id, client_id, owner_email,
        (not used or last_used_at is null or last_used_at < now() - interval '1 minute') as stale
      from frondback.oauth_grants
      where project_id = ${store.project}
        and access_hash = ${hashToken(token)}
        and access_expires_at > now()`;
    if (!grant || !config.ownerEmails.includes(grant.owner_email)) return null;
    if (grant.stale) {
      await store.sql`
        update frondback.oauth_grants set last_used_at = now(), used = true
        where project_id = ${store.project} and id = ${grant.id}`;
    }
    return {
      kind: "oauth",
      grantId: grant.id,
      clientId: grant.client_id,
      ownerEmail: grant.owner_email,
      rateKey: `mcp:oauth:${grant.id}`,
    };
  }

  if (config.agentKey && safeEqual(token, config.agentKey)) {
    return { kind: "agent_key", rateKey: "mcp:agent" };
  }
  return null;
}

function setOAuthCors(c: Ctx, methods = "GET, POST, OPTIONS") {
  c.header("Access-Control-Allow-Origin", "*");
  c.header("Access-Control-Allow-Methods", methods);
  c.header("Access-Control-Allow-Headers", "Authorization, Content-Type, MCP-Protocol-Version");
  c.header("Access-Control-Max-Age", "86400");
}

function parseBasicClientId(header: string | undefined): string | undefined {
  if (!header || !/^Basic\s+/i.test(header)) return undefined;
  try {
    const decoded = Buffer.from(header.replace(/^Basic\s+/i, "").trim(), "base64").toString("utf8");
    const colon = decoded.indexOf(":");
    const id = colon >= 0 ? decoded.slice(0, colon) : decoded;
    return id ? decodeURIComponent(id) : undefined;
  } catch {
    return undefined;
  }
}

async function readOAuthParams(c: Ctx): Promise<(key: string) => string | undefined> {
  const contentType = c.req.header("content-type") ?? "";
  const text = await c.req.text();
  if (text.length > 20_000) throw new Refusal("invalid_request", "Request body is too large.");
  if (contentType.includes("application/json")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Refusal("invalid_request", "Request body is not valid JSON.");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Refusal("invalid_request", "Send an object.");
    }
    const obj = parsed as Record<string, unknown>;
    return (key: string) => (typeof obj[key] === "string" && obj[key] ? (obj[key] as string) : undefined);
  }
  const params = new URLSearchParams(text);
  return (key: string) => {
    const all = params.getAll(key);
    if (all.length > 1) throw new Refusal("invalid_request", `Send ${key} only once.`);
    return all[0] || undefined;
  };
}

/** Mounts public OAuth 2.1 discovery, registration, token, and revocation routes (before browser same-origin form middleware). */
export function mountOAuthPublic(
  app: Hono<Env>,
  config: Config,
  store: Store,
  allowIp: (c: Ctx, action: string, max: number, minutes?: number) => Promise<boolean>,
) {
  const origin = new URL(config.url).origin;

  for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/api/mcp"]) {
    app.options(path, (c) => {
      setOAuthCors(c, "GET, OPTIONS");
      return c.body(null, 204);
    });
    app.get(path, (c) => {
      setOAuthCors(c, "GET, OPTIONS");
      c.header("Cache-Control", "public, max-age=300");
      return c.json(resourceMetadata(origin, config.name));
    });
  }

  app.options("/.well-known/oauth-authorization-server", (c) => {
    setOAuthCors(c, "GET, OPTIONS");
    return c.body(null, 204);
  });
  app.get("/.well-known/oauth-authorization-server", (c) => {
    setOAuthCors(c, "GET, OPTIONS");
    c.header("Cache-Control", "public, max-age=300");
    return c.json(serverMetadata(origin));
  });

  const handleOAuthPost = (
    path: string,
    limit: { action: string; max: number; minutes: number },
    handler: (c: Ctx) => Promise<Response>,
  ) => {
    app.options(path, (c) => {
      setOAuthCors(c, "POST, OPTIONS");
      return c.body(null, 204);
    });
    app.post(path, async (c) => {
      setOAuthCors(c, "POST, OPTIONS");
      c.header("Cache-Control", "no-store");
      if (!(await allowIp(c, limit.action, limit.max, limit.minutes))) {
        c.header("Retry-After", "60");
        return c.json({ error: "too_many_requests", error_description: "Too many requests. Wait a minute and try again." }, 429);
      }
      try {
        return await handler(c);
      } catch (error) {
        if (error instanceof Refusal) {
          return c.json(
            { error: error.kind, error_description: error.message },
            error.kind === "invalid_client" ? 401 : 400,
          );
        }
        console.error(`POST ${path}`, error);
        return c.json({ error: "server_error", error_description: "Something went wrong. Try again in a moment." }, 500);
      }
    });
  };

  handleOAuthPost("/api/oauth/register", { action: "oauth-register", max: 20, minutes: 60 }, async (c) => {
    const text = await c.req.text();
    if (text.length > 20_000) {
      throw new Refusal("invalid_request", "Request body is too large.");
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Refusal("invalid_client_metadata", "Send a JSON object.");
    }
    return c.json(await registerOAuthClient(store, body), 201);
  });

  handleOAuthPost("/api/oauth/token", { action: "oauth-token", max: 60, minutes: 15 }, async (c) => {
    const word = await readOAuthParams(c);
    const basicClient = parseBasicClientId(c.req.header("authorization"));
    const bodyClient = word("client_id");
    if (basicClient && bodyClient && basicClient !== bodyClient) {
      throw new Refusal("invalid_client", "Conflicting client_id credentials.");
    }
    const clientId = bodyClient ?? basicClient;
    if (!(await isKnownClient(store, clientId))) {
      throw new Refusal("invalid_client", "Unknown client_id. Register again.");
    }
    if (!isHere(word("resource"), origin)) {
      throw new Refusal("invalid_target", `Tokens are only issued for ${mcpAddress(origin)}.`);
    }
    if (!validScope(word("scope"))) {
      throw new Refusal("invalid_scope", `Only the "${OAUTH_SCOPE}" scope is supported.`);
    }
    const grantType = word("grant_type");
    if (grantType === "authorization_code") {
      return c.json(
        await exchangeCodeForTokens(config, store, {
          clientId: clientId!,
          code: word("code") ?? "",
          redirectUri: word("redirect_uri"),
          codeVerifier: word("code_verifier") ?? "",
        }),
      );
    }
    if (grantType === "refresh_token") {
      return c.json(
        await refreshOAuthTokens(config, store, {
          clientId: clientId!,
          refreshToken: word("refresh_token") ?? "",
        }),
      );
    }
    throw new Refusal("unsupported_grant_type", "Use grant_type=authorization_code or grant_type=refresh_token.");
  });

  handleOAuthPost("/api/oauth/revoke", { action: "oauth-revoke", max: 60, minutes: 15 }, async (c) => {
    const word = await readOAuthParams(c);
    const basicClient = parseBasicClientId(c.req.header("authorization"));
    const bodyClient = word("client_id");
    if (basicClient && bodyClient && basicClient !== bodyClient) {
      throw new Refusal("invalid_client", "Conflicting client_id credentials.");
    }
    await revokeOAuthToken(store, {
      clientId: bodyClient ?? basicClient,
      token: word("token") ?? "",
    });
    return c.json({});
  });
}
