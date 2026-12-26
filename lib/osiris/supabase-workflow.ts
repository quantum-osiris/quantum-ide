/**
 * Client-side adapter and strict validators for OSIRIS's hosted WorkspaceStore
 * (`/api/osiris/workbench/store` -> OSIRIS IDE API v1.2.0 `/api/v1/store/*`).
 *
 * Implements the persisted workflow:
 *   project -> task -> OSIRIS council proposal -> saved disposition/evidence references -> UI retrieval
 *
 * No imports and only erasable TypeScript, so `node --test` can load it directly.
 */
export const STORE_ROUTE = "/api/osiris/workbench/store"

/** Extract the Supabase project ref subdomain from a `https://<ref>.supabase.co` URL. */
export function extractSupabaseRef(url?: string | null): string {
  if (!url || typeof url !== "string") return ""
  try {
    const host = new URL(url.trim()).hostname
    const match = /^([a-z0-9-]+)\.supabase\.co$/i.exec(host)
    return match ? match[1] : ""
  } catch {
    return ""
  }
}

export function expectedSupabaseRef(): string {
  const env = typeof process !== "undefined" ? process.env : undefined
  const url = env?.OSIRIS_WORKSPACE_SUPABASE_URL ?? env?.NEXT_PUBLIC_SUPABASE_URL
  return extractSupabaseRef(url) || "unconfigured"
}

export const SUPABASE_EXPECTED_REF = expectedSupabaseRef()

const VALID_COLUMNS = ["todo", "doing", "done"] as const
type Column = (typeof VALID_COLUMNS)[number]

const VALID_DECISIONS = [
  "PENDING_HUMAN_APPROVAL",
  "REVISION_REQUESTED",
  "HELD_BY_REVIEW",
  "QUARANTINED",
  "REJECTED",
  "FAILED",
] as const
export type StoreDecision = (typeof VALID_DECISIONS)[number]

const isStr = (v: unknown): v is string => typeof v === "string"

export interface StoreStatus {
  configured: boolean
  projectRef: string
  reason: string | null
  reachable: boolean
}

export interface StoreProjectSummary {
  id: string
  name: string
  description: string
  archived: boolean
  createdAt: string
}

export interface StoreTaskRow {
  id: string
  projectId: string
  title: string
  column: Column
  createdAt: string
  updatedAt: string
}

export interface StoreDispositionRow {
  id: string
  projectId: string
  taskId: string | null
  councilTaskId: string
  objectiveSha256: string
  objectiveExcerpt: string
  decision: StoreDecision
  reason: string
  aidenVerdict: "PROCEED" | "REVISE" | "STOP" | null
  allowCloud: boolean
  receiptKind: string
  receiptHash: string
  executed: false
  createdAt: string
}

export interface StoreProjectDetail extends StoreProjectSummary {
  tasks: StoreTaskRow[]
  proposals?: Record<string, "queued" | "processing">
  dispositions: StoreDispositionRow[]
}

export function parseStoreStatus(value: unknown): StoreStatus | null {
  const v = value as Record<string, unknown> | null
  if (!v || typeof v !== "object" || typeof v.configured !== "boolean" || !isStr(v.project_ref)) return null
  if (v.reason !== null && v.reason !== undefined && !isStr(v.reason)) return null
  return {
    configured: v.configured,
    projectRef: v.project_ref,
    reason: isStr(v.reason) ? v.reason : null,
    reachable: true,
  }
}

export function parseStoreProjectSummary(value: unknown): StoreProjectSummary | null {
  const v = value as Record<string, unknown> | null
  if (!v || typeof v !== "object" || !isStr(v.id) || !isStr(v.name)) return null
  return {
    id: v.id,
    name: v.name,
    description: isStr(v.description) ? v.description : "",
    archived: v.archived === true,
    createdAt: isStr(v.created_at) ? v.created_at : new Date(0).toISOString(),
  }
}

export function parseStoreTaskRow(value: unknown): StoreTaskRow | null {
  const v = value as Record<string, unknown> | null
  if (!v || typeof v !== "object" || !isStr(v.id) || !isStr(v.project_id) || !isStr(v.title)) return null
  const status = isStr(v.status) && (VALID_COLUMNS as readonly string[]).includes(v.status) ? (v.status as Column) : null
  if (!status) return null
  const created = isStr(v.created_at) ? v.created_at : new Date(0).toISOString()
  return {
    id: v.id,
    projectId: v.project_id,
    title: v.title,
    column: status,
    createdAt: created,
    updatedAt: isStr(v.updated_at) ? v.updated_at : created,
  }
}

export function parseStoreDispositionRow(value: unknown): StoreDispositionRow | null {
  const v = value as Record<string, unknown> | null
  if (!v || typeof v !== "object" || v.executed !== false) return null
  if (!isStr(v.id) || !isStr(v.project_id) || !isStr(v.council_task_id)) return null
  if (!isStr(v.decision) || !(VALID_DECISIONS as readonly string[]).includes(v.decision)) return null
  if (!isStr(v.receipt_hash) || !/^[0-9a-f]{64}$/.test(v.receipt_hash)) return null
  const verdict = v.aiden_verdict ?? null
  if (verdict !== null && verdict !== "PROCEED" && verdict !== "REVISE" && verdict !== "STOP") return null
  if (v.task_id !== null && v.task_id !== undefined && !isStr(v.task_id)) return null
  return {
    id: v.id,
    projectId: v.project_id,
    taskId: isStr(v.task_id) ? v.task_id : null,
    councilTaskId: v.council_task_id,
    objectiveSha256: isStr(v.objective_sha256) ? v.objective_sha256 : "",
    objectiveExcerpt: isStr(v.objective_excerpt) ? v.objective_excerpt : "",
    decision: v.decision as StoreDecision,
    reason: isStr(v.reason) ? v.reason : "",
    aidenVerdict: verdict as StoreDispositionRow["aidenVerdict"],
    allowCloud: v.allow_cloud === true,
    receiptKind: isStr(v.receipt_kind) ? v.receipt_kind : "agents.task",
    receiptHash: v.receipt_hash,
    executed: false,
    createdAt: isStr(v.created_at) ? v.created_at : new Date(0).toISOString(),
  }
}

export function parseStoreProjectDetail(value: unknown): StoreProjectDetail | null {
  const wrapper = value as Record<string, unknown> | null
  const raw = (wrapper && typeof wrapper === "object" && wrapper.project && typeof wrapper.project === "object"
    ? wrapper.project
    : value) as Record<string, unknown> | null
  const summary = parseStoreProjectSummary(raw)
  if (!summary || !raw) return null
  const rawTasks = Array.isArray(raw.osiris_tasks) ? raw.osiris_tasks : []
  const rawDispositions = Array.isArray(raw.osiris_dispositions) ? raw.osiris_dispositions : []

  const tasks: StoreTaskRow[] = []
  for (const item of rawTasks) {
    const parsed = parseStoreTaskRow(item)
    if (!parsed) return null
    tasks.push(parsed)
  }

  const dispositions: StoreDispositionRow[] = []
  for (const item of rawDispositions) {
    const parsed = parseStoreDispositionRow(item)
    if (!parsed) return null
    dispositions.push(parsed)
  }
  dispositions.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))

  const proposals: Record<string, "queued" | "processing"> = {}
  if (Array.isArray(raw.osiris_proposal_requests)) {
    for (const row of raw.osiris_proposal_requests) {
      if (!isStr(row?.task_id) || (row.status !== "queued" && row.status !== "processing")) return null
      proposals[row.task_id] = row.status
    }
  }
  return { ...summary, tasks, dispositions, proposals }
}

type FetchLike = (url: string, init?: Record<string, unknown>) => Promise<{ ok: boolean; json: () => Promise<unknown> }>

export async function fetchStoreOverview(
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<{ status: StoreStatus; projects: StoreProjectSummary[]; error: string | null }> {
  try {
    const resp = await fetchImpl(STORE_ROUTE, { cache: "no-store" })
    const body = (await resp.json().catch(() => null)) as {
      ok?: unknown
      status?: unknown
      projects?: unknown
      error?: unknown
    } | null
    if (!resp.ok || body?.ok !== true) {
      return {
        status: { configured: false, projectRef: SUPABASE_EXPECTED_REF, reason: "OFFLINE", reachable: false },
        projects: [],
        error: isStr(body?.error) ? body.error : null,
      }
    }
    const status = parseStoreStatus(body.status) ?? {
      configured: false,
      projectRef: SUPABASE_EXPECTED_REF,
      reason: "BAD_STATUS",
      reachable: true,
    }
    const projects: StoreProjectSummary[] = []
    if (Array.isArray(body.projects)) {
      for (const item of body.projects) {
        const p = parseStoreProjectSummary(item)
        if (p) projects.push(p)
      }
    }
    return { status, projects, error: null }
  } catch {
    return {
      status: { configured: false, projectRef: SUPABASE_EXPECTED_REF, reason: "OFFLINE", reachable: false },
      projects: [],
      error: null,
    }
  }
}

export async function fetchStoreProjectDetail(
  projectId: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<{ ok: true; detail: StoreProjectDetail } | { ok: false; error: string }> {
  try {
    const resp = await fetchImpl(STORE_ROUTE, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({ action: "project.detail", project_id: projectId }),
    })
    const body = (await resp.json().catch(() => null)) as { ok?: unknown; result?: unknown; error?: unknown } | null
    if (!resp.ok || body?.ok !== true) {
      return { ok: false, error: isStr(body?.error) && body.error ? body.error : "Could not load the workspace project." }
    }
    const detail = parseStoreProjectDetail(body.result)
    return detail ? { ok: true, detail } : { ok: false, error: "Workspace project response had an invalid shape." }
  } catch {
    return { ok: false, error: "Cannot reach the workspace service." }
  }
}

export async function postStoreMutation(
  actionBody: Record<string, unknown>,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> {
  try {
    const resp = await fetchImpl(STORE_ROUTE, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify(actionBody),
    })
    const body = (await resp.json().catch(() => null)) as { ok?: unknown; result?: unknown; error?: unknown } | null
    if (!resp.ok || body?.ok !== true) {
      return { ok: false, error: isStr(body?.error) && body.error ? body.error : "Workspace update failed." }
    }
    return { ok: true, result: body.result }
  } catch {
    return { ok: false, error: "Cannot reach the workspace service." }
  }
}
