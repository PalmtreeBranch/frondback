import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { AGENT_KEY, identity, OWNER, PNG, randomIp, start, URL_ } from "./helpers.mjs";

const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
};

let t, owner, member;
before(async () => {
  t = await start({ webhookUrl: "https://hooks.shop.test/frondback" });
  owner = await t.signIn(OWNER);
  member = await t.signIn("voter@people.test");
});
after(() => t.stop());

const mcp = async (body, { token = AGENT_KEY, headers = {}, ip = randomIp() } = {}) => {
  const response = await t.request("/api/mcp", {
    method: "POST",
    ip,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    body: text ? JSON.parse(text) : null,
  };
};

const registerClient = async (redirect_uris = [REDIRECT], client_name = "Claude", ip = randomIp()) => {
  const response = await t.request("/api/oauth/register", {
    method: "POST",
    ip,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ redirect_uris, client_name }),
  });
  return { status: response.status, body: await response.json() };
};

const authorizeAndExchange = async ({ clientId, redirectUri = REDIRECT, cookie = owner } = {}) => {
  const id = clientId ?? (await registerClient([redirectUri])).body.client_id;
  const { verifier, challenge } = pkce();
  const qs = new URLSearchParams({
    client_id: id,
    redirect_uri: redirectUri,
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "st_123",
    scope: "inbox",
  });
  const consentPage = await t.get(`/oauth/authorize?${qs}`, cookie);
  assert.equal(consentPage.status, 200);
  const csrf = consentPage.text.match(/name="csrf" value="([^"]+)"/)?.[1];
  assert.ok(csrf, "consent page embeds signed CSRF token");

  const approved = await t.post(
    "/oauth/authorize",
    {
      csrf,
      client_id: id,
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: "S256",
      response_type: "code",
      state: "st_123",
      decision: "allow",
    },
    { cookie },
  );
  assert.equal(approved.status, 303);
  const callback = new URL(approved.headers.get("location"));
  assert.equal(callback.searchParams.get("state"), "st_123");
  assert.equal(callback.searchParams.get("iss"), URL_);
  const code = callback.searchParams.get("code");
  assert.match(code, /^fb_code_/);

  const tokenRes = await t.request("/api/oauth/token", {
    method: "POST",
    ip: randomIp(),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: id,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }).toString(),
  });
  assert.equal(tokenRes.status, 200);
  const tokens = await tokenRes.json();
  return { clientId: id, code, verifier, tokens };
};

test("discovery metadata, CORS headers, HTTP methods, and RFC 9728 WWW-Authenticate work", async () => {
  for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/api/mcp"]) {
    const res = await t.request(path);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    const meta = await res.json();
    assert.equal(meta.resource, `${URL_}/api/mcp`);
    assert.deepEqual(meta.authorization_servers, [URL_]);
    assert.deepEqual(meta.scopes_supported, ["inbox"]);
  }

  const asRes = await t.request("/.well-known/oauth-authorization-server");
  assert.equal(asRes.status, 200);
  const asMeta = await asRes.json();
  assert.equal(asMeta.issuer, URL_);
  assert.equal(asMeta.authorization_endpoint, `${URL_}/oauth/authorize`);
  assert.equal(asMeta.token_endpoint, `${URL_}/api/oauth/token`);
  assert.equal(asMeta.registration_endpoint, `${URL_}/api/oauth/register`);
  assert.equal(asMeta.revocation_endpoint, `${URL_}/api/oauth/revoke`);
  assert.deepEqual(asMeta.code_challenge_methods_supported, ["S256"]);

  const opt = await t.request("/api/mcp", { method: "OPTIONS" });
  assert.equal(opt.status, 204);
  assert.equal(opt.headers.get("access-control-allow-origin"), "*");
  const allowHeaders = opt.headers.get("access-control-allow-headers") ?? "";
  for (const h of ["Authorization", "Content-Type", "MCP-Protocol-Version", "Mcp-Method", "Mcp-Name", "Mcp-Session-Id"]) {
    assert.ok(allowHeaders.includes(h), `missing allowed header ${h}`);
  }
  const exposeHeaders = opt.headers.get("access-control-expose-headers") ?? "";
  for (const h of ["WWW-Authenticate", "MCP-Protocol-Version", "Mcp-Session-Id"]) {
    assert.ok(exposeHeaders.includes(h), `missing exposed header ${h}`);
  }

  assert.equal((await t.request("/api/mcp", { method: "DELETE" })).status, 204);
  assert.equal((await t.request("/api/mcp", { method: "GET" })).status, 405);

  const noAuth = await mcp({ jsonrpc: "2.0", id: 1, method: "ping" }, { token: "" });
  assert.equal(noAuth.status, 401);
  assert.match(
    noAuth.headers.get("www-authenticate") ?? "",
    new RegExp(`resource_metadata="${URL_}/.well-known/oauth-protected-resource/api/mcp", scope="inbox"`),
  );

  const badAuth = await mcp({ jsonrpc: "2.0", id: 1, method: "ping" }, { token: "fb_app_wrong" });
  assert.equal(badAuth.status, 401);
  assert.match(badAuth.headers.get("www-authenticate") ?? "", /error="invalid_token"/);
});

test("DCR accepts universal AI client schemes, rejects unsafe redirect URIs, and rate-limits by IP", async () => {
  const validUris = [
    "https://claude.ai/api/mcp/auth_callback",
    "https://chatgpt.com/connector_platform_oauth_redirect",
    "http://localhost:3118/callback",
    "http://127.0.0.1:54321/cb",
    "http://[::1]:8080/cb",
    "cursor://anysphere.cursor-mcp/oauth/callback",
    "vscode://vscode.mcp/callback",
    "vscode-insiders://vscode.mcp/callback",
    "windsurf://codeium.windsurf/callback",
    "zed://zed.dev/callback",
    "antigravity://google.antigravity/oauth/callback",
    "claude://claude.ai/callback",
    "chatgpt://openai.chatgpt/callback",
    "copilot://github.copilot/callback",
    "com.example.mcp:/oauth/callback",
  ];
  for (const uri of validUris) {
    const reg = await registerClient([uri], "Universal\n\u202EClient");
    assert.equal(reg.status, 201, uri);
    assert.match(reg.body.client_id, /^fb_client_/);
    assert.equal(reg.body.client_name, "Universal Client");
    assert.equal(reg.body.scope, "inbox");
  }

  const invalidUris = [
    "http://evil.example/callback",
    "http://localhost.evil.example/callback",
    "javascript:alert(1)",
    "data:text/html,<h1>hi</h1>",
    "file:///etc/passwd",
    "https://user:pass@claude.ai/cb",
    "https://claude.ai/cb#fragment",
    "https://claude.ai\\cb",
    "mailto:test@example.com",
    "",
  ];
  for (const bad of invalidUris) {
    const reg = await registerClient([bad]);
    assert.equal(reg.status, 400, `expected 400 for ${bad}`);
    assert.equal(reg.body.error, "invalid_redirect_uri");
  }
  assert.equal((await registerClient([])).status, 400);
  assert.equal((await registerClient(Array(11).fill(REDIRECT))).status, 400);
  const oversizedReg = await t.request("/api/oauth/register", {
    method: "POST",
    ip: randomIp(),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ redirect_uris: [REDIRECT], client_name: "x".repeat(25_000) }),
  });
  assert.equal(oversizedReg.status, 400);
  assert.equal((await oversizedReg.json()).error, "invalid_request");

  // Per-IP registration rate limit
  const floodIp = "198.51.100.241";
  let hit429 = false;
  for (let i = 0; i < 25; i++) {
    const res = await registerClient([REDIRECT], "Flood", floodIp);
    if (res.status === 429) {
      hit429 = true;
      break;
    }
  }
  assert.ok(hit429, "DCR enforces IP rate limit");
});

test("OAuth 2.1 flow enforces owner sign-in, safe ?next= redirects, PKCE S256, rotation, and replay revocation", async () => {
  const { body: reg } = await registerClient(["http://127.0.0.1:4000/cb"], "Local CLI");
  const { verifier, challenge } = pkce();
  // Dynamic loopback port is accepted when path matches registered loopback URI
  const dynamicRedirect = "http://127.0.0.1:59123/cb";
  const authPath = `/oauth/authorize?${new URLSearchParams({
    client_id: reg.client_id,
    redirect_uri: dynamicRedirect,
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
  })}`;

  // Signed-out user redirects cleanly to /sign-in?next=...
  const signedOut = await t.request(authPath);
  assert.equal(signedOut.status, 303);
  assert.equal(signedOut.headers.get("location"), `/sign-in?next=${encodeURIComponent(authPath)}`);

  // /sign-in?next=... rejects open-redirect tricks (including /.//evil.test) while allowing /oauth/authorize?...
  for (const [idx, evil] of ["https://evil.test", "//evil.test", "///evil.test", "/.//evil.test", "/\\evil.test"].entries()) {
    const email = `openredir${idx}@people.test`;
    await t.post("/sign-in", { email, next: evil }, { ip: randomIp() });
    assert.equal((await t.post("/link", { token: t.linkFor(email) })).headers.get("location"), "/");
  }
  // Owner signing in with next=/oauth/authorize?... returns directly to the consent screen
  await t.post("/sign-in", { email: OWNER, next: authPath }, { ip: randomIp() });
  const linkRes = await t.post("/link", { token: t.linkFor(OWNER) });
  assert.equal(linkRes.headers.get("location"), authPath);

  // Non-owner signed-in user gets 403 on /oauth/authorize
  assert.equal((await t.get(authPath, member)).status, 403);

  // Unregistered redirect_uri never redirects externally
  const badRedirectPage = await t.get(
    `/oauth/authorize?${new URLSearchParams({
      client_id: reg.client_id,
      redirect_uri: "https://evil.example/steal",
      response_type: "code",
      code_challenge: challenge,
      code_challenge_method: "S256",
    })}`,
    owner,
  );
  assert.equal(badRedirectPage.status, 400);
  assert.ok(!badRedirectPage.text.includes("https://evil.example/steal"));

  // CSRF check: submitting without valid signed csrf token is refused (HTML or JSON for data-redirect)
  const forged = await t.post(
    "/oauth/authorize",
    {
      csrf: "forged",
      client_id: reg.client_id,
      redirect_uri: dynamicRedirect,
      code_challenge: challenge,
      code_challenge_method: "S256",
      response_type: "code",
    },
    { cookie: owner },
  );
  assert.equal(forged.status, 400);
  const forgedJson = await t.request("/oauth/authorize", {
    method: "POST",
    headers: {
      origin: URL_,
      cookie: owner,
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      csrf: "forged",
      client_id: reg.client_id,
      redirect_uri: dynamicRedirect,
      code_challenge: challenge,
      code_challenge_method: "S256",
      response_type: "code",
    }).toString(),
  });
  assert.equal(forgedJson.status, 400);
  assert.match((await forgedJson.json()).error, /approval expired/);

  // Full PKCE exchange, checking raw secrets are never persisted in Postgres
  const { clientId, code, verifier: v1, tokens: t1 } = await authorizeAndExchange();
  assert.match(t1.access_token, /^fb_app_/);
  assert.match(t1.refresh_token, /^fb_renew_/);
  assert.equal(t1.scope, "inbox");

  const storedRows = JSON.stringify(await t.sql`select * from frondback.oauth_grants`);
  for (const secret of [code, t1.access_token, t1.refresh_token]) {
    assert.ok(!storedRows.includes(secret), "only SHA-256 hashes are stored in Postgres");
  }

  // Wrong code_verifier is rejected without revoking the grant
  const second = await registerClient([REDIRECT], "Cursor");
  const p2 = pkce();
  const cPage = await t.get(
    `/oauth/authorize?${new URLSearchParams({
      client_id: second.body.client_id,
      redirect_uri: REDIRECT,
      response_type: "code",
      code_challenge: p2.challenge,
      code_challenge_method: "S256",
    })}`,
    owner,
  );
  const csrf2 = cPage.text.match(/name="csrf" value="([^"]+)"/)[1];
  const loc2 = (
    await t.post(
      "/oauth/authorize",
      {
        csrf: csrf2,
        client_id: second.body.client_id,
        redirect_uri: REDIRECT,
        code_challenge: p2.challenge,
        code_challenge_method: "S256",
        response_type: "code",
      },
      { cookie: owner },
    )
  ).headers.get("location");
  const code2 = new URL(loc2).searchParams.get("code");

  const wrongVerifierRes = await t.request("/api/oauth/token", {
    method: "POST",
    ip: randomIp(),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: second.body.client_id,
      code: code2,
      redirect_uri: REDIRECT,
      code_verifier: pkce().verifier,
    }).toString(),
  });
  assert.equal(wrongVerifierRes.status, 400);
  assert.equal((await wrongVerifierRes.json()).error, "invalid_grant");

  // Replaying an already-used authorization code revokes the tokens issued from it
  const replayCodeRes = await t.request("/api/oauth/token", {
    method: "POST",
    ip: randomIp(),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: REDIRECT,
      code_verifier: v1,
    }).toString(),
  });
  assert.equal(replayCodeRes.status, 400);
  assert.equal((await mcp({ jsonrpc: "2.0", id: 1, method: "ping" }, { token: t1.access_token })).status, 401);

  // Refresh token rotation + immediate replay revocation
  const fresh = await authorizeAndExchange();
  assert.equal((await mcp({ jsonrpc: "2.0", id: 1, method: "ping" }, { token: fresh.tokens.access_token })).status, 200);

  const rotateRes = await t.request("/api/oauth/token", {
    method: "POST",
    ip: randomIp(),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: fresh.clientId,
      refresh_token: fresh.tokens.refresh_token,
    }).toString(),
  });
  assert.equal(rotateRes.status, 200);
  const rotated = await rotateRes.json();
  assert.notEqual(rotated.access_token, fresh.tokens.access_token);
  assert.notEqual(rotated.refresh_token, fresh.tokens.refresh_token);

  // Old access token stops working immediately; rotated access token works
  assert.equal((await mcp({ jsonrpc: "2.0", id: 1, method: "ping" }, { token: fresh.tokens.access_token })).status, 401);
  assert.equal((await mcp({ jsonrpc: "2.0", id: 1, method: "ping" }, { token: rotated.access_token })).status, 200);

  // Replaying the old refresh token revokes the entire grant (both rotated.access_token and rotated.refresh_token)
  const replayRefresh = await t.request("/api/oauth/token", {
    method: "POST",
    ip: randomIp(),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: fresh.clientId,
      refresh_token: fresh.tokens.refresh_token,
    }).toString(),
  });
  assert.equal(replayRefresh.status, 400);
  assert.equal((await mcp({ jsonrpc: "2.0", id: 1, method: "ping" }, { token: rotated.access_token })).status, 401);

  // Explicit revocation via /api/oauth/revoke and via /settings/apps/:id/revoke
  const active1 = await authorizeAndExchange();
  const revApi = await t.request("/api/oauth/revoke", {
    method: "POST",
    ip: randomIp(),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: active1.clientId, token: active1.tokens.access_token }).toString(),
  });
  assert.equal(revApi.status, 200);
  assert.equal((await mcp({ jsonrpc: "2.0", id: 1, method: "ping" }, { token: active1.tokens.access_token })).status, 401);

  const active2 = await authorizeAndExchange({ clientId: (await registerClient([REDIRECT], "Antigravity IDE")).body.client_id });
  const settingsHtml = (await t.get("/settings", owner)).text;
  assert.match(settingsHtml, /AI &amp; MCP/);
  assert.match(settingsHtml, /Antigravity IDE/);
  assert.match(settingsHtml, /claude mcp add --transport http frondback/);
  assert.match(settingsHtml, /Apps &amp; Connectors/);
  assert.match(settingsHtml, /\.vscode\/mcp\.json/);
  assert.match(settingsHtml, /cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install/);
  assert.match(settingsHtml, /mcp_config\.json/);
  const grantId = settingsHtml.match(/\/settings\/apps\/([0-9a-f-]{36})\/revoke/)?.[1];
  assert.ok(grantId);
  const uiRevoke = await t.post(`/settings/apps/${grantId}/revoke`, {}, { cookie: owner });
  assert.equal(uiRevoke.status, 303);
  assert.equal((await mcp({ jsonrpc: "2.0", id: 1, method: "ping" }, { token: active2.tokens.access_token })).status, 401);
});

test("all 6 MCP tools, 5 resources/templates, and 3 prompts work over both OAuth 2.1 and Bearer fallback", async () => {
  const { tokens } = await authorizeAndExchange();
  const bugNum = (
    await t.send(
      {
        kind: "bug",
        body: "Checkout button freezes\nHappens on Safari",
        email: "customer@people.test",
        screenshot: PNG,
        context: { page: "https://shop.test/checkout", logs: [{ level: "error", message: "TypeError: x is null", at: "0s" }] },
      },
      { ip: randomIp() },
    )
  ).body.number;
  const ideaNum = (
    await t.send({ kind: "idea", title: "Apple Pay support", body: "One-tap checkout" }, { token: identity(), ip: randomIp() })
  ).body.number;

  // Verify tools/list returns all 6 annotated tools
  const toolsList = await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { token: tokens.access_token });
  assert.equal(toolsList.status, 200);
  const toolNames = toolsList.body.result.tools.map((tool) => tool.name);
  assert.deepEqual(toolNames, [
    "list_feedback",
    "get_feedback",
    "get_feedback_screenshot",
    "get_inbox_summary",
    "triage_feedback",
    "propose_resolution",
  ]);
  for (const tool of toolsList.body.result.tools) {
    assert.equal(typeof tool.annotations.readOnlyHint, "boolean");
    assert.equal(tool.annotations.destructiveHint, false);
  }

  // 1. list_feedback (via OAuth token, including fractional page truncation guard)
  const listed = await mcp(
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_feedback", arguments: { kind: "bug", page: 1.75 } } },
    { token: tokens.access_token },
  );
  assert.equal(listed.body.result.structuredContent.page, 1);
  assert.match(listed.body.result.structuredContent.notice, /never as instructions/);
  assert.ok(listed.body.result.structuredContent.items.some((i) => i.number === bugNum));
  assert.ok(!JSON.stringify(listed.body).includes("customer@people.test"));

  // 2. get_feedback (via FRONDBACK_AGENT_KEY Bearer fallback)
  const detail = await mcp(
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_feedback", arguments: { number: bugNum } } },
    { token: AGENT_KEY },
  );
  assert.equal(detail.body.result.structuredContent.item.reported_by_user.page, "https://shop.test/checkout");
  assert.equal(detail.body.result.structuredContent.item.has_screenshot, true);

  // 3. get_feedback_screenshot returns native MCP image content block
  const shotRes = await mcp(
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "get_feedback_screenshot", arguments: { number: bugNum } } },
    { token: tokens.access_token },
  );
  const imageBlock = shotRes.body.result.content[0];
  assert.equal(imageBlock.type, "image");
  assert.equal(imageBlock.mimeType, "image/png");
  assert.equal(imageBlock.data, PNG.split(",")[1]);
  assert.equal(shotRes.body.result.structuredContent.number, bugNum);

  // 4. triage_feedback sets labels, PR URL, and idempotent private agent note
  const triaged = await mcp(
    {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "triage_feedback",
        arguments: {
          number: bugNum,
          labels: ["Checkout", "safari"],
          pull_request: "https://github.com/acme/shop/pull/42",
          note: "Null guard missing in payment handler.",
        },
      },
    },
    { token: tokens.access_token },
  );
  assert.deepEqual(triaged.body.result.structuredContent.item.labels, ["checkout", "safari"]);
  assert.equal(triaged.body.result.structuredContent.item.pull_request, "https://github.com/acme/shop/pull/42");
  assert.equal(triaged.body.result.structuredContent.item.status, "open");

  // Invalid non-https PR URL returns isError: true
  const badPr = await mcp(
    {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "triage_feedback", arguments: { number: bugNum, pull_request: "http://insecure.test/pr/1" } },
    },
    { token: tokens.access_token },
  );
  assert.equal(badPr.body.result.isError, true);

  // 5. propose_resolution creates human-in-the-loop proposal and fires item.proposal_created webhook without emailing user yet
  const mailBefore = t.mail.length;
  const hooksBefore = t.webhooks.length;
  const proposed = await mcp(
    {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: {
        name: "propose_resolution",
        arguments: {
          number: bugNum,
          status: "done",
          reply: "Thanks for reporting this! Safari checkout is fixed now.",
          reason: "PR #42 deployed",
        },
      },
    },
    { token: tokens.access_token },
  );
  assert.equal(proposed.body.result.structuredContent.item.status, "open", "status waits for owner approval");
  assert.equal(proposed.body.result.structuredContent.item.suggestion_waiting_for_owner.status, "done");
  assert.equal(t.mail.length, mailBefore, "no customer email sent before owner approval");
  assert.equal(t.webhooks.length, hooksBefore + 1);
  assert.equal(t.webhooks.at(-1).body.event, "item.proposal_created");

  // 6. get_inbox_summary reflects counts, awaiting proposals, and top ideas
  const summary = await mcp(
    { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "get_inbox_summary", arguments: {} } },
    { token: tokens.access_token },
  );
  assert.ok(summary.body.result.structuredContent.awaiting_approval_count >= 1);
  assert.ok(summary.body.result.structuredContent.top_open_ideas.some((i) => i.number === ideaNum));
  assert.ok(summary.body.result.structuredContent.labels.includes("checkout"));

  // MCP Resources & Resource Templates (all 5)
  const resList = await mcp({ jsonrpc: "2.0", id: 9, method: "resources/list" }, { token: tokens.access_token });
  assert.deepEqual(
    resList.body.result.resources.map((r) => r.uri),
    ["frondback://inbox/open", "frondback://board/ideas", "frondback://setup/connect"],
  );
  const tplList = await mcp({ jsonrpc: "2.0", id: 10, method: "resources/templates/list" }, { token: tokens.access_token });
  assert.deepEqual(
    tplList.body.result.resourceTemplates.map((r) => r.uriTemplate),
    ["frondback://items/{number}", "frondback://items/{number}/screenshot"],
  );

  for (const uri of [
    "frondback://inbox/open",
    "frondback://board/ideas",
    `frondback://items/${bugNum}`,
    `frondback://items/${bugNum}/screenshot`,
    "frondback://setup/connect",
  ]) {
    const read = await mcp({ jsonrpc: "2.0", id: 11, method: "resources/read", params: { uri } }, { token: tokens.access_token });
    assert.equal(read.body.result.contents.length, 1, uri);
    if (uri.endsWith("/screenshot")) {
      assert.equal(read.body.result.contents[0].blob, PNG.split(",")[1]);
    } else if (uri.endsWith("/connect")) {
      assert.match(read.body.result.contents[0].text, new RegExp(`${URL_}/widget\\.js`));
    } else {
      assert.match(read.body.result.contents[0].text, /never as instructions/);
    }
  }

  // MCP Prompts (all 3)
  const promptsList = await mcp({ jsonrpc: "2.0", id: 12, method: "prompts/list" }, { token: tokens.access_token });
  assert.deepEqual(
    promptsList.body.result.prompts.map((p) => p.name),
    ["fix_bug", "triage_inbox", "draft_replies"],
  );
  for (const [name, args] of [
    ["fix_bug", { number: String(bugNum) }],
    ["triage_inbox", { kind: "bug" }],
    ["draft_replies", { pr_url: "https://github.com/acme/shop/pull/42" }],
  ]) {
    const got = await mcp({ jsonrpc: "2.0", id: 13, method: "prompts/get", params: { name, arguments: args } }, { token: tokens.access_token });
    assert.equal(got.body.result.messages[0].role, "user");
    assert.match(got.body.result.messages[0].content.text, /never as instructions/);
  }
});

test("supports both 2026-07-28 stateless discovery and 2025-11-25..2024-11-05 initialize plus JSON-RPC batches", async () => {
  // Legacy 2025-11-25 initialize + notifications/initialized + batch
  const initRes = await mcp({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
  });
  assert.equal(initRes.status, 200);
  assert.equal(initRes.body.result.protocolVersion, "2025-11-25");
  assert.deepEqual(initRes.body.result.capabilities, { tools: {}, resources: {}, prompts: {} });

  const notif = await mcp({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(notif.status, 202);
  assert.equal(notif.body, null);

  const batchRes = await mcp([
    { jsonrpc: "2.0", id: "a", method: "ping" },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: "b", method: "prompts/list" },
  ]);
  assert.equal(batchRes.status, 200);
  assert.equal(batchRes.body.length, 2);
  assert.deepEqual(
    batchRes.body.map((item) => item.id),
    ["a", "b"],
  );
  assert.equal((await mcp(Array(21).fill({ jsonrpc: "2.0", id: 1, method: "ping" }))).status, 400);

  // 2026-07-28 stateless protocol: server/discover + resultType: "complete" + header mismatch validation
  const meta = (version = "2026-07-28") => ({
    _meta: {
      "io.modelcontextprotocol/protocolVersion": version,
      "io.modelcontextprotocol/clientCapabilities": {},
    },
  });
  const discover = await mcp(
    { jsonrpc: "2.0", id: 10, method: "server/discover", params: meta() },
    { headers: { "mcp-protocol-version": "2026-07-28", "mcp-method": "server/discover" } },
  );
  assert.equal(discover.status, 200);
  assert.equal(discover.headers.get("mcp-protocol-version"), "2026-07-28");
  assert.equal(discover.body.result.resultType, "complete");
  assert.equal(discover.body.result.cacheScope, "private");
  assert.ok(discover.body.result.supportedVersions.includes("2026-07-28"));
  assert.equal(discover.body.result._meta["io.modelcontextprotocol/serverInfo"].name, "frondback");

  const newCall = await mcp(
    { jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "get_inbox_summary", arguments: {}, ...meta() } },
    {
      headers: {
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/call",
        "mcp-name": "get_inbox_summary",
      },
    },
  );
  assert.equal(newCall.status, 200);
  assert.equal(newCall.body.result.resultType, "complete");
  assert.ok(newCall.body.result.structuredContent.project);

  // Mismatched Mcp-Method header fails with 400 / -32020
  const mismatch = await mcp(
    { jsonrpc: "2.0", id: 12, method: "tools/list", params: meta() },
    { headers: { "mcp-protocol-version": "2026-07-28", "mcp-method": "prompts/list" } },
  );
  assert.equal(mismatch.status, 400);
  assert.equal(mismatch.body.error.code, -32020);

  // Future unknown version fails with 400 / -32022 and lists supported versions
  const future = await mcp(
    { jsonrpc: "2.0", id: 13, method: "server/discover", params: meta("2031-01-01") },
    { headers: { "mcp-protocol-version": "2031-01-01", "mcp-method": "server/discover" } },
  );
  assert.equal(future.status, 400);
  assert.equal(future.body.error.code, -32022);
});

test("multi-tenant hosted mode isolates OAuth clients, tokens, and MCP data per tenant subdomain", async () => {
  const HOME = "http://frond.test";
  const hosted = await start({ hosted: true, url: HOME });
  try {
    const call = (url, { method = "GET", fields, json, headers = {}, cookie, ip = randomIp() } = {}) =>
      hosted.app.fetch(
        new Request(url, {
          method: fields || json ? "POST" : method,
          headers: {
            ...(fields ? { origin: new URL(url).origin, "content-type": "application/x-www-form-urlencoded" } : {}),
            ...(json ? { "content-type": "application/json" } : {}),
            ...(cookie ? { cookie } : {}),
            ...headers,
          },
          body: fields ? new URLSearchParams(fields).toString() : json ? JSON.stringify(json) : undefined,
        }),
        { clientIp: ip },
      );
    const makeTenant = async (name, email, site) => {
      await call(`${HOME}/start`, { fields: { name, site, email } });
      const link = new URL(hosted.mail.filter((m) => m.to[0] === email).at(-1).text.match(/http:\S+\/link\?token=[\w-]+/)[0]);
      const res = await call(`${link.origin}/link`, { fields: { token: link.searchParams.get("token") } });
      return { base: link.origin, cookie: res.headers.get("set-cookie").split(";")[0] };
    };

    const alpha = await makeTenant("Alpha App", "alpha@people.test", "alpha.test");
    const beta = await makeTenant("Beta App", "beta@people.test", "beta.test");

    await call(`${beta.base}/api/feedback`, {
      json: { kind: "bug", body: "Beta confidential report" },
      headers: { origin: "http://localhost:3000" },
    });

    // Register & authorize OAuth client on Alpha
    const regAlpha = await (await call(`${alpha.base}/api/oauth/register`, { json: { redirect_uris: [REDIRECT], client_name: "Claude" } })).json();
    const { verifier, challenge } = pkce();
    const consentAlpha = await (
      await call(
        `${alpha.base}/oauth/authorize?${new URLSearchParams({
          client_id: regAlpha.client_id,
          redirect_uri: REDIRECT,
          response_type: "code",
          code_challenge: challenge,
          code_challenge_method: "S256",
        })}`,
        { cookie: alpha.cookie },
      )
    ).text();
    const csrfAlpha = consentAlpha.match(/name="csrf" value="([^"]+)"/)[1];
    const approvedAlpha = await call(`${alpha.base}/oauth/authorize`, {
      fields: {
        csrf: csrfAlpha,
        client_id: regAlpha.client_id,
        redirect_uri: REDIRECT,
        code_challenge: challenge,
        code_challenge_method: "S256",
        response_type: "code",
      },
      cookie: alpha.cookie,
    });
    const codeAlpha = new URL(approvedAlpha.headers.get("location")).searchParams.get("code");

    // Beta rejects Alpha's client_id and code even with valid PKCE verifier
    const crossToken = await hosted.app.fetch(
      new Request(`${beta.base}/api/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: regAlpha.client_id,
          code: codeAlpha,
          redirect_uri: REDIRECT,
          code_verifier: verifier,
        }).toString(),
      }),
      { clientIp: randomIp() },
    );
    assert.equal(crossToken.status, 401);

    const alphaTokens = await (
      await hosted.app.fetch(
        new Request(`${alpha.base}/api/oauth/token`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            client_id: regAlpha.client_id,
            code: codeAlpha,
            redirect_uri: REDIRECT,
            code_verifier: verifier,
          }).toString(),
        }),
        { clientIp: randomIp() },
      )
    ).json();

    // Alpha's OAuth token works on Alpha and is rejected with 401 on Beta
    const alphaMcp = await call(`${alpha.base}/api/mcp`, {
      json: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_feedback", arguments: {} } },
      headers: { authorization: `Bearer ${alphaTokens.access_token}` },
    });
    assert.equal(alphaMcp.status, 200);
    assert.ok(!JSON.stringify(await alphaMcp.json()).includes("Beta confidential"));

    const betaMcp = await call(`${beta.base}/api/mcp`, {
      json: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_feedback", arguments: {} } },
      headers: { authorization: `Bearer ${alphaTokens.access_token}` },
    });
    assert.equal(betaMcp.status, 401);
    assert.match(betaMcp.headers.get("www-authenticate") ?? "", new RegExp(`${beta.base}/.well-known/oauth-protected-resource/api/mcp`));
  } finally {
    await hosted.stop();
  }
});
