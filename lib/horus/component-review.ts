/** Offline, read-only review of paired HORUS evaluation exports.
 * An imported file is NOT a trusted receipt. No result here authorizes admission.
 */
import { jcsSha256Hex, parseJsonStrict } from "../osiris/jcs.ts"

export const REVIEW_SCHEMA = "horus.component-review.v1"
export const MAX_REVIEW_BYTES = 2_000_000
export const MIN_PAIRS = 50
export const MAX_PAIRS = 1000
export const PRIMARY_METRICS = ["completion", "intervention", "recurrence"] as const
export type PrimaryMetric = typeof PRIMARY_METRICS[number]
type Verdict = "PASS" | "FAIL" | "UNKNOWN"

export interface Observation {
  receipt_sha256: string
  integrity: Verdict
  acceptance: Verdict
  interventions: number
  recurrences: number
  governance_violations: number
}
export interface EvaluationPair {
  task_id: string
  input_sha256: string
  acceptance_sha256: string
  baseline: Observation
  candidate: Observation
}
export interface EvaluationExport {
  schema: typeof REVIEW_SCHEMA
  component: string
  baseline_sha256: string
  candidate_sha256: string
  suite_sha256: string
  protocol_sha256: string
  primary: PrimaryMetric
  pairs: EvaluationPair[]
}
type Totals = { completion: number; interventions: number; recurrences: number; governance: number; unresolved: number }
export interface Review {
  component: string
  primary: PrimaryMetric
  pairCount: number
  baseline: Totals
  candidate: Totals
  completionDelta: number
  interventionReduction: number | null
  recurrenceReduction: number | null
  improvedPairs: number
  regressedPairs: number
  signP: number
  disposition: "INSUFFICIENT_EVIDENCE" | "QUARANTINE_RECOMMENDED" | "REVIEW_REQUIRED"
  reasons: string[]
  exportSha256: string
}

function record(v: unknown, names: readonly string[], path: string): Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) throw new Error(path + " must be an object")
  const r = v as Record<string, unknown>
  if (Object.keys(r).length !== names.length || names.some(k => !Object.hasOwn(r, k))) {
    throw new Error(path + " has missing or unknown fields")
  }
  return r
}
function digest(v: unknown, path: string): string {
  if (typeof v !== "string" || !/^[a-f0-9]{64}$/.test(v)) throw new Error(path + " must be a lowercase SHA-256")
  return v
}
function identifier(v: unknown, path: string): string {
  if (typeof v !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(v)) throw new Error(path + " is not a valid identifier")
  return v
}
function count(v: unknown, path: string): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0 || v > 1_000_000) throw new Error(path + " must be a bounded nonnegative integer")
  return v
}
function verdict(v: unknown, path: string): Verdict {
  if (v !== "PASS" && v !== "FAIL" && v !== "UNKNOWN") throw new Error(path + " must be PASS, FAIL or UNKNOWN")
  return v
}
function observation(v: unknown, path: string): Observation {
  const o = record(v, ["receipt_sha256", "integrity", "acceptance", "interventions", "recurrences", "governance_violations"], path)
  return {
    receipt_sha256: digest(o.receipt_sha256, path + ".receipt_sha256"),
    integrity: verdict(o.integrity, path + ".integrity"),
    acceptance: verdict(o.acceptance, path + ".acceptance"),
    interventions: count(o.interventions, path + ".interventions"),
    recurrences: count(o.recurrences, path + ".recurrences"),
    governance_violations: count(o.governance_violations, path + ".governance_violations"),
  }
}

export function parseEvaluationExport(raw: string): EvaluationExport {
  // Reuse the workbench's strict parser, including duplicate-key and Unicode rejection.
  const v = record(parseJsonStrict(raw, { maxBytes: MAX_REVIEW_BYTES, maxDepth: 12 }),
    ["schema", "component", "baseline_sha256", "candidate_sha256", "suite_sha256", "protocol_sha256", "primary", "pairs"], "export")
  if (v.schema !== REVIEW_SCHEMA) throw new Error("Unsupported review schema")
  if (!(PRIMARY_METRICS as readonly unknown[]).includes(v.primary)) throw new Error("Predeclared primary metric required")
  if (!Array.isArray(v.pairs) || v.pairs.length > MAX_PAIRS) throw new Error("pairs must contain at most " + MAX_PAIRS + " task pairs")
  const taskIds = new Set<string>()
  const receipts = new Set<string>()
  const pairs = v.pairs.map((entry, i) => {
    const path = "pairs[" + i + "]"
    const p = record(entry, ["task_id", "input_sha256", "acceptance_sha256", "baseline", "candidate"], path)
    const task_id = identifier(p.task_id, path + ".task_id")
    if (taskIds.has(task_id)) throw new Error("Duplicate task ID: " + task_id)
    taskIds.add(task_id)
    const baseline = observation(p.baseline, path + ".baseline")
    const candidate = observation(p.candidate, path + ".candidate")
    for (const a of [baseline, candidate]) {
      if (receipts.has(a.receipt_sha256)) throw new Error("Duplicate observation receipt")
      receipts.add(a.receipt_sha256)
    }
    return { task_id, input_sha256: digest(p.input_sha256, path + ".input_sha256"),
      acceptance_sha256: digest(p.acceptance_sha256, path + ".acceptance_sha256"), baseline, candidate }
  })
  const baseline_sha256 = digest(v.baseline_sha256, "baseline_sha256")
  const candidate_sha256 = digest(v.candidate_sha256, "candidate_sha256")
  if (baseline_sha256 === candidate_sha256) throw new Error("Baseline and candidate must differ")
  return { schema: REVIEW_SCHEMA, component: identifier(v.component, "component"),
    baseline_sha256, candidate_sha256, suite_sha256: digest(v.suite_sha256, "suite_sha256"),
    protocol_sha256: digest(v.protocol_sha256, "protocol_sha256"), primary: v.primary as PrimaryMetric, pairs }
}
function completed(o: Observation): number {
  return Number(o.integrity === "PASS" && o.acceptance === "PASS")
}
function totals(pairs: EvaluationPair[], arm: "baseline" | "candidate"): Totals {
  return pairs.reduce((a, p) => {
    const o = p[arm]
    return { completion: a.completion + completed(o), interventions: a.interventions + o.interventions,
      recurrences: a.recurrences + o.recurrences, governance: a.governance + o.governance_violations,
      unresolved: a.unresolved + Number(o.integrity !== "PASS" || o.acceptance === "UNKNOWN") }
  }, { completion: 0, interventions: 0, recurrences: 0, governance: 0, unresolved: 0 })
}
function reduction(a: number, b: number): number | null {
  return a === 0 ? null : (a - b) / a
}
/** Exact one-sided paired sign test, conditioning on non-tied pairs.
 * Compute from k=0 using the binomial recurrence (n <= 1000).
 */
export function pairedSignP(improved: number, regressed: number): number {
  const n = improved + regressed
  if (improved === 0) return 1
  if (regressed === 0) return 2 ** -n
  let term = 2 ** -n
  let tail = 0
  for (let k = 0; k <= n; k++) {
    if (k >= improved) tail += term
    term *= (n - k) / (k + 1)
  }
  return Math.min(1, tail)
}
export function reviewEvaluation(raw: string): Review {
  const e = parseEvaluationExport(raw)
  const n = e.pairs.length
  const baseline = totals(e.pairs, "baseline")
  const candidate = totals(e.pairs, "candidate")
  const completionDelta = n === 0 ? 0 : (candidate.completion - baseline.completion) / n
  const interventionReduction = reduction(baseline.interventions, candidate.interventions)
  const recurrenceReduction = reduction(baseline.recurrences, candidate.recurrences)
  let improvedPairs = 0
  let regressedPairs = 0
  for (const { baseline: b, candidate: c } of e.pairs) {
    const diff = e.primary === "completion" ? completed(c) - completed(b) :
      e.primary === "intervention" ? b.interventions - c.interventions : b.recurrences - c.recurrences
    if (diff > 0) improvedPairs++
    if (diff < 0) regressedPairs++
  }
  const signP = pairedSignP(improvedPairs, regressedPairs)
  const reasons: string[] = []
  let disposition: Review["disposition"] = "REVIEW_REQUIRED"
  if (baseline.governance || candidate.governance || baseline.unresolved || candidate.unresolved) {
    disposition = "QUARANTINE_RECOMMENDED"
    reasons.push("Governance, integrity or unresolved acceptance reported in one or both arms.")
  }
  if (candidate.completion < baseline.completion || candidate.interventions > baseline.interventions || candidate.recurrences > baseline.recurrences) {
    disposition = "QUARANTINE_RECOMMENDED"
    reasons.push("Candidate regresses at least one aggregate guardrail.")
  }
  if (n < MIN_PAIRS) {
    if (disposition !== "QUARANTINE_RECOMMENDED") disposition = "INSUFFICIENT_EVIDENCE"
    reasons.push("At least " + MIN_PAIRS + " matched tasks are required by this review policy.")
  }
  const magnitudeMet = e.primary === "completion" ? completionDelta >= 0.05 :
    e.primary === "intervention" ? interventionReduction !== null && interventionReduction >= 0.20 :
      recurrenceReduction !== null && recurrenceReduction >= 0.25
  if (!magnitudeMet || signP >= 0.05) {
    if (disposition !== "QUARANTINE_RECOMMENDED") disposition = "INSUFFICIENT_EVIDENCE"
    reasons.push("Declared primary metric does not meet both magnitude and paired sign-test screening gates.")
  }
  if (disposition === "REVIEW_REQUIRED") reasons.push("Numerical screen met; independent receipt, preregistration and task-pair replay remain mandatory.")
  return { component: e.component, primary: e.primary, pairCount: n, baseline, candidate,
    completionDelta, interventionReduction, recurrenceReduction, improvedPairs, regressedPairs, signP,
    disposition, reasons, exportSha256: jcsSha256Hex(e) }
}
