/** Server-only transport to the separately running, governed OSIRIS console.
 *  No credentials or backend URL are ever returned to the browser.
 *  In particular, a public Vercel build cannot execute against a user's WSL.
 */
import "server-only"
import { checkLocalOrigin } from "./local-origin"

export type WorkbenchOperation =
  | "status"
  | "execute"
  | "chat"
  | "repos"
  | "governance"
  | "jobs"
  | "receipts"
  | "claims"
  | "examples"
  | "agentTask"
  | "agentTasks"
  | "storeStatus"
  | "storeProjects"
  | "storeProject"
  | "storeTasks"
  | "dnalangInfo"
  | "compile"
  | "authRequestCode"
  | "authVerify"
  | "authRefresh"
  | "authUser"
  | "authSignout"
  | "filesProjects"
  | "filesList"
  | "filesOpen"
  | "filesCreate"
  | "filesSave"
  | "filesDelete"
  | "filesRun"
  | "filesRuns"
  | "assist"
  | "notebookRun"
  | "filesRename"
  | "codeRuns"
  | "codeRun"
  | "taskGraphs"
  | "taskGraphCreate"
  | "taskGraphGet"
  | "taskNodeApprove"
  | "taskNodeExecute"
  | "taskNodeCancel"
  | "taskEvents"

const ENV_PATHS: Record<WorkbenchOperation, string> = {
  status: "OSIRIS_STATUS_PATH",
  execute: "OSIRIS_EXECUTE_PATH",
  chat: "OSIRIS_CHAT_PATH",
  repos: "OSIRIS_REPOS_PATH",
  governance: "OSIRIS_GOVERNANCE_PATH",
  jobs: "OSIRIS_JOBS_PATH",
  receipts: "OSIRIS_RECEIPTS_PATH",
  claims: "OSIRIS_CLAIMS_PATH",
  examples: "OSIRIS_EXAMPLES_PATH",
  agentTask: "OSIRIS_AGENT_TASK_PATH",
  agentTasks: "OSIRIS_AGENT_TASKS_PATH",
  storeStatus: "OSIRIS_STORE_STATUS_PATH",
  storeProjects: "OSIRIS_STORE_PROJECTS_PATH",
  storeProject: "OSIRIS_STORE_PROJECT_PATH",
  storeTasks: "OSIRIS_STORE_TASKS_PATH",
  dnalangInfo: "OSIRIS_DNALANG_INFO_PATH",
  compile: "OSIRIS_COMPILE_PATH",
  authRequestCode: "OSIRIS_AUTH_REQUEST_CODE_PATH",
  authVerify: "OSIRIS_AUTH_VERIFY_PATH",
  authRefresh: "OSIRIS_AUTH_REFRESH_PATH",
  authUser: "OSIRIS_AUTH_USER_PATH",
  authSignout: "OSIRIS_AUTH_SIGNOUT_PATH",
  filesProjects: "OSIRIS_FILES_PROJECTS_PATH",
  filesList: "OSIRIS_FILES_LIST_PATH",
  filesOpen: "OSIRIS_FILES_OPEN_PATH",
  filesCreate: "OSIRIS_FILES_CREATE_PATH",
  filesSave: "OSIRIS_FILES_SAVE_PATH",
  filesDelete: "OSIRIS_FILES_DELETE_PATH",
  filesRun: "OSIRIS_FILES_RUN_PATH",
  filesRuns: "OSIRIS_FILES_RUNS_PATH",
  assist: "OSIRIS_ASSIST_PATH",
  notebookRun: "OSIRIS_NOTEBOOK_RUN_PATH",
  filesRename: "OSIRIS_FILES_RENAME_PATH",
  codeRuns: "OSIRIS_CODE_RUNS_PATH",
  codeRun: "OSIRIS_CODE_RUN_PATH",
  taskGraphs: "OSIRIS_TASK_GRAPHS_PATH",
  taskGraphCreate: "OSIRIS_TASK_GRAPH_CREATE_PATH",
  taskGraphGet: "OSIRIS_TASK_GRAPH_GET_PATH",
  taskNodeApprove: "OSIRIS_TASK_NODE_APPROVE_PATH",
  taskNodeExecute: "OSIRIS_TASK_NODE_EXECUTE_PATH",
  taskNodeCancel: "OSIRIS_TASK_NODE_CANCEL_PATH",
  taskEvents: "OSIRIS_TASK_EVENTS_PATH",
}

/** Routes of OSIRIS IDE API v1 (contract: osiris-cli docs/api/osiris-ide-api-v1.json). The contract
 *  has no chat route, so chat stays unconfigured and fails closed unless OSIRIS_CHAT_PATH is set. */
const DEFAULT_PATHS: Partial<Record<WorkbenchOperation, string>> = {
  status: "/api/v1/meta",
  execute: "/api/v1/slice/run",
  repos: "/api/v1/workspace",
  governance: "/api/v1/governance/receipts",
  jobs: "/api/v1/research/experiments",
  receipts: "/api/v1/governance/receipts",
  claims: "/api/v1/research/claims",
  examples: "/api/v1/examples",
  // IDE API 1.1.0: OSIRIS runs AURA, AIDEN and IRIS on one objective.
  agentTask: "/api/v1/agents/task",
  agentTasks: "/api/v1/agents/tasks",
  // IDE API 1.2.0: Persisted Supabase workspace workflow (projects, tasks, council dispositions).
  storeStatus: "/api/v1/store/status",
  storeProjects: "/api/v1/store/projects",
  storeProject: "/api/v1/store/project",
  storeTasks: "/api/v1/store/tasks",
  // IDE API 1.3.0: DNA-Lang editor (compiler identity, sign-in, a user's project files, bound runs, assistance).
  dnalangInfo: "/api/v1/dnalang/info",
  compile: "/api/v1/dnalang/compile",
  authRequestCode: "/api/v1/auth/request-code",
  authVerify: "/api/v1/auth/verify",
  authRefresh: "/api/v1/auth/refresh",
  authUser: "/api/v1/auth/user",
  authSignout: "/api/v1/auth/signout",
  filesProjects: "/api/v1/files/projects",
  filesList: "/api/v1/files/list",
  filesOpen: "/api/v1/files/open",
  filesCreate: "/api/v1/files/create",
  filesSave: "/api/v1/files/save",
  filesDelete: "/api/v1/files/delete",
  filesRun: "/api/v1/files/run",
  filesRuns: "/api/v1/files/runs",
  assist: "/api/v1/assist",
  // IDE API 1.4.0: run one DNA-Lang cell of a stored notebook revision.
  notebookRun: "/api/v1/notebook/run",
  // IDE API 1.5.0: revision-guarded rename of a project file.
  filesRename: "/api/v1/files/rename",
  // IDE API 1.6.0: governed /code runs (read-only).
  codeRuns: "/api/v1/code/runs",
  codeRun: "/api/v1/code/run",
  // IDE API 1.7.0 (Phase C): server-owned DAG task graph & exec-canon-1 task receipts.
  taskGraphs: "/api/v1/tasks/graphs",
  taskGraphCreate: "/api/v1/tasks/graph",
  taskGraphGet: "/api/v1/tasks/graph/get",
  taskNodeApprove: "/api/v1/tasks/node/approve",
  taskNodeExecute: "/api/v1/tasks/node/run",
  taskNodeCancel: "/api/v1/tasks/node/cancel",
  taskEvents: "/api/v1/tasks/events",
}
const SESSION_HEADERS = ["X-OSIRIS-Token", "X-Session-Token", "Authorization"]
export const SUPPORTED_API_MAJOR = "1"

export class WorkbenchError extends Error {
  constructor(message: string, public readonly status = 503) { super(message) }
}

function refusePublicDeployment() {
  if (process.env.VERCEL === "1") throw new WorkbenchError("Local OSIRIS access is disabled on this public deployment.")
}

function configuration(operation: WorkbenchOperation) {
  refusePublicDeployment()
  const base = process.env.OSIRIS_API_BASE_URL
  if (!base) throw new WorkbenchError("OSIRIS backend is disconnected. Configure OSIRIS_API_BASE_URL on your local Next.js server.")
  let url: URL
  try { url = new URL(base) } catch { throw new WorkbenchError("Invalid OSIRIS_API_BASE_URL") }
  if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.username || url.password || url.search || url.hash) {
    throw new WorkbenchError("OSIRIS must use a loopback HTTP address with no credentials in its URL.")
  }
  const path = process.env[ENV_PATHS[operation]] ?? DEFAULT_PATHS[operation]
  if (!path || !/^\/[a-zA-Z0-9/_\-.]+$/.test(path) || path.includes("..") || path.startsWith("//")) {
    throw new WorkbenchError(`OSIRIS ${operation} endpoint is not configured.`)
  }
  // Explicit path, no user-controlled redirects, queries, hosts or fragments.
  const target = new URL(path, url.origin)
  const token = process.env.OSIRIS_API_SESSION_TOKEN
  if (!token) throw new WorkbenchError("OSIRIS session token is missing on the local server.")
  // OSIRIS IDE API v1 authenticates with X-OSIRIS-Token (docs/api/osiris-ide-api-v1.json, transport.auth_header).
  const requested = process.env.OSIRIS_SESSION_HEADER ?? "X-OSIRIS-Token"
  if (!SESSION_HEADERS.includes(requested)) throw new WorkbenchError("Unsupported OSIRIS_SESSION_HEADER.")
  const header = requested
  return { target, token, header }
}

export function workbenchConfigured() {
  try { configuration("status"); return true } catch { return false }
}

export async function requestWorkbench(operation: WorkbenchOperation, body?: Record<string, unknown>) {
  const { target, token, header } = configuration(operation)
  const headers: Record<string, string> = { Accept: "application/json", "Content-Type": "application/json", [header]: header === "Authorization" ? `Bearer ${token}` : token }
  let response: Response
  try {
    response = await fetch(target, {
      method: body ? "POST" : "GET",
      headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      redirect: "manual",
      // An agent task is three model calls in sequence; everything else answers at once.
      signal: AbortSignal.timeout(operation === "agentTask" ? 240_000 : 15_000),
    })
  } catch {
    throw new WorkbenchError("Unable to reach the local OSIRIS server. Check its health and the configured endpoint.")
  }
  if (!response.ok) {
    // Do not reflect raw backend error bodies; these may contain credentials.
    throw new WorkbenchError(`OSIRIS rejected ${operation} (HTTP ${response.status}).`, response.status === 401 || response.status === 403 ? 403 : 502)
  }
  const contentType = response.headers.get("content-type") ?? ""
  if (!contentType.includes("application/json")) throw new WorkbenchError("OSIRIS endpoint returned non-JSON data.", 502)
  const size = Number(response.headers.get("content-length") ?? 0)
  if (size > 512_000) throw new WorkbenchError("OSIRIS response exceeded the permitted size.", 502)
  const responseText = await response.text()
  if (responseText.length > 512_000) throw new WorkbenchError("OSIRIS response exceeded the permitted size.", 502)
  try { return JSON.parse(responseText) as unknown } catch { throw new WorkbenchError("OSIRIS returned invalid JSON.", 502) }
}

export interface DetailedResult {
  ok: boolean
  status: number
  data: Record<string, unknown> | null
  /** OSIRIS's error kind (an identifier such as EDITOR_UNAUTHORIZED); never a raw backend body. */
  errorKind: string | null
  errorMessage: string | null
}

/**
 * Like requestWorkbench, but a refusal is returned, not thrown, with OSIRIS's error kind, so a caller can
 * tell "not signed in" from "not configured" from "conflict". Only the `error.kind` and `error.message`
 * fields of OSIRIS's own error envelope are read; any other body is discarded.
 */
export async function requestWorkbenchDetailed(operation: WorkbenchOperation, body?: Record<string, unknown>, timeoutMs = 20_000): Promise<DetailedResult> {
  const { target, token, header } = configuration(operation)
  let response: Response
  try {
    response = await fetch(target, {
      method: body ? "POST" : "GET",
      headers: { Accept: "application/json", "Content-Type": "application/json", [header]: header === "Authorization" ? `Bearer ${token}` : token },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    throw new WorkbenchError("Unable to reach the local OSIRIS server. Check its health and the configured endpoint.")
  }
  const text = (await response.text()).slice(0, 512_001)
  if (text.length > 512_000) throw new WorkbenchError("OSIRIS response exceeded the permitted size.", 502)
  let parsed: unknown = null
  try { parsed = JSON.parse(text) } catch { /* handled below */ }
  const data = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  if (response.ok) {
    if (!data) throw new WorkbenchError("OSIRIS returned invalid JSON.", 502)
    return { ok: true, status: response.status, data, errorKind: null, errorMessage: null }
  }
  const error = data && typeof data.error === "object" && data.error ? (data.error as Record<string, unknown>) : null
  const kind = error && typeof error.kind === "string" && /^[A-Z0-9_]{1,64}$/.test(error.kind) ? error.kind : null
  const message = error && typeof error.message === "string" ? error.message.slice(0, 300) : null
  return { ok: false, status: response.status, data: null, errorKind: kind, errorMessage: message }
}

export function clientError(error: unknown) {
  const e = error instanceof WorkbenchError ? error : new WorkbenchError("OSIRIS request failed.", 500)
  return Response.json({ ok: false, error: e.message }, { status: e.status, headers: { "Cache-Control": "no-store" } })
}

/** Only this application, opened on a loopback address, may use the workbench routes (see local-origin.ts). */
export function verifyLocalRequest(req: Request) {
  refusePublicDeployment()
  const verdict = checkLocalOrigin(req.headers.get("host"), req.headers.get("origin"))
  if (!verdict.ok) throw new WorkbenchError(verdict.reason, 403)
}

export function verifyLocalPost(req: Request) {
  verifyLocalRequest(req)
  const contentLength = Number(req.headers.get("content-length") ?? 0)
  if (contentLength > 64_000) throw new WorkbenchError("Request is too large.", 413)
  if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) throw new WorkbenchError("Expected JSON request.", 415)
}

export async function readClientJSON(req: Request): Promise<Record<string, unknown>> {
  verifyLocalPost(req)
  const text = await req.text()
  if (text.length > 64_000) throw new WorkbenchError("Request is too large.", 413)
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new WorkbenchError("Invalid JSON body.", 400) }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new WorkbenchError("Expected a JSON object.", 400)
  return parsed as Record<string, unknown>
}

export function prettyOSIRIS(value: unknown): string[] {
  if (typeof value === "string") return [value]
  if (!value || typeof value !== "object") return [String(value)]
  const data = value as Record<string, unknown>
  const items: string[] = []
  if (data.status !== undefined) items.push(`Status: ${String(data.status)}`)
  if (data.label !== undefined) items.push(`Evidence: ${String(data.label)}`)
  if (data.stdout !== undefined) items.push(String(data.stdout))
  if (data.output !== undefined) items.push(typeof data.output === "string" ? data.output : JSON.stringify(data.output, null, 2))
  if (data.receipt !== undefined) items.push(`Receipt: ${JSON.stringify(data.receipt)}`)
  return items.length ? items : [JSON.stringify(data, null, 2)]
}
