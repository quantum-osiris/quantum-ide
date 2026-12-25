import { horusJson } from "@/lib/neon/horus-access"
import { horusIdentity } from "@/lib/neon/horus-identity"
import { horusWorkspaces } from "@/lib/neon/horus-workspaces"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

function handle(request: Request) {
  if (process.env.FF_NEON_HORUS_WORKSPACES !== "1") {
    return horusJson({ error: "WORKSPACES_DISABLED" }, 503)
  }
  return horusWorkspaces(request, horusIdentity)
}

export { handle as GET, handle as POST }
