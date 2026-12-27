import type { ExperimentOptions } from "./native-experiments.ts"
import { limitedJson } from "./limited-json.ts"
import { validNativeRequest, validateNativeResult, type NativeMode } from "./native-contract.ts"
export type { NativeResult } from "./native-contract.ts"

// Only explicit slash commands may open a review. Never interpret model output,
// a chat attachment, a shell command, or the contents of a circuit as a request.
export function nativeIntent(task: string): NativeMode | null {
  const command = /^\/assist\s+(?:please\s+)?(?:(?:rust|native)\s+)?(compile|simulate|verify|qir|stim|adaptive|refine|high[ -]?shot|sweep|threshold|noisy|noise|distances?|multi[ -]?distance)\b(.*)$/i.exec(task.trim())
  if (!command) return null
  const action = command[1].toLowerCase()
  const detail = command[2]
  const threshold = /\b(?:thresholds?|sweeps?|distances?|qec|refine)\b/i
  if (action === "refine" ||
      ((action === "adaptive" || /^high/i.test(action)) && threshold.test(detail) && !/\bqir\b/i.test(detail)) ||
      (threshold.test(action) && /\b(?:adaptive|refine|high[ -]?shot)\b/i.test(detail))) return "refine"
  if (/^high/i.test(action)) return null
  if (action === "adaptive" || /\badaptive[ -]?qir\b/i.test(command[2]) || (action === "qir" && /\badaptive\b/i.test(command[2]))) return "adaptive"
  if (/distance/i.test(action) || /\b(?:distances?|multi[ -]?distance)\b|\bd\s*=\s*3\s*,/i.test(command[2])) return "distance"
  if (action === "sweep" || action === "threshold" || /\bsweep\b/i.test(command[2])) return "sweep"
  if (/\b(?:noisy|noise)\b/i.test(command[0]) && /\bstim\b/i.test(command[0])) return "noisy"
  if (action === "verify" || /\bverify\b/i.test(command[2])) return "verify"
  if (action === "noisy" || action === "noise" || action === "stim" || action === "simulate" || /\bsimulate\b/i.test(command[2])) return "simulate"
  return "compile"
}

const errors: Record<number, string> = {
  400: "Check the circuit, shots and seed before retrying.",
  401: "Sign in with your Neon workspace account to run the compiler.",
  403: "Your workspace does not permit compiler runs.",
  413: "This circuit or result is too large. Reduce the program or shot count.",
  429: "No compiler capacity or workspace quota available. Try again later.",
}

export async function runNativeCircuit(source: string, mode: NativeMode, shots: number, seed: number, signal: AbortSignal, options: ExperimentOptions = {}) {
  const input = { ...options, source, mode, shots, seed }
  if (!validNativeRequest(input)) throw Error(mode === "refine" ? "Check the adaptive sweep preset, shots and seed." : "Use a circuit up to 64 KiB without credentials, 1–4,096 shots and a 32-bit unsigned seed.")
  signal.throwIfAborted()
  const response = await fetch("/api/horus/compiler", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
    credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store", signal,
  })
  if (!response.ok) {
    if (response.status === 422) {
      const error = await limitedJson(response, 2048) as {error?: unknown}
      if (typeof error?.error === "string") throw Error(error.error.slice(0, 300))
    }
    throw Error(errors[response.status] ?? "The native compiler is unavailable. No fallback was run.")
  }
  const result = await validateNativeResult(input, await limitedJson(response, 4 * 1024 * 1024))
  signal.throwIfAborted()
  return result
}
