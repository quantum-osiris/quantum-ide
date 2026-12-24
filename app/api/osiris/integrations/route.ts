import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import { isRetiredTarget } from "@/lib/quantum/research-backends"
import {
  RETIRED_VAULT_PROVIDER,
  VAULT_PROVIDER_IDS,
  isVaultProvider,
  decryptTenantSecret,
  encryptTenantSecret,
} from "@/lib/osiris/oauth-providers"
import { enforceOrgSsoSession } from "@/lib/osiris/sso-enforcement"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_INTEGRATION_BODY_BYTES = 16_384
const NO_STORE = { "Cache-Control": "no-store" }

const ProviderEnum = z.enum(VAULT_PROVIDER_IDS)
const IntegrationConfig = z.object({
  defaultTarget: z.string().max(40).refine((value) => !isRetiredTarget(value), "Unavailable target").optional(),
  maxShots: z.number().int().min(1).max(10_000).optional(),
  maxHqc: z.never().optional(),
})

const UpsertKeySchema = z.object({
  action: z.enum(["upsert", "test"]).default("upsert"),
  orgId: z.string().uuid(),
  provider: ProviderEnum,
  label: z.string().min(1).max(80).optional(),
  apiKey: z.string().min(8).max(4096).optional(),
  live: z.boolean().default(true),
  zenodoEnvironment: z.enum(["production", "sandbox"]).optional(),
  config: IntegrationConfig.optional(),
})

const PatchIntegrationSchema = z.object({
  orgId: z.string().uuid(),
  provider: ProviderEnum,
  label: z.string().min(1).max(80).optional(),
  config: IntegrationConfig.optional(),
})

const OSIRIS_OUTBOUND_UA = "OSIRIS-Quantum-IDE/1.0 (+https://www.quantumagentlab.com)"

async function runLiveProviderProbe(
  provider: string,
  token: string,
  zenodoEnvironment?: "production" | "sandbox",
): Promise<{
  attempted: boolean
  liveOk: boolean
  accountLabel?: string | null
  environment?: string | null
  scopesHeader?: string | null
  upstreamStatus?: number | null
  error?: string | null
}> {
  if (provider === "github") {
    try {
      const res = await fetch("https://api.github.com/user", {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": OSIRIS_OUTBOUND_UA,
        },
        cache: "no-store",
        signal: AbortSignal.timeout(8_000),
      })
      if (!res.ok) {
        return {
          attempted: true,
          liveOk: false,
          upstreamStatus: res.status,
          error: `GitHub API rejected credential (HTTP ${res.status}).`,
        }
      }
      const userJson = (await res.json().catch(() => null)) as { login?: string } | null
      return {
        attempted: true,
        liveOk: true,
        accountLabel: typeof userJson?.login === "string" ? `@${userJson.login}` : null,
        scopesHeader: res.headers.get("x-oauth-scopes"),
        upstreamStatus: res.status,
      }
    } catch {
      return {
        attempted: true,
        liveOk: false,
        error: "Could not reach GitHub API within timeout.",
      }
    }
  }

  if (provider === "zenodo") {
    const envs: Array<"production" | "sandbox"> = zenodoEnvironment
      ? [zenodoEnvironment]
      : ["production", "sandbox"]
    let lastStatus: number | null = null
    for (const env of envs) {
      const base = env === "sandbox" ? "https://sandbox.zenodo.org" : "https://zenodo.org"
      try {
        const res = await fetch(`${base}/api/deposit/depositions?size=1`, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
            "User-Agent": OSIRIS_OUTBOUND_UA,
          },
          cache: "no-store",
          signal: AbortSignal.timeout(8_000),
        })
        lastStatus = res.status
        if (res.ok) {
          return {
            attempted: true,
            liveOk: true,
            environment: env,
            upstreamStatus: res.status,
          }
        }
      } catch {
        // try next environment if unspecified
      }
    }
    return {
      attempted: true,
      liveOk: false,
      upstreamStatus: lastStatus,
      error:
        lastStatus !== null
          ? `Zenodo API rejected token (HTTP ${lastStatus}).`
          : "Could not reach Zenodo API within timeout.",
    }
  }

  return { attempted: false, liveOk: true }
}

const RevokeSchema = z.object({
  orgId: z.string().uuid(),
  provider: z.union([ProviderEnum, z.literal(RETIRED_VAULT_PROVIDER)]),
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

  const integrations = []
  let retiredProvider = null
  for (const row of data ?? []) {
    if (row.provider === RETIRED_VAULT_PROVIDER) retiredProvider = RETIRED_VAULT_PROVIDER
    if (!isVaultProvider(row.provider)) continue
    // Do not present an obsolete target or budget as usable on an active key.
    const config = row.config ? { ...row.config } : row.config
    if (config) {
      delete config.maxHqc
      if (isRetiredTarget(config.defaultTarget)) delete config.defaultTarget
    }
    integrations.push({ ...row, config })
  }
  return jsonNoStore({
    orgId,
    integrations,
    retiredProvider,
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

  const { action, orgId, provider, label, apiKey, live, zenodoEnvironment, config } = parsed.data
  // Keep GET and DELETE available for existing organization records. This
  // route must never save or test a new personal BlueQubit credential.
  if (provider === "bluequbit") {
    return jsonNoStore({
      ok: false, liveVerified: false, error_code: "PERSONAL_KEY_REQUIRED",
      error: "Use the personal BlueQubit panel in the IDE to connect your account.",
    }, 409)
  }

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
      const vaultValid = decrypted.length >= 8 && !expired
      if (!vaultValid) {
        return jsonNoStore({
          ok: false,
          provider,
          authKind: row.auth_kind,
          keyFingerprint: row.key_fingerprint,
          expired,
          error: expired ? "Stored token has expired; rotate or reconnect OAuth." : "Stored secret is malformed.",
          checkedAt: new Date().toISOString(),
        })
      }

      if (live && (provider === "github" || provider === "zenodo")) {
        const probe = await runLiveProviderProbe(provider, decrypted, zenodoEnvironment)
        if (probe.attempted && !probe.liveOk) {
          return jsonNoStore(
            {
              ok: false,
              provider,
              authKind: row.auth_kind,
              keyFingerprint: row.key_fingerprint,
              expired,
              liveVerified: false,
              upstreamStatus: probe.upstreamStatus ?? null,
              error: probe.error ?? `${provider} live upstream verification failed.`,
              checkedAt: new Date().toISOString(),
            },
            502,
          )
        }
        return jsonNoStore({
          ok: true,
          provider,
          authKind: row.auth_kind,
          keyFingerprint: row.key_fingerprint,
          expired: false,
          liveVerified: probe.attempted && probe.liveOk,
          accountLabel: probe.accountLabel ?? null,
          environment: probe.environment ?? null,
          scopesHeader: probe.scopesHeader ?? null,
          checkedAt: new Date().toISOString(),
        })
      }

      return jsonNoStore({
        ok: true,
        provider,
        authKind: row.auth_kind,
        keyFingerprint: row.key_fingerprint,
        expired,
        liveVerified: false,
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

export async function PATCH(request: NextRequest) {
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

  const parsed = PatchIntegrationSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid integration update payload", details: parsed.error.flatten() }, 400)
  }

  const { orgId, provider, label, config } = parsed.data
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

  const updates: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  }
  if (label !== undefined) updates.label = label
  if (config !== undefined) updates.config = config

  const { data: updated, error: patchErr } = await supabase
    .from("tenant_provider_secrets")
    .update(updates)
    .eq("org_id", orgId)
    .eq("provider", provider)
    .is("revoked_at", null)
    .select("id, provider, auth_kind, label, key_fingerprint, config, updated_at")
    .maybeSingle()

  if (patchErr) return jsonNoStore({ error: patchErr.message }, 500)
  if (!updated) return jsonNoStore({ error: "No active credential found for this provider" }, 404)

  return jsonNoStore({ ok: true, integration: updated })
}
