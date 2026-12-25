import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { create, parseDatabaseConfig, readConfig } from "../dist/create.mjs";
import { PNG, SITE, start } from "./helpers.mjs";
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

test("zero-config DATA_DIR persists FRONDBACK_SECRET, auto-derives keys, and normalizes Supabase pooler URLs", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "frondback-data-"));
  try {
    const first = readConfig({
      POSTGRES_URL: "postgres://postgres.proj:pw@aws-0-eu-north-1.pooler.supabase.com:6543/postgres?pgbouncer=true&supa=base-pooler.x",
      DATA_DIR: dataDir,
      FRONDBACK_URL: "https://feedback.shop.test",
      FRONDBACK_OWNER_EMAILS: "owner@shop.test",
      FRONDBACK_SITE_URL: "https://shop.test, https://*-team.vercel.app",
    });
    const second = readConfig({
      POSTGRES_URL: "postgres://postgres.proj:pw@aws-0-eu-north-1.pooler.supabase.com:6543/postgres",
      DATA_DIR: dataDir,
      FRONDBACK_URL: "https://feedback.shop.test",
      FRONDBACK_OWNER_EMAILS: "owner@shop.test",
    });
    assert.equal(first.secret, second.secret);
    assert.ok(first.identityKey && first.agentKey && first.identityKey !== first.agentKey && first.identityKey !== first.secret);

    const pooled = parseDatabaseConfig(first.databaseUrl, { VERCEL: "1" });
    assert.equal(pooled.pooler, true);
    assert.equal(pooled.prepare, false);
    assert.equal(pooled.max, 3);
    assert.ok(!pooled.url.includes("pgbouncer=") && !pooled.url.includes("supa="));

    const direct = parseDatabaseConfig("postgres://postgres:pw@db.internal:5432/postgres", { DATABASE_POOLER: "0" });
    assert.equal(direct.prepare, true);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("pluggable ScreenshotStore keeps binary blobs outside Postgres when configured", async () => {
  const t = await start();
  const blobs = new Map();
  const customApp = create(t.app.config, {
    screenshots: {
      async put(projectId, itemId, shot) {
        blobs.set(`${projectId}:${itemId}`, shot);
      },
      async get(projectId, itemId) {
        return blobs.get(`${projectId}:${itemId}`) ?? null;
      },
      async delete(projectId, itemId) {
        blobs.delete(`${projectId}:${itemId}`);
      },
    },
  });
  try {
    const res = await customApp.fetch(
      new Request("http://feedback.test/api/feedback", {
        method: "POST",
        headers: { origin: SITE, "content-type": "application/json" },
        body: JSON.stringify({ kind: "bug", body: "Stored in object storage", screenshot: PNG }),
      }),
      { clientIp: "198.51.100.200" },
    );
    assert.equal(res.status, 201);
    const { number } = await res.json();
    const [{ n }] = await t.sql`select count(*)::int as n from frondback.screenshots`;
    assert.equal(n, 0, "no bytea row written to Postgres");
    assert.equal(blobs.size, 1);

    const shotRes = await customApp.fetch(
      new Request(`http://feedback.test/api/agent/items/${number}/screenshot`, {
        headers: { authorization: `Bearer ${t.app.config.agentKey}` },
      }),
    );
    assert.equal(shotRes.status, 200);
    assert.equal(shotRes.headers.get("content-type"), "image/png");

    const ownerCookie = await t.signIn("owner@shop.test");
    await customApp.fetch(
      new Request(`http://feedback.test/inbox/${number}/delete`, {
        method: "POST",
        headers: { origin: "http://feedback.test", cookie: ownerCookie, "content-type": "application/x-www-form-urlencoded" },
        body: "scope=item",
      }),
    );
    assert.equal(blobs.size, 0, "external blob deleted with item");
  } finally {
    await customApp.close();
    await t.stop();
  }
});
