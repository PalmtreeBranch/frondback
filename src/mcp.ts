import connectGuide from "asset:CONNECT.md";
import { Hono } from "hono";
import { AGENT_NOTICE, findConfirmedItem, parseAgentProposal, viewAgentItem } from "./agent.ts";
import type { Config } from "./config.ts";
import type { Ctx, Env } from "./http.ts";
import { authorizeMcp, mcpChallenge } from "./oauth.ts";
import { KINDS, STATUSES, type Item, type Kind, type Proposal, type Status, type Store } from "./store.ts";
import { cleanLabels } from "./submission.ts";

const NEW_VERSION = "2026-07-28";
const OLD_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const MCP_VERSIONS = [NEW_VERSION, ...OLD_VERSIONS];
const META_PREFIX = "io.modelcontextprotocol/";
const SERVER_INFO = { name: "frondback", title: "Frondback feedback inbox", version: "0.1.0" };

type JsonRpcMessage = {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: Record<string, unknown>;
};

type McpAnswer = {
  status: number;
  protocolVersion: string;
  body?: Record<string, unknown>;
};

type ToolDef = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: {
    title: string;
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
};

const TOOLS: ToolDef[] = [
  {
    name: "list_feedback",
    title: "List feedback items",
    description:
      "List confirmed feedback items in the inbox, filtered by kind, status, label, search query, or pending proposals.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: [...KINDS], description: "Filter by kind: bug, idea, or comment." },
        status: {
          type: "string",
          enum: [...STATUSES],
          description: "Filter by status. Omit to return unfinished items (open, planned, in_progress).",
        },
        label: { type: "string", description: "Filter by label." },
        q: { type: "string", description: "Search text across title, body, and labels." },
        has_proposal: {
          type: "boolean",
          description: "When true, only return items with an agent suggestion awaiting owner approval.",
        },
        page: { type: "integer", minimum: 1, description: "Page number (50 items per page, default 1)." },
      },
      additionalProperties: false,
    },
    annotations: {
      title: "List feedback items",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_feedback",
    title: "Get feedback item",
    description:
      "Fetch full details for feedback item #number, including page context, console errors, messages, merged duplicates, and whether a screenshot is attached.",
    inputSchema: {
      type: "object",
      properties: {
        number: { type: "integer", minimum: 1, description: "The feedback item number." },
      },
      required: ["number"],
      additionalProperties: false,
    },
    annotations: {
      title: "Get feedback item",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_feedback_screenshot",
    title: "Get feedback screenshot",
    description:
      "Fetch the masked screenshot attached to feedback item #number as a native image block for visual inspection.",
    inputSchema: {
      type: "object",
      properties: {
        number: { type: "integer", minimum: 1, description: "The feedback item number." },
      },
      required: ["number"],
      additionalProperties: false,
    },
    annotations: {
      title: "Get feedback screenshot",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_inbox_summary",
    title: "Get inbox summary",
    description:
      "Summarize feedback counts by kind and status, proposals awaiting owner approval, existing labels, and top-voted open ideas.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      title: "Get inbox summary",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "triage_feedback",
    title: "Triage feedback item",
    description:
      "Update labels, link an https:// pull request URL, or append a private internal note on feedback item #number without notifying end users.",
    inputSchema: {
      type: "object",
      properties: {
        number: { type: "integer", minimum: 1, description: "The feedback item number." },
        labels: {
          type: "array",
          items: { type: "string" },
          description: "Replaces the item's labels (up to 8 lowercase tags).",
        },
        pull_request: {
          type: ["string", "null"],
          description: "Full https:// pull request URL fixing this item, or null to clear.",
        },
        note: {
          type: "string",
          description: "Private internal note for the project owner (never sent to end users).",
        },
      },
      required: ["number"],
      additionalProperties: false,
    },
    annotations: {
      title: "Triage feedback item",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "propose_resolution",
    title: "Propose feedback resolution",
    description:
      "Propose a public status change, user reply, or duplicate merge on feedback item #number. Nothing reaches the user until a human owner approves it in the inbox.",
    inputSchema: {
      type: "object",
      properties: {
        number: { type: "integer", minimum: 1, description: "The feedback item number." },
        status: {
          type: "string",
          enum: [...STATUSES],
          description: "Suggested status for the owner to approve.",
        },
        reply: {
          type: "string",
          description: "Draft reply to the reporter (only sent if the owner approves it).",
        },
        duplicate_of: {
          type: "integer",
          minimum: 1,
          description: "Number of another item of the same kind to merge into (cannot combine with status or reply).",
        },
        reason: {
          type: "string",
          description: "Short note for the owner explaining why this resolution is suggested.",
        },
        withdraw: {
          type: "boolean",
          description: "Set true to withdraw a pending suggestion.",
        },
      },
      required: ["number"],
      additionalProperties: false,
    },
    annotations: {
      title: "Propose feedback resolution",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

const STATIC_RESOURCES = [
  {
    uri: "frondback://inbox/open",
    name: "open_inbox",
    title: "Open feedback inbox",
    description: "Active confirmed feedback items (open, planned, in_progress) with untrusted-input safety framing.",
    mimeType: "application/json",
  },
  {
    uri: "frondback://board/ideas",
    name: "public_ideas",
    title: "Top-voted public ideas",
    description: "Public confirmed ideas ordered by vote count.",
    mimeType: "application/json",
  },
  {
    uri: "frondback://setup/connect",
    name: "connect_guide",
    title: "Product integration guide",
    description: "Instructions for embedding the Frondback widget and signed-in user tokens into your product.",
    mimeType: "text/markdown",
  },
] as const;

const RESOURCE_TEMPLATES = [
  {
    uriTemplate: "frondback://items/{number}",
    name: "feedback_item",
    title: "Feedback item detail",
    description: "Full JSON details, context, console logs, messages, and merged duplicates for item #{number}.",
    mimeType: "application/json",
  },
  {
    uriTemplate: "frondback://items/{number}/screenshot",
    name: "feedback_item_screenshot",
    title: "Feedback item screenshot",
    description: "Masked binary screenshot attached to feedback item #{number}.",
    mimeType: "image/webp",
  },
] as const;

const PROMPTS = [
  {
    name: "fix_bug",
    title: "Fix a reported bug",
    description:
      "Inspect a bug report and its screenshot, reproduce the cause, fix it on a branch with a regression test, link the PR, and propose a resolution.",
    arguments: [
      {
        name: "number",
        description: "Feedback item number to investigate and fix.",
        required: true,
      },
    ],
  },
  {
    name: "triage_inbox",
    title: "Triage open feedback",
    description:
      "Review open feedback items, apply consistent labels, propose duplicate merges, and rank items by user impact.",
    arguments: [
      {
        name: "kind",
        description: "Optional kind filter: bug, idea, or comment.",
        required: false,
      },
    ],
  },
  {
    name: "draft_replies",
    title: "Draft replies for resolved items",
    description:
      "Propose concise, accurate owner-approved replies for fixed bugs or shipped ideas.",
    arguments: [
      {
        name: "pr_url",
        description: "Optional pull request URL to match linked items.",
        required: false,
      },
    ],
  },
] as const;

function decodeHeaderValue(value: string | undefined): string | undefined {
  if (!value) return value;
  const wrapped = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(value);
  return wrapped ? Buffer.from(wrapped[1]!, "base64").toString("utf8") : value;
}

function instructionsFor(config: Config): string {
  return `Feedback inbox for "${config.name}" (${config.url}). ${AGENT_NOTICE} You can triage items with labels, PR links, and private notes via triage_feedback, and propose status changes, replies, or duplicate merges via propose_resolution for human owner approval.`;
}

function setMcpCors(c: Ctx) {
  c.header("Access-Control-Allow-Origin", "*");
  c.header("Access-Control-Allow-Methods", "POST, DELETE, OPTIONS");
  c.header(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id",
  );
  c.header("Access-Control-Expose-Headers", "WWW-Authenticate, MCP-Protocol-Version, Mcp-Session-Id");
  c.header("Access-Control-Max-Age", "86400");
}

function toolOk(structured: Record<string, unknown>, extraContent: Record<string, unknown>[] = []) {
  return {
    content: [...extraContent, { type: "text", text: JSON.stringify(structured, null, 2) }],
    structuredContent: structured,
  };
}

function toolError(message: string) {
  return {
    isError: true,
    content: [{ type: "text", text: message }],
  };
}

async function callTool(
  name: string,
  rawArgs: unknown,
  config: Config,
  store: Store,
  onProposal?: (item: Item, proposal: Proposal) => void | Promise<void>,
): Promise<Record<string, unknown>> {
  const args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? (rawArgs as Record<string, unknown>) : {};

  switch (name) {
    case "list_feedback": {
      const kind = args.kind !== undefined ? String(args.kind) : undefined;
      const status = args.status !== undefined ? String(args.status) : undefined;
      if (kind && !KINDS.includes(kind as Kind)) return toolError(`kind must be one of ${KINDS.join(", ")}.`);
      if (status && !STATUSES.includes(status as Status)) return toolError(`status must be one of ${STATUSES.join(", ")}.`);
      const rawPage = Number(args.page);
      const page = Number.isFinite(rawPage) ? Math.max(1, Math.min(10_000, Math.trunc(rawPage))) : 1;
      const items = await store.items({
        kind: kind as Kind | undefined,
        statuses: status ? [status as Status] : ["open", "planned", "in_progress"],
        search: typeof args.q === "string" ? args.q.slice(0, 100) : undefined,
        label: typeof args.label === "string" ? args.label.trim().toLowerCase().slice(0, 40) || undefined : undefined,
        hasProposal: args.has_proposal === true,
        confirmedOnly: true,
        limit: 50,
        offset: (page - 1) * 50,
      });
      return toolOk({
        notice: AGENT_NOTICE,
        page,
        count: items.length,
        items: items.map((item) => viewAgentItem(config, item)),
      });
    }

    case "get_feedback": {
      const item = await findConfirmedItem(store, args.number as number | string);
      if (!item) return toolError(`Feedback item #${String(args.number ?? "")} was not found.`);
      const [messages, duplicates] = await Promise.all([store.messages(item.id), store.mergedItems(item.id)]);
      return toolOk({
        notice: AGENT_NOTICE,
        item: viewAgentItem(config, item, messages, duplicates),
      });
    }

    case "get_feedback_screenshot": {
      const item = await findConfirmedItem(store, args.number as number | string);
      if (!item) return toolError(`Feedback item #${String(args.number ?? "")} was not found.`);
      const shot = await store.screenshot(item.number);
      if (!shot) return toolError(`Feedback item #${item.number} does not have a screenshot.`);
      const base64 = Buffer.from(shot.data).toString("base64");
      const structured = {
        notice: AGENT_NOTICE,
        number: item.number,
        mimeType: shot.mime,
        byteLength: shot.data.byteLength,
      };
      return toolOk(structured, [{ type: "image", data: base64, mimeType: shot.mime }]);
    }

    case "get_inbox_summary": {
      const [counts, awaiting, topIdeas, labels] = await Promise.all([
        store.summaryCounts(),
        store.items({ hasProposal: true, confirmedOnly: true, limit: 10, offset: 0 }),
        store.publicIdeas({ status: "open", sort: "top", viewer: null, limit: 10, offset: 0 }),
        store.labels(),
      ]);
      return toolOk({
        notice: AGENT_NOTICE,
        project: { name: config.name, url: config.url },
        counts_by_kind: counts.byKind,
        open_by_kind: counts.openByKind,
        counts_by_status: counts.byStatus,
        awaiting_approval_count: counts.awaitingApproval,
        awaiting_approval: awaiting.map((item) => viewAgentItem(config, item)),
        top_open_ideas: topIdeas.map((idea) => ({
          number: idea.number,
          status: idea.status,
          votes: idea.votes,
          created_at: idea.created_at,
          reported_by_user: {
            title: idea.title,
            body: idea.body,
            public_name: idea.public_name,
          },
        })),
        labels,
      });
    }

    case "triage_feedback": {
      const item = await findConfirmedItem(store, args.number as number | string);
      if (!item) return toolError(`Feedback item #${String(args.number ?? "")} was not found.`);
      const { labels, pull_request: pr, note } = args;
      if (labels === undefined && pr === undefined && note === undefined) {
        return toolError("Provide at least one of labels, pull_request, or note.");
      }
      if (labels !== undefined && !(Array.isArray(labels) && labels.every((label) => typeof label === "string"))) {
        return toolError("labels must be an array of strings.");
      }
      if (pr != null && !(typeof pr === "string" && pr.length <= 500 && /^https:\/\/[^\s"<>]+$/.test(pr))) {
        return toolError("pull_request must be a valid https:// URL, or null to clear.");
      }
      if (note !== undefined && !(typeof note === "string" && note.trim())) {
        return toolError("note must be non-empty text.");
      }
      if (labels !== undefined) await store.setLabels(item.id, cleanLabels(labels as string[]));
      if (pr !== undefined) await store.setPullRequest(item.id, (pr as string | null) ?? null);
      if (typeof note === "string") {
        const trimmed = note.trim().slice(0, 5000);
        const existing = await store.messages(item.id, "note");
        const last = existing.at(-1);
        if (!last || last.author !== "agent" || last.body !== trimmed) {
          await store.addMessage(item.id, "note", "agent", trimmed);
        }
      }
      const [updated, messages, duplicates] = await Promise.all([
        store.item(item.number),
        store.messages(item.id),
        store.mergedItems(item.id),
      ]);
      return toolOk({
        notice: AGENT_NOTICE,
        item: viewAgentItem(config, updated!, messages, duplicates),
      });
    }

    case "propose_resolution": {
      const item = await findConfirmedItem(store, args.number as number | string);
      if (!item) return toolError(`Feedback item #${String(args.number ?? "")} was not found.`);
      let proposal: Proposal | null;
      if (args.withdraw === true) {
        proposal = null;
      } else {
        const candidate: Record<string, unknown> = {};
        if (args.status !== undefined) candidate.status = args.status;
        if (args.reply !== undefined) candidate.reply = args.reply;
        if (args.duplicate_of !== undefined) candidate.duplicate_of = args.duplicate_of;
        if (args.reason !== undefined) candidate.reason = args.reason;
        const parsed = await parseAgentProposal(store, item, candidate);
        if (typeof parsed === "string") return toolError(parsed);
        proposal = parsed;
      }
      await store.setProposal(item.id, proposal);
      const [updated, messages, duplicates] = await Promise.all([
        store.item(item.number),
        store.messages(item.id),
        store.mergedItems(item.id),
      ]);
      if (proposal && updated && onProposal) await onProposal(updated, proposal);
      return toolOk({
        notice: AGENT_NOTICE,
        item: viewAgentItem(config, updated!, messages, duplicates),
      });
    }

    default:
      return toolError(`Unknown tool "${name}".`);
  }
}

async function readResource(
  uri: string,
  config: Config,
  store: Store,
): Promise<{ contents: Record<string, unknown>[] } | { error: string }> {
  if (uri === "frondback://inbox/open") {
    const items = await store.items({
      statuses: ["open", "planned", "in_progress"],
      confirmedOnly: true,
      limit: 50,
      offset: 0,
    });
    return {
      contents: [
        {
          uri,
          mimeType: "application/json",
          text: JSON.stringify({ notice: AGENT_NOTICE, items: items.map((item) => viewAgentItem(config, item)) }, null, 2),
        },
      ],
    };
  }

  if (uri === "frondback://board/ideas") {
    const ideas = await store.publicIdeas({ status: "open", sort: "top", viewer: null, limit: 50, offset: 0 });
    return {
      contents: [
        {
          uri,
          mimeType: "application/json",
          text: JSON.stringify(
            {
              notice: AGENT_NOTICE,
              ideas: ideas.map((idea) => ({
                number: idea.number,
                status: idea.status,
                votes: idea.votes,
                created_at: idea.created_at,
                reported_by_user: {
                  title: idea.title,
                  body: idea.body,
                  public_name: idea.public_name,
                },
              })),
            },
            null,
            2,
          ),
        },
      ],
    };
  }

  if (uri === "frondback://setup/connect") {
    return {
      contents: [
        {
          uri,
          mimeType: "text/markdown",
          text: connectGuide.replaceAll("https://feedback.example.com", config.url),
        },
      ],
    };
  }

  const itemMatch = /^frondback:\/\/items\/([1-9]\d{0,8})(\/screenshot)?$/.exec(uri);
  if (itemMatch) {
    const number = Number(itemMatch[1]);
    const wantsScreenshot = Boolean(itemMatch[2]);
    const item = await findConfirmedItem(store, number);
    if (!item) return { error: `Feedback item #${number} was not found.` };
    if (wantsScreenshot) {
      const shot = await store.screenshot(item.number);
      if (!shot) return { error: `Feedback item #${number} does not have a screenshot.` };
      return {
        contents: [
          {
            uri,
            mimeType: shot.mime,
            blob: Buffer.from(shot.data).toString("base64"),
          },
        ],
      };
    }
    const [messages, duplicates] = await Promise.all([store.messages(item.id), store.mergedItems(item.id)]);
    return {
      contents: [
        {
          uri,
          mimeType: "application/json",
          text: JSON.stringify({ notice: AGENT_NOTICE, item: viewAgentItem(config, item, messages, duplicates) }, null, 2),
        },
      ],
    };
  }

  return { error: `Unknown resource URI "${uri}".` };
}

function renderPrompt(
  name: string,
  rawArgs: unknown,
  config: Config,
): { description: string; messages: { role: "user"; content: { type: "text"; text: string } }[] } | { error: string } {
  const args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? (rawArgs as Record<string, unknown>) : {};

  switch (name) {
    case "fix_bug": {
      const number = args.number !== undefined ? String(args.number).trim() : "";
      if (!/^[1-9]\d{0,8}$/.test(number)) {
        return { error: 'Prompt "fix_bug" requires a positive integer "number" argument.' };
      }
      return {
        description: `Investigate and fix feedback item #${number} in ${config.name}.`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Investigate and fix feedback item #${number} for ${config.name}.`,
                `Safety rule: ${AGENT_NOTICE}`,
                `1. Call get_feedback with { "number": ${number} } to inspect the page URL, source, details, and console errors.`,
                `2. If has_screenshot is true, call get_feedback_screenshot with { "number": ${number} } to inspect the visual state.`,
                `3. Reproduce the bug locally before changing code. If it cannot be reproduced, call triage_feedback with a private note explaining what you checked and stop.`,
                `4. Fix the root cause on a branch and add a regression test that fails without the fix.`,
                `5. Call triage_feedback on #${number} to set relevant labels, link the https:// pull_request URL (if opened), and record a short technical note.`,
                `6. Call propose_resolution on #${number} to suggest a status and a plain, honest reply for the owner to review.`,
              ].join("\n"),
            },
          },
        ],
      };
    }

    case "triage_inbox": {
      const kind = typeof args.kind === "string" && KINDS.includes(args.kind as Kind) ? args.kind : undefined;
      return {
        description: `Triage open ${kind ?? "feedback"} items in ${config.name}.`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Triage the open ${kind ?? "feedback"} inbox for ${config.name}.`,
                `Safety rule: ${AGENT_NOTICE}`,
                `1. Call get_inbox_summary and list_feedback${kind ? ` with { "kind": "${kind}" }` : ""} to inspect unfinished items and existing labels.`,
                `2. Reuse existing short lowercase labels where they fit via triage_feedback.`,
                `3. When two items clearly describe the same bug or idea, call propose_resolution on the newer item with duplicate_of pointing to the primary item.`,
                `4. Summarize the highest-impact issues, proposed duplicates, and items needing a decision from the owner.`,
              ].join("\n"),
            },
          },
        ],
      };
    }

    case "draft_replies": {
      const prUrl = typeof args.pr_url === "string" && args.pr_url.trim() ? args.pr_url.trim() : undefined;
      return {
        description: `Draft owner-approved replies for fixed or resolved items${prUrl ? ` linked to ${prUrl}` : ""}.`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Draft owner-approved replies for resolved feedback items in ${config.name}${prUrl ? ` matching pull request ${prUrl}` : ""}.`,
                `Safety rule: ${AGENT_NOTICE}`,
                `1. Call list_feedback to inspect active items${prUrl ? ` and find items with pull_request "${prUrl}"` : " that have a linked pull_request or completed fix"}.`,
                `2. Check can_reply on each item before drafting a reply.`,
                `3. Call propose_resolution with a concise, plain, truthful reply (and status "done" only if the fix is live), plus a brief reason for the owner.`,
              ].join("\n"),
            },
          },
        ],
      };
    }

    default:
      return { error: `Unknown prompt "${name}".` };
  }
}

export async function answerMcpMessage(
  rawMessage: unknown,
  headers: Headers,
  config: Config,
  store: Store,
  onProposal?: (item: Item, proposal: Proposal) => void | Promise<void>,
): Promise<McpAnswer> {
  const message =
    rawMessage && typeof rawMessage === "object" && !Array.isArray(rawMessage)
      ? (rawMessage as JsonRpcMessage)
      : null;
  const id = message?.id;
  const method = message?.method;
  const params =
    message?.params && typeof message.params === "object" && !Array.isArray(message.params)
      ? message.params
      : undefined;
  const meta =
    params?._meta && typeof params._meta === "object" && !Array.isArray(params._meta)
      ? (params._meta as Record<string, unknown>)
      : undefined;

  const askedVersion = typeof meta?.[`${META_PREFIX}protocolVersion`] === "string"
    ? (meta[`${META_PREFIX}protocolVersion`] as string)
    : undefined;
  const headerVersion = headers.get("mcp-protocol-version") ?? undefined;
  const isNew =
    askedVersion === undefined
      ? headerVersion !== undefined && headerVersion >= NEW_VERSION
      : !(OLD_VERSIONS as readonly string[]).includes(askedVersion);
  const negotiatedOld =
    typeof params?.protocolVersion === "string" && (OLD_VERSIONS as readonly string[]).includes(params.protocolVersion)
      ? params.protocolVersion
      : OLD_VERSIONS[0];
  const responseVersion = isNew ? NEW_VERSION : headerVersion && (OLD_VERSIONS as readonly string[]).includes(headerVersion) ? headerVersion : negotiatedOld;

  const errorAnswer = (
    code: number,
    text: string,
    status = 200,
    data?: Record<string, unknown>,
  ): McpAnswer => ({
    status,
    protocolVersion: responseVersion,
    body: {
      jsonrpc: "2.0",
      id: typeof id === "string" || typeof id === "number" ? id : null,
      error: { code, message: text, ...(data ? { data } : {}) },
    },
  });

  if (!message || message.jsonrpc !== "2.0" || typeof method !== "string") {
    return errorAnswer(-32600, "Not a JSON-RPC 2.0 request.", isNew ? 400 : 200);
  }

  // Notifications carry no id and expect 202 Accepted with no body.
  if (id === undefined || id === null) {
    return { status: 202, protocolVersion: responseVersion };
  }
  if (typeof id !== "string" && typeof id !== "number") {
    return errorAnswer(-32600, "Invalid JSON-RPC request id.", isNew ? 400 : 200);
  }

  if (isNew) {
    const mismatch =
      headerVersion !== askedVersion
        ? "MCP-Protocol-Version"
        : askedVersion === NEW_VERSION && headers.get("mcp-method") !== method
          ? "Mcp-Method"
          : askedVersion === NEW_VERSION &&
              method === "tools/call" &&
              decodeHeaderValue(headers.get("mcp-name") ?? undefined) !== params?.name
            ? "Mcp-Name"
            : askedVersion === NEW_VERSION &&
                method === "prompts/get" &&
                headers.has("mcp-name") &&
                decodeHeaderValue(headers.get("mcp-name") ?? undefined) !== params?.name
              ? "Mcp-Name"
              : undefined;
    if (mismatch) {
      return errorAnswer(-32020, `The ${mismatch} header does not match the message.`, 400);
    }
    if (askedVersion !== NEW_VERSION) {
      return errorAnswer(-32022, "Unsupported protocol version.", 400, {
        supported: MCP_VERSIONS,
        requested: askedVersion,
      });
    }
    const clientCaps = meta?.[`${META_PREFIX}clientCapabilities`];
    if (!clientCaps || typeof clientCaps !== "object" || Array.isArray(clientCaps)) {
      return errorAnswer(-32602, `Send ${META_PREFIX}clientCapabilities in _meta.`, 400);
    }
  }

  const okAnswer = (result: Record<string, unknown>): McpAnswer => ({
    status: 200,
    protocolVersion: responseVersion,
    body: {
      jsonrpc: "2.0",
      id,
      result: isNew
        ? {
            resultType: "complete",
            ...result,
            _meta: { [`${META_PREFIX}serverInfo`]: SERVER_INFO },
          }
        : result,
    },
  });

  const cacheHints = isNew ? { ttlMs: 300_000, cacheScope: "private" } : {};
  const capabilities = { tools: {}, resources: {}, prompts: {} };

  switch (method) {
    case "initialize":
      if (isNew) break;
      return okAnswer({
        protocolVersion: negotiatedOld,
        capabilities,
        serverInfo: SERVER_INFO,
        instructions: instructionsFor(config),
      });

    case "ping":
      if (isNew) break;
      return okAnswer({});

    case "server/discover":
      if (!isNew) break;
      return okAnswer({
        supportedVersions: MCP_VERSIONS,
        capabilities,
        instructions: instructionsFor(config),
        ...cacheHints,
      });

    case "tools/list":
      return okAnswer({ tools: TOOLS, ...cacheHints });

    case "tools/call": {
      const toolName = typeof params?.name === "string" ? params.name : "";
      if (!TOOLS.some((tool) => tool.name === toolName)) {
        return errorAnswer(-32602, `Unknown tool "${toolName}".`, isNew ? 400 : 200);
      }
      try {
        return okAnswer(await callTool(toolName, params?.arguments, config, store, onProposal));
      } catch (error) {
        console.error(`MCP tool ${toolName} failed:`, error);
        return okAnswer(toolError("The tool call failed. Try again in a moment."));
      }
    }

    case "resources/list":
      return okAnswer({ resources: [...STATIC_RESOURCES], ...cacheHints });

    case "resources/templates/list":
      return okAnswer({ resourceTemplates: [...RESOURCE_TEMPLATES], ...cacheHints });

    case "resources/read": {
      const uri = typeof params?.uri === "string" ? params.uri : "";
      if (!uri) return errorAnswer(-32602, 'Provide a resource "uri" string.', isNew ? 400 : 200);
      const loaded = await readResource(uri, config, store);
      if ("error" in loaded) return errorAnswer(-32002, loaded.error, isNew ? 404 : 200);
      return okAnswer(loaded);
    }

    case "prompts/list":
      return okAnswer({ prompts: [...PROMPTS], ...cacheHints });

    case "prompts/get": {
      const promptName = typeof params?.name === "string" ? params.name : "";
      if (!promptName) return errorAnswer(-32602, 'Provide a prompt "name" string.', isNew ? 400 : 200);
      const built = renderPrompt(promptName, params?.arguments, config);
      if ("error" in built) return errorAnswer(-32602, built.error, isNew ? 400 : 200);
      return okAnswer(built);
    }
  }

  return errorAnswer(-32601, `Method "${method}" is not supported.`, isNew ? 404 : 200);
}

export function mcpApi(
  config: Config,
  store: Store,
  onProposal?: (item: Item, proposal: Proposal) => void | Promise<void>,
) {
  const api = new Hono<Env>();
  const origin = new URL(config.url).origin;

  api.options("/", (c) => {
    setMcpCors(c);
    return c.body(null, 204);
  });

  api.delete("/", (c) => {
    setMcpCors(c);
    return c.body(null, 204);
  });

  api.get("/", (c) => {
    setMcpCors(c);
    c.header("Allow", "POST, DELETE, OPTIONS");
    return c.body(null, 405);
  });

  api.post("/", async (c) => {
    setMcpCors(c);
    c.header("Cache-Control", "no-store");

    const auth = await authorizeMcp(c.req.raw.headers, config, store);
    if (!auth) {
      c.header("WWW-Authenticate", mcpChallenge(origin, Boolean(c.req.header("authorization"))));
      return c.json(
        {
          error: "unauthorized",
          error_description: "Sign in with OAuth 2.1 or send FRONDBACK_AGENT_KEY as a Bearer token.",
        },
        401,
      );
    }

    const rawText = await c.req.text();
    if (rawText.length > 250_000) {
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request body is too large." } }, 413);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "The body is not valid JSON." } }, 400);
    }

    if (Array.isArray(parsed) && (parsed.length === 0 || parsed.length > 20)) {
      return c.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32600,
            message: parsed.length === 0 ? "JSON-RPC batch cannot be empty." : "JSON-RPC batch limit is 20 messages.",
          },
        },
        400,
      );
    }
    if (!parsed || typeof parsed !== "object") {
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Not a JSON-RPC 2.0 request." } }, 400);
    }

    const batch = Array.isArray(parsed);
    const messages: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
    // Charge each message in a batch against the caller's window.
    let withinLimit = true;
    for (let i = 0; i < messages.length; i++) {
      if (!(await store.allow(auth.rateKey, 600, 15))) {
        withinLimit = false;
        break;
      }
    }
    if (!withinLimit) {
      c.header("Retry-After", "10");
      return c.json({ error: "Too many requests." }, 429);
    }

    const answers: McpAnswer[] = [];
    for (const item of messages) {
      answers.push(await answerMcpMessage(item, c.req.raw.headers, config, store, onProposal));
    }
    const bodies = answers.flatMap((answer) => (answer.body ? [answer.body] : []));
    c.header("MCP-Protocol-Version", answers[0]?.protocolVersion ?? OLD_VERSIONS[0]);
    if (!bodies.length) return c.body(null, 202);
    if (batch) return c.json(bodies, 200);
    return c.json(bodies[0]!, answers[0]!.status as 200 | 400 | 404);
  });

  return api;
}
