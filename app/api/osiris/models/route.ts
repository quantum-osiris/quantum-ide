import { type NextRequest, NextResponse } from "next/server"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { callWorker } from "@/lib/osiris/worker-client"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store" }

async function authorized(): Promise<boolean> {
  const supabase = await workspaceClient()
  if (!supabase) return false
  const {
    data: { user },
  } = await supabase.auth.getUser()
  return Boolean(user)
}

function respond<T>(r: Awaited<ReturnType<typeof callWorker<T>>>) {
  return r.ok
    ? NextResponse.json(r.data, { headers: NO_STORE })
    : NextResponse.json({ error_code: r.error_code, message: r.message }, { status: r.status, headers: NO_STORE })
}

/** Live model and provider discovery performed by the CLI worker (Ollama, Mistral, OpenAI, Gemini). */
export async function GET() {
  if (!(await authorized())) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE })
  return respond(await callWorker("/api/v1/models"))
}

/** `{ action: "route_explain" | "zenodo_search", ... }`: policy routing decision or read-only Zenodo search. */
export async function POST(request: NextRequest) {
  if (!(await authorized())) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE })
  const body = (await request.json().catch(() => null)) as ({ action?: string } & Record<string, unknown>) | null
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Malformed JSON body." }, { status: 400, headers: NO_STORE })
  const { action, ...rest } = body
  if (action === "route_explain") return respond(await callWorker("/api/v1/route/explain", { method: "POST", body: rest }))
  if (action === "zenodo_search") return respond(await callWorker("/api/v1/zenodo/search", { method: "POST", body: rest }))
  return NextResponse.json({ error: "action must be route_explain or zenodo_search" }, { status: 400, headers: NO_STORE })
}
