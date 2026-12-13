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
import { applyUnitaryGate, sha256Hex } from "./engine.ts"
import { jcsSha256Hex } from "../osiris/jcs.ts"
import type { CircuitOp } from "./circuit-ops.ts"

export const MAX_UNITARY_QUBITS = 8
export const MAX_STATE_QUBITS = 12
export const MAX_CPTP_QUBITS = 6
export const MAX_LOCAL_WINDOW_QUBITS = 5
export const DEFAULT_TOLERANCE = 1e-7
export const DEFAULT_WINDOW_TOLERANCE = 1e-12

export type EquivalenceStatus = "EQUIVALENT" | "NOT_EQUIVALENT" | "UNVERIFIED"
export type EquivalenceClassification =
  | "UNITARY_EQUIVALENT"
  | "STATE-SPECIFIC AGREEMENT"
  | "CPTP_CHANNEL_EQUIVALENT"
  | "LOCAL_WINDOW_EQUIVALENT"
  | "UNVERIFIED-EQUIVALENCE"
  | "NOT_EQUIVALENT"

export interface EquivalenceVerdict {
  status: EquivalenceStatus
  classification: EquivalenceClassification
  method:
    | "unitary (all basis states)"
    | "statevector from |0…0⟩"
    | "choi_cptp_channel"
    | "compositional_local_window"
    | "none"
  maxDeviation: number | null
  reason: string
}

export interface LocalWindowCertificate {
  step_index: number
  pass_name: string
  global_qubits: number[]
  gate_span_before: [number, number]
  gate_span_after: [number, number]
  window_hash_before: string
  window_hash_after: string
  global_phase_rad: number
  max_delta_u: number
  verified: boolean
}

export interface CompositionalWindowReport {
  mode: "compositional_local_window"
  max_window_qubits: number
  rewrite_count: number
  cumulative_delta_u_upper_bound: number
  tolerance_threshold: number
  all_windows_verified: boolean
  certificates_merkle_root: string
  rewrite_certificates: LocalWindowCertificate[]
}

export interface CptpEquivalenceVerdict {
  mode: "choi_cptp_channel"
  status: EquivalenceStatus
  classification: "CPTP_CHANNEL_EQUIVALENT" | "NOT_EQUIVALENT" | "UNVERIFIED-EQUIVALENCE"
  subspace: string
  kraus_branches_ref: number
  kraus_branches_compiled: number
  completeness_residual: number
  max_delta_choi: number | null
  process_fidelity: number | null
  tolerance_threshold: number
  verified: boolean
  reason: string
}

type Split = { ok: true; unitary: CircuitOp[]; measured: number[] } | { ok: false; reason: string }

function splitTerminal(ops: readonly CircuitOp[]): Split {
  const measured = new Set<number>()
  const unitary: CircuitOp[] = []
  for (const g of ops) {
    if (g.condition) return { ok: false, reason: "circuit contains classical feed-forward conditional" }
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

// ── Compositional Local-Window Translation Validation (Scales to 64+ Qubits) ──

function normalizeFiniteZero(x: number): number {
  if (!Number.isFinite(x) || Object.is(x, -0) || Math.abs(x) === 0) return 0
  return x
}

function canonicalizeWindowSlice(ops: readonly CircuitOp[]): Array<{ op: string; qubits: number[]; params: number[] }> {
  return ops.map((g) => ({
    op: g.op,
    qubits: [...g.qubits],
    params: g.params.map((p) => normalizeFiniteZero(Number(p.toFixed(15)))),
  }))
}

/**
 * Verifies a local peephole rewrite strictly on the `k <= 5` support qubits touched by `beforeSlice`
 * and `afterSlice` (`2^k x 2^k` unitary, max `32 x 32` = 16 KB), computing Frobenius phase-aligned
 * `max |ΔU|` in `O(1)` time independent of total circuit width `n`.
 */
export function verifyLocalWindow(
  stepIndex: number,
  passName: string,
  beforeSlice: readonly CircuitOp[],
  afterSlice: readonly CircuitOp[],
  gateSpanBefore: [number, number] = [0, Math.max(0, beforeSlice.length - 1)],
  gateSpanAfter: [number, number] = [0, afterSlice.length - 1],
  tolerance = DEFAULT_WINDOW_TOLERANCE,
): LocalWindowCertificate {
  const qubitSet = new Set<number>()
  for (const op of beforeSlice) for (const q of op.qubits) qubitSet.add(q)
  for (const op of afterSlice) for (const q of op.qubits) qubitSet.add(q)
  const globalQubits = [...qubitSet].sort((a, b) => a - b)
  const k = globalQubits.length

  if (k === 0) {
    const emptyHash = jcsSha256Hex([])
    return {
      step_index: stepIndex,
      pass_name: passName,
      global_qubits: [],
      gate_span_before: gateSpanBefore,
      gate_span_after: gateSpanAfter,
      window_hash_before: emptyHash,
      window_hash_after: emptyHash,
      global_phase_rad: 0,
      max_delta_u: 0,
      verified: true,
    }
  }

  if (k > MAX_LOCAL_WINDOW_QUBITS) {
    throw new Error(`Local window exceeds ${MAX_LOCAL_WINDOW_QUBITS}-qubit bound (${k} qubits)`)
  }

  const localMap = new Map<number, number>(globalQubits.map((g, idx) => [g, idx]))
  const remap = (slice: readonly CircuitOp[]): CircuitOp[] =>
    slice.map((op) => ({
      ...op,
      qubits: op.qubits.map((q) => localMap.get(q)!),
      params: [...op.params],
    }))

  const localBefore = remap(beforeSlice)
  const localAfter = remap(afterSlice)
  const dim = 1 << k

  const colsBefore = Array.from({ length: dim }, (_, col) => evolve(localBefore, k, col))
  const colsAfter = Array.from({ length: dim }, (_, col) => evolve(localAfter, k, col))

  // Frobenius inner product Tr(U_before^\dagger U_after) to strip global phase e^{i * phi}
  let traceRe = 0
  let traceIm = 0
  for (let col = 0; col < dim; col++) {
    const bCol = colsBefore[col]
    const aCol = colsAfter[col]
    for (let row = 0; row < dim; row++) {
      // conj(b) * a = (bRe - i*bIm) * (aRe + i*aIm)
      traceRe += bCol.re[row] * aCol.re[row] + bCol.im[row] * aCol.im[row]
      traceIm += bCol.re[row] * aCol.im[row] - bCol.im[row] * aCol.re[row]
    }
  }

  const traceMag = Math.hypot(traceRe, traceIm)
  const phaseRad = traceMag > 1e-15 ? Math.atan2(traceIm, traceRe) : 0
  const cosP = Math.cos(phaseRad)
  const sinP = Math.sin(phaseRad)

  let maxDeltaU = 0
  for (let col = 0; col < dim; col++) {
    const bCol = colsBefore[col]
    const aCol = colsAfter[col]
    for (let row = 0; row < dim; row++) {
      const alignedRe = cosP * bCol.re[row] - sinP * bCol.im[row]
      const alignedIm = cosP * bCol.im[row] + sinP * bCol.re[row]
      const d = Math.hypot(aCol.re[row] - alignedRe, aCol.im[row] - alignedIm)
      if (d > maxDeltaU) maxDeltaU = d
    }
  }

  return {
    step_index: stepIndex,
    pass_name: passName,
    global_qubits: globalQubits,
    gate_span_before: gateSpanBefore,
    gate_span_after: gateSpanAfter,
    window_hash_before: jcsSha256Hex(canonicalizeWindowSlice(localBefore)),
    window_hash_after: jcsSha256Hex(canonicalizeWindowSlice(localAfter)),
    global_phase_rad: normalizeFiniteZero(Number(phaseRad.toFixed(15))),
    max_delta_u: normalizeFiniteZero(maxDeltaU),
    verified: maxDeltaU <= tolerance,
  }
}

/**
 * Computes a deterministic binary SHA-256 Merkle root over an ordered array of `LocalWindowCertificate`s.
 */
export function computeCertificatesMerkleRoot(certificates: readonly LocalWindowCertificate[]): string {
  if (certificates.length === 0) return sha256Hex("osiris.local-window.identity.v1")
  let level = certificates.map((cert) => jcsSha256Hex(cert))
  while (level.length > 1) {
    const next: string[] = []
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i]
      const right = i + 1 < level.length ? level[i + 1] : left
      next.push(sha256Hex(`${left}:${right}`))
    }
    level = next
  }
  return level[0]
}

export function buildCompositionalWindowReport(
  certificates: readonly LocalWindowCertificate[],
  tolerance = DEFAULT_WINDOW_TOLERANCE,
): CompositionalWindowReport {
  let maxWindowQubits = 0
  let cumulative = 0
  let allOk = true
  for (const c of certificates) {
    if (c.global_qubits.length > maxWindowQubits) maxWindowQubits = c.global_qubits.length
    cumulative += c.max_delta_u
    if (!c.verified) allOk = false
  }
  return {
    mode: "compositional_local_window",
    max_window_qubits: maxWindowQubits,
    rewrite_count: certificates.length,
    cumulative_delta_u_upper_bound: normalizeFiniteZero(cumulative),
    tolerance_threshold: tolerance,
    all_windows_verified: allOk,
    certificates_merkle_root: computeCertificatesMerkleRoot(certificates),
    rewrite_certificates: [...certificates],
  }
}

// ── CPTP Choi-Jamiołkowski Channel Equivalence for Dynamic Circuits ───────────

interface KrausMatrix {
  dOut: number
  dIn: number
  /** Column-major complex entries: `colsRe[col][row]`, `colsIm[col][row]` */
  colsRe: Float64Array[]
  colsIm: Float64Array[]
}

function frobeniusNormSq(k: KrausMatrix): number {
  let sum = 0
  for (let c = 0; c < k.dIn; c++) {
    const re = k.colsRe[c]
    const im = k.colsIm[c]
    for (let r = 0; r < k.dOut; r++) {
      sum += re[r] * re[r] + im[r] * im[r]
    }
  }
  return sum
}

function cloneKraus(k: KrausMatrix): KrausMatrix {
  return {
    dOut: k.dOut,
    dIn: k.dIn,
    colsRe: k.colsRe.map((col) => Float64Array.from(col)),
    colsIm: k.colsIm.map((col) => Float64Array.from(col)),
  }
}

/**
 * Extracts exact CPTP Kraus operators for a dynamic circuit containing unitary gates,
 * mid-circuit projective `measure`, active `reset`, and classical feed-forward `condition` branches.
 * When `dataQubits` is specified (e.g. `[0, 1, 2]` on a 5-qubit QEC circuit), non-data ancilla
 * qubits are initialized in `|0⟩` and traced out at completion, yielding `2^k x 2^k` logical-subspace Kraus operators.
 */
export function extractDynamicKrausOperators(
  ops: readonly CircuitOp[],
  numQubits: number,
  dataQubits?: readonly number[],
): KrausMatrix[] {
  const fullDim = 1 << numQubits
  const inputWires = dataQubits ? [...dataQubits] : Array.from({ length: numQubits }, (_, q) => q)
  const dIn = 1 << inputWires.length

  let maxSlot = numQubits - 1
  for (const g of ops) {
    if (g.flatClbit !== undefined && g.flatClbit > maxSlot) maxSlot = g.flatClbit
    if (g.condition) {
      for (const chk of g.condition.checks) {
        if (chk.bit > maxSlot) maxSlot = chk.bit
      }
    }
  }

  // Initialize root isometric matrix K_0: column `col` prepares basis state on `inputWires` and |0⟩ on ancillas
  const initRe: Float64Array[] = []
  const initIm: Float64Array[] = []
  for (let col = 0; col < dIn; col++) {
    const r = new Float64Array(fullDim)
    const im = new Float64Array(fullDim)
    let fullIdx = 0
    for (let bitPos = 0; bitPos < inputWires.length; bitPos++) {
      if ((col & (1 << bitPos)) !== 0) {
        fullIdx |= 1 << inputWires[bitPos]
      }
    }
    r[fullIdx] = 1
    initRe.push(r)
    initIm.push(im)
  }

  let branches: Array<{ k: KrausMatrix; clbits: Uint8Array }> = [
    {
      k: { dOut: fullDim, dIn, colsRe: initRe, colsIm: initIm },
      clbits: new Uint8Array(Math.max(numQubits, maxSlot + 1)),
    },
  ]

  for (const g of ops) {
    const nextBranches: Array<{ k: KrausMatrix; clbits: Uint8Array }> = []
    for (const br of branches) {
      if (g.condition) {
        let fire = true
        for (const chk of g.condition.checks) {
          if (br.clbits[chk.bit] !== chk.expected) {
            fire = false
            break
          }
        }
        if (!fire) {
          nextBranches.push(br)
          continue
        }
      }

      if (g.op === "measure") {
        const q = g.qubits[0]
        const mask = 1 << q
        const slot = g.flatClbit !== undefined ? g.flatClbit : q
        for (const outcome of [0, 1] as const) {
          const childK = cloneKraus(br.k)
          for (let c = 0; c < dIn; c++) {
            const re = childK.colsRe[c]
            const im = childK.colsIm[c]
            for (let idx = 0; idx < fullDim; idx++) {
              const bit = (idx & mask) !== 0 ? 1 : 0
              if (bit !== outcome) {
                re[idx] = 0
                im[idx] = 0
              }
            }
          }
          if (frobeniusNormSq(childK) > 1e-28) {
            const childCl = Uint8Array.from(br.clbits)
            childCl[slot] = outcome
            nextBranches.push({ k: childK, clbits: childCl })
          }
        }
      } else if (g.op === "reset") {
        const q = g.qubits[0]
        const mask = 1 << q
        // Branch 0: |0><0|_q
        const k0 = cloneKraus(br.k)
        // Branch 1: |0><1|_q
        const k1: KrausMatrix = {
          dOut: fullDim,
          dIn,
          colsRe: Array.from({ length: dIn }, () => new Float64Array(fullDim)),
          colsIm: Array.from({ length: dIn }, () => new Float64Array(fullDim)),
        }
        for (let c = 0; c < dIn; c++) {
          const re0 = k0.colsRe[c]
          const im0 = k0.colsIm[c]
          const re1 = k1.colsRe[c]
          const im1 = k1.colsIm[c]
          for (let idx = 0; idx < fullDim; idx++) {
            if ((idx & mask) !== 0) {
              const targetIdx = idx ^ mask
              re1[targetIdx] = re0[idx]
              im1[targetIdx] = im0[idx]
              re0[idx] = 0
              im0[idx] = 0
            }
          }
        }
        if (frobeniusNormSq(k0) > 1e-28) {
          nextBranches.push({ k: k0, clbits: Uint8Array.from(br.clbits) })
        }
        if (frobeniusNormSq(k1) > 1e-28) {
          nextBranches.push({ k: k1, clbits: Uint8Array.from(br.clbits) })
        }
      } else {
        for (let c = 0; c < dIn; c++) {
          applyUnitaryGate(br.k.colsRe[c], br.k.colsIm[c], numQubits, {
            op: g.op,
            qubits: g.qubits,
            params: g.params,
            column: 0,
            line: 0,
          })
        }
        nextBranches.push(br)
      }
    }
    branches = nextBranches
  }

  if (!dataQubits || dataQubits.length === numQubits) {
    return branches.map((b) => b.k)
  }

  // Partial trace over non-data ancilla wires: project onto each ancilla computational basis configuration
  const dataSet = new Set(dataQubits)
  const ancWires: number[] = []
  for (let q = 0; q < numQubits; q++) {
    if (!dataSet.has(q)) ancWires.push(q)
  }
  const dData = 1 << dataQubits.length
  const dAnc = 1 << ancWires.length
  const reducedKraus: KrausMatrix[] = []

  for (const br of branches) {
    for (let ancState = 0; ancState < dAnc; ancState++) {
      let ancMaskVal = 0
      for (let ai = 0; ai < ancWires.length; ai++) {
        if ((ancState & (1 << ai)) !== 0) ancMaskVal |= 1 << ancWires[ai]
      }
      const subK: KrausMatrix = {
        dOut: dData,
        dIn: dData,
        colsRe: Array.from({ length: dData }, () => new Float64Array(dData)),
        colsIm: Array.from({ length: dData }, () => new Float64Array(dData)),
      }
      for (let dataRow = 0; dataRow < dData; dataRow++) {
        let fullRow = ancMaskVal
        for (let di = 0; di < dataQubits.length; di++) {
          if ((dataRow & (1 << di)) !== 0) fullRow |= 1 << dataQubits[di]
        }
        for (let col = 0; col < dData; col++) {
          subK.colsRe[col][dataRow] = br.k.colsRe[col][fullRow]
          subK.colsIm[col][dataRow] = br.k.colsIm[col][fullRow]
        }
      }
      if (frobeniusNormSq(subK) > 1e-28) {
        reducedKraus.push(subK)
      }
    }
  }

  return reducedKraus
}

function computeCompletenessResidual(krausList: readonly KrausMatrix[], d: number): number {
  let maxErr = 0
  for (let r = 0; r < d; r++) {
    for (let c = 0; c < d; c++) {
      let sumRe = 0
      let sumIm = 0
      for (const K of krausList) {
        const colRRe = K.colsRe[r]
        const colRIm = K.colsIm[r]
        const colCRe = K.colsRe[c]
        const colCIm = K.colsIm[c]
        for (let k = 0; k < K.dOut; k++) {
          // (K^\dagger)_{r,k} * K_{k,c} = conj(K_{k,r}) * K_{k,c}
          sumRe += colRRe[k] * colCRe[k] + colRIm[k] * colCIm[k]
          sumIm += colRRe[k] * colCIm[k] - colRIm[k] * colCRe[k]
        }
      }
      const targetRe = r === c ? 1 : 0
      const err = Math.hypot(sumRe - targetRe, sumIm)
      if (err > maxErr) maxErr = err
    }
  }
  return maxErr
}

/**
 * Verifies exact Completely Positive Trace-Preserving (CPTP) quantum channel equivalence between
 * two dynamic circuits via Choi-Jamiołkowski matrix comparison `J(E) = \sum_m vec(K_m) vec(K_m)^\dagger`.
 */
export function checkCptpChannelEquivalence(
  a: readonly CircuitOp[],
  b: readonly CircuitOp[],
  numQubits: number,
  options: {
    dataQubits?: number[]
    tolerance?: number
    maxTotalQubits?: number
  } = {},
): CptpEquivalenceVerdict {
  const tol = options.tolerance ?? 1e-10
  const maxQ = options.maxTotalQubits ?? MAX_CPTP_QUBITS
  const subspaceLabel = options.dataQubits
    ? `logical_data_${options.dataQubits.length}q`
    : `full_register_${numQubits}q`

  if (numQubits > maxQ) {
    return {
      mode: "choi_cptp_channel",
      status: "UNVERIFIED",
      classification: "UNVERIFIED-EQUIVALENCE",
      subspace: subspaceLabel,
      kraus_branches_ref: 0,
      kraus_branches_compiled: 0,
      completeness_residual: 0,
      max_delta_choi: null,
      process_fidelity: null,
      tolerance_threshold: tol,
      verified: false,
      reason: `${numQubits} qubits exceeds the ${maxQ}-qubit exact Choi-matrix CPTP check limit`,
    }
  }

  const dSub = options.dataQubits ? 1 << options.dataQubits.length : 1 << numQubits
  // Keep Choi matrix dSub^2 x dSub^2 bounded (<= 256 x 256 when dSub <= 16, or streamed row-by-row for dSub = 32)
  const krausRef = extractDynamicKrausOperators(a, numQubits, options.dataQubits)
  const krausCmp = extractDynamicKrausOperators(b, numQubits, options.dataQubits)

  const compRef = computeCompletenessResidual(krausRef, dSub)
  const compCmp = computeCompletenessResidual(krausCmp, dSub)
  const completenessResidual = normalizeFiniteZero(Math.max(compRef, compCmp))

  const d2 = dSub * dSub
  const rowRefRe = new Float64Array(d2)
  const rowRefIm = new Float64Array(d2)
  const rowCmpRe = new Float64Array(d2)
  const rowCmpIm = new Float64Array(d2)

  let maxDeltaChoi = 0
  let traceProdRe = 0
  let normRefSq = 0
  let normCmpSq = 0

  for (let i = 0; i < d2; i++) {
    rowRefRe.fill(0)
    rowRefIm.fill(0)
    rowCmpRe.fill(0)
    rowCmpIm.fill(0)

    const r1 = i % dSub
    const c1 = (i / dSub) | 0

    for (const K of krausRef) {
      const re1 = K.colsRe[c1][r1]
      const im1 = K.colsIm[c1][r1]
      if (re1 === 0 && im1 === 0) continue
      for (let c2 = 0; c2 < dSub; c2++) {
        const colRe = K.colsRe[c2]
        const colIm = K.colsIm[c2]
        const base = c2 * dSub
        for (let r2 = 0; r2 < dSub; r2++) {
          const j = base + r2
          const re2 = colRe[r2]
          const im2 = colIm[r2]
          // (re1 + i*im1) * (re2 - i*im2)
          rowRefRe[j] += re1 * re2 + im1 * im2
          rowRefIm[j] += im1 * re2 - re1 * im2
        }
      }
    }

    for (const K of krausCmp) {
      const re1 = K.colsRe[c1][r1]
      const im1 = K.colsIm[c1][r1]
      if (re1 === 0 && im1 === 0) continue
      for (let c2 = 0; c2 < dSub; c2++) {
        const colRe = K.colsRe[c2]
        const colIm = K.colsIm[c2]
        const base = c2 * dSub
        for (let r2 = 0; r2 < dSub; r2++) {
          const j = base + r2
          const re2 = colRe[r2]
          const im2 = colIm[r2]
          rowCmpRe[j] += re1 * re2 + im1 * im2
          rowCmpIm[j] += im1 * re2 - re1 * im2
        }
      }
    }

    for (let j = 0; j < d2; j++) {
      const dRe = rowCmpRe[j] - rowRefRe[j]
      const dIm = rowCmpIm[j] - rowRefIm[j]
      const mag = Math.hypot(dRe, dIm)
      if (mag > maxDeltaChoi) maxDeltaChoi = mag
      traceProdRe += rowRefRe[j] * rowCmpRe[j] + rowRefIm[j] * rowCmpIm[j]
      normRefSq += rowRefRe[j] * rowRefRe[j] + rowRefIm[j] * rowRefIm[j]
      normCmpSq += rowCmpRe[j] * rowCmpRe[j] + rowCmpIm[j] * rowCmpIm[j]
    }
  }

  const denom = Math.sqrt(normRefSq * normCmpSq)
  const normalizedOverlap = denom > 1e-30 ? Math.min(1, Math.max(0, traceProdRe / denom)) : 0
  const ok = maxDeltaChoi <= tol && completenessResidual <= 1e-9

  return {
    mode: "choi_cptp_channel",
    status: ok ? "EQUIVALENT" : "NOT_EQUIVALENT",
    classification: ok ? "CPTP_CHANNEL_EQUIVALENT" : "NOT_EQUIVALENT",
    subspace: subspaceLabel,
    kraus_branches_ref: krausRef.length,
    kraus_branches_compiled: krausCmp.length,
    completeness_residual: completenessResidual,
    max_delta_choi: normalizeFiniteZero(maxDeltaChoi),
    process_fidelity: Number(normalizedOverlap.toFixed(12)),
    tolerance_threshold: tol,
    verified: ok,
    reason: ok
      ? `max |ΔJ| = ${maxDeltaChoi.toExponential(2)} <= ${tol} across ${krausCmp.length} Kraus branches (CPTP_CHANNEL_EQUIVALENT)`
      : `Choi matrix deviation ${maxDeltaChoi.toExponential(2)} > ${tol}`,
  }
}
