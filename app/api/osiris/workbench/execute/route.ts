import { clientError, readClientJSON, requestWorkbench } from "@/lib/osiris/workbench"

export const runtime = "nodejs"

export async function POST(req: Request) {
  try {
    const body = await readClientJSON(req)
    if (typeof body.source !== "string" || !body.source.trim() || body.source.length > 32_768) {
      return Response.json({ ok: false, error: "A DNA-Lang source string of at most 32768 characters is required." }, { status: 400 })
    }
    // The backend must independently authorize execution and seal its own receipt.
    const result = await requestWorkbench("execute", { source: body.source })  // POST /api/v1/slice/run: {source, shots?, seed?}; simulator only
    return Response.json({ ok: true, result, requestedMode: "simulation" }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) { return clientError(error) }
}
