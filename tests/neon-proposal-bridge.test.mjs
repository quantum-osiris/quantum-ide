import assert from "node:assert/strict"
import test from "node:test"
import { randomUUID, createHash } from "node:crypto"
import { bridgeOnce } from "../scripts/osiris-proposal-bridge.mjs"

const claim = { id: randomUUID(), lease_id: randomUUID(), objective: "Propose a local validation plan." }
function reply() {
  return {
    request_id: claim.id, allow_cloud: false,
    result: {
      schema: "osiris-agent-task/v1", task_id: "fixture", objective: claim.objective, evidence_class: "MODEL_OUTPUT",
      authority: { execution: "NONE", executed: false }, decision: "HELD_BY_REVIEW", reason: "Review", aiden_verdict: "STOP",
      receipt: { kind: "agents.task", hash: "a".repeat(64), chain_valid: true },
      agents: [{ role: "AURA", text: "private-model-text", provider: "ollama:fixture", firewall: "ACCEPT", findings: [],
        route: { runtime: "ollama", resolved_model: "fixture", left_device: false } }], events: [],
    },
  }
}

function mock(claims = [claim]) {
  const output = [], writes = []
  return {
    output, writes, send: event => output.push(event),
    query: async (role, sql, params) => {
      assert.equal(role, "cli")
      if (sql.includes("osiris_claim_proposal_request")) return claims
      assert.match(sql, /osiris_finish_proposal_request/)
      assert.deepEqual(params.slice(0, 2), [claim.id, claim.lease_id])
      const saved = JSON.parse(params[2])
      writes.push(saved)
      return [{ request_id: claim.id, decision: saved.decision, receipt_hash: saved.receipt_hash }]
    },
  }
}

test("proposal bridge submits one local disposition and keeps lease IDs and agent text private", async () => {
  const fixture = mock()
  const raw = JSON.stringify(reply())
  await bridgeOnce({ ...fixture, requestId: claim.id, input: [raw.slice(0, 12), raw.slice(12)] })
  assert.deepEqual(fixture.output.map(r => r.status), ["CLAIMED", "SAVED"])
  assert.equal(JSON.stringify(fixture.output).includes(claim.lease_id), false)
  assert.equal(JSON.stringify(fixture.writes).includes("private-model-text"), false)
  assert.equal(fixture.writes[0].objective_sha256, createHash("sha256").update(claim.objective).digest("hex"))
  assert.equal(fixture.writes[0].executed, false)
  assert.equal(fixture.writes[0].allow_cloud, false)
})

test("empty queue needs no response and never attempts a finish", async () => {
  const fixture = mock([])
  await bridgeOnce(fixture)
  assert.deepEqual(fixture.output, [{ status: "EMPTY" }])
  assert.equal(fixture.writes.length, 0)
})

test("proposal transport rejects mismatched or unsafe replies before the finish call", async () => {
  for (const edit of [
    r => { r.allow_cloud = true }, r => { r.request_id = randomUUID() },
    r => { r.result.authority.executed = true }, r => { r.result.objective = "different" },
    r => { r.result.agents[0].route.left_device = true }, r => { r.result.receipt.chain_valid = false },
    r => { r.result.agents[0].provider = "cloud" }, r => { r.result.agents[0].route = null },
    r => { r.result.agents[0].text = "x".repeat(1048576) },
  ]) {
    const fixture = mock()
    const body = reply()
    edit(body)
    await assert.rejects(bridgeOnce({ ...fixture, input: [JSON.stringify(body)] }))
    assert.equal(fixture.writes.length, 0)
    assert.deepEqual(fixture.output.map(r => r.status), ["CLAIMED"])
  }
})
