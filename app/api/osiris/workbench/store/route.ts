import { identityBackend } from "@/lib/neon/identity"
import { missionApi } from "@/lib/neon/mission-session"
import { clientError, readClientJSON, requestWorkbench, verifyLocalRequest } from "@/lib/osiris/workbench"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
const NO_STORE = { "Cache-Control": "no-store" }

/**
 * Loopback-guarded bridge to OSIRIS IDE API v1.2.0 Supabase workspace persistence
 * (`/api/v1/store/{status,projects,project,tasks}`).
 *
 * Next.js holds zero Supabase keys; credentials stay inside the governed OSIRIS backend.
 */
export async function GET(req: Request) {
  if (identityBackend() === "neon") return missionApi(req)
  try {
    verifyLocalRequest(req)
    const status = (await requestWorkbench("storeStatus")) as { configured?: unknown } | null
    const configured = status?.configured === true
    if (!configured) {
      return Response.json({ ok: true, status, projects: [] }, { headers: NO_STORE })
    }
    const projectsPayload = (await requestWorkbench("storeProjects")) as { projects?: unknown } | null
    const projects = Array.isArray(projectsPayload?.projects) ? projectsPayload.projects : []
    return Response.json({ ok: true, status, projects }, { headers: NO_STORE })
  } catch (error) {
    return clientError(error)
  }
}

export async function POST(req: Request) {
  if (identityBackend() === "neon") return missionApi(req)
  try {
    const body = await readClientJSON(req)
    const action = typeof body.action === "string" ? body.action : ""

    if (action === "project.detail") {
      const projectId = typeof body.project_id === "string" ? body.project_id.trim() : ""
      if (!projectId || projectId.length > 120) {
        return Response.json({ ok: false, error: "project_id is required." }, { status: 400, headers: NO_STORE })
      }
      const result = await requestWorkbench("storeProject", { project_id: projectId })
      return Response.json({ ok: true, result }, { headers: NO_STORE })
    }

    if (action === "project.create") {
      const name = typeof body.name === "string" ? body.name.trim() : ""
      if (!name || name.length > 120) {
        return Response.json({ ok: false, error: "Project name must be between 1 and 120 characters." }, { status: 400, headers: NO_STORE })
      }
      const description = typeof body.description === "string" ? body.description.slice(0, 2000) : ""
      const result = await requestWorkbench("storeProjects", { name, description })
      return Response.json({ ok: true, result }, { headers: NO_STORE })
    }

    if (action === "task.create") {
      const projectId = typeof body.project_id === "string" ? body.project_id.trim() : ""
      const title = typeof body.title === "string" ? body.title.trim() : ""
      if (!projectId || projectId.length > 120 || !title || title.length > 200) {
        return Response.json({ ok: false, error: "project_id and title are required." }, { status: 400, headers: NO_STORE })
      }
      const status = typeof body.status === "string" ? body.status : "todo"
      const result = await requestWorkbench("storeTasks", { project_id: projectId, title, status })
      return Response.json({ ok: true, result }, { headers: NO_STORE })
    }

    if (action === "task.update") {
      const taskId = typeof body.task_id === "string" ? body.task_id.trim() : ""
      const status = typeof body.status === "string" ? body.status : undefined
      const title = typeof body.title === "string" ? body.title.trim() : undefined
      if (!taskId || taskId.length > 120 || (status === undefined && title === undefined)) {
        return Response.json({ ok: false, error: "task_id and status or title are required." }, { status: 400, headers: NO_STORE })
      }
      const payload: Record<string, unknown> = { action: "update", task_id: taskId }
      if (status !== undefined) payload.status = status
      if (title !== undefined) payload.title = title
      const result = await requestWorkbench("storeTasks", payload)
      return Response.json({ ok: true, result }, { headers: NO_STORE })
    }

    return Response.json({ ok: false, error: "Unknown store action." }, { status: 400, headers: NO_STORE })
  } catch (error) {
    return clientError(error)
  }
}
