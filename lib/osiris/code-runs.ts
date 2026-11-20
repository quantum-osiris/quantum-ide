/**
 * Display model for governed /code runs (IDE API 1.6.0 `GET /api/v1/code/runs`,
 * `POST /api/v1/code/run`), written by `python -m osiris_cli.code_task`.
 *
 * The browser decides nothing. State, critic verdict, test result and receipts all come from
 * the OSIRIS service. A record in another shape is not shown, and a SUCCEEDED run whose
 * verification is not VERIFIED with exit code 0 is shown as inconsistent, never as success.
 *
 * No imports and only erasable TypeScript, so `node --test` can load it.
 */
export const CODE_RUNS_ROUTE = "/api/osiris/code-runs"

export const STATES = ["CREATED", "CONTEXT_READY", "RUNNING", "AWAITING_APPROVAL", "VERIFYING",
  "SUCCEEDED", "FAILED", "BLOCKED", "CANCELLED", "UNAVAILABLE"] as const
export type RunState = (typeof STATES)[number]

export const STATE_TEXT: Record<RunState, string> = {
  CREATED: "Recorded; not started.",
  CONTEXT_READY: "Source snapshot taken.",
  RUNNING: "The model is working. Nothing has been written.",
  AWAITING_APPROVAL: "A change is waiting for your approval. Nothing has been written.",
  VERIFYING: "The change is applied; the acceptance command is running.",
  SUCCEEDED: "Applied, and the acceptance command passed.",
  FAILED: "Did not pass: see the reasons.",
  BLOCKED: "Stopped before or without a verified change.",
  CANCELLED: "Cancelled. Not promoted.",
  UNAVAILABLE: "The model or daemon was unavailable. Nothing ran.",
}

export type Tone = "good" | "warn" | "muted" | "active"
export const STATE_TONE: Record<RunState, Tone> = {
  CREATED: "active", CONTEXT_READY: "active", RUNNING: "active", AWAITING_APPROVAL: "active", VERIFYING: "active",
  SUCCEEDED: "good", FAILED: "warn", BLOCKED: "warn", CANCELLED: "muted", UNAVAILABLE: "muted",
}

const RUN_ID = /^code-[0-9a-f]{12}$/
const HASH = /^[0-9a-f]{64}$/
const isText = (v: unknown): v is string => typeof v === "string"
const textOr = (v: unknown, n = 300): string => (isText(v) ? v.slice(0, n) : "")
const isState = (v: unknown): v is RunState => isText(v) && (STATES as readonly string[]).includes(v)
const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null

export interface CodeRunRow {
  runId: string
  state: RunState
  consistent: boolean
  createdAt: string
  updatedAt: string
  root: string
  task: string
  model: string | null
  critic: "PASS" | "BLOCK" | null
  verification: string | null
  exitCode: number | null
  filesChanged: string[]
  lastReason: string
}

/** SUCCEEDED is only believable with a VERIFIED verification and exit code 0. */
function consistent(state: RunState, verification: unknown, exitCode: unknown): boolean {
  return state !== "SUCCEEDED" || (verification === "VERIFIED" && exitCode === 0)
}

export function parseCodeRunRow(v: unknown): CodeRunRow | null {
  const r = obj(v)
  if (!r || !isText(r.run_id) || !RUN_ID.test(r.run_id) || !isState(r.state)) return null
  const critic = r.critic === "PASS" || r.critic === "BLOCK" ? r.critic : null
  if (r.critic != null && critic === null) return null
  const files = Array.isArray(r.files_changed) ? r.files_changed.filter(isText).slice(0, 20) : []
  const exitCode = typeof r.exit_code === "number" && Number.isInteger(r.exit_code) ? r.exit_code : null
  return {
    runId: r.run_id, state: r.state, consistent: consistent(r.state, r.verification, r.exit_code),
    createdAt: textOr(r.created_at, 40), updatedAt: textOr(r.updated_at, 40), root: textOr(r.root, 200),
    task: textOr(r.task_excerpt, 200), model: isText(r.model) ? r.model.slice(0, 80) : null, critic,
    verification: isText(r.verification) ? r.verification.slice(0, 20) : null, exitCode, filesChanged: files,
    lastReason: textOr(r.last_reason, 300),
  }
}

export function parseCodeRunList(v: unknown): CodeRunRow[] | null {
  const r = obj(v)
  if (!r || !Array.isArray(r.runs)) return null
  return r.runs.map(parseCodeRunRow).filter((x): x is CodeRunRow => x !== null)
}

export interface HistoryEntry { label: string; isEvent: boolean; ts: string; reason: string }
export interface Finding { check: string; path: string; reason: string }
export interface Diff { path: string; diff: string; truncated: boolean }
export interface ReceiptRow { kind: string; hash: string; ts: string }
export interface CodeRunDetail extends CodeRunRow {
  history: HistoryEntry[]
  criticFindings: Finding[]
  modelReview: { model: string; verdict: string; reasons: string[] } | null
  diffs: Diff[]
  command: string
  elapsedS: number | null
  outputTail: string
  reasons: string[]
  unbackedClaims: string[]
  receipts: { available: boolean; chainValid: boolean | null; rows: ReceiptRow[]; note: string }
  gitHead: string | null
}

export function parseCodeRunDetail(v: unknown): CodeRunDetail | null {
  const r = obj(v)
  if (!r || !isState(r.state) || !Array.isArray(r.history) || !Array.isArray(r.diffs)) return null
  const ver = obj(r.verification) ?? {}
  const critic = obj(r.critic)
  const row = parseCodeRunRow({
    run_id: r.run_id, state: r.state, created_at: (r.history[0] as { ts?: unknown } | undefined)?.ts,
    updated_at: (r.history[r.history.length - 1] as { ts?: unknown } | undefined)?.ts, root: r.root,
    task_excerpt: "", model: r.resolved_model,
    critic: critic?.verdict ?? null, verification: ver.decision ?? null, exit_code: ver.exit_code ?? null,
    files_changed: Array.isArray(r.applied)
      ? r.applied.map(obj).filter((a) => a && a.decision === "GRANTED").map((a) => a!.path) : [],
  })
  if (!row) return null
  const history: HistoryEntry[] = []
  for (const h of r.history.slice(0, 60)) {
    const e = obj(h)
    if (!e) return null
    const label = isText(e.state) ? e.state : isText(e.event) ? e.event : null
    if (!label) return null
    history.push({ label, isEvent: !isText(e.state), ts: textOr(e.ts, 40), reason: textOr(e.reason, 500) })
  }
  const diffs: Diff[] = []
  for (const d of r.diffs.slice(0, 8)) {
    const e = obj(d)
    if (!e || !isText(e.path) || !isText(e.diff)) return null
    diffs.push({ path: e.path.slice(0, 200), diff: e.diff.slice(0, 20_000), truncated: e.truncated === true })
  }
  const findings = Array.isArray(critic?.findings)
    ? (critic!.findings as unknown[]).map(obj).filter(Boolean).map((f) => ({
      check: textOr(f!.check, 60), path: textOr(f!.path, 200), reason: textOr(f!.reason, 400) })) : []
  const mr = obj(critic?.model_review)
  const rec = obj(r.receipts) ?? {}
  const rows: ReceiptRow[] = []
  for (const x of Array.isArray(rec.rows) ? rec.rows.slice(0, 20) : []) {
    const e = obj(x)
    if (!e || !isText(e.hash) || !HASH.test(e.hash) || !isText(e.kind)) return null
    rows.push({ kind: e.kind.slice(0, 60), hash: e.hash, ts: textOr(e.ts, 40) })
  }
  const chainValid = rec.chain_valid === true ? true : rec.chain_valid === false ? false : null
  return {
    ...row,
    task: "",
    history,
    criticFindings: findings,
    modelReview: mr && isText(mr.model) && isText(mr.verdict)
      ? { model: mr.model.slice(0, 80), verdict: mr.verdict.slice(0, 20),
          reasons: Array.isArray(mr.reasons) ? mr.reasons.filter(isText).map((s) => s.slice(0, 300)).slice(0, 6) : [] }
      : null,
    diffs,
    command: textOr(ver.command, 400),
    elapsedS: typeof ver.elapsed_s === "number" ? ver.elapsed_s : null,
    outputTail: textOr(ver.output_tail, 4000),
    reasons: Array.isArray(ver.reasons) ? ver.reasons.filter(isText).map((s) => s.slice(0, 300)).slice(0, 10) : [],
    unbackedClaims: Array.isArray(r.unbacked_claims) ? r.unbacked_claims.filter(isText).map((s) => s.slice(0, 200)) : [],
    receipts: {
      available: rec.available === true, chainValid, rows,
      note: rec.available === true ? "" : textOr(rec.reason, 200) || "No receipt file for this run.",
    },
    gitHead: isText(obj(r.source)?.git_head) ? (obj(r.source)!.git_head as string).slice(0, 40) : null,
  }
}

export type Fetch = (url: string, init?: RequestInit) => Promise<{ ok: boolean; status?: number; json: () => Promise<unknown> }>

export interface Reply<T> { ok: boolean; value: T | null; unavailable: boolean; error: string }

async function call<T>(f: Fetch, init: RequestInit | undefined, parse: (v: unknown) => T | null): Promise<Reply<T>> {
  try {
    const res = await f(CODE_RUNS_ROUTE, { cache: "no-store", ...init })
    const body = obj(await res.json())
    if (!res.ok || !body || body.ok !== true) {
      const msg = textOr(body?.error, 300) || `HTTP ${res.status ?? "error"}`
      return { ok: false, value: null, unavailable: res.status === 503 || res.status === 403, error: msg }
    }
    const value = parse(body.result)
    return value === null
      ? { ok: false, value: null, unavailable: false, error: "OSIRIS answered in an unexpected shape; not shown." }
      : { ok: true, value, unavailable: false, error: "" }
  } catch {
    return { ok: false, value: null, unavailable: true, error: "The OSIRIS service could not be reached." }
  }
}

/** Never throws: failures come back as `{ ok: false, unavailable }`. */
export function fetchCodeRuns(f: Fetch = fetch as unknown as Fetch) {
  return call(f, undefined, parseCodeRunList)
}

export function fetchCodeRun(runId: string, f: Fetch = fetch as unknown as Fetch) {
  if (!RUN_ID.test(runId)) return Promise.resolve({ ok: false, value: null, unavailable: false, error: "bad run id" } as Reply<CodeRunDetail>)
  return call(f, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ run_id: runId }) },
    parseCodeRunDetail)
}

export const isRunId = (v: unknown): v is string => isText(v) && RUN_ID.test(v)
