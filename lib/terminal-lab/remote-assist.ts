import { limitedJson } from "../horus/limited-json.ts"
import { AssistError, freeAssistModels, parseAssistAnswer, type Answer } from "./browser-assist.ts"
import type { LabFile } from "./copilot.ts"
import { privateText } from "./research.ts"

export type RemoteRequest = { request: string; file: LabFile | null; terminalTail: string }
type RemoteReply = { answer: Answer; route: { model: string; intent: string; costUsd: 0 } }
const models: readonly string[] = freeAssistModels
const unavailable = "OSIRIS Auto-Router is unavailable. No paid fallback was used."
const invalid = "Remove private data and check the request size."
const errors: Record<number, string> = {
  400: invalid,
  401: "Sign in with your Neon workspace account to use OSIRIS Auto-Router.",
  403: "Your workspace access does not allow OSIRIS Auto-Router.",
  413: "Shorten the prompt or omit an excerpt and try again.",
  429: "Workspace quota or free provider rate limit reached. Try again later.",
}

function safe(text: string, max: number) {
  return typeof text === "string" && text.length <= max && !privateText.test(text)
    && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(text.replace(/[\n\t]/g, ""))
}
function safeFile(file: LabFile) {
  return safe(file.path, 96) && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(file.path) && safe(file.content, 6000)
}

// Freeze the excerpts when review opens. Live PTY traffic must never change an approved payload.
export function reviewSnapshot(request: string, source: LabFile, transcript: string): RemoteRequest {
  const file = { path: source.path, content: source.content.replace(/\r\n?/g, "\n").slice(0, 6000).replace(/\p{Cs}$/u, "") }
  const terminalTail = transcript.replace(/\r\n?/g, "\n").slice(-1800).replace(/^\p{Cs}/u, "")
  return {
    request: request.replace(/\r\n?/g, "\n").trim(),
    file: safeFile(file) && !privateText.test(source.content) ? file : null,
    terminalTail: safe(terminalTail, 1800) && !privateText.test(transcript) ? terminalTail : "",
  }
}

export function validPrompt(request: string) {
  return safe(request, 3000) && !!request.trim()
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

/** Only called by explicit confirmation. Never proxy arbitrary fields, model IDs or provider errors. */
export async function remoteAssist({ request, file, terminalTail }: RemoteRequest, signal: AbortSignal): Promise<RemoteReply> {
  signal.throwIfAborted()
  if (!validPrompt(request) || !safe(terminalTail, 1800) || (file !== null && !safeFile(file))) throw new AssistError(invalid)
  const body = JSON.stringify({ request, file: file && { path: file.path, content: file.content }, terminalTail })
  const response = await fetch("/api/horus/terminal/assist", {
    method: "POST", headers: { "Content-Type": "application/json" }, body, signal,
    credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store",
  })
  if (!response.ok) throw new AssistError(errors[response.status] ?? unavailable)
  const data = await limitedJson(response, 128 * 1024)
  signal.throwIfAborted()
  const route = object(data) ? data.route : null
  if (!object(data) || !object(data.answer) || !object(route) || route.costUsd !== 0 ||
      typeof route.model !== "string" || !models.includes(route.model) ||
      typeof route.intent !== "string" || !/^[A-Za-z0-9][A-Za-z0-9 _-]{0,63}$/.test(route.intent)) {
    throw new AssistError("OSIRIS returned an invalid answer or unverified free route. No action was submitted.")
  }
  return {
    answer: parseAssistAnswer(JSON.stringify(data.answer)),
    route: { model: route.model, intent: route.intent, costUsd: 0 },
  }
}
