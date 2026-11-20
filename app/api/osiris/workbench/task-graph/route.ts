import { isGraphId } from "@/lib/osiris/task-graph"
import {
  clientError,
  readClientJSON,
  requestWorkbench,
  requestWorkbenchDetailed,
  verifyLocalRequest,
} from "@/lib/osiris/workbench"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
const NO_STORE = { "Cache-Control": "no-store" }

/**
 * Loopback-only proxy to OSIRIS IDE API 1.7.0 server-owned DAG task graphs (Phase C).
 *
 * Invariants (REQ-GRAPH-3, REQ-AUTH-5, REQ-API-4, REQ-SEC-1):
 * - Refuses public VERCEL=1 deployments and non-loopback origins via verifyLocalRequest/readClientJSON.
 * - Never mutates state locally; every state transition and receipt belongs to OSIRIS.
 * - Approval forwards strictly as actor_origin="human" with the operator's action_digest & session_id.
 */
export async function GET(req: Request) {
  try {
    verifyLocalRequest(req)
    return Response.json({ ok: true, result: await requestWorkbench("taskGraphs") }, { headers: NO_STORE })
  } catch (error) {
    return clientError(error)
  }
}

export async function POST(req: Request) {
  try {
    const body = await readClientJSON(req)
    const action = typeof body.action === "string" ? body.action : ""
    const clientRequestId = typeof body.client_request_id === "string" ? body.client_request_id.slice(0, 128) : undefined

    if (action === "get") {
      if (!isGraphId(body.graph_id)) {
        return Response.json({ ok: false, error: "graph_id must look like graph-<12 hex>." }, { status: 400, headers: NO_STORE })
      }
      const r = await requestWorkbenchDetailed("taskGraphGet", { graph_id: body.graph_id })
      if (!r.ok) {
        return Response.json(
          { ok: false, error: r.errorMessage ?? `OSIRIS refused (${r.errorKind ?? r.status}).` },
          { status: r.status === 404 ? 404 : r.status === 400 ? 400 : 502, headers: NO_STORE },
        )
      }
      return Response.json({ ok: true, result: r.data }, { headers: NO_STORE })
    }

    if (action === "approve") {
      if (!isGraphId(body.graph_id)) {
        return Response.json({ ok: false, error: "graph_id must look like graph-<12 hex>." }, { status: 400, headers: NO_STORE })
      }
      if (typeof body.node_id !== "string" || !body.node_id.trim()) {
        return Response.json({ ok: false, error: "node_id is required." }, { status: 400, headers: NO_STORE })
      }
      if (typeof body.action_digest !== "string" || !/^[0-9a-f]{64}$/.test(body.action_digest)) {
        return Response.json({ ok: false, error: "action_digest must be a 64-hex SHA-256." }, { status: 400, headers: NO_STORE })
      }
      if (body.actor_origin !== undefined && body.actor_origin !== "human") {
        return Response.json({ ok: false, error: "Only a human operator session may approve a task node (REQ-AUTH-5)." }, { status: 403, headers: NO_STORE })
      }
      const sessionId = typeof body.session_id === "string" && body.session_id.trim() ? body.session_id.trim().slice(0, 128) : "ide-loopback-operator"
      const r = await requestWorkbenchDetailed("taskNodeApprove", {
        graph_id: body.graph_id,
        node_id: body.node_id.trim(),
        action_digest: body.action_digest,
        actor_origin: "human",
        session_id: sessionId,
        client_request_id: clientRequestId,
      })
      if (!r.ok) {
        return Response.json(
          { ok: false, error: r.errorMessage ?? `OSIRIS refused approval (${r.errorKind ?? r.status}).` },
          { status: [400, 403, 404, 409].includes(r.status) ? r.status : 502, headers: NO_STORE },
        )
      }
      return Response.json({ ok: true, result: r.data }, { headers: NO_STORE })
    }

    if (action === "execute") {
      if (!isGraphId(body.graph_id) || typeof body.node_id !== "string" || !body.node_id.trim()) {
        return Response.json({ ok: false, error: "graph_id and node_id are required." }, { status: 400, headers: NO_STORE })
      }
      const r = await requestWorkbenchDetailed(
        "taskNodeExecute",
        { graph_id: body.graph_id, node_id: body.node_id.trim(), client_request_id: clientRequestId },
        60_000,
      )
      if (!r.ok) {
        return Response.json(
          { ok: false, error: r.errorMessage ?? `OSIRIS refused execution (${r.errorKind ?? r.status}).` },
          { status: [400, 403, 404, 409].includes(r.status) ? r.status : 502, headers: NO_STORE },
        )
      }
      return Response.json({ ok: true, result: r.data }, { headers: NO_STORE })
    }

    if (action === "cancel") {
      if (!isGraphId(body.graph_id)) {
        return Response.json({ ok: false, error: "graph_id must look like graph-<12 hex>." }, { status: 400, headers: NO_STORE })
      }
      const r = await requestWorkbenchDetailed("taskNodeCancel", {
        graph_id: body.graph_id,
        node_id: typeof body.node_id === "string" && body.node_id.trim() ? body.node_id.trim() : null,
        session_id: typeof body.session_id === "string" ? body.session_id.slice(0, 128) : "ide-loopback-operator",
        reason: typeof body.reason === "string" ? body.reason.slice(0, 240) : "cancelled in IDE",
        client_request_id: clientRequestId,
      })
      if (!r.ok) {
        return Response.json(
          { ok: false, error: r.errorMessage ?? `OSIRIS refused cancellation (${r.errorKind ?? r.status}).` },
          { status: [400, 404, 409].includes(r.status) ? r.status : 502, headers: NO_STORE },
        )
      }
      return Response.json({ ok: true, result: r.data }, { headers: NO_STORE })
    }

    return Response.json({ ok: false, error: "Unsupported task-graph action." }, { status: 400, headers: NO_STORE })
  } catch (error) {
    return clientError(error)
  }
}
