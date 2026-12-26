import assert from "node:assert/strict"
import { test } from "node:test"
import { neonAuditRows } from "../lib/neon/audit-export.ts"

const org = crypto.randomUUID()
const userId = crypto.randomUUID()
const as = role => ({ userId, memberships: { [org]: role } })
const window = { from: "2026-11-01T00:00:00Z", to: "2026-11-30T23:59:59Z" }
const mock = (rows, inspect) => async (actor, work) => work({ query: async (sql, values) => {
  inspect?.(actor, sql, values)
  return { rows }
} })

test("Neon audit exports reject non-admins, wrong tenants and invalid windows before querying", async () => {
  const noRead = () => assert.fail("unauthorized read")
  for (const role of ["viewer", "member", "operator"]) {
    await assert.rejects(neonAuditRows(as(role), org, window, noRead), /FORBIDDEN/)
  }
  await assert.rejects(neonAuditRows(as("owner"), crypto.randomUUID(), window, noRead), /FORBIDDEN/)
  await assert.rejects(neonAuditRows(as("admin"), org, { from: window.to, to: window.from }, noRead), /INVALID_WINDOW/)
})

test("Neon audit export rechecks live membership, SSO and eligibility in the same statement", async () => {
  const exec = mock([], (_, sql) => {
    assert.match(sql, /m\.user_id = qal\.actor\(\) and m\.role in \('owner', 'admin'\)/)
    assert.match(sql, /o\.sso_enforced = false and qal\.horus_eligible\(\)/)
    assert.match(sql, /where o\.id = \$1/)
    assert.equal(sql.match(/org_id = o\.id/g)?.length, 7)
    assert.doesNotMatch(sql, /encrypted_|metadata|config|args|stdout|stderr|select \*/i)
  })
  await assert.rejects(neonAuditRows(as("owner"), org, window, exec), /FORBIDDEN/)
})

test("Neon audit exposes bounded metadata with explicit range and retains legacy limits", async () => {
  const rows = [{ runs: [{ id: "cli" }], events: [{ id: "event" }], vault: [{ id: "metadata" }], verified: [{id:"verified"}], deposits: [{id:"deposit"}], dispositions: [{id:"disposition"}] }]
  const exported = await neonAuditRows(as("admin"), org.toUpperCase(), window, mock(rows, (actor, sql, values) => {
    assert.deepEqual(actor, as("admin"))
    assert.deepEqual(values, [org, window.from, window.to, 500, 100])
    assert.equal(sql.match(/>= \$2/g)?.length, 6)
    assert.equal(sql.match(/<= \$3/g)?.length, 6)
  }))
  assert.deepEqual(exported.verRes.data, rows[0].verified)
  assert.deepEqual(exported.zenRes.data, rows[0].deposits)
  assert.deepEqual(exported.dispRes.data, rows[0].dispositions)
  assert.deepEqual(exported.runsRes.data, rows[0].runs)
  assert.deepEqual(exported.auditRes.data, rows[0].events)
  assert.deepEqual(exported.vaultRes.data, rows[0].vault)
  await neonAuditRows(as("owner"), org, null, mock([{ runs: [], events: [], vault: [] }], (_, __, values) => {
    assert.deepEqual(values, [org, null, null, 200, 0])
  }))
})
