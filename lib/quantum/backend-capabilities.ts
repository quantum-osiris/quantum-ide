/**
 * Backend capability negotiation (Phase 7 §6). Backends are NOT interchangeable:
 * every dispatch must negotiate required capabilities against the backend's
 * advertised capability set and fail closed on any unsupported requirement.
 */

export interface BackendCapabilities {
  backendId: string
  executionClass: "CLASSICAL_SIMULATOR" | "PHYSICAL_QPU" | "HARDWARE_EMULATOR"
  midCircuitMeasurement: boolean
  conditionalOps: boolean
  reset: boolean
  nativeGates: string[]
  connectivity: "all_to_all" | "heavy_hex" | "qccd" | "line" | "none"
  classicalRegisters: boolean
  noiseModels: string[]
  maxQubits: number
  maxShots: number
  dynamicExecution: boolean
  /** present only when the dependency is actually installed/probed */
  available: boolean
  unsupportedReason?: string
}

export interface BackendRequirement {
  qubits: number
  shots: number
  midCircuitMeasurement?: boolean
  conditionalOps?: boolean
  reset?: boolean
  requiredGates?: string[]
  noiseModel?: string
  dynamicExecution?: boolean
  minConnectivity?: BackendCapabilities["connectivity"]
}

export type NegotiationResult =
  | { ok: true; backend: BackendCapabilities }
  | { ok: false; missing: string[]; reason: string }

/** Fail-closed negotiation: every requirement must be met by an available backend. */
export function negotiateBackend(
  requirement: BackendRequirement,
  backends: BackendCapabilities[],
): NegotiationResult {
  const missing: string[] = []
  const candidates: Array<{ backend: BackendCapabilities; missing: string[] }> = []
  for (const b of backends) {
    const m: string[] = []
    if (!b.available) m.push(`backend ${b.backendId} unavailable (${b.unsupportedReason ?? "not probed"})`)
    if (b.executionClass !== "CLASSICAL_SIMULATOR" && b.executionClass !== "PHYSICAL_QPU" && b.executionClass !== "HARDWARE_EMULATOR") m.push("unknown execution class")
    if (requirement.qubits > b.maxQubits) m.push(`qubits ${requirement.qubits} > maxQubits ${b.maxQubits}`)
    if (requirement.shots > b.maxShots) m.push(`shots ${requirement.shots} > maxShots ${b.maxShots}`)
    if (requirement.midCircuitMeasurement && !b.midCircuitMeasurement) m.push("mid-circuit measurement unsupported")
    if (requirement.conditionalOps && !b.conditionalOps) m.push("conditional ops unsupported")
    if (requirement.reset && !b.reset) m.push("reset unsupported")
    if (requirement.dynamicExecution && !b.dynamicExecution) m.push("dynamic execution unsupported")
    if (requirement.noiseModel && !b.noiseModels.includes(requirement.noiseModel)) m.push(`noise model ${requirement.noiseModel} unsupported`)
    for (const g of requirement.requiredGates ?? []) if (!b.nativeGates.includes(g)) m.push(`gate ${g} not native`)
    if (requirement.minConnectivity) {
      const order = ["none", "line", "heavy_hex", "qccd", "all_to_all"]
      if (order.indexOf(b.connectivity) < order.indexOf(requirement.minConnectivity)) m.push(`connectivity ${b.connectivity} < required ${requirement.minConnectivity}`)
    }
    if (m.length === 0) return { ok: true, backend: b }
    candidates.push({ backend: b, missing: m })
  }
  const reason = candidates.length > 0
    ? `no backend satisfies the requirement; closest: ${candidates[0].backend.backendId} missing [${candidates[0].missing.join(", ")}]`
    : "no backends advertised"
  return { ok: false, missing, reason }
}
