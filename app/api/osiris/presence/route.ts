import { StorageError } from "@/lib/neon/database"
import { exact, horusBody, horusJson, uuid } from "@/lib/neon/horus-access"
import { identityBackend } from "@/lib/neon/identity"
import { service, serviceRequest } from "@/lib/neon/services"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// Presence is opt-in. Accept only a short filename and editing indicators.
// Session identity, display labels and the heartbeat clock belong to the server.
export async function POST(request: Request) {
  if (identityBackend() !== "neon") return horusJson({ error: "UNAVAILABLE" }, 404)
  return serviceRequest(request, async auth => {
    if (auth.via !== "neon") throw new StorageError("UNAUTHORIZED", 401)
    const input = await horusBody(request, 2048)
    const { orgId, leaseId, projectId, activeFile, cursorLine, editingPatch } = input
    if (!uuid(orgId) || !uuid(leaseId) || new URL(request.url).search) throw new StorageError("INVALID_SCOPE", 400)
    if (input.action === "leave" && exact(input, ["action", "orgId", "leaseId"])) {
      await service(auth.user.id, orgId, "member", tx => tx.query(
        "delete from qal.workspace_presence where org_id=$1 and user_id=qal.actor() and lease_id=$2",
        [orgId, leaseId],
      ))
      return horusJson({ ok: true })
    }
    if (input.action !== "heartbeat" || !exact(input, ["action", "orgId", "leaseId", "projectId", "activeFile", "cursorLine", "editingPatch"])
      || (projectId !== null && !uuid(projectId)) || typeof activeFile !== "string" || !activeFile.trim()
      || activeFile.length > 120 || /[\\/\r\n\0]/.test(activeFile)
      || typeof cursorLine !== "number" || !Number.isInteger(cursorLine) || cursorLine < 1 || cursorLine > 2147483647
      || typeof editingPatch !== "boolean") throw new StorageError("INVALID_PRESENCE", 400)

    const peers = await service(auth.user.id, orgId, "member", async tx => {
      const allowed = await tx.query(
        `select 1 from qal.horus_memberships h join qal.workspaces w on (w.org_id,w.id)=(h.org_id,h.workspace_id)
           where h.org_id=$1 and h.user_id=qal.actor() and ($2::uuid is null or exists (
             select 1 from qal.projects p where p.id=$2 and p.workspace_id=h.workspace_id and p.org_id=$1 and not p.archived
           )) limit 1`, [orgId, projectId],
      )
      if (!allowed.rowCount) throw new StorageError("FORBIDDEN", 403)
      await tx.query("delete from qal.workspace_presence where org_id=$1 and seen_at < now()-interval '45 seconds'", [orgId])
      await tx.query(
        `insert into qal.workspace_presence as p(org_id,user_id,project_id,lease_id,active_file,cursor_line,editing_patch)
          values($1,qal.actor(),$2,$3,$4,$5,$6)
          on conflict(org_id,user_id) do update set project_id=excluded.project_id,lease_id=excluded.lease_id,
          active_file=excluded.active_file,cursor_line=excluded.cursor_line,editing_patch=excluded.editing_patch,
          seen_at=now(),joined_at=case when p.lease_id=excluded.lease_id then p.joined_at else now() end`,
        [orgId, projectId, leaseId, activeFile, cursorLine, editingPatch],
      )
      return (await tx.query(
        `select user_id as key, user_id as "userId", 'Operator '||left(user_id::text,6) as "displayName",
          active_file as "activeFile",cursor_line as "cursorLine",editing_patch as "editingPatch",joined_at as "joinedAt"
          from qal.workspace_presence where org_id=$1 and project_id is not distinct from $2::uuid
            and seen_at>=now()-interval '45 seconds' order by joined_at,user_id limit 100`, [orgId, projectId],
      )).rows
    })
    return horusJson({ peers })
  })
}
