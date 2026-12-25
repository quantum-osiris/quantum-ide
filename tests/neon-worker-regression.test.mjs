import { verifyPersistedReceiptSequence } from "../lib/osiris/research-execution-status.ts"
import { test, afterEach } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { compileSource, simulateSource } from "../lib/quantum/engine.ts"
import { runSimulationJob, cancelSimulationJobs, simWorkerStatus } from "../lib/quantum/sim-client.ts"
import { runSimJob } from "../lib/quantum/sim-protocol.ts"
import {
  buildEvidenceReceiptV2,
  buildEvidenceReceiptV3,
  verifyEvidenceReceiptBundle,
  extractReceiptV2Preimage,
} from "../lib/quantum/evidence-receipt.ts"
import { readFileSync } from "node:fs"
import { jcsCanonicalize, parseJsonStrict, jcsSha256Hex } from "../lib/osiris/jcs.ts"
import { pgConfig } from "../lib/neon/database.ts"

const source =
  'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nx q[0];\nc[0] = measure q[0];\nc[1] = measure q[1];\n'
const job = { kind: "simulate", source, seed: 17, shots: 32, noise: {} }
const strict = { allowUiThreadFallback: false }
const workers = []
function mockWorker() {
  globalThis.window = {}
  globalThis.Worker = class {
    constructor() {
      workers.push(this)
    }
    postMessage(request) {
      this.msg = request
    }
    terminate() {
      this.stopped = true
    }
    respond(ok = true) {
      const { id, job } = this.msg
      this.onmessage({
        data: ok ? { id, ok, result: runSimJob(job), computeMs: 1 } : { id, ok, error: "failure" },
      })
    }
  }
}
afterEach(() => {
  cancelSimulationJobs()
  workers.length = 0
  delete globalThis.window
  delete globalThis.Worker
})

test("64 KiB measures UTF-8 bytes, including proposal base, with exact boundary allowed", async () => {
  const atLimit =
    source + "//" + "é".repeat(Math.floor((65534 - source.length) / 2)) + " ".repeat(source.length % 2)
  assert.equal(Buffer.byteLength(atLimit), 65536)
  assert.equal(compileSource(atLimit).ok, true)
  assert.equal(compileSource(atLimit + "a").ok, false)
  await assert.rejects(runSimulationJob({ ...job, source: atLimit + "a" }), RangeError)
  await assert.rejects(
    runSimulationJob({ kind: "verify_proposal", source, baseSource: atLimit + "a" }),
    RangeError,
  )
})
test("strict mode never falls back after missing worker, error reply or startup crash", async () => {
  await assert.rejects(runSimulationJob(job, strict), /not available/)
  assert.match((await runSimulationJob(job)).executor, /fallback/)
  mockWorker()
  const a = runSimulationJob(job, strict)
  workers[0].respond(false)
  await assert.rejects(a, /failure/)
  const b = runSimulationJob(job, strict)
  workers[0].onerror({ message: "crashed" })
  await assert.rejects(b, /crashed/)
})
test("abort A, keep B, ignore stale reply and leave no pending jobs", async () => {
  mockWorker()
  const ctrl = new AbortController()
  const a = runSimulationJob(job, { signal: ctrl.signal })
  const b = runSimulationJob(job, strict)
  const stale = workers[0].onmessage
  ctrl.abort()
  await assert.rejects(a, { name: "AbortError" })
  assert.equal(workers[0].stopped, true)
  stale({ data: { id: workers[1].msg.id, ok: false, error: "stale" } })
  workers[1].respond()
  assert.equal((await b).result.counts["01"], 32)
  assert.equal(simWorkerStatus().pendingJobs, 0)
})
test("cancel queued B or time it out without interrupting A or falling back", async () => {
  mockWorker()
  const a = runSimulationJob(job)
  const ctrl = new AbortController()
  const b = runSimulationJob(job, { signal: ctrl.signal })
  ctrl.abort()
  await assert.rejects(b, { name: "AbortError" })
  await assert.rejects(runSimulationJob(job, { timeoutMs: 5 }), { name: "TimeoutError" })
  assert.equal(workers.length, 1)
  assert.ok(!workers[0].stopped)
  workers[0].respond()
  await a
})
test("explicit global cancellation rejects all requests, even with fallback enabled", async () => {
  mockWorker()
  const all = Promise.allSettled([runSimulationJob(job), runSimulationJob(job)])
  cancelSimulationJobs()
  assert.deepEqual(
    (await all).map((x) => x.reason?.name),
    ["AbortError", "AbortError"],
  )
})
test("driver rejects invalid pool endpoints, disables URL parameter overrides and enforces TLS", () => {
  assert.throws(() => pgConfig(undefined))
  assert.throws(() => pgConfig("postgres://user:test@evil.test/data"))
  assert.throws(() => pgConfig("postgres://user:test@ep-test.region.aws.neon.tech/data"))
  assert.throws(() => pgConfig("postgres://user:test@127.0.0.1/data"))
  const cfg = pgConfig(
    "postgres://user:test@ep-test-pooler.region.aws.neon.tech/data?sslmode=disable&host=other",
  )
  assert.equal(cfg.ssl.rejectUnauthorized, true)
  assert.equal(cfg.host, "ep-test-pooler.region.aws.neon.tech")
})

function verifyBoth(bundle, expected) {
  const report = verifyEvidenceReceiptBundle(bundle)
  assert.equal(report.ok, expected, JSON.stringify(report.errors))
  const py = spawnSync(
    "python3",
    [
      "-B",
      "-c",
      "import sys,json; from worker.osiris_receipt_verifier import verify_evidence_receipt_bundle as verify; print(json.dumps(verify(sys.stdin.read())))",
    ],
    { input: JSON.stringify(bundle), encoding: "utf8" },
  )
  assert.equal(py.status, 0, py.stderr)
  const second = JSON.parse(py.stdout)
  assert.equal(second.ok, expected, JSON.stringify(second.errors))
  assert.equal(second.detected_version, report.detected_version)
  assert.equal(second.computed_receipt_sha256, report.computed_receipt_sha256)
}
test("v2 digest and channel semantics survive, v3 names channels and rejects relabeling", () => {
  const noise = { depolarizing1Q: 0.01, depolarizing2Q: 0.02, readoutError: 0.03 }
  const sim = simulateSource(source, { shots: 128, seed: 33, noise })
  assert.ok(sim.ok)
  const opts = { source, createdAt: "2026-12-23T00:00:00.000Z" }
  const v2 = buildEvidenceReceiptV2(sim, opts)
  const v3 = buildEvidenceReceiptV3(sim, opts)
  assert.equal(v2.receipt.execution_parameters.noise.dephasing, 0.02)
  assert.deepEqual(v3.receipt.execution_parameters.noise, noise)
  assert.equal(v3.receipt.schema_version, "osiris.evidence-receipt.v3")
  assert.equal(v2.receipt.output_sha256, v3.receipt.output_sha256)
  assert.notEqual(v2.receipt.receipt_sha256, v3.receipt.receipt_sha256)
  verifyBoth(v2, true)
  verifyBoth(v3, true)
  verifyBoth({ ...v3, bundle_version: v2.bundle_version }, false)
  for (const bad of [
    v2.receipt.execution_parameters.noise,
    { ...noise, dephasing: 0.02 },
    null,
    { ...noise, depolarizing1Q: -1 },
  ]) {
    const altered = structuredClone(v3)
    altered.receipt.execution_parameters.noise = bad
    altered.receipt.receipt_sha256 = jcsSha256Hex(extractReceiptV2Preimage(altered.receipt))
    verifyBoth(altered, false)
  }
})

test("receipt windows reject missing, duplicate, mixed-tenant and broken genesis links", () => {
  const row = {
    org_id: "tenant",
    receipt_json: { test: true },
    receipt_sha256: jcsSha256Hex({ test: true }),
    ledger_sequence: 7,
    previous_entry_sha256: "a".repeat(64),
    entry_sha256: "b".repeat(64),
  }
  const next = {
    ...row,
    ledger_sequence: 8,
    previous_entry_sha256: row.entry_sha256,
    entry_sha256: "c".repeat(64),
  }
  assert.equal(verifyPersistedReceiptSequence([next, row]).ok, true)
  for (const bad of [
    { ledger_sequence: 9 },
    { ledger_sequence: 7 },
    { org_id: "other" },
    { previous_entry_sha256: "bad" },
  ]) {
    assert.equal(verifyPersistedReceiptSequence([row, { ...next, ...bad }]).ok, false)
  }
  assert.equal(verifyPersistedReceiptSequence([{ ...row, ledger_sequence: 0 }]).ok, false)
})

test("shared RFC 8785 byte and digest controls reject overflow and malformed JSON", () => {
  const vectors = JSON.parse(readFileSync(new URL("./fixtures/jcs-vectors.json", import.meta.url), "utf8"))
  assert.deepEqual([vectors.valid.length, vectors.invalid.length], [100, 12])
  for (const example of vectors.valid) {
    const value = parseJsonStrict(example.raw)
    assert.equal(Buffer.from(jcsCanonicalize(value)).toString("hex"), example.utf8, example.name)
    assert.equal(jcsSha256Hex(value), example.sha256, example.name)
  }
  for (const raw of [...vectors.invalid, '{"nested":[-1e999]}', "9".repeat(400)]) {
    assert.throws(() => parseJsonStrict(raw))
  }
})
