#!/usr/bin/env node
// Regenerates the fixtures that the TypeScript planner (lib/osiris/plan.ts) owns:
//
//   osiris/contracts/fixtures/plan_from_typescript_v1.json   plans built by buildPlan()
//   osiris/contracts/fixtures/plan_invalid_cases_v1.json     one broken copy per contract rule
//
// Both test suites read them: `node --test "tests/**/*.test.mjs"` checks that buildPlan still
// produces exactly these plans, and `python3 -B -m unittest discover -s osiris/tests` checks them
// with the Python planner's validator, hashing, measurable gates and Executor.
//
// Run from the repository root:  node tests/generate-plan-fixtures.mjs
import { writeFileSync } from "node:fs"
import { buildPlan } from "../lib/osiris/plan.ts"

const NOW = "2026-11-15T12:00:00.000Z"
const INPUTS = [
  { intent: "Create a landing page" },
  { intent: "fix the typo in README.md" },
  { intent: "run the test suite" },
  { intent: "delete the old build output", domain: "example.org" },
  { intent: "what does this repository do?" },
  { intent: "\u00bfQu\u00e9 es \u039b? \u91cf\u5b50 \u{1f9ec}" },
]

/** JSON text with every non-ASCII character escaped, like Python's json.dumps. */
const asciiJson = (value) =>
  JSON.stringify(value, null, 2).replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")) + "\n"

const write = (name, value) => {
  writeFileSync(new URL(`../osiris/contracts/fixtures/${name}`, import.meta.url), asciiJson(value))
  console.log(`wrote osiris/contracts/fixtures/${name}`)
}

const cases = INPUTS.map((input) => ({
  input: { ...input, now: NOW },
  plan: buildPlan({ ...input, now: new Date(NOW) }),
}))

write("plan_from_typescript_v1.json", {
  generated_by: "tests/generate-plan-fixtures.mjs",
  reference: "lib/osiris/plan.ts: buildPlan",
  cases,
})

// Each case breaks one rule of plan_v1.json / plan_schema_v1.json in an otherwise valid plan.
// `path` is where the violation is, in the notation of validateAgainstSchema().
const MUTATIONS = [
  ["missing_meta", "$", (p) => delete p.meta],
  ["missing_authority", "$", (p) => delete p.authority],
  ["missing_steps", "$", (p) => delete p.steps],
  ["missing_validation", "$", (p) => delete p.validation],
  ["missing_plan_version", "$", (p) => delete p.plan_version],
  ["plan_version_is_not_1_0", "$.plan_version", (p) => (p.plan_version = "2.0")],
  ["meta_is_not_an_object", "$.meta", (p) => (p.meta = "meta")],
  ["meta_missing_plan_id", "$.meta", (p) => delete p.meta.plan_id],
  ["meta_missing_intent_id", "$.meta", (p) => delete p.meta.intent_id],
  ["meta_missing_created_at", "$.meta", (p) => delete p.meta.created_at],
  ["meta_missing_planner_hash", "$.meta", (p) => delete p.meta.planner_hash],
  ["meta_plan_id_is_a_number", "$.meta.plan_id", (p) => (p.meta.plan_id = 1763208000000)],
  ["meta_planner_hash_not_sha256", "$.meta.planner_hash", (p) => (p.meta.planner_hash = "2d46171b")],
  ["confidence_above_one", "$.meta.confidence", (p) => (p.meta.confidence = 1.5)],
  ["confidence_below_zero", "$.meta.confidence", (p) => (p.meta.confidence = -0.1)],
  ["confidence_is_a_string", "$.meta.confidence", (p) => (p.meta.confidence = "0.9")],
  ["authority_missing_domain", "$.authority", (p) => delete p.authority.domain],
  ["authority_missing_execution_level", "$.authority", (p) => delete p.authority.execution_level],
  ["authority_missing_confirmed", "$.authority", (p) => delete p.authority.confirmed],
  ["authority_confirmed_is_a_string", "$.authority.confirmed", (p) => (p.authority.confirmed = "false")],
  ["authority_confirmed_is_null", "$.authority.confirmed", (p) => (p.authority.confirmed = null)],
  ["authority_unknown_execution_level", "$.authority.execution_level", (p) => (p.authority.execution_level = "admin")],
  ["constraints_write_allowed_is_a_string", "$.constraints.write_allowed", (p) => (p.constraints.write_allowed = "no")],
  ["constraints_unexpected_property", "$.constraints", (p) => (p.constraints.crsm_axes_touched = ["chi_3"])],
  ["steps_is_empty", "$.steps", (p) => (p.steps = [])],
  ["steps_is_not_an_array", "$.steps", (p) => (p.steps = { S1: p.steps[0] })],
  ["step_missing_id", "$.steps[0]", (p) => delete p.steps[0].id],
  ["step_missing_type", "$.steps[0]", (p) => delete p.steps[0].type],
  ["step_unknown_type", "$.steps[1].type", (p) => (p.steps[1].type = "shell")],
  ["step_id_is_a_number", "$.steps[0].id", (p) => (p.steps[0].id = 1)],
  ["step_diff_is_not_a_string", "$.steps[0].diff", (p) => (p.steps[0].diff = ["-old", "+new"])],
  ["step_raw_command_forbidden", "$.steps[0]", (p) => (p.steps[0].command = "rm -rf /")],
  ["step_argv_is_empty", "$.steps[0].argv", (p) => (p.steps[0].argv = [])],
  ["step_argv_contains_empty_string", "$.steps[0].argv[0]", (p) => (p.steps[0].argv = [""])],
  ["validation_preconditions_is_a_string", "$.validation.preconditions", (p) => (p.validation.preconditions = "workspace_exists")],
  ["gates_missing_passed", "$.gates", (p) => delete p.gates.passed],
  ["gates_too_few_checks", "$.gates.checks", (p) => (p.gates.checks = p.gates.checks.slice(0, 3))],
  ["gates_invalid_measured_type", "$.gates.checks[0].measured", (p) => (p.gates.checks[0].measured = true)],
]

write("plan_invalid_cases_v1.json", {
  generated_by: "tests/generate-plan-fixtures.mjs",
  base: "cases[0].plan of plan_from_typescript_v1.json",
  cases: [
    ...MUTATIONS.map(([name, path, mutate]) => {
      const plan = structuredClone(cases[0].plan)
      mutate(plan)
      return { name, path, plan }
    }),
    { name: "plan_is_an_array", path: "$", plan: [cases[0].plan] },
    { name: "plan_is_null", path: "$", plan: null },
  ],
})
