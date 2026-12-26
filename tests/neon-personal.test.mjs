import test from "node:test"
import assert from "node:assert/strict"
import { createHash, randomUUID, randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { parseJobArgs, verifiedSimulation } from "../scripts/osiris-queue-worker.mjs"
import { webRequest } from "../lib/bluequbit/gateway.ts"
import { cloudRequest } from "../components/workbench/bluequbit-client.ts"
import { captureStore } from "../lib/neon/capture-store.ts"
import { handleCaptureStore } from "../lib/horus/captures.ts"

const owner = randomUUID()
const origin = "https://example.invalid"
const scope = { ownerId: owner, orgId: randomUUID(), workspaceId: randomUUID() }

test("personal provider blocks a stale tab even for a different member of the same workspace", async () => {
  let backendCalls = 0
  const signal = new AbortController().signal
  const gateway = {
    enabled: true, origin, master: randomBytes(32).toString("hex"), workerSecret: randomBytes(32).toString("hex"),
    actor: async () => randomUUID(),
    rpc: async () => { backendCalls++ },
  }
  await assert.rejects(cloudRequest(scope, { action: "status" }, signal, async (url, init) => {
    assert.equal(init.headers["X-QAL-Expected-Owner"], owner)
    assert(!Object.hasOwn(JSON.parse(init.body), "ownerId"))
    const req = new Request(origin + url, { ...init, headers: { ...init.headers, origin } })
    const response = await webRequest(req, gateway)
    assert.equal(response.status, 403)
    return response
  }))
  assert.equal(backendCalls, 0)
})

test("capture mutations use session ownership, compare-and-swap and sanitized errors", async () => {
  const id = randomUUID()
  const project = { id, schema: "horus.studio/1", title: "Demo", origin: "File", source: "private", files: {}, messages: [] }
  const calls = []
  const store = captureStore(owner, async run => run({ query: async (statement, params) => {
    calls.push({ statement, params })
    if (calls.length === 2) throw new Error("server details")
    return { rows: [] }
  } }))
  const save = async who => handleCaptureStore(new Request(origin, {
    method: "POST", headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ owner: who, project, revision: 4 }),
  }), async () => store)
  assert.equal((await save(randomUUID())).status, 403)
  assert.equal(calls.length, 0)
  assert.equal((await save(owner)).status, 409)
  assert.match(calls[0].statement, /owner_id=qal.actor\(\).*revision=\$3/)
  assert.deepEqual(calls[0].params, [id, JSON.stringify(project), 4])
  const failed = await save(owner)
  assert.equal(failed.status, 503)
  assert.doesNotMatch(await failed.text(), /private|server details/)
})

test("CLI worker refuses unbound inputs, high tiers, paid tools and additional flags", () => {
  const content = "fixture"
  const input = { path: "q.dna", content, sha256: createHash("sha256").update(content).digest("hex") }
  const valid = ["sim", input.path, "--shots", "1024", "--noise", "ideal"]
  const accepts = (argv, command = argv[0], tier = 1, source = input) =>
    verifiedSimulation({ command, governance_tier: tier }, parseJobArgs({ argv, input: source }))
  assert(accepts(valid))
  assert(accepts(["inspect", input.path]))
  assert(accepts(["compile", input.path, "--target", "openqasm3"]))
  assert(!accepts(valid, "sim", 3))
  assert(!accepts(valid, "sim", 1, { ...input, content: "mismatch" }))
  assert(!accepts(["submit", input.path], "inspect"))
  assert(!accepts(["submit", input.path]))
  assert(!accepts(["agent-council", input.path]))
  assert(!accepts([...valid, "--backend", "provider"]))
})

test("native queue without dedicated credentials fails before attempting a backend", () => {
  const result = spawnSync(process.execPath, ["scripts/osiris-queue-worker.mjs", "--once"], {
    encoding: "utf8", env: { QAL_IDENTITY_BACKEND: "neon" },
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /NEON_WORKER_DATABASE_URL/)
  assert.doesNotMatch(result.stderr, /SUPABASE/)
})

test("private worker roles cannot invoke one another's RPCs or read vault tables", () => {
  const sql = readFileSync(new URL("../db/migrations/012_personal.sql", import.meta.url), "utf8")
  assert.match(sql, /revoke all on schema qal_bq from public, qal_import, qal_app, qal_worker, qal_bq_worker/)
  assert.match(sql, /grant execute on function qal.bluequbit_personal\(text,jsonb\) to qal_app;/)
  assert.match(sql, /grant execute on function qal.bluequbit_worker\(text,jsonb\) to qal_bq_worker;/)
  assert.match(sql, /worker_id=worker and governance_tier=1 and command in \('compile','sim','inspect'\)/)
  assert.match(sql, /with check \(engine_id is null\)/)
  assert.match(sql, /data->>'userId' is distinct from qal.actor\(\)::text/)
})
