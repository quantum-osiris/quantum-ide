// Pure parity and signature functions shared with the private Neon Function.
// No executable entry point, subprocess or legacy transport in this module.
import { createHash, createHmac } from "node:crypto"
import { hostname } from "node:os"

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

/** Native verifier runs on a dedicated connection. The caller owns the transaction. */
export async function verifyNeonBatch(db, verifierSecret, verifierId = `osiris-verifier@${hostname()}`, since) {
  if (!verifierSecret || verifierSecret.length < 24) throw new Error("Missing verifier HMAC secret")
  if (typeof since !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(since) ||
      !Number.isFinite(Date.parse(since))) throw new Error("Missing verifier cutoff")
  const { rows } = await db.query(
    `select r.id,r.org_id,r.command,r.args,r.engine_id,r.exit_code,r.stdout_excerpt,r.stderr_excerpt,r.artifact_sha256
      from qal.cli_runs r where not r.hardware and r.evidence_class='SIMULATED' and r.exit_code is not null
      and r.created_at >= $1::timestamptz and r.command in ('compile','sim','inspect')
      and ((r.engine_id is null and jsonb_typeof(r.args)='array') or r.engine_id='BUILTIN_SERVER_SIMULATOR')
      and not exists(select 1 from qal.verified_dispositions v where v.cli_run_id=r.id)
      order by r.created_at,r.id limit 50`, [since],
  )
  const stats = { inspected: rows.length, verified: 0, failedParity: 0, skipped: 0 }
  for (const run of rows) {
    // Only the trusted engine column permits the queued shape. Never parse
    // user-supplied object args as empty argv, or attest a truncated excerpt.
    const queued = run.engine_id === "BUILTIN_SERVER_SIMULATOR"
    const argv = queued ? run.args?.argv : run.args
    const frozen = !queued || (
      run.args?.engine === run.engine_id &&
      /^[0-9a-f]{64}$/.test(run.args.input_sha256) &&
      /^[0-9a-f]{64}$/.test(run.args.result_sha256) &&
      run.stdout_excerpt.split("\n")[1] === `[input] ${argv?.[1]} sha256=${run.args.input_sha256} (recomputed by in-process engine)` &&
      run.stdout_excerpt.endsWith(`[result] sha256=${run.args.result_sha256}\n`)
    )
    const inputSha256 = queued ? createHash("sha256")
      .update(JSON.stringify({ command: run.command, argv, input_sha256: run.args?.input_sha256 })).digest("hex")
      : computeInputSha256(run.command, argv)
    const outputSha256 = computeOutputSha256(argv, run.stdout_excerpt, run.stderr_excerpt)
    const parity = frozen && Array.isArray(argv) && argv[0] === run.command &&
      argv.every(arg => typeof arg === "string") && run.exit_code === 0 && outputSha256 === run.artifact_sha256
    const verifiedStatus = parity ? "VERIFIED" : "FAILED_PARITY"
    const signature = signVerificationRecord(
      { orgId: run.org_id, cliRunId: run.id, verifiedStatus, inputSha256, outputSha256, verifierId },
      verifierSecret,
    )
    const result = await db.query(
      `insert into qal.verified_dispositions
        (org_id,cli_run_id,verified_status,input_sha256,output_sha256,verifier_signature,verifier_id)
        values ($1,$2,$3,$4,$5,$6,$7) on conflict(cli_run_id) do nothing`,
      [run.org_id, run.id, verifiedStatus, inputSha256, outputSha256, signature, verifierId],
    )
    if (!result.rowCount) stats.skipped++
    else if (parity) stats.verified++
    else stats.failedParity++
  }
  return stats
}
