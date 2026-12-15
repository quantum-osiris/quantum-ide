import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { parseEvaluationExport, reviewEvaluation, pairedSignP } from "../lib/horus/component-review.ts"

const hash = label => createHash("sha256").update(String(label)).digest("hex")
function fixture(n = 50, primary = "completion") {
  return {
    schema: "horus.component-review.v1", component: "candidate",
    baseline_sha256: hash("baseline"), candidate_sha256: hash("candidate"),
    suite_sha256: hash("suite"), protocol_sha256: hash("protocol"), primary,
    pairs: Array.from({ length: n }, (_, i) => ({
      task_id: "task-" + i, input_sha256: hash("input" + i), acceptance_sha256: hash("acceptance" + i),
      baseline: { receipt_sha256: hash("base" + i), integrity: "PASS", acceptance: i < 10 ? "FAIL" : "PASS",
        interventions: 1, recurrences: 1, governance_violations: 0 },
      candidate: { receipt_sha256: hash("cand" + i), integrity: "PASS", acceptance: "PASS",
        interventions: i < 20 ? 0 : 1, recurrences: i < 20 ? 0 : 1, governance_violations: 0 },
    })),
  }
}
const review = x => reviewEvaluation(JSON.stringify(x))

test("matched improvement produces REVIEW_REQUIRED, never admission", () => {
  const result = review(fixture())
  assert.equal(result.disposition, "REVIEW_REQUIRED")
  assert.equal(result.baseline.completion, 40)
  assert.equal(result.candidate.completion, 50)
  assert.equal(result.completionDelta, .2)
  assert.equal(result.improvedPairs, 10)
  assert.equal(result.regressedPairs, 0)
  assert.equal(result.signP, 1 / 1024)
  assert.equal(result.interventionReduction, .4)
  assert.equal(result.recurrenceReduction, .4)
  assert.match(result.exportSha256, /^[0-9a-f]{64}$/)
  assert.match(result.reasons.join(" "), /independent receipt/)
})
test("canonical export digest is stable despite reordered keys and whitespace", () => {
  const a = fixture()
  const b = Object.fromEntries(Object.entries(a).reverse())
  assert.equal(review(a).exportSha256, reviewEvaluation(JSON.stringify(b, null, 2)).exportSha256)
})
test("intervention and recurrence are independently evaluated as predeclared primaries", () => {
  for (const metric of ["intervention", "recurrence"]) {
    const r = review(fixture(50, metric))
    assert.equal(r.disposition, "REVIEW_REQUIRED")
    assert.equal(r.improvedPairs, 20)
    assert.equal(r.signP, 2 ** -20)
  }
})
test("insufficient task count and all ties do not qualify", () => {
  assert.equal(review(fixture(20)).disposition, "INSUFFICIENT_EVIDENCE")
  const f = fixture()
  for (const p of f.pairs) p.candidate.acceptance = p.baseline.acceptance
  assert.equal(review(f).disposition, "INSUFFICIENT_EVIDENCE")
  assert.equal(review(f).signP, 1)
  assert.equal(review(fixture(0)).disposition, "INSUFFICIENT_EVIDENCE")
})
test("zero-baseline recurrence yields undefined improvement, not infinity", () => {
  const f = fixture(50, "recurrence")
  for (const p of f.pairs) p.baseline.recurrences = p.candidate.recurrences = 0
  const result = review(f)
  assert.equal(result.recurrenceReduction, null)
  assert.equal(result.disposition, "INSUFFICIENT_EVIDENCE")
})
test("governance, integrity, unknown outcomes and metric regressions quarantine", () => {
  for (const mutate of [
    f => f.pairs[0].candidate.governance_violations = 1,
    f => f.pairs[0].baseline.governance_violations = 1,
    f => f.pairs[0].candidate.integrity = "FAIL",
    f => f.pairs[0].candidate.acceptance = "UNKNOWN",
    f => f.pairs[0].candidate.interventions = 100,
    f => f.pairs[0].candidate.recurrences = 100,
    f => { for (const p of f.pairs) p.candidate.acceptance = "FAIL" },
  ]) {
    const f = fixture(); mutate(f)
    assert.equal(review(f).disposition, "QUARANTINE_RECOMMENDED")
  }
})
test("malformed fields, duplicate task/receipt and equal revisions rejected", () => {
  for (const mutate of [
    f => f.schema = "v2",
    f => f.primary = "latency",
    f => f.pairs[0].candidate.integrity = true,
    f => f.pairs[0].candidate.interventions = "0",
    f => f.pairs[0].candidate.interventions = -1,
    f => f.pairs[0].candidate.interventions = 0.2,
    f => f.pairs[0].candidate.extra = "PASS",
    f => delete f.pairs[0].acceptance_sha256,
    f => f.pairs[0].input_sha256 = "not-a-digest",
    f => f.pairs[1].task_id = f.pairs[0].task_id,
    f => f.pairs[0].candidate.receipt_sha256 = f.pairs[0].baseline.receipt_sha256,
    f => f.candidate_sha256 = f.baseline_sha256,
  ]) {
    const f = fixture(); mutate(f); assert.throws(() => review(f))
  }
})
test("strict parser rejects duplicate JSON keys, excess depth and byte limits", () => {
  assert.throws(() => parseEvaluationExport(JSON.stringify(fixture()).replace('"component":"candidate"', '"component":"candidate","component":"other"')))
  assert.throws(() => parseEvaluationExport(" ".repeat(2_000_001)))
  assert.throws(() => parseEvaluationExport("[".repeat(40) + "]".repeat(40)))
  assert.throws(() => review(fixture(1001)))
})
test("exact paired sign-test reference values and numerical bounds", () => {
  assert.equal(pairedSignP(0, 0), 1)
  assert.equal(pairedSignP(3, 0), .125)
  assert.equal(pairedSignP(2, 2), 11 / 16)
  assert.equal(pairedSignP(0, 1000), 1)
  assert.equal(pairedSignP(1000, 0), 2 ** -1000)
  assert.ok(Math.abs(pairedSignP(500, 500) - .512612509) < 1e-8)
})
test("read-only surface is wired without execution, approval, or storage APIs", () => {
  const component = readFileSync(new URL("../components/horus/review-workspace.tsx", import.meta.url), "utf8")
  assert.match(component, /fetchTaskGraphs/)
  assert.match(component, /reviewEvaluation/)
  assert.doesNotMatch(component, /postTaskGraphAction|localStorage|sessionStorage|\/api\/osiris\/workbench\/execute/)
  assert.match(readFileSync(new URL("../components/layout/osiris-top-nav.tsx", import.meta.url), "utf8"), /href: "\/horus"/)
  assert.match(readFileSync(new URL("../components/workbench/command-palette.tsx", import.meta.url), "utf8"), /onNavigate\("\/horus"\)/)
})
