import { workspaceClientForRequest } from "@/lib/osiris-hosted-workspace/session"
import { handleCaptureRequest } from "@/lib/horus/captures"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

function route(request: Request) {
  return handleCaptureRequest(request, workspaceClientForRequest)
}

export { route as GET, route as POST, route as DELETE }
