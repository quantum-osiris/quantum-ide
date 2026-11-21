import { NextResponse, type NextRequest } from "next/server"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { verifyApprovalToken } from "@/lib/osiris/approval-token"
import { resolveTenantProviderToken } from "@/lib/osiris/oauth-providers"
import {
  buildProvenanceManifest,
  type ProvenanceDispositionInput,
} from "@/lib/osiris/provenance-manifest"
import {
  ZENODO_PUBLISH_COMMAND,
  ZenodoDepositRequestSchema,
  runZenodoDepositionPipeline,
  zenodoApprovalArgsHash,
} from "@/lib/osiris/zenodo-deposit"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_DEPOSIT_BODY_BYTES = 163_840
const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

export async function POST(request: NextRequest) {
  const supabase = await workspaceClient({ writable: true })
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

  const rawText = await request.text().catch(() => "")
  if (Buffer.byteLength(rawText, "utf8") > MAX_DEPOSIT_BODY_BYTES) {
    return jsonNoStore({ error: "Deposit payload exceeds maximum size limit" }, 413)
  }

  let body: unknown
  try {
    body = JSON.parse(rawText)
  } catch {
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  const parsed = ZenodoDepositRequestSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore(
      { error: "Invalid Zenodo deposit payload", issues: parsed.error.issues },
      400,
    )
  }

  const {
    orgId,
    projectId,
    dispositionId,
    environment,
    publishImmediately,
    approvalToken,
    sourceOverride,
    compiledQasmOverride,
    metadata,
  } = parsed.data

  // Verify tenant membership under RLS
  const { data: membership } = await supabase
    .from("organization_members")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .single()

  if (!membership) {
    return jsonNoStore({ error: "Organization access denied" }, 403)
  }

  // Tier 3 Gate: Publishing an irreversible production Zenodo DOI requires operator/admin/owner
  // role + a valid, single-use HMAC-SHA256 approvalToken bound to (orgId, userId, command, argsHash).
  const requiresProductionGate = environment === "production" && publishImmediately
  const argsHash = zenodoApprovalArgsHash({
    projectId,
    dispositionId,
    environment,
    publishImmediately,
    title: metadata.title,
  })

  if (requiresProductionGate) {
    if (!["owner", "admin", "operator"].includes(membership.role)) {
      return jsonNoStore(
        {
          error: "Tier 3 production Zenodo DOI publishing requires owner, admin, or operator role.",
          governanceTier: 3,
        },
        403,
      )
    }

    if (!approvalToken) {
      return jsonNoStore(
        {
          error: "Tier 3 signed approvalToken is required to mint a permanent production Zenodo DOI.",
          requiresApproval: true,
          requiresSignedToken: true,
          governanceTier: 3,
          command: ZENODO_PUBLISH_COMMAND,
          argsHash,
        },
        409,
      )
    }

    const hmacSecret = process.env.OSIRIS_APPROVAL_HMAC_SECRET?.trim()
    if (!hmacSecret || hmacSecret.length < 24) {
      return jsonNoStore(
        {
          error: "OSIRIS_APPROVAL_HMAC_SECRET is not configured on this server.",
          error_code: "BACKEND_REQUIRED",
        },
        503,
      )
    }

    const verified = verifyApprovalToken(
      approvalToken,
      { orgId, userId: user.id, command: ZENODO_PUBLISH_COMMAND, argsHash },
      hmacSecret,
    )
    if (!verified.ok) {
      return jsonNoStore(
        {
          error: verified.reason,
          requiresApproval: true,
          governanceTier: 3,
          argsHash,
        },
        409,
      )
    }

    // Single-use replay guard: record jti in public.approval_tokens_used
    const { error: replayErr } = await supabase.from("approval_tokens_used").insert({
      jti: verified.claims.jti,
      org_id: orgId,
      user_id: user.id,
      command: ZENODO_PUBLISH_COMMAND,
      args_hash: argsHash,
      expires_at: new Date(verified.claims.exp * 1000).toISOString(),
    })
    if (replayErr) {
      return jsonNoStore(
        {
          error: "Approval token has already been used or could not be recorded.",
          requiresApproval: true,
          governanceTier: 3,
        },
        409,
      )
    }
  }

  // 1. Fetch project under RLS
  const { data: project, error: projError } = await supabase
    .from("projects")
    .select("id, name, language, source_code, compiled_qasm")
    .eq("id", projectId)
    .eq("org_id", orgId)
    .single()

  if (projError || !project) {
    return jsonNoStore({ error: "Project not found or access denied" }, 404)
  }

  // 2. Fetch linked disposition & independent VERIFIED record under RLS
  let dispositionInput: ProvenanceDispositionInput | null = null
  let verifiedDispositionId: string | null = null

  if (dispositionId) {
    const { data: verifiedRow } = await supabase
      .from("verified_dispositions")
      .select("id, verified_status, input_sha256, output_sha256, verifier_signature, verifier_id, verified_at")
      .eq("org_id", orgId)
      .or(`id.eq.${dispositionId},disposition_id.eq.${dispositionId},cli_run_id.eq.${dispositionId}`)
      .maybeSingle()

    const { data: legacyDisp } = await supabase
      .from("osiris_dispositions")
      .select("id, objective_sha256, receipt_hash, created_at")
      .eq("id", dispositionId)
      .eq("org_id", orgId)
      .maybeSingle()

    if (!verifiedRow && !legacyDisp) {
      return jsonNoStore({ error: "Disposition not found in this organization" }, 404)
    }

    const status =
      verifiedRow?.verified_status === "VERIFIED"
        ? "VERIFIED"
        : verifiedRow?.verified_status === "FAILED_PARITY"
          ? "FAILED_PARITY"
          : "PREVIEW_COMPLETE"

    if (environment === "production" && status !== "VERIFIED") {
      return jsonNoStore(
        { error: "Production Zenodo deposits require a VERIFIED disposition in verified_dispositions." },
        422,
      )
    }

    verifiedDispositionId = verifiedRow?.id ?? null
    dispositionInput = {
      id: verifiedRow?.id ?? legacyDisp?.id ?? dispositionId,
      verifiedStatus: status,
      hardware: false,
      inputSha256: verifiedRow?.input_sha256 ?? legacyDisp?.objective_sha256 ?? null,
      outputSha256: verifiedRow?.output_sha256 ?? null,
      receiptHash: legacyDisp?.receipt_hash ?? null,
      verifierSignature: verifiedRow?.verifier_signature ?? null,
      verifierId: verifiedRow?.verifier_id ?? null,
      verifiedAt: verifiedRow?.verified_at ?? null,
    }
  } else if (environment === "production") {
    return jsonNoStore(
      { error: "Production Zenodo deposits require a linked VERIFIED dispositionId." },
      422,
    )
  }

  // 3. Resolve org's decrypted Zenodo token (sandbox allows optional dev sandbox env fallback)
  const fallbackToken =
    environment === "sandbox" ? process.env.ZENODO_SANDBOX_TOKEN : undefined
  const zenodoToken = await resolveTenantProviderToken(supabase, orgId, "zenodo", fallbackToken)

  if (!zenodoToken) {
    return jsonNoStore(
      {
        error:
          environment === "sandbox"
            ? "Zenodo is not connected for this organization (connect Zenodo OAuth or set ZENODO_SANDBOX_TOKEN)."
            : "Zenodo is not connected for this organization. Connect Zenodo OAuth in Integrations first.",
      },
      400,
    )
  }

  // 4. Build deterministic osiris-provenance.json manifest & artifact uploads
  const { manifest, uploads } = buildProvenanceManifest({
    orgId,
    projectId: project.id,
    projectName: project.name,
    language: project.language ?? "dnalang",
    sourceCode: sourceOverride ?? project.source_code ?? "",
    compiledQasm: compiledQasmOverride ?? project.compiled_qasm ?? null,
    environment,
    disposition: dispositionInput,
  })

  // 5. Execute Zenodo draft -> retryable bucket uploads -> optional publish pipeline
  const pipeline = await runZenodoDepositionPipeline({
    environment,
    publishImmediately,
    token: zenodoToken,
    metadata,
    uploads,
  })

  if (!pipeline.ok) {
    return jsonNoStore(
      {
        error: pipeline.error,
        stage: pipeline.stage,
        failedFile: pipeline.failedFile,
        attempts: pipeline.attempts,
        draftUrl: pipeline.draftUrl,
      },
      pipeline.status,
    )
  }

  // 6. Record immutable deposition ledger entry & update project DOI metadata
  await supabase.from("zenodo_depositions").insert({
    org_id: orgId,
    project_id: project.id,
    disposition_id: dispositionId && !verifiedDispositionId ? dispositionId : null,
    verified_disposition_id: verifiedDispositionId,
    deposition_id: String(pipeline.depositionId),
    doi: pipeline.doi,
    environment: pipeline.environment,
    status: pipeline.status,
    record_url: pipeline.url,
    manifest_sha256: manifest.manifest_sha256,
    uploaded_files: pipeline.uploadedFiles,
    created_by: user.id,
  })

  await supabase
    .from("projects")
    .update({
      zenodo_deposition_id: String(pipeline.depositionId),
      zenodo_doi: pipeline.doi,
      zenodo_environment: pipeline.environment,
      updated_at: new Date().toISOString(),
    })
    .eq("id", project.id)
    .eq("org_id", orgId)

  await supabase.from("org_audit_logs").insert({
    org_id: orgId,
    actor_id: user.id,
    event_type: pipeline.status === "published" ? "zenodo.doi_minted" : "zenodo.draft_created",
    resource_type: "project",
    resource_id: project.id,
    governance_tier: requiresProductionGate ? 3 : 2,
    summary: `Zenodo ${pipeline.environment} ${pipeline.status}: ${pipeline.doi ?? `draft #${pipeline.depositionId}`}`,
    metadata: {
      depositionId: pipeline.depositionId,
      doi: pipeline.doi,
      manifestSha256: manifest.manifest_sha256,
    },
  })

  return jsonNoStore({
    depositionId: pipeline.depositionId,
    doi: pipeline.doi,
    status: pipeline.status,
    environment: pipeline.environment,
    url: pipeline.url,
    manifestSha256: manifest.manifest_sha256,
    uploadedFiles: pipeline.uploadedFiles,
  })
}
