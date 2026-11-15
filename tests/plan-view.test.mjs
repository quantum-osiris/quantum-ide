// Tests for the plan proposal view the OSIRIS Bridge shows (lib/osiris/plan-view.ts).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { buildPlan, executionBlockers, PLAN_SCHEMA_PATH, PLAN_VERSION } from "../lib/osiris/plan.ts"
import { PLAN_ROUTE, planEvents, planView, requestPlan } from "../lib/osiris/plan-view.ts"

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8")

/** The body POST /api/osiris/plan returns for an accepted intent, built by the route's own functions. */
function routeBody(intent) {
  const plan = buildPlan({ intent, now: new Date("2026-11-15T12:00:00.000Z") })
  return {
    success: true,
    plan,
    contract: { schema: PLAN_SCHEMA_PATH, plan_version: PLAN_VERSION, valid: true },
    execution: { authorized: false, blockers: executionBlockers(plan) },
  }
}

test("the route still answers with the keys this view reads", () => {
  const route = read("app/api/osiris/plan/route.ts")
  assert.match(route, /success: true,\s+plan,\s+contract: \{ schema: PLAN_SCHEMA_PATH, plan_version: PLAN_VERSION, valid: true \}/)
  assert.match(route, /execution: \{ authorized: false, blockers: executionBlockers\(plan\) \}/)
})

test("a proposal from the planner is shown with its identifiers, steps and blockers", () => {
  const body = routeBody("fix the typo in README.md")
  const view = planView(200, body)
  assert.equal(view.ok, true)
  assert.equal(view.planId, body.plan.meta.plan_id)
  assert.equal(view.intentId, body.plan.meta.intent_id)
  assert.equal(view.intentClass, body.plan.annotations.intent_class)
  assert.equal(view.domain, "dnalang.io")
  assert.equal(view.executionLevel, body.plan.authority.execution_level)
  assert.equal(view.confidence, body.plan.meta.confidence)
  assert.deepEqual(view.steps.map((s) => [s.id, s.type]), body.plan.steps.map((s) => [s.id, s.type]))
  assert.ok(view.steps.length > 0)
  assert.deepEqual(view.blockers, body.execution.blockers)
  assert.match(view.blockers[0], /^authority\.confirmed is false/)
})

test("every intent class the planner knows gives a view with at least one blocker", () => {
  for (const intent of ["Create a landing page", "fix the typo in README.md", "run the test suite", "delete the old build output", "what does this repository do?"]) {
    const view = planView(200, routeBody(intent))
    assert.equal(view.ok, true, intent)
    assert.ok(view.blockers.length >= 1, intent)
  }
})

test("a response that presents a plan as authorized or confirmed is not displayed", () => {
  const base = routeBody("run the test suite")
  const cases = {
    "execution.authorized true": { ...base, execution: { ...base.execution, authorized: true } },
    "execution.authorized missing": { ...base, execution: { blockers: base.execution.blockers } },
    "authority.confirmed true": { ...base, plan: { ...base.plan, authority: { ...base.plan.authority, confirmed: true } } },
    "no blockers": { ...base, execution: { authorized: false, blockers: [] } },
    "blockers not text": { ...base, execution: { authorized: false, blockers: [1] } },
    "contract not valid": { ...base, contract: { ...base.contract, valid: false } },
    "success not true": { ...base, success: "true" },
  }
  for (const [label, body] of Object.entries(cases)) {
    assert.deepEqual(planView(200, body), { ok: false, error: "The plan route returned an unexpected shape; nothing is shown." }, label)
  }
})

test("a malformed plan is not displayed", () => {
  const base = routeBody("run the test suite")
  const withPlan = (change) => ({ ...base, plan: { ...base.plan, ...change } })
  const cases = [
    withPlan({ meta: { ...base.plan.meta, plan_id: 7 } }),
    withPlan({ meta: { ...base.plan.meta, intent_id: undefined } }),
    withPlan({ meta: { ...base.plan.meta, confidence: "0.7" } }),
    withPlan({ steps: "none" }),
    withPlan({ steps: [{ type: "analyze" }] }),
    withPlan({ authority: { confirmed: false } }),
    { ...base, plan: null },
    { ...base, contract: null },
  ]
  for (const body of cases) assert.equal(planView(200, body).ok, false, JSON.stringify(body).slice(0, 90))
  for (const body of [null, undefined, "plan", [], 4]) assert.equal(planView(200, body).ok, false)
})

test("the route's refusals are shown in its own words", () => {
  assert.deepEqual(planView(400, { error: "Intent is required and must be a string" }), { ok: false, error: "Intent is required and must be a string" })
  assert.deepEqual(planView(422, { error: "Plan rejected by gate gamma_exceeds", reason: "gamma_exceeds" }), { ok: false, error: "Plan rejected by gate gamma_exceeds" })
  assert.deepEqual(planView(500, {}), { ok: false, error: "Plan request failed (500)" })
  // A success body on a failed status is still a failure.
  assert.equal(planView(500, routeBody("run the test suite")).ok, false)
})

test("requestPlan posts the intent to the plan route and never throws", async () => {
  const calls = []
  const body = routeBody("Create a landing page")
  const view = await requestPlan("Create a landing page", async (url, init) => {
    calls.push({ url, init })
    return { status: 200, json: async () => body }
  })
  assert.equal(view.ok, true)
  assert.equal(calls[0].url, PLAN_ROUTE)
  assert.equal(PLAN_ROUTE, "/api/osiris/plan")
  assert.deepEqual(JSON.parse(calls[0].init.body), { intent: "Create a landing page" })
  assert.equal(calls[0].init.method, "POST")
  assert.equal(calls[0].init.cache, "no-store")

  assert.deepEqual(await requestPlan("x", async () => { throw new Error("offline") }), { ok: false, error: "Cannot reach the plan route." })
  assert.deepEqual(await requestPlan("x", async () => ({ status: 502, json: async () => { throw new Error("html") } })), { ok: false, error: "Plan request failed (502)" })
})

test("the log records a proposal and that nothing is authorized", () => {
  const view = planView(200, routeBody("fix the typo in README.md"))
  const events = planEvents(view)
  assert.equal(events.length, 2)
  assert.equal(events[0], `PLAN_PROPOSED: ${view.planId} (${view.steps.length} steps, plan_schema_v1 valid)`)
  assert.match(events[1], /^EXECUTION_NOT_AUTHORIZED: \d+ blockers?$/)
  assert.deepEqual(planEvents({ ok: false, error: "Cannot reach the plan route." }), ["PLAN_UNAVAILABLE: Cannot reach the plan route."])
  for (const event of [...events, ...planEvents({ ok: false, error: "x" })]) assert.doesNotMatch(event, /EXECUTED|AUTHORIZED: (?!\d)/)
})

test("the Bridge asks the planner and no longer simulates processing or execution", () => {
  const page = read("app/osiris-bridge/page.tsx")
  assert.match(page, /import \{ planEvents, requestPlan, type PlanView \} from "@\/lib\/osiris\/plan-view"/)
  assert.match(page, /const plan = await requestPlan\(text\)/)
  assert.doesNotMatch(page, /Simulate NLP processing/)
  assert.doesNotMatch(page, /setTimeout\(resolve, 1500\)/)
  assert.doesNotMatch(page, /DIRECTIVE_EXECUTED/)
  assert.match(page, /NOT AUTHORIZED · nothing was executed/)
})

test("the Bridge no longer labels its 32-bit session hash as SHA-256", () => {
  const page = read("app/osiris-bridge/page.tsx")
  assert.doesNotMatch(page, /SHA-256/)
  assert.match(page, /local id \{entry\.hash\} \(32-bit, not a receipt\)/)
  assert.match(page, /It is not a receipt chain/)
})
