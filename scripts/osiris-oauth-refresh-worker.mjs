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
import { encryptSecret as encryptAesGcm, decryptSecret as decryptAesGcm } from "../lib/osiris/vault-crypto.ts"
import { processOAuthRows, withDueOAuthRows } from "../infra/workers/neon/oauth.mjs"
import { pgConfig } from "../lib/neon/database.ts"
import { Client } from "pg"
export { encryptAesGcm, decryptAesGcm }
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

const HEX_KEY_RE = /^[0-9a-f]{64}$/i

async function neonRefreshStore(env, cutoff, run) {
  const db = new Client(pgConfig(env.NEON_OAUTH_REFRESH_DATABASE_URL))
  await db.connect()
  try {
    return await withDueOAuthRows(db, cutoff, run)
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
  const run = (rows, rotate) => processOAuthRows(rows, rotate, {
    env, masterKeyHex, nowMs, fetchImpl,
    headers: { "User-Agent": "OSIRIS-Quantum-IDE/1.0 (+https://www.quantumagentlab.com)" },
  })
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
