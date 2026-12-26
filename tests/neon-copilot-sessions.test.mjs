import { readFileSync } from "node:fs"
import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { test } from "node:test"

// Exercise the actual route, Neon session gate, membership resolution and
// session storage. Only the auth transport and SQL connection are fixtures.
const database = new URL("../lib/neon/database.ts", import.meta.url).href
const fixture = "data:text/javascript," + encodeURIComponent(`
  export { StorageError } from "${database}"
  export const db = {}
  export const transact = async (actor, run) => run({query: (sql, params) => db.query(actor, sql, params)})
  export const workspaceClient = () => { db.legacy++; return null }
  export const workspaceClientForRequest = () => { db.legacy++; return null }
`)
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/server") return next("next/server.js", context)
    if (specifier === "server-only") return { shortCircuit: true, url: "data:text/javascript,export{}" }
    if (specifier === "@/lib/neon/database" || specifier.endsWith("osiris-hosted-workspace/session")
      || (context.parentURL?.includes("/lib/neon/") && /^\.\/database(?:\.ts)?$/.test(specifier))) {
      return { shortCircuit: true, url: fixture }
    }
    if (specifier.startsWith("@/")) return next(new URL("../" + specifier.slice(2) + ".ts", import.meta.url).href, context)
    if (specifier.startsWith(".") && context.parentURL?.includes("/lib/") && !context.parentURL.includes("/node_modules/")
        && !/\.[a-z]+$/.test(specifier)) return next(specifier + ".ts", context)
    return next(specifier, context)
  },
})
const route = await import("../app/api/osiris/copilot/sessions/route.ts").finally(() => hooks.deregister())
const { db } = await import(fixture)
const owner = crypto.randomUUID(), orgId = crypto.randomUUID(), workspaceId = crypto.randomUUID()
const id = crypto.randomUUID(), sibling = crypto.randomUUID(), scope = { orgId, workspaceId }
const query = new URLSearchParams(scope).toString()
const origin = "https://example.test"
const url = origin + "/api/osiris/copilot/sessions"
const invoke = (method, body, params = method === "GET" ? query : "", headers = {}) =>
  route[method](new Request(url + (params ? "?" + params : ""), {
    method, headers: { origin, cookie: "__Host-horus-neon=fixture", "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }))

test.beforeEach(t => {
  const env = { NEON_AUTH_BASE_URL: "https://fixture.neon.tech/db/auth", QAL_IDENTITY_BACKEND: "neon" }
  for (const [key, value] of Object.entries(env)) {
    const prior = process.env[key]
    process.env[key] = value
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior })
  }
  t.mock.method(globalThis, "fetch", async target => {
    assert.equal(target, env.NEON_AUTH_BASE_URL + "/get-session?disableCookieCache=true&disableRefresh=true")
    return Response.json({
      user: { id: owner, emailVerified: true },
      session: { userId: owner, expiresAt: new Date(Date.now() + 60_000).toISOString() },
    })
  })
  Object.assign(db, { legacy: 0, calls: [], orgRole: "member", wsRole: "member", sso: false, revoked: false, wsExists: true })
  db.query = (actor, sql, args) => {
    assert.equal(actor.userId, owner)
    const q = sql.replace(/\s+/g, " ").trim()
    db.calls.push({ q, args })
    if (q.includes("from qal.horus_memberships")) {
      if ((args[0] && args[0] !== orgId) || (args[1] && args[1] !== workspaceId)) return { rows: [] }
      return { rows: [{ user_id: owner, org_id: orgId, workspace_id: workspaceId, role: db.wsRole }] }
    }
    if (q.includes("from qal.organization_members")) return { rows: [{ org_id: orgId, role: db.orgRole }] }
    assert.deepEqual(actor.memberships, { [orgId]: db.orgRole })
    if (q.includes("from qal.workspaces")) {
      assert.deepEqual(args, [orgId, workspaceId])
      return { rows: db.wsExists ? [{ id: workspaceId }] : [] }
    }
    if (q.includes("from qal.organizations")) return { rows: [{ sso_enforced: db.sso }] }
    if (q.startsWith("select id from qal.projects")) {
      assert.deepEqual(args.slice(0, 2), [orgId, workspaceId])
      return { rows: args[2] === id ? [{ id }] : [] }
    }
    if (q.startsWith("insert into qal.copilot_sessions")) {
      assert.deepEqual(args, [orgId, workspaceId, id, "Draft", owner])
      return { rows: [{ id, created_by: owner }] }
    }
    if (q.startsWith("insert into qal.copilot_messages")) {
      assert.deepEqual(args, [orgId, id, message.content, owner])
      assert.match(q, /'user'/)
      return { rows: [{ id, session_id: id, content: message.content, created_by: owner }] }
    }
    assert.deepEqual(args.slice(0, 3), [orgId, workspaceId, owner])
    assert.match(q, /created_by=\$3/)
    if (q.includes("limit 30")) return { rows: [{ id, created_by: owner }] }
    if (q.includes("limit 200")) return { rows: [{ role: "assistant", content: "Previous turn" }] }
    if (q.startsWith("select id from qal.copilot_sessions") || q.startsWith("update qal.copilot_sessions"))
      return { rows: args[3] === id ? [{ id }] : [] }
    assert.fail(q)
  }
  t.after(() => assert.equal(db.legacy, 0))
})

const create = { ...scope, action: "create_session", projectId: id, title: "Draft" }
const message = { action: "append_message", orgId, sessionId: id, role: "user", content: "Explain this gate.", toolCalls: [] }

test("Neon reads scoped sessions and historic turns and appends under the authenticated owner", async () => {
  const list = await invoke("GET", undefined, query + "&sessionId=" + id)
  assert.equal(list.status, 200)
  assert.deepEqual(await list.json(), { ok: true, sessions: [{ id, created_by: owner }],
    messages: [{ role: "assistant", content: "Previous turn" }] })
  assert.equal((await invoke("POST", create)).status, 201)
  const sent = await invoke("POST", message)
  assert.equal(sent.status, 201)
  assert.equal((await sent.json()).message.created_by, owner)
  assert.match(db.calls.at(-2).q, /^update qal.copilot_sessions/)
})

test("missing ownership, foreign scope and project mismatch cannot produce a message", async () => {
  assert.equal((await invoke("GET", undefined, query + "&sessionId=" + sibling)).status, 404)
  assert.equal((await invoke("POST", { ...message, sessionId: sibling })).status, 404)
  assert.equal((await invoke("POST", { ...message, orgId: sibling })).status, 403)
  assert.equal((await invoke("POST", { ...create, workspaceId: sibling })).status, 403)
  assert.equal((await invoke("POST", { ...create, projectId: sibling })).status, 404)
  assert.ok(!db.calls.some(({ q }) => q.startsWith("insert ")))
})

test("viewer, SSO, role spoofing, ambiguous query, and cross-origin requests fail before writes", async () => {
  for (const body of [{ ...create, created_by: sibling }, { ...message, role: "assistant" },
    { ...message, role: "tool" }, { ...message, toolCalls: [{ name: "fake" }] }]) {
    assert.equal((await invoke("POST", body)).status, 400)
  }
  assert.equal((await invoke("POST", message, "", { origin: "https://other.example" })).status, 403)
  assert.equal((await invoke("GET", undefined, query + "&orgId=" + orgId)).status, 400)
  db.wsRole = "viewer"
  assert.equal((await invoke("GET")).status, 200)
  assert.equal((await invoke("POST", create)).status, 403)
  db.wsRole = "member"
  db.orgRole = "viewer"
  assert.equal((await invoke("POST", message)).status, 403)
  db.orgRole = "member"
  db.sso = true
  assert.equal((await invoke("GET")).status, 403)
  assert.equal((await invoke("POST", create)).status, 403)
  assert.ok(db.calls.every(({ q }) => q.startsWith("select ")))
})

test("session policy only grants column-scoped app writes and checks the current workspace writer", () => {
  const sql = readFileSync(new URL("../db/migrations/010_session_writes.sql", import.meta.url), "utf8")
  const grants = sql.match(/grant [^;]+;/g)
  assert.equal(grants.length, 2)
  assert.match(grants[0], /update \(updated_at\)\s+on qal\.copilot_sessions to qal_app/)
  assert.match(grants[1], /insert \(org_id, session_id, role, content, created_by\)\s+on qal\.copilot_messages to qal_app/)
  assert.match(sql, /role='user' and created_by=qal.actor\(\)/)
  assert.equal(sql.match(/qal\.horus_memberships/g).length, 3)
})
