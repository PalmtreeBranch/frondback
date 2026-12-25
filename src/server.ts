import { serve, type HttpBindings } from "@hono/node-server";
import { create } from "./create.ts";

const app = create();
const port = Number(process.env.PORT) || 3000;

const server = serve({
  port,
  hostname: process.env.FRONDBACK_LISTEN || undefined,
  fetch: (request, env) => {
    const { incoming } = env as HttpBindings;
    // Count back through the hops your own proxies added. Earlier entries can be forged by the client.
    const hops = app.config.trustProxyHops ?? (app.config.trustProxy ? 1 : 0);
    const chain = hops > 0 ? String(incoming.headers["x-forwarded-for"] ?? "").split(",").map((part) => part.trim()).filter(Boolean) : [];
    const forwarded = chain.length ? chain[Math.max(0, chain.length - hops)] : "";
    return app.fetch(request, { clientIp: forwarded || incoming.socket.remoteAddress });
  },
});

app.prepare().then(
  () => console.log(`Frondback is running on port ${port} for ${app.config.url}`),
  (error) => console.error("The database isn't reachable yet:", error instanceof Error ? error.message : error),
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => server.close(() => app.close().then(() => process.exit(0))));
}
