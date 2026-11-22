// Disposable-database test for proposals/cli_runs_execution_identity.sql (PGlite, in memory; nothing persists).
// Run:  OSIRIS_PGLITE_MODULE=<path to @electric-sql/pglite/dist/index.js> node proposals/test_cli_runs_execution_identity.mjs
// Applies the real supabase/migrations/20261121000001 and ...0007 on stubbed Supabase roles, records the
// current gaps, applies the proposal, checks it, then applies its rollback.
import { readFileSync } from "node:fs"
import { pathToFileURL, fileURLToPath } from "node:url"
import path from "node:path"

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, "..")
const { PGlite } = await import(pathToFileURL(process.env.OSIRIS_PGLITE_MODULE).href)
const db = new PGlite()
const results = []
const check = (name, pass, detail = "") => { results.push({ name, pass, detail }); console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`) }

// Stubs for what Supabase provides. pgcrypto is not needed: gen_random_uuid() is built in.
await db.exec(`
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  grant usage on schema public, auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  create publication supabase_realtime;`)
const migration = (f) => readFileSync(path.join(repo, "supabase/migrations", f), "utf8").replace('create extension if not exists "pgcrypto";', "")
await db.exec(migration("20261121000001_osiris_multitenant_rls.sql"))
await db.exec(migration("20261121000007_fix_org_provisioning_rls.sql"))
await db.exec("grant all on all tables in schema public to service_role")

const id = (c) => `${c.repeat(8)}-${c.repeat(4)}-4${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`
const [UA, UB, UAB, ORG_A, ORG_B, WA, WB, PA, PB] = ["a", "b", "c", "1", "2", "3", "4", "5", "6"].map(id)
const H = (c) => c.repeat(64)
await db.exec(`insert into auth.users values ('${UA}'), ('${UB}'), ('${UAB}')`)
await db.exec(`
  insert into public.organizations (id, slug, name, created_by) values ('${ORG_A}', 'org-a', 'A', '${UA}'), ('${ORG_B}', 'org-b', 'B', '${UB}');
  insert into public.organization_members (org_id, user_id, role) values ('${ORG_A}', '${UAB}', 'member'), ('${ORG_B}', '${UAB}', 'member')
    on conflict do nothing;
  insert into public.workspaces (id, org_id, name, created_by) values ('${WA}', '${ORG_A}', 'wa', '${UA}'), ('${WB}', '${ORG_B}', 'wb', '${UB}');
  insert into public.projects (id, org_id, workspace_id, name, created_by) values ('${PA}', '${ORG_A}', '${WA}', 'pa', '${UA}'), ('${PB}', '${ORG_B}', '${WB}', 'pb', '${UB}');`)

const as = async (role, uid, fn) => {
  await db.exec(`set role ${role}; select set_config('request.jwt.claim.sub', '${uid}', false)`)
  try { return await fn() } finally { await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false)") }
}
const attemptExec = async (sql) => { try { await db.exec(sql); return { ok: true } } catch (e) { return { ok: false, error: e.message } } }
const attempt = async (sql, args = []) => { try { const r = await db.query(sql, args); return { ok: true, rows: r.rows } } catch (e) { return { ok: false, error: e.message } } }
const legacyInsert = (org, ws, project, actor, evidence = "SIMULATED") => attempt(
  `insert into public.cli_runs (org_id, workspace_id, project_id, actor_id, command, args, governance_tier, exit_code, stdout_excerpt, evidence_class)
   values ($1, $2, $3, $4, 'sim', '["sim","x.dna"]', 1, 0, '{"00": 512, "11": 512}', $5) returning id`, [org, ws, project, actor, evidence])

// ── 0. The current schema ───────────────────────────────────────────────────────────────────────
const forged = await as("authenticated", UA, () => legacyInsert(ORG_A, WA, PA, UA))
check("gap today: a member inserts a SIMULATED run with invented counts directly", forged.ok === true)
const crossLink = await as("authenticated", UA, () => legacyInsert(ORG_A, WA, PB, UA))
check("gap today: an org-A run can reference org B's project", crossLink.ok === true)
const legacyBefore = (await db.query("select id, evidence_class, stdout_excerpt from public.cli_runs order by id")).rows

// ── 1. Apply the proposal ───────────────────────────────────────────────────────────────────────
const proposal = readFileSync(path.join(here, "cli_runs_execution_identity.sql"), "utf8")
const applied = await attemptExec(proposal)
check("proposal applies on top of the real migrations", applied.ok, applied.error ?? "")

const precheck = (await db.query(`select id from public.cli_runs c where c.project_id is not null and not exists
  (select 1 from public.projects p where p.id = c.project_id and p.org_id = c.org_id and p.workspace_id = c.workspace_id)`)).rows
check("pre-check finds exactly the legacy cross-tenant row", precheck.length === 1 && precheck[0].id === crossLink.rows[0].id)
const v1 = await attempt("alter table public.cli_runs validate constraint cli_runs_project_same_org")
check("validation refuses while that legacy row exists (nothing is rewritten automatically)", !v1.ok)
const legacyAfter = (await db.query("select id, evidence_class, stdout_excerpt from public.cli_runs order by id")).rows
check("legacy rows are untouched by the migration", JSON.stringify(legacyAfter) === JSON.stringify(legacyBefore))

// ── 2. Writes go through the recorder only ──────────────────────────────────────────────────────
check("members can no longer insert run records directly", !(await as("authenticated", UA, () => legacyInsert(ORG_A, WA, PA, UA))).ok)
const rec = (r) => db.query("select * from private.record_cli_run($1::jsonb)", [JSON.stringify(r)])
const base = { org_id: ORG_A, workspace_id: WA, project_id: PA, actor_id: UA, command: "sim", args: ["sim", "x.dna"], governance_tier: 1,
  exit_code: 0, stdout_excerpt: '{"00": 500, "11": 524}', evidence_class: "SIMULATED", execution_status: "succeeded",
  input_manifest_sha256: H("1"), request_sha256: H("a"), idempotency_key: "key-0001-same" }
const viaRpc = await as("authenticated", UA, () => attempt("select * from private.record_cli_run($1::jsonb)", [JSON.stringify(base)]))
check("members cannot call the recorder themselves", !viaRpc.ok, viaRpc.error ?? "")

const first = await as("service_role", "", () => rec(base))
check("server records a run", first.rows[0].created === true && first.rows[0].conflict === false)
const again = await as("service_role", "", () => rec(base))
check("same org + key + request returns the stored run; nothing new is written",
  again.rows[0].created === false && again.rows[0].conflict === false && again.rows[0].run_id === first.rows[0].run_id &&
  (await db.query("select count(*)::int n from public.cli_runs where idempotency_key = 'key-0001-same' and org_id = $1", [ORG_A])).rows[0].n === 1)
const conflicting = await as("service_role", "", () => rec({ ...base, request_sha256: H("b"), stdout_excerpt: "changed" }))
const stored = (await db.query("select request_sha256, stdout_excerpt from public.cli_runs where id = $1", [first.rows[0].run_id])).rows[0]
check("same key + different request is a conflict and the stored run is unchanged",
  conflicting.rows[0].conflict === true && stored.request_sha256 === H("a") && stored.stdout_excerpt === base.stdout_excerpt)

const other = await as("service_role", "", () => rec({ ...base, org_id: ORG_B, workspace_id: WB, project_id: PB, actor_id: UB }))
check("another tenant using the same key gets its own run (keys are per organization)", other.rows[0].created === true && other.rows[0].run_id !== first.rows[0].run_id)
const aSees = await as("authenticated", UA, async () => (await db.query("select id from public.cli_runs where idempotency_key = 'key-0001-same'")).rows.map((r) => r.id))
const bSees = await as("authenticated", UB, async () => (await db.query("select id from public.cli_runs where idempotency_key = 'key-0001-same'")).rows.map((r) => r.id))
const bothSees = await as("authenticated", UAB, async () => (await db.query("select id from public.cli_runs where idempotency_key = 'key-0001-same'")).rows.length)
check("each tenant sees only its own run; a member of both sees both",
  aSees.length === 1 && aSees[0] === first.rows[0].run_id && bSees.length === 1 && bSees[0] === other.rows[0].run_id && bothSees === 2)

const crossProject = await as("service_role", "", () => attempt("select * from private.record_cli_run($1::jsonb)", [JSON.stringify({ ...base, project_id: PB, idempotency_key: "key-cross" })]))
check("a run cannot reference another tenant's project, even through the server", !crossProject.ok, crossProject.error ?? "")
const crossWs = await as("service_role", "", () => attempt("select * from private.record_cli_run($1::jsonb)", [JSON.stringify({ ...base, workspace_id: WB, project_id: null, idempotency_key: "key-crossws" })]))
check("a run cannot reference another tenant's workspace", !crossWs.ok, crossWs.error ?? "")
const notMember = await as("service_role", "", () => attempt("select * from private.record_cli_run($1::jsonb)", [JSON.stringify({ ...base, actor_id: UB, idempotency_key: "key-notmember" })]))
check("the recorder refuses an actor who is not a member of the organization", !notMember.ok, notMember.error ?? "")

// ── 3. Status, evidence and error are separate ──────────────────────────────────────────────────
const k = (n) => `key-status-${n}`
const tries = {
  unknownAsEvidence: await attempt("select * from private.record_cli_run($1::jsonb)", [JSON.stringify({ ...base, evidence_class: "UNKNOWN", idempotency_key: k(1) })]),
  unknownStatusNoEvidence: await attempt("select * from private.record_cli_run($1::jsonb)", [JSON.stringify({ ...base, execution_status: "unknown", evidence_class: "NONE", exit_code: null, error_code: "WORKER_STATUS_UNKNOWN", idempotency_key: k(2) })]),
  succeededWithoutEvidence: await attempt("select * from private.record_cli_run($1::jsonb)", [JSON.stringify({ ...base, evidence_class: "NONE", idempotency_key: k(3) })]),
  newRowLabelledRefused: await attempt("select * from private.record_cli_run($1::jsonb)", [JSON.stringify({ ...base, execution_status: "rejected", evidence_class: "REFUSED", idempotency_key: k(4) })]),
  rejectedNoEvidence: await attempt("select * from private.record_cli_run($1::jsonb)", [JSON.stringify({ ...base, execution_status: "rejected", evidence_class: "NONE", exit_code: 2, error_code: "INPUT_HASH_MISMATCH", idempotency_key: k(5) })]),
  failedClaimingSimulated: await attempt("select * from private.record_cli_run($1::jsonb)", [JSON.stringify({ ...base, execution_status: "failed", idempotency_key: k(6) })]),
}
check("'UNKNOWN' is not an evidence class", !tries.unknownAsEvidence.ok)
check("an unknown execution is recordable with evidence NONE and its error code", tries.unknownStatusNoEvidence.ok)
check("a succeeded run must carry evidence; a failed one cannot claim it", !tries.succeededWithoutEvidence.ok && !tries.failedClaimingSimulated.ok)
check("new rows cannot use the legacy 'REFUSED' label; a rejection is status rejected + evidence NONE", !tries.newRowLabelledRefused.ok && tries.rejectedNoEvidence.ok)
check("tenant ownership cannot be changed by a member", !(await as("authenticated", UA, () => attempt("update public.cli_runs set org_id = $1", [ORG_B]))).ok)

// ── 4. Validation after a reviewed fix of the legacy row (disposable database only) ─────────────
await db.query("delete from public.cli_runs where id = $1", [crossLink.rows[0].id])
const v2 = await attemptExec("alter table public.cli_runs validate constraint cli_runs_project_same_org; alter table public.cli_runs validate constraint cli_runs_workspace_same_org")
check("constraints validate once the pre-check is clean", v2.ok, v2.error ?? "")

// ── 5. Rollback ─────────────────────────────────────────────────────────────────────────────────
const rollback = proposal.slice(proposal.indexOf("-- ROLLBACK")).split("\n").slice(1).filter((l) => l.startsWith("--   ")).map((l) => l.slice(5)).join("\n")
const rb = await attemptExec(rollback)
const cols = (await db.query("select column_name from information_schema.columns where table_schema = 'public' and table_name = 'cli_runs' and column_name in ('execution_status','request_sha256','idempotency_key')")).rows
check("rollback restores the previous schema and member inserts", rb.ok && cols.length === 0 && (await as("authenticated", UA, () => legacyInsert(ORG_A, WA, PA, UA))).ok, rb.error ?? "")

const failed = results.filter((r) => !r.pass).length
console.log(`${results.length - failed} of ${results.length} passed`)
process.exit(failed ? 1 : 0)
