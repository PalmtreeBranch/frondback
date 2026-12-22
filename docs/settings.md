# Settings

An install is set up with environment variables. `npm run setup` writes a `.env` file with new keys, and you fill in the rest.

## Needed

| Name | What it is |
| --- | --- |
| `DATABASE_URL` | Any Postgres from version 15 |
| `FRONDBACK_URL` | Where this install lives, such as `https://feedback.example.com` |
| `FRONDBACK_SITE_URL` | Your product's address. Only sites listed here can send feedback. Separate several with commas, and include the `www` one if you use it |
| `FRONDBACK_NAME` | Your product's name, shown on the board and in the form |
| `FRONDBACK_OWNER_EMAILS` | Who may open the inbox. Separate several with commas |
| `FRONDBACK_SECRET` | Signs sessions. Made by `npm run setup` |

## Email

Without email, bug reports still arrive. Signing in and posting ideas don't work in production.

| Name | What it is |
| --- | --- |
| `FRONDBACK_EMAIL_FROM` | The sender, on a domain your email service has verified |
| `RESEND_API_KEY` | A Resend key with sending access |
| `SMTP_URL` | Any other mail server, instead of Resend |

## Keys for your product

`npm run setup` makes both. Neither belongs in client-side code.

| Name | What it is |
| --- | --- |
| `FRONDBACK_IDENTITY_KEY` | Lets your product say who is signed in. See [Signed-in users](signed-in-users.md) |
| `FRONDBACK_AGENT_KEY` | Lets your coding agent read the inbox. See [Work the inbox](inbox.md) |

## Special cases

| Name | What it is |
| --- | --- |
| `FRONDBACK_TRUST_PROXY` | Set to `1` behind your own reverse proxy, which has to set `x-forwarded-for`. Without it, all visitors share one limit on how much they can send. The compose files set it. Leave it out on Vercel |
| `FRONDBACK_LISTEN` | The network address to listen on, such as `127.0.0.1`. All of them if left out |
| `FRONDBACK_SOURCE_URL` | Where your changed source code is, if you changed Frondback and let others use it |
| `FRONDBACK_HOSTED` | Set to `1` to let many products share one install. See [the end of SETUP.md](../SETUP.md#hosting-it-for-others) |

## Several products

One install serves one product. Run another install for the next one. They can share a Postgres server if each has its own database.
