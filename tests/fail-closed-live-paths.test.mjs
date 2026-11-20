// Live paths: host performance, chat refusals, and labeled local quantum runs.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { backendRequiredRefusal } from "../lib/osiris/contracts.ts"
import { bridgeStatusView } from "../lib/osiris/bridge-status.ts"
import { acceptChatResponse, chatRefusalView, chatTelemetryFromBody } from "../lib/osiris/chat-reply.ts"
import { readHostPerformance } from "../lib/osiris/host-metrics.ts"
import { resolveQuantumRun } from "../lib/quantum/run-fallback.ts"
import { QUANTUM_TEMPLATES, simulateSource } from "../lib/quantum/engine.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

function keysOf(value, out = []) {
  if (!value || typeof value !== "object") return out
  for (const [key, child] of Object.entries(value)) {
    out.push(key)
    keysOf(child, out)
  }
  return out
}

test("/api/performance returns host fields and no gate_fidelity", () => {
  const route = read("app/api/performance/route.ts")
  const getSrc = route.slice(route.indexOf("export async function GET"), route.indexOf("export async function POST"))
  assert.match(getSrc, /return NextResponse\.json\(readHostPerformance\(\)/)
  assert.doesNotMatch(getSrc, /backendRequiredRefusal|gate_fidelity|coherence|entanglement/)
  assert.doesNotMatch(route, /gate_fidelity|coherence_time|entanglement/)

  const body = readHostPerformance()
  assert.deepEqual(Object.keys(body).sort(), ["cpu", "memory", "uptime_seconds"])
  assert.deepEqual(Object.keys(body.cpu).sort(), ["cores", "model", "speed_mhz"])
  assert.deepEqual(Object.keys(body.memory).sort(), [
    "external_bytes",
    "heap_total_bytes",
    "heap_used_bytes",
    "rss_bytes",
    "total_bytes",
  ])
  assert.equal(Number.isInteger(body.cpu.cores), true)
  assert.ok(body.cpu.cores >= 1)
  assert.equal(typeof body.memory.total_bytes, "number")
  assert.ok(body.memory.total_bytes > 0)
  assert.equal(typeof body.memory.rss_bytes, "number")
  assert.equal(typeof body.memory.heap_used_bytes, "number")
  assert.equal(typeof body.memory.heap_total_bytes, "number")
  assert.equal(typeof body.memory.external_bytes, "number")
  assert.equal(typeof body.uptime_seconds, "number")
  assert.ok(body.uptime_seconds >= 0)
  for (const banned of ["gate_fidelity", "coherence", "coherence_time", "entanglement", "entanglement_pairs", "qubits_active", "quantum"]) {
    assert.equal(keysOf(body).includes(banned), false, banned)
  }

  const page = read("app/performance/page.tsx")
  assert.match(page, /if \(!response\.ok\)/)
  assert.match(page, /BACKEND_REQUIRED/)
  const chartCall = page.indexOf("setMemoryHistory((")
  assert.ok(chartCall > 0)
  const beforeChart = page.slice(0, chartCall)
  assert.match(beforeChart, /if \(!response\.ok\)/)
  assert.match(beforeChart, /isHostPerformance/)
})

test("a BACKEND_REQUIRED body is not stored as chat telemetry", () => {
  const body = backendRequiredRefusal("POST /api/noncausal-lm/chat")
  assert.equal(chatTelemetryFromBody(503, body), null)
  assert.equal(acceptChatResponse(503, body), null)
  assert.equal(chatRefusalView(503, body).error_code, "BACKEND_REQUIRED")
  assert.match(chatRefusalView(503, body).message, /unconfigured/)

  const disguised = {
    ...body,
    success: true,
    timestamp: "2026-11-20T00:00:00Z",
    telemetry: { phi: 0.9, conscious: true, tokens: 4, lambda_phi: 0, theta_lock: 1, generation: 2 },
    plan: { summary: "no", actions: [], phi: 0.9, conscious: true, theta_lock: 1, confidence: 1 },
  }
  assert.equal(chatTelemetryFromBody(200, disguised), null)
  assert.equal(acceptChatResponse(200, disguised), null)
  assert.equal(chatTelemetryFromBody(503, disguised), null)

  const dash = read("components/noncausal-lm-dashboard.tsx")
  assert.doesNotMatch(dash, /data:\s*ChatResponse|as ChatResponse\b/)
  assert.doesNotMatch(dash, /setTelemetry\(data/)
  assert.match(dash, /chatTelemetryFromBody/)
  assert.match(dash, /acceptChatResponse/)
  assert.match(dash, /setTelemetry\(accepted\)/)
  assert.match(dash, /setTelemetry\(accepted\.telemetry\)/)
})

test("quantum run does not replace a policy refusal with the local simulator", () => {
  let calls = 0
  const local = () => {
    calls += 1
    return simulateSource(QUANTUM_TEMPLATES[0].source, { shots: 32, seed: 1 })
  }
  const denied = resolveQuantumRun(403, { error_code: "UNAUTHORIZED", status: "REFUSED", message: "no" }, local)
  assert.equal(denied.kind, "refusal")
  assert.equal(calls, 0)
  const required = resolveQuantumRun(503, backendRequiredRefusal("POST /api/quantum/run"), local)
  assert.equal(required.kind, "refusal")
  assert.equal(required.refusal.error_code, "BACKEND_REQUIRED")
  assert.equal(calls, 0)
  const badRequest = resolveQuantumRun(400, { ok: false, error: "Circuit source is required." }, local)
  assert.equal(badRequest.kind, "refusal")
  assert.match(badRequest.refusal.message, /Circuit source is required/)
  assert.equal(calls, 0)

  const sim = local()
  assert.equal(calls, 1)
  const accepted = resolveQuantumRun(200, sim, () => {
    throw new Error("labeled local result must be used as returned")
  })
  assert.equal(accepted.kind, "simulation")
  assert.equal(accepted.result.receipt.evidence_class, "SIMULATED")
  assert.equal(accepted.result.receipt.hardware, false)

  const claimedHardware = resolveQuantumRun(200, { ...sim, receipt: { ...sim.receipt, hardware: true } }, () => {
    throw new Error("hardware claim must not fall back")
  })
  assert.equal(claimedHardware.kind, "refusal")

  const offline = resolveQuantumRun(null, null, () => sim)
  assert.equal(offline.kind, "simulation")
  assert.equal(offline.result.receipt.evidence_class, "SIMULATED")
  const unlabeled = resolveQuantumRun(null, null, () => ({ ...sim, receipt: { ...sim.receipt, evidence_class: "MEASURED" } }))
  assert.equal(unlabeled.kind, "refusal")
})

test("bridge status names a device only when the payload does", () => {
  const refused = bridgeStatusView(503, backendRequiredRefusal("GET /api/quantum-bridge/status"))
  assert.equal(refused.deviceName, null)
  assert.equal(refused.connected, false)
  assert.equal(refused.refusal.error_code, "BACKEND_REQUIRED")
  assert.match(refused.refusal.message, /unconfigured/)

  const metaOnly = bridgeStatusView(200, { connected: true, backend: { service: "osiris-ide-api", api_version: "1.6.0" } })
  assert.equal(metaOnly.deviceName, null)
  assert.equal(metaOnly.connected, false)
  assert.equal(metaOnly.refusal.error_code, "BACKEND_REQUIRED")

  const named = bridgeStatusView(200, { connected: true, device_name: "Pixel 9" })
  assert.equal(named.deviceName, "Pixel 9")
  assert.equal(named.connected, true)
  assert.equal(named.refusal, null)

  const namedOffline = bridgeStatusView(200, { connected: false, deviceName: "Pixel 9" })
  assert.equal(namedOffline.deviceName, "Pixel 9")
  assert.equal(namedOffline.connected, false)
})
