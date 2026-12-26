import { transact } from "@/lib/neon/database"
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

  if (process.env.QAL_IDENTITY_BACKEND === "neon") {
    try {
      reachable =
        Boolean(process.env.NEON_AUTH_BASE_URL) &&
        (await transact(
          { userId: "", memberships: {} },
          async (tx) =>
            (
              await tx.query(`select current_user='qal_app' and qal.actor() is null and
          has_table_privilege('qal.tenant_plugins','select') and
          has_table_privilege('qal.osiris_dispositions','select') and
          has_table_privilege('qal.verified_dispositions','select') and
          has_table_privilege('qal.horus_studio_projects','select') and
          not has_schema_privilege('qal_transition','usage') as ok`)
            ).rows[0]?.ok === true,
        ))
    } catch {
      reachable = false
    }
  } else if (ws) {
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
