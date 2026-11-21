#!/usr/bin/env node
/**
 * OSIRIS Independent Verifier Worker (Sprint 2 / S2-04).
 *
 * Runs out-of-band with `service_role` credentials (never inside public web routes),
 * inspects recent `public.cli_runs`, independently recomputes deterministic SHA-256
 * input/output digest parity, signs an HMAC-SHA256 `verifier_signature`, and writes
 * immutable `VERIFIED` or `FAILED_PARITY` rows to `public.verified_dispositions`.
 *
 * Usage:
 *   node scripts/osiris-verifier-worker.mjs --once
 *   node scripts/osiris-verifier-worker.mjs
 */
import { createHash, createHmac } from "node:crypto"
import { hostname } from "node:os"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

export function computeInputSha256(command, args) {
  return createHash("sha256")
    .update(JSON.stringify({ command, args: Array.isArray(args) ? args : [] }), "utf8")
    .digest("hex")
}

export function computeOutputSha256(args, stdoutExcerpt, stderrExcerpt) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        argv: Array.isArray(args) ? args : [],
        stdout: stdoutExcerpt ?? "",
        stderr: stderrExcerpt ?? "",
      }),
      "utf8",
    )
    .digest("hex")
}

export function signVerificationRecord({ orgId, cliRunId, verifiedStatus, inputSha256, outputSha256, verifierId }, secret) {
  return createHmac("sha256", secret)
    .update(`${orgId}:${cliRunId}:${verifiedStatus}:${inputSha256}:${outputSha256}:${verifierId}`, "utf8")
    .digest("hex")
}

export async function verifyPendingRuns({
  supabaseUrl,
  serviceKey,
  verifierSecret,
  verifierId = `osiris-verifier@${hostname()}`,
  fetchImpl = fetch,
}) {
  if (!supabaseUrl || !serviceKey || !verifierSecret || verifierSecret.length < 24) {
    throw new Error("Missing Supabase URL, service key, or OSIRIS_VERIFIER_HMAC_SECRET (>= 24 chars)")
  }

  const base = supabaseUrl.replace(/\/$/, "")
  const headers = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    Accept: "application/json",
    "Content-Type": "application/json",
  }

  const runsRes = await fetchImpl(
    `${base}/rest/v1/cli_runs?select=id,org_id,command,args,exit_code,stdout_excerpt,stderr_excerpt,artifact_sha256&order=created_at.desc&limit=50`,
    { headers },
  )
  if (!runsRes.ok) throw new Error(`Failed to fetch cli_runs (HTTP ${runsRes.status})`)
  const runs = await runsRes.json()

  const existingRes = await fetchImpl(
    `${base}/rest/v1/verified_dispositions?select=cli_run_id&limit=200`,
    { headers },
  )
  const existingRows = existingRes.ok ? await existingRes.json() : []
  const alreadyVerified = new Set((Array.isArray(existingRows) ? existingRows : []).map((r) => r.cli_run_id))

  const summary = { inspected: 0, verified: 0, failedParity: 0, skipped: 0 }

  for (const run of Array.isArray(runs) ? runs : []) {
    if (alreadyVerified.has(run.id)) {
      summary.skipped += 1
      continue
    }
    summary.inspected += 1

    const inputSha256 = computeInputSha256(run.command, run.args)
    const outputSha256 = computeOutputSha256(run.args, run.stdout_excerpt, run.stderr_excerpt)
    const parityOk = run.exit_code === 0 && typeof run.artifact_sha256 === "string" && run.artifact_sha256 === outputSha256
    const verifiedStatus = parityOk ? "VERIFIED" : "FAILED_PARITY"

    const verifierSignature = signVerificationRecord(
      {
        orgId: run.org_id,
        cliRunId: run.id,
        verifiedStatus,
        inputSha256,
        outputSha256,
        verifierId,
      },
      verifierSecret,
    )

    const insertRes = await fetchImpl(`${base}/rest/v1/verified_dispositions`, {
      method: "POST",
      headers: { ...headers, Prefer: "resolution=ignore-duplicates,return=minimal" },
      body: JSON.stringify({
        org_id: run.org_id,
        cli_run_id: run.id,
        source_status: "PREVIEW_COMPLETE",
        verified_status: verifiedStatus,
        input_sha256: inputSha256,
        output_sha256: outputSha256,
        verifier_signature: verifierSignature,
        verifier_id: verifierId,
      }),
    })

    if (insertRes.ok) {
      if (parityOk) summary.verified += 1
      else summary.failedParity += 1
    }
  }

  return summary
}

const thisFile = fileURLToPath(import.meta.url)
if (resolve(process.argv[1] ?? "") === resolve(thisFile)) {
  const once = process.argv.includes("--once")
  const intervalMs = Math.max(Number(process.env.OSIRIS_VERIFIER_INTERVAL_MS ?? 60_000), 10_000)

  const runTick = async () => {
    const res = await verifyPendingRuns({
      supabaseUrl: process.env.OSIRIS_SUPABASE_URL ?? process.env.OSIRIS_WORKSPACE_SUPABASE_URL,
      serviceKey: process.env.OSIRIS_SUPABASE_SERVICE_KEY,
      verifierSecret: process.env.OSIRIS_VERIFIER_HMAC_SECRET,
    })
    console.log(`[osiris-verifier] ${new Date().toISOString()}`, JSON.stringify(res))
  }

  runTick()
    .then(() => {
      if (once) process.exit(0)
      setInterval(() => {
        void runTick().catch((err) => console.error("[osiris-verifier] error:", err.message))
      }, intervalMs)
    })
    .catch((err) => {
      console.error("[osiris-verifier] fatal:", err.message)
      process.exit(1)
    })
}
