import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"

import { jcsSha256Hex, parseJsonStrict } from "../lib/osiris/jcs.ts"
import { compileSource, createSeededRng } from "../lib/quantum/engine.ts"
import { verifyEvidenceReceiptBundle } from "../lib/quantum/evidence-receipt.ts"
import { LAFLAMME_513_DNA_SOURCE } from "../lib/quantum/laflamme-513.ts"
import {
  applyFrontierMutation,
  buildFrontierCampaignBundle,
  buildFrontierCampaignBundleJson,
  computeFrontierLogicalErrorCurves,
  computeHardwareManifestSha256,
  createBaselineFrontierGenome,
  evaluateScientificClaimGuard,
  FRONTIER_CAMPAIGNS,
  FRONTIER_MUTATION_OPERATORS,
  HARDWARE_ENVIRONMENT_IDS,
  HARDWARE_ENVIRONMENT_MANIFESTS,
  lowerFrontierGenome,
  mintFrontierCandidateReceiptBundle,
  paretoDominates,
  runFrontierCampaign,
  runFrontierEvolution,
  SCIENTIFIC_CLAIM_CLASSES,
  verifyFrontierCandidate,
} from "../lib/quantum/frontier-discovery.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

test("F09-1: HardwareEnvironmentManifest presets carry full calibration specs, honest MODELED provenance, and exact RFC 8785 JCS SHA-256", () => {
  assert.deepEqual(HARDWARE_ENVIRONMENT_IDS, [
    "ibm_kingston_heron_r2",
    "ibm_fez_heron_r2",
    "ibm_marrakesh_hotspot_drift",
    "quantinuum_qccd_all_to_all",
  ])

  for (const id of HARDWARE_ENVIRONMENT_IDS) {
    const manifest = HARDWARE_ENVIRONMENT_MANIFESTS[id]
    assert.equal(manifest.id, id)
    assert.equal(manifest.manifestVersion, "osiris.hardware-environment.v1")
    assert.equal(manifest.executionClass, "CLASSICAL_SIMULATOR")
    assert.equal(manifest.evidenceClass, "MODELED")
    assert.equal(manifest.hardware, false)
    assert.ok(manifest.nativeGates.length >= 5)
    assert.ok(manifest.errorRates.p1q > 0 && manifest.errorRates.p2q > manifest.errorRates.p1q)
    assert.ok(manifest.coherence.t1Us > 0 && manifest.coherence.t2Us > 0)
    assert.ok(manifest.durationsNs.gate2qNs > 0 && manifest.durationsNs.readoutNs > 0)
    assert.equal(manifest.dynamicCapabilities.midCircuitMeasurement, true)
    assert.equal(manifest.dynamicCapabilities.classicalFeedforward, true)
    assert.ok(manifest.residualZzHz >= 0)

    const { manifestSha256, ...preimage } = manifest
    assert.match(manifestSha256, /^[0-9a-f]{64}$/)
    assert.equal(computeHardwareManifestSha256(preimage), manifestSha256)
  }

  assert.ok(
    HARDWARE_ENVIRONMENT_MANIFESTS.ibm_marrakesh_hotspot_drift.residualZzHz >
      HARDWARE_ENVIRONMENT_MANIFESTS.ibm_kingston_heron_r2.residualZzHz,
    "Marrakesh drift stress manifest must expose elevated residual ZZ crosstalk",
  )
})

test("F09-2: All 7 FrontierGenome mutation operators are deterministic, seeded, and lower cleanly to valid DNA-Lang organisms", () => {
  assert.equal(FRONTIER_MUTATION_OPERATORS.length, 7)
  const sampleQasm = [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    "qubit[4] q;",
    "bit[4] c;",
    "h q[0];",
    "cx q[0], q[1];",
    "cx q[0], q[2];",
    "rzz(0.3) q[1], q[2];",
    "rzz(0.2) q[2], q[3];",
    "rz(0.4) q[1];",
    "rz(-0.4) q[1];",
    "c[0] = measure q[0];",
    "c[1] = measure q[1];",
    "c[2] = measure q[2];",
    "c[3] = measure q[3];",
  ].join("\n")

  const envKingston = HARDWARE_ENVIRONMENT_MANIFESTS.ibm_kingston_heron_r2
  const envMarrakesh = HARDWARE_ENVIRONMENT_MANIFESTS.ibm_marrakesh_hotspot_drift

  for (const op of FRONTIER_MUTATION_OPERATORS) {
    const rngA = createSeededRng(20261214)
    const rngB = createSeededRng(20261214)
    const base = createBaselineFrontierGenome(4)
    const mutA = applyFrontierMutation(base, op, rngA, 4, 1)
    const mutB = applyFrontierMutation(base, op, rngB, 4, 1)
    assert.deepEqual(mutA, mutB, `Mutation ${op} must be strictly deterministic for a fixed seed`)
    assert.equal(mutA.lastMutation, op)

    const lowered = lowerFrontierGenome(sampleQasm, mutA, envKingston)
    assert.equal(lowered.ok, true, `Lowered genome for ${op} must compile cleanly`)
    assert.match(lowered.dnaSource, /^\/\/ Frontier Genome[\s\S]*organism\s+[A-Za-z0-9_]+\s*\{/)
    const recompiled = compileSource(lowered.dnaSource)
    assert.equal(recompiled.ok, true)
    assert.equal(recompiled.language, "dna-lang")
  }

  // Verify threshold-adaptive XY4 toggles ON for Marrakesh (18.5 kHz >= 10 kHz) and OFF for Kingston (2.4 kHz < 10 kHz)
  const adaptiveGenome = {
    ...createBaselineFrontierGenome(4),
    alleles: {
      ...createBaselineFrontierGenome(4).alleles,
      xy4DecouplingMode: "threshold_adaptive",
      xy4ZzThresholdHz: 10000,
    },
  }
  const lowKingston = lowerFrontierGenome(sampleQasm, adaptiveGenome, envKingston)
  const lowMarrakesh = lowerFrontierGenome(sampleQasm, adaptiveGenome, envMarrakesh)
  assert.equal(lowKingston.xy4Applied, false)
  assert.equal(lowMarrakesh.xy4Applied, true)
  assert.match(lowMarrakesh.dnaSource, /yflip/)

  // XY4 (X*Y*X*Y = -I global phase) preserves exact unitary equivalence
  const xy4Cert = verifyFrontierCandidate(sampleQasm, lowMarrakesh.dnaSource)
  assert.equal(xy4Cert.status, "VERIFIED")
  assert.equal(xy4Cert.method, "unitary_all_basis")
})

test("F09-3: Seeded NSGA-II evolutionary search enforces Pareto non-domination, matched-budget comparisons, and negative-result preservation", () => {
  const redundantCircuit = [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    "qubit[5] q;",
    "bit[5] c;",
    "h q[0];",
    "x q[1];",
    "x q[1];",
    "cx q[0], q[4];",
    "cx q[0], q[3];",
    "rz(0.5) q[2];",
    "rz(-0.5) q[2];",
    "cx q[0], q[1];",
    "cx q[1], q[2];",
    "cx q[1], q[2];",
    "measure q -> c;",
  ].join("\n")

  const run1 = runFrontierEvolution(redundantCircuit, {
    environmentId: "ibm_kingston_heron_r2",
    seed: 1337,
    populationSize: 10,
    generations: 4,
  })
  const run2 = runFrontierEvolution(redundantCircuit, {
    environmentId: "ibm_kingston_heron_r2",
    seed: 1337,
    populationSize: 10,
    generations: 4,
  })

  assert.equal(run1.ok, true)
  assert.equal(run1.resultSha256, run2.resultSha256, "NSGA-II evolution must be bit-exact across runs")
  assert.equal(run1.executionClass, "CLASSICAL_SIMULATOR")
  assert.equal(run1.evidenceClass, "MODELED")
  assert.equal(run1.hardware, false)
  assert.ok(run1.paretoFront.length >= 1)

  // Every Pareto winner must be VERIFIED, rank 0, finite crowding distance, and mutually non-dominated
  for (let i = 0; i < run1.paretoFront.length; i++) {
    const a = run1.paretoFront[i]
    assert.equal(a.verification.status, "VERIFIED")
    assert.equal(a.paretoRank, 0)
    assert.equal(a.disposition, "PARETO_FRONT_WINNER")
    assert.equal(Number.isFinite(a.crowdingDistance), true)
    for (let j = 0; j < run1.paretoFront.length; j++) {
      if (i === j) continue
      assert.equal(
        paretoDominates(a.objectives, run1.paretoFront[j].objectives),
        false,
        "No two candidates in the Pareto front may dominate one another",
      )
    }
  }

  // Negative/dominated candidates (including SEMANTIC_REJECTED shortcut proposals) are preserved
  assert.ok(run1.rejectedOrDominated.length > 0)
  assert.equal(
    run1.rejectedOrDominated.some((c) => c.disposition === "SEMANTIC_REJECTED" && c.verification.status === "REJECTED"),
    true,
    "Evolutionary ledger must record semantically REJECTED mutation proposals",
  )

  // Head-to-head matched-budget compiler comparisons
  const methods = run1.compilerComparisons.map((c) => c.methodId)
  assert.deepEqual(methods, [
    "unoptimized",
    "qiskit_heuristic_baseline",
    "random_search_matched",
    "hill_climber_matched",
    "dnalang_nsga2_pareto",
  ])
  const unopt = run1.compilerComparisons[0]
  const randMatched = run1.compilerComparisons[2]
  const hillMatched = run1.compilerComparisons[3]
  const nsga2 = run1.compilerComparisons[4]

  assert.equal(randMatched.evaluationsUsed, run1.evaluationBudget)
  assert.equal(hillMatched.evaluationsUsed, run1.evaluationBudget)
  assert.equal(nsga2.evaluationsUsed, run1.evaluationBudget)
  assert.ok(nsga2.objectives.native2QGates < unopt.objectives.native2QGates)
  assert.ok(nsga2.objectives.estimatedInfidelity < unopt.objectives.estimatedInfidelity)
  assert.ok(nsga2.hypervolumeScore >= unopt.hypervolumeScore)
})

test("F09-4: verifyFrontierCandidate returns VERIFIED (unitary, CPTP, local-window), REJECTED (broken rewrite), and UNKNOWN (>12Q unwindowed)", () => {
  // 1. Dynamic CPTP channel equivalence on 6Q Laflamme [[5,1,3]]
  const laflammeLowered = lowerFrontierGenome(
    LAFLAMME_513_DNA_SOURCE,
    createBaselineFrontierGenome(6),
    HARDWARE_ENVIRONMENT_MANIFESTS.quantinuum_qccd_all_to_all,
  )
  assert.equal(laflammeLowered.ok, true)
  const cptpCert = verifyFrontierCandidate(LAFLAMME_513_DNA_SOURCE, laflammeLowered.dnaSource)
  assert.equal(cptpCert.status, "VERIFIED")
  assert.equal(cptpCert.method, "choi_cptp_channel")
  assert.equal(cptpCert.stabilizerFaultAudit.hookErrorSusceptible, true, "Weight-4 single-ancilla XZZXI must flag hook susceptibility")

  // 2. REJECTED on broken gate modification
  const brokenQasm = "OPENQASM 3.0;\ninclude \"stdgates.inc\";\nqubit[2] q;\nh q[0];\ncx q[0], q[1];"
  const wrongQasm = "OPENQASM 3.0;\ninclude \"stdgates.inc\";\nqubit[2] q;\nh q[0];"
  const rejCert = verifyFrontierCandidate(brokenQasm, wrongQasm)
  assert.equal(rejCert.status, "REJECTED")
  assert.match(rejCert.certificateSha256, /^[0-9a-f]{64}$/)

  // 3. 16-qubit (>12Q) circuit: certified local-window pass replay -> VERIFIED; unwindowed global swap -> UNKNOWN
  const q16Base = [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    "qubit[16] q;",
    "h q[0];",
    "x q[3];",
    "x q[3];",
    "cz q[0], q[1];",
    "cz q[2], q[3];",
  ].join("\n")
  const q16PassCancelled = [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    "qubit[16] q;",
    "h q[0];",
    "cz q[0], q[1];",
    "cz q[2], q[3];",
  ].join("\n")
  const windowCert = verifyFrontierCandidate(q16Base, q16PassCancelled, {
    passSequence: ["cancel-inverses"],
  })
  assert.equal(windowCert.status, "VERIFIED")
  assert.equal(windowCert.method, "compositional_local_window")
  assert.ok(windowCert.localWindowMerkleRoot)

  // Unwindowed 16Q circuit comparison without passSequence replay fails closed as UNKNOWN
  const q16Reordered = [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    "qubit[16] q;",
    "h q[0];",
    "cz q[2], q[3];",
    "cz q[0], q[1];",
  ].join("\n")
  const unknownCert = verifyFrontierCandidate(q16Base, q16Reordered)
  assert.equal(unknownCert.status, "UNKNOWN")
  assert.equal(unknownCert.method, "unverified_beyond_exact_limit")
})

test("F09-5: Multi-code Logical-Error-Rate curves contrast Repetition, [[5,1,3]], Steane [[7,1,3]] (flagged vs hook), and Surface d=3,5,7", () => {
  const marrakesh = computeFrontierLogicalErrorCurves("ibm_marrakesh_hotspot_drift", {
    maxRounds: 5,
    shots: 96,
    seed: 20261214,
  })
  const qccd = computeFrontierLogicalErrorCurves("quantinuum_qccd_all_to_all", {
    maxRounds: 5,
    shots: 96,
    seed: 20261214,
  })

  assert.equal(marrakesh.curves.length, 8)
  assert.equal(qccd.curves.length, 8)
  assert.equal(marrakesh.anyFullQecBreakEven, false, "Hotspot drift noise must preserve honest null break-even result")
  assert.equal(qccd.anyFullQecBreakEven, true, "Low-error QCCD must achieve below-threshold break-even")

  const qccdSteaneFlagged = qccd.curves.find((c) => c.codeId === "steane_713")
  const qccdSteaneHook = qccd.curves.find((c) => c.codeId === "steane_713_unflagged_hook")
  assert.ok(qccdSteaneFlagged && qccdSteaneHook)
  assert.ok(
    qccdSteaneFlagged.points[4].ler < qccdSteaneHook.points[4].ler,
    "Flag-protected Steane schedule must suppress weight-2 hook-error floor",
  )

  const d3 = qccd.curves.find((c) => c.codeId === "surface_d3")
  const d5 = qccd.curves.find((c) => c.codeId === "surface_d5")
  const d7 = qccd.curves.find((c) => c.codeId === "surface_d7")
  assert.ok(d3 && d5 && d7)
  assert.ok(
    d7.points[4].ler < d5.points[4].ler && d5.points[4].ler < d3.points[4].ler,
    "Below threshold on QCCD, increasing surface code distance d=3->5->7 must exponentially suppress LER",
  )
})

test("F09-6: All 5 preregistered campaigns (DNA-FRONTIER-001..005), 7-class Claim Guard, and RFC 8785 bundles pass", () => {
  assert.equal(SCIENTIFIC_CLAIM_CLASSES.length, 7)
  assert.equal(FRONTIER_CAMPAIGNS.length, 5)

  // Fail-closed Claim Guard checks on HARDWARE_EXECUTION_IMPROVEMENT and ALGORITHMIC_QUANTUM_ADVANTAGE
  const hwDenied = evaluateScientificClaimGuard({
    requestedClaim: "HARDWARE_EXECUTION_IMPROVEMENT",
    executionClass: "CLASSICAL_SIMULATOR",
    evidenceClass: "MODELED",
    hardware: false,
    verificationStatus: "VERIFIED",
    improvesCompilationObjectives: true,
    reducesPhysicalResources: true,
    achievesLogicalBreakEven: false,
    novelDominantMotif: false,
  })
  assert.equal(hwDenied.allowed, false)
  assert.equal(hwDenied.effectiveClaim, "COMPILATION_IMPROVEMENT")

  const algoDenied = evaluateScientificClaimGuard({
    requestedClaim: "ALGORITHMIC_QUANTUM_ADVANTAGE",
    executionClass: "CLASSICAL_SIMULATOR",
    evidenceClass: "SIMULATED",
    hardware: false,
    verificationStatus: "VERIFIED",
    improvesCompilationObjectives: true,
    reducesPhysicalResources: true,
    achievesLogicalBreakEven: true,
    novelDominantMotif: true,
    asymptoticProofProvided: false,
  })
  assert.equal(algoDenied.allowed, false)
  assert.equal(algoDenied.effectiveClaim, null)
  assert.equal(algoDenied.nullResult, true)

  for (const spec of FRONTIER_CAMPAIGNS) {
    assert.equal(jcsSha256Hex(spec.preregistration), spec.preregistrationSha256)
    const res = runFrontierCampaign(spec.id)
    assert.equal(res.campaignId, spec.id)
    assert.equal(res.preregistrationSha256, spec.preregistrationSha256)
    assert.equal(res.hypothesisPassed, true, `${spec.id} preregistered hypothesis must evaluate cleanly`)
    assert.equal(res.nullResultPreserved, true, `${spec.id} must preserve negative/null findings`)
    assert.equal(res.executionClass, "CLASSICAL_SIMULATOR")
    assert.equal(res.hardware, false)
    assert.ok(res.negativeFindingsCount >= 1)

    const bundleObj = buildFrontierCampaignBundle(res)
    const rawJson = buildFrontierCampaignBundleJson(res)
    const parsed = parseJsonStrict(rawJson)
    assert.equal(parsed.campaignId, spec.id)
    const { bundleSha256, ...preimage } = bundleObj
    assert.equal(jcsSha256Hex(preimage), bundleSha256)
  }
})

test("F09-7: Candidate Evidence Receipt minting & static OSIRIS governance invariants hold across all F09 files", () => {
  const evo = runFrontierEvolution(FRONTIER_CAMPAIGNS[0].seedCircuitDna, {
    environmentId: "ibm_kingston_heron_r2",
    seed: 20261214,
    populationSize: 8,
    generations: 3,
  })
  assert.ok(evo.paretoFront.length > 0)
  const bundle = mintFrontierCandidateReceiptBundle(evo.paretoFront[0], {
    shots: 512,
    seed: 20261214,
    createdAt: "2026-12-14T00:00:00.000Z",
  })
  assert.ok(bundle)
  const report = verifyEvidenceReceiptBundle(bundle)
  assert.equal(report.ok, true)
  assert.equal(report.dimensions.payload_integrity, "INTEGRITY_VERIFIED")
  assert.equal(report.dimensions.execution_provenance, "SIMULATED")
  assert.equal(report.dimensions.hardware_provenance, "SIMULATION_ONLY")

  for (const rel of [
    "lib/quantum/frontier-discovery.ts",
    "components/workbench/frontier-discovery-panel.tsx",
    "components/workbench/osiris-ide-workbench.tsx",
    "components/workbench/command-palette.tsx",
  ]) {
    const src = read(rel)
    assert.doesNotMatch(src, /Math\.random\(/, `${rel} must contain zero Math.random(`)
    assert.doesNotMatch(src, /WebAssembly/i, `${rel} must contain zero WebAssembly claims`)
    assert.doesNotMatch(src, /51\.843|0\.97871|0\.7734|46\s*us/i, `${rel} must not cite refuted CRSM constants`)
  }

  const libSrc = read("lib/quantum/frontier-discovery.ts")
  assert.doesNotMatch(libSrc, /\benum\s+/, "lib/quantum/frontier-discovery.ts must remain erasable TypeScript")
  assert.doesNotMatch(libSrc, /\bnamespace\s+/, "lib/quantum/frontier-discovery.ts must remain erasable TypeScript")
  assert.doesNotMatch(libSrc, /HARDWARE_ATTESTED/, "Simulator discovery engine must never emit HARDWARE_ATTESTED")

  const panelSrc = read("components/workbench/frontier-discovery-panel.tsx")
  assert.match(panelSrc, /frontier-discovery-panel/)
  assert.match(panelSrc, /frontier-tab-genome/)
  assert.match(panelSrc, /frontier-tab-pareto/)
  assert.match(panelSrc, /frontier-tab-hardware-qec/)
  assert.match(panelSrc, /frontier-tab-campaigns/)
  assert.match(panelSrc, /frontier-pareto-svg/)
  assert.match(panelSrc, /frontier-ler-svg/)
  assert.match(panelSrc, /frontier-apply-candidate/)
  assert.match(panelSrc, /frontier-mint-receipt/)
  assert.match(panelSrc, /frontier-run-search/)
  assert.match(panelSrc, /frontier-run-campaign/)

  const wbSrc = read("components/workbench/osiris-ide-workbench.tsx")
  assert.match(wbSrc, /tab-frontier-discovery/)
  assert.match(wbSrc, /<FrontierDiscoveryPanel/)
  assert.equal((wbSrc.match(/projectFilename\(/g) ?? []).length, 3, "projectFilename( count must remain 3")
  assert.equal(
    (wbSrc.match(/syncCircuitToProject\(data\.project\)/g) ?? []).length,
    2,
    "syncCircuitToProject(data.project) count must remain 2",
  )

  const cmdSrc = read("components/workbench/command-palette.tsx")
  assert.match(cmdSrc, /onOpenFrontierDiscovery/)
})
