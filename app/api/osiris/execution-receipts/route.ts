import { NextResponse, type NextRequest } from "next/server"
import { signedIn, principal, storageFailure, workspace } from "@/lib/neon/identity"
import { transact } from "@/lib/neon/database"
import { readReceipts, recordReceipt } from "@/lib/neon/receipts"
import { readExecutionSummary, saveExecutionReceipt } from "@/lib/neon/execution"
import { limitedJson } from "@/lib/horus/limited-json"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import {
  ExecutionReceiptV2SubmissionSchema,
  buildQuantumAgentLabExecutionSummary,
  classifyReceiptIdempotency,
  validateReceiptSubmissionIntegrity,
  type BenchmarkRunSummaryRow,
  type ExecutionReceiptV2Row,
  type SubstrateNodeSummaryRow,
} from "@/lib/osiris/research-execution-status"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 131_072
const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

export async function GET(request: NextRequest) {
  const auth = await signedIn(request, false).catch(storageFailure)
  if (auth instanceof Response) return auth
  const { user } = auth

  const url = new URL(request.url)
  const orgId = url.searchParams.get("orgId") ?? ""
  if (!UUID_RE.test(orgId)) {
    return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
  }

  const useNeon = process.env.FF_NEON_RECEIPTS === "1"
  if (auth.via === "neon") {
    if (url.searchParams.getAll("orgId").length !== 1) return jsonNoStore({ error: "Ambiguous organization" }, 400)
    if (!useNeon) return jsonNoStore({ error: "NEON_RECEIPTS_DISABLED" }, 503)
    try {
      const actor = await principal(null, user.id, orgId)
      const summary = await transact(actor, tx => readExecutionSummary(tx, orgId))
      return jsonNoStore({ ok: true, summary })
    } catch (error) { return storageFailure(error) }
  }
  const { supabase } = auth
  let neonRows: ExecutionReceiptV2Row[] | undefined
  if (useNeon) {
    try {
      const actor = await principal(supabase, user.id, orgId)
      neonRows = await transact(actor, tx => readReceipts(tx, orgId))
    } catch (error) { return storageFailure(error) }
  }
  const [receiptsRes, benchmarksRes, nodesRes] = await Promise.all([
    neonRows ? {data:neonRows,error:null} : supabase
      .from("execution_receipts_v2")
      .select(
        "receipt_id, org_id, workspace_id, node_id, capsule_sha256, receipt_sha256, source_sha256, qasm_sha256, output_sha256, evidence_class, signature_status, signer_key_id, ledger_sequence, entry_sha256, previous_entry_sha256, receipt_json, created_at",
      )
      .eq("org_id", orgId)
      .order("ledger_sequence", { ascending: false })
      .limit(25),
    supabase
      .from("benchmark_runs")
      .select("id, title, source_sha256, shots, backends, evidence_class, created_at")
      .eq("org_id", orgId)
      .order("created_at", { ascending: false })
      .limit(25),
    supabase
      .from("substrate_nodes")
      .select("node_id, substrate_role, display_name, status, last_heartbeat_at")
      .eq("org_id", orgId)
      .order("last_heartbeat_at", { ascending: false })
      .limit(10),
  ])

  if (receiptsRes.error || benchmarksRes.error || nodesRes.error) {
    return jsonNoStore(
      {
        error: "Failed to query research execution tables",
        detail:
          receiptsRes.error?.message ??
          benchmarksRes.error?.message ??
          nodesRes.error?.message ??
          "Unknown database error",
      },
      500,
    )
  }

  const summary = buildQuantumAgentLabExecutionSummary({
    orgId,
    receipts: (receiptsRes.data ?? []) as ExecutionReceiptV2Row[],
    benchmarks: (benchmarksRes.data ?? []) as BenchmarkRunSummaryRow[],
    nodes: (nodesRes.data ?? []) as SubstrateNodeSummaryRow[],
  })

  return jsonNoStore({ ok: true, summary })
}

export async function POST(request: NextRequest) {
  let body: unknown
  try {
    body = await limitedJson(request, MAX_BODY_BYTES)
  } catch (error) {
    if (error instanceof RangeError) return jsonNoStore({ error: "Payload too large" }, 413)
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  const parsed = ExecutionReceiptV2SubmissionSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore(
      { error: "Invalid execution receipt v2 payload", details: parsed.error.flatten() },
      400,
    )
  }

  const integrity = validateReceiptSubmissionIntegrity(parsed.data)
  if (!integrity.ok) {
    return jsonNoStore(
      { error: integrity.error, error_code: integrity.code },
      422,
    )
  }

  const auth = await signedIn(request, false).catch(storageFailure)
  if (auth instanceof Response) return auth
  const { user } = auth

  const useNeon = process.env.FF_NEON_RECEIPTS === "1"
  if (useNeon) {
    try {
      const r = parsed.data
      const actor = await principal(auth.supabase, user.id, r.orgId, true)
      if (auth.via === "supabase" && r.workspaceId) await workspace(auth.supabase, r.orgId, r.workspaceId)
      const disposition = await transact(actor, tx => auth.via === "neon"
        ? saveExecutionReceipt(tx, r) : recordReceipt(tx, r))
      return jsonNoStore({ ok: true, disposition, receiptId: r.receiptId, receiptSha256: r.receiptSha256 },
        disposition === "INSERTED" ? 201 : 200)
    } catch (error) { return storageFailure(error) }
  }
  if (auth.via === "neon") return jsonNoStore({ error: "NEON_RECEIPTS_DISABLED" }, 503)

  const { supabase } = auth
  const { data: existing, error: lookupError } = await supabase
    .from("execution_receipts_v2")
    .select(
      "receipt_id, org_id, workspace_id, node_id, capsule_sha256, receipt_sha256, source_sha256, qasm_sha256, output_sha256, evidence_class, signature_status, signer_key_id, ledger_sequence, entry_sha256, previous_entry_sha256, receipt_json, created_at",
    )
    .eq("receipt_id", parsed.data.receiptId)
    .maybeSingle()

  if (lookupError) {
    return jsonNoStore({ error: "Receipt lookup failed", detail: lookupError.message }, 500)
  }

  const idem = classifyReceiptIdempotency(
    parsed.data,
    (existing as ExecutionReceiptV2Row | null) ?? null,
  )
  if (idem.kind === "IDEMPOTENT_REPLAY") {
    return jsonNoStore({
      ok: true,
      disposition: "IDEMPOTENT_REPLAY",
      receiptId: idem.existing.receipt_id,
      receiptSha256: idem.existing.receipt_sha256,
    })
  }
  if (idem.kind === "CONFLICT_TAMPER") {
    return jsonNoStore({ error: idem.error, error_code: "CONFLICT_TAMPER" }, 409)
  }

  const { data: inserted, error: insertError } = await supabase
    .from("execution_receipts_v2")
    .insert({
      receipt_id: parsed.data.receiptId,
      org_id: parsed.data.orgId,
      workspace_id: parsed.data.workspaceId ?? null,
      node_id: parsed.data.nodeId,
      capsule_sha256: parsed.data.capsuleSha256,
      receipt_sha256: parsed.data.receiptSha256,
      source_sha256: parsed.data.sourceSha256,
      qasm_sha256: parsed.data.qasmSha256,
      output_sha256: parsed.data.outputSha256,
      evidence_class: parsed.data.evidenceClass,
      signature_status: parsed.data.signatureStatus,
      signer_key_id: parsed.data.signerKeyId ?? null,
      ledger_sequence: parsed.data.ledgerSequence,
      entry_sha256: parsed.data.entrySha256,
      previous_entry_sha256: parsed.data.previousEntrySha256,
      receipt_json: parsed.data.receiptJson,
      created_by: user.id,
    })
    .select("receipt_id, receipt_sha256")
    .single()

  if (insertError) {
    return jsonNoStore(
      { error: "Failed to persist execution receipt v2", detail: insertError.message },
      403,
    )
  }

  return jsonNoStore(
    {
      ok: true,
      disposition: "INSERTED",
      receiptId: inserted.receipt_id,
      receiptSha256: inserted.receipt_sha256,
    },
    201,
  )
}
