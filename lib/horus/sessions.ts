/**
 * Local HORUS engineering sessions for Quantum Agent Lab.
 *
 * HORUS runs on the operator's own machine (`horus serve --repo <path>`, loopback only, bearer
 * token in HORUS_HOME/serve.token). This module is the policy layer for the IDE's server-side
 * proxy: which service URL may be used, which endpoints may be forwarded, and how an unavailable
 * service is reported. The token is read by the route handler on the server and is never put in a
 * response, a browser bundle or a log line.
 *
 * A hosted deployment cannot reach a workstation's localhost, so it reports `HOSTED` instead of
 * pretending. Erasable TypeScript with zero local imports so `node --test` loads it directly.
 */
export const HORUS_SESSIONS_ROUTE = "/api/horus/sessions"
export const HORUS_DEFAULT_SERVICE_URL = "http://127.0.0.1:8775"

export type HorusUnavailableReason =
  | "HOSTED" //        running on a hosted platform: the workstation is unreachable by design
  | "BAD_SERVICE_URL" // configured URL is not a loopback http URL
  | "NO_TOKEN" //      HORUS_HOME/serve.token is missing or unreadable
  | "NOT_RUNNING" //   nothing is listening, or it did not answer in time
  | "REJECTED" //      the service refused the token or the Host header
  | "SESSIONS_OFF" //  `horus serve` was started without --repo

export interface HorusServiceConfig {
  enabled: boolean
  baseUrl: string
  reason?: HorusUnavailableReason
  detail?: string
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"])
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/

type Env = Record<string, string | undefined>

export function isLoopbackUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname) && !url.username && !url.password
  } catch {
    return false
  }
}

/** Decide, from the environment alone, whether this server may talk to a local HORUS service. */
export function resolveServiceConfig(env: Env): HorusServiceConfig {
  const baseUrl = (env.HORUS_LOCAL_URL || HORUS_DEFAULT_SERVICE_URL).replace(/\/+$/, "")
  if (env.VERCEL || env.VERCEL_ENV || env.HORUS_HOSTED === "1") {
    return {
      enabled: false,
      baseUrl,
      reason: "HOSTED",
      detail: "This deployment is hosted and cannot reach HORUS on your workstation. Open the IDE locally (pnpm dev) to use live sessions.",
    }
  }
  if (!isLoopbackUrl(baseUrl)) {
    return { enabled: false, baseUrl, reason: "BAD_SERVICE_URL", detail: "HORUS_LOCAL_URL must be an http loopback address." }
  }
  return { enabled: true, baseUrl }
}

export type ProxyTarget = { method: "GET" | "POST"; path: string; search: string }

/**
 * Map an incoming request onto an allow-listed HORUS endpoint, or return null.
 * Allowed: list/create, get, events, diff (GET), message and cancel (POST). Nothing else is forwarded.
 */
export function resolveProxyTarget(method: string, parts: string[], search = ""): ProxyTarget | null {
  const verb = method.toUpperCase()
  if (verb !== "GET" && verb !== "POST") return null
  if (parts.some((part) => !part || part === "." || part === "..")) return null
  const [sid, leaf, ...rest] = parts
  if (rest.length > 0) return null
  if (parts.length === 0) return { method: verb, path: "/api/sessions", search: "" }
  if (!SESSION_ID.test(sid)) return null
  if (parts.length === 1) return verb === "GET" ? { method: verb, path: `/api/sessions/${sid}`, search: "" } : null
  if (verb === "GET" && leaf === "events") return { method: verb, path: `/api/sessions/${sid}/events`, search: cleanQuery(search) }
  if (verb === "GET" && leaf === "diff") return { method: verb, path: `/api/sessions/${sid}/diff`, search: "" }
  if (verb === "POST" && (leaf === "messages" || leaf === "cancel" || leaf === "resume")) {
    return { method: verb, path: `/api/sessions/${sid}/${leaf}`, search: "" }
  }
  return null
}

/** Keep only the three numeric polling parameters the events endpoint understands. */
export function cleanQuery(search: string): string {
  const incoming = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search)
  const out = new URLSearchParams()
  for (const key of ["after", "live", "wait"]) {
    const value = incoming.get(key)
    if (value !== null && /^\d{1,9}(\.\d{1,3})?$/.test(value)) out.set(key, value)
  }
  const text = out.toString()
  return text ? `?${text}` : ""
}

/**
 * The proxy acts with the operator's token, so it only answers requests addressed to this machine.
 * This refuses LAN/tailnet clients and DNS-rebinding pages even if the server is bound more widely.
 */
export function isLoopbackHost(host: string | null | undefined): boolean {
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i.test(host ?? "")
}

/**
 * A browser on another origin must not be able to drive the local service through the user's
 * dev server. State-changing requests must come from the same origin (or carry no Origin at all,
 * as command-line clients do).
 */
export function isSameOriginWrite(headers: { origin?: string | null; host?: string | null }): boolean {
  if (!headers.origin) return true
  try {
    return new URL(headers.origin).host === (headers.host ?? "")
  } catch {
    return false
  }
}

export function unavailable(reason: HorusUnavailableReason, detail: string) {
  return { available: false as const, reason, detail }
}

/** Translate the service's own refusal codes into the reasons the UI displays. */
export function reasonFromServiceError(status: number, code: string | undefined): HorusUnavailableReason | null {
  if (code === "SESSIONS_OFF") return "SESSIONS_OFF"
  if (status === 401 || code === "UNAUTHORIZED" || code === "BAD_HOST") return "REJECTED"
  return null
}
