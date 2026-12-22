import { analyze as analyzePanel } from "../calibration/analysis.ts"

/** Experiment 03. The random draw fixed the echo order before acquisition. */
export const IDS: readonly string[] = Object.freeze([
  "pre_q0", "pre_q1", "pre_q2", "pre_q3",
  "echo_null", "echo_pi",
  "post_q0", "post_q1", "post_q2", "post_q3",
])

type Counts = Record<string, Record<string, number>>

function inventory(counts: Counts) {
  if (!counts || typeof counts !== "object" || Array.isArray(counts))
    throw new Error("Expected a count map")
  const proto = Object.getPrototypeOf(counts)
  if ((proto !== null && proto !== Object.prototype) || Reflect.ownKeys(counts).length !== IDS.length)
    throw new Error("Invalid echo inventory")
  const rows: Counts = Object.create(null)
  for (const id of IDS) {
    const prop = Object.getOwnPropertyDescriptor(counts, id)
    if (!prop?.enumerable || !("value" in prop)) throw new Error(`Invalid or missing circuit ${id}`)
    rows[id] = prop.value
  }
  return rows
}

/** Both panels use the same one-hot, distinct-position and 1,000-shot checks
 * as Experiment 02. Never choose a mapping from the size of the echo change. */
export function analyze(counts: Counts) {
  const rows = inventory(counts)
  const panel = (side: "pre" | "post") => analyzePanel({
    probe_q0: rows[`${side}_q0`],
    probe_q1: rows[`${side}_q1`],
    probe_q2: rows[`${side}_q2`],
    probe_q3: rows[`${side}_q3`],
    echo_null: rows.echo_null,
    echo_pi: rows.echo_pi,
  })
  const before = panel("pre")
  const after = panel("post")
  const pre = { probes: before.probes, mapping: before.mapping }
  const post = { probes: after.probes, mapping: after.mapping }
  const status: "agree" | "disagree" | "inconclusive" =
    !pre.mapping || !post.mapping ? "inconclusive" :
      pre.mapping.every((bit, i) => bit === post.mapping?.[i]) ? "agree" : "disagree"

  // Compare the same word on both sides, even when the mode changes.
  const driftPP = pre.probes.map(({ word, hits }, i) => {
    const postHits = Object.getOwnPropertyDescriptor(rows[`post_q${i}`], word)?.value ?? 0
    return (postHits - hits) * 100 / 1000
  })
  return {
    pre, post, status, driftPP,
    mapping: status === "agree" ? pre.mapping : null,
    raw: before.raw,
    mapped: status === "agree" ? before.mapped : null,
  }
}
