/** Browser-facing contract. No dispatch, provider SDK or account credentials in history. */
export interface WorkspaceScope { orgId: string; workspaceId: string }
export interface Draft { sourceSha256: string; projectId: string | null; shots: number }

/** Saved circuits remain bound to their own workspace, even on deep links. */
export function resolveRunWorkspace(
  projects: ReadonlyArray<{ id: string; workspaceId: string }>, projectId: string | null, fallback: string,
): string {
  if (projectId === null) return fallback
  return projects.find(p => p.id === projectId)?.workspaceId ?? ""
}

export interface PersonalKey {
  version: string
  label: string
  fingerprint: string
  verifiedAt: string | null
}

export interface CloudJob {
  id: string
  credentialVersion: string
  kind: "test" | "run"
  status: string
  createdAt: string
  sourceSha256?: string
  projectId?: string | null
  shots?: number
  qubits?: number
  estimatedCostUsd?: number | null
  expiresAt?: string | null
  providerJobId?: string | null
  tag?: string
  error?: string | null
  result?: {
    providerJobId: string
    device: "cpu"
    tag: string
    shots: number
    counts: Record<string, number>
    submittedSha256: string
    runtimeSeconds: number | null
    costUsd: number
  } | null
}

export interface CloudSnapshot {
  enabled: boolean
  online: boolean
  credential: PersonalKey | null
  jobs: CloudJob[]
  jobId?: string
  receipt?: Record<string, unknown>
}

export type CloudCommand =
  | { action: "status" }
  | { action: "save"; label: string; apiKey: string; expectedVersion: string | null }
  | { action: "test"; credentialVersion: string; jobId: string }
  | { action: "disconnect"; credentialVersion: string }
  | ({ action: "preview"; jobId: string; credentialVersion: string; source: string } & Draft)
  | { action: "approve"; jobId: string; credentialVersion: string; approvalId: string; sourceSha256: string; shots: number }
  | { action: "cancel" | "receipt"; jobId: string }

export function failureMessage(code?: string | null) {
  switch (code) {
    case "UNAUTHORIZED": return "Sign in again to use your personal account."
    case "DISABLED": return "BlueQubit Cloud is disabled on this deployment."
    case "FORBIDDEN": return "This account cannot access the selected workspace or project."
    case "WORKER_OFFLINE": return "The cloud worker is offline. Refresh before retrying."
    case "INVALID_REQUEST":
    case "INVALID_INPUT": return "Check the input and try again."
    case "STALE_INPUT":
    case "STALE_SOURCE": return "The editor changed. Preview the current circuit again."
    case "KEY_CHANGED":
    case "STALE_KEY":
    case "STALE_CREDENTIAL": return "The key changed. Refresh your account and test it again."
    case "UNSUPPORTED_CIRCUIT": return "This circuit is unsupported by the cloud CPU simulator."
    case "IDEMPOTENCY_CONFLICT":
    case "REQUEST_CONFLICT": return "This request already exists. Refresh your history to check its status."
    case "INVALID_CREDENTIAL":
    case "INVALID_KEY":
    case "AUTH_FAILED": return "BlueQubit rejected the key. Check it or save a replacement."
    case "RATE_LIMIT":
    case "RATE_LIMITED": return "Request limit reached. Wait and try again."
    case "TIMEOUT": return "The provider timed out. Check the status before trying again."
    case "BUDGET_EXCEEDED":
    case "QUOTA_EXCEEDED": return "The workspace or account limit was reached."
    case "KEY_UNVERIFIED": return "Test your personal key before previewing."
    case "PREVIEW_EXPIRED": return "This estimate expired. Create a new preview."
    case "INVALID_STATE": return "This action is no longer available. Refresh your history."
    case "REVIEW_REQUIRED": return "Check your BlueQubit account before submitting another job."
    case "INVALID_RESULT": return "The result failed validation. Evidence is unavailable."
    case "UNAVAILABLE": return "The cloud service is unavailable. Check again later."
    default: return "The request could not be confirmed. Refresh your history before retrying."
  }
}

export async function cloudRequest(scope: WorkspaceScope & { ownerId?: string }, command: CloudCommand, signal: AbortSignal, send: typeof fetch = fetch): Promise<CloudSnapshot> {
  const response = await Promise.resolve().then(() => send("/api/bluequbit", {
    method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error", signal,
    headers: { "Content-Type": "application/json", ...(scope.ownerId ? { "X-QAL-Expected-Owner": scope.ownerId } : {}) },
    body: JSON.stringify({ orgId: scope.orgId, workspaceId: scope.workspaceId, ...command }),
  })).catch(() => { throw new Error(failureMessage()) })
  const data = await response.json().catch(() => null)
  if (!response.ok || data?.ok !== true) throw new Error(failureMessage(data?.code))
  if (typeof data.enabled !== "boolean" || typeof data.online !== "boolean" || !Array.isArray(data.jobs) ||
      (data.credential !== null && !data.credential?.version)) throw new Error(failureMessage())
  return data
}

export function matchingDraft(job: CloudJob, draft: Draft) {
  return job.sourceSha256 === draft.sourceSha256 && job.shots === draft.shots && (job.projectId ?? null) === draft.projectId
}

export function approvalBlock(state: CloudSnapshot, job: CloudJob, draft: Draft, now: number): string | null {
  if (!state.enabled || !state.online) return "Cloud worker unavailable. Refresh to reconnect."
  if (job.kind !== "run" || job.status !== "ready") return "A ready preview is required."
  const key = state.credential
  if (!key?.verifiedAt || !Number.isFinite(Date.parse(key.verifiedAt)) || key.version !== job.credentialVersion) {
    return "This preview requires the original verified key."
  }
  if (!matchingDraft(job, draft)) return "The editor, project or shots changed. Create a new preview."
  if (!job.expiresAt || !(Date.parse(job.expiresAt) > now)) return "This preview expired. Create a new one."
  if (job.estimatedCostUsd !== 0) return "Only a confirmed zero-dollar CPU estimate can be approved."
  return null
}

/** A provider response is eligible for display only after reconciliation. */
export function confirmedCounts(job: CloudJob): Record<string, number> | null {
  const result = job.result
  const { qubits, shots } = job
  if (job.kind !== "run" || job.status !== "completed" || !result || !job.providerJobId ||
      result.providerJobId !== job.providerJobId || !job.tag || job.id !== job.tag || result.tag !== job.tag ||
      result.device !== "cpu" || result.costUsd !== 0 || job.estimatedCostUsd !== 0 ||
      (result.runtimeSeconds !== null && (!Number.isFinite(result.runtimeSeconds) || result.runtimeSeconds < 0)) ||
      !shots || !Number.isSafeInteger(shots) || shots < 1 || shots > 4096 || result.shots !== shots ||
      !qubits || !Number.isSafeInteger(qubits) || qubits < 1 || qubits > 12 ||
      !/^[a-f0-9]{64}$/.test(result.submittedSha256) || !result.counts || typeof result.counts !== "object" ||
      Array.isArray(result.counts)) return null
  let total = 0
  for (const [bits, count] of Object.entries(result.counts)) {
    if (bits.length !== qubits || !/^[01]+$/.test(bits) || !Number.isSafeInteger(count) || count < 0) return null
    total += count
  }
  return total === shots ? result.counts : null
}
