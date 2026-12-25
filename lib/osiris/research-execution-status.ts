/**
 * Governed Evidence & Benchmark Execution Status Adapter (`OSIRIS-BQ-INTEGRATION-001` Phase 5 & 6).
 *
 * Bridges Supabase `public.execution_receipts_v2`, `public.benchmark_runs`, and
 * `public.substrate_nodes` with Quantum Agent Lab's research execution view while enforcing:
 *   1. Strict RFC 8785 (JCS) `receipt_sha256` verification via `jcsSha256Hex`.
 *   2. Provenance anti-spoofing: simulator/Tier-2 backends (`bluequbit*`, `aer*`, `statevector`,
 *      `depolarizing`, `heron_r2`, `qccd`, `h2-1sc`, `quantinuumapioffline`) can NEVER record
 *      `HARDWARE_VERIFIED`.
 *   3. Idempotent ingestion classification (`INSERT_READY`, `IDEMPOTENT_REPLAY`, `CONFLICT_TAMPER`).
 *   4. Zero fabricated rows: empty tables report `NO_RECORDED_EXECUTIONS` explicitly.
 *
 * Uses erasable TypeScript only so `node scripts/run-tests.mjs` imports it directly.
 */
import { z } from "zod"
import { isOfflineQuantinuumBackend } from "../quantum/research-backends.ts"
import { GENESIS_PREV_HASH } from "./evidence-ledger.ts"
import { jcsSha256Hex } from "./jcs.ts"

export const SHA256_HEX_RE = /^[0-9a-f]{64}$/

export const RECEIPT_EVIDENCE_CLASSES = [
  "SIMULATED",
  "MODELED",
  "ESTIMATED",
  "HARDWARE_VERIFIED",
] as const

export type ReceiptEvidenceClass = (typeof RECEIPT_EVIDENCE_CLASSES)[number]

export const BENCHMARK_EVIDENCE_CLASSES = ["SIMULATED", "MIXED_ESTIMATE"] as const
export type BenchmarkEvidenceClass = (typeof BENCHMARK_EVIDENCE_CLASSES)[number]

const SIMULATOR_BACKEND_PREFIXES = [
  "aer",
  "bluequbit_cpu",
  "bluequbit_gpu",
  "bluequbit_mps",
  "bluequbit_pauli",
  "bluequbit:cpu",
  "bluequbit:gpu",
  "bluequbit:mps",
  "bluequbit:pauli",
  "cpu",
  "gpu",
  "mps.",
  "pauli-path",
  "statevector",
  "depolarizing",
  "heron_r2",
  "qccd",
  "braket_sv1",
  "selene",
  "fake_",
  "mock",
] as const

const SIMULATOR_BACKEND_EXACT = new Set([
  "syntax_checker",
  "local",
])

export function isSimulatorBackendName(backend?: string | null): boolean {
  if (!backend || typeof backend !== "string") return false
  const norm = backend.trim().toLowerCase()
  if (isOfflineQuantinuumBackend(norm) || SIMULATOR_BACKEND_EXACT.has(norm)) return true
  return SIMULATOR_BACKEND_PREFIXES.some((prefix) => norm.startsWith(prefix))
}

export const ExecutionReceiptV2SubmissionSchema = z.object({
  orgId: z.string().uuid(),
  workspaceId: z.string().uuid().nullable().optional(),
  receiptId: z.string().min(4).max(128),
  nodeId: z.string().min(4).max(128),
  capsuleSha256: z.string().regex(SHA256_HEX_RE),
  receiptSha256: z.string().regex(SHA256_HEX_RE),
  sourceSha256: z.string().regex(SHA256_HEX_RE),
  qasmSha256: z.string().regex(SHA256_HEX_RE),
  outputSha256: z.string().regex(SHA256_HEX_RE),
  evidenceClass: z.enum(RECEIPT_EVIDENCE_CLASSES),
  signatureStatus: z.enum(["UNSIGNED", "SIGNED"]).default("UNSIGNED"),
  signerKeyId: z.string().min(2).max(128).nullable().optional(),
  ledgerSequence: z.number().int().safe().min(0),
  entrySha256: z.string().regex(SHA256_HEX_RE),
  previousEntrySha256: z.string().regex(SHA256_HEX_RE),
  receiptJson: z.record(z.string(), z.unknown()),
})

export type ExecutionReceiptV2Submission = z.infer<typeof ExecutionReceiptV2SubmissionSchema>

export interface ExecutionReceiptV2Row {
  receipt_id: string
  org_id: string
  workspace_id: string | null
  node_id: string
  capsule_sha256: string
  receipt_sha256: string
  source_sha256: string
  qasm_sha256: string
  output_sha256: string
  evidence_class: ReceiptEvidenceClass
  signature_status: "UNSIGNED" | "SIGNED"
  signer_key_id: string | null
  ledger_sequence: number
  entry_sha256: string
  previous_entry_sha256: string
  receipt_json: Record<string, unknown>
  created_at: string
}

export interface BenchmarkRunSummaryRow {
  id: string
  title: string
  source_sha256: string
  shots: number
  backends: string[]
  evidence_class: BenchmarkEvidenceClass
  created_at: string
}

export interface SubstrateNodeSummaryRow {
  node_id: string
  substrate_role: "NODE_ALPHA_ANDROID" | "NODE_BETA_DESKTOP"
  display_name: string
  status: "ACTIVE" | "OFFLINE" | "REVOKED"
  last_heartbeat_at: string
}

export type ReceiptValidationDisposition =
  | { ok: true; computedReceiptSha256: string }
  | {
      ok: false
      code:
        | "JCS_RECEIPT_HASH_MISMATCH"
        | "PROVENANCE_SPOOF_BLOCKED"
        | "UNSIGNED_CLAIMS_SIGNER"
        | "SIGNED_MISSING_SIGNER"
        | "GENESIS_PREV_HASH_MISMATCH"
      error: string
    }

/**
 * Compute RFC 8785 digest over `receiptJson` (excluding any self-referential `receipt_sha256`
 * or volatile `timestamp_utc` wrapper keys only when `receipt_sha256` is embedded).
 */
export function computeCanonicalReceiptSha256(receiptJson: Record<string, unknown>): string {
  const preimage: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(receiptJson)) {
    if (k === "receipt_sha256") continue
    preimage[k] = v
  }
  return jcsSha256Hex(preimage)
}

export function validateReceiptSubmissionIntegrity(
  sub: ExecutionReceiptV2Submission,
): ReceiptValidationDisposition {
  const computed = computeCanonicalReceiptSha256(sub.receiptJson)
  const fullDirect = jcsSha256Hex(sub.receiptJson)
  if (sub.receiptSha256 !== computed && sub.receiptSha256 !== fullDirect) {
    return {
      ok: false,
      code: "JCS_RECEIPT_HASH_MISMATCH",
      error: `receiptSha256 (${sub.receiptSha256}) matches neither preimage JCS (${computed}) nor full JCS (${fullDirect}).`,
    }
  }

  // Check every recorded identifier. A provider field must not mask a nested emulator ID.
  const backendCandidate = [sub.receiptJson, sub.receiptJson.execution_parameters, sub.receiptJson.executor]
    .flatMap((part) => {
      if (!part || typeof part !== "object") return []
      const fields = part as Record<string, unknown>
      return [fields.backend, fields.backend_name, fields.backend_id, fields.device, fields.device_name]
    })
    .find((id): id is string => typeof id === "string" && isSimulatorBackendName(id))

  const execMode =
    typeof sub.receiptJson.execution_mode === "string"
      ? sub.receiptJson.execution_mode.toLowerCase()
      : null

  if (
    sub.evidenceClass === "HARDWARE_VERIFIED" &&
    (backendCandidate !== undefined || execMode === "local" || sub.receiptJson.hardware === false)
  ) {
    return {
      ok: false,
      code: "PROVENANCE_SPOOF_BLOCKED",
      error: `Backend "${backendCandidate ?? execMode ?? "simulator"}" cannot claim HARDWARE_VERIFIED provenance.`,
    }
  }

  if (sub.signatureStatus === "SIGNED" && !sub.signerKeyId) {
    return {
      ok: false,
      code: "SIGNED_MISSING_SIGNER",
      error: "signatureStatus=SIGNED requires a non-empty signerKeyId.",
    }
  }
  if (sub.signatureStatus === "UNSIGNED" && sub.signerKeyId) {
    return {
      ok: false,
      code: "UNSIGNED_CLAIMS_SIGNER",
      error: "signatureStatus=UNSIGNED must not carry a signerKeyId.",
    }
  }

  if (sub.ledgerSequence === 0 && sub.previousEntrySha256 !== GENESIS_PREV_HASH) {
    return {
      ok: false,
      code: "GENESIS_PREV_HASH_MISMATCH",
      error: `Sequence 0 receipt must reference genesis previousEntrySha256 (${GENESIS_PREV_HASH}).`,
    }
  }

  return { ok: true, computedReceiptSha256: sub.receiptSha256 }
}

export type IdempotentUpsertClassification =
  | { kind: "INSERT_READY" }
  | { kind: "IDEMPOTENT_REPLAY"; existing: ExecutionReceiptV2Row }
  | { kind: "CONFLICT_TAMPER"; error: string }

export function classifyReceiptIdempotency(
  incoming: ExecutionReceiptV2Submission,
  existingRow: ExecutionReceiptV2Row | null,
): IdempotentUpsertClassification {
  if (!existingRow) return { kind: "INSERT_READY" }
  if (
    existingRow.receipt_sha256 === incoming.receiptSha256 &&
    existingRow.entry_sha256 === incoming.entrySha256 &&
    existingRow.org_id === incoming.orgId
  ) {
    return { kind: "IDEMPOTENT_REPLAY", existing: existingRow }
  }
  return {
    kind: "CONFLICT_TAMPER",
    error: `Conflicting receipt_id "${incoming.receiptId}": existing receipt_sha256=${existingRow.receipt_sha256} != incoming=${incoming.receiptSha256}.`,
  }
}

export function verifyPersistedReceiptSequence(
  rows: ReadonlyArray<ExecutionReceiptV2Row>,
): { ok: boolean; verifiedCount: number; brokenAtSequence: number | null; reason: string | null } {
  if (rows.length === 0) {
    return { ok: true, verifiedCount: 0, brokenAtSequence: null, reason: null }
  }
  const ordered = [...rows].sort((a, b) => a.ledger_sequence - b.ledger_sequence)
  for (let i = 0; i < ordered.length; i++) {
    const row = ordered[i]
    const pre = computeCanonicalReceiptSha256(row.receipt_json)
    const full = jcsSha256Hex(row.receipt_json)
    if (row.receipt_sha256 !== pre && row.receipt_sha256 !== full) {
      return {
        ok: false,
        verifiedCount: i,
        brokenAtSequence: row.ledger_sequence,
        reason: `Receipt ${row.receipt_id} failed RFC 8785 JCS digest check at sequence ${row.ledger_sequence}.`,
      }
    }
    if (!Number.isSafeInteger(row.ledger_sequence) || row.ledger_sequence < 0 ||
        (i > 0 && (ordered[i - 1].ledger_sequence !== row.ledger_sequence - 1 ||
          ordered[i - 1].org_id !== row.org_id)) ||
        (row.ledger_sequence === 0 && row.previous_entry_sha256 !== GENESIS_PREV_HASH)) {
      return {
        ok: false, verifiedCount: i, brokenAtSequence: row.ledger_sequence,
        reason: "Invalid receipt sequence, organization or genesis link.",
      }
    }
    // The API returns a window. Do not assume the first row of a nonzero window is genesis.
    if (i > 0) {
      if (row.previous_entry_sha256 !== ordered[i - 1].entry_sha256) {
        return {
          ok: false,
          verifiedCount: i,
          brokenAtSequence: row.ledger_sequence,
          reason: `Broken previous_entry_sha256 link between sequences ${ordered[i - 1].ledger_sequence} and ${row.ledger_sequence}.`,
        }
      }
    }
  }
  return { ok: true, verifiedCount: ordered.length, brokenAtSequence: null, reason: null }
}

export interface QuantumAgentLabExecutionSummary {
  orgId: string
  emptyStateReason: "NO_RECORDED_EXECUTIONS" | null
  countsByEvidenceClass: {
    HARDWARE_VERIFIED: number
    SIMULATED: number
    MODELED: number
    ESTIMATED: number
    MIXED_ESTIMATE: number
  }
  chainIntegrity: {
    ok: boolean
    verifiedCount: number
    brokenAtSequence: number | null
    reason: string | null
  }
  activeNodes: number
  recentReceipts: ExecutionReceiptV2Row[]
  recentBenchmarks: BenchmarkRunSummaryRow[]
  substrateNodes: SubstrateNodeSummaryRow[]
}

export function buildQuantumAgentLabExecutionSummary(params: {
  orgId: string
  receipts: ReadonlyArray<ExecutionReceiptV2Row>
  benchmarks: ReadonlyArray<BenchmarkRunSummaryRow>
  nodes: ReadonlyArray<SubstrateNodeSummaryRow>
}): QuantumAgentLabExecutionSummary {
  const counts = {
    HARDWARE_VERIFIED: 0,
    SIMULATED: 0,
    MODELED: 0,
    ESTIMATED: 0,
    MIXED_ESTIMATE: 0,
  }

  for (const r of params.receipts) {
    counts[r.evidence_class] += 1
  }
  for (const b of params.benchmarks) {
    counts[b.evidence_class] += 1
  }

  const chainIntegrity = verifyPersistedReceiptSequence(params.receipts)
  const isEmpty = params.receipts.length === 0 && params.benchmarks.length === 0

  return {
    orgId: params.orgId,
    emptyStateReason: isEmpty ? "NO_RECORDED_EXECUTIONS" : null,
    countsByEvidenceClass: counts,
    chainIntegrity,
    activeNodes: params.nodes.filter((n) => n.status === "ACTIVE").length,
    recentReceipts: params.receipts.slice(0, 20),
    recentBenchmarks: params.benchmarks.slice(0, 20),
    substrateNodes: params.nodes.slice(0, 10),
  }
}
