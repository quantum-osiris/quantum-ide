/**
 * Display model for a task that OSIRIS ran through AURA, AIDEN and IRIS
 * (IDE API `POST /api/v1/agents/task`, schema "osiris-agent-task/v1").
 *
 * The browser decides nothing: the roles' text, the firewall results, the decision and the
 * receipt all come from the service. An answer in another shape, or one that claims authority
 * or execution, is not shown.
 *
 * No imports and only erasable TypeScript, so `node --test` can load it.
 */
export const AGENT_TASK_ROUTE = "/api/osiris/agents/task"

export const ROLES = ["AURA", "AIDEN", "IRIS"] as const
export type Role = (typeof ROLES)[number]

export const ROLE_PURPOSE: Record<Role, string> = { AURA: "proposes", AIDEN: "reviews", IRIS: "briefs the operator" }

export const DECISIONS = ["PENDING_HUMAN_APPROVAL", "REVISION_REQUESTED", "HELD_BY_REVIEW", "QUARANTINED", "REJECTED", "FAILED"] as const
export type Decision = (typeof DECISIONS)[number]

export const DECISION_TEXT: Record<Decision, string> = {
  PENDING_HUMAN_APPROVAL: "Waiting for your approval. Nothing was executed.",
  REVISION_REQUESTED: "AIDEN asked for a revision. Nothing was executed.",
  HELD_BY_REVIEW: "AIDEN said stop. Nothing was executed.",
  QUARANTINED: "OSIRIS quarantined the output: it asserts something no evidence supports.",
  REJECTED: "OSIRIS rejected the output: it restates a refuted claim or a result the evidence contradicts.",
  FAILED: "The task did not complete.",
}

const isText = (v: unknown): v is string => typeof v === "string"

export interface Finding { kind: string; verdict: string; reason: string; sentence: string }
/** Which model answered a role, as the OSIRIS model router recorded it. */
export interface Route { runtime: string; requestedModel: string | null; resolvedModel: string; digest: string | null; leftDevice: boolean; fallbackUsed: boolean }
export interface AgentOutput { role: Role; text: string; provider: string; firewall: "ACCEPT" | "QUARANTINE" | "REJECT"; findings: Finding[]; route: Route | null }

/** The route in a role's answer; null when there is none. `undefined` means it is present but malformed. */
function parseRoute(value: unknown): Route | null | undefined {
  if (value === null || value === undefined) return null
  const v = value as Record<string, unknown>
  if (typeof v !== "object" || !isText(v.runtime) || !isText(v.resolved_model) || typeof v.left_device !== "boolean") return undefined
  return {
    runtime: v.runtime, requestedModel: isText(v.requested_model) ? v.requested_model : null, resolvedModel: v.resolved_model,
    digest: isText(v.resolved_digest) ? v.resolved_digest : null, leftDevice: v.left_device, fallbackUsed: v.fallback_used === true,
  }
}
export interface TaskEvent { seq: number; actor: "OSIRIS" | Role; event: string; detail: string }
export interface SavedDispositionRef {
  id: string
  projectId: string
  taskId: string | null
  councilTaskId: string
  decision: Decision
  reason: string
  aidenVerdict: "PROCEED" | "REVISE" | "STOP" | null
  receiptKind: string
  receiptHash: string
  objectiveExcerpt: string
  createdAt: string | null
}
export interface AgentTask {
  taskId: string
  objective: string
  decision: Decision
  reason: string
  aidenVerdict: "PROCEED" | "REVISE" | "STOP" | null
  agents: AgentOutput[]
  events: TaskEvent[]
  receipt: { kind: string; hash: string; chainValid: boolean }
  savedDisposition: SavedDispositionRef | null
}

function parseSavedDisposition(value: unknown): SavedDispositionRef | null | undefined {
  if (value === null || value === undefined) return null
  const v = value as Record<string, unknown>
  if (typeof v !== "object" || Array.isArray(v)) return undefined
  if (v.executed !== false) return undefined
  if (!isText(v.id) || !isText(v.project_id) || !isText(v.council_task_id)) return undefined
  if (!DECISIONS.includes(v.decision as Decision)) return undefined
  if (!isText(v.receipt_hash) || !/^[0-9a-f]{64}$/.test(v.receipt_hash)) return undefined
  const verdict = v.aiden_verdict ?? null
  if (verdict !== null && verdict !== "PROCEED" && verdict !== "REVISE" && verdict !== "STOP") return undefined
  if (v.task_id !== null && v.task_id !== undefined && !isText(v.task_id)) return undefined
  return {
    id: v.id,
    projectId: v.project_id,
    taskId: isText(v.task_id) ? v.task_id : null,
    councilTaskId: v.council_task_id,
    decision: v.decision as Decision,
    reason: isText(v.reason) ? v.reason : "",
    aidenVerdict: verdict as SavedDispositionRef["aidenVerdict"],
    receiptKind: isText(v.receipt_kind) ? v.receipt_kind : "agents.task",
    receiptHash: v.receipt_hash,
    objectiveExcerpt: isText(v.objective_excerpt) ? v.objective_excerpt : "",
    createdAt: isText(v.created_at) ? v.created_at : null,
  }
}

/** The task in a service answer, or null for any other shape. */
export function parseAgentTask(result: unknown): AgentTask | null {
  const r = result as Record<string, unknown> | null
  if (!r || typeof r !== "object" || r.schema !== "osiris-agent-task/v1" || r.evidence_class !== "MODEL_OUTPUT") return null
  const authority = r.authority as { execution?: unknown; executed?: unknown } | null
  if (!authority || authority.execution !== "NONE" || authority.executed !== false) return null
  if (!isText(r.task_id) || !isText(r.objective) || !isText(r.reason) || !DECISIONS.includes(r.decision as Decision)) return null
  const verdict = r.aiden_verdict ?? null
  if (verdict !== null && verdict !== "PROCEED" && verdict !== "REVISE" && verdict !== "STOP") return null
  if (!Array.isArray(r.agents) || !Array.isArray(r.events)) return null

  const agents: AgentOutput[] = []
  for (const item of r.agents) {
    const a = item as Record<string, unknown> | null
    if (!a || !ROLES.includes(a.role as Role) || !isText(a.text) || !isText(a.provider) || !Array.isArray(a.findings)) return null
    if (a.firewall !== "ACCEPT" && a.firewall !== "QUARANTINE" && a.firewall !== "REJECT") return null
    const findings: Finding[] = []
    for (const f of a.findings) {
      const finding = f as Record<string, unknown> | null
      if (!finding || !isText(finding.kind) || !isText(finding.verdict) || !isText(finding.reason) || !isText(finding.sentence)) return null
      findings.push({ kind: finding.kind, verdict: finding.verdict, reason: finding.reason, sentence: finding.sentence })
    }
    const route = parseRoute(a.route)
    if (route === undefined) return null
    agents.push({ role: a.role as Role, text: a.text, provider: a.provider, firewall: a.firewall, findings, route })
  }
  const events: TaskEvent[] = []
  for (const item of r.events) {
    const e = item as Record<string, unknown> | null
    if (!e || typeof e.seq !== "number" || !isText(e.event) || !isText(e.detail)) return null
    if (e.actor !== "OSIRIS" && !ROLES.includes(e.actor as Role)) return null
    events.push({ seq: e.seq, actor: e.actor as TaskEvent["actor"], event: e.event, detail: e.detail })
  }
  const receipt = r.receipt as { kind?: unknown; hash?: unknown; chain_valid?: unknown } | null
  if (!receipt || !isText(receipt.kind) || !isText(receipt.hash) || !/^[0-9a-f]{64}$/.test(receipt.hash) || typeof receipt.chain_valid !== "boolean") return null
  const savedDisposition = parseSavedDisposition(r.saved_disposition)
  if (savedDisposition === undefined) return null

  return {
    taskId: r.task_id, objective: r.objective, decision: r.decision as Decision, reason: r.reason,
    aidenVerdict: verdict as AgentTask["aidenVerdict"], agents, events,
    receipt: { kind: receipt.kind, hash: receipt.hash, chainValid: receipt.chain_valid },
    savedDisposition,
  }
}

export type TaskReply = { ok: true; task: AgentTask } | { ok: false; error: string }
export interface AgentTaskScope { projectId?: string | null; taskId?: string | null }
type FetchLike = (url: string, init?: Record<string, unknown>) => Promise<{ ok: boolean; json: () => Promise<unknown> }>

/** Sends an objective to OSIRIS. Never throws. */
export async function runAgentTask(
  objective: string,
  context: string | null,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  allowCloud = false,
  scope?: AgentTaskScope,
): Promise<TaskReply> {
  let response: { ok: boolean; json: () => Promise<unknown> }
  const payload: Record<string, unknown> = { objective, context: context ?? "", allow_cloud: allowCloud === true }
  if (scope?.projectId && scope.projectId.trim()) {
    payload.project_id = scope.projectId.trim()
    if (scope.taskId && scope.taskId.trim()) payload.task_id = scope.taskId.trim()
  }
  try {
    response = await fetchImpl(AGENT_TASK_ROUTE, { method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", body: JSON.stringify(payload) })
  } catch { return { ok: false, error: "Cannot reach the local Next.js server." } }
  const body = (await response.json().catch(() => null)) as { ok?: unknown; result?: unknown; error?: unknown } | null
  if (!response.ok || body?.ok !== true) return { ok: false, error: isText(body?.error) && body.error ? body.error : "OSIRIS did not run the task." }
  const task = parseAgentTask(body.result)
  return task ? { ok: true, task } : { ok: false, error: "OSIRIS answered in an unexpected shape; nothing is shown." }
}
