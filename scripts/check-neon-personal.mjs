/**
 * Disposable loopback regression. No external database, credentials or providers.
 * Requires Node 24, PostgreSQL 15+ initdb/pg_ctl on PATH, and a Python with dnalang[sim].
 * OSIRIS_TEST_PYTHON=/path/to/python node scripts/check-neon-personal.mjs
 */
import { strict as assert } from "node:assert"
import { execFileSync, spawn } from "node:child_process"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "pg"
import { checkNeonFunctionOAuth } from "./check-neon-function-oauth.mjs"
import { checkNeonFunctionCli } from "./check-neon-function-cli.mjs"
import { neonAuditRows } from "../lib/neon/audit-export.ts"
import { captureStore } from "../lib/neon/capture-store.ts"

if (process.env.VERCEL || process.env.NODE_ENV === "production") throw new Error("Local fixture only")
const python = process.env.OSIRIS_TEST_PYTHON ?? "python3"
const localEnv = { PATH: process.env.PATH, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH, PYTHONDONTWRITEBYTECODE: "1" }
execFileSync(python, ["-c", "import dnalang, qiskit, qiskit_aer"], { env: localEnv })
const root = mkdtempSync(join(tmpdir(), "qal-neon-"))
const password = randomBytes(24).toString("hex")
const token = randomBytes(24).toString("hex")
const host = "127.0.0.1"
const socket = createServer()
await new Promise(resolve => socket.listen(0, host, resolve))
const { port } = socket.address()
await new Promise(resolve => socket.close(resolve))
const data = join(root, "db")
const db = new Client({ host, port, user: "fixture", password, database: "postgres", ssl: false })
const query = (sql, params) => db.query(sql, params)
const [owner, other, org, workspace, unrelated] = Array.from({ length: 5 }, () => randomUUID())
const digest = s => createHash("sha256").update(s).digest("hex")
const role = async (user = owner) => {
  await query("set role qal_app")
  await query("select set_config('qal.actor',$1,false),set_config('qal.memberships',$2,false)",
    [user, JSON.stringify({ [org]: "member" })])
}
const deny = sql => assert.rejects(query(sql), { code: "42501" })
let started = false
let sandbox

async function setup() {
  const pwfile = join(root, "pgpass")
  writeFileSync(pwfile, password, { mode: 0o600 })
  execFileSync("initdb", ["-U", "fixture", "-D", data, "-A", "scram-sha-256", "--pwfile", pwfile,
    "--no-sync", "--locale=C", "-E", "UTF8"], { env: localEnv })
  execFileSync("pg_ctl", ["-D", data, "-l", join(root, "pg.log"), "-w",
    "-o", `-h 127.0.0.1 -k '' -p ${port} -F`, "start"], { env: localEnv })
  started = true
  await db.connect()
  await query('create schema neon_auth;create table neon_auth."user"(id uuid primary key,email text,"emailVerified" boolean,banned boolean)')
  for (const file of readdirSync("db/migrations").filter(f => /^\d+_.*\.sql$/.test(f)).sort()) {
    await query(readFileSync(join("db/migrations", file), "utf8"))
  }
  await query(`create role runner login password '${password}'; grant qal_worker to runner`)
  await query("insert into qal.organizations (id,slug,name,created_by) values($1,'alpha','demo',$2)", [org, owner])
  await query("insert into qal.workspaces(id,org_id,name,created_by) values($1,$2,'lab',$3),($4,$2,'other',$3)",
    [workspace, org, owner, unrelated])
  for (const id of [owner, other]) {
    await query('insert into neon_auth."user" values($1,$2,true,false)', [id, id + "@example.test"])
    await query("insert into qal.organization_members(org_id,user_id,role) values($1,$2,'member')", [org, id])
    await query("insert into qal.horus_memberships(user_id,org_id,workspace_id,role) values($1,$2,$3,'member')", [id, org, workspace])
  }
}

async function verifyTenantServices() {
  // All mutations in this fixture roll back. The callback has no impersonated user.
  await query("reset role")
  await query("begin")
  await query("update qal.organization_members set role='owner' where user_id=$1", [owner])
  await query("update qal.horus_memberships set role='admin' where user_id=$1", [owner])
  await query("set local role qal_app")
  await query("select set_config('qal.actor','',true),set_config('qal.memberships','{}',true)")
  const billing = async (event, time) => (await query("select qal.apply_billing_event($1,$2,$3,$4) as ok", [
    org, event, time, {plan_tier:"pro", billing_status:"active", monthly_shot_quota:1000,
      monthly_token_quota:1000, stripe_customer_id:"cus_fixture"},
  ])).rows[0].ok
  assert.equal(await billing("evt_Test1", 20), true)
  assert.equal(await billing("evt_Test1", 20), false)
  assert.equal(await billing("evt_Test0", 10), false)
  assert.equal((await query("select * from qal.bound_github_project('unlinked/demo')")).rowCount, 0)
  await query("select set_config('qal.actor',$1,true),set_config('qal.memberships',$2,true)", [owner,JSON.stringify({[org]:"owner"})])
  assert.equal((await query("select qal.service_member($1) ok",[org])).rows[0].ok,true)
  await query(`insert into qal.tenant_plugins(org_id,slug,name,version,kind,manifest_url,sha256_digest,created_by)
    values ($1,'local-only','Local','1.2.0','qec_decoder','https://example.invalid',repeat('0',64),qal.actor())`,[org])
  const { rows: [hook] } = await query(`insert into qal.tenant_webhooks(org_id,label,target_url,encrypted_signing_secret,created_by)
    values ($1,'demo','https://example.invalid','fixture',qal.actor()) returning id`,[org])
  await query(`insert into qal.webhook_deliveries(org_id,webhook_id,event_type,payload_sha256,signature_header)
    values($1,$2,'webhook.test',repeat('1',64),'fixture')`, [org,hook.id])
  const { rows:[disposition] } = await query(`insert into qal.osiris_dispositions(org_id,council_task_id,objective_sha256,
    decision,receipt_hash,created_by) values($1,'local',repeat('a',64),'HELD_BY_REVIEW',repeat('0',64),qal.actor()) returning id`,[org])
  const { rows:[run] } = await query(`insert into qal.council_runs(org_id,workspace_id,objective,status,created_by,final_disposition_id)
    values ($1,$2,'Fixture only','completed',qal.actor(),$3) returning id`,[org,workspace,disposition.id])
  await query(`insert into qal.council_turns(org_id,council_run_id,turn_index,agent_role)
    values($1,$2,0,'AURA')`, [org,run.id])
  const audit = await neonAuditRows({userId:owner,memberships:{[org]:"owner"}},org,{from:null,to:null},(_,fn)=>fn(db))
  assert.equal(audit.dispRes.data[0].id, disposition.id)
  assert.deepEqual(audit.zenRes.data, [])
  assert.deepEqual(audit.verRes.data, [])
  await query("select set_config('qal.actor',$1,true)",[other])
  assert.equal((await query("select * from qal.tenant_webhooks")).rowCount,0)
  assert.equal((await query("select * from qal.tenant_plugins")).rowCount,0)
  await query("select set_config('qal.memberships',$1,true)",[JSON.stringify({[org]:"member"})])
  assert.equal((await query("select * from qal.tenant_webhooks")).rowCount,0)
  assert.equal((await query("select * from qal.tenant_plugins")).rowCount,1)
  assert.equal((await query("delete from qal.tenant_plugins")).rowCount,0)
  assert.equal((await query("select * from qal.council_runs")).rowCount,1)
  await query("reset role")
  await query("update qal.organizations set sso_enforced=true")
  await query("set local role qal_app")
  assert.equal((await query("select * from qal.council_runs")).rowCount,0)
  await query("rollback")
  console.log("PASS billing replay, unbound repository, member/owner separation, hooks, council, audit and SSO")
}

async function verifyPrivateStorage() {
  await role()
  const id = randomUUID()
  const snapshot = { schema: "horus.studio/1", id, title: "Demo", origin: "Demo", source: "a", files: {}, messages: [] }
  const store = captureStore(owner, fn => fn(db))
  assert.equal((await store.save(snapshot, 0)).data.revision, 1)
  assert.equal((await store.save(snapshot, 0)).data, null)
  assert.equal((await store.save(snapshot, 1)).data.revision, 2)
  assert.equal((await store.get(id)).data.revision, 2)
  assert.equal((await store.list(0, 1)).data.length, 1)
  await role(other)
  assert.equal((await store.get(id)).data, null)
  assert.equal((await store.remove(id, 2)).data, null)
  await role()
  assert.equal((await store.remove(id, 1)).data, null)
  assert.equal((await store.remove(id, 2)).data.id, id)
  console.log("PASS capture revision checks, isolation and deletion")

  const personal = async (action, fields) => (await query("select qal.bluequbit_personal($1,$2) as data",
    [action, JSON.stringify({ userId: owner, orgId: org, workspaceId: workspace, ...fields })])).rows[0].data
  await deny("select * from qal_bq.jobs")
  await deny("select qal.bluequbit_worker('claim','{}')")
  await deny("select qal.bluequbit_worker('health','{}')")
  await assert.rejects(personal("status", { userId: other }), /FORBIDDEN/)
  await assert.rejects(personal("status", { workspaceId: unrelated }), /FORBIDDEN/)
  await assert.rejects(personal("claim"), /FORBIDDEN/)
  const encrypted = "v1:" + "a".repeat(24) + ":" + "b".repeat(32) + ":" + "ca".repeat(32)
  const status = await personal("save", { fingerprint: "abcdef123456", expectedVersion: null,
    label: "Local", version: randomUUID(), encrypted })
  assert.equal(status.credential.label, "Local")
  assert(!JSON.stringify(status).includes(encrypted))
  await role(other)
  assert.equal((await personal("status", { userId: other })).credential, null)
  await query("set role qal_bq_worker")
  await deny("select qal.bluequbit_personal('status','{}')")
  await deny("select * from qal_bq.credentials")
  await assert.rejects(query("select qal.bluequbit_worker('status','{}')"), /FORBIDDEN/)
  const heartbeat = async () => (await query("select qal.bluequbit_worker('health','{}') as data")).rows[0].data.online
  assert.equal(await heartbeat(), false)
  assert.equal((await query("select qal.bluequbit_worker('claim','{}') as data")).rows[0].data.task, null)
  assert.equal(await heartbeat(), true)
  console.log("PASS BlueQubit private worker roles and ciphertext suppression")
}

async function enqueue(job, command, args) {
  await query(`insert into qal.cli_job_queue(id,org_id,workspace_id,command,requested_by,governance_tier,args)
    values ($1,$2,$3,$4,$5,1,$6)`, [job, org, workspace, command, owner, JSON.stringify(args)])
}

async function verifyLeases() {
  await role()
  const job = randomUUID()
  const content = "\n".repeat(65536)
  const input = { path: "a.dna", content, sha256: digest(content) }
  await assert.rejects(enqueue(randomUUID(), "inspect", [content]), { code: "23514" })
  await enqueue(job, "inspect", { argv: ["inspect", "a.dna"], input })
  await deny("select * from qal.lease_simulation('one',1,null)")
  await query("set role qal_worker")
  await deny("select qal.bluequbit_worker('claim','{}')")
  const lease = name => query("select * from qal.lease_simulation($1,1,null)", [name])
  const update = (name, change) => query("select * from qal.simulation_progress($1,$2,$3)", [job, name, JSON.stringify(change)])
  assert.equal((await lease("one")).rows[0].id, job)
  assert.equal((await lease("two")).rowCount, 0)
  assert.equal((await update("one", { started_at: "now" })).rows[0].status, "running")
  await assert.rejects(update("two", { status: "queued" }), { code: "55000" })
  await query("reset role")
  await query("update qal.cli_job_queue set started_at=now()-interval '2 hours'")
  await query("set role qal_worker")
  assert.equal((await query("select * from qal.lease_simulation('two',1,60)")).rows[0].attempt_count, 1)
  await assert.rejects(update("one", { status: "dead_letter" }), { code: "55000" })
  assert.equal((await update("two", { status: "dead_letter" })).rows[0].status, "dead_letter")
  console.log("PASS queue payload limit, lease arbitration and stale owner refusal")
}

async function verifySimulation() {
  await role()
  const id = randomUUID()
  const content = `organism BellPair {
    gene entangle() on a, b {
      helix a;
      bond a, b;
      cleave a -> ca;
      cleave b -> cb;
    }
    genome { entangle() @ [0, 1]; }
  }`
  const input = { path: "bell.dna", content, sha256: digest(content) }
  const argv = ["sim", input.path, "--shots", "64", "--noise", "ideal", "--seed", "17"]
  await enqueue(id, "sim", { argv, input })
  const env = { ...localEnv, OSIRIS_CLI_WORKER_TOKEN: token }
  const sandboxRoot = join(root, "simulator")
  mkdirSync(sandboxRoot, { mode: 0o700 })
  sandbox = spawn(python, ["worker/osiris_cli_worker.py"], { env: {
    ...env, OSIRIS_WORKSPACE_ROOT: sandboxRoot, OSIRIS_WORKER_PORT: "0", OSIRIS_WORKER_BIND: host,
  } })
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Sandbox did not start")), 30000)
    let log = ""
    sandbox.stderr.on("data", line => {
      log += line.toString()
      const found = log.match(/listening on \('127\.0\.0\.1', (\d+)\)/)
      if (found) {
        clearTimeout(timeout)
        resolve("http://127.0.0.1:" + found[1])
      }
    })
  })
  // Keep the event loop available while PostgreSQL and the isolated worker execute.
  const consume = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["scripts/osiris-queue-worker.mjs", "--once"], {
      stdio: ["ignore", "inherit", "inherit"], timeout: 150000, env: {
        ...env, NODE_ENV: "test", QAL_LOCAL_PG_TEST: "1", QAL_IDENTITY_BACKEND: "neon", OSIRIS_CLI_WORKER_URL: url,
        NEON_WORKER_DATABASE_URL: `postgres://runner:${password}@127.0.0.1:${port}/postgres`,
      },
    })
    child.once("error", reject)
    child.once("exit", code => code === 0 ? resolve() : reject(new Error("Queue process failed")))
  })
  await consume()
  await consume()
  const { rows } = await query("select * from qal.cli_runs where id=$1", [id])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].engine_id, "OSIRIS_NODE_BETA")
  assert.equal(rows[0].args.input_sha256, input.sha256)
  assert.match(rows[0].args.result_sha256, /^[a-f0-9]{64}$/)
  assert(!rows[0].args.input)
  assert.equal(rows[0].evidence_class, "SIMULATED")
  assert.equal(rows[0].hardware, false)
  assert.equal(rows[0].exit_code, 0)
  console.log("PASS [SIM] native CLI queue → local Python simulator → one content-free run receipt")
}

try {
  await setup()
  await verifyTenantServices()
  await verifyPrivateStorage()
  await verifyLeases()
  await verifySimulation()
  await checkNeonFunctionCli({ db, port, password, role, enqueue, org })
  await checkNeonFunctionOAuth({ db, port, org, owner })
} finally {
  sandbox?.kill()
  await db.end()
  if (started) execFileSync("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"], { env: localEnv })
  rmSync(root, { recursive: true, force: true })
}
