import { test } from "node:test"
import assert from "node:assert/strict"
import { registerHooks } from "node:module"

// Keep session checks, request validation and service boundaries intact.
// Stub the database and the upstream session endpoint in this test process.
const database = new URL("../lib/neon/database.ts", import.meta.url).href
const fixture = "data:text/javascript," + encodeURIComponent(`
  export { StorageError } from "${database}"
  export const db = {}
  export const transact = (actor, work) => work({ query: (sql, params) => db.query(actor, sql, params) })
  export const workspaceClientForRequest = () => { db.legacy++; throw new Error("legacy") }
`)
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/server") return next("next/server.js", context)
    if (specifier === "server-only") return { shortCircuit: true, url: "data:text/javascript,export{}" }
    if (specifier === "@/lib/neon/database" || specifier.endsWith("osiris-hosted-workspace/session") ||
        (context.parentURL?.includes("/lib/neon/") && /^\.\/database(?:\.ts)?$/.test(specifier))) {
      return { shortCircuit: true, url: fixture }
    }
    if (specifier.startsWith("@/")) return next(new URL("../" + specifier.slice(2) + ".ts", import.meta.url).href, context)
    if (specifier.startsWith(".") && context.parentURL?.includes("/lib/neon/") && !/\.[a-z]+$/.test(specifier)) {
      return next(specifier + ".ts", context)
    }
    return next(specifier, context)
  },
})
const [presence, live] = await Promise.all([
  import("../app/api/osiris/presence/route.ts"), import("../app/api/osiris/cli/live/route.ts"),
]).finally(() => hooks.deregister())
const { db } = await import(fixture)
const owner = crypto.randomUUID(), orgId = crypto.randomUUID(), runId = crypto.randomUUID()
const origin = "https://example.test", cookie = "__Host-horus-neon=fixture"
const heartbeat = { action: "heartbeat", orgId, leaseId: crypto.randomUUID(), activeFile: "bell.dna", cursorLine: 3,
  editingPatch: false, projectId: null }
const post = (body, headers = {}) => presence.POST(new Request(origin, {
  method: "POST", headers: { origin, cookie, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
}))
const get = (suffix = "") => live.GET(new Request(origin + "/?orgId=" + orgId + "&runId=" + runId + suffix, { headers: { cookie } }))

test.beforeEach(t => {
  const flags = { QAL_IDENTITY_BACKEND: "neon", NEON_AUTH_BASE_URL: "https://fixture.neon.tech/db/auth", FF_NEON_WRITE: "1" }
  for (const [name, value] of Object.entries(flags)) {
    const prior = process.env[name]
    process.env[name] = value
    t.after(() => { if (prior === undefined) delete process.env[name]; else process.env[name] = prior })
  }
  Object.assign(db, { calls: [], allowed: true, legacy: 0 })
  t.mock.method(globalThis, "fetch", async url => {
    assert.equal(url, flags.NEON_AUTH_BASE_URL + "/get-session?disableCookieCache=true&disableRefresh=true")
    return Response.json({
      user: { id: owner, emailVerified: true, email: "member@example.test" },
      session: { userId: owner, expiresAt: new Date(Date.now() + 60000).toISOString() },
    })
  })
  db.query = (actor, sql, args) => {
    assert.equal(actor.userId, owner)
    if (sql.includes("from qal.organization_members")) return { rows: [{ org_id: orgId, role: "member" }] }
    assert.deepEqual(actor.memberships, { [orgId]: "member" })
    if (sql.includes("qal.service_member")) return { rows: db.allowed ? [{ role: "member" }] : [] }
    db.calls.push({ sql, args })
    return { rowCount: 1, rows: [] }
  }
  t.after(() => assert.equal(db.legacy, 0))
})

test("presence rejects unknown fields, paths, unverified cookies, cross-origin and stale membership", async () => {
  assert.equal((await post(heartbeat, { cookie: "" })).status, 401)
  assert.equal((await post(heartbeat, { origin: "https://other.invalid" })).status, 403)
  for (const patch of [{ userId: owner }, { source: "private" }, { activeFile: "/private/bell.dna" }, { cursorLine: 0 }]) {
    assert.equal((await post({ ...heartbeat, ...patch })).status, 400)
  }
  db.allowed = false
  assert.equal((await post(heartbeat)).status, 403)
  assert.equal(db.calls.length, 0)
})

test("presence uses short actor-bound leases, excludes stale peers and supports explicit leave", async () => {
  const response = await post(heartbeat)
  assert.equal(response.status, 200)
  assert.match(response.headers.get("cache-control"), /no-store/)
  assert.deepEqual(await response.json(), { peers: [] })
  const write = db.calls.find(call => call.sql.includes("insert into"))
  assert.match(write.sql, /qal\.actor\(\)/)
  assert.deepEqual(write.args, [orgId, null, heartbeat.leaseId, "bell.dna", 3, false])
  assert.match(db.calls.at(-1).sql, /seen_at>=now\(\)-interval '45 seconds'/)
  assert.equal((await post({ action: "leave", orgId, leaseId: heartbeat.leaseId })).status, 200)
  assert.match(db.calls.at(-1).sql, /user_id=qal.actor\(\) and lease_id=\$2/)
})

test("CLI status requires a single org and run ID and returns only personal committed output", async () => {
  assert.equal((await get("&runId=" + runId)).status, 400)
  db.allowed = false
  assert.equal((await get()).status, 403)
  assert.equal(db.calls.length, 0)
  db.allowed = true
  const response = await get()
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { run: null })
  assert.deepEqual(db.calls[0].args, [orgId, runId])
  assert.match(db.calls[0].sql, /r\.org_id=\$1 and r\.id=\$2 and r\.actor_id=qal.actor\(\)/)
  assert.match(db.calls[0].sql, /join qal.horus_memberships/)
})
