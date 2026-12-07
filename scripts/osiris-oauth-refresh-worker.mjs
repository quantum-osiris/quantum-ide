#!/usr/bin/env node
/**
 * OSIRIS OAuth Token Refresh Background Worker (Sprint 2).
 *
 * Polls Supabase `public.tenant_provider_secrets` via `service_role` for OAuth tokens
 * expiring within the lookahead window (default 15 minutes), exchanges the decrypted
 * refresh token with GitHub or Zenodo, re-encrypts the new token pair with a fresh
 * 96-bit AES-256-GCM IV, and updates the row atomically.
 *
 * Usage:
 *   node scripts/osiris-oauth-refresh-worker.mjs --once
 *   node scripts/osiris-oauth-refresh-worker.mjs            # daemon mode
 *
 * Required env vars:
 *   OSIRIS_SUPABASE_URL (or OSIRIS_WORKSPACE_SUPABASE_URL)
 *   OSIRIS_SUPABASE_SERVICE_KEY
 *   OSIRIS_VAULT_MASTER_KEY (64-char hex)
 *   GITHUB_OAUTH_CLIENT_ID / GITHUB_OAUTH_CLIENT_SECRET (for GitHub refresh)
 *   ZENODO_OAUTH_CLIENT_ID / ZENODO_OAUTH_CLIENT_SECRET (for Zenodo refresh)
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto"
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

export function encryptAesGcm(plaintext, masterKeyHex) {
  if (!HEX_KEY_RE.test(masterKeyHex ?? "")) {
    throw new Error("OSIRIS_VAULT_MASTER_KEY must be a 64-char hex string")
  }
  const key = Buffer.from(masterKeyHex, "hex")
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", key, iv)
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v1:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`
}

export function decryptAesGcm(payload, masterKeyHex) {
  if (!HEX_KEY_RE.test(masterKeyHex ?? "")) {
    throw new Error("OSIRIS_VAULT_MASTER_KEY must be a 64-char hex string")
  }
  const parts = String(payload ?? "").split(":")
  const [ivHex, tagHex, dataHex] = parts.length === 4 && parts[0] === "v1" ? parts.slice(1) : parts
  if (!ivHex || !tagHex || !dataHex) throw new Error("Malformed ciphertext")
  const key = Buffer.from(masterKeyHex, "hex")
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"))
  decipher.setAuthTag(Buffer.from(tagHex, "hex"))
  return Buffer.concat([decipher.update(Buffer.from(dataHex, "hex")), decipher.final()]).toString("utf8")
}

function fingerprint(plaintext) {
  return createHash("sha256").update(plaintext, "utf8").digest("hex").slice(0, 12)
}

export async function refreshExpiringOAuthSecrets({
  supabaseUrl,
  serviceKey,
  masterKeyHex,
  env = process.env,
  lookaheadMs = 15 * 60 * 1000,
  nowMs = Date.now(),
  fetchImpl = fetch,
}) {
  if (!supabaseUrl || !serviceKey || !HEX_KEY_RE.test(masterKeyHex ?? "")) {
    throw new Error("Missing Supabase URL, service key, or valid OSIRIS_VAULT_MASTER_KEY")
  }

  const base = supabaseUrl.replace(/\/$/, "")
  const cutoffIso = new Date(nowMs + lookaheadMs).toISOString()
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
    `&expires_at=lte.${encodeURIComponent(cutoffIso)}&limit=50`

  const listRes = await fetchImpl(listUrl, { headers: authHeaders })
  if (!listRes.ok) {
    throw new Error(`Failed to query expiring secrets (HTTP ${listRes.status})`)
  }
  const rows = await listRes.json()
  const summary = { checked: Array.isArray(rows) ? rows.length : 0, refreshed: 0, skipped: 0, failed: 0 }

  for (const row of Array.isArray(rows) ? rows : []) {
    const cfg = PROVIDERS[row.provider]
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
      const refreshToken = decryptAesGcm(row.encrypted_refresh_token, masterKeyHex)
      const tokenRes = await fetchImpl(cfg.tokenUrl, {
        method: "POST",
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
        summary.failed += 1
        continue
      }
      const tokenData = await tokenRes.json()
      if (typeof tokenData?.access_token !== "string" || !tokenData.access_token) {
        summary.failed += 1
        continue
      }

      const nextRefresh =
        typeof tokenData.refresh_token === "string" && tokenData.refresh_token
          ? encryptAesGcm(tokenData.refresh_token, masterKeyHex)
          : row.encrypted_refresh_token

      const nextExpiresAt =
        typeof tokenData.expires_in === "number"
          ? new Date(nowMs + tokenData.expires_in * 1000).toISOString()
          : null

      const patchRes = await fetchImpl(
        `${base}/rest/v1/tenant_provider_secrets?id=eq.${encodeURIComponent(row.id)}`,
        {
          method: "PATCH",
          headers: { ...authHeaders, Prefer: "return=minimal" },
          body: JSON.stringify({
            encrypted_access_token: encryptAesGcm(tokenData.access_token, masterKeyHex),
            encrypted_refresh_token: nextRefresh,
            key_fingerprint: fingerprint(tokenData.access_token),
            expires_at: nextExpiresAt,
            updated_at: new Date(nowMs).toISOString(),
          }),
        },
      )
      if (!patchRes.ok) {
        summary.failed += 1
        continue
      }
      summary.refreshed += 1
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
        void runTick().catch((err) => console.error("[osiris-oauth-refresh] error:", err.message))
      }, intervalMs)
    })
    .catch((err) => {
      console.error("[osiris-oauth-refresh] fatal:", err.message)
      process.exit(1)
    })
}
