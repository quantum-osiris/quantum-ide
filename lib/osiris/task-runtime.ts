/**
 * OSIRIS public workspace task preview runtime — pure, deterministic, fail-closed.
 *
 * Phase C design invariants (Q-2, Q-3, G-8, G-9, REQ-Q-1, REQ-API-6):
 * - The IDE's TypeScript simulator is PREVIEW-only. Every simulation or QEC result
 *   emitted here carries `evidenceClass: "PREVIEW"` with `authoritative: false` and
 *   `hardware: false`, and caps status at `"PREVIEW_COMPLETE"` — NEVER `"VERIFIED"`.
 * - `"VERIFIED"` is reserved strictly for loopback/backend OSIRIS task-graph runs
 *   validated in a separate OS verifier process (`osiris_cli.task_verifier`).
 * - `verifyExecutionArtifact()` checks local digest integrity and acceptance criteria
 *   independently (`integrityOk`, `acceptanceOk`), but ALWAYS returns `verified: false`
 *   with `previewOnly: true` for IDE preview artifacts.
 * - APPLY_SOURCE_PATCH tasks stay `AWAITING_APPROVAL` for a human; this module mutates
 *   no files and no git state.
 * - OPPORTUNITY_RECORD tasks return `BLOCKED` with `evidenceClass: "STATIC_RECORD"`.
 * - SYS-024 claims firewall rejects quarantined tokens in any task text.
 *
 * Uses only erasable TypeScript and relative imports so `node --test` can import it directly.
 */
import {
  compileSource,
  simulateSource,
  runQecSyndromeCheck,
  MAX_SHOTS_EXACT,
  MAX_SHOTS_TRAJECTORY,
  type QecCodeId,
  type ExecutionReceipt,
} from "../quantum/engine.ts"
import { canonicalJson, sha256Hex } from "./pqa-verify.ts"

export type TaskStatus = "BACKLOG" | "AWAITING_APPROVAL" | "PREVIEW_COMPLETE" | "BLOCKED" | "FAILED"
export type ProjectId = "proj-qldpc" | "proj-compiler" | "proj-qkernel"
export type RoleId = "architect" | "engineer" | "verifier" | "coordinator"

export type TaskSpec =
  | { kind: "SIMULATE_CIRCUIT"; source: string; shots: number; seed: number; noisePreset: "ideal" | "qccd" | "heron" }
  | { kind: "QEC_SYNDROME_AUDIT"; codeId: QecCodeId; injectXErrors: number[]; injectZErrors: number[] }
  | { kind: "APPLY_SOURCE_PATCH"; targetCellId: string; proposedSource: string; rationale: string; shots: number }
  | { kind: "OPPORTUNITY_RECORD"; opportunityId: string; organization: string; sourceUrl: string }

export interface TaskExecutionArtifact {
  executedAt: string
  evidenceClass: "PREVIEW" | "STATIC_RECORD"
  previewSubClass?: "SIMULATED" | "SYNDROME_SIMULATED"
  authoritative: false
  hardware: false
  summary: string
  metrics: Record<string, unknown>
  receiptId: string
  receiptSha256: string
}

export interface OsirisTask {
  id: string
  projectId: ProjectId
  title: string
  priority: "P0" | "P1" | "P2"
  status: TaskStatus
  createdBy: "human" | "workspace"
  assignedRole: RoleId
  createdAt: string
  spec: TaskSpec
  execution?: TaskExecutionArtifact
  blockReason?: string
}

export interface PreviewVerificationResult {
  verified: false
  integrityOk: boolean
  acceptanceOk: boolean
  previewOnly: true
  reason: string
}

export const MAX_TASK_SOURCE_CHARS = 70_000
export const FIREWALL_TERMS = ["51.843", "0.7734", "consciousness", "reactionless"]

export class FirewallError extends Error {}
export class InputError extends Error {}

const NOISE_PRESETS: Record<string, { depolarizing1Q: number; depolarizing2Q: number; readoutError: number }> = {
  ideal: { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 },
  qccd: { depolarizing1Q: 0.00011, depolarizing2Q: 0.00079, readoutError: 0.00048 },
  heron: { depolarizing1Q: 0.00035, depolarizing2Q: 0.0032, readoutError: 0.0125 },
}

export function assertFirewallClean(text: string): void {
  const lower = text.toLowerCase()
  for (const term of FIREWALL_TERMS) {
    if (lower.includes(term)) throw new FirewallError(`SYS-024 claims firewall blocked quarantined token: ${term}`)
  }
}

function str(v: unknown, max: number): string {
  if (typeof v !== "string" || v.trim().length === 0) throw new InputError("a required text field is missing")
  const t = v.trim()
  if (t.length > max) throw new InputError(`text field exceeds ${max} characters`)
  return t
}

function intIn(v: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback
  return Math.max(lo, Math.min(hi, Math.floor(v)))
}

/** Deterministic semantic routing (fixes the fixed-dropdown misrouting). */
export function routeProject(sourceId: string, text: string): ProjectId {
  const hay = `${sourceId} ${text}`.toLowerCase()
  if (hay.includes("pesose") || hay.includes("pose") || hay.includes("nsf") || hay.includes("openqasm") || hay.includes("22862567") || hay.includes("compiler") || hay.includes("dnalang")) {
    return "proj-compiler"
  }
  if (hay.includes("kernel") || hay.includes("qsvm") || hay.includes("snp") || hay.includes("svm")) {
    return "proj-qkernel"
  }
  return "proj-qldpc"
}

let counter = 0
export function createTask(body: Record<string, unknown>): OsirisTask {
  const now = new Date().toISOString()
  counter += 1
  const id = `osiris-task-${now.replace(/[^0-9A-Za-z]/g, "").slice(0, 14)}-${counter.toString(36)}`
  const sourceKind = str(body.sourceKind ?? "prompt", 40)
  const title = str(body.title ?? "OSIRIS engineering task", 200)
  assertFirewallClean(title)
  const projectId = (typeof body.projectId === "string" && ["proj-qldpc", "proj-compiler", "proj-qkernel"].includes(body.projectId)
    ? body.projectId
    : routeProject(sourceKind, title)) as ProjectId

  if (sourceKind === "opportunity") {
    const organization = str(body.organization ?? "Sponsor", 200)
    const sourceUrl = str(body.sourceUrl ?? "", 500)
    assertFirewallClean(organization)
    return {
      id, projectId, title: `[${organization}] ${title}`, priority: "P1", status: "BACKLOG",
      createdBy: "workspace", assignedRole: "coordinator", createdAt: now,
      spec: { kind: "OPPORTUNITY_RECORD", opportunityId: str(body.opportunityId ?? "opp-unknown", 60), organization, sourceUrl },
    }
  }

  if (sourceKind === "patch") {
    const proposedSource = str(body.proposedSource ?? "", MAX_TASK_SOURCE_CHARS)
    assertFirewallClean(proposedSource)
    return {
      id, projectId: "proj-compiler", title, priority: "P0", status: "AWAITING_APPROVAL",
      createdBy: "workspace", assignedRole: "architect", createdAt: now,
      spec: {
        kind: "APPLY_SOURCE_PATCH",
        targetCellId: str(body.targetCellId ?? "cell-1", 60),
        proposedSource,
        rationale: str(body.rationale ?? "", 1000),
        shots: intIn(body.shots, 64, MAX_SHOTS_TRAJECTORY, 2048),
      },
    }
  }

  if (sourceKind === "qec" || /steane|tesseract|syndrome/i.test(title)) {
    const isTesseract = /tesseract/i.test(title)
    return {
      id, projectId: "proj-qldpc", title, priority: "P1", status: "BACKLOG",
      createdBy: "workspace", assignedRole: "engineer", createdAt: now,
      spec: {
        kind: "QEC_SYNDROME_AUDIT",
        codeId: (isTesseract ? "tesseract_16_6_4" : "steane_7_1_3") as QecCodeId,
        injectXErrors: [2],
        injectZErrors: isTesseract ? [5] : [4],
      },
    }
  }

  // default: circuit simulation preview task
  const source = str(body.source ?? "", MAX_TASK_SOURCE_CHARS)
  assertFirewallClean(source)
  const preset = body.noisePreset === "ideal" || body.noisePreset === "heron" ? body.noisePreset : "qccd"
  return {
    id, projectId, title, priority: "P1", status: "BACKLOG",
    createdBy: "workspace", assignedRole: "engineer", createdAt: now,
    spec: { kind: "SIMULATE_CIRCUIT", source, shots: intIn(body.shots, 64, MAX_SHOTS_EXACT, 4096), seed: intIn(body.seed, 0, 2 ** 31 - 1, 20261119), noisePreset: preset },
  }
}

/**
 * Deterministic preview artifact integrity & acceptance check (REQ-Q-1, G-8, G-9).
 *
 * Checks local receipt integrity (`integrityOk`) and acceptance (`acceptanceOk`) separately,
 * but ALWAYS returns `verified: false` with `previewOnly: true`: same-process IDE simulator
 * results never attain VERIFIED. VERIFIED requires loopback OSIRIS task-graph execution and
 * separate-process verification (`osiris_cli.task_verifier`).
 */
export function verifyExecutionArtifact(task: OsirisTask): PreviewVerificationResult {
  const ex = task.execution
  if (!ex) return { verified: false, integrityOk: false, acceptanceOk: false, previewOnly: true, reason: "no execution artifact" }
  if (ex.hardware !== false) return { verified: false, integrityOk: false, acceptanceOk: false, previewOnly: true, reason: "hardware flag must be false" }
  if (ex.evidenceClass === "STATIC_RECORD") {
    return { verified: false, integrityOk: false, acceptanceOk: false, previewOnly: true, reason: "static records are never verified evidence" }
  }
  if (ex.evidenceClass !== "PREVIEW") {
    return { verified: false, integrityOk: false, acceptanceOk: false, previewOnly: true, reason: "IDE preview engine must emit evidenceClass PREVIEW" }
  }

  if (task.spec.kind === "SIMULATE_CIRCUIT" || task.spec.kind === "APPLY_SOURCE_PATCH") {
    const m = ex.metrics
    const receipt = m.receipt as ExecutionReceipt | undefined
    if (!receipt) return { verified: false, integrityOk: false, acceptanceOk: false, previewOnly: true, reason: "missing engine receipt in artifact" }
    if (receipt.evidence_class !== "SIMULATED" || receipt.hardware !== false) {
      return { verified: false, integrityOk: false, acceptanceOk: false, previewOnly: true, reason: "engine receipt is not labelled SIMULATED/hardware=false" }
    }
    const payload = JSON.stringify({
      engine: receipt.engine,
      evidence_class: receipt.evidence_class,
      hardware: receipt.hardware,
      output_sha256: receipt.output_sha256,
      qasm_sha256: receipt.qasm_sha256,
      seed: receipt.seed,
      shots: receipt.shots,
      source_sha256: receipt.source_sha256,
      timestamp: receipt.timestamp,
    })
    if (sha256Hex(payload) !== receipt.receipt_sha256) {
      return { verified: false, integrityOk: false, acceptanceOk: false, previewOnly: true, reason: "receipt_sha256 does not recompute" }
    }
    if (receipt.receipt_id !== `sim-${receipt.receipt_sha256.slice(0, 12)}`) {
      return { verified: false, integrityOk: false, acceptanceOk: false, previewOnly: true, reason: "receipt_id not bound to digest" }
    }
    if (typeof m.sourceSha256 !== "string" || m.sourceSha256 !== receipt.source_sha256) {
      return { verified: false, integrityOk: false, acceptanceOk: false, previewOnly: true, reason: "artifact source digest does not match receipt" }
    }
    const acceptanceOk = m.compileOk === true
    return {
      verified: false,
      integrityOk: true,
      acceptanceOk,
      previewOnly: true,
      reason: acceptanceOk
        ? "Preview artifact digest intact (PREVIEW only; VERIFIED requires separate-process OSIRIS verifier)."
        : "compile gate did not pass",
    }
  }

  if (task.spec.kind === "QEC_SYNDROME_AUDIT") {
    const canonical = canonicalJson(ex.metrics)
    if (canonical === null) {
      return { verified: false, integrityOk: false, acceptanceOk: false, previewOnly: true, reason: "metrics not canonically serializable" }
    }
    if (sha256Hex(canonical) !== ex.receiptSha256) {
      return { verified: false, integrityOk: false, acceptanceOk: false, previewOnly: true, reason: "QEC artifact digest does not recompute" }
    }
    if (ex.previewSubClass !== "SYNDROME_SIMULATED") {
      return { verified: false, integrityOk: false, acceptanceOk: false, previewOnly: true, reason: "wrong preview subclass" }
    }
    // G-8: Check qec.status explicitly instead of passing regardless of decode outcome.
    const status = String(ex.metrics.status ?? "")
    const acceptanceOk = status === "CORRECTED" || status === "CLEAN" || status === "DETECTED_AND_CORRECTED"
    return {
      verified: false,
      integrityOk: true,
      acceptanceOk,
      previewOnly: true,
      reason: acceptanceOk
        ? `QEC syndrome preview intact (${status}; PREVIEW only, never VERIFIED).`
        : `QEC syndrome check status was ${status || "UNKNOWN"} (not corrected/clean).`,
    }
  }

  return { verified: false, integrityOk: false, acceptanceOk: false, previewOnly: true, reason: "unverifiable spec kind" }
}

/** Deterministic preview execution. Status is capped at PREVIEW_COMPLETE — NEVER VERIFIED. */
export function executeTask(task: OsirisTask): OsirisTask {
  const executedAt = new Date().toISOString()

  if (task.spec.kind === "APPLY_SOURCE_PATCH") {
    return { ...task, status: "AWAITING_APPROVAL", blockReason: "SYS-021: source patches require explicit human approval in the editor; this endpoint never mutates files." }
  }

  if (task.spec.kind === "OPPORTUNITY_RECORD") {
    return {
      ...task,
      status: "BLOCKED",
      blockReason: "External solicitation fetching is not authorized from this endpoint; the static record in lib/brand/qal-canonical.ts is attached as STATIC_RECORD (unverified).",
      execution: {
        executedAt,
        evidenceClass: "STATIC_RECORD",
        authoritative: false,
        hardware: false,
        summary: `Static opportunity record for ${task.spec.organization}; no live compliance check was executed.`,
        metrics: { opportunityId: task.spec.opportunityId, sourceUrl: task.spec.sourceUrl },
        receiptId: `static-${sha256Hex(canonicalJson(task.spec) ?? "{}").slice(0, 12)}`,
        receiptSha256: sha256Hex(canonicalJson(task.spec) ?? "{}"),
      },
    }
  }

  if (task.spec.kind === "QEC_SYNDROME_AUDIT") {
    const qec = runQecSyndromeCheck(task.spec.codeId, task.spec.injectXErrors, task.spec.injectZErrors)
    const metrics = {
      codeId: qec.codeId,
      status: qec.status,
      syndromeX: qec.syndromeX,
      syndromeZ: qec.syndromeZ,
      evidenceClass: "PREVIEW",
      previewSubClass: "SYNDROME_SIMULATED",
      authoritative: false,
      hardware: false,
      executedAt,
    }
    const digest = sha256Hex(canonicalJson(metrics) ?? "{}")
    const candidate: OsirisTask = {
      ...task,
      status: "FAILED",
      execution: {
        executedAt,
        evidenceClass: "PREVIEW",
        previewSubClass: "SYNDROME_SIMULATED",
        authoritative: false,
        hardware: false,
        summary: `Single-round syndrome preview for [[${qec.n},${qec.k},${qec.d}]] ${qec.codeId}: ${qec.status} (PREVIEW, hardware=false, unverified). Not a multi-round MWPM/BP+OSD decode.`,
        metrics,
        receiptId: `qec-${digest.slice(0, 12)}`,
        receiptSha256: digest,
      },
    }
    const check = verifyExecutionArtifact(candidate)
    return check.integrityOk && check.acceptanceOk
      ? { ...candidate, status: "PREVIEW_COMPLETE" }
      : { ...candidate, status: "FAILED", blockReason: check.reason }
  }

  // SIMULATE_CIRCUIT (IDE preview simulator — capped at PREVIEW_COMPLETE, never VERIFIED)
  const spec = task.spec
  const compile = compileSource(spec.source)
  if (!compile.ok) {
    return { ...task, status: "FAILED", blockReason: `Compile gate rejected the source (${compile.diagnostics[0]?.message ?? "syntax error"}); no simulation was executed.` }
  }
  const shotsCap = MAX_SHOTS_TRAJECTORY
  const shots = Math.min(spec.shots, shotsCap)
  const sim = simulateSource(spec.source, { shots, seed: spec.seed, noise: NOISE_PRESETS[spec.noisePreset] })
  if (!sim.ok || !sim.receipt) {
    return { ...task, status: "FAILED", blockReason: "Simulation rejected at compile validation; no preview receipt emitted." }
  }
  const metrics: Record<string, unknown> = {
    compileOk: true,
    programName: compile.programName,
    numQubits: compile.numQubits,
    sourceSha256: compile.sourceSha256,
    qasmSha256: compile.qasmSha256,
    counts: sim.counts,
    topOutcome: sim.topOutcomes[0] ?? null,
    shannonEntropyBits: sim.shannonEntropyBits,
    noisePreset: spec.noisePreset,
    noisePresetLabel: spec.noisePreset === "ideal" ? "IDEAL" : "ILLUSTRATIVE",
    receipt: sim.receipt,
  }
  const candidate: OsirisTask = {
    ...task,
    status: "FAILED",
    execution: {
      executedAt,
      evidenceClass: "PREVIEW",
      previewSubClass: "SIMULATED",
      authoritative: false,
      hardware: false,
      summary: `Compiled ${compile.programName} (${compile.numQubits}Q) and ran preview simulation (${sim.shots} shots, seed ${sim.seed}, preset ${spec.noisePreset}; PREVIEW, hardware=false, unverified).`,
      metrics,
      receiptId: sim.receipt.receipt_id,
      receiptSha256: sim.receipt.receipt_sha256,
    },
  }
  const check = verifyExecutionArtifact(candidate)
  return check.integrityOk && check.acceptanceOk
    ? { ...candidate, status: "PREVIEW_COMPLETE" }
    : { ...candidate, status: "FAILED", blockReason: check.reason }
}

export function handleTaskRequest(body: unknown): { httpStatus: number; body: Record<string, unknown> } {
  try {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return { httpStatus: 400, body: { ok: false, error: "Request body must be a JSON object." } }
    }
    const req = body as Record<string, unknown>
    const action = typeof req.action === "string" ? req.action : "convert"
    if (action === "info") {
      return {
        httpStatus: 200,
        body: {
          ok: true,
          service: "osiris-workspace-tasks/1.1",
          evidenceClass: "PREVIEW",
          authoritative: false,
          actions: ["info", "convert", "execute", "create_and_execute", "generate_from_circuit"],
          statuses: ["BACKLOG", "AWAITING_APPROVAL", "PREVIEW_COMPLETE", "BLOCKED", "FAILED"],
          limits: { maxSourceChars: MAX_TASK_SOURCE_CHARS, maxShots: MAX_SHOTS_TRAJECTORY },
          persisted: false,
          verificationNote: "Public IDE simulations emit PREVIEW / PREVIEW_COMPLETE and never reach VERIFIED (REQ-Q-1). VERIFIED is reserved for loopback OSIRIS task-graph runs validated in a separate verifier process.",
          persistenceNote: "Tasks are stateless in this endpoint; durable storage requires the configured workspace store (Supabase) or local loopback OSIRIS task-graph service.",
        },
      }
    }
    if (action === "generate_from_circuit") {
      const source = str(req.source ?? "", MAX_TASK_SOURCE_CHARS)
      assertFirewallClean(source)
      const compile = compileSource(source)
      const proposals: OsirisTask[] = []
      if (compile.ok) {
        const longRange = compile.metrics.couplingEdges.filter(([a, b]) => Math.abs(a - b) > 1).length
        if (longRange > 0) {
          proposals.push(createTask({ sourceKind: "circuit", title: `Benchmark ${compile.programName} (${longRange} long-range coupling edges) under QCCD vs ideal`, source, shots: 4096, noisePreset: "qccd" }))
        }
      }
      return { httpStatus: 200, body: { ok: true, compileOk: compile.ok, proposals } }
    }
    if (action === "execute") {
      if (!req.task || typeof req.task !== "object") return { httpStatus: 400, body: { ok: false, error: "action=execute requires a task object." } }
      const task = req.task as OsirisTask
      const executed = executeTask(task)
      return { httpStatus: 200, body: { ok: true, task: executed, verification: verifyExecutionArtifact(executed) } }
    }
    // convert | create_and_execute
    const task = createTask(req)
    if (action === "convert") return { httpStatus: 200, body: { ok: true, task } }
    const executed = executeTask(task)
    return { httpStatus: 200, body: { ok: true, task: executed, verification: verifyExecutionArtifact(executed) } }
  } catch (err) {
    if (err instanceof FirewallError) return { httpStatus: 422, body: { ok: false, error: err.message, firewall: true } }
    if (err instanceof InputError) return { httpStatus: 400, body: { ok: false, error: err.message } }
    return { httpStatus: 500, body: { ok: false, error: "internal error" } }
  }
}
