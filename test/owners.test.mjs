import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { identity, OWNER, PNG, start, randomIp } from "./helpers.mjs";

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
