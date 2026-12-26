#!/usr/bin/env node
/**
 * Distributed OSIRIS CLI Queue Consumer Worker (Sprint 5 / S5-04; Gate C hardening M3).
 *
 * Neon mode uses only NEON_WORKER_DATABASE_URL, never a web/owner login. Lease
 * and completion functions are restricted to qal_worker. The legacy transport is
 * available for rollback only. There is no retry across storage backends.
 *
 * Gate C (crash-safe recovery) semantics:
 * - Leases: a claimed job's `started_at` is its lease. A live consumer refreshes
 *   (`heartbeats`) it every OSIRIS_HEARTBEAT_MS. A job whose lease is stale is treated as
 *   abandoned by its consumer and reconciled, never assumed dead-or-alive blindly.
 * - Reconciliation re-POSTs the *identical* request (same runId + frozen args + input digest)
 *   to the sandbox worker, which arbitrates by run id, request digest, and boot id:
 *     done{replayed:true}  → the original execution completed: persist its recorded result.
 *     status:"in_progress" → a live attempt still owns the run: skip, never double-execute.
 *     status:"interrupted" → outcome UNKNOWN (boot changed, no recorded result): terminal
 *                            dead_letter with UNKNOWN_OUTCOME; never automatically re-run.
 *     status:"conflict"    → the run id was already used for a different payload: terminal.
 * - A dispatch whose outcome cannot be reconciled (sandbox unreachable) is never silently
 *   retried past a bounded number of reconciliation attempts; it is marked UNKNOWN_OUTCOME.
 * - Undeliverable dispatches (connection refused before any execution) may requeue within
 *   max_attempts as WORKER_UNAVAILABLE; nothing was executed, so a retry is safe.
 *
 * Usage:
 *   node scripts/osiris-queue-worker.mjs                # continuous polling loop
 *   node scripts/osiris-queue-worker.mjs --once         # process at most one job and exit
 *   node scripts/osiris-queue-worker.mjs --reconcile-once  # one reconciliation pass and exit
 */
import crypto from "node:crypto"
import os from "node:os"
import { pathToFileURL } from "node:url"

const NEON = process.env.QAL_IDENTITY_BACKEND === "neon"
const SUPABASE_URL = NEON ? "" : (process.env.SUPABASE_URL ?? process.env.OSIRIS_WORKSPACE_SUPABASE_URL ?? "").trim().replace(/\/$/, "")
const SERVICE_KEY = NEON ? "" : (process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim()
const CLI_WORKER_URL = (process.env.OSIRIS_CLI_WORKER_URL ?? "http://127.0.0.1:8790").trim().replace(/\/$/, "")
const CLI_WORKER_TOKEN = (process.env.OSIRIS_CLI_WORKER_TOKEN ?? "").trim()
const WORKER_ID = process.env.OSIRIS_QUEUE_WORKER_ID?.trim() || `queue-worker-${os.hostname()}-${process.pid}`
// Fence completions from an earlier process even when its configured name was reused.
const LEASE_OWNER = WORKER_ID.slice(0, 80) + ":" + crypto.randomUUID()
const MAX_ORG_CONCURRENCY = Math.min(16, Math.max(1, Number(process.env.OSIRIS_MAX_ORG_CONCURRENCY ?? 4)))
const POLL_MS = Math.max(1000, Number(process.env.OSIRIS_QUEUE_POLL_MS ?? 3000))
const RUN_ONCE = process.argv.includes("--once")
const RECONCILE_ONCE = process.argv.includes("--reconcile-once")
/** Lease floor keeps prod safe; a live consumer's heartbeat keeps its lease fresh, and the
 * sandbox worker's own arbitration (replay/in-progress/conflict) fences any racing reconcile. */
const LEASE_SECONDS = Math.max(5, Number(process.env.OSIRIS_LEASE_SECONDS ?? 300))
const HEARTBEAT_MS = Math.max(0, Number(process.env.OSIRIS_HEARTBEAT_MS ?? 30_000))
const RECONCILE_MAX = Math.max(1, Number(process.env.OSIRIS_RECONCILE_MAX ?? 3))

const sbHeaders = {
  apikey: SERVICE_KEY,
  Authorization: `Bearer ${SERVICE_KEY}`,
  "Content-Type": "application/json",
}

// File commands that must arrive with delivered inputs (mirrors lib/osiris/cli-contracts.ts).
// The sandbox worker refuses any file command whose file is not among the delivered inputs.
export const FILE_INPUT_COMMANDS = new Set(["compile", "sim", "inspect"])
export const NODE_BETA_ENGINE = "OSIRIS_NODE_BETA"

/**
 * Parse the claimed job's args into { argv, input }.
 * Frozen shape: { argv, input: { path, sha256, content } } — enqueued by the queue route
 * after server-side hashing. Legacy shape: a plain argv array (no input was freezeable at
 * enqueue time; file commands will be refused by the sandbox worker rather than guessed).
 */
export function parseJobArgs(args) {
  if (Array.isArray(args)) {
    if (!args.every((a) => typeof a === "string")) return null
    return { argv: args, input: null }
  }
  if (args && typeof args === "object") {
    const { argv, input } = args
    if (!Array.isArray(argv) || !argv.every((a) => typeof a === "string" && a.length <= 4096) || argv.length === 0) {
      return null
    }
    if (input === undefined || input === null) return { argv, input: null }
    if (!input || typeof input !== "object") return null
    const { path, sha256, content } = input
    if (
      typeof path !== "string" || !path || path.length > 240 || path.startsWith("/") || path.includes("..") ||
      typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256) ||
      typeof content !== "string" || Buffer.byteLength(content, "utf8") > 64 * 1024
    ) {
      return null
    }
    return { argv, input: { path, sha256, content } }
  }
  return null
}

/**
 * Classify the sandbox worker's NDJSON frames into a recovery decision.
 * Kinds: completed (fresh exit 0) | replayed (recorded result returned, no execution),
 * in_progress (a live attempt owns the run), interrupted (outcome UNKNOWN), conflict
 * (run id reused for a different payload), refused (deterministic refusal), no_done.
 */
export function classifyFrames(frames) {
  const done = frames.find((f) => f && f.type === "done")
  if (!done) return { kind: "no_done", exitCode: -1 }
  const exitCode = typeof done.exitCode === "number" ? done.exitCode : -1
  if (done.replayed === true) return { kind: "replayed", exitCode }
  if (done.status === "in_progress") return { kind: "in_progress", exitCode }
  if (done.status === "interrupted") return { kind: "interrupted", exitCode }
  if (done.status === "conflict") return { kind: "conflict", exitCode }
  return { kind: exitCode === 0 ? "completed" : "refused", exitCode }
}

async function neonRpc(statement, params) {
  try {
    const { workerQuery } = await import("../lib/neon/worker.ts")
    const rows = await workerQuery("cli", statement, params)
    return rows[0] ?? null
  } catch {
    // Never expose PG diagnostics, connection URLs, or frozen inputs in worker logs.
    throw new Error("Neon queue request failed")
  }
}

function leaseSimulation(staleSeconds) {
  return neonRpc("select * from qal.lease_simulation($1,$2,$3)", [LEASE_OWNER, MAX_ORG_CONCURRENCY, staleSeconds])
}

function updateSimulation(jobId, change) {
  return neonRpc("select * from qal.simulation_progress($1,$2,$3::jsonb)",
    [jobId, LEASE_OWNER, change === null ? null : JSON.stringify(change)])
}

async function claimNextJob() {
  if (NEON) return leaseSimulation(null)
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/claim_next_cli_job`, {
    method: "POST",
    headers: sbHeaders,
    body: JSON.stringify({
      p_worker_id: WORKER_ID,
      p_max_org_concurrency: MAX_ORG_CONCURRENCY,
    }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) {
    throw new Error(`claim_next_cli_job failed (${res.status}): ${await res.text()}`)
  }
  const rows = await res.json()
  return Array.isArray(rows) && rows.length > 0 ? rows[0] : null
}

async function updateJob(jobId, patch) {
  if (NEON) return updateSimulation(jobId, patch)
  const res = await fetch(`${SUPABASE_URL}/rest/v1/cli_job_queue?id=eq.${encodeURIComponent(jobId)}`, {
    method: "PATCH",
    headers: { ...sbHeaders, Prefer: "return=minimal" },
    body: JSON.stringify(patch),
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) {
    console.error(`[osiris-queue-worker] failed updating job ${jobId}: ${res.status}`)
  }
}

async function readJob(jobId) {
  if (NEON) return updateSimulation(jobId, null)
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/cli_job_queue?id=eq.${encodeURIComponent(jobId)}&select=*`,
    { headers: sbHeaders, signal: AbortSignal.timeout(10_000) },
  )
  if (!res.ok) return null
  const rows = await res.json()
  return Array.isArray(rows) && rows.length > 0 ? rows[0] : null
}

async function recordCliRun(job, out) {
  if (NEON) return // simulation_progress commits terminal state and evidence atomically.
  await fetch(`${SUPABASE_URL}/rest/v1/cli_runs`, {
    method: "POST",
    headers: { ...sbHeaders, Prefer: "return=minimal" },
    body: JSON.stringify({
      id: job.id,
      org_id: job.org_id,
      workspace_id: job.workspace_id,
      project_id: job.project_id ?? null,
      actor_id: job.requested_by,
      command: job.command,
      // Content-stripped, engine-labeled evidence: which argv ran, on which engine, against
      // which input digest. Raw source bytes stay in the frozen job row / projects table.
      args: {
        argv: out.argv,
        input_sha256: out.inputSha256,
        // Deterministic scientific-result digest (worker-recomputed when available):
        // stable across separate executions of the same decided input. Semantically
        // separate from the execution receipt digest `artifact_sha256`.
        result_sha256: out.resultSha256,
        engine: NODE_BETA_ENGINE,
      },
      governance_tier: job.governance_tier ?? 1,
      exit_code: out.exitCode,
      stdout_excerpt: out.stdout.slice(0, 8192),
      stderr_excerpt: out.stderr.slice(0, 4096),
      artifact_sha256: out.artifactSha256,
      evidence_class: "SIMULATED",
      // Authoritative engine identity, written by trusted execution infrastructure only.
      // The engine label inside args.jsonb stays evidence text; this column is the fact.
      engine_id: NODE_BETA_ENGINE,
      hardware: false,
      shots_used: 0,
      duration_ms: out.durationMs,
    }),
    signal: AbortSignal.timeout(10_000),
  })
}

async function markTerminal(job, status, extra) {
  await updateJob(job.id, {
    status,
    completed_at: new Date().toISOString(),
    ...extra,
  })
}

/** Neon never dispatches a provider, agent, or physical hardware command. */
export function verifiedSimulation(job, parsed) {
  if (job.governance_tier !== 1 || !FILE_INPUT_COMMANDS.has(job.command) || !parsed?.input ||
      crypto.createHash("sha256").update(parsed.input.content).digest("hex") !== parsed.input.sha256) return false
  const { argv, input } = parsed
  if (argv[0] !== job.command || argv[1] !== input.path || !/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(input.path)) return false
  if (job.command === "inspect") return argv.length === 2
  if (job.command === "compile") return argv.length === 4 && argv[2] === "--target" &&
    ["openqasm3", "qiskit", "ir"].includes(argv[3])
  return argv[2] === "--shots" && /^[1-9]\d*$/.test(argv[3]) && Number(argv[3]) <= 100000 &&
    argv[4] === "--noise" && ["ideal", "depolarizing", "heron_r2", "qccd"].includes(argv[5]) &&
    (argv.length === 6 || (argv.length === 8 && argv[6] === "--seed" &&
      /^\d+$/.test(argv[7]) && Number(argv[7]) <= 2147483647))
}

function runEvidence(out) {
  return NEON ? { result_sha256: out.resultSha256, duration_ms: out.durationMs } : {}
}

/** Dispatch the job's frozen request to the sandbox worker (identical bytes every time). */
async function runJobOnSandbox(job) {
  if (!CLI_WORKER_TOKEN) {
    throw new Error("OSIRIS_CLI_WORKER_TOKEN is not configured")
  }
  const parsed = parseJobArgs(job.args)
  if (!parsed) {
    throw new Error(`job ${job.id} has unparseable args (${typeof job.args}); refusing to execute guessed inputs`)
  }
  if (NEON && !verifiedSimulation(job, parsed)) {
    throw new Error("Worker requires a matching frozen tier-1 simulation input")
  }
  const fileCommand = FILE_INPUT_COMMANDS.has(job.command)
  if (fileCommand && !parsed.input) {
    throw new Error(`file command '${job.command}' was enqueued without a frozen input snapshot; the queue executes saved revisions only`)
  }
  const started = Date.now()
  // While this dispatch is in flight, refresh the lease so no other consumer reconciles it
  // (fencing is additionally enforced by the sandbox worker's run-id arbitration).
  const heartbeat = HEARTBEAT_MS > 0
    ? setInterval(() => {
        updateJob(job.id, { started_at: new Date().toISOString() }).catch(() => {})
      }, HEARTBEAT_MS)
    : null
  let res
  try {
    res = await fetch(`${CLI_WORKER_URL}/v1/cli/run`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${CLI_WORKER_TOKEN}`,
      },
      body: JSON.stringify({
        orgId: job.org_id,
        workspaceId: job.workspace_id,
        runId: job.id,
        argv: parsed.argv,
        timeoutMs: 120_000,
        inputs: parsed.input ? [parsed.input] : [],
      }),
      signal: AbortSignal.timeout(125_000),
    })
  } finally {
    if (heartbeat) clearInterval(heartbeat)
  }

  if (!res.ok) {
    throw new Error(`CLI worker HTTP ${res.status}: ${await res.text()}`)
  }

  const rawNdjson = await res.text()
  let stdout = ""
  let stderr = ""
  let exitCode = -1
  let doneFlags = {}

  for (const line of rawNdjson.split("\n")) {
    if (!line.trim()) continue
    try {
      const frame = JSON.parse(line)
      if (frame.stream === "stdout") stdout += frame.text ?? ""
      else if (frame.stream === "stderr") stderr += frame.text ?? ""
      else if (frame.type === "done") {
        exitCode = typeof frame.exitCode === "number" ? frame.exitCode : -1
        doneFlags = frame
      }
    } catch {
      // Ignore partial frame lines
    }
  }

  const durationMs = Date.now() - started
  const inputSha256 = parsed.input?.sha256 ?? null
  // Deterministic scientific-result digest: prefer the sandbox worker's own authoritative
  // `metrics_sha256` (hashes command + verified inputs + exit code + program output only);
  // fall back to an equivalent client-side canonicalization for older workers. Volatile
  // execution fields (wall-clock duration, run identity) are excluded from THIS digest on
  // purpose — they belong to the execution receipt (artifact_sha256), which intentionally
  // differs between two separate executions of the same decided input.
  const resultSha256 =
    doneFlags?.metrics_sha256 ?? deterministicResultDigest(parsed.argv, inputSha256, exitCode, stdout, stderr)
  const artifactSha256 = crypto
    .createHash("sha256")
    .update(JSON.stringify({ jobId: job.id, orgId: job.org_id, argv: parsed.argv, inputSha256, exitCode, stdout, stderr }))
    .digest("hex")

  return { exitCode, stdout, stderr, durationMs, artifactSha256, resultSha256, argv: parsed.argv, inputSha256, doneFlags }
}

/**
 * Client-side fallback for the deterministic scientific-result digest when the sandbox
 * worker's done frame lacks `metrics_sha256` (pre-Gate-D workers). Strips volatile
 * worker status lines (`[worker] exit=... duration_ms=...`) before hashing. This digest
 * is stable across separate executions of the same decided input; it is a different
 * value from the worker's own authoritative `metrics_sha256` (different canonical shape),
 * and both are semantically separate from the execution receipt `artifact_sha256`.
 */
export function deterministicResultDigest(argv, inputSha256, exitCode, stdout, stderr) {
  const cleanText = (t) =>
    (t ?? "")
      .split("\n")
      .filter((l) => !/^\[worker\] exit=.*duration_ms=/.test(l))
      .join("\n")
  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ argv, inputSha256, exitCode, stdout: cleanText(stdout), stderr: cleanText(stderr) }))
    .digest("hex")
}

/** Reconciliation bookkeeping: durable attempt counter carried in error_message. */
async function bumpReconcileAttempts(job, reason) {
  const prior = Number(/^RECONCILE_PENDING attempts=(\d+)/.exec(job.error_message ?? "")?.[1] ?? 0) + 1
  const msg = `RECONCILE_PENDING attempts=${prior} last=${reason}`.slice(0, 1000)
  if (prior >= RECONCILE_MAX) {
    console.error(`[osiris-queue-worker] job=${job.id} UNRECOVERABLE after ${prior} reconciliation attempts; marking UNKNOWN_OUTCOME (no re-execution)`)
    await markTerminal(job, "dead_letter", {
      error_message: `UNKNOWN_OUTCOME: ${msg}; the prior execution could not be reconciled and will not be re-run automatically`,
    })
    return true
  }
  await updateJob(job.id, { error_message: msg })
  console.error(`[osiris-queue-worker] job=${job.id} reconcile attempt ${prior}/${RECONCILE_MAX}: ${reason}`)
  return false
}

/**
 * Reconcile one stale/running job by re-delivering the identical request to the sandbox
 * worker and acting only on the worker's arbitration. Returns true if a terminal transition
 * was applied.
 */
async function reconcileJob(job) {
  console.log(`[osiris-queue-worker] reconciling job=${job.id} cmd=${job.command} attempt=${job.attempt_count}/${job.max_attempts}`)
  let out
  try {
    out = await runJobOnSandbox(job)
  } catch (err) {
    // Could not re-deliver: the outcome is unknown; bounded bookkeeping, no silent retry.
    return bumpReconcileAttempts(job, err instanceof Error ? err.message : String(err))
  }
  // classifyFrames expects full frames; rebuild a minimal frame set from the parsed run.
  const frames = []
  if (out.stdout) frames.push({ stream: "stdout", text: out.stdout })
  if (out.stderr) frames.push({ stream: "stderr", text: out.stderr })
  frames.push(out.doneFlags.type === "done" ? out.doneFlags : { type: "done", exitCode: out.exitCode })
  if (out.doneFlags.type !== "done") {
    // A 200 response with no done frame is a protocol failure, not an answer about the run:
    // bounded durable bookkeeping, no terminal claim, no silent re-execution.
    return bumpReconcileAttempts(job, `no done frame from sandbox worker (protocol failure)`)
  }
  const decision = classifyFrames(frames)
  if ((decision.kind === "completed" || decision.kind === "replayed") && out.exitCode === 0) {
    await markTerminal(job, "completed", {
      ...runEvidence(out),
      exit_code: out.exitCode,
      stdout_excerpt: out.stdout.slice(0, 8192),
      stderr_excerpt: out.stderr.slice(0, 4096),
      artifact_sha256: out.artifactSha256,
      error_message: decision.kind === "replayed" ? "RECONCILED_FROM_RECORDED_RESULT" : null,
    })
    await recordCliRun(job, out)
    if (decision.kind === "replayed") {
      console.log(`[osiris-queue-worker] job=${job.id} reconciled from the recorded result; the run was NOT executed again`)
    } else {
      console.log(`[osiris-queue-worker] job=${job.id} completed during reconciliation`)
    }
    return true
  }
  if (decision.kind === "in_progress") {
    console.log(`[osiris-queue-worker] job=${job.id} is still owned by a live attempt; leaving it running`)
    return false
  }
  if (decision.kind === "interrupted") {
    console.error(`[osiris-queue-worker] job=${job.id} outcome UNKNOWN (interrupted by a sandbox restart); marking dead_letter, no re-execution`)
    await markTerminal(job, "dead_letter", {
      exit_code: out.exitCode,
      error_message: `UNKNOWN_OUTCOME: ${out.stderr.slice(0, 900) || "sandbox worker restart interrupted the run with no recorded result"}`,
    })
    return true
  }
  // conflict / refused / no_done: deterministically not runnable under this id.
  console.error(`[osiris-queue-worker] job=${job.id} refused by sandbox worker (kind=${decision.kind}, exit=${out.exitCode})`)
  await markTerminal(job, "dead_letter", {
    exit_code: out.exitCode,
    stdout_excerpt: out.stdout.slice(0, 8192),
    stderr_excerpt: out.stderr.slice(0, 4096),
    error_message: out.stderr.slice(0, 1000) || `refused by sandbox worker (${decision.kind})`,
  })
  return true
}

/** One reconciliation pass over jobs whose lease has expired. */
async function reconcileStale() {
  if (NEON) {
    const job = await leaseSimulation(LEASE_SECONDS)
    if (!job) return { candidates: 0, resolved: 0 }
    return { candidates: 1, resolved: (await reconcileJob(job)) ? 1 : 0 }
  }
  const cutoff = new Date(Date.now() - LEASE_SECONDS * 1000).toISOString()
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/cli_job_queue?status=eq.running&started_at=lt.${encodeURIComponent(cutoff)}&select=*&order=started_at.asc&limit=50`,
    { headers: sbHeaders, signal: AbortSignal.timeout(10_000) },
  )
  if (!res.ok) {
    throw new Error(`reconcile query failed (${res.status}): ${await res.text()}`)
  }
  const jobs = await res.json()
  let resolved = 0
  for (const job of Array.isArray(jobs) ? jobs : []) {
    const handled = await reconcileJob(job)
    if (handled) resolved += 1
  }
  return { candidates: Array.isArray(jobs) ? jobs.length : 0, resolved }
}

async function failUndelivered(job, msg) {
  const exhausted = (job.attempt_count ?? 1) >= (job.max_attempts ?? 3)
  await updateJob(job.id, {
    status: exhausted ? "dead_letter" : "queued",
    error_message: `WORKER_UNAVAILABLE: nothing was executed (${msg.slice(0, 900)})`,
    completed_at: exhausted ? new Date().toISOString() : null,
  })
  console.error(`[osiris-queue-worker] job=${job.id} dispatch undelivered (exhausted=${exhausted}): ${msg}`)
}

async function processOnce() {
  const job = await claimNextJob()
  if (!job) return false

  console.log(`[osiris-queue-worker] claimed job=${job.id} org=${job.org_id} cmd=${job.command} attempt=${job.attempt_count}/${job.max_attempts}`)
  try {
    const out = await runJobOnSandbox(job)
    const ok = out.exitCode === 0
    if (NEON && (!ok || out.doneFlags.type !== "done")) {
      // The sandbox arbitrates failures and uncertain delivery under the same run ID.
      await reconcileJob(job)
      return true
    }
    await updateJob(job.id, {
      ...runEvidence(out),
      status: ok ? "completed" : job.attempt_count >= job.max_attempts ? "dead_letter" : "queued",
      exit_code: out.exitCode,
      stdout_excerpt: out.stdout.slice(0, 8192),
      stderr_excerpt: out.stderr.slice(0, 4096),
      artifact_sha256: out.artifactSha256,
      completed_at: ok || job.attempt_count >= job.max_attempts ? new Date().toISOString() : null,
    })

    if (ok) {
      await recordCliRun(job, out)
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    // A request that was never delivered could not have executed anything; a bounded requeue
    // is safe. Anything else (timeout, mid-response failure) leaves the outcome UNKNOWN:
    // reconcile through the worker's own arbitration instead of blindly re-running.
    const undelivered = NEON
      ? ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"].includes(err?.cause?.code)
      : /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed/.test(msg)
    if (undelivered) {
      await failUndelivered(job, msg)
    } else {
      if (NEON) {
        // Do not redispatch after a database failure. Reconciliation acquires
        // the expired lease and asks the sandbox for the recorded result.
        if (msg === "Neon queue request failed") throw err
        await reconcileJob(await readJob(job.id))
        return true
      }
      const handled = await reconcileJob(await readJob(job.id) ?? job)
      if (!handled) {
        // Reconciliation could not close it out: bounded durable bookkeeping on the running job.
        await bumpReconcileAttempts(await readJob(job.id) ?? job, msg)
      }
    }
  }
  return true
}

async function main() {
  if (NEON && (!process.env.NEON_WORKER_DATABASE_URL || !CLI_WORKER_TOKEN)) {
    throw new Error("NEON_WORKER_DATABASE_URL and OSIRIS_CLI_WORKER_TOKEN are required")
  }
  if (!NEON && (!SUPABASE_URL || !SERVICE_KEY)) {
    console.error("[osiris-queue-worker] SUPABASE_URL and SUPABASE_SECRET_KEY are required.")
    process.exit(1)
  }
  if (RECONCILE_ONCE) {
    const { candidates, resolved } = await reconcileStale()
    console.log(`[osiris-queue-worker] --reconcile-once complete (candidates=${candidates}, resolved=${resolved})`)
    return
  }
  if (RUN_ONCE) {
    const processed = await processOnce()
    console.log(`[osiris-queue-worker] --once complete (processed=${processed})`)
    return
  }
  console.log(`[osiris-queue-worker] started workerId=${WORKER_ID} maxOrgConcurrency=${MAX_ORG_CONCURRENCY} leaseSeconds=${LEASE_SECONDS} heartbeatMs=${HEARTBEAT_MS}`)
  for (;;) {
    try {
      const processed = await processOnce()
      if (!processed) {
        // Idle poll: also sweep for abandoned leases so interrupted consumers recover.
        await reconcileStale()
        await new Promise((r) => setTimeout(r, POLL_MS))
      }
    } catch (err) {
      console.error("[osiris-queue-worker] poll error:", err instanceof Error ? err.message : err)
      await new Promise((r) => setTimeout(r, POLL_MS * 2))
    }
  }
}

const INVOKED_AS_MAIN = (() => {
  try {
    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href
  } catch {
    return false
  }
})()

if (INVOKED_AS_MAIN) {
  main().catch((err) => {
    console.error("[osiris-queue-worker] fatal:", err)
    process.exit(1)
  })
}
