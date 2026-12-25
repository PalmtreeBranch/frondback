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

const STRIP_PARAMS = ["pgbouncer", "supa", "connection_limit", "pool_timeout", "schema"];

export function isPoolerUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.port === "6543" ||
      parsed.hostname.includes(".pooler.supabase.") ||
      parsed.hostname.includes("-pooler.") ||
      parsed.searchParams.get("pgbouncer") === "true" ||
      parsed.searchParams.has("supa")
    );
  } catch {
    return false;
  }
}

export function parseDatabaseConfig(rawUrl: string, env: Record<string, string | undefined> = process.env) {
  const poolerEnv = env.DATABASE_POOLER?.trim().toLowerCase();
  const pooler = poolerEnv ? /^(1|true|yes|on)$/.test(poolerEnv) : isPoolerUrl(rawUrl);
  const prepare = poolerEnv === "0" || poolerEnv === "false" ? true : !pooler && false;
  let cleanUrl = rawUrl;
  try {
    const parsed = new URL(rawUrl);
    let changed = false;
    for (const param of STRIP_PARAMS) {
      if (parsed.searchParams.has(param)) {
        parsed.searchParams.delete(param);
        changed = true;
      }
    }
    if (changed) cleanUrl = parsed.href;
  } catch {
    // Non-URL connection strings pass through untouched.
  }
  const configuredMax = Number(env.DATABASE_POOL_SIZE);
  const max = Number.isInteger(configuredMax) && configuredMax > 0 ? Math.min(configuredMax, 100) : env.VERCEL ? (pooler ? 3 : 1) : 5;
  return { url: cleanUrl, pooler, prepare, max };
}

export function connect(rawUrl: string, env: Record<string, string | undefined> = process.env): Sql {
  const { url, prepare, max } = parseDatabaseConfig(rawUrl, env);
  const explicitSsl = /[?&]sslmode=/.test(url);
  return postgres(url, {
    max,
    idle_timeout: 20,
    connect_timeout: 10,
    // Transaction poolers (Supabase port 6543, Neon, PgBouncer) can't keep prepared statements.
    prepare,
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
