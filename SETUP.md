# Set up Frondback

These are instructions for a coding agent. You are setting up Frondback for the product in the project you were started in. By the end, that product has a feedback button, a public board and a private inbox, all running on the user's own hosting and database.

## Ground rules

- Ask before you create anything that costs money, change DNS, or deploy to production.
- Never print a secret in the chat, commit one, or put one in client-side code. Write secrets to files that git ignores, or straight into the host's settings.
- Make the changes to the product on a branch. The user merges it.
- When a step needs the user (a login, a DNS record, a click), say exactly where to go and what to enter, then wait.

## 1. Look at the product

Read [CONNECT.md](CONNECT.md) now too, so you know what step 6 needs. Then find out, without asking:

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

In the same message, say where the button will go and why (step 1 of CONNECT.md).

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

Any Postgres from version 15 works. Frondback creates its own tables, in a schema called `frondback`, the first time it runs.

If it shares the product's database, give it a user that can only reach its own tables. Have the user run this in their SQL editor, or offer to run it yourself if you have access. Use a long random password made of letters and digits:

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

**Docker.** Clone Frondback on the server and put the `.env` there. Without Node on the server, copy `.env.example` to `.env` and make each of the three keys with `openssl rand -hex 32`. Then use one of these.

With a Postgres you already have, on a Linux server:

```bash
docker compose -f compose.own-db.yaml up -d --build
```

This one shares the server's network, so `localhost` in `DATABASE_URL` and `SMTP_URL` is the server itself. If that Postgres runs in a container, publish its port on `127.0.0.1`. If it runs on another machine without SSL, add `?sslmode=disable`.

With a new Postgres next to Frondback, add `POSTGRES_PASSWORD` to `.env` (letters and digits only):

```bash
docker compose up -d --build
```

Both listen on `127.0.0.1:3000`. Put that behind the server's existing reverse proxy, with HTTPS. The proxy has to set `x-forwarded-for`, or all visitors share one limit on how much they can send. Caddy does it by itself. Nginx needs `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`.

## 6. Add it to the product

Copy `FRONDBACK_URL`, `FRONDBACK_IDENTITY_KEY` and `FRONDBACK_AGENT_KEY` from `.env` into the product's git-ignored local env file, without printing them. Use the real address as `FRONDBACK_URL`. If it doesn't work yet, use `http://localhost:3000` in the local file until it does, and the real one where the product is hosted.

Then follow [CONNECT.md](CONNECT.md). It covers the button, forms inside pages, questions, errors, signed-in users and the skill for the inbox. Your install serves the same file at `/connect.md`, with its own address filled in.

## 7. Check it

`/health` on the new address must say `true` for `database` and `email`. For email that only means the settings are there, so have the user sign in at `/inbox` to see that a message arrives. Then do the checks at the end of CONNECT.md, and tell the user the board and inbox addresses.

## Updating later

Pull the latest version and deploy again. The database updates itself on the first request.

## Hosting it for others

With `FRONDBACK_HOSTED=1`, one install serves many products. People create a project on the main address, and each project gets its own address below it.

- `FRONDBACK_URL` is the main address, such as `https://example.com`.
- Point a wildcard domain (`*.example.com`) at the same install. On Vercel that needs the domain's nameservers to be Vercel's.
- Email has to work, because creating a project is confirmed by email.
- `FRONDBACK_SECRET` makes every project's keys. If you change it, all projects have to connect again.
- Leave out `FRONDBACK_NAME`, `FRONDBACK_SITE_URL`, `FRONDBACK_OWNER_EMAILS`, `FRONDBACK_IDENTITY_KEY` and `FRONDBACK_AGENT_KEY`. They live in each project's settings.

To stop a project, set `suspended_at` on its row in `frondback.projects`.
