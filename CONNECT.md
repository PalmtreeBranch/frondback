# Add Frondback to a product

These are instructions for a coding agent. Frondback is already running at https://feedback.example.com. You are adding it to the product in the project you were started in.

## Ground rules

- Work on a branch. The user merges it.
- Never print a key in the chat, commit one, or put one in client-side code.
- Reuse what the product has: its buttons, its form for settings, its way to add scripts.

## 1. Look at the product

Find out, without asking:

- the framework, and the layout file that every page shares
- how a signed-in user is read on the server, if the product has accounts
- whether it sets a Content-Security-Policy
- pages that should never load outside scripts, such as admin, payment or account pages
- how people send feedback today, such as a link to another feedback tool or a support address
- the settings, profile or help page
- where errors are shown: the error page, error boundaries and failed-action messages

Then pick one place and tell the user where and why:

- **The product already has a feedback link or tool.** Replace that, in the same spot and with the same words and the look of the link it replaces. Add nothing else. If a shared footer or menu puts that link on private pages too, leave it as it is there.
- **It has none.** Add one quiet row or button on the settings, profile or help page.

Stop there. Feedback should be easy to find for someone looking for it, and out of the way for everyone else. Name other places that could fit, such as the error page, and add them only if the user says yes. The same goes for a floating button and for questions that appear on their own.

## 2. Get the keys

Skip this step if `FRONDBACK_IDENTITY_KEY` and `FRONDBACK_AGENT_KEY` are already in the product's env file.

If your prompt holds a setup code, run this from the product's folder. It adds the keys to a local env file without showing them. Use the file the product reads (`.env.local` for Next.js) and make sure git ignores it first.

```bash
git check-ignore .env.local && curl -fsS -X POST -H "Authorization: Bearer SETUP_CODE" https://feedback.example.com/api/connect >> .env.local
```

The code works once, for an hour. Without a code, ask the user to copy the keys from the settings page, or from the `.env` of their own install, into that file themselves.

`FRONDBACK_IDENTITY_KEY` also has to be set where the product is hosted. Tell the user where, or set it with the host's command line tool if it is signed in. The agent key stays on this machine.

## 3. Load the script

Only on the pages where you place it, using the framework's own way to add a script. It shows nothing by itself:

```html
<script src="https://feedback.example.com/widget.js" defer></script>
```

| Attribute | What it does |
| --- | --- |
| `data-launcher` | Adds a floating button on the pages that load the script. `button` shows the mark and a label, `icon` only the mark until someone points at it. Without it, nothing floats |
| `data-position` | `left` opens everything in the left corner |
| `data-label` | The text on the floating button. "Feedback" if left out |
| `data-kind` | `bug`, `idea` or `comment` opens straight to that form |
| `data-theme` | `light` or `dark`, if the product doesn't follow the device's setting |
| `data-identity-url` | An address on the product that returns the signed-in user, see step 5 |
| `data-api` | Optional first-party proxy prefix (such as `/feedback`) for `/api/feedback` and `/widget-screenshot.js` |
| `data-exclude-paths` | Comma-separated paths (such as `/admin,/checkout`) where the widget and error watcher stay off during SPA navigation |
| `data-ask-on-error` | Offers a report after an error nobody caught, once a day at most |
| `data-version` | The product's release or commit, sent with bugs and comments |

Match the product's look from its own CSS. All of it is optional:

```css
:root {
  --frondback-accent: #13722f;
  --frondback-on-accent: #ffffff;
  --frondback-font: "Your font", sans-serif;
}
/* If people can switch theme in the product, follow it. Leave out data-theme then. */
[data-theme="dark"] { --frondback-scheme: dark; }
/* Lifts the button above a bar fixed to the bottom of a page. */
body:has(.action-bar) { --frondback-bottom: 96px; }
```

## 4. Put it where it fits

`source` is a short name for the place. The user sees it in the inbox, so write it for a person.

**Inside a page**, such as settings, profile or help. It works in any framework, since it is a plain HTML element:

```html
<frondback-form kind="idea" source="Settings"></frondback-form>
```

Leave out `kind` to let people choose between a bug and an idea. `title-text` replaces the heading. In TypeScript with React, declare `frondback-form` in `JSX.IntrinsicElements`.

**Your own button or link**, with no JavaScript:

```html
<button data-frondback-open="bug" data-frondback-source="Invoice page">Report a problem</button>
```

Use a button, not a link. Page-loading bars and routers react to links.

This works once the script has loaded. Load it with the page, not lazily at the end, or an early click does nothing. In a product with its own components, handle the click yourself, so it always gets an answer, also when an ad blocker stops the script:

```js
function openFeedback(options, say) {
  if (window.Frondback) return window.Frondback.open(options);
  say("Opening the form…");
  document.addEventListener("frondback:opened", () => say(""), { once: true });
  window.frondbackQueue = [["open", options]];
  setTimeout(() => {
    if (window.Frondback) return;
    window.frondbackQueue = [];
    say("The form couldn't load. An ad blocker may be stopping it.");
  }, 6000);
}
```

This code has to run before `widget.js`. If both are deferred scripts, put it first.

**After a moment,** if the user wants it. A small question in the corner that never blocks the page:

```js
window.Frondback?.ask({
  id: "first-export",
  title: "How was your first export?",
  text: "One sentence is enough.",
});
```

A person sees each `id` once, and at most one question a day. Add `every: 90` to ask again after 90 days. The answer arrives as a private comment. Ask after something finished, never in the middle of a task.

**When something goes wrong**, where the product catches the error:

```js
window.Frondback?.ask({ id: "export-failed", error, details: { invoice: "2041" } });
```

On an error page, a button is better, because the person is already stopped:

```js
window.Frondback?.open({ kind: "bug", source: "Error page", error });
```

`details` takes up to 20 short facts that help to find the problem. The person sees everything that is sent. Never put secrets, card numbers or other people's data there.

**Everything `open` takes:** `kind`, `title`, `message` (text to start with), `source`, `error` and `details`. `ask` takes the same, plus `id`, `text`, `button` and `every`.

If your code can run before the script has loaded, queue the call instead:

```js
(window.frondbackQueue ??= []).push(["ask", { id: "first-export", title: "How was your first export?" }]);
```

The page also gets `frondback:opened`, `frondback:closed`, `frondback:asked` and `frondback:sent` events on `document`, for the product's own analytics.

Mark anything that must never be in a screenshot with `data-frondback-mask`. Everything typed into fields is covered already.

## 5. Signed-in users

Skip this if the product has no accounts. Otherwise add a server route, such as `/api/frondback`, that returns `{ "token": "..." }` for the signed-in user and `{ "token": null }` for everyone else. Then nobody has to type or confirm their email. The token is a JWT signed with HS256 and `FRONDBACK_IDENTITY_KEY`:

```js
import { createHmac } from "node:crypto";

export function frondbackToken(user) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${part({ alg: "HS256", typ: "JWT" })}.${part({
    sub: String(user.id),
    email: user.email,
    exp: Math.floor(Date.now() / 1000) + 600,
  })}`;
  return `${body}.${createHmac("sha256", process.env.FRONDBACK_IDENTITY_KEY).update(body).digest("base64url")}`;
}
```

Read the user from the session on the server, never from the request. Only include `email` if you can see that the product verifies it, or the user says so. Send `Cache-Control: no-store`. Point `data-identity-url` at the route.

## 6. Policies

**Content-Security-Policy.** If the product has one, allow https://feedback.example.com in `script-src` and `connect-src` (or `'self'` when proxied with `data-api`), `data:` and `blob:` in `img-src`, and `blob:` in `worker-src`.

**Privacy policy.** Tell the user what is stored so they can mention it: what the person writes, their email if they give it, and for bug reports the page address, browser, recent console errors, any `details` you added and an optional screenshot. Comments send the same, without the errors and the screenshot.

## 7. Let the agent work the inbox

Save https://feedback.example.com/skill.md as `frondback/SKILL.md` in the product's skills folder (`.claude/skills/` for Claude Code). It reads `FRONDBACK_URL` and `FRONDBACK_AGENT_KEY` from the local env file.

## 8. Check it

Do these in a browser and report what you saw:

1. The place you added opens the form, and a test bug with a screenshot arrives in https://feedback.example.com/inbox once the owner has signed in by email.
2. That bug is not on the public board.
3. The inbox shows the `source` of each place, and no other page shows anything new.
4. If you added signed-in users, the form doesn't ask them for an email.
5. The private pages load no script from https://feedback.example.com.

The site may only send from the addresses in the settings, or from `localhost`. Delete the test items. Then tell the user what you changed, the inbox address, and anything you could not check. If nothing in the product leads to the public board, say so and give its address.
