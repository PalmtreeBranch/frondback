# Host Frondback as a SaaS (Vercel + Supabase)

Frondback is engineered to run as a multi-tenant hosted cloud service (`FRONDBACK_HOSTED=1`) on **Vercel Pro + Supabase Pro (`eu-north-1` Stockholm) + Supabase Storage + Resend + Stripe**, with zero background worker loops and zero Redis dependencies.

## Architecture overview

- **Compute**: Vercel Build Output API v3 (`.vercel/output/functions/index.func`, Node 22.x single bundle). `src/vercel.ts` reads Vercel's trusted `x-real-ip` header automatically.
- **Database**: Supabase Postgres in `eu-north-1` (Stockholm) over the Transaction Pooler (`:6543`). Frondback automatically sets `prepare: false`, uses transaction-safe `pg_advisory_xact_lock`, and isolates all tables inside the `frondback` schema with Row Level Security enabled (invisible to PostgREST).
- **Screenshot blobs**: Private **Supabase Storage** bucket (`SupabaseScreenshotStore`) so 2 MB screenshots stay in object storage instead of bloating Postgres RAM and backups.
- **Transactional email**: Resend over HTTPS (`RESEND_API_KEY`).
- **Subscriptions**: Stripe Checkout, Customer Portal, and constant-time HMAC-SHA256 webhooks (`POST /api/stripe/webhook`) syncing `free`, `pro`, and `team` plans.
- **AI & MCP**: Per-tenant Streamable HTTP MCP (`https://<slug>.<domain>/api/mcp` or custom domain) with OAuth 2.1 + PKCE + Dynamic Client Registration.

## 1. Create the Supabase project and Storage bucket

1. Create a **Supabase Pro** project in **`eu-north-1` (Stockholm)**.
2. Copy the **Transaction Pooler** connection string (port `6543`) from **Connect → ORMs / Pooler** as `DATABASE_URL`. Frondback strips ORM-only query parameters and disables prepared statements automatically.
3. Under **Storage**, create a **private** bucket named `screenshots` (leave public access off).
4. From **Project Settings → API**, note `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (keep the service role key strictly on the server).

## 2. Configure Resend for email

1. Add and verify your sending domain in Resend (for example `mail.frondback.example.com`, EU region).
2. Create a sending API key (`RESEND_API_KEY`) and set `FRONDBACK_EMAIL_FROM="Frondback <hello@mail.frondback.example.com>"`.

## 3. Configure Stripe subscriptions and webhook

1. In Stripe, create recurring Prices for **Pro** (`STRIPE_PRO_PRICE_ID`) and optionally **Team** (`STRIPE_TEAM_PRICE_ID`).
2. Enable the **Stripe Customer Portal** in Stripe Dashboard (**Settings → Billing → Customer portal**) so subscribed owners can manage payment methods, invoices, and cancellations.
3. Add a webhook endpoint pointing to your main hosted domain:

```text
https://frondback.example.com/api/stripe/webhook
```

Subscribe the webhook to:

- `checkout.session.completed`
- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`
- `invoice.payment_failed`
- `invoice.paid`

4. Copy the webhook signing secret (`whsec_...`) as `STRIPE_WEBHOOK_SECRET`, and set `STRIPE_MANAGED_TAX=1` if Stripe Tax is enabled on your Stripe account.

## 4. Set environment variables on Vercel

Import the repository into a **Vercel Pro** project (region `arn1` Stockholm to sit next to `eu-north-1` Supabase) and configure these environment variables:

```bash
# Core multi-tenant server
FRONDBACK_HOSTED=1
FRONDBACK_URL=https://frondback.example.com
FRONDBACK_SECRET=<random-32+-char-secret-from-npm-run-setup>
DATABASE_URL=postgres://postgres.<ref>:<password>@aws-0-eu-north-1.pooler.supabase.com:6543/postgres
DATABASE_POOL_SIZE=3

# Supabase Storage for bug screenshots
SUPABASE_URL=https://<ref>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<service-role-key>
FRONDBACK_STORAGE_BUCKET=screenshots

# Email via Resend
FRONDBACK_EMAIL_FROM="Frondback <hello@mail.frondback.example.com>"
RESEND_API_KEY=re_...

# Stripe subscription billing
STRIPE_SECRET_KEY=sk_live_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_PRO_PRICE_ID=price_...
STRIPE_TEAM_PRICE_ID=price_...
STRIPE_MANAGED_TAX=1

# Hosted legal disclosures (/terms, /privacy, /dpa)
OPERATOR_NAME="Example AB"
OPERATOR_EMAIL=privacy@frondback.example.com
OPERATOR_ORG_NUMBER=559000-0000
OPERATOR_ADDRESS="Sveavagen 1, 111 57 Stockholm"
OPERATOR_COUNTRY=Sweden
DATA_REGION="European Union (AWS Stockholm, eu-north-1)"
```

> Leave `FRONDBACK_TRUST_PROXY` unset on Vercel: `src/vercel.ts` reads Vercel's edge-verified `x-real-ip` directly.

## 5. Wildcard subdomains and Pro custom domains

1. Delegate your root domain's nameservers to **Vercel DNS**.
2. In Vercel **Project Settings → Domains**, add both:
   - `frondback.example.com` (main sign-up, `/find`, `/terms`, `/privacy`, `/dpa`, `/api/stripe/webhook`)
   - `*.frondback.example.com` (wildcard tenant boards, inboxes, widgets, OAuth 2.1, and `/api/mcp`)
3. When a **Pro** or **Team** customer configures a custom domain such as `feedback.customer.com` in their project **Settings**, attach the domain to the Vercel project via the Vercel Domains API (`POST https://api.vercel.com/v10/projects/<projectId>/domains`) and instruct the customer to point a `CNAME` record to `cname.vercel-dns.com`. Frondback routes the custom domain to their project automatically and hides open-source footer branding.

## 6. Launch verification checklist

1. `GET https://frondback.example.com/health` returns `{"ok":true,"database":true,"email":true,"hosted":true}`.
2. `/terms`, `/privacy`, and `/dpa` load on the main domain with your operator details and footer links.
3. Creating a test project on `https://frondback.example.com` sends the confirmation link via Resend and activates `https://<slug>.frondback.example.com/settings`.
4. Submitting a bug report with a screenshot stores the object under `<projectId>/<itemId>` in the private Supabase `screenshots` bucket (`select count(*) from frondback.screenshots` stays `0`) and renders in `/inbox` and MCP `get_feedback_screenshot`.
5. Connecting Claude, ChatGPT, VS Code, Cursor, or Antigravity to `https://<slug>.frondback.example.com/api/mcp` completes OAuth 2.1 + PKCE consent and lists the app under **Settings → AI & MCP**.
6. Completing a Stripe Checkout upgrade switches the project to **Pro** (`custom_domain` unlocked, white-label active) via `/api/stripe/webhook`.

See [Settings](settings.md) and [Privacy and security](privacy.md) for all configuration details.
