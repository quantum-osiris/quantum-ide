import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { test } from "node:test"
import { NextRequest } from "next/server.js"
import { encryptSecret } from "../lib/osiris/vault-crypto.ts"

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
const [onboard, capabilities, copilot, radar, models] = await Promise.all([
  import("../app/api/osiris/onboarding/route.ts"),
  import("../app/api/osiris/capabilities/route.ts"),
  import("../app/api/osiris/copilot/route.ts"),
  import("../app/api/osiris/research-radar/route.ts"),
  import("../app/api/osiris/models/route.ts"),
]).finally(() => hooks.deregister())
const { db } = await import(fixture)

const owner = crypto.randomUUID(), orgId = crypto.randomUUID(), workspaceId = crypto.randomUUID()
const scope = { orgId, workspaceId }, params = "?" + new URLSearchParams(scope)
const origin = "https://example.test", session = "__Host-horus-neon=fixture"
const req = (method, body, query = "", cookie = session) => new NextRequest(origin + "/" + query, {
  method, headers: { origin, cookie, "Content-Type": "application/json" }, body: JSON.stringify(body),
})
const turn = { ...scope, expectedOwner: owner, messages: [{ role: "user", content: "Explain the circuit." }] }

test.beforeEach(t => {
  const env = {
    QAL_IDENTITY_BACKEND: "neon", NEON_AUTH_BASE_URL: "https://fixture.neon.tech/db/auth",
    OSIRIS_NO_CLOUD: "1", OSIRIS_OLLAMA_MODEL: "", OSIRIS_OLLAMA_BASE_URL: "http://127.0.0.1:11434",
    OSIRIS_VAULT_MASTER_KEY: "ab".repeat(32), OSIRIS_API_SESSION_TOKEN: "",
    OSIRIS_CLI_WORKER_URL: "", OSIRIS_IDE_API_URL: "http://127.0.0.1:8765",
  }
  for (const [key, value] of Object.entries(env)) {
    const prior = process.env[key]
    process.env[key] = value
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior })
  }
  Object.assign(db, { calls: [], legacy: 0, blocked: [], sources: [], sso: false, role: "member", quotaDown: false,
    quotaOpen: false, models: null, spend: [], capReached: false, ledgerDown: false })
  t.mock.method(globalThis, "fetch", async (target, init) => {
    if (target === env.NEON_AUTH_BASE_URL + "/get-session?disableCookieCache=true&disableRefresh=true") {
      return Response.json({
        user: { id: owner, emailVerified: true, email: "member@example.test" },
        session: { userId: owner, expiresAt: new Date(Date.now() + 60_000).toISOString() },
      })
    }
    if (["zenodo.org", "api.github.com"].includes(new URL(target).hostname)) {
      db.sources.push(init.headers.Authorization)
      return Response.json({ items: [], hits: { hits: [] } })
    }
    const model = db.models?.[new URL(target).hostname]
    if (model) return model(String(target), init)
    if (!String(target).startsWith("http://127.0.0.1:") || init?.method === "POST") db.blocked.push(String(target))
    return Response.json({}, { status: 503 })
  })
  db.query = (actor, sql, args) => {
    assert.equal(actor.userId, owner)
    const q = sql.replace(/\s+/g, " ").trim()
    db.calls.push(q)
    if (q.includes("from qal.horus_memberships")) {
      return { rows: [{ user_id: owner, org_id: orgId, workspace_id: workspaceId, role: db.role }] }
    }
    if (q.includes("from qal.organization_members")) return { rows: [{org_id: orgId, role: db.role}] }
    assert.deepEqual(actor.memberships, { [orgId]: db.role })
    if (q.includes("qal.settle_ai_spend")) {
      db.spend[Number(args[0])].charged = args[1]
      return { rows: [{}] }
    }
    assert.equal(args[0], orgId)
    if (q.includes("from qal.workspaces")) {
      assert.equal(args[1], workspaceId)
      return { rows: [{ id: workspaceId }] }
    }
    if (q.includes("from qal.organizations")) return { rows: [{ sso_enforced: db.sso }] }
    if (q.includes("as connected")) {
      assert.equal(args[1], workspaceId)
      return { rows: [{ project: null, ran: true, connected: false }] }
    }
    if (q.startsWith("select id from qal.projects")) return { rows: [] }
    if (q.startsWith("select encrypted_access_token") && ["github","zenodo"].includes(args[1])) {
      return { rows: [{ encrypted_access_token: encryptSecret(args[1]+"-fixture", env.OSIRIS_VAULT_MASTER_KEY), expires_at: null }] }
    }
    if (q.startsWith("select provider from qal.tenant_provider_secrets")) return { rows: [{ provider: "openai" }] }
    if (q.includes("qal.consume_org_quota")) {
      assert.deepEqual(args, [orgId, 0, 0, 1000])
      return { rows: db.quotaDown ? [] : [{ allowed: db.quotaOpen }] }
    }
    if (q.startsWith("select encrypted_access_token")) return { rows: [] }
    if (q.includes("qal.reserve_ai_spend")) {
      if (db.ledgerDown) throw new Error('function qal.reserve_ai_spend does not exist')
      db.spend.push({ model: args[1], reserved: args[2], cap: args[3] })
      return { rows: [{ id: db.capReached ? null : String(db.spend.length - 1) }] }
    }
    assert.fail(q)
  }
  t.after(() => {
    assert.deepEqual(db.blocked, [])
    assert.equal(db.legacy, 0)
  })
})

test("onboarding discovers the managed session without provisioning or writing to either database", async () => {
  for (const method of ["GET", "POST"]) {
    const res = await onboard[method](req(method))
    assert.equal(res.status, 200)
    const data = await res.json()
    assert.deepEqual([data.orgId, data.workspaceId, data.owner, data.created], [orgId, workspaceId, owner, false])
    assert.equal(data.steps.ranSimulation, true)
  }
  const res = await onboard.PATCH(req("PATCH", { usedCopilot: true, dismissed: true }))
  assert.equal(res.status, 200)
  const preference = res.headers.get("set-cookie")
  assert.match(preference, /HttpOnly/i)
  assert.match(preference, /Secure/i)
  const next = await onboard.GET(req("GET", undefined, params, session+"; "+preference.split(";")[0]))
  const state = await next.json()
  assert.equal(state.dismissed, true)
  assert.equal(state.steps.usedCopilot, true)
  assert.ok(db.calls.every(q => q.startsWith("select ")))
})

test("native capabilities list the scoped vault's providers without decrypting or claiming verified inference", async () => {
  process.env.OSIRIS_NO_CLOUD = "0"
  const res = await capabilities.GET(req("GET", undefined, params))
  assert.equal(res.status, 200)
  const data = await res.json()
  assert.deepEqual([data.orgId, data.workspaceId, data.owner], [orgId, workspaceId, owner])
  assert.equal(data.copilot.verified, false)
  assert.ok(data.actions.every(a => !a.includes("SUPABASE")))
  assert.ok(data.copilot.availableModels.some(m => m.provider === "openai" && m.source === "tenant_byok" && !m.verified))
  assert.ok(!db.calls.some(q => q.includes("encrypted_access_token")))
})

test("missing session, mismatched owner, sibling workspace, unrelated project, SSO and viewer cannot start a turn", async () => {
  assert.equal((await onboard.GET(req("GET", undefined, "", ""))).status, 401)
  assert.equal((await copilot.POST(req("POST", { ...turn, expectedOwner: crypto.randomUUID() }))).status, 403)
  assert.equal((await copilot.POST(req("POST", { ...turn, workspaceId: crypto.randomUUID() }))).status, 403)
  assert.equal((await copilot.POST(req("POST", { ...turn, projectId: crypto.randomUUID() }))).status, 404)
  assert.equal((await capabilities.GET(req("GET", undefined, params+"&orgId="+orgId))).status, 400)
  db.sso = true
  assert.equal((await onboard.GET(req("GET"))).status, 403)
  assert.equal((await capabilities.GET(req("GET", undefined, params))).status, 403)
  assert.equal((await copilot.POST(req("POST", turn))).status, 403)
  db.sso = false
  db.role = "viewer"
  assert.equal((await copilot.POST(req("POST", turn))).status, 403)
  assert.ok(!db.calls.some(q => q.includes("quota") || q.includes("tenant_provider_secrets")))
})

test("offline chat fallback consumes no quota and a denied or unavailable quota blocks the model", async () => {
  const fallback = await copilot.POST(req("POST", turn))
  assert.equal(fallback.status, 200)
  assert.match(fallback.headers.get("X-OSIRIS-Copilot-Source"), /deterministic_fallback/)
  await fallback.text()
  assert.ok(!db.calls.some(q => q.includes("quota") || q.includes("tenant_provider_secrets")))
  const local = { ...turn, provider: "ollama", modelId: "gemma4:e4b" }
  assert.equal((await copilot.POST(req("POST", local))).status, 429)
  db.quotaDown = true
  assert.equal((await copilot.POST(req("POST", local))).status, 503)
})

test("Radar opens only this workspace's vault and returns no bearer token", async () => {
  const search = {...scope, expectedOwner: owner, query: "Bell states"}
  assert.equal((await radar.POST(req("POST", {...search, workspaceId: crypto.randomUUID()}))).status, 403)
  assert.equal((await radar.POST(req("POST", {...search, expectedOwner: crypto.randomUUID()}))).status, 403)
  db.sso = true
  assert.equal((await radar.POST(req("POST", search))).status, 403)
  assert.equal(db.sources.length, 0)
  db.sso = false
  const result = await radar.POST(req("POST", search))
  assert.equal(result.status, 200)
  const data = await result.json()
  assert.deepEqual(data.authSources, { zenodo: "authenticated", github: "authenticated" })
  assert.deepEqual([...new Set(db.sources)].sort(), ["Bearer github-fixture", "Bearer zenodo-fixture"])
  assert.doesNotMatch(JSON.stringify(data), /-fixture/)
})

test("models worker rejects missing authentication, wrong workspace and SSO before worker access", async () => {
  assert.equal((await models.GET(req("GET", undefined, params, ""))).status, 401)
  assert.equal((await models.GET(req("GET", undefined, params.replace(workspaceId, crypto.randomUUID())))).status, 403)
  db.sso = true
  assert.equal((await models.POST(req("POST", { action: "route_explain" }, params))).status, 403)
  db.sso = false
  const result = await models.GET(req("GET", undefined, params))
  assert.equal(result.status, 503)
  assert.equal((await result.json()).error_code, "WORKER_UNAUTHENTICATED")
})

const neonHost = "br-test-fixture-api.ai.c-1.us-east-1.aws.neon.tech"
const uiTurn = { ...turn, messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "Explain the circuit." }] }] }
const stream = events => new Response(events.map(e => (e.type ? `event: ${e.type}\n` : "") + `data: ${JSON.stringify(e)}\n\n`).join(""),
  { headers: { "content-type": "text/event-stream" } })
const message = { id: "m1", type: "message", role: "assistant", status: "completed", content: [] }
const neonReply = () => stream([
  { type: "response.created", response: { id: "r1", created_at: 1, model: "gpt-6-luna" } },
  { type: "response.output_item.added", output_index: 0, item: { ...message, status: "in_progress" } },
  { type: "response.output_text.delta", item_id: "m1", output_index: 0, content_index: 0, delta: "From Neon" },
  { type: "response.output_item.done", output_index: 0, item: message },
  { type: "response.completed", response: { id: "r1", usage: { input_tokens: 2000, output_tokens: 100 } } },
])
const mistralReply = () => stream([
  { id: "c1", object: "chat.completion.chunk", created: 1, model: "codestral-latest", choices: [{ index: 0, delta: { role: "assistant", content: "From Mistral" }, finish_reason: null }] },
  { id: "c1", object: "chat.completion.chunk", created: 1, model: "codestral-latest", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
])
function neonOn(t, extra = {}) {
  const env = { OSIRIS_NO_CLOUD: "0", NEON_AI_GATEWAY_TOKEN: "nt_test_fixture", NEON_AI_GATEWAY_BASE_URL: "https://" + neonHost,
    QAL_NEON_AI_DAILY_CAP_USD: "5", MISTRAL_API_KEY: "", ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "", GEMINI_API_KEY: "",
    GOOGLE_GENERATIVE_AI_API_KEY: "", AI_GATEWAY_API_KEY: "", ...extra }
  for (const [key, value] of Object.entries(env)) {
    const prior = process.env[key]
    process.env[key] = value
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior })
  }
  const calls = []
  db.quotaOpen = true
  db.models = {
    [neonHost]: (url, init) => { calls.push(JSON.parse(init.body).model); return neonReply() },
    "api.mistral.ai": () => { calls.push("mistral"); return mistralReply() },
  }
  return calls
}

test("a signed-in turn runs on Neon, is charged once at its real cost, and never shows the key", async t => {
  const calls = neonOn(t)
  const listed = await (await capabilities.GET(req("GET", undefined, params))).json()
  assert.deepEqual(listed.copilot.availableModels.filter(m => m.provider === "neon").map(m => m.modelId),
    ["gpt-6-luna", "claude-haiku-5-5", "claude-sonnet-5-6"])
  assert.equal(listed.copilot.platformProvider, "neon")
  const res = await copilot.POST(req("POST", uiTurn))
  const body = await res.text()
  assert.match(body, /From Neon/)
  assert.equal(res.headers.get("X-OSIRIS-Copilot-Source"), "live; provider=neon; model=gpt-6-luna; key=platform_env")
  assert.deepEqual(calls, ["gpt-6-luna"])
  assert.equal(db.spend.length, 1)
  assert.deepEqual([db.spend[0].cap, db.spend[0].charged], [5_000_000, 250])
  assert.doesNotMatch(JSON.stringify(listed) + body + JSON.stringify([...res.headers]), /nt_test_fixture/)
})

test("signed-out, viewer and over-quota requests never reach Neon or its ledger", async t => {
  const calls = neonOn(t)
  assert.equal((await copilot.POST(req("POST", uiTurn, "", ""))).status, 401)
  db.role = "viewer"
  assert.equal((await copilot.POST(req("POST", uiTurn))).status, 403)
  db.role = "member"
  db.quotaOpen = false
  assert.equal((await copilot.POST(req("POST", uiTurn))).status, 429)
  assert.deepEqual([calls, db.spend], [[], []])
})

test("at the cap the next provider answers, or the visitor is told when it resets", async t => {
  const calls = neonOn(t, { MISTRAL_API_KEY: "fixture" })
  db.capReached = true
  for (const pick of [{}, { provider: "neon", modelId: "gpt-6-luna" }]) {
    const res = await copilot.POST(req("POST", { ...uiTurn, ...pick }))
    assert.match(await res.text(), /From Mistral/)
    assert.match(res.headers.get("X-OSIRIS-Copilot-Source"), /provider=mistral/)
  }
  process.env.MISTRAL_API_KEY = ""
  const alone = await (await copilot.POST(req("POST", uiTurn))).text()
  assert.match(alone, /Daily AI allowance reached/)
  assert.deepEqual(calls, ["mistral", "mistral"])
  // The refusal must not mark the key as failing: the next turn with room uses Neon first again.
  db.capReached = false
  process.env.MISTRAL_API_KEY = "fixture"
  assert.match(await (await copilot.POST(req("POST", uiTurn))).text(), /From Neon/)
})

test("without migration 017, or for an unlisted model, Neon is not called", async t => {
  const calls = neonOn(t)
  db.ledgerDown = true
  const down = await (await copilot.POST(req("POST", uiTurn))).text()
  assert.match(down, /could not be checked/)
  assert.doesNotMatch(down, /reserve_ai_spend/)
  db.ledgerDown = false
  const other = await copilot.POST(req("POST", { ...uiTurn, provider: "neon", modelId: "gpt-5-5-pro" }))
  assert.match(other.headers.get("X-OSIRIS-Copilot-Source"), /deterministic_fallback/)
  await other.text()
  assert.deepEqual(calls, [])
})
