// Optional disposable PostgreSQL test. PGlite 0.6.4, no database URLs or network.
// PGLITE_MODULE=/absolute/path/to/node_modules/@electric-sql/pglite node tests/horus-qpu-ledger.mjs
import assert from "node:assert/strict"
import { randomUUID, createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { test } from "node:test"

const { PGlite } = createRequire(import.meta.url)(process.env.PGLITE_MODULE || "@electric-sql/pglite")
const sql = name => readFileSync(new URL("../supabase/review/" + name + ".sql", import.meta.url), "utf8")
const digest = () => createHash("sha256").update(randomUUID()).digest("hex")
const instant = seconds => new Date(Date.now() + 1000 * seconds).toISOString()
const cases = [
  "op_t0", "op_free_t1", "op_free_t2", "op_free_t4", "op_free_t6", "op_free_echo",
  "op_tilt_t1", "op_tilt_t2", "op_tilt_t4", "op_tilt_t6", "op_tilt_echo",
  "tor_line_even_x", "tor_line_even_y", "tor_line_odd_x", "tor_line_odd_y",
  "tor_bent_even_x", "tor_bent_even_y", "tor_bent_odd_x", "tor_bent_odd_y",
  "tor_pi_even", "tor_pi_odd", "tor_fault_y",
]
const scope = {
  orgId: randomUUID(), userId: randomUUID(), workspaceId: randomUUID(), credentialVersion: randomUUID(),
  backendId: "fixture-processor", trials: 5, shots: 4096,
}
const panel = () => ({
  ...scope, panel:'both', approvalId: randomUUID(), planSha256: digest(), quoteSha256: digest(),
  approvalExpiresAt: instant(200), quoteExpiresAt: instant(240), maxCents: 22440,
  jobs: cases.flatMap(caseId => Array.from({ length: 5 }, (_, i) =>
    ({ jobId: randomUUID(), caseId, trial: i+1, quotedCents: 204 }))),
})

test("paid campaign reservation, rotation, durable marks and cost reconciliation", async t => {
  const pg = new PGlite()
  t.after(() => pg.close())
  const query = async (text, params = []) => (await pg.query(text, params)).rows[0]
  const rpc = async (op, data) =>
    (await query("select public.qal_horus_qpu($1,$2::jsonb) as out", [op, JSON.stringify(data)])).out
  const fail = (op, data, re) => assert.rejects(rpc(op, data), re)
  await pg.exec("create role anon; create role authenticated; create role service_role bypassrls;")
  await pg.exec(
    "create table public.organizations(id uuid primary key, monthly_shot_quota bigint);" +
    "create table public.workspaces(id uuid primary key, org_id uuid);" +
    "create table public.organization_members(org_id uuid,user_id uuid,role text,primary key(org_id,user_id));" +
    "create table public.projects(id uuid,org_id uuid,workspace_id uuid,created_by uuid,archived boolean);" +
    "create table public.approval_tokens_used(jti uuid primary key,org_id uuid,user_id uuid,command text,args_hash text,expires_at timestamptz);" +
    "create table public.org_usage_ledger(org_id uuid,period_month date,shots_used bigint default 0,requests_count int default 0,updated_at timestamptz,primary key(org_id,period_month));" +
    "grant select,insert,update on all tables in schema public to service_role;"
  )
  await pg.exec(sql("bluequbit_personal"))
  await pg.exec(sql("horus_qpu"))
  await query("insert into public.organizations values($1,1000000)", [scope.orgId])
  await query("insert into public.workspaces values($1,$2)", [scope.workspaceId, scope.orgId])
  await query("insert into public.organization_members values($1,$2,'owner')", [scope.orgId,scope.userId])
  await query("insert into qal_bq.credentials(org_id,workspace_id,user_id,version,label,fingerprint,encrypted,verified_at) values($1,$2,$3,$4,'fixture','1234567890ab','opaque',now())",
    [scope.orgId,scope.workspaceId,scope.userId,scope.credentialVersion])
  for (const role of ["anon","authenticated"]) {
    assert.equal((await query("select has_function_privilege($1,'public.qal_horus_qpu(text,jsonb)','execute') as permitted", [role])).permitted, false)
    assert.equal((await query("select has_schema_privilege($1,'qal_horus','usage') as permitted", [role])).permitted, false)
  }
  await pg.exec("set role service_role")
  await fail("reserve", panel(), /NO_PAID_BUDGET_OR_TARGET/)
  await pg.exec("reset role")
  await query("insert into qal_horus.budgets values($1,$2,date_trunc('month',now() at time zone 'UTC')::date,$3,50000,1000000,22440,450560)",
    [scope.orgId, scope.workspaceId, scope.backendId])
  await pg.exec("set role service_role")
  await fail("reserve", {...panel(),backendId:"quantum"}, /NO_PAID_BUDGET_OR_TARGET/)
  await fail("reserve", {...panel(),userId:randomUUID()}, /FORBIDDEN/)
  await fail("reserve", {...panel(),workspaceId:randomUUID()}, /FORBIDDEN/)
  await fail("reserve", {...panel(),credentialVersion:randomUUID()}, /KEY_CHANGED_OR_STALE/)
  await fail("reserve", {...panel(),quoteExpiresAt:instant(-100)}, /EXPIRED/)
  await fail("reserve", {...panel(),approvalExpiresAt:instant(-100)}, /EXPIRED/)
  await fail("reserve", {...panel(),shots:1000}, /INVALID_PANEL/)
  await fail("reserve", {...panel(),trials:1}, /INVALID_PANEL/)
  await fail("reserve", {...panel(),maxCents:22439}, /CAP_EXCEEDED/)
  const single = { ...panel(), panel:"torus" }
  single.jobs = single.jobs.filter(job => job.caseId.startsWith("tor_"))
  await fail("reserve", {...single,panel:"spreading"}, /INVALID_PANEL/)
  await fail("reserve", {...single,panel:"both"}, /INVALID_PANEL/)
  await fail("reserve", {...single,panel:null}, /INVALID_PANEL/)
  const duplicate = panel()
  duplicate.jobs[0].trial = duplicate.jobs[1].trial
  await fail("reserve", duplicate, /duplicate key/)
  assert.equal((await query("select count(*)::int as n from public.approval_tokens_used")).n,0)
  await pg.exec("begin")
  assert.deepEqual(await rpc("reserve",single),{approvalId:single.approvalId,reservedCents:11220,reservedShots:225280})
  await pg.exec("rollback")
  await pg.exec("update public.organizations set monthly_shot_quota=100")
  await fail("reserve",panel(),/ORG_QUOTA_EXCEEDED/)
  await pg.exec("update public.organizations set monthly_shot_quota=1000000")
  const a = panel()
  assert.deepEqual(await rpc("reserve",a),{approvalId:a.approvalId,reservedCents:22440,reservedShots:450560})
  await fail("reserve",a,/duplicate key/)
  await fail("reserve",panel(),/PAID_QUOTA_EXCEEDED/)
  const debit = async () => (await query("select shots_used::int as n from public.org_usage_ledger")).n
  assert.equal(await debit(),450560)
  assert.equal((await query("select count(*)::int as n from public.approval_tokens_used")).n,1)
  const { jobs, ...campaign } = a
  const intent = jobs.map(job => ({...campaign,...job,freshCents:204,submittedSha256:digest()}))
  const [first,second,third,fourth,last] = intent
  await fail("mark",{...first,trial:2},/JOB_MISMATCH/)
  await fail("mark",{...first,planSha256:digest()},/CAMPAIGN_MISMATCH/)
  await fail("mark",{...first,freshCents:205},/STALE_OR_ALREADY_MARKED/)
  await fail("mark",{...first,freshCents:null},/STALE_OR_ALREADY_MARKED/)
  await fail("mark",{...first,freshCents:-1},/STALE_OR_ALREADY_MARKED/)
  await fail("mark",{...first,freshCents:0},/STALE_OR_ALREADY_MARKED/)
  await pg.exec("begin")
  await pg.exec("update qal_bq.credentials set verified_at=now()-interval '25 hours'")
  await assert.rejects(rpc("mark",first), /KEY_CHANGED_OR_STALE/)
  await pg.exec("rollback")
  assert.deepEqual(await rpc("mark", first), {ok:true})
  await fail("mark",first,/STALE_OR_ALREADY_MARKED/)
  assert.deepEqual(await rpc("bind",{...first,providerJobId:"bound-1"}),{ok:true})
  assert.deepEqual(await rpc("bound", first),{providerJobId:"bound-1",submittedSha256:first.submittedSha256})
  const settlement = {...first,providerJobId:"bound-1",actualCents:204,observationSha256:digest()}
  await fail("settle",{...settlement,providerJobId:"wrong"},/INVALID_BINDING/)
  assert.deepEqual(await rpc("settle",settlement),{ok:true})
  await fail("settle",settlement,/INVALID_BINDING/)
  assert.deepEqual(await rpc("cancel",second),{ok:true})
  await fail("cancel",second,/INVALID_STATE/)
  await fail("mark",second,/STALE_OR_ALREADY_MARKED/)
  assert.equal(await debit(),450560-4096)
  await rpc("mark",third)
  await fail("bind",{...third,providerJobId:"bound-1"},/duplicate key/)
  await rpc("bind",{...third,providerJobId:"bound-3"})
  await rpc("mark",fourth)
  await query("update qal_bq.credentials set version=$1", [randomUUID()])
  await fail("mark",last,/KEY_CHANGED_OR_STALE/)
  await fail("bound",third,/KEY_CHANGED_OR_STALE/)
  assert.deepEqual(await rpc("hold",{...fourth,code:"UNKNOWN_ACK"}),{ok:false,held:true})
  await rpc("bind",{...fourth,providerJobId:"late-id"})
  assert.deepEqual(await rpc("settle",{...third,providerJobId:"bound-3",actualCents:205,observationSha256:digest()}),
    {ok:false,held:true})
  await query("update qal_bq.credentials set version=$1",[scope.credentialVersion])
  await fail("mark",last,/REVIEW_REQUIRED/)
  await fail("reserve",panel(),/REVIEW_REQUIRED/)
  assert.equal(await debit(),450560-4096)
  assert.equal((await query("select count(*)::int as n from qal_horus.jobs where state='held'")).n,2)
})
