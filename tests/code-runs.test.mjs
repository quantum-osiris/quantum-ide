// Tests for the Mission Control code-runs display model (lib/osiris/code-runs.ts) and its route.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  CODE_RUNS_ROUTE, STATES, STATE_TEXT, fetchCodeRun, fetchCodeRuns, isRunId, parseCodeRunDetail, parseCodeRunList,
} from "../lib/osiris/code-runs.ts"

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8")
const H = (c) => c.repeat(64)
const ROW = {
  run_id: "code-813cba760096", state: "SUCCEEDED", created_at: "2026-11-19T15:00:00Z", updated_at: "2026-11-19T15:01:00Z",
  root: "~/repo", task_excerpt: "fix add", model: "qwen2.5-coder:7b", critic: "PASS", verification: "VERIFIED",
  exit_code: 0, files_changed: ["calc.py"], last_reason: "acceptance exited 0 in 0.2s",
}
/** POST /api/v1/code/run as IDE API 1.6.0 returns it (osiris_cli.code_task.summarize + diffs + receipts). */
const DETAIL = {
  run_id: ROW.run_id, state: "SUCCEEDED", disposition: "VERIFIED", resolved_model: "qwen2.5-coder:7b", root: "~/repo",
  history: [{ state: "CREATED", ts: "2026-11-19T15:00:00Z", reason: "" }, { event: "RETRYING", ts: "t", reason: "no write" },
    { state: "SUCCEEDED", ts: "2026-11-19T15:01:00Z", reason: "acceptance exited 0" }],
  critic: { verdict: "PASS", findings: [], model_review: { model: "qwen3:8b", verdict: "APPROVE", reasons: ["minimal"] } },
  applied: [{ tool: "apply_write", decision: "GRANTED", path: "calc.py" }],
  diffs: [{ path: "calc.py", diff: "-    return a - b\n+    return a + b\n", truncated: false }],
  verification: { decision: "VERIFIED", exit_code: 0, command: "python -m pytest -q", elapsed_s: 0.19, reasons: [], output_tail: "1 passed" },
  unbacked_claims: [],
  receipts: { available: true, chain_valid: true, rows: [{ kind: "code.agent.run", hash: H("a"), prev: H("0"), ts: "t" },
    { kind: "code.agent.verify", hash: H("b"), prev: H("a"), ts: "t" }] },
  source: { git_head: "7108809", git_dirty: false },
}

test("every state has operator text and the list parses", () => {
  for (const s of STATES) assert.ok(STATE_TEXT[s].length > 0)
  const rows = parseCodeRunList({ available: true, count: 1, runs: [ROW] })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].consistent, true)
  assert.deepEqual(rows[0].filesChanged, ["calc.py"])
})

test("SUCCEEDED without a passing verification is shown as inconsistent, never as success", () => {
  for (const bad of [{ verification: "FAILED" }, { exit_code: 1 }, { verification: null }, { exit_code: null }]) {
    const [r] = parseCodeRunList({ runs: [{ ...ROW, ...bad }] })
    assert.equal(r.consistent, false, JSON.stringify(bad))
  }
  assert.equal(parseCodeRunDetail({ ...DETAIL, verification: { ...DETAIL.verification, exit_code: 2 } }).consistent, false)
})

test("rows in another shape are dropped", () => {
  const bad = [{ ...ROW, run_id: "../x" }, { ...ROW, state: "APPROVED" }, { ...ROW, critic: "APPROVE" }, null, "x", []]
  assert.equal(parseCodeRunList({ runs: bad }).length, 0)
  for (const body of [null, {}, { runs: "x" }, []]) assert.equal(parseCodeRunList(body), null)
})

test("detail keeps lifecycle events, diff, model review and receipts", () => {
  const d = parseCodeRunDetail(DETAIL)
  assert.deepEqual(d.history.map((h) => [h.label, h.isEvent]), [["CREATED", false], ["RETRYING", true], ["SUCCEEDED", false]])
  assert.equal(d.diffs[0].path, "calc.py")
  assert.equal(d.modelReview.verdict, "APPROVE")
  assert.equal(d.receipts.chainValid, true)
  assert.equal(d.receipts.rows.length, 2)
  assert.equal(d.exitCode, 0)
})

test("a broken chain, bad hash or malformed history is not hidden", () => {
  assert.equal(parseCodeRunDetail({ ...DETAIL, receipts: { ...DETAIL.receipts, chain_valid: false } }).receipts.chainValid, false)
  assert.equal(parseCodeRunDetail({ ...DETAIL, receipts: { ...DETAIL.receipts, rows: [{ kind: "k", hash: "abc" }] } }), null)
  assert.equal(parseCodeRunDetail({ ...DETAIL, history: [{ ts: "t" }] }), null)
  assert.equal(parseCodeRunDetail({ ...DETAIL, state: "DONE" }), null)
  const noRec = parseCodeRunDetail({ ...DETAIL, receipts: { available: false, chain_valid: null, rows: [], reason: "outside" } })
  assert.equal(noRec.receipts.available, false)
  assert.equal(noRec.receipts.note, "outside")
})

test("fetch helpers use this app's route, never throw, and report UNAVAILABLE", async () => {
  const calls = []
  const ok = await fetchCodeRuns(async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ ok: true, result: { runs: [ROW] } }) } })
  assert.equal(ok.ok, true)
  assert.equal(calls[0].url, CODE_RUNS_ROUTE)
  const down = await fetchCodeRuns(async () => ({ ok: false, status: 503, json: async () => ({ ok: false, error: "OSIRIS backend is disconnected." }) }))
  assert.deepEqual([down.ok, down.unavailable], [false, true])
  const thrown = await fetchCodeRuns(async () => { throw new Error("net") })
  assert.deepEqual([thrown.ok, thrown.unavailable], [false, true])
  const weird = await fetchCodeRuns(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, result: { nope: 1 } }) }))
  assert.match(weird.error, /unexpected shape/)
  const sent = []
  await fetchCodeRun(ROW.run_id, async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ ok: true, result: DETAIL }) } })
  assert.deepEqual(sent, [{ run_id: ROW.run_id }])
  const refused = await fetchCodeRun("../../etc", async () => { throw new Error("must not be called") })
  assert.equal(refused.ok, false)
  assert.equal(isRunId("code-0123456789ab"), true)
  assert.equal(isRunId("code-0123456789ab/../"), false)
})

test("the route is read-only, local-only and validates the run id", () => {
  const src = read("app/api/osiris/code-runs/route.ts")
  assert.match(src, /verifyLocalRequest\(req\)/)
  assert.match(src, /readClientJSON\(req\)/)
  assert.match(src, /isRunId\(body\.run_id\)/)
  assert.match(src, /requestWorkbench\("codeRuns"\)/)
  assert.match(src, /requestWorkbenchDetailed\("codeRun"/)
  assert.doesNotMatch(src, /child_process|exec\(|spawn|writeFile/)
  const wb = read("lib/osiris/workbench.ts")
  assert.match(wb, /codeRuns: "\/api\/v1\/code\/runs"/)
  assert.match(wb, /codeRun: "\/api\/v1\/code\/run"/)
  assert.match(read("app/mission-control/page.tsx"), /<OsirisCodeRuns/)
})
