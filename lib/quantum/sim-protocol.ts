/**
 * Jobs the browser simulation worker can run, and the single function that runs them. The same function
 * runs inside the Web Worker (lib/quantum/sim.worker.ts) and, as a fallback, on the UI thread
 * (lib/quantum/sim-client.ts), so both executors produce identical results for identical inputs.
 *
 * Executor names are exact: the worker runs the existing TypeScript engine.
 * Erasable TypeScript, relative `.ts` imports only, so `node --test` can load it.
 */
import { simulateSource, type NoiseConfig, type SimulationResult } from "./engine.ts"
import {
  computeDecisionMatrix,
  type CalibrationOverrides,
  type DecisionMatrixError,
  type DecisionMatrixResult,
} from "./decision-matrix.ts"

export const EXECUTOR_WORKER = "Web Worker (TypeScript)"
export const EXECUTOR_UI_THREAD = "UI thread (TypeScript fallback)"
export type SimExecutor = typeof EXECUTOR_WORKER | typeof EXECUTOR_UI_THREAD

export type SimJob =
  | { kind: "simulate"; source: string; shots: number; seed: number; noise: NoiseConfig }
  | { kind: "matrix"; source: string; shots: number; seed: number; overrides?: CalibrationOverrides }

export type SimJobResult<J extends SimJob> = J extends { kind: "simulate" }
  ? SimulationResult
  : DecisionMatrixResult | DecisionMatrixError

export interface SimRequest {
  id: number
  job: SimJob
}

export type SimResponse =
  | { id: number; ok: true; result: unknown; computeMs: number }
  | { id: number; ok: false; error: string }

export function runSimJob(job: SimJob): SimulationResult | DecisionMatrixResult | DecisionMatrixError {
  if (job.kind === "simulate") return simulateSource(job.source, { shots: job.shots, seed: job.seed, noise: job.noise })
  return computeDecisionMatrix({ source: job.source, shots: job.shots, seed: job.seed, overrides: job.overrides })
}
