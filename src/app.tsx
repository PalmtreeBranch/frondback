import { Hono, type MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import connectGuide from "asset:CONNECT.md";
import skill from "asset:SKILL.md";
import widgetJs from "asset:widget.js";
import screenshotJs from "asset:widget-screenshot.js";
import { agentApi } from "./agent.ts";
import { list, matchesSiteOrigin, type Config } from "./config.ts";
import { normalizeEmail, pseudonym, seal, unseal, verifyIdentity } from "./crypto.ts";
import { sendMail, type Mail } from "./email.ts";
import { asset, assetVersion, basics, form, network, render, sameOriginPosts, SHORT, type Ctx, type Env, type Status as HttpStatus } from "./http.ts";
import { mcpApi } from "./mcp.ts";
import {
  issueAuthorizationCode,
  listConnectedApps,
  mountOAuthPublic,
  readAuthorizeAsk,
  receiver,
  revokeConnectedApp,
} from "./oauth.ts";
import { cleanCustomDomain, cleanName, DEFAULT_HOSTED_ENTITLEMENTS, siteOrigins, type Entitlements } from "./projects.ts";
import { KINDS, STATUSES, type Item, type Kind, type Person, type Proposal, type Status, type Store } from "./store.ts";
import { cleanLabels, InvalidInput, parseSubmission } from "./submission.ts";
import { BoardPage, IdeaPage, LinkPage, MessagePage, NewIdeaPage, SignInPage, type IdeaForm } from "./views/board.tsx";
import { InboxPage, ItemPage, type InboxView } from "./views/inbox.tsx";
import { OAuthConsentPage, SettingsPage, type BillingView, type ProjectForm } from "./views/settings.tsx";
import { kindLabel, type Page, type Viewer } from "./views/shared.tsx";
import { dispatchWebhook, signWebhook, validateWebhookInput, webhookSecret, type WebhookEvent } from "./webhooks.ts";

export { signWebhook, webhookSecret };

type Session = { personId: string; email: string; exp: number };
type ConsentCsrf = {
  purpose: "oauth_consent";
  email: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  exp: number;
};

export type AccountBilling = BillingView & {
  checkout(plan: "pro" | "team", ownerEmail: string, returnOrigin: string): Promise<string>;
  portal(returnOrigin: string): Promise<string>;
};

/** What an owner can change on the hosted version. A self-hosted install is set up in its environment. */
export type Account = {
  entitlements?: Entitlements;
  customDomain?: string | null;
  mainHost?: string;
  legalBaseUrl?: string;
  billing?: AccountBilling;
  save(input: { name: string; siteOrigins: string[]; ownerEmails: string[]; customDomain?: string | null }): Promise<void>;
  setWebhook?(url: string | null): Promise<void>;
  newKeys(): Promise<void>;
  confirm(): Promise<void>;
  delete(): Promise<void>;
};

const SESSION_DAYS = 30;
const PAGE_SIZE = 30;
const EXPORT_LIMIT = 5000;

const NOTICES: Record<string, string> = {
  posted: "Your idea is on the board.",
  status: "Status saved.",
  labels: "Labels saved.",
  reply: "Reply sent.",
  replied_no_email: "Reply saved, but the email could not be sent.",
  note: "Note saved.",
  hidden: "Hidden from the board.",
  shown: "Back on the board.",
  merged: "Merged. Votes were moved over.",
  approved: "Approved.",
  dismissed: "Suggestion dismissed.",
  deleted: "Deleted.",
  welcome: "Your project is ready. Add it to your product below.",
  saved: "Saved.",
  keys: "New keys made. The old ones no longer work.",
  webhook: "Webhook saved.",
  revoked: "App disconnected.",
  billing: "Subscription updated.",
};

/** Neutralizes spreadsheet formula prefixes (=, +, -, @, tab, CR) and quotes CSV cells safely. */
function csvCell(value: string | number | boolean | null | undefined): string {
  const raw = value == null ? "" : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Only paths on this site, so a crafted link can't send people elsewhere. */
export function localPath(value: unknown, fallback = "/"): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.length > 2000 || /[\\\s\u0000-\u001f]/.test(value)) return fallback;
  const url = new URL(value, "https://local.invalid");
  return url.host === "local.invalid" && !value.startsWith("//") && !url.pathname.startsWith("//")
    ? url.pathname + url.search + url.hash
    : fallback;
}

const positive = (value: unknown) => (typeof value === "string" && /^[1-9]\d{0,8}$/.test(value) ? Number(value) : null);
const isStatus = (value: unknown): value is Status => STATUSES.includes(value as Status);

export function createApp(config: Config, store: Store, account?: Account) {
  const app = new Hono<Env>();
  const origin = new URL(config.url).origin;
  const secure = config.url.startsWith("https://");
  const cookieName = secure ? "__Host-frondback" : "frondback";
  const entitlements = account?.entitlements ?? DEFAULT_HOSTED_ENTITLEMENTS;
  const allowWebhooks = !account || entitlements.allowWebhooks;

  // Request helpers

  const viewerOf = (c: Ctx): Viewer => {
    const session = unseal<Session>(config.secret, getCookie(c, cookieName));
    return session && { personId: session.personId, email: session.email, owner: config.ownerEmails.includes(session.email) };
  };
  const pageOf = (c: Ctx): Page => ({
    config,
    viewer: viewerOf(c),
    assetVersion,
    hideBranding: Boolean(account?.entitlements?.hideBranding),
    legalBaseUrl: account?.legalBaseUrl,
  });
  const message = (c: Ctx, status: HttpStatus, title: string, body: string, action?: { href: string; label: string }) =>
    render(c, <MessagePage page={pageOf(c)} title={title} body={body} action={action} />, status);
  const notFound = (c: Ctx) =>
    message(c, 404, "Not found", "This page doesn't exist, or it isn't public.", { href: "/", label: "See all ideas" });
  const noticeOf = (c: Ctx) => NOTICES[c.req.query("notice") ?? ""];

  const signIn = (c: Ctx, person: Person) => {
    const exp = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
    setCookie(c, cookieName, seal(config.secret, { personId: person.id, email: person.email!, exp } satisfies Session), {
      httpOnly: true,
      secure,
      sameSite: "Lax",
      path: "/",
      maxAge: SESSION_DAYS * 86400,
    });
  };

  const allowIp = (c: Ctx, action: string, max: number, minutes = 60) =>
    store.allow(`${action}:${pseudonym(config.secret, network(c.env?.clientIp))}`, max, minutes);

  const mail = async (input: Mail, pool: "visitor" | "owner" = "visitor") => {
    const cap = pool === "owner" ? entitlements.ownerMailPerDay : entitlements.visitorMailPerDay;
    const allowed = !account || (await store.allow(pool === "owner" ? "mail:owner" : "mail", cap, 24 * 60));
    return allowed && sendMail(config, input);
  };

  const activeWebhookUrl = async () => {
    if (!allowWebhooks) return null;
    return (await store.webhookUrl()) ?? config.webhookUrl ?? null;
  };

  const emitWebhook = async (event: WebhookEvent, numberOrItem: number | Item, extra: { previousStatus?: Status; proposal?: Proposal } = {}) => {
    const url = await activeWebhookUrl();
    if (!url) return;
    const item = typeof numberOrItem === "number" ? await store.item(numberOrItem) : numberOrItem;
    if (item) await dispatchWebhook(config, url, event, item, extra);
  };

  /** Mail that a visitor can trigger to an address they typed, with separate pools so visitor spam cannot lock owners out. */
  const sendLink = async (c: Ctx, input: { purpose: "sign_in" | "publish"; email: string; itemId?: string; next?: string }) => {
    const emailHash = pseudonym(config.secret, input.email);
    const ownerSignIn = input.purpose === "sign_in" && config.ownerEmails.includes(input.email);
    if (ownerSignIn) {
      if (!(await allowIp(c, `owner-link:${emailHash}`, 5, 60))) return false;
      if (!(await store.allow(`link:owner:${emailHash}`, 30, 15))) return false;
    } else {
      if (!(await store.allow(`link:${emailHash}`, 5, 60))) return false;
      if (!(await store.allow("link:all", 200, 60))) return false;
    }
    const publish = input.purpose === "publish";
    const token = await store.createLink({ ...input, minutes: publish ? 24 * 60 : 20 });
    return mail(
      {
        to: input.email,
        subject: publish ? `Confirm your idea for ${config.name}` : `Sign in to ${config.name} feedback`,
        text: publish
          ? `You shared an idea for ${config.name}. Open the link to put it on the public board. It works for 24 hours.\n\nIf this wasn't you, ignore this email and nothing is posted.`
          : `Open the link to sign in to ${config.name} feedback. It works once, for 20 minutes.\n\nIf you didn't ask for this, ignore this email.`,
        link: { label: publish ? "Post my idea" : "Sign in", url: `${config.url}/link?token=${token}` },
      },
      ownerSignIn ? "owner" : "visitor",
    );
  };

  const canEmail = Boolean(config.email) || !config.production;

  const notifyOwners = async (item: { number: number; kind: Kind; title: string; body: string }) => {
    if (!(await store.allow("notify", 30, 60))) return;
    // On the hosted version, nobody gets mail because a stranger listed them as an owner.
    const owners = account ? await store.signedIn(config.ownerEmails) : config.ownerEmails;
    await Promise.all(
      owners.map((to) =>
        mail({
          to,
          subject: `${kindLabel(item.kind)}: ${item.title}`,
          text: item.body ? `${item.title}\n\n${item.body}` : item.title,
          link: { label: "Open in your inbox", url: `${config.url}/inbox/${item.number}` },
        }),
      ),
    );
  };

  /** Posts the reply and emails it to the person. Returns false when the email failed. */
  const sendReply = async (item: Item, body: string) => {
    await store.addMessage(item.id, "reply", "owner", body);
    if (!item.email) return true;
    return mail(
      {
        to: item.email,
        subject: `Re: ${item.title}`,
        text: `You wrote to ${config.name}: "${item.title}"\n\n${body}`,
        link: item.kind === "idea" ? { label: "See it on the board", url: `${config.url}/ideas/${item.number}` } : undefined,
      },
      "owner",
    );
  };

  basics(app, config);
  app.notFound((c) =>
    c.req.path.startsWith("/api/") || c.req.path.startsWith("/.well-known/") ? c.json({ error: "Not found" }, 404) : notFound(c),
  );

  asset(
    app,
    "/widget.js",
    widgetJs.replace('"__FRONDBACK_CONFIG__"', () => JSON.stringify({ url: config.url, name: config.name })),
    "text/javascript; charset=utf-8",
    SHORT,
    true,
  );
  asset(app, "/widget-screenshot.js", screenshotJs, "text/javascript; charset=utf-8", SHORT, true);

  // What a coding agent reads to add this inbox to a product. Nothing secret is in here.
  asset(app, "/connect.md", connectGuide.replaceAll("https://feedback.example.com", config.url), "text/markdown; charset=utf-8", "no-cache");
  asset(app, "/skill.md", skill, "text/markdown; charset=utf-8", "no-cache");

  app.get("/health", async (c) => {
    c.header("Cache-Control", "no-store");
    try {
      await store.ping();
    } catch (error) {
      console.error("Database check failed:", error);
      return c.json({ ok: false, database: false }, 503);
    }
    return c.json({
      ok: true,
      database: true,
      email: Boolean(config.email),
      widget: config.siteOrigins.length > 0,
      identity: Boolean(config.identityKey),
      agent: Boolean(config.agentKey),
    });
  });

  // Submissions from the widget

  const full = async () => Boolean(account) && !(await store.allow("items", entitlements.itemsPerMonth, 30 * 24 * 60));

  const corsHeaders = (c: Ctx): boolean => {
    const from = c.req.header("origin");
    c.header("Vary", "Origin");
    // Anyone can develop against it on their own machine. This header only guides browsers, it isn't a lock.
    const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(from ?? "");
    if (!from || (from !== origin && !local && !matchesSiteOrigin(from, config.siteOrigins))) return false;
    c.header("Access-Control-Allow-Origin", from);
    c.header("Access-Control-Allow-Methods", "POST");
    c.header("Access-Control-Allow-Headers", "authorization, content-type");
    c.header("Access-Control-Max-Age", "7200");
    return true;
  };
  app.options("/api/feedback", (c) => (corsHeaders(c) ? c.body(null, 204) : c.body(null, 403)));

  app.post("/api/feedback", async (c) => {
    if (!corsHeaders(c)) return c.json({ error: account ? "This site isn't listed in the project's settings." : "This site isn't listed in FRONDBACK_SITE_URL." }, 403);
    if (!(await allowIp(c, "feedback", 15))) return c.json({ error: "You have sent a lot in a short time. Try again in an hour." }, 429);

    const input = (await c.req.json().catch(() => null)) as { website?: unknown } | null;
    if (input?.website) return c.json({ number: 0, state: "received" });
    let submission;
    try {
      submission = parseSubmission(input);
    } catch (error) {
      if (error instanceof InvalidInput) return c.json({ error: error.message }, 400);
      throw error;
    }

    const token = c.req.header("authorization")?.replace(/^Bearer /, "");
    const identity = token && config.identityKey ? verifyIdentity(config.identityKey, token) : null;
    if (token && !identity) return c.json({ error: "Your session has expired. Reload the page and try again.", code: "identity" }, 401);

    if (await full()) return c.json({ error: "This inbox is full for now. Try again later." }, 429);

    let person: Person | null = null;
    if (identity) person = await store.personByIdentity(identity);
    else if (submission.email) person = await store.personByEmail(submission.email, { verified: false });

    const isIdea = submission.kind === "idea";
    if (isIdea && !person) return c.json({ error: "Add your email so we can confirm the post." }, 400);
    if (isIdea && !identity && !canEmail) return c.json({ error: "Ideas can't be confirmed right now, because email isn't set up." }, 503);

    const confirmed = !isIdea || Boolean(identity);
    const item = await store.createItem({
      kind: submission.kind,
      title: submission.title,
      body: submission.body,
      person,
      publicName: submission.publicName,
      verified: Boolean(identity),
      confirmed,
      context: submission.context,
      screenshot: submission.screenshot,
    });
    if (!confirmed) {
      const sent = await sendLink(c, { purpose: "publish", email: person!.email!, itemId: item.id });
      if (!sent) {
        await store.deleteItem(item.id);
        return c.json({ error: "We couldn't send the confirmation email. Try again later." }, 503);
      }
      return c.json({ number: item.number, state: "confirm_email" }, 201);
    }
    await Promise.all([notifyOwners({ ...submission, number: item.number }), emitWebhook("item.created", item.number)]);
    return c.json({ number: item.number, state: "received", ...(isIdea ? { url: `${config.url}/ideas/${item.number}` } : {}) }, 201);
  });

  if (config.agentKey) {
    app.route(
      "/api/agent",
      agentApi(config, store, (item, proposal) => emitWebhook("item.proposal_created", item, { proposal })),
    );
  }

  mountOAuthPublic(app, config, store, allowIp);
  app.route(
    "/api/mcp",
    mcpApi(config, store, (item, proposal) => emitWebhook("item.proposal_created", item, { proposal })),
  );

  /** Swaps a one-time setup code for the keys, as lines for an env file, so they never pass through a chat. */
  app.post("/api/connect", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!(await allowIp(c, "connect", 20))) return c.text("# Too many tries. Wait an hour.\n", 429);
    const code = c.req.header("authorization")?.replace(/^Bearer /, "") ?? "";
    if (!code || !(await store.useLink(code, ["connect"]))) return c.text("# This setup code has expired. Make a new one in the settings.\n", 401);
    const lines = [`FRONDBACK_URL=${config.url}`];
    if (config.identityKey) lines.push(`FRONDBACK_IDENTITY_KEY=${config.identityKey}`);
    if (config.agentKey) lines.push(`FRONDBACK_AGENT_KEY=${config.agentKey}`);
    return c.text(`\n${lines.join("\n")}\n`);
  });

  sameOriginPosts(app, origin, (c) => message(c, 403, "That didn't work", "The form was sent from another address. Open the page again and retry."));

  app.get("/", async (c) => {
    const status = c.req.query("status");
    const sort = c.req.query("sort") === "new" ? "new" : "top";
    const pageNumber = positive(c.req.query("page")) ?? 1;
    const current = isStatus(status) ? status : "open";
    const page = pageOf(c);
    const [ideas, counts] = await Promise.all([
      store.publicIdeas({
        status: current,
        sort,
        viewer: page.viewer?.personId ?? null,
        limit: PAGE_SIZE + 1,
        offset: (pageNumber - 1) * PAGE_SIZE,
      }),
      store.publicCounts(),
    ]);
    return render(
      c,
      <BoardPage
        page={page}
        ideas={ideas.slice(0, PAGE_SIZE)}
        counts={counts}
        status={current}
        sort={sort}
        pageNumber={pageNumber}
        hasMore={ideas.length > PAGE_SIZE}
        notice={noticeOf(c)}
      />,
    );
  });

  app.get("/new", (c) => render(c, <NewIdeaPage page={pageOf(c)} form={{ title: "", body: "", email: "", name: "" }} />));

  app.post("/ideas", async (c) => {
    const get = await form(c);
    const page = pageOf(c);
    const values: IdeaForm = { title: get("title"), body: get("body"), email: get("email"), name: get("name") };
    const fail = (error: string, status: 400 | 429 | 503) => render(c, <NewIdeaPage page={page} form={values} error={error} />, status);
    if (get("website")) return c.redirect("/", 303);
    if (!(await allowIp(c, "feedback", 15))) return fail("You have sent a lot in a short time. Try again in an hour.", 429);
    let submission;
    try {
      submission = parseSubmission({ kind: "idea", ...values });
    } catch (error) {
      if (error instanceof InvalidInput) return fail(error.message, 400);
      throw error;
    }
    if (!page.viewer && !submission.email) return fail("Add your email so we can confirm the post.", 400);
    if (!page.viewer && !canEmail) return fail("Ideas can't be confirmed right now, because email isn't set up.", 503);
    if (await full()) return fail("This board is full for now. Try again later.", 429);

    const person = page.viewer
      ? await store.personByEmail(page.viewer.email, { verified: true })
      : await store.personByEmail(submission.email!, { verified: false });
    const item = await store.createItem({
      kind: "idea",
      title: submission.title,
      body: submission.body,
      person,
      publicName: submission.publicName,
      verified: Boolean(page.viewer),
      confirmed: Boolean(page.viewer),
      context: {},
      screenshot: null,
    });
    if (page.viewer) {
      await Promise.all([notifyOwners({ ...submission, number: item.number }), emitWebhook("item.created", item.number)]);
      return c.redirect(`/ideas/${item.number}?notice=posted`, 303);
    }
    if (!(await sendLink(c, { purpose: "publish", email: person.email!, itemId: item.id }))) {
      await store.deleteItem(item.id);
      return fail("We couldn't send the confirmation email. Try again later.", 503);
    }
    return message(c, 200, "Check your email", `We sent a link to ${person.email}. Open it to put your idea on the board.`, { href: "/", label: "See all ideas" });
  });

  app.get("/ideas/:number", async (c) => {
    const number = positive(c.req.param("number"));
    if (!number) return notFound(c);
    const page = pageOf(c);
    const idea = await store.publicIdea(number, page.viewer?.personId ?? null);
    if (idea) return render(c, <IdeaPage page={page} idea={idea} notice={noticeOf(c)} />);
    const target = await store.mergeTarget(number);
    return target ? c.redirect(`/ideas/${target}`, 302) : notFound(c);
  });

  app.post("/ideas/:number/vote", async (c) => {
    const number = positive(c.req.param("number"));
    if (!number) return notFound(c);
    const viewer = viewerOf(c);
    if (!viewer) return c.redirect(`/sign-in?next=${encodeURIComponent(`/ideas/${number}`)}`, 303);
    const get = await form(c);
    const person = await store.personByEmail(viewer.email, { verified: true });
    if (!(await store.toggleVote(number, person.id))) return notFound(c);
    return c.redirect(localPath(get("back"), `/ideas/${number}`), 303);
  });

  // Signing in

  app.get("/sign-in", (c) => {
    const next = localPath(c.req.query("next"));
    if (viewerOf(c)) return c.redirect(next, 302);
    return render(c, <SignInPage page={pageOf(c)} email="" next={next} />);
  });

  app.post("/sign-in", async (c) => {
    const get = await form(c);
    const next = localPath(get("next"));
    const email = normalizeEmail(get("email"));
    const fail = (error: string, status: 400 | 429 | 503) =>
      render(c, <SignInPage page={pageOf(c)} email={get("email")} next={next} error={error} />, status);
    if (!email) return fail("That email address doesn't look right.", 400);
    if (!canEmail) return fail("Signing in needs email, and it isn't set up yet.", 503);
    if (!(await allowIp(c, "sign-in", 10))) return fail("Too many tries. Wait an hour and try again.", 429);
    if (!(await sendLink(c, { purpose: "sign_in", email, next }))) return fail("We couldn't send the email. Try again later.", 503);
    return message(c, 200, "Check your email", `We sent a link to ${email}. It works for 20 minutes.`);
  });

  // Mail scanners open links, so opening one only shows a button. The button uses it up.
  const expired = (c: Ctx) =>
    message(c, 400, "This link has expired", "Links work once and only for a short time.", { href: "/sign-in", label: "Get a new link" });

  app.get("/link", async (c) => {
    const token = c.req.query("token") ?? "";
    const purpose = await store.linkPurpose(token);
    return purpose && purpose !== "connect" ? render(c, <LinkPage page={pageOf(c)} token={token} publish={purpose === "publish"} />) : expired(c);
  });

  app.post("/link", async (c) => {
    const get = await form(c);
    const link = await store.useLink(get("token"), ["sign_in", "publish"]);
    if (!link) return expired(c);
    const person = await store.personByEmail(link.email, { verified: true });
    await store.markSignedIn(person.id);
    signIn(c, person);
    if (link.purpose === "publish" && link.item_id) {
      const number = await store.publishIdea(link.item_id, person.id);
      if (!number) return notFound(c);
      const item = await store.item(number);
      if (item) await Promise.all([notifyOwners(item), emitWebhook("item.created", item)]);
      return c.redirect(`/ideas/${number}?notice=posted`, 303);
    }
    const owner = config.ownerEmails.includes(link.email);
    if (owner) await account?.confirm();
    return c.redirect(owner && (!link.next || link.next === "/") ? "/inbox" : localPath(link.next), 303);
  });

  app.post("/sign-out", (c) => {
    deleteCookie(c, cookieName, { path: "/", secure });
    return c.redirect("/", 303);
  });

  // OAuth 2.1 consent for MCP apps (owners only, CSRF-protected)

  app.get("/oauth/authorize", async (c) => {
    const reqUrl = new URL(c.req.url);
    const viewer = viewerOf(c);
    if (!viewer) {
      const next = localPath(reqUrl.pathname + reqUrl.search, "/inbox");
      return c.redirect(`/sign-in?next=${encodeURIComponent(next)}`, 303);
    }
    if (!viewer.owner) {
      return message(c, 403, "This inbox isn't yours", `${viewer.email} is not one of the owners.`, {
        href: "/",
        label: "See all ideas",
      });
    }
    const result = await readAuthorizeAsk(store, reqUrl.searchParams, origin);
    if (!result.ask) {
      return message(
        c,
        400,
        "This app can't connect",
        result.problem,
        result.back ? { href: result.back, label: "Back to the app" } : { href: "/settings", label: "Open settings" },
      );
    }
    const csrf = seal(config.secret, {
      purpose: "oauth_consent",
      email: viewer.email,
      clientId: result.ask.clientId,
      redirectUri: result.ask.redirectUri,
      codeChallenge: result.ask.codeChallenge,
      state: result.ask.state ?? "",
      exp: Math.floor(Date.now() / 1000) + 900,
    } satisfies ConsentCsrf);
    return render(c, <OAuthConsentPage page={pageOf(c)} ask={result.ask} {...receiver(result.ask.redirectUri)} csrf={csrf} />);
  });

  const wantsJson = (c: Ctx) => Boolean(c.req.header("accept")?.includes("application/json"));

  app.post("/oauth/authorize", async (c) => {
    const viewer = viewerOf(c);
    if (!viewer) return wantsJson(c) ? c.json({ url: "/sign-in" }) : c.redirect("/sign-in", 303);
    if (!viewer.owner) {
      const text = `${viewer.email} is not one of the owners.`;
      return wantsJson(c) ? c.json({ error: text }, 403) : message(c, 403, "This inbox isn't yours", text);
    }
    const params = new URLSearchParams(await c.req.text());
    const token = unseal<ConsentCsrf>(config.secret, params.get("csrf") ?? undefined);
    const result = await readAuthorizeAsk(store, params, origin);
    if (
      !result.ask ||
      !token ||
      token.purpose !== "oauth_consent" ||
      token.email !== viewer.email ||
      token.clientId !== result.ask.clientId ||
      token.redirectUri !== result.ask.redirectUri ||
      token.codeChallenge !== result.ask.codeChallenge ||
      token.state !== (result.ask.state ?? "")
    ) {
      if (wantsJson(c)) return c.json({ error: "That approval expired. Start connecting again from your app." }, 400);
      return message(c, 400, "That approval expired", "Start connecting again from your app.", {
        href: "/settings",
        label: "Open settings",
      });
    }
    const target =
      params.get("decision") === "deny"
        ? result.back
        : await issueAuthorizationCode(store, result.ask, origin, viewer.email);
    if (wantsJson(c)) return c.json({ url: target });
    return c.redirect(target, 303);
  });

  // The inbox. Everything below is for owners only.

  const ownersOnly: MiddlewareHandler<Env> = async (c, next) => {
    const viewer = viewerOf(c);
    if (!viewer) {
      const nextUrl = `/sign-in?next=${encodeURIComponent(c.req.method === "GET" ? c.req.path : "/inbox")}`;
      return wantsJson(c) ? c.json({ url: nextUrl }) : c.redirect(nextUrl, 303);
    }
    if (!viewer.owner) {
      const text = `${viewer.email} is not one of the owners.`;
      return wantsJson(c) ? c.json({ error: text }, 403) : message(c, 403, "This inbox isn't yours", text, { href: "/", label: "See all ideas" });
    }
    await next();
  };

  const settings = async (c: Ctx, extra: { code?: string; form?: ProjectForm; webhookUrl?: string | null; error?: string } = {}, status: HttpStatus = 200) => {
    const [currentWebhook, connectedApps] = await Promise.all([
      extra.webhookUrl !== undefined ? Promise.resolve(extra.webhookUrl) : activeWebhookUrl(),
      listConnectedApps(store),
    ]);
    return render(
      c,
      <SettingsPage
        page={pageOf(c)}
        hosted={Boolean(account)}
        customDomain={account?.customDomain}
        allowCustomDomain={Boolean(account?.entitlements?.allowCustomDomain)}
        allowWebhooks={allowWebhooks}
        webhookUrl={currentWebhook}
        webhookSigningSecret={allowWebhooks ? webhookSecret(config) : undefined}
        connectedApps={connectedApps}
        billing={account?.billing}
        notice={noticeOf(c)}
        {...extra}
      />,
      status,
    );
  };
  app.use("/settings", ownersOnly);
  app.use("/settings/*", ownersOnly);
  app.get("/settings", (c) => settings(c));
  app.post("/settings/apps/:id/revoke", async (c) => {
    await revokeConnectedApp(store, c.req.param("id"));
    return c.redirect("/settings?notice=revoked", 303);
  });
  if (account?.billing) {
    const billing = account.billing;
    app.get("/settings/billing", (c) => settings(c));
    app.post("/settings/billing/checkout", async (c) => {
      const get = await form(c);
      const requested = get("plan") === "team" && billing.hasTeam ? "team" : "pro";
      try {
        const url = await billing.checkout(requested, viewerOf(c)!.email, origin);
        if (wantsJson(c)) return c.json({ url });
        return c.redirect(url, 303);
      } catch (error) {
        if (error instanceof InvalidInput) {
          return wantsJson(c) ? c.json({ error: error.message }, 400) : settings(c, { error: error.message }, 400);
        }
        console.error("Stripe checkout failed:", error);
        const text = "We couldn't start checkout right now. Try again in a moment.";
        return wantsJson(c) ? c.json({ error: text }, 503) : settings(c, { error: text }, 503);
      }
    });
    app.post("/settings/billing/portal", async (c) => {
      try {
        const url = await billing.portal(origin);
        if (wantsJson(c)) return c.json({ url });
        return c.redirect(url, 303);
      } catch (error) {
        if (error instanceof InvalidInput) {
          return wantsJson(c) ? c.json({ error: error.message }, 400) : settings(c, { error: error.message }, 400);
        }
        console.error("Stripe billing portal failed:", error);
        const text = "We couldn't open the billing portal right now. Try again in a moment.";
        return wantsJson(c) ? c.json({ error: text }, 503) : settings(c, { error: text }, 503);
      }
    });
  }
  if (config.identityKey || config.agentKey) {
    app.post("/settings/code", async (c) => settings(c, { code: await store.createLink({ purpose: "connect", email: viewerOf(c)!.email, minutes: 60 }) }));
  }
  if (allowWebhooks) {
    app.post("/settings/webhook", async (c) => {
      const get = await form(c);
      const raw = get("webhook_url");
      try {
        const cleaned = await validateWebhookInput(raw);
        if (account?.setWebhook) await account.setWebhook(cleaned);
        else await store.setWebhookUrl(cleaned);
      } catch (error) {
        if (error instanceof InvalidInput) return settings(c, { webhookUrl: raw, error: error.message }, 400);
        throw error;
      }
      return c.redirect("/settings?notice=webhook", 303);
    });
  }
  if (account) {
    app.post("/settings/project", async (c) => {
      const get = await form(c);
      const values: ProjectForm = { name: get("name"), sites: get("sites"), owners: get("owners"), customDomain: get("custom_domain") };
      try {
        const name = cleanName(values.name);
        const sites = siteOrigins(list(values.sites));
        const owners = list(values.owners).map((value) => {
          const email = normalizeEmail(value);
          if (!email) throw new InvalidInput(`"${value.slice(0, 60)}" doesn't look like an email address.`);
          return email;
        });
        if (!owners.includes(viewerOf(c)!.email)) throw new InvalidInput("Keep your own email in the list, or you lose access.");
        if (owners.length > 20) throw new InvalidInput("A project can have 20 owners.");
        const customDomain = entitlements.allowCustomDomain
          ? cleanCustomDomain(values.customDomain, account.mainHost ?? new URL(config.url).host)
          : undefined;
        await account.save({ name, siteOrigins: sites, ownerEmails: [...new Set(owners)], customDomain });
      } catch (error) {
        if (error instanceof InvalidInput) return settings(c, { form: values, error: error.message }, 400);
        throw error;
      }
      return c.redirect("/settings?notice=saved", 303);
    });
    app.post("/settings/keys", async (c) => {
      await account.newKeys();
      return c.redirect("/settings?notice=keys", 303);
    });
    app.post("/settings/delete", async (c) => {
      const get = await form(c);
      if (get("confirm").trim().toLowerCase() !== config.name.toLowerCase()) return settings(c, { error: `Type ${config.name} to delete the project.` }, 400);
      await account.delete();
      deleteCookie(c, cookieName, { path: "/", secure });
      return message(c, 200, "Deleted", "The project and everything in it is gone.");
    });
  }

  const inboxFilterOf = (c: Ctx) => {
    const kind = KINDS.find((each) => each === c.req.query("kind"));
    const rawView = c.req.query("view");
    const view: InboxView = rawView === "closed" ? "closed" : rawView === "proposals" ? "proposals" : "active";
    const search = (c.req.query("q") ?? "").trim().slice(0, 100);
    const label = (c.req.query("label") ?? "").trim().toLowerCase().slice(0, 40) || undefined;
    const statuses: Status[] | undefined =
      view === "closed" ? ["done", "declined"] : view === "proposals" ? undefined : ["open", "planned", "in_progress"];
    return { kind, view, search, label, statuses, hasProposal: view === "proposals" };
  };

  const inbox = new Hono<Env>();
  inbox.use(ownersOnly);
  inbox.get("/", async (c) => {
    const { kind, view, search, label, statuses, hasProposal } = inboxFilterOf(c);
    const pageNumber = positive(c.req.query("page")) ?? 1;
    const [items, labels, proposalCount] = await Promise.all([
      store.items({
        kind,
        statuses,
        search,
        label,
        hasProposal,
        limit: PAGE_SIZE + 1,
        offset: (pageNumber - 1) * PAGE_SIZE,
      }),
      store.labels(),
      store.proposalCount(),
    ]);
    return render(
      c,
      <InboxPage
        page={pageOf(c)}
        items={items.slice(0, PAGE_SIZE)}
        kind={kind}
        view={view}
        search={search}
        label={label}
        labels={labels}
        proposalCount={proposalCount}
        pageNumber={pageNumber}
        hasMore={items.length > PAGE_SIZE}
        notice={noticeOf(c)}
      />,
    );
  });

  inbox.get("/export.json", async (c) => {
    const { kind, statuses, search, label, hasProposal } = inboxFilterOf(c);
    const items = await store.items({ kind, statuses, search, label, hasProposal, limit: EXPORT_LIMIT, offset: 0 });
    c.header("Cache-Control", "private, no-store");
    c.header("Content-Disposition", 'attachment; filename="frondback-export.json"');
    return c.json({
      exported_at: new Date().toISOString(),
      project: { name: config.name, url: config.url },
      items: items.map((item) => ({
        number: item.number,
        kind: item.kind,
        status: item.status,
        title: item.title,
        body: item.body,
        labels: item.labels,
        votes: item.kind === "idea" ? item.votes : undefined,
        confirmed: item.confirmed,
        hidden: item.hidden,
        verified: item.verified,
        reporter_email: item.email,
        reporter_name: item.name,
        pull_request: item.pr_url,
        proposal: item.proposal,
        context: item.context,
        has_screenshot: item.has_screenshot,
        created_at: item.created_at,
      })),
    });
  });

  inbox.get("/export.csv", async (c) => {
    const { kind, statuses, search, label, hasProposal } = inboxFilterOf(c);
    const items = await store.items({ kind, statuses, search, label, hasProposal, limit: EXPORT_LIMIT, offset: 0 });
    const header = ["number", "kind", "status", "title", "body", "labels", "votes", "reporter_email", "reporter_name", "verified", "confirmed", "source", "page", "pull_request", "created_at"];
    const rows = items.map((item) =>
      [
        item.number,
        item.kind,
        item.status,
        item.title,
        item.body,
        item.labels.join(", "),
        item.kind === "idea" ? item.votes : "",
        item.email ?? "",
        item.name ?? "",
        item.verified,
        item.confirmed,
        item.context.source ?? "",
        item.context.page ?? "",
        item.pr_url ?? "",
        item.created_at.toISOString(),
      ]
        .map(csvCell)
        .join(","),
    );
    return c.body(`${header.join(",")}\n${rows.join("\n")}\n`, 200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Content-Disposition": 'attachment; filename="frondback-export.csv"',
    });
  });

  const itemOf = async (c: Ctx) => {
    const number = positive(c.req.param("number"));
    return number ? store.item(number) : null;
  };
  const showItem = async (c: Ctx, item: Item, extra: { notice?: string; error?: string } = {}, status: 200 | 400 = 200) => {
    const [messages, duplicates] = await Promise.all([store.messages(item.id), store.mergedItems(item.id)]);
    return render(c, <ItemPage page={pageOf(c)} item={item} messages={messages} duplicates={duplicates} {...extra} />, status);
  };
  const back = (c: Ctx, item: Item, notice: keyof typeof NOTICES) => c.redirect(`/inbox/${item.number}?notice=${notice}`, 303);

  inbox.get("/:number", async (c) => {
    const item = await itemOf(c);
    return item ? showItem(c, item, { notice: noticeOf(c) }) : notFound(c);
  });

  inbox.get("/:number/screenshot", async (c) => {
    const number = positive(c.req.param("number"));
    const shot = number ? await store.screenshot(number) : null;
    if (!shot) return notFound(c);
    return c.body(new Uint8Array(shot.data), 200, { "Content-Type": shot.mime, "Cache-Control": "private, no-store" });
  });

  inbox.post("/:number/:action", async (c) => {
    const item = await itemOf(c);
    if (!item) return notFound(c);
    const get = await form(c);
    const body = get("body").replace(/\r\n?/g, "\n").trim().slice(0, 5000);

    switch (c.req.param("action")) {
      case "status": {
        const status = get("status");
        if (!isStatus(status)) return showItem(c, item, { error: "Pick a status." }, 400);
        const previousStatus = item.status;
        await store.setStatus(item.id, status);
        if (status !== previousStatus) await emitWebhook("item.status_changed", item.number, { previousStatus });
        return back(c, item, "status");
      }
      case "labels":
        await store.setLabels(item.id, cleanLabels(get("labels").split(",")));
        return back(c, item, "labels");
      case "message": {
        if (!body) return showItem(c, item, { error: "Write something first." }, 400);
        if (get("kind") === "reply") {
          if (item.kind === "idea" ? !item.confirmed || item.hidden : !item.email) {
            return showItem(c, item, { error: "There is nobody to send a reply to." }, 400);
          }
          return back(c, item, (await sendReply(item, body)) ? "reply" : "replied_no_email");
        }
        await store.addMessage(item.id, "note", "owner", body);
        return back(c, item, "note");
      }
      case "publish":
        if (item.kind === "idea" && !item.confirmed && (await store.confirmItem(item.id))) {
          await emitWebhook("item.created", item.number);
        }
        return back(c, item, "posted");
      case "hidden": {
        const hidden = get("hidden") === "1";
        await store.setHidden(item.id, hidden);
        return back(c, item, hidden ? "hidden" : "shown");
      }
      case "merge": {
        const number = positive(get("into"));
        const into = number ? await store.item(number) : null;
        if (!into || !(await store.merge(item, into))) {
          return showItem(c, item, { error: "Pick another item of the same type that isn't merged itself." }, 400);
        }
        return back(c, into, "merged");
      }
      case "proposal": {
        const { proposal } = item;
        if (!proposal) return showItem(c, item, { error: "That suggestion is already handled." }, 400);
        if (get("action") !== "approve") {
          await store.setProposal(item.id, null);
          return back(c, item, "dismissed");
        }
        if (proposal.duplicate_of) {
          const into = await store.item(proposal.duplicate_of);
          if (!into || !(await store.merge(item, into))) {
            return showItem(c, item, { error: `It can't be merged into #${proposal.duplicate_of}.` }, 400);
          }
          return back(c, into, "merged");
        }
        await store.setProposal(item.id, null);
        if (proposal.status) {
          const previousStatus = item.status;
          await store.setStatus(item.id, proposal.status);
          if (proposal.status !== previousStatus) await emitWebhook("item.status_changed", item.number, { previousStatus });
        }
        const reply = get("reply").replace(/\r\n?/g, "\n").trim().slice(0, 5000);
        const sent = proposal.reply && reply ? await sendReply(item, reply) : true;
        return back(c, item, sent ? "approved" : "replied_no_email");
      }
      case "delete":
        if (get("scope") === "person" && item.person_id) await store.deletePerson(item.person_id);
        else await store.deleteItem(item.id);
        return c.redirect("/inbox?notice=deleted", 303);
      default:
        return notFound(c);
    }
  });

  app.route("/inbox", inbox);
  return app;
}
