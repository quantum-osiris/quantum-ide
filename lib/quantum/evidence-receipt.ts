/**
 * OSIRIS Evidence Receipt Engine (v1 Legacy + v2 RFC 8785 JCS).
 *
 * Provides:
 * - Byte-for-byte backward compatibility and verification for v1 (`receipt_version: "1.0"`) receipts
 * - RFC 8785 (JCS) canonical Evidence Receipt v2 (`schema_version: "osiris.evidence-receipt.v2"`)
 * - 6 independent verification dimensions (never collapsed into a single undifferentiated boolean):
 *   1. `payload_integrity`: `INTEGRITY_VERIFIED` | `DIGEST_MISMATCH` | `MALFORMED_PAYLOAD`
 *   2. `signature_validity`: `UNSIGNED` | `SIGNATURE_VALID` | `SIGNATURE_INVALID`
 *   3. `signer_trust`: `NO_SIGNATURE` | `SIGNER_TRUSTED` | `SIGNER_UNTRUSTED`
 *   4. `ledger_inclusion`: `NOT_IN_LEDGER` | `INCLUDED_VERIFIED` | `INCLUSION_UNVERIFIED` | `INCLUSION_MISMATCH`
 *   5. `execution_provenance`: `SIMULATED` | `MODELED` | `ESTIMATED` | `HARDWARE_VERIFIED`
 *   6. `hardware_provenance`: `SIMULATION_ONLY` | `HARDWARE_ATTESTED` | `HARDWARE_UNVERIFIED`
 *
 * Pure erasable TypeScript with zero Node-only or browser-only top-level imports so it runs in
 * Browser, Web Worker, Next.js routes, and `node --test`.
 */

import {
  type ExecutionReceipt,
  type NoiseConfig,
  type SimulationResult,
  compileSource,
  compileLocalSource,
  canUseTableau,
  sha256Hex,
} from "./engine.ts"
import {
  type CompositionalWindowReport,
  type CptpEquivalenceVerdict,
  computeCertificatesMerkleRoot,
} from "./equivalence.ts"
import type { HardwareFitnessBreakdown } from "./optimizer.ts"
import { isPhysicalBackendId, MIN_HARDWARE_SHOTS, MIN_HARDWARE_TRIALS } from "../bluequbit/router.ts"
import { jcsCanonicalize, jcsSha256Hex, parseJsonStrict } from "../osiris/jcs.ts"

export type ReceiptEvidenceClass = "SIMULATED" | "MODELED" | "ESTIMATED" | "HARDWARE_VERIFIED"

export interface CompilerPassRecord {
  name: string
  order: number
  input_sha256: string
  output_sha256: string
  equivalence_status:
    | "IDENTITY"
    | "UNITARY_EQUIVALENT"
    | "STATE-SPECIFIC AGREEMENT"
    | "UNVERIFIED-EQUIVALENCE"
}

export interface ReceiptExecutorMetadata {
  engine: string
  version: string
  execution_mode: "web-worker-ts" | "ui-thread-ts" | "osiris-cli-python"
  hardware: boolean
  prng: string
}

export interface ReceiptExecutionParameters {
  num_qubits: number
  /** Optional physical carrier count (ions/atoms/qudits) for polyqubit substrates (Vazquez-Brennan 2026) */
  physical_carrier_count?: number
  /** Optional flag verifying QEC syndrome ancillas reside on dedicated monoqubit carriers */
  ancilla_carrier_isolation_verified?: boolean
  shots: number
  seed: number
  noise: NoiseConfig | {
    depolarizing: number
    dephasing: number
    readout: number
  }
  /** PHYSICAL_QPU receipts only: provider job id binding this receipt to a backend job. */
  provider_job_id?: string
  /** PHYSICAL_QPU receipts only: explicit physical backend identifier (e.g. ibm_*, H2-1, Helios-1). Opaque broker aliases like "quantum" are rejected. */
  backend_id?: string
  /** PHYSICAL_QPU receipts only: independent trial count (>= MIN_HARDWARE_TRIALS). */
  trials?: number
  /** PHYSICAL_QPU receipts only: 95% bootstrap confidence interval over trials. */
  bootstrap_ci95?: [number, number]
  /** PHYSICAL_QPU receipts only: permutation p-value against the matched baseline. */
  permutation_p_value?: number
}

/** Physical-QPU release minimums (G4 statistical power). Simulator receipts are exempt. */
export { MIN_HARDWARE_SHOTS, MIN_HARDWARE_TRIALS }

/** Dual depth / routing / dynamical-decoupling telemetry required on PHYSICAL_QPU receipts (G5). */
export interface RoutingDepthTelemetry {
  logical_depth: number
  physical_depth: number
  physical_2q_gates: number
  swap_count: number
  /** DD sequence identifier, or "NONE" when no dynamical decoupling was applied. */
  dd_sequence: string
  topology?: string
}

export interface ReceiptOutputDigest {
  counts: Record<string, number>
  probabilities: Record<string, number>
  entropy_bits: number
  parity_expectation: number
}

export interface ReceiptSignatureBlock {
  status: "UNSIGNED" | "SIGNED"
  algorithm: "Ed25519" | null
  key_id: string | null
  public_key_pem: string | null
  signature_hex: string | null
}

export interface ReceiptLedgerProof {
  status: "NOT_IN_LEDGER" | "LOCAL_LEDGER_INCLUDED" | "REMOTE_LEDGER_INCLUDED"
  ledger_id: string | null
  sequence: number | null
  entry_sha256: string | null
  previous_entry_sha256: string | null
}

/**
 * The canonical RFC 8785 JCS preimage of an EvidenceReceiptV2.
 * Excludes self-referential / post-digest fields: `receipt_id`, `receipt_sha256`, `signature`, `ledger_proof`.
 */
export interface EvidenceReceiptV2Preimage {
  schema_version: "osiris.evidence-receipt.v2" | "osiris.evidence-receipt.v3"
  canonicalization: "RFC-8785-JCS"
  evidence_class: ReceiptEvidenceClass
  scientific_validity: "NOT_ESTABLISHED_BY_RECEIPT"
  created_at: string
  executor: ReceiptExecutorMetadata
  source_sha256: string
  qasm_sha256: string
  compiler_passes: CompilerPassRecord[]
  execution_parameters: ReceiptExecutionParameters
  output_digest: ReceiptOutputDigest
  output_sha256: string
  legacy_v1_output_sha256: string
  legacy_v1_receipt_sha256: string
}

export interface EvidenceReceiptV2 extends EvidenceReceiptV2Preimage {
  receipt_id: string
  receipt_sha256: string
  signature: ReceiptSignatureBlock
  ledger_proof: ReceiptLedgerProof
}

/**
 * Reproducible binding of a receipt to the exact execution source tree.
 * `git_commit` alone is insufficient when the tree has uncommitted
 * modifications: `dirty_patch_sha256` is the SHA-256 of the canonical
 * `git diff` patch (LF-normalized), `dirty_file_count` the number of
 * modified/untracked entries it covers.
 */
export interface SourceSnapshot {
  git_commit: string
  dirty_patch_sha256: string
  dirty_file_count: number
}

export interface ReceiptVerificationExtensionV2 {
  schema_version: "dna-lang.provenance-extension.v2"
  local_window_verification?: CompositionalWindowReport | null
  cptp_channel_verification?: CptpEquivalenceVerdict | null
  target_backend?: HardwareFitnessBreakdown | null
  routing_depth?: RoutingDepthTelemetry | null
  source_snapshot?: SourceSnapshot | null
}

export interface EvidenceReceiptBundleV2 {
  bundle_version: "osiris.evidence-bundle.v2" | "osiris.evidence-bundle.v3"
  template_id: string | null
  source: string
  openqasm3: string
  receipt: EvidenceReceiptV2
  legacy_v1_receipt: ExecutionReceipt | null
  verification_extension?: ReceiptVerificationExtensionV2
  verification_extension_sha256?: string
}

export interface BuildReceiptV2Options {
  source: string
  templateId?: string | null
  executionMode?: "web-worker-ts" | "ui-thread-ts" | "osiris-cli-python"
  createdAt?: string
  compilerPasses?: CompilerPassRecord[]
  signature?: ReceiptSignatureBlock
  ledgerProof?: ReceiptLedgerProof
  verificationExtension?: Omit<ReceiptVerificationExtensionV2, "schema_version">
  /** G5 dual depth / routing / DD telemetry, attached to the verification extension. */
  routingDepth?: RoutingDepthTelemetry
  /** Extra execution parameters merged over the simulator defaults (trials, provider_job_id, ...). */
  executionOverrides?: Partial<ReceiptExecutionParameters>
}

// ── Legacy v1 Canonical Computation (Preserved Byte-for-Byte) ─────────────────

export function computeLegacyV1OutputSha256(
  counts: Record<string, number>,
  shots: number,
  seed: number,
  noise: NoiseConfig,
  numQubits: number,
  qasmSha256: string,
): string {
  const sortedCounts = Object.fromEntries(
    Object.entries(counts).sort((a, b) => a[0].localeCompare(b[0])),
  )
  const canonicalOutput = JSON.stringify({
    counts: sortedCounts,
    noise: {
      depolarizing1Q: noise.depolarizing1Q,
      depolarizing2Q: noise.depolarizing2Q,
      readoutError: noise.readoutError,
    },
    numQubits,
    qasmSha256,
    seed,
    shots,
  })
  return sha256Hex(canonicalOutput)
}

export function computeLegacyV1ReceiptSha256(params: {
  engine: string
  evidence_class: "SIMULATED"
  hardware: false
  output_sha256: string
  qasm_sha256: string
  seed: number
  shots: number
  source_sha256: string
  timestamp: string
}): string {
  const payload = JSON.stringify({
    engine: params.engine,
    evidence_class: params.evidence_class,
    hardware: params.hardware,
    output_sha256: params.output_sha256,
    qasm_sha256: params.qasm_sha256,
    seed: params.seed,
    shots: params.shots,
    source_sha256: params.source_sha256,
    timestamp: params.timestamp,
  })
  return sha256Hex(payload)
}

// ── Parity Expectation Helper ─────────────────────────────────────────────────

export function computeParityExpectation(counts: Record<string, number>, shots: number): number {
  if (shots <= 0) return 0
  let paritySum = 0
  for (const [bitstring, count] of Object.entries(counts)) {
    let ones = 0
    for (let i = 0; i < bitstring.length; i++) {
      if (bitstring.charCodeAt(i) === 0x31) ones++
    }
    const sign = ones % 2 === 0 ? 1 : -1
    paritySum += sign * count
  }
  return Number((paritySum / shots).toFixed(6))
}

// ── Extract Canonical Preimage from v2 Receipt ────────────────────────────────

export function extractReceiptV2Preimage(receipt: EvidenceReceiptV2): EvidenceReceiptV2Preimage {
  return {
    schema_version: receipt.schema_version,
    canonicalization: receipt.canonicalization,
    evidence_class: receipt.evidence_class,
    scientific_validity: receipt.scientific_validity,
    created_at: receipt.created_at,
    executor: receipt.executor,
    source_sha256: receipt.source_sha256,
    qasm_sha256: receipt.qasm_sha256,
    compiler_passes: receipt.compiler_passes,
    execution_parameters: receipt.execution_parameters,
    output_digest: receipt.output_digest,
    output_sha256: receipt.output_sha256,
    legacy_v1_output_sha256: receipt.legacy_v1_output_sha256,
    legacy_v1_receipt_sha256: receipt.legacy_v1_receipt_sha256,
  }
}

/**
 * Return the exact RFC 8785 (JCS) canonical JSON string for a v2 receipt's preimage.
 */
export function getReceiptV2CanonicalPreimageJson(receipt: EvidenceReceiptV2): string {
  return jcsCanonicalize(extractReceiptV2Preimage(receipt))
}

// ── Build v2 Evidence Receipt Bundle from SimulationResult ────────────────────

export function buildEvidenceReceiptV2(
  sim: SimulationResult,
  options: BuildReceiptV2Options,
): EvidenceReceiptBundleV2 {
  return buildSimulationReceipt(sim, options, false)
}

/** v3 names the two independent depolarizing channels. Never reuse a v2 signature or proof. */
export function buildEvidenceReceiptV3(
  sim: SimulationResult,
  options: Omit<BuildReceiptV2Options, "executionOverrides" | "signature" | "ledgerProof">,
): EvidenceReceiptBundleV2 {
  return buildSimulationReceipt(sim, {
    ...options, executionOverrides: undefined, signature: undefined, ledgerProof: undefined,
  }, true)
}

function buildSimulationReceipt(sim: SimulationResult, options: BuildReceiptV2Options, v3: boolean): EvidenceReceiptBundleV2 {
  const source = options.source
  const openqasm3 = sim.compile.openqasm3
  const sourceSha256 = sha256Hex(source)
  const qasmSha256 = sha256Hex(openqasm3)
  const createdAt = options.createdAt ?? sim.receipt?.timestamp ?? new Date().toISOString()

  const sortedBitstrings = Object.keys(sim.counts).sort()
  const sortedCounts: Record<string, number> = {}
  const sortedProbs: Record<string, number> = {}
  for (const bs of sortedBitstrings) {
    const c = sim.counts[bs] ?? 0
    sortedCounts[bs] = c
    sortedProbs[bs] = Number((c / sim.shots).toFixed(6))
  }

  const outputDigest: ReceiptOutputDigest = {
    counts: sortedCounts,
    probabilities: sortedProbs,
    entropy_bits: Number(sim.shannonEntropyBits.toFixed(6)),
    parity_expectation: computeParityExpectation(sortedCounts, sim.shots),
  }

  const outputSha256 = jcsSha256Hex(outputDigest)
  const legacyV1OutputSha256 = computeLegacyV1OutputSha256(
    sim.counts,
    sim.shots,
    sim.seed,
    sim.noise,
    sim.compile.numQubits,
    qasmSha256,
  )
  const engineId = sim.receipt?.engine ?? "dna-lang-ts-statevector/1.0"
  const legacyV1ReceiptSha256 = computeLegacyV1ReceiptSha256({
    engine: engineId,
    evidence_class: "SIMULATED",
    hardware: false,
    output_sha256: legacyV1OutputSha256,
    qasm_sha256: qasmSha256,
    seed: sim.seed,
    shots: sim.shots,
    source_sha256: sourceSha256,
    timestamp: createdAt,
  })

  const defaultPasses: CompilerPassRecord[] = [
    {
      name: "lower-to-openqasm3",
      order: 0,
      input_sha256: sourceSha256,
      output_sha256: qasmSha256,
      equivalence_status: "IDENTITY",
    },
  ]

  const preimage: EvidenceReceiptV2Preimage = {
    schema_version: v3 ? "osiris.evidence-receipt.v3" : "osiris.evidence-receipt.v2",
    canonicalization: "RFC-8785-JCS",
    evidence_class: "SIMULATED",
    scientific_validity: "NOT_ESTABLISHED_BY_RECEIPT",
    created_at: createdAt,
    executor: {
      engine: engineId === "STABILIZER_TABLEAU" ? engineId : "dna-lang-ts-statevector",
      version: "1.0.0",
      execution_mode: options.executionMode ?? "web-worker-ts",
      hardware: false,
      prng: "mulberry32-v1",
    },
    source_sha256: sourceSha256,
    qasm_sha256: qasmSha256,
    compiler_passes:
      options.compilerPasses && options.compilerPasses.length > 0
        ? options.compilerPasses
        : defaultPasses,
    execution_parameters: {
      num_qubits: sim.compile.numQubits,
      shots: sim.shots,
      seed: sim.seed,
      noise: v3 ? {
        depolarizing1Q: sim.noise.depolarizing1Q,
        depolarizing2Q: sim.noise.depolarizing2Q,
        readoutError: sim.noise.readoutError,
      } : {
        depolarizing: sim.noise.depolarizing1Q,
        dephasing: sim.noise.depolarizing2Q,
        readout: sim.noise.readoutError,
      },
      ...(options.executionOverrides ?? {}),
    },
    output_digest: outputDigest,
    output_sha256: outputSha256,
    legacy_v1_output_sha256: legacyV1OutputSha256,
    legacy_v1_receipt_sha256: legacyV1ReceiptSha256,
  }

  const receiptSha256 = jcsSha256Hex(preimage)
  const receiptId = `osiris-rcpt-v${v3 ? 3 : 2}-${receiptSha256.slice(0, 16)}`

  const receipt: EvidenceReceiptV2 = {
    ...preimage,
    receipt_id: receiptId,
    receipt_sha256: receiptSha256,
    signature: options.signature ?? {
      status: "UNSIGNED",
      algorithm: null,
      key_id: null,
      public_key_pem: null,
      signature_hex: null,
    },
    ledger_proof: options.ledgerProof ?? {
      status: "NOT_IN_LEDGER",
      ledger_id: null,
      sequence: null,
      entry_sha256: null,
      previous_entry_sha256: null,
    },
  }

  const extPayload: ReceiptVerificationExtensionV2 | undefined = options.verificationExtension
    ? {
        schema_version: "dna-lang.provenance-extension.v2",
        ...(options.verificationExtension.local_window_verification !== undefined
          ? { local_window_verification: options.verificationExtension.local_window_verification }
          : {}),
        ...(options.verificationExtension.cptp_channel_verification !== undefined
          ? { cptp_channel_verification: options.verificationExtension.cptp_channel_verification }
          : {}),
        ...(options.verificationExtension.target_backend !== undefined
          ? { target_backend: options.verificationExtension.target_backend }
          : {}),
        ...(options.verificationExtension.routing_depth !== undefined
          ? { routing_depth: options.verificationExtension.routing_depth }
          : {}),
        ...(options.verificationExtension.source_snapshot !== undefined
          ? { source_snapshot: options.verificationExtension.source_snapshot }
          : {}),
        ...(options.routingDepth !== undefined ? { routing_depth: options.routingDepth } : {}),
      }
    : options.routingDepth !== undefined
      ? {
          schema_version: "dna-lang.provenance-extension.v2",
          routing_depth: options.routingDepth,
        }
      : undefined
  const extSha = extPayload ? jcsSha256Hex(extPayload) : undefined

  return {
    bundle_version: v3 ? "osiris.evidence-bundle.v3" : "osiris.evidence-bundle.v2",
    template_id: options.templateId ?? null,
    source,
    openqasm3,
    receipt,
    legacy_v1_receipt: sim.receipt,
    ...(extPayload ? { verification_extension: extPayload, verification_extension_sha256: extSha } : {}),
  }
}

// ── 6-Dimension Independent Verification Report ───────────────────────────────

export type PayloadIntegrityState = "INTEGRITY_VERIFIED" | "DIGEST_MISMATCH" | "MALFORMED_PAYLOAD"
export type SignatureValidityState = "UNSIGNED" | "SIGNATURE_VALID" | "SIGNATURE_INVALID"
export type SignerTrustState = "NO_SIGNATURE" | "SIGNER_TRUSTED" | "SIGNER_UNTRUSTED"
export type LedgerInclusionState =
  | "NOT_IN_LEDGER"
  | "INCLUDED_VERIFIED"
  | "INCLUSION_UNVERIFIED"
  | "INCLUSION_MISMATCH"
export type HardwareProvenanceState = "SIMULATION_ONLY" | "HARDWARE_ATTESTED" | "HARDWARE_UNVERIFIED"

export interface ReceiptVerificationDimensions {
  payload_integrity: PayloadIntegrityState
  signature_validity: SignatureValidityState
  signer_trust: SignerTrustState
  ledger_inclusion: LedgerInclusionState
  execution_provenance: ReceiptEvidenceClass
  hardware_provenance: HardwareProvenanceState
}

export interface ReceiptFieldCheck {
  field: string
  expected: string
  computed: string
  match: boolean
}

export interface ReceiptVerificationReport {
  ok: boolean
  detected_version: "v3-rfc8785" | "v2-rfc8785" | "v1-legacy" | "unknown"
  dimensions: ReceiptVerificationDimensions
  checks: ReceiptFieldCheck[]
  errors: string[]
  canonical_preimage_json: string | null
  computed_receipt_sha256: string | null
  computed_output_sha256: string | null
  computed_source_sha256: string | null
  computed_qasm_sha256: string | null
  disclaimer: string
}

export interface TrustedSignerPolicyEntry {
  public_key_pem: string
  status?: "ACTIVE" | "REVOKED" | string
}

export type TrustedSignersInput =
  | Record<string, string | TrustedSignerPolicyEntry>
  | { signers: Record<string, string | TrustedSignerPolicyEntry> }

export interface VerifyLedgerEntryLike {
  schema_version?: string
  ledger_id: string
  sequence: number
  event_type: string
  request_id?: string
  idempotency_key?: string
  timestamp?: string
  previous_entry_sha256: string
  payload: Record<string, unknown>
  entry_sha256: string
}

export interface VerifyLedgerCheckpointLike {
  ledger_id?: string
  head_sequence?: number
  head_entry_sha256?: string
  entry_count?: number
}

export interface VerifyReceiptOptions {
  /** Optional map or trust policy bundle of trusted key_id -> public_key_pem / {public_key_pem, status} */
  trustedSigners?: TrustedSignersInput
  /** Optional custom Ed25519 signature verifier callback (used in Node / Python / WebCrypto) */
  verifyEd25519Signature?: (params: {
    messageUtf8: string
    signatureHex: string
    publicKeyPem: string
  }) => boolean
  /** Optional ledger lookup callback to verify `ledger_proof` against an active EvidenceLedger */
  verifyLedgerProof?: (proof: ReceiptLedgerProof, receiptSha256: string) => boolean
  /** Optional ordered ledger entries (e.g. parsed from capsule_ledger.jsonl) for direct hash-chain inclusion verification */
  ledgerEntries?: ReadonlyArray<VerifyLedgerEntryLike>
  /** Optional pinned ledger checkpoint to detect tail truncation */
  expectedLedgerCheckpoint?: VerifyLedgerCheckpointLike
}

function isSignerTrustedInPolicy(
  keyId: string | null | undefined,
  pubPem: string,
  trustedSigners: TrustedSignersInput | undefined,
): boolean {
  if (!keyId || !trustedSigners || !isPlainObj(trustedSigners)) return false
  const rawMap = isPlainObj((trustedSigners as Record<string, unknown>).signers)
    ? ((trustedSigners as Record<string, unknown>).signers as Record<string, unknown>)
    : (trustedSigners as Record<string, unknown>)
  const entry = rawMap[keyId]
  if (typeof entry === "string") {
    return entry.trim() === pubPem.trim()
  }
  if (isPlainObj(entry) && typeof entry.public_key_pem === "string") {
    const status = typeof entry.status === "string" ? entry.status.toUpperCase() : "ACTIVE"
    return status === "ACTIVE" && entry.public_key_pem.trim() === pubPem.trim()
  }
  return false
}

function verifyLedgerEntriesChainAndProof(
  entries: ReadonlyArray<VerifyLedgerEntryLike>,
  proof: ReceiptLedgerProof,
  expectedReceiptSha256: string,
  expectedOutputSha256: string,
  checkpoint?: VerifyLedgerCheckpointLike,
): boolean {
  if (!Array.isArray(entries) || entries.length === 0) return false
  const genesisPrev = "0000000000000000000000000000000000000000000000000000000000000000"
  const ledgerId = entries[0].ledger_id
  let prev = genesisPrev
  let found = false
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]
    if (!e || e.ledger_id !== ledgerId || e.sequence !== i || e.previous_entry_sha256 !== prev) {
      return false
    }
    const body: Record<string, unknown> = { ...e }
    delete body.entry_sha256
    if (jcsSha256Hex(body) !== e.entry_sha256) {
      return false
    }
    prev = e.entry_sha256
    if (
      e.entry_sha256 === proof.entry_sha256 &&
      e.event_type === "RECEIPT_INCLUDED" &&
      isPlainObj(e.payload) &&
      e.payload.receipt_sha256 === expectedReceiptSha256 &&
      (e.payload.output_sha256 === undefined || e.payload.output_sha256 === expectedOutputSha256) &&
      (proof.sequence === null || e.sequence === proof.sequence) &&
      (proof.previous_entry_sha256 === null || e.previous_entry_sha256 === proof.previous_entry_sha256)
    ) {
      found = true
    }
  }
  if (checkpoint) {
    if (typeof checkpoint.entry_count === "number" && entries.length < checkpoint.entry_count) return false
    if (typeof checkpoint.head_sequence === "number" && entries[entries.length - 1].sequence !== checkpoint.head_sequence) return false
    if (typeof checkpoint.head_entry_sha256 === "string" && entries[entries.length - 1].entry_sha256 !== checkpoint.head_entry_sha256) return false
  }
  return found
}

const HEX64 = /^[0-9a-f]{64}$/
const RECEIPT_DISCLAIMER =
  "Cryptographic receipt verification proves payload integrity and deterministic hash binding under RFC 8785 (JCS). It does not by itself establish external hardware execution or scientific validity."

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v)
}

/**
 * Fail-closed PHYSICAL_QPU release gate (audit G4/G5/G2).
 *
 * Returns a list of violations (empty = pass). Any receipt whose executor claims
 * `hardware: true` or whose `evidence_class` is `HARDWARE_VERIFIED` must carry:
 *   - shots >= MIN_HARDWARE_SHOTS, trials >= MIN_HARDWARE_TRIALS with a non-degenerate
 *     95% bootstrap CI and a permutation p-value in [0, 1] (statistical power, G4),
 *   - a provider job id and an explicit physical backend id (opaque aliases such as
 *     the BlueQubit "quantum" broker string are rejected, G2),
 *   - complete routing/depth/DD telemetry in the verification extension (G5),
 *   - consistent execution class: hardware flag and HARDWARE_VERIFIED class must
 *     agree (execution-class impersonation is rejected).
 * SIMULATED / MODELED / ESTIMATED receipts are exempt (backward compatible).
 */
export function validateHardwareReleaseRequirements(
  receipt: object,
  bundleExtension?: unknown,
): string[] {
  const violations: string[] = []
  const r = receipt as { evidence_class?: unknown; executor?: unknown; execution_parameters?: unknown }
  const executor = isPlainObj(r.executor) ? r.executor : {}
  const params = isPlainObj(r.execution_parameters) ? r.execution_parameters : {}
  const ext = isPlainObj(bundleExtension) ? bundleExtension : null
  const hwFlag = executor.hardware === true
  const hwClass = r.evidence_class === "HARDWARE_VERIFIED"
  if (!hwFlag && !hwClass) return violations
  if (hwFlag !== hwClass) {
    violations.push(
      "Execution-class mismatch: executor.hardware and evidence_class=HARDWARE_VERIFIED must agree (impersonation rejected).",
    )
  }
  const shots = params.shots
  if (typeof shots !== "number" || !Number.isSafeInteger(shots) || shots < MIN_HARDWARE_SHOTS) {
    violations.push(`PHYSICAL_QPU requires shots >= ${MIN_HARDWARE_SHOTS} (got ${String(shots)}).`)
  }
  const trials = params.trials
  if (typeof trials !== "number" || !Number.isSafeInteger(trials) || trials < MIN_HARDWARE_TRIALS) {
    violations.push(`PHYSICAL_QPU requires trials >= ${MIN_HARDWARE_TRIALS} (got ${String(trials)}).`)
  }
  const ci = params.bootstrap_ci95
  if (
    !Array.isArray(ci) ||
    ci.length !== 2 ||
    !Number.isFinite(ci[0]) ||
    !Number.isFinite(ci[1]) ||
    !(ci[1] > ci[0])
  ) {
    violations.push("PHYSICAL_QPU requires a non-degenerate bootstrap_ci95 [lower, upper] (non-zero trial variance).")
  }
  const p = params.permutation_p_value
  if (typeof p !== "number" || !(p >= 0 && p <= 1)) {
    violations.push("PHYSICAL_QPU requires permutation_p_value in [0, 1] against the matched baseline.")
  }
  const jobId = params.provider_job_id
  if (typeof jobId !== "string" || jobId.trim().length === 0) {
    violations.push("PHYSICAL_QPU requires provider_job_id (job & shot lineage, G3).")
  }
  const backendId = params.backend_id
  if (!isPhysicalBackendId(backendId)) {
    violations.push("PHYSICAL_QPU requires an explicit physical backend_id (opaque broker aliases rejected, G2).")
  }
  const rd = ext && isPlainObj(ext.routing_depth) ? ext.routing_depth : null
  if (!rd) {
    violations.push("PHYSICAL_QPU requires verification_extension.routing_depth telemetry (G5).")
  } else {
    for (const f of ["logical_depth", "physical_depth", "physical_2q_gates", "swap_count"] as const) {
      if (!Number.isSafeInteger(rd[f]) || (rd[f] as number) < 0) {
        violations.push(`routing_depth.${f} must be a non-negative safe integer.`)
      }
    }
    if (typeof rd.dd_sequence !== "string" || rd.dd_sequence.trim().length === 0) {
      violations.push("routing_depth.dd_sequence must be a non-empty string (use \"NONE\" when no DD was applied).")
    }
  }
  return violations
}

/**
 * Verify either a raw JSON string or parsed object representing an `EvidenceReceiptBundleV2`,
 * a standalone `EvidenceReceiptV2`, or a legacy v1 `ExecutionReceipt` bundle.
 */
export function verifyEvidenceReceiptBundle(
  input: string | unknown,
  options: VerifyReceiptOptions = {},
): ReceiptVerificationReport {
  const errors: string[] = []
  const checks: ReceiptFieldCheck[] = []

  let parsed: unknown = input
  if (typeof input === "string") {
    try {
      parsed = parseJsonStrict(input)
    } catch (err) {
      return {
        ok: false,
        detected_version: "unknown",
        dimensions: {
          payload_integrity: "MALFORMED_PAYLOAD",
          signature_validity: "UNSIGNED",
          signer_trust: "NO_SIGNATURE",
          ledger_inclusion: "NOT_IN_LEDGER",
          execution_provenance: "SIMULATED",
          hardware_provenance: "SIMULATION_ONLY",
        },
        checks: [],
        errors: [`Strict JSON parse failed: ${err instanceof Error ? err.message : String(err)}`],
        canonical_preimage_json: null,
        computed_receipt_sha256: null,
        computed_output_sha256: null,
        computed_source_sha256: null,
        computed_qasm_sha256: null,
        disclaimer: RECEIPT_DISCLAIMER,
      }
    }
  }

  if (!isPlainObj(parsed)) {
    return {
      ok: false,
      detected_version: "unknown",
      dimensions: {
        payload_integrity: "MALFORMED_PAYLOAD",
        signature_validity: "UNSIGNED",
        signer_trust: "NO_SIGNATURE",
        ledger_inclusion: "NOT_IN_LEDGER",
        execution_provenance: "SIMULATED",
        hardware_provenance: "SIMULATION_ONLY",
      },
      checks: [],
      errors: ["Receipt bundle must be a plain JSON object."],
      canonical_preimage_json: null,
      computed_receipt_sha256: null,
      computed_output_sha256: null,
      computed_source_sha256: null,
      computed_qasm_sha256: null,
      disclaimer: RECEIPT_DISCLAIMER,
    }
  }

  // Case A: Legacy v1 receipt or v1 bundle
  const maybeV1 =
    parsed.receipt_version === "1.0"
      ? parsed
      : isPlainObj(parsed.receipt) && parsed.receipt.receipt_version === "1.0"
        ? parsed.receipt
        : null

  if (maybeV1) {
    return verifyLegacyV1Object(parsed, maybeV1, checks, errors)
  }

  const knownSchema = (v: unknown) => v === "osiris.evidence-receipt.v2" || v === "osiris.evidence-receipt.v3"
  const bundleSource = typeof parsed.source === "string" ? parsed.source : null
  const bundleQasm = typeof parsed.openqasm3 === "string" ? parsed.openqasm3 : null
  const receiptObj =
    knownSchema(parsed.schema_version)
      ? parsed
      : isPlainObj(parsed.receipt) && knownSchema(parsed.receipt.schema_version)
        ? parsed.receipt
        : null

  if (!receiptObj) {
    return {
      ok: false,
      detected_version: "unknown",
      dimensions: {
        payload_integrity: "MALFORMED_PAYLOAD",
        signature_validity: "UNSIGNED",
        signer_trust: "NO_SIGNATURE",
        ledger_inclusion: "NOT_IN_LEDGER",
        execution_provenance: "SIMULATED",
        hardware_provenance: "SIMULATION_ONLY",
      },
      checks: [],
      errors: ['Unrecognized receipt schema_version (expected v3, v2 or legacy "1.0").'],
      canonical_preimage_json: null,
      computed_receipt_sha256: null,
      computed_output_sha256: null,
      computed_source_sha256: null,
      computed_qasm_sha256: null,
      disclaimer: RECEIPT_DISCLAIMER,
    }
  }

  // Validate required v2 structure
  if (
    receiptObj.canonicalization !== "RFC-8785-JCS" ||
    typeof receiptObj.source_sha256 !== "string" ||
    !HEX64.test(receiptObj.source_sha256) ||
    typeof receiptObj.qasm_sha256 !== "string" ||
    !HEX64.test(receiptObj.qasm_sha256) ||
    typeof receiptObj.output_sha256 !== "string" ||
    !HEX64.test(receiptObj.output_sha256) ||
    typeof receiptObj.receipt_sha256 !== "string" ||
    !HEX64.test(receiptObj.receipt_sha256) ||
    !isPlainObj(receiptObj.output_digest) ||
    !isPlainObj(receiptObj.execution_parameters) ||
    !isPlainObj(receiptObj.executor)
  ) {
    return {
      ok: false,
      detected_version: receiptObj.schema_version === "osiris.evidence-receipt.v3" ? "v3-rfc8785" : "v2-rfc8785",
      dimensions: {
        payload_integrity: "MALFORMED_PAYLOAD",
        signature_validity: "UNSIGNED",
        signer_trust: "NO_SIGNATURE",
        ledger_inclusion: "NOT_IN_LEDGER",
        execution_provenance: "SIMULATED",
        hardware_provenance: "SIMULATION_ONLY",
      },
      checks: [],
      errors: ["Receipt is missing required fields or contains invalid SHA-256 hex digests."],
      canonical_preimage_json: null,
      computed_receipt_sha256: null,
      computed_output_sha256: null,
      computed_source_sha256: null,
      computed_qasm_sha256: null,
      disclaimer: RECEIPT_DISCLAIMER,
    }
  }

  const typedReceipt = receiptObj as unknown as EvidenceReceiptV2
  const v3 = typedReceipt.schema_version === "osiris.evidence-receipt.v3"
  if (parsed.bundle_version !== undefined &&
      parsed.bundle_version !== (v3 ? "osiris.evidence-bundle.v3" : "osiris.evidence-bundle.v2")) {
    errors.push("Receipt and bundle versions disagree.")
  }
  const rawNoise: unknown = typedReceipt.execution_parameters.noise
  const keys = v3 ? ["depolarizing1Q", "depolarizing2Q", "readoutError"] : ["depolarizing", "dephasing", "readout"]
  const noiseValues = keys.map((key) => isPlainObj(rawNoise) ? rawNoise[key] : undefined)
  const validNoise = isPlainObj(rawNoise) && Object.keys(rawNoise).length === keys.length &&
    noiseValues.every((x) => typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 1)
  if (v3 && (!validNoise || typeof typedReceipt.legacy_v1_output_sha256 !== "string" ||
      !HEX64.test(typedReceipt.legacy_v1_output_sha256) || typedReceipt.executor.hardware !== false ||
      typedReceipt.evidence_class !== "SIMULATED")) {
    errors.push("Invalid v3 simulator evidence or noise channels.")
  }

  // 1. Source SHA-256 check (if source provided in bundle)
  let computedSourceSha256: string | null = null
  if (bundleSource !== null) {
    computedSourceSha256 = sha256Hex(bundleSource)
    const match = computedSourceSha256 === typedReceipt.source_sha256
    checks.push({
      field: "source_sha256",
      expected: typedReceipt.source_sha256,
      computed: computedSourceSha256,
      match,
    })
    if (!match) {
      errors.push(
        `source_sha256 mismatch: receipt claims ${typedReceipt.source_sha256}, computed ${computedSourceSha256}.`,
      )
    }
  }

  // 2. OpenQASM 3.0 SHA-256 check (and compiler lowering check if source is present)
  let computedQasmSha256: string | null = null
  if (bundleQasm !== null) {
    computedQasmSha256 = sha256Hex(bundleQasm)
    const match = computedQasmSha256 === typedReceipt.qasm_sha256
    checks.push({
      field: "qasm_sha256",
      expected: typedReceipt.qasm_sha256,
      computed: computedQasmSha256,
      match,
    })
    if (!match) {
      errors.push(
        `qasm_sha256 mismatch: receipt claims ${typedReceipt.qasm_sha256}, computed ${computedQasmSha256}.`,
      )
    }
  }

  if (bundleSource !== null && typedReceipt.compiler_passes.length === 1 && typedReceipt.compiler_passes[0].name === "lower-to-openqasm3") {
    const tableau = typedReceipt.executor.engine === "STABILIZER_TABLEAU"
    const recompiled = tableau ? compileLocalSource(bundleSource) : compileSource(bundleSource)
    if (tableau && !canUseTableau(recompiled)) errors.push("STABILIZER_TABLEAU requires Clifford input.")
    if (recompiled.ok) {
      const loweredMatch = recompiled.qasmSha256 === typedReceipt.qasm_sha256
      checks.push({
        field: "compiler_pass[0].output_sha256",
        expected: typedReceipt.qasm_sha256,
        computed: recompiled.qasmSha256,
        match: loweredMatch,
      })
      if (!loweredMatch) {
        errors.push(
          `Compiler pass lowering mismatch: compileSource produced qasm_sha256 ${recompiled.qasmSha256}, receipt claims ${typedReceipt.qasm_sha256}.`,
        )
      }
    }
  }

  // 2b. Polyqubit Carrier & QEC Ancilla Provenance check (Vazquez-Brennan 2026)
  const physCarriers = typedReceipt.execution_parameters.physical_carrier_count
  const logicalQubits = typedReceipt.execution_parameters.num_qubits
  if (physCarriers !== undefined) {
    const validCarriers =
      typeof physCarriers === "number" &&
      Number.isInteger(physCarriers) &&
      physCarriers >= 1 &&
      physCarriers <= logicalQubits
    checks.push({
      field: "execution_parameters.physical_carrier_count",
      expected: `1..${logicalQubits}`,
      computed: String(physCarriers),
      match: validCarriers,
    })
    if (!validCarriers) {
      errors.push(
        `Invalid physical_carrier_count (${String(physCarriers)}) for logical num_qubits (${logicalQubits}).`,
      )
    }
  }
  if (typedReceipt.execution_parameters.ancilla_carrier_isolation_verified === false) {
    checks.push({
      field: "execution_parameters.ancilla_carrier_isolation_verified",
      expected: "true",
      computed: "false",
      match: false,
    })
    errors.push(
      "Polyqubit QEC provenance violation: syndrome ancillas must reside on dedicated monoqubit carriers to prevent sequential fluorescence readout collapse.",
    )
  }

  // 3. Output digest JCS SHA-256 check + shot count sum check
  const countsObj = typedReceipt.output_digest.counts
  const claimedShots = typedReceipt.execution_parameters.shots
  if (!isPlainObj(countsObj)) {
    errors.push("output_digest.counts must be a plain object.")
  } else {
    let totalShots = 0
    for (const [bitstring, countVal] of Object.entries(countsObj)) {
      if (typeof countVal !== "number" || !Number.isInteger(countVal) || countVal < 0) {
        errors.push(`Invalid count for bitstring "${bitstring}": ${String(countVal)}`)
      } else {
        totalShots += countVal
      }
    }
    const shotsMatch = totalShots === claimedShots
    checks.push({
      field: "counts_shot_sum",
      expected: String(claimedShots),
      computed: String(totalShots),
      match: shotsMatch,
    })
    if (!shotsMatch) {
      errors.push(`Shot count sum mismatch: counts sum to ${totalShots}, execution_parameters.shots is ${claimedShots}.`)
    }
  }

  const computedOutputSha256 = jcsSha256Hex(typedReceipt.output_digest)
  const outputMatch = computedOutputSha256 === typedReceipt.output_sha256
  checks.push({
    field: "output_sha256",
    expected: typedReceipt.output_sha256,
    computed: computedOutputSha256,
    match: outputMatch,
  })
  if (!outputMatch) {
    errors.push(
      `output_sha256 mismatch: receipt claims ${typedReceipt.output_sha256}, JCS computed ${computedOutputSha256}.`,
    )
  }

  // 4. Legacy v1 cross-check
  if (
    typeof typedReceipt.legacy_v1_output_sha256 === "string" &&
    HEX64.test(typedReceipt.legacy_v1_output_sha256) &&
    isPlainObj(countsObj)
  ) {
    // In v2 the historical dephasing field stored the second depolarizing channel.
    if (!validNoise) errors.push("Noise does not match receipt version.")
    const noiseConfig: NoiseConfig = {
      depolarizing1Q: validNoise ? Number(noiseValues[0]) : 0,
      depolarizing2Q: validNoise ? Number(noiseValues[1]) : 0,
      readoutError: validNoise ? Number(noiseValues[2]) : 0,
    }
    const computedLegacyOut = computeLegacyV1OutputSha256(
      countsObj as Record<string, number>,
      typedReceipt.execution_parameters.shots,
      typedReceipt.execution_parameters.seed,
      noiseConfig,
      typedReceipt.execution_parameters.num_qubits,
      typedReceipt.qasm_sha256,
    )
    const legacyOutMatch = computedLegacyOut === typedReceipt.legacy_v1_output_sha256
    checks.push({
      field: "legacy_v1_output_sha256",
      expected: typedReceipt.legacy_v1_output_sha256,
      computed: computedLegacyOut,
      match: legacyOutMatch,
    })
    if (!legacyOutMatch) {
      errors.push(
        `legacy_v1_output_sha256 mismatch: receipt claims ${typedReceipt.legacy_v1_output_sha256}, computed ${computedLegacyOut}.`,
      )
    }
  }

  // 5. Canonical Preimage JCS SHA-256 check
  const preimage = extractReceiptV2Preimage(typedReceipt)
  const canonicalPreimageJson = jcsCanonicalize(preimage)
  const computedReceiptSha256 = sha256Hex(canonicalPreimageJson)
  const receiptMatch = computedReceiptSha256 === typedReceipt.receipt_sha256
  checks.push({
    field: "receipt_sha256",
    expected: typedReceipt.receipt_sha256,
    computed: computedReceiptSha256,
    match: receiptMatch,
  })
  if (!receiptMatch) {
    errors.push(
      `receipt_sha256 mismatch: receipt claims ${typedReceipt.receipt_sha256}, JCS preimage computed ${computedReceiptSha256}.`,
    )
  }

  // 5b. Optional RFC 8785 verification_extension sidecar digest + Merkle root check
  if (parsed.verification_extension !== undefined) {
    if (!isPlainObj(parsed.verification_extension)) {
      errors.push("verification_extension must be a plain object when present.")
    } else {
      const computedExtSha = jcsSha256Hex(parsed.verification_extension)
      const claimedExtSha =
        typeof parsed.verification_extension_sha256 === "string" ? parsed.verification_extension_sha256 : ""
      const extMatch = computedExtSha === claimedExtSha
      checks.push({
        field: "verification_extension_sha256",
        expected: claimedExtSha || "<missing>",
        computed: computedExtSha,
        match: extMatch,
      })
      if (!extMatch) {
        errors.push(
          `verification_extension_sha256 mismatch: bundle claims ${claimedExtSha || "<missing>"}, JCS computed ${computedExtSha}.`,
        )
      }
      const lw = parsed.verification_extension.local_window_verification
      if (isPlainObj(lw) && Array.isArray(lw.rewrite_certificates) && typeof lw.certificates_merkle_root === "string") {
        const computedMerkle = computeCertificatesMerkleRoot(
          lw.rewrite_certificates as unknown as CompositionalWindowReport["rewrite_certificates"],
        )
        const merkleMatch = computedMerkle === lw.certificates_merkle_root
        checks.push({
          field: "local_window_verification.certificates_merkle_root",
          expected: lw.certificates_merkle_root,
          computed: computedMerkle,
          match: merkleMatch,
        })
        if (!merkleMatch) {
          errors.push(
            `Local-window certificates Merkle root mismatch: claims ${lw.certificates_merkle_root}, computed ${computedMerkle}.`,
          )
        }
      }
    }
  }

  const payloadIntegrity: PayloadIntegrityState =
    errors.length === 0 ? "INTEGRITY_VERIFIED" : "DIGEST_MISMATCH"

  // 6. Signature & Signer Trust Dimensions
  let signatureValidity: SignatureValidityState = "UNSIGNED"
  let signerTrust: SignerTrustState = "NO_SIGNATURE"

  const sig = typedReceipt.signature
  if (sig && sig.status === "SIGNED") {
    if (
      sig.algorithm === "Ed25519" &&
      typeof sig.signature_hex === "string" &&
      typeof sig.public_key_pem === "string" &&
      options.verifyEd25519Signature
    ) {
      const valid = options.verifyEd25519Signature({
        messageUtf8: canonicalPreimageJson,
        signatureHex: sig.signature_hex,
        publicKeyPem: sig.public_key_pem,
      })
      signatureValidity = valid ? "SIGNATURE_VALID" : "SIGNATURE_INVALID"
      if (!valid) {
        errors.push("Ed25519 signature verification failed over canonical JCS preimage.")
      }
      if (valid && isSignerTrustedInPolicy(sig.key_id, sig.public_key_pem, options.trustedSigners)) {
        signerTrust = "SIGNER_TRUSTED"
      } else {
        signerTrust = "SIGNER_UNTRUSTED"
      }
    } else {
      signatureValidity = "SIGNATURE_INVALID"
      signerTrust = "SIGNER_UNTRUSTED"
      errors.push("Receipt claims status=SIGNED but signature metadata or verifier is missing.")
    }
  }

  // 7. Ledger Inclusion Dimension
  let ledgerInclusion: LedgerInclusionState = "NOT_IN_LEDGER"
  const proof = typedReceipt.ledger_proof
  if (proof && proof.status !== "NOT_IN_LEDGER") {
    const validProofShape =
      (proof.status === "LOCAL_LEDGER_INCLUDED" || proof.status === "REMOTE_LEDGER_INCLUDED") &&
      typeof proof.entry_sha256 === "string" &&
      HEX64.test(proof.entry_sha256) &&
      typeof proof.sequence === "number" &&
      Number.isInteger(proof.sequence) &&
      proof.sequence >= 0
    if (!validProofShape) {
      ledgerInclusion = "INCLUSION_MISMATCH"
      errors.push("Malformed ledger_proof attached to receipt.")
    } else if (options.verifyLedgerProof) {
      const included = options.verifyLedgerProof(proof, typedReceipt.receipt_sha256)
      ledgerInclusion = included ? "INCLUDED_VERIFIED" : "INCLUSION_MISMATCH"
      if (!included) {
        errors.push("Ledger inclusion proof did not match the active Evidence Ledger hash chain.")
      }
    } else if (options.ledgerEntries || options.expectedLedgerCheckpoint) {
      const included = verifyLedgerEntriesChainAndProof(
        options.ledgerEntries ?? [],
        proof,
        typedReceipt.receipt_sha256,
        typedReceipt.output_sha256,
        options.expectedLedgerCheckpoint,
      )
      // Caller-supplied, unsigned entries/checkpoint: a matching chain is consistent but not
      // authenticated, so it never reports INCLUDED_VERIFIED (parity with osiris-cli verify-receipt).
      ledgerInclusion = included ? "INCLUSION_UNVERIFIED" : "INCLUSION_MISMATCH"
      if (!included) {
        errors.push("Ledger inclusion proof did not match the active Evidence Ledger hash chain.")
      }
    } else {
      ledgerInclusion = "NOT_IN_LEDGER"
    }
  }

  // 8. Execution & Hardware Provenance Dimensions
  const executionProvenance: ReceiptEvidenceClass = typedReceipt.evidence_class
  const hardwareProvenance: HardwareProvenanceState =
    typedReceipt.executor.hardware &&
    typedReceipt.evidence_class === "HARDWARE_VERIFIED" &&
    signatureValidity === "SIGNATURE_VALID" &&
    signerTrust === "SIGNER_TRUSTED"
      ? "HARDWARE_ATTESTED"
      : typedReceipt.executor.hardware
        ? "HARDWARE_UNVERIFIED"
        : "SIMULATION_ONLY"

  // 9. Fail-closed PHYSICAL_QPU release requirements (G4 power + G5 depth/routing/DD lineage).
  // Any receipt claiming hardware execution must satisfy the full power/lineage gate;
  // SIMULATED receipts are exempt and keep their existing contract.
  const hardwareReleaseViolations = validateHardwareReleaseRequirements(typedReceipt, parsed.verification_extension)
  for (const v of hardwareReleaseViolations) errors.push(v)

  return {
    ok: payloadIntegrity === "INTEGRITY_VERIFIED" && signatureValidity !== "SIGNATURE_INVALID" && ledgerInclusion !== "INCLUSION_MISMATCH" && hardwareReleaseViolations.length === 0,
    detected_version: receiptObj.schema_version === "osiris.evidence-receipt.v3" ? "v3-rfc8785" : "v2-rfc8785",
    dimensions: {
      payload_integrity: payloadIntegrity,
      signature_validity: signatureValidity,
      signer_trust: signerTrust,
      ledger_inclusion: ledgerInclusion,
      execution_provenance: executionProvenance,
      hardware_provenance: hardwareProvenance,
    },
    checks,
    errors,
    canonical_preimage_json: canonicalPreimageJson,
    computed_receipt_sha256: computedReceiptSha256,
    computed_output_sha256: computedOutputSha256,
    computed_source_sha256: computedSourceSha256,
    computed_qasm_sha256: computedQasmSha256,
    disclaimer: RECEIPT_DISCLAIMER,
  }
}

function verifyLegacyV1Object(
  container: Record<string, unknown>,
  v1: Record<string, unknown>,
  checks: ReceiptFieldCheck[],
  errors: string[],
): ReceiptVerificationReport {
  const source = typeof container.source === "string" ? container.source : null
  const qasm = typeof container.openqasm3 === "string" ? container.openqasm3 : null
  const counts = isPlainObj(container.counts) ? (container.counts as Record<string, number>) : null

  const sourceSha = typeof v1.source_sha256 === "string" ? v1.source_sha256 : ""
  const qasmSha = typeof v1.qasm_sha256 === "string" ? v1.qasm_sha256 : ""
  const outSha = typeof v1.output_sha256 === "string" ? v1.output_sha256 : ""
  const rcptSha = typeof v1.receipt_sha256 === "string" ? v1.receipt_sha256 : ""
  const shots = typeof v1.shots === "number" ? v1.shots : 0
  const seed = typeof v1.seed === "number" ? v1.seed : 0
  const timestamp = typeof v1.timestamp === "string" ? v1.timestamp : ""
  const engine = typeof v1.engine === "string" ? v1.engine : "dna-lang-ts-statevector/1.0"
  const noise = isPlainObj(v1.noise)
    ? {
        depolarizing1Q: Number(v1.noise.depolarizing1Q ?? 0),
        depolarizing2Q: Number(v1.noise.depolarizing2Q ?? 0),
        readoutError: Number(v1.noise.readoutError ?? 0),
      }
    : { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 }

  let computedSourceSha: string | null = null
  if (source !== null) {
    computedSourceSha = sha256Hex(source)
    const match = computedSourceSha === sourceSha
    checks.push({ field: "source_sha256", expected: sourceSha, computed: computedSourceSha, match })
    if (!match) errors.push("Legacy v1 source_sha256 mismatch.")
  }

  let computedQasmSha: string | null = null
  if (qasm !== null) {
    computedQasmSha = sha256Hex(qasm)
    const match = computedQasmSha === qasmSha
    checks.push({ field: "qasm_sha256", expected: qasmSha, computed: computedQasmSha, match })
    if (!match) errors.push("Legacy v1 qasm_sha256 mismatch.")
  }

  const numQubits = typeof container.numQubits === "number"
    ? container.numQubits
    : counts && Object.keys(counts).length > 0
      ? Object.keys(counts)[0].length
      : 0

  let computedOutSha: string | null = null
  if (counts !== null && numQubits > 0 && qasmSha) {
    computedOutSha = computeLegacyV1OutputSha256(counts, shots, seed, noise, numQubits, qasmSha)
    const match = computedOutSha === outSha
    checks.push({ field: "output_sha256", expected: outSha, computed: computedOutSha, match })
    if (!match) errors.push("Legacy v1 output_sha256 mismatch.")
  }

  const computedRcptSha = computeLegacyV1ReceiptSha256({
    engine,
    evidence_class: "SIMULATED",
    hardware: false,
    output_sha256: outSha,
    qasm_sha256: qasmSha,
    seed,
    shots,
    source_sha256: sourceSha,
    timestamp,
  })
  const rcptMatch = computedRcptSha === rcptSha
  checks.push({ field: "receipt_sha256", expected: rcptSha, computed: computedRcptSha, match: rcptMatch })
  if (!rcptMatch) errors.push("Legacy v1 receipt_sha256 mismatch.")

  return {
    ok: errors.length === 0,
    detected_version: "v1-legacy",
    dimensions: {
      payload_integrity: errors.length === 0 ? "INTEGRITY_VERIFIED" : "DIGEST_MISMATCH",
      signature_validity: "UNSIGNED",
      signer_trust: "NO_SIGNATURE",
      ledger_inclusion: "NOT_IN_LEDGER",
      execution_provenance: "SIMULATED",
      hardware_provenance: "SIMULATION_ONLY",
    },
    checks,
    errors,
    canonical_preimage_json: null,
    computed_receipt_sha256: computedRcptSha,
    computed_output_sha256: computedOutSha,
    computed_source_sha256: computedSourceSha,
    computed_qasm_sha256: computedQasmSha,
    disclaimer: RECEIPT_DISCLAIMER,
  }
}
