import { clientError, readClientJSON, requestWorkbench, verifyLocalRequest } from "@/lib/osiris/workbench"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 300
const NO_STORE = { "Cache-Control": "no-store" }

/**
 * Hands one objective to the local OSIRIS service, which runs AURA, AIDEN and IRIS, checks
 * their output and records the decision (IDE API `POST /api/v1/agents/task`). This server
 * makes no model call of its own and holds no model key.
 */
export async function POST(req: Request) {
  try {
    const body = await readClientJSON(req)
    if (typeof body.objective !== "string" || !body.objective.trim() || body.objective.length > 4000) {
      return Response.json({ ok: false, error: "Objective must be between 1 and 4000 characters." }, { status: 400, headers: NO_STORE })
    }
    const context = typeof body.context === "string" ? body.context.slice(0, 12000) : ""
    const projectId = typeof body.project_id === "string" && body.project_id.trim() ? body.project_id.trim().slice(0, 120) : null
    const taskId = typeof body.task_id === "string" && body.task_id.trim() ? body.task_id.trim().slice(0, 120) : null
    // Only a literal true allows OSIRIS to send this task to a cloud model.
    const result = projectId
      ? await requestWorkbench("agentTask", {
          objective: body.objective,
          context,
          allow_cloud: body.allow_cloud === true,
          project_id: projectId,
          ...(taskId ? { task_id: taskId } : {}),
        })
      : await requestWorkbench("agentTask", { objective: body.objective, context, allow_cloud: body.allow_cloud === true })
    return Response.json({ ok: true, result }, { headers: NO_STORE })
  } catch (error) { return clientError(error) }
}

/** The receipt chain of past tasks (IDE API `GET /api/v1/agents/tasks`). */
export async function GET(req: Request) {
  try {
    verifyLocalRequest(req)
    return Response.json({ ok: true, result: await requestWorkbench("agentTasks") }, { headers: NO_STORE })
  } catch (error) { return clientError(error) }
}
