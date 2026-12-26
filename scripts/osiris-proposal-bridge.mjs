#!/usr/bin/env node
/**
 * Local operator bridge for Node 22.18+ and migration 011. Use a private
 * subprocess pipe with QAL_IDENTITY_BACKEND=neon and the worker-only
 * NEON_WORKER_DATABASE_URL. Never log stdout or forward it to a model.
 *
 * The Python supervisor starts node scripts/osiris-proposal-bridge.mjs --once [request-uuid].
 * Read one JSON line. EMPTY ends the process. For CLAIMED, pass only the
 * objective to the local proposal generator with cloud and execution disabled.
 * Send {request_id,allow_cloud:false,result:<osiris-agent-task/v1>} to stdin
 * as UTF-8 JSON, then close stdin. Read the final SAVED acknowledgment.
 * Failures leave the lease to expire. The database enforces the 30-minute
 * deadline and rejects stale leases, archived projects and changed objectives.
 */
import { createHash } from "node:crypto"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { workerQuery } from "../lib/neon/worker.ts"
import { parseAgentTask } from "../lib/osiris/agent-task.ts"
import { isUuid } from "../lib/osiris-hosted-workspace/forms.ts"

function requireValid(ok) {
  if (!ok) throw new Error("Invalid local proposal")
}

async function readReply(input) {
  const chunks = []
  let size = 0
  for await (const chunk of input) {
    const bytes = Buffer.from(chunk)
    size += bytes.length
    requireValid(size <= 1024 * 1024)
    chunks.push(bytes)
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)))
}

function disposition(claim, reply) {
  requireValid(reply?.request_id === claim.id && reply.allow_cloud === false && Object.keys(reply).length === 3)
  const raw = reply.result
  const task = parseAgentTask(raw)
  requireValid(task && !task.savedDisposition && task.objective === claim.objective &&
    task.taskId.trim() && task.taskId.length <= 240 && task.reason.length <= 4000 &&
    task.receipt.chainValid && task.receipt.kind === "agents.task" &&
    (raw.allow_cloud === undefined || raw.allow_cloud === false) &&
    (raw.executed === undefined || raw.executed === false))
  requireValid(task.agents.length > 0 && task.agents.every(agent =>
    /^ollama(?::|$)/i.test(agent.provider) && agent.route?.runtime === "ollama" && !agent.route.leftDevice))
  // Project and task bindings come exclusively from the leased database row.
  // Do not save model text, events, raw worker input, or a verification claim.
  return {
    council_task_id: task.taskId,
    objective_sha256: createHash("sha256").update(claim.objective, "utf8").digest("hex"),
    objective_excerpt: Array.from(claim.objective).slice(0, 280).join(""),
    decision: task.decision, reason: task.reason, aiden_verdict: task.aidenVerdict,
    receipt_kind: task.receipt.kind, receipt_hash: task.receipt.hash,
    allow_cloud: false, executed: false,
    routes: task.agents.map(({ role, route }) => ({
      role, runtime: route.runtime, resolved_model: route.resolvedModel,
      resolved_digest: route.digest, left_device: false,
    })),
  }
}

export async function bridgeOnce({ requestId = null, input, send, query = workerQuery }) {
  requireValid(requestId === null || isUuid(requestId))
  const claims = await query("cli", "select * from qal.osiris_claim_proposal_request($1::uuid)", [requestId])
  if (!claims.length) return send({ status: "EMPTY" })
  const [claim] = claims
  requireValid(claims.length === 1 && isUuid(claim.id) && isUuid(claim.lease_id) &&
    (requestId === null || requestId === claim.id) && typeof claim.objective === "string" &&
    claim.objective.trim() && Array.from(claim.objective).length <= 4000)
  await send({ status: "CLAIMED", request_id: claim.id, objective: claim.objective, allow_cloud: false, execution: "NONE" })
  const record = disposition(claim, await readReply(input))
  const saved = await query("cli",
    "select request_id,decision,receipt_hash from qal.osiris_finish_proposal_request($1::uuid,$2::uuid,$3::jsonb)",
    [claim.id, claim.lease_id, JSON.stringify(record)])
  requireValid(saved.length === 1 && saved[0].request_id === claim.id &&
    saved[0].receipt_hash === record.receipt_hash && saved[0].decision === record.decision)
  return send({ status: "SAVED", request_id: claim.id, decision: record.decision, receipt_hash: record.receipt_hash })
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const timeout = setTimeout(() => process.stdin.destroy(new Error("Lease timeout")), 29 * 60_000)
  try {
    requireValid(process.env.QAL_IDENTITY_BACKEND === "neon" && !process.env.VERCEL &&
      process.argv[2] === "--once" && process.argv.length <= 4 && !process.stdin.isTTY && !process.stdout.isTTY)
    await bridgeOnce({
      requestId: process.argv[3], input: process.stdin,
      send: message => process.stdout.write(JSON.stringify(message) + "\n"),
    })
  } catch {
    console.error("Local proposal bridge failed. Check worker access, request ID, lease and local response.")
    process.exitCode = 1
  } finally {
    clearTimeout(timeout)
  }
}
