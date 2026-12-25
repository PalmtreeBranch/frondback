/**
 * @license MIT
 * Copyright (c) PalmtreeBranch. Host products may embed or bundle this widget under the MIT License.
 */
import { clearLogs, emit, identify, isExcludedPath, move, option, watchErrors, type AskOptions, type Kind, type OpenOptions } from "./core.ts";
import { FeedbackForm, isolate } from "./form.ts";

let teardown: (() => void) | null = null;

const api = {
  /** Opens the panel. Pass a kind, or options. */
  open: (options: Kind | OpenOptions = {}) => use((w) => w.open(typeof options === "string" ? { kind: options } : options)),
  close: () => use((w) => w.close()),
  /** Shows a short question in the corner, unless this person has already seen it. */
  ask: (options: AskOptions) => use((w) => w.ask(options)),
  /** Pass a signed token, or a function that returns one. Pass null when the user signs out. */
  identify,
  /** Removes the floating widget and unhooks global listeners (for SPA teardown on private routes). */
  destroy: () => teardown?.(),
};
type Call = { [Name in keyof typeof api]: [name: Name, ...args: Parameters<(typeof api)[Name]>] }[keyof typeof api];

declare global {
  interface Window {
    Frondback?: typeof api;
    /** Calls made before the script has loaded. */
    frondbackQueue?: { push(...calls: Call[]): unknown } | Call[];
  }
}

const MARK =
  '<svg viewBox="16 4 64 88" width="15" height="20" aria-hidden="true"><path fill="currentColor" d="M16 4C27 4 36 13 36 24V92H16Z"/><path fill="var(--fb-branch)" d="M44 36H52C68 36 80 48 80 64S68 92 52 92C48 92 44 88 44 84V72H52C56.4 72 60 68.4 60 64S56.4 56 52 56H44Z"/></svg>';
const DAY = 86_400_000;
const STORAGE = "frondback:asked";

/** The floating parts: the button, the panel and the question. */
class Floating {
  private host = document.createElement("frondback-widget");
  private root = isolate(this.host);
  private launcher: HTMLButtonElement;
  private card: HTMLElement;
  private panel: HTMLDialogElement;
  private form: FeedbackForm;
  private asked: OpenOptions = {};
  private returnTo: HTMLElement | null = null;
  private closing = false;

  constructor() {
    const side = option("position") === "left" ? "left" : "right";
    this.root.innerHTML = `
      <button class="launcher" type="button" data-side="${side}" aria-haspopup="dialog">${MARK}<span><span></span></span></button>
      <section class="card" data-side="${side}" role="status" hidden></section>
      <dialog data-side="${side}"><div class="panel"></div></dialog>`;
    this.launcher = this.root.querySelector(".launcher")!;
    this.launcher.querySelector("span span")!.textContent = option("label") || "Feedback";
    if (option("launcher") === "icon") this.launcher.dataset.icon = "";
    this.card = this.root.querySelector(".card")!;
    this.panel = this.root.querySelector("dialog")!;
    this.form = new FeedbackForm(this.root.querySelector(".panel")!, () => this.close());
    this.panel.setAttribute("aria-labelledby", this.form.id);
    this.showLauncher(true);

    this.launcher.addEventListener("click", () => this.open(this.defaults()));
    // The page stays usable behind the panel, so the browser doesn't handle Escape for us.
    this.panel.addEventListener("keydown", (event) => {
      if (event.key === "Escape") this.close();
    });
    this.card.addEventListener("click", (event) => {
      const act = (event.target as Element).closest<HTMLElement>("[data-act]")?.dataset.act;
      if (act === "answer") {
        this.card.hidden = true;
        this.open(this.asked);
      }
      if (act === "dismiss") this.dismiss();
    });
    document.body.append(this.host);
  }

  private defaults(): OpenOptions {
    const kind = option("kind");
    return kind === "bug" || kind === "idea" || kind === "comment" ? { kind } : {};
  }

  /** Nothing floats over a product unless it asks for it, and never on excluded routes. */
  private showLauncher(show: boolean) {
    const launcher = option("launcher");
    this.launcher.hidden = !show || isExcludedPath() || (launcher !== "button" && launcher !== "icon");
  }

  syncRoute() {
    if (isExcludedPath()) {
      this.card.hidden = true;
      if (this.panel.open) this.panel.close();
      this.showLauncher(false);
    } else if (!this.panel.open && this.card.hidden) {
      this.showLauncher(true);
    }
  }

  remove() {
    if (this.panel.open) this.panel.close();
    this.host.remove();
  }

  /** Some frameworks replace the body's children when moving between pages. */
  attach() {
    if (!this.host.isConnected) document.body.append(this.host);
  }

  open(options: OpenOptions) {
    if (isExcludedPath()) return;
    this.attach();
    if (this.panel.open && !this.closing) {
      // Never throw away what someone is typing.
      if (!this.form.started) this.form.start(options);
      return this.form.focus();
    }
    this.closing = false;
    const active = document.activeElement;
    this.returnTo = active instanceof HTMLElement && active !== document.body && active !== this.host ? active : null;
    this.card.hidden = true;
    this.showLauncher(false);
    this.form.start(options);
    if (!this.panel.open) this.panel.show();
    void move(this.panel, [{ opacity: 0, transform: "translateY(12px) scale(0.97)" }, { opacity: 1, transform: "none" }]);
    this.form.focus();
    emit("opened", { source: options.source });
  }

  async close() {
    if (!this.panel.open || this.closing) return;
    this.closing = true;
    await move(this.panel, [{ opacity: 1 }, { opacity: 0, transform: "translateY(8px) scale(0.98)" }], true);
    // Opened again while it was leaving.
    if (!this.closing) return;
    this.closing = false;
    this.panel.close();
    this.showLauncher(true);
    if (this.returnTo?.isConnected) this.returnTo.focus();
    else if (!this.launcher.hidden) this.launcher.focus();
    emit("closed");
  }

  ask(options: AskOptions) {
    if (isExcludedPath() || this.panel.open || !this.card.hidden || !options.id) return;
    const failed = options.error !== undefined;
    if (!options.force && !this.due(options.id, options.every ?? (failed ? 1 : Infinity), failed)) return;
    this.attach();
    const { id, text, button, every: _every, force: _force, ...open } = options;
    this.asked = { kind: failed ? "bug" : "comment", source: id, ...open };
    const title = options.title || (failed ? "Something went wrong" : "How is it going?");
    this.card.innerHTML = `<h2></h2><p></p><footer><button class="primary" type="button" data-act="answer"></button><button class="plain quiet" type="button" data-act="dismiss">Not now</button></footer>`;
    this.card.querySelector("h2")!.textContent = title;
    this.card.querySelector("p")!.textContent = text || (failed ? "Tell us what you were doing, and we can fix it." : "Your answer goes straight to the team.");
    this.card.querySelector("button")!.textContent = button || (failed ? "Report it" : "Answer");
    if (!failed) this.asked.title = title;
    this.showLauncher(false);
    this.card.hidden = false;
    void move(this.card, [{ opacity: 0, transform: "translateY(12px)" }, { opacity: 1, transform: "none" }]);
    emit("asked", { id });
  }

  private async dismiss() {
    await move(this.card, [{ opacity: 1 }, { opacity: 0, transform: "translateY(8px)" }], true);
    this.card.hidden = true;
    this.showLauncher(true);
  }

  /** At most one question a day, so asking in many places never gets annoying. Errors only follow their own limit. */
  private due(id: string, every: number, failed: boolean): boolean {
    const now = Date.now();
    let times: Record<string, number> = memory;
    try {
      times = JSON.parse(localStorage.getItem(STORAGE) ?? "{}") as Record<string, number>;
    } catch {
      // Storage can be blocked. Then it is remembered until the page reloads.
    }
    if (times[id] && now - times[id] < every * DAY) return false;
    if (!failed && times["*"] && now - times["*"] < DAY) return false;
    times[id] = now;
    if (!failed) times["*"] = now;
    memory = times;
    try {
      localStorage.setItem(STORAGE, JSON.stringify(times));
    } catch {
      // Same as above.
    }
    return true;
  }
}
let memory: Record<string, number> = {};

/** <frondback-form kind="idea" source="Settings"></frondback-form> anywhere in a page. */
class InlineForm extends HTMLElement {
  static observedAttributes = ["kind", "source", "title-text"];
  private form?: FeedbackForm;

  connectedCallback() {
    if (!this.form) {
      const box = document.createElement("div");
      box.className = "inline";
      isolate(this).append(box);
      this.form = new FeedbackForm(box);
    }
    this.start();
  }

  attributeChangedCallback() {
    if (this.form && this.isConnected) this.start();
  }

  private start() {
    const kind = this.getAttribute("kind");
    this.form!.start({
      kind: kind === "bug" || kind === "idea" || kind === "comment" ? kind : undefined,
      source: this.getAttribute("source") ?? undefined,
      title: this.getAttribute("title-text") ?? undefined,
    });
  }
}

let floating: Floating | null = null;
let waiting: ((floating: Floating) => void)[] = [];
function use(action: (floating: Floating) => void) {
  if (floating) action(floating);
  else waiting.push(action);
}

if (!window.Frondback) {
  const listeners = new AbortController();
  const { signal } = listeners;
  window.Frondback = api;
  const run = ([name, ...args]: Call) => (api[name] as (...values: unknown[]) => void)?.(...args);
  const early = window.frondbackQueue;
  window.frondbackQueue = { push: (...calls: Call[]) => calls.forEach(run) };
  if (Array.isArray(early)) early.forEach(run);

  const unwatchErrors = watchErrors((error) => {
    if (option("askOnError") !== undefined) api.ask({ id: "uncaught-error", error });
  }, signal);

  // Track SPA client-side route changes so data-exclude-paths hides the widget on private pages.
  const onRoute = () => floating?.syncRoute();
  addEventListener("popstate", onRoute, { signal });
  addEventListener("hashchange", onRoute, { signal });
  const pushState = history.pushState;
  const replaceState = history.replaceState;
  const wrapHistory = <T extends typeof history.pushState>(fn: T): T =>
    function (this: History, ...args: Parameters<T>) {
      const result = fn.apply(this, args);
      onRoute();
      return result;
    } as T;
  const wrappedPush = wrapHistory(pushState);
  const wrappedReplace = wrapHistory(replaceState);
  history.pushState = wrappedPush;
  history.replaceState = wrappedReplace;

  // <button data-frondback-open="bug" data-frondback-source="Invoices">, also on elements added later.
  document.addEventListener(
    "click",
    (event) => {
      const trigger = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-frondback-open]") : null;
      if (!trigger) return;
      event.preventDefault();
      const { frondbackOpen: kind, frondbackSource: source, frondbackTitle: title } = trigger.dataset;
      api.open({ kind: kind === "bug" || kind === "idea" || kind === "comment" ? kind : undefined, source, title });
    },
    { signal },
  );

  const start = () => {
    if (signal.aborted) return;
    floating = new Floating();
    if (!customElements.get("frondback-form")) customElements.define("frondback-form", InlineForm);
    for (const action of waiting) action(floating);
    waiting = [];
  };
  if (document.body) start();
  else addEventListener("DOMContentLoaded", start, { signal });

  teardown = () => {
    listeners.abort();
    unwatchErrors();
    if (history.pushState === wrappedPush) history.pushState = pushState;
    if (history.replaceState === wrappedReplace) history.replaceState = replaceState;
    floating?.remove();
    floating = null;
    waiting = [];
    clearLogs();
    identify(null);
    delete window.Frondback;
    delete window.frondbackQueue;
    teardown = null;
  };
}
