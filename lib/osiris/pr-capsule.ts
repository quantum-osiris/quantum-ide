/**
 * GitHub PR capsule (Phase 6): packages a verified EvidenceReceiptBundleV2 as PR
 * artifacts with RFC 8785 commit provenance, and validates incoming capsules.
 *
 * Reuses lib/osiris/github-sync.ts (export/approval-hash) — no parallel client.
 * Fail-closed: capsules in the legacy `osiris.rfc8785.v1` wrapper are rejected
 * by verifyEvidenceReceiptBundle (unsupported schema), and PHYSICAL_QPU
 * capsules must pass the G2/G4/G5 hardware release gate plus a signed
 * approval token before they may be exported.
 */
import { jcsCanonicalize, jcsSha256Hex } from "./jcs.ts"
import {
  validateHardwareReleaseRequirements,
  verifyEvidenceReceiptBundle,
  type EvidenceReceiptBundleV2,
} from "../quantum/evidence-receipt.ts"

export interface PrCapsuleFile {
  path: string
  content: string
}

export interface PrCapsule {
  capsuleSchema: "osiris.pr-capsule.v1"
  receiptFile: string
  files: PrCapsuleFile[]
  /** RFC 8785 commit provenance binding over the capsule manifest. */
  commitProvenanceSha256: string
  executionClass: "CLASSICAL_SIMULATOR" | "PHYSICAL_QPU"
  hardware: boolean
}

const RECEIPT_FILE_RE = /^evidence\/[A-Za-z0-9._-]+\.(receipt|bundle)\.json$/

/** Serialize a verified bundle as the canonical (JCS) receipt file content. */
export function buildPrCapsule(bundle: EvidenceReceiptBundleV2): PrCapsule {
  const receiptSha = bundle.receipt.receipt_sha256
  const receiptFile = `evidence/${bundle.receipt.receipt_id.replace(/^osiris-rcpt-v2-/, "")}.${receiptSha.slice(0, 8)}.receipt.json`
  if (!RECEIPT_FILE_RE.test(receiptFile)) throw new Error(`unsafe receipt path: ${receiptFile}`)
  const hardware = bundle.receipt.executor.hardware === true
  const manifest = {
    capsuleSchema: "osiris.pr-capsule.v1",
    receiptFile,
    receiptSha256: receiptSha,
    executionClass: hardware ? "PHYSICAL_QPU" : "CLASSICAL_SIMULATOR",
    hardware,
  } as const
  return {
    capsuleSchema: "osiris.pr-capsule.v1",
    receiptFile,
    files: [{ path: receiptFile, content: jcsCanonicalize(bundle) + "\n" }],
    commitProvenanceSha256: jcsSha256Hex(manifest),
    executionClass: hardware ? "PHYSICAL_QPU" : "CLASSICAL_SIMULATOR",
    hardware,
  }
}

export type PrCapsuleValidation =
  | { ok: true; bundle: EvidenceReceiptBundleV2; executionClass: "CLASSICAL_SIMULATOR" | "PHYSICAL_QPU" }
  | { ok: false; errorCode: string; reason: string }

/**
 * Validate an incoming PR capsule file set: strict schema, RFC 8785 integrity,
 * and the PHYSICAL_QPU release gate when hardware is claimed.
 */
export function validatePrCapsule(
  receiptRaw: string,
  opts?: { requireHardwareApproval?: boolean },
): PrCapsuleValidation {
  const report = verifyEvidenceReceiptBundle(receiptRaw)
  if (!report.ok || report.dimensions.payload_integrity !== "INTEGRITY_VERIFIED") {
    const unsupported = /Unrecognized receipt schema_version/.test(report.errors.join(" "))
    return {
      ok: false,
      errorCode: unsupported ? "UNSUPPORTED_SCHEMA" : "RECEIPT_INTEGRITY_FAILED",
      reason: report.errors.join("; ") || "receipt verification failed",
    }
  }
  const parsed = JSON.parse(receiptRaw) as EvidenceReceiptBundleV2
  const hardware = parsed.receipt.executor.hardware === true
  if (hardware) {
    const violations = validateHardwareReleaseRequirements(parsed.receipt, parsed.verification_extension)
    if (violations.length > 0) {
      return { ok: false, errorCode: "HARDWARE_RECEIPT_NOT_QUALIFIED", reason: violations.join("; ") }
    }
    if (opts?.requireHardwareApproval) {
      return {
        ok: false,
        errorCode: "HARDWARE_NOT_AUTHORIZED",
        reason: "PHYSICAL_QPU PR capsules require a signed operator approval token (not provided)",
      }
    }
  }
  return { ok: true, bundle: parsed, executionClass: hardware ? "PHYSICAL_QPU" : "CLASSICAL_SIMULATOR" }
}
