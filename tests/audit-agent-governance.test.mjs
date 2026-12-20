// Agent governance regression tests (audit 2026-12-20, audit/AGENT_GOVERNANCE_AUDIT.md).
import { test } from "node:test"
import assert from "node:assert/strict"
import { handleBody } from "../lib/osiris/mcp-server.ts"

const TOKEN = "t".repeat(40)
const parse = (r) => JSON.parse(r.result.content[0].text)
const call = (env, name, args = {}) => handleBody({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, env)

// QAL-AGT-001: with a secret key but no owner, the workspace tools must not read every owner's rows.
test("QAL-AGT-001 MCP workspace tools refuse, and make no request, when OSIRIS_MCP_OWNER_ID is unset or invalid", async () => {
  for (const ownerId of [undefined, "", "not-a-uuid"]) {
    const seen = []
    const env = {
      token: TOKEN,
      supabaseUrl: "https://x.supabase.co",
      supabaseSecretKey: "sb_secret_x",
      ownerId,
      fetchImpl: async (url) => { seen.push(url); return { ok: true, json: async () => [{ id: "other-tenant" }] } },
    }
    const list = parse(await call(env, "workspace_list_projects"))
    assert.equal(list.configured, false)
    assert.deepEqual(list.projects, [])
    assert.match(list.reason, /OSIRIS_MCP_OWNER_ID/)
    const get = parse(await call(env, "workspace_get_project", { project_id: "11111111-2222-3333-4444-555555555555" }))
    assert.equal(get.configured, false)
    assert.equal(seen.length, 0, "no request may reach the store without an owner filter")
    const info = parse(await call(env, "osiris_info"))
    assert.match(String(info.workspace_store), /OSIRIS_MCP_OWNER_ID/)
  }
})
