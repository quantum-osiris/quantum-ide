/**
 * The answer of POST /api/osiris/plan as a display model, for pages that show a plan proposal
 * and its authority state (the OSIRIS Bridge).
 *
 * A plan is a proposal. The route always answers `execution.authorized: false`, and this file
 * treats any other value as an unexpected shape: nothing in the browser may present a plan as
 * authorized because a field in a response says so. Authority is an owner-issued grant in the
 * governed service, not a boolean.
 *
 * No imports and only erasable TypeScript, so `node --test` can load it.
 */
export const PLAN_ROUTE = "/api/osiris/plan"

export interface PlanStepView {
  id: string
  type: string
  description: string
}

export type PlanView =
  | {
      ok: true
      planId: string
      intentId: string
      intentClass: string
      domain: string
      executionLevel: string
      confidence: number
      steps: PlanStepView[]
      /** Why the Executor would refuse the plan as it stands. Never empty: a plan is never confirmed. */
      blockers: string[]
    }
  | { ok: false; error: string }

const UNEXPECTED = "The plan route returned an unexpected shape; nothing is shown."

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value)

/** Turn the HTTP status and JSON body of POST /api/osiris/plan into a PlanView. */
export function planView(httpStatus: number, body: unknown): PlanView {
  if (!isObject(body)) return { ok: false, error: UNEXPECTED }
  if (httpStatus !== 200) {
    return { ok: false, error: typeof body.error === "string" && body.error ? body.error : `Plan request failed (${httpStatus})` }
  }
  const { plan, contract, execution } = body
  if (body.success !== true || !isObject(plan) || !isObject(contract) || !isObject(execution)) return { ok: false, error: UNEXPECTED }
  const { meta, authority, steps, annotations } = plan
  if (!isObject(meta) || !isObject(authority) || !Array.isArray(steps) || contract.valid !== true) return { ok: false, error: UNEXPECTED }
  if (typeof meta.plan_id !== "string" || typeof meta.intent_id !== "string" || typeof meta.confidence !== "number") return { ok: false, error: UNEXPECTED }
  if (typeof authority.domain !== "string" || typeof authority.execution_level !== "string") return { ok: false, error: UNEXPECTED }
  // A proposal only. Anything else is not something this interface displays.
  if (authority.confirmed !== false || execution.authorized !== false) return { ok: false, error: UNEXPECTED }
  if (!Array.isArray(execution.blockers) || execution.blockers.length === 0 || !execution.blockers.every((b) => typeof b === "string")) {
    return { ok: false, error: UNEXPECTED }
  }
  const stepViews: PlanStepView[] = []
  for (const item of steps as unknown[]) {
    if (!isObject(item) || typeof item.id !== "string" || typeof item.type !== "string") return { ok: false, error: UNEXPECTED }
    stepViews.push({ id: item.id, type: item.type, description: typeof item.description === "string" ? item.description : "" })
  }
  return {
    ok: true,
    planId: meta.plan_id,
    intentId: meta.intent_id,
    intentClass: isObject(annotations) && typeof annotations.intent_class === "string" ? annotations.intent_class : "",
    domain: authority.domain,
    executionLevel: authority.execution_level,
    confidence: meta.confidence,
    steps: stepViews,
    blockers: execution.blockers as string[],
  }
}

interface HttpAnswer {
  status: number
  json(): Promise<unknown>
}
export type PlanFetch = (
  url: string,
  init: { method: "POST"; headers: Record<string, string>; body: string; cache: "no-store" },
) => Promise<HttpAnswer>

/** Ask the planner for a proposal. Never throws: a failure is a PlanView with `ok: false`. */
export async function requestPlan(intent: string, fetchImpl: PlanFetch = fetch): Promise<PlanView> {
  let answer: HttpAnswer
  try {
    answer = await fetchImpl(PLAN_ROUTE, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ intent }),
      cache: "no-store",
    })
  } catch {
    return { ok: false, error: "Cannot reach the plan route." }
  }
  let body: unknown
  try {
    body = await answer.json()
  } catch {
    return { ok: false, error: `Plan request failed (${answer.status})` }
  }
  return planView(answer.status, body)
}

/** The log entries a page records for a plan request: what was proposed, and that nothing is authorized. */
export function planEvents(view: PlanView): string[] {
  if (!view.ok) return [`PLAN_UNAVAILABLE: ${view.error}`]
  const steps = `${view.steps.length} step${view.steps.length === 1 ? "" : "s"}`
  const blockers = `${view.blockers.length} blocker${view.blockers.length === 1 ? "" : "s"}`
  return [`PLAN_PROPOSED: ${view.planId} (${steps}, plan_schema_v1 valid)`, `EXECUTION_NOT_AUTHORIZED: ${blockers}`]
}
