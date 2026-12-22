import { createHash } from "node:crypto";
import { Hono, type Context as HonoContext } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { HtmlEscapedString } from "hono/utils/html";
import appJs from "asset:app.js";
import familjen from "asset:familjen-500.woff2";
import inter400 from "asset:inter-400.woff2";
import inter500 from "asset:inter-500.woff2";
import styles from "asset:styles.css";
import widgetJs from "asset:widget.js";
import screenshotJs from "asset:widget-screenshot.js";
import { agentApi } from "./agent.ts";
import type { Config } from "./config.ts";
import { normalizeEmail, pseudonym, seal, unseal, verifyIdentity } from "./crypto.ts";
import { sendMail } from "./email.ts";
import { STATUSES, type Item, type Kind, type Person, type Status, type Store } from "./store.ts";
import { cleanLabels, InvalidInput, parseSubmission } from "./submission.ts";
import { BoardPage, IdeaPage, LinkPage, MessagePage, NewIdeaPage, SignInPage, type IdeaForm } from "./views/board.tsx";
import { InboxPage, ItemPage } from "./views/inbox.tsx";
import { RETURN, STEM, type Page, type Viewer } from "./views/shared.tsx";

type Session = { personId: string; email: string; exp: number };
export type Env = { Bindings: { clientIp?: string } };
type Ctx = HonoContext<Env>;

const SESSION_DAYS = 30;
const PAGE_SIZE = 30;
const assetVersion = createHash("sha256").update(styles).update(appJs).digest("hex").slice(0, 10);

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
};

/** Only paths on this site, so a crafted link can't send people elsewhere. */
function localPath(value: unknown, fallback = "/"): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.length > 500 || /[\\\s\u0000-\u001f]/.test(value)) return fallback;
  const url = new URL(value, "https://local.invalid");
  return url.host === "local.invalid" && !value.startsWith("//") ? url.pathname + url.search + url.hash : fallback;
}

const positive = (value: unknown) => (typeof value === "string" && /^[1-9]\d{0,8}$/.test(value) ? Number(value) : null);
const isStatus = (value: unknown): value is Status => STATUSES.includes(value as Status);

/** One IPv6 customer usually holds a whole /64, so count that as one visitor. */
function network(ip = "unknown") {
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head = "", tail] = ip.split("::");
  const left = head.split(":").filter(Boolean);
  const right = tail?.split(":").filter(Boolean) ?? [];
  const zeros = tail === undefined ? 0 : 8 - left.length - right.length;
  return [...left, ...Array<string>(Math.max(0, zeros)).fill("0"), ...right].slice(0, 4).join(":");
}

export function createApp(config: Config, store: Store) {
  const app = new Hono<Env>();
  const origin = new URL(config.url).origin;
  const secure = config.url.startsWith("https://");
  const cookieName = secure ? "__Host-frondback" : "frondback";

  // Request helpers

  const viewerOf = (c: Ctx): Viewer => {
    const session = unseal<Session>(config.secret, getCookie(c, cookieName));
    return session && { personId: session.personId, email: session.email, owner: config.ownerEmails.includes(session.email) };
  };
  const pageOf = (c: Ctx): Page => ({ config, viewer: viewerOf(c), assetVersion });
  const render = (c: Ctx, view: unknown, status: 200 | 400 | 403 | 404 | 429 | 503 = 200) =>
    c.html(("<!doctype html>" + String(view)) as string as HtmlEscapedString, status);
  const message = (c: Ctx, status: 200 | 400 | 403 | 404 | 429 | 503, title: string, body: string, action?: { href: string; label: string }) =>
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

  /** Mail that a visitor can trigger to an address they typed, so it is capped per address and overall. */
  const sendLink = async (input: { purpose: "sign_in" | "publish"; email: string; itemId?: string; next?: string }) => {
    if (!(await store.allow(`link:${pseudonym(config.secret, input.email)}`, 5, 60))) return false;
    if (!(await store.allow("link:all", 200, 60))) return false;
    const publish = input.purpose === "publish";
    const token = await store.createLink({ ...input, minutes: publish ? 24 * 60 : 20 });
    return sendMail(config, {
      to: input.email,
      subject: publish ? `Confirm your idea for ${config.name}` : `Sign in to ${config.name} feedback`,
      text: publish
        ? `You shared an idea for ${config.name}. Open the link to put it on the public board. It works for 24 hours.\n\nIf this wasn't you, ignore this email and nothing is posted.`
        : `Open the link to sign in to ${config.name} feedback. It works once, for 20 minutes.\n\nIf you didn't ask for this, ignore this email.`,
      link: { label: publish ? "Post my idea" : "Sign in", url: `${config.url}/link?token=${token}` },
    });
  };

  const canEmail = Boolean(config.email) || !config.production;

  const notifyOwners = async (item: { number: number; kind: Kind; title: string; body: string }) => {
    if (!(await store.allow("notify", 30, 60))) return;
    await Promise.all(
      config.ownerEmails.map((to) =>
        sendMail(config, {
          to,
          subject: `${item.kind === "bug" ? "Bug" : "Idea"}: ${item.title}`,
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
    return sendMail(config, {
      to: item.email,
      subject: `Re: ${item.title}`,
      text: `You wrote to ${config.name}: "${item.title}"\n\n${body}`,
      link: item.kind === "idea" ? { label: "See it on the board", url: `${config.url}/ideas/${item.number}` } : undefined,
    });
  };

  // Every request

  app.use(async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "same-origin");
    if (secure) c.header("Strict-Transport-Security", "max-age=31536000");
    if (c.res.headers.get("content-type")?.startsWith("text/html")) {
      c.header("Cache-Control", "private, no-store");
      c.header(
        "Content-Security-Policy",
        "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' data:; script-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      );
    }
  });
  app.use(bodyLimit({ maxSize: 4_000_000, onError: (c) => c.json({ error: "That is too large. The limit is 4 MB." }, 413) }));
  app.onError((error, c) => {
    console.error(`${c.req.method} ${c.req.path}`, error);
    if (c.req.path.startsWith("/api/")) return c.json({ error: "Something went wrong. Try again in a moment." }, 500);
    return c.text("Something went wrong. Try again in a moment.", 500);
  });
  app.notFound((c) => (c.req.path.startsWith("/api/") ? c.json({ error: "Not found" }, 404) : notFound(c)));

  // Assets

  const asset = (path: string, body: string | Uint8Array, type: string, cache: string, crossOrigin = false) =>
    app.get(path, (c) =>
      c.body(body as string, 200, {
        "Content-Type": type,
        "Cache-Control": cache,
        ...(crossOrigin ? { "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin" } : {}),
      }),
    );
  const forever = "public, max-age=31536000, immutable";
  const short = "public, max-age=300, stale-while-revalidate=86400";
  asset("/styles.css", styles, "text/css; charset=utf-8", forever);
  asset("/app.js", appJs, "text/javascript; charset=utf-8", forever);
  asset("/fonts/familjen-500.woff2", familjen, "font/woff2", forever, true);
  asset("/fonts/inter-400.woff2", inter400, "font/woff2", forever, true);
  asset("/fonts/inter-500.woff2", inter500, "font/woff2", forever, true);
  asset(
    "/icon.svg",
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" rx="22" fill="#090c0a"/><g transform="translate(12 12) scale(.75)"><path fill="#fafbfa" d="${STEM}"/><path fill="#49d063" d="${RETURN}"/></g></svg>`,
    "image/svg+xml",
    short,
  );
  asset(
    "/widget.js",
    widgetJs.replace('"__FRONDBACK_CONFIG__"', () => JSON.stringify({ url: config.url, name: config.name })),
    "text/javascript; charset=utf-8",
    short,
    true,
  );
  asset("/widget-screenshot.js", screenshotJs, "text/javascript; charset=utf-8", short, true);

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

  const corsHeaders = (c: Ctx): boolean => {
    const from = c.req.header("origin");
    c.header("Vary", "Origin");
    if (!from || (from !== origin && !config.siteOrigins.includes(from))) return false;
    c.header("Access-Control-Allow-Origin", from);
    c.header("Access-Control-Allow-Methods", "POST");
    c.header("Access-Control-Allow-Headers", "authorization, content-type");
    c.header("Access-Control-Max-Age", "7200");
    return true;
  };
  app.options("/api/feedback", (c) => (corsHeaders(c) ? c.body(null, 204) : c.body(null, 403)));

  app.post("/api/feedback", async (c) => {
    if (!corsHeaders(c)) return c.json({ error: "This site isn't listed in FRONDBACK_SITE_URL." }, 403);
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
      const sent = await sendLink({ purpose: "publish", email: person!.email!, itemId: item.id });
      if (!sent) {
        await store.deleteItem(item.id);
        return c.json({ error: "We couldn't send the confirmation email. Try again later." }, 503);
      }
      return c.json({ number: item.number, state: "confirm_email" }, 201);
    }
    await notifyOwners({ ...submission, number: item.number });
    return c.json({ number: item.number, state: "received", ...(isIdea ? { url: `${config.url}/ideas/${item.number}` } : {}) }, 201);
  });

  if (config.agentKey) app.route("/api/agent", agentApi(config, store));

  // Pages. Browsers send Origin on every form post, so this stops other sites from posting as you.

  app.use(async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("origin") !== origin) {
      return message(c, 403, "That didn't work", "The form was sent from another address. Open the page again and retry.");
    }
    await next();
  });

  const form = async (c: Ctx) => {
    const data = await c.req.parseBody();
    return (key: string) => (typeof data[key] === "string" ? (data[key] as string) : "");
  };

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
      await notifyOwners({ ...submission, number: item.number });
      return c.redirect(`/ideas/${item.number}?notice=posted`, 303);
    }
    if (!(await sendLink({ purpose: "publish", email: person.email!, itemId: item.id }))) {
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
    if (!(await sendLink({ purpose: "sign_in", email, next }))) return fail("We couldn't send the email. Try again later.", 503);
    return message(c, 200, "Check your email", `We sent a link to ${email}. It works for 20 minutes.`);
  });

  // Mail scanners open links, so opening one only shows a button. The button uses it up.
  const expired = (c: Ctx) =>
    message(c, 400, "This link has expired", "Links work once and only for a short time.", { href: "/sign-in", label: "Get a new link" });

  app.get("/link", async (c) => {
    const token = c.req.query("token") ?? "";
    const purpose = await store.linkPurpose(token);
    return purpose ? render(c, <LinkPage page={pageOf(c)} token={token} publish={purpose === "publish"} />) : expired(c);
  });

  app.post("/link", async (c) => {
    const get = await form(c);
    const link = await store.useLink(get("token"));
    if (!link) return expired(c);
    const person = await store.personByEmail(link.email, { verified: true });
    signIn(c, person);
    if (link.purpose === "publish" && link.item_id) {
      const number = await store.publishIdea(link.item_id, person.id);
      if (!number) return notFound(c);
      const item = await store.item(number);
      if (item) await notifyOwners(item);
      return c.redirect(`/ideas/${number}?notice=posted`, 303);
    }
    const owner = config.ownerEmails.includes(link.email);
    return c.redirect(owner && (!link.next || link.next === "/") ? "/inbox" : localPath(link.next), 303);
  });

  app.post("/sign-out", (c) => {
    deleteCookie(c, cookieName, { path: "/", secure });
    return c.redirect("/", 303);
  });

  // The inbox. Everything below is for owners only.

  const inbox = new Hono<Env>();
  inbox.use(async (c, next) => {
    const viewer = viewerOf(c);
    if (!viewer) return c.redirect(`/sign-in?next=${encodeURIComponent(c.req.method === "GET" ? c.req.path : "/inbox")}`, 303);
    if (!viewer.owner) return message(c, 403, "This inbox isn't yours", `${viewer.email} is not one of the owners.`, { href: "/", label: "See all ideas" });
    await next();
  });

  inbox.get("/", async (c) => {
    const kind = c.req.query("kind");
    const view = c.req.query("view") === "closed" ? "closed" : "active";
    const search = (c.req.query("q") ?? "").trim().slice(0, 100);
    const pageNumber = positive(c.req.query("page")) ?? 1;
    const items = await store.items({
      kind: kind === "bug" || kind === "idea" ? kind : undefined,
      statuses: view === "closed" ? ["done", "declined"] : ["open", "planned", "in_progress"],
      search,
      limit: PAGE_SIZE + 1,
      offset: (pageNumber - 1) * PAGE_SIZE,
    });
    return render(
      c,
      <InboxPage
        page={pageOf(c)}
        items={items.slice(0, PAGE_SIZE)}
        kind={kind === "bug" || kind === "idea" ? kind : undefined}
        view={view}
        search={search}
        pageNumber={pageNumber}
        hasMore={items.length > PAGE_SIZE}
        notice={noticeOf(c)}
      />,
    );
  });

  const itemOf = async (c: Ctx) => {
    const number = positive(c.req.param("number"));
    return number ? store.item(number) : null;
  };
  const showItem = async (c: Ctx, item: Item, extra: { notice?: string; error?: string } = {}, status: 200 | 400 = 200) =>
    render(c, <ItemPage page={pageOf(c)} item={item} messages={await store.messages(item.id)} {...extra} />, status);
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
        await store.setStatus(item.id, status);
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
        if (proposal.status) await store.setStatus(item.id, proposal.status);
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
