import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { identity, PNG, start } from "./helpers.mjs";

const HOME = "http://frond.test";
let t;
before(async () => {
  t = await start({ hosted: true, url: HOME });
});
after(() => t.stop());

const call = (url, { method = "GET", fields, json, headers = {}, cookie, ip = String(Math.random()) } = {}) =>
  t.app.fetch(
    new Request(url, {
      method: fields || json ? "POST" : method,
      headers: { ...(fields ? { origin: new URL(url).origin } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: fields ? new URLSearchParams(fields) : json ? JSON.stringify(json) : undefined,
    }),
    { clientIp: ip },
  );
const lastMail = (to) => t.mail.filter((mail) => mail.to[0] === to).at(-1);
const openLink = async (to) => {
  const url = new URL(lastMail(to).text.match(/http:\S+\/link\?token=[\w-]+/)[0]);
  const response = await call(`${url.origin}/link`, { fields: { token: url.searchParams.get("token") } });
  return { response, base: url.origin, cookie: response.headers.get("set-cookie")?.split(";")[0] };
};
const project = async (name, email, site) => {
  const started = await call(`${HOME}/start`, { fields: { name, site, email } });
  assert.equal(started.status, 200, await started.text());
  const { response, ...rest } = await openLink(email);
  assert.equal(response.headers.get("location"), "/settings?notice=welcome");
  return rest;
};
const keysOf = async ({ base, cookie }) => {
  const page = await (await call(`${base}/settings/code`, { fields: {}, cookie })).text();
  const code = page.match(/setup code is ([\w-]+)/)[1];
  const answer = await call(`${base}/api/connect`, { method: "POST", headers: { authorization: `Bearer ${code}` } });
  return { code, status: answer.status, env: Object.fromEntries((await answer.text()).trim().split("\n").map((line) => line.split("="))) };
};
const send = (base, body, headers = {}) => call(`${base}/api/feedback`, { json: body, headers: { origin: "http://localhost:5173", "content-type": "application/json", ...headers } });

test("a project exists only after its owner opens the emailed link", async () => {
  const home = await (await call(HOME)).text();
  assert.match(home, /Feedback your agent can fix/);
  await call(`${HOME}/start`, { fields: { name: "Early Bird", site: "early.test", email: "early@people.test" } });
  assert.doesNotMatch(lastMail("early@people.test").text.replace(/http\S+/g, ""), /Early/);
  assert.equal((await call("http://early-bird.frond.test/")).status, 404);
  assert.equal((await call("http://early-bird.frond.test/widget.js")).status, 404);
  assert.equal((await send("http://early-bird.frond.test", { kind: "bug", body: "Too soon" })).status, 404);
  await openLink("early@people.test");
  assert.equal((await call("http://early-bird.frond.test/")).status, 200);
  assert.equal((await call("http://nobody.frond.test/")).status, 404);
  assert.equal((await call("http://early-bird.elsewhere.test/")).status, 404);
});

test("the setup code gives the keys once, and they work", async () => {
  const shop = await project("Key Shop", "key@people.test", "keyshop.test");
  const { code, env } = await keysOf(shop);
  assert.equal(env.FRONDBACK_URL, shop.base);
  assert.equal((await call(`${shop.base}/api/connect`, { method: "POST", headers: { authorization: `Bearer ${code}` } })).status, 401);
  // A setup code isn't a sign-in link.
  const page = await (await call(`${shop.base}/settings/code`, { fields: {}, cookie: shop.cookie })).text();
  const unused = page.match(/setup code is ([\w-]+)/)[1];
  assert.equal((await call(`${shop.base}/link`, { fields: { token: unused } })).status, 400);
  assert.equal((await call(`${shop.base}/api/connect`, { method: "POST", headers: { authorization: `Bearer ${unused}` } })).status, 200);

  const token = identity({ sub: "9", email: "member@people.test" }, { key: env.FRONDBACK_IDENTITY_KEY });
  assert.equal((await send(shop.base, { kind: "idea", title: "Signed idea" }, { authorization: `Bearer ${token}` })).status, 201);
  const agent = { authorization: `Bearer ${env.FRONDBACK_AGENT_KEY}` };
  assert.equal((await call(`${shop.base}/api/agent/items`, { headers: agent })).status, 200);

  await call(`${shop.base}/settings/keys`, { fields: {}, cookie: shop.cookie });
  assert.equal((await call(`${shop.base}/api/agent/items`, { headers: agent })).status, 401);
  assert.equal((await send(shop.base, { kind: "bug", body: "Old key" }, { authorization: `Bearer ${token}` })).status, 401);
});

test("one project can't see or change anything in another", async () => {
  const a = await project("Alpha", "a@people.test", "alpha.test");
  const b = await project("Beta", "b@people.test", "beta.test");
  const keysA = (await keysOf(a)).env;
  const keysB = (await keysOf(b)).env;
  assert.notEqual(keysA.FRONDBACK_AGENT_KEY, keysB.FRONDBACK_AGENT_KEY);
  assert.notEqual(keysA.FRONDBACK_IDENTITY_KEY, keysB.FRONDBACK_IDENTITY_KEY);

  const signed = (key, email = "same@people.test") => ({ authorization: `Bearer ${identity({ sub: "1", email }, { key })}` });
  await send(b.base, { kind: "bug", body: "Beta secret bug", email: "same@people.test", screenshot: PNG });
  await send(b.base, { kind: "idea", title: "Beta idea" }, signed(keysB.FRONDBACK_IDENTITY_KEY));
  // Both count from 1, and the same person exists in both.
  assert.equal((await (await send(a.base, { kind: "bug", body: "Alpha bug" })).json()).number, 1);

  const read = async (path, options) => {
    const response = await call(a.base + path, options);
    return `${response.status} ${await response.text()}`;
  };
  const owner = { cookie: a.cookie };
  const agent = { headers: { authorization: `Bearer ${keysA.FRONDBACK_AGENT_KEY}` } };
  for (const [path, options] of [["/", owner], ["/inbox", owner], ["/inbox?q=Beta", owner], ["/inbox/2", owner], ["/ideas/2", owner], ["/inbox/1", owner], ["/api/agent/items", agent], ["/api/agent/items/2", agent]]) {
    assert.doesNotMatch(await read(path, options), /Beta (secret|idea)/, path);
  }
  assert.match(await read("/inbox/1/screenshot", owner), /^404/);

  // A session, a key or a token from Alpha is worth nothing on Beta.
  assert.equal((await call(`${b.base}/inbox`, owner)).status, 303);
  assert.equal((await call(`${b.base}/settings`, owner)).status, 303);
  assert.equal((await call(`${b.base}/api/agent/items`, agent)).status, 401);
  assert.equal((await send(b.base, { kind: "bug", body: "Forged" }, signed(keysA.FRONDBACK_IDENTITY_KEY))).status, 401);

  // Writes aimed at Beta's numbers stop at Alpha's door.
  for (const [action, fields] of [["status", { status: "done" }], ["hidden", { hidden: "1" }], ["delete", { scope: "person" }], ["message", { kind: "note", body: "hi" }]]) {
    assert.equal((await call(`${a.base}/inbox/2/${action}`, { fields, cookie: a.cookie })).status, 404, action);
  }
  assert.equal((await call(`${a.base}/ideas/2/vote`, { fields: {}, cookie: a.cookie })).status, 404);
  await call(`${a.base}/inbox/1/merge`, { fields: { into: "2" }, cookie: a.cookie });

  // Deleting someone in Alpha leaves the same person in Beta.
  const own = await (await send(a.base, { kind: "bug", body: "Mine here too", email: "same@people.test" })).json();
  await call(`${a.base}/inbox/${own.number}/delete`, { fields: { scope: "person" }, cookie: a.cookie });
  // A sign-in link works only where it was made.
  await call(`${b.base}/sign-in`, { fields: { email: "b@people.test" } });
  const token = lastMail("b@people.test").text.match(/token=([\w-]+)/)[1];
  assert.equal((await call(`${a.base}/link`, { fields: { token } })).status, 400);
  assert.equal((await call(`${b.base}/link`, { fields: { token } })).status, 303);

  const beta = await t.sql`select i.number, i.status, i.hidden, i.merged_into from frondback.items i join frondback.projects p on p.id = i.project_id where p.slug = 'beta' order by 1`;
  assert.deepEqual(beta.map((row) => ({ ...row })), [
    { number: 1, status: "open", hidden: false, merged_into: null },
    { number: 2, status: "open", hidden: false, merged_into: null },
  ]);

  // Deleting a project takes only its own data.
  await call(`${a.base}/settings/delete`, { fields: { confirm: "alpha" }, cookie: a.cookie });
  assert.equal((await call(a.base)).status, 404);
  assert.equal((await t.sql`select count(*)::int as n from frondback.items i join frondback.projects p on p.id = i.project_id where p.slug = 'beta'`)[0].n, 2);
});

test("settings change who may send and who may read", async () => {
  const c = await project("Gamma", "c@people.test", "www.gamma.test");
  const from = (origin) => send(c.base, { kind: "bug", body: "Hello there" }, { origin });
  assert.equal((await from("https://gamma.test")).status, 201);
  assert.equal((await from("https://other.test")).status, 403);
  const save = (fields) => call(`${c.base}/settings/project`, { fields: { name: "Gamma", sites: "gamma.test", owners: "c@people.test", ...fields }, cookie: c.cookie });
  assert.equal((await save({ owners: "someone@people.test" })).status, 400);
  assert.equal((await save({ sites: "not a site" })).status, 400);
  assert.equal((await save({ name: "Visit https://spam.test" })).status, 400);
  assert.equal((await save({ sites: "gamma.test\nother.test", owners: "c@people.test\nnew@people.test" })).status, 303);
  assert.equal((await from("https://other.test")).status, 201);
  // Someone who was only listed gets no mail until they have signed in.
  assert.equal(lastMail("new@people.test"), undefined);
  assert.ok(lastMail("c@people.test").subject.startsWith("Bug"));
  await call(`${c.base}/sign-in`, { fields: { email: "new@people.test" } });
  const { cookie } = await openLink("new@people.test");
  assert.equal((await call(`${c.base}/inbox`, { cookie })).status, 200);
  await from("https://gamma.test");
  assert.ok(lastMail("new@people.test").subject.startsWith("Bug"));
});

test("finding your inbox never tells who has one", async () => {
  await project("Delta", "d@people.test", "delta.test");
  const known = await (await call(`${HOME}/find`, { fields: { email: "d@people.test" } })).text();
  const unknown = await (await call(`${HOME}/find`, { fields: { email: "x@people.test" } })).text();
  assert.equal(known.replaceAll("d@people.test", ""), unknown.replaceAll("x@people.test", ""));
  assert.match(lastMail("d@people.test").text, /delta\.frond\.test\/inbox/);
  assert.equal(lastMail("x@people.test"), undefined);
});

test("a self-hosted install supports setup codes and key copying without exposing hosted project deletion", async () => {
  const own = await start();
  const cookie = await own.signIn("owner@shop.test");
  const settingsHtml = (await own.get("/settings", cookie)).text;
  assert.match(settingsHtml, /connect\.md/);
  assert.match(settingsHtml, /Copy agent key/);
  assert.doesNotMatch(settingsHtml, /Delete project|Replace both keys/);
  assert.equal((await own.post("/settings/delete", { confirm: "Shop" }, { cookie })).status, 404);
  assert.match((await own.get("/connect.md")).text, /http:\/\/feedback\.test\/widget\.js/);
  assert.equal((await own.request("/api/connect", { method: "POST" })).status, 401);

  const codePage = await (await own.post("/settings/code", {}, { cookie })).text();
  const code = codePage.match(/setup code is ([\w-]+)/)[1];
  const connected = await own.request("/api/connect", { method: "POST", headers: { authorization: `Bearer ${code}` } });
  assert.equal(connected.status, 200);
  assert.match(await connected.text(), /FRONDBACK_AGENT_KEY=/);
  assert.equal((await own.request("/api/connect", { method: "POST", headers: { authorization: `Bearer ${code}` } })).status, 401);
  await own.stop();
});

test("container healthchecks on 127.0.0.1 succeed in hosted mode and visitor mail caps do not lock owners out", async () => {
  const localHealth = await call("http://127.0.0.1:3000/health");
  assert.equal(localHealth.status, 200);
  assert.deepEqual(await localHealth.json(), { ok: true, database: true, email: true, hosted: true });
  assert.equal((await call("http://nobody.frond.test/health")).status, 404);

  const p = await project("Quota Shop", "quota-owner@people.test", "quotashop.test");
  const slugRow = (await t.sql`select id from frondback.projects where slug = 'quota-shop'`)[0];
  // Exhaust visitor daily mail cap and global visitor link cap for this project.
  await t.sql`
    insert into frondback.limits (key, count, resets_at) values
      (${`${slugRow.id}:mail`}, 100, now() + interval '1 day'),
      (${`${slugRow.id}:link:all`}, 200, now() + interval '1 hour')`;
  assert.equal((await send(p.base, { kind: "idea", title: "Blocked visitor idea", email: "v@people.test" })).status, 503);

  // Owner sign-in still succeeds despite exhausted visitor mail and link pools.
  const signInRes = await call(`${p.base}/sign-in`, { fields: { email: "quota-owner@people.test" } });
  assert.equal(signInRes.status, 200);
  assert.ok(lastMail("quota-owner@people.test").text.includes("/link?token="));
});

test("pro plans unlock custom domains and white-label branding in hosted mode", async () => {
  const pro = await project("Pro Cloud", "pro@people.test", "procloud.test");
  await t.sql`update frondback.projects set plan = 'pro', updated_at = clock_timestamp() where slug = 'pro-cloud'`;

  const saved = await call(`${pro.base}/settings/project`, {
    fields: {
      name: "Pro Cloud",
      sites: "procloud.test\n*-proteam.vercel.app",
      owners: "pro@people.test",
      custom_domain: "feedback.procloud.test",
    },
    cookie: pro.cookie,
  });
  assert.equal(saved.status, 303);

  // Requests routed via the custom domain work, hide OSS footer branding, and accept wildcard preview origins.
  const boardRes = await call("http://feedback.procloud.test/");
  assert.equal(boardRes.status, 200);
  const boardText = await boardRes.text();
  assert.match(boardText, /What should Pro Cloud do next\?/);
  assert.doesNotMatch(boardText, /Runs on <a[^>]*>Frondback<\/a>/);

  const previewSend = await call("http://feedback.procloud.test/api/feedback", {
    json: { kind: "bug", body: "Preview deploy bug report" },
    headers: { origin: "https://app-git-branch-proteam.vercel.app", "content-type": "application/json" },
  });
  assert.equal(previewSend.status, 201);
});
