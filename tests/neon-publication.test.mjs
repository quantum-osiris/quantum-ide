import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { test } from "node:test"
import { NextRequest } from "next/server.js"
import { issueApprovalToken } from "../lib/osiris/approval-token.ts"
import { verifyNeonBatch, computeOutputSha256 } from "../scripts/osiris-verifier-worker.mjs"

// Real route handlers with in-memory SQL and HTTP. Never open a database
// connection, send a provider request or consume a real quota.
const database = new URL("../lib/neon/database.ts", import.meta.url).href
const fixture = "data:text/javascript," + encodeURIComponent(`
  export { StorageError } from "${database}"
  export const db = {}
  export const transact = async (actor, run) => run({query: (sql, params) => db.query(actor, sql, params)})
  export const workspaceClient = () => { db.legacy++; return null }
  export const workspaceClientForRequest = workspaceClient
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
    if (specifier.startsWith(".") && context.parentURL?.includes("/lib/") && !context.parentURL.includes("/node_modules/") &&
        !/\.[a-z]+$/.test(specifier)) return next(specifier + ".ts", context)
    return next(specifier, context)
  },
})
const [github, zenodo, marketplace, memory, proof] = await Promise.all([
  import("../app/api/osiris/github/pr-export/route.ts"),
  import("../app/api/osiris/zenodo/deposit/route.ts"),
  import("../app/api/osiris/marketplace/route.ts"),
  import("../app/api/osiris/memory/route.ts"),
  import("../app/api/verify/[dispositionId]/route.ts"),
]).finally(() => hooks.deregister())
const { db } = await import(fixture)
const owner = crypto.randomUUID(), orgId = crypto.randomUUID(), projectId = crypto.randomUUID()
const dispositionId = crypto.randomUUID(), context = { params: Promise.resolve({ dispositionId }) }
const origin = "https://example.test", session = "__Host-horus-neon=fixture"
const req = (body, cookie = session) => new NextRequest(origin, {
  method: body ? "POST" : "GET", headers: { origin, cookie, "Content-Type": "application/json" },
  body: JSON.stringify(body),
})

test.beforeEach(t => {
  const env = {
    QAL_IDENTITY_BACKEND: "neon", NEON_AUTH_BASE_URL: "https://fixture.neon.tech/db/auth",
    OSIRIS_APPROVAL_HMAC_SECRET: "fixture".repeat(5),
  }
  for (const [key, value] of Object.entries(env)) {
    const prior = process.env[key]
    process.env[key] = value
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior })
  }
  Object.assign(db, { calls: [], legacy: 0, sso: false, role: "operator", blocked: [] })
  t.mock.method(globalThis, "fetch", async target => {
    if (target === env.NEON_AUTH_BASE_URL + "/get-session?disableCookieCache=true&disableRefresh=true") {
      return Response.json({
        user: { id: owner, emailVerified: true, email: "member@example.test" },
        session: { userId: owner, expiresAt: new Date(Date.now() + 60_000).toISOString() },
      })
    }
    db.blocked.push(String(target))
    throw new Error("External call blocked")
  })
  db.query = (actor, sql, args) => {
    const q = sql.replace(/\s+/g, " ").trim()
    db.calls.push(q)
    if (!actor.userId) {
      assert.deepEqual(actor.memberships, {})
      if (q.includes("from qal.marketplace_packages") && q.includes("visibility='public'")) return { rows: [] }
      if (q.includes("from qal.public_verification_proofs")) return { rows: [] }
      throw new Error("Unexpected anonymous query")
    }
    assert.equal(actor.userId, owner)
    if (q.includes("from qal.organization_members")) return { rows: [{ org_id: orgId, role: db.role }] }
    assert.deepEqual(actor.memberships, { [orgId]: db.role })
    if (q.startsWith("insert into qal.approval_tokens_used")) return { rows: [] }
    assert.equal(args[0], orgId)
    if (q.includes("from qal.organizations")) return { rows: [{ sso_enforced: db.sso }] }
    if (q.includes("from qal.verified_dispositions")) return { rows: [{ hardware: true, verified_at: new Date() }] }
    if (q.includes("from qal.workspace_embeddings") && q.includes("unnest")) return { rows: [{ similarity: 1 }] }
    throw new Error("Unexpected query: " + q)
  }
  t.after(() => {
    assert.equal(db.legacy, 0)
    assert.deepEqual(db.blocked, [])
  })
})

test("Native routes require Neon Auth and never retry against a legacy session", async () => {
  for (const route of [github, zenodo, marketplace, memory, proof]) {
    const response = await route.POST(req({}, ""), context)
    assert.equal(response.status, 401)
  }
  assert.equal((await marketplace.GET(req(undefined, ""))).status, 200)
  assert.equal((await proof.GET(req(undefined, ""), context)).status, 404)
})

test("Tier 3 exports require authorized roles, signed approvals and unused JTI before credential lookup", async () => {
  const inputs = [
    [zenodo, {
      orgId, projectId, dispositionId, environment: "production", publishImmediately: true,
      metadata: { title: "Fixture", description: "test fixture", creators: [{ name: "Fixture" }] },
    }],
    [github, {
      orgId, repo: "example/test", headBranch: "fixture", artifactBasePath: "example/test",
      baselineQasm: "OPENQASM 3.0;", compiledQasm: "OPENQASM 3.0;", title: "Fixture", summary: "test fixture",
      receiptBundle: { receipt: { receipt_sha256: "a".repeat(64) } },
    }],
  ]
  for (const [route, input] of inputs) {
    db.role = "member"
    assert.equal((await route.POST(req(input))).status, 403)
    db.role = "admin"
    const challenge = await route.POST(req(input))
    assert.equal(challenge.status, 409)
    const { command, argsHash } = await challenge.json()
    const { token } = issueApprovalToken({ orgId, userId: owner, command, argsHash }, process.env.OSIRIS_APPROVAL_HMAC_SECRET)
    assert.equal((await route.POST(req({ ...input, approvalToken: token }))).status, 409)
  }
  assert.equal(db.calls.filter(q => q.startsWith("insert into qal.approval_tokens_used")).length, 2)
  assert.equal(db.calls.some(q => q.includes("tenant_provider_secrets")), false)
})

test("Public proof publication refuses hardware, workspace memory rejects SSO and invalid vectors", async () => {
  const response = await proof.POST(req({ orgId, title: "Fixture" }), context)
  assert.ok(response.status >= 400 && response.status < 500)
  assert.ok(db.calls.some(q => q.includes("from qal.verified_dispositions")))
  assert.equal(db.calls.some(q => q.includes("insert into qal.public_verification_proofs")), false)
  const input = { orgId, action: "match", queryEmbedding: Array(1536).fill(0) }
  assert.equal((await memory.POST(req(input))).status, 400)
  input.queryEmbedding[0] = 1
  assert.deepEqual((await (await memory.POST(req(input))).json()).matches, [{ similarity: 1 }])
  db.sso = true
  assert.equal((await memory.POST(req(input))).status, 403)
})

test("Verifier processes simulated records only and reports parity failures separately", async () => {
  const records = []
  const verifier = {
    async query(sql, params) {
      if (sql.includes("from qal.cli_runs")) {
        assert.match(sql, /not r.hardware and r.evidence_class='SIMULATED'/)
        const base = { command: "sim", args: ["sim","demo.qasm"], org_id: orgId, stdout_excerpt: "", stderr_excerpt: "", exit_code: 0 }
        return { rows: [
          { ...base, id: crypto.randomUUID(), artifact_sha256: computeOutputSha256(base.args, "", "") },
          { ...base, id: crypto.randomUUID(), artifact_sha256: "a".repeat(64) },
        ] }
      }
      assert.match(sql, /on conflict\(cli_run_id\) do nothing/)
      records.push(params)
      return { rowCount: 1 }
    },
  }
  const result = await verifyNeonBatch(verifier, "fixture".repeat(6), "fixture", new Date().toISOString())
  assert.deepEqual(result, { inspected: 2, verified: 1, failedParity: 1, skipped: 0 })
  assert.deepEqual(records.map(row => row[2]), ["VERIFIED", "FAILED_PARITY"])
  assert.ok(records.every(row => /^[a-f0-9]{64}$/.test(row[5])))
})
