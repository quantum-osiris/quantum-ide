/**
 * Authenticated client for the OSIRIS CLI worker's multi-model routes (IDE API >= 1.8.0).
 * Fails closed: an unreachable, unauthenticated or too-old worker yields an explicit error
 * and never fabricated data. The session token is attached server-side and never returned.
 */

type Env = Record<string, string | undefined>

export type WorkerResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; error_code: "WORKER_UNREACHABLE" | "WORKER_UNAUTHENTICATED" | "WORKER_API_TOO_OLD" | "WORKER_ERROR"; message: string }

export const MIN_WORKER_API = [1, 8] as const

function parseVersion(v: unknown): [number, number] | null {
  const m = typeof v === "string" ? /^(\d+)\.(\d+)\./.exec(v) : null
  return m ? [Number(m[1]), Number(m[2])] : null
}

export async function callWorker<T>(
  path: string,
  init: { method: "GET" | "POST"; body?: unknown } = { method: "GET" },
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<WorkerResult<T>> {
  const baseUrl = (env.OSIRIS_API_BASE_URL?.trim() || "http://127.0.0.1:8765").replace(/\/+$/, "")
  const token = env.OSIRIS_API_SESSION_TOKEN?.trim()
  if (!token) {
    return { ok: false, status: 503, error_code: "WORKER_UNAUTHENTICATED", message: "OSIRIS_API_SESSION_TOKEN is not configured." }
  }
  const headers: Record<string, string> = { Accept: "application/json", [env.OSIRIS_SESSION_HEADER?.trim() || "X-OSIRIS-Token"]: token }
  if (init.body !== undefined) headers["Content-Type"] = "application/json"
  try {
    const res = await fetchImpl(`${baseUrl}${path}`, {
      method: init.method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(20000),
    })
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: 502, error_code: "WORKER_UNAUTHENTICATED", message: "Worker rejected the session token." }
    }
    if (!res.ok) {
      const err = json.error as { message?: string } | undefined
      return { ok: false, status: res.status, error_code: "WORKER_ERROR", message: err?.message ?? `Worker returned HTTP ${res.status}.` }
    }
    const ver = parseVersion(json.api_version)
    if (!ver || ver[0] !== MIN_WORKER_API[0] || ver[1] < MIN_WORKER_API[1]) {
      return { ok: false, status: 502, error_code: "WORKER_API_TOO_OLD", message: `Worker API ${String(json.api_version)} lacks the 1.8 model routes.` }
    }
    return { ok: true, data: json as T }
  } catch {
    return { ok: false, status: 503, error_code: "WORKER_UNREACHABLE", message: "OSIRIS CLI worker is not reachable." }
  }
}
