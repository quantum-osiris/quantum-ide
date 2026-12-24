import { jcsCanonicalize, jcsSha256Hex } from "./jcs.ts"

// A single catalog drives both the drawer and manifest generation. Only exact
// display identifiers are accepted as input. CLI aliases are output-only.
export const PCID_TARGETS = [
  { backend: "ibm_fez", provider: "IBM Quantum", cliBackend: "ibm_fez", detail: "156Q Heron r2 · Heavy-Hex" },
  { backend: "ibm_marrakesh", provider: "IBM Quantum", cliBackend: "ibm_marrakesh", detail: "156Q Heron r2 · Heavy-Hex" },
  { backend: "ibm_kingston", provider: "IBM Quantum", cliBackend: "ibm_kingston", detail: "156Q Heron r2 · Heavy-Hex" },
  { backend: "Forte Enterprise", provider: "IonQ", cliBackend: "ionq_forte", detail: "36 algorithmic qubits" },
  { backend: "BlueQubit GPU MPS / Pauli-Path", provider: "BlueQubit", cliBackend: null, detail: "Simulator target · not physical QPU" },
  { backend: "BlueQubit QPU", provider: "BlueQubit", cliBackend: "bluequbit_qpu", detail: "Hardware target · availability unverified" },
] as const

export type PcidBackend = (typeof PCID_TARGETS)[number]["backend"]
export const PCID_BACKENDS = PCID_TARGETS.map((target) => target.backend)
export type PcidDdArm = "none" | "xy4" | "staggered_xy4"

export interface PcidStagingInput {
  backend: PcidBackend
  sourceSha256: string
  qasmSha256: string
  numQubits: number
  isaDepth: number
  twoQubitGates: number
  ddArm: PcidDdArm
  hybridOutlierVeto: boolean
}

export interface PcidStagingPackage {
  manifestBody: Record<string, unknown>
  manifest: Record<string, unknown> & { manifest_sha256: string }
  canonicalManifest: string
  manifestSha256: string
  cliCommand: string
  totalShots: number
}

export function buildPcidV2StagingPackage(input: PcidStagingInput): PcidStagingPackage {
  const target = PCID_TARGETS.find((entry) => entry.backend === input.backend)
  if (!target) throw new TypeError("Unsupported PCID backend.")
  if (target.cliBackend === null) throw new TypeError("BlueQubit GPU MPS is simulation-only and cannot be staged as a physical QPU.")
  if (!(new Set<PcidDdArm>(["none", "xy4", "staggered_xy4"])).has(input.ddArm)) throw new TypeError("Unsupported PCID dynamical-decoupling arm.")
  if (!/^[0-9a-f]{64}$/i.test(input.sourceSha256) || !/^[0-9a-f]{64}$/i.test(input.qasmSha256)) {
    throw new TypeError("PCID source and OpenQASM digests must be lowercase-or-uppercase 64-character SHA-256 hex strings.")
  }
  for (const [label, value] of [["qubits", input.numQubits], ["ISA depth", input.isaDepth], ["2Q gates", input.twoQubitGates]] as const) {
    if (!Number.isSafeInteger(value) || value < (label === "qubits" ? 1 : 0)) throw new RangeError(`Invalid PCID ${label}.`)
  }

  const manifestBody: Record<string, unknown> = {
    schema: "pcid.v2",
    execution_state: "HARDWARE_STAGED",
    dispatch_state: "NOT_DISPATCHED",
    provider: target.provider,
    backend: target.backend,
    backend_detail: target.detail,
    source_sha256: input.sourceSha256.toLowerCase(),
    isa_qasm3_sha256: input.qasmSha256.toLowerCase(),
    num_qubits: input.numQubits,
    isa_depth: input.isaDepth,
    two_qubit_gates: input.twoQubitGates,
    dd_arm: input.ddArm,
    pub_shot_groups: {
      data: { pubs: 40, shots_each: 4096 },
      echo_sentinels: { pubs: 2, shots_each: 512 },
    },
    hybrid_outlier_veto: input.hybridOutlierVeto,
    hybrid_outlier_thresholds: input.hybridOutlierVeto ? { sigma: 3, readout_excursion_percent: 5 } : null,
    requirements: ["operator_authorization", "provider_execution_receipt", "hardware_provenance"],
  }
  const canonicalManifest = jcsCanonicalize(manifestBody)
  const manifestSha256 = jcsSha256Hex(manifestBody)
  const manifest = { ...manifestBody, manifest_sha256: manifestSha256 }
  const cliCommand = `osiris qpu deploy --manifest pcid.v2.json --backend ${target.cliBackend} --dd-arm ${input.ddArm}`
  return {
    manifestBody,
    manifest,
    canonicalManifest,
    manifestSha256,
    cliCommand,
    totalShots: 40 * 4096 + 2 * 512,
  }
}
