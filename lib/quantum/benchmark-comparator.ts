import { opsFromGates } from "./circuit-ops.ts"
import { checkEquivalence } from "./equivalence.ts"
import type { CompileResult, SimulationResult } from "./engine.ts"
import { checkSimulation } from "./replication-capsule.ts"

function measured(c: CompileResult) {
  const explicit = c.gates.filter(g => g.op === "measure")
  return explicit.length ? Array.from(new Set(explicit.map(g => g.qubits[0]))) :
    Array.from({ length: c.numQubits }, (_, q) => q)
}

// Histograms in both simulators index the last measurement of each qubit, q[n-1]…q[0].
// Compare only shared measured wires. The unmeasured placeholders are not observations.
function marginal(sim: SimulationResult, wires: number[]) {
  const probabilities = new Map<string, number>()
  for (const [bits, count] of Object.entries(sim.counts)) {
    const key = wires.map(q => bits[bits.length - q - 1]).join("")
    probabilities.set(key, (probabilities.get(key) ?? 0) + count / sim.shots)
  }
  return probabilities
}

const clamp = (x: number) => Math.max(0, Math.min(1, x))

function odd(sim: SimulationResult, wires: number[]) {
  let weight = 0
  for (const [key, p] of marginal(sim, wires)) {
    if (key.split("1").length % 2 === 0) weight += p
  }
  return clamp(weight)
}

function idealRelation(a: CompileResult, b: CompileResult) {
  if (a.numQubits !== b.numQubits) return "Different widths"
  if ([a,b].some(c => c.metrics.hasMidCircuitMeasurement || c.metrics.resets || c.hasClassicalFeedForward)) {
    return "Dynamic circuit · nonunitary"
  }
  if (a.qasmSha256 === b.qasmSha256) return "Identical ideal gates"
  if (a.metrics.totalOps + b.metrics.totalOps > 800) return "Unverified · gate limit"
  const verdict = checkEquivalence(opsFromGates(a.gates), opsFromGates(b.gates), a.numQubits)
  if (verdict.method === "none") return verdict.reason
  if (verdict.classification === "UNITARY_EQUIVALENT") return "Equal up to global phase"
  if (verdict.classification === "STATE-SPECIFIC AGREEMENT") return "Zero-input agreement only"
  return verdict.status === "NOT_EQUIVALENT" ? "Different ideal action" : "Unverified"
}

export function compareBenchmarks(a: SimulationResult, b: SimulationResult, syndrome?: number[]) {
  checkSimulation(a)
  checkSimulation(b)
  const right = new Set(measured(b.compile))
  const common = measured(a.compile).filter(q => right.has(q)).sort((x,y) => y - x)
  if (!common.length) throw Error("Choose circuits with at least one shared readout qubit.")
  const wires = syndrome ?? common.slice(0, 2)
  if (!wires.length || new Set(wires).size !== wires.length || wires.some(q => !common.includes(q))) {
    throw Error("Use distinct syndrome wires measured by both circuits.")
  }
  const leftP = marginal(a, common), rightP = marginal(b, common)
  let coefficient = 0, distance = 0
  const pairs = Array.from(new Set([...leftP.keys(), ...rightP.keys()]), key => {
    const left = leftP.get(key) ?? 0, right = rightP.get(key) ?? 0
    coefficient += Math.sqrt(left * right)
    distance += Math.abs(left - right)
    return { key, left, right }
  }).sort((x,y) => (y.left + y.right) - (x.left + x.right) || x.key.localeCompare(y.key))
  return {
    common,
    wires,
    parity: [odd(a, wires), odd(b, wires)],
    hellingerFidelity: clamp(coefficient ** 2),
    totalVariation: clamp(distance / 2),
    depthDelta: b.compile.metrics.depth - a.compile.metrics.depth,
    twoQubitDelta: b.compile.metrics.twoQubitGates - a.compile.metrics.twoQubitGates,
    ideal: idealRelation(a.compile, b.compile),
    outcomes: pairs.slice(0,4),
  }
}
