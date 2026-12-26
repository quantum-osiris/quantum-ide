#!/usr/bin/env node
/**
 * OSIRIS OAuth Token Refresh Background Worker (Sprint 2).
 *
 * Polls the restricted Neon OAuth functions (011) for OAuth tokens
 * expiring within the lookahead window (default 15 minutes), exchanges the decrypted
 * refresh token with GitHub or Zenodo, re-encrypts the new token pair with a fresh
 * 96-bit AES-256-GCM IV, and updates the row atomically.
 *
 * Usage:
 *   node scripts/osiris-oauth-refresh-worker.mjs --once
 *   node scripts/osiris-oauth-refresh-worker.mjs            # daemon mode
 *
 * Required env vars:
 *   QAL_IDENTITY_BACKEND=neon and NEON_OAUTH_REFRESH_DATABASE_URL
 *     (pooled, separate login granted only qal_oauth_refresh)
 *   Legacy deployments only: OSIRIS_SUPABASE_URL and OSIRIS_SUPABASE_SERVICE_KEY
 *   OSIRIS_VAULT_MASTER_KEY (64-char hex)
 *   GITHUB_OAUTH_CLIENT_ID / GITHUB_OAUTH_CLIENT_SECRET (for GitHub refresh)
 *   ZENODO_OAUTH_CLIENT_ID / ZENODO_OAUTH_CLIENT_SECRET (for Zenodo refresh)
 */
import { encryptSecret as encryptAesGcm, decryptSecret as decryptAesGcm, secretFingerprint as fingerprint } from "../lib/osiris/vault-crypto.ts"
import { pgConfig } from "../lib/neon/database.ts"
import { Client } from "pg"
export { encryptAesGcm, decryptAesGcm }
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

const PROVIDERS = {
  github: {
    tokenUrl: "https://github.com/login/oauth/access_token",
    clientIdEnv: "GITHUB_OAUTH_CLIENT_ID",
    clientSecretEnv: "GITHUB_OAUTH_CLIENT_SECRET",
  },
  zenodo: {
    tokenUrl: "https://zenodo.org/oauth/token",
    clientIdEnv: "ZENODO_OAUTH_CLIENT_ID",
    clientSecretEnv: "ZENODO_OAUTH_CLIENT_SECRET",
  },
}

const HEX_KEY_RE = /^[0-9a-f]{64}$/i

async function neonRefreshStore(env, cutoff, run) {
  const db = new Client(pgConfig(env.NEON_OAUTH_REFRESH_DATABASE_URL))
  await db.connect()
  try {
    async function transaction(operation) {
      await db.query("begin")
      try {
        const { rows } = await db.query(
          `select rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication
           or exists (select 1 from pg_roles r where r.rolname in
              ('qal_import','qal_app','qal_worker','qal_bq_worker','qal_verifier','neon_superuser')
              and pg_has_role(current_user,r.oid,'member'))
           or exists (select 1 from pg_namespace where nspname='qal' and nspowner=p.oid)
           as unsafe from pg_roles p where rolname=current_user`,
        )
        if (rows[0]?.unsafe !== false) throw new Error("Unsafe OAuth worker login")
        await db.query("set local role qal_oauth_refresh")
        await db.query("set local statement_timeout='7s'")
        await db.query("set local idle_in_transaction_session_timeout='15s'")
        const result = await operation()
        if ((await db.query("commit")).command !== "COMMIT") throw new Error("OAuth transaction aborted")
        return result
      } catch (error) {
        await db.query("rollback")
        throw error
      }
    }
    const rows = await transaction(async () => (await db.query("select * from qal.oauth_due($1)", [cutoff])).rows)
    return await run(rows, (row, exchange) => transaction(async () => {
      const [claim] = (await db.query("select qal.oauth_claim($1,$2,$3) as cipher", [row.id, row.provider, cutoff])).rows
      if (!claim?.cipher) return "skipped"
      const patch = await exchange(claim.cipher)
      const [saved] = (await db.query("select qal.oauth_rotate($1,$2,$3,$4,$5,$6,$7) as ok", [
        row.id, row.provider, claim.cipher, patch.encrypted_access_token, patch.encrypted_refresh_token,
        patch.key_fingerprint, patch.expires_at,
      ])).rows
      return saved?.ok === true ? "refreshed" : "failed"
    }))
  } finally {
    await db.end()
  }
}

export async function refreshExpiringOAuthSecrets({
  supabaseUrl,
  serviceKey,
  masterKeyHex,
  env = process.env,
  lookaheadMs = 15 * 60 * 1000,
  nowMs = Date.now(),
  fetchImpl = fetch,
  neonStore = neonRefreshStore,
}) {
  if (!HEX_KEY_RE.test(masterKeyHex ?? "")) throw new Error("Invalid OSIRIS_VAULT_MASTER_KEY")
  const cutoff = new Date(nowMs + lookaheadMs).toISOString()
  const run = (rows, rotate) => processRows(rows, rotate, { env, masterKeyHex, nowMs, fetchImpl })
  if (env.QAL_IDENTITY_BACKEND === "neon") return neonStore(env, cutoff, run)
  if (!supabaseUrl || !serviceKey) throw new Error("Missing legacy worker settings")

  const base = supabaseUrl.replace(/\/$/, "")
  const authHeaders = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    Accept: "application/json",
    "Content-Type": "application/json",
  }

  const listUrl =
    `${base}/rest/v1/tenant_provider_secrets` +
    `?select=id,org_id,provider,encrypted_refresh_token,expires_at` +
    `&auth_kind=eq.oauth&revoked_at=is.null&encrypted_refresh_token=not.is.null` +
    `&expires_at=lte.${encodeURIComponent(cutoff)}&limit=50`

  const listRes = await fetchImpl(listUrl, { headers: authHeaders })
  if (!listRes.ok) {
    throw new Error(`Failed to query expiring secrets (HTTP ${listRes.status})`)
  }
  const rows = await listRes.json()
  return run(rows, async (row, exchange) => {
    const patch = await exchange(row.encrypted_refresh_token)
    const response = await fetchImpl(
      `${base}/rest/v1/tenant_provider_secrets?id=eq.${encodeURIComponent(row.id)}`,
      { method: "PATCH", headers: { ...authHeaders, Prefer: "return=minimal" }, body: JSON.stringify(patch) },
    )
    return response.ok ? "refreshed" : "failed"
  })
}

async function processRows(rows, rotate, { env, masterKeyHex, nowMs, fetchImpl }) {
  const summary = { checked: Array.isArray(rows) ? rows.length : 0, refreshed: 0, skipped: 0, failed: 0 }

  for (const row of Array.isArray(rows) ? rows : []) {
    const cfg = Object.hasOwn(PROVIDERS, row.provider) && PROVIDERS[row.provider]
    if (!cfg) {
      summary.skipped += 1
      continue
    }
    const clientId = (env[cfg.clientIdEnv] ?? (row.provider === "zenodo" ? env.ZENODO_CLIENT_ID : env.GITHUB_CLIENT_ID))?.trim()
    const clientSecret = (env[cfg.clientSecretEnv] ?? (row.provider === "zenodo" ? env.ZENODO_CLIENT_SECRET : env.GITHUB_CLIENT_SECRET))?.trim()
    if (!clientId || !clientSecret) {
      summary.skipped += 1
      continue
    }

    try {
      const outcome = await rotate(row, async prior => {
        const refreshToken = decryptAesGcm(prior, masterKeyHex)
        const tokenRes = await fetchImpl(cfg.tokenUrl, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
          headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": "OSIRIS-Quantum-IDE/1.0 (+https://www.quantumagentlab.com)",
          },
          body: new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            grant_type: "refresh_token",
            refresh_token: refreshToken,
          }),
        })
        if (!tokenRes.ok) {
          throw new Error("OAuth exchange failed")
        }
        const tokenData = await tokenRes.json()
        if (typeof tokenData?.access_token !== "string" || !tokenData.access_token) {
          throw new Error("OAuth exchange failed")
        }

        const nextRefresh =
          typeof tokenData.refresh_token === "string" && tokenData.refresh_token
            ? encryptAesGcm(tokenData.refresh_token, masterKeyHex)
            : prior

        const nextExpiresAt =
          typeof tokenData.expires_in === "number"
            ? new Date(nowMs + tokenData.expires_in * 1000).toISOString()
            : null

        return {
          encrypted_access_token: encryptAesGcm(tokenData.access_token, masterKeyHex),
          encrypted_refresh_token: nextRefresh,
          key_fingerprint: fingerprint(tokenData.access_token),
          expires_at: nextExpiresAt,
          updated_at: new Date(nowMs).toISOString(),
        }
      })
      summary[outcome] += 1
    } catch {
      summary.failed += 1
    }
  }

  return summary
}

const thisFile = fileURLToPath(import.meta.url)
if (resolve(process.argv[1] ?? "") === resolve(thisFile)) {
  const once = process.argv.includes("--once")
  const intervalMs = Math.max(Number(process.env.OSIRIS_REFRESH_INTERVAL_MS ?? 300_000), 30_000)

  const runTick = async () => {
    const res = await refreshExpiringOAuthSecrets({
      supabaseUrl: process.env.OSIRIS_SUPABASE_URL ?? process.env.OSIRIS_WORKSPACE_SUPABASE_URL,
      serviceKey: process.env.OSIRIS_SUPABASE_SERVICE_KEY,
      masterKeyHex: process.env.OSIRIS_VAULT_MASTER_KEY,
    })
    console.log(`[osiris-oauth-refresh] ${new Date().toISOString()}`, JSON.stringify(res))
  }

  runTick()
    .then(() => {
      if (once) process.exit(0)
      setInterval(() => {
        void runTick().catch(() => console.error("[osiris-oauth-refresh] refresh failed"))
      }, intervalMs)
    })
    .catch(() => {
      console.error("[osiris-oauth-refresh] worker failed")
      process.exit(1)
    })
}
