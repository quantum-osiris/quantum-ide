// Tests for the OSIRIS remote MCP server (lib/osiris/mcp-server.ts).
import { test } from "node:test"
import assert from "node:assert/strict"
import { checkAuth, handleBody, TOOLS } from "../lib/osiris/mcp-server.ts"

const TOKEN = "t".repeat(40)
const env = { token: TOKEN }
const hdrs = (h) => ({ get: (n) => h[n.toLowerCase()] ?? null })
const call = (name, args = {}, id = 1) => handleBody({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }, env)
const parse = (r) => JSON.parse(r.result.content[0].text)

test("auth fails closed without a configured token and rejects wrong tokens", () => {
  assert.equal(checkAuth(hdrs({ authorization: `Bearer ${TOKEN}` }), {}), "unconfigured")
  assert.equal(checkAuth(hdrs({ authorization: `Bearer ${TOKEN}` }), { token: "short" }), "unconfigured")
  assert.equal(checkAuth(hdrs({}), env), "denied")
  assert.equal(checkAuth(hdrs({ authorization: "Bearer nope" }), env), "denied")
  assert.equal(checkAuth(hdrs({ authorization: `Bearer ${TOKEN}` }), env), "ok")
  assert.equal(checkAuth(hdrs({ "x-api-key": TOKEN }), env), "ok")
})

test("initialize negotiates a protocol version and advertises tools", async () => {
  const r = await handleBody({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }, env)
  assert.equal(r.result.protocolVersion, "2025-06-18")
  assert.ok(r.result.capabilities.tools)
  const r2 = await handleBody({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } }, env)
  assert.equal(r2.result.protocolVersion, "2025-11-25")
})

test("notifications get no response; unknown methods get -32601", async () => {
  assert.equal(await handleBody({ jsonrpc: "2.0", method: "notifications/initialized" }, env), null)
  const r = await handleBody({ jsonrpc: "2.0", id: 3, method: "nope" }, env)
  assert.equal(r.error.code, -32601)
})

test("tools/list exposes every tool with a schema and no run function", async () => {
  const r = await handleBody({ jsonrpc: "2.0", id: 4, method: "tools/list" }, env)
  assert.equal(r.result.tools.length, TOOLS.length)
  for (const t of r.result.tools) {
    assert.equal(t.inputSchema.type, "object")
    assert.equal(t.run, undefined)
    assert.equal(t.annotations.destructiveHint, false)
  }
})

test("a Bell template runs as PREVIEW_COMPLETE (PREVIEW, hardware=false) and never claims VERIFIED", async () => {
  const out = parse(await call("dnalang_simulate", { template_id: "bell-2q", shots: 1024, seed: 7 }))
  assert.equal(out.ok, true)
  assert.equal(out.verification.verified, false)
  assert.equal(out.verification.integrityOk, true)
  assert.equal(out.verification.previewOnly, true)
  assert.equal(out.task.status, "PREVIEW_COMPLETE")
  assert.equal(out.task.execution.hardware, false)
  assert.equal(out.task.execution.evidenceClass, "PREVIEW")
})

test("compile and QEC audit tools return results; bad input is a tool error", async () => {
  assert.equal(parse(await call("dnalang_compile", { template_id: "bell-2q" })).ok, true)
  assert.equal(parse(await call("qec_syndrome_audit", { code: "steane" })).ok, true)
  const bad = await call("dnalang_compile", { template_id: "missing" })
  assert.equal(bad.result.isError, true)
  const fw = await call("dnalang_simulate", { title: "consciousness test", template_id: "bell-2q" })
  assert.equal(fw.result.isError, true)
})

test("workspace tools report not configured without a secret key, and query Supabase with one", async () => {
  assert.equal(parse(await call("workspace_list_projects")).configured, false)
  const seen = []
  const fakeFetch = async (url, init) => {
    seen.push({ url, key: init.headers.apikey })
    return { ok: true, json: async () => [{ id: "p1", name: "Demo" }] }
  }
  const wenv = { ...env, supabaseUrl: "https://x.supabase.co", supabaseSecretKey: "sb_secret_x", ownerId: "11111111-2222-3333-4444-555555555555", fetchImpl: fakeFetch }
  const r = await handleBody({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "workspace_list_projects", arguments: {} } }, wenv)
  assert.deepEqual(JSON.parse(r.result.content[0].text).projects, [{ id: "p1", name: "Demo" }])
  assert.match(seen[0].url, /\/rest\/v1\/osiris_projects\?.*owner_id=eq\.11111111/)
  assert.equal(seen[0].key, "sb_secret_x")
  const bad = await handleBody({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "workspace_get_project", arguments: { project_id: "1;drop" } } }, wenv)
  assert.equal(bad.result.isError, true)
})

test("pqa_verify never claims scientific validity", async () => {
  const out = parse(await call("pqa_verify", { experiment_id: "exp-1" }))
  assert.equal(out.verified, false)
  assert.equal(out.scientific_validity, "NOT_ESTABLISHED")
})
