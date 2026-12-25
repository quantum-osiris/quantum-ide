// Opt-in production build check. No HTTP handler, simulated login, or execution.
// The short-lived operator login sees a scoped view of encrypted envelopes.
// It is never a migration role, the app login or a member of qal_app.
import { pathToFileURL } from "node:url"

export function enabled(env, now = Date.now()) {
  const left = Number(env.HORUS_PREFLIGHT_UNTIL) - now
  return env.VERCEL_ENV === "production" && env.VERCEL_GIT_COMMIT_REF === "main"
    && env.HORUS_BACKEND_CHECKS === "1" && !!env.HORUS_PREFLIGHT_URL
    && left > 0 && left <= 3600000
}

export async function preflight(env, log = console.log, send = fetch) {
  if (!enabled(env)) return
  const { pgConfig, transact } = await import("../lib/neon/database.ts")
  const { probeProvider } = await import("../lib/horus/backends.ts")
  const { decryptSecret } = await import("../lib/osiris/vault-crypto.ts")
  const { Client } = await import("pg")
  const app = pgConfig(env.NEON_DATABASE_URL)
  const operator = pgConfig(env.HORUS_PREFLIGHT_URL)
  if (operator.host !== app.host || operator.database !== app.database || operator.user !== "qal_preflight"
      || app.user === operator.user || !env.HORUS_VAULT_OWNER_ID
      || env.HORUS_VAULT_OWNER_ID !== env.HORUS_OPENQUANTUM_OWNER_ID
      || env.HORUS_VAULT_OWNER_ID !== env.HORUS_BLUEQUBIT_OWNER_ID) throw Error()
  await transact({userId: "00000000-0000-0000-0000-000000000000", memberships: {}}, async tx => {
    const { rows: [r] } = await tx.query(`select current_user='qal_app' as scoped,
      qal.horus_login_subject('nobody@invalid.invalid') is null as denied,
      not exists(select from qal.horus_memberships) as isolated,
      not has_schema_privilege('qal_transition','usage') as private`)
    if (!r.scoped || !r.denied || !r.isolated || !r.private) throw Error()
  })
  log("HORUS_CHECK pooled_tls_rls=ok")
  const client = new Client(operator)
  const sealed = new Map()
  try {
    await client.connect()
    const { rows } = await client.query(`select provider, encrypted_access_token from qal_preflight.credentials
        where neon_id=$1 and org_id=$2 and workspace_id=$3
          and current_user='qal_preflight' and not pg_has_role(current_user,'qal_app','MEMBER')
          and not pg_has_role(current_user,'qal_import','MEMBER')`,
      [env.HORUS_VAULT_OWNER_ID, env.HORUS_BACKEND_ORG_ID, env.HORUS_BACKEND_WORKSPACE_ID])
    for (const row of rows) sealed.set(row.provider, row.encrypted_access_token)
    if (rows.length !== 2 || !sealed.has("ibm_quantum") || !sealed.has("bluequbit")) throw Error()
  } finally { await client.end() }

  await Promise.all(["open_quantum", "bluequbit", "ibm_quantum"].map(async provider => {
    const statuses = []
    const result = await probeProvider(provider, env, async (url, options) => {
      const response = await send(url, options)
      statuses.push(response.status)
      return response
    }, name => decryptSecret(sealed.get(name), env.OSIRIS_VAULT_MASTER_KEY?.trim()))
    const body = await result.json()
    const ok = result.ok && body.connectionChecked === true && body.executionEnabled === false && body.hardware === false
    // Only bounded HTTP status codes and counts, never provider messages or job history.
    log("HORUS_CHECK " + provider + " metadata=" + (ok ? "ok" : "unavailable")
      + " http=" + statuses.join(",") + " matched=" + (body.listedTargets?.length ?? body.counts?.onlineAndAccepting ?? 0))
  }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await preflight(process.env) }
  catch {
    console.error("HORUS_CHECK failed to verify production storage or envelope scope")
    process.exitCode = 1
  }
}
