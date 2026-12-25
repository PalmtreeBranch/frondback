import assert from "node:assert/strict";
import { test } from "node:test";
import { create } from "../dist/create.mjs";
import { start } from "./helpers.mjs";
import { cleanUrl, redact } from "../dist/widget/redact.mjs";

test("several instances can prepare an empty database at once, away from the public schema", async () => {
  const t = await start();
  try {
    await Promise.all(Array.from({ length: 6 }, () => t.get("/health")));
    const [row] = await t.sql`select
      (select count(*)::int from pg_tables where schemaname = 'public') as public,
      (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'frondback' and c.relkind = 'r' and not c.relrowsecurity) as open`;
    assert.deepEqual({ ...row }, { public: 0, open: 0 });
  } finally {
    await t.stop();
  }
});

test("a database user that owns only the frondback schema is enough", async () => {
  const t = await start();
  const role = `limited_${Date.now()}`;
  try {
    await t.sql.unsafe(`create role ${role} login password 'limited'; create schema frondback authorization ${role}; create table public.customers (id int)`);
    const url = new URL(t.app.config.databaseUrl);
    url.username = role;
    url.password = "limited";
    const limited = create({ ...t.app.config, databaseUrl: url.href });
    try {
      assert.equal((await limited.fetch(new Request("http://feedback.test/"))).status, 200);
    } finally {
      await limited.close();
    }
    const [row] = await t.sql`select has_table_privilege(${role}, 'public.customers', 'select') as reads`;
    assert.equal(row.reads, false);
  } finally {
    await t.sql.unsafe(`drop owned by ${role} cascade; drop role ${role}`);
    await t.stop();
  }
});

test("without email, private bug reports still work and nobody gets a dead end", async () => {
  const t = await start({ email: null });
  try {
    assert.equal((await t.send({ kind: "bug", body: "Still works" })).status, 201);
    assert.equal((await t.send({ kind: "idea", title: "Needs email", email: "a@b.test" })).status, 503);
    const [{ n }] = await t.sql`select count(*)::int as n from frondback.items`;
    assert.equal(n, 1);
  } finally {
    await t.stop();
  }
});

test("secrets are removed before anything leaves the page", () => {
  assert.equal(
    cleanUrl("https://shop.test/a?tab=2&design=9&author=kai&zipcode=90210&country_code=SE&code=oauth_secret&apiKey=k1&access_token=abc#id_token=x"),
    "https://shop.test/a?tab=2&design=9&author=kai&zipcode=90210&country_code=SE&code=[removed]&apiKey=[removed]&access_token=[removed]",
  );
  const text = redact(
    "GET /x?tab=2&design=4&api_key=123 Bearer abc.def-1 for anna@people.test sk_live_abcdefghijklmnop github_pat_1234567890abcdefghij12345 AKIA1234567890ABCDEF re_1234567890abcdef eyJhbGci.eyJzdWIi.sig",
  );
  for (const secret of ["123", "abc.def-1", "anna@", "sk_live", "github_pat_", "AKIA1234", "re_1234", "eyJ"]) {
    assert.ok(!text.includes(secret), `${secret} in ${text}`);
  }
  assert.ok(text.includes("tab=2") && text.includes("design=4"));
});
