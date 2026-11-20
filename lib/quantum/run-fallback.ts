/**
 * Decide whether a /api/quantum/run reply is this local engine.
 * Fall back to simulateSource only when there is no HTTP response (network failure)
 * and that local result is still evidence_class SIMULATED with hardware false.
 * A 4xx, 403, or refusal body is never replaced with a local run.
 */
import type { SimulationResult } from "./engine"

export const LOCAL_ENGINE = "dna-lang-ts-statevector/1.0"

export interface RunRefusal {
  error_code: string
  message: string
}

export type ResolvedRun =
  | { kind: "simulation"; result: SimulationResult }
  | { kind: "refusal"; refusal: RunRefusal }

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v)
}

export function isRefusalBody(body: unknown): boolean {
  if (!isRecord(body)) return false
  if (typeof body.error_code === "string" && body.error_code.length > 0) return true
  return body.status === "REFUSED"
}

export function isLabeledLocalSimulation(body: unknown): body is SimulationResult {
  if (!isRecord(body) || !("compile" in body)) return false
  const receipt = body.receipt
  if (!isRecord(receipt)) return false
  return receipt.evidence_class === "SIMULATED" && receipt.hardware === false && receipt.engine === LOCAL_ENGINE
}

function isLocalCompileRejection(body: unknown): body is SimulationResult {
  if (!isRecord(body)) return false
  if (body.ok !== false || body.status !== "REJECTED" || body.receipt !== null) return false
  if (typeof body.error_code === "string") return false
  const compile = body.compile
  return isRecord(compile) && compile.ok === false && Array.isArray(compile.diagnostics)
}

function isLocalEngineAnswer(body: unknown): body is SimulationResult {
  return isLabeledLocalSimulation(body) || isLocalCompileRejection(body)
}

export function refusalFrom(status: number, body: unknown): RunRefusal {
  const rec = isRecord(body) ? body : null
  const error_code =
    rec && typeof rec.error_code === "string" && rec.error_code
      ? rec.error_code
      : status === 403
        ? "UNAUTHORIZED"
        : "BACKEND_REQUIRED"
  const message =
    rec && typeof rec.message === "string" && rec.message
      ? rec.message
      : rec && typeof rec.error === "string" && rec.error
        ? rec.error
        : `Quantum run was refused (HTTP ${status}).`
  return { error_code, message }
}

function acceptLocal(result: SimulationResult): ResolvedRun {
  if (isLabeledLocalSimulation(result) || isLocalCompileRejection(result)) {
    return { kind: "simulation", result }
  }
  return {
    kind: "refusal",
    refusal: {
      error_code: "BACKEND_REQUIRED",
      message: "Local simulation was not labeled SIMULATED with hardware false.",
    },
  }
}

export function resolveQuantumRun(
  status: number | null,
  body: unknown,
  local: () => SimulationResult,
): ResolvedRun {
  if (status === null) return acceptLocal(local())
  if (isRefusalBody(body) || status === 403) {
    return { kind: "refusal", refusal: refusalFrom(status, body) }
  }
  if (isLocalEngineAnswer(body) && status >= 200 && status < 500) {
    return { kind: "simulation", result: body }
  }
  return { kind: "refusal", refusal: refusalFrom(status, body) }
}
