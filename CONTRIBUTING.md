# Contributing

Bug reports and small fixes are welcome. For anything bigger, open an issue first, so we agree on the idea before you write the code. Frondback stays small on purpose.

## Run it

You need Node 22 and a Postgres.

```bash
npm ci && npm run setup
```

```bash
npm run dev
```

It runs on `http://localhost:3000`. Without an email account, sign-in links are printed in the terminal.

## Test it

The tests create their own databases, so they need a Postgres where they may do that. Set `TEST_DATABASE_URL` if yours isn't `postgres://postgres:postgres@127.0.0.1:5432/postgres`.

```bash
npm run typecheck && npm test
```

## Where things are

| Folder | What it holds |
| --- | --- |
| `src` | The server: board, inbox, settings and the agent API |
| `src/widget` | The form that products load. No dependencies, and it has to stay small |
| `docs` | The docs. They are also pages on the website |
| `site` | The website. `npm run site` builds it into `site/dist` |
| `SETUP.md`, `CONNECT.md`, `skills` | Instructions for coding agents |

Never edit a database migration that has shipped. Add a new one in `src/schema.ts`.

By contributing, you agree that your changes are licensed under AGPL-3.0.
