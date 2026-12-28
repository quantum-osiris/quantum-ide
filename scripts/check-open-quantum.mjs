/**
 * Open Quantum run ledger on a disposable loopback PostgreSQL 15+.
 * Runs the real request handler and the real SQL against a synthetic provider.
 * No external database, credential or provider call. Use a non-root account:
 *   node scripts/check-open-quantum.mjs
 */
import { strict as assert } from "node:assert"
import { execFileSync } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client, Pool } from "pg"
import { transact } from "../lib/neon/database.ts"
import { asRefusal, openQuantumRequest } from "../lib/horus/open-quantum.ts"
import { client, problem, provider, qpu, scope, simulator, source, sourceSha256 } from "../tests/fixtures/open-quantum.mjs"

if (process.env.VERCEL || process.env.NODE_ENV === "production") throw new Error("Local fixture only")
const root = mkdtempSync(join(tmpdir(), "qal-oq-")), data = join(root, "db")
const password = randomBytes(24).toString("hex"), host = "127.0.0.1"
const env = { PATH: process.env.PATH, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH }
const socket = createServer()
await new Promise(resolve => socket.listen(0, host, resolve))
const { port } = socket.address()
await new Promise(resolve => socket.close(resolve))
const config = { host, port, password, database: "postgres", ssl: false }
const db = new Client({ ...config, user: "fixture" })
const pool = new Pool({ ...config, user: "app", max: 6 })
const { owner, orgId, workspaceId } = scope
const other = randomUUID()
let started = false

const store = async (id, action, payload) => {
  try {
    return await transact(id.actor, async tx => (await tx.query("select qal.open_quantum_runs($1,$2::jsonb) as payload",
      [action, JSON.stringify({ ...payload, userId: id.owner, orgId: id.orgId, workspaceId: id.workspaceId })])).rows[0].payload, pool)
  } catch (error) {
    // neonRunStore does the same with the deployment's own pool.
    throw asRefusal(error)
  }
}

async function setup() {
  const pwfile = join(root, "pw")
  writeFileSync(pwfile, password, { mode: 0o600 })
  execFileSync("initdb", ["-U", "fixture", "-D", data, "-A", "scram-sha-256", "--pwfile", pwfile, "--no-sync", "--locale=C", "-E", "UTF8"], { env })
  execFileSync("pg_ctl", ["-D", data, "-l", join(root, "pg.log"), "-w", "-o", `-h ${host} -k '' -p ${port} -F`, "start"], { env, stdio: "ignore" })
  started = true
  await db.connect()
  await db.query('create schema neon_auth;create table neon_auth."user"(id uuid primary key,email text,"emailVerified" boolean,banned boolean)')
  for (const file of readdirSync("db/migrations").filter(f => /^\d+_.*\.sql$/.test(f)).sort()) {
    await db.query(readFileSync(join("db/migrations", file), "utf8"))
  }
  await db.query(`create role app login noinherit password '${password}'; grant qal_app to app`)
  await db.query("insert into qal.organizations(id,slug,name,created_by) values($1,'alpha','demo',$2)", [orgId, owner])
  await db.query("insert into qal.workspaces(id,org_id,name,created_by) values($1,$2,'lab',$3)", [workspaceId, orgId, owner])
  for (const [id, role] of [[owner, "admin"], [other, "member"]]) {
    await db.query('insert into neon_auth."user" values($1,$2,true,false)', [id, id + "@example.test"])
    await db.query("insert into qal.organization_members(org_id,user_id,role) values($1,$2,$3)", [orgId, id, role])
    await db.query("insert into qal.horus_memberships(user_id,org_id,workspace_id,role) values($1,$2,$3,$4)", [id, orgId, workspaceId, role])
  }
}
const clear = () => db.query("truncate qal_oq.runs; update qal.org_usage_ledger set shots_used=0; update qal.organizations set monthly_shot_quota=50000")
const shotsUsed = async () => Number((await db.query("select coalesce(sum(shots_used),0) n from qal.org_usage_ledger")).rows[0].n)
const row = async id => (await db.query("select * from qal_oq.runs where id=$1", [id])).rows[0]
const creations = oq => oq.calls.filter(c => c.method === "POST" && c.url === "https://scheduler.openquantum.com/v1/jobs").length

function service(options, settings) {
  const oq = provider(options)
  return { oq, run: client(openQuantumRequest, { send: oq.send, store, env: settings }) }
}
async function approved(t, backendId = simulator) {
  const jobId = randomUUID()
  const made = await t.run("prepare", { jobId, backendId, configuration: {}, shots: 1024, source, sourceSha256 })
  assert.equal(made.status, 200, JSON.stringify(made.data))
  const { data: { run } } = await t.run("quote", { jobId })
  assert.equal(run.status, "quoted")
  const choice = { jobId, quoteSha256: run.quoteSha256, planId: "plan-public", priorityId: "prio-standard", credits: 3 }
  const { data } = await t.run("approve", choice)
  return { ...choice, approvalToken: data.approvalToken }
}
const refused = async (t, submission, code) => {
  const { data } = await t.run("submit", submission)
  assert.equal(data.error, code, JSON.stringify(data))
}

async function wholeRun() {
  const t = service()
  const submission = await approved(t), { jobId } = submission
  assert.equal(await shotsUsed(), 0)
  assert.equal((await t.run("submit", submission)).data.run.status, "active")
  assert.equal(await shotsUsed(), 1024)
  await refused(t, submission, "INVALID_STATE")
  t.oq.jobStatus = "Completed"
  const [a, b] = await Promise.all([t.run("refresh", { jobId }), t.run("refresh", { jobId })])
  for (const { data } of [a, b]) assert.deepEqual(data.run.evidence, { evidenceClass: "SIMULATED", resultLabel: "SIMULATOR_MEASURED" })
  const saved = await row(jobId)
  assert.deepEqual([saved.status, saved.credit_state, Number(saved.credits_used), saved.hardware], ["completed", "settled", 3, false])
  assert.equal((await db.query("select command from qal.approval_tokens_used where jti=$1", [saved.approval_id])).rows[0].command, "horus.open-quantum")
  const { data } = await t.run("status")
  assert.equal(data.runs.length, 1)
  assert.doesNotMatch(JSON.stringify(saved), /OPENQASM|signature|synthetic/)
  const hardware = await approved(t, qpu)
  await t.run("submit", hardware)
  const done = await t.run("refresh", { jobId: hardware.jobId })
  assert.deepEqual(done.data.run.evidence, { evidenceClass: "HARDWARE_REPORTED", resultLabel: "HARDWARE_MEASURED" })
  console.log("PASS quote, approval, run and result for a simulator and a QPU type")
}

async function races() {
  const t = service()
  const submission = await approved(t)
  const replies = await Promise.all(Array.from({ length: 6 }, () => t.run("submit", submission)))
  assert.equal(replies.filter(r => r.status === 200).length, 1)
  assert.equal(creations(t.oq), 1)
  assert.equal(await shotsUsed(), 1024)
  await clear()
  // 3 + 3 credits exceed a monthly cap of 5. Exactly one of two approved runs may pass.
  const capped = service({}, { HORUS_OPENQUANTUM_MONTHLY_CREDITS: "5" })
  const two = [await approved(capped), await approved(capped)]
  const results = await Promise.all(two.map(item => capped.run("submit", item)))
  assert.deepEqual(results.map(r => r.data.error ?? "ok").sort(), ["BUDGET_EXCEEDED", "ok"])
  assert.equal(creations(capped.oq), 1)
  console.log("PASS one submission from six simultaneous requests, one winner for the last credits")
}

async function lostReplies() {
  let lose = true
  const t = service({ intercept: async (method, url, init, state) => {
    if (!lose || method !== "POST" || url !== "https://scheduler.openquantum.com/v1/jobs") return
    lose = false
    await state.send(url, init)
    throw Error("socket closed after the job was created")
  } })
  const first = await approved(t), second = await approved(t)
  await refused(t, first, "SUBMISSION_UNCERTAIN")
  await refused(t, second, "REVIEW_REQUIRED")
  assert.equal((await t.run("reconcile", { jobId: first.jobId })).data.run.providerJobId, "job-1")
  assert.equal((await t.run("submit", second)).data.run.status, "active")
  await clear()

  const none = service({ intercept: (method, url) => method === "POST" && url === "https://scheduler.openquantum.com/v1/jobs"
    ? new Response("gateway", { status: 502 }) : undefined })
  const absent = await approved(none)
  await refused(none, absent, "SUBMISSION_UNCERTAIN")
  assert.equal((await none.run("reconcile", { jobId: absent.jobId })).data.error, "TOO_EARLY")
  await db.query("update qal_oq.runs set approved_at=approved_at-interval '16 minutes'")
  assert.equal((await none.run("reconcile", { jobId: absent.jobId })).data.run.error, "NOT_FOUND_AT_PROVIDER")
  assert.equal(await shotsUsed(), 0)
  await refused(none, absent, "INVALID_STATE")
  assert.equal(creations(none.oq), 1)
  await clear()

  // A server that stops right after the marker leaves the run for review.
  const stopped = service()
  const crash = await approved(stopped)
  await stopped.run("submit", crash, { store: async (id, action, d) => {
    if (action === "mark") await store(id, action, d)
    return action === "mark" ? Promise.reject(Error("process ended")) : store(id, action, d)
  } })
  assert.equal((await row(crash.jobId)).status, "submitting")
  await db.query("update qal_oq.runs set approved_at=approved_at-interval '3 minutes'")
  assert.equal((await stopped.run("status")).data.runs[0].status, "review")
  assert.equal(creations(stopped.oq), 0)
  console.log("PASS lost reply, missing job and stopped server are held, found or released, never repeated")
}

async function limits() {
  const t = service({ intercept: (method, url) => method === "POST" && url === "https://scheduler.openquantum.com/v1/jobs"
    ? problem(402, "INSUFFICIENT_CREDITS") : undefined })
  const poor = await approved(t)
  await refused(t, poor, "INSUFFICIENT_CREDITS")
  const failed = await row(poor.jobId)
  assert.deepEqual([failed.status, failed.credit_state, await shotsUsed()], ["failed", "released", 0])
  await clear()

  const u = service()
  const late = await approved(u)
  await db.query("update qal_oq.runs set expires_at=now()-interval '1 second' where id=$1", [late.jobId])
  await refused(u, late, "PREVIEW_EXPIRED")
  const full = await approved(u)
  await db.query("update qal.organizations set monthly_shot_quota=1023")
  await refused(u, full, "QUOTA_EXCEEDED")
  assert.equal((await row(full.jobId)).status, "quoted")
  assert.equal(creations(u.oq), 0)
  const jobId = randomUUID(), draft = { jobId, backendId: simulator, configuration: {}, shots: 1024, source, sourceSha256 }
  await u.run("prepare", draft)
  assert.equal((await u.run("prepare", draft)).status, 200)
  assert.equal((await u.run("prepare", { ...draft, shots: 5 })).data.error, "IDEMPOTENCY_CONFLICT")
  await clear()
  const c = service()
  const cancel = await approved(c)
  await c.run("submit", cancel)
  assert.equal((await c.run("cancel", { jobId: cancel.jobId })).data.run.status, "cancelling")
  c.oq.jobStatus = "Canceled"
  assert.equal((await c.run("refresh", { jobId: cancel.jobId })).data.run.creditState, "released")
  console.log("PASS refusals, expiry, shot quota, repeated drafts and cancellation")
}

async function access() {
  const t = service()
  const { jobId } = await approved(t)
  const as = (user, memberships, action, payload) => transact({ userId: user, memberships }, tx =>
    tx.query("select qal.open_quantum_runs($1,$2::jsonb)", [action, JSON.stringify(payload)]), pool)
  const target = { userId: owner, orgId, workspaceId, jobId }
  await assert.rejects(as(other, { [orgId]: "member" }, "get", target), /FORBIDDEN/)
  await assert.rejects(as(other, { [orgId]: "admin" }, "get", { ...target, userId: other }), /FORBIDDEN/)
  await assert.rejects(as(owner, {}, "get", target), /FORBIDDEN/)
  await assert.rejects(as(owner, { [orgId]: "admin" }, "get", { ...target, workspaceId: randomUUID() }), /FORBIDDEN/)
  await assert.rejects(as(owner, { [orgId]: "admin" }, "pay", target), /INVALID_REQUEST/)
  for (const sql of ["select * from qal_oq.runs", "select qal_oq.dispatch('list','{}')", "update qal_oq.runs set status='quoted'"]) {
    await assert.rejects(transact({ userId: owner, memberships: { [orgId]: "admin" } }, tx => tx.query(sql), pool), { code: "42501" })
  }
  await assert.rejects(db.query("update qal_oq.runs set hardware=true where id=$1", [jobId]), { code: "428C9" })
  await assert.rejects(db.query("update qal_oq.runs set status='completed' where id=$1", [jobId]), { code: "23514" })
  await db.query("update qal.horus_memberships set role='operator' where user_id=$1", [owner])
  await assert.rejects(as(owner, { [orgId]: "admin" }, "get", target), /FORBIDDEN/)
  console.log("PASS other members, direct table access, forged states and a revoked role are refused")
}

try {
  await setup()
  for (const check of [wholeRun, races, lostReplies, limits, access]) { await check(); await clear() }
} finally {
  await pool.end()
  await db.end()
  if (started) execFileSync("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"], { env, stdio: "ignore" })
  rmSync(root, { recursive: true, force: true })
}
