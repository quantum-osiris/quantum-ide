/**
 * Append-Only Hash-Chained Evidence Ledger (`osiris.evidence-ledger.v1`).
 *
 * Complements `lib/osiris/run-ledger.ts` (Supabase reservation state machine) and
 * `lib/osiris/pqa-verify.ts` (`/api/pqa/verify` chain membership verifier) with a
 * deterministic RFC 8785 (JCS) hash-chained execution & receipt ledger that works
 * identically in the browser (offline session ledger), Web Worker, Node tests, and
 * the OSIRIS CLI reference handler.
 *
 * Security & Integrity invariants:
 * 1. Every entry's `entry_sha256` is the SHA-256 of its RFC 8785 (JCS) preimage
 *    including `previous_entry_sha256` and contiguous `sequence` (0..N-1).
 * 2. Genesis entry (`sequence === 0`) binds `previous_entry_sha256 = "0".repeat(64)`.
 * 3. Execution intent is recorded BEFORE execution starts (`EXECUTION_INTENT`).
 * 4. Duplicate `idempotency_key` submissions with different `request_sha256` fail closed (`CONFLICT`);
 *    submissions with identical `request_sha256` that already reached a terminal state return `REPLAY`.
 * 5. `verifyLedgerChain` detects any payload mutation, hash-link break, sequence gap, or
 *    tail truncation relative to an externally pinned `LedgerCheckpoint`.
 */

import { jcsSha256Hex } from "./jcs.ts"
import type { EvidenceReceiptV2, ReceiptLedgerProof } from "../quantum/evidence-receipt.ts"

export const GENESIS_PREV_HASH = "0000000000000000000000000000000000000000000000000000000000000000"

export type EvidenceLedgerEventType =
  | "EXECUTION_INTENT"
  | "AUTH_DISPOSITION"
  | "EXECUTION_START"
  | "RESULT_COMPLETED"
  | "RESULT_FAILED"
  | "RESULT_CANCELLED"
  | "RECEIPT_INCLUDED"

export interface EvidenceLedgerEntryPreimage {
  schema_version: "osiris.evidence-ledger-entry.v1"
  ledger_id: string
  sequence: number
  event_type: EvidenceLedgerEventType
  request_id: string
  idempotency_key: string
  timestamp: string
  previous_entry_sha256: string
  payload: Record<string, unknown>
}

export interface EvidenceLedgerEntry extends EvidenceLedgerEntryPreimage {
  entry_sha256: string
}

export interface LedgerCheckpoint {
  ledger_id: string
  head_sequence: number
  head_entry_sha256: string
  entry_count: number
}

export interface LedgerVerificationResult {
  ok: boolean
  entry_count: number
  head_sequence: number | null
  head_entry_sha256: string | null
  failed_sequence: number | null
  error: string | null
}

export type IntentReservationOutcome =
  | { kind: "RESERVED"; entry: EvidenceLedgerEntry }
  | { kind: "REPLAY"; entry: EvidenceLedgerEntry; terminal_receipt_sha256: string | null }
  | { kind: "IN_PROGRESS"; entry: EvidenceLedgerEntry }
  | { kind: "CONFLICT"; error: string }

export function extractLedgerEntryPreimage(entry: EvidenceLedgerEntry): EvidenceLedgerEntryPreimage {
  return {
    schema_version: entry.schema_version,
    ledger_id: entry.ledger_id,
    sequence: entry.sequence,
    event_type: entry.event_type,
    request_id: entry.request_id,
    idempotency_key: entry.idempotency_key,
    timestamp: entry.timestamp,
    previous_entry_sha256: entry.previous_entry_sha256,
    payload: entry.payload,
  }
}

export function computeLedgerEntrySha256(preimage: EvidenceLedgerEntryPreimage): string {
  return jcsSha256Hex(preimage)
}

/**
 * Verify an entire ordered list of ledger entries and optionally check against a pinned checkpoint
 * to detect truncation or rollback attacks.
 */
export function verifyLedgerChain(
  entries: ReadonlyArray<EvidenceLedgerEntry>,
  expectedCheckpoint?: LedgerCheckpoint,
): LedgerVerificationResult {
  if (entries.length === 0) {
    if (expectedCheckpoint && expectedCheckpoint.entry_count > 0) {
      return {
        ok: false,
        entry_count: 0,
        head_sequence: null,
        head_entry_sha256: null,
        failed_sequence: 0,
        error: `Ledger truncation detected: expected ${expectedCheckpoint.entry_count} entries at checkpoint, found 0.`,
      }
    }
    return {
      ok: true,
      entry_count: 0,
      head_sequence: null,
      head_entry_sha256: null,
      failed_sequence: null,
      error: null,
    }
  }

  const ledgerId = entries[0].ledger_id
  let expectedPrevHash = GENESIS_PREV_HASH

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (entry.ledger_id !== ledgerId) {
      return {
        ok: false,
        entry_count: entries.length,
        head_sequence: entry.sequence,
        head_entry_sha256: entry.entry_sha256,
        failed_sequence: i,
        error: `Entry ${i} has mismatched ledger_id "${entry.ledger_id}" (expected "${ledgerId}").`,
      }
    }
    if (entry.sequence !== i) {
      return {
        ok: false,
        entry_count: entries.length,
        head_sequence: entry.sequence,
        head_entry_sha256: entry.entry_sha256,
        failed_sequence: i,
        error: `Non-contiguous sequence at index ${i}: found sequence ${entry.sequence}.`,
      }
    }
    if (entry.previous_entry_sha256 !== expectedPrevHash) {
      return {
        ok: false,
        entry_count: entries.length,
        head_sequence: entry.sequence,
        head_entry_sha256: entry.entry_sha256,
        failed_sequence: i,
        error: `Broken hash chain at sequence ${i}: previous_entry_sha256 is ${entry.previous_entry_sha256}, expected ${expectedPrevHash}.`,
      }
    }

    const preimage = extractLedgerEntryPreimage(entry)
    const computedSha = computeLedgerEntrySha256(preimage)
    if (computedSha !== entry.entry_sha256) {
      return {
        ok: false,
        entry_count: entries.length,
        head_sequence: entry.sequence,
        head_entry_sha256: entry.entry_sha256,
        failed_sequence: i,
        error: `Tampered ledger entry at sequence ${i}: entry_sha256 is ${entry.entry_sha256}, JCS computed ${computedSha}.`,
      }
    }

    expectedPrevHash = entry.entry_sha256
  }

  const head = entries[entries.length - 1]
  if (expectedCheckpoint) {
    if (entries.length < expectedCheckpoint.entry_count) {
      return {
        ok: false,
        entry_count: entries.length,
        head_sequence: head.sequence,
        head_entry_sha256: head.entry_sha256,
        failed_sequence: head.sequence,
        error: `Ledger truncation detected: chain has ${entries.length} entries, checkpoint requires at least ${expectedCheckpoint.entry_count}.`,
      }
    }
    const checkpointEntry = entries[expectedCheckpoint.head_sequence]
    if (!checkpointEntry || checkpointEntry.entry_sha256 !== expectedCheckpoint.head_entry_sha256) {
      return {
        ok: false,
        entry_count: entries.length,
        head_sequence: head.sequence,
        head_entry_sha256: head.entry_sha256,
        failed_sequence: expectedCheckpoint.head_sequence,
        error: `Ledger fork/rollback detected at checkpoint sequence ${expectedCheckpoint.head_sequence}: expected ${expectedCheckpoint.head_entry_sha256}.`,
      }
    }
  }

  return {
    ok: true,
    entry_count: entries.length,
    head_sequence: head.sequence,
    head_entry_sha256: head.entry_sha256,
    failed_sequence: null,
    error: null,
  }
}

/**
 * Append-only in-memory / serializable Evidence Ledger instance.
 */
export class EvidenceLedger {
  readonly ledgerId: string
  private readonly entries: EvidenceLedgerEntry[] = []
  private readonly intentByKey = new Map<
    string,
    { requestSha256: string; requestId: string; intentEntry: EvidenceLedgerEntry; terminalReceiptSha256: string | null; isTerminal: boolean }
  >()

  constructor(ledgerId = "osiris-local-ledger-v1") {
    this.ledgerId = ledgerId
  }

  getEntries(): ReadonlyArray<EvidenceLedgerEntry> {
    return this.entries.slice()
  }

  getCheckpoint(): LedgerCheckpoint {
    const head = this.entries[this.entries.length - 1]
    return {
      ledger_id: this.ledgerId,
      head_sequence: head ? head.sequence : -1,
      head_entry_sha256: head ? head.entry_sha256 : GENESIS_PREV_HASH,
      entry_count: this.entries.length,
    }
  }

  private appendEntry(
    eventType: EvidenceLedgerEventType,
    requestId: string,
    idempotencyKey: string,
    payload: Record<string, unknown>,
    timestamp = new Date().toISOString(),
  ): EvidenceLedgerEntry {
    const sequence = this.entries.length
    const prevHash = sequence === 0 ? GENESIS_PREV_HASH : this.entries[sequence - 1].entry_sha256
    const preimage: EvidenceLedgerEntryPreimage = {
      schema_version: "osiris.evidence-ledger-entry.v1",
      ledger_id: this.ledgerId,
      sequence,
      event_type: eventType,
      request_id: requestId,
      idempotency_key: idempotencyKey,
      timestamp,
      previous_entry_sha256: prevHash,
      payload,
    }
    const entrySha256 = computeLedgerEntrySha256(preimage)
    const entry: EvidenceLedgerEntry = {
      ...preimage,
      entry_sha256: entrySha256,
    }
    this.entries.push(entry)
    return entry
  }

  /**
   * Record execution intent before dispatching or running a simulation/capsule.
   * Prevents duplicate execution for the same `idempotencyKey`.
   */
  recordExecutionIntent(params: {
    requestId: string
    idempotencyKey: string
    requestSha256: string
    sourceSha256: string
    qasmSha256: string
    target: string
    hardware: boolean
    timestamp?: string
  }): IntentReservationOutcome {
    const existing = this.intentByKey.get(params.idempotencyKey)
    if (existing) {
      if (existing.requestSha256 !== params.requestSha256) {
        return {
          kind: "CONFLICT",
          error: `Idempotency key "${params.idempotencyKey}" is already bound to request_sha256 ${existing.requestSha256} (got ${params.requestSha256}).`,
        }
      }
      if (existing.isTerminal) {
        return {
          kind: "REPLAY",
          entry: existing.intentEntry,
          terminal_receipt_sha256: existing.terminalReceiptSha256,
        }
      }
      return {
        kind: "IN_PROGRESS",
        entry: existing.intentEntry,
      }
    }

    const entry = this.appendEntry(
      "EXECUTION_INTENT",
      params.requestId,
      params.idempotencyKey,
      {
        request_sha256: params.requestSha256,
        source_sha256: params.sourceSha256,
        qasm_sha256: params.qasmSha256,
        target: params.target,
        hardware: params.hardware,
      },
      params.timestamp,
    )

    this.intentByKey.set(params.idempotencyKey, {
      requestSha256: params.requestSha256,
      requestId: params.requestId,
      intentEntry: entry,
      terminalReceiptSha256: null,
      isTerminal: false,
    })

    return { kind: "RESERVED", entry }
  }

  recordAuthDisposition(params: {
    requestId: string
    idempotencyKey: string
    allowed: boolean
    scope: string
    signerStatus: string
    reason: string
    timestamp?: string
  }): EvidenceLedgerEntry {
    const entry = this.appendEntry(
      "AUTH_DISPOSITION",
      params.requestId,
      params.idempotencyKey,
      {
        allowed: params.allowed,
        scope: params.scope,
        signer_status: params.signerStatus,
        reason: params.reason,
      },
      params.timestamp,
    )
    if (!params.allowed) {
      const tracked = this.intentByKey.get(params.idempotencyKey)
      if (tracked) tracked.isTerminal = true
    }
    return entry
  }

  recordExecutionStart(params: {
    requestId: string
    idempotencyKey: string
    executor: string
    executionMode: string
    timestamp?: string
  }): EvidenceLedgerEntry {
    return this.appendEntry(
      "EXECUTION_START",
      params.requestId,
      params.idempotencyKey,
      {
        executor: params.executor,
        execution_mode: params.executionMode,
      },
      params.timestamp,
    )
  }

  recordTerminalOutcome(params: {
    requestId: string
    idempotencyKey: string
    status: "COMPLETED" | "FAILED" | "CANCELLED"
    outputSha256: string | null
    errorCode: string | null
    timestamp?: string
  }): EvidenceLedgerEntry {
    const eventType: EvidenceLedgerEventType =
      params.status === "COMPLETED"
        ? "RESULT_COMPLETED"
        : params.status === "CANCELLED"
          ? "RESULT_CANCELLED"
          : "RESULT_FAILED"

    const entry = this.appendEntry(
      eventType,
      params.requestId,
      params.idempotencyKey,
      {
        status: params.status,
        output_sha256: params.outputSha256,
        error_code: params.errorCode,
      },
      params.timestamp,
    )
    const tracked = this.intentByKey.get(params.idempotencyKey)
    if (tracked) {
      tracked.isTerminal = true
    }
    return entry
  }

  /**
   * Append a `RECEIPT_INCLUDED` entry binding an `EvidenceReceiptV2` into the hash chain,
   * and return the resulting `ReceiptLedgerProof`.
   */
  includeReceipt(
    receipt: EvidenceReceiptV2,
    params: {
      requestId: string
      idempotencyKey: string
      timestamp?: string
    },
  ): { entry: EvidenceLedgerEntry; proof: ReceiptLedgerProof } {
    const entry = this.appendEntry(
      "RECEIPT_INCLUDED",
      params.requestId,
      params.idempotencyKey,
      {
        receipt_id: receipt.receipt_id,
        receipt_sha256: receipt.receipt_sha256,
        source_sha256: receipt.source_sha256,
        qasm_sha256: receipt.qasm_sha256,
        output_sha256: receipt.output_sha256,
        evidence_class: receipt.evidence_class,
      },
      params.timestamp ?? receipt.created_at,
    )

    const tracked = this.intentByKey.get(params.idempotencyKey)
    if (tracked) {
      tracked.isTerminal = true
      tracked.terminalReceiptSha256 = receipt.receipt_sha256
    }

    const proof: ReceiptLedgerProof = {
      status: "LOCAL_LEDGER_INCLUDED",
      ledger_id: this.ledgerId,
      sequence: entry.sequence,
      entry_sha256: entry.entry_sha256,
      previous_entry_sha256: entry.previous_entry_sha256,
    }
    return { entry, proof }
  }

  /**
   * Verify that a `ReceiptLedgerProof` corresponds to an authentic `RECEIPT_INCLUDED` entry
   * in this ledger and that the entire ledger hash chain up to the current head is intact.
   */
  verifyReceiptInclusion(proof: ReceiptLedgerProof, expectedReceiptSha256: string): boolean {
    if (
      proof.status === "NOT_IN_LEDGER" ||
      proof.ledger_id !== this.ledgerId ||
      typeof proof.sequence !== "number" ||
      proof.sequence < 0 ||
      proof.sequence >= this.entries.length
    ) {
      return false
    }
    const chainCheck = verifyLedgerChain(this.entries)
    if (!chainCheck.ok) return false

    const entry = this.entries[proof.sequence]
    if (!entry) return false
    if (
      entry.event_type !== "RECEIPT_INCLUDED" ||
      entry.entry_sha256 !== proof.entry_sha256 ||
      entry.previous_entry_sha256 !== proof.previous_entry_sha256
    ) {
      return false
    }
    return entry.payload.receipt_sha256 === expectedReceiptSha256
  }
}
