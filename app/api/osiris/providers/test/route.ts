import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { decryptTenantSecret } from "@/lib/osiris/oauth-providers"
import { checkIbmQuantumConnection, checkIonqConnection } from "@/lib/osiris/providers/ibm-ionq"
import { checkQuantinuumConnection } from "@/lib/osiris/providers/quantinuum"
import { enforceOrgSsoSession } from "@/lib/osiris/sso-enforcement"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 4_096
const NO_STORE = { "Cache-Control": "no-store" }

const UnifiedProviderTestSchema = z.object({
  orgId: z.string().uuid(),
  provider: z.enum(["ibm_quantum", "ionq", "quantinuum_nexus"]),
})

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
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

  const rawText = await request.text().catch(() => "")
  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return jsonNoStore({ error: "Payload too large" }, 413)
  }

  let body: unknown
  try {
    body = JSON.parse(rawText)
  } catch {
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  const parsed = UnifiedProviderTestSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Valid orgId and provider (ibm_quantum | ionq | quantinuum_nexus) are required" }, 400)
  }

  const { orgId, provider } = parsed.data
  const { data: membership } = await supabase
    .from("organization_members")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .single()

  if (!membership || !["owner", "admin"].includes(membership.role)) {
    return jsonNoStore({ error: "Forbidden: organization owner or admin role required" }, 403)
  }

  const ssoBlocked = await enforceOrgSsoSession(supabase, orgId)
  if (ssoBlocked) return jsonNoStore(ssoBlocked, 403)

  const { data: row } = await supabase
    .from("tenant_provider_secrets")
    .select("encrypted_access_token, key_fingerprint")
    .eq("org_id", orgId)
    .eq("provider", provider)
    .is("revoked_at", null)
    .maybeSingle()

  if (!row?.encrypted_access_token) {
    return jsonNoStore({ ok: false, error: `No active '${provider}' credentials stored in tenant vault.` }, 404)
  }

  let apiToken: string
  try {
    apiToken = decryptTenantSecret(row.encrypted_access_token)
  } catch {
    return jsonNoStore({ ok: false, error: "Vault decryption failed (check OSIRIS_VAULT_MASTER_KEY)." }, 500)
  }

  if (provider === "quantinuum_nexus") {
    const check = await checkQuantinuumConnection({ apiToken })
    return jsonNoStore(
      {
        ok: check.ok,
        provider,
        keyFingerprint: row.key_fingerprint,
        backends: check.targets,
        checkedAt: new Date().toISOString(),
        ...(check.error ? { error: check.error } : {}),
      },
      check.ok ? 200 : 502,
    )
  }

  const check =
    provider === "ibm_quantum"
      ? await checkIbmQuantumConnection(apiToken)
      : await checkIonqConnection(apiToken)

  return jsonNoStore(
    {
      ok: check.ok,
      provider,
      keyFingerprint: row.key_fingerprint,
      backends: check.backends,
      checkedAt: new Date().toISOString(),
      ...(check.error ? { error: check.error } : {}),
    },
    check.ok ? 200 : 502,
  )
}
