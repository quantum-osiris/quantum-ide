import { jcsCanonicalize, jcsSha256Hex } from "../osiris/jcs.ts"
import { GENESIS_PREV_HASH } from "../osiris/evidence-ledger.ts"
import {
  type ExecutionReceiptV2Submission as Submission,
  type ExecutionReceiptV2Row,
  validateReceiptSubmissionIntegrity,
} from "../osiris/research-execution-status.ts"
import { StorageError, type SqlClient } from "./database.ts"

export async function readReceipts(tx: SqlClient, org: string): Promise<ExecutionReceiptV2Row[]> {
  const result = await tx.query(
    `select payload_jcs, created_at from qal.execution_receipts
    where org_id=$1 order by ledger_sequence desc,receipt_id limit 25`,
    [org],
  )
  return result.rows.map((row) => {
    const r: Submission = JSON.parse(row.payload_jcs)
    return {
      receipt_id: r.receiptId,
      org_id: r.orgId,
      workspace_id: r.workspaceId ?? null,
      node_id: r.nodeId,
      capsule_sha256: r.capsuleSha256,
      receipt_sha256: r.receiptSha256,
      source_sha256: r.sourceSha256,
      qasm_sha256: r.qasmSha256,
      output_sha256: r.outputSha256,
      evidence_class: r.evidenceClass,
      signature_status: r.signatureStatus,
      signer_key_id: r.signerKeyId ?? null,
      ledger_sequence: r.ledgerSequence,
      entry_sha256: r.entrySha256,
      previous_entry_sha256: r.previousEntrySha256,
      receipt_json: r.receiptJson,
      created_at: new Date(row.created_at).toISOString(),
    }
  })
}

export async function recordReceipt(tx: SqlClient, r: Submission) {
  const integrity = validateReceiptSubmissionIntegrity(r)
  if (!integrity.ok) throw new StorageError(integrity.code, 422)
  // A client-supplied hash or signer ID is not independent evidence.
  if (r.evidenceClass === "HARDWARE_VERIFIED" || r.signatureStatus === "SIGNED")
    throw new StorageError("TRUSTED_RECORDER_REQUIRED", 403)
  if (!Number.isSafeInteger(r.ledgerSequence)) throw new StorageError("INVALID_SEQUENCE", 400)
  const payload = jcsCanonicalize(r)
  await tx.query("select pg_advisory_xact_lock(hashtextextended($1,3))", [r.orgId.toLowerCase()])
  const { rows } = await tx.query(
    "select payload_jcs from qal.execution_receipts where org_id=$1 and receipt_id=$2",
    [r.orgId, r.receiptId],
  )
  if (rows.length) {
    if (rows[0].payload_jcs !== payload) throw new StorageError("CONFLICT_TAMPER", 409)
    return "IDEMPOTENT_REPLAY"
  }
  const last = (
    await tx.query(
      `select ledger_sequence,payload_jcs::jsonb->>'entrySha256' as hash
    from qal.execution_receipts where org_id=$1 order by ledger_sequence desc limit 1`,
      [r.orgId],
    )
  ).rows[0]
  if (
    (last ? Number(last.ledger_sequence) + 1 !== r.ledgerSequence : r.ledgerSequence > 1) ||
    r.previousEntrySha256 !== (last?.hash ?? GENESIS_PREV_HASH)
  )
    throw new StorageError("STALE_LEDGER_HEAD", 409)
  const preimage = { ...r.receiptJson }
  if (jcsSha256Hex(preimage) !== r.receiptSha256) delete preimage.receipt_sha256
  await tx.query(
    `insert into qal.execution_receipts
    (org_id,receipt_id,created_by,ledger_sequence,receipt_sha256,payload_jcs,receipt_preimage)
    values($1,$2,qal.actor(),$3,$4,$5,$6)`,
    [r.orgId, r.receiptId, r.ledgerSequence, r.receiptSha256, payload, jcsCanonicalize(preimage)],
  )
  return "INSERTED"
}
