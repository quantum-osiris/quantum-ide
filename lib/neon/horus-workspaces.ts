import { StorageError, transact } from "./database.ts"
import {
  exact, horusBody, horusError, horusJson, publicScope, requireHorusOrigin, uuid,
  type HorusIdentity, type HorusScope,
} from "./horus-access.ts"
import { listRevisions, MAX_ENVELOPE, MAX_REVISION, readRevision, revisionContent, saveRevision } from "./horus-revisions.ts"

type Identify = (request: Request, options: HorusScope) => Promise<HorusIdentity>

function parseQuery(url: URL) {
  const query = url.searchParams
  const keys = ["orgId", "workspaceId", "id", "revision", "history", "offset"]
  const orgId = query.get("orgId") ?? undefined
  const workspaceId = query.get("workspaceId") ?? undefined
  const id = query.get("id") ?? undefined
  const revision = query.get("revision")
  const history = query.get("history")
  const offset = query.get("offset") ?? "0"
  if (query.size !== keys.filter(key => query.has(key)).length
      || (orgId !== undefined && !uuid(orgId)) || (workspaceId !== undefined && !uuid(workspaceId))
      || (id !== undefined && !uuid(id)) || !/^\d{1,8}$/.test(offset)
      || (history !== null && (history !== "1" || !id))
      || (revision !== null && (!id || history || !/^[1-9]\d{0,9}$/.test(revision) || Number(revision) > MAX_REVISION))
      || (id && !history && query.has("offset"))) throw new StorageError("INVALID_QUERY", 400)
  return { orgId, workspaceId, id, history, offset: Number(offset),
    revision: revision === null ? undefined : Number(revision) }
}

export async function horusWorkspaces(request: Request, identify: Identify, transaction = transact) {
  try {
    if (!["GET", "POST"].includes(request.method)) throw new StorageError("METHOD_NOT_ALLOWED", 405)
    requireHorusOrigin(request)
    const url = new URL(request.url)
    if (request.method === "GET") {
      const { orgId, workspaceId, id, history, revision, offset } = parseQuery(url)
      const identity = await identify(request, { orgId, workspaceId })
      const result = await transaction(identity.actor, async tx =>
        id && !history ? readRevision(tx, identity, id, revision) : listRevisions(tx, identity, offset, id))
      return horusJson({ ...publicScope(identity), ...result })
    }

    if (url.search) throw new StorageError("INVALID_QUERY", 400)
    const key = request.headers.get("idempotency-key")
    if (!uuid(key)) throw new StorageError("INVALID_IDEMPOTENCY_KEY", 400)
    const body = await horusBody(request, MAX_ENVELOPE)
    const { owner, orgId, workspaceId, expectedRevision, project, trace } = body
    const fields = ["owner", "orgId", "workspaceId", "expectedRevision", "project"]
    if (Object.hasOwn(body, "trace")) fields.push("trace")
    if (!exact(body, fields) || !uuid(owner) || !uuid(orgId) || !uuid(workspaceId)
        || typeof expectedRevision !== "number" || !Number.isInteger(expectedRevision)
        || expectedRevision < 0 || expectedRevision >= MAX_REVISION) throw new StorageError("INVALID_REQUEST", 400)
    const identity = await identify(request, { orgId, workspaceId, write: true })
    if (owner !== identity.owner || orgId !== identity.orgId || workspaceId !== identity.workspaceId
        || identity.role === "viewer") throw new StorageError("FORBIDDEN", 403)
    const content = revisionContent(project, trace)
    const result = await transaction(identity.actor, tx => saveRevision(tx, identity, expectedRevision, key, content))
    return horusJson({ ...publicScope(identity), ...result })
  } catch (error) {
    return horusError(error)
  }
}
