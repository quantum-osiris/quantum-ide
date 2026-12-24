/**
 * Phase G BlueQubit staging & Neon job-history honesty contract for Quantum Agent Lab.
 *
 * Pure erasable TypeScript with zero DOM/Node-only imports so `node --test` and Next.js both load it directly.
 */

import { jcsSha256Hex } from "../osiris/jcs.ts"
import { INTEGRITY_IS_NOT_VALIDITY } from "../quantum/evidence-taxonomy.ts"
import { type BlueQubitDevice, resolveBlueQubitDevice } from "./router.ts"

export const COMPATIBILITY_DISCLOSURE =
  "SDK compatible with BlueQubit and Neon. Neither integration implies official vendor endorsement or partnership."

export const BLUEQUBIT_BUDGET_POLICY = {
  perExperimentMaxFraction: 0.25,
  cumulativeMaxFraction: 0.70,
  reserveMinFraction: 0.30,
} as const

export interface BlueQubitStageInput {
  experimentId: string
  question: string
  device: BlueQubitDevice
  qubits: number
  shots: number
  dryRun?: boolean
  signedInUser: string | null
  approvalToken: string
  estimateCents: number
  remainingCents: number
  initialPoolCents: number
  cumulativeSpentCents: number
  backendId?: string
  hardwareRequested?: boolean
}

export interface StagedBlueQubitDecision {
  ok: boolean
  status: "DRY_RUN_STAGED" | "APPROVED_FOR_SUBMIT" | "BLOCKED"
  tier: "IDEAL SIM" | "CLOUD SIM" | "HARDWARE"
  hardware: boolean
  dryRun: boolean
  errorCode?: string
  reason: string
  manifestSha256: string
  integrityNotice: string
  verifyCommand: string
  compatibilityDisclosure: string
}

export interface NeonJobHistoryRow {
  experimentId: string
  backend: string
  tier: "IDEAL SIM" | "CLOUD SIM" | "HARDWARE" | "REPLICATED"
  status: string
  createdAt: string
}

export interface NeonHistoryState {
  status: "UNAVAILABLE" | "EMPTY" | "READY"
  message: string
  rows: NeonJobHistoryRow[]
}

export function stageBlueQubitJob(input: BlueQubitStageInput): StagedBlueQubitDecision {
  const dryRun = input.dryRun ?? true
  const hardwareRequested = Boolean(input.hardwareRequested || input.device === "quantum")
  const manifestObj = {
    experimentId: input.experimentId,
    question: input.question,
    device: input.device,
    qubits: input.qubits,
    shots: input.shots,
    dryRun,
    estimateCents: input.estimateCents,
  }
  const manifestSha256 = jcsSha256Hex(manifestObj)
  const verifyCommand = `python -m horus.research.contracts verify-receipt archive/${input.experimentId}/receipt.json`

  if (!input.question.trim()) {
    return {
      ok: false,
      status: "BLOCKED",
      tier: "CLOUD SIM",
      hardware: false,
      dryRun,
      errorCode: "MISSING_QUESTION",
      reason: "A concrete research question is required before staging.",
      manifestSha256,
      integrityNotice: INTEGRITY_IS_NOT_VALIDITY,
      verifyCommand,
      compatibilityDisclosure: COMPATIBILITY_DISCLOSURE,
    }
  }

  const route = resolveBlueQubitDevice(
    {
      device: input.device,
      qubits: input.qubits,
      shots: input.shots,
      hardwareRequested,
      backendId: input.backendId,
      authorization: input.approvalToken,
    },
    {
      hardwareAuthorized: !dryRun && Boolean(input.signedInUser) && Boolean(input.approvalToken.trim()),
      hasApiKey: true,
    },
  )

  if (!route.ok) {
    return {
      ok: false,
      status: "BLOCKED",
      tier: hardwareRequested ? "HARDWARE" : "CLOUD SIM",
      hardware: false,
      dryRun,
      errorCode: route.errorCode,
      reason: route.reason,
      manifestSha256,
      integrityNotice: INTEGRITY_IS_NOT_VALIDITY,
      verifyCommand,
      compatibilityDisclosure: COMPATIBILITY_DISCLOSURE,
    }
  }

  const isHw = route.executionClass === "PHYSICAL_QPU"
  const tier: "IDEAL SIM" | "CLOUD SIM" | "HARDWARE" = dryRun ? "IDEAL SIM" : isHw ? "HARDWARE" : "CLOUD SIM"

  if (dryRun) {
    return {
      ok: true,
      status: "DRY_RUN_STAGED",
      tier,
      hardware: false,
      dryRun: true,
      reason: `Validated dry-run staging (${route.device}, ${input.qubits}q, ${input.shots} shots, est. $${(input.estimateCents / 100).toFixed(2)}, actual spend $0.00).`,
      manifestSha256,
      integrityNotice: INTEGRITY_IS_NOT_VALIDITY,
      verifyCommand,
      compatibilityDisclosure: COMPATIBILITY_DISCLOSURE,
    }
  }

  if (!input.signedInUser || !input.signedInUser.trim()) {
    return {
      ok: false,
      status: "BLOCKED",
      tier,
      hardware: isHw,
      dryRun: false,
      errorCode: "AUTH_REQUIRED",
      reason: "Live submission requires an authenticated operator session.",
      manifestSha256,
      integrityNotice: INTEGRITY_IS_NOT_VALIDITY,
      verifyCommand,
      compatibilityDisclosure: COMPATIBILITY_DISCLOSURE,
    }
  }

  if (!input.approvalToken.trim()) {
    return {
      ok: false,
      status: "BLOCKED",
      tier,
      hardware: isHw,
      dryRun: false,
      errorCode: "APPROVAL_REQUIRED",
      reason: "Live paid submission requires explicit operator approval token.",
      manifestSha256,
      integrityNotice: INTEGRITY_IS_NOT_VALIDITY,
      verifyCommand,
      compatibilityDisclosure: COMPATIBILITY_DISCLOSURE,
    }
  }

  const perRunCap = Math.floor(input.remainingCents * BLUEQUBIT_BUDGET_POLICY.perExperimentMaxFraction)
  const cumulativeCap = Math.floor(input.initialPoolCents * BLUEQUBIT_BUDGET_POLICY.cumulativeMaxFraction)
  const reserveFloor = input.initialPoolCents - cumulativeCap

  if (input.estimateCents > 0) {
    if (input.estimateCents > perRunCap) {
      return {
        ok: false,
        status: "BLOCKED",
        tier,
        hardware: isHw,
        dryRun: false,
        errorCode: "PER_RUN_BUDGET_EXCEEDED",
        reason: `Estimate ${input.estimateCents}c exceeds 25% per-experiment cap (${perRunCap}c).`,
        manifestSha256,
        integrityNotice: INTEGRITY_IS_NOT_VALIDITY,
        verifyCommand,
        compatibilityDisclosure: COMPATIBILITY_DISCLOSURE,
      }
    }
    if (input.cumulativeSpentCents + input.estimateCents > cumulativeCap || input.remainingCents - input.estimateCents < reserveFloor) {
      return {
        ok: false,
        status: "BLOCKED",
        tier,
        hardware: isHw,
        dryRun: false,
        errorCode: "RESERVE_FLOOR_EXCEEDED",
        reason: `Cumulative spend exceeds 70% cap (${cumulativeCap}c) or violates 30% reserve floor (${reserveFloor}c).`,
        manifestSha256,
        integrityNotice: INTEGRITY_IS_NOT_VALIDITY,
        verifyCommand,
        compatibilityDisclosure: COMPATIBILITY_DISCLOSURE,
      }
    }
  }

  return {
    ok: true,
    status: "APPROVED_FOR_SUBMIT",
    tier,
    hardware: isHw,
    dryRun: false,
    reason: `Approved within budget caps for ${route.device} (estimate ${input.estimateCents}c).`,
    manifestSha256,
    integrityNotice: INTEGRITY_IS_NOT_VALIDITY,
    verifyCommand,
    compatibilityDisclosure: COMPATIBILITY_DISCLOSURE,
  }
}

export function evaluateNeonJobHistoryState(
  rows: NeonJobHistoryRow[] | null | undefined,
  dbConfigured: boolean,
): NeonHistoryState {
  if (!dbConfigured) {
    return {
      status: "UNAVAILABLE",
      message: "Neon database connection is not active in local static mode; no remote job rows fabricated.",
      rows: [],
    }
  }
  if (!rows || rows.length === 0) {
    return {
      status: "EMPTY",
      message: "Connected Neon schema has zero recorded experiment jobs.",
      rows: [],
    }
  }
  return {
    status: "READY",
    message: `Loaded ${rows.length} persisted experiment job(s) from Neon.`,
    rows,
  }
}
