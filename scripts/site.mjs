// Builds the landing page and the docs into site/dist: plain files that work on any static host.
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { build } from "esbuild";
import { buildWidget } from "./widget.mjs";

const out = "site/dist";
// Needed for the address in link previews. Vercel fills in its own.
const address = process.env.SITE_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "");

const bundle = await build({ entryPoints: ["site/pages.tsx"], bundle: true, platform: "node", format: "esm", target: "node22", write: false });
const { pages } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);
const { widgetJs, screenshotJs } = await buildWidget();

const docs = Object.fromEntries(
  await Promise.all((await readdir("docs")).filter((file) => file.endsWith(".md")).map(async (file) => [file, await readFile(`docs/${file}`, "utf8")])),
);
const css = (await Promise.all(["src/assets/styles.css", "site/site.css"].map((file) => readFile(file, "utf8")))).join("\n");

const files = {
  ...pages({ docs, address, widgetSize: Math.round(widgetJs.length / 1024) }),
  "site.css": css.replaceAll("url(/fonts/", "url(fonts/"),
  "site.js": await readFile("site/site.js", "utf8"),
  // The demo has no server: site.js answers instead. The form finds its other files next to this one.
  "widget.js": widgetJs.replace('"__FRONDBACK_CONFIG__"', () => '{url:new URL(".",document.currentScript.src).href.slice(0,-1),name:"Shop"}'),
  "widget-screenshot.js": screenshotJs,
};

await rm(out, { recursive: true, force: true });
for (const [path, body] of Object.entries(files)) {
  await mkdir(dirname(`${out}/${path}`), { recursive: true });
  await writeFile(`${out}/${path}`, body);
}
await mkdir(`${out}/fonts`);
await Promise.all([
  cp("docs/images", `${out}/images`, { recursive: true }),
  cp("node_modules/@fontsource/geist/files/geist-latin-400-normal.woff2", `${out}/fonts/geist-400.woff2`),
  cp("node_modules/@fontsource/inter/files/inter-latin-400-normal.woff2", `${out}/fonts/inter-400.woff2`),
  cp("node_modules/@fontsource/inter/files/inter-latin-500-normal.woff2", `${out}/fonts/inter-500.woff2`),
]);
console.log(`Built the site in ${out}`);
