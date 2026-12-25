import { createHash } from "node:crypto";
import type { Context as HonoContext, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { HtmlEscapedString } from "hono/utils/html";
import appJs from "asset:app.js";
import geist from "asset:geist-400.woff2";
import inter400 from "asset:inter-400.woff2";
import inter500 from "asset:inter-500.woff2";
import styles from "asset:styles.css";
import widgetPicture from "asset:widget.webp";
import type { Server } from "./config.ts";
import { RETURN, STEM } from "./views/shared.tsx";

export type Env = { Bindings: { clientIp?: string } };
export type Ctx = HonoContext<Env>;
export type Status = 200 | 400 | 403 | 404 | 429 | 503;

export const assetVersion = createHash("sha256").update(styles).update(appJs).digest("hex").slice(0, 10);
export const FOREVER = "public, max-age=31536000, immutable";
export const SHORT = "public, max-age=300, stale-while-revalidate=86400";

export const render = (c: Ctx, view: unknown, status: Status = 200) =>
  c.html(("<!doctype html>" + String(view)) as string as HtmlEscapedString, status);

export const form = async (c: Ctx) => {
  const data = await c.req.parseBody();
  return (key: string) => (typeof data[key] === "string" ? (data[key] as string) : "");
};

export function asset(app: Hono<Env>, path: string, body: string | Uint8Array, type: string, cache: string, crossOrigin = false) {
  app.get(path, (c) =>
    c.body(body as string, 200, {
      "Content-Type": type,
      "Cache-Control": cache,
      ...(crossOrigin ? { "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin" } : {}),
    }),
  );
}

/** Headers, limits, error handling and files that every address of this server shares. */
export function basics(app: Hono<Env>, server: Server) {
  app.use(async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "same-origin");
    if (server.url.startsWith("https://")) c.header("Strict-Transport-Security", "max-age=31536000");
    if (c.res.headers.get("content-type")?.startsWith("text/html")) {
      c.header("Cache-Control", "private, no-store");
      c.header(
        "Content-Security-Policy",
        "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' data:; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      );
    }
  });
  app.use(bodyLimit({ maxSize: 4_000_000, onError: (c) => c.json({ error: "That is too large. The limit is 4 MB." }, 413) }));
  app.onError((error, c) => {
    console.error(`${c.req.method} ${c.req.path}`, error);
    if (c.req.path.startsWith("/api/")) return c.json({ error: "Something went wrong. Try again in a moment." }, 500);
    return c.text("Something went wrong. Try again in a moment.", 500);
  });

  asset(app, "/styles.css", styles, "text/css; charset=utf-8", FOREVER);
  asset(app, "/app.js", appJs, "text/javascript; charset=utf-8", FOREVER);
  asset(app, "/fonts/geist-400.woff2", geist, "font/woff2", FOREVER, true);
  asset(app, "/fonts/inter-400.woff2", inter400, "font/woff2", FOREVER, true);
  asset(app, "/fonts/inter-500.woff2", inter500, "font/woff2", FOREVER, true);
  asset(app, "/widget.webp", widgetPicture, "image/webp", SHORT);
  asset(
    app,
    "/icon.svg",
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" rx="24" fill="#0b0d0c"/><g transform="translate(12 12) scale(.75)"><path fill="#fafafa" d="${STEM}"/><path fill="#49d063" d="${RETURN}"/></g></svg>`,
    "image/svg+xml",
    SHORT,
  );
}

/** Browsers send Origin on every form post, so this stops other sites from posting as you. */
export function sameOriginPosts(app: Hono<Env>, origin: string, refuse: (c: Ctx) => Response | Promise<Response>) {
  app.use(async (c, next) => {
    if (
      c.req.method !== "GET" &&
      c.req.method !== "HEAD" &&
      !c.req.path.startsWith("/api/") &&
      !c.req.path.startsWith("/.well-known/") &&
      c.req.header("origin") !== origin
    ) {
      return refuse(c);
    }
    await next();
  });
}

/** One IPv6 customer usually holds a whole /64, so count that as one visitor. */
export function network(raw = "unknown") {
  const ip = raw
    .trim()
    .replace(/^\[([^\]]+)\](?::\d{1,5})?$/, "$1")
    .replace(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?)$/i, "$1")
    .replace(/^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/, "$1");
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head = "", tail] = ip.split("::");
  const left = head.split(":").filter(Boolean);
  const right = tail?.split(":").filter(Boolean) ?? [];
  const zeros = tail === undefined ? 0 : 8 - left.length - right.length;
  return [...left, ...Array<string>(Math.max(0, zeros)).fill("0"), ...right].slice(0, 4).join(":");
}
