import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import {
  cancelJob, consumeQuota, enqueueJob, listJobs, recentRuns, recordRun, spendApprovalToken, usageThisMonth,
  vaultDelete, vaultList, vaultPatch, vaultProviders, vaultSecret, vaultUpsert,
} from "../lib/neon/runs.ts"

const me = crypto.randomUUID()
const orgA = crypto.randomUUID()
const orgB = crypto.randomUUID()
const as = role => ({ userId: me, memberships: { [orgA]: role } })

function fakeDb(answer = () => []) {
  const calls = []
  const exec = async (actor, operation) => operation({
    query: async (sql, params = []) => {
      const flat = sql.replace(/\s+/g, " ").trim()
      calls.push({ actor, sql: flat, params })
      const rows = answer(flat, params)
      return { rows, rowCount: rows.length }
    },
  })
  return { calls, exec }
}

test("vault reads never select ciphertext for listings and refuse other organizations", async () => {
  const db = fakeDb(() => [])
  await vaultList(as("viewer"), orgA, db.exec)
  assert.doesNotMatch(db.calls[0].sql, /encrypted_/)
  await assert.rejects(vaultList(as("owner"), orgB, db.exec), /FORBIDDEN/)
  await assert.rejects(vaultSecret(as("owner"), orgB, "github", db.exec), /FORBIDDEN/)
  assert.equal(db.calls.length, 1)
  const providers = fakeDb(() => [{ provider: "openai" }])
  assert.deepEqual([...await vaultProviders(as("member"), orgA, ["openai", "google"], providers.exec)], ["openai"])
})

test("only owners and admins change the vault, and each change is audited as the caller", async () => {
  const sealed = { provider: "github", auth_kind: "api_key", label: "k", encrypted_access_token: "v1:" + "ab".repeat(20),
    key_fingerprint: "fp" }
  for (const role of ["member", "operator", "viewer"]) {
    const db = fakeDb()
    await assert.rejects(vaultUpsert(as(role), orgA, sealed, db.exec), /FORBIDDEN/)
    await assert.rejects(vaultDelete(as(role), orgA, "github", db.exec), /FORBIDDEN/)
    await assert.rejects(vaultPatch(as(role), orgA, "github", { label: "x" }, db.exec), /FORBIDDEN/)
    assert.equal(db.calls.length, 0)
  }
  const db = fakeDb(sql => sql.startsWith("insert into qal.tenant_provider_secrets") ? [{ provider: "github" }] : [])
  await vaultUpsert(as("admin"), orgA, sealed, db.exec)
  assert.match(db.calls[0].sql, /connected_by, updated_at, revoked_at\) values .* qal\.actor\(\), now\(\), null\)/)
  assert.match(db.calls[1].sql, /insert into qal\.org_audit_logs .*'provider\.connected'/)
  assert.ok(!db.calls.flatMap(c => c.params).includes(me), "actor comes from the database session, not parameters")
})

test("a plaintext-looking value is refused before it reaches the database", async () => {
  const db = fakeDb()
  for (const token of ["short", "has a space in it but is long enough", ""]) {
    await assert.rejects(vaultUpsert(as("owner"), orgA, { provider: "github", auth_kind: "api_key", label: "k",
      encrypted_access_token: token, key_fingerprint: "fp" }, db.exec), /CREDENTIAL_NOT_SEALED/)
  }
  assert.equal(db.calls.length, 0)
})

test("quota deltas are validated and charged through the database function", async () => {
  const db = fakeDb(() => [{ allowed: true, shots_used: "10", monthly_shot_quota: 50000, tokens_used: "0",
    monthly_token_quota: 500000, cpu_ms_used: "0" }])
  for (const bad of [-1, 1.5, 3_000_000_000]) {
    await assert.rejects(consumeQuota(as("member"), orgA, { shots: bad }, db.exec), /INVALID_QUOTA_DELTA/)
  }
  const result = await consumeQuota(as("viewer"), orgA, { shots: 10 }, db.exec)
  assert.equal(result.shots_used, 10)
  assert.deepEqual(db.calls[0].params, [orgA, 10, 0, 0])
  assert.match(db.calls[0].sql, /qal\.consume_org_quota/)
  await assert.rejects(usageThisMonth(as("member"), orgB, db.exec), /FORBIDDEN/)
})

test("an approval token is spent once and only under the caller's id", async () => {
  let spent = false
  const db = fakeDb(() => spent ? [] : (spent = true, [{ jti: "x" }]))
  const token = { jti: crypto.randomUUID(), command: "submit", argsHash: "a".repeat(64), expiresAt: new Date().toISOString() }
  assert.equal(await spendApprovalToken(as("member"), orgA, token, db.exec), true)
  assert.equal(await spendApprovalToken(as("member"), orgA, token, db.exec), false)
  assert.match(db.calls[0].sql, /values \(\$1, \$2, qal\.actor\(\)/)
  await assert.rejects(spendApprovalToken(as("member"), orgA, { ...token, argsHash: "nope" }, db.exec), /INVALID_APPROVAL/)
})

test("runs and jobs are written as the caller; viewers cannot write; reads are bounded", async () => {
  const db = fakeDb(sql => sql.startsWith("insert") ? [{ id: crypto.randomUUID(), status: "queued" }] : [])
  const ws = crypto.randomUUID()
  await assert.rejects(recordRun(as("viewer"), orgA, { workspace_id: ws, command: "sim", args: [], governance_tier: 1 }, db.exec), /FORBIDDEN/)
  await assert.rejects(enqueueJob(as("viewer"), orgA, { workspace_id: ws, command: "sim", args: [], governance_tier: 1 }, db.exec), /FORBIDDEN/)
  await recordRun(as("member"), orgA, { workspace_id: ws, command: "sim", args: [], governance_tier: 1, stdout_excerpt: "x".repeat(70000) }, db.exec)
  assert.match(db.calls[0].sql, /values \(\$1, \$2, \$3, qal\.actor\(\)/)
  assert.equal(db.calls[0].params[8].length, 65536)
  await enqueueJob(as("member"), orgA, { workspace_id: ws, command: "sim", args: [], governance_tier: 1 }, db.exec)
  assert.match(db.calls[1].sql, /qal\.actor\(\)\) returning id, status, created_at/)
  await recentRuns(as("viewer"), orgA, 10_000, db.exec)
  await listJobs(as("viewer"), orgA, 0, db.exec)
  assert.equal(db.calls[2].params[1], 200)
  assert.equal(db.calls[3].params[1], 50)
})

test("only a queued job can be cancelled, inside the caller's organization", async () => {
  const db = fakeDb(() => [])
  assert.equal(await cancelJob(as("member"), orgA, crypto.randomUUID(), db.exec), false)
  assert.match(db.calls[0].sql, /where id = \$1 and org_id = \$2 and status = 'queued'/)
  await assert.rejects(cancelJob(as("member"), orgA, "nope", db.exec), /INVALID_ID/)
  await assert.rejects(cancelJob(as("viewer"), orgA, crypto.randomUUID(), db.exec), /FORBIDDEN/)
})

test("migration 006 keeps the worker and the app apart", () => {
  const sql = readFileSync(new URL("../db/migrations/006_vault_runs_queue.sql", import.meta.url), "utf8")
  assert.match(sql, /create role qal_worker nologin nosuperuser nobypassrls/)
  assert.match(sql, /from public, qal_app, qal_import;\ngrant execute on function qal\.claim_next_cli_job/)
  assert.match(sql, /grant update \(status, completed_at\) on qal\.cli_job_queue to qal_app/)
  assert.match(sql, /with check \(qal\.allowed\(org_id, true\) and status = 'cancelled'\)/)
  assert.match(sql, /grant select on qal\.org_usage_ledger to qal_app;/)
  assert.ok(!/grant[^;]*(insert|update|delete)[^;]*on qal\.org_usage_ledger to qal_app/.test(sql))
  assert.match(sql, /immutable before update or delete or truncate on qal\.cli_runs/)
  assert.match(sql, /where id = p_job_id and status = 'running' and worker_id = p_worker_id/)
})
