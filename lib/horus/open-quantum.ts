/**
 * Open Quantum runs: quote, human approval, one submission, results.
 *
 * Every request names the exact workspace. The provider key is bound to one
 * owner and never leaves this module. The database marks a run before the one
 * provider call that spends credits, so a lost reply is held for review and is
 * never repeated. `store` is qal.open_quantum_runs (db/migrations/018).
 */
import { randomUUID } from "node:crypto"
import { prepareCircuit } from "../bluequbit/circuit.ts"
import { cpuOq2 } from "../bluequbit/oq2.ts"
import { StorageError, transact } from "../neon/database.ts"
import { exact, horusBody, horusError, horusJson, record, requireHorusOrigin, uuid,
  type HorusIdentity, type HorusScope } from "../neon/horus-access.ts"
import { decideApprovalGate } from "../osiris/approval-gate.ts"
import { issueApprovalToken, verifyApprovalToken } from "../osiris/approval-token.ts"
import { jcsSha256Hex } from "../osiris/jcs.ts"
import { sha256Hex } from "../quantum/engine.ts"
import { resultLabelFor, type EvidenceClass, type ResultLabel } from "../quantum/evidence-taxonomy.ts"
import { allowed, openQuantumKey } from "./backends.ts"
import { OpenQuantumError, bitstringCounts, openQuantumApi, plain, type Backend, type Preparation, type QuotePlan } from "./open-quantum-client.ts"

type Env = Record<string, string | undefined>
type Data = Record<string, unknown>
type Configuration = Record<string, string | number | boolean>
export type RunStore = (id: HorusIdentity, action: string, data: Data) => Promise<unknown>
const COMMAND = "horus.open-quantum"

export type RunResult = {
  providerJobId: string, hardware: boolean, counts: Record<string, number> | null, observedShots: number | null
  outputSha256: string, bitOrder: "PROVIDER_ORDER_UNVERIFIED"
}
export type Run = {
  id: string, status: "preparing" | "quoted" | "submitting" | "active" | "cancelling" | "completed" | "failed" | "cancelled" | "expired" | "review"
  providerOrg: string, backend: Backend, hardware: boolean, configuration: Configuration, shots: number, qubits: number
  sourceSha256: string, qasmSha256: string, submittedSha256: string, createdAt: string, expiresAt: string
  preparationId: string | null, quote: QuotePlan[] | null, quoteSha256: string | null, approvedAt: string | null
  plan: Plan | null, planSha256: string | null, credits: number | null, creditsUsed: number | null, creditState: string
  providerJobId: string | null, providerStatus: string | null, cancelRequested: boolean, result: RunResult | null, error: string | null
}
export type RunView = Run & { evidence: { evidenceClass: EvidenceClass, resultLabel: ResultLabel } | null }

const messages: Record<string, [number, string]> = {
  DISABLED: [503, "Open Quantum runs are turned off on this server."],
  FORBIDDEN: [403, "Only the owner of the Open Quantum key can use it."],
  INVALID_REQUEST: [400, "Check the circuit, shots and device settings."],
  UNSUPPORTED_CIRCUIT: [422, "Use 1–12 qubits, static gates and one final measurement per qubit in wire order."],
  STALE_INPUT: [409, "The circuit or quote changed. Get a new quote."],
  QPU_DISABLED: [403, "Runs on quantum hardware are turned off on this server. Simulators are available."],
  DEVICE_UNAVAILABLE: [409, "This device isn't accepting jobs. Nothing was submitted."],
  CONFIGURATION_REQUIRED: [422, "Choose a value for each required device setting."],
  ORGANIZATION_REQUIRED: [409, "Set OPENQUANTUM_ORGANIZATION_ID to the Open Quantum organization that should pay."],
  QUOTE_PENDING: [409, "Open Quantum is still pricing this run."],
  QUOTE_FAILED: [422, "Open Quantum couldn't prepare this circuit."],
  QUOTE_CHANGED: [409, "The price or plans changed after you saw them. Nothing was submitted. Get a new quote."],
  PREVIEW_EXPIRED: [409, "The quote or approval expired. Nothing was submitted."],
  APPROVAL_REQUIRED: [409, "Approve this exact quote first."],
  BUDGET_EXCEEDED: [409, "This run is over the server's credit limit. Nothing was submitted."],
  QUOTA_EXCEEDED: [409, "The workspace limit for shots or open quotes would be exceeded."],
  REVIEW_REQUIRED: [409, "An earlier submission is unconfirmed. Check it before you submit another run."],
  SUBMISSION_UNCERTAIN: [502, "Open Quantum's answer was lost. The run may exist, so it won't be sent again. Check it with the provider."],
  TOO_EARLY: [409, "No job was found yet. Check again 15 minutes after the submission."],
  LOOKUP_INCOMPLETE: [409, "Open Quantum's job list was too long to read fully. Look for this run in its portal."],
  JOB_NOT_FOUND: [404, "This run isn't available to your account."],
  INVALID_STATE: [409, "Refresh the run before you take another step."],
  IDEMPOTENCY_CONFLICT: [409, "This step was already used for another request."],
  KEY_REJECTED: [502, "Open Quantum rejected the SDK key. Check it in the server settings."],
  TERMS_OF_USE_REQUIRED: [409, "Accept the Terms of Use on openquantum.com first."],
  EMAIL_VERIFICATION_REQUIRED: [409, "Verify your email on openquantum.com, then create a new SDK key."],
  INSUFFICIENT_CREDITS: [409, "Your Open Quantum balance doesn't cover this run."],
  JOB_LIMIT_REACHED: [409, "Your Open Quantum organization is at its limit of active jobs."],
  JOB_NOT_CANCELABLE: [409, "Open Quantum can't cancel this run any more."],
  UNREADABLE_RESULT: [502, "The result isn't JSON or is over 1 MB. Download it from Open Quantum's portal."],
  PROVIDER_REFUSED: [502, "Open Quantum refused the request."],
  PROVIDER_UNAVAILABLE: [502, "Open Quantum didn't give a usable answer."],
}
class Refusal extends Error {
  readonly code: string
  readonly extra: Data
  constructor(code: string, extra: Data = {}) { super(code); this.code = code; this.extra = extra }
}
function refuse(code: string, extra?: Data): never { throw new Refusal(code, extra) }

/** Runs through the member's own database scope. The function rechecks membership and role. */
export const neonRunStore: RunStore = async (id, action, data) => {
  try {
    return await transact(id.actor, async tx => (await tx.query(
      "select qal.open_quantum_runs($1,$2::jsonb) as payload",
      [action, JSON.stringify({ ...data, userId: id.owner, orgId: id.orgId, workspaceId: id.workspaceId })],
    )).rows[0]?.payload)
  } catch (error) {
    throw asRefusal(error)
  }
}
/** The function raises the same codes that this module explains. */
export function asRefusal(error: unknown) {
  return !(error instanceof StorageError) && error instanceof Error && Object.hasOwn(messages, error.message)
    ? new Refusal(error.message) : error
}

/** Unset means zero: only runs quoted at no charge. */
function limit(raw: string | undefined) {
  if (raw === undefined || raw === "") return 0
  return /^\d{1,6}(?:\.\d{1,4})?$/.test(raw) ? Number(raw) : null
}
function settings(env: Env) {
  const maxCredits = limit(env.HORUS_OPENQUANTUM_MAX_CREDITS), monthlyCredits = limit(env.HORUS_OPENQUANTUM_MONTHLY_CREDITS)
  const secret = env.OSIRIS_APPROVAL_HMAC_SECRET?.trim() ?? ""
  return {
    enabled: env.HORUS_OPENQUANTUM_RUNS === "1" && maxCredits !== null && monthlyCredits !== null && secret.length >= 24,
    qpu: env.HORUS_OPENQUANTUM_QPU === "1", maxCredits: maxCredits ?? 0, monthlyCredits: monthlyCredits ?? 0, secret,
  }
}

/** A hardware label needs the provider's own QPU type and an actual histogram. */
export function runEvidence(run: Run): RunView["evidence"] {
  if (run.status !== "completed" || !run.result) return null
  const hardware = run.hardware === true && run.backend.type.toLowerCase() === "qpu" && run.result.hardware === true
  return {
    evidenceClass: hardware ? "HARDWARE_REPORTED" : "SIMULATED",
    resultLabel: resultLabelFor(run.result.counts ? "MEASURED" : "UNAVAILABLE", { hardware }) as ResultLabel,
  }
}
const view = (run: Run): RunView => ({ ...run, evidence: runEvidence(run) })
function one(payload: unknown): Run {
  if (!record(payload) || !record(payload.run)) throw new StorageError("NEON_UNAVAILABLE")
  return payload.run as unknown as Run
}

/** Descriptions are prose and may be reworded. Everything a person pays for is bound. */
function quoteDigest(p: Preparation, preparationId: string) {
  return jcsSha256Hex({
    preparationId, organizationId: p.organizationId, backendId: p.backendId, shots: p.shots,
    plans: p.plans.map(plan => ({ id: plan.id, name: plan.name, price: plan.price,
      priorities: plan.priorities.map(({ id, name, increase }) => ({ id, name, increase })) })),
  })
}
const total = (price: number, increase: number) => Math.round((price + increase) * 1e6) / 1e6

function planFor(run: Run, id: HorusIdentity, planId: unknown, priorityId: unknown) {
  const plan = run.quote?.find(item => item.id === planId)
  const priority = plan?.priorities.find(item => item.id === priorityId)
  if (!plan || !priority || !run.quoteSha256 || !run.preparationId) refuse("STALE_INPUT")
  return {
    schema: "horus.open-quantum.plan/1", jobId: run.id, provider: "open_quantum",
    scope: { owner: id.owner, orgId: id.orgId, workspaceId: id.workspaceId },
    providerOrg: run.providerOrg, preparationId: run.preparationId, backend: run.backend, hardware: run.hardware,
    configuration: run.configuration, shots: run.shots, sourceSha256: run.sourceSha256, qasmSha256: run.qasmSha256,
    submittedSha256: run.submittedSha256, quoteSha256: run.quoteSha256, planId: plan.id, planName: plan.name,
    priorityId: priority.id, priorityName: priority.name, credits: total(plan.price, priority.increase),
  }
}
type Plan = ReturnType<typeof planFor>

function configure(fields: Awaited<ReturnType<ReturnType<typeof openQuantumApi>["configuration"]>>, input: unknown, shots: number) {
  if (!record(input) || Object.keys(input).length > 40) refuse("INVALID_REQUEST")
  const output: Configuration = {}
  for (const key of Object.keys(input)) if (key === "shots" || !fields.some(field => field.key === key)) refuse("INVALID_REQUEST")
  for (const field of fields) {
    if (field.key === "shots") {
      if ((field.minimum !== null && shots < field.minimum) || (field.maximum !== null && shots > field.maximum)) refuse("INVALID_REQUEST")
      continue
    }
    const value = Object.hasOwn(input, field.key) ? input[field.key] : field.required ? field.default : null
    if (value === null) {
      if (field.required) refuse("CONFIGURATION_REQUIRED")
      continue
    }
    const fits = field.choices.length ? field.choices.some(choice => choice.value === value)
      : typeof value === "number" ? Number.isFinite(value) && (field.type !== "integer" || Number.isSafeInteger(value))
          && (field.type === "integer" || field.type === "number" || field.type === null)
          && (field.minimum === null || value >= field.minimum) && (field.maximum === null || value <= field.maximum)
      : typeof value === "boolean" ? field.type === "boolean" : typeof value === "string" && field.type === "string" && value.length <= 200
    if (!fits) refuse("INVALID_REQUEST")
    output[field.key] = value as string | number | boolean
  }
  return output
}

export async function openQuantumRequest(
  request: Request, identity: (request: Request, options: HorusScope) => Promise<HorusIdentity>,
  env: Env, send: typeof fetch = fetch, store: RunStore = neonRunStore,
) {
  try {
    requireHorusOrigin(request)
    if (request.method !== "POST" || new URL(request.url).search || request.headers.has("content-encoding")) refuse("INVALID_REQUEST")
    const body = await horusBody(request, 160 * 1024)
    const { action, owner, orgId, workspaceId } = body
    if (!uuid(owner) || !uuid(orgId) || !uuid(workspaceId)) refuse("INVALID_REQUEST")
    const id = await identity(request, { orgId, workspaceId, write: true })
    if (id.owner !== owner || id.orgId !== orgId || id.workspaceId !== workspaceId || !allowed(id, "open_quantum", env)) refuse("FORBIDDEN")
    const fields = (names = "") => {
      if (!exact(body, ["action", "owner", "orgId", "workspaceId", ...names.split(" ").filter(Boolean)])) refuse("INVALID_REQUEST")
    }
    const config = settings(env), key = openQuantumKey(env)
    const limits = { maxCredits: config.maxCredits, monthlyCredits: config.monthlyCredits, qpuEnabled: config.qpu }
    const enabled = config.enabled && !!key
    if (action === "status") {
      fields()
      if (!enabled) return horusJson({ enabled: false, ...limits, runs: [] })
      const payload = await store(id, "list", {})
      if (!record(payload) || !Array.isArray(payload.runs)) throw new StorageError("NEON_UNAVAILABLE")
      return horusJson({ enabled: true, ...limits, runs: (payload.runs as Run[]).map(view) })
    }
    if (!enabled) refuse("DISABLED")
    const api = openQuantumApi(key!, send)

    if (action === "devices") {
      fields()
      const [{ devices, complete }, organization] = await Promise.all([api.devices(), payer(api, env)])
      const balance = await api.balance(organization.id).catch(() => null)
      return horusJson({ devices, complete, organization, balance, checkedAt: new Date().toISOString() })
    }
    if (action === "configuration") {
      fields("backendId")
      const device = await usable(api, body.backendId, config.qpu)
      return horusJson({ backendId: device.id, fields: (await api.configuration(device.id)).filter(field => field.key !== "shots") })
    }

    const { jobId } = body
    if (!uuid(jobId)) refuse("INVALID_REQUEST")
    if (action === "prepare") {
      fields("jobId backendId configuration shots source sourceSha256")
      const { shots, source } = body
      if (typeof shots !== "number" || !Number.isSafeInteger(shots) || shots < 1 || shots > 4096 || typeof source !== "string") refuse("INVALID_REQUEST")
      const frozen = (() => { try { return prepareCircuit(source) } catch { return refuse("UNSUPPORTED_CIRCUIT") } })()
      if (frozen.sourceSha256 !== body.sourceSha256) refuse("STALE_INPUT")
      // Only OpenQASM 2 with qelib1 gates, rebuilt from checked operations.
      // The first line of the shared encoder is a BlueQubit CPU marker, and the provider reads the version header first.
      const circuit = cpuOq2(frozen.ir).split("\n").slice(1).join("\n") + "\n"
      const device = await usable(api, body.backendId, config.qpu)
      const [organization, schema] = await Promise.all([payer(api, env), api.configuration(device.id)])
      const configuration = configure(schema, body.configuration, shots)
      const { id: backendId, name, shortCode, type } = device
      const created = await store(id, "create", {
        jobId, providerOrg: organization.id, backend: { id: backendId, name, shortCode, type }, configuration, shots,
        qubits: frozen.ir.qubits, sourceSha256: frozen.sourceSha256, qasmSha256: frozen.qasmSha256, submittedSha256: sha256Hex(circuit),
      })
      // A repeated request returns the first one's run. It never uploads or prepares twice.
      if (!record(created) || created.created !== true) return horusJson({ run: view(one(created)) })
      try {
        const uploadId = await api.upload(circuit)
        const preparationId = await api.prepare({ organizationId: organization.id, backendId, name: jobName(jobId), uploadId, shots, configuration })
        return horusJson({ run: view(one(await store(id, "prepared", { jobId, preparationId }))) })
      } catch (error) {
        await store(id, "drop", { jobId, outcome: "failed", error: error instanceof OpenQuantumError ? error.code : "PROVIDER_UNAVAILABLE" }).catch(() => {})
        throw error
      }
    }

    const current = async () => one(await store(id, "get", { jobId }))
    const drop = (outcome: string, error?: string) => store(id, "drop", { jobId, outcome, ...(error ? { error } : {}) })
    if (action === "quote") {
      fields("jobId")
      const run = await current()
      if (run.status !== "preparing") return horusJson({ run: view(run) })
      if (!run.preparationId) refuse("QUOTE_PENDING")
      const preparation = await api.preparation(run.preparationId).catch(error => {
        // The SDK also waits here: a new preparation can take a moment to appear.
        if (error instanceof OpenQuantumError && error.code === "NOT_FOUND") return null
        throw error
      })
      if (preparation?.status === "Failed") {
        await drop("failed", "QUOTE_FAILED")
        refuse("QUOTE_FAILED", { detail: preparation.message })
      }
      if (preparation?.status !== "Completed") return horusJson({ run: view(run) })
      if (!matches(run, preparation) || !preparation.plans.some(plan => plan.priorities.length)) {
        await drop("failed", "QUOTE_MISMATCH")
        refuse("QUOTE_FAILED")
      }
      return horusJson({ run: view(one(await store(id, "quoted", {
        jobId, quote: preparation.plans, quoteSha256: quoteDigest(preparation, run.preparationId),
      }))) })
    }

    if (action === "approve" || action === "submit") {
      fields("jobId quoteSha256 planId priorityId credits" + (action === "submit" ? " approvalToken" : ""))
      const run = await current()
      if (run.status === "expired") refuse("PREVIEW_EXPIRED")
      if (run.status !== "quoted") refuse("INVALID_STATE", { run: view(run) })
      const plan = planFor(run, id, body.planId, body.priorityId)
      if (body.quoteSha256 !== run.quoteSha256 || body.credits !== plan.credits) refuse("STALE_INPUT")
      if (run.hardware && !config.qpu) refuse("QPU_DISABLED")
      if (plan.credits > config.maxCredits || plan.credits > config.monthlyCredits) refuse("BUDGET_EXCEEDED")
      const planSha256 = jcsSha256Hex(plan)
      const binding = { orgId: id.orgId, userId: id.owner, command: COMMAND, argsHash: planSha256 }
      if (action === "approve") {
        const { token, claims } = issueApprovalToken({ ...binding, jti: randomUUID() }, config.secret)
        return horusJson({ approvalToken: token, plan, planSha256, expiresAt: new Date(claims.exp * 1000).toISOString() })
      }
      const { approvalToken } = body
      const gate = decideApprovalGate({ tier: 3, command: COMMAND, hmacConfigured: true,
        approvalTokenPresent: typeof approvalToken === "string" && approvalToken.length > 0 && approvalToken.length <= 4096 })
      if (gate.kind !== "verify_token") refuse("APPROVAL_REQUIRED")
      const approval = verifyApprovalToken(approvalToken as string, binding, config.secret)
      if (!approval.ok) refuse("APPROVAL_REQUIRED")

      // Read the quote and device again. Any difference voids the approval.
      const [preparation] = await Promise.all([api.preparation(plan.preparationId), usable(api, run.backend.id, config.qpu, run.backend.type)])
      if (preparation.status !== "Completed" || !matches(run, preparation)
          || quoteDigest(preparation, plan.preparationId) !== run.quoteSha256) {
        await drop("expired", "QUOTE_CHANGED")
        refuse("QUOTE_CHANGED")
      }
      await store(id, "mark", { jobId, approvalId: approval.claims.jti, approvalExpiresAt: new Date(approval.claims.exp * 1000).toISOString(),
        quoteSha256: run.quoteSha256, plan, planSha256, credits: plan.credits, monthlyCap: config.monthlyCredits })
      // From here on this run can never be submitted again.
      let job
      try {
        job = await api.createJob({ preparationId: plan.preparationId, planId: plan.planId, priorityId: plan.priorityId, organizationId: run.providerOrg })
        if (job.preparationId !== plan.preparationId || job.planId !== plan.planId || job.priorityId !== plan.priorityId) throw new OpenQuantumError("PROVIDER_UNAVAILABLE")
      } catch (error) {
        if (error instanceof OpenQuantumError && error.refused) {
          await store(id, "refused", { jobId, error: error.code })
          throw error
        }
        // If this write fails too, the database holds the run after two minutes.
        await store(id, "uncertain", { jobId }).catch(() => {})
        refuse("SUBMISSION_UNCERTAIN")
      }
      const bound = await store(id, "bound", { jobId, providerJobId: job.id, providerStatus: job.status })
        .catch(() => refuse("SUBMISSION_UNCERTAIN"))
      return horusJson({ run: view(one(bound)) })
    }

    if (action === "refresh") {
      fields("jobId")
      const run = await current()
      if (run.status !== "active" && run.status !== "cancelling") return horusJson({ run: view(run) })
      return horusJson(await follow(run))
    }
    if (action === "cancel") {
      fields("jobId")
      const run = await current()
      if (run.status === "preparing" || run.status === "quoted") return horusJson({ run: view(one(await drop("cancelled"))) })
      if (run.status !== "active" || !run.providerJobId) refuse("INVALID_STATE", { run: view(run) })
      await api.cancel(run.providerJobId)
      return horusJson(await follow(one(await store(id, "cancelling", { jobId }))))
    }
    if (action === "reconcile") {
      fields("jobId")
      const run = await current()
      if (run.status !== "review" || run.providerJobId) refuse("INVALID_STATE", { run: view(run) })
      const found = await api.find(run.providerOrg, jobName(run.id))
      if (found.job) {
        const job = await api.job(found.job.id)
        if (job.preparationId !== run.preparationId) refuse("INVALID_STATE")
        return horusJson({ run: view(one(await store(id, "bound", { jobId, providerJobId: job.id, providerStatus: job.status }))) })
      }
      if (!found.complete) refuse("LOOKUP_INCOMPLETE")
      return horusJson({ run: view(one(await store(id, "absent", { jobId }))) })
    }
    refuse("INVALID_REQUEST")

    async function follow(run: Run): Promise<Data> {
      const job = await api.job(run.providerJobId!)
      if (job.id !== run.providerJobId || job.preparationId !== run.preparationId) refuse("PROVIDER_UNAVAILABLE")
      const progress = (data: Data) => store(id, "progress", { jobId, providerStatus: job.status, ...data })
      if (job.status === "Failed" || job.status === "Canceled") {
        return { run: view(one(await progress({ outcome: job.status === "Failed" ? "failed" : "cancelled" }))), detail: job.message }
      }
      if (job.status !== "Completed") return { run: view(one(await progress({ outcome: "active" }))), detail: job.message }
      if (!job.outputUrl) refuse("PROVIDER_UNAVAILABLE")
      const output = await api.output(job.outputUrl)
      const counts = bitstringCounts(output, run.qubits)
      const result: RunResult = {
        providerJobId: job.id, hardware: run.hardware, counts, observedShots: counts && Object.values(counts).reduce((a, b) => a + b, 0),
        // Hash the parsed value, because a presigned download can change its whitespace.
        outputSha256: jcsSha256Hex(output), bitOrder: "PROVIDER_ORDER_UNVERIFIED",
      }
      // The single-job response has no cost. The job list does. A missing cost stays unknown.
      const listed = await api.find(run.providerOrg, jobName(run.id)).catch(() => null)
      const creditsUsed = listed?.job?.id === job.id ? listed.job.creditsUsed : null
      const saved = one(await progress({ outcome: "completed", result, creditsUsed }))
      // An unknown shape is shown once to the key's owner and is not stored.
      return { run: view(saved), ...(counts ? {} : { rawOutput: JSON.stringify(output).slice(0, 16384) }) }
    }
  } catch (error) {
    const known = error instanceof Refusal ? { code: error.code, extra: error.extra }
      : error instanceof OpenQuantumError ? { code: Object.hasOwn(messages, error.code) ? error.code
          : error.refused ? "PROVIDER_REFUSED" : "PROVIDER_UNAVAILABLE", extra: {} } : null
    if (!known) return horusError(error)
    const [status, message] = messages[known.code] ?? [500, "The run service failed."]
    return horusJson({ error: known.code, message, ...known.extra }, status)
  }
}

const jobName = (jobId: string) => "horus-" + jobId
function matches(run: Run, p: Preparation) {
  return p.organizationId === run.providerOrg && p.backendId === run.backend.id && (p.shots === null || p.shots === run.shots)
}

/** The SDK charges the first organization it finds. Require an unambiguous one. */
async function payer(api: ReturnType<typeof openQuantumApi>, env: Env) {
  const { organizations, complete } = await api.organizations()
  const wanted = env.OPENQUANTUM_ORGANIZATION_ID
  const found = wanted ? organizations.filter(item => item.id === wanted) : complete ? organizations : []
  if (found.length !== 1) refuse("ORGANIZATION_REQUIRED")
  return { id: found[0].id, name: plain(found[0].name, 120) }
}

/** The device class comes from the provider's catalog on each call, never from the browser. */
async function usable(api: ReturnType<typeof openQuantumApi>, backendId: unknown, qpu: boolean, type?: string) {
  const { devices } = await api.devices()
  const device = devices.find(item => item.id === backendId)
  if (!device || device.kind === "UNKNOWN" || (type !== undefined && device.type !== type)) refuse("DEVICE_UNAVAILABLE")
  if (device.kind === "QPU" && !qpu) refuse("QPU_DISABLED")
  if (device.status?.toLowerCase() !== "online" || !device.acceptingJobs) refuse("DEVICE_UNAVAILABLE")
  return device
}
