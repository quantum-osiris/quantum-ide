import { NextResponse, type NextRequest } from "next/server"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { verifyApprovalToken } from "@/lib/osiris/approval-token"
import {
  GITHUB_PR_EXPORT_COMMAND,
  GitHubPrExportRequestSchema,
  exportVerifiedCircuitPullRequest,
  githubPrExportApprovalArgsHash,
} from "@/lib/osiris/github-sync"
import { resolveTenantProviderToken } from "@/lib/osiris/oauth-providers"
import { enforceOrgSsoSession } from "@/lib/osiris/sso-enforcement"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_PR_EXPORT_BODY_BYTES = 262_144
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
  if (Buffer.byteLength(rawText, "utf8") > MAX_PR_EXPORT_BODY_BYTES) {
    return jsonNoStore({ error: "PR export payload exceeds maximum size limit" }, 413)
  }

  let body: unknown
  try {
    body = JSON.parse(rawText)
  } catch {
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  const parsed = GitHubPrExportRequestSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid GitHub PR export payload", issues: parsed.error.issues }, 400)
  }

  const {
    orgId,
    repo,
    baseBranch,
    headBranch,
    artifactBasePath,
    baselineQasm,
    compiledQasm,
    receiptBundle,
    title,
    summary,
    approvalToken,
  } = parsed.data

  const { data: membership } = await supabase
    .from("organization_members")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .single()

  if (!membership || !["owner", "admin", "operator"].includes(membership.role)) {
    return jsonNoStore(
      {
        error: "Tier 3 GitHub Verified-PR export requires owner, admin, or operator role.",
        governanceTier: 3,
      },
      403,
    )
  }

  const ssoBlocked = await enforceOrgSsoSession(supabase, orgId)
  if (ssoBlocked) return jsonNoStore(ssoBlocked, 403)

  const receiptObj = (receiptBundle as { receipt?: { receipt_sha256?: string } }).receipt
  const receiptSha256 = typeof receiptObj?.receipt_sha256 === "string" ? receiptObj.receipt_sha256 : ""
  if (!/^[0-9a-f]{64}$/.test(receiptSha256)) {
    return jsonNoStore({ error: "receiptBundle.receipt.receipt_sha256 must be a valid 64-char hex digest." }, 400)
  }

  const argsHash = githubPrExportApprovalArgsHash({
    repo,
    baseBranch,
    headBranch,
    artifactBasePath,
    receiptSha256,
  })

  if (!approvalToken) {
    return jsonNoStore(
      {
        error: "Tier 3 signed approvalToken is required to export a Verified Pull Request to GitHub.",
        requiresApproval: true,
        requiresSignedToken: true,
        governanceTier: 3,
        command: GITHUB_PR_EXPORT_COMMAND,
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
    { orgId, userId: user.id, command: GITHUB_PR_EXPORT_COMMAND, argsHash },
    hmacSecret,
  )
  if (!verified.ok) {
    return jsonNoStore({ error: verified.reason, governanceTier: 3 }, 403)
  }

  // Single-use replay guard: record jti in public.approval_tokens_used (fail-closed on any DB/duplicate error)
  const { error: replayErr } = await supabase.from("approval_tokens_used").insert({
    jti: verified.claims.jti,
    org_id: orgId,
    user_id: user.id,
    command: GITHUB_PR_EXPORT_COMMAND,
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

  const ghToken = await resolveTenantProviderToken(supabase, orgId, "github")
  if (!ghToken) {
    return jsonNoStore(
      { error: "No active GitHub credential found in Vault for this organization.", error_code: "MISSING_GITHUB_TOKEN" },
      424,
    )
  }

  const exported = await exportVerifiedCircuitPullRequest({
    repo,
    baseBranch,
    headBranch,
    artifactBasePath,
    baselineQasm,
    compiledQasm,
    receiptBundle,
    title,
    summary,
    token: ghToken,
  })

  if (!exported.ok) {
    return jsonNoStore(
      {
        ok: false,
        error: exported.error ?? "GitHub PR export failed",
        error_code: exported.errorCode ?? "GITHUB_EXPORT_ERROR",
      },
      exported.errorCode?.startsWith("GITHUB_") ? 502 : 422,
    )
  }

  return jsonNoStore(exported, 200)
}
