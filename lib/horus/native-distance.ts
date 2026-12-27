import { jcsCanonicalize } from "../osiris/jcs.ts"
import { wilsonConfidenceInterval95 } from "../quantum/qec-breakeven.ts"
import type { NoisyPreset } from "./native-experiments.ts"

export const DISTANCES = [3, 5, 7, 9] as const
export const DISTANCE_GRID = [.001, .003, .006, .01, .02, .03, .05, .075, .1] as const
export const DISTANCE_POINTS = DISTANCES.length * DISTANCE_GRID.length

type Point = {
  distance: number; p: number; seed: number; failures: number; rate: number; delta: number | null
  ci: [number, number]; p1: number; readout: number
}
type Crossing = {
  lower: number; higher: number; left: number; right: number; estimate: number
  direction: "loss" | "gain"; confirmed: boolean
}
export type DistanceSweep = {
  schema: "qal.distance.v1"; tier: "[SIM]"; hardware: false; model: NoisyPreset
  seed: number; shotsPerPoint: number; points: Point[]; crossings: Crossing[]
}

const width = DISTANCE_GRID.length
export const memoryDesign = {
  family: "bit-flip repetition memory", prepared: 1, basis: "Z", rounds: "d",
  decoder: "unit-cost space-time Viterbi v1", tieBreak: "majority of final data",
  estimator: "decoded logical bit differs from prepared bit per memory experiment",
  interval: "pointwise Wilson 95%", comparison: "rate minus rate at preceding distance",
  crossing: "adjacent distances, strict order reversal, log-p interpolation; confirmed = disjoint intervals at both endpoints",
  noise: "independent DEPOLARIZE1(p1) after X, DEPOLARIZE1(p/2) per CX operand, M(2p), ideal reset",
}

// Rebuild the exact fixed benchmark in the browser as well as on the server.
// Only scalar failure counts from the worker can vary. No uploaded Stim text.
export function memorySettings(i: number, model: NoisyPreset, seed: number,
  distance: number = DISTANCES[Math.floor(i / width)], pMicro = Math.round(DISTANCE_GRID[i % width] * 1e6)) {
  const p = pMicro / 1e6
  const p1 = Math.round(pMicro / (model === "heron" ? 6 : 5)) / 1e6
  return { distance, p, p1, readout: 2*p, seed: (seed + (i + 1)*0x06000001) >>> 0 }
}

export function memory({ distance: d, p, p1, readout }: ReturnType<typeof memorySettings>) {
  const data = Array.from({length:d}, (_,i) => i).join(" ")
  const checks = Array.from({length:d-1}, (_,i) => i + d)
  const layer = (side: number) => {
    const pairs = checks.flatMap((a,i) => [i + side, a]).join(" ")
    return "CX " + pairs + "\nDEPOLARIZE1(" + (p/2).toFixed(6) + ") " + pairs + "\n"
  }
  const m = "M(" + readout.toFixed(6) + ") "
  const round = "R " + checks.join(" ") + "\n" + layer(0) + layer(1) + m + checks.join(" ") + "\n"
  return "X " + data + "\nDEPOLARIZE1(" + p1.toFixed(6) + ") " + data + "\n" + round.repeat(d) + m + data + "\n"
}

export function distancePrograms(model: NoisyPreset, seed: number) {
  return Array.from({length:DISTANCE_POINTS}, (_,i) => {
    const s = memorySettings(i,model,seed)
    return {distance:s.distance, p:s.p, seed:s.seed, stim:memory(s)}
  })
}

// Bracket each strict sign change. A tie (including two zero-error samples)
// alone provides no evidence of reversal. Do not extrapolate beyond the grid.
function crossings(points: Point[]): Crossing[] {
  const out: Crossing[] = []
  const separated = (i: number) => {
    const a = points[i].ci, b = points[i-width].ci
    return a[1] < b[0] || b[1] < a[0]
  }
  for (let start = width; start < points.length; start += width) {
    let last = -1, previous = 0
    for (let i = start; i < start + width; i++) {
      const difference = points[i].failures - points[i-width].failures
      if (!difference) continue
      if (previous * difference < 0) {
        const left = points[last].p, right = points[i].p
        const estimate = last + 1 === i
          ? left * (right / left) ** (previous / (previous - difference))
          : Math.sqrt(points[last+1].p * points[i-1].p)
        out.push({
          lower:points[i-width].distance, higher:points[i].distance, left, right,
          estimate:Number(estimate.toFixed(10)), direction:difference > 0 ? "loss" : "gain",
          confirmed:separated(last) && separated(i),
        })
      }
      previous = difference
      last = i
    }
  }
  return out
}

export function distanceSweep(model: NoisyPreset, seed: number, shots: number, failures: number[]): DistanceSweep {
  if (failures.length !== DISTANCE_POINTS) throw RangeError("Incomplete distance sweep.")
  const points = failures.map((n,i) => {
    if (!Number.isInteger(n) || n < 0 || n > shots) throw RangeError("Invalid logical error count.")
    return {
      ...memorySettings(i,model,seed), failures:n, rate:n/shots, ci:wilsonConfidenceInterval95(n,shots),
      delta:i < width ? null : (n - failures[i-width]) / shots,
    }
  })
  return {schema:"qal.distance.v1",tier:"[SIM]",hardware:false,model,seed,shotsPerPoint:shots,points,crossings:crossings(points)}
}

export function distanceCsv({ model, shotsPerPoint, points }: DistanceSweep) {
  const csv = ["preset,distance,rounds,p2,p1,readout,seed,shots,failures,pL,wilson95_low,wilson95_high,delta_vs_previous_distance",
    ...points.map(r=>[model,r.distance,r.distance,r.p,r.p1,r.readout,r.seed,shotsPerPoint,r.failures,r.rate,...r.ci,r.delta].join(","))]
  return csv.join("\n")+"\n"
}

export function distanceArtifacts(report: DistanceSweep) {
  const { model, seed, shotsPerPoint } = report
  return {
    "distance.json":jcsCanonicalize(report),
    "distance.csv":distanceCsv(report),
    "circuits.json":jcsCanonicalize(distancePrograms(model,seed)),
    "manifest.json":jcsCanonicalize({schema:"qal.repetition.v1", ...memoryDesign, model, seed, shotsPerPoint,
      distances:DISTANCES, physicalErrorGrid:DISTANCE_GRID, hardware:false, tier:"[SIM]"}),
  }
}
