import { test } from "node:test"
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { Client } from "pg"
import { POST } from "../app/api/horus/workers/oauth/route.ts"
import { tick, oauthSummary } from "../infra/workers/neon/oauth-trigger.mjs"

const secret = randomBytes(32).toString("hex")
const url = "https://www.quantumagentlab.com/api/horus/workers/oauth"
const headers = { Authorization: `Bearer ${secret}` }
const idle = { checked: 0, refreshed: 0, skipped: 0, failed: 0, configuredProviders: 0, missingCredentials: 0 }

function configure(t) {
  const before = process.env
  process.env = {
    QAL_IDENTITY_BACKEND: "neon", QAL_OAUTH_WORKER_SECRET: secret,
    NEON_OAUTH_REFRESH_DATABASE_URL: "postgresql://worker:fixture@ep-demo-pooler.example.neon.tech/quantum_lab",
  }
  t.after(() => { process.env = before })
}

test("OAuth route rejects user sessions, invalid bearer, parameters and legacy backend before opening a connection", async t => {
  configure(t)
  const connect = t.mock.method(Client.prototype, "connect", async () => assert.fail("unexpected connection"))
  for (const authorization of [undefined, "Bearer invalid", `Bearer ${randomBytes(32).toString("hex")}`, `Bearer ${secret} extra`]) {
    const request = new Request(url, { method: "POST", headers: { authorization, cookie: "session=fixture" } })
    assert.equal((await POST(request)).status, 401)
  }
  assert.equal((await POST(new Request(url+"?provider=zenodo", {method: "POST", headers}))).status, 400)
  assert.equal((await POST(new Request(url, {method: "POST", headers, body: "{}"}))).status, 400)
  process.env.QAL_IDENTITY_BACKEND = "legacy"
  assert.equal((await POST(new Request(url, {method: "POST", headers}))).status, 503)
  delete process.env.QAL_OAUTH_WORKER_SECRET
  assert.equal((await POST(new Request(url, {method: "POST", headers}))).status, 401)
  assert.equal(connect.mock.callCount(), 0)
})

test("Neon pulse to Vercel accepts only a fixed URL and returns aggregate counts from a restricted transaction", async t => {
  configure(t)
  const connect = t.mock.method(Client.prototype, "connect", async () => {})
  const end = t.mock.method(Client.prototype, "end", async () => {})
  const queries = []
  t.mock.method(Client.prototype, "query", async sql => {
    queries.push(sql)
    if (sql.includes("from pg_roles p")) return { rows: [{ unsafe: false }] }
    if (sql.includes("qal.oauth_due")) return { rows: [] }
    if (sql === "commit") return { command: "COMMIT" }
    assert.match(sql, /^(begin|set local )/)
  })
  t.mock.method(globalThis, "fetch", async (target, init) => {
    assert.equal(target, url)
    assert.equal(init.method, "POST")
    assert.equal(init.redirect, "error")
    assert.equal(init.credentials, "omit")
    assert.equal(init.body, undefined)
    const response = await POST(new Request(target, init))
    assert.equal(response.headers.get("cache-control"), "private, no-store")
    return response
  })
  assert.deepEqual(await tick(), idle)
  assert(queries.includes("set local role qal_oauth_refresh"))
  assert.equal(connect.mock.callCount(), 1)
  assert.equal(end.mock.callCount(), 1)
  process.env.NEON_OAUTH_REFRESH_DATABASE_URL = "postgresql://worker:fixture@fake.invalid/db"
  await assert.rejects(tick(), /unavailable/)
  assert.equal(connect.mock.callCount(), 1)
})

test("OAuth trigger rejects bad counts, extra fields, redirects, error pages and credential leaks", async t => {
  configure(t)
  for (const bad of [
    { ...idle, detail: "private" }, { ...idle, checked: 1 }, { ...idle, configuredProviders: 3 },
    { ...idle, missingCredentials: 1 }, { ...idle, skipped: -1 }, { ...idle, checked: 51, skipped: 51 },
    { ...idle, failed: "0" }, { ...idle, refreshed: 0.5 }, [], null,
  ]) assert.throws(() => oauthSummary(bad), /Invalid/)
  const request = t.mock.method(globalThis, "fetch", async () => Response.json({ ...idle, detail: "private" }))
  await assert.rejects(tick(), { message: "OAuth worker unavailable" })
  request.mock.mockImplementation(async () => new Response("private", { status: 302 }))
  await assert.rejects(tick(), { message: "OAuth worker unavailable" })
  request.mock.mockImplementation(async () => new Response(JSON.stringify(idle)))
  await assert.rejects(tick(), { message: "OAuth worker unavailable" })
  delete process.env.QAL_OAUTH_WORKER_SECRET
  await assert.rejects(tick(), /unconfigured/)
  assert.equal(request.mock.callCount(), 3)
})
