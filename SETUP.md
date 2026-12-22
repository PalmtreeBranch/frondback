# Set up Frondback

These are instructions for a coding agent. You are setting up Frondback for the product in the project you were started in. By the end, that product has a feedback button, a public board and a private inbox, all running on the user's own hosting and database.

## Ground rules

- Ask before you create anything that costs money, change DNS, or deploy to production.
- Never print a secret in the chat, commit one, or put one in client-side code. Write secrets to files that git ignores, or straight into the host's settings.
- Make the changes to the product on a branch. The user merges it.
- When a step needs the user (a login, a DNS record, a click), say exactly where to go and what to enter, then wait.

## 1. Look at the product

Find out, without asking:

- the framework, and the layout file that every page shares
- how a logged-in user is read on the server, if the product has accounts
- the database and the host it already uses
- how it sends email
- whether it sets a Content-Security-Policy
- pages that should never load outside scripts, such as admin, payment or account pages

## 2. Ask once

Ask everything in one message, with your suggestion for each:

1. The address. Suggest `feedback.` plus the product's domain.
2. The email address that may open the inbox.
3. The host. Suggest Vercel if the product is on Vercel, otherwise Docker.
4. The database. Suggest the product's own Postgres with a separate user (step 4), or a new one.
5. The email sender. Suggest the Resend or SMTP account the product already uses.

## 3. Get Frondback

Clone it next to the product, not inside it. It needs Node 22 or newer.

```bash
git clone https://github.com/PalmtreeBranch/frondback.git ../frondback
```

```bash
cd ../frondback && npm ci && npm run setup
```

That writes `.env` with three new keys. Fill in the rest. `.env.example` explains each value.

| Value | Set it to |
| --- | --- |
| `FRONDBACK_URL` | The address from step 2, with `https://` |
| `FRONDBACK_SITE_URL` | The product's own address. Separate several with commas, and include the `www` one if it is used |
| `FRONDBACK_NAME` | The product's name |
| `FRONDBACK_OWNER_EMAILS` | Who may open the inbox |
| `FRONDBACK_EMAIL_FROM` | A sender on a domain the email service has verified |
| `RESEND_API_KEY` or `SMTP_URL` | One of the two |

## 4. The database

Any Postgres works. Frondback creates its own tables, in a schema called `frondback`, the first time it runs.

If it shares the product's database, give it a user that can only reach its own tables. Have the user run this in their SQL editor, with a long random password made of letters and digits:

```sql
create role frondback login password 'CHANGE_ME';
grant frondback to current_user;
create schema frondback authorization frondback;
```

Put the connection string in `DATABASE_URL`. On Vercel, use the pooled one. On Supabase that is the transaction pooler (port 6543), and the user name becomes `frondback.PROJECT_REF`.

Don't expose the `frondback` schema through the Supabase API. It isn't exposed unless someone adds it.

Run it once on this machine and open `http://localhost:3000/health`. It should say `"database":true`.

```bash
npm run dev
```

## 5. Deploy

**Vercel.** From the Frondback folder, link a new project, add every value from `.env` as a production environment variable (leave out the empty ones), and deploy. No other settings are needed.

```bash
npx vercel link
```

```bash
npx vercel deploy --prod
```

Then add the address from step 2 as a domain on that project. Vercel shows the DNS record to create.

**Docker.** Add `POSTGRES_PASSWORD` to `.env` (letters and digits only) if you want the bundled Postgres. Remove the `db` service, `depends_on` and the `DATABASE_URL` line from `compose.yaml` if you don't.

```bash
docker compose up -d --build
```

It listens on `127.0.0.1:3000`. Put it behind the server's existing reverse proxy with HTTPS, and set `FRONDBACK_TRUST_PROXY=1` if that proxy sets `x-forwarded-for`.

## 6. Add it to the product

**The button.** Load this on every page except the private ones from step 1, using the framework's own way to add a script:

```html
<script src="https://feedback.example.com/widget.js" defer></script>
```

| Attribute | What it does |
| --- | --- |
| `data-identity-url` | An address on the product that returns the signed-in user, see below |
| `data-position` | `left` puts the button in the left corner. Use it if something else sits on the right |
| `data-launcher` | `none` hides the button, so your own can call `window.Frondback.open()` |
| `data-version` | The product's release or commit, sent with bug reports |

If a page has its own bar fixed to the bottom, lift the button above it from the product's CSS, for example `body:has(.action-bar) { --frondback-bottom: 96px; }`. The button never shows in print.

Mark anything on the page that must never be in a screenshot with `data-frondback-mask`. Everything typed into fields is covered already.

**Signed-in users.** Skip this if the product has no accounts. Otherwise add a server route, such as `/api/frondback`, that returns `{ "token": "..." }` for the signed-in user and `{ "token": null }` for everyone else. The token is a JWT signed with HS256 and `FRONDBACK_IDENTITY_KEY`:

```js
import { createHmac } from "node:crypto";

export function frondbackToken(user) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${part({ alg: "HS256", typ: "JWT" })}.${part({
    sub: user.id,
    email: user.email,
    exp: Math.floor(Date.now() / 1000) + 600,
  })}`;
  return `${body}.${createHmac("sha256", process.env.FRONDBACK_IDENTITY_KEY).update(body).digest("base64url")}`;
}
```

Read the user from the session on the server, never from the request. Only include `email` if the product has verified it. Send `Cache-Control: no-store`. Add `FRONDBACK_IDENTITY_KEY` to the product's server environment, and point `data-identity-url` at the route.

**Content-Security-Policy.** If the product has one, allow the feedback address in `script-src` and `connect-src`, and `data:` in `img-src`.

**Privacy policy.** Tell the user what is stored so they can mention it: what the person writes, their email if they give it, and for bug reports the page address, browser, recent console errors and an optional screenshot.

## 7. Let the agent work the inbox

Copy `skills/frondback` into the product's skills folder (`.claude/skills/` for Claude Code). Add these to the product's git-ignored local env file:

```
FRONDBACK_URL=https://feedback.example.com
FRONDBACK_AGENT_KEY=
```

## 8. Check it

Do all of these and report what you saw:

1. `/health` on the new address says `true` for `database`, `email` and `widget`.
2. The button shows on the product, and a test bug with a screenshot arrives in `/inbox` after the owner signs in by email.
3. That bug is not on the public board.
4. A test idea is on the board.
5. If you added signed-in users, the widget doesn't ask them for an email.

Delete the test items. Then tell the user the board and inbox addresses, what you changed in the product, and anything you could not check.

## Updating later

Pull the latest version and deploy again. The database updates itself on the first request.
