import { test } from "node:test"
import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { tick } from "../infra/workers/neon/oauth.mjs"
import { encryptSecret, decryptSecret, secretFingerprint } from "../lib/osiris/vault-crypto.ts"

const master = randomBytes(32).toString("hex")
const env = {
  QAL_IDENTITY_BACKEND: "neon", OSIRIS_VAULT_MASTER_KEY: master,
  GITHUB_CLIENT_ID: "fixture", GITHUB_CLIENT_SECRET: "fixture",
  ZENODO_OAUTH_CLIENT_ID: "fixture", ZENODO_OAUTH_CLIENT_SECRET: "fixture",
}
const nowMs = Date.parse("2026-12-25T12:00:00Z")
const github = { id: randomUUID(), provider: "github" }
const zenodo = { id: randomUUID(), provider: "zenodo" }
const prior = encryptSecret("old-token", master)
const noRequests = () => assert.fail("unexpected token request")

function database({ due = [], unsafe = false, cipher = prior, saved = true, commit = "COMMIT" } = {}) {
  const statements = []
  const rotations = []
  return {
    statements, rotations,
    async query(sql, values) {
      statements.push(sql)
      if (sql.includes("from pg_roles p")) return { rows: [{ unsafe }] }
      if (sql.includes("qal.oauth_due")) {
        assert.deepEqual(values, ["2026-12-25T12:15:00.000Z"])
        return { rows: due }
      }
      if (sql.includes("qal.oauth_claim")) return { rows: [{ cipher }] }
      if (sql.includes("qal.oauth_rotate")) {
        rotations.push(values)
        return { rows: [{ ok: saved }] }
      }
      if (sql === "commit") return { command: commit }
      assert.match(sql, /^(begin|rollback|set local )/)
    },
  }
}

test("OAuth only uses a restricted Neon login, checks each transaction and refuses aborted commits", async () => {
  const db = database({ unsafe: true })
  await assert.rejects(tick(db, { env: {}, nowMs, fetchImpl: noRequests }), /identity/)
  assert.equal(db.statements.length, 0)
  await assert.rejects(tick(db, { env, nowMs, fetchImpl: noRequests }), /Unsafe/)
  assert.equal(db.statements.at(-1), "rollback")
  assert.equal(db.statements.some(s => s.includes("oauth_due")), false)
  await assert.rejects(tick(database({ commit: "ROLLBACK" }), { env, nowMs, fetchImpl: noRequests }), /aborted/)
})

test("OAuth counts actual due rows without claiming tokens for unconfigured providers", async () => {
  const db = database({ due: [github, zenodo] })
  const result = await tick(db, { env: { ...env, OSIRIS_VAULT_MASTER_KEY: "" }, nowMs, fetchImpl: noRequests })
  assert.deepEqual(result, { checked: 2, refreshed: 0, failed: 0, skipped: 2, configuredProviders: 0, missingCredentials: 2 })
  assert.equal(db.statements.some(s => s.includes("oauth_claim")), false)
  const absent = { ...env, GITHUB_CLIENT_SECRET: undefined }
  const idle = await tick(database(), { env: absent, nowMs, fetchImpl: noRequests })
  assert.deepEqual(idle, { checked: 0, refreshed: 0, failed: 0, skipped: 0, configuredProviders: 1, missingCredentials: 0 })
  const locked = await tick(database({ due: [github, zenodo], cipher: null }), { env: absent, nowMs, fetchImpl: noRequests })
  assert.deepEqual(locked, { checked: 2, refreshed: 0, failed: 0, skipped: 2, configuredProviders: 1, missingCredentials: 1 })
})

test("OAuth reuses encrypted refresh tokens when omitted and atomically submits rotated pairs", async () => {
  const db = database({ due: [github, zenodo] })
  const urls = []
  const result = await tick(db, { env, nowMs, fetchImpl: async (url, init) => {
    urls.push(url)
    assert.equal(init.method, "POST")
    assert.equal(init.redirect, "error")
    assert.match(init.headers["User-Agent"], /^OSIRIS-Quantum-IDE/)
    assert.equal(init.body.get("refresh_token"), "old-token")
    assert.equal(init.body.get("grant_type"), "refresh_token")
    return Response.json({ access_token: "new-access", expires_in: 3600, ...(urls.length === 1 ? { refresh_token: "new-refresh" } : {}) })
  } })
  assert.deepEqual(urls, ["https://github.com/login/oauth/access_token", "https://zenodo.org/oauth/token"])
  assert.deepEqual(result, { checked: 2, refreshed: 2, skipped: 0, failed: 0, configuredProviders: 2, missingCredentials: 0 })
  assert.equal(db.statements.filter(s => s === "set local role qal_oauth_refresh").length, 3)
  assert.equal(db.statements.filter(s => s === "commit").length, 3)
  const [first, second] = db.rotations
  assert.deepEqual(first.slice(0,3), [github.id, github.provider, prior])
  assert.equal(decryptSecret(first[3], master), "new-access")
  assert.equal(decryptSecret(first[4], master), "new-refresh")
  assert.equal(first[5], secretFingerprint("new-access"))
  assert.equal(first[6], "2026-12-25T13:00:00.000Z")
  assert.equal(second[4], prior)
  assert.notEqual(second[3], first[3])
})

test("OAuth rejects failed exchanges and stale compare-and-swap without leaking token details", async () => {
  const db = database({ due: [github, zenodo], saved: false })
  const result = await tick(db, { env, nowMs, fetchImpl: async url => {
    if (url.startsWith("https://github.com/")) throw new Error("secret details")
    return Response.json({ access_token: "temporary-token", expires_in: 3600 })
  } })
  assert.equal(db.statements.filter(s => s === "rollback").length, 1)
  assert.equal(db.rotations.length, 1)
  assert.deepEqual(result, { checked: 2, refreshed: 0, skipped: 0, failed: 2, configuredProviders: 2, missingCredentials: 0 })
})

test("OAuth defers due records beyond the Vercel deadline without claiming them", async () => {
  const db = database({ due: [github] })
  const result = await tick(db, { env, nowMs, deadline: 0, fetchImpl: noRequests })
  assert.deepEqual(result, { checked: 1, refreshed: 0, failed: 0, skipped: 1, configuredProviders: 2, missingCredentials: 0 })
  assert.equal(db.statements.some(s => s.includes("oauth_claim")), false)
})
