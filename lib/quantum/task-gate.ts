/**
 * Rules for the Projects & Tasks board.
 *
 * - People move a card through BACKLOG → IN_PROGRESS → IN_REVIEW by hand. Nobody moves it to
 *   VERIFIED by hand: a card is verified only by a simulation receipt that (a) recomputes to its
 *   own receipt_sha256 and (b) was produced from the task's linked circuit, byte for byte.
 *   That is SIMULATED evidence, and the card says so.
 * - Converted opportunities go to the project the opportunity names, not to whichever project
 *   happens to be first.
 * - The QPU evidence figure is computed from the ledger, counting only HARDWARE_REPORTED (archived hardware) records.
 *
 * Erasable TypeScript and type-only imports, so `node --test` can import it; the engine's
 * templates and SHA-256 are passed in.
 */
import type { QuantumTemplate, SimulationResult } from "./engine.ts"
import type { EvidenceRecord, ResearchOpportunity, WorkspaceTask } from "./workspace-data.ts"

export type TaskStatus = WorkspaceTask["status"]

/** The next status a person may set by hand, or null when only evidence can move the card. */
export function nextManualStatus(status: TaskStatus): TaskStatus | null {
  if (status === "BACKLOG") return "IN_PROGRESS"
  if (status === "IN_PROGRESS") return "IN_REVIEW"
  return null
}

type Receipt = NonNullable<SimulationResult["receipt"]>
export interface GateDeps { templates: Pick<QuantumTemplate, "id" | "title" | "source">[]; sha256Hex: (s: string) => string }

/** Same canonical field set the Receipt Check view recomputes. */
export function receiptRecomputes(r: Receipt, sha256Hex: (s: string) => string): boolean {
  const recomputed = sha256Hex(
    JSON.stringify({
      engine: r.engine,
      evidence_class: r.evidence_class,
      hardware: r.hardware,
      output_sha256: r.output_sha256,
      qasm_sha256: r.qasm_sha256,
      seed: r.seed,
      shots: r.shots,
      source_sha256: r.source_sha256,
      timestamp: r.timestamp,
    }),
  )
  return recomputed === r.receipt_sha256
}

export type VerifyDecision = { ok: true; receiptId: string } | { ok: false; reason: string }

export function canVerifyTask(task: WorkspaceTask, receipt: Receipt | null | undefined, deps: GateDeps): VerifyDecision {
  const { templates, sha256Hex } = deps
  if (task.status !== "IN_REVIEW") return { ok: false, reason: "Only a task in review can be verified." }
  const template = templates.find((t) => t.id === task.linkedTemplateId)
  if (!template) return { ok: false, reason: "This task has no linked circuit, so no receipt can verify it." }
  if (!receipt) return { ok: false, reason: `Run ${template.title} first; its receipt verifies this task.` }
  if (receipt.source_sha256 !== sha256Hex(template.source)) {
    return { ok: false, reason: `The latest receipt is for a different circuit. Run ${template.title} unchanged.` }
  }
  if (!receiptRecomputes(receipt, sha256Hex)) return { ok: false, reason: "The receipt does not recompute; it was altered." }
  return { ok: true, receiptId: receipt.receipt_id }
}

export function projectForOpportunity(opp: ResearchOpportunity, projectIds: string[]): string | null {
  return opp.projectId && projectIds.includes(opp.projectId) ? opp.projectId : null
}

export function qpuEvidenceSummary(ledger: EvidenceRecord[]): { shots: number; dois: number } {
  const hw = ledger.filter((r) => r.evidenceClass === "HARDWARE_REPORTED" && r.verdict === "SUPPORTED")
  return { shots: hw.reduce((n, r) => n + r.shots, 0), dois: new Set(hw.map((r) => r.doi).filter(Boolean)).size }
}

/** Saved boards from before the gate: a VERIFIED card without a receipt goes back to review. */
export function demoteUnbackedVerified(tasks: unknown): WorkspaceTask[] {
  if (!Array.isArray(tasks)) return []
  return (tasks as WorkspaceTask[]).map((t) =>
    t && t.status === "VERIFIED" && !t.verifiedReceiptId ? { ...t, status: "IN_REVIEW" as const } : t,
  )
}
