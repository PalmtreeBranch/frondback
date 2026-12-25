import { createApp } from "./app.tsx";
import { readConfig, type Config, type Server } from "./config.ts";
import { connect, migrate } from "./db.ts";
import { closeMail } from "./email.ts";
import { createHosted } from "./hosted.tsx";
import { Store } from "./store.ts";

/** The whole app as one fetch handler. The database is prepared on the first request. */
export function create(config: Config | Server = readConfig()) {
  const sql = connect(config.databaseUrl);
  const app = config.hosted ? createHosted(config, sql) : createApp(config as Config, new Store(sql));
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
