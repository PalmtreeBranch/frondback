import { createHmac, randomBytes } from "node:crypto";
import postgres from "postgres";
import { create, setWebhookLookup } from "../dist/create.mjs";

const server = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";
export const URL_ = "http://feedback.test";
export const SITE = "https://shop.test";
export const OWNER = "owner@shop.test";
export const IDENTITY_KEY = "i".repeat(40);
export const AGENT_KEY = "a".repeat(40);

export const defaultWebhookLookup = async (hostname) => {
  if (hostname.endsWith(".test")) return [{ address: "93.184.216.34", family: 4 }];
  throw new Error(`Unexpected DNS lookup in test for ${hostname}`);
};

/** One Frondback on its own empty database, with email captured instead of sent. */
export async function start(overrides = {}) {
  const name = `frondback_test_${randomBytes(6).toString("hex")}`;
  const admin = postgres(server, { max: 1 });
  await admin.unsafe(`create database ${name}`);
  const databaseUrl = Object.assign(new URL(server), { pathname: `/${name}` }).href;
  const config = {
    databaseUrl,
    url: URL_,
    name: "Shop",
    siteOrigins: [SITE],
    ownerEmails: [OWNER],
    secret: "s".repeat(40),
    identityKey: IDENTITY_KEY,
    agentKey: AGENT_KEY,
    email: { from: "Shop <feedback@shop.test>", resendKey: "test", smtpUrl: null },
    trustProxy: false,
    sourceUrl: "https://example.com/source",
    production: true,
    hosted: false,
    projectId: "00000000-0000-0000-0000-000000000000",
    ...overrides,
  };
  const mail = [];
  const webhooks = [];
  setWebhookLookup(defaultWebhookLookup);
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (url === "https://api.resend.com/emails") {
      mail.push(JSON.parse(init.body));
      return Response.json({ id: "test" });
    }
    if (String(url).startsWith("https://hooks.")) {
      webhooks.push({ url: String(url), headers: init.headers, raw: init.body, body: JSON.parse(init.body) });
      return new Response("ok", { status: 200 });
    }
    throw new Error(`Unexpected request to ${url}`);
  };
  const app = create(config);
  const sql = postgres(databaseUrl, { max: 1 });

  const request = (path, { ip = "203.0.113.1", ...init } = {}) => app.fetch(new Request(URL_ + path, init), { clientIp: ip });
  const post = (path, fields = {}, { cookie, origin = URL_, ip } = {}) =>
    request(path, {
      method: "POST",
      ip,
      headers: { "content-type": "application/x-www-form-urlencoded", ...(origin ? { origin } : {}), ...(cookie ? { cookie } : {}) },
      body: new URLSearchParams(fields).toString(),
    });
  const get = async (path, cookie) => {
    const response = await request(path, { headers: cookie ? { cookie } : {} });
    return { status: response.status, headers: response.headers, text: await response.text() };
  };
  const send = async (body, { token, origin = SITE, ip } = {}) => {
    const response = await request("/api/feedback", {
      method: "POST",
      ip,
      headers: { "content-type": "application/json", ...(origin ? { origin } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    return { status: response.status, headers: response.headers, body: await response.json() };
  };
  const agent = async (path, { method = "GET", body, key = AGENT_KEY } = {}) => {
    const response = await request(`/api/agent${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const linkFor = (email) => mail.filter((m) => m.to[0] === email).at(-1)?.text.match(/token=([\w-]+)/)?.[1];
  const signIn = async (email) => {
    await post("/sign-in", { email, next: "/" }, { ip: randomIp() });
    const response = await post("/link", { token: linkFor(email) });
    return response.headers.get("set-cookie").split(";")[0];
  };
  const stop = async () => {
    if (globalThis.fetch !== previousFetch) globalThis.fetch = previousFetch;
    setWebhookLookup(null);
    await app.close();
    await sql.end();
    await admin.unsafe(`drop database ${name} with (force)`);
    await admin.end();
  };
  return { app, sql, mail, webhooks, request, post, get, send, agent, linkFor, signIn, stop };
}

export const randomIp = () => `198.51.100.${Math.floor(Math.random() * 250)}:${Math.random()}`;

export function identity(claims = {}, { key = IDENTITY_KEY, header = { alg: "HS256", typ: "JWT" } } = {}) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body = `${part(header)}.${part({ sub: "user-1", email: "anna@people.test", name: "Anna", exp: now + 600, ...claims })}`;
  return `${body}.${createHmac("sha256", key).update(body).digest("base64url")}`;
}

export const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
