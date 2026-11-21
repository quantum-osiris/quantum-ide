// S5-02: Autonomous Multi-Agent Council Runner tests (AURA -> AIDEN -> IRIS)
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  COUNCIL_APPROVAL_COMMAND,
  CouncilLaunchSchema,
  councilApprovalArgsHash,
  estimateCouncilBudget,
  runAutonomousCouncil,
} from "../lib/osiris/council-runner.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

const ORG_ID = "00000000-0000-4000-8000-000000000010"

test("S5-02: clean QEC objective executes AURA -> AIDEN -> IRIS, emits Tier 2 patch, never spoofs VERIFIED", () => {
  const input = CouncilLaunchSchema.parse({
    orgId: ORG_ID,
    objective: "Design a 3-qubit bit-flip QEC circuit in OpenQASM 3.0 and simulate under depolarizing noise.",
    maxIterations: 3,
    tokenBudget: 12_000,
    shots: 512,
  })

  const out = runAutonomousCouncil(input)
  assert.equal(out.status, "awaiting_approval")
  assert.equal(out.irisVerdict, "PASS")
  assert.equal(out.dispositionDecision, "PENDING_HUMAN_APPROVAL")
  assert.equal(out.evidenceClass, "SIMULATED")
  assert.equal(out.hardware, false)
  assert.deepEqual(
    out.turns.map((t) => t.agentRole),
    ["AURA", "AIDEN", "IRIS"],
  )
  assert.match(out.proposedPatch, /^\+\+\+ b\/circuits\//m)
  assert.match(out.receiptHash, /^[0-9a-f]{64}$/)
})

test("S5-02: hard token budget cutoff halts runaway loops with budget_exceeded", () => {
  const input = CouncilLaunchSchema.parse({
    orgId: ORG_ID,
    objective: "Design a 3-qubit bit-flip QEC circuit and iterate deeply.",
    maxIterations: 5,
    tokenBudget: 500,
    shots: 256,
  })

  const out = runAutonomousCouncil(input)
  assert.equal(out.status, "budget_exceeded")
  assert.equal(out.dispositionDecision, "HELD_BY_REVIEW")
  assert.ok(out.tokensUsed <= input.tokenBudget)
})

test("S5-02: IRIS claims firewall quarantines refuted metrics or retired ibm_brisbane", () => {
  const input = CouncilLaunchSchema.parse({
    orgId: ORG_ID,
    objective: "Submit consciousness metric 0.7734 directly to ibm_brisbane with hardware=true",
    maxIterations: 2,
    tokenBudget: 12_000,
    shots: 256,
  })

  const out = runAutonomousCouncil(input)
  assert.equal(out.irisVerdict, "QUARANTINE")
  assert.equal(out.dispositionDecision, "QUARANTINED")
  assert.equal(out.proposedPatch, "")
  assert.equal(out.hardware, false)
})

test("S5-02: Tier 3 approval hash and route enforce 409 gate and private Realtime stream", () => {
  const h1 = councilApprovalArgsHash({
    orgId: ORG_ID,
    objective: "Verify Bell circuit",
    maxIterations: 3,
    tokenBudget: 12000,
    shots: 1024,
  })
  const h2 = councilApprovalArgsHash({
    orgId: ORG_ID,
    objective: "Verify Bell circuit",
    maxIterations: 3,
    tokenBudget: 12000,
    shots: 1024,
  })
  assert.equal(h1, h2)
  assert.match(h1, /^[0-9a-f]{64}$/)
  assert.equal(COUNCIL_APPROVAL_COMMAND, "council-run")

  const est = estimateCouncilBudget({ maxIterations: 3, tokenBudget: 12000, shots: 1024 })
  assert.equal(est.estimatedShots, 3072)
  assert.equal(est.hardware, false)

  const route = read("app/api/osiris/council/route.ts")
  assert.match(route, /verifyApprovalToken/)
  assert.match(route, /approval_tokens_used/)
  assert.match(route, /council-stream:/)
  assert.match(route, /409/)
})
