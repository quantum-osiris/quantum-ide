/**
 * Live Reactive Workbench-to-Copilot Context Snapshot & Dynamic Technical Prompt Engine.
 *
 * Couples the active DNA-Lang / OpenQASM 3.0 editor buffer, compiler AST & diagnostics,
 * pass-ordering search winner, local-window / CPTP verification proof, Tier-1/Tier-2 capability
 * router, and live simulation histogram directly to OSIRIS Quantum Copilot without burning
 * LLM tokens on keystrokes.
 *
 * Pure erasable TypeScript, relative `.ts` imports only, so `node --test` loads it directly.
 */

import { BACKEND_ASSUMPTIONS } from "../config/backend-assumptions.ts"
import { compileSource, MAX_QUBITS, sha256Hex, type CompileResult, type NoiseConfig, type SimulationResult } from "../quantum/engine.ts"
import { searchPassOrderings, type PassSearchResult } from "../quantum/optimizer.ts"
import { classifyExecutionTier, type TierRoutingDecision } from "../quantum/tier-classifier.ts"

export type DetectedAstFeature =
  | "bell_preparation"
  | "toffoli"
  | "feedforward_if"
  | "mid_circuit_reset"
  | "custom_def"
  | "stabilizer_cycle"
  | "variational_angles"

export type DiagnosticCode =
  | "UNSUPPORTED_FEEDFORWARD"
  | "QUBIT_LIMIT_EXCEEDED"
  | "DNA_SYNTAX_ERROR"
  | "QASM_SYNTAX_ERROR"
  | "ARITY_MISMATCH"

export interface WorkbenchDiagnosticSnapshot {
  line: number
  code: DiagnosticCode
  message: string
  snippet: string
}

export interface WorkbenchContextSnapshot {
  fileName: string
  language: "dna-lang" | "openqasm"
  programName: string
  sourceSha256: string
  qasmSha256: string
  astSummary: {
    parseSuccess: boolean
    qubitCount: number
    gateCounts: {
      n1q: number
      n2q: number
      n3q: number
      midMeas: number
      measurements: number
      resets: number
      totalOps: number
      depth: number
    }
    detectedFeatures: DetectedAstFeature[]
    genesOrSubroutines: string[]
  }
  diagnostics: WorkbenchDiagnosticSnapshot[]
  tierRouting: TierRoutingDecision
  simulation: {
    hasResult: boolean
    isStale: boolean
    noiseModel: "ideal" | "heron_r2" | "qccd"
    shots: number
    seed: number
    topBitstrings: Array<{ bitstring: string; count: number; probability: number }>
    entropyBits: number
    passSearchWinner: {
      sequence: string[]
      baselineDepth: number
      bestDepth: number
      baseline2Q: number
      best2Q: number
      fitnessDeltaPct: number
      equivalenceClass: string
      maxDeltaU: number | null
      merkleRoot: string | null
      rewriteCount: number
    } | null
    receiptSha256: string | null
  }
}

export type CopilotChipBadge =
  | "FIX AST"
  | "OPTIMIZE & VERIFY"
  | "DYNAMIC LOWERING"
  | "CPTP & BREAK-EVEN"
  | "NOISE & TOPOLOGY"
  | "STALE BUFFER"
  | "PRIOR ART"

export interface CopilotPromptChip {
  id: string
  badge: CopilotChipBadge
  label: string
  prompt: string
  priority: number
  /** Preserves deterministic offline execution & Playwright selector compatibility */
  preferLocalEngine?: boolean
  testId?: string
}

// The comparison is an independent, bounded experiment. It never refreshes a workbench receipt.
export const COPILOT_COMPARISON = { shots: 512, seed: 42 } as const

export function workbenchNoise(model: WorkbenchContextSnapshot["simulation"]["noiseModel"]): NoiseConfig {
  if (model === "ideal") return { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 }
  const profile = model === "heron_r2" ? BACKEND_ASSUMPTIONS.heron_r2_heavy_hex : BACKEND_ASSUMPTIONS.qccd_all_to_all
  return { depolarizing1Q: profile.p1.value, depolarizing2Q: profile.p2.value, readoutError: profile.pm.value }
}

function classifyDiagnosticCode(msg: string, lang: "dna-lang" | "openqasm"): DiagnosticCode {
  if (/feed-forward conditional|unmeasured bit/i.test(msg)) return "UNSUPPORTED_FEEDFORWARD"
  if (/BROWSER_QUBIT_LIMIT_EXCEEDED|exceeds .*range/i.test(msg)) return "QUBIT_LIMIT_EXCEEDED"
  if (/expects \d+ parameter|requires \d+ qubit/i.test(msg)) return "ARITY_MISMATCH"
  return lang === "dna-lang" ? "DNA_SYNTAX_ERROR" : "QASM_SYNTAX_ERROR"
}

function extractSubroutineNames(source: string, language: "dna-lang" | "openqasm"): string[] {
  const names: string[] = []
  const seen = new Set<string>()
  const add = (n: string) => {
    if (n && !seen.has(n)) {
      seen.add(n)
      names.push(n)
    }
  }
  if (language === "dna-lang") {
    for (const m of source.matchAll(/\bgene\s+([A-Za-z_][A-Za-z0-9_]*)/g)) add(m[1])
  } else {
    for (const m of source.matchAll(/\b(?:def|gate)\s+([A-Za-z_][A-Za-z0-9_]*)/g)) add(m[1])
  }
  return names
}

export function buildWorkbenchContextSnapshot(params: {
  activeFile: string
  activeSource: string
  compiled?: CompileResult | null
  simResult?: SimulationResult | null
  receiptSha256?: string | null
  isResultStale?: boolean
  noiseModel?: "ideal" | "heron_r2" | "qccd"
  shots?: number
  seed?: number
  deepQecRequested?: boolean
  hardwareRequested?: boolean
  /**
   * A search already run for this exact source, or null while one is pending. Leave undefined to run
   * the search here; the Workbench must not do that during render.
   */
  passSearch?: PassSearchResult | null
}): WorkbenchContextSnapshot {
  const source = params.activeSource ?? ""
  const fileName = params.activeFile || "adaptive_qec.dna"
  const compiled = params.compiled && params.compiled.sourceSha256 === sha256Hex(source) ? params.compiled : compileSource(source)
  const lines = source.split(/\r?\n/)
  const result = params.simResult?.ok ? params.simResult : null
  const noiseModel = params.noiseModel ?? "ideal"
  const noise = workbenchNoise(noiseModel)
  // Validate identity even when a caller omits the stale flag or a previous job finishes late.
  const isStale = Boolean(params.isResultStale || (result && (
    !compiled.ok ||
    result.compile.sourceSha256 !== compiled.sourceSha256 ||
    result.compile.qasmSha256 !== compiled.qasmSha256 ||
    (params.shots !== undefined && params.shots !== result.shots) ||
    (params.seed !== undefined && params.seed !== result.seed) ||
    result.noise.depolarizing1Q !== noise.depolarizing1Q ||
    result.noise.depolarizing2Q !== noise.depolarizing2Q ||
    result.noise.readoutError !== noise.readoutError
  )))
  const sim = isStale ? null : result
  const shots = params.shots ?? sim?.shots ?? 1024
  const seed = params.seed ?? sim?.seed ?? 42

  const tierRouting = classifyExecutionTier(source, {
    filename: fileName,
    shots,
    seed,
    noiseProfile: noiseModel,
    deepQecCliChecked: params.deepQecRequested,
    hardwareTrueChecked: params.hardwareRequested,
  })

  const features: DetectedAstFeature[] = []
  const [first, second] = compiled.gates
  if (compiled.numQubits === 2 && first?.op === "h" && second?.op === "cx" &&
    first.qubits[0] === second.qubits[0] && !first.condition && !second.condition &&
    compiled.gates.slice(2).every((gate) => gate.op === "measure")) {
    features.push("bell_preparation")
  }
  if (compiled.metrics.threeQubitGates > 0 || tierRouting.detectedCapabilities.hasToffoli3Q) {
    features.push("toffoli")
  }
  if (compiled.hasClassicalFeedForward || tierRouting.detectedCapabilities.hasClassicalFeedForward) {
    features.push("feedforward_if")
  }
  if (compiled.metrics.resets > 0 || tierRouting.detectedCapabilities.hasMidCircuitReset) {
    features.push("mid_circuit_reset")
  }
  if (tierRouting.detectedCapabilities.hasSubroutineDefs) {
    features.push("custom_def")
  }
  const code = source.replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "")
  if (/\b(?:zcheck|measure_xzzx|syndrome|encode_513|steane|shor)\b/i.test(code)) {
    features.push("stabilizer_cycle")
  }
  if (compiled.gates.some((g) => g.params.length > 0)) {
    features.push("variational_angles")
  }

  const diagnostics: WorkbenchDiagnosticSnapshot[] = compiled.diagnostics.map((d) => ({
    line: d.line,
    code: classifyDiagnosticCode(d.message, compiled.language),
    message: d.message,
    snippet: (lines[Math.max(0, d.line - 1)] ?? "").trim().slice(0, 120),
  }))

  let passSearchWinner: WorkbenchContextSnapshot["simulation"]["passSearchWinner"] = null
  if (compiled.ok && compiled.gates.length <= 400) {
    const search = params.passSearch === undefined ? searchPassOrderings(source) : params.passSearch
    if (search?.ok && search.baseline && search.best) {
      const bFit = search.baseline.fitness
      const wFit = search.best.fitness
      const deltaPct = bFit > 0 ? Number((((bFit - wFit) / bFit) * 100).toFixed(2)) : 0
      const eqClass =
        search.cptpEquivalence?.classification ??
        search.equivalence?.classification ??
        (search.localWindowVerification?.all_windows_verified ? "LOCAL_WINDOW_EQUIVALENT" : "UNVERIFIED-EQUIVALENCE")
      passSearchWinner = {
        sequence: [...search.best.passes],
        baselineDepth: search.baseline.metrics.depth,
        bestDepth: search.best.metrics.depth,
        baseline2Q: search.baseline.metrics.twoQubitGates,
        best2Q: search.best.metrics.twoQubitGates,
        fitnessDeltaPct: Math.max(0, deltaPct),
        equivalenceClass: eqClass,
        maxDeltaU: search.cptpEquivalence?.max_delta_choi ?? search.equivalence?.maxDeviation ?? null,
        merkleRoot: search.localWindowVerification?.certificates_merkle_root ?? null,
        rewriteCount: search.localWindowVerification?.rewrite_count ?? 0,
      }
    }
  }

  const topBitstrings =
    sim
      ? sim.topOutcomes.slice(0, 5).map((o) => ({
          bitstring: o.bitstring,
          count: o.count,
          probability: o.observedProb,
        }))
      : []

  return {
    fileName,
    language: compiled.language,
    programName: compiled.programName,
    sourceSha256: compiled.sourceSha256,
    qasmSha256: compiled.qasmSha256,
    astSummary: {
      parseSuccess: compiled.ok,
      qubitCount: compiled.ok ? compiled.numQubits : tierRouting.detectedCapabilities.estimatedQubits,
      gateCounts: {
        n1q: compiled.metrics.oneQubitGates,
        n2q: compiled.metrics.twoQubitGates,
        n3q: compiled.metrics.threeQubitGates,
        midMeas: compiled.metrics.hasMidCircuitMeasurement ? compiled.metrics.measurements : 0,
        measurements: compiled.metrics.measurements,
        resets: compiled.metrics.resets,
        totalOps: compiled.metrics.totalOps,
        depth: compiled.metrics.depth,
      },
      detectedFeatures: features,
      genesOrSubroutines: extractSubroutineNames(code, compiled.language),
    },
    diagnostics,
    tierRouting,
    simulation: {
      hasResult: Boolean(sim),
      isStale,
      noiseModel,
      shots,
      seed,
      topBitstrings,
      entropyBits: sim?.shannonEntropyBits ?? 0,
      passSearchWinner,
      receiptSha256: sim ? params.receiptSha256 ?? sim.receipt?.receipt_sha256 ?? null : null,
    },
  }
}

export function formatWorkbenchSnapshotForPrompt(ctx: WorkbenchContextSnapshot): string {
  const sim = ctx.simulation
  const fresh = sim.hasResult && !sim.isStale
  const settings = `noise=${sim.noiseModel} · shots=${sim.shots} · seed=${sim.seed}`
  const state = sim.isStale ? "STALE" : fresh ? "FRESH (SIMULATED, hardware=false)" : "NO RESULT"
  const observations = fresh
    ? ` · entropy=${sim.entropyBits} bits · top={${sim.topBitstrings
        .map((b) => `|${b.bitstring}⟩:${b.count} (${(b.probability * 100).toFixed(1)}%)`)
        .join(", ")}}`
    : " · current settings only, no current histogram or receipt"
  const winner = ctx.simulation.passSearchWinner
  return [
    `[Live Workbench Telemetry Snapshot · ${ctx.fileName} (${ctx.language.toUpperCase()})]:`,
    `  Parse OK: ${ctx.astSummary.parseSuccess} · Program: ${ctx.programName} · Qubits: ${ctx.astSummary.qubitCount} · Execution Plane: ${ctx.tierRouting.plane}`,
    `  Gate Counts: depth=${ctx.astSummary.gateCounts.depth}, 1Q=${ctx.astSummary.gateCounts.n1q}, 2Q=${ctx.astSummary.gateCounts.n2q}, 3Q=${ctx.astSummary.gateCounts.n3q}, resets=${ctx.astSummary.gateCounts.resets}, meas=${ctx.astSummary.gateCounts.measurements}`,
    `  Detected AST Features: ${ctx.astSummary.detectedFeatures.join(", ") || "none detected"}`,
    ...(ctx.diagnostics.length > 0
      ? [`  Active Compiler Diagnostics: ${ctx.diagnostics.map((d) => `L${d.line} [${d.code}]: ${d.message}`).join(" | ")}`]
      : []),
    ...(winner
      ? [
          `  Seeded Pass-Search Winner: [${winner.sequence.join(" -> ") || "identity"}] · depth ${winner.baselineDepth} -> ${winner.bestDepth} · 2Q ${winner.baseline2Q} -> ${winner.best2Q} (${winner.fitnessDeltaPct}% fitness reduction) · ${winner.equivalenceClass} (${winner.rewriteCount} rewrites)`,
        ]
      : []),
    `  Simulation State: ${state} · ${settings}${observations}`,
  ].join("\n")
}

/** Use bounded circuit terms for external searches, never arbitrary file names or editor text. */
export function priorArtTopic(ctx: WorkbenchContextSnapshot): string {
  const { detectedFeatures, gateCounts } = ctx.astSummary
  if (detectedFeatures.includes("bell_preparation")) return "Bell state preparation"
  if (detectedFeatures.includes("feedforward_if")) {
    return detectedFeatures.includes("stabilizer_cycle") ? "syndrome feed-forward QEC" : "mid-circuit measurement and feed-forward"
  }
  if (gateCounts.resets) return "qubit reset and reuse"
  if (gateCounts.n3q) {
    return detectedFeatures.includes("stabilizer_cycle") ? "Toffoli syndrome correction" : "Toffoli gate decomposition"
  }
  if (detectedFeatures.includes("variational_angles")) return "parameterized rotation circuits"
  if (gateCounts.n2q) return "two-qubit gate scheduling"
  return "single-qubit gate synthesis"
}

/** Generate suggestions from the current AST and, only when matched, its simulated outcomes. */
export function generateDynamicPrompts(ctx: WorkbenchContextSnapshot): CopilotPromptChip[] {
  const chips: CopilotPromptChip[] = []

  // 1. Highest priority: Live Compiler / AST Diagnostics
  if (!ctx.astSummary.parseSuccess && ctx.diagnostics.length > 0) {
    const first = ctx.diagnostics[0]
    chips.push({
      id: "fix-ast-diagnostic",
      badge: "FIX AST",
      label: `Repair ${ctx.language === "dna-lang" ? "DNA-Lang" : "OpenQASM 3.0"} error at Line ${first.line} (${first.code})`,
      prompt:
        `Repair the ${first.code} compiler error at line ${first.line} in the active file. ` +
        "Check that the proposed edit compiles before showing the diff.",
      priority: 100,
      preferLocalEngine: true,
      testId: "copilot-starter-explain-optimize",
    })
  }

  // 2. AST-Grounded Pass-Search Optimization & Compositional / CPTP Equivalence Audit
  if (ctx.astSummary.parseSuccess) {
    const w = ctx.simulation.passSearchWinner
    const { n2q, n3q, depth } = ctx.astSummary.gateCounts

    if (w) {
      const seqLabel = w.sequence.length > 0 ? w.sequence.slice(0, 3).join(" → ") : "identity"
      const depthGain = w.baselineDepth > w.bestDepth ? `depth ${w.baselineDepth} → ${w.bestDepth}` : `depth ${depth}`
      chips.push({
        id: "audit-pass-schedule",
        badge: "OPTIMIZE & VERIFY",
        label: `Review ${seqLabel} · ${depthGain} · ${w.equivalenceClass}`,
        prompt: `Explain this circuit and optimize its gate depth. Audit the candidate schedule [${w.sequence.join(" -> ") || "identity"}] and report the scope and limits of the equivalence verdict (${w.equivalenceClass}).`,
        priority: 95,
        preferLocalEngine: true,
        testId: "copilot-starter-explain-optimize",
      })
    } else {
      chips.push({
        id: "explain-optimize-default",
        badge: "OPTIMIZE & VERIFY",
        label: `Review ${ctx.astSummary.qubitCount}Q circuit at depth ${depth} and check optimization eligibility`,
        prompt: "Explain this circuit and optimize its gate depth",
        priority: 95,
        preferLocalEngine: true,
        testId: "copilot-starter-explain-optimize",
      })
    }

    // 3. The available lowering tool compares against a specific 5Q reference implementation.
    if (n3q > 0) {
      const toffoliDecomposedCx = n3q * 6
      const effectiveDecomposed2Q = n2q + toffoliDecomposedCx
      const budget = `${n3q}× Toffoli (${toffoliDecomposedCx} Toffoli CX; ${effectiveDecomposed2Q} total 2Q)`
      const candidate = ctx.astSummary.qubitCount === 5 && n3q === 3 && ctx.astSummary.detectedFeatures.includes("stabilizer_cycle")
      chips.push({
        id: "lower-toffoli-to-dynamic-feedforward",
        badge: "DYNAMIC LOWERING",
        label: candidate ? `Replace ${budget} with feed-forward? Check the data channel` : `Review ${budget} and routing costs`,
        prompt: candidate
          ? "Compare coherent Toffoli recovery with the 5Q OpenQASM feed-forward template. Test channel equivalence on the three data qubits."
          : `Compare Heavy-Hex vs. QCCD routing costs for ${budget} in the active circuit.`,
        priority: 90,
        preferLocalEngine: true,
      })
    } else if (ctx.tierRouting.isDynamicCptp) {
      // Dynamic CPTP circuit active (e.g. Laflamme [[5,1,3]] or Dynamic AdaptiveQEC)
      chips.push({
        id: "sweep-dynamic-breakeven",
        badge: "CPTP & BREAK-EVEN",
        label: "Sweep R=1..5 syndrome rounds on a reference code against an unencoded baseline",
        prompt: "Run a multi-round QEC break-even analysis using the reference code and a duration-matched unencoded baseline.",
        priority: 88,
        preferLocalEngine: true,
      })
    } else {
      // Pure unitary circuit without Toffolis (e.g., Bell 2Q, GHZ 4Q, VQE H2, Steane 7Q): offer Laflamme [[5,1,3]] or 3Q Bit-Flip QEC
      chips.push({
        id: "upgrade-to-laflamme-or-bitflip-qec",
        badge: "NOISE & TOPOLOGY",
        label:
          ctx.astSummary.qubitCount <= 4
            ? "Test a [[5,1,3]] Laflamme example against 15 single-qubit Pauli faults"
            : "Test a 3-qubit bit-flip QEC example under depolarizing noise",
        prompt:
          ctx.astSummary.qubitCount <= 4
            ? "Synthesize a [[5,1,3]] Laflamme example and test the control and 15 single-qubit Pauli faults."
            : "Synthesize a 3-qubit bit-flip QEC example and simulate it with depolarizing noise.",
        priority: 86,
        preferLocalEngine: true,
      })
    }

    // 4. Live Histogram / Stale / Noise-Regime Specific Engineering Chip
    const sim = ctx.simulation
    if (sim.isStale) {
      const settings = `${sim.shots} shots · seed ${sim.seed} · ${sim.noiseModel}`
      const action = ctx.astSummary.qubitCount > MAX_QUBITS ? "Open CLI handoff" : "Run current circuit"
      chips.push({
        id: "refresh-stale-simulation",
        badge: "STALE BUFFER",
        label: `${action} · ${settings}`,
        prompt: `${action} with current settings (${settings}).`,
        priority: 98,
        preferLocalEngine: true,
      })
    } else if (sim.hasResult && sim.topBitstrings.length > 0) {
      const top = sim.topBitstrings[0]
      const observed = `${sim.noiseModel} · |${top.bitstring}⟩ ${top.count}/${sim.shots}`
      chips.push({
        // Preserve the legacy selector. A mode is an observation, not an error model.
        id: sim.noiseModel === "ideal" ? "stress-test-heron-qccd" : "diagnose-noisy-leakage",
        badge: "NOISE & TOPOLOGY",
        label: `${observed} · Compare Heron and QCCD to ideal (${COPILOT_COMPARISON.shots} new shots each)`,
        prompt: `Compare Heavy-Hex and QCCD routing costs and simulated distributions against ideal in a separate benchmark (${COPILOT_COMPARISON.shots} shots each, seed ${COPILOT_COMPARISON.seed}). Current observation: ${observed}.`,
        priority: 92,
        preferLocalEngine: true,
      })
    }

    const topic = priorArtTopic(ctx)
    chips.push({
      id: "research-radar-prior-art",
      badge: "PRIOR ART",
      label: `Search Zenodo & GitHub for ${ctx.astSummary.qubitCount}Q ${topic}`,
      prompt: `Find related Zenodo papers and GitHub repos for ${topic}.`,
      priority: 50,
    })
  }

  return chips.sort((a, b) => b.priority - a.priority).slice(0, 4)
}
