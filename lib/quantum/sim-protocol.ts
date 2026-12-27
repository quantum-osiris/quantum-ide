/**
 * Jobs the browser simulation worker can run, and the single function that runs them. The same function
 * runs inside the Web Worker (lib/quantum/sim.worker.ts) and, as a fallback, on the UI thread
 * (lib/quantum/sim-client.ts), so both executors produce identical results for identical inputs.
 *
 * Executor names are exact: the worker runs the existing TypeScript engine.
 * Erasable TypeScript, relative `.ts` imports only, so `node --test` can load it.
 */
import { simulateSource, type NoiseConfig, type SimulationMode, type SimulationResult } from "./engine.ts"
import { repetitionSweep } from "./qec-sweep.ts"
import { compareRecovery } from "./qec-rewrite.ts"
import { searchPassOrderings, type PassSearchResult } from "./optimizer.ts"
import { runAdaptiveQecFaultComparison, type AdaptiveQecFaultTarget } from "./adaptive-qec.ts"
import {
  computeDecisionMatrix,
  type CalibrationOverrides,
  type DecisionMatrixError,
  type DecisionMatrixResult,
} from "./decision-matrix.ts"
import { verifyCodeProposal, type CodeProposalVerification } from "../osiris/code-proposal-verify.ts"

export const EXECUTOR_WORKER = "Web Worker (TypeScript)"
export const EXECUTOR_UI_THREAD = "UI thread (TypeScript fallback)"
export type SimExecutor = typeof EXECUTOR_WORKER | typeof EXECUTOR_UI_THREAD

export type SimJob =
  | { kind: "repetition-sweep"; seed: number; distance: 3 | 5 | 7 }
  | { kind: "rewrite-recovery"; source: string }
  | { kind: "simulate"; mode?: SimulationMode; source: string; shots: number; seed: number; noise: NoiseConfig }
  | { kind: "qec-comparison"; fault: AdaptiveQecFaultTarget; shots: number; seed: number }
  | { kind: "matrix"; source: string; shots: number; seed: number; overrides?: CalibrationOverrides }
  /** Seeded pass-ordering search and its equivalence proof (default search options). */
  | { kind: "pass-search"; source: string }
  /** Deterministic gate for a Copilot code proposal (`source`) against the active buffer (`baseSource`). */
  | { kind: "verify_proposal"; source: string; baseSource: string }

export type SimJobResult<J extends SimJob> = J extends { kind: "simulate" }
  ? SimulationResult
  : J extends { kind: "repetition-sweep" } ? ReturnType<typeof repetitionSweep>
  : J extends { kind: "pass-search" } ? PassSearchResult
  : J extends { kind: "rewrite-recovery" } ? ReturnType<typeof compareRecovery>
  : J extends { kind: "qec-comparison" }
    ? ReturnType<typeof runAdaptiveQecFaultComparison>
    : J extends { kind: "verify_proposal" }
      ? CodeProposalVerification
      : DecisionMatrixResult | DecisionMatrixError

export interface SimRequest {
  id: number
  job: SimJob
}

export type SimResponse =
  | { id: number; ok: true; result: unknown; computeMs: number }
  | { id: number; ok: false; error: string }

export function runSimJob(
  job: SimJob,
): SimJobResult<SimJob> {
  if (job.kind === "simulate") return simulateSource(job.source, { mode: job.mode, shots: job.shots, seed: job.seed, noise: job.noise })
  if (job.kind === "repetition-sweep") return repetitionSweep(job.seed, job.distance)
  if (job.kind === "pass-search") return searchPassOrderings(job.source)
  if (job.kind === "rewrite-recovery") return compareRecovery(job.source)
  if (job.kind === "qec-comparison") return runAdaptiveQecFaultComparison(job.fault, job.shots, job.seed)
  if (job.kind === "verify_proposal") return verifyCodeProposal(job.baseSource, job.source)
  return computeDecisionMatrix({ source: job.source, shots: job.shots, seed: job.seed, overrides: job.overrides })
}
