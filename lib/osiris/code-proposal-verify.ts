/**
 * Deterministic gate for circuit code that a language model proposes inside a fenced Markdown block.
 *
 * Models propose; this module decides: the proposal is compiled by the Tier 1 engine (`compileSource`),
 * then compared with the active editor buffer by the existing equivalence checker
 * (`checkEquivalence`: exact unitary up to 8 qubits, statevector from |0…0⟩ up to 12) and, when that
 * cannot decide because of mid-circuit measurement / reset / feed-forward, by the Choi-matrix channel
 * check (`checkCptpChannelEquivalence`, up to 6 qubits). Nothing here calls a model or the network.
 *
 * Erasable TypeScript, relative `.ts` imports only, so `node --test` and the simulation Web Worker can
 * load it directly.
 */
import { compileSource, sha256Hex, type CompileResult } from "../quantum/engine.ts"
import { opsFromGates } from "../quantum/circuit-ops.ts"
import {
  MAX_CPTP_QUBITS,
  checkCptpChannelEquivalence,
  checkEquivalence,
} from "../quantum/equivalence.ts"

/** Fence info strings whose contents are treated as circuit proposals. */
const VERIFIABLE_FENCE_LANGUAGES = new Set([
  "dna",
  "dnalang",
  "dna-lang",
  "dna::}{::lang",
  "qasm",
  "qasm2",
  "qasm3",
  "openqasm",
  "openqasm2",
  "openqasm3",
])

/** Proposal sources above this size are not compiled in the browser. */
export const MAX_PROPOSAL_SOURCE_BYTES = 65_536

export function isVerifiableFenceLanguage(language: string | null | undefined): boolean {
  if (!language) return false
  const primaryToken = language
    .trim()
    .toLowerCase()
    .split(/\s+/)[0]
    ?.replace(/^\./, "")
    .replace(/\.0$/, "")
  if (!primaryToken) return false
  return VERIFIABLE_FENCE_LANGUAGES.has(primaryToken)
}

export type CodeProposalVerdictKind =
  /** The proposal itself does not compile. Apply must stay disabled. */
  | "PARSE_ERROR"
  /** The proposal compiles but the active buffer does not, so no equivalence was checked. */
  | "BASE_PARSE_ERROR"
  /** Byte-identical to the active buffer. */
  | "IDENTICAL"
  | "UNITARY_EQUIVALENT"
  | "STATE_SPECIFIC_AGREEMENT"
  | "CPTP_CHANNEL_EQUIVALENT"
  | "NON_EQUIVALENT"
  /** Compiles, but the checkers could not decide (too many qubits or unsupported construct). */
  | "UNVERIFIED"

export interface CodeProposalMetrics {
  numQubits: number
  depth: number
  twoQubitGates: number
  threeQubitGates: number
  /** Effective 2Q gate count when each 3Q Toffoli (ccx) decomposes into 6 CX gates. */
  decomposedNative2Q: number
  totalOps: number
}

export interface CodeProposalVerification {
  kind: CodeProposalVerdictKind
  parseOk: boolean
  language: "dna-lang" | "openqasm"
  proposalSha256: string
  baseSha256: string
  method: string
  maxDeviation: number | null
  reason: string
  diagnostics: Array<{ line: number; message: string }>
  before: CodeProposalMetrics | null
  after: CodeProposalMetrics | null
  depthDelta: number | null
  twoQubitDelta: number | null
  decomposedNative2QDelta: number | null
}

function metricsOf(c: CompileResult): CodeProposalMetrics {
  return {
    numQubits: c.numQubits,
    depth: c.metrics.depth,
    twoQubitGates: c.metrics.twoQubitGates,
    threeQubitGates: c.metrics.threeQubitGates,
    decomposedNative2Q: c.metrics.twoQubitGates + c.metrics.threeQubitGates * 6,
    totalOps: c.metrics.totalOps,
  }
}

/** True when the verdict lets the operator apply without an explicit confirmation. */
export function proposalApplyIsSafe(kind: CodeProposalVerdictKind): boolean {
  return kind === "IDENTICAL" || kind === "UNITARY_EQUIVALENT" || kind === "CPTP_CHANNEL_EQUIVALENT"
}

export function verifyCodeProposal(baseSource: string, proposalSource: string): CodeProposalVerification {
  const proposalSha256 = sha256Hex(proposalSource)
  const baseSha256 = sha256Hex(baseSource)

  if (proposalSource.length > MAX_PROPOSAL_SOURCE_BYTES) {
    return {
      kind: "PARSE_ERROR",
      parseOk: false,
      language: "openqasm",
      proposalSha256,
      baseSha256,
      method: "none",
      maxDeviation: null,
      reason: `Proposal exceeds the ${MAX_PROPOSAL_SOURCE_BYTES}-byte browser compile limit.`,
      diagnostics: [],
      before: null,
      after: null,
      depthDelta: null,
      twoQubitDelta: null,
      decomposedNative2QDelta: null,
    }
  }

  const proposal = compileSource(proposalSource)
  if (!proposal.ok) {
    return {
      kind: "PARSE_ERROR",
      parseOk: false,
      language: proposal.language,
      proposalSha256,
      baseSha256,
      method: "compileSource",
      maxDeviation: null,
      reason: proposal.diagnostics[0]?.message ?? "Proposal failed to compile.",
      diagnostics: proposal.diagnostics.slice(0, 3).map((d) => ({ line: d.line, message: d.message })),
      before: null,
      after: metricsOf(proposal),
      depthDelta: null,
      twoQubitDelta: null,
      decomposedNative2QDelta: null,
    }
  }

  const base = compileSource(baseSource)
  const after = metricsOf(proposal)
  if (!base.ok) {
    return {
      kind: "BASE_PARSE_ERROR",
      parseOk: true,
      language: proposal.language,
      proposalSha256,
      baseSha256,
      method: "none",
      maxDeviation: null,
      reason: "The active editor buffer does not compile, so equivalence against it was not checked.",
      diagnostics: [],
      before: null,
      after,
      depthDelta: null,
      twoQubitDelta: null,
      decomposedNative2QDelta: null,
    }
  }

  const before = metricsOf(base)
  const depthDelta = after.depth - before.depth
  const twoQubitDelta = after.twoQubitGates - before.twoQubitGates
  const decomposedNative2QDelta = after.decomposedNative2Q - before.decomposedNative2Q

  if (proposalSha256 === baseSha256) {
    return {
      kind: "IDENTICAL",
      parseOk: true,
      language: proposal.language,
      proposalSha256,
      baseSha256,
      method: "sha256",
      maxDeviation: 0,
      reason: "Proposal is byte-identical to the active buffer.",
      diagnostics: [],
      before,
      after,
      depthDelta: 0,
      twoQubitDelta: 0,
      decomposedNative2QDelta: 0,
    }
  }

  const n = Math.max(base.numQubits, proposal.numQubits)
  const baseOps = opsFromGates(base.gates)
  const proposalOps = opsFromGates(proposal.gates)
  const verdict = checkEquivalence(baseOps, proposalOps, n)

  if (verdict.status === "UNVERIFIED" && n <= MAX_CPTP_QUBITS) {
    const cptp = checkCptpChannelEquivalence(baseOps, proposalOps, n)
    if (cptp.status !== "UNVERIFIED") {
      return {
        kind: cptp.status === "EQUIVALENT" ? "CPTP_CHANNEL_EQUIVALENT" : "NON_EQUIVALENT",
        parseOk: true,
        language: proposal.language,
        proposalSha256,
        baseSha256,
        method: "choi_cptp_channel",
        maxDeviation: cptp.max_delta_choi,
        reason: cptp.reason,
        diagnostics: [],
        before,
        after,
        depthDelta,
        twoQubitDelta,
        decomposedNative2QDelta,
      }
    }
  }

  const kind: CodeProposalVerdictKind =
    verdict.status === "NOT_EQUIVALENT"
      ? "NON_EQUIVALENT"
      : verdict.status === "UNVERIFIED"
        ? "UNVERIFIED"
        : verdict.classification === "UNITARY_EQUIVALENT"
          ? "UNITARY_EQUIVALENT"
          : "STATE_SPECIFIC_AGREEMENT"

  return {
    kind,
    parseOk: true,
    language: proposal.language,
    proposalSha256,
    baseSha256,
    method: verdict.method,
    maxDeviation: verdict.maxDeviation,
    reason: verdict.reason,
    diagnostics: [],
    before,
    after,
    depthDelta,
    twoQubitDelta,
    decomposedNative2QDelta,
  }
}
