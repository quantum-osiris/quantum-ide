import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import {
  VAULT_PROVIDER_IDS,
  decryptTenantSecret,
  encryptTenantSecret,
} from "@/lib/osiris/oauth-providers"
import { enforceOrgSsoSession } from "@/lib/osiris/sso-enforcement"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_INTEGRATION_BODY_BYTES = 16_384
const NO_STORE = { "Cache-Control": "no-store" }

const ProviderEnum = z.enum(VAULT_PROVIDER_IDS as [string, ...string[]])

const UpsertKeySchema = z.object({
  action: z.enum(["upsert", "test"]).default("upsert"),
  orgId: z.string().uuid(),
  provider: ProviderEnum,
  label: z.string().min(1).max(80).optional(),
  apiKey: z.string().min(8).max(4096).optional(),
  config: z
    .object({
      defaultTarget: z.string().max(40).optional(),
      maxShots: z.number().int().min(1).max(10_000).optional(),
      maxHqc: z.number().min(0).max(500).optional(),
    })
    .optional(),
})

const RevokeSchema = z.object({
  orgId: z.string().uuid(),
  provider: ProviderEnum,
})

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

  const orgId = new URL(request.url).searchParams.get("orgId") ?? ""
  if (!UUID_RE.test(orgId)) {
    return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
  }

  const { data: org } = await supabase.from("organizations").select("id").eq("id", orgId).single()
  if (!org) return jsonNoStore({ error: "Organization access denied" }, 403)

  // Strictly project non-secret metadata only — NEVER select or return ciphertext or plaintext.
  const { data, error } = await supabase
    .from("tenant_provider_secrets")
    .select("id, provider, auth_kind, label, key_fingerprint, scopes, config, expires_at, updated_at, revoked_at")
    .eq("org_id", orgId)
    .is("revoked_at", null)

  if (error) return jsonNoStore({ error: error.message }, 500)

  return jsonNoStore({
    orgId,
    integrations: data ?? [],
    vaultConfigured: Boolean(process.env.OSIRIS_VAULT_MASTER_KEY?.trim()),
  })
}

export async function POST(request: NextRequest) {
  const supabase = await workspaceClient({ writable: true })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const rawText = await request.text().catch(() => "")
  if (Buffer.byteLength(rawText, "utf8") > MAX_INTEGRATION_BODY_BYTES) {
    return jsonNoStore({ error: "Payload exceeds maximum size limit" }, 413)
  }

  let body: unknown
  try {
    body = JSON.parse(rawText)
  } catch {
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  const parsed = UpsertKeySchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid integration request", details: parsed.error.flatten() }, 400)
  }

  const { action, orgId, provider, label, apiKey, config } = parsed.data

  const { data: membership } = await supabase
    .from("organization_members")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .single()

  if (!membership || !["owner", "admin"].includes(membership.role)) {
    return jsonNoStore({ error: "Forbidden: owner or admin role required" }, 403)
  }

  const ssoBlocked = await enforceOrgSsoSession(supabase, orgId)
  if (ssoBlocked) return jsonNoStore(ssoBlocked, 403)

  if (action === "test") {
    const { data: row, error: fetchErr } = await supabase
      .from("tenant_provider_secrets")
      .select("encrypted_access_token, key_fingerprint, expires_at, auth_kind")
      .eq("org_id", orgId)
      .eq("provider", provider)
      .is("revoked_at", null)
      .maybeSingle()

    if (fetchErr || !row?.encrypted_access_token) {
      return jsonNoStore({ ok: false, error: "No active credential stored for this provider." }, 404)
    }

    try {
      const decrypted = decryptTenantSecret(row.encrypted_access_token)
      const expired =
        typeof row.expires_at === "string" && Number.isFinite(Date.parse(row.expires_at))
          ? Date.parse(row.expires_at) <= Date.now()
          : false
      return jsonNoStore({
        ok: decrypted.length >= 8 && !expired,
        provider,
        authKind: row.auth_kind,
        keyFingerprint: row.key_fingerprint,
        expired,
        checkedAt: new Date().toISOString(),
      })
    } catch {
      return jsonNoStore({ ok: false, error: "Vault decryption failed (check OSIRIS_VAULT_MASTER_KEY)." }, 500)
    }
  }

  if (!apiKey) {
    return jsonNoStore({ error: "apiKey is required when saving a provider secret" }, 400)
  }

  let sealed: { ciphertext: string; fingerprint: string }
  try {
    sealed = encryptTenantSecret(apiKey)
  } catch (err) {
    return jsonNoStore(
      { error: err instanceof Error ? err.message : "Vault encryption unavailable" },
      503,
    )
  }

  const { data: saved, error: upsertErr } = await supabase
    .from("tenant_provider_secrets")
    .upsert(
      {
        org_id: orgId,
        provider,
        auth_kind: "api_key",
        label: label ?? `${provider} key`,
        encrypted_access_token: sealed.ciphertext,
        encrypted_refresh_token: null,
        key_fingerprint: sealed.fingerprint,
        scopes: "byok",
        ...(config ? { config } : {}),
        expires_at: null,
        connected_by: user.id,
        updated_at: new Date().toISOString(),
        revoked_at: null,
      },
      { onConflict: "org_id,provider" },
    )
    .select("id, provider, auth_kind, label, key_fingerprint, config, updated_at")
    .single()

  if (upsertErr) return jsonNoStore({ error: upsertErr.message }, 500)

  return jsonNoStore({ ok: true, integration: saved }, 200)
}

export async function DELETE(request: NextRequest) {
  const supabase = await workspaceClient({ writable: true })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const parsed = RevokeSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid revoke payload" }, 400)
  }

  const { orgId, provider } = parsed.data
  const { data: membership } = await supabase
    .from("organization_members")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .single()

  if (!membership || !["owner", "admin"].includes(membership.role)) {
    return jsonNoStore({ error: "Forbidden: owner or admin role required" }, 403)
  }

  const ssoBlocked = await enforceOrgSsoSession(supabase, orgId)
  if (ssoBlocked) return jsonNoStore(ssoBlocked, 403)

  const { error } = await supabase
    .from("tenant_provider_secrets")
    .delete()
    .eq("org_id", orgId)
    .eq("provider", provider)

  if (error) return jsonNoStore({ error: error.message }, 500)
  return jsonNoStore({ ok: true, revoked: provider })
}
