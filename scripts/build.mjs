import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const widget = async (entry, format) => {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    minify: true,
    format,
    target: "es2022",
    loader: { ".css": "text" },
    write: false,
  });
  return result.outputFiles[0].text;
};

const assets = {
  "app.js": ["src/assets/app.js", "text"],
  "styles.css": ["src/assets/styles.css", "text"],
  "geist-400.woff2": ["node_modules/@fontsource/geist/files/geist-latin-400-normal.woff2", "binary"],
  "inter-400.woff2": ["node_modules/@fontsource/inter/files/inter-latin-400-normal.woff2", "binary"],
  "inter-500.woff2": ["node_modules/@fontsource/inter/files/inter-latin-500-normal.woff2", "binary"],
  "widget.webp": ["docs/widget.webp", "binary"],
  "CONNECT.md": ["CONNECT.md", "text"],
  "SKILL.md": ["skills/frondback/SKILL.md", "text"],
};

const [widgetJs, screenshotJs] = await Promise.all([
  widget("src/widget/widget.ts", "iife"),
  widget("src/widget/screenshot.ts", "esm"),
]);

/** Puts every asset inside the server file, so a deploy is one file with nothing to serve from disk. */
const assetPlugin = {
  name: "assets",
  setup(builder) {
    builder.onResolve({ filter: /^asset:/ }, ({ path }) => ({ path: path.slice(6), namespace: "asset" }));
    builder.onLoad({ filter: /.*/, namespace: "asset" }, async ({ path }) => {
      if (path === "widget.js") return { contents: widgetJs, loader: "text" };
      if (path === "widget-screenshot.js") return { contents: screenshotJs, loader: "text" };
      const [file, loader] = assets[path];
      return { contents: await readFile(file), loader };
    });
  },
};

const server = (entryPoints, outdir) =>
  build({
    entryPoints,
    outdir,
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    outExtension: { ".js": ".mjs" },
    plugins: [assetPlugin],
    // Some dependencies still call require().
    banner: { js: 'import { createRequire as _cr } from "node:module"; const require = _cr(import.meta.url);' },
    legalComments: "linked",
  });

await rm("dist", { recursive: true, force: true });
await server(["src/server.ts", "src/create.ts", "src/crypto.ts", "src/widget/redact.ts"], "dist");

// Vercel reads this folder as it is. See https://vercel.com/docs/build-output-api
await rm(".vercel/output", { recursive: true, force: true });
const fn = ".vercel/output/functions/index.func";
await mkdir(fn, { recursive: true });
await server({ index: "src/vercel.ts" }, fn);
await writeFile(`${fn}/.vc-config.json`, JSON.stringify({ runtime: "nodejs22.x", handler: "index.mjs", launcherType: "Nodejs", shouldAddHelpers: false }));
await writeFile(".vercel/output/config.json", JSON.stringify({ version: 3, routes: [{ src: "/.*", dest: "/index" }] }));
await cp("LICENSE", "dist/LICENSE");

console.log(`Built. Widget: ${(widgetJs.length / 1024).toFixed(1)} kB, screenshot tool (loaded when used): ${(screenshotJs.length / 1024).toFixed(1)} kB`);
