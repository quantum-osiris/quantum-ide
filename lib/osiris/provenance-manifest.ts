/**
 * Canonical `osiris-provenance.json` manifest generator for Zenodo depositions (Sprint 3 / S3-02).
 *
 * Computes deterministic SHA-256 content digests over every uploaded artifact
 * (`source`, optional `compiled_qasm`), embeds verified disposition parity fields
 * (`input_sha256`, `output_sha256`, `verifier_signature`, `hardware`), and seals
 * the canonical JSON payload with a top-level `manifest_sha256`.
 *
 * Uses only erasable TypeScript + `node:crypto` so `node --test` can import it directly.
 */
import { createHash } from "node:crypto"

export interface ProvenanceDispositionInput {
  id: string
  verifiedStatus: "VERIFIED" | "PREVIEW_COMPLETE" | "FAILED_PARITY" | "UNVERIFIED"
  hardware: boolean
  inputSha256: string | null
  outputSha256: string | null
  verifierSignature?: string | null
  verifierId?: string | null
  verifiedAt?: string | null
  receiptHash?: string | null
}

export interface ProvenanceArtifactEntry {
  filename: string
  role: "source" | "compiled_qasm" | "metadata"
  bytes: number
  sha256: string
}

export interface ProvenanceManifest {
  schema: "osiris-provenance/v1"
  platform: "Quantum Agent Lab (OSIRIS)"
  org_id: string
  project_id: string
  project_name: string
  language: string
  zenodo_environment: "sandbox" | "production"
  exported_at: string
  artifacts: ProvenanceArtifactEntry[]
  verification: {
    disposition_id: string | null
    status: ProvenanceDispositionInput["verifiedStatus"]
    hardware: boolean
    input_sha256: string | null
    output_sha256: string | null
    receipt_hash: string | null
    verifier_signature: string | null
    verifier_id: string | null
    verified_at: string | null
    scientific_validity: "NOT_ESTABLISHED_BY_MANIFEST"
  }
  manifest_sha256: string
}

export function sha256Utf8(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((v) => stableJson(v)).join(",")}]`
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`
}

export function safeArtifactBaseName(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
  return cleaned || "quantum-project"
}

export function sourceFilenameForLanguage(projectName: string, language: string): string {
  const base = safeArtifactBaseName(projectName)
  if (language === "openqasm3") return `${base}.qasm`
  if (language === "python") return `${base}.py`
  return `${base}.dna`
}

export function buildProvenanceManifest(input: {
  orgId: string
  projectId: string
  projectName: string
  language: string
  sourceCode: string
  compiledQasm?: string | null
  environment: "sandbox" | "production"
  disposition?: ProvenanceDispositionInput | null
  exportedAt?: string
}): {
  manifest: ProvenanceManifest
  manifestJson: string
  uploads: Array<{ name: string; content: string; sha256: string }>
} {
  const exportedAt = input.exportedAt ?? new Date().toISOString()
  const sourceFilename = sourceFilenameForLanguage(input.projectName, input.language)
  const sourceContent = input.sourceCode ?? ""
  const sourceSha = sha256Utf8(sourceContent)

  const artifacts: ProvenanceArtifactEntry[] = [
    {
      filename: sourceFilename,
      role: "source",
      bytes: Buffer.byteLength(sourceContent, "utf8"),
      sha256: sourceSha,
    },
  ]

  const uploads: Array<{ name: string; content: string; sha256: string }> = [
    { name: sourceFilename, content: sourceContent, sha256: sourceSha },
  ]

  if (typeof input.compiledQasm === "string" && input.compiledQasm.trim().length > 0) {
    const qasmName = `${safeArtifactBaseName(input.projectName)}.compiled.qasm`
    const qasmSha = sha256Utf8(input.compiledQasm)
    artifacts.push({
      filename: qasmName,
      role: "compiled_qasm",
      bytes: Buffer.byteLength(input.compiledQasm, "utf8"),
      sha256: qasmSha,
    })
    uploads.push({ name: qasmName, content: input.compiledQasm, sha256: qasmSha })
  }

  const disp = input.disposition ?? null
  const unsigned = {
    schema: "osiris-provenance/v1" as const,
    platform: "Quantum Agent Lab (OSIRIS)" as const,
    org_id: input.orgId,
    project_id: input.projectId,
    project_name: input.projectName,
    language: input.language,
    zenodo_environment: input.environment,
    exported_at: exportedAt,
    artifacts,
    verification: {
      disposition_id: disp?.id ?? null,
      status: disp?.verifiedStatus ?? ("UNVERIFIED" as const),
      hardware: disp?.hardware === true,
      input_sha256: disp?.inputSha256 ?? null,
      output_sha256: disp?.outputSha256 ?? null,
      receipt_hash: disp?.receiptHash ?? null,
      verifier_signature: disp?.verifierSignature ?? null,
      verifier_id: disp?.verifierId ?? null,
      verified_at: disp?.verifiedAt ?? null,
      scientific_validity: "NOT_ESTABLISHED_BY_MANIFEST" as const,
    },
  }

  const manifestSha = sha256Utf8(stableJson(unsigned))
  const manifest: ProvenanceManifest = {
    ...unsigned,
    manifest_sha256: manifestSha,
  }
  const manifestJson = JSON.stringify(manifest, null, 2) + "\n"

  uploads.push({
    name: "osiris-provenance.json",
    content: manifestJson,
    sha256: sha256Utf8(manifestJson),
  })

  return { manifest, manifestJson, uploads }
}

export function verifyProvenanceManifestHash(manifest: ProvenanceManifest): boolean {
  const { manifest_sha256: claimed, ...rest } = manifest
  if (typeof claimed !== "string" || !/^[0-9a-f]{64}$/.test(claimed)) return false
  return sha256Utf8(stableJson(rest)) === claimed
}
