import assert from "node:assert/strict"
import { test } from "node:test"
import { BLUEQUBIT_CLASSICAL_DEVICES, resolveBlueQubitDevice } from "../lib/bluequbit/router.ts"
import { validateHardwareReleaseRequirements } from "../lib/quantum/evidence-receipt.ts"

// Synthetic shape checks only. No credentials or provider requests.
function violations(parameters = {}, routing = {}) {
  return validateHardwareReleaseRequirements({
    executor: { hardware: true },
    evidence_class: "HARDWARE_VERIFIED",
    execution_parameters: {
      shots: 4096, trials: 5, bootstrap_ci95: [-0.2, 0.1], permutation_p_value: 0,
      provider_job_id: "fixture-01", backend_id: "H2-1", ...parameters,
    },
  }, {
    routing_depth: {
      logical_depth: 1, physical_depth: 1, physical_2q_gates: 0, swap_count: 0,
      dd_sequence: "NONE", ...routing,
    },
  })
}

function route(overrides) {
  return resolveBlueQubitDevice({
    device: "quantum", hardwareRequested: true, authorization: "fixture",
    backendId: "laboratory-18", qubits: 18, shots: 4096, trials: 5, ...overrides,
  }, { hardwareAuthorized: true, hasApiKey: true })
}

test("router and receipt verifier reject opaque aliases even with complete power and routing fields", () => {
  for (const backendId of [
    "quantum", "QUANTUM", "mps", "pps", "PPS.CPU", "pps.gpu", "mock", "test", "sim", "simulator",
    ...BLUEQUBIT_CLASSICAL_DEVICES, "H2-1\n", " H2-1", null,
  ]) {
    assert.equal(route({ backendId }).errorCode, "ANOM-UNKNOWN-BACKEND")
    assert.match(violations({ backend_id: backendId }).join(), /backend_id/)
  }
  assert.equal(route({}).ok, true)
  assert.deepEqual(violations(), [])
})

test("a recorded broker run cannot qualify as a physical backend by adding only an identifier", () => {
  const errors = violations({ shots: 1000, trials: 1 })
  assert.match(errors.join(), /shots >= 4096/)
  assert.match(errors.join(), /trials >= 5/)
  assert.match(violations({ provider_job_id: "  " }).join(), /provider_job_id/)
  assert.match(violations({}, { dd_sequence: "  " }).join(), /dd_sequence/)
})

test("power and routing counts must be safe integers", () => {
  for (const value of [true, null, -1, 4096.5, 2 ** 53, NaN, Infinity]) {
    for (const key of ["shots", "trials"]) {
      assert.equal(route({ [key]: value }).ok, false)
      assert.match(violations({ [key]: value }).join(), new RegExp(key))
    }
    for (const key of ["logical_depth", "physical_depth", "physical_2q_gates", "swap_count"]) {
      assert.match(violations({}, { [key]: value }).join(), new RegExp(key))
    }
  }
})

test("bootstrap intervals must have finite, distinct, ordered endpoints and a valid p-value", () => {
  for (const ci of [[0, 0], [1, 0], [-Infinity, 1], [0, Infinity], [0, NaN], [0, true]]) {
    assert.match(violations({ bootstrap_ci95: ci }).join(), /bootstrap_ci95/)
  }
  for (const p of [NaN, Infinity, -0.1, 1.1, true]) {
    assert.match(violations({ permutation_p_value: p }).join(), /permutation_p_value/)
  }
  assert.deepEqual(violations({ permutation_p_value: 1 }), [])
})
