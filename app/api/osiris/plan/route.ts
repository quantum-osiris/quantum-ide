import { NextRequest, NextResponse } from "next/server"
import planSchema from "@/osiris/contracts/plan_schema_v1.json"
import { validateContract } from "@/lib/osiris/contracts"
import { CLAIM_VERDICTS, CLAIMS_AS_OF, CLAIMS_REGISTER } from "@/lib/osiris/evidence"
import {
  buildPlan,
  DEFAULT_DOMAIN,
  DEFAULT_PLAN_GATE_THRESHOLDS,
  enforceGates,
  executionBlockers,
  isValidDomain,
  MAX_INTENT_CHARS,
  PLAN_SCHEMA_PATH,
  PLAN_VERSION,
  validateAgainstSchema,
} from "@/lib/osiris/plan"

export const runtime = "nodejs"

const NO_STORE = { "Cache-Control": "no-store" }

/**
 * The constants the earlier version of this route returned under `constants`. The planner and
 * its gates do not use them. They are kept, each with its verdict in the project's claims
 * register (osiris_cli.claims.REGISTER, served by the IDE API at GET /api/v1/research/claims)
 * as recorded in lib/osiris/evidence.ts, so a caller sees the evidence status next to the number.
 */
const RESEARCH_CONSTANTS = {
  used_by_planner: false,
  register: CLAIMS_REGISTER,
  as_of: CLAIMS_AS_OF,
  items: [
    { name: "LAMBDA_PHI", value: 2.176435e-8, claim_id: "LAMBDA_PHI", verdict: CLAIM_VERDICTS.LAMBDA_PHI },
    { name: "THETA_LOCK", value: 51.843, claim_id: "THETA_LOCK", verdict: CLAIM_VERDICTS.THETA_LOCK },
    { name: "PHI_CRITICAL", value: 0.7734, claim_id: "PHI_THRESHOLD", verdict: CLAIM_VERDICTS.PHI_THRESHOLD },
  ],
}

/**
 * POST /api/osiris/plan: an intent (or objective) in, a Plan Artifact v1 out.
 *
 * The artifact validates against the unified canonical plan schema (contracts/plan_v1.json ==
 * osiris/contracts/plan_schema_v1.json) and is a proposal only: authority.confirmed is false
 * and nothing is executed here or anywhere else as a result.
 */
export async function POST(request: NextRequest) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Request body must be JSON" }, { status: 400, headers: NO_STORE })
  }
  const payload = (body ?? {}) as { intent?: unknown; objective?: unknown; domain?: unknown }
  const intent = typeof payload.intent === "string" ? payload.intent : payload.objective
  const domain = payload.domain ?? DEFAULT_DOMAIN

  if (typeof intent !== "string" || !intent.trim()) {
    return NextResponse.json({ error: "Intent is required and must be a string" }, { status: 400, headers: NO_STORE })
  }
  if (intent.length > MAX_INTENT_CHARS) {
    return NextResponse.json({ error: `Intent must be at most ${MAX_INTENT_CHARS} characters` }, { status: 400, headers: NO_STORE })
  }
  if (!isValidDomain(domain)) {
    return NextResponse.json({ error: "Domain must be a hostname such as dnalang.io" }, { status: 400, headers: NO_STORE })
  }

  const plan = buildPlan({ intent, domain })

  // Four measurable, fireable change-size gates matching Executor.enforce_gates() in osiris/planner.py.
  const gate = enforceGates(plan)
  if (!gate.ok) {
    return NextResponse.json(
      {
        error: `Plan rejected by gate ${gate.reason}`,
        reason: gate.reason,
        failed_gates: gate.failed_gates,
        gates: gate.report,
      },
      { status: 422, headers: NO_STORE },
    )
  }

  // Gate 1 of executor_gates.md, applied before the artifact leaves the planner.
  const violations = validateAgainstSchema(plan, planSchema as Record<string, unknown>)
  if (violations.length > 0) {
    console.error("[OSIRIS] planner emitted an artifact that violates plan_schema_v1:", violations)
    return NextResponse.json({ error: "Planner produced an invalid plan artifact", violations }, { status: 500, headers: NO_STORE })
  }
  const canonicalCheck = validateContract("plan_v1.json", plan)
  if (!canonicalCheck.ok) {
    return NextResponse.json(canonicalCheck.refusal, { status: 500, headers: NO_STORE })
  }

  return NextResponse.json(
    {
      success: true,
      plan,
      contract: { schema: PLAN_SCHEMA_PATH, plan_version: PLAN_VERSION, valid: true },
      // A plan is a proposal. These are the reasons the Executor would refuse it as it stands.
      execution: { authorized: false, blockers: executionBlockers(plan) },
    },
    { headers: NO_STORE },
  )
}

export async function GET() {
  return NextResponse.json({
    service: "OSIRIS Planner",
    version: "1.2.0",
    contract: { schema: PLAN_SCHEMA_PATH, plan_version: PLAN_VERSION },
    endpoints: {
      "POST /api/osiris/plan": "Generate a Plan Artifact v1 from an intent or objective. The plan is a proposal; nothing is executed.",
    },
    defaults: { domain: DEFAULT_DOMAIN },
    gates: DEFAULT_PLAN_GATE_THRESHOLDS,
    research_constants: RESEARCH_CONSTANTS,
  })
}
