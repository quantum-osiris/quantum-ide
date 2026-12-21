/**
 * Deterministic, unitary-preserving optimisation passes and a seeded search over pass orderings.
 *
 * Passes (each returns an equivalent circuit, up to global phase; tests/optimizer-equivalence.test.mjs
 * checks this by unitary / statevector comparison on the starter circuits and on seeded random circuits):
 *
 *   cancel-inverses   Removes a gate together with the gate immediately before it on the same wires when
 *                     the pair is the identity (H·H, X·X, CX·CX, CZ·CZ, SWAP·SWAP, CCX·CCX, S·S†, T·T†…).
 *                     A per-wire stack makes cascades (H X X H) collapse in one pass.
 *   fuse-rotations    Merges adjacent same-axis rotations on the same wires (RZ·RZ, RX·RX, RY·RY, RZZ·RZZ)
 *                     and adjacent diagonal phase gates (P, Z, S, S†, T, T†) into one gate; drops the result
 *                     when its angle is 0 mod 2π (exactly the identity, or the identity times −1).
 *   commute-schedule  Re-orders gates using only exact commutation rules (below) and list-schedules them
 *                     into layers of wire-disjoint gates, longest remaining dependency chain first.
 *
 * Commutation rule used by commute-schedule (exact, not heuristic): on each wire a gate is Z-type (block
 * diagonal in the computational basis: Z, S, T, RZ, P, a CX/CCX control, CZ, RZZ), X-type (block diagonal
 * in the X basis: X, RX, SX, a CX/CCX target) or general. Two gates commute when, on every wire they share,
 * both are Z-type or both are X-type. Measurement and reset are general, so nothing moves across them.
 *
 * The search is NOT a learned or stochastic optimiser at run time: it is a small genetic search over
 * sequences of the three passes, driven by a seeded Mulberry32 generator (createSeededRng), so the same
 * source, seed and settings always give the same result. Its initial population contains the fixed
 * pipeline, so it can only match or beat it. Every metric is MEASURED by compileSource on emitted OpenQASM.
 *
 * Erasable TypeScript, relative `.ts` imports only, so `node --test` can load it.
 */
import { BACKEND_ASSUMPTIONS } from "../config/backend-assumptions.ts"
import { jcsSha256Hex } from "../osiris/jcs.ts"
import { compileSource, createSeededRng, type GateOp } from "./engine.ts"
import { cloneOp, emitOpenQasm3, opsFromGates, type CircuitOp } from "./circuit-ops.ts"
import {
  buildCompositionalWindowReport,
  checkCptpChannelEquivalence,
  checkEquivalence,
  type CompositionalWindowReport,
  type CptpEquivalenceVerdict,
  type EquivalenceVerdict,
  type LocalWindowCertificate,
  MAX_CPTP_QUBITS,
  MAX_LOCAL_WINDOW_QUBITS,
  replayLocalWindowCertificates,
  verifyLocalWindow,
} from "./equivalence.ts"
import {
  degreeCenteredLayoutPath,
  estimateRoutingSwapsWithPlacement,
  heavyHexPatch,
  nativeTwoQubitCount,
  twoQubitInteractions,
  type CouplingMap,
} from "./routing.ts"

export type PassName = "cancel-inverses" | "fuse-rotations" | "commute-schedule"
export const PASS_NAMES: readonly PassName[] = ["cancel-inverses", "fuse-rotations", "commute-schedule"]

export type PassSearchTopology = "logical" | "heavy_hex" | "qccd"

export const PASS_DESCRIPTIONS: Record<PassName, string> = {
  "cancel-inverses": "Remove adjacent gate pairs whose product is the identity",
  "fuse-rotations": "Merge adjacent same-axis rotations and phase gates",
  "commute-schedule": "Re-order commuting gates and pack them into wire-disjoint layers",
}

const TWO_PI = 2 * Math.PI
const EPS = 1e-12

function sameCondition(a: CircuitOp, b: CircuitOp): boolean {
  if (!a.condition && !b.condition) return true
  if (!a.condition || !b.condition) return false
  return a.condition.expr === b.condition.expr
}

// ── cancel-inverses ─────────────────────────────────────────────────────────────────────────────

const SELF_INVERSE = new Set<GateOp>(["h", "x", "y", "z", "cx", "cz", "swap", "ccx"])
const INVERSE_PAIR: Partial<Record<GateOp, GateOp>> = { s: "sdg", sdg: "s", t: "tdg", tdg: "t" }

function sameUnordered(a: number[], b: number[]): boolean {
  return a.length === b.length && [...a].sort((x, y) => x - y).join(",") === [...b].sort((x, y) => x - y).join(",")
}

function sameWires(a: CircuitOp, b: CircuitOp): boolean {
  if (a.qubits.length !== b.qubits.length) return false
  if (a.op === "cz" || a.op === "swap" || a.op === "rzz") return sameUnordered(a.qubits, b.qubits)
  if (a.op === "ccx") return a.qubits[2] === b.qubits[2] && sameUnordered(a.qubits.slice(0, 2), b.qubits.slice(0, 2))
  return a.qubits.every((q, i) => q === b.qubits[i])
}

export function isInversePair(a: CircuitOp, b: CircuitOp): boolean {
  if (!sameCondition(a, b)) return false
  if (a.op === b.op && SELF_INVERSE.has(a.op)) return sameWires(a, b)
  return INVERSE_PAIR[a.op] === b.op && a.qubits[0] === b.qubits[0]
}

/** Index of the last kept gate on wire q, or -1. */
function top(stacks: number[][], q: number): number {
  const s = stacks[q]
  return s && s.length > 0 ? s[s.length - 1] : -1
}

/** The gate immediately before `g` on every one of its wires, when that is one single gate on the same wires. */
function adjacentPredecessor(stacks: number[][], g: CircuitOp, ops: readonly (CircuitOp | null)[]): number {
  const p = top(stacks, g.qubits[0])
  if (p < 0) return -1
  if (!g.qubits.every((q) => top(stacks, q) === p)) return -1
  const prev = ops[p]
  return prev && prev.qubits.length === g.qubits.length ? p : -1
}

function countNonNullBefore(arr: readonly (CircuitOp | null)[], limit: number): number {
  let count = 0
  for (let k = 0; k < limit; k++) {
    if (arr[k] !== null) count++
  }
  return count
}

export function cancelAdjacentInversesWithCerts(
  ops: readonly CircuitOp[],
  stepStart = 0,
): { ops: CircuitOp[]; certificates: LocalWindowCertificate[] } {
  const kept: (CircuitOp | null)[] = ops.map(cloneOp)
  const stacks: number[][] = []
  const certificates: LocalWindowCertificate[] = []

  for (let i = 0; i < kept.length; i++) {
    const g = kept[i] as CircuitOp
    const p = adjacentPredecessor(stacks, g, kept)
    if (p >= 0 && isInversePair(kept[p] as CircuitOp, g)) {
      const prevOp = kept[p] as CircuitOp
      const unconditionedBefore: CircuitOp[] = [
        { op: prevOp.op, qubits: [...prevOp.qubits], params: [...prevOp.params] },
        { op: g.op, qubits: [...g.qubits], params: [...g.params] },
      ]
      const liveP = countNonNullBefore(kept, p)
      const liveI = countNonNullBefore(kept, i)
      const cert = verifyLocalWindow(
        stepStart + certificates.length,
        "cancel-inverses",
        unconditionedBefore,
        [],
        [liveP, liveI],
        [liveP, liveP - 1],
      )
      if (prevOp.condition && cert.ops_before) {
        cert.ops_before = cert.ops_before.map((o) => ({ ...o, condition: prevOp.condition }))
      }
      // Gate-level rollback if local window verification fails
      if (cert.verified) {
        certificates.push(cert)
        kept[p] = null
        kept[i] = null
        for (const q of g.qubits) stacks[q].pop()
        continue
      }
    }
    for (const q of g.qubits) (stacks[q] ??= []).push(i)
  }
  return {
    ops: kept.filter((g): g is CircuitOp => g !== null),
    certificates,
  }
}

export function cancelAdjacentInverses(ops: readonly CircuitOp[]): CircuitOp[] {
  return cancelAdjacentInversesWithCerts(ops, 0).ops
}

// ── fuse-rotations ──────────────────────────────────────────────────────────────────────────────

/** Into (−π, π]. Shifting a rotation angle by 2π multiplies the whole circuit by −1, a global phase. */
export function wrapAngle(theta: number): number {
  let x = ((theta % TWO_PI) + TWO_PI) % TWO_PI
  if (x > Math.PI) x -= TWO_PI
  return Math.abs(x) < EPS ? 0 : x
}

const PHASE_ANGLE: Partial<Record<GateOp, number>> = {
  z: Math.PI,
  s: Math.PI / 2,
  sdg: -Math.PI / 2,
  t: Math.PI / 4,
  tdg: -Math.PI / 4,
}

function phaseAngleOf(g: CircuitOp): number | null {
  if (g.op === "p") return g.params[0]
  const a = PHASE_ANGLE[g.op]
  return a === undefined ? null : a
}

function phaseGate(qubit: number, angle: number): CircuitOp | null {
  const a = wrapAngle(angle)
  if (a === 0) return null
  for (const [op, ref] of Object.entries(PHASE_ANGLE) as Array<[GateOp, number]>) {
    if (Math.abs(a - ref) < EPS) return { op, qubits: [qubit], params: [] }
  }
  return { op: "p", qubits: [qubit], params: [a] }
}

/** The fused gate; null when the pair is the identity (up to global phase); undefined when not fusable. */
export function fusePair(a: CircuitOp, b: CircuitOp): CircuitOp | null | undefined {
  if (a.condition || b.condition) return undefined
  if ((a.op === "rz" || a.op === "rx" || a.op === "ry") && a.op === b.op && a.qubits[0] === b.qubits[0]) {
    const angle = wrapAngle(a.params[0] + b.params[0])
    return angle === 0 ? null : { op: a.op, qubits: [a.qubits[0]], params: [angle] }
  }
  if (a.op === "rzz" && b.op === "rzz" && sameUnordered(a.qubits, b.qubits)) {
    const angle = wrapAngle(a.params[0] + b.params[0])
    return angle === 0 ? null : { op: "rzz", qubits: [...a.qubits], params: [angle] }
  }
  const pa = phaseAngleOf(a)
  const pb = phaseAngleOf(b)
  if (pa !== null && pb !== null && a.qubits[0] === b.qubits[0]) return phaseGate(a.qubits[0], pa + pb)
  return undefined
}

export function fuseRotationsWithCerts(
  ops: readonly CircuitOp[],
  stepStart = 0,
): { ops: CircuitOp[]; certificates: LocalWindowCertificate[] } {
  const out: (CircuitOp | null)[] = ops.map(cloneOp)
  const stacks: number[][] = []
  const certificates: LocalWindowCertificate[] = []

  for (let i = 0; i < out.length; i++) {
    const g = out[i] as CircuitOp
    const p = adjacentPredecessor(stacks, g, out)
    if (p >= 0) {
      const prevOp = out[p] as CircuitOp
      const fused = fusePair(prevOp, g)
      if (fused !== undefined) {
        const afterSlice = fused === null ? [] : [fused]
        const liveP = countNonNullBefore(out, p)
        const liveI = countNonNullBefore(out, i)
        const cert = verifyLocalWindow(
          stepStart + certificates.length,
          "fuse-rotations",
          [prevOp, g],
          afterSlice,
          [liveP, liveI],
          fused === null ? [liveP, liveP - 1] : [liveP, liveP],
        )
        if (cert.verified) {
          certificates.push(cert)
          out[i] = null
          if (fused === null) {
            out[p] = null
            for (const q of g.qubits) stacks[q].pop()
          } else {
            out[p] = fused
          }
          continue
        }
      }
    }
    for (const q of g.qubits) (stacks[q] ??= []).push(i)
  }
  return {
    ops: out.filter((g): g is CircuitOp => g !== null),
    certificates,
  }
}

export function fuseRotations(ops: readonly CircuitOp[]): CircuitOp[] {
  return fuseRotationsWithCerts(ops, 0).ops
}

// ── commute-schedule ────────────────────────────────────────────────────────────────────────────

type Axis = "Z" | "X" | "G"
const Z1 = new Set<GateOp>(["z", "s", "sdg", "t", "tdg", "rz", "p"])
const X1 = new Set<GateOp>(["x", "rx", "sx"])

function axisOn(g: CircuitOp, q: number): Axis {
  if (g.condition || g.op === "measure" || g.op === "reset") return "G"
  const idx = g.qubits.indexOf(q)
  if (g.qubits.length === 1) return Z1.has(g.op) ? "Z" : X1.has(g.op) ? "X" : "G"
  if (g.op === "cz" || g.op === "rzz") return "Z"
  if (g.op === "cx") return idx === 0 ? "Z" : "X"
  if (g.op === "ccx") return idx < 2 ? "Z" : "X"
  return "G"
}

export function opsCommute(a: CircuitOp, b: CircuitOp): boolean {
  for (const q of a.qubits) {
    if (!b.qubits.includes(q)) continue
    const ta = axisOn(a, q)
    const tb = axisOn(b, q)
    if (ta === "G" || tb === "G" || ta !== tb) return false
  }
  return true
}

function clbitsWrittenBy(g: CircuitOp): number[] {
  if (g.op !== "measure") return []
  return [g.flatClbit !== undefined ? g.flatClbit : g.qubits[0]]
}

function clbitsReadBy(g: CircuitOp): number[] {
  if (!g.condition) return []
  return g.condition.checks.map((c) => c.bit)
}

export function commuteScheduleWithCerts(
  ops: readonly CircuitOp[],
  stepStart = 0,
): { ops: CircuitOp[]; certificates: LocalWindowCertificate[] } {
  const n = ops.length
  const succs: number[][] = ops.map(() => [])
  const indeg = new Array<number>(n).fill(0)
  const onWire: number[][] = []
  const clbitWriters = new Map<number, number[]>()
  const clbitReaders = new Map<number, number[]>()

  const addDep = (from: number, to: number, seen: Set<number>) => {
    if (from === to || seen.has(from)) return
    seen.add(from)
    succs[from].push(to)
    indeg[to]++
  }

  for (let j = 0; j < n; j++) {
    const seen = new Set<number>()
    for (const q of ops[j].qubits) {
      for (const i of onWire[q] ?? []) {
        if (seen.has(i)) continue
        if (!opsCommute(ops[i], ops[j])) {
          addDep(i, j, seen)
        }
      }
    }
    // Classical feed-forward RAW, WAR, and WAW causal dependencies across distinct qubit wires
    for (const cRead of clbitsReadBy(ops[j])) {
      for (const writerIdx of clbitWriters.get(cRead) ?? []) {
        addDep(writerIdx, j, seen)
      }
      const list = clbitReaders.get(cRead) ?? []
      list.push(j)
      clbitReaders.set(cRead, list)
    }
    for (const cWrite of clbitsWrittenBy(ops[j])) {
      for (const prevWriter of clbitWriters.get(cWrite) ?? []) {
        addDep(prevWriter, j, seen)
      }
      for (const prevReader of clbitReaders.get(cWrite) ?? []) {
        addDep(prevReader, j, seen)
      }
      const list = clbitWriters.get(cWrite) ?? []
      list.push(j)
      clbitWriters.set(cWrite, list)
    }
    for (const q of ops[j].qubits) (onWire[q] ??= []).push(j)
  }

  // Longest remaining dependency chain (successors always have larger indices).
  const height = new Array<number>(n).fill(1)
  for (let i = n - 1; i >= 0; i--) for (const s of succs[i]) height[i] = Math.max(height[i], height[s] + 1)

  let ready: number[] = []
  for (let i = 0; i < n; i++) if (indeg[i] === 0) ready.push(i)
  const order: number[] = []
  while (order.length < n) {
    ready.sort((a, b) => height[b] - height[a] || a - b)
    const used = new Set<number>()
    const chosen = new Set<number>()
    for (const r of ready) {
      if (ops[r].qubits.some((q) => used.has(q))) continue
      chosen.add(r)
      for (const q of ops[r].qubits) used.add(q)
    }
    const released: number[] = []
    for (const c of ready) {
      if (!chosen.has(c)) continue
      order.push(c)
      for (const s of succs[c]) if (--indeg[s] === 0) released.push(s)
    }
    ready = ready.filter((r) => !chosen.has(r)).concat(released)
  }

  // Sequentially bubble `working` into `order` and emit an exact adjacent LocalWindowCertificate
  // for every wire-sharing inversion on its local k<=5 subspace (rolling back if any step fails).
  const working = ops.map((op, origIdx) => ({ op: cloneOp(op), origIdx }))
  const certificates: LocalWindowCertificate[] = []

  for (let targetPos = 0; targetPos < n; targetPos++) {
    const wantOrig = order[targetPos]
    let curPos = targetPos
    while (curPos < n && working[curPos].origIdx !== wantOrig) curPos++
    for (let m = curPos - 1; m >= targetPos; m--) {
      const left = working[m]
      const right = working[m + 1]
      const sharesWire = left.op.qubits.some((q) => right.op.qubits.includes(q))
      if (sharesWire) {
        if (
          left.op.op === "measure" ||
          left.op.op === "reset" ||
          left.op.condition ||
          right.op.op === "measure" ||
          right.op.op === "reset" ||
          right.op.condition
        ) {
          return { ops: ops.map(cloneOp), certificates: [] }
        }
        const unionSize = new Set([...left.op.qubits, ...right.op.qubits]).size
        if (unionSize > MAX_LOCAL_WINDOW_QUBITS) {
          return { ops: ops.map(cloneOp), certificates: [] }
        }
        const cert = verifyLocalWindow(
          stepStart + certificates.length,
          "commute-schedule",
          [left.op, right.op],
          [right.op, left.op],
          [m, m + 1],
          [m, m + 1],
        )
        if (!cert.verified) {
          return { ops: ops.map(cloneOp), certificates: [] }
        }
        certificates.push(cert)
      }
      working[m] = right
      working[m + 1] = left
    }
  }

  return {
    ops: working.map((w) => w.op),
    certificates,
  }
}

export function commuteSchedule(ops: readonly CircuitOp[]): CircuitOp[] {
  return commuteScheduleWithCerts(ops, 0).ops
}

// ── pipeline, hardware-aware topology fitness, and seeded search ────────────────────────────────

export function applyPassWithCerts(
  ops: readonly CircuitOp[],
  pass: PassName,
  stepStart = 0,
): { ops: CircuitOp[]; certificates: LocalWindowCertificate[] } {
  if (pass === "cancel-inverses") return cancelAdjacentInversesWithCerts(ops, stepStart)
  if (pass === "fuse-rotations") return fuseRotationsWithCerts(ops, stepStart)
  return commuteScheduleWithCerts(ops, stepStart)
}

export function applyPass(ops: readonly CircuitOp[], pass: PassName): CircuitOp[] {
  return applyPassWithCerts(ops, pass, 0).ops
}

export function applyPassesWithCertificates(
  ops: readonly CircuitOp[],
  passes: readonly PassName[],
): { ops: CircuitOp[]; report: CompositionalWindowReport } {
  let cur = ops.map(cloneOp)
  const allCerts: LocalWindowCertificate[] = []
  for (const p of passes) {
    const res = applyPassWithCerts(cur, p, allCerts.length)
    cur = res.ops
    allCerts.push(...res.certificates)
  }
  return {
    ops: cur,
    report: buildCompositionalWindowReport(allCerts),
  }
}

export function applyPasses(ops: readonly CircuitOp[], passes: readonly PassName[]): CircuitOp[] {
  let cur = ops.map(cloneOp)
  for (const p of passes) cur = applyPass(cur, p)
  return cur
}

export const FIXED_PIPELINE: readonly PassName[] = ["cancel-inverses", "fuse-rotations", "commute-schedule", "cancel-inverses"]

export const FITNESS_FORMULA =
  "fitness = 10·N2q + 20·N3q + depth + 0.01·Nops (lower is better; every count is measured by compileSource on the emitted OpenQASM 3.0)"

export const HEAVY_HEX_FITNESS_FORMULA =
  "C_hw(heavy_hex) = Σ -ln(1 - ε_g) + 3·ε_2q·N_swaps + α_xtalk·N_parallel_2q + (t_crit / T2_eff) [IBM Heron r2 3×9 heavy-hex preset]"

export const QCCD_FITNESS_FORMULA =
  "C_hw(qccd) = Σ -ln(1 - ε_g) + β_shuttle·N_zone_switches + β_split·N_split_merge + (t_crit / T2_eff) [QCCD all-to-all trapped-ion preset]"

export interface MeasuredMetrics {
  depth: number
  totalOps: number
  oneQubitGates: number
  twoQubitGates: number
  threeQubitGates: number
  measurements: number
}

export interface HardwareFitnessBreakdown {
  architecture: "heavy_hex" | "qccd"
  device_id: string
  coupling_map_sha256: string
  routing_seed: number
  post_routing_metrics: {
    native_1q_count: number
    native_2q_count: number
    inserted_swaps: number
    shuttle_ops: number
    split_merge_ops: number
    critical_path_ns: number
    estimated_process_fidelity: number
    total_hw_cost: number
  }
}

export function fitnessOf(m: MeasuredMetrics): number {
  return Number((10 * m.twoQubitGates + 20 * m.threeQubitGates + m.depth + 0.01 * m.totalOps).toFixed(4))
}

let cachedHeavyHex: { map: CouplingMap; sha256: string; allPairsDist: Int32Array } | null = null

function getHeavyHexTopologyCache(): { map: CouplingMap; sha256: string; allPairsDist: Int32Array } {
  if (cachedHeavyHex) return cachedHeavyHex
  const { rows, cols } = BACKEND_ASSUMPTIONS.heron_r2_heavy_hex.coupling
  const map = heavyHexPatch(rows, cols)
  const sha = jcsSha256Hex({ label: map.label, numQubits: map.numQubits, edges: map.edges })
  const V = map.numQubits
  const dist = new Int32Array(V * V).fill(999)
  for (let s = 0; s < V; s++) {
    dist[s * V + s] = 0
    const q = [s]
    let head = 0
    while (head < q.length) {
      const u = q[head++]
      const du = dist[s * V + u]
      for (const v of map.adjacency[u]) {
        if (dist[s * V + v] > du + 1) {
          dist[s * V + v] = du + 1
          q.push(v)
        }
      }
    }
  }
  cachedHeavyHex = { map, sha256: sha, allPairsDist: dist }
  return cachedHeavyHex
}

const QCCD_COUPLING_SHA256 = jcsSha256Hex({ architecture: "qccd_all_to_all", connectivity: "complete_graph" })

function countDecomposed1Q(ops: readonly CircuitOp[]): number {
  let n1 = 0
  for (const g of ops) {
    if (g.op === "ccx") n1 += 9 // 2 H + 4 T + 3 Tdg in Nielsen & Chuang Fig. 4.9
    else if (g.op === "rzz") n1 += 1
    else if (g.qubits.length === 1 && g.op !== "measure" && g.op !== "reset") n1++
  }
  return n1
}

/**
 * Tier-1 fast surrogate hardware cost `C_proxy` evaluated in `O(G)` without running full BFS SWAP insertion.
 */
export function computeHardwareSurrogateCost(
  ops: readonly CircuitOp[],
  metrics: MeasuredMetrics,
  numQubits: number,
  topology: "heavy_hex" | "qccd",
): number {
  if (topology === "heavy_hex") {
    const heron = BACKEND_ASSUMPTIONS.heron_r2_heavy_hex
    const p1 = heron.p1.value
    const p2 = heron.p2.value
    const pm = heron.pm.value
    const { map, allPairsDist } = getHeavyHexTopologyCache()
    const V = map.numQubits
    const layout = numQubits <= V ? degreeCenteredLayoutPath(map, ops, numQubits) : []
    const n1 = countDecomposed1Q(ops)
    let cost = -n1 * Math.log(1 - p1) - metrics.measurements * Math.log(1 - pm)
    for (const g of ops) {
      for (const [u, v] of twoQubitInteractions(g)) {
        const d =
          layout.length > Math.max(u, v)
            ? allPairsDist[layout[u] * V + layout[v]]
            : Math.min(8, Math.abs(u - v))
        cost += (1 + 2.2 * Math.max(0, d - 1)) * -Math.log(1 - p2)
      }
    }
    cost += metrics.depth * 0.00018
    return Number(cost.toFixed(6))
  }

  // QCCD Trapped-Ion surrogate: all-to-all (0 SWAPs), penalizes consecutive non-overlapping 2Q zone switches
  const qccd = BACKEND_ASSUMPTIONS.qccd_all_to_all
  const p1 = qccd.p1.value
  const p2 = qccd.p2.value
  const pm = qccd.pm.value
  const n1 = countDecomposed1Q(ops)
  const base2Q = nativeTwoQubitCount(ops, qccd.decomposition)
  let zoneSwitches = 0
  let prevPairKey = ""
  for (const g of ops) {
    const pairs = twoQubitInteractions(g)
    for (const [a, b] of pairs) {
      const key = a < b ? `${a}:${b}` : `${b}:${a}`
      if (prevPairKey && prevPairKey !== key) zoneSwitches++
      prevPairKey = key
    }
  }
  const cost =
    -n1 * Math.log(1 - p1) +
    -base2Q * Math.log(1 - p2) +
    -metrics.measurements * Math.log(1 - pm) +
    zoneSwitches * 0.00045 +
    metrics.depth * 0.00012
  return Number(cost.toFixed(6))
}

/**
 * Tier-2 exact post-routing hardware lowering and Effective Log-Infidelity Cost `C_hw` for top-K elites
 * and RFC 8785 receipt recording.
 */
export function computeExactHardwareFitness(
  ops: readonly CircuitOp[],
  metrics: MeasuredMetrics,
  numQubits: number,
  topology: "heavy_hex" | "qccd",
  routingSeed: number,
): HardwareFitnessBreakdown {
  const resets = ops.filter((g) => g.op === "reset").length
  const conditionalOps = ops.filter((g) => g.condition !== undefined).length

  if (topology === "heavy_hex") {
    const heron = BACKEND_ASSUMPTIONS.heron_r2_heavy_hex
    const { map, sha256 } = getHeavyHexTopologyCache()
    const routing = estimateRoutingSwapsWithPlacement(ops, numQubits, map, "degree_centered")
    const insertedSwaps = routing.ok ? routing.swaps : Math.max(0, numQubits - 2) * 2
    const native1q = countDecomposed1Q(ops)
    const logicalNative2q = nativeTwoQubitCount(ops, heron.decomposition)
    const native2q = logicalNative2q + 3 * insertedSwaps

    // Spectator parallel-2Q crosstalk estimate: excess 2Q density per layer
    const parallel2qLayers = Math.max(0, logicalNative2q - metrics.depth)
    const p1 = heron.p1.value
    const p2 = heron.p2.value
    const pm = heron.pm.value

    // Superconducting timing model: ~32 ns 1Q, ~68 ns 2Q ECR/CZ, ~680 ns readout/feed-forward, T2_eff ~ 180_000 ns
    const criticalPathNs =
      metrics.depth * 68 + insertedSwaps * 204 + metrics.measurements * 650 + resets * 500 + (conditionalOps > 0 ? 450 : 0)
    const decoherenceCost = (criticalPathNs / 180_000) * Math.min(numQubits, 8) * 0.12
    const gateLogInfidelity =
      -native1q * Math.log(1 - p1) - native2q * Math.log(1 - p2) - metrics.measurements * Math.log(1 - pm)
    const crosstalkCost = parallel2qLayers * (0.15 * p2)
    const totalHwCost = Number((gateLogInfidelity + crosstalkCost + decoherenceCost).toFixed(6))
    const estFidelity = Number(Math.exp(-totalHwCost).toFixed(6))

    return {
      architecture: "heavy_hex",
      device_id: `heron_r2_preset_${BACKEND_ASSUMPTIONS.asOf.replace(/-/g, "_")}`,
      coupling_map_sha256: sha256,
      routing_seed: routingSeed,
      post_routing_metrics: {
        native_1q_count: native1q,
        native_2q_count: native2q,
        inserted_swaps: insertedSwaps,
        shuttle_ops: 0,
        split_merge_ops: 0,
        critical_path_ns: criticalPathNs,
        estimated_process_fidelity: estFidelity,
        total_hw_cost: totalHwCost,
      },
    }
  }

  // QCCD Trapped-Ion exact zone-shuttling & split/merge model
  const qccd = BACKEND_ASSUMPTIONS.qccd_all_to_all
  const native1q = countDecomposed1Q(ops)
  let native2q = 0
  for (const g of ops) {
    if (g.op === "cx" || g.op === "cz" || g.op === "rzz") native2q += 1
    else if (g.op === "ccx") native2q += 6
    // Note: QCCD executes logical SWAP via physical ion junction swap / relabeling (0 entangling 2Q gates)
  }

  let shuttleOps = 0
  let splitMergeOps = 0
  let activeZone: [number, number] | null = null
  for (const g of ops) {
    if (g.op === "swap") {
      shuttleOps += 1
      continue
    }
    const pairs = twoQubitInteractions(g)
    for (const [a, b] of pairs) {
      const lo = Math.min(a, b)
      const hi = Math.max(a, b)
      if (!activeZone) {
        activeZone = [lo, hi]
        shuttleOps += 1
      } else if (activeZone[0] !== lo || activeZone[1] !== hi) {
        const sharesIon = activeZone[0] === lo || activeZone[0] === hi || activeZone[1] === lo || activeZone[1] === hi
        splitMergeOps += sharesIon ? 2 : 1
        shuttleOps += 1
        activeZone = [lo, hi]
      }
    }
  }

  const p1 = qccd.p1.value
  const p2 = qccd.p2.value
  const pm = qccd.pm.value
  // Trapped-ion timing: ~25 us 1Q, ~220 us 2Q, ~180 us shuttle/split, T2_eff ~ 2.5 s (2_500_000_000 ns)
  const criticalPathNs =
    metrics.depth * 140_000 +
    shuttleOps * 110_000 +
    splitMergeOps * 95_000 +
    metrics.measurements * 350_000 +
    resets * 120_000
  const decoherenceCost = (criticalPathNs / 2_500_000_000) * Math.min(numQubits, 8)
  const phononHeatingCost = splitMergeOps * 0.00025 + shuttleOps * 0.0001
  const gateLogInfidelity =
    -native1q * Math.log(1 - p1) - native2q * Math.log(1 - p2) - metrics.measurements * Math.log(1 - pm)
  const totalHwCost = Number((gateLogInfidelity + phononHeatingCost + decoherenceCost).toFixed(6))
  const estFidelity = Number(Math.exp(-totalHwCost).toFixed(6))

  return {
    architecture: "qccd",
    device_id: `qccd_all_to_all_preset_${BACKEND_ASSUMPTIONS.asOf.replace(/-/g, "_")}`,
    coupling_map_sha256: QCCD_COUPLING_SHA256,
    routing_seed: routingSeed,
    post_routing_metrics: {
      native_1q_count: native1q,
      native_2q_count: native2q,
      inserted_swaps: 0,
      shuttle_ops: shuttleOps,
      split_merge_ops: splitMergeOps,
      critical_path_ns: criticalPathNs,
      estimated_process_fidelity: estFidelity,
      total_hw_cost: totalHwCost,
    },
  }
}

export interface PassCandidate {
  passes: PassName[]
  metrics: MeasuredMetrics
  fitness: number
  qasm: string
  ops: CircuitOp[]
  hardwareBreakdown?: HardwareFitnessBreakdown
}

export interface PassSearchOptions {
  seed?: number
  population?: number
  generations?: number
  maxGenomeLength?: number
  /** Skip the search for circuits with more operations than this (the passes are O(n²) in the worst case). */
  maxOps?: number
  /** Target topology scoring mode: `"logical"` (default), `"heavy_hex"` (Heron r2), or `"qccd"` (Trapped-Ion). */
  topology?: PassSearchTopology
}

export interface PassSearchResult {
  ok: boolean
  error?: string
  numQubits: number
  seed: number
  population: number
  generations: number
  topology: PassSearchTopology
  fitnessFormula: string
  baseline: PassCandidate | null
  fixedPipeline: PassCandidate | null
  best: PassCandidate | null
  bestFoundInGeneration: number
  evaluations: number
  equivalence: EquivalenceVerdict | null
  localWindowVerification?: CompositionalWindowReport | null
  cptpEquivalence?: CptpEquivalenceVerdict | null
  skippedReason?: string
}

export const DEFAULT_SEARCH_SEED = 20261130

function measuredFrom(m: {
  depth: number
  totalOps: number
  oneQubitGates: number
  twoQubitGates: number
  threeQubitGates: number
  measurements: number
}): MeasuredMetrics {
  return {
    depth: m.depth,
    totalOps: m.totalOps,
    oneQubitGates: m.oneQubitGates,
    twoQubitGates: m.twoQubitGates,
    threeQubitGates: m.threeQubitGates,
    measurements: m.measurements,
  }
}

function better(a: PassCandidate, b: PassCandidate): boolean {
  if (a.fitness !== b.fitness) return a.fitness < b.fitness
  if (a.passes.length !== b.passes.length) return a.passes.length < b.passes.length
  return a.passes.join(">") < b.passes.join(">")
}

export function searchPassOrderings(source: string, options: PassSearchOptions = {}): PassSearchResult {
  const seed = (options.seed ?? DEFAULT_SEARCH_SEED) >>> 0
  const population = Math.max(4, options.population ?? 12)
  const generations = Math.max(1, options.generations ?? 10)
  const maxLen = Math.max(1, options.maxGenomeLength ?? 6)
  const maxOps = options.maxOps ?? 1500
  const topology: PassSearchTopology = options.topology ?? "logical"
  const formula =
    topology === "heavy_hex"
      ? HEAVY_HEX_FITNESS_FORMULA
      : topology === "qccd"
        ? QCCD_FITNESS_FORMULA
        : FITNESS_FORMULA

  const empty: PassSearchResult = {
    ok: false,
    numQubits: 0,
    seed,
    population,
    generations,
    topology,
    fitnessFormula: formula,
    baseline: null,
    fixedPipeline: null,
    best: null,
    bestFoundInGeneration: 0,
    evaluations: 0,
    equivalence: null,
    localWindowVerification: null,
    cptpEquivalence: null,
  }

  const compiled = compileSource(source)
  if (compiled.schedule) {
    return { ...empty, error: "Optimization is unavailable for schedules with barriers or delays. Export the original OpenQASM to preserve timing." }
  }
  if (!compiled.ok) {
    return {
      ...empty,
      error: compiled.diagnostics.map((d) => `Line ${d.line}: ${d.message}`).join("; ") || "Compilation failed",
    }
  }
  const n = compiled.numQubits
  const baseOps = opsFromGates(compiled.gates)
  const baseMetrics = measuredFrom(compiled.metrics)
  const baseHw =
    topology !== "logical" ? computeExactHardwareFitness(baseOps, baseMetrics, n, topology, seed) : undefined
  const baseline: PassCandidate = {
    passes: [],
    metrics: baseMetrics,
    fitness: baseHw ? baseHw.post_routing_metrics.total_hw_cost : fitnessOf(baseMetrics),
    qasm: compiled.openqasm3,
    ops: baseOps,
    ...(baseHw ? { hardwareBreakdown: baseHw } : {}),
  }

  if (baseOps.length > maxOps) {
    return {
      ...empty,
      ok: true,
      numQubits: n,
      baseline,
      best: baseline,
      skippedReason: `${baseOps.length} operations exceeds the ${maxOps}-operation search limit`,
    }
  }

  const cache = new Map<string, PassCandidate>()
  const promoteExactHardware = (cand: PassCandidate): PassCandidate => {
    if (topology === "logical" || cand.hardwareBreakdown) return cand
    const hw = computeExactHardwareFitness(cand.ops, cand.metrics, n, topology, seed)
    cand.hardwareBreakdown = hw
    cand.fitness = hw.post_routing_metrics.total_hw_cost
    return cand
  }

  const evaluate = (passes: PassName[]): PassCandidate => {
    const key = passes.join(">")
    const hit = cache.get(key)
    if (hit) return hit
    const ops = applyPasses(baseOps, passes)
    const qasm = emitOpenQasm3(n, ops)
    const re = compileSource(qasm)
    if (!re.ok) {
      throw new Error(
        `optimised circuit failed to re-compile (${key}): ${re.diagnostics.map((d) => d.message).join("; ")}`,
      )
    }
    const metrics = measuredFrom(re.metrics)
    const fitness =
      topology === "logical"
        ? fitnessOf(metrics)
        : computeHardwareSurrogateCost(ops, metrics, n, topology)
    const cand: PassCandidate = { passes: [...passes], metrics, fitness, qasm, ops }
    cache.set(key, cand)
    return cand
  }

  try {
    const rng = createSeededRng(seed)
    const randInt = (k: number) => Math.floor(rng() * k)
    const randomPass = () => PASS_NAMES[randInt(PASS_NAMES.length)]
    const randomGenome = (): PassName[] => Array.from({ length: 1 + randInt(maxLen) }, randomPass)

    const fixedPipeline = promoteExactHardware(evaluate([...FIXED_PIPELINE]))
    let pop: PassName[][] = [[...FIXED_PIPELINE]]
    while (pop.length < population) pop.push(randomGenome())

    let best = better(baseline, fixedPipeline) ? baseline : fixedPipeline
    let bestGen = 0
    const TOP_K_EXACT = 5
    for (let gen = 0; gen < generations; gen++) {
      const proxyScored = pop.map(evaluate).sort((a, b) => (better(a, b) ? -1 : better(b, a) ? 1 : 0))
      if (topology !== "logical") {
        for (let k = 0; k < Math.min(TOP_K_EXACT, proxyScored.length); k++) {
          promoteExactHardware(proxyScored[k])
        }
      }
      const scored = proxyScored.sort((a, b) => (better(a, b) ? -1 : better(b, a) ? 1 : 0))
      if (better(scored[0], best)) {
        best = promoteExactHardware(scored[0])
        bestGen = gen
      }
      if (gen === generations - 1) break
      const tournament = () => {
        const a = scored[randInt(scored.length)]
        const b = scored[randInt(scored.length)]
        return better(a, b) ? a.passes : b.passes
      }
      const next: PassName[][] = scored.slice(0, Math.min(4, scored.length)).map((c) => [...c.passes])
      while (next.length < population) {
        const pa = tournament()
        const pb = tournament()
        let child = pa.slice(0, randInt(pa.length + 1)).concat(pb.slice(randInt(pb.length + 1)))
        if (child.length === 0) child = [randomPass()]
        if (rng() < 0.35) {
          const kind = randInt(3)
          if (kind === 0) child[randInt(child.length)] = randomPass()
          else if (kind === 1) child.splice(randInt(child.length + 1), 0, randomPass())
          else if (child.length > 1) child.splice(randInt(child.length), 1)
        }
        next.push(child.slice(0, maxLen))
      }
      pop = next
    }

    promoteExactHardware(best)
    const { report: rawWindowReport } = applyPassesWithCertificates(baseOps, best.passes)
    const replayCheck = replayLocalWindowCertificates(baseOps, best.ops, n, rawWindowReport)
    const localWindowVerification: CompositionalWindowReport = replayCheck.ok
      ? rawWindowReport
      : { ...rawWindowReport, all_windows_verified: false }
    const equivalence = checkEquivalence(baseOps, best.ops, n)
    const cptpEquivalence =
      equivalence.status === "UNVERIFIED" && n <= MAX_CPTP_QUBITS
        ? checkCptpChannelEquivalence(baseOps, best.ops, n)
        : null

    return {
      ok: true,
      numQubits: n,
      seed,
      population,
      generations,
      topology,
      fitnessFormula: formula,
      baseline,
      fixedPipeline,
      best,
      bestFoundInGeneration: bestGen,
      evaluations: cache.size,
      equivalence,
      localWindowVerification,
      cptpEquivalence,
    }
  } catch (err) {
    return { ...empty, numQubits: n, baseline, error: err instanceof Error ? err.message : "Pass search failed" }
  }
}
