import { revisionLinks } from "./revision-links.ts"
import { isStudioProject } from "./captures.ts"
import { checkedProject, currentTrace, type StudioProject } from "./studio-project.ts"
import { jcsSha256Hex, parseJsonStrict } from "../osiris/jcs.ts"

export type Scope = { owner: string; orgId: string; workspaceId: string }
export type StudioTrace = {
  evidence: "[SIM]"
  file: string
  sourceSha256: string
  shots: number
  counts: Record<string, number>
  seed: number
  noiseKey: "ideal" | "heron" | "qccd"
}
export type StudioRevision = {
  id: string
  title: string
  revision: number
  updatedAt: string
  entrySha256: string
  previousEntrySha256: string
  projectSha256: string
  traceSha256: string | null
  traceSequence: number | null
  traceEntrySha256: string | null
  previousTraceEntrySha256: string | null
}
export type StudioHead = Scope & { revision: number; entrySha256: string }
export type HistorySource = "workspace" | "legacy" | "device"
export type HistoryRow = Pick<StudioRevision, "id" | "title" | "revision" | "updatedAt"> & {
  entrySha256?: string
  traceSha256?: string | null
  stamp?: string
}
export type HistoryPage = {
  source: HistorySource
  scope?: Scope
  rows: HistoryRow[]
  next: number | null
  id?: string
}

const workspaceApi = "/api/horus/workspaces"
const legacyApi = "/api/horus/captures"
const prefix = "horus.studio.v1."
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const digest = /^[0-9a-f]{64}$/
const changed = "Account or workspace changed. Refresh project history before continuing."

export function sameScope(a: Scope, b: Scope) {
  return a.owner === b.owner && a.orgId === b.orgId && a.workspaceId === b.workspaceId
}

export class StudioConflict extends Error {}

async function request(path: string, init?: RequestInit) {
  const response = await fetch(path, { ...init, credentials: "same-origin", cache: "no-store", redirect: "error" })
  if (response.status === 401) throw Error("Sign in to open this history or save a revision. Local export is available.")
  if (response.status === 403) throw Error("Your account does not have access to this workspace.")
  if (response.status === 409) throw new StudioConflict("A newer revision exists. Your changes are still local. Save a copy or review history.")
  if (!response.ok) throw Error("Project storage unavailable. Your changes remain in this tab. Export a local copy.")
  return response.json()
}

function verifyScope(value: Scope, expected?: Scope | null): Scope {
  if (!value || ![value.owner, value.orgId, value.workspaceId].every(k => uuid.test(k)) ||
      (expected && !sameScope(value, expected))) throw Error(changed)
  return { owner: value.owner, orgId: value.orgId, workspaceId: value.workspaceId }
}

function checkRow(row: HistoryRow, source: HistorySource) {
  if (!row || !uuid.test(row.id) || !Number.isSafeInteger(row.revision) || row.revision < 1 ||
    typeof row.title !== "string" || !row.title.trim() || typeof row.updatedAt !== "string" ||
    (source === "workspace" && !digest.test(row.entrySha256 ?? ""))) throw Error("Invalid project history.")
}

const genesis = "0".repeat(64)
function verifyLinks(scope: Scope, row: StudioRevision) {
  checkRow(row, "workspace")
  const validTrace = row.traceSha256 === null
    ? row.traceSequence === null && row.previousTraceEntrySha256 === null
    : digest.test(row.traceSha256) && Number.isSafeInteger(row.traceSequence) && (row.traceSequence ?? 0) > 0
      && digest.test(row.previousTraceEntrySha256 ?? "") && (row.traceSequence !== 1 || row.previousTraceEntrySha256 === genesis)
  if (!validTrace || !digest.test(row.projectSha256) || !digest.test(row.previousEntrySha256) ||
      (row.revision === 1 && row.previousEntrySha256 !== genesis)) throw Error("Invalid revision metadata.")
  const expected = revisionLinks(scope, row)
  if (row.entrySha256 !== expected.entrySha256 || row.traceEntrySha256 !== expected.traceEntrySha256) {
    throw Error("Revision digest mismatch. The editor is unchanged.")
  }
}

function existingDeviceRecord(key: string) {
  const raw = localStorage.getItem(prefix + key)
  if (!raw) throw Error("This local project is no longer available.")
  const record = parseJsonStrict(raw, { maxBytes: 2 * 1024 * 1024 + 1024 }) as {
    stamp: string; project: StudioProject; updatedAt: string
  }
  if (!uuid.test(record.stamp) || typeof record.updatedAt !== "string" || record.project?.id !== key || !isStudioProject(record.project)) {
    throw Error("Invalid local project.")
  }
  return record
}

function workspacePath(params: URLSearchParams, scope?: Scope | null) {
  if (scope) {
    params.set("orgId", scope.orgId)
    params.set("workspaceId", scope.workspaceId)
  }
  return workspaceApi + (params.size ? "?" + params : "")
}

// Legacy data is opened as a new local project only. No writes to either legacy store.
export async function listHistory(
  source: HistorySource, expected?: Scope | null, id?: string, more?: HistoryPage,
): Promise<HistoryPage> {
  if (source === "device") {
    const rows: HistoryRow[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(prefix)) continue
      try {
        const item = existingDeviceRecord(key.slice(prefix.length))
        rows.push({ id: item.project.id, title: item.project.title, updatedAt: item.updatedAt, stamp: item.stamp, revision: 1 })
      } catch { /* A corrupt legacy record cannot prevent other projects from opening. */ }
    }
    return { source, rows, next: null }
  }
  const params = new URLSearchParams()
  if (more?.next != null) params.set("offset", String(more.next))
  if (id) {
    params.set("id", id)
    params.set("history", "1")
  }
  const legacy = source === "legacy"
  const data = await request(legacy ? legacyApi + (params.size ? "?" + params : "") : workspacePath(params, expected))
  if (legacy && (!uuid.test(data.owner) || (more && more.scope?.owner !== data.owner))) throw Error(changed)
  const scope = legacy ? { owner: data.owner, orgId: "", workspaceId: "" } : verifyScope(data, more?.scope ?? expected)
  const list: StudioRevision[] = id ? data.revisions : data.projects
  if (!Array.isArray(list) || (data.nextOffset != null &&
      (!Number.isSafeInteger(data.nextOffset) || data.nextOffset <= (more?.next ?? 0)))) throw Error("Invalid project history.")
  list.forEach(row => {
    if (legacy) checkRow(row, source)
    else verifyLinks(scope, row)
    if (id && row.id !== id) throw Error("Revision does not belong to this project.")
  })
  return { source, scope, id, rows: [...(more?.rows ?? []), ...list], next: data.nextOffset ?? null }
}

export async function readRevision(page: HistoryPage, row: HistoryRow) {
  if (page.source === "device") {
    const record = existingDeviceRecord(row.id)
    if (record.stamp !== row.stamp) throw Error("The local copy changed. Refresh project history.")
    return { project: checkedProject(record.project), head: null }
  }
  const legacy = page.source === "legacy"
  const params = new URLSearchParams({ id: row.id })
  if (page.id) params.set("revision", String(row.revision))
  const data = await request(legacy ? legacyApi + "?" + params : workspacePath(params, page.scope))
  if (data.owner !== page.scope?.owner || data.project?.id !== row.id || data.project.title !== row.title || data.revision !== row.revision) {
    throw Error("The project or account changed. Refresh project history.")
  }
  const project = checkedProject(data.project)
  if (legacy) return { project, head: null }
  const scope = verifyScope(data, page.scope)
  verifyLinks(scope, data)
  if (data.entrySha256 !== row.entrySha256 || data.projectSha256 !== jcsSha256Hex(data.project) ||
      (data.traceSha256 ?? null) !== (data.trace ? jcsSha256Hex(data.trace) : null)) {
    throw Error("Revision digest mismatch. The editor is unchanged.")
  }
  const head: StudioHead = { ...scope, revision: row.revision, entrySha256: data.entrySha256 }
  return { project, head }
}

export async function saveRevision(
  scope: Scope, project: StudioProject, previous: StudioHead | null, key: string, trace?: StudioTrace | null,
): Promise<StudioHead> {
  const revision = previous?.revision ?? 0
  if (previous && !sameScope(scope, previous)) throw Error(changed)
  const body = {
    ...verifyScope(scope), expectedRevision: revision, project: checkedProject(project),
    trace: currentTrace(project, trace),
  }
  const data = await request(workspaceApi, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(body),
  })
  verifyScope(data, scope)
  verifyLinks(scope, data)
  if (data.id !== project.id || data.revision !== revision + 1 || data.previousEntrySha256 !== (previous?.entrySha256 ?? genesis) ||
      data.projectSha256 !== jcsSha256Hex(body.project) ||
      (data.traceSha256 ?? null) !== (body.trace ? jcsSha256Hex(body.trace) : null)) {
    throw Error("Could not verify the saved revision. Check history before retrying.")
  }
  return { ...scope, revision: data.revision, entrySha256: data.entrySha256 }
}
