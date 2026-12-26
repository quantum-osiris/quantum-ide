import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { missionCommand, missionDetail } from "../lib/neon/mission.ts"
import { parseStoreProjectDetail } from "../lib/osiris/supabase-workflow.ts"
import { handleBody, mcpEnvFromProcess } from "../lib/osiris/mcp-server.ts"
import { encryptAesGcm, decryptAesGcm, refreshExpiringOAuthSecrets } from "../scripts/osiris-oauth-refresh-worker.mjs"

const project = randomUUID()
const task = randomUUID()
const request = { action: "proposal.request", project_id: project, task_id: task, objective: "Test local proposal" }

test("mission writes reject spoofed identities, execution knobs and malformed operations before SQL", async () => {
  const tx = { query() { assert.fail("unexpected query") } }
  for (const input of [
    { ...request, allow_cloud: true }, { ...request, executed: false }, { ...request, lease_id: randomUUID() },
    { ...request, task_id: null }, { ...request, objective: " " }, { ...request, objective: "x".repeat(4001) },
    { action: "task.create", project_id: project, title: "valid", org_id: randomUUID() },
    { action: "task.update", task_id: task, status: "invalid" }, { action: "project.detail", project_id: "x" },
    { action: "project.create", name: "valid", owner_id: randomUUID() }, { action: "disposition.save" },
  ]) await assert.rejects(missionCommand(tx, input), { status: 400 })
})

test("queued proposals use owner-bound parameters, with no model calls or client disposition writes", async () => {
  const tx = { async query(sql, args) {
    assert.match(sql, /insert into qal\.osiris_proposal_requests/)
    assert.match(sql, /p\.owner_id=qal\.actor\(\) and not p\.archived/)
    assert.match(sql, /join qal\.osiris_tasks t on p\.id=t\.project_id/)
    assert.doesNotMatch(sql, /Test local proposal/)
    assert.deepEqual(args, [undefined, project, task, request.objective])
    return { rows: [{ status: "queued" }] }
  } }
  assert.deepEqual(await missionCommand(tx, request), { request: { status: "queued" } })
  const invisible = { query: async () => ({ rows: [] }) }
  await assert.rejects(missionCommand(invisible, request), { status: 404 })
  assert.equal(await missionDetail(invisible, project), null)
})

test("hosted project detail exposes pending proposal states without worker leases", async () => {
  const tx = { async query(sql) {
    assert.doesNotMatch(sql, /lease_id|select \*/i)
    if (sql.includes("from qal.osiris_projects")) return { rows: [{ id: project, name: "Demo" }] }
    if (sql.includes("from qal.osiris_proposal_requests")) return { rows: [{ task_id: task, status: "queued" }] }
    if (sql.includes("from qal.osiris_dispositions")) assert.match(sql, /org_id is null/)
    return { rows: [] }
  } }
  const detail = await missionCommand(tx, { action: "project.detail", project_id: project })
  assert.equal(parseStoreProjectDetail(detail).proposals[task], "queued")
  detail.project.osiris_proposal_requests[0].status = "executed"
  assert.equal(parseStoreProjectDetail(detail), null)
})

test("native MCP never accepts owner identity from a tool argument or reads via legacy credentials", async () => {
  const before = process.env.QAL_IDENTITY_BACKEND
  try {
    process.env.QAL_IDENTITY_BACKEND = "neon"
    const env = mcpEnvFromProcess()
    assert.equal(env.neon, true)
    assert.equal(Object.hasOwn(env, "supabaseSecretKey"), false)
    const result = await handleBody({
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "workspace_list_projects", arguments: { ownerId: randomUUID() } },
    }, { neon: true, fetchImpl: () => assert.fail("unexpected legacy read") })
    assert.equal(result.result.structuredContent.configured, false)
  } finally {
    if (before === undefined) delete process.env.QAL_IDENTITY_BACKEND
    else process.env.QAL_IDENTITY_BACKEND = before
  }
})

test("native OAuth worker requires a separate credential and rotates only through the restricted store", async () => {
  const env = { QAL_IDENTITY_BACKEND: "neon", GITHUB_CLIENT_ID: "fixture", GITHUB_CLIENT_SECRET: "fixture" }
  const masterKeyHex = "bf".repeat(32)
  const options = { env, masterKeyHex, supabaseUrl: "https://example.invalid", serviceKey: "ignored" }
  await assert.rejects(refreshExpiringOAuthSecrets({ ...options, fetchImpl: () => assert.fail() }), /NEON_UNCONFIGURED/)
  const prior = encryptAesGcm("fixture-refresh", masterKeyHex)
  let updated
  const summary = await refreshExpiringOAuthSecrets({
    ...options,
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://github.com/login/oauth/access_token")
      assert.equal(init.redirect, "error")
      assert.equal(init.body.get("refresh_token"), "fixture-refresh")
      return Response.json({ access_token: "fixture-access", refresh_token: "rotated", expires_in: 300 })
    },
    neonStore: (_, __, run) => run([{ provider: "github" }], async (row, exchange) => {
      updated = await exchange(prior)
      return "refreshed"
    }),
  })
  assert.equal(summary.refreshed, 1)
  assert.equal(decryptAesGcm(updated.encrypted_access_token, masterKeyHex), "fixture-access")
  assert.equal(decryptAesGcm(updated.encrypted_refresh_token, masterKeyHex), "rotated")
})
