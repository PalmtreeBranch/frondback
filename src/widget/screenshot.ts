import { domToCanvas } from "modern-screenshot";

const MAX_EDGE = 1600;
const TYPED = "input, textarea, select, [contenteditable=''], [contenteditable='true']";

/** Draws the visible part of the page. Anything typed or marked with data-frondback-mask is covered first. */
export async function capture(): Promise<string> {
  const width = document.documentElement.clientWidth;
  const height = window.innerHeight;
  const covers = [...document.querySelectorAll<HTMLElement>(`${TYPED}, [data-frondback-mask]`)]
    .filter((node) => !(node instanceof HTMLInputElement && /^(button|submit|reset|checkbox|radio|range|hidden|image)$/.test(node.type)))
    .map((node) => node.getBoundingClientRect())
    .filter((box) => box.width && box.height && box.bottom > 0 && box.top < height && box.right > 0 && box.left < width);

  const page = document.documentElement;
  const background = [document.body, page].map((node) => getComputedStyle(node).backgroundColor).find((color) => !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(color));
  const canvas = await domToCanvas(page, {
    width,
    height,
    scale: 1,
    timeout: 8000,
    backgroundColor: background ?? "#fff",
    style: { transform: `translate(${-window.scrollX}px, ${-window.scrollY}px)`, transformOrigin: "0 0", width: `${width}px`, height: `${page.scrollHeight}px` },
    filter: (node) => !(node instanceof Element && (node.localName.startsWith("frondback-") || node.localName === "iframe")),
  });

  const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  const out = document.createElement("canvas");
  out.width = Math.round(width * scale);
  out.height = Math.round(height * scale);
  const context = out.getContext("2d")!;
  context.drawImage(canvas, 0, 0, out.width, out.height);
  context.fillStyle = "#8a8f8b";
  for (const box of covers) context.fillRect(box.left * scale, box.top * scale, box.width * scale, box.height * scale);
  return encode(out);
}

/** Shrinks a picture the person chose themselves. */
export async function shrink(file: File): Promise<string> {
  const image = await createImageBitmap(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(image.width, image.height));
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(image.width * scale));
  out.height = Math.max(1, Math.round(image.height * scale));
  const context = out.getContext("2d")!;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, out.width, out.height);
  context.drawImage(image, 0, 0, out.width, out.height);
  return encode(out);
}

function encode(canvas: HTMLCanvasElement): string {
  for (const quality of [0.82, 0.65, 0.45, 0.3]) {
    const data = canvas.toDataURL("image/jpeg", quality);
    if (data.length < 2_000_000) return data;
  }
  throw new Error("The picture is too large.");
}
