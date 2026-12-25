import { integrationRequest } from "@/lib/horus/integrations"
import { horusIdentity } from "@/lib/neon/horus-identity"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export function POST(request: Request) {
  return integrationRequest(request, horusIdentity, process.env)
}
