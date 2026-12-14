/**
 * Zenodo release gate (Phase 6, audit fix #4 / G2–G6): pure, fail-closed
 * disposition for auto-minting a DOI on a merged OSIRIS PR capsule.
 *
 *  - Malformed / tampered / unsupported receipts are rejected outright.
 *  - CLASSICAL_SIMULATOR capsules may mint with an explicit
 *    "[SIMULATED · hardware=false]" label in title and keywords.
 *  - PHYSICAL_QPU (hardware=true / HARDWARE_VERIFIED) capsules are BLOCKED
 *    unless the full G2/G4/G5 release requirements pass (power minimums,
 *    explicit physical backend id + provider job id, dual depth/routing/DD
 *    telemetry, matched baseline) AND a signed operator approval token is
 *    presented. Publication without that is never attempted.
 */
import {
  validateHardwareReleaseRequirements,
  verifyEvidenceReceiptBundle,
} from "../quantum/evidence-receipt.ts"

export type ZenodoGateDisposition =
  | { allow: true; kind: "MINT_SIMULATED" | "MINT_HARDWARE"; labels: string[] }
  | { allow: false; kind: "BLOCKED_RECEIPT_INVALID" | "BLOCKED_HARDWARE_GATE" | "BLOCKED_NOT_MERGED" | "BLOCKED_NO_APPROVAL"; reason: string }

export function evaluateZenodoReleaseGate(input: {
  receiptRaw: string
  prMerged: boolean
  approvalTokenValid: boolean
}): ZenodoGateDisposition {
  if (!input.prMerged) {
    return { allow: false, kind: "BLOCKED_NOT_MERGED", reason: "DOI minting requires a merged PR" }
  }
  const report = verifyEvidenceReceiptBundle(input.receiptRaw)
  if (!report.ok || report.dimensions.payload_integrity !== "INTEGRITY_VERIFIED") {
    return {
      allow: false,
      kind: "BLOCKED_RECEIPT_INVALID",
      reason: report.errors.join("; ") || "receipt verification failed",
    }
  }
  const parsed = JSON.parse(input.receiptRaw) as {
    receipt: { executor: { hardware?: boolean }; evidence_class?: string }
    verification_extension?: unknown
  }
  const hardware =
    parsed.receipt.executor.hardware === true || parsed.receipt.evidence_class === "HARDWARE_VERIFIED"
  if (hardware) {
    const violations = validateHardwareReleaseRequirements(parsed.receipt, parsed.verification_extension)
    if (violations.length > 0) {
      return { allow: false, kind: "BLOCKED_HARDWARE_GATE", reason: violations.join("; ") }
    }
    if (!input.approvalTokenValid) {
      return { allow: false, kind: "BLOCKED_NO_APPROVAL", reason: "PHYSICAL_QPU DOI publication requires a signed operator approval token" }
    }
    return { allow: true, kind: "MINT_HARDWARE", labels: ["PHYSICAL_QPU · hardware=true · G2-G5 passed"] }
  }
  // Simulator capsule: mint only with an explicit simulated label.
  return { allow: true, kind: "MINT_SIMULATED", labels: ["SIMULATED · hardware=false", "CLASSICAL_SIMULATOR"] }
}
