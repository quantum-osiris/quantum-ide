import { workspaceClientForRequest } from "@/lib/osiris-hosted-workspace/session"
import { handleCaptureRequest, handleCaptureStore } from "@/lib/horus/captures"
import { identityBackend } from "@/lib/neon/identity"
import { copilotScope } from "@/lib/neon/copilot-scope"
import { horusError, neonSessionUser } from "@/lib/neon/horus-identity"
import { captureStore } from "@/lib/neon/capture-store"
import { transact } from "@/lib/neon/database"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

function route(request: Request) {
  if (identityBackend() === "neon") {
    return handleCaptureStore(request, async () => {
      try {
        const user = await neonSessionUser(request)
        const { actor } = await copilotScope(user.id, { write: request.method !== "GET" })
        return captureStore(user.id, operation => transact(actor, operation))
      } catch (error) {
        return horusError(error)
      }
    })
  }
  return handleCaptureRequest(request, workspaceClientForRequest)
}

export { route as GET, route as POST, route as DELETE }
