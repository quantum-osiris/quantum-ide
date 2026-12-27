import { neonSessionUser } from "@/lib/neon/horus-identity"
import { copilotScope } from "@/lib/neon/copilot-scope"
import { researchRequest } from "@/lib/terminal-lab/research-zenodo"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function POST(request: Request) {
  return researchRequest(request, async req => copilotScope((await neonSessionUser(req)).id, {}))
}
