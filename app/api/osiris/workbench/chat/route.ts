import { clientError, readClientJSON, requestWorkbench } from "@/lib/osiris/workbench"

export const runtime = "nodejs"

export async function POST(req: Request) {
  try {
    const body = await readClientJSON(req)
    if (typeof body.message !== "string" || !body.message.trim() || body.message.length > 8192) {
      return Response.json({ ok: false, error: "Message must be between 1 and 8192 characters." }, { status: 400 })
    }
    const result = await requestWorkbench("chat", { message: body.message })
    return Response.json({ ok: true, result }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) { return clientError(error) }
}
