/**
 * Governed OSIRIS Copilot Deterministic Tool Loop & Patch Integrity Engine.
 *
 * Implements the 8 local-first deterministic quantum analysis tools:
 * - `parse_ast`
 * - `lower_qasm`
 * - `compute_metrics`
 * - `optimize_circuit`
 * - `verify_equivalence`
 * - `simulate_circuit`
 * - `verify_receipt`
 * - `inspect_execution_policy`
 *
 * Guarantees:
 * 1. Every metric (depth, 2Q count, total ops, equivalence deviation, shot counts) is computed by the
 *    deterministic engine — never guessed or fabricated by prose.
 * 2. Every proposed editor patch is cryptographically bound to `baseSourceSha256`.
 * 3. `validatePatchApplication` rejects stale patches if the editor buffer changed after the proposal
 *    was computed (`STALE_BUFFER_SHA256_MISMATCH`).
 * 4. Any patch whose equivalence classification is not `UNITARY_EQUIVALENT` (e.g., `STATE-SPECIFIC AGREEMENT`
 *    for 9..12 qubits or `UNVERIFIED-EQUIVALENCE` for >12 qubits / mid-circuit ops) requires explicit user
 *    confirmation (`CONFIRMATION_REQUIRED_FOR_NON_UNITARY_EQUIVALENCE`).
 *
 * Pure erasable TypeScript with zero Node-only or browser-only imports.
 */

import {
  type CircuitMetrics,
  type CompileResult,
  type GateOp,
  type SimulationResult,
  MAX_QUBITS,
  compileSource,
  sha256Hex,
  simulateSource,
} from "../quantum/engine.ts"
import { emitOpenQasm3, opsFromGates } from "../quantum/circuit-ops.ts"
import {
  type EquivalenceClassification,
  type EquivalenceVerdict,
  checkCptpChannelEquivalence,
  checkEquivalence,
} from "../quantum/equivalence.ts"
import {
  CANONICAL_QEC_NOISE_REGIMES,
  evaluateLaflamme513BreakEven,
  evaluateRepetitionBreakEven,
} from "../quantum/qec-breakeven.ts"
import { buildLineMap } from "../quantum/line-map.ts"
import {
  type MeasuredMetrics,
  type PassName,
  computeExactHardwareFitness,
  searchPassOrderings,
} from "../quantum/optimizer.ts"
import {
  ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE,
  ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE,
  LAFLAMME_513_DNA_SOURCE,
  LAFLAMME_513_QASM_SOURCE,
  runLaflamme513ValidationSuite,
} from "../quantum/laflamme-513.ts"
import { ADAPTIVE_QEC_SOURCE } from "../quantum/adaptive-qec.ts"
import {
  type EvidenceReceiptBundleV2,
  type ReceiptVerificationReport,
  buildEvidenceReceiptV2,
  verifyEvidenceReceiptBundle,
} from "../quantum/evidence-receipt.ts"
import {
  type CapsuleHandoffReason,
  type CapsuleScope,
  determineHandoffReason,
  shouldTriggerCliHandoff,
} from "./capsule.ts"
import { isBitFlipQecPrompt, synthesizeBitFlipQecProposal } from "./copilot-circuit.ts"
import { searchLocalLedgerPriorArt } from "./research-radar.ts"
import { COPILOT_COMPARISON, workbenchNoise } from "./workbench-context.ts"

export type CopilotToolName =
  | "parse_ast"
  | "lower_qasm"
  | "compute_metrics"
  | "optimize_circuit"
  | "verify_equivalence"
  | "verify_cptp_channel"
  | "simulate_circuit"
  | "verify_receipt"
  | "inspect_execution_policy"
  | "synthesize_bitflip_qec"
  | "synthesize_laflamme_513"
  | "lower_dynamic_feedforward"
  | "sweep_qec_breakeven"
  | "benchmark_topology"
  | "search_local_ledger"
  | "repair_ast"

export interface CopilotToolCallRecord<T = unknown> {
  tool: CopilotToolName
  inputSummary: string
  output: T
}

export interface GovernedCopilotPatch {
  status: "AWAITING_USER_APPROVAL"
  governanceTier: 2
  filePath: string
  summary: string
  baseSourceSha256: string
  updatedContent: string
  updatedSourceSha256: string
  passesApplied: PassName[]
  beforeMetrics: {
    depth: number
    totalOps: number
    twoQubitGates: number
  }
  afterMetrics: {
    depth: number
    totalOps: number
    twoQubitGates: number
  }
  depthDelta: number
  twoQubitDelta: number
  totalOpsDelta: number
  equivalence: EquivalenceVerdict
  requiresNonUnitaryConfirmation: boolean
}

export interface PatchApplicationCheck {
  allowed: boolean
  errorCode:
    | null
    | "STALE_BUFFER_SHA256_MISMATCH"
    | "PATCH_NOT_EQUIVALENT"
    | "CONFIRMATION_REQUIRED_FOR_NON_UNITARY_EQUIVALENCE"
  reason: string
}

// ── 1. `parse_ast` ────────────────────────────────────────────────────────────

export function toolParseAst(source: string): {
  ok: boolean
  language: "dna-lang" | "openqasm"
  programName: string
  numQubits: number
  sourceSha256: string
  gateCount: number
  lineMappingCount: number
  diagnostics: CompileResult["diagnostics"]
} {
  const compiled = compileSource(source)
  const lineMap = compiled.ok ? buildLineMap(compiled) : null
  return {
    ok: compiled.ok,
    language: compiled.language,
    programName: compiled.programName,
    numQubits: compiled.numQubits,
    sourceSha256: compiled.sourceSha256,
    gateCount: compiled.gates.length,
    lineMappingCount: lineMap ? lineMap.mappings.length : 0,
    diagnostics: compiled.diagnostics,
  }
}

// ── 2. `lower_qasm` ───────────────────────────────────────────────────────────

export function toolLowerQasm(source: string): {
  ok: boolean
  sourceSha256: string
  qasmSha256: string
  openqasm3: string
  diagnostics: CompileResult["diagnostics"]
} {
  const compiled = compileSource(source)
  return {
    ok: compiled.ok,
    sourceSha256: compiled.sourceSha256,
    qasmSha256: compiled.qasmSha256,
    openqasm3: compiled.openqasm3,
    diagnostics: compiled.diagnostics,
  }
}

// ── 3. `compute_metrics` ──────────────────────────────────────────────────────

export function toolComputeMetrics(source: string): {
  ok: boolean
  sourceSha256: string
  qasmSha256: string
  metrics: CircuitMetrics
} {
  const compiled = compileSource(source)
  return {
    ok: compiled.ok,
    sourceSha256: compiled.sourceSha256,
    qasmSha256: compiled.qasmSha256,
    metrics: compiled.metrics,
  }
}

// ── 4. `optimize_circuit` ─────────────────────────────────────────────────────

export function toolOptimizeCircuit(
  source: string,
  options: { filePath?: string; seed?: number } = {},
): {
  ok: boolean
  baseSourceSha256: string
  optimizedQasm: string
  optimizedQasmSha256: string
  passesApplied: PassName[]
  beforeMetrics: MeasuredMetrics
  afterMetrics: MeasuredMetrics
  depthDelta: number
  twoQubitDelta: number
  totalOpsDelta: number
  equivalence: EquivalenceVerdict
  patch: GovernedCopilotPatch | null
  error?: string
} {
  const baseSha = sha256Hex(source)
  const search = searchPassOrderings(source, { seed: options.seed ?? 20261130 })
  const emptyMetrics: MeasuredMetrics = {
    depth: 0,
    totalOps: 0,
    oneQubitGates: 0,
    twoQubitGates: 0,
    threeQubitGates: 0,
    measurements: 0,
  }
  const unverifiedEq: EquivalenceVerdict = {
    status: "UNVERIFIED",
    classification: "UNVERIFIED-EQUIVALENCE",
    method: "none",
    maxDeviation: null,
    reason: search.skippedReason ?? search.error ?? "Optimization search failed.",
  }

  if (!search.ok || !search.baseline || !search.best || !search.equivalence) {
    return {
      ok: false,
      baseSourceSha256: baseSha,
      optimizedQasm: "",
      optimizedQasmSha256: "",
      passesApplied: [],
      beforeMetrics: search.baseline?.metrics ?? emptyMetrics,
      afterMetrics: search.best?.metrics ?? emptyMetrics,
      depthDelta: 0,
      twoQubitDelta: 0,
      totalOpsDelta: 0,
      equivalence: search.equivalence ?? unverifiedEq,
      patch: null,
      error: unverifiedEq.reason,
    }
  }

  const optimizedQasm = emitOpenQasm3(search.numQubits, search.best.ops)
  const optimizedSha = sha256Hex(optimizedQasm)
  const beforeM = search.baseline.metrics
  const afterM = search.best.metrics
  const depthDelta = afterM.depth - beforeM.depth
  const twoQubitDelta = afterM.twoQubitGates - beforeM.twoQubitGates
  const totalOpsDelta = afterM.totalOps - beforeM.totalOps
  const passes = [...search.best.passes]
  const eq = search.cptpEquivalence
    ? ({
        status: search.cptpEquivalence.status,
        classification: search.cptpEquivalence.classification,
        method: "choi_cptp_channel",
        maxDeviation: search.cptpEquivalence.max_delta_choi,
        reason: search.cptpEquivalence.reason,
      } satisfies EquivalenceVerdict)
    : search.localWindowVerification?.all_windows_verified && search.equivalence.status === "UNVERIFIED"
      ? ({
          status: "EQUIVALENT",
          classification: "LOCAL_WINDOW_EQUIVALENT",
          method: "compositional_local_window",
          maxDeviation: search.localWindowVerification.cumulative_delta_u_upper_bound,
          reason: `All ${search.localWindowVerification.rewrite_count} local windows verified (Σ|ΔU_i| <= ${search.localWindowVerification.cumulative_delta_u_upper_bound.toExponential(2)}, merkle=${search.localWindowVerification.certificates_merkle_root.slice(0, 12)}…)`,
        } satisfies EquivalenceVerdict)
      : search.equivalence
  const requiresConfirm = eq.classification !== "UNITARY_EQUIVALENT"

  const passLabel = passes.length > 0 ? passes.join(" → ") : "identity (no improvement found)"
  const summary = `Measured optimization via [${passLabel}]: depth ${beforeM.depth} → ${afterM.depth} (${depthDelta <= 0 ? depthDelta : `+${depthDelta}`}), 2Q gates ${beforeM.twoQubitGates} → ${afterM.twoQubitGates}, total ops ${beforeM.totalOps} → ${afterM.totalOps} [${eq.classification}].`

  const patch: GovernedCopilotPatch = {
    status: "AWAITING_USER_APPROVAL",
    governanceTier: 2,
    filePath: options.filePath ?? "circuit.qasm",
    summary,
    baseSourceSha256: baseSha,
    updatedContent: optimizedQasm,
    updatedSourceSha256: optimizedSha,
    passesApplied: passes,
    beforeMetrics: {
      depth: beforeM.depth,
      totalOps: beforeM.totalOps,
      twoQubitGates: beforeM.twoQubitGates,
    },
    afterMetrics: {
      depth: afterM.depth,
      totalOps: afterM.totalOps,
      twoQubitGates: afterM.twoQubitGates,
    },
    depthDelta,
    twoQubitDelta,
    totalOpsDelta,
    equivalence: eq,
    requiresNonUnitaryConfirmation: requiresConfirm,
  }

  return {
    ok: true,
    baseSourceSha256: baseSha,
    optimizedQasm,
    optimizedQasmSha256: optimizedSha,
    passesApplied: passes,
    beforeMetrics: beforeM,
    afterMetrics: afterM,
    depthDelta,
    twoQubitDelta,
    totalOpsDelta,
    equivalence: eq,
    patch,
  }
}

// ── 5. `verify_equivalence` ───────────────────────────────────────────────────

export function toolVerifyEquivalence(sourceA: string, sourceB: string): {
  ok: boolean
  numQubits: number
  verdict: EquivalenceVerdict
} {
  const cA = compileSource(sourceA)
  const cB = compileSource(sourceB)
  if (!cA.ok || !cB.ok) {
    return {
      ok: false,
      numQubits: Math.max(cA.numQubits, cB.numQubits),
      verdict: {
        status: "UNVERIFIED",
        classification: "UNVERIFIED-EQUIVALENCE",
        method: "none",
        maxDeviation: null,
        reason: "One or both circuits failed to compile.",
      },
    }
  }
  const n = Math.max(cA.numQubits, cB.numQubits)
  const verdict = checkEquivalence(opsFromGates(cA.gates), opsFromGates(cB.gates), n)
  return {
    ok: verdict.status === "EQUIVALENT",
    numQubits: n,
    verdict,
  }
}

// ── 6. `simulate_circuit` ─────────────────────────────────────────────────────

export function toolSimulateCircuit(
  source: string,
  options: { shots?: number; seed?: number; createdAt?: string } = {},
): {
  ok: boolean
  status: "COMPLETED" | "REJECTED"
  evidenceClass: "SIMULATED"
  hardware: false
  counts: Record<string, number>
  shannonEntropyBits: number
  receiptBundle: EvidenceReceiptBundleV2 | null
} {
  const sim = simulateSource(source, {
    shots: options.shots ?? 1024,
    seed: options.seed ?? 42,
    timestamp: options.createdAt,
  })
  const receiptBundle = sim.ok
    ? buildEvidenceReceiptV2(sim, {
        source,
        createdAt: options.createdAt,
        executionMode: "ui-thread-ts",
      })
    : null
  return {
    ok: sim.ok,
    status: sim.status,
    evidenceClass: "SIMULATED",
    hardware: false,
    counts: sim.counts,
    shannonEntropyBits: sim.shannonEntropyBits,
    receiptBundle,
  }
}

// ── 7. `verify_receipt` ───────────────────────────────────────────────────────

export function toolVerifyReceipt(bundleOrJson: string | unknown): ReceiptVerificationReport {
  return verifyEvidenceReceiptBundle(bundleOrJson)
}

// ── 8. `inspect_execution_policy` ─────────────────────────────────────────────

export function toolInspectExecutionPolicy(
  source: string,
  options: { hardware?: boolean; deepQec?: boolean } = {},
): {
  numQubits: number
  browserEligible: boolean
  requiresCliCapsuleHandoff: boolean
  handoffReason: CapsuleHandoffReason | null
  recommendedScope: CapsuleScope
  maxBrowserQubits: number
} {
  const compiled = compileSource(source)
  const numQubits = Math.max(1, compiled.numQubits)
  const hardware = Boolean(options.hardware)
  const deepQec = Boolean(options.deepQec)
  const needsCli = shouldTriggerCliHandoff({ numQubits, hardware, deepQec })
  return {
    numQubits,
    browserEligible: compiled.ok && !needsCli,
    requiresCliCapsuleHandoff: needsCli,
    handoffReason: needsCli ? determineHandoffReason({ numQubits, hardware, deepQec }) : null,
    recommendedScope: hardware
      ? "privileged:hardware-submit"
      : deepQec
        ? "local:qec-decode"
        : "local:sim-only",
    maxBrowserQubits: MAX_QUBITS,
  }
}

// ── Governed Patch Stale-Buffer & Equivalence Gate ────────────────────────────

export function validatePatchApplication(
  patch: GovernedCopilotPatch,
  currentEditorSource: string,
  userConfirmedNonUnitary = false,
): PatchApplicationCheck {
  const currentSha = sha256Hex(currentEditorSource)
  if (currentSha !== patch.baseSourceSha256) {
    return {
      allowed: false,
      errorCode: "STALE_BUFFER_SHA256_MISMATCH",
      reason: `Editor buffer changed since patch was computed (expected base SHA-256 ${patch.baseSourceSha256.slice(0, 12)}…, current buffer is ${currentSha.slice(0, 12)}…). Re-run optimization on the current buffer.`,
    }
  }
  if (patch.equivalence.status === "NOT_EQUIVALENT") {
    return {
      allowed: false,
      errorCode: "PATCH_NOT_EQUIVALENT",
      reason: `Refusing to apply non-equivalent circuit patch: ${patch.equivalence.reason}`,
    }
  }
  if (patch.requiresNonUnitaryConfirmation && !userConfirmedNonUnitary) {
    return {
      allowed: false,
      errorCode: "CONFIRMATION_REQUIRED_FOR_NON_UNITARY_EQUIVALENCE",
      reason: `Patch equivalence is "${patch.equivalence.classification}" (${patch.equivalence.method}). Explicit operator confirmation is required before replacing the editor buffer.`,
    }
  }
  return {
    allowed: true,
    errorCode: null,
    reason: `Verified against base SHA-256 ${currentSha.slice(0, 12)}… (${patch.equivalence.classification}).`,
  }
}

// ── Local Deterministic Tool-Calling Turn Runner ──────────────────────────────

export interface LocalCopilotTurnResult {
  prompt: string
  replyText: string
  toolCalls: CopilotToolCallRecord[]
  patch: GovernedCopilotPatch | null
  equivalenceClassification: EquivalenceClassification | null
}

const OPERATION_EFFECT: Record<GateOp, string> = {
  h: "Hadamard switches between the Z and X bases. A computational basis input becomes an equal superposition.",
  x: "Pauli X swaps the zero and one amplitudes.",
  y: "Pauli Y flips the basis value and changes the phase.",
  z: "Pauli Z reverses the sign of the one component.",
  s: "Adds a quarter-turn of phase to the one component.",
  sdg: "Undoes the S phase gate.",
  t: "Adds a π/4 phase to the one component.",
  tdg: "Undoes the T phase gate.",
  sx: "Applies the square root of X. Two applications give a bit flip.",
  rx: "Rotates around the X axis.",
  ry: "Rotates around the Y axis.",
  rz: "Rotates around the Z axis.",
  p: "Shifts the relative phase of the one component.",
  cx: "Controlled X flips the second qubit when the first is one and can create entanglement.",
  cz: "Controlled Z reverses the sign of the joint 11 component.",
  swap: "Exchanges the two qubit states.",
  rzz: "Rotates about ZZ, giving even and odd parity components different phases.",
  ccx: "Toffoli flips the third qubit when both controls are one.",
  reset: "Reinitializes the qubit to zero, discarding its previous state.",
  measure: "Measures in the computational basis and records a classical outcome.",
}

// Recompute from the active buffer. The composer may still contain a summary from an earlier edit.
function explainSelection(prompt: string, activeFile: string, activeSource: string): LocalCopilotTurnResult {
  const toolCalls: CopilotToolCallRecord[] = []
  const answer = (replyText: string): LocalCopilotTurnResult =>
    ({ prompt, replyText, toolCalls, patch: null, equivalenceClassification: null })
  const selection = /^Explain (lines?) (\d+)(?:[–-](\d+))? of (.+?) and how the selection affects the circuit\./i.exec(prompt.trim())
  const start = Number(selection?.[2])
  const end = Number(selection?.[3] ?? start)
  if (!selection || selection[4] !== activeFile || (selection[1].toLowerCase() === "lines") !== Boolean(selection[3]) ||
    start < 1 || end < start || end > activeSource.split("\n").length) {
    return answer("This selection does not match the active file or line range. Select the current lines again.")
  }

  const compiled = compileSource(activeSource)
  const scope = start === end ? `Line ${start}` : `Lines ${start}–${end}`
  // The scheduled compiler maps its ideal kernel after removing barriers and delays.
  const gates = compiled.schedule ? [] : compiled.gates.filter((gate) => gate.line >= start && gate.line <= end)
  toolCalls.push({
    tool: "parse_ast",
    inputSummary: `${activeFile} · ${scope}`,
    output: { ok: compiled.ok, sourceSha256: compiled.sourceSha256, start, end, mappedOperations: compiled.schedule ? null : gates.length },
  })
  if (!compiled.ok) {
    const problem = compiled.diagnostics.find((diagnostic) => diagnostic.severity === "error")
    return answer(`${scope} cannot be mapped reliably until the circuit compiles.${problem ? ` Check line ${problem.line}: ${problem.message}` : ""}`)
  }
  if (compiled.schedule) {
    return answer(`${scope} · The compiler removes barriers and delays before mapping gates. It cannot reliably attribute operations to the original lines in this scheduled circuit.`)
  }
  if (!gates.length) {
    return answer(`${scope} · No directly mapped operations. For a gene invocation, select the gate statements inside its definition.`)
  }

  const details = gates.slice(0, 12).map((gate) => {
    const operands = gate.qubits.map((q) => `q[${q}]`).join(", ")
    const angle = gate.params.length ? `(${gate.params.join(", ")} rad)` : ""
    const condition = gate.condition ? " Conditional on the measured bits." : ""
    return `- L${gate.line} · \`${gate.op}${angle} ${operands}\` — ${OPERATION_EFFECT[gate.op]}${condition}`
  })
  if (gates.length > details.length) details.push(`- ${gates.length - details.length} more mapped operations omitted.`)
  return answer([`### ${scope} · ${gates.length} mapped operation${gates.length === 1 ? "" : "s"} in compiler order`, ...details].join("\n"))
}

function isDynamicFeedForwardLoweringPrompt(prompt: string): boolean {
  return /\b(replace.*toffoli.*feed[- ]?forward|mid[- ]?circuit.*feed[- ]?forward|coherent.*toffoli.*openqasm|choi[- ]?matrix\s+cptp)\b/i.test(
    prompt,
  )
}

function isLaflamme513Prompt(prompt: string): boolean {
  return /\[\[5,\s*1,\s*3\]\]|laflamme/i.test(prompt)
}

function isMultiRoundBreakevenPrompt(prompt: string): boolean {
  return /\b(break[- ]?even|sweep\s+r\s*=\s*1|multi[- ]?round\s+qec)\b/i.test(prompt)
}

function isTopologyBenchmarkPrompt(prompt: string): boolean {
  return /\b(compare.*heavy[- ]?hex.*qccd|heavy[- ]?hex\s+swap.*qccd|stress[- ]?test\s+\|)\b/i.test(prompt)
}

/** Empirical total variation distance over the union of all outcomes, including rare tails. */
function histogramDistance(a: SimulationResult, b: SimulationResult): number {
  let distance = 0
  for (const key of new Set([...Object.keys(a.counts), ...Object.keys(b.counts)])) {
    distance += Math.abs((a.counts[key] ?? 0) / a.shots - (b.counts[key] ?? 0) / b.shots)
  }
  return distance / 2
}

function isPriorArtPrompt(prompt: string): boolean {
  const hasCodeEdit =
    /\b(optimize|patch|refactor|rewrite|repair|fix|synthesize|add\s+3-qubit|simulate|replace)\b/i.test(prompt)
  if (hasCodeEdit) return false
  return /\b(zenodo|prior\s+art|related\s+(?:zenodo\s+)?papers|github\s+repos|citations?|bibtex)\b/i.test(prompt)
}

function attemptDeterministicAstRepair(source: string): string | null {
  if (!source.trim()) return ADAPTIVE_QEC_SOURCE
  let repaired = source

  // 1. Expand under-sized OpenQASM qubit[N] register if out-of-bounds q[k] is referenced
  const qDecl = /\bqubit\s*\[\s*(\d+)\s*\]\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(repaired)
  if (qDecl) {
    const regName = qDecl[2]
    const usedIndices = [...repaired.matchAll(new RegExp(`\\b${regName}\\s*\\[\\s*(\\d+)\\s*\\]`, "g"))].map((m) =>
      Number(m[1]),
    )
    const maxUsed = usedIndices.length > 0 ? Math.max(...usedIndices) : 0
    if (maxUsed >= Number(qDecl[1]) && maxUsed < 64) {
      repaired = repaired.replace(qDecl[0], `qubit[${maxUsed + 1}] ${regName}`)
    }
  }

  // 2. Replace unknown placeholder gate names in DNA-Lang with `helix` (1Q)
  repaired = repaired.replace(/\bunknown_gate\b/g, "helix")

  // 3. Prepend mid-circuit measurement if an `if (c[k] == ...)` references an unmeasured bit
  const unmeasIf = /\bif\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*(\d+)\s*\]/.exec(repaired)
  if (unmeasIf && !new RegExp(`${unmeasIf[1]}\\s*\\[\\s*${unmeasIf[2]}\\s*\\]\\s*=\\s*measure`).test(repaired)) {
    repaired = repaired.replace(
      unmeasIf[0],
      `${unmeasIf[1]}[${unmeasIf[2]}] = measure q[0];\n${unmeasIf[0]}`,
    )
  }

  const check = compileSource(repaired)
  return check.ok ? repaired : null
}

/**
 * Execute a deterministic, zero-network Copilot tool-calling turn in-process.
 * Powers the offline browser workbench ("Explain this circuit and optimize its gate depth")
 * and the server-side deterministic fallback when no external LLM key is configured.
 */
export function runDeterministicCopilotTurn(params: {
  prompt: string
  activeFile: string
  activeSource: string
  seed?: number
}): LocalCopilotTurnResult {
  const { prompt, activeFile, activeSource } = params
  const toolCalls: CopilotToolCallRecord[] = []

  if (/^Explain lines?\s/i.test(prompt.trim())) return explainSelection(prompt, activeFile, activeSource)

  // Radar metadata is reference material. Never interpret a title or an abstract as an edit command.
  if (prompt.trimStart().startsWith("Compare my active file (")) {
    const compiled = compileSource(activeSource)
    const { depth, twoQubitGates, threeQubitGates, hasMidCircuitMeasurement } = compiled.metrics
    const replyText = compiled.ok
      ? [
          `### Local baseline · ${activeFile}`,
          `${compiled.numQubits} qubits · depth ${depth} · ${twoQubitGates} two-qubit gates · ${threeQubitGates} three-qubit gates.`,
          hasMidCircuitMeasurement
            ? "Check whether the reference also allows mid-circuit measurement and includes classical feed-forward latency."
            : "Check whether the reference requires mid-circuit measurement. This circuit has none.",
          "Compare the same gate basis, connectivity and noise assumptions. The attached metadata alone cannot establish equivalence or a speedup.",
        ].join("\n\n")
      : "Resolve the compiler errors before comparing this circuit with the attached research record."
    return {
      prompt,
      replyText,
      toolCalls: [{ tool: "parse_ast", inputSummary: activeFile, output: toolParseAst(activeSource) }],
      patch: null,
      equivalenceClassification: null,
    }
  }

  // Resolve research intent before technical terms in the query trigger a rewrite.
  if (isPriorArtPrompt(prompt)) {
    const ledgerItems = searchLocalLedgerPriorArt(prompt, 4)
    toolCalls.push({
      tool: "search_local_ledger",
      inputSummary: `${activeFile} (${ledgerItems.length} pinned ledger DOIs)`,
      output: { provenance: "LOCAL_LEDGER", items: ledgerItems },
    })
    const bulletLines = ledgerItems.map(
      (item) =>
        `- **[${item.title}](${item.url})**${item.doi ? ` · DOI \`${item.doi}\`` : ""} — ${item.summary}`,
    )
    const liveSearchHint = `*This is an offline answer from pinned OSIRIS records, not a live search. Sign in to have the Copilot search \`zenodo.org/api/records\` and \`api.github.com/search/repositories\` for your question.*`
    return {
      prompt,
      replyText: (ledgerItems.length > 0
        ? [
            `### Pinned OSIRIS records matching your question (\`${activeFile}\`)`,
            ...bulletLines,
            liveSearchHint,
          ]
        : [
            `### No pinned OSIRIS records match your question (\`${activeFile}\`)`,
            liveSearchHint,
          ]
      ).join("\n"),
      toolCalls,
      patch: null,
      equivalenceClassification: null,
    }
  }

  // ── Track A: Coherent Toffoli -> Dynamic OpenQASM 3.0 Feed-Forward + Choi CPTP Proof ──
  if (isDynamicFeedForwardLoweringPrompt(prompt)) {
    const baseSha = sha256Hex(activeSource)
    const refComp = compileSource(activeSource)
    if (!refComp.ok || refComp.numQubits !== 5 || refComp.metrics.threeQubitGates !== 3 ||
      refComp.metrics.hasMidCircuitMeasurement || refComp.metrics.resets > 0) {
      return {
        prompt,
        replyText: "The feed-forward template requires a coherent 5Q input with three Toffolis. No replacement was proposed.",
        toolCalls: [{ tool: "parse_ast", inputSummary: activeFile, output: toolParseAst(activeSource) }],
        patch: null,
        equivalenceClassification: null,
      }
    }
    const dynComp = compileSource(ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE)

    const refOpsData = opsFromGates(refComp.gates).filter((g) => !(g.op === "measure" && g.qubits[0] < 3))
    const dynOpsData = opsFromGates(dynComp.gates).filter((g) => !(g.op === "measure" && g.qubits[0] < 3))
    const cptp = checkCptpChannelEquivalence(refOpsData, dynOpsData, 5, { dataQubits: [0, 1, 2] })

    const mRef: MeasuredMetrics = {
      depth: refComp.metrics.depth,
      totalOps: refComp.metrics.totalOps,
      oneQubitGates: refComp.metrics.oneQubitGates,
      twoQubitGates: refComp.metrics.twoQubitGates,
      threeQubitGates: refComp.metrics.threeQubitGates,
      measurements: refComp.metrics.measurements,
    }
    const mDyn: MeasuredMetrics = {
      depth: dynComp.metrics.depth,
      totalOps: dynComp.metrics.totalOps,
      oneQubitGates: dynComp.metrics.oneQubitGates,
      twoQubitGates: dynComp.metrics.twoQubitGates,
      threeQubitGates: dynComp.metrics.threeQubitGates,
      measurements: dynComp.metrics.measurements,
    }

    const hhRef = computeExactHardwareFitness(opsFromGates(refComp.gates), mRef, 5, "heavy_hex", 42)
    const hhDyn = computeExactHardwareFitness(opsFromGates(dynComp.gates), mDyn, 5, "heavy_hex", 42)
    const qccdRef = computeExactHardwareFitness(opsFromGates(refComp.gates), mRef, 5, "qccd", 42)
    const qccdDyn = computeExactHardwareFitness(opsFromGates(dynComp.gates), mDyn, 5, "qccd", 42)

    const dynSim = simulateSource(ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE, { shots: 1024, seed: 42 })

    toolCalls.push(
      {
        tool: "lower_dynamic_feedforward",
        inputSummary: `${activeFile} (3× ccx -> measure + if)`,
        output: {
          qccdNative2QBefore: qccdRef.post_routing_metrics.native_2q_count,
          qccdNative2QAfter: qccdDyn.post_routing_metrics.native_2q_count,
          heavyHex2QBefore: hhRef.post_routing_metrics.native_2q_count,
          heavyHex2QAfter: hhDyn.post_routing_metrics.native_2q_count,
        },
      },
      {
        tool: "verify_cptp_channel",
        inputSummary: "subspace=logical_data_3q (64×64 Choi matrix)",
        output: cptp,
      },
      {
        tool: "simulate_circuit",
        inputSummary: "shots=1024, seed=42, dynamic CPTP trajectories",
        output: { counts: dynSim.counts, receiptSha256: dynSim.receipt?.receipt_sha256 },
      },
    )

    const eqVerdict: EquivalenceVerdict = {
      status: cptp.status,
      classification: cptp.classification,
      method: "choi_cptp_channel",
      maxDeviation: cptp.max_delta_choi,
      reason: cptp.reason,
    }

    const patch: GovernedCopilotPatch = {
      status: "AWAITING_USER_APPROVAL",
      governanceTier: 2,
      filePath: activeFile.endsWith(".dna") ? "adaptive_qec_dynamic.qasm" : activeFile,
      summary: `Replace 3× coherent Toffoli gates with mid-circuit syndrome measurement + classical feed-forward (QCCD 2Q: ${qccdRef.post_routing_metrics.native_2q_count} → ${qccdDyn.post_routing_metrics.native_2q_count}, Heavy-Hex 2Q: ${hhRef.post_routing_metrics.native_2q_count} → ${hhDyn.post_routing_metrics.native_2q_count}, ${cptp.classification}).`,
      baseSourceSha256: baseSha,
      updatedContent: ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE,
      updatedSourceSha256: sha256Hex(ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE),
      passesApplied: [],
      beforeMetrics: { depth: mRef.depth, totalOps: mRef.totalOps, twoQubitGates: qccdRef.post_routing_metrics.native_2q_count },
      afterMetrics: { depth: mDyn.depth, totalOps: mDyn.totalOps, twoQubitGates: qccdDyn.post_routing_metrics.native_2q_count },
      depthDelta: mDyn.depth - mRef.depth,
      twoQubitDelta: qccdDyn.post_routing_metrics.native_2q_count - qccdRef.post_routing_metrics.native_2q_count,
      totalOpsDelta: mDyn.totalOps - mRef.totalOps,
      equivalence: eqVerdict,
      requiresNonUnitaryConfirmation: true,
    }

    const qccdSavingPct = (
      ((qccdRef.post_routing_metrics.native_2q_count - qccdDyn.post_routing_metrics.native_2q_count) /
        qccdRef.post_routing_metrics.native_2q_count) *
      100
    ).toFixed(1)
    const hhSavingPct = (
      ((hhRef.post_routing_metrics.native_2q_count - hhDyn.post_routing_metrics.native_2q_count) /
        hhRef.post_routing_metrics.native_2q_count) *
      100
    ).toFixed(1)

    return {
      prompt,
      replyText: [
        `### Dynamic OpenQASM 3.0 Feed-Forward Lowering & Choi CPTP Verification (\`SIMULATED\`, \`hardware=false\`)`,
        `- **3Q Toffoli Elimination:** Replaced **3× \`ccx\`** gates with mid-circuit \`s[0..1] = measure q[3..4]\` and 1Q \`if (s == ...)\` branches (**0** two-qubit recovery gates).`,
        `- **All-to-All (QCCD) 2Q Gate Count:** **${qccdRef.post_routing_metrics.native_2q_count} → ${qccdDyn.post_routing_metrics.native_2q_count}** (**-${qccdSavingPct}%**, est. process fidelity **${(qccdRef.post_routing_metrics.estimated_process_fidelity * 100).toFixed(1)}% → ${(qccdDyn.post_routing_metrics.estimated_process_fidelity * 100).toFixed(1)}%**)`,
        `- **Heavy-Hex (Heron r2) Routed 2Q Count:** **${hhRef.post_routing_metrics.native_2q_count} → ${hhDyn.post_routing_metrics.native_2q_count}** (**-${hhSavingPct}%**, SWAPs **${hhRef.post_routing_metrics.inserted_swaps} → ${hhDyn.post_routing_metrics.inserted_swaps}**)`,
        `- **Choi channel check (\`logical_data_3q\`):** **\`${cptp.classification}\`** · \`max |ΔJ| = ${cptp.max_delta_choi?.toExponential(2) ?? "unavailable"}\` · \`F_pro = ${cptp.process_fidelity?.toFixed(6) ?? "unavailable"}\` across **${cptp.kraus_branches_compiled}** Kraus branches`,
        `- **Template simulation (seed=${dynSim.seed}):** \`|11000⟩\` = **${dynSim.counts["11000"] ?? 0}/${dynSim.shots}**`,
      ].join("\n"),
      toolCalls,
      patch,
      equivalenceClassification: eqVerdict.classification,
    }
  }

  // ── Track B: [[5,1,3]] Laflamme Perfect QEC Code Synthesis & 15-Pauli Validation ──
  if (isLaflamme513Prompt(prompt) && !isMultiRoundBreakevenPrompt(prompt)) {
    const baseSha = sha256Hex(activeSource)
    const baseComp = compileSource(activeSource)
    const useQasm = activeFile.toLowerCase().endsWith(".qasm")
    const targetSrc = useQasm ? LAFLAMME_513_QASM_SOURCE : LAFLAMME_513_DNA_SOURCE
    const targetComp = compileSource(targetSrc)
    const validation = runLaflamme513ValidationSuite(64, 42)
    const passedCases = validation.cases.filter((c) => c.passed).length
    const noisyQccd = simulateSource(targetSrc, {
      shots: 1024,
      seed: 42,
      noise: { depolarizing1Q: 0.0003, depolarizing2Q: 0.0015, readoutError: 0.003 },
    })
    let qccdRecovered = 0
    for (const [bs, cnt] of Object.entries(noisyQccd.counts)) {
      if (bs.slice(-5) === "00000") qccdRecovered += cnt
    }

    toolCalls.push(
      {
        tool: "synthesize_laflamme_513",
        inputSummary: `${useQasm ? "OpenQASM 3.0" : "DNA-Lang v2"} (6Q: 5 data + 1 recycled ancilla)`,
        output: {
          passedCases,
          totalCases: validation.cases.length,
          twoQubitGates: targetComp.metrics.twoQubitGates,
          resets: targetComp.metrics.resets,
        },
      },
      {
        tool: "simulate_circuit",
        inputSummary: "shots=1024, noise=qccd, seed=42",
        output: {
          decodedZeroRate: Number((qccdRecovered / 1024).toFixed(4)),
          receiptSha256: noisyQccd.receipt?.receipt_sha256,
        },
      },
    )

    const eqVerdict: EquivalenceVerdict = {
      status: "UNVERIFIED",
      classification: "UNVERIFIED-EQUIVALENCE",
      method: "none",
      maxDeviation: null,
      reason: "Intentional upgrade to [[5,1,3]] Laflamme distance-3 perfect quantum error-correcting code.",
    }

    const beforeMetrics = baseComp.ok
      ? { depth: baseComp.metrics.depth, totalOps: baseComp.metrics.totalOps, twoQubitGates: baseComp.metrics.twoQubitGates }
      : { depth: 0, totalOps: 0, twoQubitGates: 0 }

    const patch: GovernedCopilotPatch = {
      status: "AWAITING_USER_APPROVAL",
      governanceTier: 2,
      filePath: useQasm ? "laflamme_513_dynamic.qasm" : "laflamme_513.dna",
      summary: `Synthesize [[5,1,3]] Laflamme dynamic QEC (${passedCases}/${validation.cases.length} ideal checks passed, ${((qccdRecovered / 1024) * 100).toFixed(1)}% decoded zero under QCCD noise).`,
      baseSourceSha256: baseSha,
      updatedContent: targetSrc,
      updatedSourceSha256: targetComp.sourceSha256,
      passesApplied: [],
      beforeMetrics,
      afterMetrics: {
        depth: targetComp.metrics.depth,
        totalOps: targetComp.metrics.totalOps,
        twoQubitGates: targetComp.metrics.twoQubitGates,
      },
      depthDelta: targetComp.metrics.depth - beforeMetrics.depth,
      twoQubitDelta: targetComp.metrics.twoQubitGates - beforeMetrics.twoQubitGates,
      totalOpsDelta: targetComp.metrics.totalOps - beforeMetrics.totalOps,
      equivalence: eqVerdict,
      requiresNonUnitaryConfirmation: true,
    }

    return {
      prompt,
      replyText: [
        `### \`[[5,1,3]]\` Laflamme Perfect Code Synthesis (\`${useQasm ? "OpenQASM 3.0" : "DNA-Lang v2"}\` · \`SIMULATED\`, \`hardware=false\`)`,
        `- **Quantum Hamming Bound Saturated:** \`1 + 3(5) = 16 = 2^(5-1)\` — maps all **15** single-qubit \`{X, Y, Z}\` errors bijectively onto non-zero 4-bit syndromes \`0001..1111\`.`,
        `- **Footprint & Gate Budget:** **6 physical qubits** (\`q[0..4]\` data + 1 recycled syndrome ancilla \`q[5]\`), **${targetComp.metrics.twoQubitGates}** 2Q gates (9 encode + 16 cyclic \`XZZXI\` parity + 9 decode, **0** 2Q recovery gates via 15-branch classical feed-forward).`,
        `- **Ideal fault checks:** **${passedCases}/${validation.cases.length}** passed (control + 5× \`X\` + 5× \`Y\` + 5× \`Z\`).`,
        `- **QCCD Trapped-Ion Noisy Trajectory (\`p2=0.15%, ro=0.3%, shots=1024\`):** **${((qccdRecovered / 1024) * 100).toFixed(2)}%** decoded logical recovery (receipt \`${(noisyQccd.receipt?.receipt_sha256 ?? "").slice(0, 16)}…\`).`,
      ].join("\n"),
      toolCalls,
      patch,
      equivalenceClassification: eqVerdict.classification,
    }
  }

  // ── Track C: Multi-Round Syndrome Break-Even Sweep (R = 1..5, Duration-Matched Baselines) ──
  if (isMultiRoundBreakevenPrompt(prompt)) {
    const baseSha = sha256Hex(activeSource)
    const baseComp = compileSource(activeSource)
    const mrComp = compileSource(ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE)
    const isLaflammeActive =
      isLaflamme513Prompt(prompt) || /laflamme|513|measure_xzzx/i.test(activeFile) || /LaflammePerfect513|encode_513/i.test(activeSource)

    const sweepReports = CANONICAL_QEC_NOISE_REGIMES.map((regime) =>
      isLaflammeActive
        ? evaluateLaflamme513BreakEven(regime, { maxRounds: 5, shots: 256, seed: 20261213 })
        : evaluateRepetitionBreakEven(regime, { maxRounds: 5, finalRoundMode: "hardware_feedforward" }),
    )

    const tableRows: string[] = []
    for (const rep of sweepReports) {
      const p1 = rep.points[0]
      const p3 = rep.points[2] ?? rep.points[rep.points.length - 1]
      const p5 = rep.points[4] ?? rep.points[rep.points.length - 1]
      const verdict = rep.anyBreakEven
        ? `BREAK-EVEN (R=${rep.points.filter((p) => p.breakEvenAchieved).map((p) => p.rounds).join(",")})`
        : "NULL (below threshold)"
      const ciTag = p3.ci95 ? ` [${(p3.ci95[0] * 100).toFixed(1)}–${(p3.ci95[1] * 100).toFixed(1)}%]` : ""
      tableRows.push(
        `| ${rep.regime.label} | ${(p1.encodedLer * 100).toFixed(2)}% (vs ${(p1.unencodedLer * 100).toFixed(2)}%) | ${(p3.encodedLer * 100).toFixed(2)}%${ciTag} (vs ${(p3.unencodedLer * 100).toFixed(2)}%) | ${(p5.encodedLer * 100).toFixed(2)}% (vs ${(p5.unencodedLer * 100).toFixed(2)}%) | **${verdict}** |`,
      )
    }

    toolCalls.push({
      tool: "sweep_qec_breakeven",
      inputSummary: `code=${isLaflammeActive ? "laflamme_513_dynamic" : "repetition_3q_dynamic"}, rounds=1..5, duration_matched=true`,
      output: {
        code: sweepReports[0].code,
        evaluationMethod: sweepReports[0].evaluationMethod,
        regimes: sweepReports.map((r) => ({
          id: r.regime.id,
          anyBreakEven: r.anyBreakEven,
          points: r.points,
        })),
      },
    })

    const beforeMetrics = baseComp.ok
      ? { depth: baseComp.metrics.depth, totalOps: baseComp.metrics.totalOps, twoQubitGates: baseComp.metrics.twoQubitGates }
      : { depth: 0, totalOps: 0, twoQubitGates: 0 }

    const eqVerdict: EquivalenceVerdict = {
      status: "UNVERIFIED",
      classification: "UNVERIFIED-EQUIVALENCE",
      method: "none",
      maxDeviation: null,
      reason: "3-round dynamic QEC template (`for int r in [0:2]` with mid-circuit ancilla reset).",
    }

    const patch: GovernedCopilotPatch = {
      status: "AWAITING_USER_APPROVAL",
      governanceTier: 2,
      filePath: "adaptive_qec_multiround.qasm",
      summary: `Extend dynamic QEC to R=3 consecutive syndrome extraction rounds (\`for int r in [0:2]\`, ${mrComp.metrics.resets} ancilla resets, ${mrComp.metrics.twoQubitGates} 2Q gates).`,
      baseSourceSha256: baseSha,
      updatedContent: ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE,
      updatedSourceSha256: mrComp.sourceSha256,
      passesApplied: [],
      beforeMetrics,
      afterMetrics: {
        depth: mrComp.metrics.depth,
        totalOps: mrComp.metrics.totalOps,
        twoQubitGates: mrComp.metrics.twoQubitGates,
      },
      depthDelta: mrComp.metrics.depth - beforeMetrics.depth,
      twoQubitDelta: mrComp.metrics.twoQubitGates - beforeMetrics.twoQubitGates,
      totalOpsDelta: mrComp.metrics.totalOps - beforeMetrics.totalOps,
      equivalence: eqVerdict,
      requiresNonUnitaryConfirmation: true,
    }

    return {
      prompt,
      replyText: [
        `### Multi-Round QEC Logical-Error-Rate Sweep (\`R = 1..5\` vs. Duration-Matched Unencoded Baseline · \`SIMULATED\`, \`hardware=false\`)`,
        `Reference code: ${isLaflammeActive ? "[[5,1,3]] Laflamme" : "3-qubit repetition"}. This sweep uses the built-in model independently of the editor buffer.`,
        `| Noise Regime | R=1 Encoded (vs. Raw) | R=3 Encoded (vs. Raw) | R=5 Encoded (vs. Raw) | Break-Even Verdict |`,
        `| --- | --- | --- | --- | --- |`,
        ...tableRows,
        ...sweepReports[0].scientificCaveats.map((c) => `- **Scientific Caveat:** ${c}`),
        ...(!isLaflammeActive ? ["- **3-round repetition example:** Review the proposed ancilla recycling template."] : []),
      ].join("\n"),
      toolCalls,
      patch: isLaflammeActive ? null : patch,
      equivalenceClassification: isLaflammeActive ? null : eqVerdict.classification,
    }
  }

  // ── Track D: Heavy-Hex vs. QCCD Topology Cost & Noisy Stress-Test ──
  if (isTopologyBenchmarkPrompt(prompt)) {
    const comp = compileSource(activeSource)
    if (comp.ok) {
      const m: MeasuredMetrics = {
        depth: comp.metrics.depth,
        totalOps: comp.metrics.totalOps,
        oneQubitGates: comp.metrics.oneQubitGates,
        twoQubitGates: comp.metrics.twoQubitGates,
        threeQubitGates: comp.metrics.threeQubitGates,
        measurements: comp.metrics.measurements,
      }
      const ops = opsFromGates(comp.gates)
      const seed = params.seed ?? COPILOT_COMPARISON.seed
      const shots = COPILOT_COMPARISON.shots
      const hh = computeExactHardwareFitness(ops, m, comp.numQubits, "heavy_hex", seed)
      const qccd = computeExactHardwareFitness(ops, m, comp.numQubits, "qccd", seed)
      const canSim = comp.numQubits <= MAX_QUBITS
      const sample = (model: "ideal" | "heron_r2" | "qccd") =>
        canSim ? simulateSource(activeSource, { shots, seed, noise: workbenchNoise(model) }) : null
      const idealSim = sample("ideal")
      const heronSim = sample("heron_r2")
      const qccdSim = sample("qccd")
      const simulation = idealSim?.ok && heronSim?.ok && qccdSim?.ok
        ? {
            shots,
            seed,
            heronTvd: histogramDistance(idealSim, heronSim),
            qccdTvd: histogramDistance(idealSim, qccdSim),
          }
        : null

      toolCalls.push({
        tool: "benchmark_topology",
        inputSummary: `${activeFile} (${comp.numQubits}Q: Heavy-Hex vs QCCD)`,
        output: { heavyHex: hh.post_routing_metrics, qccd: qccd.post_routing_metrics, simulation },
      })

      const distanceText = (value?: number) => value === undefined ? "unavailable" : value.toFixed(4)

      return {
        prompt,
        replyText: [
          `### Topology and noise comparison (\`${activeFile}\` · \`MODELED\`${simulation ? " / `SIMULATED`" : ""}, \`hardware=false\`)`,
          simulation
            ? `Separate simulation of the original circuit using ${shots} shots per profile, seed ${seed}. Total variation distance (TVD) compares the full sampled distributions to the ideal sample. It includes sampling variation. Routing estimates are modeled separately.`
            : `No simulated distributions available. The local simulator supports up to ${MAX_QUBITS} qubits.`,
          "",
          `| Backend Profile | Post-Routing 2Q | SWAPs / Shuttles | Est. Process Fidelity | TVD vs ideal | \`C_hw\` Cost |`,
          `| --- | --- | --- | --- | --- | --- |`,
          `| **IBM Heron r2 (Heavy-Hex)** | ${hh.post_routing_metrics.native_2q_count} | ${hh.post_routing_metrics.inserted_swaps} SWAPs | ${(hh.post_routing_metrics.estimated_process_fidelity * 100).toFixed(2)}% | ${distanceText(simulation?.heronTvd)} | ${hh.post_routing_metrics.total_hw_cost} |`,
          `| **QCCD Trapped-Ion (All-to-All)** | ${qccd.post_routing_metrics.native_2q_count} | ${qccd.post_routing_metrics.shuttle_ops} shuttles | ${(qccd.post_routing_metrics.estimated_process_fidelity * 100).toFixed(2)}% | ${distanceText(simulation?.qccdTvd)} | ${qccd.post_routing_metrics.total_hw_cost} |`,
        ].join("\n"),
        toolCalls,
        patch: null,
        equivalenceClassification: null,
      }
    }
  }

  if (isBitFlipQecPrompt(prompt)) {
    const baseSha = sha256Hex(activeSource)
    const baseCompiled = compileSource(activeSource)
    const beforeMetrics = baseCompiled.ok
      ? {
          depth: baseCompiled.metrics.depth,
          totalOps: baseCompiled.gates.length,
          twoQubitGates: baseCompiled.metrics.twoQubitGates,
        }
      : { depth: 0, totalOps: 0, twoQubitGates: 0 }

    const qec = synthesizeBitFlipQecProposal(activeSource || undefined, activeFile || "bitflip_qec.qasm", {
      prompt,
      noiseModel: "depolarizing",
      shots: 1024,
      seed: params.seed ?? 1337,
    })

    toolCalls.push({
      tool: "synthesize_bitflip_qec",
      inputSummary: `${qec.filePath} (|${qec.logicalState}_L⟩, noise=${qec.noiseModel})`,
      output: {
        language: qec.language,
        numQubits: qec.metrics.numQubits,
        depth: qec.metrics.depth,
        twoQubitGates: qec.metrics.twoQubitGates,
        threeQubitGates: qec.metrics.threeQubitGates,
        singleFlipInjectionChecks: qec.singleFlipInjectionChecks,
      },
    })

    const policyOut = toolInspectExecutionPolicy(qec.source)
    toolCalls.push({
      tool: "inspect_execution_policy",
      inputSummary: `numQubits=${qec.metrics.numQubits}`,
      output: policyOut,
    })

    toolCalls.push({
      tool: "simulate_circuit",
      inputSummary: `shots=${qec.shots}, noise=${qec.effectiveNoise}, seed=${qec.seed}`,
      output: {
        evidenceClass: "SIMULATED",
        hardware: false,
        codespaceSurvivalRate: qec.codespaceSurvivalRate,
        majorityVoteLogicalErrorRate: qec.majorityVoteLogicalErrorRate,
        noisyTopOutcomes: qec.noisyTopOutcomes,
        receiptSha256: qec.noisyReceiptSha256,
      },
    })

    const afterTotalOps =
      qec.metrics.oneQubitGates +
      qec.metrics.twoQubitGates +
      qec.metrics.threeQubitGates +
      qec.metrics.measurements +
      qec.metrics.resets

    const eqVerdict: EquivalenceVerdict = {
      status: "UNVERIFIED",
      classification: "UNVERIFIED-EQUIVALENCE",
      method: "none",
      maxDeviation: null,
      reason:
        "Intentional 3-qubit bit-flip QEC transformation (3 data qubits + 2 parity ancillas + coherent Toffoli syndrome recovery).",
    }

    const patch: GovernedCopilotPatch = {
      status: "AWAITING_USER_APPROVAL",
      governanceTier: 2,
      filePath: qec.filePath,
      summary: `Synthesize 5-qubit bit-flip QEC (|${qec.logicalState}_L⟩, coherent Toffoli recovery) & simulate depolarizing noise (${(qec.codespaceSurvivalRate * 100).toFixed(1)}% codespace survival across ${qec.shots} shots).`,
      baseSourceSha256: baseSha,
      updatedContent: qec.source,
      updatedSourceSha256: qec.sourceSha256,
      passesApplied: [],
      beforeMetrics,
      afterMetrics: {
        depth: qec.metrics.depth,
        totalOps: afterTotalOps,
        twoQubitGates: qec.metrics.twoQubitGates,
      },
      depthDelta: qec.metrics.depth - beforeMetrics.depth,
      twoQubitDelta: qec.metrics.twoQubitGates - beforeMetrics.twoQubitGates,
      totalOpsDelta: afterTotalOps - beforeMetrics.totalOps,
      equivalence: eqVerdict,
      requiresNonUnitaryConfirmation: true,
    }

    const topFmt = qec.noisyTopOutcomes
      .slice(0, 4)
      .map(
        (o) =>
          `\`|${o.bitstring}⟩\` (syndrome=\`${o.bitstring.slice(0, 2)}\`, data=\`${o.bitstring.slice(-3)}\`): **${o.count}**/${qec.shots} (${(o.observedProb * 100).toFixed(1)}%)`,
      )
      .join(", ")

    const replyLines = [
      `### 3-Qubit Bit-Flip QEC & Depolarizing Trajectory Simulation (\`${qec.filePath}\` · \`SIMULATED\`, \`hardware=false\`)`,
      `- **Encoded State:** \`|${qec.logicalState}_L⟩\` across **5 qubits** (3 data \`d0..d2\`, 2 parity ancillas \`a0=Z0Z1\`, \`a1=Z1Z2\`) with coherent Toffoli (\`ccx\`) recovery`,
      `- **Compiled Metrics:** depth **${qec.metrics.depth}**, 2Q gates **${qec.metrics.twoQubitGates}**, 3Q (\`ccx\`) gates **${qec.metrics.threeQubitGates}**, measurements **${qec.metrics.measurements}** (SHA-256 \`${qec.sourceSha256.slice(0, 16)}…\`)`,
      `- **Weight-1 X-Flip Syndrome Verification:** ${qec.singleFlipInjectionChecks.map((c) => `\`X_q${c.flippedQubit}\` → syndrome \`${c.expectedSyndromeMsb}\` (${(c.recoveredRate * 100).toFixed(0)}% recovered)`).join(" · ")}`,
      `- **Depolarizing Trajectory Simulation (\`${qec.effectiveNoise}\`, \`shots=${qec.shots}\`, \`seed=${qec.seed}\`):**`,
      `  - **Codespace Survival (\`000\`/\`111\`):** **${(qec.codespaceSurvivalRate * 100).toFixed(2)}%**`,
      `  - **Majority-Vote Logical Error Rate:** **${(qec.majorityVoteLogicalErrorRate * 100).toFixed(2)}%**`,
      `  - **Top Outcomes (\`q[4]q[3]_q[2]q[1]q[0]\`):** ${topFmt}`,
      `  - **Receipt SHA-256:** \`${(qec.noisyReceiptSha256 ?? "").slice(0, 16)}…\``,
    ]

    return {
      prompt,
      replyText: replyLines.join("\n"),
      toolCalls,
      patch,
      equivalenceClassification: eqVerdict.classification,
    }
  }

  const ast = toolParseAst(activeSource)
  toolCalls.push({
    tool: "parse_ast",
    inputSummary: `${activeFile} (${activeSource.length} chars)`,
    output: ast,
  })

  if (!ast.ok) {
    const diagText = ast.diagnostics.map((d) => `Line ${d.line}: ${d.message}`).join("\n")
    const repaired = attemptDeterministicAstRepair(activeSource)
    if (repaired && /\b(repair|fix)\b/i.test(prompt)) {
      const repComp = compileSource(repaired)
      const eqVerdict: EquivalenceVerdict = {
        status: "UNVERIFIED",
        classification: "UNVERIFIED-EQUIVALENCE",
        method: "none",
        maxDeviation: null,
        reason: "AST syntax/register repair from non-compiling buffer.",
      }
      toolCalls.push({
        tool: "repair_ast",
        inputSummary: `${activeFile} -> ${repComp.numQubits}Q valid AST`,
        output: { ok: repComp.ok, numQubits: repComp.numQubits, depth: repComp.metrics.depth },
      })
      const patch: GovernedCopilotPatch = {
        status: "AWAITING_USER_APPROVAL",
        governanceTier: 2,
        filePath: activeFile,
        summary: `Repair compiler diagnostics in ${activeFile} (${repComp.numQubits}Q, depth ${repComp.metrics.depth}).`,
        baseSourceSha256: ast.sourceSha256,
        updatedContent: repaired,
        updatedSourceSha256: repComp.sourceSha256,
        passesApplied: [],
        beforeMetrics: { depth: 0, totalOps: 0, twoQubitGates: 0 },
        afterMetrics: {
          depth: repComp.metrics.depth,
          totalOps: repComp.metrics.totalOps,
          twoQubitGates: repComp.metrics.twoQubitGates,
        },
        depthDelta: repComp.metrics.depth,
        twoQubitDelta: repComp.metrics.twoQubitGates,
        totalOpsDelta: repComp.metrics.totalOps,
        equivalence: eqVerdict,
        requiresNonUnitaryConfirmation: true,
      }
      return {
        prompt,
        replyText: `### AST Repair Proposal (\`${activeFile}\`)\nResolved compiler diagnostics:\n${diagText}\n\nVerified repaired circuit compiles cleanly (**${repComp.numQubits} qubits**, depth **${repComp.metrics.depth}**).`,
        toolCalls,
        patch,
        equivalenceClassification: eqVerdict.classification,
      }
    }
    return {
      prompt,
      replyText: `Compile check failed for \`${activeFile}\` (SHA-256 \`${ast.sourceSha256.slice(0, 16)}…\`):\n${diagText}\n\nNo optimization patch was generated because the source contains syntax or register errors.`,
      toolCalls,
      patch: null,
      equivalenceClassification: null,
    }
  }

  const metricsOut = toolComputeMetrics(activeSource)
  toolCalls.push({
    tool: "compute_metrics",
    inputSummary: `source_sha256=${ast.sourceSha256.slice(0, 12)}…`,
    output: metricsOut,
  })

  const policyOut = toolInspectExecutionPolicy(activeSource)
  toolCalls.push({
    tool: "inspect_execution_policy",
    inputSummary: `numQubits=${ast.numQubits}`,
    output: policyOut,
  })

  const optOut = toolOptimizeCircuit(activeSource, {
    filePath: activeFile,
    seed: params.seed ?? 20261130,
  })
  if (!optOut.ok) {
    toolCalls.push({ tool: "optimize_circuit", inputSummary: activeFile, output: { ok: false, error: optOut.error } })
    return {
      prompt,
      replyText: `The current circuit has ${ast.numQubits} qubits, depth ${metricsOut.metrics.depth} and ${ast.gateCount} operations. ${optOut.error}`,
      toolCalls,
      patch: null,
      equivalenceClassification: optOut.equivalence.classification,
    }
  }
  toolCalls.push({
    tool: "optimize_circuit",
    inputSummary: `seed=${params.seed ?? 20261130}`,
    output: {
      passesApplied: optOut.passesApplied,
      beforeDepth: optOut.beforeMetrics.depth,
      afterDepth: optOut.afterMetrics.depth,
      before2Q: optOut.beforeMetrics.twoQubitGates,
      after2Q: optOut.afterMetrics.twoQubitGates,
      beforeOps: optOut.beforeMetrics.totalOps,
      afterOps: optOut.afterMetrics.totalOps,
      equivalence: optOut.equivalence,
    },
  })

  if (optOut.optimizedQasm) {
    const eqCheck = toolVerifyEquivalence(activeSource, optOut.optimizedQasm)
    toolCalls.push({
      tool: "verify_equivalence",
      inputSummary: `${optOut.equivalence.method}`,
      output: eqCheck.verdict,
    })
  }

  const bm = optOut.beforeMetrics
  const am = optOut.afterMetrics
  const passList = optOut.passesApplied.length > 0 ? optOut.passesApplied.join(" → ") : "identity (no improvement found)"

  const lines: string[] = [
    `### Circuit Analysis & Measured Optimization (\`${activeFile}\`)`,
    `- **Program:** \`${ast.programName}\` (${ast.language.toUpperCase()}, **${ast.numQubits} qubits**, source SHA-256 \`${ast.sourceSha256.slice(0, 16)}…\`)`,
    `- **Execution Plane:** ${policyOut.browserEligible ? `Tier 1 Browser Web Worker (TypeScript) — within ${policyOut.maxBrowserQubits}-qubit cap` : `Requires \`osiris-cli\` capsule handoff (${policyOut.handoffReason})`}`,
    `- **Baseline Measured Metrics:** depth **${bm.depth}**, total ops **${bm.totalOps}**, 1Q gates **${bm.oneQubitGates}**, 2Q gates **${bm.twoQubitGates}**, 3Q gates **${bm.threeQubitGates}**, measurements **${bm.measurements}**`,
    `- **Deterministic Pass Search (\`seed=${params.seed ?? 20261130}\`):** \`[${passList}]\``,
    `- **Post-Optimization Measured Metrics:** depth **${bm.depth} → ${am.depth}** (${optOut.depthDelta <= 0 ? optOut.depthDelta : `+${optOut.depthDelta}`}), 2Q gates **${bm.twoQubitGates} → ${am.twoQubitGates}** (${optOut.twoQubitDelta <= 0 ? optOut.twoQubitDelta : `+${optOut.twoQubitDelta}`}), total ops **${bm.totalOps} → ${am.totalOps}** (${optOut.totalOpsDelta <= 0 ? optOut.totalOpsDelta : `+${optOut.totalOpsDelta}`})`,
    `- **Equivalence Verdict:** **\`${optOut.equivalence.classification}\`** via *${optOut.equivalence.method}* (${optOut.equivalence.reason})`,
  ]

  return {
    prompt,
    replyText: lines.join("\n"),
    toolCalls,
    patch: optOut.patch,
    equivalenceClassification: optOut.equivalence.classification,
  }
}
