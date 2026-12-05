import assert from "node:assert/strict"
import test from "node:test"

import { runMultiBackendBenchmark } from "../lib/osiris/benchmarks.ts"
import { GENESIS_PREV_HASH } from "../lib/osiris/evidence-ledger.ts"
import { jcsSha256Hex } from "../lib/osiris/jcs.ts"
import {
  ExecutionReceiptV2SubmissionSchema,
  buildQuantumAgentLabExecutionSummary,
  classifyReceiptIdempotency,
  computeCanonicalReceiptSha256,
  validateReceiptSubmissionIntegrity,
} from "../lib/osiris/research-execution-status.ts"

const ORG_ID = "11111111-2222-4333-8444-555555555555"

test("BlueQubit 0.19.1b1 Tier-2 targets run in benchmark_runs without claiming hardware=true", () => {
  const res = runMultiBackendBenchmark({
    title: "BlueQubit Tier-2 Verification Matrix",
    source: "OPENQASM 3.0;\nqubit[2] q;\nh q[0];\ncx q[0], q[1];\n",
    shots: 256,
    seed: 7,
    backends: ["statevector", "bluequbit_gpu", "bluequbit_mps_gpu", "bluequbit_pauli_path"],
  })
  assert.equal(res.ok, true)
  assert.equal(res.results.length, 4)
  for (const row of res.results) {
    assert.equal(row.hardware, false)
  }
  const mpsRow = res.results.find((r) => r.backend === "bluequbit_mps_gpu")
  assert.ok(mpsRow)
  assert.equal(mpsRow.evidenceClass, "STATIC_ESTIMATE")
})

test("ExecutionReceiptV2 JCS integrity, provenance anti-spoofing, and idempotent replay", () => {
  const receiptBody = {
    backend: "bluequbit:mps.gpu",
    circuit_name: "staggered_xy4",
    execution_mode: "local",
    hardware: false,
    schema: "osiris.bluequbit.execution-receipt.v2",
    shots: 1024,
  }
  const receiptSha = computeCanonicalReceiptSha256(receiptBody)
  const entrySha = jcsSha256Hex({ seq: 0, receiptSha })

  const validSub = ExecutionReceiptV2SubmissionSchema.parse({
    orgId: ORG_ID,
    receiptId: "rcpt-bq-0001",
    nodeId: "NODE_BETA_WORKSTATION",
    capsuleSha256: "a".repeat(64),
    receiptSha256: receiptSha,
    sourceSha256: "b".repeat(64),
    qasmSha256: "c".repeat(64),
    outputSha256: "d".repeat(64),
    evidenceClass: "SIMULATED",
    signatureStatus: "UNSIGNED",
    ledgerSequence: 0,
    entrySha256: entrySha,
    previousEntrySha256: GENESIS_PREV_HASH,
    receiptJson: receiptBody,
  })

  const checkOk = validateReceiptSubmissionIntegrity(validSub)
  assert.equal(checkOk.ok, true)

  // Spoofing HARDWARE_VERIFIED on a BlueQubit simulator receipt must fail closed
  const spoofed = { ...validSub, evidenceClass: "HARDWARE_VERIFIED" }
  const checkSpoof = validateReceiptSubmissionIntegrity(spoofed)
  assert.equal(checkSpoof.ok, false)
  if (!checkSpoof.ok) {
    assert.equal(checkSpoof.code, "PROVENANCE_SPOOF_BLOCKED")
  }

  // Idempotent replay vs conflict detection
  const persistedRow = {
    receipt_id: validSub.receiptId,
    org_id: validSub.orgId,
    workspace_id: null,
    node_id: validSub.nodeId,
    capsule_sha256: validSub.capsuleSha256,
    receipt_sha256: validSub.receiptSha256,
    source_sha256: validSub.sourceSha256,
    qasm_sha256: validSub.qasmSha256,
    output_sha256: validSub.outputSha256,
    evidence_class: validSub.evidenceClass,
    signature_status: validSub.signatureStatus,
    signer_key_id: null,
    ledger_sequence: 0,
    entry_sha256: validSub.entrySha256,
    previous_entry_sha256: validSub.previousEntrySha256,
    receipt_json: validSub.receiptJson,
    created_at: "2026-12-01T12:00:00Z",
  }

  assert.equal(classifyReceiptIdempotency(validSub, null).kind, "INSERT_READY")
  assert.equal(classifyReceiptIdempotency(validSub, persistedRow).kind, "IDEMPOTENT_REPLAY")
  assert.equal(
    classifyReceiptIdempotency({ ...validSub, receiptSha256: "f".repeat(64) }, persistedRow).kind,
    "CONFLICT_TAMPER",
  )

  // Summary reports explicit empty state when 0 rows exist, and verifies chain when populated
  const emptySummary = buildQuantumAgentLabExecutionSummary({
    orgId: ORG_ID,
    receipts: [],
    benchmarks: [],
    nodes: [],
  })
  assert.equal(emptySummary.emptyStateReason, "NO_RECORDED_EXECUTIONS")

  const popSummary = buildQuantumAgentLabExecutionSummary({
    orgId: ORG_ID,
    receipts: [persistedRow],
    benchmarks: [],
    nodes: [
      {
        node_id: "NODE_BETA_WORKSTATION",
        substrate_role: "NODE_BETA_DESKTOP",
        display_name: "WSL2 Workstation",
        status: "ACTIVE",
        last_heartbeat_at: "2026-12-01T12:00:00Z",
      },
    ],
  })
  assert.equal(popSummary.emptyStateReason, null)
  assert.equal(popSummary.chainIntegrity.ok, true)
  assert.equal(popSummary.countsByEvidenceClass.SIMULATED, 1)
  assert.equal(popSummary.activeNodes, 1)
})
