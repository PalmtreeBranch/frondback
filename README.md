# Frondback

Feedback your coding agent can fix. Open source, set up with one prompt, on your own hosting.

People report bugs from inside your product. Your agent gets the page, the console errors and a screenshot, finds the cause and opens a pull request. Ideas go on a public board where others vote.

[Try it on a broken shopping cart](https://frondback.vercel.app) or [read the docs](https://frondback.vercel.app/docs/).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/report-dark.webp">
  <img src="docs/images/report-light.webp" alt="A shop's cart where the total says $NaN, next to the report the coding agent reads: the page, the exact error and a screenshot">
</picture>

## Set it up

Paste this into your coding agent, in your product's project:

```text
Set up Frondback for this product. Read https://raw.githubusercontent.com/PalmtreeBranch/frondback/main/SETUP.md and follow it.
```

It reads your project, asks you five things at once, deploys Frondback to your own account and adds one button to your product on a branch. When something needs you, such as a DNS record, it tells you what to enter and waits.

You need Postgres 15 or newer, somewhere to run it (Vercel or Docker) and a way to send email (Resend or SMTP). [Get started](docs/README.md) has the details, also for setting it up without an agent.

## How it works

1. **Someone reports a problem.** The form opens from your own button, sits in a page, or appears when something breaks. Nothing shows until you place it.
2. **You ask your agent.** "Fix feedback item 12", or "sort the inbox". It reproduces the problem, fixes it on a branch and links the pull request.
3. **You approve the answer.** The agent suggests a status and a reply. Nobody sees either until you say yes.

| The public board | A report in your inbox |
| --- | --- |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/board-dark.webp"><img src="docs/images/board-light.webp" alt="The public board, with ideas sorted by votes"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/inbox-dark.webp"><img src="docs/images/inbox-light.webp" alt="A reply the agent suggests, with buttons to approve or dismiss it"></picture> |

## Docs

| | |
| --- | --- |
| [Get started](docs/README.md) | What you need, the setup, and how to check it |
| [Put it where it fits](docs/placement.md) | Buttons, forms in a page, questions, errors, and your own look |
| [Signed-in users](docs/signed-in-users.md) | Skip the email step for people with an account |
| [Next.js and React](docs/nextjs-integration.md) | App Router, TypeScript types, first-party proxy, and strict CSP |
| [Work the inbox](docs/inbox.md) | What you do, what your agent does, and the API |
| [Settings](docs/settings.md) | Every environment variable |
| [Privacy and security](docs/privacy.md) | What is stored, what is covered, what is public |

Two guides are written for agents: [SETUP.md](SETUP.md) installs Frondback, and [CONNECT.md](CONNECT.md) adds it to a product.

## Change it

[CONTRIBUTING.md](CONTRIBUTING.md) shows how to run the code and the tests. Colours, type and corners are variables at the top of `src/assets/styles.css`.

## License

[AGPL-3.0](LICENSE) for the server, and [MIT](src/widget/LICENSE) for the client widget in `src/widget/`. Use it for any product, commercial ones included. Adding the form doesn't affect your own product's code. If you change Frondback and let others use your version, share your changes, and set `FRONDBACK_SOURCE_URL` to where they are.

The fonts, [Geist](https://github.com/vercel/geist-font) and [Inter](https://github.com/rsms/inter), are under the SIL Open Font License.
