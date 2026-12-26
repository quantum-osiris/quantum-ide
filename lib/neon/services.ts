import "server-only"
import { StorageError, transact, type SqlClient } from "./database"
import { neonRouteFailure, signedIn, type SignedIn } from "./identity"
import { neonPrincipal } from "./orgs"

/** Validate the server session before accepting a body, then re-check role and SSO inside each transaction. */
export async function serviceRequest(request: Request, handle: (auth: SignedIn) => Promise<Response>) {
  try {
    return await handle(await signedIn(request))
  } catch (error) {
    if (error instanceof StorageError && error.status === 409)
      return Response.json({ error: error.message }, { status: 409, headers: { "Cache-Control": "no-store" } })
    return neonRouteFailure(error)
  }
}

export async function service<T>(
  userId: string,
  orgId: string,
  access: "member" | "write" | "operator" | "admin",
  fn: (tx: SqlClient) => Promise<T>,
) {
  const actor = await neonPrincipal(userId, orgId, access !== "member")
  return transact(actor, async (tx) => {
    const { rows } = await tx.query(
      "select qal.role_in($1) as role where qal.service_member($1) and qal.mission_access($1,$2)",
      [orgId, access !== "member"],
    )
    if (
      !rows.length ||
      (access === "admin" && !["admin", "owner"].includes(rows[0].role)) ||
      (access === "operator" && !["operator", "owner", "admin"].includes(rows[0].role))
    ) {
      throw new StorageError("FORBIDDEN", 403)
    }
    return fn(tx)
  })
}

/** Use only after verifying a signed delivery. No end-user grants or tenant context. */
export const callbackActor = { userId: "", memberships: {} }

export async function consumeApproval(
  tx: SqlClient,
  org: string,
  token: { jti: string; exp: number },
  command: string,
  hash: string,
) {
  const consumed = await tx.query(
    `insert into qal.approval_tokens_used(jti,org_id,user_id,command,args_hash,expires_at)
     values($1,$2,qal.actor(),$3,$4,to_timestamp($5)) on conflict do nothing`,
    [token.jti, org, command, hash, token.exp],
  )
  if (!consumed.rowCount) throw new StorageError("APPROVAL_REPLAY", 409)
}

export async function registrationLog(
  tx: SqlClient,
  org: string,
  type: "webhook" | "plugin",
  id: string,
  summary: string,
) {
  await tx.query(
    `insert into qal.org_audit_logs(org_id,actor_id,event_type,resource_type,resource_id,governance_tier,summary)
     values($1,qal.actor(),$2,$3,$4,2,$5)`,
    [org, type === "webhook" ? "webhook.created" : "plugin.registered", "tenant_" + type, id, summary],
  )
}
