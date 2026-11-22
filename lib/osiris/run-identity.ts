/**
 * Run-id idempotency for POST /api/osiris/cli, using only the existing cli_runs columns.
 *
 * A run id names one request: (org, workspace, project, command, argv, input hash).
 *   same tenant + same request      -> the stored run is returned; nothing executes again
 *   same tenant + different request -> conflict
 *   another tenant's id             -> RLS hides the row; the insert collides and the caller gets a generic
 *                                      "run id unavailable" with nothing about the other run disclosed
 * A row is written only when a terminal result exists, so an uncertain attempt never blocks its own retry:
 * the retry reaches the worker, which replays the finished run instead of executing it again.
 *
 * Erasable TypeScript only, so `node --test` can import it directly.
 */
import type { CliRunResult } from "./cli-contracts.ts"

export type ExecutionStatus = "completed" | "running" | "not_delivered" | "unknown" | "refused"

export interface StoredRun {
  id: string
  org_id: string
  workspace_id: string
  project_id: string | null
  command: string
  args: unknown
  stdout_excerpt: string
}

export interface RunRequestIdentity {
  orgId: string
  workspaceId: string
  projectId: string | null
  command: string
  argv: string[]
  /** Hash of the saved revision the caller declared; null for commands without a delivered input. */
  inputSha256: string | null
}

const INPUT_LINE_RE = /^\[input\] \S+ sha256=([0-9a-f]{64}) \(recomputed by (?:worker|in-process engine)\)$/gm

/** Input hashes the worker itself recorded in its output header. */
export function recordedInputHashes(stdout: string): string[] {
  return [...(stdout ?? "").matchAll(INPUT_LINE_RE)].map((m) => m[1])
}

export function matchStoredRun(row: StoredRun, req: RunRequestIdentity): "same" | "conflict" {
  const args = Array.isArray(row.args) ? row.args : []
  const sameShape =
    row.org_id === req.orgId &&
    row.workspace_id === req.workspaceId &&
    (row.project_id ?? null) === (req.projectId ?? null) &&
    row.command === req.command &&
    args.length === req.argv.length &&
    args.every((a, i) => a === req.argv[i])
  if (!sameShape) return "conflict"
  const recorded = recordedInputHashes(row.stdout_excerpt)
  if (req.inputSha256 === null) return recorded.length === 0 ? "same" : "conflict"
  // The stored run must show that the worker verified exactly the declared input. A row without a recorded
  // input hash cannot prove which bytes it ran, so it is not treated as the same request.
  return recorded.length === 1 && recorded[0] === req.inputSha256 ? "same" : "conflict"
}

export function executionStatusOf(result: CliRunResult): ExecutionStatus {
  if (result.workerStatus === "replayed") return "completed"
  if (result.workerStatus === "in_progress") return "running"
  if (result.workerStatus === "conflict") return "refused"
  if (result.workerStatus === "interrupted") return "unknown"
  if (result.exitCode >= 0) return "completed"
  if (result.errorCode === "WORKER_ERROR") return "not_delivered"
  if (result.errorCode === "WORKER_STATUS_UNKNOWN" || result.errorCode === "TIMEOUT" || result.errorCode === "WORKER_PROTOCOL") {
    return "unknown"
  }
  return "refused"
}

/**
 * Whether this result becomes a cli_runs row. Answers about the run id (in progress, conflict, interrupted)
 * and outcomes that are not known (not delivered, unknown) are not evidence of a run, and storing them would
 * make the same run id unusable for the retry that can recover the real result.
 */
export function shouldPersist(result: CliRunResult): boolean {
  if (result.workerStatus && result.workerStatus !== "replayed") return false
  const status = executionStatusOf(result)
  return status === "completed" || status === "refused"
}
