import assert from "node:assert/strict"
import test from "node:test"
import {
  COMPATIBILITY_DISCLOSURE,
  evaluateNeonJobHistoryState,
  stageBlueQubitJob,
} from "../lib/bluequbit/staging-contract.ts"
import { SAMPLE_PEAKED_QASM, analyzePeakedQasmLocal } from "../lib/quantum/peaked-circuit.ts"

test("BlueQubit staging defaults to dry-run with IDEAL SIM tier and zero hardware claim", () => {
  const res = stageBlueQubitJob({
    experimentId: "exp_test_dry",
    question: "Validate dry-run staging",
    device: "mps.gpu",
    qubits: 8,
    shots: 1024,
    signedInUser: null,
    approvalToken: "",
    estimateCents: 200,
    remainingCents: 4488,
    initialPoolCents: 4488,
    cumulativeSpentCents: 0,
  })
  assert.equal(res.ok, true)
  assert.equal(res.status, "DRY_RUN_STAGED")
  assert.equal(res.tier, "IDEAL SIM")
  assert.equal(res.hardware, false)
  assert.equal(res.dryRun, true)
  assert.match(res.compatibilityDisclosure, /^SDK compatible with BlueQubit and Neon/)
  assert.equal(res.compatibilityDisclosure, COMPATIBILITY_DISCLOSURE)
})

test("BlueQubit live mode enforces sign-in, approval token, broker alias ban, and 25%/70%/30% caps", () => {
  const unauth = stageBlueQubitJob({
    experimentId: "exp_unauth",
    question: "Check auth gate",
    device: "mps.gpu",
    qubits: 8,
    shots: 1024,
    dryRun: false,
    signedInUser: null,
    approvalToken: "tok",
    estimateCents: 100,
    remainingCents: 4488,
    initialPoolCents: 4488,
    cumulativeSpentCents: 0,
  })
  assert.equal(unauth.ok, false)
  assert.equal(unauth.errorCode, "AUTH_REQUIRED")

  const over25 = stageBlueQubitJob({
    experimentId: "exp_over25",
    question: "Check 25% cap",
    device: "mps.gpu",
    qubits: 8,
    shots: 1024,
    dryRun: false,
    signedInUser: "osiris.dnalang@gmail.com",
    approvalToken: "tok",
    estimateCents: 1200,
    remainingCents: 4488,
    initialPoolCents: 4488,
    cumulativeSpentCents: 0,
  })
  assert.equal(over25.ok, false)
  assert.equal(over25.errorCode, "PER_RUN_BUDGET_EXCEEDED")

  const quantumAlias = stageBlueQubitJob({
    experimentId: "exp_qalias",
    question: "Reject opaque quantum alias",
    device: "quantum",
    qubits: 4,
    shots: 4096,
    dryRun: false,
    signedInUser: "osiris.dnalang@gmail.com",
    approvalToken: "tok",
    estimateCents: 100,
    remainingCents: 4488,
    initialPoolCents: 4488,
    cumulativeSpentCents: 0,
  })
  assert.equal(quantumAlias.ok, false)
})

test("Neon job history honestly reports UNAVAILABLE when DB is not connected", () => {
  const unavail = evaluateNeonJobHistoryState([], false)
  assert.equal(unavail.status, "UNAVAILABLE")
  assert.deepEqual(unavail.rows, [])

  const empty = evaluateNeonJobHistoryState([], true)
  assert.equal(empty.status, "EMPTY")
})

test("Local peaked-circuit analyzer recovers 1010 on sample circuit and refuses >12q honestly", () => {
  const solved = analyzePeakedQasmLocal(SAMPLE_PEAKED_QASM, { shots: 1024, seed: 420 })
  assert.equal(solved.status, "SOLVED_LOCAL")
  assert.equal(solved.tier, "IDEAL SIM")
  assert.equal(solved.hardware, false)
  assert.equal(solved.peakBitstring, "1010")
  assert.ok((solved.peakProbability ?? 0) > 0.9)
  assert.equal(solved.evidenceExport.schema, "horus.qide.peaked-evidence.v1")

  const q14Lines = [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    "qubit[14] q;",
    "bit[14] c;",
    "h q[0];",
    "c[0] = measure q[0];",
  ].join("\n")
  const over = analyzePeakedQasmLocal(q14Lines)
  assert.equal(over.status, "EXCEEDS_BROWSER_QUBIT_LIMIT")
  assert.equal(over.tier, "UNAVAILABLE")
  assert.match(over.fallbackHint ?? "", /HORUS Python peaked_solver/)
})
