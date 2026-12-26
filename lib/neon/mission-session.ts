import "server-only"
import { headers } from "next/headers"
import { copilotScope } from "./copilot-scope"
import { StorageError, transact } from "./database"
import { horusBody, horusJson, horusError } from "./horus-access"
import { neonSessionUser } from "./horus-identity"
import { missionCommand, missionDetail, missionProjects } from "./mission"

export async function missionSession(write = false) {
  const incoming = await headers()
  const host = incoming.get("host")
  if (!host || !/^[a-z0-9.:-]+$/i.test(host)) throw new StorageError("ORIGIN_DENIED", 403)
  const scheme = incoming.get("x-forwarded-proto") === "http" ? "http" : "https"
  const req = new Request(`${scheme}://${host}/mission-control`, {
    headers: incoming, method: write ? "POST" : "GET",
  })
  const user = await neonSessionUser(req, !write)
  return { user, ...await copilotScope(user.id, { write }) }
}

export async function missionApi(req: Request) {
  try {
    if (new URL(req.url).search) throw new StorageError("INVALID_QUERY", 400)
    const user = await neonSessionUser(req)
    const input = req.method === "GET" ? null : await horusBody(req, 32768)
    const { actor } = await copilotScope(user.id, { write: input !== null && input.action !== "project.detail" })
    if (!input) {
      const projects = await transact(actor, tx => missionProjects(tx))
      return horusJson({ ok: true, status: { configured: true, project_ref: "Neon" }, projects })
    }
    const result = await transact(actor, tx => missionCommand(tx, input))
    return horusJson({ ok: true, result })
  } catch (error) {
    if ((error as { code?: string })?.code === "23505") return horusJson({ error: "Request already exists." }, 409)
    return horusError(error)
  }
}

// The MCP bearer grants only read access to the configured Neon owner.
// No owner, project, or membership supplied by a caller becomes an actor.
export async function missionMcp(owner: string, projectId?: string, archived = false) {
  const { actor } = await copilotScope(owner.toLowerCase(), {})
  return transact(actor, async tx => {
    if (!projectId) return { configured: true, projects: await missionProjects(tx, archived) }
    const detail = await missionDetail(tx, projectId)
    return detail ? { configured: true, found: true, ...detail } : { configured: true, found: false }
  })
}
