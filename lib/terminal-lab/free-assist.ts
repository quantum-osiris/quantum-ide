import { limitedJson } from "../horus/limited-json.ts"
import { StorageError } from "../neon/database.ts"
import { exact, horusBody, horusError, horusJson, record, requireHorusOrigin } from "../neon/horus-access.ts"
import { recordProviderFailure, recordProviderSuccess, routeFreeAssist } from "../osiris/router.ts"
import { assistSystem, freeAssistModels, parseAssistAnswer } from "./browser-assist.ts"
import { privateText } from "./research.ts"
import type { RemoteRequest } from "./remote-assist.ts"

type Services = {
  authorize(req: Request): Promise<{ canChat: boolean; reserve(): Promise<boolean> }>
  enabled: boolean
  token(): Promise<string>
  send: typeof fetch
}
const gateway = "https://ai-gateway.vercel.sh/v1"
const unavailable = () => new StorageError("FREE_ROUTE_UNAVAILABLE")
const zero = (value: unknown) => value === 0 || (typeof value === "string" && /^0(?:\.0+)?$/.test(value))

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

// Reject unknown price fields unless explicitly zero, including reasoning, cache and per-request fees.
function free(prices: unknown, input: string, output: string) {
  return record(prices) && zero(prices[input]) && zero(prices[output]) && Object.values(prices).every(zero)
}

async function metadata(send: typeof fetch, path: string, signal: AbortSignal) {
  const response = await send(gateway + path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]), cache: "no-store", redirect: "error",
    credentials: "omit", headers: { Accept: "application/json" },
  })
  if (!response.ok) throw unavailable()
  const json = await limitedJson(response, 2 * 1024 * 1024)
  if (!record(json)) throw unavailable()
  return json.data
}

export async function freeEndpoint(send: typeof fetch, model: string, provider: string, signal: AbortSignal) {
  if (!freeAssistModels.some(id => id === model) || provider !== model.split("/")[0]) return false
  const [list, details] = await Promise.all([
    metadata(send, "/models", signal), metadata(send, "/models/" + model + "/endpoints", signal),
  ])
  const models = Array.isArray(list) ? list.filter(m => record(m) && m.id === model) : []
  if (models.length !== 1 || models[0].type !== "language" || !free(models[0].pricing, "input", "output") ||
      !record(details) || details.id !== model || !Array.isArray(details.endpoints)) return false
  const endpoints = details.endpoints.filter(e => record(e) && e.provider_name === provider)
  return endpoints.length > 0 && endpoints.every(e => e.status === 0 && free(e.pricing, "prompt", "completion"))
}

// Use the gateway's HTTP surface to pin the sole eligible provider, disable redirects,
// bound the response and avoid implicit SDK retries, tools or any paid model chain.
async function generate(send: typeof fetch, token: string, model: string, provider: string,
  input: RemoteRequest, signal: AbortSignal) {
  const response = await send(gateway + "/chat/completions", {
    method: "POST", signal, cache: "no-store", redirect: "error", credentials: "omit",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({
      model, max_tokens: 2048, stream: false, response_format: { type: "json_object" },
      reasoning_effort: provider === "nvidia" ? "none" : "low",
      providerOptions: { gateway: { only: [provider], tags: ["horus-terminal-assist"] } },
      messages: [
        { role: "system", content: assistSystem + ' Return only JSON. Example: {"advice":"Explain the result in plain text."} For a file use {"files":[{"path":"example.py","content":"..."}]}. Do not include hidden reasoning.' },
        { role: "user", content: JSON.stringify(input) },
      ],
    }),
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw response.status
  }
  const data = await limitedJson(response, 256 * 1024)
  if (!record(data) || !Array.isArray(data.choices) || data.choices.length !== 1) throw unavailable()
  if (record(data.usage) && "cost" in data.usage && !zero(data.usage.cost)) throw unavailable()
  const choice = data.choices[0]
  if (!record(choice) || choice.finish_reason !== "stop" || !record(choice.message) ||
      choice.message.tool_calls || typeof choice.message.content !== "string") throw unavailable()
  return parseAssistAnswer(choice.message.content)
}

export async function assistRequest(req: Request, services: Services) {
  try {
    requireHorusOrigin(req)
    if (req.method !== "POST" || new URL(req.url).search) throw new StorageError("INVALID_REQUEST", 400)
    const input = validate(await horusBody(req, 48 * 1024))
    const access = await services.authorize(req)
    if (!access.canChat) throw new StorageError("FORBIDDEN", 403)
    if (!services.enabled) throw unavailable()
    const { intent, candidates } = routeFreeAssist(input.request, input.file, freeAssistModels)
    const signal = AbortSignal.any([req.signal, AbortSignal.timeout(48_000)])
    const token = await services.token()
    if (!token?.trim()) throw unavailable()
    let reserved = false
    let limited = false
    for (const { model, provider, key } of candidates) {
      signal.throwIfAborted()
      const eligible = await freeEndpoint(services.send, model, provider, signal).catch(() => false)
      if (!eligible) continue
      signal.throwIfAborted()
      if (!reserved) {
        if (!await access.reserve()) throw new StorageError("QUOTA_EXCEEDED", 429)
        reserved = true
      }
      signal.throwIfAborted()
      try {
        const answer = await generate(services.send, token, model, provider, input, signal)
        signal.throwIfAborted()
        recordProviderSuccess(key)
        return horusJson({ answer, route: { model, intent, costUsd: 0 } })
      } catch (error) {
        if (signal.aborted) throw unavailable()
        const status = typeof error === "number" ? error : 502
        recordProviderFailure(key, status)
        if (status === 429) limited = true
        // Never retry credentials, billing failures or ambiguous successful responses.
        if (typeof error !== "number" || (status !== 429 && status < 500)) break
      }
    }
    if (limited) throw new StorageError("RATE_LIMITED", 429)
    throw unavailable()
  } catch (e) {
    return horusError(e instanceof StorageError ? e : unavailable())
  }
}
