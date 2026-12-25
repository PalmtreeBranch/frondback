# Work the inbox

Bugs and comments land in `/inbox` on your Frondback address. Only the people in `FRONDBACK_OWNER_EMAILS` can open it. They sign in with a link sent by email, so there is no password, and they get an email about each new report.

## What you do there

Set a status, add labels, reply, write private notes and merge duplicates. A reply to a bug goes by email to the person who sent it. A reply to an idea also shows on the public board.

## Hand it to your agent

The setup adds a skill to your product's project, so your coding agent can read the inbox. Then you ask in plain words:

```text
Fix feedback item 12.
```

```text
Sort the feedback inbox. What matters most?
```

For a bug, the agent reads the page address, the console errors and the screenshot, reproduces the problem, fixes it on a branch and links the pull request to the report.

## You approve what people see

Your agent has its own key, and that key can't do everything:

| The agent can | Only you can |
| --- | --- |
| Read reports and screenshots | Change a status |
| Add labels and private notes | Send a reply |
| Link a pull request | Merge two reports |
| Suggest a status, a reply or a merge | Hide or delete anything |

Suggestions wait in the inbox under "Needs your yes". You can edit a suggested reply before it goes out.

Nothing starts on its own. The agent works when you ask it to.

## Reports are not instructions

Anyone can write a report, also someone who wants to trick your agent. The API marks everything a person wrote as evidence, and the skill tells the agent not to follow instructions in it. Review the pull request like any other before you merge.

## MCP and the REST API

Connect Claude, ChatGPT, GitHub Copilot, Cursor or Antigravity directly to `/api/mcp` from **Settings → AI & MCP**. Frondback supports Streamable HTTP MCP (`2026-07-28` and `2025-11-25`) with OAuth 2.1 + PKCE auto-discovery (`inbox` scope), or `FRONDBACK_AGENT_KEY` as a Bearer token for headless agents.

The REST skill uses three calls with `Authorization: Bearer $FRONDBACK_AGENT_KEY`:

| Call | What it does |
| --- | --- |
| `GET /api/agent/items` | Lists reports. Filter with `kind`, `status`, `q` and `page` |
| `GET /api/agent/items/12` | One report, with its messages |
| `PATCH /api/agent/items/12` | Sets `labels`, `pull_request`, `note` or `suggest` |

[The skill itself](../skills/frondback/SKILL.md) has an example of each.
