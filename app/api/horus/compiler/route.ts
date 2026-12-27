import { compilerRequest } from "@/lib/horus/native-server"
import { copilotScope } from "@/lib/neon/copilot-scope"
import { neonSessionUser } from "@/lib/neon/horus-identity"
import { consumeQuota } from "@/lib/neon/runs"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 30

export function POST(request: Request) {
  return compilerRequest(request, async req => {
    const { actor, orgId, canChat } = await copilotScope((await neonSessionUser(req)).id, { write: true })
    return { canChat, reserve: async shots => (await consumeQuota(actor, orgId, { shots })).allowed }
  })
}
