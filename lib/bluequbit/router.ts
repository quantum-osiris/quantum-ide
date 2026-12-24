/**
 * BlueQubit device matrix & auto-routing rules (Phase 5 port of the devlog blueprint).
 *
 * Fail-closed by design:
 *  - device "quantum" is an opaque broker alias, never a physical backend id. Hardware
 *    dispatch requires an explicit supported physical QPU identifier,
 *    operator authorization, credentials, and G4 statistical power minimums.
 *  - pauli-path* devices return expectation values only — receipts from them are
 *    strictly CLASSICAL_SIMULATOR and carry no integer counts.
 *  - All classical devices are CLASSICAL_SIMULATOR; they never emit hardware: true.
 */

import { isOfflineQuantinuumBackend, isRetiredTarget } from "../quantum/research-backends.ts"

export type BlueQubitDevice =
  | "cpu"
  | "gpu"
  | "mps.cpu"
  | "mps.gpu"
  | "pauli-path"
  | "pauli-path.gpu"
  | "quantum"

export const BLUEQUBIT_CLASSICAL_DEVICES: readonly BlueQubitDevice[] = [
  "cpu",
  "gpu",
  "mps.cpu",
  "mps.gpu",
  "pauli-path",
  "pauli-path.gpu",
]

/** Exact statevector ceiling for the cpu/gpu devices (BlueQubit SDK reference). */
export const EXACT_STATEVECTOR_MAX_QUBITS = 34
/** Pauli-path evolves observables backward without storing a statevector. */
export const PAULI_PATH_MAX_QUBITS = 192

export const MIN_HARDWARE_SHOTS = 4096
export const MIN_HARDWARE_TRIALS = 5

/** Physical QPU identifiers only — opaque broker aliases like "quantum" are rejected. */
export const PHYSICAL_BACKEND_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/

/** Broker/device aliases that must never be accepted as a physical backend id. */
export const BROKER_ALIAS_DENYLIST = new Set([
  ...BLUEQUBIT_CLASSICAL_DEVICES,
  "quantum", "mps", "pps", "pps.cpu", "pps.gpu", "sim", "simulator", "mock", "test",
])

export type ExecutionClassLabel = "CLASSICAL_SIMULATOR" | "PHYSICAL_QPU"

export interface BlueQubitRouteRequest {
  device?: BlueQubitDevice
  qubits: number
  shots: number
  trials?: number
  /** true when the caller wants observable expectation values only (pauli-path). */
  observableOnly?: boolean
  /** true when the caller requests physical hardware execution. */
  hardwareRequested?: boolean
  /** Explicit physical QPU identifier; required and validated for device "quantum". */
  backendId?: string
  /** Operator authorization token; required for any hardware dispatch. */
  authorization?: string
}

export interface RouteEnv {
  hardwareAuthorized: boolean
  hasApiKey: boolean
}

export type BlueQubitRouteDecision =
  | {
      ok: true
      device: BlueQubitDevice
      executionClass: ExecutionClassLabel
      physicalBackendId?: string
      /** pauli-path devices return expectation floats, never integer counts. */
      expectationsOnly: boolean
    }
  | { ok: false; errorCode: string; reason: string }

export function isPhysicalBackendId(id: unknown): id is string {
  return (
    typeof id === "string" &&
    PHYSICAL_BACKEND_ID_RE.test(id) &&
    !isOfflineQuantinuumBackend(id) &&
    !BROKER_ALIAS_DENYLIST.has(id.toLowerCase())
  )
}

/**
 * Resolve the concrete BlueQubit device for a request. Never returns device
 * "quantum" without a validated physical backend id, authorization, credentials,
 * and G4 power minimums — otherwise it refuses with a specific error code.
 */
export function resolveBlueQubitDevice(req: BlueQubitRouteRequest, env: RouteEnv): BlueQubitRouteDecision {
  if (!Number.isInteger(req.qubits) || req.qubits < 1 || req.qubits > PAULI_PATH_MAX_QUBITS) {
    return { ok: false, errorCode: "INVALID_QUBIT_COUNT", reason: `qubits must be an integer in 1..${PAULI_PATH_MAX_QUBITS}` }
  }
  if (!Number.isSafeInteger(req.shots) || req.shots < 1) {
    return { ok: false, errorCode: "INVALID_SHOTS", reason: "shots must be a positive integer" }
  }

  const device: BlueQubitDevice = req.device ?? "cpu"

  if (isRetiredTarget(req.backendId) || isRetiredTarget(device)) {
    return { ok: false, errorCode: "ANOM-UNKNOWN-BACKEND", reason: "This execution target is unavailable." }
  }

  if (device === "quantum") {
    if (!req.hardwareRequested) {
      return { ok: false, errorCode: "HARDWARE_NOT_REQUESTED", reason: 'device "quantum" requires hardwareRequested: true' }
    }
    if (!isPhysicalBackendId(req.backendId)) {
      return {
        ok: false,
        errorCode: "ANOM-UNKNOWN-BACKEND",
        reason: 'device "quantum" is an opaque broker alias; an explicit supported physical QPU id is required',
      }
    }
    if (!req.authorization) {
      return { ok: false, errorCode: "HARDWARE_NOT_AUTHORIZED", reason: "hardware dispatch requires an operator authorization token" }
    }
    if (!env.hardwareAuthorized || !env.hasApiKey) {
      return {
        ok: false,
        errorCode: "HARDWARE_NOT_AUTHORIZED",
        reason: "hardware dispatch is disabled: OSIRIS hardware authorization and BlueQubit credentials are not present",
      }
    }
    if (req.shots < MIN_HARDWARE_SHOTS) {
      return { ok: false, errorCode: "INSUFFICIENT_POWER", reason: `PHYSICAL_QPU requires shots >= ${MIN_HARDWARE_SHOTS} (got ${req.shots})` }
    }
    if (!Number.isSafeInteger(req.trials) || (req.trials as number) < MIN_HARDWARE_TRIALS) {
      return { ok: false, errorCode: "INSUFFICIENT_POWER", reason: `PHYSICAL_QPU requires trials >= ${MIN_HARDWARE_TRIALS}` }
    }
    return { ok: true, device, executionClass: "PHYSICAL_QPU", physicalBackendId: req.backendId, expectationsOnly: false }
  }

  if (!BLUEQUBIT_CLASSICAL_DEVICES.includes(device)) {
    return { ok: false, errorCode: "UNKNOWN_DEVICE", reason: `unknown BlueQubit device: ${String(device)}` }
  }

  // Auto-routing rules from the device matrix when the caller did not pin a device.
  let resolved = device
  if (req.device === undefined) {
    if (req.observableOnly && req.qubits > EXACT_STATEVECTOR_MAX_QUBITS) resolved = "pauli-path"
    else if (req.qubits > EXACT_STATEVECTOR_MAX_QUBITS) resolved = "mps.cpu"
    else resolved = "cpu"
  }
  const expectationsOnly = resolved.startsWith("pauli-path")
  if (expectationsOnly && req.qubits > PAULI_PATH_MAX_QUBITS) {
    return { ok: false, errorCode: "INVALID_QUBIT_COUNT", reason: `pauli-path supports up to ${PAULI_PATH_MAX_QUBITS} qubits` }
  }
  if (!expectationsOnly && req.qubits > EXACT_STATEVECTOR_MAX_QUBITS && !resolved.startsWith("mps")) {
    return { ok: false, errorCode: "DEVICE_CAPACITY", reason: `device ${resolved} is limited to ${EXACT_STATEVECTOR_MAX_QUBITS} qubits; use mps.* or pauli-path` }
  }
  return { ok: true, device: resolved, executionClass: "CLASSICAL_SIMULATOR", expectationsOnly }
}
