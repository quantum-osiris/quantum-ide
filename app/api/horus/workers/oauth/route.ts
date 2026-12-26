import { timingSafeEqual } from "node:crypto"
import { Client } from "pg"
import { pgConfig } from "../../../../../lib/neon/database.ts"
import { tick } from "../../../../../infra/workers/neon/oauth.mjs"
import { oauthSummary } from "../../../../../infra/workers/neon/oauth-trigger.mjs"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

const headers = { "Cache-Control": "private, no-store" }
const reject = (status: number) => new Response(null, { status, headers })

// This route accepts a timer pulse only. A user session cannot authorize it.
// The database chooses which active, expiring credentials can be refreshed.
export async function POST(request: Request) {
  const secret = process.env.QAL_OAUTH_WORKER_SECRET
  const token = /^Bearer ([a-f0-9]{64})$/i.exec(request.headers.get("authorization") ?? "")?.[1]
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret) || !token ||
    !timingSafeEqual(Buffer.from(secret), Buffer.from(token))) return reject(401)

  if (request.method !== "POST" || new URL(request.url).search ||
      (request.headers.get("content-length") ?? "0") !== "0") return reject(400)
  if (request.body) {
    const reader = request.body.getReader()
    try {
      if (!(await reader.read()).done) return reject(400)
    } catch {
      return reject(400)
    } finally {
      reader.releaseLock()
    }
  }
  if (process.env.QAL_IDENTITY_BACKEND !== "neon") return reject(503)

  let db: Client | undefined
  try {
    db = new Client(pgConfig(process.env.NEON_OAUTH_REFRESH_DATABASE_URL))
    db.on("error", () => { /* Query failures are handled without logging database details. */ })
    await db.connect()
    // Reserve time for the last exchange, encrypted compare-and-swap and
    // connection cleanup. Remaining rows stay eligible for the next pulse.
    const result = await tick(db, { deadline: Date.now() + 20_000 })
    return Response.json(oauthSummary(result), { headers })
  } catch {
    return reject(503)
  } finally {
    await db?.end().catch(() => {})
  }
}
