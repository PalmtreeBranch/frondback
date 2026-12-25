import type { Sql } from "./db.ts";
import type { Identity } from "./crypto.ts";
import { hashToken, randomToken } from "./crypto.ts";

export const STATUSES = ["open", "planned", "in_progress", "done", "declined"] as const;
export type Status = (typeof STATUSES)[number];
/** Ideas are public. Bugs and comments are private. */
export const KINDS = ["bug", "idea", "comment"] as const;
export type Kind = (typeof KINDS)[number];

export type LogLine = { level: string; message: string; at: string };
export type Context = {
  page?: string;
  browser?: string;
  screen?: string;
  language?: string;
  version?: string;
  /** Where in the product the form was opened, set by the product. */
  source?: string;
  /** What the product asked, when it asked something. */
  question?: string;
  /** Extra facts the product sent along. */
  details?: Record<string, string>;
  logs?: LogLine[];
};
export type Proposal = { status?: Status; reply?: string; duplicate_of?: number; reason?: string };

export type Person = { id: string; email: string | null; name: string | null; verified_at: Date | null };

/** Everything the public board may show. Reports, contact details and context never appear here. */
export type PublicIdea = {
  number: number;
  title: string;
  body: string;
  status: Status;
  public_name: string | null;
  created_at: Date;
  votes: number;
  voted: boolean;
};

export type Item = {
  id: string;
  number: number;
  kind: Kind;
  title: string;
  body: string;
  status: Status;
  person_id: string | null;
  public_name: string | null;
  verified: boolean;
  confirmed: boolean;
  hidden: boolean;
  context: Context;
  labels: string[];
  pr_url: string | null;
  proposal: Proposal | null;
  merged_into: string | null;
  merged_number: number | null;
  created_at: Date;
  votes: number;
  email: string | null;
  name: string | null;
  has_screenshot: boolean;
};

export type Message = { id: string; kind: "reply" | "note"; author: "owner" | "agent"; body: string; created_at: Date };
export type Screenshot = { mime: string; data: Buffer };
export type MergedDuplicate = {
  number: number;
  kind: Kind;
  title: string;
  email: string | null;
  name: string | null;
  has_screenshot: boolean;
  created_at: Date;
};

/** Pluggable binary storage for bug screenshots: Postgres bytea by default, or S3/R2/Supabase Storage in hosted cloud. */
export interface ScreenshotStore {
  put(projectId: string, itemId: string, screenshot: Screenshot, tx?: Sql): Promise<void>;
  get(projectId: string, itemId: string): Promise<Screenshot | null>;
  delete?(projectId: string, itemId: string): Promise<void>;
}

export class PostgresScreenshotStore implements ScreenshotStore {
  constructor(private sql: Sql) {}

  async put(_projectId: string, itemId: string, screenshot: Screenshot, tx?: Sql) {
    const db = tx ?? this.sql;
    await db`insert into frondback.screenshots (item_id, mime, data) values (${itemId}, ${screenshot.mime}, ${screenshot.data})`;
  }

  async get(projectId: string, itemId: string): Promise<Screenshot | null> {
    const [row] = await this.sql<Screenshot[]>`
      select s.mime, s.data from frondback.screenshots s
      join frondback.items i on i.id = s.item_id
      where i.project_id = ${projectId} and i.id = ${itemId}`;
    return row ?? null;
  }
}

const isPublic = (sql: Sql, project: string) => sql`i.project_id = ${project} and i.kind = 'idea' and i.confirmed and not i.hidden and i.merged_into is null`;

type LinkPurpose = "sign_in" | "publish" | "connect";

/** The project of an install that serves one product. */
export const ONLY_PROJECT = "00000000-0000-0000-0000-000000000000";

/** All reads and writes for one project. Nothing in here can reach another one. */
export class Store {
  private screenshots: ScreenshotStore;

  constructor(
    readonly sql: Sql,
    readonly project: string = ONLY_PROJECT,
    screenshots?: ScreenshotStore,
  ) {
    this.screenshots = screenshots ?? new PostgresScreenshotStore(sql);
  }

  async ping() {
    await this.sql`select 1`;
  }

  // People

  async personByEmail(email: string, options: { verified: boolean }): Promise<Person> {
    if (options.verified) {
      const [person] = await this.sql<Person[]>`
        insert into frondback.people (project_id, email, verified_at) values (${this.project}, ${email}, now())
        on conflict (project_id, email) where verified_at is not null do update
          set verified_at = coalesce(frondback.people.verified_at, excluded.verified_at)
        returning id, email, name, verified_at`;
      return person!;
    }
    const [person] = await this.sql<Person[]>`
      insert into frondback.people (project_id, email, verified_at) values (${this.project}, ${email}, null)
      on conflict (project_id, email) where verified_at is null do update
        set email = excluded.email
      returning id, email, name, verified_at`;
    return person!;
  }

  /** Your backend vouched for this user, so their email counts as verified. */
  async personByIdentity(identity: Identity): Promise<Person> {
    return this.sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${this.project + ":" + identity.id}))`;
      if (identity.email) {
        await tx`select pg_advisory_xact_lock(hashtext(${this.project + ":email:" + identity.email}))`;
      }
      const [known] = await tx<Person[]>`
        update frondback.people p set
          name = coalesce(${identity.name}, name),
          verified_at = coalesce(verified_at, now()),
          email = case
            when ${identity.email}::text is null
              or exists (select 1 from frondback.people o where o.project_id = p.project_id and o.email = ${identity.email} and o.id <> p.id) then email
            else ${identity.email} end
        where project_id = ${this.project} and external_id = ${identity.id} returning id, email, name, verified_at`;
      if (known) return known;
      if (identity.email) {
        const [matched] = await tx<Person[]>`
          update frondback.people set
            external_id = ${identity.id},
            name = coalesce(${identity.name}, name)
          where project_id = ${this.project} and email = ${identity.email} and verified_at is not null and external_id is null
          returning id, email, name, verified_at`;
        if (matched) return matched;
      }
      const [person] = await tx<Person[]>`
        insert into frondback.people (project_id, email, external_id, name, verified_at)
        values (
          ${this.project},
          case
            when ${identity.email}::text is null
              or exists (select 1 from frondback.people o where o.project_id = ${this.project} and o.email = ${identity.email} and o.verified_at is not null) then null
            else ${identity.email} end,
          ${identity.id},
          ${identity.name},
          now()
        )
        returning id, email, name, verified_at`;
      return person!;
    }) as Promise<Person>;
  }

  /** Removes the person, their votes and everything they submitted. */
  async deletePerson(id: string) {
    const shotItems = this.screenshots.delete
      ? await this.sql<{ id: string }[]>`select id from frondback.items where person_id = ${id} and project_id = ${this.project} and has_screenshot`
      : [];
    await this.sql.begin(async (tx) => {
      const [target] = await tx<{ email: string | null; verified_at: Date | null }[]>`
        select email, verified_at from frondback.people where id = ${id} and project_id = ${this.project}`;
      if (!target) return;
      if (target.email && target.verified_at) {
        await tx`delete from frondback.links where project_id = ${this.project} and email = ${target.email}`;
      } else if (target.email) {
        await tx`delete from frondback.links where project_id = ${this.project} and email = ${target.email} and purpose = 'publish'`;
      }
      await tx`delete from frondback.items where person_id = ${id} and project_id = ${this.project}`;
      await tx`delete from frondback.people where id = ${id} and project_id = ${this.project}`;
    });
    if (this.screenshots.delete) {
      await Promise.all(shotItems.map((row) => this.screenshots.delete!(this.project, row.id).catch(() => {})));
    }
  }

  // Items

  async createItem(input: {
    kind: Kind;
    title: string;
    body: string;
    person: Person | null;
    publicName: string | null;
    verified: boolean;
    confirmed: boolean;
    context: Context;
    screenshot: Screenshot | null;
  }): Promise<{ id: string; number: number }> {
    const customShots = !(this.screenshots instanceof PostgresScreenshotStore);
    const created = (await this.sql.begin(async (tx) => {
      const [project] = await tx<{ last_number: number }[]>`
        update frondback.projects set last_number = last_number + 1 where id = ${this.project} returning last_number`;
      const [item] = await tx<{ id: string; number: number }[]>`
        insert into frondback.items (project_id, number, kind, title, body, person_id, public_name, verified, confirmed, has_screenshot, context)
        values (${this.project}, ${project!.last_number}, ${input.kind}, ${input.title}, ${input.body}, ${input.person?.id ?? null}, ${input.publicName},
                ${input.verified}, ${input.confirmed}, ${Boolean(input.screenshot)}, ${tx.json(input.context as never)})
        returning id, number`;
      if (input.screenshot && !customShots) {
        await this.screenshots.put(this.project, item!.id, input.screenshot, tx as unknown as Sql);
      }
      if (input.kind === "idea" && input.confirmed && input.person) {
        await tx`insert into frondback.votes (item_id, person_id) values (${item!.id}, ${input.person.id})`;
      }
      return item!;
    })) as { id: string; number: number };
    if (input.screenshot && customShots) {
      try {
        await this.screenshots.put(this.project, created.id, input.screenshot);
      } catch (error) {
        await this.sql`delete from frondback.items where id = ${created.id} and project_id = ${this.project}`;
        throw error;
      }
    }
    return created;
  }

  async publishIdea(itemId: string, personId: string): Promise<number | null> {
    return this.sql.begin(async (tx) => {
      const [before] = await tx<{ person_id: string | null }[]>`
        select person_id from frondback.items where id = ${itemId} and project_id = ${this.project}`;
      if (!before) return null;
      const [item] = await tx<{ number: number }[]>`
        update frondback.items set person_id = ${personId}, confirmed = true, verified = true, updated_at = now()
        where id = ${itemId} and project_id = ${this.project} returning number`;
      if (!item) return null;
      await tx`insert into frondback.votes (item_id, person_id) values (${itemId}, ${personId}) on conflict do nothing`;
      if (before.person_id && before.person_id !== personId) {
        await tx`
          delete from frondback.people p
          where p.id = ${before.person_id} and p.project_id = ${this.project} and p.verified_at is null
            and not exists (select 1 from frondback.items i where i.person_id = p.id)`;
      }
      return item.number;
    }) as Promise<number | null>;
  }

  /** Lets an owner manually post an unconfirmed idea from the inbox. */
  async confirmItem(itemId: string): Promise<boolean> {
    return this.sql.begin(async (tx) => {
      const [item] = await tx<{ person_id: string | null }[]>`
        update frondback.items set confirmed = true, updated_at = now()
        where id = ${itemId} and project_id = ${this.project} and not confirmed
        returning person_id`;
      if (!item) return false;
      await tx`delete from frondback.links where project_id = ${this.project} and item_id = ${itemId} and purpose = 'publish'`;
      if (item.person_id) {
        await tx`insert into frondback.votes (item_id, person_id) values (${itemId}, ${item.person_id}) on conflict do nothing`;
      }
      return true;
    }) as Promise<boolean>;
  }

  async publicIdeas(options: {
    status: Status;
    sort: "top" | "new";
    viewer: string | null;
    limit: number;
    offset: number;
  }): Promise<PublicIdea[]> {
    const { sql } = this;
    return sql<PublicIdea[]>`
      select i.number, i.title, i.body, i.status, i.public_name, i.created_at,
        count(v.person_id)::int as votes,
        coalesce(bool_or(v.person_id = ${options.viewer}::uuid), false) as voted
      from frondback.items i left join frondback.votes v on v.item_id = i.id
      where ${isPublic(sql, this.project)} and i.status = ${options.status}
      group by i.id
      order by ${options.sort === "top" ? sql`votes desc, i.created_at desc` : sql`i.created_at desc`}
      limit ${options.limit} offset ${options.offset}`;
  }

  async publicCounts(): Promise<Record<Status, number>> {
    const rows = await this.sql<{ status: Status; n: number }[]>`
      select i.status, count(*)::int as n from frondback.items i where ${isPublic(this.sql, this.project)} group by i.status`;
    const counts = { open: 0, planned: 0, in_progress: 0, done: 0, declined: 0 };
    for (const row of rows) counts[row.status] = row.n;
    return counts;
  }

  async publicIdea(number: number, viewer: string | null): Promise<(PublicIdea & { replies: Message[] }) | null> {
    const [idea] = await this.sql<(PublicIdea & { id: string })[]>`
      select i.id, i.number, i.title, i.body, i.status, i.public_name, i.created_at,
        count(v.person_id)::int as votes,
        coalesce(bool_or(v.person_id = ${viewer}::uuid), false) as voted
      from frondback.items i left join frondback.votes v on v.item_id = i.id
      where ${isPublic(this.sql, this.project)} and i.number = ${number} group by i.id`;
    if (!idea) return null;
    const { id, ...rest } = idea;
    return { ...rest, replies: await this.messages(id, "reply") };
  }

  /** The public idea a merged one now lives in, for redirecting old links. */
  async mergeTarget(number: number): Promise<number | null> {
    const [row] = await this.sql<{ number: number }[]>`
      select i.number from frondback.items old join frondback.items i on i.id = old.merged_into
      where old.number = ${number} and old.kind = 'idea' and old.confirmed and not old.hidden and ${isPublic(this.sql, this.project)}`;
    return row?.number ?? null;
  }

  async toggleVote(number: number, personId: string): Promise<boolean> {
    return this.sql.begin(async (tx) => {
      const [item] = await tx<{ id: string }[]>`
        select i.id from frondback.items i where i.number = ${number} and ${isPublic(tx as never, this.project)}`;
      if (!item) return false;
      const removed = await tx`delete from frondback.votes where item_id = ${item.id} and person_id = ${personId}`;
      if (!removed.count) {
        await tx`insert into frondback.votes (item_id, person_id) values (${item.id}, ${personId}) on conflict do nothing`;
      }
      return true;
    }) as Promise<boolean>;
  }

  async items(filter: {
    kind?: Kind;
    statuses?: Status[];
    search?: string;
    label?: string;
    hasProposal?: boolean;
    confirmedOnly?: boolean;
    limit: number;
    offset: number;
  }): Promise<Item[]> {
    const { sql } = this;
    const pattern = filter.search ? `%${filter.search.replace(/[\\%_]/g, "\\$&")}%` : null;
    return sql<Item[]>`
      ${this.itemSelect()}
      where i.project_id = ${this.project} and i.merged_into is null
        ${filter.confirmedOnly ? sql`and i.confirmed` : sql``}
        ${filter.hasProposal ? sql`and i.proposal is not null` : sql``}
        ${filter.label ? sql`and ${filter.label} = any (i.labels)` : sql``}
        ${filter.kind ? sql`and i.kind = ${filter.kind}` : sql``}
        ${filter.statuses ? sql`and i.status in ${sql(filter.statuses)}` : sql``}
        ${pattern ? sql`and (i.title ilike ${pattern} or i.body ilike ${pattern} or p.email ilike ${pattern} or i.labels::text ilike ${pattern})` : sql``}
      order by i.created_at desc limit ${filter.limit} offset ${filter.offset}`;
  }

  async proposalCount(): Promise<number> {
    const [row] = await this.sql<{ n: number }[]>`
      select count(*)::int as n from frondback.items
      where project_id = ${this.project} and merged_into is null and proposal is not null`;
    return row?.n ?? 0;
  }

  async labels(): Promise<string[]> {
    const rows = await this.sql<{ label: string }[]>`
      select distinct unnest(labels) as label from frondback.items
      where project_id = ${this.project} and merged_into is null
      order by 1 limit 50`;
    return rows.map((row) => row.label);
  }

  async summaryCounts(): Promise<{
    byKind: Record<Kind, number>;
    byStatus: Record<Status, number>;
    openByKind: Record<Kind, number>;
    awaitingApproval: number;
  }> {
    const rows = await this.sql<{ kind: Kind; status: Status; proposals: number; n: number }[]>`
      select kind, status, count(*) filter (where proposal is not null)::int as proposals, count(*)::int as n
      from frondback.items
      where project_id = ${this.project} and confirmed and merged_into is null
      group by kind, status`;
    const byKind: Record<Kind, number> = { bug: 0, idea: 0, comment: 0 };
    const byStatus: Record<Status, number> = { open: 0, planned: 0, in_progress: 0, done: 0, declined: 0 };
    const openByKind: Record<Kind, number> = { bug: 0, idea: 0, comment: 0 };
    let awaitingApproval = 0;
    for (const row of rows) {
      byKind[row.kind] += row.n;
      byStatus[row.status] += row.n;
      if (row.status === "open" || row.status === "planned" || row.status === "in_progress") {
        openByKind[row.kind] += row.n;
      }
      awaitingApproval += row.proposals;
    }
    return { byKind, byStatus, openByKind, awaitingApproval };
  }

  async item(number: number): Promise<Item | null> {
    const [item] = await this.sql<Item[]>`${this.itemSelect()} where i.project_id = ${this.project} and i.number = ${number}`;
    return item ?? null;
  }

  async mergedItems(itemId: string): Promise<MergedDuplicate[]> {
    return this.sql<MergedDuplicate[]>`
      select i.number, i.kind, i.title, p.email, p.name, i.created_at,
        (i.has_screenshot or exists (select 1 from frondback.screenshots s where s.item_id = i.id)) as has_screenshot
      from frondback.items i left join frondback.people p on p.id = i.person_id
      where i.project_id = ${this.project} and i.merged_into = ${itemId}
      order by i.number`;
  }

  private itemSelect() {
    return this.sql`
      select i.*, p.email, p.name,
        (select m.number from frondback.items m where m.id = i.merged_into) as merged_number,
        (select count(*)::int from frondback.votes v where v.item_id = i.id) as votes,
        (i.has_screenshot or exists (select 1 from frondback.screenshots s where s.item_id = i.id)) as has_screenshot
      from frondback.items i left join frondback.people p on p.id = i.person_id`;
  }

  async screenshot(number: number): Promise<Screenshot | null> {
    const [row] = await this.sql<{ id: string }[]>`
      select id from frondback.items where project_id = ${this.project} and number = ${number}`;
    return row ? this.screenshots.get(this.project, row.id) : null;
  }

  async messages(itemId: string, kind?: "reply" | "note"): Promise<Message[]> {
    return this.sql<Message[]>`
      select id, kind, author, body, created_at from frondback.messages
      where item_id = ${itemId} ${kind ? this.sql`and kind = ${kind}` : this.sql``} order by created_at`;
  }

  async addMessage(itemId: string, kind: "reply" | "note", author: "owner" | "agent", body: string) {
    await this.sql`insert into frondback.messages (item_id, kind, author, body) values (${itemId}, ${kind}, ${author}, ${body})`;
  }

  async setStatus(itemId: string, status: Status) {
    await this.sql`update frondback.items set status = ${status}, updated_at = now() where id = ${itemId} and project_id = ${this.project}`;
  }

  async setHidden(itemId: string, hidden: boolean) {
    await this.sql`update frondback.items set hidden = ${hidden}, updated_at = now() where id = ${itemId} and project_id = ${this.project}`;
  }

  async setLabels(itemId: string, labels: string[]) {
    await this.sql`update frondback.items set updated_at = now(),
      labels = array(select jsonb_array_elements_text(${this.sql.json(labels)}))
      where id = ${itemId} and project_id = ${this.project}`;
  }

  async setPullRequest(itemId: string, url: string | null) {
    await this.sql`update frondback.items set pr_url = ${url}, updated_at = now() where id = ${itemId} and project_id = ${this.project}`;
  }

  async setProposal(itemId: string, proposal: Proposal | null) {
    await this.sql`update frondback.items set updated_at = now(),
      proposal = ${proposal ? this.sql.json(proposal as never) : null} where id = ${itemId} and project_id = ${this.project}`;
  }

  /** Moves votes to the item being kept. Returns false when the merge makes no sense. */
  async merge(from: Item, into: Item): Promise<boolean> {
    if (from.id === into.id || from.kind !== into.kind || into.merged_into || from.merged_into) return false;
    await this.sql.begin(async (tx) => {
      await tx`insert into frondback.votes (item_id, person_id)
        select ${into.id}, person_id from frondback.votes where item_id = ${from.id} on conflict do nothing`;
      await tx`update frondback.items set merged_into = ${into.id}, proposal = null, updated_at = now() where id = ${from.id}`;
      await tx`update frondback.items set merged_into = ${into.id} where merged_into = ${from.id}`;
    });
    return true;
  }

  async deleteItem(itemId: string) {
    const [removed] = await this.sql<{ has_screenshot: boolean }[]>`
      delete from frondback.items where id = ${itemId} and project_id = ${this.project} returning has_screenshot`;
    if (removed?.has_screenshot && this.screenshots.delete) {
      await this.screenshots.delete(this.project, itemId).catch(() => {});
    }
  }

  async webhookUrl(): Promise<string | null> {
    const [row] = await this.sql<{ webhook_url: string | null }[]>`
      select webhook_url from frondback.projects where id = ${this.project}`;
    return row?.webhook_url ?? null;
  }

  async setWebhookUrl(url: string | null) {
    await this.sql`
      update frondback.projects set webhook_url = ${url}, updated_at = clock_timestamp()
      where id = ${this.project}`;
  }

  // One-time links

  async createLink(input: { purpose: LinkPurpose; email: string; itemId?: string; next?: string; minutes: number }) {
    const token = randomToken();
    await this.sql`delete from frondback.links where expires_at < now()`;
    await this.cleanExpiredUnconfirmed();
    await this.sql`
      insert into frondback.links (project_id, token_hash, purpose, email, item_id, next, expires_at)
      values (${this.project}, ${hashToken(token)}, ${input.purpose}, ${input.email}, ${input.itemId ?? null}, ${input.next ?? null},
              now() + make_interval(mins => ${input.minutes}))`;
    return token;
  }

  /** Clears unconfirmed ideas whose confirmation window passed without being opened. */
  async cleanExpiredUnconfirmed() {
    await this.sql`
      delete from frondback.items i
      where i.project_id = ${this.project} and not i.confirmed and i.created_at < now() - interval '48 hours'
        and not exists (select 1 from frondback.links l where l.item_id = i.id and l.expires_at > now())`;
    await this.sql`
      delete from frondback.people p
      where p.project_id = ${this.project} and p.verified_at is null and p.created_at < now() - interval '48 hours'
        and not exists (select 1 from frondback.items i where i.person_id = p.id)`;
  }

  /** Looks at a link without using it up. */
  async linkPurpose(token: string): Promise<LinkPurpose | null> {
    const [link] = await this.sql<{ purpose: LinkPurpose }[]>`
      select purpose from frondback.links
      where token_hash = ${hashToken(token)} and project_id = ${this.project} and expires_at > now()`;
    return link?.purpose ?? null;
  }

  async useLink(token: string, purposes: LinkPurpose[]) {
    const [link] = await this.sql<{ purpose: LinkPurpose; email: string; item_id: string | null; next: string | null }[]>`
      delete from frondback.links
      where token_hash = ${hashToken(token)} and project_id = ${this.project}
        and purpose in ${this.sql(purposes)} and expires_at > now()
      returning purpose, email, item_id, next`;
    return link ?? null;
  }

  /** The given addresses that have opened an emailed link here. */
  async signedIn(emails: string[]): Promise<string[]> {
    const rows = await this.sql<{ email: string }[]>`
      select email from frondback.people where project_id = ${this.project} and email = any (${emails}) and signed_in_at is not null`;
    return rows.map((row) => row.email);
  }

  async markSignedIn(personId: string) {
    await this.sql`
      update frondback.people set signed_in_at = now() where id = ${personId} and project_id = ${this.project}`;
  }

  // Limits

  /** Counts one use of the name and says whether it is still within the limit. */
  async allow(name: string, max: number, minutes: number): Promise<boolean> {
    const key = `${this.project}:${name}`;
    const [row] = await this.sql<{ count: number }[]>`
      insert into frondback.limits as l (key, count, resets_at)
      values (${key}, 1, now() + make_interval(mins => ${minutes}))
      on conflict (key) do update set
        count = case when l.resets_at < now() then 1 else l.count + 1 end,
        resets_at = case when l.resets_at < now() then excluded.resets_at else l.resets_at end
      returning count`;
    if (Math.random() < 0.01) await this.sql`delete from frondback.limits where resets_at < now()`;
    return row!.count <= max;
  }
}
