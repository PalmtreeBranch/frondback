# Settings

An install is set up with environment variables. `npm run setup` writes a `.env` file with new keys, and you fill in the rest.

## Needed

| Name | What it is |
| --- | --- |
| `DATABASE_URL` | Any Postgres from version 15 |
| `FRONDBACK_URL` | Where this install lives, such as `https://feedback.example.com` |
| `FRONDBACK_SITE_URL` | Your product's address. Only sites listed here can send feedback. Separate several with commas, include `www` if you use it, and use wildcards like `https://*-team.vercel.app` for preview deploys |
| `FRONDBACK_NAME` | Your product's name, shown on the board and in the form |
| `FRONDBACK_OWNER_EMAILS` | Who may open the inbox. Separate several with commas |
| `FRONDBACK_SECRET` | Signs sessions and derives keys. Made by `npm run setup`, or persisted automatically in `DATA_DIR` |

## Email

Without email, bug reports still arrive. Signing in and posting ideas don't work in production.

| Name | What it is |
| --- | --- |
| `FRONDBACK_EMAIL_FROM` | The sender, on a domain your email service has verified |
| `RESEND_API_KEY` | A Resend key with sending access |
| `SMTP_URL` | Any other mail server, instead of Resend |

## Keys for your product

Both are derived automatically from `FRONDBACK_SECRET` if left out, or generated explicitly by `npm run setup`. Neither belongs in client-side code.

| Name | What it is |
| --- | --- |
| `FRONDBACK_IDENTITY_KEY` | Lets your product say who is signed in. See [Signed-in users](signed-in-users.md) |
| `FRONDBACK_AGENT_KEY` | Lets your coding agent read the inbox. See [Work the inbox](inbox.md) |

## Webhooks and special cases

| Name | What it is |
| --- | --- |
| `FRONDBACK_WEBHOOK_URL` | Optional default `https://` endpoint for signed `item.created`, `item.status_changed` and `item.proposal_created` events (can also be set in `/settings`) |
| `FRONDBACK_WEBHOOK_SECRET` | Custom HMAC signing secret for `X-Frondback-Signature` (derived from `FRONDBACK_SECRET` if left out) |
| `DATABASE_POOLER` | Auto-detected for Supabase (`:6543`, `*.pooler.supabase.com`) and PgBouncer. Set to `1` to force transaction-pooler mode or `0` to enable prepared statements |
| `DATABASE_POOL_SIZE` | Optional connection pool cap per process (defaults to `3` on Vercel with a pooler, `1` on Vercel direct, `5` elsewhere) |
| `FRONDBACK_TRUST_PROXY` | Set to `1` (or `TRUSTED_PROXY_HOPS=2` behind Cloudflare + Nginx) when a reverse proxy sets `x-forwarded-for`. Leave out on Vercel |
| `FRONDBACK_LISTEN` | The network address to listen on, such as `127.0.0.1`. All of them if left out |
| `FRONDBACK_SOURCE_URL` | Where your changed source code is, if you changed Frondback and let others use it |
| `FRONDBACK_HOSTED` | Set to `1` to let many products share one install. See [Host as a SaaS](hosting-saas.md) and [the end of SETUP.md](../SETUP.md#hosting-it-for-others) |

## Several products

One install serves one product. Run another install for the next one, or enable `FRONDBACK_HOSTED=1`. See [Host as a SaaS](hosting-saas.md) for running Frondback Cloud with Supabase Storage, Stripe subscriptions and legal pages.
