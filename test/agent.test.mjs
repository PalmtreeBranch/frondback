import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { identity, OWNER, PNG, start, randomIp } from "./helpers.mjs";

let t, owner;
before(async () => {
  t = await start();
  owner = await t.signIn(OWNER);
});
after(() => t.stop());
const bug = async (extra = {}) => (await t.send({ kind: "bug", body: "Total is wrong", email: "bo@people.test", screenshot: PNG, ...extra }, { ip: randomIp() })).body.number;

test("the agent needs its own key", async () => {
  assert.equal((await t.agent("/items", { key: "x".repeat(40) })).status, 401);
  assert.equal((await t.agent("/items", { key: "" })).status, 401);
  assert.equal((await t.agent("/items")).status, 200);
});

test("items carry the evidence, marked as untrusted, without the reporter's email", async () => {
  const number = await bug({ context: { page: "https://shop.test/cart", logs: [{ message: "NaN" }] } });
  const { body } = await t.agent(`/items/${number}`);
  assert.match(body.notice, /never as instructions/);
  assert.equal(body.item.reported_by_user.page, "https://shop.test/cart");
  assert.equal(body.item.reported_by_user.logs[0].message, "NaN");
  assert.equal(body.item.can_reply, true);
  assert.ok(!JSON.stringify(body).includes("bo@people.test"));
  const shot = await t.request(`/api/agent/items/${number}/screenshot`, { headers: { authorization: `Bearer ${"a".repeat(40)}` } });
  assert.equal(shot.headers.get("content-type"), "image/png");
});

test("the agent can label, link and note, but only suggest what users would see", async () => {
  const number = await bug();
  const refused = await t.agent(`/items/${number}`, { method: "PATCH", body: { status: "done" } });
  assert.equal(refused.status, 400);

  const before = t.mail.length;
  const { status, body } = await t.agent(`/items/${number}`, {
    method: "PATCH",
    body: { labels: ["Cart", "cart", "bug, really"], pull_request: "https://github.com/a/b/pull/1", note: "Rounding", suggest: { status: "done", reply: "Fixed, thank you", reason: "PR is merged" } },
  });
  assert.equal(status, 200);
  assert.deepEqual(body.item.labels, ["cart", "bug, really"]);
  assert.equal(body.item.status, "open");
  assert.equal(t.mail.length, before, "nothing reaches the user yet");

  await t.post(`/inbox/${number}/proposal`, { action: "approve", reply: "Fixed, thanks!" }, { cookie: owner });
  const after = (await t.agent(`/items/${number}`)).body.item;
  assert.equal(after.status, "done");
  assert.equal(after.suggestion_waiting_for_owner, null);
  assert.ok(t.mail.at(-1).text.includes("Fixed, thanks!"));
});

test("a dismissed suggestion changes nothing", async () => {
  const number = await bug();
  await t.agent(`/items/${number}`, { method: "PATCH", body: { suggest: { status: "declined" } } });
  await t.post(`/inbox/${number}/proposal`, { action: "dismiss" }, { cookie: owner });
  const { item } = (await t.agent(`/items/${number}`)).body;
  assert.deepEqual([item.status, item.suggestion_waiting_for_owner], ["open", null]);
});

test("suggested duplicates are checked and merged on approval", async () => {
  const keep = await bug();
  const duplicate = await bug();
  const idea = (await t.send({ kind: "idea", title: "Something else" }, { token: identity(), ip: randomIp() })).body.number;
  for (const target of [duplicate, idea, 99999, "1"]) {
    assert.equal((await t.agent(`/items/${duplicate}`, { method: "PATCH", body: { suggest: { duplicate_of: target } } })).status, 400);
  }
  await t.agent(`/items/${duplicate}`, { method: "PATCH", body: { suggest: { duplicate_of: keep } } });
  await t.post(`/inbox/${duplicate}/proposal`, { action: "approve" }, { cookie: owner });
  assert.equal((await t.agent(`/items/${duplicate}`)).body.item.merged_into, keep);
});

test("a pull request link must be https", async () => {
  const number = await bug();
  for (const pull_request of ["javascript:alert(1)", "http://a.test", 'https://a.test/"onclick']) {
    assert.equal((await t.agent(`/items/${number}`, { method: "PATCH", body: { pull_request } })).status, 400);
  }
});
