import { randomBytes } from "node:crypto"
import { NextResponse, type NextRequest } from "next/server"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import {
  CreateWebhookSchema,
  TestWebhookSchema,
  signWebhookPayload,
} from "@/lib/osiris/tenant-webhooks"
import { decryptSecret, encryptSecret, secretFingerprint } from "@/lib/osiris/vault-crypto"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 16_384
const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

export async function GET(request: NextRequest) {
  const supabase = await workspaceClient({ writable: false })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const url = new URL(request.url)
  const orgId = url.searchParams.get("orgId") ?? ""
  if (!UUID_RE.test(orgId)) {
    return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
  }

  const { data: membership } = await supabase
    .from("organization_members")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .single()

  if (!membership || !["owner", "admin"].includes(membership.role)) {
    return jsonNoStore({ error: "Forbidden: organization owner or admin role required" }, 403)
  }

  const [hooksRes, deliveriesRes] = await Promise.all([
    supabase
      .from("tenant_webhooks")
      .select("id, label, target_url, secret_fingerprint, events, active, created_at, updated_at")
      .eq("org_id", orgId)
      .order("created_at", { ascending: false })
      .limit(25),
    supabase
      .from("webhook_deliveries")
      .select(
        "id, webhook_id, event_type, payload_sha256, signature_header, http_status, attempt_count, status, response_excerpt, created_at, delivered_at",
      )
      .eq("org_id", orgId)
      .order("created_at", { ascending: false })
      .limit(30),
  ])

  return jsonNoStore({
    ok: true,
    webhooks: hooksRes.data ?? [],
    deliveries: deliveriesRes.data ?? [],
  })
}

export async function POST(request: NextRequest) {
  const supabase = await workspaceClient({ writable: false })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const rawText = await request.text()
  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return jsonNoStore({ error: "Payload too large" }, 413)
  }

  let body: Record<string, unknown>
  try {
    const parsed = JSON.parse(rawText) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonNoStore({ error: "JSON object required" }, 400)
    }
    body = parsed as Record<string, unknown>
  } catch {
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  const masterKey = process.env.OSIRIS_VAULT_MASTER_KEY?.trim()
  if (!masterKey || masterKey.length !== 64) {
    return jsonNoStore(
      { error: "OSIRIS_VAULT_MASTER_KEY is not configured on this server", error_code: "VAULT_UNCONFIGURED" },
      503,
    )
  }

  if (body.action === "test") {
    const parsedTest = TestWebhookSchema.safeParse(body)
    if (!parsedTest.success) {
      return jsonNoStore({ error: "Invalid webhook test request", details: parsedTest.error.flatten() }, 400)
    }

    const { orgId, webhookId } = parsedTest.data
    const { data: hook, error: hookErr } = await supabase
      .from("tenant_webhooks")
      .select("id, target_url, encrypted_signing_secret, active")
      .eq("id", webhookId)
      .eq("org_id", orgId)
      .single()

    if (hookErr || !hook) {
      return jsonNoStore({ error: "Webhook not found or access denied" }, 404)
    }

    let signingSecret: string
    try {
      signingSecret = decryptSecret(hook.encrypted_signing_secret, masterKey)
    } catch {
      return jsonNoStore({ error: "Unable to decrypt webhook signing secret" }, 500)
    }

    const payloadJson = JSON.stringify({
      event: "webhook.test",
      orgId,
      webhookId,
      timestamp: new Date().toISOString(),
      service: "quantumagentlab.com",
    })
    const { signatureHeader, payloadSha256 } = signWebhookPayload(payloadJson, signingSecret)

    let httpStatus: number | null = null
    let status: "delivered" | "failed" = "failed"
    let responseExcerpt = ""

    try {
      const res = await fetch(hook.target_url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-OSIRIS-Event": "webhook.test",
          "X-OSIRIS-Signature": signatureHeader,
          "X-OSIRIS-Payload-SHA256": payloadSha256,
        },
        body: payloadJson,
        signal: AbortSignal.timeout(6_000),
      })
      httpStatus = res.status
      status = res.ok ? "delivered" : "failed"
      responseExcerpt = (await res.text().catch(() => "")).slice(0, 500)
    } catch (err) {
      responseExcerpt = err instanceof Error ? err.message.slice(0, 500) : "Network delivery error"
    }

    const { data: delivery } = await supabase
      .from("webhook_deliveries")
      .insert({
        org_id: orgId,
        webhook_id: webhookId,
        event_type: "webhook.test",
        payload_sha256: payloadSha256,
        signature_header: signatureHeader,
        http_status: httpStatus,
        attempt_count: 1,
        status,
        response_excerpt: responseExcerpt,
        delivered_at: status === "delivered" ? new Date().toISOString() : null,
      })
      .select("id, webhook_id, event_type, payload_sha256, signature_header, http_status, status, response_excerpt, created_at")
      .single()

    return jsonNoStore({ ok: true, delivery })
  }

  const parsedCreate = CreateWebhookSchema.safeParse(body)
  if (!parsedCreate.success) {
    return jsonNoStore({ error: "Invalid webhook configuration", details: parsedCreate.error.flatten() }, 400)
  }

  const { orgId, label, targetUrl, events } = parsedCreate.data
  const { data: membership } = await supabase
    .from("organization_members")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .single()

  if (!membership || !["owner", "admin"].includes(membership.role)) {
    return jsonNoStore({ error: "Forbidden: organization owner or admin role required" }, 403)
  }

  const rawSecret = `whsec_${randomBytes(24).toString("hex")}`
  const encrypted = encryptSecret(rawSecret, masterKey)
  const fingerprint = secretFingerprint(rawSecret)

  const { data: created, error: createErr } = await supabase
    .from("tenant_webhooks")
    .insert({
      org_id: orgId,
      label,
      target_url: targetUrl,
      encrypted_signing_secret: encrypted,
      secret_fingerprint: fingerprint,
      events,
      active: true,
      created_by: user.id,
    })
    .select("id, label, target_url, secret_fingerprint, events, active, created_at")
    .single()

  if (createErr || !created) {
    return jsonNoStore({ error: "Failed to create webhook", detail: createErr?.message }, 403)
  }

  await supabase.from("org_audit_logs").insert({
    org_id: orgId,
    actor_id: user.id,
    event_type: "webhook.created",
    resource_type: "tenant_webhook",
    resource_id: String(created.id),
    governance_tier: 2,
    summary: `Configured HMAC webhook "${label}" (${events.join(", ")})`,
  })

  return jsonNoStore(
    {
      ok: true,
      webhook: created,
      signingSecretOnce: rawSecret,
      note: "Save this HMAC-SHA256 signing secret now; it is encrypted at rest and will not be displayed again.",
    },
    201,
  )
}

export async function DELETE(request: NextRequest) {
  const supabase = await workspaceClient({ writable: false })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const url = new URL(request.url)
  const orgId = url.searchParams.get("orgId") ?? ""
  const id = url.searchParams.get("id") ?? ""
  if (!UUID_RE.test(orgId) || !UUID_RE.test(id)) {
    return jsonNoStore({ error: "Valid orgId and id query parameters are required" }, 400)
  }

  const { error } = await supabase.from("tenant_webhooks").delete().eq("id", id).eq("org_id", orgId)
  if (error) {
    return jsonNoStore({ error: "Unable to delete webhook", detail: error.message }, 403)
  }

  return jsonNoStore({ ok: true, deletedId: id })
}
