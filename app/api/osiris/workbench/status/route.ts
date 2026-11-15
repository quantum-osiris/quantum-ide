import { clientError, requestWorkbench } from "@/lib/osiris/workbench"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
  try {
    const backend = await requestWorkbench("status")
    return Response.json({ connected: true, backend }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) { return clientError(error) }
}
