import { isRunId } from "@/lib/osiris/code-runs"
import { clientError, readClientJSON, requestWorkbench, requestWorkbenchDetailed, verifyLocalRequest } from "@/lib/osiris/workbench"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
const NO_STORE = { "Cache-Control": "no-store" }

/**
 * Governed /code runs, read-only (IDE API 1.6.0). OSIRIS owns the run records and receipts;
 * this route forwards and never writes, runs or decides anything.
 */
export async function GET(req: Request) {
  try {
    verifyLocalRequest(req)
    return Response.json({ ok: true, result: await requestWorkbench("codeRuns") }, { headers: NO_STORE })
  } catch (error) { return clientError(error) }
}

/** One run's lifecycle, critic, diff, verification and receipts: body `{ run_id }`. */
export async function POST(req: Request) {
  try {
    const body = await readClientJSON(req)
    if (!isRunId(body.run_id)) return Response.json({ ok: false, error: "run_id must look like code-<12 hex>." }, { status: 400, headers: NO_STORE })
    const r = await requestWorkbenchDetailed("codeRun", { run_id: body.run_id })
    if (!r.ok) {
      const status = r.status === 404 ? 404 : r.status === 400 ? 400 : 502
      return Response.json({ ok: false, error: r.status === 404 ? "No such run." : `OSIRIS refused (${r.errorKind ?? r.status}).` }, { status, headers: NO_STORE })
    }
    return Response.json({ ok: true, result: r.data }, { headers: NO_STORE })
  } catch (error) { return clientError(error) }
}
