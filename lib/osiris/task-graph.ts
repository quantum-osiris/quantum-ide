/**
 * Display model for server-owned DAG task graphs (IDE API 1.7.0 / Phase C).
 *
 * Invariants (REQ-GRAPH-3, REQ-EV-6, REQ-VER-4):
 * - State is owned exclusively by OSIRIS; this module only parses and renders it.
 *   There is no client-side "Advance" mutator.
 * - `chainValid` is displayed ONLY as reported by OSIRIS; never recomputed in the browser.
 * - A node claiming `state === "VERIFIED"` without both `integrity === "PASS"` and
 *   `acceptance === "PASS"` from the separate verifier is flagged `consistent: false`.
 *
 * Erasable TypeScript with zero local imports so `node --test` loads it directly.
 */
export const TASK_GRAPH_ROUTE = "/api/osiris/workbench/task-graph"

export const TASK_GRAPH_STATES = [
  "DRAFT",
  "AWAITING_APPROVAL",
  "AUTHORIZED",
  "EXECUTING",
  "VERIFYING",
  "VERIFIED",
  "FAILED",
  "BLOCKED",
  "CANCELLED",
] as const

export type TaskGraphState = (typeof TASK_GRAPH_STATES)[number]
export type GraphTone = "good" | "warn" | "muted" | "active"

export const GRAPH_STATE_TONE: Record<TaskGraphState, GraphTone> = {
  DRAFT: "muted",
  AWAITING_APPROVAL: "active",
  AUTHORIZED: "active",
  EXECUTING: "active",
  VERIFYING: "active",
  VERIFIED: "good",
  FAILED: "warn",
  BLOCKED: "warn",
  CANCELLED: "muted",
}

export interface TaskGraphSummary {
  graphId: string
  objective: string
  status: TaskGraphState
  nodeCount: number
  stateCounts: Record<string, number>
  createdMs: number
  updatedMs: number
}

export interface TaskGraphList {
  chainValid: boolean
  chainError: string | null
  receiptCount: number
  graphs: TaskGraphSummary[]
}

export interface TaskGraphNodeVerification {
  integrity: "PASS" | "FAIL" | "UNKNOWN"
  acceptance: "PASS" | "FAIL" | "UNKNOWN"
  verifierVersion: string
  verifierPid: number | null
  code: string
}

export interface TaskGraphNode {
  nodeId: string
  title: string
  kind: string
  state: TaskGraphState
  tier: string
  policyDecision: string
  policyReasons: string[]
  dependsOn: string[]
  actionDigest: string
  argv: string[] | null
  cwd: string | null
  targetPath: string | null
  artifactSha256: string | null
  lastReason: string
  verification: TaskGraphNodeVerification | null
  /** False if state is VERIFIED without both integrity=PASS and acceptance=PASS. */
  consistent: boolean
}

export interface TaskGraphReceiptRow {
  seq: number
  hash: string
  prev: string
  nodeId: string
  stateBefore: string | null
  stateAfter: string
  actorRole: string
  actorOrigin: string
  reason: string
  recordedMs: number
}

export interface TaskGraphDetail {
  graphId: string
  objective: string
  status: TaskGraphState
  workdir: string
  chainValid: boolean
  chainError: string | null
  nodes: TaskGraphNode[]
  receipts: TaskGraphReceiptRow[]
}

export interface TaskGraphCallResult<T> {
  ok: boolean
  unavailable: boolean
  value: T | null
  error: string
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v)
const isState = (v: unknown): v is TaskGraphState => typeof v === "string" && (TASK_GRAPH_STATES as readonly string[]).includes(v)
export const isGraphId = (v: unknown): v is string => typeof v === "string" && /^graph-[0-9a-f]{12}$/.test(v)

const asVerdict = (v: unknown): "PASS" | "FAIL" | "UNKNOWN" => (v === "PASS" || v === "FAIL" ? v : "UNKNOWN")

function parseVerification(raw: unknown): TaskGraphNodeVerification | null {
  if (!isObj(raw)) return null
  return {
    integrity: asVerdict(raw.integrity),
    acceptance: asVerdict(raw.acceptance),
    verifierVersion: typeof raw.verifier_version === "string" ? raw.verifier_version : "unknown",
    verifierPid: typeof raw.verifier_pid === "number" ? raw.verifier_pid : null,
    code: typeof raw.code === "string" ? raw.code : "",
  }
}

export function parseTaskGraphsResponse(raw: unknown): TaskGraphList | null {
  if (!isObj(raw) || typeof raw.chain_valid !== "boolean" || !Array.isArray(raw.graphs)) return null
  const graphs: TaskGraphSummary[] = []
  for (const item of raw.graphs) {
    if (!isObj(item) || !isGraphId(item.graph_id) || typeof item.objective !== "string" || !isState(item.status)) return null
    const counts: Record<string, number> = {}
    if (isObj(item.state_counts)) {
      for (const [k, v] of Object.entries(item.state_counts)) {
        if (typeof v === "number") counts[k] = v
      }
    }
    graphs.push({
      graphId: item.graph_id,
      objective: item.objective,
      status: item.status,
      nodeCount: typeof item.node_count === "number" ? item.node_count : 0,
      stateCounts: counts,
      createdMs: typeof item.created_ms === "number" ? item.created_ms : 0,
      updatedMs: typeof item.updated_ms === "number" ? item.updated_ms : 0,
    })
  }
  return {
    chainValid: raw.chain_valid,
    chainError: typeof raw.chain_error === "string" ? raw.chain_error : null,
    receiptCount: typeof raw.receipt_count === "number" ? raw.receipt_count : 0,
    graphs,
  }
}

export function parseTaskGraphDetailResponse(raw: unknown): TaskGraphDetail | null {
  if (!isObj(raw) || !isObj(raw.graph) || typeof raw.chain_valid !== "boolean") return null
  const g = raw.graph
  if (!isGraphId(g.graph_id) || typeof g.objective !== "string" || !isState(g.status) || !Array.isArray(g.nodes)) return null

  const nodes: TaskGraphNode[] = []
  for (const n of g.nodes) {
    if (!isObj(n) || typeof n.node_id !== "string" || !isState(n.state) || typeof n.action_digest !== "string") return null
    const ver = parseVerification(n.verification)
    const consistent = n.state !== "VERIFIED" || (ver !== null && ver.integrity === "PASS" && ver.acceptance === "PASS")
    nodes.push({
      nodeId: n.node_id,
      title: typeof n.title === "string" ? n.title : n.node_id,
      kind: typeof n.kind === "string" ? n.kind : "run_command",
      state: n.state,
      tier: typeof n.tier === "string" ? n.tier : "UNKNOWN",
      policyDecision: typeof n.policy_decision === "string" ? n.policy_decision : "DENY",
      policyReasons: Array.isArray(n.policy_reasons) ? n.policy_reasons.filter((r): r is string => typeof r === "string") : [],
      dependsOn: Array.isArray(n.depends_on) ? n.depends_on.filter((d): d is string => typeof d === "string") : [],
      actionDigest: n.action_digest,
      argv: Array.isArray(n.argv) ? n.argv.filter((a): a is string => typeof a === "string") : null,
      cwd: typeof n.cwd === "string" ? n.cwd : null,
      targetPath: typeof n.target_path === "string" ? n.target_path : null,
      artifactSha256: typeof n.artifact_sha256 === "string" ? n.artifact_sha256 : null,
      lastReason: typeof n.last_reason === "string" ? n.last_reason : "",
      verification: ver,
      consistent,
    })
  }

  const receipts: TaskGraphReceiptRow[] = []
  if (Array.isArray(raw.receipts)) {
    for (const r of raw.receipts) {
      if (!isObj(r) || typeof r.hash !== "string" || typeof r.prev !== "string" || !isObj(r.body)) continue
      const task = isObj(r.body.task) ? r.body.task : {}
      const actor = isObj(r.body.actor) ? r.body.actor : {}
      const ts = isObj(r.body.timestamps) ? r.body.timestamps : {}
      receipts.push({
        seq: typeof r.seq === "number" ? r.seq : 0,
        hash: r.hash,
        prev: r.prev,
        nodeId: typeof task.node_id === "string" ? task.node_id : "",
        stateBefore: typeof task.state_before === "string" ? task.state_before : null,
        stateAfter: typeof task.state_after === "string" ? task.state_after : "",
        actorRole: typeof actor.role === "string" ? actor.role : "",
        actorOrigin: typeof actor.origin === "string" ? actor.origin : "",
        reason: typeof r.body.reason === "string" ? r.body.reason : "",
        recordedMs: typeof ts.recorded_ms === "number" ? ts.recorded_ms : 0,
      })
    }
  }

  return {
    graphId: g.graph_id,
    objective: g.objective,
    status: g.status,
    workdir: typeof g.workdir === "string" ? g.workdir : "",
    chainValid: raw.chain_valid,
    chainError: typeof raw.chain_error === "string" ? raw.chain_error : null,
    nodes,
    receipts,
  }
}

function makeRequestId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export async function fetchTaskGraphs(fetchImpl: typeof fetch = fetch): Promise<TaskGraphCallResult<TaskGraphList>> {
  try {
    const res = await fetchImpl(TASK_GRAPH_ROUTE, { cache: "no-store" })
    const body = (await res.json().catch(() => null)) as { ok?: boolean; result?: unknown; error?: string } | null
    if (!res.ok || body?.ok !== true) {
      return { ok: false, unavailable: res.status === 503 || res.status === 403, value: null, error: body?.error ?? `HTTP ${res.status}` }
    }
    const parsed = parseTaskGraphsResponse(body.result)
    if (!parsed) return { ok: false, unavailable: false, value: null, error: "Unexpected task graph list shape from OSIRIS." }
    return { ok: true, unavailable: false, value: parsed, error: "" }
  } catch {
    return { ok: false, unavailable: true, value: null, error: "Cannot reach local task graph route." }
  }
}

export async function postTaskGraphAction(
  payload: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<TaskGraphCallResult<TaskGraphDetail>> {
  try {
    const withId = payload.client_request_id ? payload : { ...payload, client_request_id: makeRequestId(String(payload.action ?? "req")) }
    const res = await fetchImpl(TASK_GRAPH_ROUTE, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify(withId),
    })
    const body = (await res.json().catch(() => null)) as { ok?: boolean; result?: unknown; error?: string } | null
    if (!res.ok || body?.ok !== true) {
      return { ok: false, unavailable: res.status === 503 || res.status === 403, value: null, error: body?.error ?? `HTTP ${res.status}` }
    }
    const parsed = parseTaskGraphDetailResponse(body.result)
    if (!parsed) return { ok: false, unavailable: false, value: null, error: "Unexpected task graph detail shape from OSIRIS." }
    return { ok: true, unavailable: false, value: parsed, error: "" }
  } catch {
    return { ok: false, unavailable: true, value: null, error: "Cannot reach local task graph route." }
  }
}
