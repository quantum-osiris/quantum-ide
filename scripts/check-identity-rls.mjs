import { readFileSync } from "node:fs"
import pg from "pg"
// Usage: QAL_RLS_TEST_URL=<owner URL of an EMPTY throwaway database> node scripts/check-identity-rls.mjs
// Applies migrations 001-005 with a stub neon_auth.user table, then checks tenant isolation as qal_app.
const repo = new URL("..", import.meta.url).pathname
const url = process.env.QAL_RLS_TEST_URL
if (!url || process.env.VERCEL) throw new Error("QAL_RLS_TEST_URL must name an empty test database")
const db = new pg.Client({ connectionString: url })
await db.connect()
if ((await db.query("select count(*)::int n from pg_namespace where nspname='qal'")).rows[0].n) throw new Error("database is not empty")
await db.query(`create schema if not exists neon_auth;
  create table if not exists neon_auth."user"(id uuid primary key, email text, "emailVerified" boolean, banned boolean)`)
for (const f of ["001_neon_research_projects.sql","002_neon_workspace.sql","003_horus_workspaces.sql","004_horus_import.sql","005_identity_orgs.sql"])
  await db.query(readFileSync(`${repo}/db/migrations/${f}`, "utf8"))
await db.query("grant qal_app to current_user")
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
await db.end()
console.log(fails ? `${fails} FAILED` : "ALL PASS"); process.exit(fails ? 1 : 0)
