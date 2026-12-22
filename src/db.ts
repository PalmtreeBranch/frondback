import postgres from "postgres";
import { migrations } from "./schema.ts";

export type Sql = postgres.Sql;

function isLocal(url: string) {
  try {
    const { hostname } = new URL(url);
    // A name without a dot is a Docker service on a private network.
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || !hostname.includes(".");
  } catch {
    return false;
  }
}

export function connect(url: string): Sql {
  const explicitSsl = /[?&]sslmode=/.test(url);
  return postgres(url, {
    max: 5,
    idle_timeout: 20,
    connect_timeout: 10,
    // Transaction poolers (Supabase, Neon, PgBouncer) can't keep prepared statements.
    prepare: false,
    onnotice: () => {},
    ...(explicitSsl || isLocal(url) ? {} : { ssl: "require" as const }),
  });
}

/** Applies missing migrations. Safe to call from many instances at once. */
export async function migrate(sql: Sql) {
  const [existing] = await sql<{ ready: boolean }[]>`
    select to_regclass('frondback.migrations') is not null as ready`;
  if (existing?.ready) {
    const [row] = await sql<{ n: number }[]>`select count(*)::int as n from frondback.migrations`;
    if (row && row.n >= migrations.length) return;
  }
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(4207849481)`;
    // A role that owns only this schema may not create one, so look before trying.
    const [schema] = await tx<{ there: boolean }[]>`select to_regnamespace('frondback') is not null as there`;
    if (!schema?.there) await tx`create schema frondback`;
    await tx.unsafe(`
      create table if not exists frondback.migrations (
        version integer primary key, applied_at timestamptz not null default now()
      );
      alter table frondback.migrations enable row level security;
    `);
    const [row] = await tx<{ n: number }[]>`select count(*)::int as n from frondback.migrations`;
    for (let version = row?.n ?? 0; version < migrations.length; version++) {
      await tx.unsafe(migrations[version]!);
      await tx`insert into frondback.migrations (version) values (${version + 1})`;
    }
  });
}
