import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { hashCommandArgs, verifyApprovalToken } from "@/lib/osiris/approval-token"
import {
  COMMAND_TIERS,
  FILE_INPUT_COMMANDS,
  OsirisCliCommandSchema,
  UUID_RE,
  buildCliArgv,
  cliStreamChannel,
} from "@/lib/osiris/cli-contracts"
import { freezeProjectInput } from "@/lib/osiris/run-inputs"
import { buildQueueJobArgs } from "@/lib/osiris/queue-inputs"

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

  // Freeze the exact saved revision at enqueue time (Milestone 3 P2): file commands execute the
  // saved project source as read under this requester's RLS right now, server-side hashed. The
  // frozen bytes travel inside the job row, so later project edits cannot change a queued run,
  // and the sandbox worker independently recomputes the digest before executing.
  let jobArgs: string[] | { argv: string[]; input: { path: string; sha256: string; content: string } }
  let inputSha256: string | null = null
  if (FILE_INPUT_COMMANDS.has(command.cmd) && "file" in command) {
    if (!projectId) {
      return jsonNoStore(
        {
          error: `File command '${command.cmd}' requires projectId: the queue executes a saved project revision, never a loose file. Nothing was enqueued.`,
          error_code: "INPUT_HASH_REQUIRED",
        },
        422,
      )
    }
    const { data: projectRow } = await supabase
      .from("projects")
      .select("id, org_id, workspace_id, source_code, archived, language")
      .eq("id", projectId)
      .eq("org_id", orgId)
      .maybeSingle()
    const frozen = freezeProjectInput(projectRow, { orgId, workspaceId, file: command.file })
    if (!frozen.ok) {
      return jsonNoStore(
        { error: frozen.error, error_code: frozen.errorCode },
        frozen.status,
      )
    }
    jobArgs = buildQueueJobArgs(argv, frozen.input)
    inputSha256 = frozen.input.sha256
  } else {
    jobArgs = argv
  }

  const { data: job, error: insertErr } = await supabase
    .from("cli_job_queue")
    .insert({
      org_id: orgId,
      workspace_id: workspaceId,
      project_id: projectId ?? null,
      command: command.cmd,
      args: jobArgs,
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
      inputSha256,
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

  // Trusted cancellation (proposals/close_untrusted_execution_writes.sql): the SECURITY DEFINER
  // RPC re-checks the caller's org membership server-side and only ever touches QUEUED jobs, so
  // the browser never needs (and no longer has) table-wide UPDATE rights on the queue.
  const { data: cancelled, error: cancelErr } = await supabase.rpc("cancel_queued_cli_job", { p_job_id: jobId })
  if (!cancelErr) {
    if (cancelled === false) {
      return jsonNoStore({ error: "Queued job not found or already running" }, 404)
    }
    return jsonNoStore({ ok: true, job: { id: jobId, status: "cancelled" } })
  }
  const rpcMissing = /function public\.cancel_queued_cli_job/.test(cancelErr.message)
  if (!rpcMissing) {
    return jsonNoStore({ error: "Failed to cancel queued job", detail: cancelErr.message }, 403)
  }

  // Fallback for deployments awaiting the hardening migration (exact legacy behavior).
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
