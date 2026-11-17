import { type NextRequest, NextResponse } from "next/server"
import { backendRequiredRefusal } from "@/lib/osiris/contracts"
import { requestWorkbench, verifyLocalRequest, workbenchConfigured } from "@/lib/osiris/workbench"

const NO_STORE = { "Cache-Control": "no-store" }

export async function GET(request: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await params
  try {
    verifyLocalRequest(request)
    if (!workbenchConfigured()) {
      return NextResponse.json(backendRequiredRefusal(`GET /api/dnalang-quantum/status/${jobId}`), {
        status: 503,
        headers: NO_STORE,
      })
    }
    const experiments = (await requestWorkbench("jobs")) as Record<string, unknown>
    const list = Array.isArray(experiments.experiments) ? experiments.experiments : []
    const matched = list.find(
      (item: unknown) =>
        typeof item === "object" &&
        item !== null &&
        ((item as Record<string, unknown>).id === jobId || (item as Record<string, unknown>).job_id === jobId),
    )
    if (!matched) {
      return NextResponse.json(
        {
          error_code: "BACKEND_REQUIRED",
          status: "REFUSED",
          message: `No verified experiment or job record found for '${jobId}' in /api/v1/research/experiments`,
          violating_fields: [],
          policy_blockers: ["UNKNOWN_JOB_ID"],
        },
        { status: 404, headers: NO_STORE },
      )
    }
    return NextResponse.json({ ok: true, job: matched }, { headers: NO_STORE })
  } catch {
    return NextResponse.json(backendRequiredRefusal(`GET /api/dnalang-quantum/status/${jobId}`), {
      status: 503,
      headers: NO_STORE,
    })
  }
}
