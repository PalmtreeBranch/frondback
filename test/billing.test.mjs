import assert from "node:assert/strict";
import { test } from "node:test";
import {
  readConfig,
  signStripeWebhook,
  SupabaseScreenshotStore,
  verifyStripeSignature,
} from "../dist/create.mjs";
import { OWNER, PNG, randomIp, start } from "./helpers.mjs";

const HOME = "http://frond.test";
const WHSEC = "whsec_test_secret_1234567890abcdef";
const BILLING = {
  secretKey: "sk_test_1234567890abcdef",
  webhookSecret: WHSEC,
  proPriceId: "price_pro_monthly",
  teamPriceId: "price_team_monthly",
  managedTax: true,
};
const OPERATOR = {
  name: "Palmtree Branch AB",
  email: "legal@palmtree.test",
  orgNumber: "559123-4567",
  address: "Vasagatan 10, 111 20 Stockholm",
  country: "Sweden",
  dataRegion: "European Union (AWS Stockholm, eu-north-1)",
};

test("readConfig activates Supabase Storage, Stripe billing, and operator legal pages only when required env vars are set", () => {
  const base = {
    DATABASE_URL: "postgres://postgres:postgres@localhost:5432/postgres",
    FRONDBACK_URL: "https://frondback.test",
    FRONDBACK_SECRET: "s".repeat(40),
    FRONDBACK_OWNER_EMAILS: "owner@shop.test",
  };

  const selfHosted = readConfig({
    ...base,
    STRIPE_SECRET_KEY: "sk_test_x",
    STRIPE_WEBHOOK_SECRET: "whsec_x",
    STRIPE_PRO_PRICE_ID: "price_x",
    OPERATOR_NAME: "Acme AB",
    OPERATOR_EMAIL: "legal@acme.test",
  });
  assert.equal(selfHosted.storage, null);
  assert.equal(selfHosted.billing, null, "Stripe billing stays off when FRONDBACK_HOSTED is not 1");
  assert.equal(selfHosted.operator, null, "Hosted operator legal pages stay off on self-hosted installs");

  const hostedPlain = readConfig({
    ...base,
    FRONDBACK_HOSTED: "1",
    SUPABASE_URL: "https://proj.supabase.co",
    STRIPE_SECRET_KEY: "sk_test_x",
  });
  assert.equal(hostedPlain.storage, null, "Incomplete Supabase Storage env stays off");
  assert.equal(hostedPlain.billing, null, "Incomplete Stripe env stays off");
  assert.equal(hostedPlain.operator, null);

  const hostedFull = readConfig({
    ...base,
    FRONDBACK_HOSTED: "1",
    SUPABASE_URL: "https://proj.supabase.co/",
    SUPABASE_SERVICE_ROLE_KEY: "service_role_secret",
    FRONDBACK_STORAGE_BUCKET: "screenshots",
    STRIPE_SECRET_KEY: BILLING.secretKey,
    STRIPE_WEBHOOK_SECRET: BILLING.webhookSecret,
    STRIPE_PRO_PRICE_ID: BILLING.proPriceId,
    STRIPE_TEAM_PRICE_ID: BILLING.teamPriceId,
    STRIPE_MANAGED_TAX: "1",
    OPERATOR_NAME: OPERATOR.name,
    OPERATOR_EMAIL: OPERATOR.email,
    OPERATOR_ORG_NUMBER: OPERATOR.orgNumber,
    OPERATOR_ADDRESS: OPERATOR.address,
    OPERATOR_COUNTRY: OPERATOR.country,
    DATA_REGION: OPERATOR.dataRegion,
  });
  assert.deepEqual(hostedFull.storage, {
    supabaseUrl: "https://proj.supabase.co",
    serviceRoleKey: "service_role_secret",
    bucket: "screenshots",
  });
  assert.deepEqual(hostedFull.billing, BILLING);
  assert.deepEqual(hostedFull.operator, OPERATOR);
});

test("SupabaseScreenshotStore uploads, reads, and deletes screenshots via fetch while keeping Postgres bytea empty", async () => {
  const objects = new Map();
  const storage = {
    supabaseUrl: "https://proj.supabase.co",
    serviceRoleKey: "srk_test_token",
    bucket: "screenshots",
  };
  const t = await start({ storage });
  const baseFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const str = String(url);
    if (str.startsWith("https://proj.supabase.co/storage/v1/object/screenshots/")) {
      const headers = new Headers(init.headers);
      assert.equal(headers.get("authorization"), "Bearer srk_test_token");
      assert.equal(headers.get("apikey"), "srk_test_token");
      const key = str.slice("https://proj.supabase.co/storage/v1/object/screenshots/".length);
      const method = init.method ?? "GET";
      if (method === "POST") {
        assert.equal(headers.get("x-upsert"), "true");
        objects.set(key, {
          mime: headers.get("content-type"),
          data: Buffer.from(init.body),
        });
        return Response.json({ Key: `screenshots/${key}` });
      }
      if (method === "GET") {
        const hit = objects.get(key);
        if (!hit) return Response.json({ statusCode: "404", error: "not_found" }, { status: 400 });
        return new Response(hit.data, { status: 200, headers: { "content-type": hit.mime } });
      }
      if (method === "DELETE") {
        objects.delete(key);
        return Response.json({ message: "Successfully deleted" });
      }
    }
    return baseFetch(url, init);
  };

  try {
    const owner = await t.signIn(OWNER);
    const created = await t.send(
      { kind: "bug", body: "Chart clipped on mobile", screenshot: PNG },
      { ip: randomIp() },
    );
    assert.equal(created.status, 201);
    assert.equal(objects.size, 1, "screenshot stored in Supabase Storage");

    const [{ pgCount }] = await t.sql`select count(*)::int as "pgCount" from frondback.screenshots`;
    assert.equal(pgCount, 0, "Postgres bytea table remains completely empty");

    const inboxShot = await t.request(`/inbox/${created.body.number}/screenshot`, {
      headers: { cookie: owner },
    });
    assert.equal(inboxShot.status, 200);
    assert.equal(inboxShot.headers.get("content-type"), "image/png");
    assert.equal(Buffer.from(await inboxShot.arrayBuffer()).toString("base64"), PNG.split(",")[1]);

    // Deleting the item removes the object from Supabase Storage
    const delRes = await t.post(`/inbox/${created.body.number}/delete`, { scope: "item" }, { cookie: owner });
    assert.equal(delRes.status, 303);
    assert.equal(objects.size, 0, "screenshot deleted from Supabase Storage");

    // Direct adapter check for missing object 404
    const adapter = new SupabaseScreenshotStore(storage);
    assert.equal(await adapter.get("00000000-0000-0000-0000-000000000000", "missing-item"), null);
  } finally {
    globalThis.fetch = baseFetch;
    await t.stop();
  }
});

test("Stripe HMAC webhook verification, Checkout/Portal redirects, and plan upgrade/downgrade work in hosted mode", async () => {
  // First verify zero billing UI or routes on both main host and tenant subdomain when Stripe is NOT configured
  const unbilled = await start({ hosted: true, url: HOME });
  try {
    assert.equal(
      (await unbilled.app.fetch(new Request(`${HOME}/api/stripe/webhook`, { method: "POST", body: "{}" }), {})).status,
      404,
    );
    await unbilled.app.fetch(
      new Request(`${HOME}/start`, {
        method: "POST",
        headers: { origin: HOME, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ name: "Plain Hosted", site: "plain.test", email: "p@plain.test" }).toString(),
      }),
      { clientIp: randomIp() },
    );
    const link = new URL(unbilled.mail.filter((m) => m.to[0] === "p@plain.test").at(-1).text.match(/http:\S+\/link\?token=[\w-]+/)[0]);
    const opened = await unbilled.app.fetch(
      new Request(`${link.origin}/link`, {
        method: "POST",
        headers: { origin: link.origin, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: link.searchParams.get("token") }).toString(),
      }),
      { clientIp: randomIp() },
    );
    const cookie = opened.headers.get("set-cookie").split(";")[0];
    const plainSettings = await (await unbilled.app.fetch(new Request(`${link.origin}/settings`, { headers: { cookie } }), {})).text();
    assert.doesNotMatch(plainSettings, /Plan &amp; billing/);
    assert.equal(
      (
        await unbilled.app.fetch(
          new Request(`${link.origin}/settings/billing/checkout`, {
            method: "POST",
            headers: { origin: link.origin, cookie, "content-type": "application/x-www-form-urlencoded" },
            body: "plan=pro",
          }),
          {},
        )
      ).status,
      404,
    );
  } finally {
    await unbilled.stop();
  }

  // Now run hosted mode WITH Stripe billing enabled
  const stripeCalls = [];
  const t = await start({ hosted: true, url: HOME, billing: BILLING });
  const baseFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const str = String(url);
    if (str === "https://api.stripe.com/v1/checkout/sessions") {
      const params = new URLSearchParams(init.body);
      stripeCalls.push({ path: "/v1/checkout/sessions", params });
      return Response.json({ id: "cs_test_123", url: "https://checkout.stripe.com/c/pay/cs_test_123" });
    }
    if (str === "https://api.stripe.com/v1/billing_portal/sessions") {
      const params = new URLSearchParams(init.body);
      stripeCalls.push({ path: "/v1/billing_portal/sessions", params });
      return Response.json({ id: "bps_test_123", url: "https://billing.stripe.com/p/session/bps_test_123" });
    }
    return baseFetch(url, init);
  };

  try {
    const call = (url, { method = "GET", fields, rawBody, headers = {}, cookie, ip = randomIp() } = {}) =>
      t.app.fetch(
        new Request(url, {
          method: fields ? "POST" : method,
          headers: {
            ...(fields ? { origin: new URL(url).origin, "content-type": "application/x-www-form-urlencoded" } : {}),
            ...(cookie ? { cookie } : {}),
            ...headers,
          },
          body: fields ? new URLSearchParams(fields).toString() : rawBody,
        }),
        { clientIp: ip },
      );

    await call(`${HOME}/start`, { fields: { name: "Nordic SaaS", site: "nordic.test", email: "founder@nordic.test" } });
    const link = new URL(t.mail.filter((m) => m.to[0] === "founder@nordic.test").at(-1).text.match(/http:\S+\/link\?token=[\w-]+/)[0]);
    const opened = await call(`${link.origin}/link`, { fields: { token: link.searchParams.get("token") } });
    const tenantBase = link.origin;
    const ownerCookie = opened.headers.get("set-cookie").split(";")[0];
    const [projectRow] = await t.sql`select id, plan, billing_status from frondback.projects where slug = 'nordic-saas'`;
    assert.equal(projectRow.plan, "free");

    // Settings renders Plan & billing section
    const settingsFree = await (await call(`${tenantBase}/settings`, { cookie: ownerCookie })).text();
    assert.match(settingsFree, /Plan &amp; billing/);
    assert.match(settingsFree, /Upgrade to Pro/);
    assert.match(settingsFree, /Upgrade to Team/);

    // Signed-out checkout attempt redirects to /sign-in
    assert.equal((await call(`${tenantBase}/settings/billing/checkout`, { fields: { plan: "pro" } })).status, 303);
    assert.equal(stripeCalls.length, 0);

    // Owner checkout redirects to Stripe Checkout with managed tax and project metadata
    const checkoutRes = await call(`${tenantBase}/settings/billing/checkout`, {
      fields: { plan: "pro" },
      cookie: ownerCookie,
    });
    assert.equal(checkoutRes.status, 303);
    assert.equal(checkoutRes.headers.get("location"), "https://checkout.stripe.com/c/pay/cs_test_123");
    assert.equal(stripeCalls[0].params.get("line_items[0][price]"), BILLING.proPriceId);
    assert.equal(stripeCalls[0].params.get("automatic_tax[enabled]"), "true");
    assert.equal(stripeCalls[0].params.get("client_reference_id"), projectRow.id);

    // Portal before customer exists returns 400 (and JSON { error } when Accept: application/json)
    assert.equal((await call(`${tenantBase}/settings/billing/portal`, { fields: {}, cookie: ownerCookie })).status, 400);
    const jsonPortalErr = await call(`${tenantBase}/settings/billing/portal`, {
      fields: {},
      cookie: ownerCookie,
      headers: { accept: "application/json" },
    });
    assert.equal(jsonPortalErr.status, 400);
    assert.match((await jsonPortalErr.json()).error, /No billing account/);

    // Oversized Stripe webhook payload (> 256 KB) is rejected with 413 before HMAC verification
    const hugeBody = "x".repeat(260_000);
    const hugeRes = await call(`${HOME}/api/stripe/webhook`, {
      method: "POST",
      rawBody: hugeBody,
      headers: { "stripe-signature": "t=1,v1=00" },
    });
    assert.equal(hugeRes.status, 413);

    // Webhook HMAC unit & HTTP checks: invalid signature and replay timestamp are rejected
    const now = Math.floor(Date.now() / 1000);
    const checkoutEventPayload = JSON.stringify({
      id: "evt_checkout_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_123",
          mode: "subscription",
          payment_status: "paid",
          client_reference_id: projectRow.id,
          customer: "cus_nordic_1",
          subscription: "sub_nordic_1",
          metadata: { project_id: projectRow.id, plan: "pro" },
        },
      },
    });

    // Async unpaid checkout.session.completed does NOT prematurely upgrade plan
    const unpaidPayload = JSON.stringify({
      id: "evt_checkout_unpaid",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_unpaid",
          mode: "subscription",
          payment_status: "unpaid",
          client_reference_id: projectRow.id,
          customer: "cus_nordic_1",
          subscription: "sub_nordic_1",
          metadata: { project_id: projectRow.id, plan: "pro" },
        },
      },
    });
    assert.equal(
      (
        await call(`${HOME}/api/stripe/webhook`, {
          method: "POST",
          rawBody: unpaidPayload,
          headers: { "stripe-signature": signStripeWebhook(WHSEC, now, unpaidPayload) },
        })
      ).status,
      200,
    );
    assert.equal((await t.sql`select plan from frondback.projects where id = ${projectRow.id}`)[0].plan, "free");

    // 1. Invalid signature -> 400
    const badSig = await call(`${HOME}/api/stripe/webhook`, {
      method: "POST",
      rawBody: checkoutEventPayload,
      headers: { "stripe-signature": signStripeWebhook("whsec_wrong_secret", now, checkoutEventPayload) },
    });
    assert.equal(badSig.status, 400);

    // 2. Replay timestamp (> 5 min old) -> 400
    const staleSig = await call(`${HOME}/api/stripe/webhook`, {
      method: "POST",
      rawBody: checkoutEventPayload,
      headers: { "stripe-signature": signStripeWebhook(WHSEC, now - 360, checkoutEventPayload) },
    });
    assert.equal(staleSig.status, 400);
    assert.throws(() => verifyStripeSignature(checkoutEventPayload, signStripeWebhook(WHSEC, now + 360, checkoutEventPayload), WHSEC, now));

    // Plan is still free after rejected webhooks
    assert.equal((await t.sql`select plan from frondback.projects where id = ${projectRow.id}`)[0].plan, "free");

    // 3. Valid checkout.session.completed webhook -> upgrades to Pro & unlocks Pro entitlements immediately
    const validCheckout = await call(`${HOME}/api/stripe/webhook`, {
      method: "POST",
      rawBody: checkoutEventPayload,
      headers: { "stripe-signature": signStripeWebhook(WHSEC, now, checkoutEventPayload) },
    });
    assert.equal(validCheckout.status, 200);
    const [afterPro] = await t.sql`
      select plan, billing_status, stripe_customer_id, stripe_subscription_id
      from frondback.projects where id = ${projectRow.id}`;
    assert.deepEqual(
      { ...afterPro },
      {
        plan: "pro",
        billing_status: "active",
        stripe_customer_id: "cus_nordic_1",
        stripe_subscription_id: "sub_nordic_1",
      },
    );

    // Tenant settings immediately shows Pro + Manage subscription button + custom domain field
    const settingsPro = await (await call(`${tenantBase}/settings`, { cookie: ownerCookie })).text();
    assert.match(settingsPro, /Current plan: <strong>Pro<\/strong>/);
    assert.match(settingsPro, /Manage subscription/);
    assert.match(settingsPro, /name="custom_domain"/);

    // Billing Portal redirect now succeeds for cus_nordic_1
    const portalRes = await call(`${tenantBase}/settings/billing/portal`, { fields: {}, cookie: ownerCookie });
    assert.equal(portalRes.status, 303);
    assert.equal(portalRes.headers.get("location"), "https://billing.stripe.com/p/session/bps_test_123");
    assert.equal(stripeCalls[1].params.get("customer"), "cus_nordic_1");

    // 4. Subscription upgrade to Team via customer.subscription.updated
    const teamPayload = JSON.stringify({
      id: "evt_sub_team",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_nordic_1",
          customer: "cus_nordic_1",
          status: "active",
          items: { data: [{ price: { id: BILLING.teamPriceId } }] },
        },
      },
    });
    assert.equal(
      (
        await call(`${HOME}/api/stripe/webhook`, {
          method: "POST",
          rawBody: teamPayload,
          headers: { "stripe-signature": signStripeWebhook(WHSEC, now, teamPayload) },
        })
      ).status,
      200,
    );
    assert.equal((await t.sql`select plan from frondback.projects where id = ${projectRow.id}`)[0].plan, "team");

    // Stale customer.subscription.deleted for an OLD subscription ID does NOT downgrade active Team subscription
    const staleCancelPayload = JSON.stringify({
      id: "evt_sub_stale_del",
      type: "customer.subscription.deleted",
      data: {
        object: {
          id: "sub_old_previous",
          customer: "cus_nordic_1",
          status: "canceled",
        },
      },
    });
    assert.equal(
      (
        await call(`${HOME}/api/stripe/webhook`, {
          method: "POST",
          rawBody: staleCancelPayload,
          headers: { "stripe-signature": signStripeWebhook(WHSEC, now, staleCancelPayload) },
        })
      ).status,
      200,
    );
    assert.equal((await t.sql`select plan from frondback.projects where id = ${projectRow.id}`)[0].plan, "team");

    // 5. Subscription cancellation for the active subscription ID downgrades back to Free
    const cancelPayload = JSON.stringify({
      id: "evt_sub_del",
      type: "customer.subscription.deleted",
      data: {
        object: {
          id: "sub_nordic_1",
          customer: "cus_nordic_1",
          status: "canceled",
        },
      },
    });
    assert.equal(
      (
        await call(`${HOME}/api/stripe/webhook`, {
          method: "POST",
          rawBody: cancelPayload,
          headers: { "stripe-signature": signStripeWebhook(WHSEC, now, cancelPayload) },
        })
      ).status,
      200,
    );
    const [afterCancel] = await t.sql`
      select plan, billing_status, stripe_subscription_id from frondback.projects where id = ${projectRow.id}`;
    assert.deepEqual(
      { ...afterCancel },
      { plan: "free", billing_status: "canceled", stripe_subscription_id: null },
    );
  } finally {
    globalThis.fetch = baseFetch;
    await t.stop();
  }
});

test("hosted operator legal pages render /terms, /privacy, and /dpa with footer links only when configured", async () => {
  const plain = await start({ hosted: true, url: HOME });
  try {
    for (const path of ["/terms", "/privacy", "/dpa"]) {
      assert.equal((await plain.app.fetch(new Request(`${HOME}${path}`), {})).status, 404);
    }
    const homeHtml = await (await plain.app.fetch(new Request(HOME), {})).text();
    assert.doesNotMatch(homeHtml, /\/dpa/);
  } finally {
    await plain.stop();
  }

  const withLegal = await start({ hosted: true, url: HOME, operator: OPERATOR });
  try {
    const homeHtml = await (await withLegal.app.fetch(new Request(HOME), {})).text();
    for (const path of [`${HOME}/terms`, `${HOME}/privacy`, `${HOME}/dpa`]) {
      assert.ok(homeHtml.includes(`href="${path}"`), `home footer links to ${path}`);
    }

    const terms = await withLegal.app.fetch(new Request(`${HOME}/terms`), {});
    assert.equal(terms.status, 200);
    const termsText = await terms.text();
    assert.match(termsText, /Terms of Service/);
    assert.match(termsText, /Palmtree Branch AB/);
    assert.match(termsText, /559123-4567/);
    assert.match(termsText, /Sweden/);

    const privacy = await withLegal.app.fetch(new Request(`${HOME}/privacy`), {});
    assert.equal(privacy.status, 200);
    const privacyText = await privacy.text();
    assert.match(privacyText, /Privacy Policy/);
    assert.match(privacyText, /legal@palmtree\.test/);
    assert.match(privacyText, /eu-north-1/);

    const dpa = await withLegal.app.fetch(new Request(`${HOME}/dpa`), {});
    assert.equal(dpa.status, 200);
    const dpaText = await dpa.text();
    assert.match(dpaText, /Data Processing Addendum/);
    assert.match(dpaText, /Article 28/);
  } finally {
    await withLegal.stop();
  }
});
