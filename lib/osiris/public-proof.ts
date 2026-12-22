/**
 * Public Cryptographic Proof helpers & SVG verification badge renderer (Sprint 4 / S4-04).
 *
 * Uses only erasable TypeScript + `node:crypto` so `node --test` and Next.js server
 * components can import it directly.
 */
import { createHash } from "node:crypto"
import { DEMO_H2_QEC_PROOF_ID } from "./public-proof-ids.ts"

// Re-exported for server callers; client code imports it from ./public-proof-ids.ts (no node:crypto).
export { DEMO_H2_QEC_PROOF_ID }

export interface PublicProofRecord {
  disposition_id: string
  title: string
  compiler_version: string
  evidence_class: "SIMULATED" | "HARDWARE_ATTESTED"
  hardware: boolean
  verified_status: "VERIFIED" | "PREVIEW_COMPLETE" | "FAILED_PARITY"
  input_sha256: string
  output_sha256: string
  verifier_signature: string | null
  verifier_id: string | null
  zenodo_doi: string | null
  published_at: string
}

const HELIOS_QEC_REFERENCE_SOURCE = [
  "OPENQASM 3.0;",
  'include "stdgates.inc";',
  "qubit[5] q;",
  "bit[5] c;",
  "// 3 data qubits q[0..2] + 2 syndrome ancillas q[3..4] (QCCD all-to-all)",
  "h q[0];",
  "cx q[0], q[1];",
  "cx q[0], q[2];",
  "x q[1];",
  "cx q[0], q[3];",
  "cx q[1], q[3];",
  "cx q[1], q[4];",
  "cx q[2], q[4];",
  "measure q -> c;",
].join("\n")

/**
 * Returns a deterministic, clearly-labelled SIMULATED reference proof for the
 * reserved public showcase UUID so visitors can inspect `/verify/[dispositionId]`
 * and `/api/verify/[dispositionId]?format=svg` without accessing private tenant tables.
 */
export function getReferencePublicProof(dispositionId: string): PublicProofRecord | null {
  if (dispositionId.toLowerCase() !== DEMO_H2_QEC_PROOF_ID) return null
  const inputSha = createHash("sha256").update(HELIOS_QEC_REFERENCE_SOURCE, "utf8").digest("hex")
  const outputSha = createHash("sha256")
    .update(
      JSON.stringify({
        circuit: "h2_qccd_qec_starter.qasm",
        qubits: 5,
        shots: 1024,
        seed: 20261121,
        evidence_class: "SIMULATED",
        hardware: false,
      }),
      "utf8",
    )
    .digest("hex")

  return {
    disposition_id: DEMO_H2_QEC_PROOF_ID,
    title: "5-Qubit Repetition Syndrome Check — Sample Integrity Record (SIMULATED · hardware=false)",
    compiler_version: "dnalang-0.4 / openqasm-3.0 -> qasm-2.0",
    evidence_class: "SIMULATED",
    hardware: false,
    verified_status: "PREVIEW_COMPLETE",
    input_sha256: inputSha,
    output_sha256: outputSha,
    verifier_signature: null,
    verifier_id: "quantum-agent-lab-reference-preview",
    zenodo_doi: null,
    published_at: "2026-11-21T00:00:00.000Z",
  }
}

export function computeProofRecordDigest(proof: PublicProofRecord): string {
  const canonical = JSON.stringify({
    disposition_id: proof.disposition_id,
    compiler_version: proof.compiler_version,
    evidence_class: proof.evidence_class,
    hardware: proof.hardware,
    verified_status: proof.verified_status,
    input_sha256: proof.input_sha256,
    output_sha256: proof.output_sha256,
    zenodo_doi: proof.zenodo_doi,
  })
  return createHash("sha256").update(canonical, "utf8").digest("hex")
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

/** Renders an embeddable, XSS-safe shields-style SVG badge for README / Zenodo citations. */
export function renderVerificationBadgeSvg(proof: Pick<PublicProofRecord, "verified_status" | "hardware">): string {
  const label = "Quantum Agent Lab"
  const statusText =
    proof.verified_status === "VERIFIED"
      ? proof.hardware
        ? "VERIFIED · HARDWARE"
        : "VERIFIED · SIMULATED"
      : proof.verified_status === "FAILED_PARITY"
        ? "PARITY FAILED"
        : "PREVIEW ONLY"

  const color =
    proof.verified_status === "VERIFIED"
      ? "#059669"
      : proof.verified_status === "FAILED_PARITY"
        ? "#dc2626"
        : "#d97706"

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="290" height="24" role="img" aria-label="${escapeXml(label)}: ${escapeXml(statusText)}">`,
    `  <rect width="128" height="24" rx="4" fill="#18181b"/>`,
    `  <rect x="124" width="166" height="24" rx="4" fill="${color}"/>`,
    `  <text x="64" y="16" fill="#e4e4e7" font-family="ui-monospace,monospace" font-size="11" text-anchor="middle">${escapeXml(label)}</text>`,
    `  <text x="207" y="16" fill="#ffffff" font-family="ui-monospace,monospace" font-size="11" font-weight="700" text-anchor="middle">${escapeXml(statusText)}</text>`,
    `</svg>`,
  ].join("\n")
}
