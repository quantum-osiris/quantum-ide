import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import {
  appendAudit, neonAuditLog, neonCreateOrganization, neonOrganization, neonPrincipal, neonSsoPolicyForDomain,
  neonUpdateGovernance, neonWorkspace,
} from "../lib/neon/orgs.ts"
import { enforceOrgSsoPolicy } from "../lib/osiris/sso-enforcement.ts"

const me = crypto.randomUUID()
const orgA = crypto.randomUUID()
const orgB = crypto.randomUUID()

// A stand-in for transact(): records the principal and every statement, and
// answers from a small table of canned rows.
function fakeDb(answer = () => []) {
  const calls = []
  const exec = async (actor, operation) => operation({
    query: async (sql, params = []) => {
      calls.push({ actor, sql: sql.replace(/\s+/g, " ").trim(), params })
      return { rows: answer(sql, params) }
    },
  })
  return { calls, exec }
}

test("principal is built only from the signed-in user's own membership rows", async () => {
  const db = fakeDb(() => [
    { org_id: orgA, role: "owner" }, { org_id: orgB, role: "viewer" }, { org_id: "bad", role: "owner" },
    { org_id: crypto.randomUUID(), role: "superuser" },
  ])
  const actor = await neonPrincipal(me, undefined, false, db.exec)
  assert.deepEqual(actor, { userId: me, memberships: { [orgA]: "owner", [orgB]: "viewer" } })
  assert.match(db.calls[0].sql, /where user_id = qal\.actor\(\)/)
  assert.deepEqual(db.calls[0].actor, { userId: me, memberships: {} })
})

test("writes drop viewers, and asking for another organization is refused", async () => {
  const db = fakeDb(() => [{ org_id: orgB, role: "viewer" }])
  await assert.rejects(neonPrincipal(me, orgB, true, db.exec), /FORBIDDEN/)
  const none = fakeDb(() => [])
  await assert.rejects(neonPrincipal(me, orgA, false, none.exec), /FORBIDDEN/)
  await assert.rejects(neonPrincipal("not-a-uuid", undefined, false, none.exec), /INVALID_ID/)
  assert.equal(none.calls.length, 1)
})

test("organization and audit reads need a membership in that organization", async () => {
  const actor = { userId: me, memberships: { [orgA]: "member" } }
  const db = fakeDb(() => [{ id: orgA, slug: "a-org" }])
  await assert.rejects(neonOrganization(actor, orgB, db.exec), /FORBIDDEN/)
  await assert.rejects(neonAuditLog(actor, orgB, 10, db.exec), /FORBIDDEN/)
  assert.equal(db.calls.length, 0)
  assert.equal((await neonOrganization(actor, orgA, db.exec)).slug, "a-org")
  await neonAuditLog(actor, orgA, 10_000, db.exec)
  assert.equal(db.calls.at(-1).params[1], 500)
})

test("governance changes need owner or admin and write their audit entry in the same transaction", async () => {
  const member = { userId: me, memberships: { [orgA]: "member" } }
  const db = fakeDb(sql => sql.includes("update qal.organizations")
    ? [{ id: orgA, sso_enforced: false, retention_days: 90 }] : [])
  const audit = () => ({ event_type: "org.governance_updated", resource_type: "organization", governance_tier: 2 })
  await assert.rejects(neonUpdateGovernance(member, orgA, { retention_days: 90 }, audit, db.exec), /FORBIDDEN/)
  assert.equal(db.calls.length, 0)

  const admin = { userId: me, memberships: { [orgA]: "admin" } }
  await assert.rejects(neonUpdateGovernance(admin, orgA, {}, audit, db.exec), /NO_CHANGES/)
  await neonUpdateGovernance(admin, orgA, { retention_days: 90 }, audit, db.exec)
  assert.equal(db.calls.length, 2)
  assert.match(db.calls[0].sql, /^update qal\.organizations set retention_days = \$2, updated_at = now\(\) where id = \$1/)
  assert.match(db.calls[1].sql, /insert into qal\.org_audit_logs .* values \(\$1, qal\.actor\(\)/)
})

test("enforcing SSO without a provider rolls the change back", async () => {
  const admin = { userId: me, memberships: { [orgA]: "owner" } }
  const db = fakeDb(sql => sql.includes("update") ? [{ id: orgA, sso_enforced: true, sso_provider_domain: null }] : [])
  await assert.rejects(
    neonUpdateGovernance(admin, orgA, { sso_enforced: true }, () => ({}), db.exec), /SSO_PROVIDER_REQUIRED/)
  assert.ok(!db.calls.some(c => c.sql.includes("org_audit_logs")))
})

test("audit entries are refused for viewers and never take an actor from the caller", async () => {
  const calls = []
  const tx = { query: async (sql, params) => { calls.push({ sql, params }); return { rows: [] } } }
  await assert.rejects(appendAudit(tx, { userId: me, memberships: { [orgA]: "viewer" } }, orgA,
    { event_type: "x.y", resource_type: "thing" }), /FORBIDDEN/)
  await appendAudit(tx, { userId: me, memberships: { [orgA]: "operator" } }, orgA,
    { event_type: "x.y", resource_type: "thing", metadata: { actor_id: "spoofed" } })
  assert.equal(calls.length, 1)
  assert.match(calls[0].sql, /qal\.actor\(\)/)
  assert.ok(!calls[0].params.includes(me))
})

test("workspace lookup is scoped to the organization", async () => {
  const actor = { userId: me, memberships: { [orgA]: "member" } }
  const db = fakeDb(() => [])
  await assert.rejects(neonWorkspace(actor, orgA, crypto.randomUUID(), db.exec), /WORKSPACE_NOT_FOUND/)
  assert.match(db.calls[0].sql, /where org_id = \$1 and/)
})

test("SSO lookup and organization creation validate input before touching the database", async () => {
  const db = fakeDb(() => [{ sso_enforced: true, sso_provider_domain: "corp.example" }])
  assert.equal(await neonSsoPolicyForDomain("bad domain!", db.exec), null)
  assert.equal((await neonSsoPolicyForDomain(" Corp.Example ", db.exec)).sso_provider_domain, "corp.example")
  assert.deepEqual(db.calls[0].params, ["corp.example"])
  await assert.rejects(neonCreateOrganization(me, { slug: "A", name: "x", workspaceName: "y" }, db.exec), /INVALID_SLUG/)
  await assert.rejects(neonCreateOrganization(me, { slug: "lab-one", name: " ", workspaceName: "y" }, db.exec), /INVALID_NAME/)
})

test("an SSO-enforcing organization refuses an emailed-code Neon session", () => {
  assert.equal(enforceOrgSsoPolicy({ ssoEnforced: false, ssoProviderDomain: null, ssoIdpMetadataUrl: null }), null)
  assert.equal(enforceOrgSsoPolicy({ ssoEnforced: true, ssoProviderDomain: "corp.example", ssoIdpMetadataUrl: null })?.error_code,
    "SSO_REQUIRED")
})

test("migration 005 forces row-level security and never lets the app role change quotas or the audit log", () => {
  const sql = readFileSync(new URL("../db/migrations/005_identity_orgs.sql", import.meta.url), "utf8")
  for (const table of ["organizations", "organization_members", "workspaces", "org_audit_logs"]) {
    assert.match(sql, new RegExp(`'qal\\.${table}'`))
  }
  assert.match(sql, /force row level security/)
  const orgUpdate = sql.match(/grant update \(([^)]*)\)\s+on qal\.organizations to qal_app/)[1]
  for (const column of ["monthly_shot_quota", "monthly_token_quota", "plan_tier", "billing_status", "stripe_customer_id", "created_by"]) {
    assert.ok(!orgUpdate.includes(column), column)
  }
  assert.match(sql, /grant select, insert on qal\.org_audit_logs to qal_app;/)
  assert.ok(!/grant[^;]*(update|delete)[^;]*on qal\.org_audit_logs/i.test(sql))
  assert.match(sql, /immutable before update or delete or truncate on qal\.org_audit_logs/)
  assert.match(sql, /actor_id = qal\.actor\(\)/)
  assert.match(sql, /role <> 'owner' or qal\.role_in\(org_id\) = 'owner'/)
  assert.match(sql, /as restrictive for select to qal_app\s+using \(qal\.horus_eligible\(\)\)/)
})
