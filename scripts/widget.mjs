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

/** The script products load, and the screenshot tool it fetches when someone uses it. */
export async function buildWidget() {
  const [widgetJs, screenshotJs] = await Promise.all([
    widget("src/widget/widget.ts", "iife"),
    widget("src/widget/screenshot.ts", "esm"),
  ]);
  return { widgetJs, screenshotJs };
}
