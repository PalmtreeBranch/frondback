/**
 * @license MIT
 * Copyright (c) PalmtreeBranch. Host products may embed or bundle this widget under the MIT License.
 */
import { apiBase, context, emit, move, option, record, settings, token, type Kind, type OpenOptions } from "./core.ts";
import css from "./widget.css";

type Shot = typeof import("./screenshot.ts");

const COPY = {
  bug: { title: "Report a bug", label: "What went wrong?", placeholder: "What did you do, and what happened?", submit: "Send report", empty: "Write a few words about what went wrong." },
  idea: { title: "Share an idea", label: "How would it help you?", placeholder: "", submit: "Post idea", empty: "Write a few words about what you would like." },
  comment: { title: "Tell us what you think", label: "Your answer", placeholder: "", submit: "Send", empty: "Write a few words first." },
};

let ids = 0;
let sheet: CSSStyleSheet | undefined;

/** A shadow root keeps your styles out of the form and the form's out of your page. */
export function isolate(host: HTMLElement): ShadowRoot {
  const theme = option("theme");
  if (theme) host.dataset.theme = theme;
  const root = host.attachShadow({ mode: "open" });
  // A constructed stylesheet works on sites that block inline styles.
  if (!sheet) (sheet = new CSSStyleSheet()).replaceSync(css);
  root.adoptedStyleSheets = [sheet];
  // Typing here shouldn't trigger the page's own keyboard shortcuts, while Tab and Escape still work inside host modals.
  for (const type of ["keydown", "keyup", "keypress"] as const) {
    host.addEventListener(type, (event) => {
      const key = (event as KeyboardEvent).key;
      if (key === "Escape" || key === "Tab") return;
      event.stopPropagation();
    });
  }
  return root;
}

/** The form itself. The floating panel and <frondback-form> both use it. */
export class FeedbackForm {
  readonly id = `fb-${++ids}`;
  private form: HTMLFormElement;
  private done: HTMLElement;
  private kind: Kind = "bug";
  private options: OpenOptions = {};
  private screenshot = "";
  private sending = false;
  private signedIn = false;

  constructor(
    private box: HTMLElement,
    private close?: () => void,
  ) {
    box.innerHTML = `
      <form method="dialog" novalidate>
        <header><h2 id="${this.id}"></h2>${close ? `<button class="close" type="button" data-act="close" aria-label="Close"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/></svg></button>` : ""}</header>
        <fieldset class="kinds"><legend class="hidden">Type of feedback</legend>
          <label><input type="radio" name="kind" value="bug" checked><span>Report a bug</span></label>
          <label><input type="radio" name="kind" value="idea"><span>Share an idea</span></label>
        </fieldset>
        <label class="idea">What would you like?<input name="title" maxlength="140" autocomplete="off"></label>
        <label><span><span class="body-label"></span> <small class="idea">Optional</small></span><textarea name="body" rows="4" maxlength="5000"></textarea></label>
        <div class="bug shot">
          <button class="secondary" type="button" data-act="capture">Add screenshot</button>
          <button class="plain" type="button" data-act="upload">Choose a picture</button>
          <input class="hidden" type="file" accept="image/png,image/jpeg,image/webp" tabindex="-1" aria-label="Picture">
          <figure hidden><img alt="The screenshot you are about to send"><button class="plain" type="button" data-act="remove">Remove screenshot</button></figure>
        </div>
        <label class="email"><span>Your email <small></small></span><input name="email" type="email" maxlength="254" autocomplete="email"></label>
        <label class="hidden" aria-hidden="true">Leave this empty<input name="website" tabindex="-1" autocomplete="off"></label>
        <details><summary>What gets sent with this</summary><div class="context"></div></details>
        <p class="error" role="alert" hidden></p>
        <footer><button class="primary" type="submit"></button><p class="hint"><span class="team"></span><span class="board">Goes on the <a target="_blank" rel="noopener">public board</a>.</span></p></footer>
      </form>
      <div class="done" hidden>
        <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true"><path d="M7 17l6 6L25 9" pathLength="1" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <h2 tabindex="-1"></h2><p></p>
        <footer><button class="secondary" type="button" data-act="${close ? "close" : "again"}">${close ? "Close" : "Send more"}</button><a class="plain" target="_blank" rel="noopener"></a></footer>
      </div>`;
    this.form = box.querySelector("form")!;
    this.done = box.querySelector(".done")!;
    this.one<HTMLAnchorElement>(".done a").href = settings.url;
    this.one<HTMLAnchorElement>(".board a").href = settings.url;
    this.one(".team").textContent = `Only the ${settings.name} team sees this.`;

    box.addEventListener("click", (event) => {
      const act = (event.target as Element).closest<HTMLElement>("[data-act]")?.dataset.act;
      if (act === "close") this.close?.();
      if (act === "capture") void this.capture();
      if (act === "upload") this.one("input[type=file]").click();
      if (act === "remove") {
        this.resize(() => this.setScreenshot(""));
        this.one("[data-act=capture]").focus();
      }
      if (act === "again") {
        this.start(this.options);
        this.focus();
      }
    });
    this.one<HTMLInputElement>("input[type=file]").addEventListener("change", (event) => void this.upload(event.target as HTMLInputElement));
    this.one("details").addEventListener("toggle", () => this.showContext());
    this.form.addEventListener("change", (event) => {
      const input = event.target as HTMLInputElement;
      if (input.name === "kind") this.resize(() => this.setKind(input.value as Kind));
    });
    this.form.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.submit();
    });
  }

  private one<T extends HTMLElement = HTMLElement>(selector: string): T {
    return this.box.querySelector<T>(selector)!;
  }

  private field(name: string) {
    return this.form.elements.namedItem(name) as HTMLInputElement;
  }

  /** Gets the form ready. What someone already typed stays when the same form opens again. */
  start(options: OpenOptions) {
    const changed = options.title !== this.options.title || options.kind !== this.options.kind;
    this.options = options;
    if (options.error !== undefined) record("reported", [options.error]);
    this.form.hidden = false;
    this.done.hidden = true;
    this.showError("");
    if (changed) this.form.reset();
    if (options.message && !this.field("body").value) this.field("body").value = options.message;
    this.one(".kinds").hidden = Boolean(options.kind);
    this.setKind(options.kind ?? (this.form.elements.namedItem("kind") as RadioNodeList).value as Kind);
    void token().then((value) => {
      this.signedIn = Boolean(value);
      this.setKind(this.kind);
    });
  }

  /** Someone has begun to write, and hasn't sent it yet. */
  get started() {
    return !this.form.hidden && Boolean(this.field("title").value || this.field("body").value || this.screenshot);
  }

  focus() {
    this.field(this.kind === "idea" ? "title" : "body").focus();
  }

  private setKind(kind: Kind) {
    this.kind = kind;
    const copy = COPY[kind];
    const { title, kind: fixed } = this.options;
    this.box.dataset.kind = kind;
    this.one("h2").textContent = title || (fixed ? copy.title : "Send feedback");
    this.one(".body-label").textContent = copy.label;
    this.field("body").placeholder = copy.placeholder;
    this.one(".board").hidden = kind !== "idea";
    this.one(".team").hidden = kind === "idea";
    this.one("form .primary").textContent = copy.submit;
    this.one(".email").hidden = this.signedIn;
    this.one(".email small").textContent = kind === "idea" ? "Never shown. We send a link to confirm." : "Optional, for a reply";
    this.showContext();
  }

  private showContext() {
    const { logs, details, ...facts } = context(this.kind, this.options) as Record<string, unknown> & { logs?: { message: string }[]; details?: Record<string, string> };
    const names: Record<string, string> = { source: "Opened from", question: "We asked" };
    const line = (text: string, tag = "p") => Object.assign(document.createElement(tag), { textContent: text });
    const rows = Object.entries({ ...facts, ...details }).filter(([, value]) => value);
    this.one(".context").replaceChildren(
      ...rows.map(([name, value]) => line(`${names[name] ?? name[0]!.toUpperCase() + name.slice(1)}: ${value}`)),
      ...(this.kind === "bug" ? [line(logs?.length ? "Errors the page logged:" : "Errors the page logged: none")] : []),
      ...(logs ?? []).map(({ message }) => line(message, "code")),
    );
  }

  private showError(message: string) {
    const node = this.one(".error");
    node.hidden = !message;
    node.textContent = message;
  }

  /** Changes what is inside and lets the box grow or shrink to it in one movement. */
  private resize(change: () => void) {
    const from = this.box.offsetHeight;
    change();
    const to = this.box.offsetHeight;
    if (from !== to) void move(this.box, [{ height: `${from}px`, overflow: "hidden" }, { height: `${to}px`, overflow: "hidden" }]);
  }

  private setScreenshot(data: string) {
    this.screenshot = data;
    const figure = this.one("figure");
    figure.hidden = !data;
    if (data) figure.querySelector("img")!.src = data;
    this.one("[data-act=capture]").hidden = Boolean(data);
    this.one("[data-act=upload]").hidden = Boolean(data);
  }

  private async picture(make: (tool: Shot) => Promise<string>, failed: string) {
    this.showError("");
    try {
      const data = await make((await import(`${apiBase()}/widget-screenshot.js`)) as Shot);
      this.setScreenshot(data);
      await this.one<HTMLImageElement>("figure img").decode().catch(() => {});
    } catch {
      this.showError(failed);
    }
  }

  private async capture() {
    const button = this.one<HTMLButtonElement>("[data-act=capture]");
    button.disabled = true;
    button.textContent = "Taking screenshot";
    await this.picture((tool) => tool.capture(), "The screenshot didn't work on this page. You can choose a picture instead.");
    button.disabled = false;
    button.textContent = "Add screenshot";
    if (this.screenshot) this.one("[data-act=remove]").focus();
  }

  private async upload(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = "";
    if (file) await this.picture((tool) => tool.shrink(file), "That picture couldn't be used. Try a PNG or JPEG.");
  }

  private async submit() {
    if (this.sending) return;
    const { kind } = this;
    const title = this.field("title").value.trim();
    const body = this.field("body").value.trim();
    const email = this.field("email");
    if ((kind === "idea" ? title : body).length < 3) {
      this.showError(COPY[kind].empty);
      return this.focus();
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
      const signed = await token();
      const post = (bearer: string | null) =>
        fetch(`${apiBase()}/api/feedback`, {
          method: "POST",
          credentials: "omit",
          headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
          body: JSON.stringify({
            kind,
            title: kind === "idea" ? title : "",
            body,
            email: bearer ? "" : email.value.trim(),
            website: this.field("website").value,
            context: context(kind, this.options),
            screenshot: kind === "bug" ? this.screenshot : "",
          }),
        });
      let response = await post(signed);
      let result = (await response.json().catch(() => ({}))) as { number?: number; state?: string; url?: string; error?: string; code?: string };
      // If a static signed-in token expired in an open tab, let bug/comment reports still go through or reveal the email field without losing the draft.
      if (response.status === 401 && result.code === "identity") {
        this.signedIn = false;
        this.setKind(this.kind);
        if (kind !== "idea") {
          response = await post(null);
          result = (await response.json().catch(() => ({}))) as { number?: number; state?: string; url?: string; error?: string; code?: string };
        } else {
          throw new Error("Your session expired. Add your email below to confirm your idea.");
        }
      }
      if (!response.ok) throw new Error(result.error ?? "It couldn't be sent. Try again in a moment.");
      this.resize(() => this.finish(kind, result));
      this.one(".done h2").focus();
      emit("sent", { kind, number: result.number, source: this.options.source });
    } catch (error) {
      this.showError(error instanceof TypeError ? "It couldn't be sent. Check your connection and try again." : (error as Error).message);
    }
    this.sending = false;
    button.disabled = false;
    button.textContent = COPY[this.kind].submit;
  }

  private finish(kind: Kind, result: { state?: string; url?: string }) {
    const email = this.field("email").value.trim();
    const [heading, text] =
      result.state === "confirm_email"
        ? ["Check your email", `We sent a link to ${email}. Open it to put your idea on the board.`]
        : kind === "idea"
          ? ["Your idea is on the board", "Others can vote for it now."]
          : ["Thanks, we got it", this.signedIn || email ? "We email you if we need to know more." : "It went straight to the team."];
    this.one(".done h2").textContent = heading!;
    this.one(".done p").textContent = text!;
    const link = this.one<HTMLAnchorElement>(".done a");
    link.hidden = kind !== "idea";
    link.href = result.url ?? settings.url;
    link.textContent = result.url ? "See your idea" : "See all ideas";
    this.form.reset();
    this.setScreenshot("");
    this.setKind(this.options.kind ?? "bug");
    this.form.hidden = true;
    this.done.hidden = false;
  }
}
