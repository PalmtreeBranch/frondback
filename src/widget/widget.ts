import css from "./widget.css";
import { cleanUrl, redact } from "./redact.ts";

type Settings = { url: string; name: string };
type Kind = "bug" | "idea";
type Shot = typeof import("./screenshot.ts");
type Token = string | null | undefined;
type LogLine = { level: string; message: string; at: string };

// The server fills this in when it serves the file.
const settings = "__FRONDBACK_CONFIG__" as unknown as Settings;
const script = document.currentScript as HTMLScriptElement | null;
const option = (name: string) => script?.dataset[name];

declare global {
  interface Window {
    Frondback?: {
      open(kind?: Kind): void;
      close(): void;
      /** Pass a signed token, or a function that returns one. Pass null when the user signs out. */
      identify(token: Token | (() => Token | Promise<Token>)): void;
    };
  }
}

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
const record = (level: string, values: unknown[]) => {
  try {
    const message = redact(values.map(describe).join(" ")).slice(0, 1500);
    if (!message || logs.at(-1)?.message === message) return;
    logs.push({ level, message, at: new Date().toISOString() });
    if (logs.length > 20) logs.shift();
  } catch {
    // Never let feedback break the page it sits on.
  }
};

function watchErrors() {
  addEventListener("error", (event) => {
    if (event instanceof ErrorEvent) record("error", [event.error ?? `${event.message} (${event.filename}:${event.lineno})`]);
  });
  addEventListener("unhandledrejection", (event) => record("unhandled rejection", [event.reason]));
  const original = console.error;
  console.error = function (...values: unknown[]) {
    record("console.error", values);
    return original.apply(console, values);
  };
}

const MARK =
  '<svg viewBox="16 4 64 88" width="16" height="22" aria-hidden="true"><path fill="currentColor" d="M16 4C27 4 36 13 36 24V92H16Z"/><path fill="var(--fb-branch)" d="M44 36H52C68 36 80 48 80 64S68 92 52 92C48 92 44 88 44 84V72H52C56.4 72 60 68.4 60 64S56.4 56 52 56H44Z"/></svg>';

const COPY = {
  bug: {
    label: "What went wrong?",
    placeholder: "What did you do, and what happened?",
    submit: "Send report",
    hint: `Only the ${settings.name} team can see this.`,
  },
  idea: {
    label: "What would you like?",
    placeholder: "",
    submit: "Post idea",
    hint: "This is posted on the public board, where others can vote for it.",
  },
};

class Widget {
  host = document.createElement("frondback-widget");
  root = this.host.attachShadow({ mode: "open" });
  dialog: HTMLDialogElement;
  form: HTMLFormElement;
  kind: Kind = "bug";
  screenshot = "";
  sending = false;
  getToken: (() => Token | Promise<Token>) | null = null;
  signedIn = false;

  constructor() {
    const identityUrl = option("identityUrl");
    if (identityUrl) {
      this.getToken = async () => {
        const response = await fetch(identityUrl, { credentials: "same-origin", headers: { accept: "application/json" } });
        if (!response.ok) return null;
        return ((await response.json()) as { token?: string }).token;
      };
    }
    const launcher = option("launcher") !== "none";
    const side = option("position") === "left" ? "left" : "right";
    this.root.innerHTML = `
      <button class="launcher" type="button" data-side="${side}" aria-haspopup="dialog" ${launcher ? "" : "hidden"}>${MARK}<span>Feedback</span></button>
      <dialog data-side="${side}" aria-labelledby="title">
        <form method="dialog" novalidate>
          <header><h2 id="title">Send feedback</h2><button class="close" type="button" aria-label="Close"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button></header>
          <fieldset class="kinds"><legend class="hidden">Type of feedback</legend>
            <label><input type="radio" name="kind" value="bug" checked><span>Report a bug</span></label>
            <label><input type="radio" name="kind" value="idea"><span>Share an idea</span></label>
          </fieldset>
          <label class="idea-only">What would you like?<input name="title" maxlength="140" autocomplete="off"></label>
          <label><span class="body-label"></span><textarea name="body" rows="4" maxlength="5000"></textarea></label>
          <div class="bug-only shot">
            <button class="secondary" type="button" data-act="capture">Add screenshot</button>
            <button class="plain" type="button" data-act="upload">Choose a picture</button>
            <input class="hidden" type="file" accept="image/png,image/jpeg,image/webp" tabindex="-1" aria-label="Picture">
            <figure hidden><img alt="The screenshot you are about to send"><button class="plain" type="button" data-act="remove">Remove screenshot</button></figure>
          </div>
          <label class="email">Your email <small></small><input name="email" type="email" maxlength="254" autocomplete="email"></label>
          <label class="hidden" aria-hidden="true">Leave this empty<input name="website" tabindex="-1" autocomplete="off"></label>
          <details class="bug-only"><summary>What gets sent with this</summary><div class="context"></div></details>
          <p class="hint"></p>
          <p class="error" role="alert" hidden></p>
          <footer><button class="primary" type="submit"></button><a target="_blank" rel="noopener">See all ideas</a></footer>
        </form>
        <div class="done" hidden><h2 tabindex="-1"></h2><p></p><footer><button class="primary" type="button" data-act="close">Close</button><a target="_blank" rel="noopener">See all ideas</a></footer></div>
      </dialog>`;
    // A constructed stylesheet works on sites that block inline styles.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    this.root.adoptedStyleSheets = [sheet];

    this.dialog = this.root.querySelector("dialog")!;
    this.form = this.root.querySelector("form")!;
    for (const link of this.root.querySelectorAll("a")) link.href = settings.url;

    this.one(".launcher").addEventListener("click", () => this.open());
    this.one(".close").addEventListener("click", () => this.close());
    // The page stays usable behind the panel, so the browser doesn't handle Escape for us.
    this.dialog.addEventListener("keydown", (event) => {
      if (event.key === "Escape") this.close();
    });
    this.dialog.addEventListener("click", (event) => {
      const act = (event.target as Element).closest<HTMLElement>("[data-act]")?.dataset.act;
      if (act === "capture") void this.capture();
      if (act === "upload") this.one<HTMLInputElement>("input[type=file]").click();
      if (act === "remove") {
        this.setScreenshot("");
        this.one("[data-act=capture]").focus();
      }
      if (act === "close") this.close();
    });
    this.one<HTMLInputElement>("input[type=file]").addEventListener("change", (event) => void this.upload(event.target as HTMLInputElement));
    this.form.addEventListener("change", (event) => {
      const input = event.target as HTMLInputElement;
      if (input.name === "kind") this.setKind(input.value as Kind);
    });
    this.form.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.submit();
    });
    // Typing in the form shouldn't trigger the page's own keyboard shortcuts.
    for (const type of ["keydown", "keyup", "keypress"]) this.host.addEventListener(type, (event) => event.stopPropagation());
    this.setKind("bug");
    document.body.append(this.host);
  }

  one<T extends HTMLElement = HTMLElement>(selector: string): T {
    return this.root.querySelector<T>(selector)!;
  }

  field(name: string) {
    return this.form.elements.namedItem(name) as HTMLInputElement;
  }

  async token(): Promise<string | null> {
    try {
      return (await this.getToken?.()) || null;
    } catch {
      return null;
    }
  }

  async open(kind?: Kind) {
    if (this.dialog.open) return;
    // Some frameworks replace the body's children when moving between pages.
    if (!this.host.isConnected) document.body.append(this.host);
    this.form.hidden = false;
    this.one(".done").hidden = true;
    this.showError("");
    if (kind) {
      this.one<HTMLInputElement>(`input[value=${kind}]`).checked = true;
      this.setKind(kind);
    }
    this.showContext();
    this.dialog.show();
    this.one(".launcher").hidden = true;
    this.focusFirst();
    this.signedIn = Boolean(await this.token());
    this.setKind(this.kind);
  }

  close() {
    if (!this.dialog.open) return;
    this.dialog.close();
    const launcher = this.one(".launcher");
    launcher.hidden = option("launcher") === "none";
    launcher.focus();
  }

  focusFirst() {
    this.field(this.kind === "idea" ? "title" : "body").focus();
  }

  setKind(kind: Kind) {
    this.kind = kind;
    const copy = COPY[kind];
    this.form.dataset.kind = kind;
    this.one(".body-label").innerHTML = kind === "idea" ? "How would it help you? <small>Optional</small>" : copy.label;
    this.field("body").placeholder = copy.placeholder;
    this.one(".hint").textContent = copy.hint;
    this.one("form .primary").textContent = copy.submit;
    this.one(".email").hidden = this.signedIn;
    this.one(".email small").textContent = kind === "idea" ? "Never shown. We send a link to confirm the post." : "Optional, if you want a reply.";
  }

  context() {
    return {
      page: cleanUrl(location.href),
      browser: navigator.userAgent,
      screen: `${innerWidth} x ${innerHeight} at ${devicePixelRatio}x`,
      language: navigator.language,
      version: option("version"),
      logs,
    };
  }

  showContext() {
    const { logs: lines, ...facts } = this.context();
    const box = this.one(".context");
    box.replaceChildren();
    for (const [name, value] of Object.entries(facts)) {
      if (!value) continue;
      const row = document.createElement("p");
      row.textContent = `${name[0]!.toUpperCase()}${name.slice(1)}: ${value}`;
      box.append(row);
    }
    const row = document.createElement("p");
    row.textContent = lines.length ? "Errors the page logged:" : "Errors the page logged: none";
    box.append(row);
    for (const line of lines) {
      const code = document.createElement("code");
      code.textContent = line.message;
      box.append(code);
    }
  }

  showError(message: string) {
    const node = this.one(".error");
    node.hidden = !message;
    node.textContent = message;
  }

  setScreenshot(data: string) {
    this.screenshot = data;
    const figure = this.one("figure");
    figure.hidden = !data;
    if (data) figure.querySelector("img")!.src = data;
    this.one("[data-act=capture]").hidden = Boolean(data);
    this.one("[data-act=upload]").hidden = Boolean(data);
  }

  async capture() {
    const button = this.one<HTMLButtonElement>("[data-act=capture]");
    button.disabled = true;
    button.textContent = "Taking screenshot";
    this.showError("");
    try {
      const tool: Shot = await import(`${settings.url}/widget-screenshot.js`);
      this.setScreenshot(await tool.capture());
    } catch {
      this.showError("The screenshot didn't work on this page. You can choose a picture instead.");
    }
    button.disabled = false;
    button.textContent = "Add screenshot";
    if (this.screenshot) this.one("[data-act=remove]").focus();
  }

  async upload(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    this.showError("");
    try {
      const tool: Shot = await import(`${settings.url}/widget-screenshot.js`);
      this.setScreenshot(await tool.shrink(file));
    } catch {
      this.showError("That picture couldn't be used. Try a PNG or JPEG.");
    }
  }

  async submit() {
    if (this.sending) return;
    const { kind } = this;
    const title = this.field("title").value.trim();
    const body = this.field("body").value.trim();
    const email = this.field("email");
    if ((kind === "idea" ? title : body).length < 3) {
      this.showError(kind === "idea" ? "Write a few words about what you would like." : "Write a few words about what went wrong.");
      return this.focusFirst();
    }
    if (!this.signedIn && ((kind === "idea" && !email.value.trim()) || !email.checkValidity())) {
      this.showError(email.value.trim() ? "That email address doesn't look right." : "Add your email so we can confirm the post.");
      return email.focus();
    }

    this.sending = true;
    this.showError("");
    const button = this.one<HTMLButtonElement>("form .primary");
    button.disabled = true;
    button.textContent = "Sending";
    try {
      const token = await this.token();
      const response = await fetch(`${settings.url}/api/feedback`, {
        method: "POST",
        credentials: "omit",
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({
          kind,
          title: kind === "idea" ? title : "",
          body,
          email: this.signedIn ? "" : email.value.trim(),
          website: this.field("website").value,
          context: kind === "bug" ? this.context() : undefined,
          screenshot: kind === "bug" ? this.screenshot : "",
        }),
      });
      const result = (await response.json().catch(() => ({}))) as { state?: string; url?: string; error?: string };
      if (!response.ok) throw new Error(result.error ?? "It couldn't be sent. Try again in a moment.");
      this.finish(kind, result);
    } catch (error) {
      this.showError(error instanceof TypeError ? "It couldn't be sent. Check your connection and try again." : (error as Error).message);
    }
    this.sending = false;
    button.disabled = false;
    button.textContent = COPY[kind].submit;
  }

  finish(kind: Kind, result: { state?: string; url?: string }) {
    const email = this.field("email").value.trim();
    const done = this.one(".done");
    const heading = done.querySelector("h2")!;
    const text = done.querySelector("p")!;
    if (result.state === "confirm_email") {
      heading.textContent = "Check your email";
      text.textContent = `We sent a link to ${email}. Open it to put your idea on the board.`;
    } else if (kind === "idea") {
      heading.textContent = "Your idea is on the board";
      text.textContent = "Others can vote for it now.";
    } else {
      heading.textContent = "Thanks, we got it";
      text.textContent = this.signedIn || email ? "We will email you if we need to know more." : "It went straight to the team.";
    }
    const link = done.querySelector("a")!;
    link.href = result.url ?? settings.url;
    link.textContent = result.url ? "See your idea" : "See all ideas";
    this.form.reset();
    this.setScreenshot("");
    this.setKind("bug");
    this.form.hidden = true;
    done.hidden = false;
    heading.focus();
  }
}

if (!window.Frondback) {
  watchErrors();
  let widget: Widget | null = null;
  let pending: ((widget: Widget) => void)[] = [];
  const use = (action: (widget: Widget) => void) => (widget ? action(widget) : void pending.push(action));
  window.Frondback = {
    open: (kind) => use((w) => void w.open(kind)),
    close: () => use((w) => w.close()),
    identify: (token) =>
      use((w) => {
        w.getToken = typeof token === "function" ? token : token ? () => token : null;
        w.signedIn = false;
      }),
  };
  const start = () => {
    widget = new Widget();
    for (const action of pending) action(widget);
    pending = [];
  };
  if (document.body) start();
  else addEventListener("DOMContentLoaded", start);
}
