import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { isPrivateIp, setWebhookLookup, signWebhook, webhookSecret } from "../dist/create.mjs";
import { defaultWebhookLookup, identity, OWNER, PNG, start, randomIp } from "./helpers.mjs";

let t, owner, member;
before(async () => {
  t = await start();
  owner = await t.signIn(OWNER);
  member = await t.signIn("member@people.test");
});
after(() => t.stop());
const bug = async (body, email = "bo@people.test") => (await t.send({ kind: "bug", body, email, screenshot: PNG }, { ip: randomIp() })).body.number;
const idea = async (title, sub = "user-1") => (await t.send({ kind: "idea", title }, { token: identity({ sub, email: `${sub}@people.test` }), ip: randomIp() })).body.number;

test("only owners who signed in by email can open the inbox", async () => {
  const number = await bug("Secret problem");
  for (const path of ["/inbox", `/inbox/${number}`, `/inbox/${number}/screenshot`]) {
    assert.equal((await t.get(path)).status, 303);
    assert.equal((await t.get(path, member)).status, 403);
    assert.equal((await t.get(path, owner)).status, 200);
  }
  assert.equal((await t.post(`/inbox/${number}/delete`, { scope: "item" }, { cookie: member })).status, 403);
  assert.equal((await t.post(`/inbox/${number}/delete`, { scope: "item" })).status, 303);
  assert.equal((await t.get(`/inbox/${number}`, owner)).status, 200, "nothing was deleted");
  const [name, value] = owner.split("=");
  assert.equal((await t.get("/inbox", `${name}=${value.slice(0, -3)}abc`)).status, 303, "a changed cookie is signed out");
});

test("a host token never gives owner rights", async () => {
  const sent = await t.send({ kind: "bug", body: "I am the owner" }, { token: identity({ sub: "fake", email: OWNER }), ip: randomIp() });
  assert.equal(sent.status, 201);
  assert.equal(sent.headers.get("set-cookie"), null);
});

test("forms from other sites are refused", async () => {
  const number = await idea("Cross site");
  assert.equal((await t.post(`/ideas/${number}/vote`, {}, { cookie: member, origin: "https://evil.test" })).status, 403);
  assert.equal((await t.post(`/inbox/${number}/hidden`, { hidden: "1" }, { cookie: owner, origin: null })).status, 403);
});

test("sign-in links only lead back to this site", async () => {
  for (const [i, next] of ["https://evil.test", "//evil.test", "/\\evil.test", "/\t/evil.test"].entries()) {
    const email = `next${i}@people.test`;
    await t.post("/sign-in", { email, next }, { ip: randomIp() });
    assert.equal((await t.post("/link", { token: t.linkFor(email) })).headers.get("location"), "/");
  }
});

test("people vote once and can take it back", async () => {
  const number = await idea("Keyboard shortcuts");
  assert.match((await t.post(`/ideas/${number}/vote`)).headers.get("location"), /^\/sign-in/);
  const votes = async () => (await t.sql`select count(*)::int as n from frondback.votes v join frondback.items i on i.id = v.item_id where number = ${number}`)[0].n;
  assert.equal(await votes(), 1, "the author's own vote");
  await t.post(`/ideas/${number}/vote`, {}, { cookie: member });
  assert.equal(await votes(), 2);
  await t.post(`/ideas/${number}/vote`, {}, { cookie: member });
  assert.equal(await votes(), 1);
  const report = await bug("Not votable");
  assert.equal((await t.post(`/ideas/${report}/vote`, {}, { cookie: member })).status, 404);
});

test("replies to bugs are emailed, replies to ideas are also public, notes are neither", async () => {
  const report = await bug("Broken filter");
  await t.post(`/inbox/${report}/message`, { kind: "reply", body: "Fixed today" }, { cookie: owner });
  assert.equal(t.mail.at(-1).to[0], "bo@people.test");
  assert.ok(t.mail.at(-1).text.includes("Fixed today"));

  const number = await idea("Bigger buttons");
  const before = t.mail.length;
  await t.post(`/inbox/${number}/message`, { kind: "note", body: "Ask design first" }, { cookie: owner });
  assert.equal(t.mail.length, before);
  await t.post(`/inbox/${number}/message`, { kind: "reply", body: "We like this" }, { cookie: owner });
  const page = await t.get(`/ideas/${number}`);
  assert.ok(page.text.includes("We like this") && !page.text.includes("Ask design first"));
});

test("hiding removes an idea from the board, merging moves its votes and forwards its link", async () => {
  const keep = await idea("Offline mode", "one");
  const duplicate = await idea("Work without internet", "two");
  await t.post(`/inbox/${duplicate}/merge`, { into: String(keep) }, { cookie: owner });
  const [{ n }] = await t.sql`select count(*)::int as n from frondback.votes v join frondback.items i on i.id = v.item_id where number = ${keep}`;
  assert.equal(n, 2);
  assert.equal((await t.get(`/ideas/${duplicate}`)).headers.get("location"), `/ideas/${keep}`);
  assert.equal((await t.post(`/inbox/${keep}/merge`, { into: String(keep) }, { cookie: owner })).status, 400);
  assert.equal((await t.post(`/inbox/${keep}/merge`, { into: String(duplicate) }, { cookie: owner })).status, 400);

  await t.post(`/inbox/${keep}/hidden`, { hidden: "1" }, { cookie: owner });
  assert.equal((await t.get(`/ideas/${keep}`)).status, 404);
  assert.ok(!(await t.get("/")).text.includes("Offline mode"));
});

test("deleting a person removes everything they sent", async () => {
  await bug("Mine one", "gone@people.test");
  const number = await bug("Mine two", "gone@people.test");
  await t.post(`/inbox/${number}/delete`, { scope: "person" }, { cookie: owner });
  const [{ n }] = await t.sql`select (select count(*) from frondback.items where title like 'Mine%')::int + (select count(*) from frondback.people where email = 'gone@people.test')::int as n`;
  assert.equal(n, 0);
});

test("inbox search treats special characters as plain text", async () => {
  await bug("Shows 100% twice");
  const hit = await t.get("/inbox?q=100%25", owner);
  assert.ok(hit.text.includes("Shows 100% twice"));
  assert.ok(!(await t.get("/inbox?q=1%250", owner)).text.includes("Shows 100% twice"));
});

test("another visitor spamming owner sign-in cannot lock the owner out, and extra cookie dots fail", async () => {
  const attackerIp = "198.51.100.77";
  for (let i = 0; i < 5; i++) {
    assert.equal((await t.post("/sign-in", { email: OWNER, next: "/inbox" }, { ip: attackerIp })).status, 200);
  }
  assert.equal((await t.post("/sign-in", { email: OWNER, next: "/inbox" }, { ip: attackerIp })).status, 503);

  const realOwnerRes = await t.post("/sign-in", { email: OWNER, next: "/inbox" }, { ip: "198.51.100.88" });
  assert.equal(realOwnerRes.status, 200);

  assert.equal((await t.get("/inbox", `${owner}.trailing`)).status, 303);
});

test("outbound webhooks reject private hosts/DNS rebinding and sign item.created, item.proposal_created and item.status_changed", async () => {
  for (const priv of [
    "0.0.0.0",
    "10.0.0.5",
    "100.64.0.1",
    "100.127.255.254",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.1",
    "192.168.1.1",
    "::",
    "::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "64:ff9b::127.0.0.1",
  ]) {
    assert.equal(isPrivateIp(priv), true, `expected ${priv} to be private`);
  }
  for (const pub of ["93.184.216.34", "1.1.1.1", "100.63.255.254", "172.32.0.1", "2606:4700:4700::1111"]) {
    assert.equal(isPrivateIp(pub), false, `expected ${pub} to be public`);
  }

  for (const bad of [
    "http://hooks.shop.test/plain",
    "https://localhost/hook",
    "https://sub.localhost/hook",
    "https://printer.local/hook",
    "https://db.internal/hook",
    "https://127.0.0.1/hook",
    "https://0x7f000001/hook",
    "https://100.64.0.1/hook",
    "https://169.254.169.254/meta",
    "https://[::1]/hook",
    "https://[::ffff:127.0.0.1]/hook",
  ]) {
    assert.equal((await t.post("/settings/webhook", { webhook_url: bad }, { cookie: owner })).status, 400, bad);
  }

  // DNS resolving to private/metadata/CGNAT/mapped-IPv6 addresses is rejected on save
  try {
    for (const [resolvedIp, family] of [
      ["127.0.0.1", 4],
      ["169.254.169.254", 4],
      ["100.64.10.20", 4],
      ["::ffff:127.0.0.1", 6],
      ["fe80::1", 6],
    ]) {
      setWebhookLookup(async () => [{ address: resolvedIp, family }]);
      const res = await t.post("/settings/webhook", { webhook_url: "https://hooks.nip-io.test/hook" }, { cookie: owner });
      assert.equal(res.status, 400, `DNS resolving to ${resolvedIp} must be rejected`);
    }

    // TOCTOU DNS rebinding: host resolves to public IP at save time, then rebinds to 169.254.169.254 at dispatch time
    let rebindNow = false;
    setWebhookLookup(async () =>
      rebindNow ? [{ address: "169.254.169.254", family: 4 }] : [{ address: "93.184.216.34", family: 4 }],
    );
    assert.equal(
      (await t.post("/settings/webhook", { webhook_url: "https://hooks.rebind.test/events" }, { cookie: owner })).status,
      303,
    );
    rebindNow = true;
    const hooksBeforeRebind = t.webhooks.length;
    await bug("Should not reach rebound metadata IP");
    assert.equal(t.webhooks.length, hooksBeforeRebind, "rebound private IP blocked at dispatch time");
  } finally {
    setWebhookLookup(defaultWebhookLookup);
  }

  const saved = await t.post("/settings/webhook", { webhook_url: "https://hooks.shop.test/events" }, { cookie: owner });
  assert.equal(saved.status, 303);

  const before = t.webhooks.length;
  const num = await bug("Webhook bug report");
  await t.agent(`/items/${num}`, { method: "PATCH", body: { labels: ["billing"], suggest: { status: "in_progress", reason: "Investigating" } } });
  await t.post(`/inbox/${num}/proposal`, { action: "approve" }, { cookie: owner });

  const events = t.webhooks.slice(before);
  assert.deepEqual(events.map((e) => e.body.event), ["item.created", "item.proposal_created", "item.status_changed"]);
  assert.equal(events[2].body.item.previous_status, "open");
  assert.equal(events[2].body.item.status, "in_progress");

  // Verify HMAC-SHA256 signature header matches payload and derived secret.
  const first = events[0];
  const ts = Number(first.headers["x-frondback-timestamp"]);
  assert.equal(first.headers["x-frondback-signature"], signWebhook(webhookSecret(t.app.config), ts, first.raw));

  // Turn webhook off again so later tests stay quiet.
  assert.equal((await t.post("/settings/webhook", { webhook_url: "" }, { cookie: owner })).status, 303);
});

test("inbox filters by Needs your yes and label, and exports safe CSV and JSON for owners only", async () => {
  const plain = await bug("Unlabeled layout glitch");
  const tagged = await bug("=SUM(1,2) formula title\nInvoice rounding");
  await t.agent(`/items/${tagged}`, { method: "PATCH", body: { labels: ["invoices"], suggest: { status: "planned" } } });

  const proposalsHtml = (await t.get("/inbox?view=proposals", owner)).text;
  assert.ok(proposalsHtml.includes("formula title") && !proposalsHtml.includes("Unlabeled layout glitch"));

  const labeledHtml = (await t.get("/inbox?label=invoices", owner)).text;
  assert.ok(labeledHtml.includes("formula title") && !labeledHtml.includes("Unlabeled layout glitch"));
  assert.ok(plain > 0);

  // Non-owners cannot export.
  assert.equal((await t.get("/inbox/export.json")).status, 303);
  assert.equal((await t.get("/inbox/export.csv", member)).status, 403);

  const jsonExport = await t.get("/inbox/export.json?label=invoices", owner);
  assert.equal(jsonExport.status, 200);
  const parsed = JSON.parse(jsonExport.text);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].number, tagged);

  const csvExport = await t.get("/inbox/export.csv?label=invoices", owner);
  assert.equal(csvExport.status, 200);
  assert.match(csvExport.headers.get("content-type"), /^text\/csv/);
  assert.ok(csvExport.text.includes("'=SUM(1,2) formula title"), "spreadsheet formula prefix is neutralized");
});
