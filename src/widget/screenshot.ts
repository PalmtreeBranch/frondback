/**
 * @license MIT
 * Copyright (c) PalmtreeBranch. Host products may embed or bundle this widget under the MIT License.
 */
import { domToCanvas } from "modern-screenshot";

const MAX_EDGE = 1600;
const NON_TEXT_INPUT = /^(button|submit|reset|checkbox|radio|range|hidden|image)$/;
const FIXED_ATTR = "data-frondback-fixed";

function shouldMask(node: HTMLElement): boolean {
  if (node.hasAttribute("data-frondback-mask")) return true;
  if (node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement) return true;
  if (node instanceof HTMLInputElement) return !NON_TEXT_INPUT.test(node.type);
  return node.isContentEditable && node.parentElement?.isContentEditable !== true;
}

function isViewportFixed(node: HTMLElement): boolean {
  if (getComputedStyle(node).position !== "fixed") return false;
  for (let parent = node.parentElement; parent && parent !== document.documentElement; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (
      style.transform !== "none" ||
      style.perspective !== "none" ||
      style.filter !== "none" ||
      style.backdropFilter !== "none" ||
      /\b(layout|paint|strict|content)\b/.test(style.contain)
    ) {
      return false;
    }
  }
  return true;
}

function walkPage(root: ParentNode, visit: (node: HTMLElement) => void) {
  for (const child of root.children) {
    if (child.localName.startsWith("frondback-") || child.localName === "iframe") continue;
    if (child instanceof HTMLElement) visit(child);
    if (child instanceof Element && child.shadowRoot) walkPage(child.shadowRoot, visit);
    walkPage(child, visit);
  }
}

/** Draws the visible part of the page. Anything typed or marked with data-frondback-mask is covered first. */
export async function capture(): Promise<string> {
  const width = document.documentElement.clientWidth;
  const height = window.innerHeight;
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;
  const masked: HTMLElement[] = [];
  const fixed: HTMLElement[] = [];

  walkPage(document, (node) => {
    if (shouldMask(node)) masked.push(node);
    if ((scrollX || scrollY) && isViewportFixed(node)) fixed.push(node);
  });

  const covers = masked
    .map((node) => node.getBoundingClientRect())
    .filter((box) => box.width && box.height && box.bottom > 0 && box.top < height && box.right > 0 && box.left < width);

  for (const node of fixed) {
    const box = node.getBoundingClientRect();
    node.setAttribute(FIXED_ATTR, `${box.left + scrollX},${box.top + scrollY},${box.width},${box.height}`);
  }

  const page = document.documentElement;
  const background = [document.body, page].map((node) => getComputedStyle(node).backgroundColor).find((color) => !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(color));
  let canvas: HTMLCanvasElement;
  try {
    canvas = await domToCanvas(page, {
      width,
      height,
      scale: 1,
      timeout: 8000,
      backgroundColor: background ?? "#fff",
      style: { transform: `translate(${-scrollX}px, ${-scrollY}px)`, transformOrigin: "0 0", width: `${width}px`, height: `${page.scrollHeight}px` },
      filter: (node) => !(node instanceof Element && (node.localName.startsWith("frondback-") || node.localName === "iframe")),
      onCloneEachNode: (cloned) => {
        if (!(cloned instanceof HTMLElement)) return;
        const pin = cloned.getAttribute(FIXED_ATTR);
        if (pin) {
          cloned.removeAttribute(FIXED_ATTR);
          const [left, top, w, h] = pin.split(",");
          cloned.style.setProperty("position", "absolute", "important");
          cloned.style.setProperty("left", `${left}px`, "important");
          cloned.style.setProperty("top", `${top}px`, "important");
          cloned.style.setProperty("width", `${w}px`, "important");
          cloned.style.setProperty("height", `${h}px`, "important");
          cloned.style.setProperty("right", "auto", "important");
          cloned.style.setProperty("bottom", "auto", "important");
        }
        if (shouldMask(cloned)) {
          if (cloned instanceof HTMLInputElement || cloned instanceof HTMLTextAreaElement) {
            cloned.value = "";
            cloned.removeAttribute("value");
            cloned.removeAttribute("placeholder");
          } else if (cloned instanceof HTMLSelectElement) {
            cloned.selectedIndex = -1;
          } else {
            cloned.textContent = "";
          }
          cloned.style.setProperty("background", "#8a8f8b", "important");
          cloned.style.setProperty("color", "transparent", "important");
          cloned.style.setProperty("-webkit-text-fill-color", "transparent", "important");
        }
      },
    });
  } finally {
    for (const node of fixed) node.removeAttribute(FIXED_ATTR);
  }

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
