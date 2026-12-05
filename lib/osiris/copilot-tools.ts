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
  MAX_QUBITS,
  compileSource,
  sha256Hex,
  simulateSource,
} from "../quantum/engine.ts"
import { emitOpenQasm3, opsFromGates } from "../quantum/circuit-ops.ts"
import {
  type EquivalenceClassification,
  type EquivalenceVerdict,
  checkEquivalence,
} from "../quantum/equivalence.ts"
import { buildLineMap } from "../quantum/line-map.ts"
import {
  type MeasuredMetrics,
  type PassName,
  searchPassOrderings,
} from "../quantum/optimizer.ts"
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

export type CopilotToolName =
  | "parse_ast"
  | "lower_qasm"
  | "compute_metrics"
  | "optimize_circuit"
  | "verify_equivalence"
  | "simulate_circuit"
  | "verify_receipt"
  | "inspect_execution_policy"
  | "synthesize_bitflip_qec"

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
    reason: search.error ?? "Optimization search failed.",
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
      error: search.error ?? "Optimization search failed.",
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
  const eq = search.equivalence
  const requiresConfirm = eq.classification !== "UNITARY_EQUIVALENT"

  const passLabel = passes.length > 0 ? passes.join(" → ") : "identity (already minimal)"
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

  if (optOut.ok && optOut.optimizedQasm) {
    const eqCheck = toolVerifyEquivalence(activeSource, optOut.optimizedQasm)
    toolCalls.push({
      tool: "verify_equivalence",
      inputSummary: `${optOut.equivalence.method}`,
      output: eqCheck.verdict,
    })
  }

  const bm = optOut.beforeMetrics
  const am = optOut.afterMetrics
  const passList = optOut.passesApplied.length > 0 ? optOut.passesApplied.join(" → ") : "none (already minimal)"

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
