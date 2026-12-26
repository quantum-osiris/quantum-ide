import { transact } from "@/lib/neon/database"
import { identityBackend, neonRouteFailure } from "@/lib/neon/identity"
import { callbackActor } from "@/lib/neon/services"
import { NextResponse, type NextRequest } from "next/server"
import { normalizePlanTier, quotasForPlan, verifyStripeWebhookSignature } from "@/lib/osiris/billing"
import { UUID_RE } from "@/lib/osiris/cli-contracts"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_WEBHOOK_BODY_BYTES = 131_072
const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

export async function POST(request: NextRequest) {
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim()
  if (!webhookSecret) {
    return jsonNoStore(
      { error: "STRIPE_WEBHOOK_SECRET is not configured on this deployment.", error_code: "BACKEND_REQUIRED" },
      503,
    )
  }

  const rawBody = await request.text().catch(() => "")
  if (Buffer.byteLength(rawBody, "utf8") > MAX_WEBHOOK_BODY_BYTES) {
    return jsonNoStore({ error: "Webhook payload exceeds limit" }, 413)
  }

  const sigCheck = verifyStripeWebhookSignature(rawBody, request.headers.get("stripe-signature"), webhookSecret)
  if (!sigCheck.ok) {
    return jsonNoStore({ error: sigCheck.reason }, 400)
  }

  let event: {
    created?: number
    id?: string
    type?: string
    data?: { object?: Record<string, unknown> }
  }
  try {
    event = JSON.parse(rawBody) as typeof event
  } catch {
    return jsonNoStore({ error: "Invalid webhook JSON" }, 400)
  }

  const obj = event.data?.object ?? {}
  const metadata = (obj.metadata && typeof obj.metadata === "object" ? obj.metadata : {}) as Record<string, unknown>

  const orgId = typeof metadata.org_id === "string" ? metadata.org_id : ""
  if (!UUID_RE.test(orgId)) {
    return jsonNoStore({ received: true, ignored: "No valid org_id metadata" }, 200)
  }

  let billingStatus = "active"
  const rawPlan = typeof metadata.plan_tier === "string" ? metadata.plan_tier : "research"

  if (event.type === "customer.subscription.deleted") {
    billingStatus = "canceled"
  } else if (event.type === "invoice.payment_failed") {
    billingStatus = "past_due"
  } else if (event.type === "customer.subscription.updated" && typeof obj.status === "string") {
    billingStatus = ["active", "trialing", "past_due", "canceled", "incomplete"].includes(obj.status)
      ? obj.status
      : "active"
  }

  const resolved = quotasForPlan(normalizePlanTier(rawPlan), billingStatus)
  const patchPayload: Record<string, unknown> = {
    plan_tier: resolved.planTier,
    monthly_shot_quota: resolved.monthlyShotQuota,
    monthly_token_quota: resolved.monthlyTokenQuota,
    billing_status: billingStatus,
    updated_at: new Date().toISOString(),
  }
  if (typeof obj.customer === "string") patchPayload.stripe_customer_id = obj.customer
  if (typeof obj.subscription === "string") patchPayload.stripe_subscription_id = obj.subscription
  if (event.type?.startsWith("customer.subscription.") && typeof obj.id === "string") {
    patchPayload.stripe_subscription_id = obj.id
  }

  if (identityBackend() === "neon") {
    if (
      ![
        "checkout.session.completed",
        "customer.subscription.created",
        "customer.subscription.updated",
        "customer.subscription.deleted",
        "invoice.payment_failed",
      ].includes(event.type ?? "")
    )
      return jsonNoStore({ received: true, ignored: true })
    if (
      !event.id ||
      !Number.isSafeInteger(event.created) ||
      typeof obj.customer !== "string" ||
      !obj.customer.startsWith("cus_")
    ) {
      return jsonNoStore({ error: "Invalid billing event" }, 400)
    }
    try {
      const applied = await transact(
        callbackActor,
        async (tx) =>
          (
            await tx.query("select qal.apply_billing_event($1,$2,$3,$4) applied", [
              orgId,
              event.id,
              event.created,
              patchPayload,
            ])
          ).rows[0].applied,
      )
      return jsonNoStore({ received: true, orgId, applied })
    } catch (error) {
      return neonRouteFailure(error)
    }
  }

  const supabaseUrl = (process.env.OSIRIS_SUPABASE_URL ?? process.env.OSIRIS_WORKSPACE_SUPABASE_URL)?.trim()
  const serviceKey = process.env.OSIRIS_SUPABASE_SERVICE_KEY?.trim()
  if (!supabaseUrl || !serviceKey) {
    return jsonNoStore({ error: "Supabase service credentials not configured for billing sync" }, 503)
  }

  const patchRes = await fetch(
    `${supabaseUrl.replace(/\/$/, "")}/rest/v1/organizations?id=eq.${encodeURIComponent(orgId)}`,
    {
      method: "PATCH",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify(patchPayload),
    },
  )

  if (!patchRes.ok) {
    return jsonNoStore({ error: `Failed to sync organization billing (HTTP ${patchRes.status})` }, 502)
  }

  return jsonNoStore({
    received: true,
    orgId,
    planTier: resolved.planTier,
    billingStatus,
  })
}
