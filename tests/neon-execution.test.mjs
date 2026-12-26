import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  readBenchmarkRuns, readExecutionSummary, saveBenchmarkRun, saveExecutionReceipt,
} from "../lib/neon/execution.ts"
import { BenchmarkRequestSchema, runMultiBackendBenchmark } from "../lib/osiris/benchmarks.ts"
import { jcsSha256Hex } from "../lib/osiris/jcs.ts"

const orgId = crypto.randomUUID(), workspaceId = crypto.randomUUID(), projectId = crypto.randomUUID()
const input = BenchmarkRequestSchema.parse({
  orgId, workspaceId, projectId,
  source: 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[1] q;\nx q[0];\n',
  shots: 64, backends: ["statevector", "statevector", "ibm_fez"],
})
const run = runMultiBackendBenchmark(input)
const receiptJson = { backend: "statevector", hardware: false }
const receipt = {
  orgId, workspaceId, receiptId: "test-1", nodeId: "node-1", capsuleSha256: "a".repeat(64),
  receiptSha256: jcsSha256Hex(receiptJson), sourceSha256: run.sourceSha256, qasmSha256: run.qasmSha256,
  outputSha256: "b".repeat(64), evidenceClass: "SIMULATED", signatureStatus: "UNSIGNED",
  ledgerSequence: 0, entrySha256: "c".repeat(64), previousEntrySha256: "0".repeat(64), receiptJson,
}

function database({ policies = [{ sso_enforced: false }], targets = [{ id: workspaceId }] } = {}) {
  const calls = []
  let payload
  return { calls, async query(sql, values) {
    calls.push({ sql, values })
    if (sql.includes("qal.organizations")) {
      assert.match(sql, /m\.user_id=qal\.actor\(\)/)
      assert.match(sql, /m\.role=qal\.role_in\(o\.id\) and qal\.allowed\(o\.id,\$2\)/)
      return { rows: policies }
    }
    if (sql.includes("qal.workspaces")) {
      assert.match(sql, /qal\.horus_memberships/)
      assert.match(sql, /p\.org_id=w\.org_id and p\.workspace_id=w\.id/)
      return { rows: targets }
    }
    if (sql.includes("insert into qal.benchmark_runs")) return { rows: [{ id: "benchmark" }] }
    if (sql.includes("insert into qal.execution_receipts")) payload = values[4]
    if (sql.startsWith("select payload_jcs") && payload) {
      return { rows: [{ payload_jcs: payload, created_at: new Date(0) }] }
    }
    return { rows: [] }
  } }
}

test("Neon history and ingestion fail closed on no membership or absent SSO proof", async () => {
  for (const policies of [[], [{ sso_enforced: true }], [{}]]) {
    const tx = database({ policies })
    const denial = policies.length ? /SSO_REQUIRED/ : /FORBIDDEN/
    await assert.rejects(readBenchmarkRuns(tx, orgId), denial)
    await assert.rejects(readExecutionSummary(tx, orgId), denial)
    await assert.rejects(saveBenchmarkRun(tx, input, run), denial)
    await assert.rejects(saveExecutionReceipt(tx, receipt), denial)
    assert.deepEqual(tx.calls.map(c => c.values), [[orgId,false],[orgId,false],[orgId,true],[orgId,true]])
  }
})

test("native ingest checks the exact writable workspace and project before accessing any ledger", async () => {
  const tx = database({ targets: [] })
  await assert.rejects(saveBenchmarkRun(tx, input, run), /TARGET_NOT_FOUND/)
  await assert.rejects(saveExecutionReceipt(tx, receipt), /TARGET_NOT_FOUND/)
  assert.deepEqual(tx.calls[1].values, [orgId, workspaceId, projectId])
  assert.deepEqual(tx.calls[3].values, [orgId, workspaceId, null])
  assert.equal(tx.calls.length, 4)
})

test("native benchmark stores only server output with a derived evidence class and verified actor", async () => {
  const tx = database()
  assert.equal(await saveBenchmarkRun(tx, input, run), "benchmark")
  const { sql, values } = tx.calls.at(-1)
  assert.match(sql, /qal\.actor\(\)/)
  assert.deepEqual(values.slice(0,3), [orgId,workspaceId,projectId])
  assert.deepEqual(JSON.parse(values[6]), ["statevector","ibm_fez"])
  assert.ok(JSON.parse(values[7]).every(r => r.hardware === false))
  assert.equal(values[8], "MIXED_ESTIMATE")
  assert.ok(!values.includes(input.source))
  const bad = { ...run, results: run.results.map(r => ({ ...r, hardware: true })) }
  await assert.rejects(saveBenchmarkRun(tx, input, bad), /INVALID_BENCHMARK/)
  assert.equal(tx.calls.filter(c => c.sql.includes("insert into")).length, 1)
  await readBenchmarkRuns(tx, orgId)
  assert.match(tx.calls.at(-1).sql, /where org_id=\$1 order by created_at desc,id limit 30/)
})

test("native summaries preserve empty state, canonical replay, provenance and minimum node projection", async () => {
  const tx = database()
  assert.equal((await readExecutionSummary(tx, orgId)).emptyStateReason, "NO_RECORDED_EXECUTIONS")
  assert.ok(tx.calls.slice(1).every(c => c.sql.includes("where org_id=$1") && c.values[0] === orgId))
  assert.doesNotMatch(tx.calls.at(-1).sql, /public_key|key_id|capabilities|\*/)
  assert.equal(await saveExecutionReceipt(tx, receipt), "INSERTED")
  assert.equal(await saveExecutionReceipt(tx, receipt), "IDEMPOTENT_REPLAY")
  await assert.rejects(saveExecutionReceipt(tx, { ...receipt, nodeId: "node-2" }), /CONFLICT_TAMPER/)
  await assert.rejects(saveExecutionReceipt(tx, { ...receipt, signatureStatus: "SIGNED", signerKeyId: "fake" }), /TRUSTED_RECORDER_REQUIRED/)
  await assert.rejects(saveExecutionReceipt(tx, { ...receipt, evidenceClass: "HARDWARE_VERIFIED" }), /PROVENANCE_SPOOF_BLOCKED/)
  const summary = await readExecutionSummary(tx, orgId)
  assert.equal(summary.chainIntegrity.verifiedCount, 1)
  assert.equal(summary.countsByEvidenceClass.SIMULATED, 1)
  assert.equal(tx.calls.filter(c => c.sql.includes("insert into")).length, 1)
})

test("007 enforces RLS, scoped import, immutable benchmarks and read-only node summaries", () => {
  const sql = readFileSync("db/migrations/007_benchmarks_nodes.sql", "utf8")
  assert.match(sql, /force row level security/)
  assert.match(sql, /org_id = nullif\(current_setting\(''qal.import_org''/)
  assert.match(sql, /sso_enforced is false/)
  assert.match(sql, /created_by=qal\.actor\(\)/)
  assert.match(sql, /create trigger immutable before update or delete or truncate/)
  assert.match(sql, /grant select \(org_id, node_id, substrate_role, display_name, status, last_heartbeat_at\)\s+on qal.substrate_nodes to qal_app/)
})
