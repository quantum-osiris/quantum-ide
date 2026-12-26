#!/usr/bin/env node
/**
 * OSIRIS Independent Verifier Worker (Sprint 2 / S2-04).
 *
 * Runs out-of-band with a dedicated Neon verifier login (legacy Supabase service_role),
 * inspects completed simulated CLI runs, independently recomputes deterministic SHA-256
 * input/output digest parity, signs an HMAC-SHA256 `verifier_signature`, and writes
 * immutable `VERIFIED` or `FAILED_PARITY` rows to the separate verified_dispositions ledger.
 *
 * Usage:
 *   node scripts/osiris-verifier-worker.mjs --once
 *   node scripts/osiris-verifier-worker.mjs
 */
import { computeInputSha256, computeOutputSha256, signVerificationRecord, verifyNeonBatch } from "./osiris-verification.mjs"
export { computeInputSha256, computeOutputSha256, signVerificationRecord, verifyNeonBatch }
import { hostname } from "node:os"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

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

async function neonTick() {
  const { pgConfig } = await import("../lib/neon/database.ts")
  const { Client } = await import("pg")
  const db = new Client(pgConfig(process.env.QAL_VERIFIER_DIRECT_URL, false, true))
  try {
    await db.connect()
    await db.query("begin")
    const { rows } = await db.query(
      `select not (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication)
        and pg_has_role(current_user,'qal_verifier','member')
        and not exists(select 1 from pg_roles r where r.rolname in ('qal_app','qal_import','qal_worker','neon_superuser')
          and pg_has_role(current_user,r.oid,'member'))
        and not exists(select 1 from pg_namespace where nspname='qal' and nspowner=p.oid) as safe
        from pg_roles p where rolname=current_user`,
    )
    if (rows[0]?.safe !== true) throw new Error("Unsafe verifier credentials")
    await db.query("set local role qal_verifier")
    await db.query("set local statement_timeout='10s'")
    const stats = await verifyNeonBatch(db, process.env.OSIRIS_VERIFIER_HMAC_SECRET, undefined, process.env.OSIRIS_VERIFIER_NOT_BEFORE)
    await db.query("commit")
    return stats
  } catch {
    await db.query("rollback").catch(() => {})
    throw new Error("Neon verifier transaction failed")
  } finally {
    await db.end()
  }
}

const thisFile = fileURLToPath(import.meta.url)
if (resolve(process.argv[1] ?? "") === resolve(thisFile)) {
  const once = process.argv.includes("--once")
  const intervalMs = Math.max(Number(process.env.OSIRIS_VERIFIER_INTERVAL_MS ?? 60_000), 10_000)

  const runTick = async () => {
    const res = process.env.QAL_IDENTITY_BACKEND === "neon" ? await neonTick() : await verifyPendingRuns({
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
