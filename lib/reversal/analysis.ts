import { analyze as analyzeEcho } from "../echo/analysis.ts"

/** Experiment 04. The frozen draw placed π first in block 1 and zero first in block 2. */
const PRE = ["pre_q0", "pre_q1", "pre_q2", "pre_q3"]
const POST = ["post_q0", "post_q1", "post_q2", "post_q3"]
export const IDS: readonly string[] = Object.freeze([
  ...PRE, "b1_pi", "b1_null", "b2_null", "b2_pi", ...POST,
])
const SHOTS = 1000
// For eight means of indicators(reversed) - indicators(declared) in [-1, 1],
// round 100 * sqrt(2 * ln(2 * 8 / 0.05) / 1000) up to the next 0.01 pp.
const MARGIN_PP = 10.75
type Histogram = Record<string, number>
type Counts = Record<string, Histogram>

function inventory(counts: Counts) {
  if (!counts || typeof counts !== "object" || Array.isArray(counts))
    throw new Error("Expected a count map")
  const proto = Object.getPrototypeOf(counts)
  if ((proto !== null && proto !== Object.prototype) || Reflect.ownKeys(counts).length !== IDS.length)
    throw new Error("Invalid reversal inventory")
  const rows: Counts = Object.create(null)
  for (const id of IDS) {
    const prop = Object.getOwnPropertyDescriptor(counts, id)
    if (!prop?.enumerable || !("value" in prop)) throw new Error(`Invalid or missing circuit ${id}`)
    rows[id] = prop.value
  }
  return rows
}

function hits(row: Histogram, word: string): number {
  return Object.getOwnPropertyDescriptor(row, word)?.value ?? 0
}

function dark(row: Histogram) {
  return hits(row, "0000") + hits(row, "0101") + hits(row, "1010")
}

export function analyze(counts: Counts) {
  const { b1_pi, b1_null, b2_null, b2_pi, ...probes } = inventory(counts)
  // Experiment 03 validates every word, count and 1,000-shot total in both subsets.
  // The same individual probe histograms bracket both blocks, without pooling.
  const first = analyzeEcho({ ...probes, echo_null: b1_null, echo_pi: b1_pi })
  const second = analyzeEcho({ ...probes, echo_null: b2_null, echo_pi: b2_pi })
  const { pre, post, driftPP, mapping, status } = first
  const tests = [...PRE, ...POST].map((id, i) => {
    const declared = pre.probes[i % PRE.length].expected
    const reversed = declared.split("").reverse().join("")
    const declaredHits = hits(probes[id], declared)
    const reversedHits = hits(probes[id], reversed)
    return { id, declared, reversed, declaredHits, reversedHits, gapPP: (reversedHits - declaredHits) * 100 / SHOTS }
  })
  // The directional contrast cannot authorize a decoder or alter the raw echoes.
  const direction: "reversed" | "declared" | "inconclusive" =
    tests.every(t => t.gapPP > MARGIN_PP) ? "reversed" :
      tests.every(t => t.gapPP < -MARGIN_PP) ? "declared" : "inconclusive"

  const z1 = dark(b1_null), z2 = dark(b2_null), p1 = dark(b1_pi), p2 = dark(b2_pi)
  const mean = {
    nullDark: (z1 + z2) / (2 * SHOTS),
    piDark: (p1 + p2) / (2 * SHOTS),
    liftPP: (p1 + p2 - z1 - z2) * 100 / (2 * SHOTS),
  }
  const orderGapPP = ((p1 - z1) - (p2 - z2)) * 100 / SHOTS
  return { pre, post, driftPP, mapping, status, tests, direction, blocks: [first.raw, second.raw], mean, orderGapPP }
}
