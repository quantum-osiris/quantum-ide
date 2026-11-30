/**
 * Equivalence check for two circuits on the same register, up to a global phase.
 *
 *   - n <= MAX_UNITARY_QUBITS (8):  full unitary comparison (all 2^n basis columns).
 *   - n <= MAX_STATE_QUBITS (12):   statevector comparison from |0…0⟩ only. This is what every
 *                                   simulation in this application starts from, but it is a weaker
 *                                   statement than unitary equality, and the method string says so.
 *   - otherwise, or with mid-circuit measurement / reset: UNVERIFIED (never assumed equivalent).
 *
 * Measurements must be terminal; the two circuits must measure the same set of qubits.
 * Erasable TypeScript, relative `.ts` imports only, so `node --test` can load it.
 */
import { applyUnitaryGate } from "./engine.ts"
import type { CircuitOp } from "./circuit-ops.ts"

export const MAX_UNITARY_QUBITS = 8
export const MAX_STATE_QUBITS = 12
export const DEFAULT_TOLERANCE = 1e-7

export type EquivalenceStatus = "EQUIVALENT" | "NOT_EQUIVALENT" | "UNVERIFIED"
export type EquivalenceClassification =
  | "UNITARY_EQUIVALENT"
  | "STATE-SPECIFIC AGREEMENT"
  | "UNVERIFIED-EQUIVALENCE"
  | "NOT_EQUIVALENT"

export interface EquivalenceVerdict {
  status: EquivalenceStatus
  classification: EquivalenceClassification
  method: "unitary (all basis states)" | "statevector from |0…0⟩" | "none"
  maxDeviation: number | null
  reason: string
}

type Split = { ok: true; unitary: CircuitOp[]; measured: number[] } | { ok: false; reason: string }

function splitTerminal(ops: readonly CircuitOp[]): Split {
  const measured = new Set<number>()
  const unitary: CircuitOp[] = []
  for (const g of ops) {
    if (g.op === "reset") return { ok: false, reason: "circuit contains reset" }
    if (g.op === "measure") {
      if (measured.has(g.qubits[0])) return { ok: false, reason: "a qubit is measured twice" }
      measured.add(g.qubits[0])
      continue
    }
    if (g.qubits.some((q) => measured.has(q))) return { ok: false, reason: "a gate acts on a qubit after it was measured" }
    unitary.push(g)
  }
  return { ok: true, unitary, measured: [...measured].sort((a, b) => a - b) }
}

function evolve(ops: readonly CircuitOp[], n: number, basisIndex: number): { re: Float64Array; im: Float64Array } {
  const dim = 1 << n
  const re = new Float64Array(dim)
  const im = new Float64Array(dim)
  re[basisIndex] = 1
  for (const g of ops) applyUnitaryGate(re, im, n, { op: g.op, qubits: g.qubits, params: g.params, column: 0, line: 0 })
  return { re, im }
}

/** Columns of each circuit's unitary (or just the |0…0⟩ column), compared under one shared global phase. */
function compareColumns(a: readonly CircuitOp[], b: readonly CircuitOp[], n: number, columns: number): number {
  const colsA: Array<{ re: Float64Array; im: Float64Array }> = []
  const colsB: Array<{ re: Float64Array; im: Float64Array }> = []
  for (let k = 0; k < columns; k++) {
    colsA.push(evolve(a, n, k))
    colsB.push(evolve(b, n, k))
  }
  // Global phase from the largest-magnitude entry of A.
  let best = -1
  let bc = 0
  let bi = 0
  for (let c = 0; c < columns; c++) {
    const { re, im } = colsA[c]
    for (let i = 0; i < re.length; i++) {
      const m = re[i] * re[i] + im[i] * im[i]
      if (m > best) {
        best = m
        bc = c
        bi = i
      }
    }
  }
  const ar = colsA[bc].re[bi]
  const ai = colsA[bc].im[bi]
  const br = colsB[bc].re[bi]
  const bim = colsB[bc].im[bi]
  const denom = ar * ar + ai * ai
  // phase = B/A
  let pr = (br * ar + bim * ai) / denom
  let pi = (bim * ar - br * ai) / denom
  const mag = Math.hypot(pr, pi)
  if (!(mag > 0)) return Number.POSITIVE_INFINITY
  pr /= mag
  pi /= mag
  let dev = Math.abs(mag - 1)
  for (let c = 0; c < columns; c++) {
    const A = colsA[c]
    const B = colsB[c]
    for (let i = 0; i < A.re.length; i++) {
      const er = B.re[i] - (pr * A.re[i] - pi * A.im[i])
      const ei = B.im[i] - (pr * A.im[i] + pi * A.re[i])
      const d = Math.hypot(er, ei)
      if (d > dev) dev = d
    }
  }
  return dev
}

export function checkEquivalence(
  a: readonly CircuitOp[],
  b: readonly CircuitOp[],
  numQubits: number,
  options: { tolerance?: number; maxUnitaryQubits?: number; maxStateQubits?: number } = {},
): EquivalenceVerdict {
  const tol = options.tolerance ?? DEFAULT_TOLERANCE
  const maxU = options.maxUnitaryQubits ?? MAX_UNITARY_QUBITS
  const maxS = options.maxStateQubits ?? MAX_STATE_QUBITS
  if (numQubits > maxS) {
    return {
      status: "UNVERIFIED",
      classification: "UNVERIFIED-EQUIVALENCE",
      method: "none",
      maxDeviation: null,
      reason: `${numQubits} qubits exceeds the ${maxS}-qubit check limit`,
    }
  }
  const sa = splitTerminal(a)
  const sb = splitTerminal(b)
  if (!sa.ok || !sb.ok) {
    return {
      status: "UNVERIFIED",
      classification: "UNVERIFIED-EQUIVALENCE",
      method: "none",
      maxDeviation: null,
      reason: `not checked: ${!sa.ok ? sa.reason : (sb as { reason: string }).reason}`,
    }
  }
  if (sa.measured.join(",") !== sb.measured.join(",")) {
    return {
      status: "NOT_EQUIVALENT",
      classification: "NOT_EQUIVALENT",
      method: "none",
      maxDeviation: null,
      reason: "the circuits measure different qubits",
    }
  }
  const unitary = numQubits <= maxU
  const dev = compareColumns(sa.unitary, sb.unitary, numQubits, unitary ? 1 << numQubits : 1)
  const method = unitary ? "unitary (all basis states)" : "statevector from |0…0⟩"
  const ok = dev < tol
  const classification: EquivalenceClassification = !ok
    ? "NOT_EQUIVALENT"
    : unitary
      ? "UNITARY_EQUIVALENT"
      : "STATE-SPECIFIC AGREEMENT"
  return {
    status: ok ? "EQUIVALENT" : "NOT_EQUIVALENT",
    classification,
    method,
    maxDeviation: dev,
    reason: ok
      ? `max |ΔU| = ${dev.toExponential(2)} < ${tol} after removing one global phase (${classification})`
      : `max deviation ${Number.isFinite(dev) ? dev.toExponential(2) : "∞"} ≥ ${tol}`,
  }
}
