// Host metrics are real process readings. A BACKEND_REQUIRED body is never stored as chat telemetry,
// and a policy refusal is never replaced by the local quantum engine.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readHostPerformance } from "../lib/osiris/host-metrics.ts"
import { chatTelemetryFromBody } from "../lib/osiris/chat-reply.ts"
import { resolveQuantumRun } from "../lib/quantum/run-fallback.ts"
import { QUANTUM_TEMPLATES, simulateSource } from "../lib/quantum/engine.ts"

const bell = QUANTUM_TEMPLATES[0].source

test("GET /api/performance payload is host fields and has no gate_fidelity", () => {
  const body = readHostPerformance()
  assert.equal(typeof body.cpu.cores, "number")
  assert.ok(body.cpu.cores >= 1)
  assert.equal(typeof body.memory.total_bytes, "number")
  assert.ok(body.memory.total_bytes > 0)
  assert.equal(typeof body.memory.rss_bytes, "number")
  assert.equal(typeof body.memory.heap_used_bytes, "number")
  assert.equal(typeof body.uptime_seconds, "number")
  assert.ok(body.uptime_seconds >= 0)
  const serialized = JSON.stringify(body)
  assert.equal(serialized.includes("gate_fidelity"), false)
  assert.equal(serialized.includes("coherence_time"), false)
  assert.equal(serialized.includes("entanglement"), false)
  assert.equal("quantum" in body, false)
})

test("a BACKEND_REQUIRED body is not stored as chat telemetry", () => {
  const refusal = {
    error_code: "BACKEND_REQUIRED",
    status: "REFUSED",
    message: "POST /api/noncausal-lm/chat",
    telemetry: { phi: 0.99, conscious: true, tokens: 1, generation: 1 },
  }
  assert.equal(chatTelemetryFromBody(503, refusal), null)
  assert.equal(chatTelemetryFromBody(200, refusal), null)
})

test("a policy refusal is not replaced by the local simulator", () => {
  let called = false
  const local = () => {
    called = true
    return simulateSource(bell, { shots: 8, seed: 1 })
  }
  const outcome = resolveQuantumRun(
    403,
    { status: "REFUSED", error_code: "POLICY_VIOLATION", message: "Gate 0 required" },
    local,
  )
  assert.equal(called, false)
  assert.equal(outcome.kind, "refusal")
  if (outcome.kind === "refusal") {
    assert.equal(outcome.refusal.error_code, "POLICY_VIOLATION")
  }
})

test("network failure falls back only to a labeled local simulation", () => {
  const outcome = resolveQuantumRun(null, null, () => simulateSource(bell, { shots: 8, seed: 1 }))
  assert.equal(outcome.kind, "simulation")
  if (outcome.kind === "simulation") {
    assert.equal(outcome.result.receipt.evidence_class, "SIMULATED")
    assert.equal(outcome.result.receipt.hardware, false)
  }
})
