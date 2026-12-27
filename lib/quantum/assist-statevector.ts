import type { LogicalReadout } from "../horus/native-experiments.ts"
import type { StatevectorStats } from "../horus/native-contract.ts"
import { requiresTrajectories } from "../horus/native-routing.ts"
import { applyGateNoise, applyUnitaryGate, createSeededRng, MAX_QUBITS, type CompileResult, type GateOp, type NoiseConfig } from "./engine.ts"

// applyUnitaryGate deliberately ignores unknown operations. Require a reviewed
// arity for each IR opcode before using it in a verified execution.
const arity: Record<GateOp, number> = {
  h: 1, x: 1, y: 1, z: 1, s: 1, sdg: 1, t: 1, tdg: 1, sx: 1, rx: 1, ry: 1, rz: 1, p: 1,
  cx: 2, cz: 2, swap: 2, rzz: 2, ccx: 3, measure: 1, reset: 1,
}
const rotations = new Set<GateOp>(["rx", "ry", "rz", "p", "rzz"])
const MAX_WORK = 256_000_000
const YIELD_EVERY = 524_288

function plan(ir: CompileResult, shots: number, verify: boolean, noise?: NoiseConfig, repetitions = 1) {
  const n = ir.numQubits
  if (!Number.isInteger(n) || n < 1 || n > MAX_QUBITS) {
    throw new RangeError(`Statevector simulation supports at most ${MAX_QUBITS} qubits. Reduce the circuit width.`)
  }
  if (!ir.ok || ir.schedule || ir.gates.length > 8192 || !Number.isInteger(shots) || shots < 1 || shots > 4096) {
    throw new RangeError("Invalid statevector circuit or shot count.")
  }
  if (!Number.isSafeInteger(repetitions) || repetitions < 1) throw new RangeError("Invalid statevector repetition count.")
  // The Workbench caps depolarization at 0.5 and readout at 0.45. Reject
  // unsupported parameters instead of silently changing the recorded model.
  if (noise !== undefined && (!noise ||
      ![noise.depolarizing1Q, noise.depolarizing2Q].every(p => Number.isFinite(p) && p >= 0 && p <= 0.5) ||
      !Number.isFinite(noise.readoutError) || noise.readoutError < 0 || noise.readoutError > 0.45)) {
    throw new RangeError("Invalid statevector noise parameters.")
  }
  const noisy = noise && (noise.depolarizing1Q > 0 || noise.depolarizing2Q > 0 || noise.readoutError > 0)
  const measured = new Set<number>()
  let pauliWork = 0
  let classicalWork = 0
  for (const g of ir.gates) {
    if (arity[g.op] !== g.qubits.length || new Set(g.qubits).size !== g.qubits.length ||
        g.qubits.some(q => !Number.isInteger(q) || q < 0 || q >= n) ||
        g.params.length !== (rotations.has(g.op) ? 1 : 0) || !g.params.every(Number.isFinite)) {
      throw new RangeError("Unsupported or invalid statevector gate.")
    }
    if (noisy && g.op !== "measure" && g.op !== "reset" &&
        (g.qubits.length === 1 ? noise.depolarizing1Q : noise.depolarizing2Q) > 0) {
      // Worst case: a separate Pauli update on every participating wire.
      pauliWork += g.qubits.length
    }
    if (g.condition) {
      const checks = g.condition.checks
      if (!checks.length || checks.some(c => !measured.has(c.bit) || (c.expected !== 0 && c.expected !== 1))) {
        throw new RangeError("Feed-forward requires a previously measured classical slot.")
      }
      classicalWork += checks.length
    }
    if (g.op === "measure") {
      for (const bit of [g.flatClbit ?? g.qubits[0], ...g.extraFlatClbits ?? []]) {
        if (!Number.isInteger(bit) || bit < 0 || bit > 65535) throw new RangeError("Invalid classical slot.")
        measured.add(bit)
        classicalWork++
      }
    }
  }
  if (!measured.size || measured.size > 256) throw new RangeError("Statevector sampling requires 1–256 measured slots.")
  // Only ideal terminal-only measurements can use one evolution and a CDF.
  const trajectories = noisy || requiresTrajectories(ir)
  const updates = ((1 << n) * (ir.gates.length + pauliWork + 1) + classicalWork) * (trajectories ? shots : 1)
  if (updates * repetitions * (verify ? 2 : 1) > MAX_WORK) throw new RangeError("Statevector work limit exceeded. Reduce shots or circuit size.")
  return { trajectories, slots: [...measured].sort((a, b) => b - a) }
}

export function checkStatevectorBudget(ir: CompileResult, shots: number, verify: boolean, noise?: NoiseConfig, repetitions = 1): void {
  plan(ir, shots, verify, noise, repetitions)
}

function checkNorm(sum: number) {
  if (!Number.isFinite(sum) || Math.abs(sum - 1) > 1e-9) throw Error("Statevector normalization failed.")
}

// Compute both branch norms directly to avoid precision loss near p = 1.
// Reset projects exactly like measurement, then puts the selected component
// on the zero wire without modifying previous classical observations.
function project(re: Float64Array, im: Float64Array, wire: number, reset: boolean, rng: () => number) {
  const mask = 1 << wire
  let p0 = 0, p1 = 0
  for (let i = 0; i < re.length; i++) {
    const p = re[i] ** 2 + im[i] ** 2
    if (i & mask) p1 += p
    else p0 += p
  }
  checkNorm(p0 + p1)
  const bit = rng() * (p0 + p1) < p1 ? 1 : 0
  const scale = 1 / Math.sqrt(bit ? p1 : p0)
  for (let i = 0; i < re.length; i++) {
    if (i & mask) continue
    const src = bit ? i | mask : i
    const dst = reset ? i : src
    re[dst] = re[src] * scale
    im[dst] = im[src] * scale
    re[dst ^ mask] = im[dst ^ mask] = 0
  }
  return bit
}

function norm(re: Float64Array, im: Float64Array, cdf?: Float64Array) {
  let sum = 0
  for (let i = 0; i < re.length; i++) {
    sum += re[i] ** 2 + im[i] ** 2
    if (cdf) cdf[i] = sum
  }
  checkNorm(sum)
}

async function yieldToAbort(signal: AbortSignal) {
  await new Promise(resolve => setTimeout(resolve, 0))
  signal.throwIfAborted()
}

export async function runStatevector(ir: CompileResult, slots: number[], shots: number, seed: number,
  verify: boolean, signal: AbortSignal, noise?: NoiseConfig, logical?: LogicalReadout,
): Promise<{ counts: Record<string, number>; stats: StatevectorStats; preReadoutFailures?: number }> {
  signal.throwIfAborted()
  const prepared = plan(ir, shots, verify, noise)
  if (prepared.slots.length !== slots.length || prepared.slots.some((b, i) => slots[i] !== b)) {
    throw new RangeError("Statevector slots do not match the measurement map.")
  }
  const target = logical ? slots.indexOf(logical.slot) : -1
  if (logical && (target < 0 || (logical.expected !== 0 && logical.expected !== 1))) {
    throw new RangeError("Choose a measured logical slot and expected bit.")
  }
  const n = ir.numQubits, dim = 1 << n
  const re = new Float64Array(dim), im = new Float64Array(dim)
  let work = 0

  async function sample() {
    const rng = createSeededRng(seed)
    const counts: Record<string, number> = {}
    const fired = new Uint32Array(ir.gates.length)
    let preReadoutFailures = 0
    if (!prepared.trajectories) {
      re.fill(0)
      im.fill(0)
      re[0] = 1
      const wires = new Map<number, number>()
      for (const g of ir.gates) {
        if (g.op === "measure") wires.set(g.flatClbit ?? g.qubits[0], g.qubits[0])
        else applyUnitaryGate(re, im, n, g)
        work += dim
        if (work >= YIELD_EVERY) { work = 0; await yieldToAbort(signal) }
      }
      const cdf = new Float64Array(dim)
      norm(re, im, cdf)
      const masks = slots.map(bit => 1 << wires.get(bit)!)
      const key = (i: number) => masks.map(mask => i & mask ? "1" : "0").join("")
      for (let shot = 0; shot < shots; shot++) {
        const draw = rng() * cdf[dim - 1]
        let lo = 0, hi = dim - 1
        while (lo < hi) {
          const mid = (lo + hi) >>> 1
          if (draw < cdf[mid]) hi = mid
          else lo = mid + 1
        }
        const label = key(lo)
        if (logical && Number(label[target]) !== logical.expected) preReadoutFailures++
        counts[label] = (counts[label] ?? 0) + 1
      }
      if (verify) {
        const missing = new Set(Object.keys(counts))
        for (let i = 0; i < dim; i++) if (re[i] ** 2 + im[i] ** 2 > 0) missing.delete(key(i))
        if (missing.size) throw Error("Observed an unsupported statevector outcome.")
      }
    } else {
      // Store the classical register in output order, including sparse slots,
      // with later measurements replacing the contents of reused slots.
      const index = new Map(slots.map((bit, i) => [bit, i]))
      const bits = new Uint8Array(slots.length)
      for (let shot = 0; shot < shots; shot++) {
        re.fill(0)
        im.fill(0)
        re[0] = 1
        bits.fill(0)
        let projected = 0
        for (let i = 0; i < ir.gates.length; i++) {
          const g = ir.gates[i]
          work += dim + (g.condition?.checks.length ?? 0) + (g.extraFlatClbits?.length ?? 0)
          if (work >= YIELD_EVERY) { work = 0; await yieldToAbort(signal) }
          if (g.condition?.checks.some(c => bits[index.get(c.bit)!] !== c.expected)) continue
          fired[i]++
          if (g.op === "measure") {
            // One physical collapse, then one classical readout error shared
            // by every copy and all downstream feed-forward decisions.
            let bit = project(re, im, g.qubits[0], false, rng)
            // Observe the last executed writer of the decoded bit. This
            // statistic never affects the state, control flow or RNG stream.
            const dest = g.flatClbit ?? g.qubits[0]
            if (logical && (dest === logical.slot || g.extraFlatClbits?.includes(logical.slot))) projected = bit
            if (noise && noise.readoutError > 0 && rng() < noise.readoutError) bit ^= 1
            bits[index.get(dest)!] = bit
            for (const copy of g.extraFlatClbits ?? []) bits[index.get(copy)!] = bit
          } else if (g.op === "reset") project(re, im, g.qubits[0], true, rng)
          else {
            applyUnitaryGate(re, im, n, g)
            if (noise) applyGateNoise(re, im, n, g.qubits, noise, rng)
          }
        }
        norm(re, im)
        if (logical && projected !== logical.expected) preReadoutFailures++
        const label = bits.join("")
        counts[label] = (counts[label] ?? 0) + 1
      }
    }
    return { counts, fired, preReadoutFailures }
  }

  const {counts, fired, preReadoutFailures} = await sample()
  if (verify) {
    const replay = await sample()
    if (preReadoutFailures !== replay.preReadoutFailures ||
        Object.keys(counts).some(key => replay.counts[key] !== counts[key]) || fired.some((v, i) => replay.fired[i] !== v)) {
      throw Error("Statevector replay mismatch.")
    }
  }
  signal.throwIfAborted()
  const stats: StatevectorStats = {
    replayed: verify, checkedOutcomes: verify ? Object.keys(counts).length : 0, resets: [], conditions: [],
  }
  ir.gates.forEach((g, step) => {
    if (g.op === "reset") stats.resets.push({ step, qubit: g.qubits[0], firedShots: fired[step] })
    if (g.condition) stats.conditions.push({ step, firedShots: fired[step] })
  })
  return { counts, stats, ...(logical && { preReadoutFailures }) }
}
