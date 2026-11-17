import { type NextRequest, NextResponse } from "next/server"
import { backendRequiredRefusal } from "@/lib/osiris/contracts"
import { requestWorkbench, verifyLocalRequest, workbenchConfigured } from "@/lib/osiris/workbench"

const NO_STORE = { "Cache-Control": "no-store" }

export async function GET(request: NextRequest) {
  try {
    verifyLocalRequest(request)
    if (!workbenchConfigured()) {
      return NextResponse.json(backendRequiredRefusal("GET /api/quantum-bridge/status"), {
        status: 503,
        headers: NO_STORE,
      })
    }
    const meta = await requestWorkbench("status")
    return NextResponse.json({ connected: true, backend: meta }, { headers: NO_STORE })
  } catch {
    return NextResponse.json(backendRequiredRefusal("GET /api/quantum-bridge/status"), {
      status: 503,
      headers: NO_STORE,
    })
  }
}
