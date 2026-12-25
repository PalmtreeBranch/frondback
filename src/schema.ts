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
  -- Your own install has one project, the row below, set up through the environment.
  -- The hosted version has one per customer.
  create table frondback.projects (
    id uuid primary key default gen_random_uuid(),
    slug text unique,
    name text not null default '',
    site_origins text[] not null default '{}',
    owner_emails text[] not null default '{}',
    key_version integer not null default 1,
    last_number integer not null default 0,
    confirmed_at timestamptz,
    suspended_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  insert into frondback.projects (id) values ('00000000-0000-0000-0000-000000000000');

  create table frondback.people (
    id uuid primary key default gen_random_uuid(),
    project_id uuid not null references frondback.projects (id) on delete cascade,
    email text,
    external_id text,
    name text,
    verified_at timestamptz,
    -- Opened an emailed link here, which proves the address. A host's token doesn't count.
    signed_in_at timestamptz,
    created_at timestamptz not null default now(),
    unique (project_id, email),
    unique (project_id, external_id),
    unique (project_id, id)
  );

  create table frondback.items (
    id uuid primary key default gen_random_uuid(),
    project_id uuid not null references frondback.projects (id) on delete cascade,
    number integer not null,
    kind text not null check (kind in ('bug', 'idea', 'comment')),
    title text not null,
    body text not null default '',
    status text not null default 'open'
      check (status in ('open', 'planned', 'in_progress', 'done', 'declined')),
    person_id uuid,
    public_name text,
    verified boolean not null default false,
    confirmed boolean not null default true,
    hidden boolean not null default false,
    context jsonb not null default '{}',
    labels text[] not null default '{}',
    pr_url text,
    proposal jsonb,
    merged_into uuid,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (project_id, number),
    unique (project_id, id),
    -- The pair keeps an item and its person, or its duplicate, in the same project.
    foreign key (project_id, person_id) references frondback.people (project_id, id) on delete set null (person_id),
    foreign key (project_id, merged_into) references frondback.items (project_id, id) on delete set null (merged_into)
  );
  create index items_list on frondback.items (project_id, kind, status, created_at desc);
  create index items_merged on frondback.items (merged_into) where merged_into is not null;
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
    project_id uuid not null references frondback.projects (id) on delete cascade,
    purpose text not null check (purpose in ('sign_in', 'publish', 'connect')),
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

  alter table frondback.projects enable row level security;
  alter table frondback.people enable row level security;
  alter table frondback.items enable row level security;
  alter table frondback.votes enable row level security;
  alter table frondback.messages enable row level security;
  alter table frondback.screenshots enable row level security;
  alter table frondback.links enable row level security;
  alter table frondback.limits enable row level security;
  `,
  `
  -- Keep unverified typed emails separate from verified accounts so strangers cannot attach spam to or wipe a real user.
  alter table frondback.people drop constraint people_project_id_email_key;
  create unique index people_verified_email on frondback.people (project_id, email) where verified_at is not null;
  create unique index people_unverified_email on frondback.people (project_id, email) where verified_at is null;
  `,
  `
  -- Hosted plans, custom domains, outbound webhooks, and pluggable screenshot storage metadata.
  alter table frondback.projects
    add column custom_domain text unique,
    add column plan text not null default 'free',
    add column entitlements jsonb not null default '{}',
    add column webhook_url text;

  alter table frondback.items
    add column has_screenshot boolean not null default false;
  update frondback.items i set has_screenshot = true
    where exists (select 1 from frondback.screenshots s where s.item_id = i.id);
  `,
  `
  -- OAuth 2.1 with PKCE and Dynamic Client Registration for MCP clients, scoped per project.
  create table frondback.oauth_clients (
    id text primary key,
    project_id uuid not null references frondback.projects (id) on delete cascade,
    name text not null default '',
    redirect_uris text[] not null,
    created_at timestamptz not null default now(),
    used_at timestamptz,
    unique (project_id, id)
  );
  create index oauth_clients_project on frondback.oauth_clients (project_id, created_at desc);

  create table frondback.oauth_grants (
    id uuid primary key default gen_random_uuid(),
    project_id uuid not null references frondback.projects (id) on delete cascade,
    client_id text not null,
    owner_email text not null,
    code_hash text unique,
    code_expires_at timestamptz,
    code_challenge text not null,
    redirect_uri text not null,
    access_hash text unique,
    access_expires_at timestamptz,
    refresh_hash text unique,
    old_refresh_hash text,
    refresh_expires_at timestamptz,
    turn integer not null default 0,
    used boolean not null default false,
    turned_at timestamptz,
    created_at timestamptz not null default now(),
    last_used_at timestamptz,
    foreign key (project_id, client_id) references frondback.oauth_clients (project_id, id) on delete cascade
  );
  create index oauth_grants_project on frondback.oauth_grants (project_id, created_at desc);
  create index oauth_grants_old_refresh on frondback.oauth_grants (old_refresh_hash) where old_refresh_hash is not null;

  alter table frondback.oauth_clients enable row level security;
  alter table frondback.oauth_grants enable row level security;
  `,
  `
  -- Stripe subscription metadata for hosted cloud mode (unused on self-hosted installs).
  alter table frondback.projects
    add column if not exists stripe_customer_id text,
    add column if not exists stripe_subscription_id text,
    add column if not exists billing_status text not null default 'none';
  create index if not exists projects_stripe_customer
    on frondback.projects (stripe_customer_id) where stripe_customer_id is not null;
  create index if not exists projects_stripe_subscription
    on frondback.projects (stripe_subscription_id) where stripe_subscription_id is not null;
  `,
];
