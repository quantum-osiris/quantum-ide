// Contract tests for the OSIRIS planner (lib/osiris/plan.ts).
//
//   pnpm test        (node --test "tests/**/*.test.mjs"; Node 24 loads the TypeScript by type stripping)
//
// The Python planner (osiris/planner.py) is the reference. Its outputs are pinned in
// osiris/contracts/fixtures/plan_vectors_v1.json, and the plans built here are pinned in
// plan_from_typescript_v1.json, which the Python suite (osiris/tests) validates in turn.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  artifactHash,
  buildPlan,
  crsmProjector,
  deduceIntent,
  DEFAULT_DOMAIN,
  enforceGates,
  executionBlockers,
  GAMMA_MAX,
  isValidDomain,
  LAMBDA_DELTA_MIN,
  MAX_INTENT_CHARS,
  pyRound,
  pythonJsonString,
  STEP_TYPES,
  validateAgainstSchema,
} from "../lib/osiris/plan.ts"

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8")
const readJson = (rel) => JSON.parse(read(rel))

const schema = readJson("osiris/contracts/plan_schema_v1.json")
const vectors = readJson("osiris/contracts/fixtures/plan_vectors_v1.json")
const tsPlans = readJson("osiris/contracts/fixtures/plan_from_typescript_v1.json")
const legacy = readJson("osiris/contracts/fixtures/plan_legacy_route_shape.json")
const invalid = readJson("osiris/contracts/fixtures/plan_invalid_cases_v1.json")

/** JSON has no negative zero: Python writes -0.0 where JavaScript writes 0. */
const viaJson = (value) => JSON.parse(JSON.stringify(value))

const NOW = new Date("2026-11-15T12:00:00.000Z")

// --- parity with osiris/planner.py -------------------------------------------------------------

test("artifactHash equals compute_artifact_hash for every pinned text", () => {
  assert.ok(vectors.hash_vectors.length >= 9)
  for (const { text, sha256 } of vectors.hash_vectors) {
    assert.equal(artifactHash(text), sha256, `hash of ${JSON.stringify(text)}`)
  }
})

test("pythonJsonString escapes exactly what json.dumps escapes", () => {
  assert.equal(pythonJsonString("plain"), '"plain"')
  assert.equal(pythonJsonString('a"b\\c'), '"a\\"b\\\\c"')
  assert.equal(pythonJsonString("\n\t\r\b\f"), '"\\n\\t\\r\\b\\f"')
  assert.equal(pythonJsonString("\u0001"), '"\\u0001"')
  assert.equal(pythonJsonString("~"), '"~"')
  assert.equal(pythonJsonString("\u007f"), '"\\u007f"')
  assert.equal(pythonJsonString("é"), '"\\u00e9"')
  assert.equal(pythonJsonString("\u{1f9ec}"), '"\\ud83e\\uddec"')
  assert.equal(pythonJsonString(" "), '"\\u2028"')
  assert.equal(pythonJsonString("a/b"), '"a/b"')
})

test("crsmProjector and enforceGates equal the Python planner for every pinned plan", () => {
  assert.ok(vectors.projection_vectors.length >= 10)
  for (const v of vectors.projection_vectors) {
    const projection = crsmProjector(v.steps, v.workspace_snapshot ?? undefined)
    assert.deepEqual(viaJson(projection), viaJson(v.projection), `projection of ${v.name}`)
    assert.equal(enforceGates(projection).ok, v.gates_pass, `gates of ${v.name}`)
  }
})

test("pyRound equals Python's round for every pinned value", () => {
  // Expected values come from Python itself (round_vectors), not from this file.
  assert.ok(vectors.round_vectors.length >= 400)
  for (const { x, ndigits, result } of vectors.round_vectors) {
    assert.equal(pyRound(x, ndigits) + 0, result + 0, `round(${x}, ${ndigits})`)
  }
  // The same rule at other digit counts: exact binary ties go to the even neighbour.
  for (const [x, ndigits, expected] of [
    [0.5, 0, 0],
    [1.5, 0, 2],
    [2.5, 0, 2],
    [0.125, 2, 0.12],
    [0.375, 2, 0.38],
    [-0.125, 2, -0.12],
  ]) {
    assert.equal(pyRound(x, ndigits) + 0, expected, `round(${x}, ${ndigits})`)
  }
  assert.ok(Number.isNaN(pyRound(Number.NaN, 4)))
  assert.equal(pyRound(Number.POSITIVE_INFINITY, 4), Number.POSITIVE_INFINITY)
})

test("the gate limits are the ones in osiris/planner.py", () => {
  const source = read("osiris/planner.py")
  assert.match(source, /^GAMMA_MAX = 0\.3$/m)
  assert.match(source, /if lambda_delta < -0\.05:/)
  assert.equal(GAMMA_MAX, 0.3)
  assert.equal(LAMBDA_DELTA_MIN, -0.05)
  const projection = (gamma_estimate, lambda_delta) => ({
    projection_version: "1.0",
    axes: { chi_3_structural: 0, chi_7_entropic: 0, chi_11_sovereignty: 0 },
    invariants: { lambda_delta, phi_delta: 0, gamma_estimate },
  })
  assert.deepEqual(enforceGates(projection(0.29, 0)), { ok: true })
  assert.deepEqual(enforceGates(projection(0.3, 0)), { ok: false, reason: "gamma_exceeds", value: 0.3, limit: 0.3 })
  assert.deepEqual(enforceGates(projection(0, -0.05)), { ok: true })
  assert.deepEqual(enforceGates(projection(0, -0.051)), { ok: false, reason: "lambda_drop", value: -0.051, limit: -0.05 })
})

test("the step types and the default domain are the ones in the schema and the Executor", () => {
  assert.deepEqual([...STEP_TYPES], schema.properties.steps.items.properties.type.enum)
  assert.match(read("osiris/planner.py"), /os\.environ\.get\("OSIRIS_ACTIVE_DOMAIN", "dnalang\.io"\)/)
  assert.equal(DEFAULT_DOMAIN, "dnalang.io")
})

// --- the artifact ------------------------------------------------------------------------------

test("every plan buildPlan produces validates against plan_schema_v1.json", () => {
  const intents = [
    "Create a landing page",
    "fix the typo in README.md",
    "delete the old build output",
    "run the test suite",
    "what does this repository do?",
    "x",
    "a".repeat(MAX_INTENT_CHARS),
    "¿Qué es Λ? 量子 \u{1f9ec}",
    'quotes " and \\ backslashes \n and newlines',
  ]
  for (const intent of intents) {
    for (const domain of [undefined, "example.org", "localhost"]) {
      const plan = buildPlan({ intent, domain })
      assert.deepEqual(validateAgainstSchema(plan, schema), [], `plan for ${JSON.stringify(intent.slice(0, 40))}`)
      // What a client receives is the JSON form.
      assert.deepEqual(validateAgainstSchema(viaJson(plan), schema), [])
    }
  }
})

test("a plan is a proposal: never confirmed, and its constraints deny writes and network use", () => {
  for (const intent of ["Create a landing page", "delete everything", "run npm install", "deploy to production", "hello"]) {
    const plan = buildPlan({ intent, now: NOW })
    assert.equal(plan.authority.confirmed, false)
    assert.equal(plan.constraints.write_allowed, false)
    assert.equal(plan.constraints.network_allowed, false)
    assert.equal(plan.constraints.quantum_domain, "read-only")
    assert.ok(executionBlockers(plan).length >= 1)
    assert.match(executionBlockers(plan)[0], /^authority\.confirmed is false/)
  }
})

test("no request field can produce a confirmed plan", () => {
  // buildPlan reads only intent, domain and now; anything else a caller adds is ignored.
  const plan = buildPlan({ intent: "create it", domain: "dnalang.io", now: NOW, confirmed: true, authority: { confirmed: true } })
  assert.equal(plan.authority.confirmed, false)
  assert.equal(plan.constraints.write_allowed, false)
})

test("meta carries the reference planner's identifiers", () => {
  const plan = buildPlan({ intent: "Create a landing page", now: NOW })
  assert.equal(plan.plan_version, "1.0")
  assert.equal(plan.meta.plan_id, "plan-1794744000000")
  assert.equal(plan.meta.created_at, "2026-11-15T12:00:00.000Z")
  assert.equal(plan.meta.planner_hash, "a8e4fa1d6f0b6ea4fd92f2c69e81a4c8644ed1588c007375f152ce776ab8b615")
  assert.equal(plan.meta.intent_id, "intent-a8e4fa1d")
  assert.equal(plan.meta.intent, "Create a landing page")
  assert.equal(plan.authority.domain, "dnalang.io")
  assert.deepEqual(
    plan.steps.map((s) => s.id),
    ["S1", "S2"],
  )
})

test("execution_level is modify for any plan that would change state, read otherwise", () => {
  const level = (intent) => buildPlan({ intent, now: NOW }).authority.execution_level
  assert.equal(level("Create a landing page"), "modify") // create_file (the old route said "read")
  assert.equal(level("fix the typo"), "modify") // edit_file
  assert.equal(level("delete the old file"), "modify") // delete_file
  assert.equal(level("run the test suite"), "modify") // run_command
  assert.equal(level("what does this repository do?"), "read") // verify only
})

test("crsm_axes_touched lists the axes with a non-zero projection", () => {
  assert.deepEqual(buildPlan({ intent: "Create a landing page" }).constraints.crsm_axes_touched, ["chi_3_structural"])
  assert.deepEqual(buildPlan({ intent: "what does this repository do?" }).constraints.crsm_axes_touched, [])
})

test("the committed TypeScript plans are exactly what buildPlan produces", () => {
  assert.ok(tsPlans.cases.length >= 6)
  for (const { input, plan } of tsPlans.cases) {
    const built = buildPlan({ intent: input.intent, domain: input.domain, now: new Date(input.now) })
    assert.deepEqual(viaJson(built), plan, `fixture for ${JSON.stringify(input.intent)}`)
    assert.deepEqual(validateAgainstSchema(plan, schema), [])
  }
})

// --- regression: the shape the route returned before -------------------------------------------

test("the plan the route used to return is rejected, for the reasons recorded with it", () => {
  assert.deepEqual(validateAgainstSchema(legacy.plan, schema), legacy.violations)
})

test("the keyword classifier compares shares with shares", () => {
  // Before, a later class had to beat the earlier winner's boosted confidence, so both of
  // these were classified create_component.
  assert.equal(deduceIntent("delete the old build output").intent_class, "delete_file")
  assert.equal(deduceIntent("add fix to update").intent_class, "edit_file")
  assert.equal(deduceIntent("Create a new component").intent_class, "create_component")
  assert.equal(deduceIntent("Create a new component").confidence, 0.8999999999999999)
  assert.equal(deduceIntent("create new add build component").confidence, 0.95)
  assert.deepEqual(deduceIntent("hello there"), {
    intent_class: "general_query",
    confidence: 0.5,
    steps: [{ id: "S1", type: "verify", description: "Process general query" }],
  })
})

// --- the validator -----------------------------------------------------------------------------

test("every broken plan is rejected at the place it is broken", () => {
  assert.ok(invalid.cases.length >= 30)
  for (const { name, path, plan } of invalid.cases) {
    const violations = validateAgainstSchema(plan, schema)
    assert.ok(violations.length >= 1, `${name} must be rejected`)
    assert.ok(
      violations.some((v) => v.startsWith(`${path}:`)),
      `${name}: expected a violation at ${path}, found ${JSON.stringify(violations)}`,
    )
  }
})

test("created_at must be an RFC 3339 date-time", () => {
  const withCreatedAt = (created_at) => {
    const plan = viaJson(buildPlan({ intent: "Create a landing page", now: NOW }))
    plan.meta.created_at = created_at
    return validateAgainstSchema(plan, schema)
  }
  for (const good of ["2026-11-15T12:00:00Z", "2026-11-15T12:00:00.123Z", "2026-11-15T12:00:00+00:00", "2026-11-15T07:00:00.5-05:00"]) {
    assert.deepEqual(withCreatedAt(good), [], good)
  }
  for (const bad of ["yesterday", "2026-11-15", "2026-11-15 12:00:00Z", "2026-11-15T12:00:00", "1794744000000", ""]) {
    assert.deepEqual(withCreatedAt(bad), ["$.meta.created_at: not an RFC 3339 date-time"], bad)
  }
})

test("a schema keyword the validator does not implement is a violation, not a pass", () => {
  assert.deepEqual(validateAgainstSchema("abc", { type: "string", pattern: "^a" }), ['$: unsupported schema keyword "pattern"'])
  assert.deepEqual(validateAgainstSchema({}, { additionalProperties: false }), ['$: unsupported schema keyword "additionalProperties"'])
  assert.deepEqual(validateAgainstSchema(1, { type: ["string", "number"] }), ['$: unsupported schema keyword "type" with a list of types'])
  assert.deepEqual(validateAgainstSchema("x", { type: "string", format: "email" }), ['$: unsupported format "email"'])
})

test("required and properties look at own properties only", () => {
  // Every object inherits "constructor" and "toString"; neither satisfies a required property.
  assert.deepEqual(validateAgainstSchema({}, { type: "object", required: ["constructor", "toString"] }), [
    '$: missing required property "constructor"',
    '$: missing required property "toString"',
  ])
  assert.deepEqual(validateAgainstSchema({}, { type: "object", properties: { toString: { type: "string" } } }), [])
})

test("the validator distinguishes the JSON types", () => {
  const check = (value, type) => validateAgainstSchema(value, { type }).length === 0
  assert.ok(check("a", "string") && !check(1, "string") && !check(null, "string"))
  assert.ok(check(1.5, "number") && !check("1.5", "number") && !check(true, "number"))
  assert.ok(check(true, "boolean") && !check("true", "boolean") && !check(0, "boolean"))
  assert.ok(check({}, "object") && !check([], "object") && !check(null, "object"))
  assert.ok(check([], "array") && !check({}, "array"))
  assert.ok(check(2, "integer") && !check(2.5, "integer"))
})

// --- request-side checks used by the route -----------------------------------------------------

test("isValidDomain accepts hostnames and nothing else", () => {
  for (const good of ["dnalang.io", "localhost", "a-b.example.org", "EXAMPLE.org", "xn--bcher-kva.example", "a.b.c.d.e", "1.2.3.4"]) {
    assert.ok(isValidDomain(good), good)
  }
  const tooLong = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(63)}` // 255 characters
  for (const bad of [
    "", " ", "-a.com", "a-.com", "a..b", ".a.com", "a.com.", "a.com/path", "http://a.com", "a.com:443", "exa mple.com",
    "a.com\n", "a_b.com", "é.com", `${"a".repeat(64)}.com`, tooLong, null, undefined, 5, {}, ["dnalang.io"],
  ]) {
    assert.ok(!isValidDomain(bad), JSON.stringify(bad))
  }
})

test("executionBlockers names what gates 2, 3 and 5 would refuse", () => {
  assert.deepEqual(executionBlockers(buildPlan({ intent: "fix the typo in README.md" })), [
    "authority.confirmed is false: an operator has not confirmed this plan",
    "S1: edit_file needs constraints.write_allowed",
    "S1: edit_file has no diff",
  ])
  assert.deepEqual(executionBlockers(buildPlan({ intent: "run the test suite" })), [
    "authority.confirmed is false: an operator has not confirmed this plan",
    "S1: run_command has no command",
  ])
  assert.deepEqual(executionBlockers(buildPlan({ intent: "what does this repository do?" })), [
    "authority.confirmed is false: an operator has not confirmed this plan",
  ])
  // An artifact that an operator confirmed and that carries what its steps need has none.
  assert.deepEqual(
    executionBlockers({
      authority: { confirmed: true },
      constraints: { write_allowed: true },
      steps: [
        { id: "S1", type: "edit_file", path: "README.md", diff: "--- a\n+++ b\n" },
        { id: "S2", type: "run_command", command: "pnpm test" },
        { id: "S3", type: "verify" },
      ],
    }),
    [],
  )
})

// --- the module itself -------------------------------------------------------------------------

test("lib/osiris/plan.ts is plain ASCII and imports nothing local", () => {
  const source = read("lib/osiris/plan.ts")
  const nonAscii = [...source].filter((c) => c.codePointAt(0) > 0x7e || (c.codePointAt(0) < 0x20 && c !== "\n"))
  assert.deepEqual(nonAscii, [])
  const imports = [...source.matchAll(/^import .* from "([^"]+)"/gm)].map((m) => m[1])
  assert.deepEqual(imports, ["node:crypto"])
})
