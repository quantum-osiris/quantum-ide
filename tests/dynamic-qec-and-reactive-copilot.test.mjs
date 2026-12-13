// Comprehensive regression tests for the 4 OSIRIS Quantum Agent Lab architecture upgrades:
// 1. DNA-Lang v2 & Extended OpenQASM 3.0 transpiler + dynamic trajectory simulator + [[5,1,3]] Laflamme Perfect QEC
// 2. Compositional local-window translation validation (32Q+ Merkle root), Choi CPTP channel equivalence, & topology fitness
// 3. Static Tier-1/Tier-2 capability classifier + Python osiris-cli dynamic CPTP capsule execution parity
// 4. Reactive WorkbenchContextSnapshot, AST-anchored dynamic Copilot prompts, & SHA-256-guarded bidirectional patching

import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import path from "node:path"

import { ADAPTIVE_QEC_SOURCE } from "../lib/quantum/adaptive-qec.ts"
import { opsFromGates } from "../lib/quantum/circuit-ops.ts"
import { compileSource, sha256Hex, simulateSource } from "../lib/quantum/engine.ts"
import {
  buildCompositionalWindowReport,
  checkCptpChannelEquivalence,
  computeCertificatesMerkleRoot,
  verifyLocalWindow,
} from "../lib/quantum/equivalence.ts"
import {
  buildEvidenceReceiptV2,
  verifyEvidenceReceiptBundle,
} from "../lib/quantum/evidence-receipt.ts"
import {
  ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE,
  ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE,
  LAFLAMME_513_DNA_SOURCE,
  LAFLAMME_513_QASM_SOURCE,
  runLaflamme513ValidationSuite,
} from "../lib/quantum/laflamme-513.ts"
import { searchPassOrderings } from "../lib/quantum/optimizer.ts"
import { classifyExecutionTier } from "../lib/quantum/tier-classifier.ts"
import { buildExecutionCapsule } from "../lib/osiris/capsule.ts"
import {
  runDeterministicCopilotTurn,
  validatePatchApplication,
} from "../lib/osiris/copilot-tools.ts"
import {
  buildWorkbenchContextSnapshot,
  formatWorkbenchSnapshotForPrompt,
  generateDynamicPrompts,
} from "../lib/osiris/workbench-context.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

// ── Track 1: DNA-Lang v2, Extended OpenQASM 3.0 & [[5,1,3]] Laflamme QEC ──────

test("DNA-Lang v2 [[5,1,3]] Laflamme Perfect Code recovers 100% across all 16 {I, X, Y, Z} fault branches", () => {
  const compiled = compileSource(LAFLAMME_513_DNA_SOURCE)
  assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("; "))
  assert.equal(compiled.language, "dna-lang")
  assert.equal(compiled.programName, "LaflammePerfect513")
  assert.equal(compiled.numQubits, 6)
  assert.equal(compiled.hasClassicalFeedForward, true)
  assert.equal(compiled.metrics.resets, 4)

  const suite = runLaflamme513ValidationSuite(64, 42)
  assert.equal(suite.cases.length, 16)
  for (const c of suite.cases) {
    assert.equal(
      c.passed,
      true,
      `Failed Laflamme [[5,1,3]] branch ${c.faultLabel}: recovery=${c.recoveredShare}`,
    )
    assert.equal(c.recoveredShare, 1)
  }
})

test("OpenQASM 3.0 [[5,1,3]] with gate, def, register slices q[0:5], reset, and 15-branch if recovers arbitrary state", () => {
  const compiled = compileSource(LAFLAMME_513_QASM_SOURCE)
  assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("; "))
  assert.equal(compiled.numQubits, 6)
  assert.equal(compiled.hasClassicalFeedForward, true)

  const sim = simulateSource(LAFLAMME_513_QASM_SOURCE, { shots: 128, seed: 42 })
  assert.equal(sim.ok, true)
  let recovered = 0
  for (const [bs, count] of Object.entries(sim.counts)) {
    if (bs.slice(-5) === "00000") recovered += count
  }
  assert.equal(recovered, 128)
})

test("Dynamic single-round and multi-round (for int r in [0:2]) OpenQASM 3.0 AdaptiveQEC compile and recover 100%", () => {
  const dyn = compileSource(ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE)
  assert.equal(dyn.ok, true)
  assert.equal(dyn.metrics.threeQubitGates, 0)
  assert.equal(dyn.metrics.twoQubitGates, 8)
  const simDyn = simulateSource(ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE, { shots: 256, seed: 42 })
  assert.equal(simDyn.counts["11000"], 256)

  const mr = compileSource(ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE)
  assert.equal(mr.ok, true, mr.diagnostics.map((d) => d.message).join("; "))
  assert.equal(mr.metrics.resets, 4) // 2 ancillas reset on r=0 and r=1, skipped on r=2
  const simMr = simulateSource(ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE, { shots: 128, seed: 42 })
  let mrRecovered = 0
  for (const [bs, count] of Object.entries(simMr.counts)) {
    if (bs.slice(-3) === "000") mrRecovered += count
  }
  assert.equal(mrRecovered, 128)
})

test("Causal feed-forward soundness rejects conditionals on unmeasured classical bits while accepting measured bits", () => {
  const unmeasured = compileSource("OPENQASM 3.0;\nqubit[1] q;\nbit[1] c;\nif (c[0] == 1) x q[0];")
  assert.equal(unmeasured.ok, false)

  const measured = compileSource(
    "OPENQASM 3.0;\nqubit[1] q;\nbit[1] c;\nx q[0];\nc[0] = measure q[0];\nif (c[0] == 1) x q[0];\nc[0] = measure q[0];",
  )
  assert.equal(measured.ok, true)
  const sim = simulateSource(
    "OPENQASM 3.0;\nqubit[1] q;\nbit[1] c;\nx q[0];\nc[0] = measure q[0];\nif (c[0] == 1) x q[0];\nc[0] = measure q[0];",
    { shots: 64, seed: 7 },
  )
  assert.equal(sim.counts["0"], 64)
})

// ── Track 2: Local-Window Translation Validation, Choi CPTP & Topology Fitness ─

test("Compositional local-window translation validation scales to 32-qubit circuits with deterministic Merkle root", () => {
  // Direct unit check on local window (H * H = I on global qubit 27)
  const certOk = verifyLocalWindow(
    0,
    "cancel-inverses",
    [
      { op: "h", qubits: [27], params: [] },
      { op: "h", qubits: [27], params: [] },
    ],
    [],
    [0, 1],
    [0, -1],
  )
  assert.equal(certOk.verified, true)
  assert.ok(certOk.max_delta_u <= 1e-12)

  // Tampered non-equivalent replacement must fail local-window verification
  const certBad = verifyLocalWindow(
    1,
    "cancel-inverses",
    [{ op: "h", qubits: [27], params: [] }],
    [{ op: "x", qubits: [27], params: [] }],
    [0, 0],
    [0, 0],
  )
  assert.equal(certBad.verified, false)
  assert.ok(certBad.max_delta_u > 0.5)

  // 32-qubit circuit (> 12Q browser dense statevector limit) optimized & proven via local windows
  const qasm32 = [
    "OPENQASM 3.0;",
    "qubit[32] q;",
    "bit[32] c;",
    "h q[0];",
    "h q[0];",
    "rz(0.25) q[19];",
    "rz(0.50) q[19];",
    "cx q[14], q[31];",
    "cx q[14], q[31];",
    "x q[31];",
    "measure q -> c;",
  ].join("\n")

  const res = searchPassOrderings(qasm32)
  assert.equal(res.ok, true)
  assert.equal(res.numQubits, 32)
  assert.ok(res.localWindowVerification)
  assert.equal(res.localWindowVerification.all_windows_verified, true)
  assert.ok(res.localWindowVerification.rewrite_count >= 3)
  assert.ok(res.localWindowVerification.cumulative_delta_u_upper_bound < 1e-12)
  assert.match(res.localWindowVerification.certificates_merkle_root, /^[0-9a-f]{64}$/)
  assert.equal(
    res.localWindowVerification.certificates_merkle_root,
    computeCertificatesMerkleRoot(res.localWindowVerification.rewrite_certificates),
  )
})

test("Choi-Jamiolkowski CPTP channel equivalence proves Coherent 3-Toffoli QEC === Dynamic Feed-Forward QEC on 3Q data subspace", () => {
  const coherentComp = compileSource(ADAPTIVE_QEC_SOURCE)
  const dynamicComp = compileSource(ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE)
  assert.equal(coherentComp.ok, true)
  assert.equal(dynamicComp.ok, true)

  // Strip terminal data-qubit measurements so we compare the exact 3-qubit quantum recovery channel E(rho)
  const coherentOps = opsFromGates(coherentComp.gates).filter((g) => !(g.op === "measure" && g.qubits[0] < 3))
  const dynamicOps = opsFromGates(dynamicComp.gates).filter((g) => !(g.op === "measure" && g.qubits[0] < 3))

  const verdict = checkCptpChannelEquivalence(coherentOps, dynamicOps, 5, { dataQubits: [0, 1, 2] })
  assert.equal(verdict.status, "EQUIVALENT", verdict.reason)
  assert.equal(verdict.classification, "CPTP_CHANNEL_EQUIVALENT")
  assert.ok(verdict.max_delta_choi !== null && verdict.max_delta_choi < 1e-12)
  assert.ok(verdict.process_fidelity !== null && Math.abs(verdict.process_fidelity - 1) < 1e-12)

  // Negative control: corrupt one conditional recovery target (flip q[2] instead of q[1] on syndrome 11)
  const corruptedSrc = ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE.replace(
    "if (s[0] == 1 && s[1] == 1) { x q[1]; }",
    "if (s[0] == 1 && s[1] == 1) { x q[2]; }",
  )
  assert.notEqual(corruptedSrc, ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE)
  const corruptedComp = compileSource(corruptedSrc)
  assert.equal(corruptedComp.ok, true)
  const corruptedOps = opsFromGates(corruptedComp.gates).filter((g) => !(g.op === "measure" && g.qubits[0] < 3))
  const badVerdict = checkCptpChannelEquivalence(coherentOps, corruptedOps, 5, { dataQubits: [0, 1, 2] })
  assert.equal(badVerdict.status, "NOT_EQUIVALENT")
})

test("Hardware-aware Heavy-Hex and QCCD pass-ordering fitness & RFC 8785 verification_extension tamper defense", () => {
  const hh = searchPassOrderings(ADAPTIVE_QEC_SOURCE, { topology: "heavy_hex" })
  const qccd = searchPassOrderings(ADAPTIVE_QEC_SOURCE, { topology: "qccd" })
  assert.equal(hh.ok, true)
  assert.equal(qccd.ok, true)
  const hhBackend = hh.best?.hardwareBreakdown
  const qccdBackend = qccd.best?.hardwareBreakdown
  assert.equal(hhBackend?.architecture, "heavy_hex")
  assert.equal(qccdBackend?.architecture, "qccd")
  // Heavy-Hex must insert SWAPs for 3x Toffolis on sparse degree-2/3 graph, whereas all-to-all QCCD inserts 0 SWAPs
  assert.ok((hhBackend?.post_routing_metrics.inserted_swaps ?? 0) > 0)
  assert.equal(qccdBackend?.post_routing_metrics.inserted_swaps, 0)
  assert.ok(
    (hhBackend?.post_routing_metrics.native_2q_count ?? 0) >
      (qccdBackend?.post_routing_metrics.native_2q_count ?? 0),
  )

  // Mint RFC 8785 Evidence Receipt v2 with verification_extension & verify tamper detection
  const dynPass = searchPassOrderings(ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE, { topology: "heavy_hex" })
  const sim = simulateSource(ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE, { shots: 256, seed: 42 })
  const bundle = buildEvidenceReceiptV2(sim, {
    source: ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE,
    verificationExtension: {
      local_window_verification: dynPass.localWindowVerification,
      cptp_channel_verification: dynPass.cptpEquivalence,
      target_backend: dynPass.best?.hardwareBreakdown,
    },
  })
  assert.ok(bundle.verification_extension)
  assert.match(bundle.verification_extension_sha256 ?? "", /^[0-9a-f]{64}$/)

  const checkOk = verifyEvidenceReceiptBundle(bundle)
  assert.equal(checkOk.ok, true, checkOk.errors.join("; "))

  // Tampering with verification_extension invalidates JCS SHA-256 digest
  const tampered = structuredClone(bundle)
  tampered.verification_extension.target_backend.post_routing_metrics.inserted_swaps += 99
  const checkTampered = verifyEvidenceReceiptBundle(tampered)
  assert.equal(checkTampered.ok, false)
  assert.ok(checkTampered.errors.some((f) => f.includes("verification_extension_sha256 mismatch")))
})

// ── Track 3: Capability Classifier & Python osiris-cli Dynamic Capsule Parity ─

test("Static capability classifier routes unitary, dynamic <=12Q CPTP, and >12Q / Deep QEC Tier-2 circuits", () => {
  const u = classifyExecutionTier(ADAPTIVE_QEC_SOURCE, { filename: "adaptive_qec.dna" })
  assert.equal(u.tier, "tier1_browser_worker")
  assert.equal(u.plane, "tier1_browser_unitary")
  assert.equal(u.isDynamicCptp, false)
  assert.equal(u.browserRunnable, true)

  const dyn = classifyExecutionTier(LAFLAMME_513_DNA_SOURCE, { filename: "laflamme_513.dna" })
  assert.equal(dyn.tier, "tier1_browser_worker")
  assert.equal(dyn.plane, "tier1_browser_dynamic_cptp")
  assert.equal(dyn.isDynamicCptp, true)
  assert.equal(dyn.browserRunnable, true)
  assert.equal(dyn.detectedCapabilities.hasClassicalFeedForward, true)
  assert.equal(dyn.detectedCapabilities.hasMidCircuitReset, true)

  const wide = classifyExecutionTier("OPENQASM 3.0;\nqubit[20] q;\nbit[20] c;\nh q[0];\nmeasure q -> c;")
  assert.equal(wide.tier, "tier2_osiris_cli")
  assert.equal(wide.plane, "tier2_osiris_cli")
  assert.equal(wide.browserRunnable, false)

  const forcedCli = classifyExecutionTier(LAFLAMME_513_DNA_SOURCE, { deepQecCliChecked: true })
  assert.equal(forcedCli.tier, "tier2_osiris_cli")
  assert.equal(forcedCli.plane, "tier2_osiris_cli")
})

test("Python worker/osiris_capsule_handler.py executes dynamic Laflamme [[5,1,3]] capsule and emits verifiable RFC 8785 receipt", () => {
  const compiled = compileSource(LAFLAMME_513_DNA_SOURCE)
  assert.equal(compiled.ok, true)

  const capsule = buildExecutionCapsule({
    source: LAFLAMME_513_DNA_SOURCE,
    qasm: compiled.openqasm3,
    shots: 64,
    seed: 42,
    noise: { depolarizing: 0, dephasing: 0, readout: 0 },
    scope: "local:sim-only",
    hardware: false,
  })

  const pyOut = execFileSync(
    "python3",
    [
      "-c",
      [
        "import json, sys",
        "from worker.osiris_capsule_handler import CapsuleExecutionRuntime",
        "cap = json.loads(sys.stdin.read())",
        'res = CapsuleExecutionRuntime().execute_capsule(cap, now_iso="2026-11-30T00:05:00.000Z")',
        "print(json.dumps(res))",
      ].join("; "),
    ],
    {
      cwd: ROOT,
      input: JSON.stringify(capsule),
      encoding: "utf8",
    },
  )

  const parsed = JSON.parse(pyOut)
  assert.equal(parsed.ok, true, JSON.stringify(parsed))
  const bundle = parsed.receipt_bundle
  assert.ok(bundle)
  const counts = bundle.receipt.output_digest.counts
  const recovered = Object.entries(counts).reduce((acc, [bs, cnt]) => (bs.slice(-5) === "00000" ? acc + cnt : acc), 0)
  assert.equal(recovered, 64)

  const verified = verifyEvidenceReceiptBundle(bundle)
  assert.equal(verified.ok, true, verified.errors.join("; "))
})

// ── Track 4: Reactive WorkbenchContextSnapshot, Dynamic Chips & Patch Guard ───

test("Reactive WorkbenchContextSnapshot & generateDynamicPrompts adapt to AST errors, Toffolis, Dynamic CPTP, and Stale runs", () => {
  // 1. Broken AST -> top chip is FIX AST with Playwright testId preserved, and local turn repairs it
  const brokenSrc = "OPENQASM 3.0;\nqubit[2] q;\nbit[2] c;\nh q[4];\nmeasure q -> c;"
  const brokenCtx = buildWorkbenchContextSnapshot({
    activeFile: "broken.qasm",
    activeSource: brokenSrc,
  })
  assert.equal(brokenCtx.astSummary.parseSuccess, false)
  assert.ok(brokenCtx.diagnostics.length > 0)
  const brokenChips = generateDynamicPrompts(brokenCtx)
  assert.equal(brokenChips[0].badge, "FIX AST")
  assert.equal(brokenChips[0].testId, "copilot-starter-explain-optimize")

  const repairTurn = runDeterministicCopilotTurn({
    prompt: brokenChips[0].prompt,
    activeFile: "broken.qasm",
    activeSource: brokenSrc,
  })
  assert.ok(repairTurn.patch)
  assert.equal(compileSource(repairTurn.patch.updatedContent).ok, true)

  // 2. Coherent Toffoli QEC (adaptive_qec.dna) -> OPTIMIZE & VERIFY + DYNAMIC LOWERING chips
  const qecSim = simulateSource(ADAPTIVE_QEC_SOURCE, { shots: 256, seed: 42 })
  const qecCtx = buildWorkbenchContextSnapshot({
    activeFile: "adaptive_qec.dna",
    activeSource: ADAPTIVE_QEC_SOURCE,
    simResult: qecSim,
    isResultStale: false,
  })
  const qecChips = generateDynamicPrompts(qecCtx)
  assert.equal(qecChips[0].badge, "OPTIMIZE & VERIFY")
  assert.equal(qecChips[0].testId, "copilot-starter-explain-optimize")
  assert.ok(qecChips.some((c) => c.badge === "DYNAMIC LOWERING"))
  assert.match(formatWorkbenchSnapshotForPrompt(qecCtx), /Seeded Pass-Search Winner/)

  // Clicking DYNAMIC LOWERING chip produces Choi CPTP verified patch + SHA-256 stale-buffer defense
  const dynChip = qecChips.find((c) => c.badge === "DYNAMIC LOWERING")
  assert.ok(dynChip)
  const dynTurn = runDeterministicCopilotTurn({
    prompt: dynChip.prompt,
    activeFile: "adaptive_qec.dna",
    activeSource: ADAPTIVE_QEC_SOURCE,
  })
  assert.ok(dynTurn.patch)
  assert.equal(dynTurn.equivalenceClassification, "CPTP_CHANNEL_EQUIVALENT")

  // Needs non-unitary confirmation before applying, passes once confirmed, blocks if buffer mutates
  const unconfirmed = validatePatchApplication(dynTurn.patch, ADAPTIVE_QEC_SOURCE, false)
  assert.equal(unconfirmed.allowed, false)
  assert.equal(unconfirmed.errorCode, "CONFIRMATION_REQUIRED_FOR_NON_UNITARY_EQUIVALENCE")

  const confirmed = validatePatchApplication(dynTurn.patch, ADAPTIVE_QEC_SOURCE, true)
  assert.equal(confirmed.allowed, true)

  const staleCheck = validatePatchApplication(dynTurn.patch, `${ADAPTIVE_QEC_SOURCE}\n// edited`, true)
  assert.equal(staleCheck.allowed, false)
  assert.equal(staleCheck.errorCode, "STALE_BUFFER_SHA256_MISMATCH")

  // 3. Dynamic CPTP circuit (laflamme_513.dna) + stale buffer -> CPTP & BREAK-EVEN + STALE BUFFER chips
  const lafCtx = buildWorkbenchContextSnapshot({
    activeFile: "laflamme_513.dna",
    activeSource: LAFLAMME_513_DNA_SOURCE,
    isResultStale: true,
  })
  const lafChips = generateDynamicPrompts(lafCtx)
  assert.ok(lafChips.some((c) => c.badge === "CPTP & BREAK-EVEN"))
  assert.ok(lafChips.some((c) => c.badge === "STALE BUFFER"))

  // 4. 2Q Bell state upgrade to Laflamme [[5,1,3]]
  const bellSrc = "organism Bell {\n  gene entangle() [a, b] { helix a; bond a, b; }\n  genome { entangle() @ [0, 1]; }\n}"
  const bellCtx = buildWorkbenchContextSnapshot({
    activeFile: "bell_state.dna",
    activeSource: bellSrc,
  })
  const bellChips = generateDynamicPrompts(bellCtx)
  const lafUpgradeChip = bellChips.find((c) => c.id === "upgrade-to-laflamme-or-bitflip-qec")
  assert.ok(lafUpgradeChip)
  const lafTurn = runDeterministicCopilotTurn({
    prompt: lafUpgradeChip.prompt,
    activeFile: "bell_state.dna",
    activeSource: bellSrc,
  })
  assert.ok(lafTurn.patch)
  assert.equal(compileSource(lafTurn.patch.updatedContent).numQubits, 6)
})

test("Workbench & Copilot UI preserve determinism, zero Math.random, zero WebAssembly claims, and reactive bindings", () => {
  const copilotUi = read("components/workbench/osiris-copilot-panel.tsx")
  const workbenchUi = read("components/workbench/osiris-ide-workbench.tsx")

  assert.ok(!copilotUi.includes("Math.random"), "osiris-copilot-panel.tsx must not use Math.random()")
  assert.ok(!copilotUi.includes("WebAssembly"), "osiris-copilot-panel.tsx must not claim WebAssembly execution")
  assert.ok(!workbenchUi.includes("WebAssembly"), "osiris-ide-workbench.tsx must not claim WebAssembly execution")

  assert.ok(copilotUi.includes('data-testid="copilot-workbench-context-bar"'))
  assert.ok(copilotUi.includes("workbenchTelemetrySummary: telemetrySummary"))
  assert.ok(workbenchUi.includes('data-testid="dynamic-cptp-plane-badge"'))
  assert.ok(workbenchUi.includes("workbenchContext={workbenchContext}"))
  assert.equal(sha256Hex(LAFLAMME_513_DNA_SOURCE).length, 64)
})
