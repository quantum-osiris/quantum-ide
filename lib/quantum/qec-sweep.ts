import { createSeededRng } from "./engine.ts"
import { wilsonConfidenceInterval95 } from "./qec-breakeven.ts"

/** One round of a bit-flip repetition memory, independent data faults and
 * perfect checks. The two errors compatible with a syndrome are complements.
 * Decoding the lighter one fails exactly when the actual weight exceeds d/2. */
export function repetitionSweep(seed: number, distance: 3 | 5 | 7, trials = 100_000) {
  if (!Number.isSafeInteger(seed) || ![3, 5, 7].includes(distance)
      || !Number.isSafeInteger(trials) || trials < 1 || trials > 500_000) throw new Error("Invalid memory sweep settings.")
  const rng = createSeededRng(seed)
  const points = Array.from({ length: 13 }, (_, index) => {
    const p = 10 ** (-3 + index / 6)
    let failures = 0
    for (let i = 0; i < trials; i++) {
      let weight = 0
      for (let q = 0; q < distance; q++) if (rng() < p) weight++
      if (2 * weight > distance) failures++
    }
    return { p, failures, rate: failures / trials, ci: wilsonConfidenceInterval95(failures, trials) }
  })
  return { evidence: "[SIM]" as const, seed, trials, distance, points }
}
