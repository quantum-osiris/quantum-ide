import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { test } from "node:test"

// Exercise the actual route, Neon session gate, membership resolution and
// revision writer. Only the auth transport and SQL connection are fixtures.
const database = new URL("../lib/neon/database.ts", import.meta.url).href
const fixture = "data:text/javascript," + encodeURIComponent(`
  export { StorageError } from "${database}"
  export const db = {}
  export const transact = async (actor, run) => run({query: (sql, params) => db.query(actor, sql, params)})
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
const route = await import("../app/api/osiris/projects/route.ts").finally(() => hooks.deregister())
const { db } = await import(fixture)
const owner = crypto.randomUUID(), orgId = crypto.randomUUID(), workspaceId = crypto.randomUUID()
const id = crypto.randomUUID(), sibling = crypto.randomUUID(), scope = { orgId, workspaceId }
const query = new URLSearchParams(scope).toString()
const origin = "https://example.test"
const url = origin + "/api/osiris/projects"
const source = "OPENQASM 3.0; qubit[200] q; x q[199];"
const create = { name: "Draft", language: "openqasm3", sourceCode: source }
const update = { projectId: id, expectedRevision: 4, sourceCode: source }
const project = { id, org_id: orgId, workspace_id: workspaceId, source_code: source, name: "Draft", revision: 4 }
const invoke = (method, body, params = method === "GET" ? query : "", headers = {}) =>
  route[method](new Request(url + (params ? "?" + params : ""), {
    method, headers: { origin, cookie: "__Host-horus-neon=fixture", "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }))

test.beforeEach(t => {
  const env = { NEON_AUTH_BASE_URL: "https://fixture.neon.tech/db/auth", QAL_IDENTITY_BACKEND: "neon", FF_NEON_WRITE: "1" }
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
  Object.assign(db, { legacy: 0, expectedLegacy: 0, calls: [], orgRole: "member", wsRole: "member", sso: false, revoked: false, wsExists: true })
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
    if (q.includes("from qal.organizations")) {
      assert.deepEqual(args, [orgId, workspaceId, db.orgRole, db.wsRole])
      return { rows: db.revoked ? [] : [{ sso_enforced: db.sso }] }
    }
    if (q.startsWith("select to_jsonb(p)")) {
      assert.match(q, /where org_id=\$1 and workspace_id=\$2 and not archived order by updated_at desc,id limit 50/)
      assert.deepEqual(args, [orgId, workspaceId])
      return { rows: [{ project }] }
    }
    if (q.startsWith("select id from qal.projects")) {
      assert.match(q, /id=\$1 and org_id=\$2 and workspace_id=\$3 for update/)
      return { rows: args[0] === id && args[1] === orgId && args[2] === workspaceId ? [{ id }] : [] }
    }
    if (q.startsWith("select org_id from qal.projects")) return { rows: [{ org_id: orgId }] }
    if (q.includes("pg_advisory") || q.includes("qal.requests")) return { rows: [] }
    if (q.startsWith("insert into qal.projects")) {
      assert.deepEqual(args.slice(1, 3), [orgId, workspaceId])
      assert.equal(args[8], owner)
      assert.match(args[7], /q\[199\]/)
      return { rows: [{ project }] }
    }
    if (q.startsWith("update qal.projects")) {
      if (args[7] !== 4) return { rowCount: 0 }
      return { rowCount: 1, rows: [{ project: { ...project, revision: 5 } }] }
    }
    assert.fail(q)
  }
  t.after(() => assert.equal(db.legacy, db.expectedLegacy))
})

test("GET is scoped to the verified owner, organization and workspace, viewers may read", async () => {
  db.orgRole = "viewer"
  const res = await invoke("GET")
  assert.equal(res.status, 200)
  assert.equal(res.headers.get("cache-control"), "no-store")
  const data = await res.json()
  assert.deepEqual([data.owner, data.orgId, data.workspaceId, data.projects[0].id], [owner, orgId, workspaceId, id])
  for (const qs of ["", "orgId=" + orgId, query+"&workspaceId="+sibling, query+"&owner="+owner]) {
    assert.equal((await invoke("GET", undefined, qs)).status, 400)
  }
  assert.equal((await invoke("GET", undefined, query.replace(workspaceId, sibling))).status, 403)
})

test("POST/PATCH use only the authorized workspace, versioned writes and idempotency keys", async () => {
  const key = crypto.randomUUID()
  for (const selection of [scope, {}]) {
    const res = await invoke("POST", { ...create, ...selection }, "", { "Idempotency-Key": key })
    assert.equal(res.status, 200)
    assert.equal((await res.json()).project.workspaceId, workspaceId)
    const edited = await invoke("PATCH", { ...update, ...selection })
    assert.equal(edited.status, 200)
    assert.equal((await edited.json()).project.revision, 5)
  }
  assert.ok(db.calls.some(({ q, args }) => q.startsWith("insert into qal.requests") && args[2] === key))
  assert.equal((await invoke("PATCH", { ...update, expectedRevision: 3 })).status, 409)
  assert.equal((await invoke("PATCH", { ...update, expectedRevision: undefined })).status, 400)
  assert.equal((await invoke("PATCH", { ...update, projectId: sibling })).status, 404)
})

test("missing, malformed or revoked scope, SSO and read-only roles fail closed before project reads or writes", async () => {
  for (const body of [{...create, orgId}, {...create, workspaceId}, {...create, owner}, '{"name":"a","name":"b"}']) {
    assert.equal((await invoke("POST", body)).status, 400)
  }
  for (const key of ["orgRole", "wsRole"]) {
    db[key] = "viewer"
    assert.equal((await invoke("PATCH", update)).status, 403)
    db[key] = "member"
  }
  db.wsExists = false
  assert.equal((await invoke("POST", create)).status, 404)
  db.wsExists = true
  db.revoked = true
  assert.equal((await invoke("GET")).status, 403)
  db.revoked = false
  for (const sso of [true, null]) {
    db.sso = sso
    for (const [method, body] of [["GET"], ["POST", create], ["PATCH", update]]) {
      const res = await invoke(method, body)
      assert.equal(res.status, 403)
      assert.equal((await res.json()).error_code, "SSO_REQUIRED")
    }
  }
  assert.ok(!db.calls.some(({ q }) => q.includes("qal.projects")))
})

test("native auth failures and a disabled project flag never fall through to Supabase", async () => {
  assert.equal((await invoke("GET", undefined, query, { cookie: "" })).status, 401)
  assert.equal((await invoke("POST", create, "", { origin: "https://other.example" })).status, 403)
  process.env.FF_NEON_WRITE = "0"
  assert.equal((await invoke("GET")).status, 503)
  assert.equal((await invoke("PATCH", update)).status, 503)
  assert.equal(db.calls.length, 0)
})

test("legacy sign-in is used only prior to the native cutover", async () => {
  db.expectedLegacy = 1
  delete process.env.QAL_IDENTITY_BACKEND
  const result = await invoke("GET")
  assert.equal((await result.json()).error_code, "WORKSPACE_UNCONFIGURED")
  assert.equal(db.calls.length, 0)
})
