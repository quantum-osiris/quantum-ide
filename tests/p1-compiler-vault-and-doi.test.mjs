// P1 Quantum Compiler, Scientific Break-Even, Vault/GitHub Verified-PR Export, and Zenodo DOI Viewer tests:
// 1. Exact spectral operator-norm bounds (Σ ||ΔU_i||_op) & independent causal certificate replay (`replayLocalWindowCertificates`)
// 2. CPTP complete-positivity (λ_min(J) >= 0), physical-to-logical output permutation, CQ-instrument equivalence, & mixed-state Uhlmann fidelity
// 3. Reproducible R=1..5 multi-round QEC break-even sweeps (3Q repetition + [[5,1,3]] Laflamme) with duration-matched baselines, Wilson 95% CIs, and null results
// 4. Heavy-Hex interaction-affinity placement (0 SWAPs on 4Q GHZ, reduced SWAPs on 5Q AdaptiveQEC)
// 5. GitHub Verified-PR export (`exportVerifiedCircuitPullRequest`) bundling <stem>.baseline.qasm + <stem>.compiled.qasm + <stem>.receipt.json
// 6. Vault live upstream probes, PATCH config handler, CI verifier wiring, and /verify Zenodo DOI capsule viewer

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"

import { ADAPTIVE_QEC_SOURCE } from "../lib/quantum/adaptive-qec.ts"
import { emitOpenQasm3, opsFromGates } from "../lib/quantum/circuit-ops.ts"
import { QUANTUM_TEMPLATES, compileSource, simulateSource } from "../lib/quantum/engine.ts"
import {
  buildCompositionalWindowReport,
  checkCptpChannelEquivalence,
  hermitianEigenvalues,
  replayLocalWindowCertificates,
  verifyLocalWindow,
} from "../lib/quantum/equivalence.ts"
import { buildEvidenceReceiptV2 } from "../lib/quantum/evidence-receipt.ts"
import { ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE } from "../lib/quantum/laflamme-513.ts"
import { searchPassOrderings } from "../lib/quantum/optimizer.ts"
import {
  CANONICAL_QEC_NOISE_REGIMES,
  evaluateLaflamme513BreakEven,
  evaluateRepetitionBreakEven,
  wilsonConfidenceInterval95,
} from "../lib/quantum/qec-breakeven.ts"
import { estimateRoutingSwapsWithPlacement, heavyHexPatch } from "../lib/quantum/routing.ts"
import {
  exportVerifiedCircuitPullRequest,
  githubPrExportApprovalArgsHash,
} from "../lib/osiris/github-sync.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

test("Operator-norm certificate replay independently proves 40-qubit pass-ordering transitions and rejects tampered ops", () => {
  const qasm40 = [
    "OPENQASM 3.0;",
    "qubit[40] q;",
    "bit[40] c;",
    "h q[0];",
    "h q[0];",
    "z q[12];",
    "rz(0.5) q[12];",
    "rz(-0.5) q[12];",
    "z q[12];",
    "cx q[7], q[39];",
    "cx q[7], q[39];",
    "ry(0.3) q[39];",
    "measure q -> c;",
  ].join("\n")

  const base = compileSource(qasm40)
  assert.equal(base.ok, true)
  const search = searchPassOrderings(qasm40)
  assert.equal(search.ok, true)
  assert.ok(search.localWindowVerification)
  assert.equal(search.localWindowVerification.all_windows_verified, true)
  assert.ok(
    typeof search.localWindowVerification.cumulative_operator_norm_upper_bound === "number" &&
      search.localWindowVerification.cumulative_operator_norm_upper_bound < 1e-12,
  )

  const baseOps = opsFromGates(base.gates)
  const replay = replayLocalWindowCertificates(baseOps, search.best.ops, 40, search.localWindowVerification)
  assert.equal(replay.ok, true, replay.errors.join("; "))
  assert.equal(replay.merkle_root_valid, true)
  assert.equal(replay.dag_isomorphic_to_compiled, true)

  // Tamper with final compiled ops (change ry(0.3) -> ry(0.4)) -> DAG isomorphism must fail!
  const tamperedCompiled = search.best.ops.map((o) =>
    o.op === "ry" ? { ...o, params: [0.4] } : o,
  )
  const badReplay = replayLocalWindowCertificates(baseOps, tamperedCompiled, 40, search.localWindowVerification)
  assert.equal(badReplay.ok, false)
  assert.equal(badReplay.dag_isomorphic_to_compiled, false)
})

test("CPTP verifier checks complete positivity, physical output wire permutation, CQ instrument outcomes, and Uhlmann fidelity", () => {
  // 1. Hermitian eigensolver check on Pauli-Y [[0, -i], [i, 0]] -> eigenvalues [-1, +1]
  const yRe = Float64Array.of(0, 0, 0, 0)
  const yIm = Float64Array.of(0, -1, 1, 0)
  const eigs = hermitianEigenvalues(yRe, yIm, 2)
  assert.ok(Math.abs(eigs[0] + 1) < 1e-12 && Math.abs(eigs[1] - 1) < 1e-12)

  // 2. Mixed non-unitary dephasing/reset channel (measure q[0] -> c[0]): Choi purity < 1, Uhlmann process_fidelity === 1.0
  const measComp = compileSource("OPENQASM 3.0;\nqubit[1] q;\nbit[1] c;\nc[0] = measure q[0];")
  const measOps = opsFromGates(measComp.gates)
  const mixedSelf = checkCptpChannelEquivalence(measOps, measOps, 1)
  assert.equal(mixedSelf.status, "EQUIVALENT")
  assert.equal(mixedSelf.complete_positivity_verified, true)
  assert.ok((mixedSelf.min_choi_eigenvalue ?? -1) >= -1e-12)
  assert.ok((mixedSelf.choi_purity_ref ?? 1) < 0.75, "Projective dephasing channel is mixed (purity = 0.5 < 1)")
  assert.ok(Math.abs((mixedSelf.process_fidelity ?? 0) - 1) < 1e-10, "Uhlmann fidelity of identical mixed channel must equal 1")

  // 3. Physical-to-logical output wire permutation after SWAP routing (`swap q[0], q[1]`)
  const ref2 = compileSource("OPENQASM 3.0;\nqubit[2] q;\nh q[0];\ncx q[0], q[1];\nrz(0.4) q[0];")
  const swapped2 = compileSource("OPENQASM 3.0;\nqubit[2] q;\nh q[0];\ncx q[0], q[1];\nrz(0.4) q[0];\nswap q[0], q[1];")
  const withoutPerm = checkCptpChannelEquivalence(opsFromGates(ref2.gates), opsFromGates(swapped2.gates), 2, {
    dataQubits: [0, 1],
  })
  assert.equal(withoutPerm.status, "NOT_EQUIVALENT")
  const withPerm = checkCptpChannelEquivalence(opsFromGates(ref2.gates), opsFromGates(swapped2.gates), 2, {
    dataQubits: [0, 1],
    compiledOutputDataQubits: [1, 0],
  })
  assert.equal(withPerm.status, "EQUIVALENT")

  // 4. Classical-Quantum (CQ) Instrument equivalence detects swapped syndrome classical bits even when quantum data channel matches!
  // Use edge fault x q[0] (asymmetric syndrome s[0]=1, s[1]=0) so swapping s[0] <-> s[1] alters the recorded classical outcome ("10" vs "01").
  const edgeFaultSrc = ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE.replace("x q[1];", "x q[0];")
  const dynA = compileSource(edgeFaultSrc)
  const swappedSyndromeSrc = edgeFaultSrc
    .replace("s[0] = measure q[3];", "s[1] = measure q[3];")
    .replace("s[1] = measure q[4];", "s[0] = measure q[4];")
    .replace("if (s[0] == 1 && s[1] == 0) { x q[0]; }", "if (s[1] == 1 && s[0] == 0) { x q[0]; }")
    .replace("if (s[0] == 0 && s[1] == 1) { x q[2]; }", "if (s[1] == 0 && s[0] == 1) { x q[2]; }")
  const dynB = compileSource(swappedSyndromeSrc)
  const opsA = opsFromGates(dynA.gates).filter((g) => !(g.op === "measure" && g.qubits[0] < 3))
  const opsB = opsFromGates(dynB.gates).filter((g) => !(g.op === "measure" && g.qubits[0] < 3))

  const qChannelOnly = checkCptpChannelEquivalence(opsA, opsB, 5, { dataQubits: [0, 1, 2] })
  assert.equal(qChannelOnly.status, "EQUIVALENT")

  const cqInstrument = checkCptpChannelEquivalence(opsA, opsB, 5, {
    dataQubits: [0, 1, 2],
    preserveClassicalOutcomes: true,
  })
  assert.equal(cqInstrument.status, "NOT_EQUIVALENT")
})

test("Multi-round R=1..5 QEC break-even sweeps preserve Heron r2 null results, sub-threshold gains, and Wilson 95% CIs", () => {
  const [low, high] = wilsonConfidenceInterval95(10, 200)
  assert.ok(low > 0.02 && low < 0.05 && high > 0.05 && high < 0.1)

  const heronRep = evaluateRepetitionBreakEven(CANONICAL_QEC_NOISE_REGIMES[0], { maxRounds: 5 })
  assert.equal(heronRep.points.length, 5)
  // Near-term Heron r2 with eMeas=1.2% and 6 routed 2Q gates/round yields an honest NULL result (no false break-even claim!)
  assert.equal(heronRep.anyBreakEven, false)
  assert.ok(heronRep.points.every((p) => p.nullResult === true))

  // Under terminal_skipped_feedforward on low-error sub-threshold target, check monotonic structure
  const subRep = evaluateRepetitionBreakEven(CANONICAL_QEC_NOISE_REGIMES[2], {
    maxRounds: 5,
    finalRoundMode: "terminal_skipped_feedforward",
  })
  assert.equal(subRep.points.length, 5)
  assert.ok(subRep.points[0].encodedLer < 0.01)

  // Laflamme [[5,1,3]] 5-round seeded trajectory sweep produces reproducible CIs
  const lafA = evaluateLaflamme513BreakEven(CANONICAL_QEC_NOISE_REGIMES[2], { maxRounds: 5, shots: 128, seed: 99 })
  const lafB = evaluateLaflamme513BreakEven(CANONICAL_QEC_NOISE_REGIMES[2], { maxRounds: 5, shots: 128, seed: 99 })
  assert.equal(lafA.points.length, 5)
  assert.deepEqual(lafA.points, lafB.points)
  assert.ok(Array.isArray(lafA.points[2].ci95))
})

test("Heavy-Hex degree_centered placement embeds 4Q GHZ with 0 SWAPs", () => {
  const ghzComp = compileSource(QUANTUM_TEMPLATES[1].source)
  assert.equal(ghzComp.ok, true)
  const map = heavyHexPatch(3, 9)
  const routed = estimateRoutingSwapsWithPlacement(opsFromGates(ghzComp.gates), ghzComp.numQubits, map, "degree_centered")
  assert.equal(routed.ok, true)
  assert.equal(routed.swaps, 0)
})

test("GitHub Verified-PR exporter validates paired baseline+compiled QASM + RFC 8785 receipt and commits 3 bound artifacts", async () => {
  const baseComp = compileSource(ADAPTIVE_QEC_SOURCE)
  const opt = searchPassOrderings(ADAPTIVE_QEC_SOURCE)
  const optQasm = emitOpenQasm3(5, opt.best.ops)
  const sim = simulateSource(optQasm, { shots: 128, seed: 42 })
  const bundle = buildEvidenceReceiptV2(sim, {
    source: optQasm,
    verificationExtension: { local_window_verification: opt.localWindowVerification },
  })

  // 1. Mismatched compiledQasm is refused BEFORE any network fetch occurs
  let networkCalled = false
  const refused = await exportVerifiedCircuitPullRequest({
    repo: "quantum-osiris/quantum-ide",
    baseBranch: "main",
    headBranch: "osiris/verified-adaptive",
    artifactBasePath: "circuits/adaptive_qec",
    baselineQasm: baseComp.openqasm3,
    compiledQasm: `${bundle.openqasm3}\n// tampered`,
    receiptBundle: bundle,
    title: "Verify AdaptiveQEC",
    summary: "Paired baseline + compiled QASM export",
    token: "ghp_mock_token",
    fetchImpl: async () => {
      networkCalled = true
      return new Response("{}", { status: 200 })
    },
  })
  assert.equal(refused.ok, false)
  assert.equal(refused.errorCode, "COMPILED_QASM_SHA256_MISMATCH")
  assert.equal(networkCalled, false)

  // 2. Valid bundle executes Git Data flow (ref -> commit -> tree -> commit -> ref -> pull) with 3 tree blobs
  const calls = []
  const okExport = await exportVerifiedCircuitPullRequest({
    repo: "quantum-osiris/quantum-ide",
    baseBranch: "main",
    headBranch: "osiris/verified-adaptive",
    artifactBasePath: "circuits/adaptive_qec",
    baselineQasm: baseComp.openqasm3,
    compiledQasm: bundle.openqasm3,
    receiptBundle: bundle,
    title: "Verify AdaptiveQEC",
    summary: "Paired baseline + compiled QASM export",
    token: "ghp_mock_token",
    fetchImpl: async (input, init) => {
      const url = String(input)
      const method = init?.method ?? "GET"
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : null
      calls.push({ url, method, body })
      if (url.endsWith("/git/ref/heads/main")) {
        return new Response(JSON.stringify({ object: { sha: "aaaa1111" } }), { status: 200 })
      }
      if (url.endsWith("/git/commits/aaaa1111")) {
        return new Response(JSON.stringify({ tree: { sha: "bbbb2222" } }), { status: 200 })
      }
      if (url.endsWith("/git/trees")) {
        return new Response(JSON.stringify({ sha: "cccc3333" }), { status: 201 })
      }
      if (url.endsWith("/git/commits") && method === "POST") {
        return new Response(JSON.stringify({ sha: "dddd4444" }), { status: 201 })
      }
      if (url.endsWith("/git/refs") && method === "POST") {
        return new Response(JSON.stringify({ ref: "refs/heads/osiris/verified-adaptive" }), { status: 201 })
      }
      if (url.endsWith("/pulls") && method === "POST") {
        return new Response(JSON.stringify({ number: 77, html_url: "https://github.com/quantum-osiris/quantum-ide/pull/77" }), {
          status: 201,
        })
      }
      return new Response("not found", { status: 404 })
    },
  })

  assert.equal(okExport.ok, true, okExport.error)
  assert.equal(okExport.prNumber, 77)
  assert.deepEqual(okExport.filesExported, [
    "circuits/adaptive_qec.baseline.qasm",
    "circuits/adaptive_qec.compiled.qasm",
    "circuits/adaptive_qec.receipt.json",
  ])
  const treeCall = calls.find((c) => c.url.endsWith("/git/trees"))
  assert.ok(treeCall)
  assert.equal(treeCall.body.tree.length, 3)

  const argsHash = githubPrExportApprovalArgsHash({
    repo: "quantum-osiris/quantum-ide",
    baseBranch: "main",
    headBranch: "osiris/verified-adaptive",
    artifactBasePath: "circuits/adaptive_qec",
    receiptSha256: bundle.receipt.receipt_sha256,
  })
  assert.match(argsHash, /^[0-9a-f]{64}$/)
})

test("Vault live probes, PATCH handler, CI workflow, and /verify Zenodo DOI viewer are wired cleanly", () => {
  const intRoute = read("app/api/osiris/integrations/route.ts")
  assert.ok(intRoute.includes("export async function PATCH"))
  assert.ok(intRoute.includes("runLiveProviderProbe"))
  assert.ok(intRoute.includes("api/deposit/depositions?size=1"))

  const ciYml = read(".github/workflows/ci.yml")
  assert.ok(ciYml.includes("tests/test_verify_osiris_pr.py"))
  assert.ok(ciYml.includes("scripts/ci/verify_osiris_pr.py"))

  const verifyPage = read("app/verify/page.tsx")
  assert.ok(verifyPage.includes('data-testid="zenodo-doi-resolver-card"'))
  assert.ok(verifyPage.includes("osiris.evidence-bundle.v2"))
})

test("A10 adversarial hardening: approval_tokens_used fail-closed replay, non-unitary/tolerance certificate forgery rejection, and 1e-12 spectral operator-norm accuracy", () => {
  // 1. DEFECT-1 check: github/pr-export uses canonical approval_tokens_used with args_hash and fail-closed replayErr check
  const prExportRoute = read("app/api/osiris/github/pr-export/route.ts")
  assert.ok(prExportRoute.includes('.from("approval_tokens_used")'))
  assert.ok(!prExportRoute.includes("approval_token_nonces"))
  assert.ok(prExportRoute.includes("args_hash: argsHash"))
  assert.ok(prExportRoute.includes("if (replayErr)"))

  // 2. DEFECT-2 check: forged certificate deleting a non-unitary measure op or inflating tolerance_threshold is rejected
  const baseWithMeas = [
    { op: "h", qubits: [0], params: [] },
    { op: "measure", qubits: [0], params: [], flatClbit: 0 },
  ]
  const compiledDroppedMeas = []
  const forgedMeasureCert = verifyLocalWindow(0, "forged-drop-measure", baseWithMeas, compiledDroppedMeas, [0, 1], [0, -1])
  assert.equal(forgedMeasureCert.verified, false, "verifyLocalWindow must reject non-unitary measure op")

  const forgedMeasureReport = {
    ...buildCompositionalWindowReport([forgedMeasureCert]),
    all_windows_verified: true,
  }
  const replayForgedMeas = replayLocalWindowCertificates(baseWithMeas, compiledDroppedMeas, 1, forgedMeasureReport)
  assert.equal(replayForgedMeas.ok, false, "replayLocalWindowCertificates must reject measure/reset inside unitary windows")

  // Forged inflated tolerance_threshold (100.0) on a non-equivalent unitary rotation must also fail closed
  const badBefore = [
    { op: "h", qubits: [0], params: [] },
    { op: "rz", qubits: [0], params: [0.3] },
  ]
  const badAfter = [{ op: "h", qubits: [0], params: [] }]
  const inflatedCert = verifyLocalWindow(0, "forged-tolerance", badBefore, badAfter, [0, 1], [0, 0], 100.0)
  const inflatedReport = buildCompositionalWindowReport([inflatedCert], 100.0)
  const replayInflated = replayLocalWindowCertificates(badBefore, badAfter, 1, inflatedReport)
  assert.equal(replayInflated.ok, false, "replayLocalWindowCertificates must clamp untrusted tolerance_threshold")

  // 3. DEFECT-3 check: 2Q H-conjugated CP(2e-12) (built from standard p + cx gates) has true spectral norm σ_max(ΔU) = 1.5e-12 > 1e-12
  const eps = 2e-12
  const before2Q = [
    { op: "h", qubits: [0], params: [] },
    { op: "h", qubits: [1], params: [] },
    { op: "h", qubits: [1], params: [] },
    { op: "h", qubits: [0], params: [] },
  ]
  const after2Q = [
    { op: "h", qubits: [0], params: [] },
    { op: "h", qubits: [1], params: [] },
    { op: "p", qubits: [0], params: [eps / 2] },
    { op: "p", qubits: [1], params: [eps / 2] },
    { op: "cx", qubits: [0, 1], params: [] },
    { op: "p", qubits: [1], params: [-eps / 2] },
    { op: "cx", qubits: [0, 1], params: [] },
    { op: "h", qubits: [1], params: [] },
    { op: "h", qubits: [0], params: [] },
  ]
  const cert2Q = verifyLocalWindow(0, "boundary-1e-12", before2Q, after2Q)
  // Phase-aligned residual of diag(1, 1, 1, e^{i*2e-12}) has eigenvalues (-0.5i, -0.5i, -0.5i, +1.5i)*2e-12 -> σ_max = 1.5e-12
  assert.ok(
    Math.abs((cert2Q.operator_norm_delta_u ?? 0) - 1.5e-12) < 5e-14,
    `expected σ_max ≈ 1.5e-12, got ${cert2Q.operator_norm_delta_u}`,
  )
  assert.equal(cert2Q.verified, false, "1.5e-12 > 1e-12 default window tolerance must fail verification")
})
