import { type NextRequest, NextResponse } from "next/server"
import { backendRequiredRefusal, validateContract } from "@/lib/osiris/contracts"
import { readClientJSON, requestWorkbench, workbenchConfigured } from "@/lib/osiris/workbench"

const NO_STORE = { "Cache-Control": "no-store" }

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>
  try {
    body = await readClientJSON(request)
  } catch {
    return NextResponse.json(
      {
        error_code: "SCHEMA_VALIDATION_FAILED",
        status: "REFUSED",
        message: "Request body must be a valid local JSON object",
        violating_fields: [{ field: "$", issue: "Invalid or non-local JSON request" }],
        policy_blockers: ["UNVALIDATED_INTENT_STRUCTURE"],
      },
      { status: 400, headers: NO_STORE },
    )
  }

  const check = validateContract("execution_v1.json", body)
  if (!check.ok) {
    return NextResponse.json(check.refusal, { status: 400, headers: NO_STORE })
  }

  if (body.execution_mode === "hardware") {
    return NextResponse.json(
      {
        type: "refusal",
        status: "REFUSED",
        blockers: ["POLICY_VIOLATION_UNAUTHORIZED_TARGET", "MISSING_GATE0_HUMAN_AUTHORIZATION"],
        required_remediations: [
          "Obtain cryptographically signed Gate 0 permit from authorized operator",
          "Modify target execution profile to an approved simulation environment",
        ],
      },
      { status: 403, headers: NO_STORE },
    )
  }

  if (!workbenchConfigured()) {
    return NextResponse.json(backendRequiredRefusal("POST /api/dnalang-quantum/submit"), {
      status: 503,
      headers: NO_STORE,
    })
  }

  try {
    const result = (await requestWorkbench("execute", {
      source: body.source,
      shots: typeof body.shots === "number" ? body.shots : 256,
    })) as Record<string, unknown>
    return NextResponse.json(
      {
        ok: true,
        evidence_class: "SIMULATED",
        hardware: false,
        result,
      },
      { headers: NO_STORE },
    )
  } catch {
    return NextResponse.json(backendRequiredRefusal("POST /api/dnalang-quantum/submit"), {
      status: 503,
      headers: NO_STORE,
    })
  }
}
