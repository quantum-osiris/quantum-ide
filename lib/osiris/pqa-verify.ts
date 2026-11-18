/**
 * Deterministic, fail-closed integrity verifier for `/api/pqa/verify`.
 *
 * Verifies cryptographic digest consistency (recursive canonical JSON SHA-256 of `manifest` and
 * `claimed_results`) and that `receipt_hash` names a row in the connected OSIRIS receipt chains
 * which itself records this `experiment_id` and `results_sha256`. Membership alone is not enough:
 * the caller supplies the manifest, results and both digests, so only a receipt that binds them
 * carries evidence (a known hash of an unrelated receipt would otherwise verify any fabrication).
 * Never returns `verified: true` when evidence is missing, malformed, tampered, or when the
 * receipt ledger cannot be consulted. Cryptographic integrity does NOT establish scientific validity.
 *
 * Uses only Node standard library and erasable TypeScript so `node --test` imports it directly.
 */
import crypto from "node:crypto"

export type CheckState = "MATCH" | "MISMATCH" | "MALFORMED" | "NOT_PROVIDED" | "NOT_FOUND" | "NOT_BOUND" | "UNAVAILABLE"

export type VerifyStatus =
  | "INTEGRITY_VERIFIED"
  | "MISSING_EVIDENCE"
  | "MALFORMED_MANIFEST"
  | "MALFORMED_RESULTS"
  | "DIGEST_MISMATCH"
  | "PAYLOAD_TAMPERED"
  | "RECEIPT_NOT_IN_LEDGER"
  | "RECEIPT_NOT_BOUND"
  | "UNSUPPORTED_LEDGER_UNAVAILABLE"

export interface PqaVerifyOutcome {
  httpStatus: number
  body: {
    verified: boolean
    status: VerifyStatus
    scientific_validity: "NOT_ESTABLISHED"
    disclaimer: string
    experiment_id: string | null
    computed_manifest_sha256?: string
    computed_results_sha256?: string
    error?: string
    checks: {
      manifest_hash: CheckState
      results_integrity: CheckState
      chain_lookup: CheckState
    }
    verification_timestamp: string
  }
}

const HEX64 = /^[0-9a-f]{64}$/
const DISCLAIMER =
  "Cryptographic digest and receipt-chain membership check only; does not establish hardware execution or scientific validity."

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** Recursive key-sorted canonical JSON serializer (returns null on non-JSON values). */
export function canonicalJson(value: unknown): string | null {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value)
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) : null
  }
  if (Array.isArray(value)) {
    const items: string[] = []
    for (const item of value) {
      const ser = canonicalJson(item)
      if (ser === null) return null
      items.push(ser)
    }
    return `[${items.join(",")}]`
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort()
    const pairs: string[] = []
    for (const k of keys) {
      const ser = canonicalJson(value[k])
      if (ser === null) return null
      pairs.push(`${JSON.stringify(k)}:${ser}`)
    }
    return `{${pairs.join(",")}}`
  }
  return null
}

export function sha256Hex(data: string): string {
  return crypto.createHash("sha256").update(data, "utf8").digest("hex")
}

function safeHexEqual(a: string, b: string): boolean {
  if (!HEX64.test(a) || !HEX64.test(b)) return false
  return crypto.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"))
}

function validateManifestShape(manifest: unknown): { ok: true; canonical: string } | { ok: false; reason: string } {
  if (!isPlainObject(manifest)) {
    return { ok: false, reason: "manifest must be a plain JSON object." }
  }
  if (typeof manifest.circuit_family !== "string" || !manifest.circuit_family.trim()) {
    return { ok: false, reason: "manifest.circuit_family must be a non-empty string." }
  }
  if (!isPlainObject(manifest.parameters) || Object.keys(manifest.parameters).length === 0) {
    return { ok: false, reason: "manifest.parameters must be a non-empty plain JSON object." }
  }
  for (const [k, v] of Object.entries(manifest.parameters)) {
    if (typeof v !== "number" || !Number.isFinite(v)) {
      return { ok: false, reason: `manifest.parameters.${k} must be a finite number.` }
    }
  }
  if (typeof manifest.shots !== "number" || !Number.isInteger(manifest.shots) || manifest.shots < 1) {
    return { ok: false, reason: "manifest.shots must be a positive integer." }
  }
  const canonical = canonicalJson(manifest)
  if (canonical === null) {
    return { ok: false, reason: "manifest contains non-serializable JSON values." }
  }
  return { ok: true, canonical }
}

/** Receipt rows keyed by lowercase hash. */
export type ReceiptIndex = Map<string, Record<string, unknown>>

/**
 * Index receipt rows by `hash`. Returns null (ledger unusable) if any row lacks a string hash,
 * so a malformed chain can never be consulted.
 */
export function indexReceiptRows(rows: unknown[]): ReceiptIndex | null {
  const index: ReceiptIndex = new Map()
  for (const row of rows) {
    if (!isPlainObject(row) || typeof row.hash !== "string") return null
    index.set(row.hash.toLowerCase(), row)
  }
  return index
}

/** True only when the receipt row records exactly this experiment and results digest. */
function receiptBinds(row: Record<string, unknown>, experimentId: string, resultsSha: string): boolean {
  const exp = typeof row.experiment_id === "string" ? row.experiment_id.toLowerCase() : ""
  const res = typeof row.results_sha256 === "string" ? row.results_sha256.toLowerCase() : ""
  return safeHexEqual(exp, experimentId) && safeHexEqual(res, resultsSha)
}

/**
 * Evaluate a PQA verification payload.
 * `ledgerHashes`:
 *   - `ReceiptIndex` of rows from the connected OSIRIS receipt chains (see `indexReceiptRows`), or
 *   - `null` when the OSIRIS receipt ledger is unreachable or disabled (e.g., public deployment).
 */
export function verifyPqaPayload(
  rawBody: unknown,
  ledgerHashes: ReceiptIndex | null,
  nowIso: string = new Date().toISOString(),
): PqaVerifyOutcome {
  if (!isPlainObject(rawBody)) {
    return {
      httpStatus: 400,
      body: {
        verified: false,
        status: "MISSING_EVIDENCE",
        scientific_validity: "NOT_ESTABLISHED",
        disclaimer: DISCLAIMER,
        experiment_id: null,
        error: "Request body must be a JSON object.",
        checks: { manifest_hash: "NOT_PROVIDED", results_integrity: "NOT_PROVIDED", chain_lookup: "NOT_PROVIDED" },
        verification_timestamp: nowIso,
      },
    }
  }

  const rawExpId = typeof rawBody.experiment_id === "string" ? rawBody.experiment_id.trim().toLowerCase() : ""
  const hasManifest = rawBody.manifest !== undefined && rawBody.manifest !== null
  const hasResults = rawBody.claimed_results !== undefined && rawBody.claimed_results !== null
  const rawExpectedResultsHash =
    typeof rawBody.expected_results_sha256 === "string" ? rawBody.expected_results_sha256.trim().toLowerCase() : ""
  const rawReceiptHash =
    typeof rawBody.receipt_hash === "string" ? rawBody.receipt_hash.trim().toLowerCase() : ""

  if (!rawExpId || !HEX64.test(rawExpId)) {
    return {
      httpStatus: 400,
      body: {
        verified: false,
        status: "MISSING_EVIDENCE",
        scientific_validity: "NOT_ESTABLISHED",
        disclaimer: DISCLAIMER,
        experiment_id: rawExpId || null,
        error: "experiment_id is required and must be a 64-character hexadecimal SHA-256 digest.",
        checks: {
          manifest_hash: hasManifest ? "MALFORMED" : "NOT_PROVIDED",
          results_integrity: hasResults ? "MALFORMED" : "NOT_PROVIDED",
          chain_lookup: rawReceiptHash ? "MALFORMED" : "NOT_PROVIDED",
        },
        verification_timestamp: nowIso,
      },
    }
  }

  if (!hasManifest || !hasResults || !rawExpectedResultsHash || !rawReceiptHash) {
    const missing: string[] = []
    if (!hasManifest) missing.push("manifest")
    if (!hasResults) missing.push("claimed_results")
    if (!rawExpectedResultsHash) missing.push("expected_results_sha256")
    if (!rawReceiptHash) missing.push("receipt_hash")
    return {
      httpStatus: 400,
      body: {
        verified: false,
        status: "MISSING_EVIDENCE",
        scientific_validity: "NOT_ESTABLISHED",
        disclaimer: DISCLAIMER,
        experiment_id: rawExpId,
        error: `Incomplete verification bundle; missing required field(s): ${missing.join(", ")}.`,
        checks: {
          manifest_hash: hasManifest ? "NOT_PROVIDED" : "NOT_PROVIDED",
          results_integrity: hasResults && rawExpectedResultsHash ? "NOT_PROVIDED" : "NOT_PROVIDED",
          chain_lookup: rawReceiptHash ? "NOT_PROVIDED" : "NOT_PROVIDED",
        },
        verification_timestamp: nowIso,
      },
    }
  }

  // 1. Validate manifest structure and digest
  const manifestCheck = validateManifestShape(rawBody.manifest)
  if (!manifestCheck.ok) {
    return {
      httpStatus: 422,
      body: {
        verified: false,
        status: "MALFORMED_MANIFEST",
        scientific_validity: "NOT_ESTABLISHED",
        disclaimer: DISCLAIMER,
        experiment_id: rawExpId,
        error: manifestCheck.reason,
        checks: { manifest_hash: "MALFORMED", results_integrity: "NOT_PROVIDED", chain_lookup: "NOT_PROVIDED" },
        verification_timestamp: nowIso,
      },
    }
  }

  const computedManifestHash = sha256Hex(manifestCheck.canonical)
  const manifestMatches = safeHexEqual(computedManifestHash, rawExpId)

  // 2. Validate claimed_results structure and digest against expected_results_sha256
  if (!isPlainObject(rawBody.claimed_results) || !HEX64.test(rawExpectedResultsHash)) {
    return {
      httpStatus: 422,
      body: {
        verified: false,
        status: "MALFORMED_RESULTS",
        scientific_validity: "NOT_ESTABLISHED",
        disclaimer: DISCLAIMER,
        experiment_id: rawExpId,
        computed_manifest_sha256: computedManifestHash,
        error: "claimed_results must be a plain JSON object and expected_results_sha256 must be a 64-hex SHA-256 digest.",
        checks: {
          manifest_hash: manifestMatches ? "MATCH" : "MISMATCH",
          results_integrity: "MALFORMED",
          chain_lookup: "NOT_PROVIDED",
        },
        verification_timestamp: nowIso,
      },
    }
  }

  const canonicalResults = canonicalJson(rawBody.claimed_results)
  if (canonicalResults === null) {
    return {
      httpStatus: 422,
      body: {
        verified: false,
        status: "MALFORMED_RESULTS",
        scientific_validity: "NOT_ESTABLISHED",
        disclaimer: DISCLAIMER,
        experiment_id: rawExpId,
        computed_manifest_sha256: computedManifestHash,
        error: "claimed_results contains non-serializable JSON values.",
        checks: {
          manifest_hash: manifestMatches ? "MATCH" : "MISMATCH",
          results_integrity: "MALFORMED",
          chain_lookup: "NOT_PROVIDED",
        },
        verification_timestamp: nowIso,
      },
    }
  }

  const computedResultsHash = sha256Hex(canonicalResults)
  const resultsMatch = safeHexEqual(computedResultsHash, rawExpectedResultsHash)

  if (!HEX64.test(rawReceiptHash)) {
    return {
      httpStatus: 422,
      body: {
        verified: false,
        status: "MISSING_EVIDENCE",
        scientific_validity: "NOT_ESTABLISHED",
        disclaimer: DISCLAIMER,
        experiment_id: rawExpId,
        computed_manifest_sha256: computedManifestHash,
        computed_results_sha256: computedResultsHash,
        error: "receipt_hash must be a 64-character hexadecimal SHA-256 digest.",
        checks: {
          manifest_hash: manifestMatches ? "MATCH" : "MISMATCH",
          results_integrity: resultsMatch ? "MATCH" : "MISMATCH",
          chain_lookup: "MALFORMED",
        },
        verification_timestamp: nowIso,
      },
    }
  }

  if (!manifestMatches) {
    return {
      httpStatus: 200,
      body: {
        verified: false,
        status: "DIGEST_MISMATCH",
        scientific_validity: "NOT_ESTABLISHED",
        disclaimer: DISCLAIMER,
        experiment_id: rawExpId,
        computed_manifest_sha256: computedManifestHash,
        computed_results_sha256: computedResultsHash,
        error: "Manifest SHA-256 digest does not match experiment_id.",
        checks: {
          manifest_hash: "MISMATCH",
          results_integrity: resultsMatch ? "MATCH" : "MISMATCH",
          chain_lookup: ledgerHashes === null ? "UNAVAILABLE" : ledgerHashes.has(rawReceiptHash) ? "MATCH" : "NOT_FOUND",
        },
        verification_timestamp: nowIso,
      },
    }
  }

  if (!resultsMatch) {
    return {
      httpStatus: 200,
      body: {
        verified: false,
        status: "PAYLOAD_TAMPERED",
        scientific_validity: "NOT_ESTABLISHED",
        disclaimer: DISCLAIMER,
        experiment_id: rawExpId,
        computed_manifest_sha256: computedManifestHash,
        computed_results_sha256: computedResultsHash,
        error: "claimed_results SHA-256 digest does not match expected_results_sha256.",
        checks: {
          manifest_hash: "MATCH",
          results_integrity: "MISMATCH",
          chain_lookup: ledgerHashes === null ? "UNAVAILABLE" : ledgerHashes.has(rawReceiptHash) ? "MATCH" : "NOT_FOUND",
        },
        verification_timestamp: nowIso,
      },
    }
  }

  // 3. Authoritative receipt-chain lookup
  if (ledgerHashes === null) {
    return {
      httpStatus: 200,
      body: {
        verified: false,
        status: "UNSUPPORTED_LEDGER_UNAVAILABLE",
        scientific_validity: "NOT_ESTABLISHED",
        disclaimer: DISCLAIMER,
        experiment_id: rawExpId,
        computed_manifest_sha256: computedManifestHash,
        computed_results_sha256: computedResultsHash,
        error: "Manifest and results digests match, but no authoritative OSIRIS receipt ledger is connected in this environment.",
        checks: {
          manifest_hash: "MATCH",
          results_integrity: "MATCH",
          chain_lookup: "UNAVAILABLE",
        },
        verification_timestamp: nowIso,
      },
    }
  }

  if (!ledgerHashes.has(rawReceiptHash)) {
    return {
      httpStatus: 200,
      body: {
        verified: false,
        status: "RECEIPT_NOT_IN_LEDGER",
        scientific_validity: "NOT_ESTABLISHED",
        disclaimer: DISCLAIMER,
        experiment_id: rawExpId,
        computed_manifest_sha256: computedManifestHash,
        computed_results_sha256: computedResultsHash,
        error: "receipt_hash was not found in any valid OSIRIS receipt chain.",
        checks: {
          manifest_hash: "MATCH",
          results_integrity: "MATCH",
          chain_lookup: "NOT_FOUND",
        },
        verification_timestamp: nowIso,
      },
    }
  }

  const receiptRow = ledgerHashes.get(rawReceiptHash)
  if (!receiptRow || !receiptBinds(receiptRow, rawExpId, computedResultsHash)) {
    return {
      httpStatus: 200,
      body: {
        verified: false,
        status: "RECEIPT_NOT_BOUND",
        scientific_validity: "NOT_ESTABLISHED",
        disclaimer: DISCLAIMER,
        experiment_id: rawExpId,
        computed_manifest_sha256: computedManifestHash,
        computed_results_sha256: computedResultsHash,
        error:
          "receipt_hash is in a valid OSIRIS receipt chain, but that receipt does not record this experiment_id and results_sha256.",
        checks: {
          manifest_hash: "MATCH",
          results_integrity: "MATCH",
          chain_lookup: "NOT_BOUND",
        },
        verification_timestamp: nowIso,
      },
    }
  }

  return {
    httpStatus: 200,
    body: {
      verified: true,
      status: "INTEGRITY_VERIFIED",
      scientific_validity: "NOT_ESTABLISHED",
      disclaimer: DISCLAIMER,
      experiment_id: rawExpId,
      computed_manifest_sha256: computedManifestHash,
      computed_results_sha256: computedResultsHash,
      checks: {
        manifest_hash: "MATCH",
        results_integrity: "MATCH",
        chain_lookup: "MATCH",
      },
      verification_timestamp: nowIso,
    },
  }
}
