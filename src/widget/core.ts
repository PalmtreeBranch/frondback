import { cleanUrl, redact } from "./redact.ts";

export type Kind = "bug" | "idea" | "comment";
export type Token = string | null | undefined;
type LogLine = { level: string; message: string; at: string };

export type OpenOptions = {
  /** Shows only this form. Left out, people choose between a bug and an idea. */
  kind?: Kind;
  /** Replaces the heading, for example "How was the export?". */
  title?: string;
  /** Text to start with. The person can change it. */
  message?: string;
  /** Where in your product this was opened. You see it in the inbox. */
  source?: string;
  /** An error you caught. It is sent with the report. */
  error?: unknown;
  /** Extra facts to send with a bug or comment, such as a plan or an order number. */
  details?: Record<string, string | number | boolean>;
};

export type AskOptions = OpenOptions & {
  /** A person sees each id once, or again after `every` days. */
  id: string;
  /** The line under the title. */
  text?: string;
  /** The label on the button. */
  button?: string;
  every?: number;
  /** Ignores the limits. For trying it out. */
  force?: boolean;
};

// The server fills this in when it serves the file.
export const settings = "__FRONDBACK_CONFIG__" as unknown as { url: string; name: string };
const script = document.currentScript as HTMLScriptElement | null;
export const option = (name: string) => script?.dataset[name];

// Who is signed in

let getToken: (() => Token | Promise<Token>) | null = null;
const identityUrl = option("identityUrl");
if (identityUrl) {
  getToken = async () => {
    const response = await fetch(identityUrl, { credentials: "same-origin", headers: { accept: "application/json" } });
    return response.ok ? ((await response.json()) as { token?: string }).token : null;
  };
}
export const identify = (value: Token | (() => Token | Promise<Token>)) => {
  getToken = typeof value === "function" ? value : value ? () => value : null;
};
export async function token(): Promise<string | null> {
  try {
    return (await getToken?.()) || null;
  } catch {
    return null;
  }
}

// What went wrong on the page

const logs: LogLine[] = [];
const describe = (value: unknown): string => {
  if (value instanceof Error) return value.stack?.includes(value.message) ? value.stack : `${value.name}: ${value.message}\n${value.stack ?? ""}`;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};
export const record = (level: string, values: unknown[]) => {
  try {
    const message = redact(values.map(describe).join(" ")).slice(0, 1500);
    if (!message || logs.at(-1)?.message === message) return;
    logs.push({ level, message, at: new Date().toISOString() });
    if (logs.length > 20) logs.shift();
  } catch {
    // Never let feedback break the page it sits on.
  }
};

// Browser extensions and harmless layout warnings aren't your product's fault.
const NOISE = /ResizeObserver loop|^Script error|AbortError|-extension:\/\//;

export function watchErrors(onError: (error: unknown) => void) {
  const seen = (level: string, error: unknown) => {
    record(level, [error]);
    if (!NOISE.test(describe(error))) onError(error);
  };
  addEventListener("error", (event) => {
    if (event instanceof ErrorEvent) seen("error", event.error ?? `${event.message} (${event.filename}:${event.lineno})`);
  });
  addEventListener("unhandledrejection", (event) => seen("unhandled rejection", event.reason));
  const original = console.error;
  console.error = function (...values: unknown[]) {
    record("console.error", values);
    return original.apply(console, values);
  };
}

/** Everything that goes along with a report. The form shows the same list to the person. */
export function context(kind: Kind, options: OpenOptions) {
  const source = options.source || undefined;
  if (kind === "idea") return { source };
  const details = Object.fromEntries(Object.entries(options.details ?? {}).map(([name, value]) => [name, redact(String(value))]));
  return {
    source,
    question: options.title || undefined,
    details,
    page: cleanUrl(location.href),
    browser: navigator.userAgent,
    screen: `${innerWidth} x ${innerHeight} at ${devicePixelRatio}x`,
    language: navigator.language,
    version: option("version"),
    logs: kind === "bug" ? logs : undefined,
  };
}

export const emit = (name: string, detail: object = {}) => document.dispatchEvent(new CustomEvent(`frondback:${name}`, { detail }));

/** One movement, or none when the person asked for less motion. */
export function move(node: HTMLElement, frames: Keyframe[], leaving = false): Promise<unknown> {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return Promise.resolve();
  const animation = node.animate(frames, { duration: leaving ? 120 : 240, easing: leaving ? "cubic-bezier(0.4, 0, 1, 1)" : "cubic-bezier(0.22, 1, 0.36, 1)" });
  return animation.finished.catch(() => {});
}
