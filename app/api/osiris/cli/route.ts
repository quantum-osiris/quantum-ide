import crypto from "node:crypto"
import { NextResponse } from "next/server"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { hashCommandArgs, verifyApprovalToken } from "@/lib/osiris/approval-token"
import {
  CliRequestSchema,
  COMMAND_TIERS,
  UUID_RE,
  buildCliArgv,
  cliStreamChannel,
  commandShots,
  isHardwareCommand,
} from "@/lib/osiris/cli-contracts"
import { executeOsirisCli } from "@/lib/osiris/cli-runner"
import { freezeProjectInput } from "@/lib/osiris/run-inputs"
import {
  executionStatusOf,
  matchStoredRun,
  recordedInputHashes,
  shouldPersist,
  type RunRequestIdentity,
  type StoredRun,
} from "@/lib/osiris/run-identity"
import { FILE_INPUT_COMMANDS, type WorkerInput } from "@/lib/osiris/cli-contracts"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_CLI_BODY_BYTES = 32_768
const NO_STORE_HEADERS = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS })
}

const STORED_RUN_COLUMNS =
  "id, org_id, workspace_id, project_id, command, args, exit_code, stdout_excerpt, stderr_excerpt, artifact_sha256, evidence_class, hardware, duration_ms, created_at"

type StoredRunRow = StoredRun & {
  exit_code: number | null
  stderr_excerpt: string
  artifact_sha256: string | null
  evidence_class: string
  hardware: boolean
  duration_ms: number | null
  created_at: string
}

/** The response for a run id that already has a stored result: that result, marked as a replay. */
function storedRunResponse(row: StoredRunRow) {
  return jsonNoStore(
    {
      runId: row.id,
      createdAt: row.created_at,
      replayed: true,
      executionStatus: "completed",
      evidenceClass: row.evidence_class,
      hardware: row.hardware,
      verificationStatus: "UNVERIFIED_CLI_OUTPUT",
      projectId: row.project_id,
      ok: row.exit_code === 0,
      exitCode: row.exit_code,
      stdout: row.stdout_excerpt,
      stderr: row.stderr_excerpt,
      durationMs: row.duration_ms,
      artifactSha256: row.artifact_sha256,
      inputSha256: recordedInputHashes(row.stdout_excerpt)[0],
    },
    row.exit_code === 0 ? 200 : 422,
  )
}

const RUN_ID_CONFLICT = {
  error: "This run id was already used for a different request. Submit a new run id; the original run is unchanged.",
  error_code: "RUN_ID_CONFLICT",
  status: "REFUSED",
}

export async function GET(req: Request) {
  const supabase = await workspaceClient({ writable: false })
  if (!supabase) {
    return jsonNoStore(
      {
        error: "OSIRIS workspace store is not configured on this deployment.",
        error_code: "WORKSPACE_UNCONFIGURED",
        status: "REFUSED",
      },
      503,
    )
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) {
    return jsonNoStore({ error: "Unauthorized" }, 401)
  }

  const url = new URL(req.url)
  const orgId = url.searchParams.get("orgId") ?? ""
  const projectId = url.searchParams.get("projectId")
  const rawLimit = Number(url.searchParams.get("limit") ?? 25)
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100) : 25

  if (!UUID_RE.test(orgId)) {
    return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
  }
  if (projectId && !UUID_RE.test(projectId)) {
    return jsonNoStore({ error: "Invalid projectId query parameter" }, 400)
  }

  // RLS automatically restricts rows to organizations the authenticated user belongs to.
  let query = supabase
    .from("cli_runs")
    .select(
      "id, org_id, workspace_id, project_id, task_id, command, args, governance_tier, exit_code, stdout_excerpt, stderr_excerpt, artifact_sha256, evidence_class, hardware, shots_used, duration_ms, created_at",
    )
    .eq("org_id", orgId)
    .order("created_at", { ascending: false })
    .limit(limit)

  if (projectId) query = query.eq("project_id", projectId)

  const { data, error } = await query
  if (error) {
    return jsonNoStore({ error: error.message }, 500)
  }

  return jsonNoStore({ runs: data ?? [] }, 200)
}

export async function POST(req: Request) {
  const supabase = await workspaceClient({ writable: true })
  if (!supabase) {
    return jsonNoStore(
      {
        error: "OSIRIS workspace store is not configured on this deployment.",
        error_code: "WORKSPACE_UNCONFIGURED",
        status: "REFUSED",
      },
      503,
    )
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) {
    return jsonNoStore({ error: "Unauthorized" }, 401)
  }

  const contentLength = Number(req.headers.get("content-length") ?? 0)
  if (Number.isFinite(contentLength) && contentLength > MAX_CLI_BODY_BYTES) {
    return jsonNoStore({ error: "Request body exceeds maximum size limit" }, 413)
  }

  let rawText: string
  try {
    rawText = await req.text()
  } catch {
    return jsonNoStore({ error: "Unable to read request body" }, 400)
  }
  if (Buffer.byteLength(rawText, "utf8") > MAX_CLI_BODY_BYTES) {
    return jsonNoStore({ error: "Request body exceeds maximum size limit" }, 413)
  }

  let rawBody: unknown
  try {
    rawBody = JSON.parse(rawText)
  } catch {
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  const parsed = CliRequestSchema.safeParse(rawBody)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid CLI request", details: parsed.error.flatten() }, 400)
  }

  const { orgId, workspaceId, projectId, taskId, command, approvedByHuman, approvalToken, expectedInputSha256 } = parsed.data
  const runId = parsed.data.runId ?? crypto.randomUUID()
  const tier = COMMAND_TIERS[command.cmd]
  const requestedShots = commandShots(command)
  const hardware = isHardwareCommand(command)

  // Verify tenant membership & monthly shot quota under RLS.
  const { data: org, error: orgErr } = await supabase
    .from("organizations")
    .select("id, monthly_shot_quota")
    .eq("id", orgId)
    .single()

  if (orgErr || !org) {
    return jsonNoStore({ error: "Forbidden: Not a member of this organization" }, 403)
  }

  // Idempotency: a client-chosen run id that already has a stored result returns that result; nothing re-runs.
  // RLS limits the lookup to the caller's organizations, so another tenant's run is never visible here.
  const identity: RunRequestIdentity = {
    orgId,
    workspaceId,
    projectId: projectId ?? null,
    command: command.cmd,
    argv: buildCliArgv(command),
    inputSha256: projectId && FILE_INPUT_COMMANDS.has(command.cmd) ? expectedInputSha256 ?? null : null,
  }
  if (parsed.data.runId) {
    const { data: existing } = await supabase.from("cli_runs").select(STORED_RUN_COLUMNS).eq("id", runId).maybeSingle()
    if (existing) {
      const row = existing as unknown as StoredRunRow
      if (matchStoredRun(row, identity) === "same") return storedRunResponse(row)
      return jsonNoStore({ ...RUN_ID_CONFLICT, runId }, 409)
    }
  }

  // Input identity: a file command bound to a saved project runs exactly that project's source as read now,
  // under RLS. Later edits cannot change this run; a missing project is an error, never a fallback.
  let inputs: WorkerInput[] | undefined
  if (projectId && FILE_INPUT_COMMANDS.has(command.cmd) && "file" in command) {
    const { data: projectRow } = await supabase
      .from("projects")
      .select("id, org_id, workspace_id, source_code, archived, language")
      .eq("id", projectId)
      .eq("org_id", orgId)
      .maybeSingle()
    const frozen = freezeProjectInput(projectRow, { orgId, workspaceId, file: command.file })
    if (!frozen.ok) {
      return jsonNoStore({ error: frozen.error, error_code: frozen.errorCode, status: "REFUSED", runId }, frozen.status)
    }
    // The browser names the revision it saved; a stale tab (or another tab's save) must not silently run something else.
    if (!expectedInputSha256) {
      return jsonNoStore(
        { error: "expectedInputSha256 is required when running a saved project: say which saved revision you mean.", error_code: "INPUT_HASH_REQUIRED", status: "REFUSED", runId },
        422,
      )
    }
    if (expectedInputSha256 !== frozen.input.sha256) {
      return jsonNoStore(
        {
          error: "The saved project changed since this editor last saved or loaded it. Reload the project (or save again) and re-run.",
          error_code: "INPUT_REVISION_MISMATCH",
          status: "REFUSED",
          runId,
          expectedInputSha256,
          savedInputSha256: frozen.input.sha256,
        },
        409,
      )
    }
    inputs = [frozen.input]
  }

  // Atomic S2-05 quota check via Postgres RPC when available; fallback to monthly cli_runs sum.
  if (requestedShots > 0) {
    const { data: quotaRows, error: rpcErr } = await supabase.rpc("consume_org_quota", {
      target_org_id: orgId,
      add_shots: requestedShots,
      add_cpu_ms: 0,
      add_tokens: 0,
    })

    if (!rpcErr && Array.isArray(quotaRows) && quotaRows.length > 0) {
      const q = quotaRows[0] as { allowed?: boolean; shots_used?: number; monthly_shot_quota?: number }
      if (q.allowed === false) {
        return jsonNoStore(
          {
            error: "Monthly quantum shot quota exceeded",
            usedShots: q.shots_used ?? 0,
            requestedShots,
            monthlyShotQuota: q.monthly_shot_quota ?? org.monthly_shot_quota,
          },
          429,
        )
      }
    } else {
      const monthStart = new Date()
      monthStart.setUTCDate(1)
      monthStart.setUTCHours(0, 0, 0, 0)

      const { data: monthRuns, error: quotaErr } = await supabase
        .from("cli_runs")
        .select("shots_used")
        .eq("org_id", orgId)
        .gte("created_at", monthStart.toISOString())

      if (quotaErr) {
        return jsonNoStore({ error: "Unable to verify monthly shot quota" }, 500)
      }

      const usedShots = (monthRuns ?? []).reduce(
        (sum, row) => sum + (typeof row.shots_used === "number" ? row.shots_used : 0),
        0,
      )
      if (usedShots + requestedShots > org.monthly_shot_quota) {
        return jsonNoStore(
          {
            error: "Monthly quantum shot quota exceeded",
            usedShots,
            requestedShots,
            monthlyShotQuota: org.monthly_shot_quota,
          },
          429,
        )
      }
    }
  }

  // Governance Gate: Tier 2 & Tier 3 require explicit human approval (and single-use HMAC token when configured).
  const hmacSecret = process.env.OSIRIS_APPROVAL_HMAC_SECRET?.trim()
  const argsHash = hashCommandArgs(command)
  let tokenVerified = false

  if (tier >= 2) {
    if (approvalToken) {
      if (!hmacSecret) {
        return jsonNoStore(
          { error: "Approval token signing is not configured on this server.", tier, requiresApproval: true },
          503,
        )
      }
      const check = verifyApprovalToken(
        approvalToken,
        { orgId, userId: user.id, command: command.cmd, argsHash },
        hmacSecret,
      )
      if (!check.ok) {
        return jsonNoStore(
          { error: check.reason, tier, requiresApproval: true, argsHash },
          409,
        )
      }
      // Single-use replay guard: insert unique jti into approval_tokens_used.
      const { error: replayErr } = await supabase.from("approval_tokens_used").insert({
        jti: check.claims.jti,
        org_id: orgId,
        user_id: user.id,
        command: command.cmd,
        args_hash: argsHash,
        expires_at: new Date(check.claims.exp * 1000).toISOString(),
      })
      if (replayErr) {
        return jsonNoStore(
          { error: "Approval token has already been used or could not be recorded.", tier, requiresApproval: true },
          409,
        )
      }
      tokenVerified = true
    } else if (hmacSecret || !approvedByHuman) {
      return jsonNoStore(
        {
          error: `Command '${command.cmd}' is Tier ${tier} and requires explicit human approval${hmacSecret ? " with a signed approvalToken" : ""}.`,
          tier,
          requiresApproval: true,
          requiresSignedToken: Boolean(hmacSecret),
          argsHash,
        },
        409,
      )
    }
  }

  const effectiveApproved = approvedByHuman || tokenVerified

  // Tier 3 additionally requires owner, admin, or operator role.
  if (tier === 3) {
    const { data: membership } = await supabase
      .from("organization_members")
      .select("role")
      .eq("org_id", orgId)
      .eq("user_id", user.id)
      .single()

    if (!membership || !["owner", "admin", "operator"].includes(membership.role)) {
      return jsonNoStore(
        {
          error: `Tier 3 command '${command.cmd}' requires owner, admin, or operator role.`,
          tier,
        },
        403,
      )
    }
  }

  // Private org-scoped Realtime broadcast channel for live terminal streaming.
  const channelName = cliStreamChannel(orgId, runId)
  const channel = supabase.channel(channelName, { config: { private: true } })
  let channelReady = false

  try {
    await new Promise<void>((resolve) => {
      channel.subscribe((status) => {
        if (status === "SUBSCRIBED") {
          channelReady = true
          resolve()
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          resolve()
        }
      })
    })

    const result = await executeOsirisCli({
      orgId,
      workspaceId,
      runId,
      command,
      supabase,
      inputs,
      onChunk: async (chunk) => {
        if (!channelReady) return
        await channel.send({
          type: "broadcast",
          event: "cli_chunk",
          payload: { runId, ...chunk },
        })
      },
    })

    if (result.errorCode === "INPUT_REQUIRED") {
      return jsonNoStore({ error: result.error, error_code: "INPUT_REQUIRED", status: "REFUSED", runId }, 422)
    }

    if (result.errorCode === "BACKEND_REQUIRED") {
      return jsonNoStore(
        {
          error: result.error,
          error_code: "BACKEND_REQUIRED",
          status: "REFUSED",
          runId,
        },
        503,
      )
    }

    const executionStatus = executionStatusOf(result)
    if (result.workerStatus === "in_progress") {
      return jsonNoStore(
        { error: "This run is still executing. Check it again with the same run id; nothing new was started.", error_code: "RUN_IN_PROGRESS", executionStatus, runId },
        409,
      )
    }
    if (result.workerStatus === "conflict") return jsonNoStore({ ...RUN_ID_CONFLICT, executionStatus, runId }, 409)
    if (result.workerStatus === "interrupted") {
      return jsonNoStore({ error: result.stderr.trim(), error_code: "RUN_INTERRUPTED", executionStatus, runId }, 409)
    }
    if (!shouldPersist(result)) {
      // Not evidence of a run, and recording it would block the retry that can recover the real outcome.
      return jsonNoStore(
        {
          ...result,
          runId,
          executionStatus,
          recorded: false,
          retry:
            executionStatus === "not_delivered"
              ? "Nothing ran. Retry with the same run id once the worker is reachable."
              : "Retry with the same run id: if the run finished, the worker returns its recorded result instead of running it again.",
        },
        executionStatus === "not_delivered" ? 503 : 502,
      )
    }

    const evidenceClass = result.ok ? (hardware ? "HARDWARE_SUBMITTED" : "SIMULATED") : "REFUSED"
    const argv = identity.argv

    const { data: runRow, error: insertErr } = await supabase
      .from("cli_runs")
      .insert({
        id: runId,
        org_id: orgId,
        workspace_id: workspaceId,
        project_id: projectId ?? null,
        task_id: taskId ?? null,
        actor_id: user.id,
        command: command.cmd,
        args: argv,
        governance_tier: tier,
        approved_by: effectiveApproved ? user.id : null,
        exit_code: result.exitCode,
        stdout_excerpt: result.stdout.slice(0, 8192),
        stderr_excerpt: result.stderr.slice(0, 4096),
        artifact_sha256: result.artifactSha256,
        evidence_class: evidenceClass,
        hardware,
        shots_used: result.ok ? requestedShots : 0,
        duration_ms: result.durationMs,
      })
      .select("id, created_at")
      .single()

    if (insertErr?.code === "23505") {
      // The id is taken: either a concurrent identical request recorded it first, or it belongs to another
      // tenant. Only a row visible under the caller's RLS and matching this request is returned.
      const { data: winner } = await supabase.from("cli_runs").select(STORED_RUN_COLUMNS).eq("id", runId).maybeSingle()
      if (winner && matchStoredRun(winner as unknown as StoredRunRow, identity) === "same") {
        return storedRunResponse(winner as unknown as StoredRunRow)
      }
      return jsonNoStore(
        { error: "This run id is not available. Submit a new run id.", error_code: "RUN_ID_UNAVAILABLE", status: "REFUSED", runId },
        409,
      )
    }

    if (insertErr) {
      return jsonNoStore(
        {
          error: "CLI run completed but its record could not be saved. Retry with the same run id: the worker returns the recorded result without running again.",
          details: insertErr.message,
          runId,
        },
        500,
      )
    }

    if (channelReady) {
      await channel.send({
        type: "broadcast",
        event: "cli_complete",
        payload: {
          runId,
          exitCode: result.exitCode,
          durationMs: result.durationMs,
          artifactSha256: result.artifactSha256,
          evidenceClass,
          hardware,
        },
      })
    }

    return jsonNoStore(
      {
        runId: runRow?.id ?? runId,
        createdAt: runRow?.created_at ?? null,
        evidenceClass,
        hardware,
        verificationStatus: "UNVERIFIED_CLI_OUTPUT",
        projectId: projectId ?? null,
        // completed: a terminal result exists. not_delivered: the request provably never reached the worker.
        // unknown: it may have run; check this runId before retrying (the worker replays the same runId+payload).
        executionStatus,
        replayed: result.workerStatus === "replayed",
        ...result,
      },
      result.ok ? 200 : 422,
    )
  } finally {
    await supabase.removeChannel(channel)
  }
}
