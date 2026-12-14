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

import { compileSource, type CompileResult, type SimulationResult } from "../quantum/engine.ts"
import { searchPassOrderings } from "../quantum/optimizer.ts"
import { classifyExecutionTier, type TierRoutingDecision } from "../quantum/tier-classifier.ts"

export type DetectedAstFeature =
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
}): WorkbenchContextSnapshot {
  const source = params.activeSource ?? ""
  const fileName = params.activeFile || "adaptive_qec.dna"
  const compiled = params.compiled ?? compileSource(source)
  const lines = source.split(/\r?\n/)
  const noiseModel = params.noiseModel ?? "ideal"
  const shots = params.shots ?? 1024
  const seed = params.seed ?? 42

  const tierRouting = classifyExecutionTier(source, {
    filename: fileName,
    shots,
    seed,
    noiseProfile: noiseModel,
    deepQecCliChecked: params.deepQecRequested,
    hardwareTrueChecked: params.hardwareRequested,
  })

  const features: DetectedAstFeature[] = []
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
  if (/\b(?:zcheck|measure_xzzx|syndrome|encode_513|steane|shor)\b/i.test(source)) {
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
    const search = searchPassOrderings(source)
    if (search.ok && search.baseline && search.best) {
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

  const sim = params.simResult ?? null
  const topBitstrings =
    sim && sim.ok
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
      genesOrSubroutines: extractSubroutineNames(source, compiled.language),
    },
    diagnostics,
    tierRouting,
    simulation: {
      hasResult: Boolean(sim?.ok),
      isStale: Boolean(params.isResultStale),
      noiseModel,
      shots,
      seed,
      topBitstrings,
      entropyBits: sim?.ok ? sim.shannonEntropyBits : 0,
      passSearchWinner,
      receiptSha256: params.receiptSha256 ?? sim?.receipt?.receipt_sha256 ?? null,
    },
  }
}

export function formatWorkbenchSnapshotForPrompt(ctx: WorkbenchContextSnapshot): string {
  const topOutcomesStr =
    ctx.simulation.topBitstrings.length > 0
      ? ctx.simulation.topBitstrings
          .map((b) => `|${b.bitstring}⟩:${b.count} (${(b.probability * 100).toFixed(1)}%)`)
          .join(", ")
      : "no active run"
  const winner = ctx.simulation.passSearchWinner
  return [
    `[Live Workbench Telemetry Snapshot · ${ctx.fileName} (${ctx.language.toUpperCase()})]:`,
    `  Parse OK: ${ctx.astSummary.parseSuccess} · Program: ${ctx.programName} · Qubits: ${ctx.astSummary.qubitCount} · Execution Plane: ${ctx.tierRouting.plane}`,
    `  Gate Counts: depth=${ctx.astSummary.gateCounts.depth}, 1Q=${ctx.astSummary.gateCounts.n1q}, 2Q=${ctx.astSummary.gateCounts.n2q}, 3Q=${ctx.astSummary.gateCounts.n3q}, resets=${ctx.astSummary.gateCounts.resets}, meas=${ctx.astSummary.gateCounts.measurements}`,
    `  Detected AST Features: ${ctx.astSummary.detectedFeatures.join(", ") || "basic_unitary"}`,
    ...(ctx.diagnostics.length > 0
      ? [`  Active Compiler Diagnostics: ${ctx.diagnostics.map((d) => `L${d.line} [${d.code}]: ${d.message}`).join(" | ")}`]
      : []),
    ...(winner
      ? [
          `  Seeded Pass-Search Winner: [${winner.sequence.join(" -> ") || "identity"}] · depth ${winner.baselineDepth} -> ${winner.bestDepth} · 2Q ${winner.baseline2Q} -> ${winner.best2Q} (-${winner.fitnessDeltaPct}% fitness cost) · ${winner.equivalenceClass} (${winner.rewriteCount} certified local windows)`,
        ]
      : []),
    `  Simulation State: ${ctx.simulation.isStale ? "STALE (buffer/params changed since last run)" : "FRESH"} · noise=${ctx.simulation.noiseModel} · shots=${ctx.simulation.shots} · seed=${ctx.simulation.seed} · entropy=${ctx.simulation.entropyBits} bits · top={${topOutcomesStr}}`,
  ].join("\n")
}

/**
 * Generates zero-latency, context-aware technical prompt chips anchored directly to the live
 * AST, parser diagnostics, pass-ordering winner, hardware topology overhead, and shot histogram.
 */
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
        `Repair the compiler error in ${ctx.fileName} (${ctx.diagnostics.map((d) => `Line ${d.line}: ${d.message}`).join("; ")}) ` +
        `and propose a verified patch that compiles cleanly.`,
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
      const seqLabel = w.sequence.length > 0 ? w.sequence.slice(0, 3).join(" → ") : "minimal schedule"
      const depthGain = w.baselineDepth > w.bestDepth ? `depth ${w.baselineDepth} → ${w.bestDepth}` : `depth ${depth}`
      chips.push({
        id: "audit-pass-schedule",
        badge: "OPTIMIZE & VERIFY",
        label: `Explain & optimize [${seqLabel}] (${depthGain}, ${w.equivalenceClass})`,
        prompt: `Explain this circuit and optimize its gate depth using the verified pass schedule [${w.sequence.join(" -> ") || "identity"}] in ${ctx.fileName} (${w.equivalenceClass}).`,
        priority: 95,
        preferLocalEngine: true,
        testId: "copilot-starter-explain-optimize",
      })
    } else {
      chips.push({
        id: "explain-optimize-default",
        badge: "OPTIMIZE & VERIFY",
        label: `Explain ${ctx.programName} (${ctx.astSummary.qubitCount}Q, depth ${depth}) & optimize gate schedule`,
        prompt: "Explain this circuit and optimize its gate depth",
        priority: 95,
        preferLocalEngine: true,
        testId: "copilot-starter-explain-optimize",
      })
    }

    // 3. Coherent Toffoli (ccx) -> Dynamic Mid-Circuit Feed-Forward Lowering & Choi CPTP Proof
    if (n3q > 0) {
      const toffoliDecomposedCx = n3q * 6
      const effectiveDecomposed2Q = n2q + toffoliDecomposedCx
      chips.push({
        id: "lower-toffoli-to-dynamic-feedforward",
        badge: "DYNAMIC LOWERING",
        label: `Replace ${n3q}× Toffoli (${toffoliDecomposedCx} Toffoli CX; ${effectiveDecomposed2Q} total 2Q) with dynamic mid-circuit feed-forward & prove Choi CPTP`,
        prompt:
          `Rewrite ${ctx.fileName} to replace coherent Toffoli (ccx) recovery (${toffoliDecomposedCx} Toffoli CX; ${effectiveDecomposed2Q} total 2Q) with OpenQASM 3.0 mid-circuit syndrome measurement and classical feed-forward, ` +
          `compare Heavy-Hex vs. QCCD 2Q gate savings, and verify Choi-matrix CPTP channel equivalence.`,
        priority: 90,
        preferLocalEngine: true,
      })
    } else if (ctx.tierRouting.isDynamicCptp) {
      // Dynamic CPTP circuit active (e.g. Laflamme [[5,1,3]] or Dynamic AdaptiveQEC)
      chips.push({
        id: "sweep-dynamic-breakeven",
        badge: "CPTP & BREAK-EVEN",
        label: `Sweep R=1..5 syndrome rounds under Heron r2 vs. QCCD readout noise for break-even`,
        prompt:
          `Run a multi-round QEC break-even analysis on ${ctx.fileName} (${ctx.astSummary.qubitCount}Q dynamic CPTP, ${ctx.astSummary.gateCounts.resets} resets) ` +
          `comparing logical error rate across R=1..5 rounds against an unencoded physical qubit under Heron r2 and QCCD noise.`,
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
            ? `Protect state with [[5,1,3]] Laflamme dynamic QEC (full X/Y/Z depolarizing recovery)`
            : `Add 3-qubit bit-flip QEC & benchmark Heron r2 vs. QCCD depolarizing trajectories`,
        prompt:
          ctx.astSummary.qubitCount <= 4
            ? `Upgrade ${ctx.fileName} into the [[5,1,3]] Laflamme dynamic QEC code (6Q with recycled syndrome ancilla & 15-branch feed-forward) and verify all 15 X/Y/Z single-qubit fault recoveries.`
            : "Add 3-qubit bit-flip QEC and simulate with depolarizing noise",
        priority: 86,
        preferLocalEngine: true,
      })
    }

    // 4. Live Histogram / Stale / Noise-Regime Specific Engineering Chip
    if (ctx.simulation.isStale) {
      chips.push({
        id: "refresh-stale-simulation",
        badge: "STALE BUFFER",
        label: `Benchmark Heavy-Hex vs. QCCD topology cost & refresh ${ctx.simulation.shots.toLocaleString()}-shot receipt`,
        prompt:
          `Compare Heavy-Hex SWAP routing vs. QCCD zone shuttling on the edited ${ctx.fileName} buffer ` +
          `(${ctx.astSummary.qubitCount}Q, ${n2q}× 2Q, ${n3q}× 3Q) and simulate ${ctx.simulation.shots} shots (seed ${ctx.simulation.seed}).`,
        priority: 82,
        preferLocalEngine: true,
      })
    } else if (ctx.simulation.noiseModel !== "ideal" && ctx.simulation.topBitstrings.length > 0) {
      const top = ctx.simulation.topBitstrings[0]
      const leakagePct = ((1 - top.probability) * 100).toFixed(1)
      chips.push({
        id: "diagnose-noisy-leakage",
        badge: "NOISE & TOPOLOGY",
        label: `Diagnose ${leakagePct}% non-|${top.bitstring}⟩ leakage (${ctx.simulation.noiseModel}, H=${ctx.simulation.entropyBits.toFixed(2)}b)`,
        prompt:
          `Analyze the noisy ${ctx.simulation.noiseModel} histogram of ${ctx.fileName} (dominant |${top.bitstring}⟩ at ${(top.probability * 100).toFixed(1)}%, entropy ${ctx.simulation.entropyBits} bits) ` +
          `to separate unmitigated phase-flip (Z) accumulation from mid-circuit/terminal readout confusion.`,
        priority: 81,
      })
    } else if (ctx.simulation.topBitstrings.length > 0) {
      const top = ctx.simulation.topBitstrings[0]
      chips.push({
        id: "stress-test-heron-qccd",
        badge: "NOISE & TOPOLOGY",
        label: `Compare Heavy-Hex vs. QCCD topology cost & stress-test |${top.bitstring}⟩`,
        prompt:
          `Compare post-routing Heavy-Hex (Heron r2) SWAP overhead against QCCD Trapped-Ion zone shuttling for ${ctx.fileName} ` +
          `and stress-test |${top.bitstring}⟩ survival under both noise models (seed ${ctx.simulation.seed}).`,
        priority: 79,
        preferLocalEngine: true,
      })
    }
  }

  // 5. AST-Anchored Research Radar / Prior Art Chip
  chips.push({
    id: "research-radar-prior-art",
    badge: "PRIOR ART",
    label: `Search Zenodo & GitHub for ${ctx.astSummary.qubitCount}Q ${ctx.tierRouting.isDynamicCptp ? "dynamic QEC feed-forward" : ctx.astSummary.gateCounts.n3q > 0 ? "coherent stabilizer QEC" : ctx.programName} prior art`,
    prompt:
      `Find related Zenodo papers & GitHub repos for ${ctx.fileName} ` +
      `(${ctx.astSummary.qubitCount}-qubit ${ctx.tierRouting.isDynamicCptp ? "dynamic mid-circuit syndrome feed-forward QEC" : "quantum circuit"}, ${ctx.astSummary.gateCounts.n2q}× 2Q gates).`,
    priority: 50,
  })

  return chips.sort((a, b) => b.priority - a.priority).slice(0, 4)
}
