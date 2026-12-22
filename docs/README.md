# Get started

Frondback runs on your own hosting, with your own database. Your coding agent does the setup, and stops when something needs you.

## What you need

- **Postgres 15 or newer.** The one your product already uses is fine. Frondback keeps its tables in a schema of its own.
- **Somewhere to run it.** Vercel, or any server with Docker.
- **A way to send email.** Resend or any SMTP account. Sign-in links and replies go by email.
- **A subdomain,** such as `feedback.example.com`. You add one DNS record.

## Paste the prompt

Open your coding agent in your product's project and paste this:

```text
Set up Frondback for this product. Read https://raw.githubusercontent.com/PalmtreeBranch/frondback/main/SETUP.md and follow it.
```

The agent reads your project first. Then it asks you five things in one message, with a suggestion for each:

1. The address for the board and the inbox
2. Who may open the inbox
3. Where to host it
4. Which database to use
5. Which email account sends from it

After that it deploys Frondback, adds one feedback button to your product on a branch, and tells you which DNS record to create. It asks before anything that costs money, changes DNS or goes live. You merge the branch.

## Check that it works

Open `/health` on the new address. `database` and `email` should both say `true`. Then sign in at `/inbox`, to see that email really arrives.

```json
{ "ok": true, "database": true, "email": true, "widget": true, "identity": true, "agent": true }
```

Then send yourself a bug report from your product. It should show up in `/inbox`, and in your email.

## Without an agent

[SETUP.md](../SETUP.md) and [CONNECT.md](../CONNECT.md) are written for agents, but every step is a normal command or a setting. Follow them from top to bottom.

To look around first, run it on your own machine. You need Node 22 and a Postgres.

```bash
git clone https://github.com/PalmtreeBranch/frondback.git && cd frondback
```

```bash
npm ci && npm run setup
```

```bash
npm run dev
```

Open `http://localhost:3000`. The setup step writes `.env` with new keys. Change `DATABASE_URL` there if your Postgres is somewhere else. Without an email account, sign-in links are printed in the terminal.

## Update later

Pull the latest version and deploy again. The database updates itself on the first request.
