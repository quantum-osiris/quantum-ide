import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { hashCommandArgs, verifyApprovalToken } from "@/lib/osiris/approval-token"
import {
  COMMAND_TIERS,
  OsirisCliCommandSchema,
  UUID_RE,
  buildCliArgv,
  cliStreamChannel,
} from "@/lib/osiris/cli-contracts"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 32_768
const MAX_ORG_PENDING_JOBS = 25
const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

const EnqueueCliJobSchema = z.object({
  orgId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  projectId: z.string().uuid().optional(),
  command: OsirisCliCommandSchema,
  pluginSlug: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/)
    .optional(),
  maxAttempts: z.number().int().min(1).max(5).default(3),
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
  const jobId = url.searchParams.get("jobId") ?? ""

  if (!UUID_RE.test(orgId)) {
    return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
  }

  let query = supabase
    .from("cli_job_queue")
    .select(
      "id, org_id, workspace_id, project_id, command, args, governance_tier, plugin_slug, status, max_attempts, attempt_count, worker_id, exit_code, stdout_excerpt, stderr_excerpt, artifact_sha256, error_message, created_at, started_at, completed_at",
    )
    .eq("org_id", orgId)
    .order("created_at", { ascending: false })
    .limit(50)

  if (jobId) {
    if (!UUID_RE.test(jobId)) return jsonNoStore({ error: "Invalid jobId UUID" }, 400)
    query = query.eq("id", jobId)
  }

  const { data: jobs, error } = await query
  if (error) {
    return jsonNoStore({ error: "Failed to load CLI job queue", detail: error.message }, 500)
  }

  return jsonNoStore({ ok: true, jobs: jobs ?? [] })
}

export async function POST(request: NextRequest) {
  const supabase = await workspaceClient({ writable: false })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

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

  const parsed = EnqueueCliJobSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid queued CLI job request", details: parsed.error.flatten() }, 400)
  }

  const { orgId, workspaceId, projectId, command, pluginSlug, maxAttempts, approvalToken } = parsed.data
  const tier = COMMAND_TIERS[command.cmd]
  const argsHash = hashCommandArgs(command)

  if (tier >= 2) {
    const hmacSecret = process.env.OSIRIS_APPROVAL_HMAC_SECRET?.trim()
    if (!approvalToken) {
      return jsonNoStore(
        {
          error: `Tier ${tier} queued command '${command.cmd}' requires a signed approvalToken.`,
          tier,
          requiresApproval: true,
          argsHash,
        },
        409,
      )
    }
    if (!hmacSecret || hmacSecret.length < 24) {
      return jsonNoStore({ error: "Approval signing secret unconfigured", error_code: "BACKEND_REQUIRED" }, 503)
    }
    const verified = verifyApprovalToken(
      approvalToken,
      { orgId, userId: user.id, command: command.cmd, argsHash },
      hmacSecret,
    )
    if (!verified.ok) {
      return jsonNoStore({ error: verified.reason, tier, requiresApproval: true, argsHash }, 409)
    }
    const { error: replayErr } = await supabase.from("approval_tokens_used").insert({
      jti: verified.claims.jti,
      org_id: orgId,
      user_id: user.id,
      command: command.cmd,
      args_hash: argsHash,
      expires_at: new Date(verified.claims.exp * 1000).toISOString(),
    })
    if (replayErr) {
      return jsonNoStore({ error: "Approval token already used", tier, requiresApproval: true }, 409)
    }
  }

  if (tier === 3) {
    const { data: membership } = await supabase
      .from("organization_members")
      .select("role")
      .eq("org_id", orgId)
      .eq("user_id", user.id)
      .single()

    if (!membership || !["owner", "admin", "operator"].includes(membership.role)) {
      return jsonNoStore({ error: "Forbidden: Tier 3 commands require owner, admin, or operator role" }, 403)
    }
  }

  if (pluginSlug) {
    const { data: plugin } = await supabase
      .from("tenant_plugins")
      .select("id")
      .eq("org_id", orgId)
      .eq("slug", pluginSlug)
      .eq("enabled", true)
      .limit(1)
      .maybeSingle()

    if (!plugin) {
      return jsonNoStore({ error: `Enabled plugin '${pluginSlug}' not found for this organization` }, 404)
    }
  }

  const { count: activeCount } = await supabase
    .from("cli_job_queue")
    .select("id", { count: "exact", head: true })
    .eq("org_id", orgId)
    .in("status", ["queued", "running"])

  if ((activeCount ?? 0) >= MAX_ORG_PENDING_JOBS) {
    return jsonNoStore(
      {
        error: `Organization queue concurrency cap (${MAX_ORG_PENDING_JOBS} active jobs) reached; try again shortly.`,
        error_code: "QUEUE_BACKPRESSURE",
      },
      429,
    )
  }

  const argv = buildCliArgv(command)
  if (pluginSlug) argv.push("--plugin", pluginSlug)

  const { data: job, error: insertErr } = await supabase
    .from("cli_job_queue")
    .insert({
      org_id: orgId,
      workspace_id: workspaceId,
      project_id: projectId ?? null,
      command: command.cmd,
      args: argv,
      governance_tier: tier,
      plugin_slug: pluginSlug ?? null,
      status: "queued",
      max_attempts: maxAttempts,
      requested_by: user.id,
    })
    .select("id, org_id, workspace_id, command, args, governance_tier, plugin_slug, status, max_attempts, created_at")
    .single()

  if (insertErr || !job) {
    return jsonNoStore({ error: "Failed to enqueue CLI job", detail: insertErr?.message }, 403)
  }

  return jsonNoStore(
    {
      ok: true,
      job,
      streamChannel: cliStreamChannel(orgId, job.id),
    },
    202,
  )
}

export async function DELETE(request: NextRequest) {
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
  const jobId = url.searchParams.get("jobId") ?? ""
  if (!UUID_RE.test(orgId) || !UUID_RE.test(jobId)) {
    return jsonNoStore({ error: "Valid orgId and jobId query parameters are required" }, 400)
  }

  const { data, error } = await supabase
    .from("cli_job_queue")
    .update({ status: "cancelled", completed_at: new Date().toISOString() })
    .eq("id", jobId)
    .eq("org_id", orgId)
    .eq("status", "queued")
    .select("id, status")
    .maybeSingle()

  if (error) {
    return jsonNoStore({ error: "Failed to cancel queued job", detail: error.message }, 403)
  }
  if (!data) {
    return jsonNoStore({ error: "Queued job not found or already running" }, 404)
  }

  return jsonNoStore({ ok: true, job: data })
}
