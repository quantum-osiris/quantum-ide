import { clientError, requestWorkbench, SUPPORTED_API_MAJOR, verifyLocalRequest, WorkbenchError } from "@/lib/osiris/workbench"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(req: Request) {
  try {
    verifyLocalRequest(req)
    const backend = await requestWorkbench("status")
    // The contract requires clients to refuse a different MAJOR api_version.
    const version = (backend as { api_version?: unknown } | null)?.api_version
    if (typeof version !== "string" || version.split(".")[0] !== SUPPORTED_API_MAJOR) {
      throw new WorkbenchError("OSIRIS API version is not supported by this workbench.", 502)
    }
    return Response.json({ connected: true, backend }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) { return clientError(error) }
}
