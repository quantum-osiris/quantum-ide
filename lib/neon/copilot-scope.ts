import "server-only"
import { StorageError, transact } from "./database.ts"
import { horusMembership, type HorusScope } from "./horus-access.ts"
import { neonPrincipal, neonWorkspace } from "./orgs.ts"

/** Reject ambiguous query parameters before selecting the session's workspace. */
export function copilotQuery(request: Request): HorusScope {
  const params = new URL(request.url).searchParams
  if (params.size && (params.size !== 2 || !params.has("orgId") || !params.has("workspaceId"))) {
    throw new StorageError("INVALID_SCOPE", 400)
  }
  return { orgId: params.get("orgId") ?? undefined, workspaceId: params.get("workspaceId") ?? undefined }
}

/** The verified session supplies the user. Request IDs only narrow their existing memberships. */
export async function copilotScope(owner: string, scope: HorusScope, projectId?: string) {
  if ((scope.orgId === undefined) !== (scope.workspaceId === undefined)) throw new StorageError("INVALID_SCOPE", 400)
  const { orgId, workspaceId, actor, role } = await transact({ userId: owner, memberships: {} }, async tx => {
    const session = await horusMembership(tx, owner, {
      orgId: scope.orgId?.toLowerCase(), workspaceId: scope.workspaceId?.toLowerCase(), write: scope.write,
    })
    const actor = await neonPrincipal(owner, session.orgId, scope.write, (_, run) => run(tx))
    return { ...session, actor }
  })
  return transact(actor, async tx => {
    const workspace = await neonWorkspace(actor, orgId, workspaceId, (_, run) => run(tx))
    if (workspace !== workspaceId) throw new StorageError("WORKSPACE_NOT_FOUND", 404)
    // Neon email login cannot satisfy an organization requiring enterprise SSO.
    const { rows } = await tx.query("select sso_enforced from qal.organizations where id=$1", [orgId])
    if (rows.length !== 1 || rows[0].sso_enforced !== false) throw new StorageError("SSO_REQUIRED", 403)
    if (projectId) {
      const project = await tx.query(
        "select id from qal.projects where org_id=$1 and workspace_id=$2 and id=$3 and not archived",
        [orgId, workspaceId, projectId],
      )
      if (project.rows.length !== 1) throw new StorageError("PROJECT_NOT_FOUND", 404)
    }
    return { owner, orgId, workspaceId, actor, canChat: role !== "viewer" && actor.memberships[orgId] !== "viewer" }
  })
}
