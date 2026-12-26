import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { serviceRequest, service } from "@/lib/neon/services"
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
  return serviceRequest(request, async ({ user, supabase }) => {
    const url = new URL(request.url)
    const orgId = url.searchParams.get("orgId") ?? ""
    const jobId = url.searchParams.get("jobId") ?? ""

    if (!UUID_RE.test(orgId)) {
      return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
    }

    if (!supabase)
      return service(user.id, orgId, "member", async (tx) => {
        if (jobId && !UUID_RE.test(jobId)) return jsonNoStore({ error: "Invalid jobId UUID" }, 400)
        const jobs = await tx.query(
          `select id,org_id,workspace_id,project_id,command,args,governance_tier,plugin_slug,status,
        max_attempts,attempt_count,worker_id,exit_code,stdout_excerpt,stderr_excerpt,artifact_sha256,error_message,created_at,started_at,completed_at
        from qal.cli_job_queue where org_id=$1 and ($2::uuid is null or id=$2) order by created_at desc limit 50`,
          [orgId, jobId || null],
        )
        return jsonNoStore({ ok: true, jobs: jobs.rows })
      })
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
  })
}

export async function POST(request: NextRequest) {
  return serviceRequest(request, async ({ user, supabase }) => {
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

    if (!supabase && (tier !== 1 || !["compile", "sim", "inspect"].includes(command.cmd))) {
      return jsonNoStore({ error: "Only local compile, sim and inspect jobs can enter this queue" }, 403)
    }
    if (supabase && tier >= 2) {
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
    if (supabase && tier === 3) {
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

    if (supabase && pluginSlug) {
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

    const { count: activeCount } = !supabase
      ? { count: 0 }
      : await supabase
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
      const { data: projectRow } = !supabase
        ? await service(user.id, orgId, "write", async (tx) => ({
            data: (
              await tx.query(
                "select id,org_id,workspace_id,source_code,archived,language from qal.projects where org_id=$1 and id=$2",
                [orgId, projectId],
              )
            ).rows[0],
          }))
        : await supabase
            .from("projects")
            .select("id, org_id, workspace_id, source_code, archived, language")
            .eq("id", projectId)
            .eq("org_id", orgId)
            .maybeSingle()
      const frozen = freezeProjectInput(projectRow, { orgId, workspaceId, file: command.file })
      if (!frozen.ok) {
        return jsonNoStore({ error: frozen.error, error_code: frozen.errorCode }, frozen.status)
      }
      jobArgs = buildQueueJobArgs(argv, frozen.input)
      inputSha256 = frozen.input.sha256
    } else {
      jobArgs = argv
    }

    if (!supabase)
      return service(user.id, orgId, "write", async (tx) => {
        if (
          pluginSlug &&
          !(
            await tx.query("select id from qal.tenant_plugins where org_id=$1 and slug=$2 and enabled limit 1", [
              orgId,
              pluginSlug,
            ])
          ).rowCount
        )
          return jsonNoStore({ error: "Enabled plugin not found" }, 404)
        await tx.query("select pg_advisory_xact_lock(hashtextextended('queue:'||$1::uuid::text,0))", [orgId])
        const active = await tx.query(
          "select count(*)::int as n from qal.cli_job_queue where org_id=$1 and status in ('queued','running')",
          [orgId],
        )
        if (active.rows[0].n >= MAX_ORG_PENDING_JOBS)
          return jsonNoStore({ error: "Queue full", error_code: "QUEUE_BACKPRESSURE" }, 429)
        const {
          rows: [job],
        } = await tx.query(
          `insert into qal.cli_job_queue(org_id,workspace_id,project_id,command,args,
        governance_tier,plugin_slug,max_attempts,requested_by) values($1,$2,$3,$4,$5,$6,$7,$8,qal.actor())
        returning id,org_id,workspace_id,command,args,governance_tier,plugin_slug,status,max_attempts,created_at`,
          [
            orgId,
            workspaceId,
            projectId ?? null,
            command.cmd,
            JSON.stringify(jobArgs),
            tier,
            pluginSlug ?? null,
            maxAttempts,
          ],
        )
        return jsonNoStore({ ok: true, job, inputSha256, streamChannel: null }, 202)
      })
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
  })
}

export async function DELETE(request: NextRequest) {
  return serviceRequest(request, async ({ user, supabase }) => {
    const url = new URL(request.url)
    const orgId = url.searchParams.get("orgId") ?? ""
    const jobId = url.searchParams.get("jobId") ?? ""
    if (!UUID_RE.test(orgId) || !UUID_RE.test(jobId)) {
      return jsonNoStore({ error: "Valid orgId and jobId query parameters are required" }, 400)
    }

    if (!supabase)
      return service(user.id, orgId, "write", async (tx) => {
        const cancelled = await tx.query(
          "update qal.cli_job_queue set status='cancelled',completed_at=now() where org_id=$1 and id=$2 and status='queued' returning id,status",
          [orgId, jobId],
        )
        return cancelled.rowCount
          ? jsonNoStore({ ok: true, job: cancelled.rows[0] })
          : jsonNoStore({ error: "Queued job not found or already running" }, 404)
      })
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
  })
}
