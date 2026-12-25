// Opt-in only: QAL_LOCAL_PG_BIN=/path/to/pg/bin node --test tests/horus-workspaces-postgres.mjs
// Creates a private socket-only PostgreSQL 15+ cluster. No database URLs are read.
import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { Pool } from "pg"
import { transact } from "../lib/neon/database.ts"
import { horusMembership } from "../lib/neon/horus-access.ts"
import { horusWorkspaces } from "../lib/neon/horus-workspaces.ts"
import { jcsSha256Hex } from "../lib/osiris/jcs.ts"
import { sha256Hex } from "../lib/quantum/engine.ts"
import { provisionAdmin } from "../scripts/provision-horus-admin.mjs"

const bin = process.env.QAL_LOCAL_PG_BIN
const origin = "https://test.invalid"
const uuid = () => crypto.randomUUID()
const owner = uuid(), orgId = uuid(), workspaceId = uuid(), other = uuid()
const project = {
  schema: "horus.studio/1", id: uuid(), title: "Écho", origin: "editor", source: "Original",
  files: { "main.dna": "circuit Main { H q0 }", "c.qasm": "OPENQASM 3;", "notes.md": "Notes" },
  messages: [], active: "main.dna",
}
const trace = {
  evidence: "[SIM]", file: project.active, sourceSha256: sha256Hex(project.files[project.active]),
  shots: 16, counts: { 0: 7, 1: 9 }, seed: 2, noiseKey: "ideal",
}

test("Neon workspace migration + transactions on disposable PostgreSQL", { skip: !bin }, async t => {
  const host = mkdtempSync("/tmp/horus-")
  const data = join(host, "db")
  const run = (file, ...args) => execFileSync(join(bin, file), ["-D", data, ...args], {
    env: { PATH: process.env.PATH, LC_ALL: "C", TZ: "UTC" },
  })
  run("initdb", "-U", "migrator", "-A", "trust", "-E", "UTF8", "--no-sync", "--locale=C")
  run("pg_ctl", "-l", join(host, "postgres.log"), "-w", "-o", "-h '' -p 5432 -k " + host + " -F", "start")
  const connect = user => new Pool({ user, host, database: "postgres", port: 5432, ssl: false })
  const admin = connect("migrator"), pool = connect("horus_runtime")
  t.after(async () => {
    await Promise.all([admin.end(), pool.end()])
    run("pg_ctl", "-m", "fast", "-w", "stop")
    rmSync(host, { recursive: true })
  })
  for (const file of ["001_neon_research_projects", "002_neon_workspace", "003_horus_workspaces"]) {
    await admin.query(readFileSync(new URL("../db/migrations/" + file + ".sql", import.meta.url), "utf8"))
  }
  await admin.query("create role horus_runtime login noinherit; grant qal_app to horus_runtime")
  await admin.query(`insert into qal.horus_memberships (user_id,org_id,workspace_id,role)
    values ($1,$2,$3,'admin'), ($4,$2,$3,'member')`, [owner, orgId, workspaceId, other])
  const execute = (actor, fn) => transact(actor, fn, pool)
  const identify = userId => (_, options) => execute({ userId, memberships: {} },
    tx => horusMembership(tx, userId, options))
  const request = (path, opts, user = owner) => horusWorkspaces(
    new Request(origin + "/api/horus/workspaces" + path, opts), identify(user), execute)
  const save = (expectedRevision, key = uuid(), change = {}) => request("", {
    method: "POST", headers: { origin, "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({ owner, orgId, workspaceId, project, trace, expectedRevision, ...change }),
  })
  const read = async response => {
    const res = await response
    const data = await res.json()
    assert.equal(res.status, 200, data.error)
    return data
  }
  const { actor, role } = await identify(owner)(null, {})
  assert.equal(role, "admin")
  const sql = (query, params) => execute(actor, tx => tx.query(query, params))
  const id = "?id=" + project.id
  const key = uuid()

  await t.test("operator provisioning verifies UUID and unique email and changes only the designated membership", async () => {
    const client = await admin.connect()
    const userId = uuid(), email = "fixture@example.invalid"
    const target = { userId, email, orgId, workspaceId }
    const apply = changes => provisionAdmin(client, { target: { ...target, ...changes }, apply: true })
    try {
      await client.query(`create schema neon_auth;
        create table neon_auth."user" (
          id uuid primary key, email text, "emailVerified" boolean, banned boolean default false)`)
      const add = (id, address, verified) => client.query(
        'insert into neon_auth."user" (id,email,"emailVerified") values ($1,$2,$3)', [id, address, verified])
      await assert.rejects(apply(), /NO_UNIQUE_VERIFIED_ACCOUNT/)
      await add(userId, email, false)
      await assert.rejects(apply(), /NO_UNIQUE_VERIFIED_ACCOUNT/)
      await client.query('update neon_auth."user" set "emailVerified"=true,banned=true')
      await assert.rejects(apply(), /NO_UNIQUE_VERIFIED_ACCOUNT/)
      await client.query('update neon_auth."user" set banned=false')
      await assert.rejects(apply({ userId: uuid() }), /NO_UNIQUE_VERIFIED_ACCOUNT/)
      await assert.rejects(apply({ email: "other@example.invalid" }), /NO_UNIQUE_VERIFIED_ACCOUNT/)
      await add(uuid(), email.toUpperCase(), true)
      await assert.rejects(apply(), /NO_UNIQUE_VERIFIED_ACCOUNT/)
      await client.query('delete from neon_auth."user" where id<>$1', [userId])
      await assert.rejects(apply({ orgId: uuid() }), /WORKSPACE_SCOPE_CONFLICT/)
      await assert.rejects(apply({ workspaceId: uuid() }), /WORKSPACE_NOT_FOUND/)
      await assert.rejects(provisionAdmin(client, { target, apply: true, initialize: true }), /WORKSPACE_ALREADY_EXISTS/)
      assert.equal(await provisionAdmin(client, { target }), "WOULD_ADD_ADMIN")
      const roles = async () => (await client.query(
        "select workspace_id,role from qal.horus_memberships where user_id=$1", [userId])).rows
      assert.deepEqual(await roles(), [])
      assert.equal(await apply(), "ADMIN_ASSIGNED")
      assert.equal(await apply(), "ALREADY_ADMIN")
      assert.deepEqual(await roles(), [{ workspace_id: workspaceId, role: "admin" }])
      await client.query("update qal.horus_memberships set role='viewer' where user_id=$1", [userId])
      assert.equal(await provisionAdmin(client, { target }), "WOULD_PROMOTE_MEMBER")
      assert.equal((await roles())[0].role, "viewer")
      assert.equal(await apply(), "ADMIN_ASSIGNED")
      await client.query("update qal.horus_memberships set role='owner' where user_id=$1", [userId])
      assert.equal(await apply(), "OWNER_RETAINED")
      assert.equal((await roles())[0].role, "owner")
      const fresh = { ...target, workspaceId: uuid() }
      assert.equal(await provisionAdmin(client, { target: fresh, initialize: true, apply: true }), "ADMIN_ASSIGNED")
      assert.equal((await roles()).length, 2)
      assert.deepEqual((await client.query('select * from neon_auth."user"')).rows,
        [{ id: userId, email, emailVerified: true, banned: false }])
    } finally {
      client.release()
    }
  })

  await t.test("real membership grants, no self-promotion, first revision and replay", async () => {
    await assert.rejects(sql("update qal.horus_memberships set role='owner'"), { code: "42501" })
    await assert.rejects(sql("insert into qal.horus_memberships default values"), { code: "42501" })
    const [first, replay] = await Promise.all([read(save(0, key)), read(save(0, key))])
    assert.deepEqual(first, replay)
    assert.equal(first.revision, 1)
    assert.equal(first.projectSha256, jcsSha256Hex(project))
    assert.equal(first.traceSha256, jcsSha256Hex(trace))
    assert.equal(first.previousEntrySha256, "0".repeat(64))
    assert.equal(first.previousTraceEntrySha256, "0".repeat(64))
    const loaded = await read(request(id))
    assert.deepEqual(loaded, { ...first, project, trace })
    assert.equal((await save(0, key, { trace: undefined })).status, 409)
    assert.equal((await save(0, key, { project: { ...project, id: uuid() } })).status, 409)
    assert.equal((await save(0)).status, 409)
    const circuits = await sql("select * from qal.horus_circuits order by filename")
    assert.deepEqual(circuits.rows.map(c => c.filename), ["c.qasm", "main.dna"])
    assert.equal(circuits.rows[1].source_sha256, trace.sourceSha256)
  })

  await t.test("one winner for concurrent edits, chained traces skip trace-free revisions", async () => {
    const outcomes = await Promise.all([save(1, uuid(), { trace: undefined }), save(1, uuid(), { trace: null })])
    assert.deepEqual(outcomes.map(r => r.status).sort(), [200, 409])
    const head = await read(save(2))
    const middle = await read(request(id + "&revision=2"))
    const first = await read(request(id + "&revision=1"))
    assert.equal(middle.trace, null)
    assert.equal(head.traceSequence, 2)
    assert.equal(head.previousEntrySha256, middle.entrySha256)
    assert.equal(middle.previousEntrySha256, first.entrySha256)
    assert.equal(head.previousTraceEntrySha256, first.traceEntrySha256)
    assert.equal(head.traceEntrySha256, jcsSha256Hex({
      schema: "horus.workspace-trace/1", owner, orgId, workspaceId, id: project.id, revision: 3,
      projectSha256: head.projectSha256, sequence: 2, traceSha256: head.traceSha256,
      previousTraceEntrySha256: first.traceEntrySha256,
    }))
    assert.equal(head.entrySha256, jcsSha256Hex({
      schema: "horus.workspace-revision/1", owner, orgId, workspaceId, id: project.id, revision: 3,
      projectSha256: head.projectSha256, previousEntrySha256: middle.entrySha256,
      traceEntrySha256: head.traceEntrySha256, updatedAt: head.updatedAt,
    }))
    const replay = await read(save(0, key))
    assert.equal(replay.entrySha256, first.entrySha256)
    const list = await read(request(""))
    assert.equal(list.projects.length, 1)
    assert.equal(list.projects[0].revision, 3)
    assert.deepEqual((await read(request(id + "&history=1&offset=1"))).revisions.map(r => r.revision), [2, 1])
    const traces = await sql("select * from qal.horus_execution_traces order by trace_sequence")
    assert.deepEqual(traces.rows.map(r => [r.revision,r.hardware_verified]), [[1,false],[3,false]])
  })

  await t.test("RLS covers base table and views; app cannot rewrite, forge links or insert QPU observations", async () => {
    const { actor: otherActor } = await identify(other)(null, {})
    assert.equal((await request(id, {}, other)).status, 404)
    assert.equal((await request("?workspaceId=" + uuid())).status, 403)
    for (const relation of ["horus_workspace_revisions", "horus_execution_traces", "horus_circuits"]) {
      const rows = await execute(otherActor, tx => tx.query("select * from qal." + relation))
      assert.equal(rows.rowCount, 0)
    }
    for (const change of ["delete from", "truncate"]) {
      await assert.rejects(sql(change + " qal.horus_workspace_revisions"), { code: "42501" })
    }
    await assert.rejects(sql("update qal.horus_workspace_revisions set title='bad'"), { code: "42501" })
    const forged = changes => sql(`insert into qal.horus_workspace_revisions
      (owner_id,org_id,workspace_id,project_id,revision,request_key,updated_at,title,
       project_jcs,project_sha256,entry_sha256,previous_entry_sha256,trace_jcs,trace_sha256,
       trace_sequence,trace_entry_sha256,previous_trace_entry_sha256)
      select owner_id,org_id,workspace_id,project_id,4,gen_random_uuid(),updated_at,title,
       project_jcs,project_sha256,entry_sha256,entry_sha256,${changes},trace_sha256,
       3,trace_entry_sha256,trace_entry_sha256 from qal.horus_workspace_revisions where revision=3`)
    await assert.rejects(forged("replace(trace_jcs,'[SIM]','[QPU]')"), /invalid workspace observation/)
    await assert.rejects(forged("jsonb_set(trace_jcs::jsonb,'{shots}','17')::text"), /inconsistent shot count/)
    await assert.rejects(forged("jsonb_set(trace_jcs::jsonb,'{counts,0}','-1')::text"), /invalid workspace counts/)
    await assert.rejects(forged("trace_jcs"), /invalid trace link/)
  })

  await t.test("Workbench client verifies real saved rows, history and conflicts", async subtest => {
    const client = await import("../lib/horus/studio-history.ts")
    subtest.mock.method(globalThis, "fetch", async (path, options) => {
      const parsed = new URL(path, origin)
      assert.equal(parsed.origin, origin)
      assert.equal(parsed.pathname, "/api/horus/workspaces")
      return request(parsed.search, { ...options, headers: { ...options.headers, origin } })
    })
    const scope = { owner, orgId, workspaceId }
    const fresh = { ...project, id: uuid() }
    const first = await client.saveRevision(scope, fresh, null, uuid(), trace)
    const second = await client.saveRevision(scope, { ...fresh, title: "Renamed" }, first, uuid())
    await assert.rejects(client.saveRevision(scope, fresh, first, uuid()), client.StudioConflict)
    const history = await client.listHistory("workspace", scope, fresh.id)
    assert.deepEqual(history.rows.map(r => r.revision), [2, 1])
    assert.deepEqual((await client.readRevision(history, history.rows[0])).head, second)
    assert.deepEqual(await client.readRevision(history, history.rows[1]), { project: fresh, head: first })
  })

  await t.test("membership downgrade and revocation also defeat a stale principal", async () => {
    await admin.query("update qal.horus_memberships set role='viewer' where user_id=$1", [owner])
    assert.equal((await save(3)).status, 403)
    const stale = { actor, owner, orgId, workspaceId, role: "admin" }
    const { saveRevision, revisionContent } = await import("../lib/neon/horus-revisions.ts")
    const content = revisionContent({ ...project, id: uuid() })
    const staleWrite = () => execute(actor, tx => saveRevision(tx, stale, 0, uuid(), content))
    await assert.rejects(staleWrite(), { code: "42501" })
    assert.equal((await request(id)).status, 200)
    await admin.query("delete from qal.horus_memberships where user_id=$1", [owner])
    assert.equal((await request(id)).status, 403)
    await assert.rejects(staleWrite(), { code: "42501" })
    assert.equal((await sql("select * from qal.horus_workspace_revisions")).rowCount, 0)
  })

  await t.test("Neon migration verifies the bound subject before admitting the workspace or its vault", async () => {
    await admin.query(readFileSync(new URL("../db/migrations/004_horus_import.sql", import.meta.url), "utf8"))
    const email = "bound@example.invalid"
    await admin.query('insert into neon_auth."user"(id,email,"emailVerified") values ($1,$2,false)', [owner,email])
    await admin.query("insert into qal_transition.subjects values ($1,$2,$3,now(),null)", [uuid(),owner,sha256Hex(email)])
    await admin.query("insert into qal.horus_memberships(user_id,org_id,workspace_id,role) values($1,$2,$3,'admin')",
      [owner,orgId,workspaceId])
    const sample = "v1:" + "aa".repeat(12) + ":" + "bb".repeat(16) + ":ff"
    await admin.query("insert into qal_transition.provider_vault values($1,$2,$3,'ibm_quantum',$4,null,null)",
      [owner,orgId,workspaceId,sample])
    const subject = async () => (await sql("select qal.horus_login_subject($1) as id",[email])).rows[0].id
    const keys = async (org = orgId) => (await sql("select * from qal.horus_backend_credentials($1,$2)",[org,workspaceId])).rows
    await assert.rejects(sql("select * from qal_transition.provider_vault"), {code:"42501"})
    assert.equal(await subject(),owner)
    assert.deepEqual(await keys(),[])
    await assert.rejects(identify(owner)(null, {}), /FORBIDDEN/)
    await admin.query('update neon_auth."user" set "emailVerified"=true where id=$1',[owner])
    assert.equal((await identify(owner)(null, {})).role, "admin")
    assert.deepEqual(await keys(),[{provider:"ibm_quantum",encrypted_access_token:sample}])
    assert.deepEqual(await keys(uuid()),[])
    await admin.query("update qal_transition.provider_vault set revoked_at=now()")
    assert.deepEqual(await keys(),[])
    await admin.query('update neon_auth."user" set email=$1 where id=$2',["changed@example.invalid",owner])
    assert.equal(await subject(),null)
    await assert.rejects(identify(owner)(null, {}), /FORBIDDEN/)
    assert.equal((await sql("select * from qal.horus_workspace_revisions")).rowCount,0)
  })
})
