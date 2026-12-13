/**
 * Equivalence & Channel Verification Engine for DNA-Lang / OpenQASM 3.0 Circuits.
 *
 * Modes:
 * 1. Dense Unitary / Statevector (`checkEquivalence`):
 *    - n <= MAX_UNITARY_QUBITS (8):  full unitary comparison (all 2^n basis columns).
 *    - n <= MAX_STATE_QUBITS (12):   statevector comparison from |0…0⟩ only (explicitly labelled).
 *    - >12Q or dynamic mid-circuit ops: returns UNVERIFIED (never silently assumed equivalent).
 * 2. Compositional Local-Window Translation Validation & Independent Certificate Replay
 *    (`verifyLocalWindow`, `buildCompositionalWindowReport`, `replayLocalWindowCertificates`):
 *    - Evaluates each peephole rewrite on its k <= 5 support qubits (max 32x32 unitary).
 *    - Computes exact spectral operator norm ||ΔU_i||_op = σ_max(ΔU_i) (valid global 2^n x 2^n
 *      operator-norm bound via ||ΔU_i ⊗ I||_op = ||ΔU_i||_op and triangle inequality Σ ||ΔU_i||_op),
 *      Frobenius norm ||ΔU_i||_F, and elementwise max |ΔU_i|.
 *    - Independently replays ordered rewrite certificates from baselineOps to compiledOps and
 *      verifies causal wire/clbit commutativity, Merkle-root integrity, and final DAG isomorphism.
 * 3. CPTP Choi-Jamiołkowski & Classical-Quantum Instrument Verification
 *    (`extractDynamicKrausOperators`, `checkCptpChannelEquivalence`):
 *    - Verifies Trace Preservation (||Σ K_m† K_m - I||_max), Complete Positivity (λ_min(J) >= -tol),
 *      physical-to-logical output qubit permutation, optional classical syndrome outcome preservation
 *      (CQ instrument equivalence), and distinguishes exact entanglement/Uhlmann process fidelity
 *      from normalized Hilbert-Schmidt cosine similarity.
 *
 * Pure erasable TypeScript, relative `.ts` imports only, so `node --test` loads it directly.
 */
import { applyUnitaryGate, sha256Hex, type ClassicalCondition, type GateOp } from "./engine.ts"
import { jcsSha256Hex } from "../osiris/jcs.ts"
import { cloneOp, type CircuitOp } from "./circuit-ops.ts"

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
  | "CQ_INSTRUMENT_EQUIVALENT"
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
    | "cq_instrument_choi"
    | "compositional_local_window"
    | "none"
  maxDeviation: number | null
  reason: string
}

export interface SerializedWindowOp {
  op: GateOp
  qubits: number[]
  params: number[]
  flatClbit?: number
  condition?: ClassicalCondition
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
  /** Elementwise residual max_{r,c} |(U_after - e^{iφ} U_before)_{r,c}| */
  max_delta_u: number
  /** Exact Frobenius norm ||U_after - e^{iφ} U_before||_F on 2^k subspace */
  frobenius_delta_u?: number
  /** Exact spectral operator norm ||U_after - e^{iφ} U_before||_op = ||(ΔU ⊗ I_{2^{n-k}})||_op */
  operator_norm_delta_u?: number
  /** Serialized global-wire operations before rewrite for independent certificate replay */
  ops_before?: SerializedWindowOp[]
  /** Serialized global-wire operations after rewrite for independent certificate replay */
  ops_after?: SerializedWindowOp[]
  verified: boolean
}

export interface CompositionalWindowReport {
  mode: "compositional_local_window"
  max_window_qubits: number
  rewrite_count: number
  /** Legacy sum of elementwise max_delta_u (retained for receipt schema compatibility) */
  cumulative_delta_u_upper_bound: number
  /** Rigorous global 2^n x 2^n spectral operator-norm upper bound Σ_i ||ΔU_i||_op */
  cumulative_operator_norm_upper_bound?: number
  /** Sum of local Frobenius norms Σ_i ||ΔU_i||_F >= Σ_i ||ΔU_i||_op */
  cumulative_frobenius_upper_bound?: number
  tolerance_threshold: number
  all_windows_verified: boolean
  certificates_merkle_root: string
  rewrite_certificates: LocalWindowCertificate[]
}

export interface CertificateReplayVerdict {
  ok: boolean
  replayed_steps: number
  merkle_root_valid: boolean
  dag_isomorphic_to_compiled: boolean
  cumulative_operator_norm_upper_bound: number
  errors: string[]
}

export interface CptpEquivalenceVerdict {
  mode: "choi_cptp_channel"
  verification_kind?: "quantum_channel" | "cq_instrument"
  status: EquivalenceStatus
  classification:
    | "CPTP_CHANNEL_EQUIVALENT"
    | "CQ_INSTRUMENT_EQUIVALENT"
    | "NOT_EQUIVALENT"
    | "UNVERIFIED-EQUIVALENCE"
  subspace: string
  kraus_branches_ref: number
  kraus_branches_compiled: number
  completeness_residual: number
  complete_positivity_verified?: boolean
  min_choi_eigenvalue?: number | null
  max_delta_choi: number | null
  /** Frobenius distance ||ρ_J(E') - ρ_J(E)||_F on normalized Choi states ρ_J = J / d_in */
  choi_frobenius_distance?: number | null
  /** Upper bound d_in * sqrt(rank) * ||ρ_J(E') - ρ_J(E)||_F on diamond norm ||E' - E||_◊ */
  diamond_norm_upper_bound?: number | null
  /** Purity Tr(ρ_J(E_ref)^2) in [1/d^2, 1]; equals 1 iff E_ref is a unitary/isometric channel */
  choi_purity_ref?: number | null
  /** Normalized Hilbert-Schmidt cosine overlap Tr(J_ref† J_cmp) / (||J_ref||_F ||J_cmp||_F) */
  hilbert_schmidt_overlap?: number | null
  /**
   * True entanglement / Uhlmann process fidelity F_pro(E_ref, E_cmp) = F(ρ_J(E_ref), ρ_J(E_cmp)):
   * - Exact Tr(ρ_ref ρ_cmp) when ρ_ref is pure (unitary/isometric target channel)
   * - Exact Uhlmann fidelity (Tr sqrt(sqrt(ρ_ref) ρ_cmp sqrt(ρ_ref)))^2 when ρ_ref is mixed and d_sub^2 <= 64
   */
  process_fidelity: number | null
  tolerance_threshold: number
  verified: boolean
  reason: string
}

// ── Hermitian Linear Algebra Helpers (Pure Erasable TypeScript, Zero Dependencies) ─

/**
 * Computes all real eigenvalues of an `m x m` complex Hermitian matrix `H` (`re[r*m + c]`, `im[r*m + c]`)
 * by embedding `H` into the `2m x 2m` real symmetric matrix `[[Re(H), -Im(H)], [Im(H), Re(H)]]`
 * (whose eigenvalues appear in exact duplicate pairs) and running cyclic Jacobi rotations.
 * Fast (< 1.5 ms) and unconditionally convergent for `m <= 64` (`2m <= 128`).
 */
export function hermitianEigenvalues(re: Float64Array, im: Float64Array, m: number): Float64Array {
  if (m === 0) return new Float64Array(0)
  if (m === 1) return Float64Array.of(re[0])

  // Check if purely real symmetric (relative to matrix scale) to avoid 2x embedding when Im(H) == 0
  let maxRe = 0
  for (let i = 0; i < re.length; i++) {
    const a = Math.abs(re[i])
    if (a > maxRe) maxRe = a
  }
  let maxIm = 0
  for (let i = 0; i < im.length; i++) {
    const a = Math.abs(im[i])
    if (a > maxIm) maxIm = a
  }

  if (maxIm <= 1e-16 * Math.max(1e-300, maxRe)) {
    const eigs = realSymmetricJacobiEigenvalues(Float64Array.from(re), m)
    eigs.sort()
    return eigs
  }

  const n = 2 * m
  const sym = new Float64Array(n * n)
  for (let r = 0; r < m; r++) {
    for (let c = 0; c < m; c++) {
      const hr = re[r * m + c]
      const hi = im[r * m + c]
      // Top-left: Re(H)
      sym[r * n + c] = hr
      // Bottom-right: Re(H)
      sym[(r + m) * n + (c + m)] = hr
      // Top-right: -Im(H)
      sym[r * n + (c + m)] = -hi
      // Bottom-left: Im(H)
      sym[(r + m) * n + c] = hi
    }
  }

  const paired = realSymmetricJacobiEigenvalues(sym, n)
  paired.sort()
  const out = new Float64Array(m)
  for (let k = 0; k < m; k++) {
    out[k] = 0.5 * (paired[2 * k] + paired[2 * k + 1])
  }
  return out
}

function realSymmetricJacobiEigenvalues(a: Float64Array, n: number): Float64Array {
  let scale = 0
  for (let i = 0; i < a.length; i++) {
    const v = Math.abs(a[i])
    if (v > scale) scale = v
  }
  if (scale === 0) return new Float64Array(n)
  const offCutoff = 1e-15 * scale
  const elemCutoff = 1e-16 * scale

  const maxSweeps = 45
  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    let maxOff = 0
    for (let p = 0; p < n - 1; p++) {
      const rowP = p * n
      for (let q = p + 1; q < n; q++) {
        const v = Math.abs(a[rowP + q])
        if (v > maxOff) maxOff = v
      }
    }
    if (maxOff <= offCutoff) break

    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = a[p * n + q]
        if (Math.abs(apq) <= elemCutoff) continue
        const app = a[p * n + p]
        const aqq = a[q * n + q]
        const tau = (aqq - app) / (2 * apq)
        const t = tau >= 0 ? 1 / (tau + Math.hypot(1, tau)) : -1 / (-tau + Math.hypot(1, tau))
        const c = 1 / Math.hypot(1, t)
        const s = t * c

        a[p * n + p] = app - t * apq
        a[q * n + q] = aqq + t * apq
        a[p * n + q] = 0
        a[q * n + p] = 0

        for (let k = 0; k < n; k++) {
          if (k === p || k === q) continue
          const akp = a[k * n + p]
          const akq = a[k * n + q]
          const newKp = c * akp - s * akq
          const newKq = s * akp + c * akq
          a[k * n + p] = newKp
          a[p * n + k] = newKp
          a[k * n + q] = newKq
          a[q * n + k] = newKq
        }
      }
    }
  }

  const diag = new Float64Array(n)
  for (let i = 0; i < n; i++) diag[i] = a[i * n + i]
  return diag
}

/**
 * Real symmetric Jacobi eigendecomposition returning BOTH eigenvalues and orthonormal eigenvectors `V`
 * (`A = V diag(w) V^T`, column `j` at `V[row * n + j]`). Used for exact Uhlmann fidelity on mixed Choi states.
 */
function hermitianEigendecompose(
  re: Float64Array,
  im: Float64Array,
  m: number,
): { values: Float64Array; vecRe: Float64Array; vecIm: Float64Array } {
  // Embed Hermitian m x m into 2m x 2m real symmetric, extract orthonormal real eigenvectors,
  // and select m independent complex eigenvectors u + i v.
  const n = 2 * m
  const a = new Float64Array(n * n)
  const v = new Float64Array(n * n)
  for (let i = 0; i < n; i++) v[i * n + i] = 1

  for (let r = 0; r < m; r++) {
    for (let c = 0; c < m; c++) {
      const hr = re[r * m + c]
      const hi = im[r * m + c]
      a[r * n + c] = hr
      a[(r + m) * n + (c + m)] = hr
      a[r * n + (c + m)] = -hi
      a[(r + m) * n + c] = hi
    }
  }

  for (let sweep = 0; sweep < 50; sweep++) {
    let maxOff = 0
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        const val = Math.abs(a[p * n + q])
        if (val > maxOff) maxOff = val
      }
    }
    if (maxOff <= 1e-15) break

    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = a[p * n + q]
        if (Math.abs(apq) <= 1e-16) continue
        const app = a[p * n + p]
        const aqq = a[q * n + q]
        const tau = (aqq - app) / (2 * apq)
        const t = tau >= 0 ? 1 / (tau + Math.hypot(1, tau)) : -1 / (-tau + Math.hypot(1, tau))
        const c = 1 / Math.hypot(1, t)
        const s = t * c

        a[p * n + p] = app - t * apq
        a[q * n + q] = aqq + t * apq
        a[p * n + q] = 0
        a[q * n + p] = 0

        for (let k = 0; k < n; k++) {
          if (k !== p && k !== q) {
            const akp = a[k * n + p]
            const akq = a[k * n + q]
            a[k * n + p] = c * akp - s * akq
            a[p * n + k] = a[k * n + p]
            a[k * n + q] = s * akp + c * akq
            a[q * n + k] = a[k * n + q]
          }
          const vkp = v[k * n + p]
          const vkq = v[k * n + q]
          v[k * n + p] = c * vkp - s * vkq
          v[k * n + q] = s * vkp + c * vkq
        }
      }
    }
  }

  // Sort real eigenpairs by eigenvalue ascending and select m complex-orthogonal eigenvectors via Gram-Schmidt
  const order = Array.from({ length: n }, (_, idx) => idx).sort((i, j) => a[i * n + i] - a[j * n + j])
  const values = new Float64Array(m)
  const vecRe = new Float64Array(m * m)
  const vecIm = new Float64Array(m * m)
  let picked = 0

  for (const colIdx of order) {
    if (picked >= m) break
    const candRe = new Float64Array(m)
    const candIm = new Float64Array(m)
    for (let r = 0; r < m; r++) {
      candRe[r] = v[r * n + colIdx]
      candIm[r] = v[(r + m) * n + colIdx]
    }
    // Project out already-selected complex eigenvectors (handles duplicate pair [-v, u] = i * [u, v])
    for (let j = 0; j < picked; j++) {
      let dotRe = 0
      let dotIm = 0
      for (let r = 0; r < m; r++) {
        const vr = vecRe[r * m + j]
        const vi = vecIm[r * m + j]
        // <v_j | cand> = sum conj(v_j) * cand
        dotRe += vr * candRe[r] + vi * candIm[r]
        dotIm += vr * candIm[r] - vi * candRe[r]
      }
      for (let r = 0; r < m; r++) {
        const vr = vecRe[r * m + j]
        const vi = vecIm[r * m + j]
        candRe[r] -= dotRe * vr - dotIm * vi
        candIm[r] -= dotRe * vi + dotIm * vr
      }
    }
    let normSq = 0
    for (let r = 0; r < m; r++) normSq += candRe[r] * candRe[r] + candIm[r] * candIm[r]
    if (normSq > 1e-10) {
      const invNorm = 1 / Math.sqrt(normSq)
      values[picked] = a[colIdx * n + colIdx]
      for (let r = 0; r < m; r++) {
        vecRe[r * m + picked] = candRe[r] * invNorm
        vecIm[r * m + picked] = candIm[r] * invNorm
      }
      picked++
    }
  }

  return { values, vecRe, vecIm }
}

/**
 * Exact Uhlmann state fidelity `F(ρ, σ) = (Tr sqrt(sqrt(ρ) σ sqrt(ρ)))^2` for `m x m` density matrices.
 */
function computeUhlmannFidelity(
  rhoRe: Float64Array,
  rhoIm: Float64Array,
  sigmaRe: Float64Array,
  sigmaIm: Float64Array,
  m: number,
): number {
  const { values, vecRe, vecIm } = hermitianEigendecompose(rhoRe, rhoIm, m)
  // Build sqrt(ρ) = V diag(sqrt(max(0, λ))) V†
  const sqrtRhoRe = new Float64Array(m * m)
  const sqrtRhoIm = new Float64Array(m * m)
  for (let k = 0; k < m; k++) {
    const sLam = Math.sqrt(Math.max(0, values[k]))
    if (sLam <= 1e-15) continue
    for (let r = 0; r < m; r++) {
      const vr = vecRe[r * m + k]
      const vi = vecIm[r * m + k]
      for (let c = 0; c < m; c++) {
        const vcRe = vecRe[c * m + k]
        const vcIm = vecIm[c * m + k]
        // sLam * (vr + i*vi) * (vcRe - i*vcIm)
        sqrtRhoRe[r * m + c] += sLam * (vr * vcRe + vi * vcIm)
        sqrtRhoIm[r * m + c] += sLam * (vi * vcRe - vr * vcIm)
      }
    }
  }

  // tmp = σ * sqrt(ρ)
  const tmpRe = new Float64Array(m * m)
  const tmpIm = new Float64Array(m * m)
  for (let r = 0; r < m; r++) {
    for (let k = 0; k < m; k++) {
      const ar = sigmaRe[r * m + k]
      const ai = sigmaIm[r * m + k]
      if (ar === 0 && ai === 0) continue
      for (let c = 0; c < m; c++) {
        const br = sqrtRhoRe[k * m + c]
        const bi = sqrtRhoIm[k * m + c]
        tmpRe[r * m + c] += ar * br - ai * bi
        tmpIm[r * m + c] += ar * bi + ai * br
      }
    }
  }

  // M = sqrt(ρ) * tmp = sqrt(ρ) * σ * sqrt(ρ) (Hermitian PSD)
  const prodRe = new Float64Array(m * m)
  const prodIm = new Float64Array(m * m)
  for (let r = 0; r < m; r++) {
    for (let k = 0; k < m; k++) {
      const ar = sqrtRhoRe[r * m + k]
      const ai = sqrtRhoIm[r * m + k]
      if (ar === 0 && ai === 0) continue
      for (let c = 0; c < m; c++) {
        const br = tmpRe[k * m + c]
        const bi = tmpIm[k * m + c]
        prodRe[r * m + c] += ar * br - ai * bi
        prodIm[r * m + c] += ar * bi + ai * br
      }
    }
  }

  const eigsM = hermitianEigenvalues(prodRe, prodIm, m)
  let traceSqrt = 0
  for (let i = 0; i < m; i++) {
    traceSqrt += Math.sqrt(Math.max(0, eigsM[i]))
  }
  const fid = traceSqrt * traceSqrt
  return Math.min(1, Math.max(0, fid))
}

// ── Dense Unitary / Statevector Check (Preserves Phase 1 & Phase 2 Contracts) ──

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

function compareColumns(a: readonly CircuitOp[], b: readonly CircuitOp[], n: number, columns: number): number {
  const colsA: Array<{ re: Float64Array; im: Float64Array }> = []
  const colsB: Array<{ re: Float64Array; im: Float64Array }> = []
  for (let k = 0; k < columns; k++) {
    colsA.push(evolve(a, n, k))
    colsB.push(evolve(b, n, k))
  }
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

// ── Compositional Local-Window Translation Validation & Independent Replay ─────

function normalizeFiniteZero(x: number): number {
  if (!Number.isFinite(x) || Object.is(x, -0) || Math.abs(x) === 0) return 0
  return x
}

function serializeWindowSlice(ops: readonly CircuitOp[]): SerializedWindowOp[] {
  return ops.map((g) => ({
    op: g.op,
    qubits: [...g.qubits],
    params: g.params.map((p) => normalizeFiniteZero(Number(p.toFixed(15)))),
    ...(g.flatClbit !== undefined ? { flatClbit: g.flatClbit } : {}),
    ...(g.condition ? { condition: { expr: g.condition.expr, checks: g.condition.checks.map((c) => ({ ...c })) } } : {}),
  }))
}

function canonicalizeWindowSlice(ops: readonly CircuitOp[]): Array<{ op: string; qubits: number[]; params: number[] }> {
  return ops.map((g) => ({
    op: g.op,
    qubits: [...g.qubits],
    params: g.params.map((p) => normalizeFiniteZero(Number(p.toFixed(15)))),
  }))
}

const SUPPORTED_UNITARY_WINDOW_OPS = new Set([
  "h",
  "x",
  "y",
  "z",
  "s",
  "sdg",
  "t",
  "tdg",
  "sx",
  "rx",
  "ry",
  "rz",
  "p",
  "cx",
  "cz",
  "swap",
  "rzz",
  "ccx",
  "id",
  "barrier",
])

/**
 * Computes exact spectral operator norm `||Δ||_op = σ_max(Δ) = sqrt(λ_max(Δ† Δ))` for a `dim x dim`
 * complex matrix stored as column arrays `errRe[col][row]`, `errIm[col][row]`.
 * Scales `Δ` by `frobNorm = ||Δ||_F` before forming `G` so `Tr(G) === 1`, preserving full
 * IEEE-754 precision even when `||Δ||` is near `1e-12 .. 1e-30`.
 */
function computeSpectralOperatorNorm(
  errRe: Float64Array[],
  errIm: Float64Array[],
  dim: number,
  frobNorm: number,
): number {
  if (!(frobNorm > 0)) return 0
  const invScale = 1 / frobNorm
  // Normalized Gram matrix G = (Δ / ||Δ||_F)† (Δ / ||Δ||_F) with Tr(G) = 1
  const gramRe = new Float64Array(dim * dim)
  const gramIm = new Float64Array(dim * dim)
  for (let r = 0; r < dim; r++) {
    const colRRe = errRe[r]
    const colRIm = errIm[r]
    for (let c = r; c < dim; c++) {
      const colCRe = errRe[c]
      const colCIm = errIm[c]
      let sumRe = 0
      let sumIm = 0
      for (let k = 0; k < dim; k++) {
        const rr = colRRe[k] * invScale
        const ri = colRIm[k] * invScale
        const cr = colCRe[k] * invScale
        const ci = colCIm[k] * invScale
        // conj(Δ_{k,r}) * Δ_{k,c}
        sumRe += rr * cr + ri * ci
        sumIm += rr * ci - ri * cr
      }
      gramRe[r * dim + c] = sumRe
      gramIm[r * dim + c] = r === c ? 0 : sumIm
      if (r !== c) {
        gramRe[c * dim + r] = sumRe
        gramIm[c * dim + r] = -sumIm
      }
    }
  }
  const eigs = hermitianEigenvalues(gramRe, gramIm, dim)
  const maxLam = Math.max(0, eigs[dim - 1] ?? 0)
  return frobNorm * Math.sqrt(maxLam)
}

/**
 * Verifies a local peephole rewrite strictly on the `k <= 5` support qubits touched by `beforeSlice`
 * and `afterSlice` (`2^k x 2^k` unitary, max `32 x 32`), computing exact spectral operator norm
 * `||ΔU_i||_op = ||ΔU_i ⊗ I_{2^{n-k}}||_op`, Frobenius norm `||ΔU_i||_F`, and elementwise `max |ΔU_i|`.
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
  const hasNonUnitaryOp =
    beforeSlice.some((op) => !SUPPORTED_UNITARY_WINDOW_OPS.has(op.op)) ||
    afterSlice.some((op) => !SUPPORTED_UNITARY_WINDOW_OPS.has(op.op))

  const qubitSet = new Set<number>()
  for (const op of beforeSlice) for (const q of op.qubits) qubitSet.add(q)
  for (const op of afterSlice) for (const q of op.qubits) qubitSet.add(q)
  const globalQubits = [...qubitSet].sort((a, b) => a - b)
  const k = globalQubits.length

  if (hasNonUnitaryOp) {
    const localMapErr = new Map<number, number>(globalQubits.map((g, idx) => [g, idx]))
    const remapErr = (slice: readonly CircuitOp[]): CircuitOp[] =>
      slice.map((op) => ({
        ...op,
        qubits: op.qubits.map((q) => localMapErr.get(q) ?? 0),
        params: [...op.params],
      }))
    return {
      step_index: stepIndex,
      pass_name: passName,
      global_qubits: globalQubits,
      gate_span_before: gateSpanBefore,
      gate_span_after: gateSpanAfter,
      window_hash_before: jcsSha256Hex(canonicalizeWindowSlice(remapErr(beforeSlice))),
      window_hash_after: jcsSha256Hex(canonicalizeWindowSlice(remapErr(afterSlice))),
      global_phase_rad: 0,
      max_delta_u: 2,
      frobenius_delta_u: 2,
      operator_norm_delta_u: 2,
      ops_before: serializeWindowSlice(beforeSlice),
      ops_after: serializeWindowSlice(afterSlice),
      verified: false,
    }
  }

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
      frobenius_delta_u: 0,
      operator_norm_delta_u: 0,
      ops_before: serializeWindowSlice(beforeSlice),
      ops_after: serializeWindowSlice(afterSlice),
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

  let traceRe = 0
  let traceIm = 0
  for (let col = 0; col < dim; col++) {
    const bCol = colsBefore[col]
    const aCol = colsAfter[col]
    for (let row = 0; row < dim; row++) {
      traceRe += bCol.re[row] * aCol.re[row] + bCol.im[row] * aCol.im[row]
      traceIm += bCol.re[row] * aCol.im[row] - bCol.im[row] * aCol.re[row]
    }
  }

  const traceMag = Math.hypot(traceRe, traceIm)
  const phaseRad = traceMag > 1e-15 ? Math.atan2(traceIm, traceRe) : 0
  const cosP = Math.cos(phaseRad)
  const sinP = Math.sin(phaseRad)

  let maxDeltaU = 0
  let frobSq = 0
  const errRe: Float64Array[] = Array.from({ length: dim }, () => new Float64Array(dim))
  const errIm: Float64Array[] = Array.from({ length: dim }, () => new Float64Array(dim))

  for (let col = 0; col < dim; col++) {
    const bCol = colsBefore[col]
    const aCol = colsAfter[col]
    for (let row = 0; row < dim; row++) {
      const alignedRe = cosP * bCol.re[row] - sinP * bCol.im[row]
      const alignedIm = cosP * bCol.im[row] + sinP * bCol.re[row]
      const dRe = aCol.re[row] - alignedRe
      const dIm = aCol.im[row] - alignedIm
      errRe[col][row] = dRe
      errIm[col][row] = dIm
      const dSq = dRe * dRe + dIm * dIm
      frobSq += dSq
      const d = Math.sqrt(dSq)
      if (d > maxDeltaU) maxDeltaU = d
    }
  }

  const frobNorm = Math.sqrt(frobSq)
  const opNorm = frobNorm === 0 ? 0 : computeSpectralOperatorNorm(errRe, errIm, dim, frobNorm)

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
    frobenius_delta_u: normalizeFiniteZero(frobNorm),
    operator_norm_delta_u: normalizeFiniteZero(opNorm),
    ops_before: serializeWindowSlice(beforeSlice),
    ops_after: serializeWindowSlice(afterSlice),
    verified: opNorm <= tolerance,
  }
}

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
  let cumulativeMaxElem = 0
  let cumulativeOpNorm = 0
  let cumulativeFrob = 0
  let allOk = true
  for (const c of certificates) {
    const k = c.global_qubits.length
    if (k > maxWindowQubits) maxWindowQubits = k
    cumulativeMaxElem += c.max_delta_u
    // Fallback bound if an older serialized certificate lacks operator_norm_delta_u: ||Δ||_op <= 2^k ||Δ||_max
    const dimFactor = 1 << k
    const opNorm = c.operator_norm_delta_u ?? c.max_delta_u * dimFactor
    const frobNorm = c.frobenius_delta_u ?? c.max_delta_u * dimFactor
    cumulativeOpNorm += opNorm
    cumulativeFrob += frobNorm
    if (!c.verified || opNorm > tolerance) allOk = false
  }
  return {
    mode: "compositional_local_window",
    max_window_qubits: maxWindowQubits,
    rewrite_count: certificates.length,
    cumulative_delta_u_upper_bound: normalizeFiniteZero(cumulativeMaxElem),
    cumulative_operator_norm_upper_bound: normalizeFiniteZero(cumulativeOpNorm),
    cumulative_frobenius_upper_bound: normalizeFiniteZero(cumulativeFrob),
    tolerance_threshold: tolerance,
    all_windows_verified: allOk,
    certificates_merkle_root: computeCertificatesMerkleRoot(certificates),
    rewrite_certificates: [...certificates],
  }
}

// ── Independent Certificate Replay & DAG Isomorphism Verifier ──────────────────

function windowOpMatchesCircuitOp(a: CircuitOp, b: SerializedWindowOp): boolean {
  if (a.op !== b.op || a.qubits.length !== b.qubits.length || a.params.length !== b.params.length) return false
  for (let i = 0; i < a.qubits.length; i++) {
    if (a.qubits[i] !== b.qubits[i]) return false
  }
  for (let i = 0; i < a.params.length; i++) {
    if (Math.abs(a.params[i] - b.params[i]) > 1e-12) return false
  }
  const condA = a.condition?.expr ?? ""
  const condB = b.condition?.expr ?? ""
  return condA === condB
}

function circuitOpsIdentical(a: CircuitOp, b: CircuitOp): boolean {
  if (a.op !== b.op || a.qubits.length !== b.qubits.length || a.params.length !== b.params.length) return false
  for (let i = 0; i < a.qubits.length; i++) {
    if (a.qubits[i] !== b.qubits[i]) return false
  }
  for (let i = 0; i < a.params.length; i++) {
    if (Math.abs(a.params[i] - b.params[i]) > 1e-12) return false
  }
  if ((a.flatClbit ?? -1) !== (b.flatClbit ?? -1)) return false
  return (a.condition?.expr ?? "") === (b.condition?.expr ?? "")
}

function opClbitsWritten(g: CircuitOp): number[] {
  if (g.op !== "measure") return []
  return [g.flatClbit !== undefined ? g.flatClbit : g.qubits[0]]
}

function opClbitsRead(g: CircuitOp): number[] {
  if (!g.condition) return []
  return g.condition.checks.map((c) => c.bit)
}

function areStrictlyDisjointOps(a: CircuitOp, b: CircuitOp): boolean {
  for (const q of a.qubits) {
    if (b.qubits.includes(q)) return false
  }
  const wA = opClbitsWritten(a)
  const rA = opClbitsRead(a)
  const wB = opClbitsWritten(b)
  const rB = opClbitsRead(b)
  for (const w of wA) {
    if (wB.includes(w) || rB.includes(w)) return false
  }
  for (const w of wB) {
    if (rA.includes(w)) return false
  }
  return true
}

/**
 * Verifies in `O(G)` linear time that `replayedOps` and `compiledOps` represent the exact same
 * quantum-classical circuit DAG (identical per-wire gate sequences, identical classical bit
 * writer/reader dependencies, and acyclic bijection onto `compiledOps`).
 */
function verifyCircuitDagIsomorphism(
  replayedOps: readonly CircuitOp[],
  compiledOps: readonly CircuitOp[],
  numQubits: number,
): { ok: boolean; reason: string } {
  if (replayedOps.length !== compiledOps.length) {
    return {
      ok: false,
      reason: `Operation count mismatch after certificate replay: replayed ${replayedOps.length} ops vs compiled ${compiledOps.length} ops`,
    }
  }
  const n = replayedOps.length
  if (n === 0) return { ok: true, reason: "Empty circuit" }

  const wireSeqReplayed: number[][] = Array.from({ length: numQubits }, () => [])
  const wireSeqCompiled: number[][] = Array.from({ length: numQubits }, () => [])

  for (let i = 0; i < n; i++) {
    for (const q of replayedOps[i].qubits) {
      if (q < 0 || q >= numQubits) return { ok: false, reason: `Replayed op ${i} references out-of-range qubit ${q}` }
      wireSeqReplayed[q].push(i)
    }
    for (const q of compiledOps[i].qubits) {
      if (q < 0 || q >= numQubits) return { ok: false, reason: `Compiled op ${i} references out-of-range qubit ${q}` }
      wireSeqCompiled[q].push(i)
    }
  }

  const mapToCompiled = new Int32Array(n).fill(-1)
  const usedInCompiled = new Uint8Array(n)

  for (let q = 0; q < numQubits; q++) {
    const seqR = wireSeqReplayed[q]
    const seqC = wireSeqCompiled[q]
    if (seqR.length !== seqC.length) {
      return {
        ok: false,
        reason: `Wire q[${q}] operation count mismatch: replayed ${seqR.length} vs compiled ${seqC.length}`,
      }
    }
    for (let k = 0; k < seqR.length; k++) {
      const rIdx = seqR[k]
      const cIdx = seqC[k]
      if (!circuitOpsIdentical(replayedOps[rIdx], compiledOps[cIdx])) {
        return {
          ok: false,
          reason: `Wire q[${q}] step ${k} mismatch: replayed ${replayedOps[rIdx].op} vs compiled ${compiledOps[cIdx].op}`,
        }
      }
      if (mapToCompiled[rIdx] === -1) {
        if (usedInCompiled[cIdx]) {
          return { ok: false, reason: `Non-bijective gate mapping at compiled index ${cIdx}` }
        }
        mapToCompiled[rIdx] = cIdx
        usedInCompiled[cIdx] = 1
      } else if (mapToCompiled[rIdx] !== cIdx) {
        return {
          ok: false,
          reason: `Multi-qubit gate synchronization mismatch on wire q[${q}] for replayed op ${rIdx}`,
        }
      }
    }
  }

  // Verify every per-wire and classical RAW/WAR/WAW causal order edge u -> v satisfies mapToCompiled[u] < mapToCompiled[v]
  for (let q = 0; q < numQubits; q++) {
    const seqR = wireSeqReplayed[q]
    for (let k = 1; k < seqR.length; k++) {
      if (mapToCompiled[seqR[k - 1]] >= mapToCompiled[seqR[k]]) {
        return { ok: false, reason: `Causal topological order violated on wire q[${q}]` }
      }
    }
  }

  const writersByClbit = new Map<number, number[]>()
  const readersByClbit = new Map<number, number[]>()
  for (let i = 0; i < n; i++) {
    for (const rBit of opClbitsRead(replayedOps[i])) {
      for (const wIdx of writersByClbit.get(rBit) ?? []) {
        if (mapToCompiled[wIdx] >= mapToCompiled[i]) {
          return { ok: false, reason: `Classical RAW dependency violated on bit ${rBit}` }
        }
      }
      const list = readersByClbit.get(rBit) ?? []
      list.push(i)
      readersByClbit.set(rBit, list)
    }
    for (const wBit of opClbitsWritten(replayedOps[i])) {
      for (const prevW of writersByClbit.get(wBit) ?? []) {
        if (mapToCompiled[prevW] >= mapToCompiled[i]) {
          return { ok: false, reason: `Classical WAW dependency violated on bit ${wBit}` }
        }
      }
      for (const prevR of readersByClbit.get(wBit) ?? []) {
        if (mapToCompiled[prevR] >= mapToCompiled[i]) {
          return { ok: false, reason: `Classical WAR dependency violated on bit ${wBit}` }
        }
      }
      const list = writersByClbit.get(wBit) ?? []
      list.push(i)
      writersByClbit.set(wBit, list)
    }
  }

  return { ok: true, reason: "Circuit DAGs are strictly isomorphic" }
}

/**
 * Independently replays every `LocalWindowCertificate` in `report` starting from `baselineOps`:
 * 1. Verifies `certificates_merkle_root` against `report.rewrite_certificates`.
 * 2. Re-computes each local `2^k x 2^k` unitary check (`window_hash_before`, `window_hash_after`,
 *    and exact spectral operator norm `||ΔU_i||_op`).
 * 3. Locates the causal window `[p, idx]` in the live working circuit, proves all intervening
 *    gates `p < m < idx` are strictly wire-disjoint and clbit-disjoint, applies `ops_after`,
 *    and advances step-by-step.
 * 4. Proves final circuit DAG isomorphism against `compiledOps`.
 */
export function replayLocalWindowCertificates(
  baselineOps: readonly CircuitOp[],
  compiledOps: readonly CircuitOp[],
  numQubits: number,
  report: CompositionalWindowReport,
): CertificateReplayVerdict {
  const errors: string[] = []
  const expectedMerkle = computeCertificatesMerkleRoot(report.rewrite_certificates)
  const merkleOk = expectedMerkle === report.certificates_merkle_root
  if (!merkleOk) {
    errors.push(
      `Merkle root mismatch: report claims ${report.certificates_merkle_root}, computed ${expectedMerkle}`,
    )
  }

  const working: CircuitOp[] = baselineOps.map(cloneOp)
  let cumulativeOpNorm = 0
  let replayedSteps = 0

  for (let s = 0; s < report.rewrite_certificates.length; s++) {
    const cert = report.rewrite_certificates[s]
    if (!cert.ops_before || !cert.ops_after) {
      errors.push(`Certificate step ${s} (${cert.pass_name}) is missing serialized ops_before/ops_after for replay`)
      break
    }
    if (cert.global_qubits.some((q) => q < 0 || q >= numQubits)) {
      errors.push(`Certificate step ${s} references qubits outside 0..${numQubits - 1}`)
      break
    }

    const beforeOps: CircuitOp[] = cert.ops_before.map((o) => ({
      op: o.op,
      qubits: [...o.qubits],
      params: [...o.params],
      ...(o.flatClbit !== undefined ? { flatClbit: o.flatClbit } : {}),
      ...(o.condition ? { condition: o.condition } : {}),
    }))
    const afterOps: CircuitOp[] = cert.ops_after.map((o) => ({
      op: o.op,
      qubits: [...o.qubits],
      params: [...o.params],
      ...(o.flatClbit !== undefined ? { flatClbit: o.flatClbit } : {}),
      ...(o.condition ? { condition: o.condition } : {}),
    }))

    // Strip classical condition only for local unitary subspace matrix check after verifying both sides share identical condition
    const condBefore = beforeOps[0]?.condition?.expr ?? ""
    const sameCondAll =
      beforeOps.every((o) => (o.condition?.expr ?? "") === condBefore) &&
      afterOps.every((o) => (o.condition?.expr ?? "") === condBefore)
    if (!sameCondAll) {
      errors.push(`Certificate step ${s} (${cert.pass_name}) mutates classical feed-forward condition across rewrite`)
      break
    }

    if (
      beforeOps.some((o) => !SUPPORTED_UNITARY_WINDOW_OPS.has(o.op)) ||
      afterOps.some((o) => !SUPPORTED_UNITARY_WINDOW_OPS.has(o.op))
    ) {
      errors.push(`Certificate step ${s} (${cert.pass_name}) contains non-unitary or unsupported operation`)
      break
    }

    const rawReportTol = Number(report.tolerance_threshold)
    if (!Number.isFinite(rawReportTol) || rawReportTol < 0) {
      errors.push(`Invalid report.tolerance_threshold (${String(report.tolerance_threshold)})`)
      break
    }
    const effectiveWindowTol = Math.min(DEFAULT_WINDOW_TOLERANCE, rawReportTol)

    const uncondBefore = beforeOps.map((o) => ({ op: o.op, qubits: o.qubits, params: o.params }))
    const uncondAfter = afterOps.map((o) => ({ op: o.op, qubits: o.qubits, params: o.params }))
    const recomputed = verifyLocalWindow(
      cert.step_index,
      cert.pass_name,
      uncondBefore,
      uncondAfter,
      cert.gate_span_before,
      cert.gate_span_after,
      effectiveWindowTol,
    )

    if (!recomputed.verified) {
      errors.push(
        `Certificate step ${s} (${cert.pass_name}) failed unitary replay: ||ΔU||_op = ${recomputed.operator_norm_delta_u}`,
      )
      break
    }
    if (
      recomputed.window_hash_before !== cert.window_hash_before ||
      recomputed.window_hash_after !== cert.window_hash_after
    ) {
      errors.push(`Certificate step ${s} (${cert.pass_name}) window JCS hash mismatch`)
      break
    }

    cumulativeOpNorm += recomputed.operator_norm_delta_u ?? 0

    // Locate causal pair/slice in `working` (starting with recorded span hint, falling back to earliest causal match)
    if (cert.ops_before.length !== 2) {
      errors.push(`Unsupported ops_before arity (${cert.ops_before.length}) at step ${s}`)
      break
    }

    const [wantA, wantB] = cert.ops_before
    let matchedPair: [number, number] | null = null

    const tryMatchAt = (p: number, idx: number): boolean => {
      if (p < 0 || idx <= p || idx >= working.length) return false
      if (!windowOpMatchesCircuitOp(working[p], wantA) || !windowOpMatchesCircuitOp(working[idx], wantB)) return false
      // Either B can slide left across working[p+1..idx-1], or A can slide right across working[p+1..idx-1]
      let bCanSlideLeft = true
      let aCanSlideRight = true
      for (let m = p + 1; m < idx; m++) {
        if (!areStrictlyDisjointOps(working[m], working[idx])) bCanSlideLeft = false
        if (!areStrictlyDisjointOps(working[p], working[m])) aCanSlideRight = false
      }
      return bCanSlideLeft || aCanSlideRight
    }

    const [hintP, hintIdx] = cert.gate_span_before
    if (tryMatchAt(hintP, hintIdx)) {
      matchedPair = [hintP, hintIdx]
    } else {
      outer: for (let p = 0; p < working.length - 1; p++) {
        if (!windowOpMatchesCircuitOp(working[p], wantA)) continue
        for (let idx = p + 1; idx < working.length; idx++) {
          if (tryMatchAt(p, idx)) {
            matchedPair = [p, idx]
            break outer
          }
          // Stop scanning idx once working[idx] blocks A on a shared wire without matching wantB
          if (!areStrictlyDisjointOps(working[p], working[idx])) break
        }
      }
    }

    if (!matchedPair) {
      errors.push(
        `Certificate step ${s} (${cert.pass_name} on qubits [${cert.global_qubits.join(",")}]) could not be causally matched in working circuit`,
      )
      break
    }

    const [p, idx] = matchedPair
    //Determine whether B slides left to p+1 or A slides right to idx-1
    let bSlidesLeft = true
    for (let m = p + 1; m < idx; m++) {
      if (!areStrictlyDisjointOps(working[m], working[idx])) {
        bSlidesLeft = false
        break
      }
    }

    const inheritedCond = working[p].condition
    const spliceOps: CircuitOp[] = afterOps.map((o) => ({
      ...o,
      ...(inheritedCond && !o.condition ? { condition: inheritedCond } : {}),
    }))

    if (bSlidesLeft) {
      working.splice(idx, 1)
      working.splice(p, 1, ...spliceOps)
    } else {
      // A slides right to idx - 1
      working.splice(p, 1)
      working.splice(idx - 1, 1, ...spliceOps)
    }
    replayedSteps++
  }

  let dagIso = false
  if (errors.length === 0) {
    if (cumulativeOpNorm > DEFAULT_TOLERANCE) {
      errors.push(
        `Cumulative operator-norm upper bound (${cumulativeOpNorm.toExponential(3)}) exceeds global tolerance (${DEFAULT_TOLERANCE})`,
      )
    }
  }
  if (errors.length === 0) {
    const iso = verifyCircuitDagIsomorphism(working, compiledOps, numQubits)
    dagIso = iso.ok
    if (!iso.ok) errors.push(iso.reason)
  }

  return {
    ok: errors.length === 0 && merkleOk && dagIso,
    replayed_steps: replayedSteps,
    merkle_root_valid: merkleOk,
    dag_isomorphic_to_compiled: dagIso,
    cumulative_operator_norm_upper_bound: normalizeFiniteZero(cumulativeOpNorm),
    errors,
  }
}

// ── CPTP Choi-Jamiołkowski & CQ-Instrument Verification for Dynamic Circuits ──

export interface KrausMatrix {
  dOut: number
  dIn: number
  colsRe: Float64Array[]
  colsIm: Float64Array[]
  /** Recorded classical bitstring on requested syndrome/classical slots for CQ instrument mode */
  classicalKey?: string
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
    ...(k.classicalKey !== undefined ? { classicalKey: k.classicalKey } : {}),
  }
}

/**
 * Extracts exact CPTP Kraus operators for a dynamic circuit containing unitary gates,
 * mid-circuit projective `measure`, active `reset`, and classical feed-forward `condition` branches.
 *
 * - `dataQubits`: logical input wires (non-data ancillas are initialized in `|0⟩` and traced out at completion).
 * - `outputDataQubits`: optional physical output wire locations corresponding to `dataQubits` after SWAP routing
 *   (defaults to `dataQubits` or `[0..numQubits-1]`), implementing physical-to-logical output permutation.
 * - `classicalSlots`: optional classical bit indices whose final values tag each Kraus branch (`classicalKey`)
 *   for Classical-Quantum (CQ) instrument equivalence checking.
 */
export function extractDynamicKrausOperators(
  ops: readonly CircuitOp[],
  numQubits: number,
  dataQubits?: readonly number[],
  options: {
    outputDataQubits?: readonly number[]
    classicalSlots?: readonly number[]
  } = {},
): KrausMatrix[] {
  const fullDim = 1 << numQubits
  const inputWires = dataQubits ? [...dataQubits] : Array.from({ length: numQubits }, (_, q) => q)
  const outputWires = options.outputDataQubits ? [...options.outputDataQubits] : inputWires
  if (outputWires.length !== inputWires.length) {
    throw new Error(
      `outputDataQubits length (${outputWires.length}) must match input dataQubits length (${inputWires.length})`,
    )
  }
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
  if (options.classicalSlots) {
    for (const s of options.classicalSlots) {
      if (s > maxSlot) maxSlot = s
    }
  }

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
        const k0 = cloneKraus(br.k)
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

  const tagKey = (clbits: Uint8Array): string | undefined => {
    if (!options.classicalSlots || options.classicalSlots.length === 0) return undefined
    return options.classicalSlots.map((s) => String(clbits[s] ?? 0)).join("")
  }

  const identityOutputOrder =
    outputWires.length === numQubits && outputWires.every((w, idx) => w === idx)
  if ((!dataQubits || dataQubits.length === numQubits) && identityOutputOrder) {
    return branches.map((b) => {
      const ck = tagKey(b.clbits)
      return ck !== undefined ? { ...b.k, classicalKey: ck } : b.k
    })
  }

  // Partial trace over non-output ancilla wires AND physical-to-logical permutation onto `outputWires`
  const outSet = new Set(outputWires)
  const ancWires: number[] = []
  for (let q = 0; q < numQubits; q++) {
    if (!outSet.has(q)) ancWires.push(q)
  }
  const dData = 1 << outputWires.length
  const dAnc = 1 << ancWires.length
  const reducedKraus: KrausMatrix[] = []

  for (const br of branches) {
    const ck = tagKey(br.clbits)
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
        ...(ck !== undefined ? { classicalKey: ck } : {}),
      }
      for (let dataRow = 0; dataRow < dData; dataRow++) {
        let fullRow = ancMaskVal
        for (let di = 0; di < outputWires.length; di++) {
          if ((dataRow & (1 << di)) !== 0) fullRow |= 1 << outputWires[di]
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

function accumulateChoiRow(
  krausList: readonly KrausMatrix[],
  dSub: number,
  i: number,
  outRe: Float64Array,
  outIm: Float64Array,
): void {
  outRe.fill(0)
  outIm.fill(0)
  const r1 = i % dSub
  const c1 = (i / dSub) | 0
  for (const K of krausList) {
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
        outRe[j] += re1 * re2 + im1 * im2
        outIm[j] += im1 * re2 - re1 * im2
      }
    }
  }
}

/**
 * Verifies Completely Positive Trace-Preserving (CPTP) quantum channel equivalence (or Classical-Quantum
 * instrument equivalence when `preserveClassicalOutcomes` is set) via Choi-Jamiołkowski matrix comparison.
 */
export function checkCptpChannelEquivalence(
  a: readonly CircuitOp[],
  b: readonly CircuitOp[],
  numQubits: number,
  options: {
    dataQubits?: number[]
    /** Physical wire indices of `dataQubits` at end of `b` (for post-SWAP-routed circuits) */
    compiledOutputDataQubits?: number[]
    /** Verify per-outcome sub-channels J(E_m) across classical bit slots (CQ instrument equivalence) */
    preserveClassicalOutcomes?: boolean
    classicalSlots?: number[]
    tolerance?: number
    maxTotalQubits?: number
  } = {},
): CptpEquivalenceVerdict {
  const tol = options.tolerance ?? 1e-10
  const maxQ = options.maxTotalQubits ?? MAX_CPTP_QUBITS
  const effectiveClassicalSlots = (() => {
    if (options.classicalSlots && options.classicalSlots.length > 0) return options.classicalSlots
    if (!options.preserveClassicalOutcomes) return undefined
    const set = new Set<number>()
    for (const g of [...a, ...b]) {
      if (g.op === "measure") set.add(g.flatClbit !== undefined ? g.flatClbit : g.qubits[0])
    }
    return [...set].sort((x, y) => x - y)
  })()
  const isInstrument = Boolean(options.preserveClassicalOutcomes && effectiveClassicalSlots?.length)
  const verificationKind = isInstrument ? "cq_instrument" : "quantum_channel"
  const subspaceLabel = options.dataQubits
    ? `logical_data_${options.dataQubits.length}q`
    : `full_register_${numQubits}q`

  if (numQubits > maxQ) {
    return {
      mode: "choi_cptp_channel",
      verification_kind: verificationKind,
      status: "UNVERIFIED",
      classification: "UNVERIFIED-EQUIVALENCE",
      subspace: subspaceLabel,
      kraus_branches_ref: 0,
      kraus_branches_compiled: 0,
      completeness_residual: 0,
      complete_positivity_verified: false,
      min_choi_eigenvalue: null,
      max_delta_choi: null,
      choi_frobenius_distance: null,
      diamond_norm_upper_bound: null,
      choi_purity_ref: null,
      hilbert_schmidt_overlap: null,
      process_fidelity: null,
      tolerance_threshold: tol,
      verified: false,
      reason: `${numQubits} qubits exceeds the ${maxQ}-qubit exact Choi-matrix CPTP check limit`,
    }
  }

  const dSub = options.dataQubits ? 1 << options.dataQubits.length : 1 << numQubits
  const krausRef = extractDynamicKrausOperators(a, numQubits, options.dataQubits, {
    classicalSlots: isInstrument ? effectiveClassicalSlots : undefined,
  })
  const krausCmp = extractDynamicKrausOperators(b, numQubits, options.dataQubits, {
    outputDataQubits: options.compiledOutputDataQubits ?? options.dataQubits,
    classicalSlots: isInstrument ? effectiveClassicalSlots : undefined,
  })

  const compRef = computeCompletenessResidual(krausRef, dSub)
  const compCmp = computeCompletenessResidual(krausCmp, dSub)
  const completenessResidual = normalizeFiniteZero(Math.max(compRef, compCmp))

  const d2 = dSub * dSub
  const canMaterializeFullChoi = d2 <= 64
  const fullRefRe = canMaterializeFullChoi ? new Float64Array(d2 * d2) : null
  const fullRefIm = canMaterializeFullChoi ? new Float64Array(d2 * d2) : null
  const fullCmpRe = canMaterializeFullChoi ? new Float64Array(d2 * d2) : null
  const fullCmpIm = canMaterializeFullChoi ? new Float64Array(d2 * d2) : null

  const rowRefRe = new Float64Array(d2)
  const rowRefIm = new Float64Array(d2)
  const rowCmpRe = new Float64Array(d2)
  const rowCmpIm = new Float64Array(d2)

  let maxDeltaChoi = 0
  let diffFrobSq = 0
  let traceProdRe = 0
  let normRefSq = 0
  let normCmpSq = 0

  for (let i = 0; i < d2; i++) {
    accumulateChoiRow(krausRef, dSub, i, rowRefRe, rowRefIm)
    accumulateChoiRow(krausCmp, dSub, i, rowCmpRe, rowCmpIm)

    if (canMaterializeFullChoi && fullRefRe && fullRefIm && fullCmpRe && fullCmpIm) {
      const base = i * d2
      for (let j = 0; j < d2; j++) {
        // Normalize ρ_J = J / dSub so Tr(ρ_J) = 1
        fullRefRe[base + j] = rowRefRe[j] / dSub
        fullRefIm[base + j] = rowRefIm[j] / dSub
        fullCmpRe[base + j] = rowCmpRe[j] / dSub
        fullCmpIm[base + j] = rowCmpIm[j] / dSub
      }
    }

    for (let j = 0; j < d2; j++) {
      const dRe = rowCmpRe[j] - rowRefRe[j]
      const dIm = rowCmpIm[j] - rowRefIm[j]
      const dSq = dRe * dRe + dIm * dIm
      diffFrobSq += dSq
      const mag = Math.sqrt(dSq)
      if (mag > maxDeltaChoi) maxDeltaChoi = mag
      traceProdRe += rowRefRe[j] * rowCmpRe[j] + rowRefIm[j] * rowCmpIm[j]
      normRefSq += rowRefRe[j] * rowRefRe[j] + rowRefIm[j] * rowRefIm[j]
      normCmpSq += rowCmpRe[j] * rowCmpRe[j] + rowCmpIm[j] * rowCmpIm[j]
    }
  }

  // Classical-Quantum Instrument sub-channel check across every classical outcome key
  let maxInstrumentSubchannelDelta = 0
  if (isInstrument) {
    const keys = new Set<string>()
    for (const k of krausRef) if (k.classicalKey !== undefined) keys.add(k.classicalKey)
    for (const k of krausCmp) if (k.classicalKey !== undefined) keys.add(k.classicalKey)
    for (const key of keys) {
      const subRef = krausRef.filter((k) => k.classicalKey === key)
      const subCmp = krausCmp.filter((k) => k.classicalKey === key)
      for (let i = 0; i < d2; i++) {
        accumulateChoiRow(subRef, dSub, i, rowRefRe, rowRefIm)
        accumulateChoiRow(subCmp, dSub, i, rowCmpRe, rowCmpIm)
        for (let j = 0; j < d2; j++) {
          const mag = Math.hypot(rowCmpRe[j] - rowRefRe[j], rowCmpIm[j] - rowRefIm[j])
          if (mag > maxInstrumentSubchannelDelta) maxInstrumentSubchannelDelta = mag
        }
      }
    }
    if (maxInstrumentSubchannelDelta > maxDeltaChoi) {
      maxDeltaChoi = maxInstrumentSubchannelDelta
    }
  }

  // Normalized Choi state metrics (ρ_J = J / dSub)
  const choiPurityRef = normRefSq / (dSub * dSub)
  const choiFrobDist = Math.sqrt(diffFrobSq) / dSub
  // ||E' - E||_◊ <= dSub * ||ρ_J' - ρ_J||_1 <= dSub * sqrt(d2) * ||ρ_J' - ρ_J||_F = dSub^2 * ||ρ_J' - ρ_J||_F
  const diamondUpper = dSub * dSub * choiFrobDist
  const hsDenom = Math.sqrt(normRefSq * normCmpSq)
  const hsOverlap = hsDenom > 1e-30 ? Math.min(1, Math.max(0, traceProdRe / hsDenom)) : 0

  // Complete Positivity (PSD Choi check) & True Entanglement / Uhlmann Process Fidelity
  let minChoiEig: number | null = null
  const allKrausFinite = [...krausRef, ...krausCmp].every(
    (k) =>
      k.colsRe.every((col) => col.every(Number.isFinite)) &&
      k.colsIm.every((col) => col.every(Number.isFinite)),
  )
  let cpVerified = allKrausFinite && Number.isFinite(completenessResidual)
  let trueProcessFidelity: number | null = null

  if (canMaterializeFullChoi && fullRefRe && fullRefIm && fullCmpRe && fullCmpIm) {
    const eigsRef = hermitianEigenvalues(fullRefRe, fullRefIm, d2)
    const eigsCmp = hermitianEigenvalues(fullCmpRe, fullCmpIm, d2)
    // Scale eigenvalue from ρ_J back to J = dSub * ρ_J
    minChoiEig = normalizeFiniteZero(dSub * Math.min(eigsRef[0] ?? 0, eigsCmp[0] ?? 0))
    cpVerified = minChoiEig >= -1e-10

    if (Math.abs(choiPurityRef - 1) <= 1e-7) {
      // Target channel is pure (unitary / isometric): F_pro = Tr(ρ_ref ρ_cmp) = Tr(J_ref† J_cmp) / dSub^2
      trueProcessFidelity = Math.min(1, Math.max(0, traceProdRe / (dSub * dSub)))
    } else {
      // Mixed CPTP target channel: compute exact Uhlmann fidelity F(ρ_ref, ρ_cmp)
      trueProcessFidelity = computeUhlmannFidelity(fullRefRe, fullRefIm, fullCmpRe, fullCmpIm, d2)
    }
  } else if (Math.abs(choiPurityRef - 1) <= 1e-7) {
    // Pure target channel on dSub > 8: Tr(ρ_ref ρ_cmp) is exact without materializing d2 x d2 matrix
    trueProcessFidelity = Math.min(1, Math.max(0, traceProdRe / (dSub * dSub)))
  }

  const ok = maxDeltaChoi <= tol && completenessResidual <= 1e-9 && cpVerified
  const eqClass = !ok
    ? "NOT_EQUIVALENT"
    : isInstrument
      ? "CQ_INSTRUMENT_EQUIVALENT"
      : "CPTP_CHANNEL_EQUIVALENT"

  return {
    mode: "choi_cptp_channel",
    verification_kind: verificationKind,
    status: ok ? "EQUIVALENT" : "NOT_EQUIVALENT",
    classification: eqClass,
    subspace: subspaceLabel,
    kraus_branches_ref: krausRef.length,
    kraus_branches_compiled: krausCmp.length,
    completeness_residual: completenessResidual,
    complete_positivity_verified: cpVerified,
    min_choi_eigenvalue: minChoiEig,
    max_delta_choi: normalizeFiniteZero(maxDeltaChoi),
    choi_frobenius_distance: normalizeFiniteZero(choiFrobDist),
    diamond_norm_upper_bound: normalizeFiniteZero(diamondUpper),
    choi_purity_ref: Number(choiPurityRef.toFixed(12)),
    hilbert_schmidt_overlap: Number(hsOverlap.toFixed(12)),
    process_fidelity: trueProcessFidelity !== null ? Number(trueProcessFidelity.toFixed(12)) : null,
    tolerance_threshold: tol,
    verified: ok,
    reason: ok
      ? `max |ΔJ| = ${maxDeltaChoi.toExponential(2)} <= ${tol}, ||ΣK†K - I|| = ${completenessResidual.toExponential(2)} (${eqClass})`
      : !cpVerified
        ? `Complete-positivity check failed: min λ(J) = ${minChoiEig}`
        : completenessResidual > 1e-9
          ? `Trace-preservation check failed: ||ΣK†K - I|| = ${completenessResidual.toExponential(2)}`
          : `Choi matrix deviation ${maxDeltaChoi.toExponential(2)} > ${tol}`,
  }
}
