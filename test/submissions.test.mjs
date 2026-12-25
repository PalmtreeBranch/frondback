import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { identity, OWNER, PNG, SITE, start, randomIp } from "./helpers.mjs";

let t;
before(async () => (t = await start()));
after(() => t.stop());
const fresh = () => ({ ip: randomIp() });

test("a signed-out visitor can report a bug, and it stays private", async () => {
  const sent = await t.send(
    { kind: "bug", body: "Checkout spins forever\nOnly on my phone", email: "bo@people.test", screenshot: PNG, context: { page: "https://shop.test/pay", logs: [{ level: "error", message: "TypeError: x" }] } },
    fresh(),
  );
  assert.equal(sent.status, 201);
  assert.equal(sent.body.state, "received");
  assert.equal(sent.headers.get("access-control-allow-origin"), SITE);

  const board = await t.get("/");
  assert.ok(!board.text.includes("Checkout spins"));
  assert.equal((await t.get(`/ideas/${sent.body.number}`)).status, 404);
  assert.equal(t.mail.at(-1).to[0], OWNER);

  const [item] = await t.sql`select title, body, verified, context from frondback.items where number = ${sent.body.number}`;
  assert.deepEqual([item.title, item.body, item.verified], ["Checkout spins forever", "Only on my phone", false]);
  assert.equal(item.context.logs[0].message, "TypeError: x");
});

test("an idea from an unknown visitor waits for the emailed link", async () => {
  const sent = await t.send({ kind: "idea", title: "Dark mode please", email: "cy@people.test" }, fresh());
  assert.equal(sent.body.state, "confirm_email");
  assert.ok(!(await t.get("/")).text.includes("Dark mode please"));

  const token = t.linkFor("cy@people.test");
  const opened = await t.get(`/link?token=${token}`);
  assert.equal(opened.status, 200);
  assert.ok(opened.text.includes("Post your idea"));
  assert.ok(!(await t.get("/")).text.includes("Dark mode please"), "opening the link alone must not publish");

  const confirmed = await t.post("/link", { token });
  assert.equal(confirmed.status, 303);
  const board = await t.get("/");
  assert.ok(board.text.includes("Dark mode please"));
  assert.ok(!board.text.includes("cy@people.test"));
  assert.equal((await t.post("/link", { token })).status, 400, "a link works once");
  assert.equal((await t.get(`/link?token=${token}`)).status, 400);
});

test("a signed-in user of the site posts an idea straight away", async () => {
  const sent = await t.send({ kind: "idea", title: "Export to CSV", name: "Anna K" }, { token: identity(), ...fresh() });
  assert.equal(sent.body.state, "received");
  const page = await t.get(`/ideas/${sent.body.number}`);
  assert.ok(page.text.includes("Export to CSV") && page.text.includes("Anna K"));
  assert.ok(!page.text.includes("anna@people.test"));
});

test("context, logs and screenshots are never kept with an idea", async () => {
  const sent = await t.send(
    { kind: "idea", title: "Private things", screenshot: PNG, context: { page: "https://shop.test/a", logs: [{ message: "secret log" }] } },
    { token: identity(), ...fresh() },
  );
  const [row] = await t.sql`select context, (select count(*)::int from frondback.screenshots s where s.item_id = i.id) as shots from frondback.items i where number = ${sent.body.number}`;
  assert.deepEqual([row.context, row.shots], [{}, 0]);
});

test("a numbered user is the same person as a number and as text", async () => {
  for (const sub of [4182, "4182"]) {
    const sent = await t.send({ kind: "bug", body: "Hello there" }, { token: identity({ sub, email: "numbered@people.test" }), ...fresh() });
    assert.equal(sent.status, 201);
  }
  const rows = await t.sql`select email from frondback.people where external_id = '4182'`;
  assert.equal(rows.length, 1);
});

test("identity tokens that are forged, expired, endless or unsigned are refused", async () => {
  const now = Math.floor(Date.now() / 1000);
  const none = (() => {
    const part = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
    return `${part({ alg: "none" })}.${part({ sub: "x", exp: now + 60 })}.`;
  })();
  for (const token of [
    identity({}, { key: "wrong".repeat(10) }),
    identity({ exp: now - 1 }),
    identity({ exp: now + 90 * 86400 }),
    identity({ exp: undefined }),
    identity({}, { header: { alg: "none" } }),
    none,
    "garbage",
  ]) {
    assert.equal((await t.send({ kind: "bug", body: "Hello there" }, { token, ...fresh() })).status, 401);
  }
});

test("a user's new email is picked up, but never taken from someone else", async () => {
  await t.send({ kind: "bug", body: "First one" }, { token: identity({ sub: "mover", email: "old@people.test" }), ...fresh() });
  await t.send({ kind: "bug", body: "Second one" }, { token: identity({ sub: "mover", email: "new@people.test" }), ...fresh() });
  await t.send({ kind: "bug", body: "Third one" }, { token: identity({ sub: "mover", email: "bo@people.test" }), ...fresh() });
  const rows = await t.sql`select email from frondback.people where external_id = 'mover'`;
  assert.deepEqual(rows.map((r) => r.email), ["new@people.test"]);
});

test("other sites and requests without an origin can't submit", async () => {
  assert.equal((await t.send({ kind: "bug", body: "Hello there" }, { origin: "https://evil.test", ...fresh() })).status, 403);
  assert.equal((await t.send({ kind: "bug", body: "Hello there" }, { origin: null, ...fresh() })).status, 403);
});

test("bad input gets a clear answer", async () => {
  for (const body of [null, {}, { kind: "bug", body: "" }, { kind: "praise", body: "Nice work" }, { kind: "bug", body: "Hello there", email: "nope" }, { kind: "idea", title: "No email here" }]) {
    const sent = await t.send(body, fresh());
    assert.equal(sent.status, 400, JSON.stringify(body));
    assert.ok(sent.body.error);
  }
  for (const screenshot of ["data:image/svg+xml;base64,PHN2Zz4=", `data:image/png;base64,${Buffer.from("<script>").toString("base64")}`]) {
    assert.equal((await t.send({ kind: "bug", body: "Hello there", screenshot }, fresh())).status, 400);
  }
  assert.equal((await t.send({ kind: "bug", body: "Hello there", website: "spam.test" }, fresh())).body.number, 0);
});

test("one visitor can't flood the inbox", async () => {
  const ip = "2001:db8:1:2::1";
  for (let i = 0; i < 15; i++) assert.equal((await t.send({ kind: "bug", body: `Report ${i}` }, { ip })).status, 201);
  assert.equal((await t.send({ kind: "bug", body: "One more" }, { ip })).status, 429);
  assert.equal((await t.send({ kind: "bug", body: "One more" }, { ip: "2001:db8:1:2:ffff::9" })).status, 429, "same IPv6 network");
  assert.equal((await t.send({ kind: "bug", body: "Someone else" }, { ip: "2001:db8:1:3::1" })).status, 201);
});

test("text people write is shown as text", async () => {
  const sent = await t.send({ kind: "idea", title: "<img src=x onerror=alert(1)>", body: "<script>alert(1)</script>" }, { token: identity(), ...fresh() });
  for (const path of ["/", `/ideas/${sent.body.number}`]) {
    const { text, headers } = await t.get(path);
    assert.ok(!text.includes("<img src=x") && !text.includes("<script>alert"));
    assert.match(headers.get("content-security-policy"), /default-src 'none'/);
  }
});

test("the product can say where a form was opened and add facts", async () => {
  const context = { source: "Settings", question: "How was it?", details: { order: 2041, plan: "pro", nested: { a: 1 } }, page: "https://shop.test/x", logs: [{ level: "error", message: "Boom", at: "" }] };
  const comment = await t.send({ kind: "comment", body: "Good, thanks", context });
  assert.equal(comment.status, 201);
  const idea = await t.send({ kind: "idea", title: "More of that", context }, { token: identity() });
  const rows = await t.sql`select kind, context from frondback.items where number = any (${[comment.body.number, idea.body.number]}) order by number`;
  assert.deepEqual(rows[0].context.details, { order: "2041", plan: "pro" });
  assert.equal(rows[0].context.question, "How was it?");
  assert.deepEqual(rows[1].context, { source: "Settings" });
  // A comment is private.
  assert.equal((await t.get(`/ideas/${comment.body.number}`)).status, 404);
  assert.doesNotMatch((await t.get("/")).text, /Good, thanks/);
});

test("unverified emails stay separate from verified users, and duplicate external_id emails do not misattribute", async () => {
  const ownerCookie = await t.signIn(OWNER);
  const aliceIdea = await t.send(
    { kind: "idea", title: "Alice verified idea" },
    { token: identity({ sub: "alice-1", email: "alice@people.test", name: "Alice" }), ...fresh() },
  );
  assert.equal(aliceIdea.status, 201);

  // An unauthenticated stranger types Alice's email on a spam bug; deleting that person only removes the unverified records.
  const spoofed = await t.send({ kind: "bug", body: "Spoofed spam bug", email: "alice@people.test" }, fresh());
  assert.equal(spoofed.status, 201);
  await t.post(`/inbox/${spoofed.body.number}/delete`, { scope: "person" }, { cookie: ownerCookie });
  assert.equal((await t.get(`/ideas/${aliceIdea.body.number}`)).status, 200, "Alice's verified idea remains intact");

  // Another authenticated account claiming Alice's email gets its own person row instead of Alice's.
  const bobBug = await t.send(
    { kind: "bug", body: "Bob report with stale shared email" },
    { token: identity({ sub: "bob-2", email: "alice@people.test", name: "Bob" }), ...fresh() },
  );
  assert.equal(bobBug.status, 201);
  const [aliceRow] = await t.sql`select id from frondback.people where external_id = 'alice-1'`;
  const [bobRow] = await t.sql`select id, email, name from frondback.people where external_id = 'bob-2'`;
  assert.ok(aliceRow && bobRow && aliceRow.id !== bobRow.id);
  assert.equal(bobRow.name, "Bob");
  assert.equal(bobRow.email, null);
});

test("multi-line reports with short greetings succeed, server redacts raw context, and IP ports share one bucket", async () => {
  const greeted = await t.send(
    {
      kind: "bug",
      body: "Hi\nThe checkout button fails on iOS\nHappens after tapping Apple Pay",
      context: {
        page: "https://shop.test/pay?design=14&author=kai&access_token=topsecret",
        details: { keyNote: "Bearer secret-jwt-value" },
        logs: [{ level: "error", message: "Token github_pat_1234567890abcdefghij12345 leaked" }],
      },
    },
    fresh(),
  );
  assert.equal(greeted.status, 201);
  const [saved] = await t.sql`select title, body, context from frondback.items where number = ${greeted.body.number}`;
  assert.equal(saved.title, "Hi The checkout button fails on iOS");
  assert.equal(saved.body, "Happens after tapping Apple Pay");
  assert.equal(saved.context.page, "https://shop.test/pay?design=14&author=kai&access_token=%5Bremoved%5D".replace("%5Bremoved%5D", "[removed]"));
  assert.ok(!JSON.stringify(saved.context).includes("topsecret") && !JSON.stringify(saved.context).includes("github_pat_"));

  for (let i = 0; i < 15; i++) {
    assert.equal((await t.send({ kind: "bug", body: `Port report ${i}` }, { ip: `203.0.113.99:${20000 + i}` })).status, 201);
  }
  assert.equal((await t.send({ kind: "bug", body: "Mapped IPv4 with port" }, { ip: "::ffff:203.0.113.99:44321" })).status, 429);
});
