/**
 * Clifford trajectories in a stabilizer tableau. The reference trajectory
 * chooses 0 at every random measurement. Each shot propagates a Pauli frame
 * relative to that trajectory, including depolarization and Pauli recovery.
 * Non-Pauli classically controlled operations change the tableau itself, so
 * those programs get an independent reference per shot.
 */
import type { CompiledGate, CompileResult, NoiseConfig, ResetEvent, SimulationResult } from "./engine.ts"

export type SimulationMode = "auto" | "statevector" | "tableau"
export const MAX_TABLEAU_QUBITS = 256

function quarterTurns(g: CompiledGate) {
  const angle = g.params[0]
  const k = Math.round(angle / (Math.PI / 2))
  // Never round a near-Clifford input into a different circuit.
  return Number.isSafeInteger(k) && angle === k * (Math.PI / 2) ? k & 3 : -1
}

function clifford(g: CompiledGate) {
  switch (g.op) {
    case "x": case "y": case "z": case "h": case "s": case "sdg": case "sx":
    case "cx": case "cz": case "swap": case "reset": case "measure": return true
    case "p": case "rx": case "ry": case "rz": case "rzz": return quarterTurns(g) >= 0
    default: return false
  }
}

export function canUseTableau(c: CompileResult): boolean {
  return c.ok && c.numQubits > 0 && c.numQubits <= MAX_TABLEAU_QUBITS && c.gates.every(clifford)
}

export function usesTableau(c: CompileResult, mode?: SimulationMode): boolean {
  return (mode === "auto" || mode === "tableau") && canUseTableau(c)
}

// Row = i^phase X^x Z^z. Each byte stores x | (z << 1), so Y = iXZ.
// Multiplication includes the sign from commuting Z on the left past X.
class Row {
  bits: Uint8Array
  phase = 0
  constructor(n: number) { this.bits = new Uint8Array(n) }

  multiply(other: Row) {
    let phase = this.phase + other.phase
    for (let i = 0; i < this.bits.length; i++) {
      phase += this.bits[i] & (other.bits[i] << 1) & 2
      this.bits[i] ^= other.bits[i]
    }
    this.phase = phase & 3
  }

  h(q: number) {
    const p = this.bits[q]
    if (p === 3) this.phase ^= 2
    this.bits[q] = (p >> 1) | ((p & 1) << 1)
  }

  s(q: number, k: number) {
    if (this.bits[q] & 1) {
      this.phase = (this.phase + k) & 3
      this.bits[q] ^= (k & 1) << 1
    }
  }

  cx(a: number, b: number) {
    this.bits[b] ^= this.bits[a] & 1
    this.bits[a] ^= this.bits[b] & 2
  }

  apply(g: CompiledGate) {
    const a = g.qubits[0], b = g.qubits[1]
    switch (g.op) {
      case "h": this.h(a); break
      case "x": this.phase ^= this.bits[a] & 2; break
      case "y": this.phase ^= (this.bits[a] ^ (this.bits[a] << 1)) & 2; break
      case "z": this.phase ^= (this.bits[a] & 1) << 1; break
      case "s": this.s(a, 1); break
      case "sdg": this.s(a, 3); break
      case "rz": case "p": this.s(a, quarterTurns(g)); break
      case "rx": case "ry": case "sx":
        if (g.op === "ry") this.s(a, 3)
        this.h(a)
        this.s(a, g.op === "sx" ? 1 : quarterTurns(g))
        this.h(a)
        if (g.op === "ry") this.s(a, 1)
        break
      case "cx": this.cx(a, b); break
      case "cz": this.h(b); this.cx(a, b); this.h(b); break
      case "swap": {
        const save = this.bits[a]
        this.bits[a] = this.bits[b]
        this.bits[b] = save
        break
      }
      case "rzz": this.cx(a, b); this.s(b, quarterTurns(g)); this.cx(a, b); break
      default: throw new Error("Unsupported tableau operation")
    }
  }
}

type Measurement = { fixed: number; flip?: Uint8Array }

class Tableau {
  readonly n: number
  readonly stabilizers: Row[]
  readonly duals: Row[]
  readonly rows: Row[]

  constructor(n: number) {
    this.n = n
    const basis = (op: number) => Array.from({ length: n }, (_, q) => {
      const row = new Row(n)
      row.bits[q] = op
      return row
    })
    this.stabilizers = basis(2)
    this.duals = basis(1)
    this.rows = [...this.stabilizers, ...this.duals]
  }

  apply(g: CompiledGate) {
    for (const row of this.rows) row.apply(g)
  }

  // When a Pauli commutes with every generator it is a product of the
  // generators selected by anticommuting duals. Their product fixes its sign.
  expectation(p: number, wires: number[]): number {
    const anti = (row: Row) => {
      let parity = 0
      for (const q of wires) {
        const v = row.bits[q]
        if (v !== 0 && v !== p) parity ^= 1
      }
      return parity
    }
    if (this.stabilizers.some(anti)) return 0
    const product = new Row(this.n)
    for (let i = 0; i < this.n; i++) if (anti(this.duals[i])) product.multiply(this.stabilizers[i])
    const phase = p === 3 ? wires.length & 3 : 0
    return product.phase === phase ? 1 : -1
  }

  measure(q: number): Measurement {
    const i = this.stabilizers.findIndex(row => row.bits[q] & 1)
    if (i === -1) return { fixed: (1 - this.expectation(2, [q])) / 2 }
    const pivot = this.stabilizers[i], dual = this.duals[i]
    for (const row of this.rows) {
      if (row !== pivot && row !== dual && (row.bits[q] & 1)) row.multiply(pivot)
    }
    dual.phase = pivot.phase
    dual.bits.set(pivot.bits)
    pivot.phase = 0
    pivot.bits.fill(0)
    pivot.bits[q] = 2
    return { fixed: 0, flip: dual.bits.slice() }
  }

  reference() {
    const all = Array.from({ length: this.n }, (_, q) => q)
    const qubitExpectations = all.map(qubit => {
      const x = this.expectation(1, [qubit]), y = this.expectation(3, [qubit]), z = this.expectation(2, [qubit])
      return { qubit, x, y, z, p1: (1-z)/2, purity: (1 + x*x + y*y + z*z)/2 }
    })
    const correlators = all.slice(0, Math.min(this.n - 1, 6)).map(q => ({
      label: `⟨Z_${q} Z_${q+1}⟩`, value: this.expectation(2, [q, q+1]),
    }))
    const xx = this.expectation(1, all), zz = this.expectation(2, all)
    if (this.n >= 2) correlators.push({label: `⟨X⊗${this.n}⟩`, value: xx}, {label: `⟨Z⊗${this.n}⟩`, value: zz})
    const yy = this.n === 2 ? this.expectation(3, all) : 0
    const bellWitness = this.n === 2 ? {
      applicable: true, xx, yy, zz, exactBellFidelity: (1 + xx - yy + zz) / 4,
      note: "Exact Bell overlap of the ideal pre-measurement stabilizer state.",
    } : null
    return { qubitExpectations, correlators, bellWitness }
  }
}

function conditionalPauli(g: CompiledGate) {
  return g.condition && (g.op === "x" || g.op === "y" || g.op === "z")
}

type Reference = Pick<SimulationResult, "qubitExpectations" | "correlators" | "bellWitness">

export function sampleTableau(c: CompileResult, shots: number, noise: NoiseConfig, rng: () => number) {
  if (!canUseTableau(c)) throw new Error("Clifford tableau requires a compiled Clifford circuit")
  const n = c.numQubits
  const gates = [...c.gates]
  if (!c.metrics.measurements) {
    for (let q = 0; q < n; q++) gates.push({op:"measure", qubits:[q], params:[], column:0, line:0})
  }
  const adaptive = gates.some(g => g.condition && !conditionalPauli(g))
  const measurement = new Map<number, Measurement>()
  const resets = new Map<number, ResetEvent & { sum: number }>()
  const reference: Reference = { qubitExpectations: [], correlators: [], bellWitness: null }
  const initial = new Tableau(n)
  // Prepare measurements in execution order. Deferring a terminal measurement
  // across gates on other wires would put its frame in the wrong basis.
  const ideal = c.metrics.hasMidCircuitMeasurement ? null : new Tableau(n)
  for (let i = 0; i < gates.length; i++) {
    const g = gates[i]
    if (g.op === "reset") resets.set(i, {
      step: i, line: g.line, qubit: g.qubits[0], firedShots: 0, sum: 0, meanPreResetP1: null, postReset: 0,
    })
    if (adaptive || conditionalPauli(g)) continue
    if (g.op === "measure" || g.op === "reset") {
      measurement.set(i, initial.measure(g.qubits[0]))
    } else {
      initial.apply(g)
      ideal?.apply(g)
    }
  }
  if (ideal) Object.assign(reference, ideal.reference())

  const counts: Record<string, number> = {}
  const cbits = new Map<number, number>()
  const reported = new Uint8Array(n)
  const frame = new Row(n)
  for (let shot = 0; shot < shots; shot++) {
    const branch = adaptive ? new Tableau(n) : null
    reported.fill(0)
    frame.bits.fill(0)
    cbits.clear()
    for (let i = 0; i < gates.length; i++) {
      const g = gates[i], q = g.qubits[0]
      if (g.condition?.checks.some(check => (cbits.get(check.bit) ?? 0) !== check.expected)) continue
      if (g.op === "measure" || g.op === "reset") {
        const {fixed, flip} = branch ? branch.measure(q) : measurement.get(i)!
        const p1 = flip ? 0.5 : fixed ^ (frame.bits[q] & 1)
        let bit = rng() < p1 ? 1 : 0
        if (flip && (frame.bits[q] & 1) !== bit) {
          // This stabilizer switches between the two post-measurement states.
          for (let j = 0; j < n; j++) frame.bits[j] ^= flip[j]
        }
        if (g.op === "reset") {
          const stat = resets.get(i)!
          stat.firedShots++
          stat.sum += p1
          frame.bits[q] ^= bit
        } else {
          if (noise.readoutError > 0 && rng() < noise.readoutError) bit ^= 1
          reported[q] = bit
          if (c.hasClassicalFeedForward) {
            cbits.set(g.flatClbit ?? q, bit)
            for (const other of g.extraFlatClbits ?? []) cbits.set(other, bit)
          }
        }
      } else {
        if (conditionalPauli(g)) frame.bits[q] ^= g.op === "x" ? 1 : g.op === "y" ? 3 : 2
        else {
          branch?.apply(g)
          frame.apply(g)
        }
        const p = g.qubits.length === 1 ? noise.depolarizing1Q : noise.depolarizing2Q / 2
        // Match the statevector engine's independent per-wire Pauli channel.
        if (p > 0) for (const wire of g.qubits) {
          const r = rng()
          if (r < p) frame.bits[wire] ^= [1, 3, 2][Math.floor((r / p) * 3)]
        }
      }
    }
    const bits = reported.reverse().join("")
    counts[bits] = (counts[bits] ?? 0) + 1
  }
  const resetEvents = Array.from(resets.values(), ({sum, ...event}) => ({
    ...event, meanPreResetP1: event.firedShots ? Number((sum / event.firedShots).toFixed(6)) : null,
  }))
  return { ...reference, counts, resetEvents }
}

/**
 * Check the support of measured Clifford outcomes independently of Stim.
 * Each random measurement admits both branches. Its pivot changes the Pauli
 * frame for later measurements. Every fixed result must then match that frame.
 * This checks *possibility* of all observed strings, not their distribution.
 */
export function checkCliffordOutcomes(c: CompileResult, outcomes: string[]) {
  if (!canUseTableau(c) || !outcomes.length) throw Error("Expected measured Clifford outcomes")
  const tableau = new Tableau(c.numQubits)
  const steps: { slot: number; fixed: number; flip?: Uint8Array }[] = []
  for (const g of c.gates) {
    if (g.condition || g.op === "reset" || g.extraFlatClbits) throw Error("Static circuit required")
    if (g.op === "measure") {
      steps.push({ slot: g.flatClbit ?? g.qubits[0], ...tableau.measure(g.qubits[0]) })
    } else {
      if (steps.length) throw Error("Final measurements required")
      tableau.apply(g)
    }
  }
  const measured = c.gates.slice(c.gates.length - steps.length).map(g => g.qubits[0])
  const slots = steps.map(s => s.slot).sort((a, b) => b - a)
  if (!slots.length || new Set(slots).size !== slots.length || new Set(measured).size !== slots.length) {
    throw Error("Distinct result slots and wires required")
  }
  // Project each pivot to a bit mask over the measured wires, in output order.
  const checks = steps.map(({ slot, fixed, flip }, i) => ({
    column: slots.indexOf(slot), fixed, mask: BigInt(1) << BigInt(i),
    pivot: flip && measured.reduce((mask, q, j) =>
      mask | (BigInt(flip[q] & 1) << BigInt(j)), BigInt(0)),
  }))
  for (const key of outcomes) {
    if (key.length !== slots.length || /[^01]/.test(key)) throw Error("Invalid measured outcome")
    let frame = BigInt(0)
    for (const { column, fixed, mask, pivot } of checks) {
      const bit = Number(key[column]) ^ Number((frame & mask) !== BigInt(0))
      if (pivot === undefined) {
        if (bit !== fixed) throw Error("Outcome violates a stabilizer constraint")
      } else if (bit) frame ^= pivot
    }
  }
  return { randomBits: steps.filter(s => s.flip).length, checkedOutcomes: outcomes.length }
}
