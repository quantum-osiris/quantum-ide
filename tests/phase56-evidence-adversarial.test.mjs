// Phase 5-6 adversarial & regression coverage: evidence receipts, release gates,
// claims firewall, BlueQubit routing, and the end-to-end local workflow.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { compileSource, simulateSource } from "../lib/quantum/engine.ts"
import { ADAPTIVE_QEC_SOURCE } from "../lib/quantum/adaptive-qec.ts"
import {
  buildEvidenceReceiptV2,
  validateHardwareReleaseRequirements,
  verifyEvidenceReceiptBundle,
  MIN_HARDWARE_SHOTS,
  MIN_HARDWARE_TRIALS,
} from "../lib/quantum/evidence-receipt.ts"
import { searchPassOrderings } from "../lib/quantum/optimizer.ts"
import { evaluateScientificClaimGuard } from "../lib/quantum/frontier-discovery.ts"
import { resolveBlueQubitDevice, isPhysicalBackendId } from "../lib/bluequbit/router.ts"
import { runPythonSubcommand } from "../scripts/bluequbit-spawn.ts"
import { buildPrCapsule, validatePrCapsule } from "../lib/osiris/pr-capsule.ts"
import { evaluateZenodoReleaseGate } from "../lib/osiris/zenodo-release-gate.ts"
import { jcsCanonicalize, jcsSha256Hex } from "../lib/osiris/jcs.ts"

const BELL_DNA = ADAPTIVE_QEC_SOURCE

function genuineBundle() {
  const sim = simulateSource(BELL_DNA, { shots: 128, seed: 42 })
  assert.ok(sim.compile.ok)
  assert.ok(Object.keys(sim.counts).length > 0, "simulation produced counts")
  return buildEvidenceReceiptV2(sim, { source: BELL_DNA, executionMode: "ui-thread-ts" })
}

// ── Evidence receipt adversarial cases ────────────────────────────────────────

test("empty receipt file is rejected as MALFORMED_PAYLOAD", () => {
  const r = verifyEvidenceReceiptBundle("")
  assert.equal(r.ok, false)
  assert.equal(r.dimensions.payload_integrity, "MALFORMED_PAYLOAD")
})

test("malformed JSON receipt is rejected", () => {
  const r = verifyEvidenceReceiptBundle("{not json")
  assert.equal(r.ok, false)
  assert.equal(r.dimensions.payload_integrity, "MALFORMED_PAYLOAD")
})

test("legacy osiris.rfc8785.v1 wrapper schema is rejected as unsupported", () => {
  const wrapped = JSON.stringify({ schema: "osiris.rfc8785.v1", sha256: "0".repeat(64), payload: { a: 1 } })
  const r = verifyEvidenceReceiptBundle(wrapped)
  assert.equal(r.ok, false)
  assert.match(r.errors.join(" "), /Unrecognized receipt schema_version/)
})

test("tampered counts break the RFC 8785 receipt digest", () => {
  const bundle = genuineBundle()
  const tampered = JSON.parse(jcsCanonicalize(bundle))
  const firstKey = Object.keys(tampered.receipt.output_digest.counts)[0]
  tampered.receipt.output_digest.counts[firstKey] += 1
  const r = verifyEvidenceReceiptBundle(tampered)
  assert.equal(r.ok, false)
  assert.equal(r.dimensions.payload_integrity, "DIGEST_MISMATCH")
})

test("genuine locally-executed bundle verifies ok and round-trips through disk", () => {
  const bundle = genuineBundle()
  const dir = mkdtempSync(path.join(tmpdir(), "osiris-e2e-"))
  const file = path.join(dir, "capsule.receipt.json")
  writeFileSync(file, jcsCanonicalize(bundle) + "\n")
  const r = verifyEvidenceReceiptBundle(readFileSync(file, "utf8"))
  assert.equal(r.ok, true)
  assert.equal(r.dimensions.payload_integrity, "INTEGRITY_VERIFIED")
  assert.equal(r.dimensions.hardware_provenance, "SIMULATION_ONLY")
  assert.equal(r.computed_receipt_sha256, bundle.receipt.receipt_sha256)
})

// ── PHYSICAL_QPU release gate (G2/G4/G5) ────────────────────────────────────────

test("hardware=true receipt without power/lineage fields is rejected", () => {
  const bundle = genuineBundle()
  const receipt = { ...bundle.receipt, executor: { ...bundle.receipt.executor, hardware: true }, evidence_class: "HARDWARE_VERIFIED" }
  const violations = validateHardwareReleaseRequirements(receipt, bundle.verification_extension)
  assert.ok(violations.some((v) => v.includes(`shots >= ${MIN_HARDWARE_SHOTS}`)))
  assert.ok(violations.some((v) => v.includes(`trials >= ${MIN_HARDWARE_TRIALS}`)))
  assert.ok(violations.some((v) => v.includes("provider_job_id")))
  assert.ok(violations.some((v) => v.includes("backend_id")))
  assert.ok(violations.some((v) => v.includes("routing_depth")))
  // And the full verifier refuses the receipt too.
  const forged = JSON.parse(jcsCanonicalize(bundle))
  forged.receipt.executor.hardware = true
  forged.receipt.evidence_class = "HARDWARE_VERIFIED"
  const r = verifyEvidenceReceiptBundle(forged)
  assert.equal(r.ok, false)
})

test("execution-class impersonation (class says HARDWARE_VERIFIED, flag false) is rejected", () => {
  const bundle = genuineBundle()
  const receipt = { ...bundle.receipt, evidence_class: "HARDWARE_VERIFIED" }
  const violations = validateHardwareReleaseRequirements(receipt, bundle.verification_extension)
  assert.ok(violations.some((v) => v.includes("Execution-class mismatch")))
})

test("broker alias 'quantum' is not a physical backend id", () => {
  assert.equal(isPhysicalBackendId("quantum"), false)
  assert.equal(isPhysicalBackendId("cpu"), false)
  assert.equal(isPhysicalBackendId("ibm_brisbane"), true)
  assert.equal(isPhysicalBackendId("H2-1"), true)
})

test("a fully-qualified hardware receipt passes the release gate", () => {
  const bundle = genuineBundle()
  const receipt = {
    ...bundle.receipt,
    executor: { ...bundle.receipt.executor, hardware: true },
    evidence_class: "HARDWARE_VERIFIED",
    execution_parameters: {
      ...bundle.receipt.execution_parameters,
      shots: 4096,
      trials: 5,
      bootstrap_ci95: [0.91, 0.97],
      permutation_p_value: 0.001,
      provider_job_id: "bq-job-12345",
      backend_id: "H2-1",
    },
  }
  const ext = {
    schema_version: "dna-lang.provenance-extension.v2",
    routing_depth: { logical_depth: 3, physical_depth: 5, physical_2q_gates: 2, swap_count: 1, dd_sequence: "NONE" },
  }
  const violations = validateHardwareReleaseRequirements(receipt, ext)
  assert.deepEqual(violations, [])
})

test("simulator receipts are exempt from the hardware gate (backward compatible)", () => {
  const bundle = genuineBundle()
  assert.deepEqual(validateHardwareReleaseRequirements(bundle.receipt, bundle.verification_extension), [])
})

// ── Claims firewall ────────────────────────────────────────────────────────────

test("claims firewall denies hardware/advantage claims from a simulator run", () => {
  const base = {
    executionClass: "CLASSICAL_SIMULATOR",
    evidenceClass: "SIMULATED",
    hardware: false,
    verificationStatus: "VERIFIED",
    improvesCompilationObjectives: true,
    reducesPhysicalResources: true,
    achievesLogicalBreakEven: false,
    novelDominantMotif: false,
  }
  const hw = evaluateScientificClaimGuard({ ...base, requestedClaim: "HARDWARE_EXECUTION_IMPROVEMENT" })
  assert.equal(hw.allowed, false)
  assert.equal(hw.effectiveClaim, "COMPILATION_IMPROVEMENT")
  const adv = evaluateScientificClaimGuard({ ...base, requestedClaim: "ALGORITHMIC_QUANTUM_ADVANTAGE", asymptoticProofProvided: false })
  assert.equal(adv.allowed, false)
  assert.equal(adv.nullResult, true)
  const unverified = evaluateScientificClaimGuard({ ...base, requestedClaim: "COMPILATION_IMPROVEMENT", verificationStatus: "UNKNOWN" })
  assert.equal(unverified.allowed, false)
})

// ── BlueQubit router ──────────────────────────────────────────────────────────

test("device quantum without authorization refuses; alias backend refuses first", () => {
  const noAuth = resolveBlueQubitDevice(
    { device: "quantum", qubits: 20, shots: 4096, trials: 5, hardwareRequested: true, backendId: "laboratory-20" },
    { hardwareAuthorized: false, hasApiKey: false },
  )
  assert.equal(noAuth.ok, false)
  assert.equal(noAuth.errorCode, "HARDWARE_NOT_AUTHORIZED")
  const alias = resolveBlueQubitDevice(
    { device: "quantum", qubits: 20, shots: 4096, trials: 5, hardwareRequested: true, backendId: "quantum", authorization: "tok" },
    { hardwareAuthorized: true, hasApiKey: true },
  )
  assert.equal(alias.ok, false)
  assert.equal(alias.errorCode, "ANOM-UNKNOWN-BACKEND")
  const lowPower = resolveBlueQubitDevice(
    { device: "quantum", qubits: 20, shots: 1024, trials: 5, hardwareRequested: true, backendId: "laboratory-20", authorization: "tok" },
    { hardwareAuthorized: true, hasApiKey: true },
  )
  assert.equal(lowPower.ok, false)
  assert.equal(lowPower.errorCode, "INSUFFICIENT_POWER")
  const ok = resolveBlueQubitDevice(
    { device: "quantum", qubits: 20, shots: 4096, trials: 5, hardwareRequested: true, backendId: "laboratory-20", authorization: "tok" },
    { hardwareAuthorized: true, hasApiKey: true },
  )
  assert.equal(ok.ok, true)
  assert.equal(ok.executionClass, "PHYSICAL_QPU")
})

test("classical auto-routing rules: exact <=34Q, mps beyond, pauli-path observable-only", () => {
  const small = resolveBlueQubitDevice({ qubits: 10, shots: 1024 }, { hardwareAuthorized: false, hasApiKey: false })
  assert.deepEqual([small.ok, small.device, small.executionClass], [true, "cpu", "CLASSICAL_SIMULATOR"])
  const big = resolveBlueQubitDevice({ qubits: 40, shots: 1024 }, { hardwareAuthorized: false, hasApiKey: false })
  assert.equal(big.ok && big.device, "mps.cpu")
  const obs = resolveBlueQubitDevice({ qubits: 100, shots: 1024, observableOnly: true }, { hardwareAuthorized: false, hasApiKey: false })
  assert.equal(obs.ok && obs.device, "pauli-path")
  assert.equal(obs.ok && obs.expectationsOnly, true)
})

// ── Phase 5 worker bridge via real subprocess ─────────────────────────────────

const BQ_REQUEST = {
  schema_version: "osiris.bluequbit-request.v1",
  request_id: "node-test-0001",
  source:
    'OPENQASM 3.0;\ninclude "qelib1.inc";\nqubit[2] q;\nbit[2] c;\nh q[0];\ncx q[0], q[1];\nc[0] = measure q[0];\nc[1] = measure q[1];\n',
  device: "cpu",
  qubits: 2,
  shots: 128,
  seed: 42,
  routing: { logical_depth: 3, physical_depth: 3, physical_2q_gates: 1, swap_count: 0, dd_sequence: "NONE" },
}

test("bluequbit_runner.py classical path emits a verifiable v2 receipt (real subprocess)", () => {
  const res = runPythonSubcommand("bluequbit_runner.py", [], JSON.stringify(BQ_REQUEST), { timeoutMs: 120_000 })
  assert.equal(res.ok, true, res.stderr)
  const out = JSON.parse(res.stdout)
  assert.equal(out.ok, true)
  assert.equal(out.execution_class, "CLASSICAL_SIMULATOR")
  assert.match(out.receipt_sha256, /^[0-9a-f]{64}$/)
})

test("bluequbit_runner.py refuses unauthorized hardware dispatch (exit 3, no receipt)", () => {
  const hw = { ...BQ_REQUEST, device: "quantum", hardware: true, hardware_requested: true, backend_id: "quantum", shots: 1024 }
  const res = runPythonSubcommand("bluequbit_runner.py", [], JSON.stringify(hw), { timeoutMs: 60_000 })
  assert.equal(res.ok, false)
  assert.equal(res.code, 3)
  const out = JSON.parse(res.stdout)
  assert.equal(out.ok, false)
  assert.equal(out.error_code, "ANOM-UNKNOWN-BACKEND")
})

test("bluequbit_runner.py rejects unknown request fields (fail closed on input)", () => {
  const bad = { ...BQ_REQUEST, evil: "payload" }
  const res = runPythonSubcommand("bluequbit_runner.py", [], JSON.stringify(bad), { timeoutMs: 60_000 })
  assert.equal(res.code, 1)
  assert.equal(JSON.parse(res.stdout).error_code, "UNKNOWN_FIELDS")
})

test("bluequbit_async.py submit/poll/replay: identical request replays, never re-executes", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bq-jobs-"))
  const sub = (req) => runPythonSubcommand("bluequbit_async.py", ["--jobs-dir", dir, "submit", "--request", writeTmp(req)], JSON.stringify(req), { timeoutMs: 60_000 })
  const first = JSON.parse(sub(BQ_REQUEST).stdout)
  assert.equal(first.status, "QUEUED")
  assert.equal(first.replayed, false)
  const poll = runPythonSubcommand("bluequbit_async.py", ["--jobs-dir", dir, "poll", "--run-id", first.run_id], "", { timeoutMs: 120_000 })
  assert.equal(JSON.parse(poll.stdout).status, "COMPLETED")
  const again = JSON.parse(sub(BQ_REQUEST).stdout)
  assert.equal(again.replayed, true)
  assert.equal(again.run_id, first.run_id)
})

function writeTmp(obj) {
  const f = path.join(mkdtempSync(path.join(tmpdir(), "bq-req-")), "req.json")
  writeFileSync(f, JSON.stringify(obj))
  return f
}

// ── Phase 6: PR capsule + Zenodo release gate ─────────────────────────────────

test("PR capsule: genuine bundle exports as JCS receipt and validates; tampered rejected", () => {
  const bundle = genuineBundle()
  const capsule = buildPrCapsule(bundle)
  assert.match(capsule.receiptFile, /^evidence\/.+\.receipt\.json$/)
  assert.equal(capsule.executionClass, "CLASSICAL_SIMULATOR")
  const v = validatePrCapsule(capsule.files[0].content)
  assert.equal(v.ok, true)
  const firstKey = Object.keys(bundle.receipt.output_digest.counts)[0]
  const tampered = capsule.files[0].content.replace(`"${firstKey}"`, `"${firstKey.slice(0, -1)}X"`)
  const v2 = validatePrCapsule(tampered)
  assert.equal(v2.ok, false)
  const legacy = JSON.stringify({ schema: "osiris.rfc8785.v1", sha256: "0".repeat(64), payload: {} })
  const v3 = validatePrCapsule(legacy)
  assert.equal(v3.ok, false)
  assert.equal(v3.errorCode, "UNSUPPORTED_SCHEMA")
})

test("Zenodo gate: simulator capsule mints with SIMULATED label; hardware blocked; unmerged blocked", () => {
  const bundle = genuineBundle()
  const raw = jcsCanonicalize(bundle)
  const sim = evaluateZenodoReleaseGate({ receiptRaw: raw, prMerged: true, approvalTokenValid: false })
  assert.equal(sim.allow, true)
  assert.equal(sim.kind, "MINT_SIMULATED")
  assert.ok(sim.labels.some((l) => l.includes("SIMULATED")))

  const forged = JSON.parse(raw)
  forged.receipt.executor.hardware = true
  forged.receipt.evidence_class = "HARDWARE_VERIFIED"
  const hw = evaluateZenodoReleaseGate({ receiptRaw: jcsCanonicalize(forged), prMerged: true, approvalTokenValid: true })
  assert.equal(hw.allow, false)
  assert.equal(hw.kind, "BLOCKED_RECEIPT_INVALID") // digest broken by the forgery itself

  const unmerged = evaluateZenodoReleaseGate({ receiptRaw: raw, prMerged: false, approvalTokenValid: true })
  assert.equal(unmerged.allow, false)
  assert.equal(unmerged.kind, "BLOCKED_NOT_MERGED")

  const garbage = evaluateZenodoReleaseGate({ receiptRaw: "", prMerged: true, approvalTokenValid: true })
  assert.equal(garbage.allow, false)
  assert.equal(garbage.kind, "BLOCKED_RECEIPT_INVALID")
})

// ── End-to-end local workflow: compile -> route -> simulate -> receipt -> verify ──

test("e2e: intent -> compile -> topology route -> simulate -> v2 receipt -> verify", () => {
  const compiled = compileSource(BELL_DNA)
  assert.ok(compiled.ok)
  const routed = searchPassOrderings(BELL_DNA, { topology: "heavy_hex", seed: 20261213 })
  assert.ok(routed.ok && routed.best)
  const prm = routed.best.hardwareBreakdown?.post_routing_metrics
  const sim = simulateSource(BELL_DNA, { shots: 512, seed: 20261213 })
  const bundle = buildEvidenceReceiptV2(sim, {
    source: BELL_DNA,
    executionMode: "ui-thread-ts",
    routingDepth: {
      logical_depth: compiled.metrics.depth,
      physical_depth: compiled.metrics.depth + 2 * (prm?.inserted_swaps ?? 0),
      physical_2q_gates: prm?.native_2q_count ?? compiled.metrics.twoQubitGates,
      swap_count: prm?.inserted_swaps ?? 0,
      dd_sequence: "NONE",
      topology: "heavy_hex_heron_r2",
    },
  })
  const raw = jcsCanonicalize(bundle)
  const report = verifyEvidenceReceiptBundle(raw)
  assert.equal(report.ok, true)
  assert.equal(report.dimensions.execution_provenance, "SIMULATED")
  assert.equal(report.dimensions.hardware_provenance, "SIMULATION_ONLY")
  // Integer shot conservation (G3)
  const total = Object.values(bundle.receipt.output_digest.counts).reduce((a, b) => a + b, 0)
  assert.equal(total, 512)
  assert.equal(jcsSha256Hex(bundle.receipt) === bundle.receipt.receipt_sha256, false) // receipt_sha256 is over the preimage, not the whole receipt
  assert.equal(report.computed_receipt_sha256, bundle.receipt.receipt_sha256)
})
