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
import { compileSource, createSeededRng, type GateOp } from "./engine.ts"
import { cloneOp, emitOpenQasm3, opsFromGates, type CircuitOp } from "./circuit-ops.ts"
import { checkEquivalence, type EquivalenceVerdict } from "./equivalence.ts"

export type PassName = "cancel-inverses" | "fuse-rotations" | "commute-schedule"
export const PASS_NAMES: readonly PassName[] = ["cancel-inverses", "fuse-rotations", "commute-schedule"]

export const PASS_DESCRIPTIONS: Record<PassName, string> = {
  "cancel-inverses": "Remove adjacent gate pairs whose product is the identity",
  "fuse-rotations": "Merge adjacent same-axis rotations and phase gates",
  "commute-schedule": "Re-order commuting gates and pack them into wire-disjoint layers",
}

const TWO_PI = 2 * Math.PI
const EPS = 1e-12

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

export function cancelAdjacentInverses(ops: readonly CircuitOp[]): CircuitOp[] {
  const kept: (CircuitOp | null)[] = ops.map(cloneOp)
  const stacks: number[][] = []
  for (let i = 0; i < kept.length; i++) {
    const g = kept[i] as CircuitOp
    const p = adjacentPredecessor(stacks, g, kept)
    if (p >= 0 && isInversePair(kept[p] as CircuitOp, g)) {
      kept[p] = null
      kept[i] = null
      for (const q of g.qubits) stacks[q].pop()
      continue
    }
    for (const q of g.qubits) (stacks[q] ??= []).push(i)
  }
  return kept.filter((g): g is CircuitOp => g !== null)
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

export function fuseRotations(ops: readonly CircuitOp[]): CircuitOp[] {
  const out: (CircuitOp | null)[] = ops.map(cloneOp)
  const stacks: number[][] = []
  for (let i = 0; i < out.length; i++) {
    const g = out[i] as CircuitOp
    const p = adjacentPredecessor(stacks, g, out)
    if (p >= 0) {
      const fused = fusePair(out[p] as CircuitOp, g)
      if (fused !== undefined) {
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
    for (const q of g.qubits) (stacks[q] ??= []).push(i)
  }
  return out.filter((g): g is CircuitOp => g !== null)
}

// ── commute-schedule ────────────────────────────────────────────────────────────────────────────

type Axis = "Z" | "X" | "G"
const Z1 = new Set<GateOp>(["z", "s", "sdg", "t", "tdg", "rz", "p"])
const X1 = new Set<GateOp>(["x", "rx", "sx"])

function axisOn(g: CircuitOp, q: number): Axis {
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

export function commuteSchedule(ops: readonly CircuitOp[]): CircuitOp[] {
  const n = ops.length
  const succs: number[][] = ops.map(() => [])
  const indeg = new Array<number>(n).fill(0)
  const onWire: number[][] = []
  for (let j = 0; j < n; j++) {
    const seen = new Set<number>()
    for (const q of ops[j].qubits) {
      for (const i of onWire[q] ?? []) {
        if (seen.has(i)) continue
        seen.add(i)
        if (!opsCommute(ops[i], ops[j])) {
          succs[i].push(j)
          indeg[j]++
        }
      }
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
  return order.map((i) => cloneOp(ops[i]))
}

// ── pipeline and seeded search ──────────────────────────────────────────────────────────────────

export function applyPass(ops: readonly CircuitOp[], pass: PassName): CircuitOp[] {
  if (pass === "cancel-inverses") return cancelAdjacentInverses(ops)
  if (pass === "fuse-rotations") return fuseRotations(ops)
  return commuteSchedule(ops)
}

export function applyPasses(ops: readonly CircuitOp[], passes: readonly PassName[]): CircuitOp[] {
  let cur = ops.map(cloneOp)
  for (const p of passes) cur = applyPass(cur, p)
  return cur
}

export const FIXED_PIPELINE: readonly PassName[] = ["cancel-inverses", "fuse-rotations", "commute-schedule", "cancel-inverses"]

export const FITNESS_FORMULA =
  "fitness = 10·N2q + 20·N3q + depth + 0.01·Nops (lower is better; every count is measured by compileSource on the emitted OpenQASM 3.0)"

export interface MeasuredMetrics {
  depth: number
  totalOps: number
  oneQubitGates: number
  twoQubitGates: number
  threeQubitGates: number
  measurements: number
}

export function fitnessOf(m: MeasuredMetrics): number {
  return Number((10 * m.twoQubitGates + 20 * m.threeQubitGates + m.depth + 0.01 * m.totalOps).toFixed(4))
}

export interface PassCandidate {
  passes: PassName[]
  metrics: MeasuredMetrics
  fitness: number
  qasm: string
  ops: CircuitOp[]
}

export interface PassSearchOptions {
  seed?: number
  population?: number
  generations?: number
  maxGenomeLength?: number
  /** Skip the search for circuits with more operations than this (the passes are O(n²) in the worst case). */
  maxOps?: number
}

export interface PassSearchResult {
  ok: boolean
  error?: string
  numQubits: number
  seed: number
  population: number
  generations: number
  fitnessFormula: string
  baseline: PassCandidate | null
  fixedPipeline: PassCandidate | null
  best: PassCandidate | null
  bestFoundInGeneration: number
  evaluations: number
  equivalence: EquivalenceVerdict | null
  skippedReason?: string
}

export const DEFAULT_SEARCH_SEED = 20261130

function measuredFrom(m: { depth: number; totalOps: number; oneQubitGates: number; twoQubitGates: number; threeQubitGates: number; measurements: number }): MeasuredMetrics {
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
  const empty: PassSearchResult = {
    ok: false,
    numQubits: 0,
    seed,
    population,
    generations,
    fitnessFormula: FITNESS_FORMULA,
    baseline: null,
    fixedPipeline: null,
    best: null,
    bestFoundInGeneration: 0,
    evaluations: 0,
    equivalence: null,
  }

  const compiled = compileSource(source)
  if (!compiled.ok) {
    return { ...empty, error: compiled.diagnostics.map((d) => `Line ${d.line}: ${d.message}`).join("; ") || "Compilation failed" }
  }
  const n = compiled.numQubits
  const baseOps = opsFromGates(compiled.gates)
  const baseMetrics = measuredFrom(compiled.metrics)
  const baseline: PassCandidate = { passes: [], metrics: baseMetrics, fitness: fitnessOf(baseMetrics), qasm: compiled.openqasm3, ops: baseOps }

  if (baseOps.length > maxOps) {
    return { ...empty, ok: true, numQubits: n, baseline, best: baseline, skippedReason: `${baseOps.length} operations exceeds the ${maxOps}-operation search limit` }
  }

  const cache = new Map<string, PassCandidate>()
  const evaluate = (passes: PassName[]): PassCandidate => {
    const key = passes.join(">")
    const hit = cache.get(key)
    if (hit) return hit
    const ops = applyPasses(baseOps, passes)
    const qasm = emitOpenQasm3(n, ops)
    const re = compileSource(qasm)
    if (!re.ok) throw new Error(`optimised circuit failed to re-compile (${key}): ${re.diagnostics.map((d) => d.message).join("; ")}`)
    const metrics = measuredFrom(re.metrics)
    const cand: PassCandidate = { passes: [...passes], metrics, fitness: fitnessOf(metrics), qasm, ops }
    cache.set(key, cand)
    return cand
  }

  try {
    const rng = createSeededRng(seed)
    const randInt = (k: number) => Math.floor(rng() * k)
    const randomPass = () => PASS_NAMES[randInt(PASS_NAMES.length)]
    const randomGenome = (): PassName[] => Array.from({ length: 1 + randInt(maxLen) }, randomPass)

    const fixedPipeline = evaluate([...FIXED_PIPELINE])
    let pop: PassName[][] = [[...FIXED_PIPELINE]]
    while (pop.length < population) pop.push(randomGenome())

    let best = fixedPipeline
    let bestGen = 0
    for (let gen = 0; gen < generations; gen++) {
      const scored = pop.map(evaluate).sort((a, b) => (better(a, b) ? -1 : better(b, a) ? 1 : 0))
      if (better(scored[0], best)) {
        best = scored[0]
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

    const equivalence = checkEquivalence(baseOps, best.ops, n)
    return {
      ok: true,
      numQubits: n,
      seed,
      population,
      generations,
      fitnessFormula: FITNESS_FORMULA,
      baseline,
      fixedPipeline,
      best,
      bestFoundInGeneration: bestGen,
      evaluations: cache.size,
      equivalence,
    }
  } catch (err) {
    return { ...empty, numQubits: n, baseline, error: err instanceof Error ? err.message : "Pass search failed" }
  }
}
