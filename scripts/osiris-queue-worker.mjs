#!/usr/bin/env node
/**
 * Distributed OSIRIS CLI Queue Consumer Worker (Sprint 5 / S5-04).
 *
 * Claims jobs atomically via `public.claim_next_cli_job(p_worker_id, p_max_org_concurrency)`
 * using Supabase service credentials, dispatches each command to the isolated sandbox
 * worker (`OSIRIS_CLI_WORKER_URL`), handles automatic retry / `dead_letter` transitions
 * on timeout or OOM failures, and records immutable audit rows in `public.cli_runs`.
 *
 * Usage:
 *   node scripts/osiris-queue-worker.mjs            # continuous polling loop
 *   node scripts/osiris-queue-worker.mjs --once     # process at most one job and exit
 */
import crypto from "node:crypto"
import os from "node:os"

const SUPABASE_URL = (process.env.SUPABASE_URL ?? process.env.OSIRIS_WORKSPACE_SUPABASE_URL ?? "").trim().replace(/\/$/, "")
const SERVICE_KEY = (process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim()
const CLI_WORKER_URL = (process.env.OSIRIS_CLI_WORKER_URL ?? "http://127.0.0.1:8790").trim().replace(/\/$/, "")
const CLI_WORKER_TOKEN = (process.env.OSIRIS_CLI_WORKER_TOKEN ?? "").trim()
const WORKER_ID = process.env.OSIRIS_QUEUE_WORKER_ID?.trim() || `queue-worker-${os.hostname()}-${process.pid}`
const MAX_ORG_CONCURRENCY = Math.min(16, Math.max(1, Number(process.env.OSIRIS_MAX_ORG_CONCURRENCY ?? 4)))
const POLL_MS = Math.max(1000, Number(process.env.OSIRIS_QUEUE_POLL_MS ?? 3000))
const RUN_ONCE = process.argv.includes("--once")

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error("[osiris-queue-worker] SUPABASE_URL and SUPABASE_SECRET_KEY are required.")
  process.exit(1)
}

const sbHeaders = {
  apikey: SERVICE_KEY,
  Authorization: `Bearer ${SERVICE_KEY}`,
  "Content-Type": "application/json",
}

async function claimNextJob() {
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

async function runJobOnSandbox(job) {
  if (!CLI_WORKER_TOKEN) {
    throw new Error("OSIRIS_CLI_WORKER_TOKEN is not configured")
  }
  const started = Date.now()
  const res = await fetch(`${CLI_WORKER_URL}/v1/cli/run`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${CLI_WORKER_TOKEN}`,
    },
    body: JSON.stringify({
      orgId: job.org_id,
      workspaceId: job.workspace_id,
      runId: job.id,
      argv: Array.isArray(job.args) ? job.args : [job.command],
      timeoutMs: 120_000,
    }),
    signal: AbortSignal.timeout(125_000),
  })

  if (!res.ok) {
    throw new Error(`CLI worker HTTP ${res.status}: ${await res.text()}`)
  }

  const rawNdjson = await res.text()
  let stdout = ""
  let stderr = ""
  let exitCode = -1

  for (const line of rawNdjson.split("\n")) {
    if (!line.trim()) continue
    try {
      const frame = JSON.parse(line)
      if (frame.stream === "stdout") stdout += frame.text ?? ""
      else if (frame.stream === "stderr") stderr += frame.text ?? ""
      else if (frame.type === "done") exitCode = typeof frame.exitCode === "number" ? frame.exitCode : -1
    } catch {
      // Ignore partial frame lines
    }
  }

  const durationMs = Date.now() - started
  const artifactSha256 = crypto
    .createHash("sha256")
    .update(JSON.stringify({ jobId: job.id, exitCode, stdout, stderr }))
    .digest("hex")

  return { exitCode, stdout, stderr, durationMs, artifactSha256 }
}

async function processOnce() {
  const job = await claimNextJob()
  if (!job) return false

  console.log(`[osiris-queue-worker] claimed job=${job.id} org=${job.org_id} cmd=${job.command} attempt=${job.attempt_count}/${job.max_attempts}`)
  try {
    const out = await runJobOnSandbox(job)
    const ok = out.exitCode === 0
    await updateJob(job.id, {
      status: ok ? "completed" : job.attempt_count >= job.max_attempts ? "dead_letter" : "queued",
      exit_code: out.exitCode,
      stdout_excerpt: out.stdout.slice(0, 8192),
      stderr_excerpt: out.stderr.slice(0, 4096),
      artifact_sha256: out.artifactSha256,
      completed_at: ok || job.attempt_count >= job.max_attempts ? new Date().toISOString() : null,
    })

    if (ok) {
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
          args: job.args ?? [],
          governance_tier: job.governance_tier ?? 1,
          exit_code: out.exitCode,
          stdout_excerpt: out.stdout.slice(0, 8192),
          stderr_excerpt: out.stderr.slice(0, 4096),
          artifact_sha256: out.artifactSha256,
          evidence_class: "SIMULATED",
          hardware: false,
          shots_used: 0,
          duration_ms: out.durationMs,
        }),
        signal: AbortSignal.timeout(10_000),
      })
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const exhausted = (job.attempt_count ?? 1) >= (job.max_attempts ?? 3)
    await updateJob(job.id, {
      status: exhausted ? "dead_letter" : "queued",
      error_message: msg.slice(0, 1000),
      completed_at: exhausted ? new Date().toISOString() : null,
    })
    console.error(`[osiris-queue-worker] job=${job.id} error (exhausted=${exhausted}): ${msg}`)
  }
  return true
}

async function main() {
  if (RUN_ONCE) {
    const processed = await processOnce()
    console.log(`[osiris-queue-worker] --once complete (processed=${processed})`)
    return
  }
  console.log(`[osiris-queue-worker] started workerId=${WORKER_ID} maxOrgConcurrency=${MAX_ORG_CONCURRENCY}`)
  for (;;) {
    try {
      const processed = await processOnce()
      if (!processed) {
        await new Promise((r) => setTimeout(r, POLL_MS))
      }
    } catch (err) {
      console.error("[osiris-queue-worker] poll error:", err instanceof Error ? err.message : err)
      await new Promise((r) => setTimeout(r, POLL_MS * 2))
    }
  }
}

main().catch((err) => {
  console.error("[osiris-queue-worker] fatal:", err)
  process.exit(1)
})
