import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { StorageError } from "@/lib/neon/database"
import { memberRole, signedIn, type SignedIn } from "@/lib/neon/identity"
import { PLAN_QUOTAS } from "@/lib/osiris/billing"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_CHECKOUT_BODY_BYTES = 8_192
const NO_STORE = { "Cache-Control": "no-store" }

const CheckoutRequestSchema = z.object({
  orgId: z.string().uuid(),
  planTier: z.enum(["pro", "enterprise"]),
})

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

export async function POST(request: NextRequest) {
  let user: SignedIn["user"]
  let auth: SignedIn
  try {
    auth = await signedIn(request)
    user = auth.user
  } catch (error) {
    if (error instanceof StorageError && error.status === 401) return jsonNoStore({ error: "Unauthorized" }, 401)
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const rawText = await request.text().catch(() => "")
  if (Buffer.byteLength(rawText, "utf8") > MAX_CHECKOUT_BODY_BYTES) {
    return jsonNoStore({ error: "Request body exceeds limit" }, 413)
  }

  let body: unknown
  try {
    body = JSON.parse(rawText)
  } catch {
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  const parsed = CheckoutRequestSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid checkout request", details: parsed.error.flatten() }, 400)
  }

  const { orgId, planTier } = parsed.data

  const membership = await memberRole(auth, orgId)

  if (!membership || !["owner", "admin"].includes(membership.role)) {
    return jsonNoStore({ error: "Forbidden: organization owner or admin role required" }, 403)
  }

  // The Stripe webhook still reconciles legacy accounts. Do not accept
  // payment for a plan that cannot be credited to a native workspace.
  if (auth.via === "neon") {
    return jsonNoStore({ error: "Checkout is unavailable for Neon workspaces.", error_code: "BILLING_UNAVAILABLE" }, 503)
  }

  const stripeSecret = process.env.STRIPE_SECRET_KEY?.trim()
  const priceId =
    planTier === "pro"
      ? process.env.STRIPE_PRICE_PRO?.trim()
      : process.env.STRIPE_PRICE_ENTERPRISE?.trim()

  if (!stripeSecret || !priceId) {
    return jsonNoStore(
      {
        error: "Stripe billing is not configured on this deployment (STRIPE_SECRET_KEY / price IDs missing).",
        error_code: "BACKEND_REQUIRED",
        plan: PLAN_QUOTAS[planTier],
      },
      503,
    )
  }

  const origin = new URL(request.url).origin
  const form = new URLSearchParams({
    mode: "subscription",
    "line_items[0][price]": priceId,
    "line_items[0][quantity]": "1",
    success_url: `${origin}/ide-platform/settings?billing=success&plan=${planTier}`,
    cancel_url: `${origin}/ide-platform/settings?billing=canceled`,
    "metadata[org_id]": orgId,
    "metadata[plan_tier]": planTier,
    "subscription_data[metadata][org_id]": orgId,
    "subscription_data[metadata][plan_tier]": planTier,
  })
  if (user.email) form.set("customer_email", user.email)

  const stripeRes = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${stripeSecret}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    signal: AbortSignal.timeout(12_000),
    body: form,
  })

  if (!stripeRes.ok) {
    const errText = await stripeRes.text().catch(() => "")
    return jsonNoStore(
      { error: `Stripe checkout creation failed (HTTP ${stripeRes.status})`, details: errText.slice(0, 240) },
      502,
    )
  }

  const session = (await stripeRes.json()) as { id?: string; url?: string }
  return jsonNoStore({
    sessionId: session.id ?? null,
    url: session.url ?? null,
    planTier,
  })
}
