import { NextResponse, type NextRequest } from "next/server"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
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
  const supabase = await workspaceClient({ writable: false })
  if (!supabase) {
    return jsonNoStore(
      { error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" },
      503,
    )
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const url = new URL(request.url)
  const orgId = url.searchParams.get("orgId") ?? ""
  if (!UUID_RE.test(orgId)) {
    return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
  }

  const [receiptsRes, benchmarksRes, nodesRes] = await Promise.all([
    supabase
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
  const rawText = await request.text()
  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return jsonNoStore({ error: "Payload too large" }, 413)
  }

  let body: unknown
  try {
    body = JSON.parse(rawText)
  } catch {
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

  const supabase = await workspaceClient({ writable: false })
  if (!supabase) {
    return jsonNoStore(
      { error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" },
      503,
    )
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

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
