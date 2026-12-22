# Frondback

Feedback for your product that your coding agent can fix. Open source, set up with one prompt, hosted by you.

People report bugs and share ideas from inside your product: a small button, a form in your settings, a question after a key moment, or a prompt when something breaks. Bugs go to a private inbox with the page, the browser, the console errors and a screenshot, so your agent has what it needs to fix them. Ideas go on a public board where others can vote.

![The public board, with ideas and votes](docs/board.png)

## Set it up

Paste this into your coding agent, in your product's project:

```
Set up Frondback for this product. Read https://raw.githubusercontent.com/PalmtreeBranch/frondback/main/SETUP.md and follow it.
```

It looks at your project, asks you five questions, and stops when something needs you, such as a DNS record. You can also [follow the same steps yourself](SETUP.md).

You need a Postgres database (version 15 or newer), somewhere to run it (Vercel or Docker) and a way to send email (Resend or SMTP).

## What you get

- **A widget that fits your product.** About 25 kB before compression, isolated from your styles, and it works with a strict Content-Security-Policy.
- **A private inbox.** Status, labels, replies by email, private notes, merging and search.
- **A public board.** Ideas and votes, on your own subdomain, in light and dark.
- **An agent that can help.** Ask it to "fix feedback item 12" or "sort the inbox". It opens the pull request and suggests an answer. You approve what users see.

![The widget with a bug report and its screenshot](docs/widget.png)

## Put it where it fits

Nothing shows until you place it. One script makes all of these possible, and one good place is often enough.

```html
<script src="https://feedback.example.com/widget.js" defer></script>
```

| Where | How |
| --- | --- |
| Your own button | `<button data-frondback-open="bug">Report a problem</button>` |
| Inside a page | `<frondback-form kind="idea" source="Settings"></frondback-form>` |
| After a moment | `Frondback.ask({ id: "first-export", title: "How was your first export?" })` |
| When something breaks | `Frondback.ask({ id: "export-failed", error })`, or `data-ask-on-error` on the script for errors nobody caught |
| A floating button | `data-launcher="button"` on the script, or `"icon"` for a smaller one |

Questions never block the page. A person sees each one once, and at most one a day. The settings page on your install has a live example of each, and [CONNECT.md](CONNECT.md) has every option.

## What stays private

- Bug reports, comments, screenshots, console errors and email addresses never appear on the board.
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

The colours, type and corners are variables at the top of `src/assets/styles.css`. The widget takes its accent colour and font from your site's CSS: `--frondback-accent`, `--frondback-on-accent` and `--frondback-font`.

One install serves one product. Run another for the next one, or set `FRONDBACK_HOSTED=1` to let many products share an install, each on its own address. See [the end of SETUP.md](SETUP.md#hosting-it-for-others).

## License

[AGPL-3.0](LICENSE). Use it for any product, commercial ones included. Your own product's code isn't affected by adding the button. If you change Frondback and let others use your version, share your changes: set `FRONDBACK_SOURCE_URL` to where they are.

The fonts, [Geist](https://github.com/vercel/geist-font) and [Inter](https://github.com/rsms/inter), are under the SIL Open Font License.
