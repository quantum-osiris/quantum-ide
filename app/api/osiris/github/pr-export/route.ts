import { NextResponse, type NextRequest } from "next/server"
import { neonRouteFailure, signedIn, type SignedIn } from "@/lib/neon/identity"
import { publicationActor } from "@/lib/neon/publication"
import { spendApprovalToken, vaultSecret } from "@/lib/neon/runs"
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
  let auth: SignedIn
  try {
    auth = await signedIn(request, true)
  } catch (error) {
    return neonRouteFailure(error)
  }
  const { user, supabase } = auth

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

  let actor
  try {
    actor = supabase ? null : await publicationActor(user.id, orgId, true)
  } catch (error) {
    return neonRouteFailure(error)
  }
  const { data: membership } = actor ? { data: { role: actor.memberships[orgId.toLowerCase()] } } : await supabase!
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

  const ssoBlocked = supabase && await enforceOrgSsoSession(supabase, orgId)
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

  // Single-use replay guard: record jti in approval_tokens_used (fail-closed on any DB/duplicate error)
  const token = {
    jti: verified.claims.jti,
    org_id: orgId,
    user_id: user.id,
    command: GITHUB_PR_EXPORT_COMMAND,
    args_hash: argsHash,
    expires_at: new Date(verified.claims.exp * 1000).toISOString(),
  }
  const { error: replayErr } = supabase
    ? await supabase.from("approval_tokens_used").insert(token)
    : await spendApprovalToken(actor!, orgId, {
        jti: token.jti, command: token.command, argsHash, expiresAt: token.expires_at,
      }).then(spent => ({ error: !spent })).catch(() => ({ error: true }))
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

  const credentials = supabase ?? {
    secret: (org: string, provider: string) => vaultSecret(actor!, org, provider),
  }
  const ghToken = await resolveTenantProviderToken(credentials, orgId, "github")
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
