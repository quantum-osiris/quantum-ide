import { type NextRequest, NextResponse } from "next/server"
import { handleTaskRequest } from "@/lib/osiris/task-runtime"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store" }

/**
 * OSIRIS workspace task endpoint. Stateless and fail-closed: it can compile and
 * simulate DNA-Lang circuits (SIMULATED, hardware=false) and seal a receipt only
 * when the independent verifier recomputes it; source patches stay
 * AWAITING_APPROVAL; external solicitation fetches are BLOCKED, never faked.
 * Durable task storage requires the configured workspace store and is reported
 * as persisted:false until then.
 */
export async function GET() {
  const out = handleTaskRequest({ action: "info" })
  return NextResponse.json(out.body, { status: out.httpStatus, headers: NO_STORE })
}

export async function POST(request: NextRequest) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ ok: false, error: "Malformed JSON body." }, { status: 400, headers: NO_STORE })
  }
  const out = handleTaskRequest(body)
  return NextResponse.json(out.body, { status: out.httpStatus, headers: NO_STORE })
}
