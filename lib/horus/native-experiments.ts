import { jcsCanonicalize } from "../osiris/jcs.ts"
import { sweepGrid, type NoiseKey } from "../quantum/assist-noise.ts"
import { wilsonConfidenceInterval95 } from "../quantum/qec-breakeven.ts"
import type { CompileResult } from "../quantum/engine.ts"

export type NoisyPreset = Exclude<NoiseKey, "ideal">
export type LogicalReadout = { slot: number; expected: 0 | 1 }
export type ExperimentOptions = { noiseKey?: NoisyPreset; logical?: LogicalReadout }

// The user chooses the decoded bit. Syndrome-history slots and other output
// wires are marginalized, never implicitly compared against an all-zero key.
export function logicalSweep(model: NoisyPreset, seed: number, shots: number, logical: LogicalReadout, failures: number[], beforeReadout: number[]) {
  const grid = sweepGrid(model, seed)
  if (failures.length !== grid.length || beforeReadout.length !== grid.length) throw Error("Incomplete sweep.")
  const points = grid.map((point, i) => {
    const n = failures[i]
    const before = beforeReadout[i]
    if ([n,before].some(v => !Number.isInteger(v) || v < 0 || v > shots)) throw Error("Invalid failure count.")
    const ci = wilsonConfidenceInterval95(n, shots)
    const relativeToP = ci[1] < point.p ? "below" : ci[0] > point.p ? "above" : "overlap"
    return { ...point, failures: n, rate: n / shots, ci, relativeToP,
      preReadoutFailures: before, preReadoutRate: before / shots, preReadoutCi: wilsonConfidenceInterval95(before, shots) }
  })
  return {
    schema: "qal.logical-sweep.v1", tier: "[SIM]", hardware: false, model, seed, shotsPerPoint: shots,
    axis: "depolarizing2Q", estimator: "decoded-bit mismatch", interval: "Wilson 95% (pointwise)", logical, points,
  }
}

export type LogicalSweep = ReturnType<typeof logicalSweep>

export function sweepArtifacts(sweep: LogicalSweep) {
  const { logical, model, shotsPerPoint, points } = sweep
  const csv = ["preset,slot,expected,seed,p2,p1,readout,shots,failures,pL,wilson95_low,wilson95_high,relative_to_p2,pre_readout_failures,pre_readout_rate,pre_readout_low,pre_readout_high",
    ...points.map(row => [model, logical.slot, logical.expected, row.seed, row.p, row.noise.depolarizing1Q,
      row.noise.readoutError, shotsPerPoint, row.failures, row.rate, ...row.ci, row.relativeToP,
      row.preReadoutFailures, row.preReadoutRate, ...row.preReadoutCi].join(","))]
  return { "sweep.json": jcsCanonicalize(sweep), "sweep.csv": csv.join("\n") + "\n" }
}

// Rebuild the result map independently of the native worker. Each physical
// measurement creates a new Result. A copy keeps the same Result until the
// destination is overwritten, even after an ancilla has been reset.
export function adaptiveMap(ir: CompileResult) {
  const latest = new Map<number, number>()
  const results: { index: number; step: number; qubit: number; slots: number[] }[] = []
  let branches = 0, resets = 0
  ir.gates.forEach((gate, step) => {
    if (gate.op === "p" || (gate.op === "measure" && gate.condition)) {
      throw new RangeError("Adaptive QIR does not support phase gates or conditional measurements.")
    }
    if (gate.condition) {
      if (gate.condition.checks.some(c => !latest.has(c.bit))) {
        throw new RangeError("Feed-forward requires a previously measured classical slot.")
      }
      branches++
    }
    if (gate.op === "reset") resets++
    if (gate.op !== "measure") return
    const slots = [gate.flatClbit ?? gate.qubits[0], ...gate.extraFlatClbits ?? []]
    const index = results.length
    results.push({ index, step, qubit: gate.qubits[0], slots })
    for (const slot of slots) latest.set(slot, index)
  })
  const outputs = Array.from(latest, ([flatClbit, index]) => ({ flatClbit, index })).sort((a,b) => b.flatClbit - a.flatClbit)
  return { results, outputs, branches, resets }
}
