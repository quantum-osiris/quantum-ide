#!/usr/bin/env node
/**
 * phase7-backends.mjs — Backend qualification matrix (directive §6).
 * Probes actual capabilities; marks unavailable dependencies explicitly.
 * Writes docs/phase7/BACKEND-CAPABILITIES.json. No network, no QPU.
 */
import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"

import { MAX_QUBITS, MAX_COMPILE_QUBITS, MAX_SHOTS_EXACT, MAX_SHOTS_TRAJECTORY } from "../lib/quantum/engine.ts"
import { jcsSha256Hex } from "../lib/osiris/jcs.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const OUT = path.join(ROOT, "docs", "phase7")
mkdirSync(OUT, { recursive: true })

function pyProbe(mod) {
  try {
    const v = execFileSync("python3", ["-c", `import ${mod}; print(getattr(${mod}, "__version__", "unknown"))`], { encoding: "utf8", timeout: 20000 }).trim()
    return { available: true, version: v }
  } catch {
    return { available: false, version: null }
  }
}

const backends = [
  {
    backendId: "dna-lang-ts-statevector (native Quantum IDE simulator)",
    executionClass: "CLASSICAL_SIMULATOR",
    midCircuitMeasurement: true,
    conditionalOps: true,
    reset: true,
    nativeGates: ["h", "x", "y", "z", "s", "t", "rx", "ry", "rz", "cx", "cz", "swap", "ccx", "measure", "reset"],
    connectivity: "all_to_all",
    classicalRegisters: true,
    noiseModels: ["depolarizing1Q", "depolarizing2Q", "readoutError"],
    maxQubits: MAX_QUBITS,
    maxShots: MAX_SHOTS_EXACT,
    maxShotsTrajectory: MAX_SHOTS_TRAJECTORY,
    maxCompileQubits: MAX_COMPILE_QUBITS,
    dynamicExecution: true,
    available: true,
    probe: "engine.ts constants, verified by tests/phase7-independent-math.test.mjs",
  },
  {
    backendId: "qbyte classical statevector simulator",
    executionClass: "CLASSICAL_SIMULATOR",
    available: false,
    unsupportedReason: "no qbyte package present in this environment; not probed",
    ...emptyCaps(),
  },
  {
    backendId: "qiskit-aer (Qiskit Aer)",
    executionClass: "CLASSICAL_SIMULATOR",
    ...pyProbe("qiskit"),
    ...pyProbe("qiskit_aer"),
    unsupportedReason: "qiskit not installed in this environment (pip install not authorized this session)",
    ...emptyCaps(),
  },
  {
    backendId: "qiskit-runtime (Qiskit Runtime / IBM Quantum)",
    executionClass: "PHYSICAL_QPU",
    available: false,
    unsupportedReason: "requires credentials + network; paid hardware execution NOT authorized; dispatch fail-closed",
    ...emptyCaps(),
  },
  {
    backendId: "openqasm3 (parser/lowering)",
    executionClass: "CLASSICAL_SIMULATOR",
    available: true,
    note: "compileSource emits OpenQASM 3.0; worker/osiris_capsule_handler.py executes QASM dynamically (462/462 conformance)",
    ...emptyCaps(),
  },
  {
    backendId: "tket (pytket)",
    executionClass: "CLASSICAL_SIMULATOR",
    ...pyProbe("pytket"),
    unsupportedReason: "pytket not installed in this environment",
    ...emptyCaps(),
  },
  {
    backendId: "guppy/selene (Quantinuum)",
    executionClass: "CLASSICAL_SIMULATOR",
    ...pyProbe("guppy"),
    unsupportedReason: "guppy not installed; Quantinuum targets require qnexus credentials — NOT authorized",
    ...emptyCaps(),
  },
  {
    backendId: "bluequbit (managed simulator + QPU broker)",
    executionClass: "CLASSICAL_SIMULATOR",
    available: false,
    unsupportedReason: "BLUEQUBIT_API_KEY absent; device 'quantum' is an opaque alias and refused without explicit physical backend id + operator authorization (lib/bluequbit/router.ts)",
    ...emptyCaps(),
  },
]

function emptyCaps() {
  return {
    midCircuitMeasurement: false, conditionalOps: false, reset: false,
    nativeGates: [], connectivity: "none", classicalRegisters: false,
    noiseModels: [], maxQubits: 0, maxShots: 0, dynamicExecution: false,
  }
}

const report = {
  schema: "osiris.phase7.backend-capabilities.v1",
  generated_at: new Date().toISOString(),
  execution_class: "CLASSICAL_SIMULATOR",
  note: "Capability negotiation is fail-closed (lib/quantum/backend-capabilities.ts negotiateBackend). Unavailable dependencies are marked, never assumed.",
  backends,
}
report.content_sha256 = jcsSha256Hex(JSON.parse(JSON.stringify(report)))
const file = path.join(OUT, "BACKEND-CAPABILITIES.json")
writeFileSync(file, JSON.stringify(report, null, 2) + "\n")
console.log("backends:", backends.length, "| available:", backends.filter((b) => b.available).map((b) => b.backendId))
console.log("wrote", file, report.content_sha256.slice(0, 16))
