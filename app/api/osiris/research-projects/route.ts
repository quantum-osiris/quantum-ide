import { principal, signedIn, storageFailure, workspace } from "@/lib/neon/identity"
import { StorageError, transact } from "@/lib/neon/database"
import { researchStore } from "@/lib/neon/research"
import { parseJsonStrict } from "@/lib/osiris/jcs"
import {
  dispatchResearchProjectsGet,
  dispatchResearchProjectsPost,
  MAX_RESEARCH_PROJECT_BODY_BYTES,
} from "@/lib/projects/research-projects-handler"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

async function handle(request: Request) {
  if (process.env.FF_NEON_RESEARCH !== "1") return storageFailure(new StorageError("NOT_FOUND", 404))
  try {
    const { user, supabase } = await signedIn(request)
    const write = request.method === "POST"
    let org = new URL(request.url).searchParams.get("orgId") || undefined
    let ws: string | undefined
    if (write) {
      if (Number(request.headers.get("content-length")) > MAX_RESEARCH_PROJECT_BODY_BYTES)
        throw new StorageError("PAYLOAD_TOO_LARGE", 413)
      const raw = await request.clone().text()
      if (Buffer.byteLength(raw) > MAX_RESEARCH_PROJECT_BODY_BYTES)
        throw new StorageError("PAYLOAD_TOO_LARGE", 413)
      let body
      try {
        body = parseJsonStrict(raw) as Record<string, unknown>
      } catch {
        throw new StorageError("INVALID_JSON", 400)
      }
      if (!body || typeof body !== "object" || Array.isArray(body))
        throw new StorageError("INVALID_JSON", 400)
      org = typeof body.orgId === "string" ? body.orgId.trim() || undefined : undefined
      if (typeof body.workspaceId === "string") ws = body.workspaceId
      // Match dispatchResearchProjectsPost's normalization before authorizing an action.
      const action = typeof body.action === "string" ? body.action.trim() : ""
      if (action === "run.record") throw new StorageError("TRUSTED_RECORDER_REQUIRED", 403)
      if (
        action === "run.simulate" &&
        body.backendName !== undefined &&
        body.backendName !== "dna-lang-ts-statevector"
      )
        throw new StorageError("INVALID_SIMULATOR_BACKEND", 400)
    }
    const actor = await principal(supabase, user.id, org, write)
    const selected = org?.toLowerCase() ?? Object.keys(actor.memberships)[0]
    const workspaceId = ws === undefined ? null : await workspace(supabase ?? actor, selected, ws)
    const dispatch = write ? dispatchResearchProjectsPost : dispatchResearchProjectsGet
    return await transact(actor, (tx) =>
      dispatch(request, {
        store: researchStore(tx, actor),
        resolveAuth: async () => ({
          status: "authenticated",
          actor: {
            userId: user.id,
            defaultOrgId: selected,
            defaultWorkspaceId: workspaceId,
            isMemberOfOrg: async (id) => id.toLowerCase() === selected,
          },
        }),
      }),
    )
  } catch (error) {
    return storageFailure(error)
  }
}

export { handle as GET, handle as POST }
