import { siteOriginPattern, type Config, type Server } from "./config.ts";
import { deriveKey } from "./crypto.ts";
import type { Sql } from "./db.ts";
import { InvalidInput } from "./submission.ts";

export type Entitlements = {
  plan: string;
  itemsPerMonth: number;
  visitorMailPerDay: number;
  ownerMailPerDay: number;
  allowCustomDomain: boolean;
  allowWebhooks: boolean;
  hideBranding: boolean;
};

export const PLAN_ENTITLEMENTS: Record<string, Entitlements> = {
  free: {
    plan: "free",
    itemsPerMonth: 1000,
    visitorMailPerDay: 100,
    ownerMailPerDay: 200,
    allowCustomDomain: false,
    allowWebhooks: true,
    hideBranding: false,
  },
  pro: {
    plan: "pro",
    itemsPerMonth: 10_000,
    visitorMailPerDay: 1000,
    ownerMailPerDay: 1000,
    allowCustomDomain: true,
    allowWebhooks: true,
    hideBranding: true,
  },
  team: {
    plan: "team",
    itemsPerMonth: 50_000,
    visitorMailPerDay: 5000,
    ownerMailPerDay: 5000,
    allowCustomDomain: true,
    allowWebhooks: true,
    hideBranding: true,
  },
};

export const DEFAULT_HOSTED_ENTITLEMENTS: Entitlements = PLAN_ENTITLEMENTS.free!;

export type Project = {
  id: string;
  slug: string;
  name: string;
  site_origins: string[];
  owner_emails: string[];
  key_version: number;
  custom_domain: string | null;
  plan: string;
  entitlements: Partial<Entitlements> | null;
  webhook_url: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  billing_status: string;
  confirmed_at: Date | null;
  suspended_at: Date | null;
  updated_at: Date;
};

export function projectEntitlements(project: Pick<Project, "plan" | "entitlements">): Entitlements {
  const base = PLAN_ENTITLEMENTS[project.plan] ?? DEFAULT_HOSTED_ENTITLEMENTS;
  return { ...base, plan: project.plan || base.plan, ...(project.entitlements ?? {}) };
}

const RESERVED = new Set(
  "www app api admin mail email smtp ftp docs help support status blog feedback login signin sign-in account accounts billing pay secure security cdn static assets dev test staging demo frondback".split(" "),
);

/** Names go into emails we send, so they can't carry a link or a message. */
export function cleanName(value: string): string {
  const name = value.replace(/\s+/g, " ").trim();
  if (name.length < 2 || name.length > 40) throw new InvalidInput("Use a name between 2 and 40 characters.");
  if (/https?:|www\.|[/@<>\\]/i.test(name) || /[\u0000-\u001f\u007f]/.test(name)) throw new InvalidInput("Use only the product's name, without links or addresses.");
  return name;
}

export function cleanCustomDomain(value: string | undefined, mainHost: string): string | null {
  const trimmed = (value ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, "");
  if (!trimmed) return null;
  if (trimmed.length > 253 || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(trimmed)) {
    throw new InvalidInput(`"${value?.slice(0, 60)}" doesn't look like a domain name, such as feedback.example.com.`);
  }
  const baseHost = mainHost.split(":")[0]!.toLowerCase();
  if (trimmed === baseHost || trimmed.endsWith(`.${baseHost}`)) {
    throw new InvalidInput(`Use a domain you own, not an address under ${baseHost}.`);
  }
  return trimmed;
}

/** "acme.com" becomes both https://acme.com and https://www.acme.com; wildcards like *.acme.com or *-team.vercel.app are preserved. */
export function siteOrigins(values: string[]): string[] {
  const origins = values.flatMap((value) => {
    const withProto = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    if (value.includes("*")) {
      try {
        return [siteOriginPattern(withProto, "Site")];
      } catch {
        throw new InvalidInput(`"${value.slice(0, 60)}" must look like *.example.com or *-team.vercel.app.`);
      }
    }
    let url: URL;
    try {
      url = new URL(withProto);
    } catch {
      throw new InvalidInput(`"${value.slice(0, 60)}" doesn't look like a web address.`);
    }
    const { hostname } = url;
    if (!hostname.includes(".") || url.username || url.password) throw new InvalidInput(`"${value.slice(0, 60)}" doesn't look like a web address.`);
    const bare = hostname.replace(/^www\./, "");
    return bare.split(".").length === 2 ? [bare, `www.${bare}`].map((host) => `${url.protocol}//${host}${url.port ? `:${url.port}` : ""}`) : [url.origin];
  });
  if (!origins.length) throw new InvalidInput("Add the address of your product.");
  return [...new Set(origins)].slice(0, 20);
}

const slugOf = (name: string) =>
  name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32).replace(/-+$/, "");

export function projectUrl(server: Server, slugOrProject: string | Pick<Project, "slug" | "custom_domain">) {
  const url = new URL(server.url);
  if (typeof slugOrProject !== "string" && slugOrProject.custom_domain) {
    return `${url.protocol}//${slugOrProject.custom_domain}${url.port ? `:${url.port}` : ""}`;
  }
  const slug = typeof slugOrProject === "string" ? slugOrProject : slugOrProject.slug;
  return `${url.protocol}//${slug}.${url.host}`;
}

/** Everything one project needs, in the same shape as a self-hosted install. */
export function projectConfig(server: Server, project: Project, activeOrigin?: string): Config {
  const key = (purpose: string) => deriveKey(server.secret, `${purpose}:${project.id}:${project.key_version}`);
  return {
    ...server,
    url: activeOrigin ?? projectUrl(server, project),
    secret: deriveKey(server.secret, `project:${project.id}`),
    projectId: project.id,
    name: project.name,
    siteOrigins: project.site_origins,
    ownerEmails: project.owner_emails,
    identityKey: key("identity"),
    agentKey: key("agent"),
    webhookUrl: project.webhook_url,
  };
}

export class Projects {
  constructor(private sql: Sql) {}

  async bySlug(slug: string): Promise<Project | null> {
    const [project] = await this.sql<Project[]>`select * from frondback.projects where slug = ${slug} and suspended_at is null`;
    return project ?? null;
  }

  async byCustomDomain(domain: string): Promise<Project | null> {
    const [project] = await this.sql<Project[]>`
      select * from frondback.projects
      where custom_domain = ${domain.toLowerCase()} and confirmed_at is not null and suspended_at is null`;
    return project ?? null;
  }

  async byOwner(email: string): Promise<Project[]> {
    return this.sql<Project[]>`
      select * from frondback.projects
      where ${email} = any (owner_emails) and confirmed_at is not null and suspended_at is null order by created_at limit 50`;
  }

  /** Waits for its owner to open the emailed link. Unopened ones are cleared after an hour so names aren't squatted for long. */
  async create(input: { name: string; siteOrigins: string[]; owner: string }): Promise<Project> {
    await this.sql`
      delete from frondback.projects
      where slug is not null and confirmed_at is null and suspended_at is null and created_at < now() - interval '1 hour'`;
    const wanted = slugOf(input.name);
    const usable = wanted.length >= 3 && !RESERVED.has(wanted);
    for (let attempt = 0; attempt < 5; attempt++) {
      const suffix = Math.random().toString(36).slice(2, 6);
      const slug = usable && !attempt ? wanted : `${wanted || "project"}-${suffix}`;
      const [project] = await this.sql<Project[]>`
        insert into frondback.projects (slug, name, site_origins, owner_emails)
        values (${slug}, ${input.name}, ${input.siteOrigins}, ${[input.owner]})
        on conflict (slug) do nothing returning *`;
      if (project) return project;
    }
    throw new Error("No free address found");
  }

  async confirm(id: string) {
    await this.sql`
      update frondback.projects set confirmed_at = now(), updated_at = clock_timestamp()
      where id = ${id} and confirmed_at is null`;
  }

  async update(id: string, input: { name: string; siteOrigins: string[]; ownerEmails: string[]; customDomain?: string | null }) {
    if (input.customDomain) {
      const [taken] = await this.sql<{ id: string }[]>`
        select id from frondback.projects where custom_domain = ${input.customDomain} and id <> ${id}`;
      if (taken) throw new InvalidInput("That custom domain is already used by another project.");
    }
    await this.sql`
      update frondback.projects set name = ${input.name}, site_origins = ${input.siteOrigins},
        owner_emails = ${input.ownerEmails},
        custom_domain = ${input.customDomain === undefined ? this.sql`custom_domain` : input.customDomain},
        updated_at = clock_timestamp()
      where id = ${id}`;
    await this.sql`
      delete from frondback.oauth_grants
      where project_id = ${id} and not (owner_email = any (${input.ownerEmails}))`;
  }

  async setWebhook(id: string, webhookUrl: string | null) {
    await this.sql`
      update frondback.projects set webhook_url = ${webhookUrl}, updated_at = clock_timestamp() where id = ${id}`;
  }

  async getWebhook(id: string): Promise<string | null> {
    const [row] = await this.sql<{ webhook_url: string | null }[]>`select webhook_url from frondback.projects where id = ${id}`;
    return row?.webhook_url ?? null;
  }

  async byId(id: string): Promise<Project | null> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
    const [project] = await this.sql<Project[]>`select * from frondback.projects where id = ${id}::uuid and suspended_at is null`;
    return project ?? null;
  }

  async byStripeCustomer(customerId: string): Promise<Project | null> {
    const [project] = await this.sql<Project[]>`
      select * from frondback.projects where stripe_customer_id = ${customerId} and suspended_at is null order by created_at limit 1`;
    return project ?? null;
  }

  async byStripeSubscription(subscriptionId: string): Promise<Project | null> {
    const [project] = await this.sql<Project[]>`
      select * from frondback.projects where stripe_subscription_id = ${subscriptionId} and suspended_at is null order by created_at limit 1`;
    return project ?? null;
  }

  async updateBilling(
    id: string,
    input: {
      plan?: string;
      billingStatus?: string;
      stripeCustomerId?: string | null;
      stripeSubscriptionId?: string | null;
    },
  ) {
    await this.sql`
      update frondback.projects set
        plan = ${input.plan === undefined ? this.sql`plan` : input.plan},
        billing_status = ${input.billingStatus === undefined ? this.sql`billing_status` : input.billingStatus},
        stripe_customer_id = ${input.stripeCustomerId === undefined ? this.sql`stripe_customer_id` : input.stripeCustomerId},
        stripe_subscription_id = ${input.stripeSubscriptionId === undefined ? this.sql`stripe_subscription_id` : input.stripeSubscriptionId},
        updated_at = clock_timestamp()
      where id = ${id}`;
  }

  async newKeys(id: string) {
    await this.sql`update frondback.projects set key_version = key_version + 1, updated_at = clock_timestamp() where id = ${id}`;
  }

  /** Takes every item, person, vote and screenshot with it. */
  async delete(id: string) {
    await this.sql`delete from frondback.projects where id = ${id} and slug is not null`;
  }
}
