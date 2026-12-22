/**
 * Each entry runs once, in order. Never edit one that has shipped: add another.
 *
 * Everything lives in its own "frondback" schema. That keeps it apart from your
 * tables and, on Supabase, out of the public REST API. Row level security is on
 * with no policies, so a role that isn't the owner sees nothing even if someone
 * exposes the schema later.
 */
export const migrations: string[] = [
  `
  create table frondback.people (
    id uuid primary key default gen_random_uuid(),
    email text unique,
    external_id text unique,
    name text,
    verified_at timestamptz,
    created_at timestamptz not null default now()
  );

  create table frondback.items (
    id uuid primary key default gen_random_uuid(),
    number integer generated always as identity unique,
    kind text not null check (kind in ('bug', 'idea')),
    title text not null,
    body text not null default '',
    status text not null default 'open'
      check (status in ('open', 'planned', 'in_progress', 'done', 'declined')),
    person_id uuid references frondback.people (id) on delete set null,
    public_name text,
    verified boolean not null default false,
    confirmed boolean not null default true,
    hidden boolean not null default false,
    context jsonb not null default '{}',
    labels text[] not null default '{}',
    pr_url text,
    proposal jsonb,
    merged_into uuid references frondback.items (id) on delete set null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create index items_kind_status on frondback.items (kind, status, created_at desc);
  create index items_person on frondback.items (person_id);

  create table frondback.votes (
    item_id uuid not null references frondback.items (id) on delete cascade,
    person_id uuid not null references frondback.people (id) on delete cascade,
    created_at timestamptz not null default now(),
    primary key (item_id, person_id)
  );

  create table frondback.messages (
    id uuid primary key default gen_random_uuid(),
    item_id uuid not null references frondback.items (id) on delete cascade,
    kind text not null check (kind in ('reply', 'note')),
    author text not null check (author in ('owner', 'agent')),
    body text not null,
    created_at timestamptz not null default now()
  );
  create index messages_item on frondback.messages (item_id, created_at);

  create table frondback.screenshots (
    item_id uuid primary key references frondback.items (id) on delete cascade,
    mime text not null check (mime in ('image/webp', 'image/jpeg', 'image/png')),
    data bytea not null
  );

  create table frondback.links (
    token_hash text primary key,
    purpose text not null check (purpose in ('sign_in', 'publish')),
    email text not null,
    item_id uuid references frondback.items (id) on delete cascade,
    next text,
    expires_at timestamptz not null
  );

  create table frondback.limits (
    key text primary key,
    count integer not null,
    resets_at timestamptz not null
  );

  alter table frondback.people enable row level security;
  alter table frondback.items enable row level security;
  alter table frondback.votes enable row level security;
  alter table frondback.messages enable row level security;
  alter table frondback.screenshots enable row level security;
  alter table frondback.links enable row level security;
  alter table frondback.limits enable row level security;
  `,
];
