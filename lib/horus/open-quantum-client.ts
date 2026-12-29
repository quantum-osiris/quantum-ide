/**
 * Open Quantum REST transport. Server only, no state, no retries.
 *
 * Endpoints and fields follow the published Python package openquantum-sdk 1.2.3
 * (clients.py, models.py and auth.py; wheel SHA-256
 * acf0f8fd6d1670b43bd22459c4eb87143ee852072efe01ab8d33664ccfa40eac). Open Quantum
 * publishes no separate REST reference. Two SDK behaviors are deliberately absent:
 * `submit_job` approves its own quote by default, and `_request` repeats a call
 * after a 401. Here a job is created only by one explicit `createJob` call.
 */
import { limitedJson } from "./limited-json.ts"
import { record } from "../neon/horus-access.ts"

const TOKEN = "https://id.openquantum.com/realms/platform/protocol/openid-connect/token"
const MANAGEMENT = "https://management.openquantum.com"
const SCHEDULER = "https://scheduler.openquantum.com"
const PAGE = 20

/** Stable `type` values from the SDK's ApiErrorType. Message text is never parsed. */
const known = new Set([
  "UNAUTHORIZED", "FORBIDDEN", "INSUFFICIENT_PERMISSIONS", "ORG_MEMBERSHIP_REQUIRED", "TERMS_OF_USE_REQUIRED",
  "EMAIL_VERIFICATION_REQUIRED", "NOT_FOUND", "VALIDATION_ERROR", "BAD_REQUEST", "INSUFFICIENT_CREDITS",
  "JOB_LIMIT_REACHED", "JOB_NOT_CANCELABLE", "RESOURCE_NOT_ACTIVE", "NOT_READY", "CONFLICT",
])

export class OpenQuantumError extends Error {
  readonly code: string
  /** True only when the provider answered that it did not carry out the request. */
  readonly refused: boolean
  constructor(code: string, refused = false) {
    super(code)
    this.code = code
    this.refused = refused
  }
}
const malformed = () => new OpenQuantumError("PROVIDER_UNAVAILABLE")

export type Backend = { id: string, name: string, shortCode: string | null, type: string }
export type Device = Backend & {
  kind: "QPU" | "SIMULATOR" | "UNKNOWN", status: string | null, acceptingJobs: boolean, queueDepth: number | null
}
export type ConfigurationField = {
  key: string, title: string, required: boolean, type: string | null
  default: string | number | boolean | null, minimum: number | null, maximum: number | null
  choices: { value: string | number | boolean, title: string }[]
}
export type QuotePlan = {
  id: string, name: string, description: string, price: number
  priorities: { id: string, name: string, description: string, increase: number }[]
}
export type Preparation = {
  status: string, organizationId: string, backendId: string, shots: number | null, plans: QuotePlan[], message: string | null
}
export type Job = {
  id: string, status: string, preparationId: string, planId: string, priorityId: string
  cancelRequested: boolean, outputUrl: string | null, message: string | null
}
export type JobSummary = { id: string, name: string, status: string, creditsUsed: number | null }

const id = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9._:-]{1,160}$/.test(value)
function requireId(value: unknown): string {
  if (!id(value)) throw malformed()
  return value
}
const amount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1e6
/** Provider prose for the key's own owner: printable, short, and never a link. */
export function plain(value: unknown, max = 300): string {
  if (typeof value !== "string") return ""
  return value.replace(/\bhttps?:\/\/\S+/gi, "[link removed]").replace(/[\p{C}\s]+/gu, " ").trim().slice(0, max)
}

/** Presigned storage links are the only addresses taken from a response. They get no credentials. */
export function storageUrl(value: unknown): string {
  let url: URL
  try { url = new URL(typeof value === "string" && value.length <= 8192 ? value : "") } catch { throw malformed() }
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash
      || !/^(?:[a-z0-9_-]+\.)+[a-z]{2,63}$/.test(url.hostname)
      || /(?:^|\.)(?:localhost|local|internal|home|lan|arpa|test|invalid)$/.test(url.hostname)) throw malformed()
  return url.href
}

function scalar(value: unknown): value is string | number | boolean {
  return typeof value === "string" ? value.length <= 200 : typeof value === "boolean"
    || (typeof value === "number" && Number.isFinite(value))
}

/** Unconditional fields of a backend's JSON Schema, in the shape the SDK's configuration.py reads. */
export function configurationFields(schema: unknown): ConfigurationField[] {
  if (!record(schema) || !record(schema.properties)) return []
  const required = Array.isArray(schema.required) ? schema.required : []
  return Object.entries(schema.properties).slice(0, 40).flatMap(([key, spec]) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key) || !record(spec)) return []
    const alternatives = Array.isArray(spec.oneOf) ? spec.oneOf : Array.isArray(spec.anyOf) ? spec.anyOf : []
    const named = alternatives.filter(record).filter(item => scalar(item.const))
      .map(item => ({ value: item.const as string | number | boolean, title: plain(item.title, 80) || String(item.const) }))
    const listed = Array.isArray(spec.enum) ? spec.enum.filter(scalar).map(value => ({ value, title: String(value) })) : []
    const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null
    return [{
      key, title: plain(spec.title, 80) || key, required: required.includes(key),
      type: typeof spec.type === "string" ? spec.type : null, default: scalar(spec.default) ? spec.default : null,
      minimum: number(spec.minimum), maximum: number(spec.maximum), choices: (named.length ? named : listed).slice(0, 100),
    }]
  })
}

/** Only a complete bitstring map is a histogram. Anything else stays unlabeled raw output. */
export function bitstringCounts(output: unknown, qubits: number): Record<string, number> | null {
  if (!record(output)) return null
  const entries = Object.entries(output)
  if (!entries.length || entries.some(([bits, count]) => bits.length !== qubits || !/^[01]+$/.test(bits)
      || !Number.isSafeInteger(count) || Number(count) < 0)) return null
  return Object.fromEntries(entries) as Record<string, number>
}

export function openQuantumApi(key: { clientId: string, secret: string }, send: typeof fetch) {
  const policy = { cache: "no-store", redirect: "error", credentials: "omit" } as const
  let bearer: Promise<string> | undefined

  async function signIn() {
    const response = await send(TOKEN, {
      ...policy, method: "POST", signal: AbortSignal.timeout(10000),
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: key.clientId, client_secret: key.secret }),
    }).catch(() => { throw malformed() })
    if (response.status === 400 || response.status === 401) throw new OpenQuantumError("KEY_REJECTED", true)
    if (response.status !== 200 || response.redirected) throw malformed()
    const auth = await limitedJson(response, 32 * 1024).catch(() => { throw malformed() })
    if (!record(auth) || typeof auth.access_token !== "string" || !/^[!-~]{8,16384}$/.test(auth.access_token)) throw malformed()
    return auth.access_token
  }

  /** The token is resolved before a mutation, so a sign-in failure is never an uncertain submission. */
  const token = () => bearer ??= signIn()

  async function call(method: "GET" | "POST" | "DELETE", url: string, body?: object, empty = false) {
    const authorization = "Bearer " + await token()
    const response = await send(url, {
      ...policy, method, signal: AbortSignal.timeout(20000),
      headers: { Accept: "application/json", Authorization: authorization, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }).catch(() => { throw malformed() })
    if (response.redirected) throw malformed()
    if (response.status >= 400) {
      const problem = await limitedJson(response, 64 * 1024).catch(() => null)
      const structured = record(problem) && problem.status_code === response.status && problem.message !== undefined
      const type = structured && typeof problem.type === "string" && known.has(problem.type) ? problem.type : null
      // A conflict can mean that this very request was already carried out, so
      // it is not a refusal. A job limit is one, whatever status carries it.
      const refused = structured && (type === "JOB_LIMIT_REACHED" || (type !== "CONFLICT"
        && [400, 401, 402, 403, 404, 422].includes(response.status)))
      throw new OpenQuantumError(type ?? (response.status === 402 ? "INSUFFICIENT_CREDITS"
        : response.status < 500 ? "PROVIDER_REFUSED" : "PROVIDER_UNAVAILABLE"), refused)
    }
    if (response.status < 200 || response.status > 299) throw malformed()
    if (empty) { void response.body?.cancel().catch(() => {}); return {} }
    const data = await limitedJson(response, 1024 * 1024).catch(() => { throw malformed() })
    if (!record(data)) throw malformed()
    return data
  }

  /** Follow opaque cursors on the fixed endpoint only. `complete` is false when rows remain unread. */
  async function pages(url: string, field: string, limit: number, stop?: (row: Record<string, unknown>) => boolean) {
    const rows: Record<string, unknown>[] = []
    const seen = new Set<string>()
    let cursor: string | undefined
    for (let page = 0; page < limit; page++) {
      const data = await call("GET", url + "?" + new URLSearchParams({ limit: String(PAGE), ...(cursor ? { cursor } : {}) }))
      const items = data[field]
      if (!Array.isArray(items) || items.length > PAGE || !items.every(record)) throw malformed()
      rows.push(...items)
      const next = record(data.pagination) ? data.pagination.next_cursor : undefined
      if (stop && items.some(stop)) return { rows, complete: false }
      if (next === undefined || next === null || next === "") return { rows, complete: true }
      if (typeof next !== "string" || next.length > 4096 || seen.has(next)) throw malformed()
      seen.add(next)
      cursor = next
    }
    return { rows, complete: false }
  }

  function job(data: Record<string, unknown>): Job {
    if (typeof data.status !== "string" || !/^[A-Za-z_ -]{1,40}$/.test(data.status)) throw malformed()
    return {
      id: requireId(data.id), status: data.status, preparationId: requireId(data.job_preparation_id),
      planId: requireId(data.execution_plan_id), priorityId: requireId(data.queue_priority_id),
      cancelRequested: data.cancel_requested === true, message: plain(data.message) || null,
      outputUrl: typeof data.output_data_url === "string" ? data.output_data_url : null,
    }
  }

  return {
    token,
    async organizations() {
      const { rows, complete } = await pages(MANAGEMENT + "/v1/users/organizations", "organizations", 3)
      return { complete, organizations: rows.map(row => ({ id: requireId(row.id), name: plain(row.name, 120) })) }
    },
    async balance(organization: string) {
      const data = await call("GET", MANAGEMENT + "/v1/organizations/" + encodeURIComponent(organization) + "/transactions/balance")
      if (!amount(data.spark_credits) || !amount(data.full_credits)) throw malformed()
      return { spark: data.spark_credits, full: data.full_credits, limited: amount(data.limited_credits) ? data.limited_credits : 0 }
    },
    async devices() {
      const { rows, complete } = await pages(MANAGEMENT + "/v1/backends/classes", "backend_classes", 10)
      return { complete, devices: rows.map((row): Device => {
        if (typeof row.type !== "string" || !row.type.trim() || typeof row.name !== "string") throw malformed()
        const type = row.type.trim().slice(0, 40), kind = type.toLowerCase()
        return {
          id: requireId(row.id), name: plain(row.name, 120), type, shortCode: id(row.short_code) ? row.short_code : null,
          kind: kind === "qpu" ? "QPU" : kind === "simulator" ? "SIMULATOR" : "UNKNOWN",
          status: plain(row.status, 40) || null, acceptingJobs: row.accepting_jobs === true,
          queueDepth: Number.isSafeInteger(row.queue_depth) ? Number(row.queue_depth) : null,
        }
      }) }
    },
    async configuration(backend: string) {
      const data = await call("GET", SCHEDULER + "/v1/backends/classes/" + encodeURIComponent(backend))
      return configurationFields(data.configuration_schema)
    },
    async upload(circuit: string) {
      const slot = await call("POST", SCHEDULER + "/v1/jobs/upload")
      const upload = requireId(slot.id)
      const response = await send(storageUrl(slot.url), {
        ...policy, method: "PUT", headers: { "Content-Type": "text/plain" },
        body: new TextEncoder().encode(circuit), signal: AbortSignal.timeout(20000),
      }).catch(() => { throw malformed() })
      if (!response.ok || response.redirected) throw malformed()
      void response.body?.cancel().catch(() => {})
      return upload
    },
    async prepare(input: { organizationId: string, backendId: string, name: string, uploadId: string, shots: number,
      configuration: Record<string, string | number | boolean> }) {
      const data = await call("POST", SCHEDULER + "/v1/jobs/prepare", {
        organization_id: input.organizationId, backend_class_id: input.backendId, name: input.name,
        upload_endpoint_id: input.uploadId, job_subcategory_id: "oth:oth", input_format: "qasm",
        shots: input.shots, configuration_data: { ...input.configuration, shots: input.shots },
      })
      return requireId(data.id)
    },
    async preparation(preparation: string): Promise<Preparation> {
      const data = await call("GET", SCHEDULER + "/v1/jobs/prepare/" + encodeURIComponent(preparation))
      if (typeof data.status !== "string") throw malformed()
      const quote = data.status === "Completed" ? data.quote : []
      if (!Array.isArray(quote) || quote.length > 20) throw malformed()
      return {
        status: data.status, organizationId: requireId(data.organization_id), backendId: requireId(data.backend_class_id),
        shots: Number.isSafeInteger(data.shots) ? Number(data.shots) : null, message: plain(data.message) || null,
        // The SDK reads a missing price as zero. Here it invalidates the quote.
        plans: quote.map(plan => {
          if (!record(plan) || !amount(plan.price) || !Array.isArray(plan.queue_priorities)
              || plan.queue_priorities.length > 20) throw malformed()
          return {
            id: requireId(plan.execution_plan_id), name: plain(plan.name, 80), description: plain(plan.description), price: plan.price,
            priorities: plan.queue_priorities.map((item: unknown) => {
              if (!record(item) || !amount(item.price_increase)) throw malformed()
              return { id: requireId(item.queue_priority_id), name: plain(item.name, 80),
                description: plain(item.description), increase: item.price_increase }
            }),
          }
        }),
      }
    },
    /** Spends credits. Call once, after the durable marker, with a resolved token. */
    async createJob(input: { preparationId: string, planId: string, priorityId: string, organizationId: string }) {
      return job(await call("POST", SCHEDULER + "/v1/jobs", {
        job_preparation_id: input.preparationId, execution_plan_id: input.planId,
        queue_priority_id: input.priorityId, organization_id: input.organizationId,
      }))
    },
    async job(jobId: string) {
      return job(await call("GET", SCHEDULER + "/v1/jobs/" + encodeURIComponent(jobId)))
    },
    async cancel(jobId: string) {
      await call("DELETE", SCHEDULER + "/v1/jobs/" + encodeURIComponent(jobId), undefined, true)
    },
    /** Find a run by the unique name HORUS gave it. */
    async find(organization: string, name: string): Promise<{ job: JobSummary | null, complete: boolean }> {
      const { rows, complete } = await pages(SCHEDULER + "/v1/organizations/" + encodeURIComponent(organization) + "/jobs",
        "jobs", 10, row => row.name === name)
      const row = rows.find(item => item.name === name)
      return { complete, job: row ? { id: requireId(row.id), name, status: plain(row.status, 40),
        creditsUsed: amount(row.credits_used) ? row.credits_used : null } : null }
    },
    async output(url: string) {
      const response = await send(storageUrl(url), { ...policy, method: "GET", signal: AbortSignal.timeout(20000) })
        .catch(() => { throw malformed() })
      if (response.status !== 200 || response.redirected) throw malformed()
      return limitedJson(response, 1024 * 1024).catch(() => { throw new OpenQuantumError("UNREADABLE_RESULT") })
    },
  }
}
