import { createHash, createHmac, randomUUID } from "node:crypto"
import { NextResponse, type NextRequest } from "next/server"
import { createClient } from "@supabase/supabase-js"
import { z } from "zod"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { verifyApprovalToken } from "@/lib/osiris/approval-token"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import { decryptTenantSecret } from "@/lib/osiris/oauth-providers"
import { enforceOrgSsoSession } from "@/lib/osiris/sso-enforcement"
import {
  HARD_MAX_QUANTINUUM_SHOTS,
  QUANTINUUM_APPROVAL_COMMAND,
  QuantinuumCompilerOptionsSchema,
  QuantinuumTargetSchema,
  classifyQuantinuumTarget,
  isQuantinuumHardwareTarget,
  pollQuantinuumJob,
  quantinuumApprovalArgsHash,
  submitQuantinuumJob,
} from "@/lib/osiris/providers/quantinuum"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 65_536
const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

function getServiceSupabase() {
  const url =
    process.env.OSIRIS_WORKSPACE_SUPABASE_URL?.trim() ??
    process.env.SUPABASE_URL?.trim() ??
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()
  const key = process.env.SUPABASE_SECRET_KEY?.trim() ?? process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!url || !key) return null
  return createClient(url, key, { auth: { persistSession: false } })
}

const SubmitBodySchema = z.object({
  orgId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  projectId: z.string().uuid().optional(),
  target: QuantinuumTargetSchema,
  source: z.string().min(8).max(40_000),
  language: z.enum(["dna-lang", "openqasm3", "auto"]).default("auto"),
  shots: z.number().int().min(1).max(HARD_MAX_QUANTINUUM_SHOTS).default(100),
  maxHqc: z.number().min(0).max(500).default(50),
  compilerOptions: QuantinuumCompilerOptionsSchema.partial().optional(),
  approvalToken: z.string().min(16).max(2048).optional(),
})

export async function GET(request: NextRequest) {
  const supabase = await workspaceClient({ writable: false })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const url = new URL(request.url)
  const orgId = url.searchParams.get("orgId") ?? ""
  const jobId = (url.searchParams.get("jobId") ?? "").trim()
  const targetParsed = QuantinuumTargetSchema.safeParse(url.searchParams.get("target") ?? "")

  if (!UUID_RE.test(orgId) || !jobId || jobId.length > 128 || !targetParsed.success) {
    return jsonNoStore({ error: "Valid orgId, jobId, and Quantinuum target query parameters are required" }, 400)
  }

  const { data: secretRow } = await supabase
    .from("tenant_provider_secrets")
    .select("encrypted_access_token")
    .eq("org_id", orgId)
    .eq("provider", "quantinuum_nexus")
    .is("revoked_at", null)
    .maybeSingle()

  if (!secretRow?.encrypted_access_token) {
    return jsonNoStore({ error: "Quantinuum Nexus credentials not configured for this organization" }, 404)
  }

  let apiToken: string
  try {
    apiToken = decryptTenantSecret(secretRow.encrypted_access_token)
  } catch {
    return jsonNoStore({ error: "Vault decryption failed" }, 500)
  }

  const poll = await pollQuantinuumJob(jobId, targetParsed.data, { apiToken })
  return jsonNoStore(poll, poll.ok ? 200 : 502)
}

export async function POST(request: NextRequest) {
  const supabase = await workspaceClient({ writable: true })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const rawText = await request.text().catch(() => "")
  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return jsonNoStore({ error: "Payload too large" }, 413)
  }

  let body: unknown
  try {
    body = JSON.parse(rawText)
  } catch {
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  const parsed = SubmitBodySchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid Quantinuum submission request", details: parsed.error.flatten() }, 400)
  }

  const input = parsed.data
  const spec = classifyQuantinuumTarget(input.target)
  const isHardware = isQuantinuumHardwareTarget(input.target)
  const sourceSha256 = createHash("sha256").update(input.source, "utf8").digest("hex")
  const argsHash = quantinuumApprovalArgsHash({
    orgId: input.orgId,
    target: input.target,
    sourceSha256,
    shots: input.shots,
    maxHqc: input.maxHqc,
  })

  const { data: membership } = await supabase
    .from("organization_members")
    .select("role")
    .eq("org_id", input.orgId)
    .eq("user_id", user.id)
    .single()

  if (!membership) {
    return jsonNoStore({ error: "Forbidden: organization access denied" }, 403)
  }

  const ssoBlocked = await enforceOrgSsoSession(supabase, input.orgId)
  if (ssoBlocked) return jsonNoStore(ssoBlocked, 403)

  let approvedTier3 = false
  if (isHardware) {
    if (!["owner", "admin", "operator"].includes(membership.role)) {
      return jsonNoStore(
        { error: `Forbidden: live hardware target '${input.target}' requires owner, admin, or operator role.` },
        403,
      )
    }

    const hmacSecret = process.env.OSIRIS_APPROVAL_HMAC_SECRET?.trim()
    if (!input.approvalToken || !hmacSecret || hmacSecret.length < 24) {
      return jsonNoStore(
        {
          error: `Forbidden: live Quantinuum target '${input.target}' requires a valid signed Tier 3 approvalToken.`,
          tier: 3,
          requiresApproval: true,
          command: QUANTINUUM_APPROVAL_COMMAND,
          argsHash,
        },
        403,
      )
    }

    const check = verifyApprovalToken(
      input.approvalToken,
      { orgId: input.orgId, userId: user.id, command: QUANTINUUM_APPROVAL_COMMAND, argsHash },
      hmacSecret,
    )
    if (!check.ok) {
      return jsonNoStore(
        { error: `Forbidden: ${check.reason}`, tier: 3, requiresApproval: true, argsHash },
        403,
      )
    }

    const { error: replayErr } = await supabase.from("approval_tokens_used").insert({
      jti: check.claims.jti,
      org_id: input.orgId,
      user_id: user.id,
      command: QUANTINUUM_APPROVAL_COMMAND,
      args_hash: argsHash,
      expires_at: new Date(check.claims.exp * 1000).toISOString(),
    })
    if (replayErr) {
      return jsonNoStore({ error: "Forbidden: approval token has already been consumed." }, 403)
    }
    approvedTier3 = true
  }

  const { data: secretRow } = await supabase
    .from("tenant_provider_secrets")
    .select("encrypted_access_token, config")
    .eq("org_id", input.orgId)
    .eq("provider", "quantinuum_nexus")
    .is("revoked_at", null)
    .maybeSingle()

  if (!secretRow?.encrypted_access_token) {
    return jsonNoStore({ error: "Quantinuum Nexus credentials not configured in tenant vault." }, 424)
  }

  let apiToken: string
  try {
    apiToken = decryptTenantSecret(secretRow.encrypted_access_token)
  } catch {
    return jsonNoStore({ error: "Vault decryption failed" }, 500)
  }

  const vaultCfg = (secretRow.config ?? {}) as { maxShots?: number; maxHqc?: number }
  const effectiveMaxShots = Math.min(
    HARD_MAX_QUANTINUUM_SHOTS,
    typeof vaultCfg.maxShots === "number" ? vaultCfg.maxShots : HARD_MAX_QUANTINUUM_SHOTS,
  )
  const effectiveMaxHqc = Math.min(
    input.maxHqc,
    typeof vaultCfg.maxHqc === "number" ? vaultCfg.maxHqc : input.maxHqc,
  )

  const result = await submitQuantinuumJob({
    target: input.target,
    source: input.source,
    language: input.language,
    shots: input.shots,
    maxShots: effectiveMaxShots,
    maxHqc: effectiveMaxHqc,
    compilerOptions: input.compilerOptions,
    approvedTier3,
    credentials: { apiToken },
  })

  if (!result.ok) {
    return jsonNoStore(result, result.status)
  }

  const runId = randomUUID()
  const outputSha256 = createHash("sha256")
    .update(
      JSON.stringify({
        target: result.target,
        providerJobId: result.providerJobId,
        hardware: result.hardware,
        evidenceClass: result.evidenceClass,
        counts: result.counts ?? null,
      }),
    )
    .digest("hex")

  await supabase.from("cli_runs").insert({
    id: runId,
    org_id: input.orgId,
    workspace_id: input.workspaceId,
    project_id: input.projectId ?? null,
    actor_id: user.id,
    command: "submit",
    args: ["quantinuum", input.target, "--shots", String(result.shotsRequested)],
    governance_tier: spec.tier,
    approved_by: approvedTier3 ? user.id : null,
    exit_code: 0,
    stdout_excerpt: `Quantinuum ${result.target} job=${result.providerJobId ?? "n/a"} hqc=${result.estimatedHqc} evidence=${result.evidenceClass}`,
    stderr_excerpt: "",
    artifact_sha256: outputSha256,
    evidence_class: result.hardware ? "HARDWARE_SUBMITTED" : "SIMULATED",
    hardware: result.hardware,
    shots_used: result.shotsRequested,
    duration_ms: 1,
  })

  // Persist HARDWARE_ATTESTED record into verified_dispositions strictly for completed live hardware runs.
  let verifiedDispositionId: string | null = null
  if (result.hardware && result.evidenceClass === "HARDWARE_ATTESTED" && result.providerJobId) {
    const svc = getServiceSupabase()
    const verifierSecret =
      process.env.OSIRIS_VERIFIER_HMAC_SECRET?.trim() ?? process.env.OSIRIS_APPROVAL_HMAC_SECRET?.trim() ?? ""
    if (svc && verifierSecret.length >= 24) {
      const signature = createHmac("sha256", verifierSecret)
        .update(`${runId}:${result.sourceSha256}:${outputSha256}:${result.providerJobId}`)
        .digest("hex")

      const { data: verRow } = await svc
        .from("verified_dispositions")
        .insert({
          org_id: input.orgId,
          cli_run_id: runId,
          source_status: "HARDWARE_ATTESTED",
          verified_status: "VERIFIED",
          input_sha256: result.sourceSha256,
          output_sha256: outputSha256,
          verifier_signature: signature,
          verifier_id: "quantinuum-nexus-attestor",
          hardware: true,
          evidence_class: "HARDWARE_ATTESTED",
          provider_name: "quantinuum_nexus",
          provider_job_id: result.providerJobId,
          shots_executed: result.shotsRequested,
          hqc_cost: result.estimatedHqc,
          calibration_metadata: result.calibrationMetadata ?? {},
        })
        .select("id")
        .maybeSingle()

      verifiedDispositionId = verRow?.id ?? null
    }
  }

  return jsonNoStore(
    {
      ...result,
      runId,
      outputSha256,
      verifiedDispositionId,
    },
    result.status,
  )
}
