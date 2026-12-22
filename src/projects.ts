import type { Config, Server } from "./config.ts";
import { deriveKey } from "./crypto.ts";
import type { Sql } from "./db.ts";
import { InvalidInput } from "./submission.ts";

export type Project = {
  id: string;
  slug: string;
  name: string;
  site_origins: string[];
  owner_emails: string[];
  key_version: number;
  confirmed_at: Date | null;
  suspended_at: Date | null;
  updated_at: Date;
};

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

/** "acme.com" becomes both https://acme.com and https://www.acme.com. */
export function siteOrigins(values: string[]): string[] {
  const origins = values.flatMap((value) => {
    let url: URL;
    try {
      url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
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

export function projectUrl(server: Server, slug: string) {
  const url = new URL(server.url);
  return `${url.protocol}//${slug}.${url.host}`;
}

/** Everything one project needs, in the same shape as a self-hosted install. */
export function projectConfig(server: Server, project: Project): Config {
  const key = (purpose: string) => deriveKey(server.secret, `${purpose}:${project.id}:${project.key_version}`);
  return {
    ...server,
    url: projectUrl(server, project.slug),
    secret: deriveKey(server.secret, `project:${project.id}`),
    projectId: project.id,
    name: project.name,
    siteOrigins: project.site_origins,
    ownerEmails: project.owner_emails,
    identityKey: key("identity"),
    agentKey: key("agent"),
  };
}

export class Projects {
  constructor(private sql: Sql) {}

  async bySlug(slug: string): Promise<Project | null> {
    const [project] = await this.sql<Project[]>`select * from frondback.projects where slug = ${slug} and suspended_at is null`;
    return project ?? null;
  }

  async byOwner(email: string): Promise<Project[]> {
    return this.sql<Project[]>`
      select * from frondback.projects
      where ${email} = any (owner_emails) and confirmed_at is not null and suspended_at is null order by created_at limit 50`;
  }

  /** Waits for its owner to open the emailed link. Unopened ones are cleared after a day. */
  async create(input: { name: string; siteOrigins: string[]; owner: string }): Promise<Project> {
    await this.sql`
      delete from frondback.projects
      where slug is not null and confirmed_at is null and suspended_at is null and created_at < now() - interval '1 day'`;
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

  async update(id: string, input: { name: string; siteOrigins: string[]; ownerEmails: string[] }) {
    await this.sql`
      update frondback.projects set name = ${input.name}, site_origins = ${input.siteOrigins},
        owner_emails = ${input.ownerEmails}, updated_at = clock_timestamp() where id = ${id}`;
  }

  async newKeys(id: string) {
    await this.sql`update frondback.projects set key_version = key_version + 1, updated_at = clock_timestamp() where id = ${id}`;
  }

  /** Takes every item, person, vote and screenshot with it. */
  async delete(id: string) {
    await this.sql`delete from frondback.projects where id = ${id} and slug is not null`;
  }
}
