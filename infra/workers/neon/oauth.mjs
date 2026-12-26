// Shared with the standalone worker. The Neon Function takes a dedicated,
// connected pg.Client and never receives the web or legacy service credentials.
import { decryptSecret, encryptSecret, secretFingerprint } from "../../../lib/osiris/vault-crypto.ts"
import {
  OAUTH_PROVIDER_IDS, OAUTH_PROVIDERS, OSIRIS_HTTP_USER_AGENT, resolveOAuthClientCredentials,
} from "../../../lib/osiris/oauth-providers.ts"

export async function withDueOAuthRows(db, cutoff, run) {
  async function transaction(operation) {
    await db.query("begin")
    try {
      const { rows } = await db.query(
        `select session_user<>current_user or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication
         or exists (select 1 from pg_roles r where r.rolname in
            ('qal_import','qal_app','qal_worker','qal_bq_worker','qal_verifier','neon_superuser',
            'pg_read_all_data','pg_write_all_data','pg_execute_server_program','pg_read_server_files','pg_write_server_files')
            and pg_has_role(current_user,r.oid,'member'))
         or exists (select 1 from pg_namespace where nspname in ('qal','qal_bq','qal_transition') and nspowner=p.oid)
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
  return run(rows, (row, exchange) => transaction(async () => {
    const [claim] = (await db.query("select qal.oauth_claim($1,$2,$3) as cipher", [row.id, row.provider, cutoff])).rows
    if (!claim?.cipher) return "skipped"
    const patch = await exchange(claim.cipher)
    const [saved] = (await db.query("select qal.oauth_rotate($1,$2,$3,$4,$5,$6,$7) as ok", [
      row.id, row.provider, claim.cipher, patch.encrypted_access_token, patch.encrypted_refresh_token,
      patch.key_fingerprint, patch.expires_at,
    ])).rows
    return saved?.ok === true ? "refreshed" : "failed"
  }))
}

// One lock per exchange, so concurrent invocations skip a busy or revoked row.
// A missing vault or client must never cause a claim or a provider request.
export async function processOAuthRows(rows, rotate, {
  env, masterKeyHex, nowMs, fetchImpl, headers = { "User-Agent": OSIRIS_HTTP_USER_AGENT },
  reportConfiguration = false, deadline = Infinity,
}) {
  if (!Array.isArray(rows)) throw new Error("Invalid OAuth row set")
  const clients = new Map()
  if (/^[a-f0-9]{64}$/i.test(masterKeyHex ?? "")) {
    for (const provider of OAUTH_PROVIDER_IDS) {
      const client = resolveOAuthClientCredentials(provider, env)
      if (client.clientId && client.clientSecret) clients.set(provider, client)
    }
  }
  const summary = { checked: rows.length, refreshed: 0, skipped: 0, failed: 0 }
  let missingCredentials = 0
  for (const row of rows) {
    const client = clients.get(row.provider)
    if (!client) {
      summary.skipped++
      missingCredentials++
      continue
    }
    if (Date.now() >= deadline) {
      summary.skipped++
      continue
    }
    const { clientId, clientSecret } = client
    const cfg = OAUTH_PROVIDERS[row.provider]
    try {
      const outcome = await rotate(row, async prior => {
        const refreshToken = decryptSecret(prior, masterKeyHex)
        const tokenRes = await fetchImpl(cfg.tokenUrl, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
          headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
            ...headers,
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
            ? encryptSecret(tokenData.refresh_token, masterKeyHex)
            : prior

        const nextExpiresAt =
          typeof tokenData.expires_in === "number"
            ? new Date(nowMs + tokenData.expires_in * 1000).toISOString()
            : null

        return {
          encrypted_access_token: encryptSecret(tokenData.access_token, masterKeyHex),
          encrypted_refresh_token: nextRefresh,
          key_fingerprint: secretFingerprint(tokenData.access_token),
          expires_at: nextExpiresAt,
          updated_at: new Date(nowMs).toISOString(),
        }
      })
      summary[outcome] += 1
    } catch {
      summary.failed += 1
    }
  }

  return reportConfiguration
    ? { ...summary, configuredProviders: clients.size, missingCredentials }
    : summary
}

export async function tick(sql, { env = process.env, nowMs = Date.now(), fetchImpl = fetch, deadline = Infinity } = {}) {
  if (env.QAL_IDENTITY_BACKEND !== "neon") throw new Error("Neon identity required")
  const cutoff = new Date(nowMs + 15 * 60 * 1000).toISOString()
  return withDueOAuthRows(sql, cutoff, (rows, rotate) => processOAuthRows(rows, rotate, {
    env, nowMs, fetchImpl, masterKeyHex: env.OSIRIS_VAULT_MASTER_KEY?.trim(), reportConfiguration: true, deadline,
  }))
}
