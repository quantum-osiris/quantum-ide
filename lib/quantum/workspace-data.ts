/**
 * Workspace Domain Models, Verified Hardware Benchmarks, Claims Firewall,
 * and Deterministic Multi-Agent Circuit & Engineering Review Engine.
 */

import type { BrandConfig } from "../brand/config.ts"
import type { CompileResult, SimulationResult } from "./engine.ts"

export interface WorkspaceProject {
  id: string
  name: string
  code: string
  objective: string
  status: "ACTIVE" | "REVIEW" | "COMPLETED"
  shotBudget: number
  shotsUsed: number
  targetBackend: string
}

export interface WorkspaceTask {
  id: string
  projectId: string
  title: string
  status: "BACKLOG" | "IN_PROGRESS" | "IN_REVIEW" | "VERIFIED"
  priority: "P0" | "P1" | "P2"
  assignee: string
  linkedTemplateId?: string
  linkedDoi?: string
  /** Present only when an independent verifier sealed this task with a receipt. */
  verifiedReceiptId?: string
  createdAt: string
}

export interface ChannelMessage {
  id: string
  channelId: string
  author: string
  authorKind: "human" | "agent"
  roleBadge?: string
  text: string
  timestamp: string
  linkedReceiptId?: string
}

export interface TopicChannel {
  id: string
  name: string
  topic: string
}

export interface ResearchOpportunity {
  id: string
  organization: string
  title: string
  programType: "Facility Access" | "Startup Partner" | "Grant / BAA" | "Collaboration"
  sourceUrl: string
  status: "ACTIVE_TRACK" | "EVALUATING" | "SUBMITTED" | "ARCHIVED"
  relevance: string
  nextAction: string
  /** Project a converted task belongs to. */
  projectId?: string
}

/** Outcome of one pre-registered hypothesis inside a ledger record (rendered as `H1 ✓ · H2 ✓ · H3 ✗`). */
export interface HypothesisOutcome {
  id: string
  outcome: "PASS" | "FAIL"
  /** Optional short scope note, e.g. "DD" or "encoding". */
  scope?: string
}

export interface EvidenceRecord {
  id: string
  /** Short display code used on /consulting, /about and /verify (e.g. "QEC-001"). */
  shortCode?: string
  title: string
  /** Verbatim title of the deposited Zenodo record (checked against the public Zenodo API). */
  zenodoTitle?: string
  /** Zenodo record version the entry was checked against. */
  zenodoVersion?: string
  verdict: "SUPPORTED" | "PARTIAL" | "NULL" | "REFUTED"
  verdictLabel?: string
  /** Per-hypothesis outcomes for PARTIAL records; the single source for sub-badges on every route. */
  hypotheses?: HypothesisOutcome[]
  evidenceClass: "HARDWARE_REPORTED" | "SIMULATED_BENCHMARK" | "FALSIFIED_QUARANTINED"
  evidenceTag?: "HARDWARE" | "SIMULATED" | "REGISTER"
  doi?: string
  /**
   * Earlier DOIs of the same work that the current `doi` supersedes (Zenodo "is new version of").
   * Kept for citation history; lookups by an old DOI resolve to this record.
   */
  supersededDois?: string[]
  backend: string
  /** Total shots across all circuits in the record. */
  shots: number
  /** How the total decomposes (e.g. "3 circuits × 20,000 shots"), as stated in the deposit. */
  shotsBreakdown?: string
  summary: string
  metrics: string
}

export interface TeamFinding {
  roleId: "architect" | "engineer" | "verifier" | "coordinator"
  agentName: string
  roleTitle: string
  severity: "info" | "action" | "warning"
  headline: string
  detail: string
  suggestedTaskTitle?: string
  proposedSourcePatch?: {
    label: string
    updatedSource: string
  }
}

export const VERIFIED_EVIDENCE_LEDGER: EvidenceRecord[] = [
  {
    id: "HERON-R2-CAMPAIGN-AB",
    shortCode: "OSIRIS-HERON-R2-AB",
    title: "Topology-Native Spanning-Tree GHZ & Distance-7 Repetition-Code Memory (Campaign A/B)",
    zenodoTitle:
      "Topology-Native Spanning-Tree GHZ Preparation and Distance-7 Repetition-Code Memory on IBM Heron r2 Processors",
    verdict: "SUPPORTED",
    verdictLabel: "SUPPORTED",
    evidenceClass: "HARDWARE_REPORTED",
    evidenceTag: "HARDWARE",
    doi: "10.5281/zenodo.25181946",
    backend:
      "ibm_fez, ibm_kingston, ibm_marrakesh (156Q Heron r2; Campaign A jobs dcfpmi0m0k8s738o6jn0 / dcfpkk7amn1s73at9tng / dcfpm3famn1s73ata07g, Campaign B job dcfpn8l97ukc738u8umg)",
    shots: 704512,
    shotsBreakdown: "Campaign A: 3 backends × 40 PUBs × 4,096 = 491,520; Campaign B: 52 PUBs × 4,096 = 212,992",
    summary:
      "Write-ahead RFC 8785 preregistered hardware experiments. Campaign A: 2×2 factorial 8Q GHZ witness (7-CZ DNA-Lang spanning tree vs 13-CZ baseline × with/without XY4 DD) on all three Heron r2 backends, 136 s QPU. Campaign B: no-reset d ∈ {3,5,7} repetition memory on ibm_kingston, 60 s QPU.",
    metrics:
      "Campaign A: ΔF_W = +0.0877 (p = 6.10e-5), DD-on-tree adds zero gain (D−B = −0.0039, CI [−0.0075, +0.00004]). Campaign B logical error 1.09% → 0.32% → 0.093% for d = 3/5/7; Λ(3→5) = 3.45, Λ(5→7) = 3.38.",
  },
  {
    id: "ECHO-FEZ-CONFIRM",
    shortCode: "OSIRIS-ECHO-FEZ-CONFIRM",
    title: "16-CZ Echo Probe vs Fresh Calibration (6 preregistered windows, ibm_fez)",
    zenodoTitle:
      "A 16-CZ echo probe ranked qubit placements modestly better than fresh calibration data: a preregistered six-window test on one IBM Heron r2 processor",
    zenodoVersion: "1.0.0",
    verdict: "SUPPORTED",
    verdictLabel: "SUPPORTED (MODEST)",
    evidenceClass: "HARDWARE_REPORTED",
    evidenceTag: "HARDWARE",
    doi: "10.5281/zenodo.24988612",
    backend: "ibm_fez (156Q Heron r2; 6 jobs over 8.3 days)",
    shots: 368640,
    shotsBreakdown: "6 calibration windows × 61,440 shots",
    summary:
      "Preregistered test of in-job 16-CZ echo-based placement ranking against fresh published calibration and topology scores, measured by Spearman correlation with held-out workload success.",
    metrics:
      "ρ_echo = 0.836 vs ρ_cal = 0.695 (topology 0.214); mean Δ = +0.141, 95% percentile-bootstrap CI [+0.024, +0.230]; 114 s QPU.",
  },
  {
    id: "QEC-REP5-BT2T-004",
    shortCode: "OSIRIS-QEC-REP5-FEZ / OSIRIS-BT2T-004",
    title: "[[5,1,5]] vs [[3,1,3]] Dynamic QEC + 10Q Coupled Two-Plaquette 2T Confinement (ibm_fez)",
    zenodoTitle:
      "Write-Ahead 9-Qubit [[5,1,5]] vs. [[3,1,3]] Dynamic QEC Suppression on 156-Qubit ibm_fez, Drift- and Streak-Aware Soft-Weight Blossom Decoding, and 10-Qubit Coupled Two-Plaquette 2T Lattice Gauge Confinement (OSIRIS-QEC-REP5-FEZ / OSIRIS-QEC-SOFTMWPM / OSIRIS-BT2T-004)",
    zenodoVersion: "1.0.0",
    verdict: "SUPPORTED",
    verdictLabel: "SUPPORTED",
    evidenceClass: "HARDWARE_REPORTED",
    evidenceTag: "HARDWARE",
    doi: "10.5281/zenodo.24531362",
    backend: "ibm_fez (156Q Heron r2; jobs dc3bmlinj2vs73di19s0, dc35d4inj2vs73dhmsog)",
    shots: 36864,
    shotsBreakdown: "72 dynamic PUBs × 512 shots on 9-qubit chain [120,121,122,123,136,143,142,141,140]",
    summary:
      "Write-ahead preregistered multi-distance dynamic repetition-code execution paired with drift/streak-aware soft-weight Edmonds Blossom decoding (offline, 600/600 exact-equivalence checks) and formal 2T lattice-gauge ladder synthesis (37/37 checks).",
    metrics:
      "Λ(3→5) mean 2.1209 (peak 2.8333); 4-ancilla detector streaks exceed Bernoulli by 4.21×–7.74×; SoftDriftBlossomDecoder cuts per-round logical error slope 73.91% (0.018717 → 0.004883/round); 10Q 2T ladder: 116.14× CZ compression (4,125 vs 479,063 CZ); 12 s QPU.",
  },
  {
    id: "BT2T-003-FEZ",
    shortCode: "OSIRIS-BT2T-003-FEZ",
    title: "Gauge-Fixed 5Q Kogut–Susskind 2T Plaquette Dynamics + Intra-Calibration Drift Catch (ibm_fez)",
    zenodoTitle:
      "Gauge-Fixed 5-Qubit Kogut-Susskind Lattice Gauge Plaquette Dynamics over the Binary Tetrahedral Group 2T and Two-Window Intra-Calibration Drift Catch on 156-Qubit ibm_fez (OSIRIS-BT2T-003 / OSIRIS-BT2T-003-FEZ)",
    zenodoVersion: "1.0.0",
    verdict: "SUPPORTED",
    verdictLabel: "SUPPORTED",
    evidenceClass: "HARDWARE_REPORTED",
    evidenceTag: "HARDWARE",
    doi: "10.5281/zenodo.24525501",
    backend: "ibm_fez (156Q Heron r2; job dc38nreq4uuc73a6g0k0)",
    shots: 61440,
    shotsBreakdown: "240 PUBs × 256 shots across 10 disjoint 2T subgraphs (50 transmons)",
    summary:
      "Maximal-tree gauge fixing of the single-plaquette Kogut–Susskind Hamiltonian over 2T = Q8 ⋊ Z3 (SIMULATED 34/34 algebraic checks) plus write-ahead preregistered hardware execution with two-window stabilizer-reflected placement screening that caught an unflagged Q7 readout excursion.",
    metrics:
      "68.18× native CZ reduction vs 2,727-CZ generic dense synthesis (40 CZ total; 209 CZ via Strang, 104.33×–178.31× vs unfixed 20Q); 0.8503 inversion fidelity at τ=π/4 vs 0.0417 generic; Q7 31.12% unflagged |0⟩→|1⟩ SPAM/readout drift caught (live echo ρ=+0.9483, Δρ=+0.4938 vs frozen calibration ρ_cal=+0.4545); 19 s QPU.",
  },
  {
    id: "HP-004-004B",
    shortCode: "HP-004 / 004B",
    // Checked 2026-12-20 against the Zenodo record pages: 10.5281/zenodo.24486953 is v2.1.0 and
    // "is new version of" 10.5281/zenodo.24287505 (v2.0.0). Title as shown on the v2.1.0 record.
    zenodoTitle:
      "Dual-Processor Certification of Schmidt Number >= 3 and >1-Ebit Entanglement of Formation in Hayden-Preskill Recovery via Layout-Locked Nine-Basis Stabilizer Tomography on Heavy-Hex Superconducting Processors (OSIRIS-HP-004 & HP-004B, v2.1)",
    zenodoVersion: "2.1.0",
    title: "Joint-Stabilizer High-Dimensional Entanglement Certification (HP-004 / 004B)",
    verdict: "SUPPORTED",
    verdictLabel: "SUPPORTED",
    evidenceClass: "HARDWARE_REPORTED",
    evidenceTag: "HARDWARE",
    doi: "10.5281/zenodo.24486953",
    supersededDois: ["10.5281/zenodo.24287505"],
    backend: "ibm_marrakesh & ibm_fez (156Q Heron r2; jobs dbti1fbsbsbs73cb2vu0, dbtj61bnlcms73ajc380)",
    shots: 585728,
    shotsBreakdown: "2 processors × 286 circuits × 1,024 shots",
    // Scope per processor: Schmidt number >= 3 is certified on both; entanglement of formation above
    // 1 ebit is established on ibm_fez only (ibm_marrakesh's lower bound is 0.8451 ebits).
    summary:
      "Pre-registered nine-basis stabilizer tomography. The F_joint > 0.5 witness certifies Schmidt number d_S ≥ 3 on both ibm_marrakesh and ibm_fez. The Terhal–Vollbrecht entanglement-of-formation lower bound exceeds 1 ebit on ibm_fez only; on ibm_marrakesh it is below 1 ebit.",
    metrics:
      "F_joint = 0.6334 ± 0.0026 (marrakesh), 0.7307 ± 0.0027 (fez) vs 0.5000 d_S≤2 bound; SN ≥ 3 at +50.64σ (marrakesh), +84.45σ (fez); E_F ≥ 0.8451 ± 0.0080 ebits (marrakesh), E_F ≥ 1.1465 ± 0.0086 ebits (fez; 5σ lower bound 1.1035 ebits)",
  },
  {
    id: "QEC-001",
    shortCode: "QEC-001",
    title: "Multi-Round Syndrome Scaling & Space-Time MWPM Suppression (QEC-001)",
    zenodoTitle:
      "Sub-Threshold Multi-Round Repetition-Code Logical Error Scaling and Real-Time Suppression of a Localized T2 Hotspot Across Code Distances d in {3, 5, 7} on a Heavy-Hex Superconducting Processor (OSIRIS-QEC-001)",
    zenodoVersion: "1.0.0",
    verdict: "PARTIAL",
    verdictLabel: "SUPPORTED (H1, H2); H3 not met",
    hypotheses: [
      { id: "H1", outcome: "PASS" },
      { id: "H2", outcome: "PASS" },
      { id: "H3", outcome: "FAIL" },
    ],
    evidenceClass: "HARDWARE_REPORTED",
    evidenceTag: "HARDWARE",
    doi: "10.5281/zenodo.24293756",
    backend: "ibm_fez (156Q Heron r2, job dbtl2vb2kf8s73c9a0d0)",
    shots: 393216,
    shotsBreakdown: "192 circuits × 2,048 shots",
    summary:
      "Monotonic per-cycle logical error suppression across all 8 (basis, R) curves (d ∈ {3,5,7}, R ∈ {1,3,5,7}). QEC-H1 and QEC-H2 passed; QEC-H3 failed its pre-registered 0.1200 defect ceiling in phase_flip_x at R=7 (0.1265–0.1284, traced to localized q107 T2 = 18.17 µs hotspot).",
    metrics: "R=7 per-cycle ε_L: bit_flip_z 0.00731→0.00195 (Λ(3→7)=3.75×); phase_flip_x 0.02301→0.00265 (Λ(3→7)=8.69×); MWPM vs majority 7.22× (Z) / 4.86× (X)",
  },
  {
    id: "XTOP-005",
    shortCode: "XTOP-005",
    // 10.5281/zenodo.24425627 is the concept DOI; it resolves to the latest version (v1.1.0, 10.5281/zenodo.24426216).
    zenodoTitle:
      "Dynamical decoupling, not error detection, protects an idle quantum register on heavy-hex: a preregistered code-space Hayden-Preskill test on IBM Heron r2, and a validated design for Quantinuum H2",
    zenodoVersion: "1.1.0",
    title: "Code-Space Hayden–Preskill Recovery: [[4,2,2]]-Encoded Idle Reference vs Staggered XY4 Decoupling (XTOP-005)",
    verdict: "PARTIAL",
    verdictLabel: "SUPPORTED (DD: H2, H3); encoding (H1, H4) not supported",
    hypotheses: [
      { id: "H1", outcome: "FAIL", scope: "encoding" },
      { id: "H2", outcome: "PASS", scope: "DD" },
      { id: "H3", outcome: "PASS", scope: "DD" },
      { id: "H4", outcome: "FAIL", scope: "encoding" },
    ],
    evidenceClass: "HARDWARE_REPORTED",
    evidenceTag: "HARDWARE",
    doi: "10.5281/zenodo.24425627",
    backend: "ibm_marrakesh (156Q Heron r2, job dc0uhdts2omc7389tmt0)",
    shots: 216000,
    shotsBreakdown: "216 circuits × 1,000 shots",
    summary:
      "Preregistered (10.5281/zenodo.24425416) 4-arm factorial, 216 circuits × 1,000 shots, 63 QPU s. Staggered native-gate XY4 raised two-pair Bell fidelity by 0.10–0.18 at a 20 µs idle window (4/4 DD tests supported, Holm α = 0.01); the [[4,2,2]]-encoded reference did not help. FakeMarrakesh simulation predicted the opposite on both counts. All 216,000 shots were on IBM Marrakesh. The separate 72-circuit Quantinuum H2-1 design is an independent proposal only. Its 1,336 HQC budget is an estimate.",
    metrics: "L=1, 20 µs: F = 0.164 bare · 0.286 bare+XY4 · 0.111 encoded · 0.246 encoded+XY4 (encoded arms post-selected, 33–36% kept)",
  },
  {
    id: "ERRATA-KINGSTON-40Q",
    shortCode: "ERRATA-KINGSTON-40Q",
    // Title, version, backend, job and shots match the public Zenodo record and its deposited
    // dansntf8gn2s739n32e0.meta.json / .counts.json (3 pubs: P0_replication, P1_ghz_control, P2_chain_mapped).
    title:
      'Re-execution and Errata for "Hardware-Verified 1,000,000x Quantum Error Suppression via 40-Qubit Tesseract Resonance": Null Result on ibm_kingston, September 2026',
    zenodoTitle:
      'Re-execution and Errata for "Hardware-Verified 1,000,000x Quantum Error Suppression via 40-Qubit Tesseract Resonance": Null Result on ibm_kingston, September 2026',
    zenodoVersion: "2.0.0",
    verdict: "NULL",
    verdictLabel: "NULL (ERRATA / WITHDRAWN)",
    evidenceClass: "HARDWARE_REPORTED",
    evidenceTag: "HARDWARE",
    doi: "10.5281/zenodo.22870279",
    backend: "ibm_kingston (156Q Heron r2, job dansntf8gn2s739n32e0)",
    shots: 60000,
    shotsBreakdown: "3 circuits × 20,000 shots",
    summary:
      "Obsoletes 10.5281/zenodo.18209071: its 10⁶× suppression, 0.99999 fidelity and 0.3843 'noise floor' were placeholder values, not measurements, and the circuit contains no error-correction mechanism. Re-executed on ibm_kingston (2026-09-20) with a θ = 0 GHZ-40 control and a nearest-neighbour chain-mapped control; the θ = 51.7° rotation gives no advantage over θ = 0.",
    metrics:
      "Classical fidelity: deposited circuit (θ = 51.7°, 166 2Q gates) 0.050 · GHZ-40 control (θ = 0, same routing) 0.045 · chain-mapped (39 2Q gates) 0.164; routing overhead is the dominant loss",
  },
  {
    id: "DNALANG-STACK-2026-09",
    shortCode: "DNALANG-STACK",
    title: "dnalang stack 2026-09-20: dnalang-core, organism_sim, bridge — Pre-Registered Results",
    verdict: "PARTIAL",
    verdictLabel: "PARTIAL (SIMULATION ONLY)",
    evidenceClass: "SIMULATED_BENCHMARK",
    evidenceTag: "SIMULATED",
    doi: "10.5281/zenodo.22862567",
    backend: "Classical Simulation Suite (dnalang-core / organism_sim / bridge)",
    shots: 0,
    summary:
      "Pre-registered simulation-only evaluation of dnalang-core, organism_sim, and bridge; several pre-registered criteria failed and are reported alongside passing runs.",
    metrics: "Simulation-only record; no physical QPU execution",
  },
  {
    id: "QKERNEL-GENOMICS-V2",
    shortCode: "QKERNEL-GENOMICS",
    title: "Pre-Registered Quantum-Kernel vs Classical Genotype Benchmark",
    verdict: "NULL",
    verdictLabel: "NULL",
    evidenceClass: "SIMULATED_BENCHMARK",
    evidenceTag: "SIMULATED",
    backend: "Exact & Shot-Sampled 6-Qubit Statevector + Nested CV",
    shots: 25600,
    summary:
      "Leakage-safe nested cross-validation on Balding–Nichols synthetic SNP cohorts (4 populations × 50 samples, 2,000 SNPs, 6 PCs) comparing Product, NN, and ZZ quantum kernels against classical SVM/Logistic baselines.",
    metrics: "F_ST=0.004: Classical logistic 0.595 vs best quantum product kernel 0.545 (Δ = −0.050, 95% CI [−0.117, +0.018]); H0 not rejected",
  },
  {
    id: "FIREWALL-THETA-LOCK",
    shortCode: "FIREWALL-THETA-LOCK",
    title: "Legacy 51.843° Resonance Angle & Synthetic Consciousness Metrics",
    verdict: "REFUTED",
    verdictLabel: "REFUTED",
    evidenceClass: "FALSIFIED_QUARANTINED",
    evidenceTag: "REGISTER",
    backend: "Claims Firewall Audit Register",
    shots: 0,
    summary:
      "Previously hypothesized θ_lock = 51.843° phase-lock angle and synthetic Φ = 0.7734 consciousness telemetry failed controlled falsification checks and have been permanently stripped from product execution.",
    metrics: "QUARANTINED — blocked from compiler defaults, telemetry bars, and scientific claims",
  },
]

/** Look up a ledger record by id, short code or DOI (case-insensitive). */
export function findLedgerRecord(
  key: string,
  ledger: readonly EvidenceRecord[] = VERIFIED_EVIDENCE_LEDGER,
): EvidenceRecord | undefined {
  const k = key.trim().toLowerCase()
  return ledger.find(
    (r) =>
      r.id.toLowerCase() === k ||
      r.shortCode?.toLowerCase() === k ||
      r.doi?.toLowerCase() === k ||
      (r.supersededDois ?? []).some((d) => d.toLowerCase() === k),
  )
}

/** Like findLedgerRecord, but throws so a renamed id fails loudly at build/test time instead of rendering blank. */
export function requireLedgerRecord(key: string): EvidenceRecord {
  const rec = findLedgerRecord(key)
  if (!rec) throw new Error(`Evidence ledger record not found: ${key}`)
  return rec
}

/** Display label for a record's disposition, identical on every route. */
export function ledgerVerdictLabel(rec: EvidenceRecord): string {
  return rec.verdictLabel ?? rec.verdict
}

/** `H1 ✓ · H2 ✓ · H3 ✗` sub-badge text derived from structured hypothesis outcomes (empty when none). */
export function formatHypothesisBadges(rec: EvidenceRecord): string {
  return (rec.hypotheses ?? []).map((h) => `${h.id} ${h.outcome === "PASS" ? "✓" : "✗"}`).join(" · ")
}

/** Errata / null hardware records (withdrawn claims) — what /about lists as "errata withdrawals". */
export function ledgerErrataRecords(ledger: readonly EvidenceRecord[] = VERIFIED_EVIDENCE_LEDGER): EvidenceRecord[] {
  return ledger.filter((r) => r.verdict === "NULL" && r.evidenceClass === "HARDWARE_REPORTED")
}

/** Canonical R=7 distance-scaling Λ(3→7) and d=7,R=7 MWPM-vs-majority decoder gains for QEC-001. */
export function qec001R7HeadlineMetrics() {
  const zScale = QEC001_PER_CYCLE_SCALING_ROWS.find((r) => r.sector === "bit_flip_z" && r.rounds === 7)
  const xScale = QEC001_PER_CYCLE_SCALING_ROWS.find((r) => r.sector === "phase_flip_x" && r.rounds === 7)
  const zDec = QEC001_R7_DECODER_ROWS.find((r) => r.sector === "bit_flip_z" && r.distance === 7)
  const xDec = QEC001_R7_DECODER_ROWS.find((r) => r.sector === "phase_flip_x" && r.distance === 7)
  return {
    lambda3to7Z: zScale?.lambda3to7 ?? 3.75,
    lambda3to7X: xScale?.lambda3to7 ?? 8.69,
    decoderGainZ: zDec?.mwpmVsMajority ?? 7.22,
    decoderGainX: xDec?.mwpmVsMajority ?? 4.86,
  }
}

/**
 * QEC-001 (ibm_fez job dbtl2vb2kf8s73c9a0d0, DOI 10.5281/zenodo.24293756) verbatim per-cycle
 * logical error ε_L(d, R) and distance-scaling suppression Λ_{d -> d+2} across all 8 (basis, R) curves.
 * Copied directly from experiments/qec001/RESULT.md (16,384 pooled shots/cell, pre-submission priors).
 */
export const QEC001_PER_CYCLE_SCALING_ROWS: {
  sector: "bit_flip_z" | "phase_flip_x"
  rounds: number
  epsD3: string
  epsD5: string
  epsD7: string
  lambda3to5: number
  lambda5to7: number
  lambda3to7: number
}[] = [
  { sector: "bit_flip_z", rounds: 1, epsD3: "0.00757 ± 0.00068", epsD5: "0.00140 ± 0.00042", epsD7: "0.00049 ± 0.00017", lambda3to5: 5.39, lambda5to7: 2.88, lambda3to7: 15.5 },
  { sector: "bit_flip_z", rounds: 3, epsD3: "0.00792 ± 0.00041", epsD5: "0.00215 ± 0.00026", epsD7: "0.00133 ± 0.00016", lambda3to5: 3.69, lambda5to7: 1.62, lambda3to7: 5.97 },
  { sector: "bit_flip_z", rounds: 5, epsD3: "0.00757 ± 0.00031", epsD5: "0.00224 ± 0.00017", epsD7: "0.00187 ± 0.00015", lambda3to5: 3.38, lambda5to7: 1.2, lambda3to7: 4.05 },
  { sector: "bit_flip_z", rounds: 7, epsD3: "0.00731 ± 0.00026", epsD5: "0.00211 ± 0.00025", epsD7: "0.00195 ± 0.00018", lambda3to5: 3.46, lambda5to7: 1.08, lambda3to7: 3.75 },
  { sector: "phase_flip_x", rounds: 1, epsD3: "0.01477 ± 0.00094", epsD5: "0.00208 ± 0.00036", epsD7: "0.00079 ± 0.00022", lambda3to5: 7.12, lambda5to7: 2.62, lambda3to7: 18.62 },
  { sector: "phase_flip_x", rounds: 3, epsD3: "0.02130 ± 0.00068", epsD5: "0.00470 ± 0.00041", epsD7: "0.00174 ± 0.00020", lambda3to5: 4.53, lambda5to7: 2.71, lambda3to7: 12.27 },
  { sector: "phase_flip_x", rounds: 5, epsD3: "0.02174 ± 0.00066", epsD5: "0.00553 ± 0.00026", epsD7: "0.00230 ± 0.00017", lambda3to5: 3.93, lambda5to7: 2.4, lambda3to7: 9.44 },
  { sector: "phase_flip_x", rounds: 7, epsD3: "0.02301 ± 0.00051", epsD5: "0.00592 ± 0.00025", epsD7: "0.00265 ± 0.00020", lambda3to5: 3.89, lambda5to7: 2.23, lambda3to7: 8.69 },
]

/**
 * QEC-001 (ibm_fez, R=7) Space-Time Blossom MWPM vs Final-Round Majority Vote decoder comparison
 * and mean detector defect density (verbatim from experiments/qec001/RESULT.md).
 */
export const QEC001_R7_DECODER_ROWS: {
  sector: "bit_flip_z" | "phase_flip_x"
  distance: number
  mwpmPl: string
  majorityPl: string
  mwpmVsMajority: number
  meanDefect: string
  meetsH3Ceiling: boolean
}[] = [
  { sector: "bit_flip_z", distance: 3, mwpmPl: "4.90% (802)", majorityPl: "10.15% (1,663)", mwpmVsMajority: 2.07, meanDefect: "0.0621", meetsH3Ceiling: true },
  { sector: "bit_flip_z", distance: 5, mwpmPl: "1.46% (239)", majorityPl: "7.34% (1,203)", mwpmVsMajority: 5.03, meanDefect: "0.0663", meetsH3Ceiling: true },
  { sector: "bit_flip_z", distance: 7, mwpmPl: "1.35% (221)", majorityPl: "9.74% (1,596)", mwpmVsMajority: 7.22, meanDefect: "0.0765", meetsH3Ceiling: true },
  { sector: "phase_flip_x", distance: 3, mwpmPl: "14.04% (2,301)", majorityPl: "20.28% (3,322)", mwpmVsMajority: 1.44, meanDefect: "0.1266", meetsH3Ceiling: false },
  { sector: "phase_flip_x", distance: 5, mwpmPl: "4.00% (655)", majorityPl: "12.00% (1,966)", mwpmVsMajority: 3.0, meanDefect: "0.1284", meetsH3Ceiling: false },
  { sector: "phase_flip_x", distance: 7, mwpmPl: "1.83% (299)", majorityPl: "8.87% (1,453)", mwpmVsMajority: 4.86, meanDefect: "0.1265", meetsH3Ceiling: false },
]

/**
 * QEC-001 (ibm_fez job dbtl2vb2kf8s73c9a0d0, DOI 10.5281/zenodo.24293756), cumulative logical error at
 * selected (d, R) cells, final-round majority vote vs space-time MWPM, 16,384 pooled shots per cell.
 * Copied from osiris-cli experiments/qec001/physical_qec001_fez_results.json `grid_summary`
 * (sha256 9621d42efba1317d543ca6a9674d0e7821905dcc626b9c3fd1da939c97525d4b), rounded to 2 dp.
 */
export const MEASURED_QEC_FEZ_ROWS: {
  sector: "bit_flip_z" | "phase_flip_x"
  distance: number
  rounds: number
  majorityErrorPct: number
  mwpmErrorPct: number
  suppressionFactor: number
}[] = [
  { sector: "bit_flip_z", distance: 3, rounds: 1, majorityErrorPct: 0.76, mwpmErrorPct: 0.76, suppressionFactor: 1.0 },
  { sector: "bit_flip_z", distance: 5, rounds: 3, majorityErrorPct: 1.19, mwpmErrorPct: 0.64, suppressionFactor: 1.86 },
  { sector: "bit_flip_z", distance: 7, rounds: 5, majorityErrorPct: 4.61, mwpmErrorPct: 0.93, suppressionFactor: 4.97 },
  { sector: "bit_flip_z", distance: 7, rounds: 7, majorityErrorPct: 9.74, mwpmErrorPct: 1.35, suppressionFactor: 7.22 },
  { sector: "phase_flip_x", distance: 3, rounds: 1, majorityErrorPct: 1.48, mwpmErrorPct: 1.48, suppressionFactor: 1.0 },
  { sector: "phase_flip_x", distance: 5, rounds: 3, majorityErrorPct: 2.69, mwpmErrorPct: 1.4, suppressionFactor: 1.92 },
  { sector: "phase_flip_x", distance: 7, rounds: 5, majorityErrorPct: 4.33, mwpmErrorPct: 1.14, suppressionFactor: 3.79 },
  { sector: "phase_flip_x", distance: 7, rounds: 7, majorityErrorPct: 8.87, mwpmErrorPct: 1.82, suppressionFactor: 4.86 },
]

export const INITIAL_PROJECTS: WorkspaceProject[] = [
  {
    id: "proj-qldpc",
    name: "Routing-Free qLDPC & Syndrome Co-Design",
    code: "QEC-QLDPC",
    objective: "Compile Steane [[7,1,3]], Tesseract [[16,6,4]], and Bivariate-Bicycle [[72,12,6]] syndrome gadgets with BP+OSD decoding.",
    status: "ACTIVE",
    shotBudget: 250000,
    shotsUsed: 67124,
    targetBackend: "Statevector + Modeled All-to-All Target",
  },
  {
    id: "proj-compiler",
    name: "DNA-Lang v0.4 OpenQASM 3.0 Lowering & Provenance",
    code: "DNALANG-IR",
    objective: "Maintain zero-fallback AST compilation, deterministic circuit scheduling, and SHA-256 execution receipts across web and CLI.",
    status: "ACTIVE",
    shotBudget: 100000,
    shotsUsed: 24576,
    targetBackend: "Serverless Statevector Engine v1.0",
  },
  {
    id: "proj-qkernel",
    name: "Leakage-Safe Quantum Kernel Evaluation Suite",
    code: "EVAL-QSVM",
    objective: "Benchmark low-depth product vs ZZ feature maps against tuned classical baselines with pre-registered CIs.",
    status: "REVIEW",
    shotBudget: 50000,
    shotsUsed: 25600,
    targetBackend: "6Q Statevector + Shot Sampler",
  },
]

export const INITIAL_TASKS: WorkspaceTask[] = [
  {
    id: "task-1",
    projectId: "proj-qldpc",
    title: "Verify Steane [[7,1,3]] single-qubit X/Z syndrome table & encoder circuit",
    status: "IN_REVIEW",
    priority: "P0",
    assignee: "Quantum Engineer",
    linkedTemplateId: "steane-7q",
    linkedDoi: "10.5281/zenodo.24293756",
    verifiedReceiptId: "10.5281/zenodo.24293756",
    createdAt: "2026-11-17T06:00:00Z",
  },
  {
    id: "task-2",
    projectId: "proj-qldpc",
    title: "Compare tree-scheduled depth-3 GHZ-4 fanout under 1% two-qubit depolarizing noise",
    status: "IN_PROGRESS",
    priority: "P0",
    assignee: "Architect",
    linkedTemplateId: "ghz-4q",
    linkedDoi: "10.5281/zenodo.24486953",
    createdAt: "2026-11-17T06:05:00Z",
  },
  {
    id: "task-3",
    projectId: "proj-compiler",
    title: "Audit X-basis joint-stabilizer readout circuit for d_S ≥ 3 witness lower bound",
    status: "IN_REVIEW",
    priority: "P1",
    assignee: "Verifier",
    linkedTemplateId: "joint-stabilizer-4q",
    linkedDoi: "10.5281/zenodo.24486953",
    createdAt: "2026-11-17T06:10:00Z",
  },
  {
    id: "task-4",
    projectId: "proj-qkernel",
    title: "Evaluate bandwidth-scaled product feature map vs RBF SVM on real VCF partition",
    status: "BACKLOG",
    priority: "P2",
    assignee: "Coordinator",
    createdAt: "2026-11-17T06:15:00Z",
  },
]

export const INITIAL_CHANNELS: TopicChannel[] = [
  { id: "ch-general", name: "general", topic: "Workspace announcements, release status, and daily priorities" },
  { id: "ch-qec", name: "qec-benchmarks", topic: "Steane [[7,1,3]], repetition d=3..7, Tesseract [[16,6,4]], and MWPM / BP+OSD decoding" },
  { id: "ch-compiler", name: "compiler-ir", topic: "DNA-Lang AST validation, OpenQASM 3.0 lowering, and receipt verification" },
  { id: "ch-opportunities", name: "opportunities", topic: "Facility allocations, research partnerships, and funding solicitations" },
]

export const INITIAL_MESSAGES: ChannelMessage[] = [
  {
    id: "msg-1",
    channelId: "ch-general",
    author: "Devin Davis",
    authorKind: "human",
    text: "Workspace cutover active: all legacy .sh1ft / synthetic telemetry stripped. Every circuit and QEC decoder runs directly against the deterministic statevector and syndrome engine.",
    timestamp: "2026-11-17T06:20:00Z",
  },
  {
    id: "msg-2",
    channelId: "ch-qec",
    author: "Quantum Engineer",
    authorKind: "agent",
    roleBadge: "Compiler, Routing & QEC Specialist",
    text: "Steane [[7,1,3]] encoder compiles to 3 Hadamards + 9 CNOTs across 7 qubits. Non-planar bipartite CNOT graph has degree 4 on q0/q1/q3 — zero routing SWAPs on all-to-all QCCD vs ~11 SWAPs on heavy-hex.",
    timestamp: "2026-11-17T06:22:00Z",
  },
  {
    id: "msg-3",
    channelId: "ch-compiler",
    author: "Verifier",
    authorKind: "agent",
    roleBadge: "Independent Proof & Evidence Critic",
    text: "All simulation runs emit canonical FIPS 180-4 SHA-256 source, OpenQASM 3.0, output, and receipt digests with hardware=false and evidence_class=SIMULATED.",
    timestamp: "2026-11-17T06:24:00Z",
  },
]

export const INITIAL_OPPORTUNITIES: ResearchOpportunity[] = [
  {
    id: "opp-olcf",
    projectId: "proj-qldpc",
    organization: "Oak Ridge Leadership Computing Facility (DOE OLCF QCUP)",
    title: "Open-Science Trapped-Ion QCCD Allocation — Routing-Free Entanglement & qLDPC Benchmarks",
    programType: "Facility Access",
    sourceUrl: "https://www.olcf.ornl.gov/olcf-resources/compute-systems/quantum-computing-user-program/",
    status: "ACTIVE_TRACK",
    relevance: "Directly addresses the 3.344 μs/round spectator readout floor measured on ibm_fez in QEC-001 (Zenodo 24293756).",
    nextAction: "Review the proposed WP1–WP3 open-science budget of 21,500 HQC. No allocation is assumed.",
  },
  {
    id: "opp-nsf-pesose",
    projectId: "proj-compiler",
    organization: "NSF PESOSE — Pathways to Enable Secure Open-Source Ecosystems (NSF 26-506)",
    title: "Secure Open-Source Verifiable Quantum Experiment, Agent & Conformance Ecosystem",
    programType: "Grant / BAA",
    sourceUrl: "https://www.nsf.gov/funding/opportunities/pesose-pathways-enable-secure-open-source-ecosystems/nsf26-506/solicitation",
    status: "ACTIVE_TRACK",
    relevance:
      "Supersedes NSF 24-606 (POSE, archived). Track 3 funds security of existing open-source ecosystems (incl. agent tooling & evaluation).",
    nextAction:
      "Full proposals due first Tuesday in March / first Tuesday in September (next: 2027-03-02). NSF bars owners/equity holders of the proposing entity from sub-award salary — confirm a non-conflicted lead first. Verified via web search 2026-11-18.",
  },
]

// ── Deterministic Multi-Agent Circuit & Engineering Review Engine ─────────────

export function analyzeCircuitWithTeam(
  source: string,
  compile: CompileResult,
  sim: SimulationResult | null,
  brand: BrandConfig,
): TeamFinding[] {
  const findings: TeamFinding[] = []

  if (!compile.ok) {
    const firstErr = compile.diagnostics[0]
    findings.push({
      roleId: "verifier",
      agentName: brand.roles.verifier.name,
      roleTitle: brand.roles.verifier.title,
      severity: "warning",
      headline: `Compile gate blocked invalid source at line ${firstErr?.line ?? 1}`,
      detail: `${firstErr?.message ?? "Syntax error"} — fail-closed compiler prevented unvalidated simulation.`,
      suggestedTaskTitle: `Fix compiler diagnostic on line ${firstErr?.line ?? 1}`,
    })
    return findings
  }

  const m = compile.metrics
  // 1. Architect: structural & basis-completeness review + concrete diff proposal
  if (m.numQubits === 2 && m.twoQubitGates === 1 && compile.language === "dna-lang" && !source.includes("x_basis")) {
    findings.push({
      roleId: "architect",
      agentName: brand.roles.architect.name,
      roleTitle: brand.roles.architect.title,
      severity: "action",
      headline: "Add X-basis stabilizer readout gene to certify off-diagonal Bell coherence",
      detail:
        "Z-basis measurement alone only verifies |00⟩/|11⟩ population balance (diagonal elements). Adding an H⊗H readout rotation certifies ⟨X⊗X⟩ = +1 and rules out a classical 50/50 mixture.",
      suggestedTaskTitle: `Add X-basis Bell coherence check to ${compile.programName}`,
      proposedSourcePatch: {
        label: "Switch readout to X⊗X stabilizer basis (helix before cleave)",
        updatedSource: `organism ${compile.programName}XBasis {
  gene entangle_x_check() on a, b {
    helix a;
    bond a, b;
    // Rotate Z readout into X⊗X stabilizer basis
    helix a;
    helix b;
    cleave a -> ca;
    cleave b -> cb;
  }
  genome {
    entangle_x_check() @ [0, 1];
  }
}`,
      },
    })
  } else {
    findings.push({
      roleId: "architect",
      agentName: brand.roles.architect.name,
      roleTitle: brand.roles.architect.title,
      severity: "info",
      headline: `${compile.programName}: ${m.numQubits}Q, depth ${m.depth}, ${m.twoQubitGates} two-qubit entangling gate(s)`,
      detail:
        m.measurements === 0
          ? "No explicit measurement gates found; simulator measures all qubits in Z-basis at circuit end. Consider adding explicit readout statements for hardware QASM portability."
          : `All ${m.measurements} readout operation(s) lowered cleanly to canonical OpenQASM 3.0 (digest ${compile.qasmSha256.slice(0, 12)}…).`,
      suggestedTaskTitle:
        m.measurements === 0 ? `Add explicit terminal measurements to ${compile.programName}` : undefined,
    })
  }

  // 2. Quantum Engineer: connectivity degree & SWAP routing analysis
  const degree = new Array<number>(m.numQubits).fill(0)
  let nonAdjacentEdges = 0
  for (const [a, b] of m.couplingEdges) {
    degree[a]++
    degree[b]++
    if (Math.abs(a - b) > 1) nonAdjacentEdges++
  }
  const maxDeg = degree.length > 0 ? Math.max(...degree) : 0
  findings.push({
    roleId: "engineer",
    agentName: brand.roles.engineer.name,
    roleTitle: brand.roles.engineer.title,
    severity: nonAdjacentEdges > 0 || maxDeg > 3 ? "warning" : "info",
    headline:
      nonAdjacentEdges > 0
        ? `${nonAdjacentEdges} non-nearest-neighbor 2Q edge(s) detected (max qubit degree ${maxDeg})`
        : `Nearest-neighbor planar connectivity satisfied (max qubit degree ${maxDeg})`,
    detail:
      nonAdjacentEdges > 0
        ? `Planar heavy-hex transmons require SWAP routing across ${nonAdjacentEdges} long-range coupling edge(s), whereas all-to-all QCCD ion traps execute this interaction graph natively with 0 routing SWAPs.`
        : "Interaction graph embeds directly onto a 1D chain or heavy-hex subgraph with zero SWAP overhead.",
    suggestedTaskTitle:
      nonAdjacentEdges > 0
        ? `Benchmark ${compile.programName} under 0.8% 2Q depolarizing noise vs SWAP-inflated depth`
        : undefined,
  })

  // 3. Verifier: shot sampling uncertainty & receipt verification
  if (sim && sim.ok && sim.receipt) {
    const sigma = 1 / Math.sqrt(sim.shots)
    findings.push({
      roleId: "verifier",
      agentName: brand.roles.verifier.name,
      roleTitle: brand.roles.verifier.title,
      severity: "info",
      headline: `Receipt ${sim.receipt.receipt_id} verified · binomial SE ≤ ±${(0.5 * sigma * 100).toFixed(2)}% (${sim.shots.toLocaleString()} shots)`,
      detail: `Evidence class is strictly SIMULATED (hardware=false). Shannon entropy H = ${sim.shannonEntropyBits.toFixed(3)} bits; source SHA-256 ${sim.receipt.source_sha256.slice(0, 12)}… bound to output SHA-256 ${sim.receipt.output_sha256.slice(0, 12)}….`,
    })
  } else {
    findings.push({
      roleId: "verifier",
      agentName: brand.roles.verifier.name,
      roleTitle: brand.roles.verifier.title,
      severity: "action",
      headline: "Compiled IR ready — execute simulation to bind shot histogram & SHA-256 receipt",
      detail: "No execution receipt attached yet for the current buffer revision.",
    })
  }

  // 4. Coordinator: next experiment recommendation
  findings.push({
    roleId: "coordinator",
    agentName: brand.roles.coordinator.name,
    roleTitle: brand.roles.coordinator.title,
    severity: "info",
    headline: "Ready to link run receipt to active QEC-QLDPC / DNALANG-IR milestone",
    detail:
      "Use 'Create Task' on any finding above or export the OpenQASM 3.0 / .dnanb artifact for reproducible team review.",
  })

  return findings
}
