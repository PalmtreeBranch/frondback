import { createHmac } from "node:crypto";
import type { Config } from "./config.ts";
import { deriveKey } from "./crypto.ts";
import type { Item, Proposal, Status } from "./store.ts";
import { InvalidInput } from "./submission.ts";

export type WebhookEvent = "item.created" | "item.status_changed" | "item.proposal_created";

const PRIVATE_HOST =
  /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|0\.0\.0\.0|\[::1\]|\[f[cd][0-9a-f:]*\]|\[fe80:[0-9a-f:]*\]|metadata\.google\.internal)$/i;

/** Validates a webhook URL entered through the web settings form (blocks plaintext HTTP and private/internal hosts). */
export function cleanWebhookInput(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new InvalidInput("Enter a full https:// webhook address.");
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new InvalidInput("Webhook addresses must start with https://.");
  }
  if (!url.hostname.includes(".") || PRIVATE_HOST.test(url.hostname)) {
    throw new InvalidInput("Webhook addresses must point to a public host.");
  }
  return url.href;
}

export const webhookSecret = (config: Config) =>
  process.env.FRONDBACK_WEBHOOK_SECRET?.trim() || deriveKey(config.secret, `webhook:${config.projectId}`);

export function signWebhook(secret: string, timestamp: number, body: string): string {
  const digest = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

export async function dispatchWebhook(
  config: Config,
  webhookUrl: string | null | undefined,
  event: WebhookEvent,
  item: Item,
  extra: { previousStatus?: Status; proposal?: Proposal } = {},
): Promise<boolean> {
  if (!webhookUrl) return false;
  const now = new Date();
  const timestamp = Math.floor(now.getTime() / 1000);
  const body = JSON.stringify({
    event,
    timestamp: now.toISOString(),
    project: { name: config.name, url: config.url },
    item: {
      number: item.number,
      kind: item.kind,
      status: item.status,
      ...(extra.previousStatus ? { previous_status: extra.previousStatus } : {}),
      title: item.title,
      body: item.body,
      labels: item.labels,
      votes: item.kind === "idea" ? item.votes : undefined,
      created_at: item.created_at,
      url: `${config.url}/inbox/${item.number}`,
      ...(item.kind === "idea" && item.confirmed && !item.hidden ? { public_url: `${config.url}/ideas/${item.number}` } : {}),
      ...(extra.proposal ? { proposal: extra.proposal } : {}),
    },
  });
  const signature = signWebhook(webhookSecret(config), timestamp, body);
  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      redirect: "error",
      headers: {
        "content-type": "application/json",
        "user-agent": "Frondback-Webhook/0.1",
        "x-frondback-event": event,
        "x-frondback-timestamp": String(timestamp),
        "x-frondback-signature": signature,
      },
      body,
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      console.error(`Webhook ${event} answered ${response.status}`);
      return false;
    }
    return true;
  } catch (error) {
    console.error(`Webhook ${event} failed:`, error instanceof Error ? error.message : error);
    return false;
  }
}
