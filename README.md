# Frondback

Feedback for your product, set up by your coding agent and hosted by you.

People report bugs and share ideas from a small button on your site. Bugs go to a private inbox with the page, the browser, the console errors and a screenshot, so your agent has what it needs to fix them. Ideas go on a public board where others can vote.

![The public board, with ideas and votes](docs/board.png)

## Set it up

Paste this into your coding agent, in your product's project:

```
Set up Frondback for this product. Read https://raw.githubusercontent.com/PalmtreeBranch/frondback/main/SETUP.md and follow it.
```

It looks at your project, asks you five questions, and stops when something needs you, such as a DNS record. You can also [follow the same steps yourself](SETUP.md).

You need a Postgres database, somewhere to run it (Vercel or Docker) and a way to send email (Resend or SMTP).

## What you get

- **A button for your site.** About 16 kB before compression, isolated from your styles, and it works with a strict Content-Security-Policy.
- **A private inbox.** Status, labels, replies by email, private notes, merging and search.
- **A public board.** Ideas and votes, on your own subdomain, in light and dark.
- **An agent that can help.** Ask it to "fix feedback item 12" or "sort the inbox". It opens the pull request and suggests an answer. You approve what users see.

![The widget with a bug report and its screenshot](docs/widget.png)

## What stays private

- Bug reports, screenshots, console errors and email addresses never appear on the board.
- The person sees the screenshot before it is sent, and can open a list of everything else that goes with it.
- Typed fields are covered in screenshots. Add `data-frondback-mask` to cover more. Sign-in tokens, keys and email addresses are removed from page addresses and console errors.
- An idea from someone who isn't signed in to your product is posted only after they confirm by email.
- Your agent can read reports, but it can't change a status, send a reply or merge items until you approve.
- Deleting a person in the inbox deletes everything they sent.

The filters catch common patterns, not everything. Mask pages that show sensitive details, or leave the button off them.

## Run it on your machine

You need Node 22 and a Postgres.

```bash
npm ci && npm run setup
```

```bash
npm run dev
```

Without an email service, sign-in links are printed in the terminal.

Tests need a Postgres where they can create databases. Set `TEST_DATABASE_URL` if yours isn't `postgres://postgres:postgres@127.0.0.1:5432/postgres`.

```bash
npm test
```

## Make it yours

The colours, type and corners are variables at the top of `src/assets/styles.css`. The widget has its own in `src/widget/widget.css`.

One install serves one product. Run another for the next one.

## License

[AGPL-3.0](LICENSE). Use it for any product, commercial ones included. Your own product's code isn't affected by adding the button. If you change Frondback and let others use your version, share your changes: set `FRONDBACK_SOURCE_URL` to where they are.

The fonts, [Familjen Grotesk](https://github.com/Familjen-Sthlm/Familjen-Grotesk) and [Inter](https://github.com/rsms/inter), are under the SIL Open Font License.
