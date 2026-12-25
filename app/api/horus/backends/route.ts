import { backendRequest } from "@/lib/horus/backends"
import { horusIdentity } from "@/lib/neon/horus-identity"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

function route(request: Request) {
  return backendRequest(request, horusIdentity, process.env)
}

export { route as GET, route as POST }
