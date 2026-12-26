// One leased action per invocation. Only the web gateway can open the personal
// vault. No database, shared provider key, user cookie or user-supplied URL.
import { createHash, randomUUID } from "node:crypto"
import { inflateSync } from "node:zlib"
import { cpuOq2 } from "../../../lib/bluequbit/oq2.ts"
import { parseJsonStrict } from "../../../lib/osiris/jcs.ts"

const jobs = "https://app.bluequbit.io/api/v1/jobs"
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const providerId = /^[A-Za-z0-9._:-]{1,160}$/
const limit = 512 * 1024
const digest = text => createHash("sha256").update(text).digest("hex")
const record = x => !!x && typeof x === "object" && !Array.isArray(x)

class Refusal extends Error {}
class GatewayFailure extends Error {}
function check(ok, code = "INVALID_TASK") {
  if (!ok) throw new Refusal(code)
}

async function request(send, url, method, headers, body) {
  const response = await send(url, {
    method, redirect: "error", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(8000),
    headers: { Accept: "application/json", ...headers, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  if (!response.ok) {
    await response.body?.cancel()
    if ([401, 403].includes(response.status)) throw new Refusal("INVALID_CREDENTIAL")
    if (response.status === 429) throw new Refusal("RATE_LIMITED")
    throw new Refusal(response.status >= 500 ? "PROVIDER_UNAVAILABLE" : "PROVIDER_ERROR")
  }
  const chunks = []
  let length = 0
  for await (const chunk of response.body) {
    length += chunk.byteLength
    check(length <= limit, "INVALID_RESPONSE")
    chunks.push(chunk)
  }
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))
  const result = parseJsonStrict(raw, { maxDepth: 16, maxBytes: limit })
  check(record(result), "INVALID_RESPONSE")
  return result
}

function gateway(env, send) {
  const origin = env.QAL_BLUEQUBIT_ORIGIN
  const secret = env.QAL_BLUEQUBIT_WORKER_SECRET
  if (!/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}$/.test(origin ?? "") || !/^[!-~]{32,512}$/.test(secret ?? "")) {
    throw new GatewayFailure("BLUEQUBIT_UNCONFIGURED")
  }
  return async (action, args = {}) => {
    try {
      const result = await request(send, origin + "/api/bluequbit/worker", "POST",
        { Authorization: "Bearer " + secret }, { action, ...args })
      if (result.ok === false) throw new Error()
      return result
    } catch {
      // Lost gateway acknowledgements, including marks, are never retried here.
      throw new GatewayFailure("BLUEQUBIT_GATEWAY_UNAVAILABLE")
    }
  }
}

function validate(task) {
  check(task.tag === task.jobId)
  if (task.op === "test") {
    check(Object.keys(task).sort().join() === "jobId,leaseId,op,tag")
    return null
  }
  check(["estimate", "submit", "poll", "cancel"].includes(task.op))
  check(Number.isSafeInteger(task.shots) && task.shots >= 1 && task.shots <= 4096)
  const encoded = cpuOq2(task.ir)
  if (task.op === "poll" || task.op === "cancel") {
    check(typeof task.providerJobId === "string" && providerId.test(task.providerJobId))
    check(task.submittedSha256 === digest(encoded), "CIRCUIT_CHANGED")
  } else check(task.providerJobId == null && task.submittedSha256 == null)
  return encoded
}

// BlueQubit SDK 0.20.0b1 /api/v1 wire contract. The only accepted device is CPU.
// The endpoint and authorization scheme are fixed at build time.
async function readback(send, api, task, encoded, key) {
  const id = task.providerJobId
  check(!id.includes(key), "INVALID_JOB_ID")
  const read = async () => {
    const data = await api("GET", null, { job_ids: id, limit: "1", need_qc_unprocessed: "True" })
    check(Array.isArray(data) && data.length === 1, "PROVIDER_IDENTITY_MISMATCH")
    const [row] = data
    check(row?.job_id === id && row.device === "cpu" && row.tags?.qal === task.jobId &&
      row.shots === task.shots && row.num_qubits === task.ir.qubits && row.stored_circuit_id == null,
    "PROVIDER_IDENTITY_MISMATCH")
    if (row.qc_unprocessed != null) {
      check(typeof row.qc_unprocessed === "string", "CIRCUIT_CHANGED")
      const bytes = inflateSync(Buffer.from(row.qc_unprocessed, "base64"), { maxOutputLength: limit })
      const qc = parseJsonStrict(new TextDecoder("utf-8", { fatal: true }).decode(bytes), { maxDepth: 8 })
      check(qc?.circuit_type === "Cirq_OQ2" && qc.circuit === encoded, "CIRCUIT_CHANGED")
    }
    return row
  }
  const active = new Set(["RUNNING", "PENDING", "QUEUED"])
  let row = await read()
  if (task.op === "cancel" && active.has(row.run_status)) {
    const ack = await api("PATCH", { job_ids: id, cancel: true })
    check(ack && ack.ret !== "FAILED", "CANCEL_UNCONFIRMED")
    row = await read()
  }
  if (active.has(row.run_status)) return { outcome: "running" }
  check(row.cost === 0, "COST_NOT_ZERO")
  if (row.run_status === "CANCELED") return { outcome: "cancelled" }
  if (["FAILED_VALIDATION", "TERMINATED", "NOT_ENOUGH_FUNDS"].includes(row.run_status)) {
    return { outcome: "failed", error: "PROVIDER_" + row.run_status }
  }
  check(row.run_status === "COMPLETED", "UNKNOWN_PROVIDER_STATUS")
  let counts = row.top_128
  if (!record(counts) || Object.keys(counts).length >= 128) {
    // Never forward SDK authorization to result storage or follow redirects.
    check(typeof row.results_path === "string" && /^https:\/\/(?:[a-z0-9-]+\.)*bluequbit\.io\/[^?#]*\/$/.test(row.results_path)
      && !row.results_path.includes(key), "UNTRUSTED_RESULTS_PATH")
    counts = (await request(send, row.results_path + "metadata.json", "GET", {})).counts
  }
  check(record(counts), "INVALID_COUNTS")
  let total = 0
  for (const [bits, n] of Object.entries(counts)) {
    check(bits.length === task.ir.qubits && /^[01]+$/.test(bits) && Number.isSafeInteger(n) &&
      n >= 0 && n <= task.shots, "INVALID_COUNTS")
    total += n
  }
  check(total === task.shots, "INCOMPLETE_COUNTS")
  const seconds = row.run_start && row.run_end ? (Date.parse(row.run_end) - Date.parse(row.run_start)) / 1000 : null
  check(seconds === null || (Number.isFinite(seconds) && seconds >= 0), "INVALID_RUNTIME")
  return { outcome: "completed", result: {
    providerJobId: id, device: "cpu", shots: task.shots, counts, runtimeSeconds: seconds,
    costUsd: 0, tag: task.jobId, submittedSha256: task.submittedSha256,
  } }
}

async function perform(post, send, task, lease) {
  let marked = false
  try {
    const encoded = validate(task)
    const { apiKey } = await post("credential", lease)
    check(typeof apiKey === "string" && /^[!-~]{8,4096}$/.test(apiKey), "INVALID_CREDENTIAL")
    const api = async (method, body, query) => {
      const url = query ? jobs + "?" + new URLSearchParams(query) : jobs
      const response = await request(send, url, method, {
        Authorization: "SDK " + apiKey, "X-Request-ID": randomUUID(), "User-Agent": "QuantumAgentLab/1.0",
      }, body)
      return response.data
    }
    if (task.op === "test") {
      const data = await api("GET", null, { limit: "1", created_later_than: new Date().toISOString() })
      check(Array.isArray(data), "INVALID_SEARCH_RESPONSE")
      return { outcome: "verified" }
    }
    if (["poll", "cancel"].includes(task.op)) return await readback(send, api, task, encoded, apiKey)

    const input = {
      circuit: { circuit_type: "Cirq_OQ2", circuit: encoded }, device: "cpu",
      force_run: false, job_name: null, shots: task.shots,
    }
    const quote = await api("POST", { ...input, estimate_only: true, asynchronous: false, tags: null })
    check(quote?.estimated_cost === 0, "ESTIMATE_NOT_ZERO")
    check(!quote.error_message && !quote.warning_message && quote.num_qubits === task.ir.qubits &&
      quote.device === "cpu", "ESTIMATE_REJECTED")
    if (task.op === "estimate") return { outcome: "estimated", estimatedCostUsd: 0 }

    // The database additionally checks approval, held credits, budget,
    // cancellation, expiry and key version inside the marker transaction.
    const mark = await post("mark", { ...lease, submittedSha256: digest(encoded) })
    if (mark.ok !== true) throw new GatewayFailure("BLUEQUBIT_MARK_UNCONFIRMED")
    marked = true
    const result = await api("POST", {
      ...input, estimate_only: false, asynchronous: true, tags: { qal: task.jobId },
    })
    const id = result?.job_id
    check(typeof id === "string" && providerId.test(id) && !id.includes(apiKey), "INVALID_JOB_ID")
    return { outcome: "submitted", providerJobId: id }
  } catch (e) {
    if (e instanceof GatewayFailure) throw e
    if (marked) return { outcome: "review", error: "SUBMISSION_UNCERTAIN" }
    const error = e instanceof Refusal ? e.message : e?.name === "TimeoutError" ? "PROVIDER_TIMEOUT" : "PROVIDER_ERROR"
    if (task.op === "poll" && ["RATE_LIMITED", "PROVIDER_UNAVAILABLE", "PROVIDER_TIMEOUT"].includes(error)) {
      return { outcome: "retry", error }
    }
    return { outcome: ["poll", "cancel"].includes(task.op) ? "review" : "failed", error }
  }
}

export async function health({ env = process.env, fetchImpl = fetch } = {}) {
  const { online } = await gateway(env, fetchImpl)("health")
  if (typeof online !== "boolean") throw new GatewayFailure("BLUEQUBIT_HEALTH_INVALID")
  return { online: Number(online) }
}

export async function tick({ env = process.env, fetchImpl = fetch } = {}) {
  const post = gateway(env, fetchImpl)
  const { task } = await post("claim")
  if (task === null) return { claimed: 0, finished: 0, review: 0, failed: 0 }
  if (!record(task) || typeof task.jobId !== "string" || typeof task.leaseId !== "string" ||
    !uuid.test(task.jobId) || !uuid.test(task.leaseId)) throw new GatewayFailure("BLUEQUBIT_LEASE_INVALID")
  const lease = { jobId: task.jobId, leaseId: task.leaseId }
  const result = await perform(post, fetchImpl, task, lease)
  const finished = await post("finish", { ...lease, ...result })
  if (finished.ok !== true) throw new GatewayFailure("BLUEQUBIT_FINISH_UNCONFIRMED")
  return { claimed: 1, finished: 1, review: Number(result.outcome === "review"), failed: Number(result.outcome === "failed") }
}
