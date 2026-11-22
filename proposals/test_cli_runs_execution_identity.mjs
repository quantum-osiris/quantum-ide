// Disposable-database test for proposals/cli_runs_execution_identity.sql (PGlite, in memory; nothing persists).
// Run:  OSIRIS_PGLITE_MODULE=<path to @electric-sql/pglite/dist/index.js> node proposals/test_cli_runs_execution_identity.mjs
// Applies the real supabase/migrations/20261121000001 and ...0007 (plus projects.source_code exactly as ...0003
// adds it) on stubbed Supabase roles, records today's gaps, applies the proposal, checks it, then its rollback.
import { readFileSync } from "node:fs"
import { pathToFileURL, fileURLToPath } from "node:url"
import { createHash } from "node:crypto"
import path from "node:path"

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, "..")
const { PGlite } = await import(pathToFileURL(process.env.OSIRIS_PGLITE_MODULE).href)
const db = new PGlite()
const results = []
const check = (name, pass, detail = "") => { results.push({ name, pass, detail }); console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`) }
const sha = (t) => createHash("sha256").update(t, "utf8").digest("hex")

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
await db.exec("alter table public.projects add column if not exists source_code text not null default ''") // as in ...0003
await db.exec("grant all on all tables in schema public to service_role")

const id = (c) => `${c.repeat(8)}-${c.repeat(4)}-4${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`
const [UA, UB, UAB, ORG_A, ORG_B, WA, WB, PA, PB, PA2] = ["a", "b", "c", "1", "2", "3", "4", "5", "6", "7"].map(id)
const SRC_A = "organism Bell { genome { } }\n", SRC_B = "organism Other { genome { } }\n"
await db.exec(`insert into auth.users values ('${UA}'), ('${UB}'), ('${UAB}')`)
await db.exec(`
  insert into public.organizations (id, slug, name, created_by) values ('${ORG_A}', 'org-a', 'A', '${UA}'), ('${ORG_B}', 'org-b', 'B', '${UB}');
  insert into public.organization_members (org_id, user_id, role) values ('${ORG_A}', '${UAB}', 'member'), ('${ORG_B}', '${UAB}', 'member') on conflict do nothing;
  insert into public.workspaces (id, org_id, name, created_by) values ('${WA}', '${ORG_A}', 'wa', '${UA}'), ('${WB}', '${ORG_B}', 'wb', '${UB}');
  insert into public.projects (id, org_id, workspace_id, name, created_by, source_code) values
    ('${PA}', '${ORG_A}', '${WA}', 'pa', '${UA}', '${SRC_A.replace(/'/g, "''")}'),
    ('${PB}', '${ORG_B}', '${WB}', 'pb', '${UB}', '${SRC_B.replace(/'/g, "''")}'),
    ('${PA2}', '${ORG_A}', '${WA}', 'pa2', '${UA}', '${SRC_A.replace(/'/g, "''")}');`)

const as = async (role, uid, fn) => {
  await db.exec(`set role ${role}; select set_config('request.jwt.claim.sub', '${uid}', false)`)
  try { return await fn() } finally { await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false)") }
}
const attempt = async (sql, args = []) => { try { const r = await db.query(sql, args); return { ok: true, rows: r.rows } } catch (e) { return { ok: false, error: e.message } } }
const attemptExec = async (sql) => {
  try { await db.exec(sql); return { ok: true } } catch (e) { try { await db.exec("rollback") } catch { /* no open transaction */ } return { ok: false, error: e.message } }
}
const legacyInsert = (org, ws, project, actor) => attempt(
  `insert into public.cli_runs (org_id, workspace_id, project_id, actor_id, command, args, governance_tier, exit_code, stdout_excerpt, evidence_class)
   values ($1, $2, $3, $4, 'sim', '["sim","x.dna"]', 1, 0, '{"00": 512, "11": 512}', 'SIMULATED') returning id`, [org, ws, project, actor])

// ── 0. Today's schema ───────────────────────────────────────────────────────────────────────────
const forged = await as("authenticated", UA, () => legacyInsert(ORG_A, WA, PA, UA))
check("gap today: a member inserts a SIMULATED run with invented counts directly", forged.ok === true)
const crossLink = await as("authenticated", UA, () => legacyInsert(ORG_A, WA, PB, UA))
check("gap today: an org-A run can reference org B's project", crossLink.ok === true)
const crossWsLegacy = await as("authenticated", UA, () => legacyInsert(ORG_A, WB, null, UA))
check("gap today: a projectless org-A run can reference org B's workspace", crossWsLegacy.ok === true)
const legacyBefore = (await db.query("select id, evidence_class, stdout_excerpt from public.cli_runs order by id")).rows

// ── 1. Apply ────────────────────────────────────────────────────────────────────────────────────
const proposal = readFileSync(path.join(here, "cli_runs_execution_identity.sql"), "utf8")
const applied = await attemptExec(proposal)
check("proposal applies on top of the real migrations", applied.ok, applied.error ?? "")
const legacyAfter = (await db.query("select id, evidence_class, stdout_excerpt from public.cli_runs order by id")).rows
check("legacy rows are untouched (no relabelling)", JSON.stringify(legacyAfter) === JSON.stringify(legacyBefore))
const pre = (await db.query(`select id from public.cli_runs c where not exists (select 1 from public.workspaces w where w.id = c.workspace_id and w.org_id = c.org_id)
  union all select id from public.cli_runs c where c.project_id is not null and not exists
  (select 1 from public.projects p where p.id = c.project_id and p.org_id = c.org_id and p.workspace_id = c.workspace_id)`)).rows.map((r) => r.id).sort()
check("pre-check lists exactly the two legacy cross-tenant rows", JSON.stringify(pre) === JSON.stringify([crossLink.rows[0].id, crossWsLegacy.rows[0].id].sort()))
check("validation refuses while those rows exist (nothing is rewritten automatically)",
  !(await attemptExec("alter table public.cli_runs validate constraint cli_runs_workspace_same_org")).ok)

// ── 2. Effective privileges ─────────────────────────────────────────────────────────────────────
const fnPriv = async (role, fn) => (await db.query(`select has_function_privilege($1, $2, 'execute') p`, [role, fn])).rows[0].p
const tblPriv = async (role, tbl, p) => (await db.query(`select has_table_privilege($1, $2, $3) p`, [role, tbl, p])).rows[0].p
const fns = ["private.reserve_cli_run(jsonb)", "private.transition_cli_run(jsonb)", "public.reserve_cli_run(jsonb)", "public.transition_cli_run(jsonb)"]
const fnMatrix = {}
for (const fn of fns) for (const role of ["public", "anon", "authenticated", "service_role"]) fnMatrix[`${role}:${fn.split("(")[0]}`] = await fnPriv(role, fn)
check("functions: EXECUTE only for service_role (PUBLIC, anon, authenticated: none)",
  Object.entries(fnMatrix).every(([k, v]) => v === k.startsWith("service_role:")), JSON.stringify(fnMatrix))
const tblMatrix = {}
for (const t of ["public.cli_runs", "public.cli_run_inputs", "public.cli_run_events"]) for (const role of ["anon", "authenticated"]) for (const p of ["select", "insert", "update", "delete"]) tblMatrix[`${role}:${t.split(".")[1]}:${p}`] = await tblPriv(role, t, p)
check("tables: authenticated may only SELECT; anon nothing", Object.entries(tblMatrix).every(([k, v]) => v === (k.startsWith("authenticated:") && k.endsWith(":select"))), JSON.stringify(Object.fromEntries(Object.entries(tblMatrix).filter(([, v]) => v))))
check("members cannot insert run records directly", !(await as("authenticated", UA, () => legacyInsert(ORG_A, WA, PA, UA))).ok)
const viaRpc = await as("authenticated", UA, () => attempt("select * from private.reserve_cli_run($1::jsonb)", [JSON.stringify({ org_id: ORG_A })]))
check("members cannot call the backend functions", !viaRpc.ok, viaRpc.error ?? "")
const viaWrapper = await as("authenticated", UA, () => attempt("select * from public.reserve_cli_run($1::jsonb)", [JSON.stringify({ org_id: ORG_A })]))
check("members cannot call the API wrappers either (what PostgREST would expose)", !viaWrapper.ok, viaWrapper.error ?? "")
const anonWrapper = await as("anon", "", () => attempt("select public.transition_cli_run($1::jsonb)", [JSON.stringify({})]))
check("anon cannot call the API wrappers", !anonWrapper.ok, anonWrapper.error ?? "")

// ── 3. Reserve before dispatch ──────────────────────────────────────────────────────────────────
const reserve = (r) => as("service_role", "", () => attempt("select * from public.reserve_cli_run($1::jsonb)", [JSON.stringify(r)]))  // the path the app uses
const transition = (t) => as("service_role", "", () => attempt("select public.transition_cli_run($1::jsonb) s", [JSON.stringify(t)]))
const base = { org_id: ORG_A, workspace_id: WA, project_id: PA, actor_id: UA, command: "sim", args: ["sim", "pa.dna"], governance_tier: 1,
  file: "pa.dna", expected_input_sha256: sha(SRC_A), request_sha256: "a".repeat(64), idempotency_key: "submit-0001" }
const r1 = await reserve(base)
const run1 = r1.rows?.[0]
check("reservation creates a queued run with a server-generated id before anything is dispatched",
  r1.ok && run1.reserved === true && run1.execution_status === "queued" && /^[0-9a-f-]{36}$/.test(run1.run_id), r1.error ?? "")
const snap = (await db.query("select path, sha256, content from public.cli_run_inputs where run_id = $1", [run1.run_id])).rows
check("the exact saved bytes are frozen with the run, hash checked by the database", snap.length === 1 && snap[0].sha256 === sha(SRC_A) && snap[0].content === SRC_A)
check("input manifest hash is structured, not stdout", run1.input_manifest_sha256 === sha(`${sha(SRC_A)}  pa.dna\n`))
await db.query("update public.projects set source_code = $1 where id = $2", [SRC_B, PA])
check("editing the project after reservation does not change the frozen input",
  (await db.query("select content from public.cli_run_inputs where run_id = $1", [run1.run_id])).rows[0].content === SRC_A)
const again = (await reserve(base)).rows[0]
check("same org + key + request → the same run, nothing new (even after the project changed)",
  again.reserved === false && again.conflict === false && again.run_id === run1.run_id &&
  (await db.query("select count(*)::int n from public.cli_runs where idempotency_key = 'submit-0001'")).rows[0].n === 1)
check("same key + different request → conflict, nothing written", (await reserve({ ...base, request_sha256: "b".repeat(64) })).rows[0].conflict === true)
const withId = await reserve({ ...base, idempotency_key: "submit-0002", id: legacyBefore[0].id, run_id: legacyBefore[0].id, expected_input_sha256: sha(SRC_B) })
check("a caller-supplied run id is ignored: the database generates it", withId.ok && withId.rows[0].run_id !== legacyBefore[0].id)

// cross-tenant: same key in org B, and a key equal to org A's never resolves to A's run
const rB = await reserve({ ...base, org_id: ORG_B, workspace_id: WB, project_id: PB, actor_id: UB, expected_input_sha256: sha(SRC_B), args: ["sim", "pb.dna"], file: "pb.dna" })
check("another tenant using the same key gets its own run; nothing about org A is returned",
  rB.ok && rB.rows[0].reserved === true && rB.rows[0].run_id !== run1.run_id && rB.rows[0].conflict === false)
const bSees = await as("authenticated", UB, async () => (await db.query("select id from public.cli_runs where idempotency_key = 'submit-0001'")).rows.map((r) => r.id))
const bInputs = await as("authenticated", UB, async () => (await db.query("select run_id from public.cli_run_inputs")).rows.map((r) => r.run_id))
check("org B sees only its own run and inputs", bSees.length === 1 && bSees[0] === rB.rows[0].run_id && !bInputs.includes(run1.run_id))
const bothSees = await as("authenticated", UAB, async () => (await db.query("select id from public.cli_runs where idempotency_key = 'submit-0001'")).rows.length)
check("a member of both organizations sees both", bothSees === 2)

// refusals before reservation write nothing
const countRuns = async () => (await db.query("select count(*)::int n from public.cli_runs")).rows[0].n
const n0 = await countRuns()
const refusals = {
  stale: await reserve({ ...base, idempotency_key: "submit-stale", expected_input_sha256: sha(SRC_A) }),   // project now holds SRC_B
  noHash: await reserve({ ...base, idempotency_key: "submit-nohash", expected_input_sha256: null }),
  foreignProject: await reserve({ ...base, idempotency_key: "submit-foreign", project_id: PB, expected_input_sha256: sha(SRC_B) }),
  foreignWorkspaceNoProject: await reserve({ ...base, idempotency_key: "submit-foreignws", workspace_id: WB, project_id: null, file: null }),
  notMember: await reserve({ ...base, idempotency_key: "submit-notmember", actor_id: UB }),
}
check("stale expected hash → INPUT_REVISION_MISMATCH", !refusals.stale.ok && /INPUT_REVISION_MISMATCH/.test(refusals.stale.error))
check("missing expected hash → INPUT_HASH_REQUIRED", !refusals.noHash.ok && /INPUT_HASH_REQUIRED/.test(refusals.noHash.error))
check("another tenant's project → INPUT_NOT_FOUND (indistinguishable from missing)", !refusals.foreignProject.ok && /INPUT_NOT_FOUND/.test(refusals.foreignProject.error))
check("projectless run pointing at another tenant's workspace → refused by the (org_id, workspace_id) FK",
  !refusals.foreignWorkspaceNoProject.ok && /cli_runs_workspace_same_org/.test(refusals.foreignWorkspaceNoProject.error), refusals.foreignWorkspaceNoProject.error)
check("actor who is not a member → refused", !refusals.notMember.ok && /ACTOR_NOT_MEMBER/.test(refusals.notMember.error))
check("none of those refusals wrote a run", (await countRuns()) === n0)

// ── 4. Lifecycle ────────────────────────────────────────────────────────────────────────────────
const R = run1.run_id, REQ = base.request_sha256
const steps = {
  wrongRequest: await transition({ run_id: R, request_sha256: "c".repeat(64), to: "dispatched" }),
  resultWhileQueued: await transition({ run_id: R, request_sha256: REQ, to: "succeeded", evidence_class: "SIMULATED", exit_code: 0 }),
  workerDown: await transition({ run_id: R, request_sha256: REQ, to: "not_dispatched", error_code: "WORKER_UNREACHABLE" }),
  afterWorkerDown: (await db.query("select execution_status, evidence_class, shots_used, error_code from public.cli_runs where id = $1", [R])).rows[0],
  retryDispatch: await transition({ run_id: R, request_sha256: REQ, to: "dispatched" }),
  lostConnection: await transition({ run_id: R, request_sha256: REQ, to: "unknown", error_code: "WORKER_STATUS_UNKNOWN" }),
  succeededNoEvidence: await transition({ run_id: R, request_sha256: REQ, to: "succeeded", evidence_class: "NONE", exit_code: 0 }),
  recovered: await transition({ run_id: R, request_sha256: REQ, to: "succeeded", evidence_class: "SIMULATED", exit_code: 0, stdout_excerpt: '{"00": 260, "11": 252}', shots_used: 512 }),
  afterTerminal: await transition({ run_id: R, request_sha256: REQ, to: "failed", exit_code: 1 }),
}
check("a transition with the wrong request hash is refused", !steps.wrongRequest.ok && /REQUEST_MISMATCH/.test(steps.wrongRequest.error))
check("a result cannot be written for a run that was never dispatched", !steps.resultWhileQueued.ok && /TRANSITION_NOT_ALLOWED/.test(steps.resultWhileQueued.error))
const wd = steps.afterWorkerDown
check("worker down is recorded as not_dispatched (evidence NONE, 0 shots, error code), not REFUSED",
  steps.workerDown.ok && wd.execution_status === "not_dispatched" && wd.evidence_class === "NONE" && wd.shots_used === 0 && wd.error_code === "WORKER_UNREACHABLE", JSON.stringify(wd))
check("a not_dispatched run can be re-dispatched under the same id; a lost connection becomes unknown", steps.retryDispatch.ok && steps.lostConnection.ok)
check("a succeeded run must carry evidence", !steps.succeededNoEvidence.ok)
check("an unknown outcome can be completed once the worker replays the result", steps.recovered.ok)
check("terminal state is immutable", !steps.afterTerminal.ok && /TRANSITION_NOT_ALLOWED/.test(steps.afterTerminal.error))
const events = (await db.query("select from_status, to_status, error_code from public.cli_run_events where run_id = $1 order by id", [R])).rows
check("every move is an ordered event", JSON.stringify(events.map((e) => `${e.from_status ?? "-"}>${e.to_status}`)) ===
  JSON.stringify(["->queued", "queued>not_dispatched", "not_dispatched>dispatched", "dispatched>unknown", "unknown>succeeded"]), JSON.stringify(events.map((e) => e.to_status)))
check("members cannot write events or alter runs", !(await as("authenticated", UA, () => attempt("insert into public.cli_run_events (run_id, org_id, to_status) values ($1, $2, 'succeeded')", [R, ORG_A]))).ok &&
  !(await as("authenticated", UA, () => attempt("update public.cli_runs set evidence_class = 'HARDWARE_SUBMITTED' where id = $1", [R]))).ok)
// The route marks a run dispatched just before calling the worker; a refused connection proves nothing was delivered.
const r2 = (await reserve({ ...base, expected_input_sha256: sha(SRC_B), idempotency_key: "submit-edge-dispatch", request_sha256: "d".repeat(64) })).rows[0]
const R2 = r2.run_id, REQ2 = "d".repeat(64)
const path2 = []
for (const to of ["dispatched", "not_dispatched", "dispatched"]) { const t = await transition({ run_id: R2, request_sha256: REQ2, to, error_code: to === "not_dispatched" ? "WORKER_ERROR" : undefined }); path2.push(t.ok ? true : t.error) }
path2.push((await transition({ run_id: R2, request_sha256: REQ2, to: "succeeded", evidence_class: "SIMULATED", exit_code: 0, shots_used: 1024 })).ok)
check("dispatched → not_dispatched (connection refused) → dispatched → succeeded", r2.reserved && path2.every((x) => x === true), JSON.stringify(path2))
check("running → not_dispatched stays refused (the worker had the request)",
  !(await transition({ run_id: run1.run_id, request_sha256: REQ, to: "not_dispatched" })).ok)
check("'UNKNOWN' is not an evidence class", !(await attempt("update public.cli_runs set evidence_class = 'UNKNOWN' where id = $1", [R])).ok)

// ── 5. Validate after a reviewed fix of the legacy rows (disposable database only), then roll back ────────────
await db.query("delete from public.cli_runs where id = any($1)", [[crossLink.rows[0].id, crossWsLegacy.rows[0].id]])
const v2 = await attemptExec("alter table public.cli_runs validate constraint cli_runs_project_same_org; alter table public.cli_runs validate constraint cli_runs_workspace_same_org")
check("constraints validate once the pre-check is clean", v2.ok, v2.error ?? "")
const runsBeforeRollback = await countRuns()
const rollback = proposal.slice(proposal.indexOf("-- ROLLBACK")).split("\n").slice(1).filter((l) => l.startsWith("--   ")).map((l) => l.slice(5)).join("\n")
const rb = await attemptExec(rollback)
const cols = (await db.query("select column_name from information_schema.columns where table_schema = 'public' and table_name = 'cli_runs' and column_name in ('execution_status','request_sha256','idempotency_key')")).rows
check("rollback restores the previous schema, keeps every run row, and member inserts work again",
  rb.ok && cols.length === 0 && (await countRuns()) === runsBeforeRollback && (await as("authenticated", UA, () => legacyInsert(ORG_A, WA, PA, UA))).ok, rb.error ?? "")

const failed = results.filter((r) => !r.pass).length
console.log(`${results.length - failed} of ${results.length} passed`)
process.exit(failed ? 1 : 0)
