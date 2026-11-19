/**
 * OSIRIS DNA Notebook — Governed Research Capabilities (`lib/osiris/research-notebook.ts`).
 *
 * Implements pure, deterministic, fail-closed data structures and validators for:
 *   1. Research evidence cells (papers, datasets, experimental logs, citations, synthesis briefings)
 *   2. Scientific claim registry linkage & contradiction detection (evidence + counterevidence)
 *   3. Quantum resource estimator (Gosset-Kothari-Wu 2026, Tan PRX Quantum 2026 CSD,
 *      Low-Kliuchnikov-Schaeffer, and ancilla-free Ross-Selinger baselines)
 *   4. Experimental verification & statistical power gate (A/A drift floor & shot-budget checks)
 *   5. AI research council role assignments (research, coding, verification, adversarial_review)
 *   6. Governed publication gate for quantumagentlab.com (blocks unverified, synthesis-only,
 *      unit-mismatched, or quarantined claims unless primary-verified and human-authorized)
 *
 * No imports and only erasable TypeScript so `node --test` executes this file directly.
 */

// ── 1. Research Evidence Cells & SI Unit Sanity Check ────────────────────────

export const EVIDENCE_KINDS = ["paper", "dataset", "experiment_log", "citation", "synthesis_briefing"] as const
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number]

export const PROVENANCE_LEVELS = ["PRIMARY_VERIFIED", "SECONDARY_SYNTHESIS_UNVERIFIED", "QUARANTINED"] as const
export type ProvenanceLevel = (typeof PROVENANCE_LEVELS)[number]

export interface EvidenceRecord {
  id: string
  kind: EvidenceKind
  title: string
  locator: string              // DOI, file path, or job ID
  sha256: string | null        // Required for PRIMARY_VERIFIED local files/datasets
  provenance: ProvenanceLevel
  citationTraceable: boolean   // False when exported synthesis omits bibliography mapping
  notes: string
}

export interface UnitAuditFinding {
  token: string
  claimedScale: string
  actualWatts: number
  correctedLabel: string
  ratioOffBy: number
}

const SI_SCALE_WATTS: Record<string, number> = {
  watt: 1,
  milliwatt: 1e-3,
  microwatt: 1e-6,
  nanowatt: 1e-9,
  picowatt: 1e-12,
  femtowatt: 1e-15,
  attowatt: 1e-18,
}

function formatBestWattUnit(watts: number): string {
  const absW = Math.abs(watts)
  if (absW >= 1e-3 && absW < 1) return `${+(watts * 1e3).toPrecision(4)} milliwatts`
  if (absW >= 1e-6 && absW < 1e-3) return `${+(watts * 1e6).toPrecision(4)} microwatts`
  if (absW >= 1e-9 && absW < 1e-6) return `${+(watts * 1e9).toPrecision(4)} nanowatts`
  if (absW >= 1e-12 && absW < 1e-9) return `${+(watts * 1e12).toPrecision(4)} picowatts`
  if (absW >= 1e-15 && absW < 1e-12) return `${+(watts * 1e15).toPrecision(4)} femtowatts`
  if (absW >= 1e-18 && absW < 1e-15) return `${+(watts * 1e18).toPrecision(4)} attowatts`
  return `${watts.toExponential(3)} W`
}

/**
 * Scans prose for scientific-notation power quantities paired with incompatible SI scale words
 * (e.g. `4.2e-18 W` or `4.2 × 10^-18 W` described as `microwatt-scale`).
 */
export function auditPowerUnitClaims(text: string): UnitAuditFinding[] {
  const findings: UnitAuditFinding[] = []
  const norm = text
    .replace(/\s*[×x*]\s*10\^\{?(-?\d+)\}?/gi, "e$1")
    .replace(/\s*[×x*]\s*10([⁻⁰¹²³⁴⁵⁶⁷⁸⁹]+)/gi, (_, sup: string) => {
      const map: Record<string, string> = { "⁻": "-", "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9" }
      return "e" + [...sup].map((c) => map[c] ?? "").join("")
    })

  const qtyRe = /([+-]?\d+(?:\.\d+)?e[+-]?\d+)\s*W\b([^.\n]{0,80})/gi
  let m: RegExpExecArray | null
  while ((m = qtyRe.exec(norm)) !== null) {
    const watts = Number(m[1])
    if (!Number.isFinite(watts) || watts === 0) continue
    const context = m[2].toLowerCase()
    for (const [scaleName, unitW] of Object.entries(SI_SCALE_WATTS)) {
      if (new RegExp(`\\b${scaleName}s?(?=[-\\s.,;)]|$)`, "i").test(context)) {
        const ratio = unitW / Math.abs(watts)
        if (ratio > 1e3 || ratio < 1e-3) {
          findings.push({
            token: `${m[1]} W`,
            claimedScale: scaleName,
            actualWatts: watts,
            correctedLabel: formatBestWattUnit(watts),
            ratioOffBy: Math.round(ratio > 1 ? ratio : 1 / ratio),
          })
        }
      }
    }
  }
  return findings
}

/**
 * Ingests a secondary synthesis briefing (e.g. NotebookLM export) into an EvidenceRecord,
 * forcing `SECONDARY_SYNTHESIS_UNVERIFIED` provenance so it can never be mistaken for primary data.
 */
export function ingestSynthesisBriefing(input: {
  id: string
  title: string
  locator: string
  hasCompleteSourceBibliography: boolean
  notes?: string
}): EvidenceRecord {
  return {
    id: input.id.trim(),
    kind: "synthesis_briefing",
    title: input.title.trim(),
    locator: input.locator.trim(),
    sha256: null,
    provenance: "SECONDARY_SYNTHESIS_UNVERIFIED",
    citationTraceable: input.hasCompleteSourceBibliography === true,
    notes: (input.notes ?? "Secondary synthesis; individual claims require primary source verification.").trim(),
  }
}

// ── 2. Scientific Claim Registry & Contradiction Reconciliation ──────────────

export const CLAIM_STATUSES = [
  "SUPPORTED",
  "REPORTED",
  "NULL",
  "REFUTED",
  "ARTIFACT",
  "NOT_MEASURED",
  "RULED_OUT",
  "OVERCLAIM",
  "NO_EVIDENCE",
  "UNTESTED",
  "PILOT",
  "UNVERIFIED_SYNTHESIS",
  "QUARANTINED_CONTRADICTION",
] as const
export type ClaimVerificationStatus = (typeof CLAIM_STATUSES)[number]

export interface ClaimRegistryEntry {
  id: string
  hypothesis: string
  datasetOrJobId: string | null
  testMethod: string | null
  status: ClaimVerificationStatus
  evidenceIds: string[]
  counterEvidenceIds: string[]
  scopedWording: string
}

const ADVERSE_VERDICTS = new Set<ClaimVerificationStatus>([
  "REFUTED",
  "ARTIFACT",
  "NOT_MEASURED",
  "RULED_OUT",
  "OVERCLAIM",
  "QUARANTINED_CONTRADICTION",
])

/**
 * Reconciles multiple raw status observations for the same claim ID across aggregated sources.
 * Adverse-first rule: if a primary audit marks a claim REFUTED / NOT_MEASURED / ARTIFACT while an
 * older unquarantined draft marks it SUPPORTED, the contradiction is flagged and adverse status wins.
 */
export function reconcileClaimObservations(
  id: string,
  hypothesis: string,
  observations: Array<{ status: ClaimVerificationStatus; sourceId: string; isPrimaryRegister: boolean }>,
): { status: ClaimVerificationStatus; contradiction: boolean; supporting: string[]; counter: string[] } {
  if (observations.length === 0) {
    return { status: "NO_EVIDENCE", contradiction: false, supporting: [], counter: [] }
  }
  const supporting: string[] = []
  const counter: string[] = []
  let primaryAdverse: ClaimVerificationStatus | null = null
  let primarySupported = false

  for (const obs of observations) {
    if (obs.status === "SUPPORTED" || obs.status === "REPORTED") {
      supporting.push(obs.sourceId)
      if (obs.isPrimaryRegister && obs.status === "SUPPORTED") primarySupported = true
    } else if (ADVERSE_VERDICTS.has(obs.status) || obs.status === "NULL") {
      counter.push(obs.sourceId)
      if (obs.isPrimaryRegister && ADVERSE_VERDICTS.has(obs.status)) primaryAdverse = obs.status
    }
  }

  const contradiction = supporting.length > 0 && counter.length > 0
  if (primaryAdverse !== null) {
    return { status: primaryAdverse, contradiction, supporting, counter }
  }
  if (contradiction) {
    return { status: "QUARANTINED_CONTRADICTION", contradiction: true, supporting, counter }
  }
  if (primarySupported) {
    return { status: "SUPPORTED", contradiction: false, supporting, counter }
  }
  return { status: "UNVERIFIED_SYNTHESIS", contradiction: false, supporting, counter }
}

// ── 3. Quantum Resource Estimator (Fault-Tolerant Synthesis Comparison) ──────

export const SYNTHESIS_METHODS = [
  "gosset_kothari_wu_2026_state_prep",
  "tan_2026_csd_unitary",
  "low_kliuchnikov_schaeffer_tradeoff",
  "ross_selinger_ancilla_free_unitary",
] as const
export type SynthesisMethod = (typeof SYNTHESIS_METHODS)[number]

export interface ResourceEstimate {
  method: SynthesisMethod
  targetTask: "state_preparation" | "unitary_synthesis"
  qubits: number
  epsilon: number
  ancillaQubits: number
  asymptoticTCountOrder: number
  estimatedTDepthOrder: number
  perStepErrorBudgetDelta: number | null
  assumptionsNote: string
}

/**
 * Compares asymptotic fault-tolerant resource orders across published synthesis theorems.
 * Explicitly scopes outputs as asymptotic mathematical scaling orders under fault-tolerant
 * Clifford+T assumptions (not proof of near-term noisy hardware advantage).
 */
export function estimateQuantumResources(params: {
  method: SynthesisMethod
  qubits: number
  epsilon: number
  ancillaBudget?: number
  decompositionLevelK?: number
}): ResourceEstimate {
  const n = Math.trunc(params.qubits)
  const eps = params.epsilon
  if (n < 1 || n > 60) throw new RangeError("qubits must be an integer in [1, 60]")
  if (!Number.isFinite(eps) || eps <= 0 || eps >= 1) throw new RangeError("epsilon must lie in (0, 1)")

  const logInvEps = Math.log2(1 / eps)

  if (params.method === "gosset_kothari_wu_2026_state_prep") {
    const anc = Math.ceil(Math.pow(2, n / 2))
    const tCount = Math.ceil(Math.pow(2, n / 2) + logInvEps)
    const tDepth = Math.max(1, Math.ceil(n + Math.log2(Math.max(2, logInvEps))))
    return {
      method: params.method,
      targetTask: "state_preparation",
      qubits: n,
      epsilon: eps,
      ancillaQubits: anc,
      asymptoticTCountOrder: tCount,
      estimatedTDepthOrder: tDepth,
      perStepErrorBudgetDelta: null,
      assumptionsNote:
        "Gosset-Kothari-Wu (Quantum 2026): Theta(2^(n/2)) T-count requires O(2^(n/2)) clean ancillae; asymptotic bound under fault-tolerant Clifford+T, not near-term NISQ advantage.",
    }
  }

  if (params.method === "tan_2026_csd_unitary") {
    const L = n + logInvEps
    const tCount = Math.ceil(Math.pow(2, (4 * n) / 3) * Math.pow(L, 2 / 3) + Math.pow(2, n) * L)
    const anc = Math.ceil(Math.pow(2, (2 * n) / 3) * Math.pow(L, 1 / 3) + L)
    const tDepth = Math.ceil(Math.pow(2, n) * Math.pow(L, 2 / 3))
    const k = Math.min(n, Math.max(0, Math.trunc(params.decompositionLevelK ?? 0)))
    const delta = eps / Math.pow(2, n - k + 1)
    return {
      method: params.method,
      targetTask: "unitary_synthesis",
      qubits: n,
      epsilon: eps,
      ancillaQubits: anc,
      asymptoticTCountOrder: tCount,
      estimatedTDepthOrder: tDepth,
      perStepErrorBudgetDelta: delta,
      assumptionsNote:
        "Tan (PRX Quantum 2026): CSD unitary synthesis O(2^(4n/3) L^(2/3) + 2^n L) with telescoping certificate delta = eps / 2^(n-k+1) guaranteeing total operator-norm error < eps.",
    }
  }

  if (params.method === "low_kliuchnikov_schaeffer_tradeoff") {
    const m = Math.max(0, Math.trunc(params.ancillaBudget ?? n))
    const tCount = Math.ceil(Math.pow(2, n) / (m + n) + logInvEps)
    const tDepth = Math.max(1, Math.ceil(tCount / Math.max(1, Math.floor((m + n) / 2))))
    return {
      method: params.method,
      targetTask: "state_preparation",
      qubits: n,
      epsilon: eps,
      ancillaQubits: m,
      asymptoticTCountOrder: tCount,
      estimatedTDepthOrder: tDepth,
      perStepErrorBudgetDelta: null,
      assumptionsNote:
        "Low-Kliuchnikov-Schaeffer space-time state-preparation tradeoff over clean ancilla budget m; asymptotic mathematical scaling.",
    }
  }

  // ross_selinger_ancilla_free_unitary
  const tCount = Math.ceil(Math.pow(2, 2 * n) * logInvEps)
  return {
    method: "ross_selinger_ancilla_free_unitary",
    targetTask: "unitary_synthesis",
    qubits: n,
    epsilon: eps,
    ancillaQubits: 0,
    asymptoticTCountOrder: tCount,
    estimatedTDepthOrder: tCount,
    perStepErrorBudgetDelta: eps / Math.pow(2, 2 * n),
    assumptionsNote:
      "Ancilla-free exact/approximate Clifford+T unitary synthesis baseline O(4^n log(1/eps)).",
  }
}

// ── 4. Experimental Verification & Statistical Power Check ───────────────────

export interface PowerCheckResult {
  targetDeltaPp: number
  sigmaTarget: number
  rmsDriftFloorPp: number
  minShotsPerBasisPerArm: number
  exceedsDriftFloor: boolean
  sufficientlyPowered: boolean
}

/**
 * Evaluates shot-noise power and background A/A drift bounds for hardware contrast experiments
 * (calibrated against the audited 1.03 pp RMS Heron r2 drift floor and >= 33,500 shots/basis rule).
 */
export function evaluateExperimentalPower(params: {
  targetDeltaPp: number
  plannedShotsPerBasisPerArm: number
  rmsDriftFloorPp?: number
  sigmaTarget?: number
  worstCaseVariance?: number
}): PowerCheckResult {
  const deltaFrac = Math.abs(params.targetDeltaPp) / 100
  if (deltaFrac <= 0) throw new RangeError("targetDeltaPp must be non-zero")
  const sigma = params.sigmaTarget ?? 2.0
  const driftPp = params.rmsDriftFloorPp ?? 1.03
  // Two-arm Bernoulli/multinomial contrast variance upper bound: 2 * p(1-p) with 3-basis Bell weight ~0.41875
  const varFactor = params.worstCaseVariance ?? 0.41875
  const minShots = Math.ceil((sigma * sigma * varFactor) / (deltaFrac * deltaFrac))
  const exceedsDriftFloor = Math.abs(params.targetDeltaPp) > driftPp
  return {
    targetDeltaPp: params.targetDeltaPp,
    sigmaTarget: sigma,
    rmsDriftFloorPp: driftPp,
    minShotsPerBasisPerArm: minShots,
    exceedsDriftFloor,
    sufficientlyPowered: params.plannedShotsPerBasisPerArm >= minShots && exceedsDriftFloor,
  }
}

// ── 5. AI Research Council (4 Non-Authoritative Roles) ───────────────────────

export const COUNCIL_ROLES = ["research", "coding", "verification", "adversarial_review"] as const
export type CouncilRole = (typeof COUNCIL_ROLES)[number]

export interface CouncilMemberReview {
  role: CouncilRole
  agentId: string
  verdict: "PASS" | "REVISE" | "QUARANTINE"
  summary: string
}

export interface CouncilSession {
  sessionId: string
  proposalOnly: true
  reviews: CouncilMemberReview[]
}

export function evaluateCouncilConsensus(reviews: CouncilMemberReview[]): {
  complete: boolean
  missingRoles: CouncilRole[]
  disposition: "READY_FOR_HUMAN_REVIEW" | "REVISION_REQUIRED" | "QUARANTINED"
} {
  const present = new Set(reviews.map((r) => r.role))
  const missingRoles = COUNCIL_ROLES.filter((r) => !present.has(r))
  if (reviews.some((r) => r.verdict === "QUARANTINE")) {
    return { complete: missingRoles.length === 0, missingRoles, disposition: "QUARANTINED" }
  }
  if (missingRoles.length > 0 || reviews.some((r) => r.verdict === "REVISE")) {
    return { complete: false, missingRoles, disposition: "REVISION_REQUIRED" }
  }
  return { complete: true, missingRoles: [], disposition: "READY_FOR_HUMAN_REVIEW" }
}

// ── 6. Governed Publication Gate (quantumagentlab.com) ─────────────────────────

export interface PublicationCandidate {
  targetDomain: string
  manuscriptTitle: string
  bodyText: string
  referencedClaims: ClaimRegistryEntry[]
  evidenceRecords: EvidenceRecord[]
  councilReviews: CouncilMemberReview[]
  humanApproved: boolean
  humanReceiptHash: string | null
}

export interface PublicationDecision {
  allowed: boolean
  targetDomain: string
  blockers: string[]
}

/**
 * Fail-closed publication gate preventing unverified, synthesis-only, unit-erroneous, or
 * refuted/quarantined claims from automatically publishing to quantumagentlab.com.
 */
export function evaluatePublicationGate(candidate: PublicationCandidate): PublicationDecision {
  const blockers: string[] = []
  const evidenceById = new Map(candidate.evidenceRecords.map((e) => [e.id, e]))

  if (candidate.referencedClaims.length === 0) {
    blockers.push("MISSING_CLAIM_LINKS: publication must declare its referenced ClaimRegistryEntry items.")
  }

  for (const claim of candidate.referencedClaims) {
    if (claim.status !== "SUPPORTED" && claim.status !== "REPORTED") {
      blockers.push(`UNPUBLISHABLE_CLAIM_STATUS:${claim.id}:${claim.status}`)
    }
    if (claim.evidenceIds.length === 0) {
      blockers.push(`CLAIM_MISSING_EVIDENCE:${claim.id}`)
    }
    for (const evId of claim.evidenceIds) {
      const ev = evidenceById.get(evId)
      if (!ev) {
        blockers.push(`UNKNOWN_EVIDENCE_REF:${claim.id}->${evId}`)
      } else if (ev.provenance !== "PRIMARY_VERIFIED") {
        blockers.push(`NON_PRIMARY_EVIDENCE:${claim.id}->${evId}(${ev.provenance})`)
      } else if (!ev.sha256 && ev.kind !== "paper") {
        blockers.push(`MISSING_EVIDENCE_DIGEST:${evId}`)
      }
    }
  }

  const unitErrors = auditPowerUnitClaims(candidate.bodyText)
  for (const err of unitErrors) {
    blockers.push(
      `SI_UNIT_ERROR:${err.token} described as ${err.claimedScale} (actual: ${err.correctedLabel}, off by ${err.ratioOffBy}x)`,
    )
  }

  const council = evaluateCouncilConsensus(candidate.councilReviews)
  if (council.disposition !== "READY_FOR_HUMAN_REVIEW") {
    blockers.push(`COUNCIL_NOT_CLEARED:${council.disposition}(missing:${council.missingRoles.join(",") || "none"})`)
  }

  if (candidate.humanApproved !== true || !candidate.humanReceiptHash || candidate.humanReceiptHash.length < 32) {
    blockers.push("MISSING_HUMAN_RELEASE_AUTHORIZATION")
  }

  return {
    allowed: blockers.length === 0,
    targetDomain: candidate.targetDomain,
    blockers,
  }
}
