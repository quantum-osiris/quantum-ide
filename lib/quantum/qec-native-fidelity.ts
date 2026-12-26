/** Exact density-matrix calculation for the bounded recovery preview. Kept
 * independent of statevector trajectory sampling and all provider adapters. */
import { applyUnitaryGate, type CompiledGate } from "./engine.ts"
import type { NativeSequence } from "./native-isa.ts"

function matrix(n: number) {
  const size = 4 ** n
  return { re: new Float64Array(size), im: new Float64Array(size) }
}
type Density = ReturnType<typeof matrix>

function conjugate(rho: Density, n: number, gate: CompiledGate) {
  const d = 2 ** n
  const re = new Float64Array(d), im = new Float64Array(d)
  // Uρ by columns, then (U(Uρ)†)† by rows.
  for (const columns of [true, false]) {
    const stride = columns ? d : 1
    for (let i = 0; i < d; i++) {
      const start = columns ? i : i * d
      for (let j = 0; j < d; j++) {
        re[j] = rho.re[start + j * stride]
        im[j] = (columns ? 1 : -1) * rho.im[start + j * stride]
      }
      applyUnitaryGate(re, im, n, gate)
      for (let j = 0; j < d; j++) {
        rho.re[start + j * stride] = re[j]
        rho.im[start + j * stride] = (columns ? 1 : -1) * im[j]
      }
    }
  }
}

// Uniform random non-identity Pauli with probability p. For k-dimensional
// subsystem S this is (1-p k²/(k²-1))ρ + p k/(k²-1) I_S ⊗ Tr_S(ρ).
function depolarize(rho: Density, n: number, qubits: number[], p: number) {
  if (!p) return
  const d = 2 ** n
  const mask = qubits.reduce((bits, q) => bits | (1 << q), 0)
  const k = 2 ** qubits.length
  const scale = p * k / (k * k - 1)
  const sum = new Float64Array(d * d)
  for (const plane of [rho.re, rho.im]) {
    sum.fill(0)
    for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) {
      if (!((i ^ j) & mask)) sum[(i & ~mask) * d + (j & ~mask)] += plane[i * d + j]
    }
    for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) {
      plane[i * d + j] *= 1 - k * scale
      if (!((i ^ j) & mask)) plane[i * d + j] += scale * sum[(i & ~mask) * d + (j & ~mask)]
    }
  }
}

type Branch = { rho: Density, bits: number }
// Retain an unnormalized density per recorded bit value. The actual outcome
// and the recorded one can differ. Reset acts on the actual post-measurement state.
function measure(branch: Branch, q: number, slot: number, n: number, pm: number) {
  const d = 2 ** n
  const out = [0, 1].map(bit => ({ bits: branch.bits | (bit << slot), rho: matrix(n) }))
  for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) {
    if ((i ^ j) & (1 << q)) continue
    const actual = (i >> q) & 1
    for (let recorded = 0; recorded < 2; recorded++) {
      const weight = actual === recorded ? 1 - pm : pm
      const k = i * d + j
      out[recorded].rho.re[k] = weight * branch.rho.re[k]
      out[recorded].rho.im[k] = weight * branch.rho.im[k]
    }
  }
  return out
}

function reset(rho: Density, q: number, n: number) {
  const out = matrix(n)
  const d = 2 ** n, mask = 1 << q
  for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) {
    if ((i ^ j) & mask) continue
    const k = (i & ~mask) * d + (j & ~mask)
    out.re[k] += rho.re[i * d + j]
    out.im[k] += rho.im[i * d + j]
  }
  return out
}

type Noise = { p1: number, p2: number, pm: number }
const ideal = { p1: 0, p2: 0, pm: 0 }

/** Used only for rewrites with two measured controls and a terminal data
 * readout. Static SWAP placement is undone virtually before partial trace. */
export function dataOutput(schedule: Pick<NativeSequence, "initial" | "final" | "gates">, data: number[], noise: Noise = ideal) {
  const n = schedule.initial.length
  if (n > 5 || schedule.gates.length > 2_000 || schedule.gates.some(g => g.qubits.some(q => q >= n)))
    throw new Error("Density preview requires a compact schedule of at most five sites and 2,000 native operations.")
  const d = 2 ** n
  let branches: Branch[] = [{ rho: matrix(n), bits: 0 }]
  branches[0].rho.re[0] = 1
  // Ignore destructive terminal readout. The fidelity target is the data state.
  let end = schedule.gates.length
  while (end && schedule.gates[end - 1].op === "measure") end--
  for (const gate of schedule.gates.slice(0, end)) {
    const q = gate.qubits[0]
    if (gate.op === "measure") {
      if (branches.length >= 4) throw new Error("Expected at most two syndrome bits.")
      branches = branches.flatMap(b => measure(b, q, gate.flatClbit ?? q, n, noise.pm))
      continue
    }
    for (const branch of branches) {
      if (gate.condition?.checks.some(c => ((branch.bits >> c.bit) & 1) !== c.expected)) continue
      if (gate.op === "reset") { branch.rho = reset(branch.rho, q, n); continue }
      conjugate(branch.rho, n, gate)
      depolarize(branch.rho, n, gate.qubits, gate.qubits.length === 1 ? noise.p1 : noise.p2)
    }
  }
  const positions = data.map(q => schedule.final[q])
  const dataMask = positions.reduce((mask, q) => mask | (1 << q), 0)
  const pack = (idx: number) => positions.reduce((v, q, i) => v | (((idx >> q) & 1) << i), 0)
  const output = matrix(data.length), dataDim = 2 ** data.length
  let trace = 0
  for (const { rho } of branches) {
    for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) {
      if ((i ^ j) & ~dataMask) continue
      const k = pack(i) * dataDim + pack(j)
      output.re[k] += rho.re[i * d + j]
      output.im[k] += rho.im[i * d + j]
      if (i === j) trace += rho.re[i * d + j]
    }
  }
  if (!Number.isFinite(trace) || Math.abs(trace - 1) > 1e-9) throw new Error("Density trace check failed.")
  return output
}

function overlap(a: Density, b: Density) {
  let sum = 0
  for (let i = 0; i < a.re.length; i++) sum += a.re[i] * b.re[i] + a.im[i] * b.im[i]
  return sum
}

/** F(|ψ⟩, ρ) = ⟨ψ|ρ|ψ⟩. Decline mixed targets rather than mislabel trace overlap. */
export function logicalFidelity(reference: Density, actual: Density) {
  if (Math.abs(overlap(reference, reference) - 1) > 1e-9) return null
  const f = overlap(reference, actual)
  if (!Number.isFinite(f) || f < -1e-9 || f > 1 + 1e-9) throw new Error("Invalid logical state fidelity.")
  return Math.max(0, Math.min(1, f))
}
