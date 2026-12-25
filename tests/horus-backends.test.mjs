import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { backendRequest, checkBackend } from "../lib/horus/backends.ts"
import { backendVault } from "../lib/horus/backend-vault.ts"
import { encryptSecret } from "../lib/osiris/vault-crypto.ts"
import { StorageError } from "../lib/neon/database.ts"

const scope = {
  owner: "11111111-1111-4111-8111-111111111111",
  orgId: "22222222-2222-4222-8222-222222222222",
  workspaceId: "33333333-3333-4333-8333-333333333333",
}
const env = {
  HORUS_BACKEND_ORG_ID: scope.orgId, HORUS_BACKEND_WORKSPACE_ID: scope.workspaceId,
  HORUS_BLUEQUBIT_OWNER_ID: scope.owner, HORUS_BACKEND_CHECKS: "1",
  IBM_QUANTUM_TOKEN: "private-key-never-disclosed", BLUEQUBIT_API_TOKEN: "private-personal-api",
  IBM_QUANTUM_CRN: "crn:v1:bluemix:public:quantum-computing:us-east:a/local:instance::",
}
const url = "https://example.test/api/horus/backends"
const check = { action: "check", provider: "ibm_quantum", ...scope }
const review = { ...check, action: "review", target: "ibm_fez", shots: 1024,
  sourceSha256: "a".repeat(64), qasmSha256: "b".repeat(64) }

function run(body, options = {}) {
  const request = new Request(url + (options.query ?? ""), body === undefined ? { headers: options.headers } : {
    method: "POST",
    headers: { origin: "https://example.test", "content-type": "application/json", ...options.headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
  const actor = { userId: scope.owner, memberships: { [scope.orgId]: options.role ?? "admin" } }
  const identity = options.identity ?? (async () => ({ ...scope, role: options.role ?? "admin", actor }))
  return backendRequest(request, identity, { ...env, ...options.env }, options.send ?? (() => {
    throw Error("No real provider transport in tests")
  }), options.vault)
}

test("provider inventory uses the verified scope without probing or serializing secrets", async () => {
  let calls = 0
  const res = await run(undefined, { send: () => { calls++ } })
  assert.equal(res.status, 200)
  assert.match(res.headers.get("cache-control"), /no-store/)
  const data = await res.json()
  assert.deepEqual(data.scope, { kind: "workspace", ...scope })
  assert.deepEqual(data.providers.map(p => p.status), ["present", "present", "restricted"])
  assert.equal(data.connectionChecked, false)
  assert.equal(data.executionEnabled, false)
  assert.doesNotMatch(JSON.stringify(data), /private-|crn:v1|memberships|Bearer/)
  assert.equal(calls, 0)
})

test("default-deny session, origin, role and workspace boundaries", async () => {
  let calls = 0
  const send = () => { calls++ }
  assert.equal((await run(undefined, { identity: () => { throw new StorageError("UNAUTHORIZED", 401) } })).status, 401)
  assert.equal((await run(undefined, { query: "?orgId=bad" })).status, 400)
  assert.equal((await run(check, { headers: { origin: "https://elsewhere.test" }, send })).status, 403)
  assert.equal((await run(check, { headers: { authorization: "Bearer invalid" }, send })).status, 401)
  for (const key of ["owner", "workspaceId", "orgId"]) {
    assert.equal((await run({ ...check, [key]: "44444444-4444-4444-8444-444444444444" }, { send })).status, 403)
  }
  for (const role of ["operator", "member", "viewer"]) {
    const inventory = await (await run(undefined, { role })).json()
    assert.deepEqual(inventory.providers.map(p => p.status), ["restricted", "restricted", "restricted"])
    assert.equal((await run(check, { role, send })).status, 403)
  }
  assert.equal((await run(review, { role: "member", send })).status, 403)
  for (const env of [{ HORUS_BACKEND_ORG_ID: "" }, { HORUS_BACKEND_WORKSPACE_ID: "" },
    { HORUS_BACKEND_CHECKS: "" }, { IBM_QUANTUM_CRN: "https://example.test" }]) {
    assert.equal((await run(check, { env, send })).status, 403)
  }
  assert.equal((await run({ ...check, provider: "bluequbit" }, { send, env: { HORUS_BLUEQUBIT_OWNER_ID: "" } })).status, 403)
  assert.equal(calls, 0)
})

test("explicit checks use fixed GET requests and return only allowlisted metadata", async () => {
  const calls = []
  const send = async (url, init) => {
    calls.push({ url, init })
    return Response.json(url.includes("bluequbit") ? { data: [{ job: "private-job" }], total_count: 1 }
      : { devices: [{ name: "ibm_fez" }, { name: "private-other" }, { name: "ibm_torino", class: "mock" }] })
  }
  const ibm = await (await run(check, { send })).json()
  const bq = await (await run({ ...check, provider: "bluequbit" }, { send })).json()
  assert.deepEqual(ibm.listedTargets, ["ibm_fez"])
  assert.deepEqual(bq.listedTargets, [])
  assert.doesNotMatch(JSON.stringify([ibm, bq]), /private-|crn:v1|total_count|job/)
  assert.equal(calls[0].url, "https://quantum.cloud.ibm.com/api/v1/backends")
  assert.equal(calls[0].init.headers["Service-CRN"], env.IBM_QUANTUM_CRN)
  assert.equal(calls[1].url, "https://app.bluequbit.io/api/v1/jobs?limit=1")
  for (const { init } of calls) {
    assert.equal(init.redirect, "error")
    assert.equal(init.cache, "no-store")
    assert.equal(init.method, "GET")
    assert.equal(init.body, undefined)
  }
  const empty = await (await run(check, { send: async () => Response.json({ devices: [] }) })).json()
  assert.deepEqual(empty.listedTargets, [])
})

test("provider rejection and malformed data never produce evidence or disclose errors", async () => {
  for (const send of [
    async () => { throw Error("private-key") },
    async () => Response.json({ private: "private-key" }, { status: 401 }),
    async () => Response.json({ devices: [{}] }),
    async () => Response.json({ devices: [], note: "x".repeat(524288) }),
    async () => new Response('{"devices":[],"devices":[]}'),
  ]) {
    const result = await run(check, { send })
    assert.equal(result.status, 502)
    assert.deepEqual(await result.json(), { error: "PROVIDER_UNAVAILABLE" })
  }
})

test("workspace reviews bind both circuit digests and scope and never dispatch", async () => {
  let calls = 0
  const options = { role: "operator", send: () => { calls++ } }
  const { reviewSha256, ...draft } = await (await run(review, options)).json()
  assert.equal(draft.stage, "REVIEW_ONLY")
  assert.equal(draft.schema, "horus.backend-review/1")
  assert.deepEqual(draft.scope, { kind: "workspace", ...scope })
  assert.equal(draft.executionEnabled, false)
  assert.equal(draft.submitted, false)
  assert.equal(draft.hardware, false)
  const keys = [...new Set([...Object.keys(draft), ...Object.keys(draft.scope)])].sort()
  assert.equal(reviewSha256, createHash("sha256").update(JSON.stringify(draft, keys)).digest("hex"))
  // Same portable fixture as horus/tests/test_backend_review.py.
  assert.equal(reviewSha256, "e5c3e245ddb9a8ca99fe3fc2ebd5bce878ce708cf8b098a9bbe1f134b448bd53")
  for (const patch of [{ shots: 512 }, { qasmSha256: "c".repeat(64) }, { sourceSha256: "d".repeat(64) },
    { target: "ibm_torino" }, { provider: "bluequbit", target: "cpu" }]) {
    const data = await (await run({ ...review, ...patch }, options)).json()
    assert.match(data.reviewSha256, /^[a-f0-9]{64}$/)
    assert.notEqual(data.reviewSha256, reviewSha256)
  }
  assert.equal(calls, 0)
})

test("ambiguous, over-limit and dispatch payloads are rejected without calls", async () => {
  let calls = 0
  const options = { send: () => { calls++ } }
  for (const patch of [
    { action: "run" }, { action: "submit" }, { secret: "private" }, { paid: true }, { role: "admin" },
    { target: "quantum" }, { provider: "open_quantum" }, { provider: "bluequbit", target: "gpu" },
    { shots: 0 }, { shots: 4097 }, { shots: true }, { qasmSha256: null }, { sourceSha256: "wrong" },
  ]) assert.equal((await run({ ...review, ...patch }, options)).status, 400)
  assert.equal((await run({ ...check, url: "https://elsewhere.test" }, options)).status, 400)
  assert.equal((await run('{"action":"check",' + JSON.stringify(review).slice(1), options)).status, 400)
  assert.equal((await run({ ...review, source: "x".repeat(4096) }, options)).status, 413)
  assert.equal(calls, 0)
})

const oq = { ...check, provider: "open_quantum" }
const sdkEnv = {
  HORUS_OPENQUANTUM_OWNER_ID: scope.owner, OPENQUANTUM_CLIENT_ID: "s_" + scope.owner.replaceAll("-", ""),
  OPENQUANTUM_CLIENT_SECRET: "synthetic-test-only",
}
test("Open Quantum exchanges an explicitly bound SDK key for one metadata page", async () => {
  const calls = []
  const send = async (url, init) => {
    calls.push({ url, init })
    if (calls.length === 1) return Response.json({ access_token: "synthetic-bearer", expires_in: 300 })
    return Response.json({ backend_classes: [
      { type: "QPU", status: "Online", accepting_jobs: true, name: "private-device" },
      { type: "Simulator", status: "Online", accepting_jobs: false },
      { type: "QPU", status: "offline", accepting_jobs: true },
    ], pagination: { next_cursor: "private-cursor" } })
  }
  const options = { env: sdkEnv, send }
  const inventory = await (await run(undefined, options)).json()
  assert.equal(inventory.providers[2].status, "present")
  assert.equal(inventory.providers[2].canCheck, true)
  assert.equal(calls.length, 0)
  const report = await (await run(oq, options)).json()
  assert.deepEqual(calls.map(c => [c.init.method, c.url]), [
    ["POST", "https://id.openquantum.com/realms/platform/protocol/openid-connect/token"],
    ["GET", "https://management.openquantum.com/v1/backends/classes?limit=20"],
  ])
  assert.equal(calls[0].init.body.get("grant_type"), "client_credentials")
  assert.equal(calls[0].init.body.get("client_id"), sdkEnv.OPENQUANTUM_CLIENT_ID)
  assert.equal(calls[0].init.body.get("client_secret"), sdkEnv.OPENQUANTUM_CLIENT_SECRET)
  assert.equal(calls[1].init.headers.Authorization, "Bearer synthetic-bearer")
  assert.equal(calls[1].init.body, undefined)
  assert.ok(calls.every(c => c.init.redirect === "error" && c.init.cache === "no-store"))
  assert.deepEqual(report.counts, { qpu: 2, simulator: 1, other: 0, onlineAndAccepting: 1 })
  assert.equal(report.hardware, false)
  assert.equal(report.executionEnabled, false)
  assert.doesNotMatch(JSON.stringify([inventory, report]), /private-|synthetic-|s_11111111/)
})

test("Open Quantum never follows unbound credentials or accepts malformed provider responses", async () => {
  let calls = 0
  const send = async () => { calls++; return Response.json({ access_token: "synthetic-bearer" }) }
  for (const changes of [{ HORUS_OPENQUANTUM_OWNER_ID: "" }, { OPENQUANTUM_CLIENT_ID: "bad" },
    { OPENQUANTUM_CLIENT_SECRET: "" }, { HORUS_BACKEND_CHECKS: "0" }]) {
    assert.equal((await run(oq, { env: { ...sdkEnv, ...changes }, send })).status, 403)
  }
  assert.equal((await run(oq, { env: sdkEnv, role: "operator", send })).status, 403)
  assert.equal((await run({ ...oq, apiKey: "private" }, { env: sdkEnv, send })).status, 400)
  assert.equal(calls, 0)
  for (const token of [null, { access_token: "synthetic-bearer", expires_in: 0 }, { error: "private" }]) {
    let n = 0
    const res = await run(oq, { env: sdkEnv, send: async () => { n++; return Response.json(token) } })
    assert.equal(res.status, 502)
    assert.equal(n, 1)
    assert.deepEqual(await res.json(), { error: "PROVIDER_UNAVAILABLE" })
  }
  assert.equal((await run(oq, { env: sdkEnv, send })).status, 502)
  assert.equal(calls, 2)
})

test("Open Quantum JSON fallback accepts the SDK schema and compact client ID only from server bindings", async () => {
  const key = { client_id: sdkEnv.OPENQUANTUM_CLIENT_ID, client_secret: sdkEnv.OPENQUANTUM_CLIENT_SECRET }
  const raw = JSON.stringify(key)
  const env = { HORUS_OPENQUANTUM_OWNER_ID: scope.owner, OPENQUANTUM_SDK_KEY_JSON: raw }
  const status = async changes => (await (await run(undefined, { env: { ...env, ...changes } })).json()).providers[2].status
  assert.equal(await status({}), "present")
  assert.equal(await status({ OPENQUANTUM_SDK_KEY_JSON: JSON.stringify({
    ...key, created_at: "2026-01-01", warning: "mock metadata",
  }) }), "present")
  assert.equal(await status({ OPENQUANTUM_SDK_KEY_JSON: JSON.stringify({ ...key, warning: {} }) }), "missing")
  assert.equal(await status({ OPENQUANTUM_CLIENT_ID: "s_" + scope.owner }), "missing")
  assert.equal(await status({ OPENQUANTUM_CLIENT_SECRET: "synthetic" }), "missing")
  for (const invalid of [
    JSON.stringify({ ...key, realm: "other" }), JSON.stringify({ ...key, client_secret: null }),
    '{"client_id":"bad",' + raw.slice(1), '{"client_id":', " ".repeat(8193) + raw,
    JSON.stringify({ ...key, client_id: "s_bad" }), "/local/file.json",
  ]) assert.equal(await status({ OPENQUANTUM_SDK_KEY_JSON: invalid }), "missing")
  let calls = 0
  const send = async () => Response.json(calls++ === 0 ? { access_token: "synthetic-bearer" } : { backend_classes: [] })
  const res = await run(oq, { env, send })
  assert.equal(res.status, 200)
  assert.equal(calls, 2)
  assert.doesNotMatch(JSON.stringify(await res.json()), /synthetic-|s_11111111/)
  assert.equal((await run({ ...oq, ...key }, { env, send })).status, 400)
  assert.equal(calls, 2)
})

const vaultEnv = { HORUS_VAULT_OWNER_ID: scope.owner, OSIRIS_VAULT_MASTER_KEY: "12".repeat(32) }
const principal = { userId: scope.owner, memberships: { [scope.orgId]: "admin" } }
const admin = { ...scope, actor: principal, role: "admin" }
const bq = { ...check, provider: "bluequbit" }
const encrypted = (provider, key) => ({
  provider, encrypted_access_token: encryptSecret(key, vaultEnv.OSIRIS_VAULT_MASTER_KEY),
})
const vaultRows = [encrypted("ibm_quantum", "synthetic-vault-ibm"), encrypted("bluequbit", "synthetic-vault-blue")]
function mockVault(read) {
  return (identity, env) => backendVault(identity, env, (actor, action) => action({
    query: async (statement, values) => {
      assert.deepEqual(actor, identity.actor)
      assert.equal(statement, "select * from qal.horus_backend_credentials($1::uuid,$2::uuid)")
      assert.deepEqual(values, [scope.orgId, scope.workspaceId])
      return { rows: read() }
    },
  }))
}

test("the scoped Neon vault is authoritative and revocation takes effect between requests", async () => {
  let rows = vaultRows, reads = 0
  const vault = mockVault(() => { reads++; return rows })
  const calls = []
  const send = async (url, init) => {
    calls.push([url, init.headers.Authorization])
    return Response.json(url.includes("bluequbit") ? { data: [], total_count: 0 } : { devices: [] })
  }
  const options = { env: vaultEnv, send, vault }
  const inventory = await (await run(undefined, options)).json()
  assert.deepEqual(inventory.providers.map(p => p.status), ["present", "present", "restricted"])
  assert.doesNotMatch(JSON.stringify(inventory), /synthetic-|v1:|private-|VAULT|access_token/)
  assert.equal(calls.length, 0)
  assert.equal((await run(review, options)).status, 200)
  assert.equal(reads, 1)
  assert.equal((await run(check, { ...options, role: "owner" })).status, 200)
  assert.equal((await run(bq, options)).status, 200)
  assert.deepEqual(calls, [
    ["https://quantum.cloud.ibm.com/api/v1/backends", "apikey synthetic-vault-ibm"],
    ["https://app.bluequbit.io/api/v1/jobs?limit=1", "SDK synthetic-vault-blue"],
  ])
  rows = []
  for (const action of [check, bq]) assert.equal((await run(action, options)).status, 403)
  assert.equal(reads, 5)
  assert.equal(calls.length, 2)
  assert.deepEqual((await (await run(undefined, options)).json()).providers.map(p => p.status),
    ["missing", "missing", "restricted"])
})

test("no vault lookup or provider contact for disabled checks, scope or principal mismatch", async () => {
  let reads = 0, calls = 0
  const vault = mockVault(() => { reads++; return vaultRows })
  const send = () => { calls++; throw Error("no provider request expected") }
  for (const changes of [
    { HORUS_VAULT_OWNER_ID: "" }, { HORUS_VAULT_OWNER_ID: scope.orgId }, { HORUS_BACKEND_ORG_ID: scope.owner },
    { HORUS_BACKEND_WORKSPACE_ID: scope.owner }, { HORUS_BACKEND_CHECKS: undefined }, { OSIRIS_VAULT_MASTER_KEY: "" },
  ]) {
    const options = { env: { ...vaultEnv, ...changes }, vault, send }
    for (const action of [check, bq]) assert.equal((await run(action, options)).status, 403)
  }
  assert.equal((await run(bq, { env: { ...vaultEnv, HORUS_BLUEQUBIT_OWNER_ID: scope.orgId }, vault, send })).status, 403)
  for (const change of [
    { role: "operator" }, { actor: { ...principal, userId: scope.orgId } },
    { actor: { ...principal, memberships: { [scope.orgId]: "viewer" } } },
  ]) {
    const identity = { ...admin, ...change }
    assert.equal((await checkBackend(identity, "ibm_quantum", { ...env, ...vaultEnv }, send, vault)).status, 403)
    assert.equal((await vault(identity, { ...env, ...vaultEnv }))("ibm_quantum"), undefined)
  }
  assert.equal(reads, 0)
  assert.equal(calls, 0)
})

test("invalid, duplicate or missing vault rows cannot silently use environment tokens", async () => {
  let calls = 0
  const send = () => { calls++ }
  for (const rows of [
    [vaultRows[0], vaultRows[0]], [encrypted("unknown", "synthetic-key")],
    [{ provider: "ibm_quantum", encrypted_access_token: "v1:unreadable" }],
    [encrypted("ibm_quantum", '{"apiKey":"synthetic-key"}')], [encrypted("ibm_quantum", "bad\nkey-value")],
  ]) {
    const result = await run(check, { env: vaultEnv, vault: mockVault(() => rows), send })
    assert.equal(result.status, 403)
    assert.deepEqual(await result.json(), { error: "FORBIDDEN" })
  }
  assert.equal((await run(check, { env: vaultEnv, send })).status, 403)
  const brokenVault = mockVault(() => { throw Error("synthetic-private-database-message") })
  const error = await run(check, { env: vaultEnv, vault: brokenVault, send })
  assert.equal(error.status, 502)
  assert.deepEqual(await error.json(), { error: "PROVIDER_UNAVAILABLE" })
  assert.equal(calls, 0)
})

const iam = { access_token: "synthetic-iam-bearer", token_type: "Bearer", expires_in: 3600 }
const resource = { type: "service_instance", state: "active", crn: env.IBM_QUANTUM_CRN.replace("us-east", "eu-de") }
const page = (resources, next_url = null) => ({ resources, rows_count: resources.length, next_url })
const discovery = { ...vaultEnv, IBM_QUANTUM_CRN: undefined }
const iamURL = "https://iam.cloud.ibm.com/identity/token"
const controllerURL = "https://resource-controller.cloud.ibm.com/v2/resource_instances"

test("IBM discovers a single active Cloud instance only when a CRN is absent", async () => {
  const calls = []
  const send = async (url, init) => {
    calls.push({ url, init })
    if (url === iamURL) return Response.json(iam)
    if (calls.length === 2) return Response.json(page([
      { ...resource, crn: "crn:v1:bluemix:public:other:global:a/local:other::" },
    ], "/v2/resource_instances?start=opaque&limit=25&account_id=ignored"))
    if (calls.length === 3) return Response.json(page([resource]))
    return Response.json({ devices: [{ name: "ibm_torino" }, { name: "private-device" }] })
  }
  const options = { env: discovery, vault: mockVault(() => vaultRows), send }
  assert.equal((await run(undefined, options)).status, 200)
  assert.equal(calls.length, 0)
  const response = await run(check, options)
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.deepEqual(result.listedTargets, ["ibm_torino"])
  assert.equal(result.executionEnabled, false)
  assert.equal(result.hardware, false)
  assert.doesNotMatch(JSON.stringify(result), /synthetic-|private-|crn:v1|access_token|account_id/)
  assert.deepEqual(calls.map(({ url, init }) => [init.method, url]), [
    ["POST", iamURL], ["GET", controllerURL + "?type=service_instance&state=active&limit=25"],
    ["GET", controllerURL + "?start=opaque&limit=25"], ["GET", "https://eu-de.quantum.cloud.ibm.com/api/v1/backends"],
  ])
  assert.deepEqual(Object.fromEntries(calls[0].init.body), {
    grant_type: "urn:ibm:params:oauth:grant-type:apikey", apikey: "synthetic-vault-ibm",
  })
  for (const { init } of calls.slice(1, 3)) assert.equal(init.headers.Authorization, "Bearer synthetic-iam-bearer")
  assert.equal(calls[3].init.headers.Authorization, "apikey synthetic-vault-ibm")
  assert.equal(calls[3].init.headers["Service-CRN"], resource.crn)
  assert.ok(calls.every(({ init }) => init.redirect === "error" && init.cache === "no-store" && init.credentials === "omit"))
})

test("IBM never selects a partial, malformed, expired or ambiguous discovery result", async () => {
  for (const replies of [
    [{ ...iam, expires_in: 0 }], [{ ...iam, token_type: "other" }], [{ access_token: "synthetic-only" }],
    [iam, page([])], [iam, page([resource, { ...resource, crn: env.IBM_QUANTUM_CRN }])],
    [iam, page([resource], "/v2/resource_instances?start=opaque"), page([resource])],
    [iam, page([resource], "https://other.invalid/v2/resource_instances?start=opaque")],
    [iam, page([resource], "/v2/resource_instances?start=1&start=2")],
    [iam, page([resource], "/v2/resource_instances?start=1"), page([], "/v2/resource_instances?start=1")],
    [iam, page([{ ...resource, state: "inactive" }])], [iam, page([{ ...resource, crn: "invalid" }])],
    [iam, { ...page([resource]), rows_count: 2 }], [iam, { resources: [resource], rows_count: 1 }],
    [iam, ...[1, 2, 3, 4].map(n => page(n === 1 ? [resource] : [], "/v2/resource_instances?start=" + n))],
  ]) {
    let calls = 0
    const send = async () => Response.json(replies[calls++])
    const res = await run(check, { env: discovery, vault: mockVault(() => vaultRows), send })
    assert.equal(res.status, 502)
    assert.deepEqual(await res.json(), { error: "PROVIDER_UNAVAILABLE" })
    assert.equal(calls, replies.length)
  }
})
