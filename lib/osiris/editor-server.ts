/** Server-only half of the DNA-Lang editor: the signed-in session and every call to OSIRIS.
 *
 *  The browser never holds a credential. Sign-in happens through OSIRIS (which talks to the auth
 *  service); the resulting session tokens are kept in httpOnly, SameSite=Strict cookies scoped to
 *  /api/osiris/editor, and are forwarded to OSIRIS as `user_token`. OSIRIS uses that token for the
 *  store, so the database's own row level security decides what the user may read or change.
 *  This server holds no database key of any kind.
 */
import "server-only"
import { cookies } from "next/headers"
import { requestWorkbenchDetailed, verifyLocalRequest, WorkbenchError, type DetailedResult, type WorkbenchOperation } from "./workbench"

const ACCESS = "osiris_editor_at"
const REFRESH = "osiris_editor_rt"
const COOKIE_PATH = "/api/osiris/editor"
export const MAX_EDITOR_BODY = 200_000   // one 64 KiB file as JSON, with room for escaping

export class EditorError extends Error {
  constructor(public readonly status: number, public readonly kind: string, message: string) { super(message) }
}

/** Messages shown for OSIRIS error kinds. Unknown kinds get a general message, never a raw backend body. */
const KIND_MESSAGE: Record<string, string> = {
  EDITOR_UNAUTHORIZED: "You are not signed in, or the session has ended.",
  EDITOR_FORBIDDEN: "This account is not permitted to do that.",
  EDITOR_NOT_FOUND: "No such project or file, or it does not belong to this account.",
  EDITOR_PATH_EXISTS: "A file with this path already exists in the project.",
  EDITOR_TOO_LARGE: "The file is larger than the 64 KiB limit.",
  EDITOR_CODE_REJECTED: "The code is wrong or has expired.",
  EDITOR_RATE_LIMITED: "Too many requests; try again shortly.",
  EDITOR_NOT_CONFIGURED: "Sign-in and project files are not configured on this OSIRIS service.",
  EDITOR_BAD_CONFIG: "The OSIRIS file store is misconfigured.",
  EDITOR_WRONG_PROJECT: "The OSIRIS file store points at an unexpected project.",
  EDITOR_UNAVAILABLE: "The file store did not answer.",
  NO_ROUTE: "This OSIRIS service is older than this page needs (IDE API 1.3.0 for the editor, 1.5.0 for notebooks).",
  TOKEN_REQUIRED: "The local OSIRIS session token is out of date.",
  SIMULATOR_BUSY: "The simulator already has the maximum number of runs waiting. Try again in a moment.",
  NOTEBOOK_INVALID: "This file is not an OSIRIS notebook the service can read.",
  NOTEBOOK_CELL_NOT_FOUND: "The saved notebook revision has no such cell. Save and try again.",
  NOTEBOOK_CELL_NOT_EXECUTABLE: "Only DNA-Lang cells run.",
}

export function failure(result: DetailedResult): EditorError {
  const kind = result.errorKind ?? "OSIRIS_ERROR"
  const invalid = kind === "INVALID_INPUT" || kind === "EDITOR_INVALID_INPUT"
  const message = invalid && result.errorMessage ? result.errorMessage.replace(/^INVALID_INPUT: /, "") : KIND_MESSAGE[kind] ?? `OSIRIS refused the request (${kind}, HTTP ${result.status}).`
  const status = [400, 401, 403, 404, 409, 413, 429, 503].includes(result.status) ? result.status : 502
  return new EditorError(status, kind, message)
}

export async function readEditorJSON(req: Request): Promise<Record<string, unknown>> {
  verifyLocalRequest(req)
  if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) throw new EditorError(415, "JSON_REQUIRED", "Expected JSON request.")
  if (Number(req.headers.get("content-length") ?? 0) > MAX_EDITOR_BODY) throw new EditorError(413, "TOO_LARGE", "Request is too large.")
  const text = await req.text()
  if (text.length > MAX_EDITOR_BODY) throw new EditorError(413, "TOO_LARGE", "Request is too large.")
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new EditorError(400, "BAD_JSON", "Invalid JSON body.") }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new EditorError(400, "BAD_JSON", "Expected a JSON object.")
  return parsed as Record<string, unknown>
}

interface Session { access_token: string; refresh_token: string; expires_in: number; user: { id: string; email: string | null } }

function sessionOf(data: Record<string, unknown> | null): Session {
  const s = data?.session as Partial<Session> | undefined
  if (!s || typeof s.access_token !== "string" || typeof s.refresh_token !== "string" || !s.user || typeof s.user.id !== "string") {
    throw new EditorError(502, "BAD_SESSION", "OSIRIS did not return a session.")
  }
  return s as Session
}

export async function storeSession(session: Session) {
  const jar = await cookies()
  // Secure is omitted: these routes answer on loopback http only (verifyLocalRequest), where Secure cookies are not sent.
  const base = { httpOnly: true, sameSite: "strict" as const, path: COOKIE_PATH }
  jar.set(ACCESS, session.access_token, { ...base, maxAge: Math.max(60, Math.min(session.expires_in || 3600, 86_400)) })
  jar.set(REFRESH, session.refresh_token, { ...base, maxAge: 30 * 86_400 })
}

export async function clearSession() {
  const jar = await cookies()
  jar.set(ACCESS, "", { httpOnly: true, sameSite: "strict", path: COOKIE_PATH, maxAge: 0 })
  jar.set(REFRESH, "", { httpOnly: true, sameSite: "strict", path: COOKIE_PATH, maxAge: 0 })
}

async function refreshed(): Promise<string | null> {
  const refresh = (await cookies()).get(REFRESH)?.value
  if (!refresh) return null
  const result = await requestWorkbenchDetailed("authRefresh", { refresh_token: refresh })
  if (!result.ok) { await clearSession(); return null }
  const session = sessionOf(result.data)
  await storeSession(session)
  return session.access_token
}

/** Call OSIRIS without a user session (compile, scratch simulation, service description, sign-in steps). */
export async function osiris(operation: WorkbenchOperation, body?: Record<string, unknown>, timeoutMs?: number) {
  const result = await requestWorkbenchDetailed(operation, body, timeoutMs)
  if (!result.ok) throw failure(result)
  return result.data as Record<string, unknown>
}

/** Call OSIRIS as the signed-in user. Without a session this throws 401 before OSIRIS is contacted. */
export async function osirisAsUser(operation: WorkbenchOperation, body: Record<string, unknown>, timeoutMs?: number) {
  let token = (await cookies()).get(ACCESS)?.value ?? (await refreshed())
  if (!token) throw new EditorError(401, "EDITOR_UNAUTHORIZED", KIND_MESSAGE.EDITOR_UNAUTHORIZED)
  let result = await requestWorkbenchDetailed(operation, { ...body, user_token: token }, timeoutMs)
  if (!result.ok && result.errorKind === "EDITOR_UNAUTHORIZED") {
    token = await refreshed()
    if (!token) throw new EditorError(401, "EDITOR_UNAUTHORIZED", KIND_MESSAGE.EDITOR_UNAUTHORIZED)
    result = await requestWorkbenchDetailed(operation, { ...body, user_token: token }, timeoutMs)
  }
  if (!result.ok) {
    if (result.errorKind === "EDITOR_UNAUTHORIZED") await clearSession()
    throw failure(result)
  }
  return result.data as Record<string, unknown>
}

/** The signed-in user, or null. Never throws for "not signed in". */
export async function currentUser(): Promise<{ id: string; email: string | null; target: string | null } | null> {
  const jar = await cookies()
  if (!jar.get(ACCESS)?.value && !jar.get(REFRESH)?.value) return null
  try {
    const data = await osirisAsUser("authUser", {})
    const user = data.user as { id?: unknown; email?: unknown } | undefined
    if (!user || typeof user.id !== "string") return null
    return { id: user.id, email: typeof user.email === "string" ? user.email : null, target: typeof data.target === "string" ? data.target : null }
  } catch (error) {
    if (error instanceof EditorError && (error.status === 401 || error.status === 503)) return null
    throw error
  }
}

export function editorError(error: unknown) {
  const e = error instanceof EditorError ? error
    : error instanceof WorkbenchError ? new EditorError(error.status, error.status === 503 ? "OSIRIS_UNAVAILABLE" : "OSIRIS_ERROR", error.message)
    : new EditorError(500, "INTERNAL", "The editor request failed.")
  return Response.json({ ok: false, kind: e.kind, error: e.message }, { status: e.status, headers: { "Cache-Control": "no-store" } })
}

export { sessionOf }
