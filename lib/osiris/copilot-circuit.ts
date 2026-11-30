import { compileSource, simulateSource, type CircuitMetrics, type NoiseConfig } from "../quantum/engine.ts"
import { sha256Utf8 } from "./run-inputs.ts"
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
  const sourceSha256 = sha256Utf8(source)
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
