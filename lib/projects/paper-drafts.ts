/**
 * Deterministic Evidence-Linked Paper Drafts & SYS-024 Manuscript Grounding Audit.
 *
 * Enforces:
 * 1. Explicit run/receipt provenance linking (`runId`, `receiptSha256`, `artifactSha256`,
 *    `executionClass`, `evidenceClass`, `hardware`) per manuscript section and structured claim.
 * 2. Automatic `EVIDENCE_GAP` flagging in the draft's review manifest whenever any quantitative
 *    or experimental assertion lacks a verified recorded run/receipt (never silently passing).
 * 3. Fail-closed rejection of refuted SYS-024 constants (`theta_lock = 51.843`,
 *    `F_max = 0.97871`, `Phi = 0.7734`, `tau_0 = 46 us`, and unmeasured `Lambda_Phi = 2.176435e-8`)
 *    from positive assertion in manuscript drafts.
 * 4. Fail-closed prohibition against claiming physical hardware execution or quantum advantage
 *    from `CLASSICAL_SIMULATOR` / `SIMULATED` / `EDGE_MOBILE` / `HARDWARE_EMULATOR` runs.
 * 5. RFC 8785 (JCS) canonical SHA-256 sealing of the resulting review manifest.
 *
 * Pure erasable TypeScript with relative `.ts` imports so `node --test` and Next.js both load it directly.
 */

import { jcsSha256Hex } from "../osiris/jcs.ts"
import { auditPowerUnitClaims } from "../osiris/research-notebook.ts"

export const EXECUTION_CLASSES = [
  "EDGE_MOBILE",
  "CLASSICAL_SIMULATOR",
  "HARDWARE_EMULATOR",
  "PHYSICAL_QPU",
] as const
export type CanonicalExecutionClass = (typeof EXECUTION_CLASSES)[number]

export const RECEIPT_EVIDENCE_CLASSES = [
  "SIMULATED",
  "MODELED",
  "ESTIMATED",
  "HARDWARE_VERIFIED",
] as const
export type CanonicalEvidenceClass = (typeof RECEIPT_EVIDENCE_CLASSES)[number]

export const PAPER_DRAFT_STATUSES = [
  "DRAFT",
  "GAPS_FLAGGED",
  "GROUNDED_READY",
  "REJECTED_FIREWALL",
] as const
export type PaperDraftStatus = (typeof PAPER_DRAFT_STATUSES)[number]

/** Minimal recorded run record required to ground a paper draft claim or section. */
export interface GroundableProjectRun {
  runId: string
  projectId: string
  gitRevision: string | null
  circuitLcid: string
  circuitPcid: string
  backendName: string
  executionClass: CanonicalExecutionClass
  evidenceClass: CanonicalEvidenceClass
  hardware: boolean
  receiptId: string
  receiptJcsSha256: string
  rawArtifactSha256: string
  shots: number
}

export interface PaperDraftClaimInput {
  claimId: string
  statement: string
  linkedRunIds?: string[]
}

export interface PaperDraftSectionInput {
  sectionId: string
  heading: string
  markdown: string
  linkedRunIds?: string[]
  claims?: PaperDraftClaimInput[]
}

export interface PaperDraftEvidenceLink {
  sectionId: string
  claimId: string | null
  runId: string
  receiptId: string
  receiptSha256: string
  artifactSha256: string
  circuitLcid: string
  circuitPcid: string
  backendName: string
  executionClass: CanonicalExecutionClass
  evidenceClass: CanonicalEvidenceClass
  hardware: boolean
}

export type EvidenceGapReason =
  | "UNLINKED_QUANTITATIVE_ASSERTION"
  | "MISSING_RUN_FOR_CLAIM"
  | "UNKNOWN_RUN_REFERENCE"
  | "UNVERIFIED_RUN_DIGEST"

export interface PaperDraftEvidenceGap {
  code: "EVIDENCE_GAP"
  reason: EvidenceGapReason
  sectionId: string
  claimId: string | null
  referencedRunId: string | null
  excerpt: string
  remediation: string
}

export type DraftFirewallViolationCode =
  | "SYS024_REFUTED_CONSTANT"
  | "SIMULATED_HARDWARE_OVERCLAIM"
  | "SIMULATED_QUANTUM_ADVANTAGE_OVERCLAIM"
  | "SI_POWER_UNIT_MISMATCH"

export interface PaperDraftFirewallViolation {
  code: DraftFirewallViolationCode
  claimKey: string
  sectionId: string
  claimId: string | null
  excerpt: string
  message: string
}

export interface PaperDraftReviewManifest {
  schemaVersion: "osiris.paper-review-manifest.v1"
  projectId: string
  title: string
  gitRevision: string | null
  status: PaperDraftStatus
  grounded: boolean
  firewallClean: boolean
  sectionCount: number
  evidenceLinks: PaperDraftEvidenceLink[]
  evidenceGaps: PaperDraftEvidenceGap[]
  firewallViolations: PaperDraftFirewallViolation[]
  manifestJcsSha256: string
}

const HEX64_RE = /^[0-9a-f]{64}$/

/**
 * Sentence splitter preserving experimental prose clauses for deterministic line/sentence auditing.
 */
export function splitProseSentences(markdown: string): string[] {
  const strippedCodeFences = markdown.replace(/```[\s\S]*?```/g, " ")
  const lines = strippedCodeFences
    .split(/\r?\n/)
    .map((ln) => ln.replace(/^#+\s*/, "").trim())
    .filter((ln) => ln.length > 0)

  const out: string[] = []
  for (const line of lines) {
    const parts = line
      .split(/(?<=[.!?])\s+(?=[A-Z0-9\\$(["'])/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0)
    out.push(...parts)
  }
  return out
}

const EXPLICIT_REFUTATION_FRAMING_RE =
  /\b(refut(?:ed|ation|ing)|falsif(?:ied|ication)|withdrawn|retracted|disproved|rejected|quarantined|errata|null\s+result|artifact(?:ual)?|not\s+measured|failed\s+controlled|did\s+not\s+reproduce|no\s+evidence\s+for)\b/i

const POSITIVE_ASSERTION_OVERRIDE_RE =
  /\b(we\s+(?:confirm|verify|demonstrate|prove|establish|measure|observe|validate)|confirms?\s+that|establishes?\s+that|demonstrates?\s+that|stabilizes?\s+at|locks?\s+at|achieves?\s+F_?\{?max\}?)\b/i

interface RefutedConstantPattern {
  claimKey: string
  label: string
  detect: (sentence: string) => boolean
}

const REFUTED_SYS024_PATTERNS: readonly RefutedConstantPattern[] = [
  {
    claimKey: "THETA_LOCK_51_843",
    label: "theta_lock = 51.843 deg (SYS-024 REFUTED)",
    detect: (s) =>
      /\b51\.843\b/.test(s) ||
      /(?:\\theta|theta|\u03b8)\s*[_-]?\s*\{?(?:\\text\{lock\}|lock)\}?/i.test(s),
  },
  {
    claimKey: "F_MAX_0_97871",
    label: "F_max = 0.97871 (SYS-024 REFUTED)",
    detect: (s) =>
      /\b0\.97871\b/.test(s) ||
      /\b97\.871\s*%/.test(s) ||
      /\bF\s*[_-]?\s*\{?(?:\\max|max)\}?\s*=\s*0\.9787\d*\b/i.test(s),
  },
  {
    claimKey: "PHI_0_7734",
    label: "Phi = 0.7734 threshold (SYS-024 ARTIFACT / REFUTED)",
    detect: (s) =>
      /\b0\.7734\b/.test(s) ||
      /(?:\\Phi|Phi|\u03a6)\s*(?:=|>=|>|\u2265)\s*0\.7734\b/i.test(s),
  },
  {
    claimKey: "TAU_0_46_US",
    label: "tau_0 = 46 us coherence revival (SYS-024 ARTIFACT / REFUTED)",
    detect: (s) =>
      /(?:\\tau|tau|\u03c4)\s*[_0\u2080]*\s*(?:=|~|\u2248|\\approx)\s*(?:(?:\\phi|phi|\u03c6)\s*\^\s*8\s*(?:=|~|\u2248|\\approx)?\s*)?46(?:\.\d+)?\s*(?:us|\u00b5s|\u03bcs|\\mu\s*s|microseconds?)\b/i.test(
        s,
      ) ||
      /\b46(?:\.\d+)?\s*(?:us|\u00b5s|\u03bcs|\\mu\s*s|microseconds?)\b[^.]{0,60}\b(?:tau[-_\s]?phase|(?:\\tau|tau|\u03c4)\s*[_0\u2080]|coherence\s+(?:revival|anomaly|oscillation)|phi\^8|\u03c6\^8)\b/i.test(
        s,
      ) ||
      /\b(?:tau[-_\s]?phase|(?:\\tau|tau|\u03c4)\s*[_0\u2080])\b[^.]{0,60}\b46(?:\.\d+)?\s*(?:us|\u00b5s|\u03bcs|\\mu\s*s|microseconds?)\b/i.test(
        s,
      ),
  },
  {
    claimKey: "LAMBDA_PHI_2_176435E_8",
    label: "Lambda_Phi = 2.176435e-8 universal memory constant (SYS-024 NOT_MEASURED)",
    detect: (s) =>
      /\b2\.176435\s*(?:e-?0?8|[x\u00d7*]\s*10\^\{?-0?8\}?)/i.test(s),
  },
]

function isNegatedRefutationMention(sentence: string): boolean {
  return EXPLICIT_REFUTATION_FRAMING_RE.test(sentence) && !POSITIVE_ASSERTION_OVERRIDE_RE.test(sentence)
}

/**
 * Detects quantitative or experimental assertions in manuscript prose that require an explicit
 * verified run/receipt link (`runId` + `receiptSha256` + `artifactSha256`).
 */
export function isQuantitativeOrExperimentalAssertion(sentence: string): boolean {
  const trimmed = sentence.trim()
  if (trimmed.length < 8) return false

  const hasPrecisionMetric =
    /\b\d+(?:\.\d+)?\s*(?:%|ebits?\b|shots?\b|dB\b|bits\/byte\b|bpb\b|sigma\b|\u03c3\b)/i.test(trimmed) ||
    /(?:\u00b1|\+\/-|\\pm)\s*\d+(?:\.\d+)?/.test(trimmed) ||
    /\b(?:fidelity|entropy|parity|error\s+rate|logical\s+error|suppression|xeb|p[-\s]?value|z[-\s]?score|cohen'?s\s+d|nDCG@10)\b[^.]{0,50}(?:=|<|>|\u2264|\u2265|~|\u2248|\b0\.\d+|\b\d+\.\d+)/i.test(
      trimmed,
    ) ||
    /\b(?:p|F|H|Z|\u03b5_L|\\epsilon_L|\u039b|\\Lambda)\s*(?:=|<|>|\u2264|\u2265)\s*[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?\b/i.test(
      trimmed,
    )

  const hasExperimentalClaimVerb =
    /\b(?:we\s+(?:measured|observed|executed|ran|sampled|obtained|recorded|verified|benchmark(?:ed)?)|experimentally\s+(?:measured|observed|demonstrated|verified)|shot\s+histogram|measurement\s+counts|empirical\s+results?\s+show)\b/i.test(
      trimmed,
    )

  return hasPrecisionMetric || hasExperimentalClaimVerb
}

const HARDWARE_EXECUTION_CLAIM_RE =
  /\b(?:executed\s+on\s+(?:physical\s+)?(?:quantum\s+)?hardware|ran\s+on\s+(?:physical\s+)?(?:quantum\s+hardware|qpu|ibm_(?:fez|marrakesh|torino|kingston)|ionq_aria|quantinuum\s+h[12]-1\b)|measured\s+on\s+(?:physical\s+|real\s+)?(?:quantum\s+hardware|superconducting\s+(?:qpu|processor)|trapped[-\s]ion\s+(?:qpu|hardware)|ibm_(?:fez|marrakesh|torino))|hardware[-\s](?:verified|attested|executed)|physical\s+qpu\s+(?:execution|results?|measurements?)|real\s+quantum\s+hardware\s+(?:execution|measurements?|run))\b/i

const HARDWARE_CLAIM_NEGATION_RE =
  /\b(?:not\s+(?:executed|run|ran|measured|verified)\s+on\s+(?:physical\s+|real\s+)?(?:quantum\s+)?(?:hardware|qpu)|no\s+physical\s+(?:qpu|hardware)|simulation[-\s]only|classical\s+simulat(?:or|ion)\s+only|hardware\s*=\s*false|rather\s+than\s+(?:physical\s+)?hardware|without\s+(?:physical\s+)?(?:qpu|hardware))\b/i

const QUANTUM_ADVANTAGE_CLAIM_RE =
  /\b(?:quantum\s+(?:computational\s+)?advantage|quantum\s+supremacy|beyond\s+classical\s+(?:tractability|simulation)|outperforms?\s+all\s+classical|exponential\s+quantum\s+speedup\s+(?:demonstrated|achieved|verified|established)|prov(?:es?|ing)\s+quantum\s+advantage)\b/i

const QUANTUM_ADVANTAGE_NEGATION_RE =
  /\b(?:no\s+quantum\s+(?:computational\s+)?advantage|does\s+not\s+(?:establish|demonstrate|prove|claim)\s+quantum\s+(?:computational\s+)?advantage|not\s+(?:proof|evidence)\s+of\s+(?:near-term\s+|nisq\s+)?quantum\s+advantage|cannot\s+claim\s+quantum\s+advantage)\b/i

function clipExcerpt(s: string, max = 180): string {
  const compact = s.replace(/\s+/g, " ").trim()
  return compact.length <= max ? compact : `${compact.slice(0, max - 1)}\u2026`
}

function isRunDigestVerified(run: GroundableProjectRun): boolean {
  if (!HEX64_RE.test(run.receiptJcsSha256) || !HEX64_RE.test(run.rawArtifactSha256)) {
    return false
  }
  if (run.executionClass !== "PHYSICAL_QPU" && run.hardware !== false) {
    return false
  }
  if (run.evidenceClass !== "HARDWARE_VERIFIED" && run.hardware !== false) {
    return false
  }
  return true
}

function toEvidenceLink(
  sectionId: string,
  claimId: string | null,
  run: GroundableProjectRun,
): PaperDraftEvidenceLink {
  return {
    sectionId,
    claimId,
    runId: run.runId,
    receiptId: run.receiptId,
    receiptSha256: run.receiptJcsSha256,
    artifactSha256: run.rawArtifactSha256,
    circuitLcid: run.circuitLcid,
    circuitPcid: run.circuitPcid,
    backendName: run.backendName,
    executionClass: run.executionClass,
    evidenceClass: run.evidenceClass,
    hardware: run.hardware,
  }
}

/**
 * Deterministically audits a manuscript draft against a project's recorded runs/receipts
 * and the SYS-024 epistemic firewall, returning a JCS-hashed review manifest.
 */
export function auditPaperDraft(input: {
  projectId: string
  title: string
  gitRevision?: string | null
  sections: readonly PaperDraftSectionInput[]
  availableRuns: readonly GroundableProjectRun[]
}): PaperDraftReviewManifest {
  const runsById = new Map<string, GroundableProjectRun>()
  for (const run of input.availableRuns) {
    if (run.projectId === input.projectId) {
      runsById.set(run.runId, run)
    }
  }

  const evidenceLinks: PaperDraftEvidenceLink[] = []
  const evidenceGaps: PaperDraftEvidenceGap[] = []
  const firewallViolations: PaperDraftFirewallViolation[] = []
  const seenLinkKeys = new Set<string>()

  const checkTextFirewall = (
    sectionId: string,
    claimId: string | null,
    text: string,
    hasVerifiedPhysicalHardwareRun: boolean,
  ) => {
    const sentences = splitProseSentences(text)
    for (const sentence of sentences) {
      for (const pattern of REFUTED_SYS024_PATTERNS) {
        if (pattern.detect(sentence) && !isNegatedRefutationMention(sentence)) {
          firewallViolations.push({
            code: "SYS024_REFUTED_CONSTANT",
            claimKey: pattern.claimKey,
            sectionId,
            claimId,
            excerpt: clipExcerpt(sentence),
            message: `Blocked positive assertion of ${pattern.label}. Remove or move to an explicit historical falsification note.`,
          })
        }
      }

      if (!hasVerifiedPhysicalHardwareRun) {
        if (HARDWARE_EXECUTION_CLAIM_RE.test(sentence) && !HARDWARE_CLAIM_NEGATION_RE.test(sentence)) {
          firewallViolations.push({
            code: "SIMULATED_HARDWARE_OVERCLAIM",
            claimKey: "HARDWARE_CLAIM_WITHOUT_PHYSICAL_QPU_RECEIPT",
            sectionId,
            claimId,
            excerpt: clipExcerpt(sentence),
            message:
              "Section asserts physical QPU / hardware execution while linked runs are CLASSICAL_SIMULATOR / SIMULATED (hardware=false) or absent.",
          })
        }
        if (QUANTUM_ADVANTAGE_CLAIM_RE.test(sentence) && !QUANTUM_ADVANTAGE_NEGATION_RE.test(sentence)) {
          firewallViolations.push({
            code: "SIMULATED_QUANTUM_ADVANTAGE_OVERCLAIM",
            claimKey: "QUANTUM_ADVANTAGE_FROM_SIMULATOR",
            sectionId,
            claimId,
            excerpt: clipExcerpt(sentence),
            message:
              "Section asserts quantum computational advantage or supremacy from CLASSICAL_SIMULATOR / SIMULATED runs.",
          })
        }
      }
    }

    const unitErrors = auditPowerUnitClaims(text)
    for (const err of unitErrors) {
      firewallViolations.push({
        code: "SI_POWER_UNIT_MISMATCH",
        claimKey: `SI_UNIT_${err.claimedScale.toUpperCase()}`,
        sectionId,
        claimId,
        excerpt: `${err.token} described as ${err.claimedScale}`,
        message: `SI unit mismatch: ${err.token} is ${err.correctedLabel}, off by ${err.ratioOffBy}x.`,
      })
    }
  }

  // Also check manuscript title against SYS-024 refuted constants
  checkTextFirewall("title", null, input.title, false)

  for (const section of input.sections) {
    const sectionRunIds = [...new Set((section.linkedRunIds ?? []).map((id) => id.trim()).filter(Boolean))]
    const verifiedSectionRuns: GroundableProjectRun[] = []

    for (const runId of sectionRunIds) {
      const run = runsById.get(runId)
      if (!run) {
        evidenceGaps.push({
          code: "EVIDENCE_GAP",
          reason: "UNKNOWN_RUN_REFERENCE",
          sectionId: section.sectionId,
          claimId: null,
          referencedRunId: runId,
          excerpt: clipExcerpt(section.heading || section.sectionId),
          remediation: `Record project run ${runId} in project ${input.projectId} or update linkedRunIds.`,
        })
        continue
      }
      if (!isRunDigestVerified(run)) {
        evidenceGaps.push({
          code: "EVIDENCE_GAP",
          reason: "UNVERIFIED_RUN_DIGEST",
          sectionId: section.sectionId,
          claimId: null,
          referencedRunId: runId,
          excerpt: clipExcerpt(section.heading || section.sectionId),
          remediation: `Run ${runId} lacks a valid 64-hex RFC 8785 receipt digest or violates hardware provenance invariants.`,
        })
        continue
      }
      verifiedSectionRuns.push(run)
      const linkKey = `${section.sectionId}::section::${run.runId}`
      if (!seenLinkKeys.has(linkKey)) {
        seenLinkKeys.add(linkKey)
        evidenceLinks.push(toEvidenceLink(section.sectionId, null, run))
      }
    }

    // Evaluate structured claims inside the section
    const verifiedClaimRunsForSection: GroundableProjectRun[] = []
    for (const claim of section.claims ?? []) {
      const claimRunIds = [...new Set((claim.linkedRunIds ?? []).map((id) => id.trim()).filter(Boolean))]
      const verifiedClaimRuns: GroundableProjectRun[] = []

      if (claimRunIds.length === 0) {
        evidenceGaps.push({
          code: "EVIDENCE_GAP",
          reason: "MISSING_RUN_FOR_CLAIM",
          sectionId: section.sectionId,
          claimId: claim.claimId,
          referencedRunId: null,
          excerpt: clipExcerpt(claim.statement),
          remediation: `Attach at least one verified project run/receipt to claim "${claim.claimId}".`,
        })
      } else {
        for (const runId of claimRunIds) {
          const run = runsById.get(runId)
          if (!run) {
            evidenceGaps.push({
              code: "EVIDENCE_GAP",
              reason: "UNKNOWN_RUN_REFERENCE",
              sectionId: section.sectionId,
              claimId: claim.claimId,
              referencedRunId: runId,
              excerpt: clipExcerpt(claim.statement),
              remediation: `Referenced run ${runId} for claim "${claim.claimId}" does not exist in project ${input.projectId}.`,
            })
            continue
          }
          if (!isRunDigestVerified(run)) {
            evidenceGaps.push({
              code: "EVIDENCE_GAP",
              reason: "UNVERIFIED_RUN_DIGEST",
              sectionId: section.sectionId,
              claimId: claim.claimId,
              referencedRunId: runId,
              excerpt: clipExcerpt(claim.statement),
              remediation: `Run ${runId} for claim "${claim.claimId}" failed receipt/artifact SHA-256 verification.`,
            })
            continue
          }
          verifiedClaimRuns.push(run)
          verifiedClaimRunsForSection.push(run)
          const linkKey = `${section.sectionId}::${claim.claimId}::${run.runId}`
          if (!seenLinkKeys.has(linkKey)) {
            seenLinkKeys.add(linkKey)
            evidenceLinks.push(toEvidenceLink(section.sectionId, claim.claimId, run))
          }
        }
      }

      const claimHasPhysicalQpu = verifiedClaimRuns.some(
        (r) => r.executionClass === "PHYSICAL_QPU" && r.evidenceClass === "HARDWARE_VERIFIED" && r.hardware === true,
      )
      checkTextFirewall(section.sectionId, claim.claimId, claim.statement, claimHasPhysicalQpu)
    }

    const allVerifiedRunsInSection = [...verifiedSectionRuns, ...verifiedClaimRunsForSection]
    const sectionHasPhysicalQpu = allVerifiedRunsInSection.some(
      (r) => r.executionClass === "PHYSICAL_QPU" && r.evidenceClass === "HARDWARE_VERIFIED" && r.hardware === true,
    )

    // Firewall check on section heading + markdown prose
    checkTextFirewall(
      section.sectionId,
      null,
      `${section.heading}\n${section.markdown}`,
      sectionHasPhysicalQpu,
    )

    // Every quantitative or experimental assertion in prose requires at least one verified run/receipt link
    if (allVerifiedRunsInSection.length === 0) {
      const sentences = splitProseSentences(section.markdown)
      for (const sentence of sentences) {
        if (isQuantitativeOrExperimentalAssertion(sentence)) {
          evidenceGaps.push({
            code: "EVIDENCE_GAP",
            reason: "UNLINKED_QUANTITATIVE_ASSERTION",
            sectionId: section.sectionId,
            claimId: null,
            referencedRunId: null,
            excerpt: clipExcerpt(sentence),
            remediation:
              "Link this section to a recorded project run with a verified RFC 8785 EvidenceReceipt v2, or mark the statement as an untested hypothesis.",
          })
        }
      }
    }
  }

  const firewallClean = firewallViolations.length === 0
  const hasGaps = evidenceGaps.length > 0
  const grounded = firewallClean && !hasGaps && evidenceLinks.length > 0

  let status: PaperDraftStatus
  if (!firewallClean) {
    status = "REJECTED_FIREWALL"
  } else if (hasGaps) {
    status = "GAPS_FLAGGED"
  } else if (evidenceLinks.length > 0) {
    status = "GROUNDED_READY"
  } else {
    status = "DRAFT"
  }

  const preimage = {
    schemaVersion: "osiris.paper-review-manifest.v1" as const,
    projectId: input.projectId,
    title: input.title,
    gitRevision: input.gitRevision ?? null,
    status,
    grounded,
    firewallClean,
    sectionCount: input.sections.length,
    evidenceLinks,
    evidenceGaps,
    firewallViolations,
  }

  return {
    ...preimage,
    manifestJcsSha256: jcsSha256Hex(preimage),
  }
}
