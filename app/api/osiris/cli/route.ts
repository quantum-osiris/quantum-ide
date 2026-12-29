import { identityBackend, signedIn, principal, storageFailure } from "@/lib/neon/identity"
import { horusBody } from "@/lib/neon/horus-access"
import { transact, StorageError } from "@/lib/neon/database"
import { localRun, localRuns } from "@/lib/neon/local-cli"
import crypto from "node:crypto"
import { NextResponse } from "next/server"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { hashCommandArgs, verifyApprovalToken } from "@/lib/osiris/approval-token"
import { decideApprovalGate } from "@/lib/osiris/approval-gate"
import {
  CliRequestSchema,
  COMMAND_TIERS,
  UUID_RE,
  buildCliArgv,
  cliStreamChannel,
  commandShots,
  isHardwareCommand,
} from "@/lib/osiris/cli-contracts"
import { executeOsirisCli, runInProcessTier1, type CliStreamChunk } from "@/lib/osiris/cli-runner"
import { executeTier1WithCapabilityFallback } from "@/lib/osiris/cli-fallback-policy"
import { computeArtifactDigest } from "@/lib/osiris/cli-worker-client"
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
import { createClient, type SupabaseClient } from "@supabase/supabase-js"
import { workspaceConfig } from "@/lib/osiris-hosted-workspace/config"
import {
  actionForExisting,
  ledgerEnabled,
  outcomeOf,
  requestSha256,
  reserveErrorResponse,
  type LedgerStatus,
} from "@/lib/osiris/run-ledger"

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
function storedRunResponse(row: StoredRunRow, ledgerStatus?: string | null, submissionKey?: string) {
  return jsonNoStore(
    {
      runId: row.id,
      ...(ledgerStatus ? { ledgerStatus, submissionKey } : {}),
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

/**
 * Server-only client for the run ledger (migration v2). Same project as the signed-in session client; it can only
 * call reserve_cli_run / transition_cli_run and read the frozen inputs. Null unless OSIRIS_RUN_LEDGER=v2.
 */
function ledgerClient(): SupabaseClient | null {
  if (!ledgerEnabled(process.env)) return null
  const config = workspaceConfig()
  const key = process.env.SUPABASE_SECRET_KEY?.trim() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!config || !key) return null
  return createClient(config.url, key, { auth: { persistSession: false, autoRefreshToken: false } })
}

/**
 * Server-only writer for the runs ledger, independent of the v2 ledger flag: once
 * proposals/close_untrusted_execution_writes.sql is applied, cli_runs INSERT is revoked from
 * authenticated, so the runs record must be written through the service role. Kept null
 * when no secret key is configured (legacy deployments keep the user-scoped write).
 */
function runWriterClient(): SupabaseClient | null {
  const config = workspaceConfig()
  const key = process.env.SUPABASE_SECRET_KEY?.trim() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!config || !key) return null
  return createClient(config.url, key, { auth: { persistSession: false, autoRefreshToken: false } })
}

const LEDGER_ROW_COLUMNS = `${STORED_RUN_COLUMNS}, execution_status, request_sha256, error_code, idempotency_key, input_manifest_sha256`

async function nativeCli(req: Request) {
  try {
    const auth = await signedIn(req)
    if (auth.via !== "neon" || process.env.FF_NEON_WRITE !== "1") throw new StorageError("NEON_CLI_DISABLED")
    const params = new URL(req.url).searchParams
    if (req.method === "GET") {
      const org = params.get("orgId") ?? ""
      const ws = params.get("workspaceId"), project = params.get("projectId")
      if (!UUID_RE.test(org) || (ws !== null && !UUID_RE.test(ws)) || (project !== null && !UUID_RE.test(project)) ||
          [...params.keys()].some(key => params.getAll(key).length !== 1)) throw new StorageError("INVALID_SCOPE",400)
      const n = Number(params.get("limit") ?? 25)
      const actor = await principal(null,auth.user.id,org)
      const limit = Number.isFinite(n) ? Math.min(100,Math.max(1,Math.trunc(n))) : 25
      const runs = await transact(actor, tx => localRuns(tx,org,ws,project,limit))
      return jsonNoStore({ runs })
    }
    const parsed = CliRequestSchema.safeParse(await horusBody(req, MAX_CLI_BODY_BYTES))
    if (!parsed.success) throw new StorageError("INVALID_CLI_REQUEST",400)
    const actor = await principal(null,auth.user.id,parsed.data.orgId,true)
    return await transact(actor, async tx => {
      const result = await localRun(tx,actor,parsed.data,runInProcessTier1)
      // An unsuccessful response rolls back the entire transaction, including quota.
      return jsonNoStore(result, result.ok ? 200 : 422)
    })
  } catch (error) { return storageFailure(error) }
}

export async function GET(req: Request) {
  if (identityBackend() === "neon") return nativeCli(req)
  const supabase = await workspaceClient({ writable: false })
  if (!supabase) {
    return jsonNoStore(
      {
        error: "The Quantum Agent Lab workspace store is not configured on this deployment.",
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
  if (identityBackend() === "neon") return nativeCli(req)
  const supabase = await workspaceClient({ writable: true })
  if (!supabase) {
    return jsonNoStore(
      {
        error: "The Quantum Agent Lab workspace store is not configured on this deployment.",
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
  let runId = parsed.data.runId ?? crypto.randomUUID()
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
  // Ledger mode: the client's run id is a per-tenant submission key; the database issues the run id.
  const ledger = ledgerClient()
  const submissionKey = runId
  const reqSha = ledger
    ? requestSha256({ orgId, workspaceId, projectId: projectId ?? null, command: command.cmd, argv: identity.argv, expectedInputSha256: identity.inputSha256 })
    : ""
  let ledgerRunId: string | null = null
  let ledgerStatus: LedgerStatus | null = null
  if (ledger) {
    const { data: existing, error: lookupErr } = await supabase
      .from("cli_runs").select(LEDGER_ROW_COLUMNS).eq("org_id", orgId).eq("idempotency_key", submissionKey).maybeSingle()
    if (lookupErr) return jsonNoStore({ error: "Could not check this submission. Nothing was run.", error_code: "LEDGER_UNAVAILABLE", runId }, 503)
    if (existing) {
      const row = existing as unknown as StoredRunRow & { execution_status: LedgerStatus; request_sha256: string }
      const act = actionForExisting(row, reqSha)
      if (act.kind === "conflict") return jsonNoStore({ ...RUN_ID_CONFLICT, runId: row.id, submissionKey }, 409)
      if (act.kind === "replay") return storedRunResponse(row, row.execution_status, submissionKey)
      ledgerRunId = row.id
      ledgerStatus = row.execution_status
    }
  } else if (parsed.data.runId) {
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
  const retryingReserved = ledgerRunId !== null
  if (!retryingReserved && projectId && FILE_INPUT_COMMANDS.has(command.cmd) && "file" in command) {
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
  if (!retryingReserved && requestedShots > 0) {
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

  if (!retryingReserved && tier >= 2) {
    // Only a verified, server-signed, single-use token approves Tier >= 2. The browser's
    // `approvedByHuman` flag is never an authorization input (lib/osiris/approval-gate.ts).
    const gate = decideApprovalGate({
      tier,
      command: command.cmd,
      approvalTokenPresent: Boolean(approvalToken),
      hmacConfigured: Boolean(hmacSecret),
      approvedByHuman,
    })
    if (gate.kind === "refuse") {
      return jsonNoStore(
        {
          error: gate.message,
          error_code: gate.errorCode,
          tier,
          requiresApproval: true,
          requiresSignedToken: true,
          argsHash,
        },
        gate.status,
      )
    }
    if (approvalToken && hmacSecret) {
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
    }
    if (!tokenVerified) {
      // Unreachable while decideApprovalGate refuses every Tier >= 2 request without a token and a
      // secret; kept so that a future change to the gate cannot let an unverified request through.
      return jsonNoStore({ error: "Approval could not be verified. Nothing was run.", tier, requiresApproval: true, argsHash }, 409)
    }
  }

  // Recorded approval is the verified token only; the browser's approvedByHuman flag approves nothing.
  const effectiveApproved = tokenVerified

  // Tier 3 additionally requires owner, admin, or operator role.
  if (!retryingReserved && tier === 3) {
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

  // Reserve before dispatch: the submission, its request hash and the exact input bytes are durable before the
  // worker is contacted. The database re-checks membership, project ownership and the expected hash.
  let transitionFirst = true
  // Engine identity is decided by trusted server configuration only — never by client arguments.
  // A worker-configured deployment runs OSIRIS_NODE_BETA; tier-1 commands without a configured
  // worker run the in-process TypeScript engine (BUILTIN_SERVER_SIMULATOR); anything else is
  // attributed later, if and when it is actually dispatched. Computed for every request (also
  // retries of reserved runs) so every trusted write can carry one-time attribution.
  const workerConfigured = Boolean(process.env.OSIRIS_CLI_WORKER_URL?.trim())
  const engineId = workerConfigured
    ? "OSIRIS_NODE_BETA"
    : tier === 1
      ? "BUILTIN_SERVER_SIMULATOR"
      : null
  if (ledger && !retryingReserved) {
    const { data: reservedRows, error: reserveErr } = await ledger.rpc("reserve_cli_run", {
      r: {
        org_id: orgId, workspace_id: workspaceId, project_id: projectId ?? null, actor_id: user.id,
        command: command.cmd, args: identity.argv, governance_tier: tier, approved_by: effectiveApproved ? user.id : null,
        file: inputs?.[0]?.path ?? null, expected_input_sha256: identity.inputSha256,
        request_sha256: reqSha, idempotency_key: submissionKey,
        engine_id: engineId,
      },
    })
    if (reserveErr) {
      const r = reserveErrorResponse(reserveErr.message)
      return jsonNoStore({ error: r.error, error_code: r.errorCode, status: "REFUSED", runId, submissionKey }, r.status)
    }
    const reservation = (Array.isArray(reservedRows) ? reservedRows[0] : reservedRows) as
      | { run_id: string; reserved: boolean; conflict: boolean; execution_status: LedgerStatus }
      | undefined
    if (!reservation) return jsonNoStore({ error: "The run could not be reserved. Nothing was run.", error_code: "RESERVATION_FAILED", runId }, 500)
    if (reservation.conflict) return jsonNoStore({ ...RUN_ID_CONFLICT, runId: reservation.run_id, submissionKey }, 409)
    ledgerRunId = reservation.run_id
    ledgerStatus = reservation.execution_status
    if (!reservation.reserved) {
      // A concurrent identical submission reserved it first.
      const act = actionForExisting({ request_sha256: reqSha, execution_status: ledgerStatus }, reqSha)
      if (act.kind === "replay") {
        const { data: row } = await supabase.from("cli_runs").select(LEDGER_ROW_COLUMNS).eq("id", ledgerRunId).maybeSingle()
        if (row) return storedRunResponse(row as unknown as StoredRunRow, ledgerStatus, submissionKey)
      }
    }
  }
  if (ledger && ledgerRunId) {
    transitionFirst = actionForExisting({ request_sha256: reqSha, execution_status: ledgerStatus }, reqSha).kind === "dispatch" &&
      (ledgerStatus === "queued" || ledgerStatus === "not_dispatched" || ledgerStatus === "unknown")
    // The worker gets the frozen snapshot, never a fresh read: a retry sends exactly what was reserved.
    const { data: snapshot, error: snapErr } = await ledger
      .from("cli_run_inputs").select("path, sha256, content").eq("run_id", ledgerRunId).eq("org_id", orgId)
    if (snapErr) return jsonNoStore({ error: "The reserved input could not be read. Nothing was dispatched.", error_code: "LEDGER_UNAVAILABLE", runId: ledgerRunId }, 503)
    inputs = snapshot && snapshot.length > 0 ? (snapshot as WorkerInput[]) : projectId && FILE_INPUT_COMMANDS.has(command.cmd) ? [] : undefined
    if (inputs && inputs.length === 0) {
      return jsonNoStore({ error: "This run has no reserved input. Nothing was dispatched.", error_code: "INPUT_NOT_FOUND", runId: ledgerRunId }, 409)
    }
    runId = ledgerRunId
  }

  const transition = async (to: LedgerStatus, extra: Record<string, unknown> = {}) => {
    if (!ledger || !ledgerRunId) return null
    // One-time engine attribution travels with the transition: the trusted writer may set
    // engine_id exactly once, while the stored value is still NULL. Never rewritten after.
    const { error } = await ledger.rpc("transition_cli_run", { t: { run_id: ledgerRunId, request_sha256: reqSha, to, engine_id: engineId ?? undefined, ...extra } })
    if (!error) ledgerStatus = to
    return error
  }

  if (ledger && transitionFirst) {
    const err = await transition("dispatched")
    if (err) return jsonNoStore({ error: "The run could not be marked as dispatched, so it was not sent. Retry with the same run id.", error_code: "LEDGER_UNAVAILABLE", details: err.message, runId, submissionKey }, 503)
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

    const sendChunk = async (chunk: CliStreamChunk) => {
      if (!channelReady) return
      await channel.send({
        type: "broadcast",
        event: "cli_chunk",
        payload: { runId, ...chunk },
      })
    }

    const execution = await executeTier1WithCapabilityFallback({
      command,
      execute: async () =>
        await executeOsirisCli({
          orgId,
          workspaceId,
          runId,
          command,
          supabase,
          inputs,
          onChunk: sendChunk,
        }),
      fallback: () =>
        runInProcessTier1({
          orgId,
          workspaceId,
          command,
          supabase,
          inputs,
          onChunk: sendChunk,
        }),
    })
    const result =
      execution.fallbackReason !== null
        ? (() => {
            const fallbackNote =
              `[fallback] requested=osiris-cli-worker actual=in-process TypeScript engine; ` +
              `errorCode=UNSUPPORTED_CAPABILITY; reason=${execution.fallbackReason}\n`
            const stdout = `${fallbackNote}${execution.result.stdout}`
            return {
              ...execution.result,
              stdout,
              artifactSha256: computeArtifactDigest(identity.argv, stdout, execution.result.stderr),
            }
          })()
        : execution.result

    if (ledger) return await finishWithLedger()

    async function finishWithLedger() {
      const outcome =
        result.errorCode === "BACKEND_REQUIRED"
          ? { to: "not_dispatched" as const, evidenceClass: "NONE" as const, errorCode: "BACKEND_REQUIRED" }
          : result.errorCode === "INPUT_REQUIRED"
            ? { to: "rejected" as const, evidenceClass: "NONE" as const, errorCode: "INPUT_REQUIRED" }
            : outcomeOf(result, hardware)
      const executionStatus = executionStatusOf(result)
      const terminal = ["succeeded", "failed", "rejected", "cancelled"].includes(outcome.to)
      const already = outcome.to === "running" && ledgerStatus === "running"
      const err = already
        ? null
        : await transition(
            outcome.to,
            terminal
              ? {
                  error_code: outcome.errorCode,
                  exit_code: result.exitCode,
                  stdout_excerpt: result.stdout.slice(0, 8192),
                  stderr_excerpt: result.stderr.slice(0, 4096),
                  artifact_sha256: result.artifactSha256,
                  evidence_class: outcome.evidenceClass,
                  hardware,
                  shots_used: outcome.to === "succeeded" ? requestedShots : 0,
                  duration_ms: result.durationMs,
                }
              : { error_code: outcome.errorCode },
          )
      const base = { runId, submissionKey, ledgerStatus: err ? "dispatched" : outcome.to, executionStatus, recorded: !err }
      if (err) {
        return jsonNoStore(
          { ...base, error: "The worker answered but the outcome could not be recorded. Retry with the same run id: the worker returns its recorded result without running again.", error_code: "LEDGER_WRITE_FAILED", details: err.message },
          500,
        )
      }
      if (outcome.to === "running") {
        return jsonNoStore({ ...base, error: "This run is still executing. Check it again with the same run id; nothing new was started.", error_code: "RUN_IN_PROGRESS" }, 409)
      }
      if (outcome.to === "not_dispatched") {
        return jsonNoStore({ ...result, ...base, retry: "Nothing ran. Retry with the same run id once the worker is reachable." }, 503)
      }
      if (outcome.to === "unknown") {
        return jsonNoStore({ ...result, ...base, retry: "Retry with the same run id: if the run finished, the worker returns its recorded result instead of running it again." }, 502)
      }
      if (channelReady) {
        await channel.send({
          type: "broadcast",
          event: "cli_complete",
          payload: { runId, exitCode: result.exitCode, durationMs: result.durationMs, artifactSha256: result.artifactSha256, evidenceClass: outcome.evidenceClass, hardware },
        })
      }
      return jsonNoStore(
        {
          ...result,
          ...base,
          evidenceClass: outcome.evidenceClass,
          errorCode: outcome.errorCode ?? result.errorCode,
          hardware,
          verificationStatus: "UNVERIFIED_CLI_OUTPUT",
          projectId: projectId ?? null,
          replayed: result.workerStatus === "replayed",
        },
        outcome.to === "succeeded" ? 200 : outcome.to === "rejected" && outcome.errorCode === "RUN_ID_CONFLICT" ? 409 : 422,
      )
    }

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

    // The runs ledger is append-only evidence: the server writes it with its own
    // authority, never with the requesting user's privileges.
    const writer = runWriterClient()
    const { data: runRow, error: insertErr } = await (writer ?? supabase)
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
