// Synthetic Open Quantum service in the shapes of openquantum-sdk 1.2.3. No network, no real identifiers.
import { createHash } from "node:crypto"

export const scope = {
  owner: "11111111-1111-4111-8111-111111111111",
  orgId: "22222222-2222-4222-8222-222222222222",
  workspaceId: "33333333-3333-4333-8333-333333333333",
}
export const env = {
  HORUS_BACKEND_ORG_ID: scope.orgId, HORUS_BACKEND_WORKSPACE_ID: scope.workspaceId, HORUS_OPENQUANTUM_OWNER_ID: scope.owner,
  OPENQUANTUM_CLIENT_ID: "s_" + scope.owner, OPENQUANTUM_CLIENT_SECRET: "synthetic-test-only",
  HORUS_OPENQUANTUM_RUNS: "1", HORUS_OPENQUANTUM_QPU: "1", HORUS_OPENQUANTUM_MAX_CREDITS: "10", HORUS_OPENQUANTUM_MONTHLY_CREDITS: "20",
  OSIRIS_APPROVAL_HMAC_SECRET: "synthetic-approval-secret-only",
}
// Asymmetric: only q[0] is set, so a reversed readout would be visible.
export const source = "OPENQASM 3.0; qubit[2] q; bit[2] c; x q[0]; rzz(0.25) q[0],q[1]; c = measure q;"
export const sourceSha256 = createHash("sha256").update(source).digest("hex")
export const simulator = "class-sim", qpu = "class-qpu"
export const STORAGE = "https://storage.provider.example/"

const problem = (status, type, message = ["private provider message"]) =>
  Response.json({ status_code: status, type, message, error_code: "req" }, { status })

export function provider(options = {}) {
  const state = {
    calls: [], uploads: [], jobs: [], preparations: new Map(),
    quote: [
      { name: "Public", price: 3, description: "Shared", execution_plan_id: "plan-public", queue_priorities: [
        { name: "Standard", description: "", price_increase: 0, queue_priority_id: "prio-standard" },
        { name: "Instant", description: "", price_increase: 40, queue_priority_id: "prio-instant" }] },
      { name: "Private", price: 6.5, description: "Dedicated", execution_plan_id: "plan-private", queue_priorities: [
        { name: "Standard", description: "", price_increase: 0.25, queue_priority_id: "prio-standard" }] },
    ],
    devices: [
      { id: simulator, name: "Sim", description: "", type: "Simulator", provider_id: "p", short_code: "ibm:qiskit", status: "Online", accepting_jobs: true, queue_depth: 0 },
      { id: qpu, name: "Garnet", description: "", type: "QPU", provider_id: "p", short_code: "iqm:garnet", status: "Online", accepting_jobs: true, queue_depth: 4 },
      { id: "class-off", name: "Off", description: "", type: "QPU", provider_id: "p", short_code: null, status: "Offline", accepting_jobs: true },
      { id: "class-odd", name: "Odd", description: "", type: "Annealer", provider_id: "p", status: "Online", accepting_jobs: true },
    ],
    organizations: [{ id: "org-1", name: "Lab" }],
    preparationStatus: "Completed", jobStatus: "Queued", output: { "00": 2, "01": 1022 }, creditsUsed: 3,
    ...options,
  }
  state.count = (method, part) => state.calls.filter(c => c.method === method && c.url.includes(part)).length
  state.send = async (url, init) => {
    const { method } = init
    state.calls.push({ method, url, init })
    if (init.redirect !== "error" || init.credentials !== "omit" || init.cache !== "no-store" || !init.signal) throw Error("unsafe request policy")
    const override = await state.intercept?.(method, url, init, state)
    if (override) return override
    if (url.startsWith(STORAGE)) {
      if (new Headers(init.headers).has("authorization")) throw Error("bearer sent to storage")
      if (method === "PUT") { state.uploads.push(new TextDecoder().decode(init.body)); return new Response(null, { status: 200 }) }
      return Response.json(state.output)
    }
    if (url === "https://id.openquantum.com/realms/platform/protocol/openid-connect/token") {
      return Response.json({ access_token: "synthetic-bearer", expires_in: 300, token_type: "Bearer" })
    }
    if (init.headers.Authorization !== "Bearer synthetic-bearer") return problem(401, "UNAUTHORIZED")
    const { origin, pathname } = new URL(url)
    const route = method + " " + origin.replace("https://", "").split(".")[0] + pathname
    const body = init.body ? JSON.parse(init.body) : null
    if (route === "GET management/v1/users/organizations") return Response.json({ organizations: state.organizations, pagination: {} })
    if (route === "GET management/v1/backends/classes") return Response.json({ backend_classes: state.devices, pagination: { next_cursor: null } })
    if (route === "GET management/v1/organizations/org-1/transactions/balance") return Response.json({ spark_credits: 50, full_credits: 0, limited_credits: 0 })
    if (pathname.startsWith("/v1/backends/classes/")) {
      return Response.json({ configuration_schema: pathname.endsWith(simulator) ? { type: "object", required: ["shots", "engine"], properties: {
        shots: { type: "integer", default: 100, minimum: 1, maximum: 10000 },
        engine: { type: "string", title: "Engine", default: "AER_STATEVECTOR_CPU", oneOf: [{ const: "AER_STATEVECTOR_CPU", title: "Statevector" }, { const: "AER_MPS", title: "MPS" }] },
        bond_dimension: { type: "string", enum: ["AUTOMATIC", "CUSTOM"] },
      } } : null })
    }
    if (route === "POST scheduler/v1/jobs/upload") return Response.json({ id: "upload-1", url: STORAGE + "in?signature=private" })
    if (route === "POST scheduler/v1/jobs/prepare") {
      const id = "prep-" + (state.preparations.size + 1)
      state.preparations.set(id, body)
      return Response.json({ id })
    }
    const preparation = /^\/v1\/jobs\/prepare\/(.+)$/.exec(pathname)
    if (preparation) {
      const p = state.preparations.get(preparation[1])
      if (!p) return problem(404, "NOT_FOUND")
      return Response.json({ organization_id: p.organization_id, backend_class_id: p.backend_class_id, status: state.preparationStatus,
        name: p.name, input_data_url: STORAGE + "in", job_category_id: "c", job_subcategory_id: "s", shots: p.shots,
        message: state.preparationMessage ?? null, quote: state.quote, configuration_data: p.configuration_data })
    }
    const read = job => ({ ...job, name: undefined, status: state.jobStatus, input_data_url: STORAGE + "in", cancel_requested: state.cancelled ?? false,
      output_data_url: state.jobStatus === "Completed" ? STORAGE + "out?signature=private" : null })
    if (route === "POST scheduler/v1/jobs") {
      if (state.jobs.some(job => job.job_preparation_id === body.job_preparation_id)) return problem(409, "CONFLICT")
      const job = { id: "job-" + (state.jobs.length + 1), ...body, name: state.preparations.get(body.job_preparation_id).name }
      state.jobs.push(job)
      return Response.json(read(job), { status: 201 })
    }
    if (route === "GET scheduler/v1/organizations/org-1/jobs") {
      return Response.json({ jobs: state.jobs.map(job => ({ id: job.id, name: job.name, backend_class_id: "x", status: state.jobStatus, credits_used: state.creditsUsed })), pagination: {} })
    }
    const job = state.jobs.find(item => pathname === "/v1/jobs/" + item.id)
    if (job && method === "GET") return Response.json(read(job))
    if (job && method === "DELETE") { state.cancelled = true; return new Response(null, { status: 204 }) }
    return problem(404, "NOT_FOUND")
  }
  return state
}
export { problem }

export function client(handler, defaults = {}) {
  return async (action, extra = {}, options = {}) => {
    const role = options.role ?? "admin"
    const response = await handler(new Request("https://example.test/api/horus/open-quantum", {
      method: "POST", headers: { origin: "https://example.test", "content-type": "application/json", ...options.headers },
      body: JSON.stringify({ action, ...scope, ...extra }),
    }), options.identity ?? (async () => ({ ...scope, role, actor: { userId: scope.owner, memberships: { [scope.orgId]: role } } })),
    { ...env, ...defaults.env, ...options.env }, options.send ?? defaults.send, options.store ?? defaults.store)
    return { status: response.status, data: await response.json() }
  }
}
