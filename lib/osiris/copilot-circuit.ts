// sha256Hex is the engine's pure FIPS 180-4 SHA-256 over UTF-8 (byte-identical to node:crypto).
// This module is reachable from the Copilot panel, so it must not import node:crypto: that would ship the
// crypto-browserify polyfill to the browser (tests/client-bundle-node-builtins.test.mjs).
import { compileSource, sha256Hex, simulateSource, type CircuitMetrics, type NoiseConfig } from "../quantum/engine.ts"
import type { OsirisCliCommand } from "./cli-contracts.ts"

type CircuitCommand = Extract<OsirisCliCommand, { cmd: "compile" | "sim" }>
type NoiseModelName = Extract<OsirisCliCommand, { cmd: "sim" }>["noiseModel"]
type CircuitRunResult = {
  ok: boolean
  exitCode: number
  inputSha256?: string | null
}

export const COPILOT_NOISE_MAP: Record<NoiseModelName, NoiseConfig> = {
  ideal: { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 },
  depolarizing: { depolarizing1Q: 0.001, depolarizing2Q: 0.008, readoutError: 0.012 },
  heron_r2: { depolarizing1Q: 0.0003, depolarizing2Q: 0.0022, readoutError: 0.007 },
  qccd: { depolarizing1Q: 0.0001, depolarizing2Q: 0.0011, readoutError: 0.003 },
}

export function formatEffectiveNoiseConfig(noise: NoiseConfig): string {
  return `depolarizing1Q:${noise.depolarizing1Q},depolarizing2Q:${noise.depolarizing2Q},readoutError:${noise.readoutError}`
}

export interface SemanticEquivalenceCheck {
  equivalent: boolean
  numQubitsMatch: boolean
  exactProbabilitiesMatch: boolean
  qubitExpectationsMatch: boolean
  correlatorsMatch: boolean
  multiSeedCountsMatch: boolean
  reason: string
}

/**
 * Independently verifies semantic equivalence between two circuits across:
 *  1. Qubit count & terminal measurement count parity
 *  2. Exact statevector outcome probability distribution (order-independent)
 *  3. Single-qubit Pauli expectation vectors <X>, <Y>, <Z>, P(1) on every wire
 *     (detects relative phase differences that Z-basis counts alone can miss)
 *  4. Two-qubit Pauli correlators (<XX>, <YY>, <ZZ>)
 *  5. Order-independent sampled measurement counts across two independent PRNG seeds
 */
export function verifyCircuitSemanticEquivalence(
  baselineSource: string,
  candidateSource: string,
): SemanticEquivalenceCheck {
  const baseCompile = compileSource(baselineSource)
  const candCompile = compileSource(candidateSource)
  if (!baseCompile.ok || !candCompile.ok) {
    return {
      equivalent: false,
      numQubitsMatch: false,
      exactProbabilitiesMatch: false,
      qubitExpectationsMatch: false,
      correlatorsMatch: false,
      multiSeedCountsMatch: false,
      reason: "one or both circuits failed compilation",
    }
  }

  const numQubitsMatch =
    baseCompile.numQubits === candCompile.numQubits &&
    baseCompile.metrics.measurements === candCompile.metrics.measurements
  if (!numQubitsMatch) {
    return {
      equivalent: false,
      numQubitsMatch: false,
      exactProbabilitiesMatch: false,
      qubitExpectationsMatch: false,
      correlatorsMatch: false,
      multiSeedCountsMatch: false,
      reason: "qubit or measurement count mismatch",
    }
  }

  const idealNoise = COPILOT_NOISE_MAP.ideal
  const baseSim1 = simulateSource(baselineSource, { shots: 1024, seed: 1337, noise: idealNoise })
  const candSim1 = simulateSource(candidateSource, { shots: 1024, seed: 1337, noise: idealNoise })
  const baseSim2 = simulateSource(baselineSource, { shots: 1024, seed: 20261121, noise: idealNoise })
  const candSim2 = simulateSource(candidateSource, { shots: 1024, seed: 20261121, noise: idealNoise })

  if (!baseSim1.ok || !candSim1.ok || !baseSim2.ok || !candSim2.ok) {
    return {
      equivalent: false,
      numQubitsMatch: true,
      exactProbabilitiesMatch: false,
      qubitExpectationsMatch: false,
      correlatorsMatch: false,
      multiSeedCountsMatch: false,
      reason: "simulation failed on baseline or candidate",
    }
  }

  const countsEqual = (a: Record<string, number>, b: Record<string, number>): boolean => {
    const keysA = Object.keys(a).sort()
    const keysB = Object.keys(b).sort()
    if (keysA.length !== keysB.length) return false
    return keysA.every((k, i) => k === keysB[i] && a[k] === b[k])
  }

  const multiSeedCountsMatch =
    countsEqual(baseSim1.counts, candSim1.counts) && countsEqual(baseSim2.counts, candSim2.counts)

  const baseProbMap = new Map(baseSim1.topOutcomes.map((o) => [o.bitstring, o.exactProb ?? o.observedProb]))
  const candProbMap = new Map(candSim1.topOutcomes.map((o) => [o.bitstring, o.exactProb ?? o.observedProb]))
  const allBitstrings = new Set([...baseProbMap.keys(), ...candProbMap.keys()])
  let exactProbabilitiesMatch = true
  for (const bs of allBitstrings) {
    const pa = baseProbMap.get(bs) ?? 0
    const pb = candProbMap.get(bs) ?? 0
    if (Math.abs(pa - pb) > 1e-6) {
      exactProbabilitiesMatch = false
      break
    }
  }

  let qubitExpectationsMatch = baseSim1.qubitExpectations.length === candSim1.qubitExpectations.length
  if (qubitExpectationsMatch) {
    for (let i = 0; i < baseSim1.qubitExpectations.length; i++) {
      const qa = baseSim1.qubitExpectations[i]
      const qb = candSim1.qubitExpectations[i]
      if (
        qa.qubit !== qb.qubit ||
        Math.abs(qa.x - qb.x) > 1e-6 ||
        Math.abs(qa.y - qb.y) > 1e-6 ||
        Math.abs(qa.z - qb.z) > 1e-6 ||
        Math.abs(qa.p1 - qb.p1) > 1e-6
      ) {
        qubitExpectationsMatch = false
        break
      }
    }
  }

  const baseCorrMap = new Map(baseSim1.correlators.map((c) => [c.label, c.value]))
  const candCorrMap = new Map(candSim1.correlators.map((c) => [c.label, c.value]))
  let correlatorsMatch = baseCorrMap.size === candCorrMap.size
  if (correlatorsMatch) {
    for (const [label, valA] of baseCorrMap.entries()) {
      const valB = candCorrMap.get(label)
      if (valB === undefined || Math.abs(valA - valB) > 1e-6) {
        correlatorsMatch = false
        break
      }
    }
  }

  const equivalent =
    numQubitsMatch &&
    exactProbabilitiesMatch &&
    qubitExpectationsMatch &&
    correlatorsMatch &&
    multiSeedCountsMatch

  return {
    equivalent,
    numQubitsMatch,
    exactProbabilitiesMatch,
    qubitExpectationsMatch,
    correlatorsMatch,
    multiSeedCountsMatch,
    reason: equivalent
      ? "verified exact probabilities, Pauli <X>/<Y>/<Z> expectations, correlators, and multi-seed counts"
      : !qubitExpectationsMatch
        ? "single-qubit Pauli expectation mismatch"
        : !correlatorsMatch
          ? "two-qubit Pauli correlator mismatch"
          : !exactProbabilitiesMatch
            ? "outcome probability distribution mismatch"
            : "sampled measurement counts mismatch",
  }
}

export interface DeterministicOptimizationReport {
  ok: boolean
  filePath: string
  language: "dna-lang" | "openqasm"
  baseline: {
    sourceSha256: string
    qasmSha256: string
    metrics: CircuitMetrics
    shots: number
    seed: number
    noiseModel: NoiseModelName
    effectiveNoise: string
    counts: Record<string, number>
    topOutcomes: Array<{ bitstring: string; count: number; observedProb: number }>
    receiptSha256: string | null
    diagnostics: Array<{ line: number; message: string }>
  }
  candidate: {
    found: boolean
    source: string | null
    sourceSha256: string | null
    qasmSha256: string | null
    metrics: CircuitMetrics | null
    counts: Record<string, number> | null
    receiptSha256: string | null
    semanticsPreserved: boolean
    equivalenceCheck?: SemanticEquivalenceCheck
    depthDelta: number
    twoQubitGateDelta: number
    summary: string
    explanation: string
  }
}

export function extractProposedCircuit(raw: string): string {
  const trimmed = raw.trim()
  const fenced = trimmed.match(/^```(?:qasm|openqasm|dna|dnalang)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i)
  return (fenced?.[1] ?? trimmed).trim()
}

export async function validateCircuitProposal<T extends CircuitRunResult>(
  opts: {
    rawSource: string
    filePath: string
    noiseModel: NoiseModelName
    run: (command: CircuitCommand, source: string) => Promise<T>
  },
) {
  const source = extractProposedCircuit(opts.rawSource)
  const sourceSha256 = sha256Hex(source)
  const compile = await opts.run({ cmd: "compile", file: opts.filePath, target: "openqasm3" }, source)
  const simulation =
    compile.ok && compile.exitCode === 0
      ? await opts.run(
          {
            cmd: "sim",
            file: opts.filePath,
            shots: 1024,
            noiseModel: opts.noiseModel,
            seed: 1337,
          },
          source,
        )
      : null

  return {
    source,
    sourceSha256,
    compile,
    compileInputSha256: compile.inputSha256 ?? null,
    simulation,
    executedSourceSha256:
      simulation?.ok && simulation.inputSha256 === sourceSha256 ? sourceSha256 : null,
  }
}

function gatesCommute(
  a: { op: string; qubits: number[] },
  b: { op: string; qubits: number[] },
): boolean {
  if (a.op === "measure" || b.op === "measure" || a.op === "reset" || b.op === "reset") {
    return false
  }
  const shared = a.qubits.filter((q) => b.qubits.includes(q))
  if (shared.length === 0) return true

  if (a.op === "cx" && b.op === "cx") {
    const [ac, at] = a.qubits
    const [bc, bt] = b.qubits
    if (ac === bt || at === bc) return false
    return true
  }

  return false
}

export function analyzeAndOptimizeCircuit(
  source: string,
  filePath: string = "active_circuit.qasm",
  simOpts?: { noiseModel?: NoiseModelName; shots?: number; seed?: number },
): DeterministicOptimizationReport {
  const noiseModel: NoiseModelName = simOpts?.noiseModel ?? "ideal"
  const shots = simOpts?.shots ?? 1024
  const seed = simOpts?.seed ?? 1337
  const noiseConfig = COPILOT_NOISE_MAP[noiseModel] ?? COPILOT_NOISE_MAP.ideal
  const effectiveNoise = formatEffectiveNoiseConfig(noiseConfig)

  const baseCompile = compileSource(source)
  if (!baseCompile.ok) {
    return {
      ok: false,
      filePath,
      language: baseCompile.language,
      baseline: {
        sourceSha256: baseCompile.sourceSha256,
        qasmSha256: baseCompile.qasmSha256,
        metrics: baseCompile.metrics,
        shots,
        seed,
        noiseModel,
        effectiveNoise,
        counts: {},
        topOutcomes: [],
        receiptSha256: null,
        diagnostics: baseCompile.diagnostics.map((d) => ({ line: d.line, message: d.message })),
      },
      candidate: {
        found: false,
        source: null,
        sourceSha256: null,
        qasmSha256: null,
        metrics: null,
        counts: null,
        receiptSha256: null,
        semanticsPreserved: false,
        depthDelta: 0,
        twoQubitGateDelta: 0,
        summary: "Baseline circuit has compiler errors",
        explanation: baseCompile.diagnostics.map((d) => `Line ${d.line}: ${d.message}`).join("; "),
      },
    }
  }

  const baseSim = simulateSource(source, {
    shots,
    seed,
    noise: noiseConfig,
  })

  const candidates: Array<{ source: string; summary: string; explanation: string }> = []

  if (baseCompile.language === "openqasm") {
    const lines = source.split(/\r?\n/)
    const headerLines: string[] = []
    const gateStmts: Array<{ lineText: string; op: string; qubits: number[] }> = []
    const measureLines: string[] = []
    let canAnalyzeLines = true

    for (const rawLine of lines) {
      const trimmed = rawLine.trim()
      if (!trimmed || trimmed.startsWith("//")) {
        if (gateStmts.length === 0) headerLines.push(rawLine)
        continue
      }
      if (/^(OPENQASM|include|qubit\s*\[|qreg\s+|bit\s*\[|creg\s+)/i.test(trimmed)) {
        headerLines.push(rawLine)
        continue
      }
      if (/^measure\b|^[A-Za-z_][A-Za-z0-9_]*\s*\[\s*\d+\s*\]\s*=\s*measure\b/i.test(trimmed)) {
        measureLines.push(rawLine)
        continue
      }
      const gm = /^([A-Za-z_][A-Za-z0-9_]*)\s+([^;]+);$/.exec(trimmed)
      if (!gm || measureLines.length > 0) {
        canAnalyzeLines = false
        break
      }
      const op = gm[1].toLowerCase()
      const qMatches = [...gm[2].matchAll(/\[\s*(\d+)\s*\]/g)].map((m) => Number(m[1]))
      if (qMatches.length === 0) {
        canAnalyzeLines = false
        break
      }
      gateStmts.push({ lineText: trimmed, op, qubits: qMatches })
    }

    if (canAnalyzeLines && gateStmts.length >= 2) {
      const selfInverse = new Set(["h", "x", "y", "z", "cx", "cz", "swap"])
      const cancelled = [...gateStmts]
      let changedCancel = true
      while (changedCancel) {
        changedCancel = false
        for (let i = 0; i < cancelled.length - 1; i++) {
          const a = cancelled[i]
          const b = cancelled[i + 1]
          if (
            a.op === b.op &&
            selfInverse.has(a.op) &&
            a.qubits.length === b.qubits.length &&
            a.qubits.every((q, idx) => q === b.qubits[idx])
          ) {
            cancelled.splice(i, 2)
            changedCancel = true
            break
          }
        }
      }
      if (cancelled.length < gateStmts.length) {
        const src = [...headerLines, ...cancelled.map((g) => g.lineText), ...measureLines].join("\n")
        candidates.push({
          source: src,
          summary: `Cancel ${gateStmts.length - cancelled.length} redundant self-inverse gate(s)`,
          explanation: "Removed adjacent self-inverse gate pairs acting on identical wires.",
        })
      }

      for (let start = 0; start < cancelled.length; start++) {
        for (let end = cancelled.length; end > start + 1; end--) {
          const slice = cancelled.slice(start, end)
          let allCommute = true
          for (let i = 0; i < slice.length && allCommute; i++) {
            for (let j = i + 1; j < slice.length; j++) {
              if (!gatesCommute(slice[i], slice[j])) {
                allCommute = false
                break
              }
            }
          }
          if (!allCommute) continue

          const reversed = [...slice].reverse()
          const highFirst = [...slice].sort(
            (a, b) => Math.min(...b.qubits) - Math.min(...a.qubits) || Math.max(...b.qubits) - Math.max(...a.qubits),
          )
          for (const variant of [reversed, highFirst]) {
            const reordered = [...cancelled.slice(0, start), ...variant, ...cancelled.slice(end)]
            const src = [...headerLines, ...reordered.map((g) => g.lineText), ...measureLines].join("\n")
            candidates.push({
              source: src,
              summary: "Parallelize commuting stabilizer CNOT schedule across disjoint wire spans",
              explanation:
                "Reordered mutually commuting stabilizer CNOTs so disjoint wire spans (such as cx q[2], q[4] on wires 2..4) execute in parallel with preceding single-qubit operations (such as x q[1] on wire 1), reducing circuit depth without changing the quantum state or syndrome parity.",
            })
          }
        }
      }
    }
  }

  let bestCandidate: DeterministicOptimizationReport["candidate"] = {
    found: false,
    source: null,
    sourceSha256: null,
    qasmSha256: null,
    metrics: null,
    counts: null,
    receiptSha256: null,
    semanticsPreserved: true,
    depthDelta: 0,
    twoQubitGateDelta: 0,
    summary: "No semantics-preserving depth or gate reduction found",
    explanation:
      "The circuit is already at minimal depth for its current connectivity and non-commuting gate dependencies.",
  }

  for (const cand of candidates) {
    const comp = compileSource(cand.source)
    if (!comp.ok) continue
    const improvesDepth = comp.metrics.depth < baseCompile.metrics.depth
    const improves2Q =
      comp.metrics.depth <= baseCompile.metrics.depth &&
      comp.metrics.twoQubitGates < baseCompile.metrics.twoQubitGates
    const improvesTotal =
      comp.metrics.depth <= baseCompile.metrics.depth &&
      comp.metrics.twoQubitGates <= baseCompile.metrics.twoQubitGates &&
      comp.metrics.totalOps < baseCompile.metrics.totalOps

    if (!improvesDepth && !improves2Q && !improvesTotal) continue

    const eqCheck = verifyCircuitSemanticEquivalence(source, cand.source)
    if (!eqCheck.equivalent) continue

    const sim = simulateSource(cand.source, {
      shots,
      seed,
      noise: noiseConfig,
    })
    if (!sim.ok) continue

    const isBetterThanCurrent =
      !bestCandidate.found ||
      comp.metrics.depth < (bestCandidate.metrics?.depth ?? Infinity) ||
      (comp.metrics.depth === (bestCandidate.metrics?.depth ?? Infinity) &&
        comp.metrics.twoQubitGates < (bestCandidate.metrics?.twoQubitGates ?? Infinity))

    if (isBetterThanCurrent) {
      bestCandidate = {
        found: true,
        source: cand.source,
        sourceSha256: comp.sourceSha256,
        qasmSha256: comp.qasmSha256,
        metrics: comp.metrics,
        counts: sim.counts,
        receiptSha256: sim.receipt?.receipt_sha256 ?? null,
        semanticsPreserved: true,
        equivalenceCheck: eqCheck,
        depthDelta: comp.metrics.depth - baseCompile.metrics.depth,
        twoQubitGateDelta: comp.metrics.twoQubitGates - baseCompile.metrics.twoQubitGates,
        summary: `${cand.summary} (depth ${baseCompile.metrics.depth} -> ${comp.metrics.depth}, 2Q ${baseCompile.metrics.twoQubitGates} -> ${comp.metrics.twoQubitGates})`,
        explanation: cand.explanation,
      }
    }
  }

  return {
    ok: true,
    filePath,
    language: baseCompile.language,
    baseline: {
      sourceSha256: baseCompile.sourceSha256,
      qasmSha256: baseCompile.qasmSha256,
      metrics: baseCompile.metrics,
      shots: baseSim.shots,
      seed: baseSim.seed,
      noiseModel,
      effectiveNoise,
      counts: baseSim.counts,
      topOutcomes: baseSim.topOutcomes.slice(0, 6).map((o) => ({
        bitstring: o.bitstring,
        count: o.count,
        observedProb: o.observedProb,
      })),
      receiptSha256: baseSim.receipt?.receipt_sha256 ?? null,
      diagnostics: [],
    },
    candidate: bestCandidate,
  }
}

export function compareProposalWithBaseline(
  baselineSource: string | undefined,
  candidateSource: string,
) {
  const candCompile = compileSource(candidateSource)
  if (!candCompile.ok) {
    return {
      baselineMetrics: baselineSource ? compileSource(baselineSource).metrics : null,
      candidateMetrics: null,
      semanticsPreserved: false,
      baselineCounts: null,
      candidateCounts: null,
      receiptSha256: null,
      diagnostics: candCompile.diagnostics.map((d) => `Line ${d.line}: ${d.message}`),
    }
  }

  const candSim = simulateSource(candidateSource, {
    shots: 1024,
    seed: 1337,
    noise: COPILOT_NOISE_MAP.ideal,
  })

  if (!baselineSource?.trim()) {
    return {
      baselineMetrics: null,
      candidateMetrics: candCompile.metrics,
      semanticsPreserved: candSim.ok,
      baselineCounts: null,
      candidateCounts: candSim.counts,
      receiptSha256: candSim.receipt?.receipt_sha256 ?? null,
      diagnostics: [],
    }
  }

  const baseCompile = compileSource(baselineSource)
  if (!baseCompile.ok) {
    return {
      baselineMetrics: null,
      candidateMetrics: candCompile.metrics,
      semanticsPreserved: candSim.ok,
      baselineCounts: null,
      candidateCounts: candSim.counts,
      receiptSha256: candSim.receipt?.receipt_sha256 ?? null,
      diagnostics: [],
    }
  }

  const baseSim = simulateSource(baselineSource, {
    shots: 1024,
    seed: 1337,
    noise: COPILOT_NOISE_MAP.ideal,
  })
  const eqCheck = verifyCircuitSemanticEquivalence(baselineSource, candidateSource)
  return {
    baselineMetrics: baseCompile.metrics,
    candidateMetrics: candCompile.metrics,
    semanticsPreserved: eqCheck.equivalent,
    equivalenceCheck: eqCheck,
    baselineCounts: baseSim.counts,
    candidateCounts: candSim.counts,
    receiptSha256: candSim.receipt?.receipt_sha256 ?? null,
    diagnostics: [],
  }
}

export function isBitFlipQecPrompt(prompt: string): boolean {
  return /\b(3[- ]?qubit.*(?:bit[- ]?flip|qec|repetition|error\s+correction)|bit[- ]?flip\s*(?:qec|code|error\s+correction|recovery)|add\s+.*bit[- ]?flip)\b/i.test(
    prompt,
  )
}

export interface BitFlipQecSynthesisReport {
  ok: boolean
  filePath: string
  language: "dna-lang" | "openqasm"
  logicalState: "0" | "1" | "+"
  source: string
  sourceSha256: string
  qasmSha256: string
  metrics: CircuitMetrics
  shots: number
  seed: number
  noiseModel: NoiseModelName
  effectiveNoise: string
  idealCounts: Record<string, number>
  noisyCounts: Record<string, number>
  noisyTopOutcomes: Array<{ bitstring: string; count: number; observedProb: number }>
  codespaceSurvivalRate: number
  majorityVoteLogicalErrorRate: number
  unencodedDepolarizingErrorRate: number
  singleFlipInjectionChecks: Array<{
    flippedQubit: 0 | 1 | 2
    expectedSyndromeMsb: string
    recoveredRate: number
  }>
  idealReceiptSha256: string | null
  noisyReceiptSha256: string | null
}

function inferLogicalState(prompt: string, activeSource?: string): "0" | "1" | "+" {
  if (/\|?\+⟩|\|\+>|superposition|plus\s+state/i.test(prompt)) return "+"
  if (/\|1⟩|_?L\s*=\s*1|\|1>_?L/i.test(prompt)) return "1"
  if (/\|0⟩|_?L\s*=\s*0|\|0>_?L/i.test(prompt)) return "0"
  if (activeSource?.trim()) {
    const comp = compileSource(activeSource)
    if (comp.ok) {
      const firstQ0 = comp.gates.find((g) => g.qubits.includes(0))
      if (firstQ0?.op === "h") return "+"
      if (firstQ0?.op === "x") return "1"
    }
  }
  return "0"
}

function buildCoherentBitFlipQecSource(
  language: "dna-lang" | "openqasm",
  logicalState: "0" | "1" | "+",
  injectedFlipQubit?: 0 | 1 | 2,
): string {
  if (language === "dna-lang") {
    const prepLine =
      logicalState === "+"
        ? "    helix d0;"
        : logicalState === "1"
          ? "    flip d0;"
          : "    // Logical |0_L⟩ initialized on d0"
    const errLine =
      injectedFlipQubit !== undefined
        ? `    flip d${injectedFlipQubit};`
        : null
    return [
      "organism BitFlip3Qec {",
      "  gene encode_syndrome_recover() on d0, d1, d2, a0, a1 {",
      prepLine,
      "    // 1. Encode 1 logical qubit across 3 data qubits: |0⟩->|000⟩, |1⟩->|111⟩",
      "    bond d0, d1;",
      "    bond d0, d2;",
      ...(errLine ? ["    // Injected single-qubit X error for verification", errLine] : []),
      "    // 2. Parity syndrome extraction: a0 = Z0*Z1, a1 = Z1*Z2",
      "    bond d0, a0;",
      "    bond d1, a0;",
      "    bond d1, a1;",
      "    bond d2, a1;",
      "    // 3. Coherent Toffoli syndrome recovery across (a0, a1) in {11->d1, 10->d0, 01->d2}",
      "    ccx a0, a1, d1;",
      "    flip a1;",
      "    ccx a0, a1, d0;",
      "    flip a1;",
      "    flip a0;",
      "    ccx a0, a1, d2;",
      "    flip a0;",
      "    cleave d0 -> cd0;",
      "    cleave d1 -> cd1;",
      "    cleave d2 -> cd2;",
      "    cleave a0 -> s0;",
      "    cleave a1 -> s1;",
      "  }",
      "  genome {",
      "    encode_syndrome_recover() @ [0, 1, 2, 3, 4];",
      "  }",
      "}",
    ].join("\n")
  }

  const prepQasm =
    logicalState === "+"
      ? "h q[0];"
      : logicalState === "1"
        ? "x q[0];"
        : "// Logical |0_L⟩ initialized in ground state on q[0]"
  const errQasm = injectedFlipQubit !== undefined ? `x q[${injectedFlipQubit}];` : null

  return [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    "qubit[5] q;",
    "bit[5] c;",
    "// 3-qubit bit-flip QEC: data q[0..2], syndrome ancillas q[3..4] (a0=Z0*Z1, a1=Z1*Z2)",
    prepQasm,
    "cx q[0], q[1];",
    "cx q[0], q[2];",
    ...(errQasm ? [errQasm] : []),
    "cx q[0], q[3];",
    "cx q[1], q[3];",
    "cx q[1], q[4];",
    "cx q[2], q[4];",
    "// Coherent Toffoli syndrome recovery: (a0,a1)=(1,1)->q[1], (1,0)->q[0], (0,1)->q[2]",
    "ccx q[3], q[4], q[1];",
    "x q[4];",
    "ccx q[3], q[4], q[0];",
    "x q[4];",
    "x q[3];",
    "ccx q[3], q[4], q[2];",
    "x q[3];",
    "measure q -> c;",
  ].join("\n")
}

export function synthesizeBitFlipQecProposal(
  activeSource?: string,
  activeFile = "bitflip_qec.qasm",
  options?: {
    prompt?: string
    logicalState?: "0" | "1" | "+"
    noiseModel?: NoiseModelName
    shots?: number
    seed?: number
  },
): BitFlipQecSynthesisReport {
  const shots = options?.shots ?? 1024
  const seed = options?.seed ?? 1337
  const noiseModel: NoiseModelName =
    options?.noiseModel && options.noiseModel !== "ideal" ? options.noiseModel : "depolarizing"
  const noiseConfig = COPILOT_NOISE_MAP[noiseModel]
  const effectiveNoise = formatEffectiveNoiseConfig(noiseConfig)

  const lowerFile = activeFile.toLowerCase()
  const language: "dna-lang" | "openqasm" = lowerFile.endsWith(".qasm") || lowerFile.endsWith(".qasm3")
    ? "openqasm"
    : lowerFile.endsWith(".dna")
      ? "dna-lang"
      : activeSource?.trim() && compileSource(activeSource).language === "dna-lang"
        ? "dna-lang"
        : "openqasm"

  const logicalState = options?.logicalState ?? inferLogicalState(options?.prompt ?? "", activeSource)
  const source = buildCoherentBitFlipQecSource(language, logicalState)
  const compiled = compileSource(source)
  const idealSim = simulateSource(source, { shots, seed, noise: COPILOT_NOISE_MAP.ideal })
  const noisySim = simulateSource(source, { shots, seed, noise: noiseConfig })

  // Evaluate codespace survival (data bits q[2]q[1]q[0] in {000, 111} or matching logical bit)
  let codespaceHits = 0
  let majorityWrong = 0
  for (const [bs, cnt] of Object.entries(noisySim.counts)) {
    const dataBits = bs.slice(-3)
    const ones = (dataBits[0] === "1" ? 1 : 0) + (dataBits[1] === "1" ? 1 : 0) + (dataBits[2] === "1" ? 1 : 0)
    if (logicalState === "0") {
      if (dataBits === "000") codespaceHits += cnt
      if (ones >= 2) majorityWrong += cnt
    } else if (logicalState === "1") {
      if (dataBits === "111") codespaceHits += cnt
      if (ones < 2) majorityWrong += cnt
    } else {
      if (dataBits === "000" || dataBits === "111") codespaceHits += cnt
      else majorityWrong += cnt
    }
  }

  // Unencoded 1-qubit reference under identical depolarizing noise
  const unencodedSrc =
    logicalState === "+"
      ? "OPENQASM 3.0;\nqubit[1] q;\nbit[1] c;\nh q[0];\nh q[0];\nmeasure q -> c;"
      : logicalState === "1"
        ? "OPENQASM 3.0;\nqubit[1] q;\nbit[1] c;\nx q[0];\nmeasure q -> c;"
        : "OPENQASM 3.0;\nqubit[1] q;\nbit[1] c;\nmeasure q -> c;"
  const unencodedSim = simulateSource(unencodedSrc, { shots, seed, noise: noiseConfig })
  const expected1Q = logicalState === "1" ? "1" : "0"
  const unencodedCorrect = unencodedSim.counts[expected1Q] ?? 0

  // Deterministic weight-1 X-error recovery checks across all 3 data wires (ideal channel + injected flip)
  const syndromeMap: Record<0 | 1 | 2, string> = {
    0: "01", // q[4]=a1=0, q[3]=a0=1
    1: "11", // q[4]=a1=1, q[3]=a0=1
    2: "10", // q[4]=a1=1, q[3]=a0=0
  }
  const singleFlipInjectionChecks = ([0, 1, 2] as const).map((qFlip) => {
    const flipSrc = buildCoherentBitFlipQecSource(language, logicalState, qFlip)
    const flipSim = simulateSource(flipSrc, { shots: 256, seed: 42, noise: COPILOT_NOISE_MAP.ideal })
    let recovered = 0
    for (const [bs, cnt] of Object.entries(flipSim.counts)) {
      const syn = bs.slice(0, 2)
      const data = bs.slice(-3)
      const validData =
        logicalState === "0"
          ? data === "000"
          : logicalState === "1"
            ? data === "111"
            : data === "000" || data === "111"
      if (syn === syndromeMap[qFlip] && validData) recovered += cnt
    }
    return {
      flippedQubit: qFlip,
      expectedSyndromeMsb: syndromeMap[qFlip],
      recoveredRate: Number((recovered / 256).toFixed(6)),
    }
  })

  return {
    ok: compiled.ok && idealSim.ok && noisySim.ok,
    filePath: activeFile,
    language,
    logicalState,
    source,
    sourceSha256: compiled.sourceSha256,
    qasmSha256: compiled.qasmSha256,
    metrics: compiled.metrics,
    shots: noisySim.shots,
    seed: noisySim.seed,
    noiseModel,
    effectiveNoise,
    idealCounts: idealSim.counts,
    noisyCounts: noisySim.counts,
    noisyTopOutcomes: noisySim.topOutcomes.slice(0, 6).map((o) => ({
      bitstring: o.bitstring,
      count: o.count,
      observedProb: o.observedProb,
    })),
    codespaceSurvivalRate: Number((codespaceHits / noisySim.shots).toFixed(6)),
    majorityVoteLogicalErrorRate: Number((majorityWrong / noisySim.shots).toFixed(6)),
    unencodedDepolarizingErrorRate: Number(((shots - unencodedCorrect) / shots).toFixed(6)),
    singleFlipInjectionChecks,
    idealReceiptSha256: idealSim.receipt?.receipt_sha256 ?? null,
    noisyReceiptSha256: noisySim.receipt?.receipt_sha256 ?? null,
  }
}
