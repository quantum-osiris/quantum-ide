/**
 * OSIRIS Grounding Corpus & Native Bearer Header Helper (`osiris.grounding-corpus.v1`).
 *
 * Pure erasable TypeScript with zero Node-only or browser-only dependencies so both
 * Next.js route handlers and `node:test` suites verify exact RFC 8785 JCS parity with
 * `org.osiris.android` (`OsirisBrokerService`) and `osiris-cli` (`mobile_cli_worker.py`).
 */

import { jcsSha256Hex } from "./jcs.ts"

export const GROUNDING_CORPUS_SCHEMA = "osiris.grounding-corpus.v1"

export const CANONICAL_EXECUTION_CLASSES = [
  "EDGE_MOBILE",
  "CLASSICAL_SIMULATOR",
  "HARDWARE_EMULATOR",
  "PHYSICAL_QPU",
] as const

export interface GroundingCorpusPayload {
  schema: typeof GROUNDING_CORPUS_SCHEMA
  version: string
  canonical_identifier: string
  sources: string[]
  execution_classes: readonly string[]
  simulator_limits: {
    max_source_chars: number
    max_shots: number
    receipt_schema: string
    hardware_flag_on_simulators: false
  }
  verified_public_capabilities: string[]
  refuted_sys024_constants: Array<{
    id: string
    pattern_summary: string
    reason: string
  }>
  disallowed_unbacked_phrases: string[]
}

export interface GroundingCorpusSnapshot extends GroundingCorpusPayload {
  corpus_sha256: string
}

export interface GroundingAuditOutcome {
  cleanText: string
  droppedClaims: string[]
  violations: string[]
  corpusSha256: string
}

const BASE_CORPUS_PAYLOAD: GroundingCorpusPayload = {
  schema: GROUNDING_CORPUS_SCHEMA,
  version: "2026-12-07",
  canonical_identifier: "dna::}{::lang",
  sources: [
    "https://www.quantumagentlab.com",
    "https://quantumosiris.com",
    "SYS-024 Claims Register",
  ],
  execution_classes: CANONICAL_EXECUTION_CLASSES,
  simulator_limits: {
    max_source_chars: 50000,
    max_shots: 16384,
    receipt_schema: "osiris.evidence-receipt.v2",
    hardware_flag_on_simulators: false,
  },
  verified_public_capabilities: [
    "Interactive statevector and noisy density-matrix simulation with RFC 8785 JCS SHA-256 receipts (CLASSICAL_SIMULATOR, hardware=false).",
    "Multi-backend decision matrix labeling cells MEASURED, MODELED, ESTIMATED, UNAVAILABLE, or N/A with explicit assumptions.",
    "Public verification proof pages (/verify/[dispositionId]) strictly for owner-published receipts.",
    "On-device Fold 8 Edge Bridge (127.0.0.1:8080) with Ed25519 request signatures, replay protection, and hash-chained JSONL ledger (EDGE_MOBILE).",
    "DNA-Lang (dna::}{::lang) and OpenQASM 3 fail-closed circuit compilation and governed Tier 2 unitary-equivalence patch preview.",
  ],
  refuted_sys024_constants: [
    {
      id: "SYS-024-THETA-LOCK",
      pattern_summary: "theta_lock = 51.843 deg",
      reason: "Refuted historical phase-lock constant (SYS-024)",
    },
    {
      id: "SYS-024-F-MAX",
      pattern_summary: "F_max = 0.97871",
      reason: "Refuted historical fidelity ceiling (SYS-024)",
    },
    {
      id: "SYS-024-PHI",
      pattern_summary: "Phi = 0.7734",
      reason: "Refuted historical CCCE metric (SYS-024)",
    },
    {
      id: "SYS-024-TAU0",
      pattern_summary: "tau_0 = 46 us",
      reason: "Refuted historical coherence constant (SYS-024)",
    },
    {
      id: "SYS-024-CHI-PC",
      pattern_summary: "chi_pc",
      reason: "Refuted phase-conjugate coupling symbol (SYS-024)",
    },
    {
      id: "SYS-024-LAMBDA-PHI",
      pattern_summary: "lambda_phi = 2.176435e-8",
      reason: "Unverified physical constant claim (SYS-024)",
    },
  ],
  disallowed_unbacked_phrases: [
    "quantum advantage",
    "quantum supremacy",
    "exponential quantum speedup verified",
    "hardware_attested on simulator",
  ],
}

export function buildGroundingCorpusSnapshot(): GroundingCorpusSnapshot {
  const plainPayload = JSON.parse(JSON.stringify(BASE_CORPUS_PAYLOAD)) as GroundingCorpusPayload
  const corpusSha = jcsSha256Hex(plainPayload)
  return {
    ...plainPayload,
    corpus_sha256: corpusSha,
  }
}

const UNGROUNDED_SENTENCE_RULES: Array<{ regex: RegExp; reason: string }> = [
  { regex: /\btheta[_\s-]*lock\s*[:=]\s*51\.843\b/i, reason: "Refuted constant theta_lock=51.843 (SYS-024)" },
  { regex: /\b51\.843\s*(?:deg|°)\b/i, reason: "Refuted phase-lock angle 51.843 deg (SYS-024)" },
  { regex: /\bf[_\s-]*max\s*[:=]\s*0\.97871\b/i, reason: "Refuted fidelity ceiling F_max=0.97871 (SYS-024)" },
  { regex: /(?:\bphi\b|Φ)\s*[:=]\s*0\.7734\b/i, reason: "Refuted CCCE metric Phi=0.7734 (SYS-024)" },
  { regex: /(?:\btau[_\s-]*0\b|τ₀)\s*(?:[:=≈~])\s*46\s*(?:us|μs|microseconds)\b/i, reason: "Refuted coherence constant tau_0=46us (SYS-024)" },
  { regex: /\bchi[_\s-]*pc\b/i, reason: "Refuted phase-conjugate coupling chi_pc (SYS-024)" },
  { regex: /\blambda[_\s-]*phi(?:[_\s-]*kg)?\s*[:=]\s*2\.176435e-8\b/i, reason: "Unverified constant lambda_phi=2.176435e-8 (SYS-024)" },
  { regex: /\bquantum\s+(?:advantage|supremacy)\b/i, reason: "Unsupported quantum advantage/supremacy claim outside grounding corpus" },
  { regex: /\bhardware[_\s-]*attested\b.*\b(?:simulator|statevector|offline)\b/i, reason: "Simulator output cannot claim HARDWARE_ATTESTED (SYS-024)" },
]

/**
 * Splits a draft into sentences/lines, drops any sentence asserting a refuted SYS-024
 * constant or unbacked advantage claim, and returns both the cleaned text and the exact
 * list of dropped claims for human review (NEXUS Grounded Enhance).
 */
export function auditDraftAgainstGroundingCorpus(draft: string): GroundingAuditOutcome {
  const snapshot = buildGroundingCorpusSnapshot()
  const segments = draft
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

  const kept: string[] = []
  const droppedClaims: string[] = []
  const violations = new Set<string>()

  for (const seg of segments) {
    const matchedReasons: string[] = []
    for (const rule of UNGROUNDED_SENTENCE_RULES) {
      if (rule.regex.test(seg)) {
        matchedReasons.push(rule.reason)
        violations.add(rule.reason)
      }
    }
    if (matchedReasons.length > 0) {
      droppedClaims.push(`${seg} [${matchedReasons.join("; ")}]`)
    } else {
      kept.push(seg)
    }
  }

  return {
    cleanText: kept.join(" "),
    droppedClaims,
    violations: [...violations],
    corpusSha256: snapshot.corpus_sha256,
  }
}

/**
 * Extracts a syntactic JWT Bearer token from an HTTP Authorization header for
 * native mobile clients (`org.osiris.android` broker) under publishable-key RLS.
 * Never logs or echoes token values.
 */
export function extractBearerToken(authHeader: string | null | undefined): string | null {
  if (!authHeader) return null
  const trimmed = authHeader.trim()
  if (!/^Bearer\s+/i.test(trimmed)) return null
  const token = trimmed.replace(/^Bearer\s+/i, "").trim()
  // Standard 3-part base64url JWT check (header.payload.signature)
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
    return null
  }
  return token
}
