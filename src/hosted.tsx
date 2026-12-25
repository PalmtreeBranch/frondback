import { Hono } from "hono";
import { createApp } from "./app.tsx";
import {
  createBillingPortalSession,
  createCheckoutSession,
  handleStripeWebhookEvent,
  StripeWebhookError,
  verifyStripeSignature,
} from "./billing.ts";
import type { Server } from "./config.ts";
import { normalizeEmail, pseudonym } from "./crypto.ts";
import type { Sql } from "./db.ts";
import { sendMail } from "./email.ts";
import { basics, form, network, render, sameOriginPosts, type Ctx, type Env } from "./http.ts";
import { mountLegalPages } from "./legal.tsx";
import {
  cleanName,
  projectConfig,
  projectEntitlements,
  Projects,
  projectUrl,
  siteOrigins,
  type Entitlements,
  type Project,
} from "./projects.ts";
import { Store, type ScreenshotStore } from "./store.ts";
import { InvalidInput } from "./submission.ts";
import { FindPage, HomeMessage, HomePage, type StartForm } from "./views/home.tsx";

type Handler = { fetch(request: Request, env: { clientIp?: string }): Response | Promise<Response> };

export type HostedOptions = {
  screenshots?: ScreenshotStore;
  entitlementsFor?: (project: Project) => Entitlements;
};

/**
 * The hosted version. The main address signs people up, and each project gets its
 * own address below it (or its own custom domain), where the same app runs as on a self-hosted install.
 */
export function createHosted(server: Server, sql: Sql, options: HostedOptions = {}): Handler {
  const projects = new Projects(sql);
  const home = createHome(server, sql, projects);
  const mainUrl = new URL(server.url);
  const mainHost = mainUrl.host.toLowerCase();
  const apps = new Map<string, { version: number; app: Handler }>();

  const appFor = (project: Project, activeOrigin: string): Handler => {
    const cacheKey = `${project.id}:${activeOrigin}`;
    const version = project.updated_at.getTime();
    const cached = apps.get(cacheKey);
    if (cached?.version === version) return cached.app;
    const entitlements = options.entitlementsFor ? options.entitlementsFor(project) : projectEntitlements(project);
    const app = createApp(projectConfig(server, project, activeOrigin), new Store(sql, project.id, options.screenshots), {
      entitlements,
      customDomain: project.custom_domain,
      mainHost,
      legalBaseUrl: server.operator ? server.url : undefined,
      billing: server.billing
        ? {
            plan: project.plan || "free",
            status: project.billing_status || "none",
            hasCustomer: Boolean(project.stripe_customer_id),
            hasTeam: Boolean(server.billing.teamPriceId),
            checkout: (plan, ownerEmail, returnOrigin) =>
              createCheckoutSession(server.billing!, { project, plan, ownerEmail, returnOrigin }),
            portal: async (returnOrigin) => {
              const latest = await projects.byId(project.id);
              const customerId = latest?.stripe_customer_id ?? project.stripe_customer_id;
              if (!customerId) throw new InvalidInput("No billing account exists for this project yet.");
              return createBillingPortalSession(server.billing!, { customerId, returnOrigin });
            },
          }
        : undefined,
      save: (input) => projects.update(project.id, input),
      setWebhook: (url) => projects.setWebhook(project.id, url),
      newKeys: () => projects.newKeys(project.id),
      confirm: () => projects.confirm(project.id),
      delete: async () => {
        if (options.screenshots?.delete) {
          const shots = await sql<{ id: string }[]>`select id from frondback.items where project_id = ${project.id} and has_screenshot`;
          await Promise.all(shots.map((row) => options.screenshots!.delete!(project.id, row.id).catch(() => {})));
        }
        await projects.delete(project.id);
      },
    });
    apps.delete(cacheKey);
    apps.set(cacheKey, { version, app });
    if (apps.size > 200) apps.delete(apps.keys().next().value!);
    return app;
  };

  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      const host = url.host.toLowerCase();
      if (host === mainHost) return home.fetch(request, env);
      const slug = host.endsWith(`.${mainHost}`) ? host.slice(0, -mainHost.length - 1) : "";
      let project: Project | null = null;
      if (slug) {
        project = /^[a-z0-9-]{1,40}$/.test(slug) ? await projects.bySlug(slug) : null;
      } else {
        const hostname = url.hostname.toLowerCase();
        if (hostname.includes(".") && !/^(localhost|127\.0\.0\.1)$/.test(hostname)) {
          project = await projects.byCustomDomain(hostname);
        }
        if (!project && url.pathname === "/health" && (request.method === "GET" || request.method === "HEAD")) {
          return home.fetch(new Request(new URL("/health", server.url), { method: request.method }), env);
        }
      }
      // Until its owner has opened the emailed link, a project has nothing but that link.
      const open = project?.confirmed_at || url.pathname === "/link" || /^\/(styles\.css|app\.js|icon\.svg|fonts\/)/.test(url.pathname);
      if (!project || !open) return home.fetch(new Request(new URL("/no-project", server.url)), env);
      const activeOrigin = `${mainUrl.protocol}//${host}`;
      return appFor(project, activeOrigin).fetch(request, env);
    },
  };
}

function createHome(server: Server, sql: Sql, projects: Projects) {
  const app = new Hono<Env>();
  const limits = new Store(sql);
  const empty: StartForm = { name: "", site: "", email: "" };
  const allowIp = (c: Ctx, action: string, max: number) => limits.allow(`${action}:${pseudonym(server.secret, network(c.env?.clientIp))}`, max, 60);
  const allowEmail = (action: string, email: string, max: number) => limits.allow(`${action}:${pseudonym(server.secret, email)}`, max, 24 * 60);
  const missing = (c: Ctx) =>
    render(c, <HomeMessage server={server} title="Nothing here" body="There is no Frondback at this address." action={{ href: server.url, label: "Go to Frondback" }} />, 404);

  basics(app, server);
  app.notFound((c) => (c.req.path.startsWith("/api/") ? c.json({ error: "Not found" }, 404) : missing(c)));
  app.get("/health", async (c) => {
    c.header("Cache-Control", "no-store");
    try {
      await limits.ping();
    } catch (error) {
      console.error("Database check failed:", error);
      return c.json({ ok: false, database: false, hosted: true }, 503);
    }
    return c.json({ ok: true, database: true, email: Boolean(server.email), hosted: true });
  });

  if (server.billing) {
    const billing = server.billing;
    const MAX_STRIPE_WEBHOOK_BYTES = 256_000;
    app.post("/api/stripe/webhook", async (c) => {
      c.header("Cache-Control", "no-store");
      const declaredLength = Number(c.req.header("content-length") ?? 0);
      if (declaredLength > MAX_STRIPE_WEBHOOK_BYTES) {
        return c.json({ error: "Webhook payload is too large." }, 413);
      }
      const rawBody = await c.req.text();
      if (Buffer.byteLength(rawBody) > MAX_STRIPE_WEBHOOK_BYTES) {
        return c.json({ error: "Webhook payload is too large." }, 413);
      }
      let event;
      try {
        event = verifyStripeSignature(rawBody, c.req.header("stripe-signature"), billing.webhookSecret);
      } catch (error) {
        if (error instanceof StripeWebhookError) return c.json({ error: error.message }, 400);
        throw error;
      }
      await handleStripeWebhookEvent(projects, billing, event);
      return c.json({ received: true });
    });
  }

  sameOriginPosts(app, new URL(server.url).origin, (c) =>
    render(c, <HomeMessage server={server} title="That didn't work" body="The form was sent from another address. Open the page again and retry." />, 403),
  );

  app.get("/", (c) => render(c, <HomePage server={server} form={empty} />));
  mountLegalPages(app, server);

  app.post("/start", async (c) => {
    const get = await form(c);
    const values: StartForm = { name: get("name"), site: get("site"), email: get("email") };
    const fail = (error: string, status: 400 | 429 | 503) => render(c, <HomePage server={server} form={values} error={error} />, status);
    if (get("website")) return c.redirect("/", 303);
    const email = normalizeEmail(values.email);
    if (!email) return fail("That email address doesn't look right.", 400);
    let name, sites;
    try {
      name = cleanName(values.name);
      sites = siteOrigins([values.site.trim()].filter(Boolean));
    } catch (error) {
      if (error instanceof InvalidInput) return fail(error.message, 400);
      throw error;
    }
    if (!(await allowIp(c, "start", 5)) || !(await allowEmail("start", email, 5)) || !(await limits.allow("start:all", 300, 24 * 60))) {
      return fail("Too many tries. Wait a while and try again.", 429);
    }
    const project = await projects.create({ name, siteOrigins: sites, owner: email });
    const url = projectUrl(server, project.slug);
    const token = await new Store(sql, project.id).createLink({ purpose: "sign_in", email, next: "/settings?notice=welcome", minutes: 24 * 60 });
    // The name is left out: someone could use it to send a message to a stranger.
    const sent = await sendMail(server, {
      to: email,
      subject: "Finish setting up Frondback",
      text: `Open the link to finish setting up your feedback inbox at ${url}. It works once, for 24 hours.\n\nIf this wasn't you, ignore this email and nothing is created.`,
      link: { label: "Finish setting up", url: `${url}/link?token=${token}` },
    });
    if (!sent) {
      await projects.delete(project.id);
      return fail("We couldn't send the email. Try again later.", 503);
    }
    return render(c, <HomeMessage server={server} title="Check your email" body={`We sent a link to ${email}. Open it to finish setting up.`} />);
  });

  app.get("/find", (c) => render(c, <FindPage server={server} email="" />));
  app.post("/find", async (c) => {
    const get = await form(c);
    const email = normalizeEmail(get("email"));
    if (!email) return render(c, <FindPage server={server} email={get("email")} error="That email address doesn't look right." />, 400);
    if (!(await allowIp(c, "find", 10)) || !(await allowEmail("find", email, 5))) {
      return render(c, <FindPage server={server} email={email} error="Too many tries. Wait a while and try again." />, 429);
    }
    const owned = await projects.byOwner(email);
    if (owned.length) {
      await sendMail(server, {
        to: email,
        subject: "Your Frondback inboxes",
        text: `These are the inboxes you can open:\n\n${owned.map((project) => `${project.name}: ${projectUrl(server, project.slug)}/inbox`).join("\n")}`,
      });
    }
    // The same answer either way, so nobody can test which addresses have an account.
    return render(c, <HomeMessage server={server} title="Check your email" body={`If ${email} owns a project, we sent its address there.`} />);
  });
  return app;
}
