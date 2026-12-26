// Disposable loopback fixture only. All OAuth exchanges stay in-process.
import { strict as assert } from "node:assert"
import { randomBytes } from "node:crypto"
import { Client } from "pg"
import { tick } from "../infra/workers/neon/oauth.mjs"
import { encryptSecret, decryptSecret } from "../lib/osiris/vault-crypto.ts"

export async function checkNeonFunctionOAuth({ db, port, org, owner }) {
  const query = (sql, params) => db.query(sql, params)
  const password = randomBytes(24).toString("hex")
  const worker = new Client({ host: "127.0.0.1", port, user: "oauth_login", password, database: "postgres", ssl: false })
  const master = randomBytes(32).toString("hex")
  const env = {
    QAL_IDENTITY_BACKEND: "neon", OSIRIS_VAULT_MASTER_KEY: master,
    ZENODO_CLIENT_ID: "fixture", ZENODO_CLIENT_SECRET: "fixture",
  }
  let calls = 0
  const options = { env, fetchImpl: async (url, init) => {
    ++calls
    assert.equal(url, "https://zenodo.org/oauth/token")
    assert.equal(init.body.get("refresh_token"), "initial")
    return Response.json({ access_token: "latest", refresh_token: "paired", expires_in: 3600 })
  } }

  await query("reset role")
  await query(`create role oauth_login login noinherit password '${password}'; grant qal_oauth_refresh to oauth_login`)
  await worker.connect()
  try {
    await assert.rejects(tick(db, options), /Unsafe/)
    await assert.rejects(worker.query("select * from qal.tenant_provider_secrets"), { code: "42501" })
    const { rows: [{ id }] } = await query(`insert into qal.tenant_provider_secrets(
      org_id,provider,auth_kind,encrypted_access_token,encrypted_refresh_token,expires_at,connected_by)
      values ($1,'zenodo','oauth',$2,$3,now()+interval '10 minutes',$4) returning id`,
    [org, encryptSecret("old", master), encryptSecret("initial", master), owner])
    await query("begin")
    try {
      await query("select id from qal.tenant_provider_secrets where id=$1 for update", [id])
      assert.equal((await tick(worker, options)).skipped, 1)
      assert.equal(calls, 0)
    } finally {
      await query("rollback")
    }
    assert.equal((await tick(worker, options)).refreshed, 1)
    const { rows: [stored] } = await query("select * from qal.tenant_provider_secrets where id=$1", [id])
    assert.equal(decryptSecret(stored.encrypted_access_token, master), "latest")
    assert.equal(decryptSecret(stored.encrypted_refresh_token, master), "paired")
    assert.equal((await tick(worker, options)).checked, 0)
    await query("update qal.tenant_provider_secrets set revoked_at=now(),expires_at=now() where id=$1", [id])
    assert.equal((await tick(worker, options)).checked, 0)
    await query("update qal.tenant_provider_secrets set revoked_at=null,auth_kind='api_key' where id=$1", [id])
    assert.equal((await tick(worker, options)).checked, 0)
    assert.equal(calls, 1)
    console.log("PASS [FIXTURE] OAuth role isolation, locked claim, atomic encrypted refresh and revoked/API key exclusions")
  } finally {
    await worker.end()
  }
}
