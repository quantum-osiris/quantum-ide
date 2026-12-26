import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { vaultFailure, vaultStore, type VaultStore } from "@/lib/osiris/vault-store"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import { isRetiredTarget } from "@/lib/quantum/research-backends"
import {
  RETIRED_VAULT_PROVIDER,
  VAULT_PROVIDER_IDS,
  isVaultProvider,
  decryptTenantSecret,
  encryptTenantSecret,
} from "@/lib/osiris/oauth-providers"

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

async function openStore(request: NextRequest, writable: boolean): Promise<VaultStore | Response> {
  try {
    return await vaultStore(request, writable)
  } catch (error) {
    return vaultFailure(error)
  }
}

async function requireAdmin(store: VaultStore, orgId: string): Promise<Response | null> {
  const role = await store.role(orgId)
  if (!role || !["owner", "admin"].includes(role)) {
    return jsonNoStore({ error: "Forbidden: owner or admin role required" }, 403)
  }
  const ssoBlocked = await store.ssoBlocked(orgId)
  return ssoBlocked ? jsonNoStore(ssoBlocked, 403) : null
}

export async function GET(request: NextRequest) {
  const store = await openStore(request, false)
  if (store instanceof Response) return store

  const orgId = new URL(request.url).searchParams.get("orgId") ?? ""
  if (!UUID_RE.test(orgId)) {
    return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
  }

  // Strictly project non-secret metadata only — NEVER select or return ciphertext or plaintext.
  let data: Record<string, unknown>[]
  try {
    data = await store.list(orgId)
  } catch (error) {
    return vaultFailure(error)
  }

  const integrations = []
  let retiredProvider = null
  for (const row of data) {
    if (row.provider === RETIRED_VAULT_PROVIDER) retiredProvider = RETIRED_VAULT_PROVIDER
    if (typeof row.provider !== "string" || !isVaultProvider(row.provider)) continue
    // Do not present an obsolete target or budget as usable on an active key.
    const config = row.config ? { ...(row.config as Record<string, unknown>) } : row.config
    if (config && typeof config === "object") {
      const c = config as Record<string, unknown>
      delete c.maxHqc
      if (isRetiredTarget(c.defaultTarget as string | undefined)) delete c.defaultTarget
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
  const store = await openStore(request, true)
  if (store instanceof Response) return store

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

  try {
    const denied = await requireAdmin(store, orgId)
    if (denied) return denied

    if (action === "test") {
      const row = await store.secret(orgId, provider)
      if (!row?.encrypted_access_token) {
        return jsonNoStore({ ok: false, error: "No active credential stored for this provider." }, 404)
      }
      return await testCredential(provider, row, live, zenodoEnvironment)
    }

    if (!apiKey) {
      return jsonNoStore({ error: "apiKey is required when saving a provider secret" }, 400)
    }

    let sealed: { ciphertext: string; fingerprint: string }
    try {
      sealed = encryptTenantSecret(apiKey)
    } catch (err) {
      return jsonNoStore({ error: err instanceof Error ? err.message : "Vault encryption unavailable" }, 503)
    }

    const saved = await store.upsert(orgId, {
      provider,
      auth_kind: "api_key",
      label: label ?? `${provider} key`,
      encrypted_access_token: sealed.ciphertext,
      encrypted_refresh_token: null,
      key_fingerprint: sealed.fingerprint,
      scopes: "byok",
      ...(config ? { config } : {}),
      expires_at: null,
    })
    return jsonNoStore({ ok: true, integration: saved }, 200)
  } catch (error) {
    return vaultFailure(error)
  }
}

async function testCredential(
  provider: string,
  row: { encrypted_access_token: string; key_fingerprint: string; expires_at: string | null; auth_kind: string },
  live: boolean | undefined,
  zenodoEnvironment: Parameters<typeof runLiveProviderProbe>[2],
) {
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

export async function DELETE(request: NextRequest) {
  const store = await openStore(request, true)
  if (store instanceof Response) return store

  const parsed = RevokeSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid revoke payload" }, 400)
  }

  const { orgId, provider } = parsed.data
  try {
    const denied = await requireAdmin(store, orgId)
    if (denied) return denied
    await store.remove(orgId, provider)
    return jsonNoStore({ ok: true, revoked: provider })
  } catch (error) {
    return vaultFailure(error)
  }
}

export async function PATCH(request: NextRequest) {
  const store = await openStore(request, true)
  if (store instanceof Response) return store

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
  try {
    const denied = await requireAdmin(store, orgId)
    if (denied) return denied
    const updated = await store.patch(orgId, provider, { label, config })
    if (!updated) return jsonNoStore({ error: "No active credential found for this provider" }, 404)
    return jsonNoStore({ ok: true, integration: updated })
  } catch (error) {
    return vaultFailure(error)
  }
}
