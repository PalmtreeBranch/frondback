import { getRequestListener } from "@hono/node-server";
import { create } from "./create.ts";

const app = create();

export default getRequestListener((request) =>
  // Vercel sets this header itself, so visitors can't forge it.
  app.fetch(request, { clientIp: request.headers.get("x-real-ip") ?? undefined }),
);
