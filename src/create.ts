import { createApp, signWebhook, webhookSecret, type Account } from "./app.tsx";
import { signStripeWebhook, StripeWebhookError, verifyStripeSignature } from "./billing.ts";
import { readBillingConfig, readConfig, readOperatorConfig, readStorageConfig, type BillingConfig, type Config, type OperatorConfig, type Server } from "./config.ts";
import { connect, isPoolerUrl, migrate, parseDatabaseConfig } from "./db.ts";
import { closeMail } from "./email.ts";
import { createHosted, type HostedOptions } from "./hosted.tsx";
import type { Entitlements, Project } from "./projects.ts";
import { SupabaseScreenshotStore, type SupabaseStorageOptions } from "./screenshot-store.ts";
import { PostgresScreenshotStore, Store, type ScreenshotStore } from "./store.ts";
import { isPrivateIp, setWebhookLookup } from "./webhooks.ts";

export {
  isPoolerUrl,
  isPrivateIp,
  parseDatabaseConfig,
  PostgresScreenshotStore,
  readBillingConfig,
  readConfig,
  readOperatorConfig,
  readStorageConfig,
  setWebhookLookup,
  signStripeWebhook,
  signWebhook,
  Store,
  StripeWebhookError,
  SupabaseScreenshotStore,
  verifyStripeSignature,
  webhookSecret,
};
export type { Account, BillingConfig, Config, Entitlements, HostedOptions, OperatorConfig, Project, ScreenshotStore, Server, SupabaseStorageOptions };

/** The whole app as one fetch handler. The database is prepared on the first request. */
export function create(config: Config | Server = readConfig(), options: HostedOptions = {}) {
  const sql = connect(config.databaseUrl);
  const screenshots = options.screenshots ?? (config.storage ? new SupabaseScreenshotStore(config.storage) : undefined);
  const app = config.hosted
    ? createHosted(config, sql, { ...options, screenshots })
    : createApp(config as Config, new Store(sql, undefined, screenshots));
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
