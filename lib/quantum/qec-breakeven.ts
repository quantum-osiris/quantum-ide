/**
 * Reproducible Multi-Round QEC Logical-Error-Rate (LER) & Break-Even Analysis Engine (R = 1..5).
 *
 * Implements Section 9.1 scientific requirements:
 * - Physical noise channels: 1Q depolarizing (p1q), 2Q 15-Pauli depolarizing (p2q),
 *   mid-circuit readout confusion (eMeas), active ancilla reset error (pReset), and
 *   measurement/feed-forward latency idle decoherence (pIdle).
 * - Duration-matched unencoded physical qubit baselines for every round count R in 1..5.
 * - Evaluates both:
 *   1. Dynamic 5-qubit (3-data + 2-ancilla) Repetition QEC (exact 32x32 density matrix evolution),
 *      contrasting hardware feed-forward readout floor vs. final-round software decoding.
 *   2. Dynamic 6-qubit [[5,1,3]] Laflamme Perfect Code (seeded Mulberry32 stochastic statevector
 *      trajectories with Wilson 95% binomial confidence intervals).
 * - Preserves null results, hook-error disclosures, and non-fault-tolerance disclaimers.
 *
 * Pure erasable TypeScript, relative `.ts` imports only, so `node --test` loads it directly.
 */

import { applyUnitaryGate, createSeededRng } from "./engine.ts"

export interface QecNoiseRegime {
  id: string
  label: string
  /** Single-qubit gate depolarizing rate */
  p1q: number
  /** Two-qubit gate 15-Pauli depolarizing rate */
  p2q: number
  /** Mid-circuit measurement classical bit-flip probability */
  eMeas: number
  /** Active ancilla reset excitation error probability P(|1> after reset) */
  pReset: number
  /** Idle depolarizing rate on data qubits per mid-circuit measurement+reset window */
  pIdle: number
  /** Routed 2Q parity gates per round for 3Q repetition code (4 all-to-all, 6+ heavy-hex) */
  repetition2qPerRound: number
}

export const CANONICAL_QEC_NOISE_REGIMES: readonly QecNoiseRegime[] = [
  {
    id: "heron_r2_heavy_hex",
    label: "Near-Term Superconducting (Heron r2 Heavy-Hex)",
    p1q: 3e-4,
    p2q: 3.5e-3,
    eMeas: 1.2e-2,
    pReset: 5.0e-3,
    pIdle: 2.0e-3,
    repetition2qPerRound: 6,
  },
  {
    id: "qccd_trapped_ion",
    label: "Low-Error QCCD Trapped-Ion (All-to-All)",
    p1q: 5e-5,
    p2q: 1.0e-3,
    eMeas: 1.5e-3,
    pReset: 8.0e-4,
    pIdle: 4.0e-4,
    repetition2qPerRound: 4,
  },
  {
    id: "sub_threshold_target",
    label: "Sub-Threshold Fault-Tolerant Target",
    p1q: 1e-5,
    p2q: 2.0e-4,
    eMeas: 3.0e-4,
    pReset: 2.0e-4,
    pIdle: 1.0e-4,
    repetition2qPerRound: 4,
  },
]

export interface RoundBreakEvenPoint {
  rounds: number
  unencodedLer: number
  encodedLer: number
  /** Positive means encoded LER beat duration-matched unencoded baseline */
  netGain: number
  breakEvenAchieved: boolean
  nullResult: boolean
  /** Present when estimated via Monte-Carlo trajectories (Wilson 95% CI) */
  ci95?: [number, number]
}

export interface QecBreakEvenSweepReport {
  code: "repetition_3q_dynamic" | "laflamme_513_dynamic"
  regime: QecNoiseRegime
  evaluationMethod: "exact_density_matrix_32x32" | "seeded_monte_carlo_trajectories"
  finalRoundMode: "hardware_feedforward" | "terminal_skipped_feedforward"
  shotsPerPoint: number | null
  seed: number
  points: RoundBreakEvenPoint[]
  anyBreakEven: boolean
  scientificCaveats: string[]
}

/**
 * Wilson score 95% binomial confidence interval (`z = 1.959964`), accurate even near `p = 0` or `p = 1`.
 */
export function wilsonConfidenceInterval95(failures: number, trials: number): [number, number] {
  if (trials <= 0) return [0, 1]
  const z = 1.959963984540054
  const z2 = z * z
  const p = failures / trials
  const denom = 1 + z2 / trials
  const center = (p + z2 / (2 * trials)) / denom
  const half = (z * Math.sqrt((p * (1 - p)) / trials + z2 / (4 * trials * trials))) / denom
  return [
    Number(Math.max(0, center - half).toFixed(6)),
    Number(Math.min(1, center + half).toFixed(6)),
  ]
}

// ── Exact 32x32 Density-Matrix Simulator for 5Q Dynamic Repetition QEC ─────────

type ComplexMatrix = Float64Array[] // rows of length 2 * dim

function createZeroRho(dim: number): ComplexMatrix {
  return Array.from({ length: dim }, () => new Float64Array(dim * 2))
}

function createKet0Rho(nQubits: number): ComplexMatrix {
  const rho = createZeroRho(1 << nQubits)
  rho[0][0] = 1.0
  return rho
}

const SQRT1_2 = Math.SQRT1_2
const U_X = [0, 0, 1, 0, 1, 0, 0, 0]
const U_Y = [0, 0, 0, -1, 0, 1, 0, 0]
const U_Z = [1, 0, 0, 0, 0, 0, -1, 0]
const U_H = [SQRT1_2, 0, SQRT1_2, 0, SQRT1_2, 0, -SQRT1_2, 0]

function uRy(theta: number): number[] {
  const c = Math.cos(theta / 2)
  const s = Math.sin(theta / 2)
  return [c, 0, -s, 0, s, 0, c, 0]
}

function apply1QDense(rho: ComplexMatrix, nQubits: number, target: number, u: readonly number[]): ComplexMatrix {
  const dim = 1 << nQubits
  const bit = 1 << target
  const tmp = createZeroRho(dim)
  for (let r = 0; r < dim; r++) {
    const isOne = (r & bit) !== 0
    const r0 = isOne ? r ^ bit : r
    const r1 = r0 | bit
    const aRe = isOne ? u[4] : u[0]
    const aIm = isOne ? u[5] : u[1]
    const bRe = isOne ? u[6] : u[2]
    const bIm = isOne ? u[7] : u[3]
    for (let c = 0; c < dim; c++) {
      const x0Re = rho[r0][c * 2]
      const x0Im = rho[r0][c * 2 + 1]
      const x1Re = rho[r1][c * 2]
      const x1Im = rho[r1][c * 2 + 1]
      tmp[r][c * 2] = aRe * x0Re - aIm * x0Im + (bRe * x1Re - bIm * x1Im)
      tmp[r][c * 2 + 1] = aRe * x0Im + aIm * x0Re + (bRe * x1Im + bIm * x1Re)
    }
  }
  const out = createZeroRho(dim)
  for (let r = 0; r < dim; r++) {
    for (let c = 0; c < dim; c++) {
      const isOne = (c & bit) !== 0
      const c0 = isOne ? c ^ bit : c
      const c1 = c0 | bit
      const aRe = isOne ? u[4] : u[0]
      const aIm = isOne ? -u[5] : -u[1]
      const bRe = isOne ? u[6] : u[2]
      const bIm = isOne ? -u[7] : -u[3]
      const x0Re = tmp[r][c0 * 2]
      const x0Im = tmp[r][c0 * 2 + 1]
      const x1Re = tmp[r][c1 * 2]
      const x1Im = tmp[r][c1 * 2 + 1]
      out[r][c * 2] = x0Re * aRe - x0Im * aIm + (x1Re * bRe - x1Im * bIm)
      out[r][c * 2 + 1] = x0Re * aIm + x0Im * aRe + (x1Re * bIm + x1Im * bRe)
    }
  }
  return out
}

function apply2QDense(
  rho: ComplexMatrix,
  nQubits: number,
  cQubit: number,
  tQubit: number,
  kind: "CX" | "CZ",
): ComplexMatrix {
  const dim = 1 << nQubits
  const cBit = 1 << cQubit
  const tBit = 1 << tQubit
  const perm = new Int32Array(dim)
  const phase = new Float64Array(dim)
  for (let i = 0; i < dim; i++) {
    if ((i & cBit) !== 0) {
      if (kind === "CX") {
        perm[i] = i ^ tBit
        phase[i] = 1
      } else {
        perm[i] = i
        phase[i] = (i & tBit) !== 0 ? -1 : 1
      }
    } else {
      perm[i] = i
      phase[i] = 1
    }
  }
  const out = createZeroRho(dim)
  for (let r = 0; r < dim; r++) {
    const pr = perm[r]
    const sr = phase[r]
    for (let c = 0; c < dim; c++) {
      const pc = perm[c]
      const s = sr * phase[c]
      out[r][c * 2] = s * rho[pr][pc * 2]
      out[r][c * 2 + 1] = s * rho[pr][pc * 2 + 1]
    }
  }
  return out
}

function addScaledRho(dst: ComplexMatrix, src: ComplexMatrix, weight: number): void {
  if (weight === 0) return
  const dim = dst.length
  for (let r = 0; r < dim; r++) {
    const dRow = dst[r]
    const sRow = src[r]
    for (let k = 0; k < dim * 2; k++) {
      dRow[k] += weight * sRow[k]
    }
  }
}

function depolarize1Q(rho: ComplexMatrix, nQubits: number, q: number, p: number): ComplexMatrix {
  if (p <= 0) return rho
  const pe = Math.min(1, p)
  const out = createZeroRho(1 << nQubits)
  addScaledRho(out, rho, 1 - pe)
  addScaledRho(out, apply1QDense(rho, nQubits, q, U_X), pe / 3)
  addScaledRho(out, apply1QDense(rho, nQubits, q, U_Y), pe / 3)
  addScaledRho(out, apply1QDense(rho, nQubits, q, U_Z), pe / 3)
  return out
}

function depolarize2Q(rho: ComplexMatrix, nQubits: number, q1: number, q2: number, p: number): ComplexMatrix {
  if (p <= 0) return rho
  const pe = Math.min(1, p)
  const paulis = [null, U_X, U_Y, U_Z]
  const out = createZeroRho(1 << nQubits)
  addScaledRho(out, rho, 1 - pe)
  const w = pe / 15
  for (let a = 0; a < 4; a++) {
    for (let b = 0; b < 4; b++) {
      if (a === 0 && b === 0) continue
      let br = rho
      if (paulis[a]) br = apply1QDense(br, nQubits, q1, paulis[a]!)
      if (paulis[b]) br = apply1QDense(br, nQubits, q2, paulis[b]!)
      addScaledRho(out, br, w)
    }
  }
  return out
}

/**
 * Projective collapse on ancilla `q` followed by noisy active reset (leaves `q` in `|1⟩` with probability `pReset`).
 */
function measureAndNoisyReset(rho: ComplexMatrix, nQubits: number, q: number, pReset: number): [ComplexMatrix, ComplexMatrix] {
  const dim = 1 << nQubits
  const bit = 1 << q
  const clean0 = createZeroRho(dim)
  const clean1 = createZeroRho(dim)
  for (let r = 0; r < dim; r++) {
    const rIs1 = (r & bit) !== 0
    for (let c = 0; c < dim; c++) {
      const cIs1 = (c & bit) !== 0
      if (!rIs1 && !cIs1) {
        clean0[r][c * 2] = rho[r][c * 2]
        clean0[r][c * 2 + 1] = rho[r][c * 2 + 1]
      } else if (rIs1 && cIs1) {
        const r0 = r ^ bit
        const c0 = c ^ bit
        clean1[r0][c0 * 2] = rho[r][c * 2]
        clean1[r0][c0 * 2 + 1] = rho[r][c * 2 + 1]
      }
    }
  }
  if (pReset <= 0) return [clean0, clean1]
  const applyResetBitFlip = (sub: ComplexMatrix): ComplexMatrix => {
    const out = createZeroRho(dim)
    addScaledRho(out, sub, 1 - pReset)
    addScaledRho(out, apply1QDense(sub, nQubits, q, U_X), pReset)
    return out
  }
  return [applyResetBitFlip(clean0), applyResetBitFlip(clean1)]
}

function simulateDurationMatchedUnencoded1Q(
  rounds: number,
  regime: QecNoiseRegime,
  roundIdleMultiplier: number,
): number {
  let rho = createKet0Rho(1)
  rho = depolarize1Q(apply1QDense(rho, 1, 0, uRy(Math.PI / 3)), 1, 0, regime.p1q)
  for (let r = 0; r < rounds; r++) {
    const effIdle = Math.min(0.75, roundIdleMultiplier * regime.pIdle + 2 * regime.p2q)
    rho = depolarize1Q(rho, 1, 0, effIdle)
  }
  rho = depolarize1Q(apply1QDense(rho, 1, 0, uRy(-Math.PI / 3)), 1, 0, regime.p1q)
  return Math.max(0, Math.min(1, 1 - rho[0][0]))
}

function simulateDynamicRepetitionRoundPoint(
  rounds: number,
  regime: QecNoiseRegime,
  finalRoundMode: "hardware_feedforward" | "terminal_skipped_feedforward",
): number {
  let rho = createKet0Rho(5)
  // 1. State prep & 3Q repetition encoding
  rho = depolarize1Q(apply1QDense(rho, 5, 0, uRy(Math.PI / 3)), 5, 0, regime.p1q)
  rho = depolarize2Q(apply2QDense(rho, 5, 0, 1, "CX"), 5, 0, 1, regime.p2q)
  rho = depolarize2Q(apply2QDense(rho, 5, 0, 2, "CX"), 5, 0, 2, regime.p2q)

  const extraSwaps = Math.max(0, regime.repetition2qPerRound - 4)

  for (let r = 0; r < rounds; r++) {
    const isLast = r === rounds - 1
    // Z0 Z1 -> q[3]
    rho = depolarize1Q(apply1QDense(rho, 5, 3, U_H), 5, 3, regime.p1q)
    rho = depolarize2Q(apply2QDense(rho, 5, 0, 3, "CZ"), 5, 0, 3, regime.p2q)
    rho = depolarize2Q(apply2QDense(rho, 5, 1, 3, "CZ"), 5, 1, 3, regime.p2q)
    rho = depolarize1Q(apply1QDense(rho, 5, 3, U_H), 5, 3, regime.p1q)

    // Z1 Z2 -> q[4]
    rho = depolarize1Q(apply1QDense(rho, 5, 4, U_H), 5, 4, regime.p1q)
    rho = depolarize2Q(apply2QDense(rho, 5, 1, 4, "CZ"), 5, 1, 4, regime.p2q)
    rho = depolarize2Q(apply2QDense(rho, 5, 2, 4, "CZ"), 5, 2, 4, regime.p2q)
    rho = depolarize1Q(apply1QDense(rho, 5, 4, U_H), 5, 4, regime.p1q)

    for (let s = 0; s < extraSwaps; s++) {
      rho = depolarize2Q(rho, 5, 1, 3, regime.p2q)
    }

    for (const dq of [0, 1, 2]) {
      rho = depolarize1Q(rho, 5, dq, regime.pIdle)
    }

    const effReset = isLast ? 0 : regime.pReset
    const [b0, b1] = measureAndNoisyReset(rho, 5, 3, effReset)
    const [b00, b01] = measureAndNoisyReset(b0, 5, 4, effReset)
    const [b10, b11] = measureAndNoisyReset(b1, 5, 4, effReset)

    const trueBranches: Array<[number, number, ComplexMatrix]> = [
      [0, 0, b00],
      [0, 1, b01],
      [1, 0, b10],
      [1, 1, b11],
    ]

    const e = isLast && finalRoundMode === "terminal_skipped_feedforward" ? 0 : regime.eMeas
    const nextRho = createZeroRho(32)
    for (const [t0, t1, subRho] of trueBranches) {
      for (const r0 of [0, 1]) {
        const p0 = r0 === t0 ? 1 - e : e
        for (const r1 of [0, 1]) {
          const p1 = r1 === t1 ? 1 - e : e
          const prob = p0 * p1
          if (prob <= 0) continue
          let branch = subRho
          if (r0 === 1 && r1 === 0) {
            branch = depolarize1Q(apply1QDense(branch, 5, 0, U_X), 5, 0, regime.p1q)
          } else if (r0 === 1 && r1 === 1) {
            branch = depolarize1Q(apply1QDense(branch, 5, 1, U_X), 5, 1, regime.p1q)
          } else if (r0 === 0 && r1 === 1) {
            branch = depolarize1Q(apply1QDense(branch, 5, 2, U_X), 5, 2, regime.p1q)
          }
          addScaledRho(nextRho, branch, prob)
        }
      }
    }
    rho = nextRho
  }

  // Decode & uncompute
  rho = depolarize2Q(apply2QDense(rho, 5, 0, 2, "CX"), 5, 0, 2, regime.p2q)
  rho = depolarize2Q(apply2QDense(rho, 5, 0, 1, "CX"), 5, 0, 1, regime.p2q)
  rho = depolarize1Q(apply1QDense(rho, 5, 0, uRy(-Math.PI / 3)), 5, 0, regime.p1q)

  let pSuccess = 0
  for (let state = 0; state < 32; state++) {
    if ((state & 0b00111) === 0) {
      pSuccess += rho[state][state * 2]
    }
  }
  return Math.max(0, Math.min(1, 1 - pSuccess))
}

/**
 * Exact density-matrix sweep across `R = 1..maxRounds` for the 5-qubit dynamic Repetition QEC code.
 */
export function evaluateRepetitionBreakEven(
  regime: QecNoiseRegime = CANONICAL_QEC_NOISE_REGIMES[1],
  options: {
    maxRounds?: number
    finalRoundMode?: "hardware_feedforward" | "terminal_skipped_feedforward"
  } = {},
): QecBreakEvenSweepReport {
  const maxRounds = Math.max(1, Math.min(5, options.maxRounds ?? 5))
  const finalRoundMode = options.finalRoundMode ?? "hardware_feedforward"
  const points: RoundBreakEvenPoint[] = []

  for (let r = 1; r <= maxRounds; r++) {
    const unencoded = simulateDurationMatchedUnencoded1Q(r, regime, 1)
    const encoded = simulateDynamicRepetitionRoundPoint(r, regime, finalRoundMode)
    const gain = unencoded - encoded
    points.push({
      rounds: r,
      unencodedLer: Number(unencoded.toFixed(6)),
      encodedLer: Number(encoded.toFixed(6)),
      netGain: Number(gain.toFixed(6)),
      breakEvenAchieved: gain > 0,
      nullResult: gain <= 0,
    })
  }

  return {
    code: "repetition_3q_dynamic",
    regime,
    evaluationMethod: "exact_density_matrix_32x32",
    finalRoundMode,
    shotsPerPoint: null,
    seed: 0,
    points,
    anyBreakEven: points.some((p) => p.breakEvenAchieved),
    scientificCaveats: [
      "3-qubit repetition code protects only against weight-1 X bit-flips; isotropic depolarizing Z phase-flips accumulate unmitigated.",
      "Mid-circuit readout confusion eMeas bounds final-round hardware feed-forward LER from below by ~2*eMeas.",
      "Ideal recovery or modeled break-even under simplified depolarizing noise is not evidence of hardware fault tolerance.",
    ],
  }
}

// ── Seeded Monte-Carlo Trajectory Sweep for 6Q [[5,1,3]] Laflamme Perfect Code ─

const PAULI_OPS = ["x", "y", "z"] as const

export function evaluateLaflamme513BreakEven(
  regime: QecNoiseRegime = CANONICAL_QEC_NOISE_REGIMES[2],
  options: {
    maxRounds?: number
    shots?: number
    seed?: number
  } = {},
): QecBreakEvenSweepReport {
  const maxRounds = Math.max(1, Math.min(5, options.maxRounds ?? 5))
  const shots = Math.max(64, Math.min(4096, options.shots ?? 512))
  const seed = (options.seed ?? 20261213) >>> 0
  const rng = createSeededRng(seed)

  const n = 6
  const dim = 1 << n

  const applyGate = (
    re: Float64Array,
    im: Float64Array,
    op: "h" | "x" | "y" | "z" | "ry" | "rz" | "cx" | "cz",
    qubits: number[],
    params: number[] = [],
  ) => {
    applyUnitaryGate(re, im, n, { op, qubits, params, column: 0, line: 0 })
    if (qubits.length === 1) {
      if (regime.p1q > 0 && rng() < regime.p1q) {
        const pOp = PAULI_OPS[Math.floor(rng() * 3)]
        applyUnitaryGate(re, im, n, { op: pOp, qubits, params: [], column: 0, line: 0 })
      }
    } else if (qubits.length === 2) {
      if (regime.p2q > 0 && rng() < regime.p2q) {
        const idx = 1 + Math.floor(rng() * 15)
        const p1 = idx & 3
        const p2 = (idx >> 2) & 3
        if (p1 > 0) applyUnitaryGate(re, im, n, { op: PAULI_OPS[p1 - 1], qubits: [qubits[0]], params: [], column: 0, line: 0 })
        if (p2 > 0) applyUnitaryGate(re, im, n, { op: PAULI_OPS[p2 - 1], qubits: [qubits[1]], params: [], column: 0, line: 0 })
      }
    }
  }

  const idleDataQubits = (re: Float64Array, im: Float64Array) => {
    if (regime.pIdle <= 0) return
    for (let q = 0; q < 5; q++) {
      if (rng() < regime.pIdle) {
        const pOp = PAULI_OPS[Math.floor(rng() * 3)]
        applyUnitaryGate(re, im, n, { op: pOp, qubits: [q], params: [], column: 0, line: 0 })
      }
    }
  }

  const measureAndResetAncilla = (re: Float64Array, im: Float64Array, q: number, doReset: boolean): number => {
    const mask = 1 << q
    let p1 = 0
    for (let idx = 0; idx < dim; idx++) {
      if ((idx & mask) !== 0) p1 += re[idx] * re[idx] + im[idx] * im[idx]
    }
    const trueOutcome = rng() < p1 ? 1 : 0
    const norm = Math.sqrt(Math.max(1e-30, trueOutcome === 1 ? p1 : 1 - p1))
    for (let idx = 0; idx < dim; idx++) {
      const bit = (idx & mask) !== 0 ? 1 : 0
      if (bit !== trueOutcome) {
        re[idx] = 0
        im[idx] = 0
      } else {
        re[idx] /= norm
        im[idx] /= norm
      }
    }
    if (doReset) {
      if (trueOutcome === 1) {
        applyUnitaryGate(re, im, n, { op: "x", qubits: [q], params: [], column: 0, line: 0 })
      }
      if (regime.pReset > 0 && rng() < regime.pReset) {
        applyUnitaryGate(re, im, n, { op: "x", qubits: [q], params: [], column: 0, line: 0 })
      }
    }
    const reported = regime.eMeas > 0 && rng() < regime.eMeas ? 1 - trueOutcome : trueOutcome
    return reported
  }

  // Bijective 15-syndrome recovery table for cyclic XZZXI generators: S = s0 + 2*s1 + 4*s2 + 8*s3
  const RECOVERY_TABLE: Record<number, { op: "x" | "y" | "z"; target: number }> = {
    8: { op: "x", target: 0 },
    1: { op: "x", target: 1 },
    3: { op: "x", target: 2 },
    6: { op: "x", target: 3 },
    12: { op: "x", target: 4 },
    5: { op: "z", target: 0 },
    10: { op: "z", target: 1 },
    4: { op: "z", target: 2 },
    9: { op: "z", target: 3 },
    2: { op: "z", target: 4 },
    13: { op: "y", target: 0 },
    11: { op: "y", target: 1 },
    7: { op: "y", target: 2 },
    15: { op: "y", target: 3 },
    14: { op: "y", target: 4 },
  }

  const points: RoundBreakEvenPoint[] = []

  for (let rounds = 1; rounds <= maxRounds; rounds++) {
    let failures = 0
    const re = new Float64Array(dim)
    const im = new Float64Array(dim)

    for (let shot = 0; shot < shots; shot++) {
      re.fill(0)
      im.fill(0)
      re[0] = 1

      // 1. Arbitrary Bloch state prep + 9-2Q Laflamme Clifford encoder
      applyGate(re, im, "ry", [0], [Math.PI / 3])
      applyGate(re, im, "rz", [0], [Math.PI / 5])

      applyGate(re, im, "z", [0])
      applyGate(re, im, "cx", [0, 1])
      applyGate(re, im, "cx", [0, 4])
      applyGate(re, im, "h", [1])
      applyGate(re, im, "h", [2])
      applyGate(re, im, "h", [3])
      applyGate(re, im, "h", [4])
      applyGate(re, im, "z", [1])
      applyGate(re, im, "z", [4])
      applyGate(re, im, "cz", [1, 3])
      applyGate(re, im, "cz", [2, 3])
      applyGate(re, im, "cz", [2, 4])
      applyGate(re, im, "cx", [1, 0])
      applyGate(re, im, "cx", [2, 0])
      applyGate(re, im, "cx", [3, 0])
      applyGate(re, im, "cx", [4, 0])

      // 2. R rounds of sequential 4-generator cyclic XZZXI extraction on recycled ancilla q[5]
      const cycles: Array<[number, number, number, number]> = [
        [0, 1, 2, 3],
        [1, 2, 3, 4],
        [2, 3, 4, 0],
        [3, 4, 0, 1],
      ]
      for (let r = 0; r < rounds; r++) {
        let synMask = 0
        for (let gIdx = 0; gIdx < 4; gIdx++) {
          const [qa, qb, qc, qd] = cycles[gIdx]
          applyGate(re, im, "h", [5])
          applyGate(re, im, "cx", [5, qa])
          applyGate(re, im, "cz", [5, qb])
          applyGate(re, im, "cz", [5, qc])
          applyGate(re, im, "cx", [5, qd])
          applyGate(re, im, "h", [5])
          idleDataQubits(re, im)
          const bit = measureAndResetAncilla(re, im, 5, true)
          if (bit === 1) synMask |= 1 << gIdx
        }
        const rec = RECOVERY_TABLE[synMask]
        if (rec) {
          applyGate(re, im, rec.op, [rec.target])
        }
      }

      // 3. Exact inverse decoder + inverse state prep
      applyGate(re, im, "cx", [4, 0])
      applyGate(re, im, "cx", [3, 0])
      applyGate(re, im, "cx", [2, 0])
      applyGate(re, im, "cx", [1, 0])
      applyGate(re, im, "cz", [2, 4])
      applyGate(re, im, "cz", [2, 3])
      applyGate(re, im, "cz", [1, 3])
      applyGate(re, im, "z", [4])
      applyGate(re, im, "z", [1])
      applyGate(re, im, "h", [4])
      applyGate(re, im, "h", [3])
      applyGate(re, im, "h", [2])
      applyGate(re, im, "h", [1])
      applyGate(re, im, "cx", [0, 4])
      applyGate(re, im, "cx", [0, 1])
      applyGate(re, im, "z", [0])

      applyGate(re, im, "rz", [0], [-Math.PI / 5])
      applyGate(re, im, "ry", [0], [-Math.PI / 3])

      // Measure success probability on data qubits q[0..4] == 00000
      let pSuccess = 0
      for (let idx = 0; idx < dim; idx++) {
        if ((idx & 0b011111) === 0) {
          pSuccess += re[idx] * re[idx] + im[idx] * im[idx]
        }
      }
      if (rng() >= pSuccess) failures++
    }

    const encodedLer = failures / shots
    // Sequential 4-stabilizer recycling incurs 4 readout+reset idle windows per QEC round
    const unencodedLer = simulateDurationMatchedUnencoded1Q(rounds, regime, 4)
    const gain = unencodedLer - encodedLer

    points.push({
      rounds,
      unencodedLer: Number(unencodedLer.toFixed(6)),
      encodedLer: Number(encodedLer.toFixed(6)),
      netGain: Number(gain.toFixed(6)),
      breakEvenAchieved: gain > 0,
      nullResult: gain <= 0,
      ci95: wilsonConfidenceInterval95(failures, shots),
    })
  }

  return {
    code: "laflamme_513_dynamic",
    regime,
    evaluationMethod: "seeded_monte_carlo_trajectories",
    finalRoundMode: "hardware_feedforward",
    shotsPerPoint: shots,
    seed,
    points,
    anyBreakEven: points.some((p) => p.breakEvenAchieved),
    scientificCaveats: [
      "Unflagged single-ancilla weight-4 XZZXI extraction is susceptible to weight-2 hook errors when a mid-gadget ancilla X fault propagates onto two data qubits; adding a flag ancilla is required for strict O(p^2) fault tolerance.",
      "Circuit-level encoding/decoding overhead (18 two-qubit Clifford gates) dominates at low round counts unless physical p2q and eMeas are deep in the sub-threshold regime (hence null break-even results on near-term noise profiles are expected and preserved).",
    ],
  }
}
