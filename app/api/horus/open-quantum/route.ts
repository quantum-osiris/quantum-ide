import "server-only"
import { openQuantumRequest } from "@/lib/horus/open-quantum"
import { horusIdentity } from "@/lib/neon/horus-identity"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
// One step makes at most a few provider calls, each with its own timeout.
export const maxDuration = 120

export function POST(request: Request) {
  return openQuantumRequest(request, horusIdentity, process.env)
}
