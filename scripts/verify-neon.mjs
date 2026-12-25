// Destructive fixture tests are limited to an explicit loopback cluster or a dedicated Neon test database.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { appPool, transact } from "../lib/neon/database.ts"
import { listProjects, saveProject } from "../lib/neon/projects.ts"
import { readReceipts, recordReceipt } from "../lib/neon/receipts.ts"
import { researchStore } from "../lib/neon/research.ts"
import { jcsCanonicalize, jcsSha256Hex } from "../lib/osiris/jcs.ts"
import { GENESIS_PREV_HASH } from "../lib/osiris/evidence-ledger.ts"
import { dispatchResearchProjectsPost } from "../lib/projects/research-projects-handler.ts"

const url = new URL(process.env.NEON_DATABASE_URL)
const local = process.env.QAL_LOCAL_PG_TEST === "1" && url.hostname === "127.0.0.1"
if (!local) {
  assert.match(url.pathname, /^\/qal_test_[a-z0-9_]{6,48}$/)
  assert.match(url.hostname, /^ep-[-a-z0-9]+-pooler\.[a-z0-9.-]+\.neon\.tech$/)
  assert.equal(process.env.NEON_TEST_ENDPOINT, url.hostname.split(".")[0].replace(/-pooler$/, ""))
}
const org = randomUUID(),
  other = randomUUID(),
  ws = randomUUID()
const user = (id, role) => ({ userId: randomUUID(), memberships: { [id]: role } })
const owner = user(org, "owner"),
  foreign = user(other, "admin"),
  reader = user(org, "viewer")
const run = (op, who = owner) => transact(who, op)
const source =
  'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nx q[0];\nc[0] = measure q[0];\nc[1] = measure q[1];\n'
const create = {
  action: "create",
  orgId: org,
  workspaceId: ws,
  fields: {
    name: "Asymmetric control",
    description: "Synthetic",
    language: "openqasm3",
    source_code: source,
    compiled_qasm: source,
  },
}
const ok = []
function pass(s) {
  ok.push(s)
}
try {
  const db = appPool()
  await run(async (tx) => {
    const state = (
      await tx.query(`select current_user as who, count(*)::integer as n from pg_class
      where oid=any(array['qal.projects','qal.project_revisions','qal.project_sync','qal.requests',
        'qal.audit_receipts','qal.execution_receipts','public.project_runs','public.project_artifacts',
        'public.project_paper_drafts','public.research_projects']::regclass[]) and row_security_active(oid) and relforcerowsecurity`)
    ).rows[0]
    assert.deepEqual(state, { who: "qal_app", n: 10 })
  })
  pass("forced RLS active on all ten tables")
  const key = randomUUID()
  const copies = await Promise.all(
    Array.from({ length: 6 }, () => run((tx) => saveProject(tx, owner, create, key))),
  )
  const original = copies[0]
  assert.equal(new Set(copies.map((p) => p.id)).size, 1)
  await assert.rejects(
    run((tx) => saveProject(tx, owner, { ...create, fields: { ...create.fields, name: "changed" } }, key)),
    /IDEMPOTENCY_CONFLICT/,
  )
  pass("six concurrent creates converge and different-body reuse fails")
  const update = { action: "update", id: original.id, expectedRevision: 1, fields: { name: "new" } }
  const changed = await run((tx) => saveProject(tx, owner, update))
  assert.equal(changed.revision, 2)
  await assert.rejects(
    run((tx) => saveProject(tx, owner, update)),
    /REVISION_CONFLICT/,
  )
  assert.equal((await run((tx) => listProjects(tx, org), reader))[0].name, "new")
  pass("revision check and read-only access")
  await assert.rejects(
    run((tx) => saveProject(tx, reader, create), reader),
    { code: "42501" },
  )
  await assert.rejects(
    run((tx) => saveProject(tx, foreign, create), foreign),
    { code: "42501" },
  )
  assert.equal((await run((tx) => listProjects(tx, org), foreign)).length, 0)
  await assert.rejects(
    run((tx) =>
      saveProject(tx, owner, { ...create, fields: { ...create.fields, source_code: "é".repeat(33000) } }),
    ),
    { code: "23514" },
  )
  pass("cross-tenant reads, writes, viewer insert and oversized UTF-8 denied")
  const alternating = await Promise.all(
    Array.from({ length: 36 }, (_, i) => run((tx) => listProjects(tx, org), i % 2 ? foreign : owner)),
  )
  alternating.forEach((rows, i) => assert.equal(rows.length, i % 2 ? 0 : 1))
  const clean = await db.query(
    "select current_user as who, nullif(current_setting('qal.actor',true),'') as actor",
  )
  assert.equal(clean.rows[0].actor, null)
  assert.notEqual(clean.rows[0].who, "qal_app")
  pass("36 interleaved requests leave no actor or role on reused connections")
  const rollback = await run(async (tx) => {
    await saveProject(tx, owner, create)
    return new Response(null, { status: 422 })
  })
  assert.equal(rollback.status, 422)
  assert.equal((await run((tx) => listProjects(tx, org))).length, 1)
  pass("returned error aborts transaction")
  const research = await run((tx) =>
    researchStore(tx, owner).createProject({
      orgId: org,
      workspaceId: ws,
      title: "Isolated lab",
      createdBy: owner.userId,
    }),
  )
  const projectId = research.projectId
  const input = { orgId: org, projectId, source, shots: 128, seed: 42, recordedBy: owner.userId }
  await assert.rejects(
    run(async (tx) => {
      await researchStore(tx, owner).simulateAndRecordProjectRun(input)
      throw new Error("rollback-fault")
    }),
    /rollback-fault/,
  )
  const count = (table) =>
    run(
      async (tx) =>
        (await tx.query("select count(*)::int as n from " + table + " where org_id=$1", [org])).rows[0].n,
    )
  for (const table of ["project_runs", "project_artifacts", "qal.audit_receipts"])
    assert.equal(await count(table), 0)
  pass("run, artifacts and ledger rolled back on injected failure")
  const post = async () =>
    run((tx) =>
      dispatchResearchProjectsPost(
        new Request("https://test.invalid/api/osiris/research-projects", {
          method: "POST",
          body: JSON.stringify({
            action: "run.simulate",
            orgId: org,
            projectId,
            source,
            shots: 128,
            seed: 42,
          }),
        }),
        {
          store: researchStore(tx, owner),
          resolveAuth: async () => ({
            status: "authenticated",
            actor: {
              userId: owner.userId,
              defaultOrgId: org,
              isMemberOfOrg: async (id) => id === org,
            },
          }),
        },
      ),
    )
  const response = await post()
  const body = await response.json()
  assert.equal(response.status, 201, body.error_code)
  assert.equal(body.run.hardware, false)
  const repeats = await Promise.all(
    Array.from({ length: 8 }, () => run((tx) => researchStore(tx, owner).simulateAndRecordProjectRun(input))),
  )
  for (const x of repeats) assert.equal(x.outputCounts["01"], 128)
  const chain = await run(
    async (tx) =>
      (await tx.query("select * from qal.audit_receipts where org_id=$1 order by seq", [org])).rows,
  )
  assert.equal(chain.length, 9)
  assert.equal(await count("project_runs"), 9)
  assert.ok((await count("project_artifacts")) >= 9)
  for (const [i, row] of chain.entries()) {
    const payload = JSON.parse(row.rfc8785_jcs)
    assert.equal(payload.seq, i + 1)
    assert.equal(payload.prev_receipt_sha256, chain[i - 1]?.receipt_sha256 ?? null)
    assert.equal(jcsCanonicalize(payload), row.rfc8785_jcs)
    assert.equal(jcsSha256Hex(payload), row.receipt_sha256)
  }
  pass("research dispatcher and 8 concurrent appends produce a contiguous JCS chain")
  await assert.rejects(
    run((tx) => tx.query("delete from qal.audit_receipts where org_id=$1", [org])),
    { code: "42501" },
  )
  await assert.rejects(
    run((tx) => tx.query("update qal.audit_receipts set seq=seq where org_id=$1", [org])),
    { code: "42501" },
  )
  await assert.rejects(
    run((tx) =>
      tx.query("insert into qal.audit_receipts select * from qal.audit_receipts where org_id=$1 and seq=1", [
        org,
      ]),
    ),
    { code: "23514" },
  )
  pass("receipt update, delete and stale parent denied")
  const data = {
    orgId: org,
    workspaceId: ws,
    nodeId: "node-local",
    receiptId: randomUUID(),
    ledgerSequence: 0,
    previousEntrySha256: GENESIS_PREV_HASH,
    signatureStatus: "UNSIGNED",
    evidenceClass: "SIMULATED",
    capsuleSha256: "a".repeat(64),
    sourceSha256: "b".repeat(64),
    qasmSha256: "c".repeat(64),
    outputSha256: "d".repeat(64),
    entrySha256: "e".repeat(64),
    receiptJson: { hardware: false, label: "fixture" },
  }
  data.receiptSha256 = jcsSha256Hex(data.receiptJson)
  assert.equal(await run((tx) => recordReceipt(tx, data)), "INSERTED")
  assert.equal(await run((tx) => recordReceipt(tx, data)), "IDEMPOTENT_REPLAY")
  await assert.rejects(
    run((tx) => recordReceipt(tx, { ...data, nodeId: "other" })),
    /CONFLICT_TAMPER/,
  )
  await assert.rejects(
    run((tx) => recordReceipt(tx, { ...data, receiptId: randomUUID(), ledgerSequence: 2 })),
    /STALE_LEDGER_HEAD/,
  )
  assert.equal((await run((tx) => readReceipts(tx, org), foreign)).length, 0)
  assert.equal((await run((tx) => readReceipts(tx, org)))[0].receipt_sha256, data.receiptSha256)
  pass("execution receipt replay, conflict, continuity, and tenant isolation")
  await run((tx) => saveProject(tx, owner, { action: "update", id: original.id, fields: { archived: true } }))
  assert.equal((await run((tx) => listProjects(tx, org))).length, 0)
  pass("archive removes the item from the editor listing")
  console.log(
    JSON.stringify(
      { target: local ? "loopback-postgresql" : "neon-test", checks: ok, passed: ok.length },
      null,
      2,
    ),
  )
} finally {
  await appPool().end()
}
