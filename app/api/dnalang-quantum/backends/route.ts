import { type NextRequest, NextResponse } from "next/server"
import { backendRequiredRefusal } from "@/lib/osiris/contracts"
import { requestWorkbench, verifyLocalRequest, workbenchConfigured } from "@/lib/osiris/workbench"

const NO_STORE = { "Cache-Control": "no-store" }

export async function GET(request: NextRequest) {
  try {
    verifyLocalRequest(request)
    if (!workbenchConfigured()) {
      return NextResponse.json(backendRequiredRefusal("GET /api/dnalang-quantum/backends"), {
        status: 503,
        headers: NO_STORE,
      })
    }
    const info = (await requestWorkbench("dnalangInfo")) as Record<string, unknown>
    return NextResponse.json({ ok: true, backend_info: info }, { headers: NO_STORE })
  } catch {
    return NextResponse.json(backendRequiredRefusal("GET /api/dnalang-quantum/backends"), {
      status: 503,
      headers: NO_STORE,
    })
  }
}
