import { Sandbox } from "@vercel/sandbox"
import { StorageError, transact } from "@/lib/neon/database"
import { copilotScope } from "@/lib/neon/copilot-scope"
import { neonSessionUser } from "@/lib/neon/horus-identity"
import { terminalRequest } from "@/lib/terminal-lab/session"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 120

export function POST(request: Request) {
  return terminalRequest(request, async req => copilotScope((await neonSessionUser(req)).id, { write: true }), {
    async allocate(actor, options) {
      // Serialize only reservation. Provisioning and PTY traffic hold no DB connection.
      return transact(actor, async tx => {
        const { rows } = await tx.query("select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as locked",
          ["qal-terminal/" + options.tags.qalTerminal])
        if (rows[0]?.locked !== true) throw new StorageError("SESSION_STARTING", 409)
        const guests = await Sandbox.list({ tags: options.tags })
        for await (const guest of guests) {
          if (!["stopped", "failed", "aborted"].includes(guest.status)) throw new StorageError("SESSION_ACTIVE", 409)
        }
        return Sandbox.create(options)
      })
    },
    async remove(name, owner) {
      const guest = await Sandbox.get({ name, resume: false })
      if (guest.persistent || guest.tags?.qalTerminal !== owner) throw new StorageError("SESSION_UNKNOWN", 404)
      await guest.delete()
    },
  })
}

export const DELETE = POST
