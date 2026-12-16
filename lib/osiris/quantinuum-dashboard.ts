/**
 * Pure Quantinuum Nexus dashboard helpers shared between browser UI, API routes,
 * and offline Node tests (strictly erasable TypeScript, zero Node-only imports).
 */
import { compileSource } from "../quantum/engine.ts"

export type QuantinuumDashboardTarget =
  | "H2-1SC"
  | "H2-2SC"
  | "H2-1E"
  | "H2-2E"
  | "Helios-E"
  | "H2-1"
  | "H2-2"
  | "Helios"

export interface QuantinuumTargetCardInfo {
  id: QuantinuumDashboardTarget
  group: string
  tier: 1 | 2 | 3
  kind: "syntax_checker" | "emulator" | "hardware"
  qubits: number
  label: string
  summary: string
  hqcPer1kShotsBase: number
  usdPerHqc: number
}

export const QUANTINUUM_DASHBOARD_TARGETS: QuantinuumTargetCardInfo[] = [
  {
    id: "H2-1SC",
    group: "H2-1SC / H2-2SC",
    tier: 1,
    kind: "syntax_checker",
    qubits: 56,
    label: "Tier 1 · Free Syntax Checker · 56Q",
    summary: "Zero-HQC syntax, gate-set, and qubit-cap pre-flight validation.",
    hqcPer1kShotsBase: 0,
    usdPerHqc: 0,
  },
  {
    id: "H2-2SC",
    group: "H2-1SC / H2-2SC",
    tier: 1,
    kind: "syntax_checker",
    qubits: 56,
    label: "Tier 1 · Free Syntax Checker · 56Q",
    summary: "Zero-HQC syntax twin for Quantinuum H2-2.",
    hqcPer1kShotsBase: 0,
    usdPerHqc: 0,
  },
  {
    id: "H2-1E",
    group: "H2-1E / Helios-E",
    tier: 2,
    kind: "emulator",
    qubits: 56,
    label: "Tier 2 · QCCD Noise Emulator · 56Q",
    summary: "Physics-calibrated H2-1 QCCD noise model with mid-circuit reset.",
    hqcPer1kShotsBase: 4.5,
    usdPerHqc: 1.0,
  },
  {
    id: "H2-2E",
    group: "H2-1E / Helios-E",
    tier: 2,
    kind: "emulator",
    qubits: 56,
    label: "Tier 2 · QCCD Noise Emulator · 56Q",
    summary: "Physics-calibrated H2-2 QCCD noise emulator.",
    hqcPer1kShotsBase: 4.5,
    usdPerHqc: 1.0,
  },
  {
    id: "Helios-E",
    group: "H2-1E / Helios-E",
    tier: 2,
    kind: "emulator",
    qubits: 98,
    label: "Tier 2 · QCCD Noise Emulator · 98Q",
    summary: "Helios 98Q real-time QEC noise emulator governed by org HQC caps.",
    hqcPer1kShotsBase: 6.5,
    usdPerHqc: 1.0,
  },
  {
    id: "H2-1",
    group: "H2-1",
    tier: 3,
    kind: "hardware",
    qubits: 56,
    label: "Tier 3 · 56Q All-to-All QCCD",
    summary: "Live 56-qubit trapped-ion QPU with arbitrary all-to-all connectivity.",
    hqcPer1kShotsBase: 14.0,
    usdPerHqc: 10.0,
  },
  {
    id: "H2-2",
    group: "H2-2",
    tier: 3,
    kind: "hardware",
    qubits: 56,
    label: "Tier 3 · 56Q All-to-All QCCD",
    summary: "Live 56-qubit H2-2 trapped-ion QPU requiring signed Tier 3 approval.",
    hqcPer1kShotsBase: 14.0,
    usdPerHqc: 10.0,
  },
  {
    id: "Helios",
    group: "Helios",
    tier: 3,
    kind: "hardware",
    qubits: 98,
    label: "Tier 3 · 98Q QCCD + Real-Time QEC",
    summary: "Next-generation 98Q QCCD hardware with live mid-circuit feedforward QEC.",
    hqcPer1kShotsBase: 22.0,
    usdPerHqc: 10.0,
  },
]

const TARGET_MAP = new Map<QuantinuumDashboardTarget, QuantinuumTargetCardInfo>(
  QUANTINUUM_DASHBOARD_TARGETS.map((t) => [t.id, t]),
)

export function getTargetCardInfo(target: QuantinuumDashboardTarget): QuantinuumTargetCardInfo {
  return TARGET_MAP.get(target) ?? QUANTINUUM_DASHBOARD_TARGETS[0]
}

export function estimateCircuitShape(source: string): {
  numQubits: number
  oneQubitGates: number
  twoQubitGates: number
  measurements: number
} {
  let numQubits = 0
  const q3 = source.matchAll(/\bqubit\s*\[\s*(\d+)\s*\]/g)
  for (const m of q3) numQubits = Math.max(numQubits, Number(m[1]))
  const q2 = source.matchAll(/\bqreg\s+[a-zA-Z_]\w*\s*\[\s*(\d+)\s*\]/g)
  for (const m of q2) numQubits = Math.max(numQubits, Number(m[1]))
  if (numQubits === 0) {
    const atMatch = /@\s*\[\s*([0-9,\s]+)\s*\]/.exec(source)
    if (atMatch) {
      const nums = atMatch[1].split(",").map((n) => Number(n.trim())).filter((n) => Number.isFinite(n))
      if (nums.length > 0) numQubits = Math.max(...nums) + 1
    }
  }
  const safeQubits = Math.max(1, numQubits || 2)
  const oneQMatches = source.match(/\b(?:h|x|y|z|s|t|sx|rx|ry|rz|helix|twist|fold|splice)\b/gi)
  const twoQMatches = source.match(/\b(?:cx|cz|swap|rzz|ccx|bond)\b/gi)
  const regMeasure = /\bmeasure\s+[a-zA-Z_]\w*\s*->\s*[a-zA-Z_]\w*\s*;/.test(source)
  const explicitMeasures = source.match(/\b(?:measure|cleave)\b/gi)?.length ?? 0
  const measurements = regMeasure ? safeQubits : Math.max(explicitMeasures, safeQubits)
  return {
    numQubits: safeQubits,
    oneQubitGates: oneQMatches ? oneQMatches.length : 0,
    twoQubitGates: twoQMatches ? twoQMatches.length : 0,
    measurements,
  }
}

export function estimateDashboardHqc(
  target: QuantinuumDashboardTarget,
  source: string,
  shots: number,
): number {
  const info = getTargetCardInfo(target)
  if (info.kind === "syntax_checker") return 0
  const safeShots = Math.max(1, Math.min(10_000, Math.floor(shots)))
  const { oneQubitGates, twoQubitGates, measurements } = estimateCircuitShape(source)
  // Published H-Series formula: HQC = 5 + C * (N_1q + 10*N_2q + 5*N_m) / 5000
  const baseHqc = 5 + (safeShots * (oneQubitGates + 10 * twoQubitGates + 5 * measurements)) / 5000
  const multiplier = info.kind === "emulator" ? 0.35 : target === "Helios" ? 1.5 : 1.0
  return Number((baseHqc * multiplier).toFixed(2))
}

export interface LocalQccdPreflightResult {
  ok: boolean
  numQubits: number
  maxQubits: number
  twoQubitGates: number
  diagnostics: Array<{ line: number; message: string }>
}

/**
 * Static check that runs in the caller's process: compiles the source and applies the target's
 * qubit cap. It never contacts Quantinuum Nexus, so a pass is not an `H2-1SC` syntax-check result.
 */
export function runLocalQccdPreflight(
  source: string,
  target: QuantinuumDashboardTarget,
): LocalQccdPreflightResult {
  const maxQubits = getTargetCardInfo(target).qubits
  const compiled = compileSource(source)
  const diagnostics = compiled.diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => ({ line: d.line, message: d.message }))
  if (compiled.ok && compiled.numQubits > maxQubits) {
    diagnostics.push({
      line: 1,
      message: `Circuit uses ${compiled.numQubits} qubits, exceeding ${target} (${maxQubits}Q).`,
    })
  }
  return {
    ok: compiled.ok && diagnostics.length === 0,
    numQubits: compiled.numQubits,
    maxQubits,
    twoQubitGates: compiled.ok ? compiled.metrics.twoQubitGates : 0,
    diagnostics,
  }
}

export type AttestationBadgeKind = "SIMULATED" | "HARDWARE_ATTESTED"

/**
 * Strictly enforces attestation badge truthfulness:
 * - Syntax checkers (`H2-1SC`, `H2-2SC`) and emulators (`H2-1E`, `H2-2E`, `Helios-E`)
 *   can NEVER render as `HARDWARE_ATTESTED`.
 * - Live hardware targets (`H2-1`, `H2-2`, `Helios`) only render as `HARDWARE_ATTESTED`
 *   when `hardware === true`, `evidenceClass === "HARDWARE_ATTESTED"`, and a real
 *   `providerJobId` is present.
 */
export function classifyAttestationBadge(input: {
  target: string
  hardware: boolean
  evidenceClass: string
  providerJobId?: string | null
}): AttestationBadgeKind {
  const spec = TARGET_MAP.get(input.target as QuantinuumDashboardTarget)
  if (!spec || spec.kind !== "hardware") {
    return "SIMULATED"
  }
  if (
    input.hardware === true &&
    input.evidenceClass === "HARDWARE_ATTESTED" &&
    typeof input.providerJobId === "string" &&
    input.providerJobId.trim().length > 0
  ) {
    return "HARDWARE_ATTESTED"
  }
  return "SIMULATED"
}

export interface QuantinuumStarterCircuit {
  id: string
  title: string
  qubits: number
  language: "openqasm3" | "dna-lang"
  source: string
}

export const QUANTINUUM_STARTER_CIRCUITS: QuantinuumStarterCircuit[] = [
  {
    id: "bitflip-qec-3q",
    title: "Bit-Flip QEC 3Q (Mid-Circuit Reset)",
    qubits: 5,
    language: "openqasm3",
    source: [
      "OPENQASM 3.0;",
      'include "stdgates.inc";',
      "qubit[5] q;",
      "bit[5] c;",
      "// 3 data qubits q[0..2] + 2 syndrome ancillas q[3..4] on all-to-all QCCD",
      "h q[0];",
      "cx q[0], q[1];",
      "cx q[0], q[2];",
      "x q[1];",
      "cx q[0], q[3];",
      "cx q[1], q[3];",
      "cx q[1], q[4];",
      "cx q[2], q[4];",
      "c[3] = measure q[3];",
      "c[4] = measure q[4];",
      "if (c[3] == 1) { x q[1]; }",
      "reset q[3];",
      "reset q[4];",
      "c[0] = measure q[0];",
      "c[1] = measure q[1];",
      "c[2] = measure q[2];",
    ].join("\n"),
  },
  {
    id: "ghz-4q",
    title: "GHZ 4Q Entanglement",
    qubits: 4,
    language: "openqasm3",
    source: [
      "OPENQASM 3.0;",
      'include "stdgates.inc";',
      "qubit[4] q;",
      "bit[4] c;",
      "h q[0];",
      "cx q[0], q[1];",
      "cx q[0], q[2];",
      "cx q[0], q[3];",
      "measure q -> c;",
    ].join("\n"),
  },
]
