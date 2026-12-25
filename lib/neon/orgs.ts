// Organizations, members, workspaces and the audit log on Neon (migration 005).
// Every query runs inside transact() as qal_app, so row-level security limits
// it to the signed-in principal. The explicit filters below are a second check.
import { StorageError, transact, type Principal, type SqlClient } from "./database.ts"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const ROLES = ["owner", "admin", "operator", "member", "viewer"] as const
export type Role = (typeof ROLES)[number]
const WRITERS: readonly string[] = ["owner", "admin", "operator", "member"]
const NO_MEMBERSHIPS = (userId: string): Principal => ({ userId, memberships: {} })

type Run = <T>(actor: Principal, operation: (tx: SqlClient) => Promise<T>) => Promise<T>
const run: Run = (actor, operation) => transact(actor, operation)

function id(value: unknown, code = "INVALID_ID"): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new StorageError(code, 400)
  return value.toLowerCase()
}

/** The signed-in user's memberships, optionally limited to one organization. */
export async function neonPrincipal(
  userId: string, org?: string, write = false, exec: Run = run,
): Promise<Principal> {
  const me = id(userId)
  const only = org === undefined ? null : id(org)
  const rows = await exec(NO_MEMBERSHIPS(me), async tx => (await tx.query(
    `select org_id, role from qal.organization_members
      where user_id = qal.actor() and ($1::uuid is null or org_id = $1) order by joined_at, org_id`,
    [only],
  )).rows)
  const memberships: Record<string, string> = {}
  for (const row of rows) {
    const orgId = String(row.org_id).toLowerCase()
    if (!UUID.test(orgId) || !ROLES.includes(row.role)) continue
    if (write && !WRITERS.includes(row.role)) continue
    memberships[orgId] = row.role
  }
  if (!Object.keys(memberships).length || (only && !memberships[only])) throw new StorageError("FORBIDDEN", 403)
  return { userId: me, memberships }
}

/** The organization's first workspace, or the named one if it belongs to it. */
export async function neonWorkspace(actor: Principal, org: string, workspaceId?: string, exec: Run = run) {
  const orgId = id(org)
  const wanted = workspaceId === undefined ? null : id(workspaceId)
  const rows = await exec(actor, async tx => (await tx.query(
    `select id from qal.workspaces where org_id = $1 and ($2::uuid is null or id = $2)
      order by created_at, id limit 1`,
    [orgId, wanted],
  )).rows)
  if (!rows[0]) throw new StorageError("WORKSPACE_NOT_FOUND", 404)
  return String(rows[0].id)
}

export interface OrganizationRecord {
  id: string
  slug: string
  name: string
  plan_tier: string
  monthly_shot_quota: number
  monthly_token_quota: number
  billing_status: string
  stripe_customer_id: string | null
  sso_enforced: boolean
  sso_provider_domain: string | null
  sso_idp_metadata_url: string | null
  retention_days: number
  updated_at: string
}

const ORG_COLUMNS = `id, slug, name, plan_tier, monthly_shot_quota, monthly_token_quota, billing_status,
  stripe_customer_id, sso_enforced, sso_provider_domain, sso_idp_metadata_url, retention_days, updated_at`

export async function neonOrganization(actor: Principal, org: string, exec: Run = run) {
  const orgId = id(org)
  if (!actor.memberships[orgId]) throw new StorageError("FORBIDDEN", 403)
  const rows = await exec(actor, async tx => (await tx.query(
    `select ${ORG_COLUMNS} from qal.organizations where id = $1`, [orgId],
  )).rows)
  if (!rows[0]) throw new StorageError("ORGANIZATION_NOT_FOUND", 404)
  return rows[0] as OrganizationRecord
}

export interface GovernanceChange {
  sso_enforced?: boolean
  sso_provider_domain?: string | null
  sso_idp_metadata_url?: string | null
  retention_days?: number
}

/** Owners and admins only. Writes the change and its audit entry together. */
export async function neonUpdateGovernance(
  actor: Principal, org: string, change: GovernanceChange,
  audit: (updated: OrganizationRecord) => AuditEntry, exec: Run = run,
) {
  const orgId = id(org)
  const role = actor.memberships[orgId]
  if (role !== "owner" && role !== "admin") throw new StorageError("FORBIDDEN", 403)
  const allowed = ["sso_enforced", "sso_provider_domain", "sso_idp_metadata_url", "retention_days"] as const
  const keys = allowed.filter(key => change[key] !== undefined)
  if (!keys.length) throw new StorageError("NO_CHANGES", 400)
  const sets = keys.map((key, i) => `${key} = $${i + 2}`).join(", ")
  return exec(actor, async tx => {
    const { rows } = await tx.query(
      `update qal.organizations set ${sets}, updated_at = now() where id = $1 returning ${ORG_COLUMNS}`,
      [orgId, ...keys.map(key => change[key])],
    )
    if (!rows[0]) throw new StorageError("FORBIDDEN", 403)
    const updated = rows[0] as OrganizationRecord
    if (updated.sso_enforced && !updated.sso_provider_domain && !updated.sso_idp_metadata_url) {
      throw new StorageError("SSO_PROVIDER_REQUIRED", 400)
    }
    await appendAudit(tx, actor, orgId, audit(updated))
    return updated
  })
}

export interface AuditEntry {
  event_type: string
  resource_type: string
  resource_id?: string | null
  governance_tier?: 1 | 2 | 3 | null
  summary?: string
  metadata?: Record<string, unknown>
}

/** Appends as the signed-in user; the database refuses any other actor. */
export async function appendAudit(tx: SqlClient, actor: Principal, org: string, entry: AuditEntry) {
  const orgId = id(org)
  if (!WRITERS.includes(actor.memberships[orgId] ?? "")) throw new StorageError("FORBIDDEN", 403)
  await tx.query(
    `insert into qal.org_audit_logs (org_id, actor_id, event_type, resource_type, resource_id,
      governance_tier, summary, metadata) values ($1, qal.actor(), $2, $3, $4, $5, $6, $7::jsonb)`,
    [orgId, entry.event_type, entry.resource_type, entry.resource_id ?? null, entry.governance_tier ?? null,
      entry.summary ?? "", JSON.stringify(entry.metadata ?? {})],
  )
}

export async function neonAuditLog(actor: Principal, org: string, limit = 100, exec: Run = run) {
  const orgId = id(org)
  if (!actor.memberships[orgId]) throw new StorageError("FORBIDDEN", 403)
  const bounded = Math.max(1, Math.min(500, Math.trunc(limit) || 100))
  return exec(actor, async tx => (await tx.query(
    `select id, actor_id, event_type, resource_type, resource_id, governance_tier, summary, metadata, created_at
      from qal.org_audit_logs where org_id = $1 order by created_at desc, id limit $2`,
    [orgId, bounded],
  )).rows)
}

/** For the sign-in page: whether an email domain must use SSO. No session needed. */
export async function neonSsoPolicyForDomain(domain: string, exec: Run = run) {
  const clean = domain.trim().toLowerCase()
  if (!/^[a-z0-9.-]{3,253}$/.test(clean)) return null
  const anonymous = NO_MEMBERSHIPS("00000000-0000-0000-0000-000000000000")
  const rows = await exec(anonymous, async tx => (await tx.query(
    "select sso_enforced, sso_provider_domain, sso_idp_metadata_url from qal.sso_policy_for_domain($1)", [clean],
  )).rows)
  return rows[0] ?? null
}

/** First organization for an account with none, created by a single database function. */
export async function neonCreateOrganization(
  userId: string, input: { slug: string, name: string, workspaceName: string }, exec: Run = run,
) {
  const me = id(userId)
  if (!/^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/.test(input.slug)) throw new StorageError("INVALID_SLUG", 400)
  for (const value of [input.name, input.workspaceName]) {
    if (typeof value !== "string" || value.trim().length < 1 || value.length > 120) {
      throw new StorageError("INVALID_NAME", 400)
    }
  }
  const rows = await exec(NO_MEMBERSHIPS(me), async tx => (await tx.query(
    "select org_id, workspace_id from qal.create_organization($1, $2, $3)",
    [input.slug, input.name.trim(), input.workspaceName.trim()],
  )).rows)
  if (!rows[0]) throw new StorageError("ORGANIZATION_NOT_CREATED")
  return { orgId: String(rows[0].org_id), workspaceId: String(rows[0].workspace_id) }
}
