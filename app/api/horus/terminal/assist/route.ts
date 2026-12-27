import { generateCpu } from "@/lib/terminal-lab/cpu-assist"
import { copilotScope } from "@/lib/neon/copilot-scope"
import { neonSessionUser } from "@/lib/neon/horus-identity"
import { consumeQuota } from "@/lib/neon/runs"
import { cloudModelsDisabled } from "@/lib/osiris/capabilities"
import { assistRequest } from "@/lib/terminal-lab/free-assist"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 130

export function POST(request: Request) {
  return assistRequest(request, {
    async authorize(req) {
      const { actor, orgId, canChat } = await copilotScope((await neonSessionUser(req)).id, { write: true })
      // Same per-turn organization allowance as Workbench chat, independent of provider price.
      return { canChat, reserve: async () => (await consumeQuota(actor, orgId, { tokens: 1000 })).allowed }
    },
    enabled: !cloudModelsDisabled(process.env),
    generate: generateCpu,
  })
}
