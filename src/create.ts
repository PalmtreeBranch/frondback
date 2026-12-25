import { createApp, signWebhook, webhookSecret, type Account } from "./app.tsx";
import { readConfig, type Config, type Server } from "./config.ts";
import { connect, isPoolerUrl, migrate, parseDatabaseConfig } from "./db.ts";
import { closeMail } from "./email.ts";
import { createHosted, type HostedOptions } from "./hosted.tsx";
import type { Entitlements, Project } from "./projects.ts";
import { PostgresScreenshotStore, Store, type ScreenshotStore } from "./store.ts";

export { isPoolerUrl, parseDatabaseConfig, PostgresScreenshotStore, readConfig, signWebhook, Store, webhookSecret };
export type { Account, Config, Entitlements, HostedOptions, Project, ScreenshotStore, Server };

/** The whole app as one fetch handler. The database is prepared on the first request. */
export function create(config: Config | Server = readConfig(), options: HostedOptions = {}) {
  const sql = connect(config.databaseUrl);
  const app = config.hosted
    ? createHosted(config, sql, options)
    : createApp(config as Config, new Store(sql, undefined, options.screenshots));
  let ready: Promise<void> | null = null;
  const prepare = () =>
    (ready ??= migrate(sql).catch((error) => {
      ready = null;
      throw error;
    }));
  return {
    config,
    prepare,
    close: async () => {
      closeMail();
      await sql.end({ timeout: 5 });
    },
    async fetch(request: Request, env: { clientIp?: string } = {}): Promise<Response> {
      try {
        await prepare();
      } catch (error) {
        console.error("The database isn't ready:", error);
        return Response.json({ ok: false, database: false, error: "The database isn't reachable. Check DATABASE_URL." }, { status: 503 });
      }
      return app.fetch(request, env);
    },
  };
}
