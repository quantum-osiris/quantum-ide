/**
 * Chat JSON is telemetry only when the HTTP status is OK and the body is a plan.
 * A BACKEND_REQUIRED (or any other) refusal is never stored as telemetry.
 */

export interface ChatTelemetry {
  phi: number
  conscious: boolean
  tokens: number
  lambda_phi: number
  theta_lock: number
  generation: number
}

export interface ChatPlan {
  summary: string
  actions: Array<{ tool: string; [key: string]: string | number }>
  phi: number
  conscious: boolean
  theta_lock: number
  confidence: number
}

export interface ChatResponseBody {
  success: true
  plan: ChatPlan
  telemetry: ChatTelemetry
  timestamp: string
}

export interface ChatRefusalView {
  error_code: string
  message: string
}

function record(body: unknown): Record<string, unknown> | null {
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null
}

function refused(rec: Record<string, unknown>): boolean {
  return typeof rec.error_code === "string" || rec.status === "REFUSED"
}

function isTelemetry(v: unknown): v is ChatTelemetry {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false
  const t = v as Record<string, unknown>
  return (
    typeof t.phi === "number" &&
    typeof t.conscious === "boolean" &&
    typeof t.tokens === "number" &&
    typeof t.generation === "number"
  )
}

function isPlan(v: unknown): v is ChatPlan {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false
  const p = v as Record<string, unknown>
  return (
    typeof p.summary === "string" &&
    Array.isArray(p.actions) &&
    typeof p.phi === "number" &&
    typeof p.conscious === "boolean" &&
    typeof p.theta_lock === "number" &&
    typeof p.confidence === "number"
  )
}

export function chatRefusalView(status: number, body: unknown): ChatRefusalView {
  const rec = record(body)
  const error_code = rec && typeof rec.error_code === "string" && rec.error_code ? rec.error_code : "BACKEND_REQUIRED"
  const message =
    rec && typeof rec.message === "string" && rec.message
      ? rec.message
      : status === 403
        ? "Chat request was refused."
        : "Chat backend did not return a plan."
  return { error_code, message }
}

/** Null unless this is an OK plan. Refusals, including BACKEND_REQUIRED, are not a ChatResponse. */
export function acceptChatResponse(status: number, body: unknown): ChatResponseBody | null {
  if (status < 200 || status >= 300) return null
  const rec = record(body)
  if (!rec || refused(rec) || rec.success !== true) return null
  if (!isPlan(rec.plan) || !isTelemetry(rec.telemetry) || typeof rec.timestamp !== "string") return null
  return rec as unknown as ChatResponseBody
}

/**
 * Telemetry to store from a chat reply or a telemetry poll.
 * A non-OK status or a refusal body returns null so it is not stored.
 */
export function chatTelemetryFromBody(status: number, body: unknown): ChatTelemetry | null {
  const chat = acceptChatResponse(status, body)
  if (chat) return chat.telemetry
  if (status < 200 || status >= 300) return null
  const rec = record(body)
  if (!rec || refused(rec) || rec.success !== true) return null
  return isTelemetry(rec.telemetry) ? rec.telemetry : null
}
