import { readFileSync } from "node:fs"
import pg from "pg"
// Usage: QAL_RLS_TEST_URL=<owner URL of an EMPTY throwaway database> node scripts/check-identity-rls.mjs
// Applies migrations 001-006 and 017 with a stub neon_auth.user table, then checks tenant isolation as qal_app.
const repo = new URL("..", import.meta.url).pathname
const url = process.env.QAL_RLS_TEST_URL
if (!url || process.env.VERCEL) throw new Error("QAL_RLS_TEST_URL must name an empty test database")
const db = new pg.Client({ connectionString: url })
await db.connect()
if ((await db.query("select count(*)::int n from pg_namespace where nspname='qal'")).rows[0].n) throw new Error("database is not empty")
await db.query(`create schema if not exists neon_auth;
  create table if not exists neon_auth."user"(id uuid primary key, email text, "emailVerified" boolean, banned boolean)`)
for (const f of ["001_neon_research_projects.sql","002_neon_workspace.sql","003_horus_workspaces.sql","004_horus_import.sql","005_identity_orgs.sql","006_vault_runs_queue.sql","017_ai_spend.sql"])
  await db.query(readFileSync(`${repo}/db/migrations/${f}`, "utf8"))
await db.query("grant qal_app, qal_worker to current_user")
const [alice, bob, carol] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
await db.query(`insert into neon_auth."user" values ($1,'a@x.test',true,false),($2,'b@x.test',true,false),($3,'c@x.test',false,false)`, [alice, bob, carol])
let fails = 0
const check = (name, ok) => { console.log((ok ? "PASS " : "FAIL ") + name); if (!ok) fails++ }
async function as(user, memberships, fn) {
  await db.query("begin"); await db.query("set local role qal_app")
  await db.query("select set_config('qal.actor',$1,true), set_config('qal.memberships',$2,true)", [user, JSON.stringify(memberships)])
  try { const r = await fn(); await db.query("commit"); return r } catch (e) { await db.query("rollback"); return e }
}
const q = (sql, p) => db.query(sql, p).then(r => r.rows)
const orgA = (await as(alice, {}, () => q("select * from qal.create_organization('lab-a','Lab A','Main')")))[0].org_id
const orgB = (await as(bob, {}, () => q("select * from qal.create_organization('lab-b','Lab B','Main')")))[0].org_id
check("both orgs created", !!orgA && !!orgB)
check("second org for same user refused", (await as(alice, {}, () => q("select * from qal.create_organization('lab-a2','x','y')"))) instanceof Error)
check("unverified user cannot create org", (await as(carol, {}, () => q("select * from qal.create_organization('lab-c','x','y')"))) instanceof Error)
const own = await as(alice, {}, () => q("select org_id, role from qal.organization_members"))
check("alice sees only her own membership", own.length === 1 && own[0].org_id === orgA && own[0].role === "owner")
const A = { [orgA]: "owner" }
check("alice cannot read org B", (await as(alice, A, () => q("select id from qal.organizations where id=$1", [orgB]))).length === 0)
check("alice cannot read B workspaces", (await as(alice, A, () => q("select id from qal.workspaces where org_id=$1", [orgB]))).length === 0)
check("alice cannot read B audit", (await as(alice, A, () => q("select id from qal.org_audit_logs where org_id=$1", [orgB]))).length === 0)
check("alice cannot add herself to B", (await as(alice, A, () => q("insert into qal.organization_members values ($1,$2,'owner')", [orgB, alice]))) instanceof Error)
const upd = await as(alice, A, () => db.query("update qal.organizations set name='pwn' where id=$1", [orgB]))
check("alice cannot update org B", upd.rowCount === 0)
check("quota column not writable", (await as(alice, A, () => q("update qal.organizations set monthly_shot_quota=9 where id=$1", [orgA]))) instanceof Error)
check("audit spoofed actor refused", (await as(alice, A, () => q("insert into qal.org_audit_logs(org_id,actor_id,event_type,resource_type) values ($1,$2,'x.y','thing')", [orgA, bob]))) instanceof Error)
check("audit as self ok", !((await as(alice, A, () => q("insert into qal.org_audit_logs(org_id,actor_id,event_type,resource_type) values ($1,$2,'x.y','thing')", [orgA, alice]))) instanceof Error))
check("audit is append-only", (await as(alice, A, () => q("delete from qal.org_audit_logs where org_id=$1", [orgA]))) instanceof Error)
check("member cannot read B audit even with viewer role in A", (await as(bob, { [orgA]: "viewer" }, () => q("select 1 from qal.org_audit_logs where org_id=$1",[orgA]))).length > 0)
// bob as admin of A (added by alice) cannot grant owner
await as(alice, A, () => q("insert into qal.organization_members values ($1,$2,'admin')", [orgA, bob]))
check("admin cannot grant owner", (await as(bob, { [orgA]: "admin" }, () => q("insert into qal.organization_members values ($1,$2,'owner')", [orgA, carol]))) instanceof Error)
check("admin cannot demote owner", (await as(bob, { [orgA]: "admin" }, () => db.query("update qal.organization_members set role='member' where org_id=$1 and user_id=$2", [orgA, alice]))).rowCount === 0)
check("last owner cannot leave", (await as(alice, A, () => q("delete from qal.organization_members where org_id=$1 and user_id=$2", [orgA, alice]))) instanceof Error)
await db.query(`update neon_auth."user" set banned=true where id=$1`, [bob])
check("banned user sees no membership", (await as(bob, {}, () => q("select 1 from qal.organization_members where user_id=qal.actor()"))).length === 0)
const sso = await as("00000000-0000-0000-0000-000000000000", {}, () => q("select * from qal.sso_policy_for_domain('corp.example')"))
check("sso lookup returns nothing for unknown domain", sso.length === 0)

// ---- phase 2: vault, runs, approvals, quota, queue
await db.query(`update neon_auth."user" set banned=false where id=$1`, [bob])
await as(bob, {}, () => q("delete from qal.organization_members where org_id=$1 and user_id=$2", [orgA, bob]))
const wsA = (await as(alice, A, () => q("select id from qal.workspaces where org_id=$1", [orgA])))[0].id
const B = { [orgB]: "owner" }
const seal = "v1:" + "ab".repeat(20)
check("admin stores a credential", !((await as(alice, A, () => q("insert into qal.tenant_provider_secrets(org_id,provider,encrypted_access_token,connected_by) values ($1,'github',$2,$3)", [orgA, seal, alice]))) instanceof Error))
check("cannot store a credential for another org", (await as(alice, A, () => q("insert into qal.tenant_provider_secrets(org_id,provider,encrypted_access_token,connected_by) values ($1,'github',$2,$3)", [orgB, seal, alice]))) instanceof Error)
check("other org cannot read the credential", (await as(bob, B, () => q("select 1 from qal.tenant_provider_secrets where org_id=$1", [orgA]))).length === 0)
await as(alice, A, () => q("insert into qal.organization_members values ($1,$2,'member')", [orgA, carol]))
await db.query(`update neon_auth."user" set "emailVerified"=true where id=$1`, [carol])
const Cm = { [orgA]: "member" }
check("member reads active credential (server-side use)", (await as(carol, Cm, () => q("select 1 from qal.tenant_provider_secrets where org_id=$1", [orgA]))).length === 1)
check("member cannot replace a credential", (await as(carol, Cm, () => db.query("update qal.tenant_provider_secrets set label='x' where org_id=$1", [orgA]))).rowCount === 0)
check("member cannot delete a credential", (await as(carol, Cm, () => db.query("delete from qal.tenant_provider_secrets where org_id=$1", [orgA]))).rowCount === 0)
check("connected_by cannot be spoofed", (await as(alice, A, () => q("update qal.tenant_provider_secrets set connected_by=$2 where org_id=$1", [orgA, bob]))) instanceof Error)
check("member records own run", !((await as(carol, Cm, () => q("insert into qal.cli_runs(org_id,workspace_id,actor_id,command,governance_tier) values ($1,$2,$3,'sim',1)", [orgA, wsA, carol]))) instanceof Error))
check("run under another actor refused", (await as(carol, Cm, () => q("insert into qal.cli_runs(org_id,workspace_id,actor_id,command,governance_tier) values ($1,$2,$3,'sim',1)", [orgA, wsA, alice]))) instanceof Error)
check("runs are append-only", (await as(alice, A, () => q("update qal.cli_runs set exit_code=0 where org_id=$1", [orgA]))) instanceof Error)
check("other org cannot read runs", (await as(bob, B, () => q("select 1 from qal.cli_runs where org_id=$1", [orgA]))).length === 0)
const jti = crypto.randomUUID(), h = "0".repeat(64)
const tok = () => q("insert into qal.approval_tokens_used(jti,org_id,user_id,command,args_hash,expires_at) values ($1,$2,$3,'c',$4,now()+interval '5 min')", [jti, orgA, alice, h])
check("approval token spends once", !((await as(alice, A, tok)) instanceof Error) && (await as(alice, A, tok)) instanceof Error)
const quota = (who, m, shots) => as(who, m, () => q("select * from qal.consume_org_quota($1,$2,0,0)", [orgA, shots]))
check("quota charge within limit allowed", (await quota(alice, A, 100))[0]?.allowed === true)
check("quota over limit refused", (await quota(alice, A, 10_000_000))[0]?.allowed === false)
check("quota for a non-member refused", (await quota(bob, B, 1)) instanceof Error)
check("usage ledger not writable by app", (await as(alice, A, () => q("update qal.org_usage_ledger set shots_used=0"))) instanceof Error)
const job = await as(carol, Cm, () => q("insert into qal.cli_job_queue(org_id,workspace_id,command,governance_tier,requested_by) values ($1,$2,'sim',1,$3) returning id", [orgA, wsA, carol]))
check("member enqueues a job", Array.isArray(job) && job.length === 1)
check("cannot enqueue as running", (await as(carol, Cm, () => q("insert into qal.cli_job_queue(org_id,workspace_id,command,governance_tier,requested_by,status) values ($1,$2,'sim',1,$3,'running')", [orgA, wsA, carol]))) instanceof Error)
check("app cannot mark a job completed", (await as(carol, Cm, () => db.query("update qal.cli_job_queue set status='completed' where org_id=$1", [orgA]))) instanceof Error)
check("app cannot call the worker claim", (await as(alice, A, () => q("select * from qal.claim_next_cli_job('w1',4)"))) instanceof Error)
async function worker(fn) { await db.query("begin"); await db.query("set local role qal_worker"); try { const r = await fn(); await db.query("commit"); return r } catch (e) { await db.query("rollback"); return e } }
check("worker cannot read tables directly", (await worker(() => q("select 1 from qal.cli_job_queue"))) instanceof Error)
const claimed = await worker(() => q("select * from qal.claim_next_cli_job('w1',4)"))
check("worker claims the job", Array.isArray(claimed) && claimed[0]?.status === "running")
check("another worker cannot finish it", (await worker(() => q("select * from qal.finish_cli_job($1,'w2','completed',0,'ok','',null,null,5)", [job[0].id]))) instanceof Error)
check("holder finishes it and the run is recorded", !((await worker(() => q("select * from qal.finish_cli_job($1,'w1','completed',0,'ok','',null,null,5)", [job[0].id]))) instanceof Error)
  && (await as(alice, A, () => q("select 1 from qal.cli_runs where org_id=$1 and stdout_excerpt='ok'", [orgA]))).length === 1)
const job2 = await as(carol, Cm, () => q("insert into qal.cli_job_queue(org_id,workspace_id,command,governance_tier,requested_by) values ($1,$2,'sim',1,$3) returning id", [orgA, wsA, carol]))
check("member cancels a queued job", (await as(carol, Cm, () => db.query("update qal.cli_job_queue set status='cancelled', completed_at=now() where id=$1 and status='queued'", [job2[0].id]))).rowCount === 1)
check("other org cannot see the queue", (await as(bob, B, () => q("select 1 from qal.cli_job_queue where org_id=$1", [orgA]))).length === 0)

// ---- daily AI spending cap (017)
const reserve = (who, m, org, amount, cap) => as(who, m, () => db.query("select qal.reserve_ai_spend($1,'gpt-6-luna',$2,$3) as id", [org, amount, cap]).then(r => r.rows[0].id))
const settle = (who, m, id, amount) => as(who, m, () => q("select qal.settle_ai_spend($1,$2) as ok", [id, amount]).then(r => r[0].ok))
const first = await reserve(alice, A, orgA, 600, 1000)
check("spend within the cap is reserved", typeof first === "string")
check("an unsettled reservation counts, across organizations", (await reserve(bob, B, orgB, 401, 1000)) === null)
check("the cap itself can be reached exactly", typeof (await reserve(bob, B, orgB, 400, 1000)) === "string")
check("another member cannot settle the reservation", (await settle(carol, Cm, first, 0)) === false)
check("settling frees the unused part once", (await settle(alice, A, first, 100)) === true && (await settle(alice, A, first, 0)) === false)
check("freed room can be reserved and no more", (await reserve(alice, A, orgA, 501, 1000)) === null && typeof (await reserve(alice, A, orgA, 500, 1000)) === "string")
check("a viewer cannot spend", (await reserve(alice, { [orgA]: "viewer" }, orgA, 1, 1e6)) instanceof Error)
check("cannot spend for another org", (await reserve(alice, A, orgB, 1, 1e6)) instanceof Error)
check("zero or missing amounts are refused", (await reserve(alice, A, orgA, 0, 1e6)) instanceof Error && (await reserve(alice, A, orgA, 1, null)) instanceof Error && (await settle(alice, A, first, -1)) instanceof Error)
check("app cannot read or change the spend ledger", (await as(alice, A, () => q("select 1 from qal.ai_spend"))) instanceof Error && (await as(alice, A, () => q("delete from qal.ai_spend"))) instanceof Error)
check("worker cannot spend", (await worker(() => q("select qal.reserve_ai_spend($1,'m',1,10)", [orgA]))) instanceof Error)
await db.query("update qal.ai_spend set day = day - 1")
check("a new day starts from zero", typeof (await reserve(alice, A, orgA, 1000, 1000)) === "string")
await db.query("delete from qal.ai_spend")
// 40 server instances race for a cap that fits 10.
const racers = await Promise.all(Array.from({ length: 40 }, async () => {
  const c = new pg.Client({ connectionString: url })
  await c.connect()
  try {
    await c.query("begin"); await c.query("set local role qal_app")
    await c.query("select set_config('qal.actor',$1,true), set_config('qal.memberships',$2,true)", [alice, JSON.stringify(A)])
    const { rows } = await c.query("select qal.reserve_ai_spend($1,'gpt-6-luna',100,1000) as id", [orgA])
    await c.query("commit")
    return rows[0].id
  } finally { await c.end() }
}))
const held = (await q("select count(*)::int n, sum(reserved_micros)::int total from qal.ai_spend"))[0]
check("40 concurrent reservations never pass the cap", racers.filter(Boolean).length === 10 && held.n === 10 && held.total === 1000)
await db.end()
console.log(fails ? `${fails} FAILED` : "ALL PASS"); process.exit(fails ? 1 : 0)
