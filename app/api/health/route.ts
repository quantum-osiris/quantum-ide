import { NextResponse } from "next/server"
import { workspaceConfig } from "@/lib/osiris-hosted-workspace/config"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store" }

/**
 * Public liveness probe. Deliberately omits internal service/integration config flags.
 */
export async function GET() {
  const ws = workspaceConfig()
  let reachable = true

  if (ws) {
    try {
      const res = await fetch(`${ws.url.replace(/\/$/, "")}/auth/v1/health`, {
        headers: { apikey: ws.key },
        signal: AbortSignal.timeout(4_000),
        cache: "no-store",
      })
      reachable = res.ok
    } catch {
      reachable = false
    }
  }

  return NextResponse.json(
    {
      ok: reachable,
      service: "quantum-ide",
      timestamp: new Date().toISOString(),
    },
    { status: reachable ? 200 : 503, headers: NO_STORE },
  )
}
