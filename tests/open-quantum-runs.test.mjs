import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { openQuantumRequest, runEvidence } from "../lib/horus/open-quantum.ts"
import { bitstringCounts, configurationFields, plain, storageUrl } from "../lib/horus/open-quantum-client.ts"
import { STORAGE, client, env, problem, provider, qpu, scope, simulator, source, sourceSha256 } from "./fixtures/open-quantum.mjs"

// The state rules live in db/migrations/018. This stand-in keeps only what the
// handler relies on. scripts/check-open-quantum.mjs runs the handler on the SQL.
function memory() {
  const rows = new Map(), actions = []
  const store = async (id, action, d) => {
    assert.equal(id.owner, scope.owner)
    actions.push(action)
    if (action === "list") return { runs: [...rows.values()] }
    if (action === "create") {
      if (rows.has(d.jobId)) return { run: { ...rows.get(d.jobId) }, created: false }
      rows.set(d.jobId, { id: d.jobId, status: "preparing", createdAt: "2026-01-01", expiresAt: "2026-01-01", preparationId: null, quote: null,
        quoteSha256: null, credits: null, creditsUsed: null, providerJobId: null, result: null, error: null, ...d, hardware: d.backend.type.toLowerCase() === "qpu" })
      return { run: { ...rows.get(d.jobId) }, created: true }
    }
    const run = rows.get(d.jobId)
    const set = change => Object.assign(run, change)
    if (action === "mark") { if (run.status !== "quoted") throw Error("INVALID_STATE"); set({ status: "submitting", credits: d.credits, plan: d.plan }) }
    else if (action === "prepared") set({ preparationId: d.preparationId })
    else if (action === "quoted") set({ status: "quoted", quote: d.quote, quoteSha256: d.quoteSha256 })
    else if (action === "drop" || action === "progress") set({ status: d.outcome, error: d.error ?? null, result: d.result ?? null, creditsUsed: d.creditsUsed ?? null })
    else if (action === "bound") set({ status: "active", providerJobId: d.providerJobId })
    else if (action === "refused") set({ status: "failed", error: d.error })
    else if (action === "uncertain") set({ status: "review", error: "SUBMISSION_UNCERTAIN" })
    else if (action === "absent") set({ status: "failed", error: "NOT_FOUND_AT_PROVIDER" })
    else if (action === "cancelling") set({ status: "cancelling" })
    else assert.equal(action, "get")
    return { run: { ...run } }
  }
  return { rows, actions, store }
}
function setup(options) {
  const oq = provider(options), db = memory()
  return { oq, db, run: client(openQuantumRequest, { send: oq.send, store: db.store }) }
}
const request = (jobId, backendId = simulator, extra = {}) => ({ jobId, backendId, configuration: {}, shots: 1024, source, sourceSha256, ...extra })
const createJob = (method, url) => method === "POST" && url === "https://scheduler.openquantum.com/v1/jobs"
const creations = oq => oq.calls.filter(call => createJob(call.method, call.url)).length
async function quoted(t, backendId) {
  const jobId = randomUUID()
  assert.equal((await t.run("prepare", request(jobId, backendId))).status, 200)
  const { data } = await t.run("quote", { jobId })
  assert.equal(data.run.status, "quoted")
  const choice = { jobId, quoteSha256: data.run.quoteSha256, planId: "plan-public", priorityId: "prio-standard", credits: 3 }
  return { jobId, choice, quote: data.run }
}
async function approved(t, backendId) {
  const { choice, jobId } = await quoted(t, backendId)
  const { status, data } = await t.run("approve", choice)
  assert.equal(status, 200)
  return { jobId, choice, submission: { ...choice, approvalToken: data.approvalToken }, plan: data.plan }
}

test("devices, quote, approval, one submission and a simulator result", async () => {
  const t = setup()
  const devices = await t.run("devices")
  assert.deepEqual(devices.data.devices.map(d => d.kind), ["SIMULATOR", "QPU", "QPU", "UNKNOWN"])
  assert.deepEqual(devices.data.organization, { id: "org-1", name: "Lab" })
  assert.deepEqual(devices.data.balance, { spark: 50, full: 0, limited: 0 })
  const { fields } = (await t.run("configuration", { backendId: simulator })).data
  assert.deepEqual(fields.map(f => [f.key, f.required]), [["engine", true], ["bond_dimension", false]])

  const { jobId, submission, plan } = await approved(t)
  assert.equal(t.oq.count("POST", "scheduler.openquantum.com/v1/jobs/prepare"), 1)
  const sent = t.oq.preparations.get("prep-1")
  assert.deepEqual(sent, { organization_id: "org-1", backend_class_id: simulator, name: "horus-" + jobId, upload_endpoint_id: "upload-1",
    job_subcategory_id: "oth:oth", input_format: "qasm", shots: 1024, configuration_data: { engine: "AER_STATEVECTOR_CPU", shots: 1024 } })
  assert.match(t.oq.uploads[0], /^OPENQASM 2\.0;\ninclude "qelib1\.inc";/)
  assert.doesNotMatch(t.oq.uploads[0], /rzz|BlueQubit|Quantum Agent Lab/)
  assert.equal(plan.submittedSha256, createHash("sha256").update(t.oq.uploads[0]).digest("hex"))
  assert.equal(plan.hardware, false)
  assert.equal(t.oq.jobs.length, 0, "a quote and an approval never create a job")

  const submitted = await t.run("submit", submission)
  assert.equal(submitted.data.run.status, "active")
  assert.equal(submitted.data.run.evidence, null)
  assert.deepEqual(t.oq.calls.filter(c => c.method === "POST" && c.url === "https://scheduler.openquantum.com/v1/jobs").map(c => JSON.parse(c.init.body)),
    [{ job_preparation_id: "prep-1", execution_plan_id: "plan-public", queue_priority_id: "prio-standard", organization_id: "org-1" }])
  assert.ok(t.db.actions.indexOf("mark") < t.db.actions.indexOf("bound"))
  assert.equal((await t.run("refresh", { jobId })).data.run.status, "active")

  t.oq.jobStatus = "Completed"
  const { data } = await t.run("refresh", { jobId })
  assert.deepEqual(data.run.evidence, { evidenceClass: "SIMULATED", resultLabel: "SIMULATOR_MEASURED" })
  assert.deepEqual(data.run.result.counts, { "00": 2, "01": 1022 })
  assert.equal(data.run.result.bitOrder, "PROVIDER_ORDER_UNVERIFIED")
  assert.equal(data.run.creditsUsed, 3)
  const seen = JSON.stringify([devices, submitted, data, [...t.db.rows.values()]])
  assert.doesNotMatch(seen, /synthetic-|signature|private provider|storage\.provider/)
  assert.ok(!seen.includes("OPENQASM"), "circuit text is not stored")
})

test("only the provider's QPU type gives a hardware label, and never an attested one", async () => {
  const t = setup({ jobStatus: "Completed" })
  const { jobId, submission, plan } = await approved(t, qpu)
  assert.equal(plan.hardware, true)
  await t.run("submit", submission)
  const { run } = (await t.run("refresh", { jobId })).data
  assert.deepEqual(run.evidence, { evidenceClass: "HARDWARE_REPORTED", resultLabel: "HARDWARE_MEASURED" })
  assert.equal(runEvidence({ ...run, backend: { ...run.backend, type: "Simulator" } }).evidenceClass, "SIMULATED")
  assert.equal(runEvidence({ ...run, hardware: false }).resultLabel, "SIMULATOR_MEASURED")
  assert.equal(runEvidence({ ...run, status: "active" }), null)
  const extra = await t.run("prepare", { ...request(randomUUID()), hardware: true })
  assert.equal(extra.status, 400)
  assert.equal((await t.run("prepare", request(randomUUID(), "class-odd"))).data.error, "DEVICE_UNAVAILABLE")
  assert.equal((await t.run("prepare", request(randomUUID(), "class-off"))).data.error, "DEVICE_UNAVAILABLE")
})

test("runs, hardware and spending are off unless the server turns each one on", async () => {
  const t = setup()
  for (const off of [{ HORUS_OPENQUANTUM_RUNS: undefined }, { OSIRIS_APPROVAL_HMAC_SECRET: "short" }, { OPENQUANTUM_CLIENT_SECRET: "" },
    { HORUS_OPENQUANTUM_MAX_CREDITS: "1e9" }, { HORUS_OPENQUANTUM_MONTHLY_CREDITS: "-1" }]) {
    assert.equal((await t.run("status", {}, { env: off })).data.enabled, false)
    assert.equal((await t.run("devices", {}, { env: off })).data.error, "DISABLED")
  }
  assert.equal(t.oq.calls.length, 0)
  const noQpu = { env: { HORUS_OPENQUANTUM_QPU: undefined } }
  assert.equal((await t.run("prepare", request(randomUUID(), qpu), noQpu)).data.error, "QPU_DISABLED")
  const hardware = await approved(t, qpu)
  assert.equal((await t.run("submit", hardware.submission, noQpu)).data.error, "QPU_DISABLED")
  const { choice } = await quoted(t)
  const unset = { env: { HORUS_OPENQUANTUM_MAX_CREDITS: undefined } }
  assert.equal((await t.run("approve", choice, unset)).data.error, "BUDGET_EXCEEDED")
  assert.equal((await t.run("approve", { ...choice, priorityId: "prio-instant", credits: 43 })).data.error, "BUDGET_EXCEEDED")
  assert.equal(t.oq.jobs.length, 0)
})

test("only the bound owner in the bound workspace reaches the provider or the store", async () => {
  const t = setup()
  const other = "44444444-4444-4444-8444-444444444444"
  for (const [extra, options, status] of [
    [{}, { role: "operator" }, 403], [{}, { role: "member" }, 403], [{ owner: other }, {}, 403], [{ workspaceId: other }, {}, 403],
    [{}, { env: { HORUS_OPENQUANTUM_OWNER_ID: other } }, 403], [{}, { headers: { origin: "https://elsewhere.test" } }, 403],
    [{}, { headers: { authorization: "Bearer x" } }, 401], [{ url: "https://elsewhere.test" }, {}, 400], [{ approved: true }, {}, 400],
  ]) assert.equal((await t.run("devices", extra, options)).status, status)
  assert.equal((await t.run("pay")).status, 400)
  assert.equal(t.oq.calls.length + t.db.actions.length, 0)
})

test("an approval covers one exact plan, for one person, until it expires", async () => {
  const t = setup()
  const { choice, submission } = await approved(t)
  const second = await approved(t)
  for (const change of [{ approvalToken: "" }, { approvalToken: "x.y" }, { approvalToken: second.submission.approvalToken },
    { planId: "plan-private", credits: 6.75 }]) {
    assert.equal((await t.run("submit", { ...submission, ...change })).data.error, "APPROVAL_REQUIRED")
  }
  for (const change of [{ credits: 2 }, { quoteSha256: "0".repeat(64) }, { planId: "plan-none" }]) {
    assert.equal((await t.run("submit", { ...submission, ...change })).data.error, "STALE_INPUT")
    assert.equal((await t.run("approve", { ...choice, ...change })).data.error, "STALE_INPUT")
  }
  assert.equal((await t.run("submit", choice)).status, 400)
  assert.equal((await t.run("submit", submission, { env: { OSIRIS_APPROVAL_HMAC_SECRET: "another-secret-of-enough-length" } })).data.error, "APPROVAL_REQUIRED")
  const now = Date.now
  try {
    Date.now = () => now() + 301_000 + 1000
    assert.equal((await t.run("submit", submission)).data.error, "APPROVAL_REQUIRED")
  } finally { Date.now = now }
  assert.equal(t.oq.jobs.length, 0)
  assert.ok(!t.db.actions.includes("mark"))
})

test("a changed price, plan or device after approval submits nothing", async () => {
  for (const change of [
    oq => { oq.quote = structuredClone(oq.quote); oq.quote[0].price = 4 },
    oq => { oq.quote = structuredClone(oq.quote); oq.quote[1].queue_priorities[0].price_increase = 0 },
    oq => { oq.quote = oq.quote.slice(0, 1) },
  ]) {
    const t = setup()
    const { jobId, submission } = await approved(t)
    change(t.oq)
    assert.equal((await t.run("submit", submission)).data.error, "QUOTE_CHANGED")
    assert.equal(t.db.rows.get(jobId).status, "expired")
    assert.equal((await t.run("submit", submission)).data.error, "PREVIEW_EXPIRED")
    assert.equal(creations(t.oq), 0)
  }
  const t = setup()
  const { submission } = await approved(t)
  t.oq.devices[0].accepting_jobs = false
  assert.equal((await t.run("submit", submission)).data.error, "DEVICE_UNAVAILABLE")
  t.oq.devices[0] = { ...t.oq.devices[0], accepting_jobs: true, type: "QPU" }
  assert.equal((await t.run("submit", submission)).data.error, "DEVICE_UNAVAILABLE")
  assert.equal(t.oq.jobs.length, 0)
})

test("a lost or odd reply is never retried, and the job is found by its name", async () => {
  for (const lose of [
    async (state, init, url) => { const { intercept } = state; state.intercept = undefined; await state.send(url, init); state.intercept = intercept; throw Error("socket") },
    () => Response.json({ error: "private" }, { status: 500 }), () => Response.json({ id: "job-9" }),
    () => problem(409, "CONFLICT"), () => new Response("busy", { status: 429 }), () => new Response("no", { status: 400 }),
  ]) {
    const t = setup()
    const { jobId, submission } = await approved(t)
    let attempts = 0
    t.oq.intercept = (method, url, init, state) => createJob(method, url) ? (attempts++, lose(state, init, url)) : undefined
    const lost = await t.run("submit", submission)
    assert.equal(lost.data.error, "SUBMISSION_UNCERTAIN")
    assert.equal(t.db.rows.get(jobId).status, "review")
    assert.equal((await t.run("submit", submission)).data.error, "INVALID_STATE")
    assert.equal(attempts, 1)
    t.oq.intercept = undefined
    const found = await t.run("reconcile", { jobId })
    assert.equal(found.data.run.status, t.oq.jobs.length ? "active" : "failed")
    // The first fixture forwards its one request to the service before losing the reply.
    assert.equal(creations(t.oq), t.oq.jobs.length ? 2 : 1)
  }
})

test("a clear refusal releases the run and names what to fix", async () => {
  for (const [status, type, code] of [[402, "INSUFFICIENT_CREDITS"], [409, "JOB_LIMIT_REACHED"], [403, "TERMS_OF_USE_REQUIRED"],
    [403, "EMAIL_VERIFICATION_REQUIRED"], [400, "SOMETHING_NEW", "PROVIDER_REFUSED"]]) {
    const t = setup({ intercept: (method, url) => createJob(method, url) ? problem(status, type) : undefined })
    const { jobId, submission } = await approved(t)
    const { data } = await t.run("submit", submission)
    assert.equal(data.error, code ?? type)
    assert.doesNotMatch(JSON.stringify(data), /private/)
    assert.equal(t.db.rows.get(jobId).status, "failed")
  }
})

test("incomplete quotes and unclear billing organizations stop before approval", async () => {
  for (const quote of [[{ name: "Public", execution_plan_id: "p", queue_priorities: [] }],
    [{ name: "Public", price: 1, execution_plan_id: "p", queue_priorities: [{ queue_priority_id: "q" }] }],
    [{ name: "Public", price: -1, execution_plan_id: "p", queue_priorities: [] }]]) {
    const t = setup({ quote })
    const jobId = randomUUID()
    await t.run("prepare", request(jobId))
    assert.equal((await t.run("quote", { jobId })).status, 502, "a missing price is not a free run")
  }
  const waiting = setup({ preparationStatus: "Processing" })
  const jobId = randomUUID()
  await waiting.run("prepare", request(jobId))
  assert.equal((await waiting.run("quote", { jobId })).data.run.status, "preparing")
  waiting.oq.preparationStatus = "Failed"
  waiting.oq.preparationMessage = "Too many qubits, see https://evil.test/x"
  const failed = await waiting.run("quote", { jobId })
  assert.deepEqual([failed.status, failed.data.detail], [422, "Too many qubits, see [link removed]"])
  const two = [{ id: "org-1", name: "A" }, { id: "org-2", name: "B" }]
  const t = setup({ organizations: two })
  assert.equal((await t.run("devices")).data.error, "ORGANIZATION_REQUIRED")
  assert.equal((await t.run("devices", {}, { env: { OPENQUANTUM_ORGANIZATION_ID: "org-1" } })).status, 200)
  assert.equal((await t.run("devices", {}, { env: { OPENQUANTUM_ORGANIZATION_ID: "org-3" } })).data.error, "ORGANIZATION_REQUIRED")
})

test("circuits, shots and settings are checked before anything is sent", async () => {
  const t = setup()
  for (const [extra, status] of [[{ shots: 0 }, 400], [{ shots: 4097 }, 400], [{ sourceSha256: "0".repeat(64) }, 409], [{ jobId: "x" }, 400],
    [{ source: "OPENQASM 3.0; qubit[1] q; h q[0];" }, 422], [{ configuration: { engine: "OTHER" } }, 400], [{ configuration: { shots: 9 } }, 400],
    [{ configuration: { unknown: 1 } }, 400]]) {
    assert.equal((await t.run("prepare", { ...request(randomUUID()), ...extra })).status, status)
  }
  assert.equal(t.oq.uploads.length, 0)
  const jobId = randomUUID()
  await t.run("prepare", request(jobId))
  await t.run("prepare", request(jobId))
  assert.equal(t.oq.uploads.length, 1, "a repeated request does not upload again")
})

test("cancel, failure and unreadable results keep their own states", async () => {
  const t = setup()
  const draft = await quoted(t)
  assert.equal((await t.run("cancel", { jobId: draft.jobId })).data.run.status, "cancelled")
  assert.equal(t.oq.count("DELETE", ""), 0)
  const { jobId, submission } = await approved(t)
  await t.run("submit", submission)
  t.oq.jobStatus = "Canceled"
  const cancelled = await t.run("cancel", { jobId })
  assert.equal(cancelled.data.run.status, "cancelled")
  assert.equal(cancelled.data.run.evidence, null)
  assert.equal(t.oq.count("DELETE", "/v1/jobs/job-1"), 1)

  for (const output of [{ "00": 0.5, "01": 0.5 }, { counts: { "00": 1 } }, { "000": 1024 }, []]) {
    const odd = setup({ output })
    const run = await approved(odd)
    await odd.run("submit", run.submission)
    odd.oq.jobStatus = "Completed"
    const { data } = await odd.run("refresh", { jobId: run.jobId })
    assert.equal(data.run.result.counts, null)
    assert.equal(data.run.evidence.resultLabel, "UNAVAILABLE")
    assert.equal(data.rawOutput, JSON.stringify(output))
  }
})

test("storage links, schema fields and provider prose are bounded", () => {
  assert.equal(storageUrl(STORAGE + "a?b=c"), STORAGE + "a?b=c")
  for (const bad of ["http://a.example/x", "https://127.0.0.1/x", "https://[::1]/x", "https://localhost/x", "https://a.internal/x",
    "https://u:p@a.example/x", "https://a.example:8443/x", "https://metadata/x", "file:///etc/passwd", null]) assert.throws(() => storageUrl(bad))
  assert.deepEqual(configurationFields(null), [])
  assert.deepEqual(configurationFields({ properties: { "__proto__ x": {}, a: { enum: [1, "b", {}] } } })[0].choices.map(c => c.value), [1, "b"])
  assert.equal(bitstringCounts({ "0": 1 }, 2), null)
  assert.equal(bitstringCounts({ "00": 1.5 }, 2), null)
  assert.equal(plain("a\u0000b\n\nc"), "a b c")
  assert.equal(env.OPENQUANTUM_CLIENT_SECRET, "synthetic-test-only")
})

test("the panel confirms the exact price in a second step and keeps no secret", () => {
  const panel = readFileSync(new URL("../components/workbench/open-quantum-runs.tsx", import.meta.url), "utf8")
  assert.equal(panel.match(/"submit"/g).length, 1)
  assert.match(panel, /onClick=\{\(\) => \{\s+setApproval\(null\)\s+void one\("submit", run/)
  assert.match(panel, /Spend \$\{credits\(ready\.credits\)\} and run/)
  assert.match(panel, /if \(running\.current\) return/)
  assert.doesNotMatch(panel, /localStorage|sessionStorage|console\.|dangerouslySetInnerHTML|CLIENT_SECRET/)
})
