import { jcsCanonicalize } from "../osiris/jcs.ts"
import { wilsonConfidenceInterval95 } from "../quantum/qec-breakeven.ts"
import {
  DISTANCES, DISTANCE_GRID, DISTANCE_POINTS, distanceCsv, distancePrograms, distanceSweep,
  memory, memoryDesign, memorySettings, type DistanceSweep,
} from "./native-distance.ts"
import type { NoisyPreset } from "./native-experiments.ts"

export const REFINE_SHOTS = [16, 32, 128, 512, 1024, 2048, 4096, 8192, 16384] as const
const SETTINGS = 6
const PAIRS = DISTANCES.length - 1
const FRESH = PAIRS * SETTINGS * 2

export function refineBudget(shots: number) {
  if (!REFINE_SHOTS.some(value => shots === value)) throw RangeError("Unsupported refinement size.")
  const pilot = Math.min(2048, shots / 4)
  return { pilot, total: DISTANCE_POINTS * pilot + FRESH * shots }
}

type Direction = "gain" | "loss"
type Target = { left: number; right: number; estimate: number }
type Sample = { seed: number; failures: number; rate: number; ci: [number, number] }
type Row = {
  p: number; low: Sample; high: Sample; delta: number
  adjustedP: number; advantage: "lower" | "higher" | "uncertain"
}
type Pair = {
  lower: number; higher: number; target: Target | null; points: Row[]
  crossings: (Target & { direction: Direction })[]
  supported: { left: number; right: number; direction: Direction; adjustedP: number } | null
}
export type Refinement = {
  schema: "qal.refinement.v1"; tier: "[SIM]"; hardware: false; model: NoisyPreset
  seed: number; shotsPerPoint: number; pilot: DistanceSweep; pairs: Pair[]
}

// Keep every candidate in the pilot. Spend the fixed follow-up budget on
// the reversal with the strongest smaller endpoint gap, one per pair.
function choose(pilot: DistanceSweep, higher: number): Target | null {
  const rows = pilot.points.filter(row => row.distance === higher)
  const gap = (p: number) => Math.abs(rows.find(row => row.p === p)!.delta!)
  const [best] = pilot.crossings.filter(c => c.higher === higher).sort((a,b) =>
    Math.min(gap(b.left), gap(b.right)) - Math.min(gap(a.left), gap(a.right)) ||
    gap(b.left) + gap(b.right) - (gap(a.left) + gap(a.right)) || b.left - a.left)
  if (!best) return null
  return { left: best.left, right: best.right, estimate: best.estimate }
}

// Include flanking controls so a noisy pilot bracket can move. Work in
// even millionths to represent p/2 exactly in the six-place Stim format.
function refineGrid(target: Target | null) {
  if (!target) return [1000, 10000, 30000, 50000, 75000, 100000]
  const grid = DISTANCE_GRID.map(p => Math.round(p * 1e6))
  const a = Math.round(target.left * 1e6), b = Math.round(target.right * 1e6)
  const left = grid[grid.indexOf(a) - 1], right = grid[grid.indexOf(b) + 1]
  const segments = SETTINGS - 1 - Number(!!left) - Number(!!right)
  const points = left ? [left] : []
  for (let i = 0; i <= segments; i++) {
    points.push(2 * Math.round((a * (segments - i) + b * i) / (2 * segments)))
  }
  if (right) points.push(right)
  return points
}

export function refinementPlan(model: NoisyPreset, seed: number, shots: number, pilotCounts: number[]) {
  const pilot = distanceSweep(model, seed, refineBudget(shots).pilot, pilotCounts)
  const pairs = DISTANCES.slice(1).map((higher, i) => {
    const lower = DISTANCES[i]
    const target = choose(pilot, higher)
    const settings = refineGrid(target).flatMap((pMicro, j) => [lower, higher].map((distance, k) => {
      // Disjoint streams even when neighboring pairs test the same code and p.
      const index = DISTANCE_POINTS + (i * SETTINGS + j) * 2 + k
      const s = memorySettings(index, model, seed, distance, pMicro)
      return { distance, pMicro, seed: s.seed, p: s.p, stim: memory(s) }
    }))
    return { lower, higher, target, settings }
  })
  return { pilot, pairs }
}

// Fisher's exact conditional test for equal sample sizes. Given K failures,
// Pr(X=x) is proportional to C(n,x) C(n,K-x). Walk out from the mode so
// large factorials and tiny endpoint masses cannot overflow the normalizer.
// Both one-sided alternatives enter Holm, including the unobserved direction.
export function fisherTails(a: number, b: number, n: number): [number, number] {
  if (![a,b,n].every(Number.isInteger) || n < 1 || n > 16384 || Math.min(a,b) < 0 || Math.max(a,b) > n)
    throw RangeError("Invalid memory counts.")
  const k = a + b
  let mass = 1, total = 0, left = 0, right = 0
  for (let x = Math.floor(k / 2); x >= Math.max(0, k - n); x--) {
    const y = k - x
    total += mass
    if (x <= a) left += mass
    if (x >= a) right += mass
    if (x !== y) {
      total += mass
      if (y <= a) left += mass
      if (y >= a) right += mass
    }
    mass *= x * (n - y) / ((n - x + 1) * (y + 1))
  }
  return [left / total, right / total]
}

function holm(values: number[]) {
  const sorted = values.map((p,i) => ({ p, i })).sort((a,b) => a.p - b.p)
  const adjusted: number[] = []
  let previous = 0
  for (const [rank, { p, i }] of sorted.entries()) {
    previous = Math.min(1, Math.max(previous, (values.length - rank) * p))
    // Conservative reporting floor, including underflow at extreme tails.
    adjusted[i] = Math.max(1, Math.ceil(previous * 1e15)) / 1e15
  }
  return adjusted
}

function compare(pair: Pair) {
  let previous = -1
  for (const [i, row] of pair.points.entries()) {
    if (row.delta === 0) continue
    const direction = row.delta > 0 ? "loss" : "gain"
    const last = pair.points[previous]
    if (last && row.delta * last.delta < 0) {
      const estimate = previous + 1 === i
        ? last.p * (row.p / last.p) ** (last.delta / (last.delta - row.delta))
        : Math.sqrt(pair.points[previous+1].p * pair.points[i-1].p)
      pair.crossings.push({ left: last.p, right: row.p, direction, estimate: Number(estimate.toFixed(10)) })
    }
    previous = i
    if (row.advantage === "uncertain") continue
    // Simultaneous endpoint decisions allow selecting the tightest bracket
    // afterwards. Never claim significance for the interpolated location.
    for (const other of pair.points.slice(0, i)) {
      if (other.advantage === "uncertain" || other.advantage === row.advantage) continue
      const best = pair.supported
      if (!best || Math.round((row.p - other.p) * 1e6) < Math.round((best.right - best.left) * 1e6)) {
        pair.supported = { left: other.p, right: row.p, direction, adjustedP: Math.max(other.adjustedP, row.adjustedP) }
      }
    }
  }
}

export function refinementSweep(model: NoisyPreset, seed: number, shots: number,
  pilotCounts: number[], fresh: number[]): Refinement {
  const plan = refinementPlan(model, seed, shots, pilotCounts)
  if (fresh.length !== FRESH) throw RangeError("Incomplete confirmation sample.")
  const raw: number[] = []
  for (let i = 0; i < fresh.length; i += 2) raw.push(...fisherTails(fresh[i], fresh[i+1], shots))
  const adjusted = holm(raw)
  const pairs = plan.pairs.map(({ lower, higher, target, settings }, pairIndex) => {
    const pair: Pair = { lower, higher, target, points: [], crossings: [], supported: null }
    const offset = pairIndex * SETTINGS * 2
    const sample = (j: number): Sample => {
      const failures = fresh[offset+j]
      return { seed: settings[j].seed, failures, rate: failures / shots, ci: wilsonConfidenceInterval95(failures, shots) }
    }
    for (let j = 0; j < settings.length; j += 2) {
      const low = sample(j), high = sample(j + 1)
      const delta = (high.failures - low.failures) / shots
      const adjustedP = Math.min(adjusted[offset+j], adjusted[offset+j+1])
      pair.points.push({ p: settings[j].p, low, high, delta, adjustedP,
        advantage: adjustedP > .05 || !delta ? "uncertain" : delta > 0 ? "lower" : "higher" })
    }
    compare(pair)
    return pair
  })
  return { schema: "qal.refinement.v1", tier: "[SIM]", hardware: false, model, seed, shotsPerPoint: shots,
    pilot: plan.pilot, pairs }
}

export function refinementArtifacts(report: Refinement) {
  const { model, seed, shotsPerPoint, pilot, pairs } = report
  const plan = refinementPlan(model, seed, shotsPerPoint, pilot.points.map(r => r.failures))
  const programs = [...distancePrograms(model, seed), ...plan.pairs.flatMap(pair =>
    pair.settings.map(({ distance, p, seed, stim }) => ({ distance, p, seed, stim })))]
  const sample = (s: Sample) => [s.seed, s.failures, s.rate, ...s.ci]
  const csv = ["preset,lower,higher,p2,shots,low_seed,low_failures,low_rate,low_wilson_low,low_wilson_high,high_seed,high_failures,high_rate,high_wilson_low,high_wilson_high,delta,holm_p,advantage",
    ...pairs.flatMap(pair => pair.points.map(r => [model, pair.lower, pair.higher, r.p, shotsPerPoint,
      ...sample(r.low), ...sample(r.high), r.delta, r.adjustedP, r.advantage].join(",")))]
  return {
    "refinement.json": jcsCanonicalize(report),
    "refinement.csv": csv.join("\n") + "\n",
    "pilot.csv": distanceCsv(pilot),
    "circuits.json": jcsCanonicalize(programs),
    "manifest.json": jcsCanonicalize({
      ...memoryDesign, schema: "qal.adaptive-memory.v1", tier: "[SIM]", hardware: false, model, seed,
      pilotGrid: DISTANCE_GRID, pilotShots: pilot.shotsPerPoint, shotsPerPoint, totalShots: refineBudget(shotsPerPoint).total,
      selection: "one reversal per pair by maximum weaker endpoint gap, then sum of gaps, then higher left p",
      refinement: "six settings per pair including flanks and subdivided bracket or broad rescan, independent seeds",
      comparison: "longer minus shorter failure rate, fresh samples only",
      crossing: "strict reversal, log-p interpolation across adjacent non-ties or geometric center of ties",
      confidence: "narrowest opposite supported endpoint directions, Holm over 36 one-sided Fisher tests per run, alpha 0.05",
      adjustedP: "minimum adjusted directional p per row, maximum of the two endpoint values per bracket, floor 1e-15",
      limitation: "finite-distance repetition memory only, no confidence claim for interpolated locations or across separate runs",
    }),
  }
}
