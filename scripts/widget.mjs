import { readFile } from "node:fs/promises";
import { build } from "esbuild";

// The screenshot library reads rules through an empty <style>, which a strict
// Content-Security-Policy blocks. A sheet made in code is allowed.
const strictPolicies = {
  name: "strict-policies",
  setup({ onLoad }) {
    onLoad({ filter: /modern-screenshot[\\/]dist[\\/]index\.mjs$/ }, async ({ path }) => {
      const code = await readFile(path, "utf8");
      const fixed = code.replace("tempStyleEl.sheet;", "tempStyleEl.sheet ?? new CSSStyleSheet();");
      if (fixed === code) throw new Error("modern-screenshot has changed. Check screenshots under style-src 'self', then update this.");
      return { contents: fixed, loader: "js" };
    });
  },
};

const widget = async (entry, format) => {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    minify: true,
    format,
    target: "es2022",
    loader: { ".css": "text" },
    write: false,
    plugins: [strictPolicies],
  });
  return result.outputFiles[0].text;
};

/** The script products load, and the screenshot tool it fetches when someone uses it. */
export async function buildWidget() {
  const [widgetJs, screenshotJs] = await Promise.all([
    widget("src/widget/widget.ts", "iife"),
    widget("src/widget/screenshot.ts", "esm"),
  ]);
  return { widgetJs, screenshotJs };
}
