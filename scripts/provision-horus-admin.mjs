// Operator CLI only. See docs/HORUS_WORKSPACES.md. Never import from an HTTP route.
import { pathToFileURL } from "node:url"
import { Client } from "pg"
import { pgConfig } from "../lib/neon/database.ts"

class ProvisionError extends Error {}
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/

function validateTarget({ userId, email, orgId, workspaceId }) {
  if (![userId, orgId, workspaceId].every(id => typeof id === "string" && uuid.test(id)
      && id !== "00000000-0000-0000-0000-000000000000")
      || typeof email !== "string" || email.length > 320 || !/^[^\s@]+@[^\s@]+$/.test(email)) {
    throw new ProvisionError("INVALID_ACCOUNT_OR_SCOPE")
  }
}

export function adminConfig(env, args) {
  if (env.VERCEL || args.some(arg => !["--check", "--apply", "--initialize-workspace"].includes(arg))
      || new Set(args).size !== args.length || (args.includes("--check") && args.includes("--apply"))) {
    throw new ProvisionError("INVALID_INVOCATION")
  }
  const target = {
    userId: env.HORUS_ADMIN_USER_ID, email: env.HORUS_ADMIN_EMAIL,
    orgId: env.HORUS_ADMIN_ORG_ID, workspaceId: env.HORUS_ADMIN_WORKSPACE_ID,
  }
  validateTarget(target)
  const connection = pgConfig(env.HORUS_ADMIN_DIRECT_URL, false, true)
  if (connection.host !== env.HORUS_ADMIN_HOST || connection.database !== env.HORUS_ADMIN_DATABASE
      || connection.port !== 5432 || ["qal_app", "qal_import"].includes(connection.user)) {
    throw new ProvisionError("INVALID_DATABASE_TARGET")
  }
  return { connection, target, apply: args.includes("--apply"), initialize: args.includes("--initialize-workspace") }
}

export async function provisionAdmin(client, { target, apply = false, initialize = false }) {
  validateTarget(target)
  const { userId, email, orgId, workspaceId } = target
  await client.query(apply === true ? "begin isolation level serializable" : "begin isolation level serializable read only")
  try {
    await client.query("set local search_path=pg_catalog; set local lock_timeout='3s'; set local statement_timeout='8s'")
    // The table owner has the provisioning policy from migration 003. A login
    // that sees only its own membership or only part of Auth cannot run this.
    const policy = (await client.query(`select current_user=pg_get_userbyid(relowner)
      and current_user not in ('qal_app','qal_import')
      and not row_security_active('neon_auth."user"'::regclass) as authorized
      from pg_class where oid='qal.horus_memberships'::regclass`)).rows[0]
    if (policy?.authorized !== true) throw new ProvisionError("PROVISIONING_ROLE_REQUIRED")
    if (apply === true) await client.query("lock table qal.horus_memberships in share row exclusive mode")

    // OR finds collisions as well as mismatches. Exactly one row must match
    // BOTH selectors, have a verified email, and be eligible for sign-in.
    const candidates = (await client.query(`select id=$1::uuid and lower(email)=lower($2)
      and "emailVerified" is true and coalesce(to_jsonb(u)->>'banned','false')='false' as eligible
      from neon_auth."user" u where id=$1::uuid or lower(btrim(email))=lower($2) limit 2`,
      [userId, email])).rows
    if (candidates.length !== 1 || candidates[0].eligible !== true) {
      throw new ProvisionError("NO_UNIQUE_VERIFIED_ACCOUNT")
    }
    const scope = (await client.query(`select count(*)=0 as missing,
      bool_and(org_id=$2::uuid) as matches, max(role) filter(where user_id=$3::uuid) as role
      from qal.horus_memberships where workspace_id=$1::uuid`, [workspaceId, orgId, userId])).rows[0]
    if (!scope || (!scope.missing && scope.matches !== true)) throw new ProvisionError("WORKSPACE_SCOPE_CONFLICT")
    if (scope.missing && initialize !== true) throw new ProvisionError("WORKSPACE_NOT_FOUND")
    const existing = scope.role === "admin" || scope.role === "owner"
    if (initialize === true && !scope.missing && !existing) throw new ProvisionError("WORKSPACE_ALREADY_EXISTS")

    if (existing || apply !== true) {
      await client.query("rollback")
      if (existing) return scope.role === "owner" ? "OWNER_RETAINED" : "ALREADY_ADMIN"
      return scope.role ? "WOULD_PROMOTE_MEMBER" : "WOULD_ADD_ADMIN"
    }
    const result = await client.query(`insert into qal.horus_memberships as membership
      (user_id,org_id,workspace_id,role) values ($1,$2,$3,'admin')
      on conflict (user_id,org_id,workspace_id) do update set role='admin'
      where membership.role in ('viewer','member','operator') returning role`, [userId, orgId, workspaceId])
    if (result.rowCount !== 1 || result.rows[0].role !== "admin") throw new ProvisionError("CONCURRENT_ROLE_CHANGE")
    const committed = await client.query("commit")
    if (committed.command !== "COMMIT") throw new ProvisionError("TRANSACTION_ABORTED")
    return "ADMIN_ASSIGNED"
  } catch (error) {
    await client.query("rollback").catch(() => {})
    throw error
  }
}

async function run() {
  const config = adminConfig(process.env, process.argv.slice(2))
  const client = new Client(config.connection)
  try {
    await client.connect()
    console.log(await provisionAdmin(client, config))
  } finally {
    await client.end()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch(error => {
    // Never echo database errors, the connection URL, identifiers, or email.
    console.error(error instanceof ProvisionError ? error.message : "PROVISIONING_UNAVAILABLE")
    process.exitCode = 1
  })
}
