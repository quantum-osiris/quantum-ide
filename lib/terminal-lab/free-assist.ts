import { StorageError } from "../neon/database.ts"
import { exact, horusBody, horusError, horusJson, record, requireHorusOrigin } from "../neon/horus-access.ts"
import { recordProviderFailure, recordProviderSuccess, routeFreeAssist, type RoutingIntent } from "../osiris/router.ts"
import { cpuModel, parseAssistAnswer, type Answer } from "./browser-assist.ts"
import { privateText } from "./research.ts"
import type { RemoteRequest } from "./remote-assist.ts"

type Services = {
  authorize(req: Request): Promise<{ canChat: boolean; reserve(): Promise<boolean> }>
  enabled: boolean
  generate(input: RemoteRequest, intent: RoutingIntent, signal: AbortSignal): Promise<Answer>
}
const unavailable = () => new StorageError("FREE_ROUTE_UNAVAILABLE")

function safe(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length <= limit && !privateText.test(value)
    && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value.replace(/[\t\n]/g, ""))
}

function validate(body: Record<string, unknown>): RemoteRequest {
  const { request, file, terminalTail } = body
  if (!exact(body, ["request", "file", "terminalTail"]) || !safe(request, 3000) || !request.trim() ||
      !safe(terminalTail, 1800)) throw new StorageError("INVALID_REQUEST", 400)
  if (file === null) return { request, file, terminalTail }
  if (!record(file) || !exact(file, ["path", "content"]) || !safe(file.path, 96) ||
      !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(file.path) || !safe(file.content, 6000)) {
    throw new StorageError("INVALID_REQUEST", 400)
  }
  return { request, terminalTail, file: { path: file.path, content: file.content } }
}

export async function assistRequest(req: Request, services: Services) {
  try {
    requireHorusOrigin(req)
    if (req.method !== "POST" || new URL(req.url).search) throw new StorageError("INVALID_REQUEST", 400)
    const input = validate(await horusBody(req, 48 * 1024))
    const access = await services.authorize(req)
    if (!access.canChat) throw new StorageError("FORBIDDEN", 403)
    if (!services.enabled) throw unavailable()
    const { intent, available, key } = routeFreeAssist(input.request, input.file)
    if (!available) throw unavailable()
    const signal = AbortSignal.any([req.signal, AbortSignal.timeout(120_000)])
    signal.throwIfAborted()
    if (!await access.reserve()) throw new StorageError("QUOTA_EXCEEDED", 429)
    signal.throwIfAborted()
    try {
      const suggestion = await services.generate(input, intent, signal)
      signal.throwIfAborted()
      const answer = parseAssistAnswer(JSON.stringify(suggestion))
      recordProviderSuccess(key)
      return horusJson({ answer, route: { model: cpuModel, intent, costUsd: 0 } })
    } catch (e) {
      if (e instanceof StorageError && [413, 429].includes(e.status)) throw e
      if (!signal.aborted) recordProviderFailure(key, 503)
      throw unavailable()
    }
  } catch (e) {
    return horusError(e instanceof StorageError ? e : unavailable())
  }
}
