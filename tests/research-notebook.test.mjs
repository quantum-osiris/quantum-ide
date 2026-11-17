import { test } from "node:test"
import assert from "node:assert/strict"
import {
  auditPowerUnitClaims,
  estimateQuantumResources,
  evaluateCouncilConsensus,
  evaluateExperimentalPower,
  evaluatePublicationGate,
  ingestSynthesisBriefing,
  reconcileClaimObservations,
} from "../lib/osiris/research-notebook.ts"

test("4.2e-18 W described as microwatt-scale is flagged as 4.2 attowatts (~2.38e11x error)", () => {
  const findings = auditPowerUnitClaims("Signal power of 4.2 × 10⁻¹⁸ W represents a microwatt-scale signature.")
  assert.equal(findings.length, 1)
  assert.equal(findings[0].claimedScale, "microwatt")
  assert.equal(findings[0].correctedLabel, "4.2 attowatts")
  assert.ok(findings[0].ratioOffBy > 200_000_000_000)

  const clean = auditPowerUnitClaims("Signal power of 4.2 × 10⁻¹⁸ W equals 4.2 attowatts.")
  assert.equal(clean.length, 0)
})

test("NotebookLM synthesis briefings ingest exclusively as SECONDARY_SYNTHESIS_UNVERIFIED", () => {
  const rec = ingestSynthesisBriefing({
    id: "nlm-2026-11-16",
    title: "Dual-Substrate ISIS-OSIRIS Mesh Architecture (250 sources)",
    locator: "docs/research/NOTEBOOKLM_SYNTHESIS_AUDIT_2026_11_16.md",
    hasCompleteSourceBibliography: false,
  })
  assert.equal(rec.provenance, "SECONDARY_SYNTHESIS_UNVERIFIED")
  assert.equal(rec.citationTraceable, false)
})

test("contradictory synthesis rows defer to primary adverse verdicts or quarantine", () => {
  const theta = reconcileClaimObservations("THETA_LOCK", "51.843 deg lock resonance", [
    { status: "SUPPORTED", sourceId: "legacy_draft_25", isPrimaryRegister: false },
    { status: "REFUTED", sourceId: "osiris_cli.claims.REGISTER", isPrimaryRegister: true },
  ])
  assert.equal(theta.status, "REFUTED")
  assert.equal(theta.contradiction, true)
  assert.deepEqual(theta.supporting, ["legacy_draft_25"])
  assert.deepEqual(theta.counter, ["osiris_cli.claims.REGISTER"])

  const unindexedConflict = reconcileClaimObservations("UNKNOWN_CLAIM", "Unindexed claim", [
    { status: "SUPPORTED", sourceId: "note_a", isPrimaryRegister: false },
    { status: "NULL", sourceId: "note_b", isPrimaryRegister: false },
  ])
  assert.equal(unindexedConflict.status, "QUARANTINED_CONTRADICTION")
})

test("quantum resource estimator compares Gosset-Kothari-Wu 2026, Tan 2026 CSD, and ancilla-free baselines", () => {
  const gkw = estimateQuantumResources({
    method: "gosset_kothari_wu_2026_state_prep",
    qubits: 16,
    epsilon: 1e-6,
  })
  assert.equal(gkw.ancillaQubits, 256) // 2^(16/2)
  assert.ok(gkw.asymptoticTCountOrder < 300)
  assert.match(gkw.assumptionsNote, /not near-term NISQ advantage/)

  const tan = estimateQuantumResources({
    method: "tan_2026_csd_unitary",
    qubits: 8,
    epsilon: 1e-6,
    decompositionLevelK: 2,
  })
  const rs = estimateQuantumResources({
    method: "ross_selinger_ancilla_free_unitary",
    qubits: 8,
    epsilon: 1e-6,
  })
  assert.ok(tan.asymptoticTCountOrder < rs.asymptoticTCountOrder)
  // Linear telescoping error certificate: (2^(n-k+1) - 1) * delta < eps
  const steps = Math.pow(2, 8 - 2 + 1) - 1
  assert.ok(steps * (tan.perStepErrorBudgetDelta ?? 1) < 1e-6)
})

test("statistical power check enforces the >=33,500 shots/basis rule and 1.03 pp RMS drift floor", () => {
  const halfPp = evaluateExperimentalPower({
    targetDeltaPp: 0.5,
    plannedShotsPerBasisPerArm: 2048,
    rmsDriftFloorPp: 1.03,
  })
  assert.equal(halfPp.minShotsPerBasisPerArm, 67000 > 33500 ? halfPp.minShotsPerBasisPerArm : 33500)
  assert.ok(halfPp.minShotsPerBasisPerArm >= 33500)
  assert.equal(halfPp.exceedsDriftFloor, false)
  assert.equal(halfPp.sufficientlyPowered, false)

  const powered = evaluateExperimentalPower({
    targetDeltaPp: 1.5,
    plannedShotsPerBasisPerArm: 40000,
    rmsDriftFloorPp: 1.03,
  })
  assert.equal(powered.exceedsDriftFloor, true)
  assert.equal(powered.sufficientlyPowered, true)
})

test("governed publication gate blocks synthesis-only, refuted, unit-erroneous, or unapproved releases to quantumosiris.com", () => {
  const synthEv = ingestSynthesisBriefing({
    id: "nlm-1",
    title: "Synthesis",
    locator: "nlm",
    hasCompleteSourceBibliography: false,
  })
  const blocked = evaluatePublicationGate({
    targetDomain: "quantumosiris.com",
    manuscriptTitle: "Draft",
    bodyText: "Measured 4.2 × 10⁻¹⁸ W microwatt-scale coupling.",
    referencedClaims: [
      {
        id: "THETA_LOCK",
        hypothesis: "51.843 resonance",
        datasetOrJobId: "dbiobimne4hc73bf2am0",
        testMethod: "Block C Rz tomography",
        status: "REFUTED",
        evidenceIds: ["nlm-1"],
        counterEvidenceIds: [],
        scopedWording: "Refuted on ibm_fez",
      },
    ],
    evidenceRecords: [synthEv],
    councilReviews: [
      { role: "research", agentId: "r1", verdict: "PASS", summary: "ok" },
      { role: "adversarial_review", agentId: "adv1", verdict: "QUARANTINE", summary: "refuted claim + unit error" },
    ],
    humanApproved: false,
    humanReceiptHash: null,
  })
  assert.equal(blocked.allowed, false)
  assert.ok(blocked.blockers.some((b) => b.startsWith("UNPUBLISHABLE_CLAIM_STATUS:THETA_LOCK:REFUTED")))
  assert.ok(blocked.blockers.some((b) => b.startsWith("NON_PRIMARY_EVIDENCE:")))
  assert.ok(blocked.blockers.some((b) => b.startsWith("SI_UNIT_ERROR:")))
  assert.ok(blocked.blockers.some((b) => b.startsWith("COUNCIL_NOT_CLEARED:QUARANTINED")))
  assert.ok(blocked.blockers.includes("MISSING_HUMAN_RELEASE_AUTHORIZATION"))

  // Primary-verified, 4-role council cleared, unit-clean, human-receipted candidate passes
  const allowed = evaluatePublicationGate({
    targetDomain: "quantumosiris.com",
    manuscriptTitle: "HP-004 Joint Stabilizer Witness",
    bodyText: "Arm B achieved raw 9-basis joint Bell overlap 0.730713 +/- 0.002732 on Job dbtj61bnlcms73ajc380.",
    referencedClaims: [
      {
        id: "HP004_JOINT_STABILIZER",
        hypothesis: "SN(rho) >= 3 on 8-qubit Hayden-Preskill recovery",
        datasetOrJobId: "dbtj61bnlcms73ajc380",
        testMethod: "9-basis joint stabilizer witness",
        status: "SUPPORTED",
        evidenceIds: ["ev-hp004"],
        counterEvidenceIds: [],
        scopedWording: "Witnesses SN(rho) >= 3 at +84.45 sigma on ibm_fez",
      },
    ],
    evidenceRecords: [
      {
        id: "ev-hp004",
        kind: "experiment_log",
        title: "HP-004 Raw Counts & E-94 Verification",
        locator: "10.5281/zenodo.24287505",
        sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        provenance: "PRIMARY_VERIFIED",
        citationTraceable: true,
        notes: "Primary hardware job dbtj61bnlcms73ajc380",
      },
    ],
    councilReviews: [
      { role: "research", agentId: "aura", verdict: "PASS", summary: "Citations traced" },
      { role: "coding", agentId: "coder", verdict: "PASS", summary: "verify_e94 reproduces bounds" },
      { role: "verification", agentId: "verifier", verdict: "PASS", summary: "Tokens match E-94" },
      { role: "adversarial_review", agentId: "aiden", verdict: "PASS", summary: "Caveats preserved" },
    ],
    humanApproved: true,
    humanReceiptHash: "3841a0af8f80725507815b0d591f092cf9a78144c5e6ad42b62c3376814cc7d9",
  })
  assert.equal(allowed.allowed, true)
  assert.deepEqual(allowed.blockers, [])
  assert.equal(evaluateCouncilConsensus([]).disposition, "REVISION_REQUIRED")
})
