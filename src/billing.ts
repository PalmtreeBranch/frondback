import { createHmac, randomUUID } from "node:crypto";
import type { BillingConfig } from "./config.ts";
import { safeEqual } from "./crypto.ts";
import type { Project, Projects } from "./projects.ts";

const STRIPE_API_BASE = "https://api.stripe.com";
const WEBHOOK_TOLERANCE_SECONDS = 300;

export class StripeWebhookError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "StripeWebhookError";
  }
}

export type StripeEvent = {
  id: string;
  type: string;
  data: {
    object: Record<string, unknown>;
  };
};

type FormParams = {
  [key: string]: FormParams | FormParams[] | string[] | string | number | boolean | undefined;
};

function encodeStripeForm(params: FormParams): string {
  const form = new URLSearchParams();
  const add = (prefix: string, value: unknown) => {
    if (value === undefined) return;
    if (value && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        add(prefix ? `${prefix}[${key}]` : key, item);
      }
    } else {
      form.append(prefix, String(value));
    }
  };
  add("", params);
  return form.toString();
}

const redactKey = (text: string) =>
  text.replace(/\b(?:sk|rk|whsec)_(?:live|test)_[A-Za-z0-9*]+/g, "[redacted]").slice(0, 300);

async function stripePost(billing: BillingConfig, path: string, params: FormParams): Promise<Record<string, unknown>> {
  const response = await fetch(`${STRIPE_API_BASE}${path}`, {
    method: "POST",
    redirect: "error",
    headers: {
      authorization: `Bearer ${billing.secretKey}`,
      "content-type": "application/x-www-form-urlencoded",
      "idempotency-key": randomUUID(),
      "user-agent": "Frondback/0.1",
    },
    body: encodeStripeForm(params),
    signal: AbortSignal.timeout(20_000),
  });
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !body) {
    const errObj = body?.error as { message?: unknown } | undefined;
    const detail = typeof errObj?.message === "string" ? redactKey(errObj.message) : `HTTP ${response.status}`;
    throw new Error(`Stripe ${path} failed: ${detail}`);
  }
  return body;
}

export function signStripeWebhook(secret: string, timestamp: number, payload: string): string {
  const digest = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

/**
 * Verifies Stripe-Signature (`t=...,v1=...`) using constant-time HMAC-SHA256
 * and enforces a strict 5-minute replay window.
 */
export function verifyStripeSignature(
  payload: string,
  signatureHeader: string | undefined,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): StripeEvent {
  if (!signatureHeader || !secret) {
    throw new StripeWebhookError("Missing Stripe-Signature header.");
  }
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of signatureHeader.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key === "t" && /^\d{1,12}$/.test(val)) {
      timestamp = Number(val);
    } else if (key === "v1" && /^[0-9a-f]{64}$/i.test(val)) {
      signatures.push(val.toLowerCase());
    }
  }
  if (timestamp === null || !signatures.length) {
    throw new StripeWebhookError("Malformed Stripe-Signature header.");
  }
  if (Math.abs(nowSeconds - timestamp) > WEBHOOK_TOLERANCE_SECONDS) {
    throw new StripeWebhookError("Stripe webhook timestamp is outside the 5-minute replay window.");
  }

  const expected = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
  let matched = false;
  for (const sig of signatures) {
    if (safeEqual(sig, expected)) matched = true;
  }
  if (!matched) {
    throw new StripeWebhookError("Invalid Stripe webhook signature.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    throw new StripeWebhookError("Webhook payload is not valid JSON.");
  }
  const event = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  const data = event?.data && typeof event.data === "object" ? (event.data as Record<string, unknown>) : null;
  const obj = data?.object && typeof data.object === "object" ? (data.object as Record<string, unknown>) : null;
  if (!event || typeof event.type !== "string" || !obj) {
    throw new StripeWebhookError("Malformed Stripe event payload.");
  }
  return {
    id: typeof event.id === "string" ? event.id : "",
    type: event.type,
    data: { object: obj },
  };
}

export async function createCheckoutSession(
  billing: BillingConfig,
  input: {
    project: Pick<Project, "id" | "stripe_customer_id">;
    plan: "pro" | "team";
    ownerEmail: string;
    returnOrigin: string;
  },
): Promise<string> {
  const priceId = input.plan === "team" ? billing.teamPriceId : billing.proPriceId;
  if (!priceId) {
    throw new Error(`No Stripe price configured for plan "${input.plan}".`);
  }
  const hasCustomer = Boolean(input.project.stripe_customer_id);
  const session = await stripePost(billing, "/v1/checkout/sessions", {
    mode: "subscription",
    line_items: [{ price: priceId, quantity: 1 }],
    client_reference_id: input.project.id,
    ...(hasCustomer ? { customer: input.project.stripe_customer_id! } : { customer_email: input.ownerEmail }),
    ...(billing.managedTax
      ? {
          automatic_tax: { enabled: true },
          ...(hasCustomer ? { customer_update: { address: "auto" } } : {}),
        }
      : {}),
    allow_promotion_codes: true,
    metadata: { project_id: input.project.id, plan: input.plan },
    subscription_data: { metadata: { project_id: input.project.id, plan: input.plan } },
    success_url: `${input.returnOrigin}/settings?notice=billing`,
    cancel_url: `${input.returnOrigin}/settings`,
  });
  if (typeof session.url !== "string" || !session.url.startsWith("https://")) {
    throw new Error("Stripe Checkout did not return a valid https:// redirect URL.");
  }
  return session.url;
}

export async function createBillingPortalSession(
  billing: BillingConfig,
  input: { customerId: string; returnOrigin: string },
): Promise<string> {
  const session = await stripePost(billing, "/v1/billing_portal/sessions", {
    customer: input.customerId,
    return_url: `${input.returnOrigin}/settings`,
  });
  if (typeof session.url !== "string" || !session.url.startsWith("https://")) {
    throw new Error("Stripe Billing Portal did not return a valid https:// redirect URL.");
  }
  return session.url;
}

function idOf(value: unknown): string | null {
  if (typeof value === "string" && value) return value;
  if (value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string") {
    return (value as { id: string }).id;
  }
  return null;
}

function planFromSubscription(billing: BillingConfig, obj: Record<string, unknown>): "pro" | "team" {
  const items = obj.items as { data?: Array<{ price?: { id?: string }; plan?: { id?: string } }> } | undefined;
  for (const item of items?.data ?? []) {
    const priceId = item.price?.id ?? item.plan?.id;
    if (billing.teamPriceId && priceId === billing.teamPriceId) return "team";
    if (priceId === billing.proPriceId) return "pro";
  }
  const meta = obj.metadata as { plan?: string } | undefined;
  return meta?.plan === "team" && billing.teamPriceId ? "team" : "pro";
}

async function resolveWebhookProject(
  projects: Projects,
  obj: Record<string, unknown>,
  opts: { subscriptionId?: string | null; customerId?: string | null },
): Promise<Project | null> {
  const meta = obj.metadata as { project_id?: unknown } | undefined;
  const refId =
    typeof obj.client_reference_id === "string"
      ? obj.client_reference_id
      : typeof meta?.project_id === "string"
        ? meta.project_id
        : null;
  if (refId) {
    const byId = await projects.byId(refId);
    if (byId) return byId;
  }
  if (opts.subscriptionId) {
    const bySub = await projects.byStripeSubscription(opts.subscriptionId);
    if (bySub) return bySub;
  }
  if (opts.customerId) {
    const byCust = await projects.byStripeCustomer(opts.customerId);
    if (byCust) return byCust;
  }
  return null;
}

/** Synchronizes Stripe Checkout, Subscription, and Invoice webhook events to frondback.projects. */
export async function handleStripeWebhookEvent(
  projects: Projects,
  billing: BillingConfig,
  event: StripeEvent,
): Promise<boolean> {
  const obj = event.data.object;

  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      if (obj.mode && obj.mode !== "subscription") return false;
      if (obj.payment_status === "unpaid") return false;
      const customerId = idOf(obj.customer);
      const subscriptionId = idOf(obj.subscription);
      const project = await resolveWebhookProject(projects, obj, { subscriptionId, customerId });
      if (!project) return false;
      const meta = obj.metadata as { plan?: string } | undefined;
      const plan = meta?.plan === "team" && billing.teamPriceId ? "team" : "pro";
      await projects.updateBilling(project.id, {
        plan,
        billingStatus: "active",
        ...(customerId ? { stripeCustomerId: customerId } : {}),
        ...(subscriptionId ? { stripeSubscriptionId: subscriptionId } : {}),
      });
      return true;
    }

    case "customer.subscription.created":
    case "customer.subscription.updated": {
      const subscriptionId = typeof obj.id === "string" ? obj.id : null;
      const customerId = idOf(obj.customer);
      const project = await resolveWebhookProject(projects, obj, { subscriptionId, customerId });
      if (!project) return false;
      const status = typeof obj.status === "string" ? obj.status : "active";
      const active = status === "active" || status === "trialing" || status === "past_due";
      const inactive = status === "canceled" || status === "unpaid" || status === "incomplete_expired";
      if (inactive && project.stripe_subscription_id && subscriptionId && project.stripe_subscription_id !== subscriptionId) {
        return false;
      }
      const nextPlan = active ? planFromSubscription(billing, obj) : inactive ? "free" : undefined;
      await projects.updateBilling(project.id, {
        ...(nextPlan ? { plan: nextPlan } : {}),
        billingStatus: status,
        ...(customerId ? { stripeCustomerId: customerId } : {}),
        ...(subscriptionId ? { stripeSubscriptionId: inactive ? null : subscriptionId } : {}),
      });
      return true;
    }

    case "customer.subscription.deleted": {
      const subscriptionId = typeof obj.id === "string" ? obj.id : null;
      const customerId = idOf(obj.customer);
      const project = await resolveWebhookProject(projects, obj, { subscriptionId, customerId });
      if (!project) return false;
      if (project.stripe_subscription_id && subscriptionId && project.stripe_subscription_id !== subscriptionId) {
        return false;
      }
      await projects.updateBilling(project.id, {
        plan: "free",
        billingStatus: "canceled",
        ...(customerId ? { stripeCustomerId: customerId } : {}),
        stripeSubscriptionId: null,
      });
      return true;
    }

    case "invoice.payment_failed": {
      const customerId = idOf(obj.customer);
      const subscriptionId = idOf(obj.subscription);
      const project = await resolveWebhookProject(projects, obj, { subscriptionId, customerId });
      if (!project) return false;
      await projects.updateBilling(project.id, { billingStatus: "past_due" });
      return true;
    }

    case "invoice.paid": {
      const customerId = idOf(obj.customer);
      const subscriptionId = idOf(obj.subscription);
      const project = await resolveWebhookProject(projects, obj, { subscriptionId, customerId });
      if (!project || project.billing_status !== "past_due") return false;
      await projects.updateBilling(project.id, { billingStatus: "active" });
      return true;
    }

    default:
      return false;
  }
}
