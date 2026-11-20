// Tests for canonical contract parity, fail-closed schema validation, multi-header auth, and zero-mock API routes.
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import {
  backendRequiredRefusal,
  loadContractSchema,
  unauthorizedCommandRefusal,
  validateContract,
  verifyAuthHeaders,
} from "../lib/osiris/contracts.ts"
import { buildPlan } from "../lib/osiris/plan.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const CONTRACTS = ["plan_v1.json", "execution_v1.json", "receipt_v1.json", "agent_task_v1.json"]

function walkRouteFiles(dir) {
  const out = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...walkRouteFiles(full))
    else if (entry === "route.ts") out.push(full)
  }
  return out
}

test("canonical contracts load cleanly and match osiris-cli contracts byte-for-byte", () => {
  const cliContractsDir = path.resolve(ROOT, "../osiris-cli/contracts")
  const contractsSrc = readFileSync(path.join(ROOT, "lib", "osiris", "contracts.ts"), "utf8")
  // Static JSON imports ensure Turbopack/Vercel serverless bundles resolve each contract distinctly.
  assert.doesNotMatch(contractsSrc, /new URL\([^)]*contracts\/\$\{/)
  for (const name of CONTRACTS) {
    const schema = loadContractSchema(name)
    assert.equal(schema.type, "object", name)
    assert.ok(String(schema.$id ?? "").endsWith(`/${name}`), `expected $id ending with /${name}, got ${schema.$id}`)
    const localBytes = readFileSync(path.join(ROOT, "contracts", name), "utf8")
    if (existsSync(path.join(cliContractsDir, name))) {
      const cliBytes = readFileSync(path.join(cliContractsDir, name), "utf8")
      assert.equal(localBytes, cliBytes, `Contract drift detected in ${name}`)
    }
  }
})

test("plan_v1.json validates buildPlan output and refuses malformed plans", () => {
  const plan = buildPlan({ intent: "run the test suite", now: new Date("2026-11-16T12:00:00.000Z") })
  assert.deepEqual(validateContract("plan_v1.json", plan), { ok: true })

  const argvPlan = {
    ...plan,
    steps: [{ id: "S1", type: "run_command", argv: ["pytest", "-q"], cwd: "." }],
  }
  assert.deepEqual(validateContract("plan_v1.json", argvPlan), { ok: true })

  const rawCommandPlan = {
    ...plan,
    steps: [{ id: "S1", type: "run_command", command: "pytest -q" }],
  }
  const rawRes = validateContract("plan_v1.json", rawCommandPlan)
  assert.equal(rawRes.ok, false)
  assert.equal(rawRes.refusal.error_code, "SCHEMA_VALIDATION_FAILED")

  const badPlan = { ...plan, plan_version: "2.0" }
  const res = validateContract("plan_v1.json", badPlan)
  assert.equal(res.ok, false)
  assert.equal(res.refusal.error_code, "SCHEMA_VALIDATION_FAILED")
  assert.equal(res.refusal.status, "REFUSED")
})

test("execution_v1.json and receipt_v1.json enforce simulated hardware=false invariant", () => {
  const execOk = validateContract("execution_v1.json", {
    execution_version: "1.0",
    job_id: "job_001",
    source: 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nh q[0];\ncx q[0], q[1];',
    source_format: "openqasm3",
    execution_mode: "simulation",
    target_profile: "aer_simulator",
    shots: 1024,
    timeout_seconds: 30,
    governance_permit_id: "permit_sim_001",
  })
  assert.deepEqual(execOk, { ok: true })

  const execBad = validateContract("execution_v1.json", {
    execution_version: "1.0",
    job_id: "job_002",
    source: "organism Bell {}",
    execution_mode: "simulation",
    target_profile: "aer_simulator",
    shots: 0,
    timeout_seconds: 30,
    governance_permit_id: "permit_sim_002",
  })
  assert.equal(execBad.ok, false)
  assert.equal(execBad.refusal.error_code, "SCHEMA_VALIDATION_FAILED")

  const baseReceipt = {
    receipt_version: "1.0",
    receipt_id: "rcpt_001",
    actor: { id: "operator_local", kind: "user" },
    execution_parameters: {
      input_sha256: "a".repeat(64),
      output_sha256: "b".repeat(64),
      target_profile: "aer_simulator",
    },
    timestamps: {
      received_at: "2026-11-16T12:00:00Z",
      dispatched_at: "2026-11-16T12:00:01Z",
      completed_at: "2026-11-16T12:00:02Z",
    },
    state_mutations: [],
    evidence_class: "SIMULATED",
    hardware: false,
    chain_valid: true,
    prev_hash: "0".repeat(64),
    hash: "c".repeat(64),
  }
  assert.deepEqual(validateContract("receipt_v1.json", baseReceipt), { ok: true })
  for (const cls of ["PREVIEW", "SYNDROME_SIMULATED", "STATIC_RECORD"]) {
    assert.deepEqual(validateContract("receipt_v1.json", { ...baseReceipt, evidence_class: cls, hardware: false }), { ok: true })
    const badHw = validateContract("receipt_v1.json", { ...baseReceipt, evidence_class: cls, hardware: true })
    assert.equal(badHw.ok, false, `${cls} with hardware=true must fail`)
  }

  const fakeHardwareSim = validateContract("receipt_v1.json", { ...baseReceipt, hardware: true })
  assert.equal(fakeHardwareSim.ok, false)
  assert.equal(fakeHardwareSim.refusal.error_code, "SCHEMA_VALIDATION_FAILED")
  assert.ok(fakeHardwareSim.refusal.violating_fields.some((v) => v.field === "hardware"))
})

test("agent_task_v1.json validates proposal, review, refusal, and event variants", () => {
  assert.deepEqual(
    validateContract("agent_task_v1.json", {
      type: "proposal",
      department: "Engineering",
      agent: "AURA",
      summary: "Wire governed contract checks",
      options: [{ option_id: "opt_1", description: "Strict v1 contracts", parameters: { strict: true } }],
    }),
    { ok: true },
  )
  assert.deepEqual(
    validateContract("agent_task_v1.json", {
      type: "review",
      department: "Security",
      agent: "Aiden",
      risks: ["Unauthenticated calls"],
      issues: [],
      recommendations: ["Enforce constant-time token comparison"],
    }),
    { ok: true },
  )
  assert.deepEqual(
    validateContract("agent_task_v1.json", {
      type: "refusal",
      status: "REFUSED",
      blockers: ["UNAUTHENTICATED_REQUEST"],
      required_remediations: ["Provide X-OSIRIS-Token"],
    }),
    { ok: true },
  )
  assert.deepEqual(
    validateContract("agent_task_v1.json", {
      type: "event",
      stream: "governance",
      timestamp: "2026-11-16T12:00:00Z",
      payload: { gate: "Gate1_Schema" },
    }),
    { ok: true },
  )
  const badRefusal = validateContract("agent_task_v1.json", {
    type: "refusal",
    status: "COMPLETED",
    blockers: ["UNAUTHENTICATED_REQUEST"],
    required_remediations: [],
  })
  assert.equal(badRefusal.ok, false)
})

test("verifyAuthHeaders accepts X-OSIRIS-Token, X-Session-Token, and Authorization Bearer", () => {
  const secret = "osiris-local-test-secret-token"
  assert.deepEqual(verifyAuthHeaders({ "X-OSIRIS-Token": secret }, secret), { ok: true })
  assert.deepEqual(verifyAuthHeaders({ "x-session-token": secret }, secret), { ok: true })
  assert.deepEqual(verifyAuthHeaders({ Authorization: `Bearer ${secret}` }, secret), { ok: true })

  const missing = verifyAuthHeaders({}, secret)
  assert.equal(missing.ok, false)
  assert.equal(missing.refusal.error_code, "UNAUTHORIZED")

  const wrong = verifyAuthHeaders({ "X-OSIRIS-Token": "wrong-token" }, secret)
  assert.equal(wrong.ok, false)
  assert.equal(wrong.refusal.error_code, "UNAUTHORIZED")
})

test("next.config.mjs enforces strict TypeScript builds and app/api has zero synthetic mocks", () => {
  const nextConfig = readFileSync(path.join(ROOT, "next.config.mjs"), "utf8")
  assert.match(nextConfig, /ignoreBuildErrors:\s*false/)
  assert.doesNotMatch(nextConfig, /ignoreBuildErrors:\s*true/)

  const routes = walkRouteFiles(path.join(ROOT, "app", "api"))
  assert.ok(routes.length >= 35, `Expected >= 35 API route files, found ${routes.length}`)
  for (const file of routes) {
    const rel = path.relative(ROOT, file)
    const src = readFileSync(file, "utf8")
    assert.doesNotMatch(src, /Math\.random\s*\(/, `${rel} contains Math.random()`)
    assert.doesNotMatch(src, /setTimeout\s*\(/, `${rel} contains setTimeout()`)
    assert.doesNotMatch(src, /ibm_brisbane/, `${rel} references retired ibm_brisbane`)
  }

  assert.equal(backendRequiredRefusal("GET /api/test").error_code, "BACKEND_REQUIRED")
  assert.equal(unauthorizedCommandRefusal().error_code, "UNAUTHORIZED_COMMAND")
})
