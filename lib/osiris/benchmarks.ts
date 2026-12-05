/**
 * Multi-QPU Benchmark Runner & Cost/Fidelity Comparison Engine (Sprint 4 / S4-03).
 *
 * Runs identical DNA-Lang / OpenQASM 3.0 circuits across selected classical simulator
 * profiles (`statevector`, `depolarizing`, `heron_r2`, `qccd`) using the real local
 * engine, and computes honest cost/depth/queue estimates for active QPU hardware
 * targets (`ibm_fez`, `ibm_marrakesh`, `ibm_torino`, `ionq_aria`, `braket_sv1` —
 * ZERO retired `ibm_brisbane` and ZERO fabricated hardware measurement outcomes).
 *
 * Uses only erasable TypeScript so `node --test` and API routes can import it directly.
 */
import { z } from "zod"
import { compileSource, simulateSource, type NoiseConfig } from "../quantum/engine.ts"
import { rowsToCsv } from "./billing.ts"
import { estimateQuantinuumHqc } from "./providers/quantinuum.ts"

const SIMULATOR_NOISE_PROFILES: Record<(typeof BENCHMARK_SIMULATOR_PROFILES)[number], Partial<NoiseConfig>> = {
  statevector: { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 },
  depolarizing: { depolarizing1Q: 0.002, depolarizing2Q: 0.01, readoutError: 0.015 },
  heron_r2: { depolarizing1Q: 0.001, depolarizing2Q: 0.006, readoutError: 0.012 },
  qccd: { depolarizing1Q: 0.0003, depolarizing2Q: 0.0015, readoutError: 0.003 },
}

export const BENCHMARK_SIMULATOR_PROFILES = [
  "statevector",
  "depolarizing",
  "heron_r2",
  "qccd",
] as const

export const BENCHMARK_HARDWARE_TARGETS = [
  "ibm_fez",
  "ibm_marrakesh",
  "ibm_torino",
  "ionq_aria",
  "braket_sv1",
  "bluequbit_gpu",
  "bluequbit_mps_gpu",
  "bluequbit_pauli_path",
  "quantinuum_h2_1",
  "quantinuum_helios",
] as const

export const BENCHMARK_BACKENDS = [
  ...BENCHMARK_SIMULATOR_PROFILES,
  ...BENCHMARK_HARDWARE_TARGETS,
] as const

export type BenchmarkBackend = (typeof BENCHMARK_BACKENDS)[number]

export const BenchmarkRequestSchema = z.object({
  orgId: z.string().uuid().optional(),
  workspaceId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  title: z.string().min(2).max(160).default("Multi-Backend Circuit Benchmark"),
  source: z.string().min(8).max(40_000),
  shots: z.number().int().min(64).max(50_000).default(1024),
  seed: z.number().int().min(0).max(2_147_483_647).default(42),
  backends: z
    .array(z.enum(BENCHMARK_BACKENDS))
    .min(1)
    .max(6)
    .default(["statevector", "depolarizing", "heron_r2", "qccd"]),
})

export type BenchmarkRequest = z.infer<typeof BenchmarkRequestSchema>

export interface BackendBenchmarkEntry {
  backend: BenchmarkBackend
  kind: "simulator" | "hardware_estimate"
  status: "COMPLETED" | "REQUIRES_TIER3_QPU_APPROVAL" | "REJECTED"
  evidenceClass: "SIMULATED" | "STATIC_ESTIMATE"
  hardware: false
  numQubits: number
  depth: number
  gateCount: number
  twoQubitGates: number
  shots: number
  estimatedCostUsd: number
  estimatedHqc: number | null
  estimatedQueueSec: number | null
  wallClockMs: number
  classicalOverlap: number | null
  topOutcomes: Array<{ bitstring: string; count: number; share: number }>
  note: string
}

const HARDWARE_SPECS: Record<
  (typeof BENCHMARK_HARDWARE_TARGETS)[number],
  {
    usdPer1kShots: number
    typicalQueueSec: number
    qubits: number
    topology: string
    quantinuumTarget?: "H2-1" | "Helios"
  }
> = {
  ibm_fez: { usdPer1kShots: 0.32, typicalQueueSec: 45, qubits: 156, topology: "Heron r2 heavy-hex" },
  ibm_marrakesh: { usdPer1kShots: 0.32, typicalQueueSec: 50, qubits: 156, topology: "Heron r2 heavy-hex" },
  ibm_torino: { usdPer1kShots: 0.30, typicalQueueSec: 40, qubits: 133, topology: "Heron r1 heavy-hex" },
  ionq_aria: { usdPer1kShots: 1.05, typicalQueueSec: 180, qubits: 25, topology: "All-to-all trapped ion" },
  braket_sv1: { usdPer1kShots: 0.08, typicalQueueSec: 5, qubits: 34, topology: "Managed cloud statevector" },
  bluequbit_gpu: {
    usdPer1kShots: 0.05,
    typicalQueueSec: 3,
    qubits: 36,
    topology: "BlueQubit 0.19.1b1 GPU statevector (Tier-2 SIMULATED)",
  },
  bluequbit_mps_gpu: {
    usdPer1kShots: 0.06,
    typicalQueueSec: 4,
    qubits: 50,
    topology: "BlueQubit 0.19.1b1 MPS GPU (chi<=4000, Tier-2 SIMULATED)",
  },
  bluequbit_pauli_path: {
    usdPer1kShots: 0.07,
    typicalQueueSec: 5,
    qubits: 60,
    topology: "BlueQubit 0.19.1b1 Pauli-path (thresh>=1e-5, Tier-2 SIMULATED)",
  },
  quantinuum_h2_1: {
    usdPer1kShots: 140.0,
    typicalQueueSec: 240,
    qubits: 56,
    topology: "All-to-all QCCD trapped-ion (H2-1)",
    quantinuumTarget: "H2-1",
  },
  quantinuum_helios: {
    usdPer1kShots: 220.0,
    typicalQueueSec: 300,
    qubits: 98,
    topology: "All-to-all QCCD + real-time QEC (Helios)",
    quantinuumTarget: "Helios",
  },
}

function bhattacharyyaOverlap(
  a: Record<string, number>,
  b: Record<string, number>,
  shotsA: number,
  shotsB: number,
): number {
  if (shotsA <= 0 || shotsB <= 0) return 0
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  let sum = 0
  for (const k of keys) {
    const pa = (a[k] ?? 0) / shotsA
    const pb = (b[k] ?? 0) / shotsB
    sum += Math.sqrt(pa * pb)
  }
  return Number(Math.min(1, Math.max(0, sum)).toFixed(4))
}

export function runMultiBackendBenchmark(input: BenchmarkRequest): {
  ok: boolean
  error?: string
  sourceSha256: string
  qasmSha256: string
  numQubits: number
  results: BackendBenchmarkEntry[]
} {
  const compiled = compileSource(input.source)
  if (!compiled.ok) {
    return {
      ok: false,
      error: compiled.diagnostics.map((d) => d.message).join("; ") || "Circuit compilation failed",
      sourceSha256: compiled.sourceSha256,
      qasmSha256: compiled.qasmSha256,
      numQubits: compiled.numQubits,
      results: [],
    }
  }

  // Compute noiseless reference distribution for classical Bhattacharyya overlap comparison.
  const idealRef = simulateSource(input.source, {
    shots: input.shots,
    seed: input.seed,
    noise: SIMULATOR_NOISE_PROFILES.statevector,
  })

  const uniqueBackends = [...new Set(input.backends)]
  const results: BackendBenchmarkEntry[] = []

  for (const backend of uniqueBackends) {
    const started = performance.now()

    if ((BENCHMARK_SIMULATOR_PROFILES as readonly string[]).includes(backend)) {
      const noise = SIMULATOR_NOISE_PROFILES[backend as (typeof BENCHMARK_SIMULATOR_PROFILES)[number]]

      const sim = simulateSource(input.source, {
        shots: input.shots,
        seed: input.seed,
        noise,
      })
      const elapsed = Math.max(1, Math.round(performance.now() - started))

      const total = Object.values(sim.counts).reduce((acc, n) => acc + n, 0)
      const topOutcomes = Object.entries(sim.counts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([bitstring, count]) => ({
          bitstring,
          count,
          share: total > 0 ? Number((count / total).toFixed(4)) : 0,
        }))

      const overlap =
        sim.ok && idealRef.ok
          ? bhattacharyyaOverlap(idealRef.counts, sim.counts, input.shots, input.shots)
          : null

      results.push({
        backend,
        kind: "simulator",
        status: sim.ok ? "COMPLETED" : "REJECTED",
        evidenceClass: "SIMULATED",
        hardware: false,
        numQubits: compiled.numQubits,
        depth: compiled.metrics.depth,
        gateCount: compiled.gates.length,
        twoQubitGates: compiled.metrics.twoQubitGates,
        shots: input.shots,
        estimatedCostUsd: 0,
        estimatedHqc: null,
        estimatedQueueSec: 0,
        wallClockMs: elapsed,
        classicalOverlap: overlap,
        topOutcomes,
        note:
          backend === "statevector"
            ? "Noiseless statevector reference (SIMULATED, hardware=false)."
            : `Noisy ${backend} classical simulation (SIMULATED, hardware=false).`,
      })
    } else {
      const hw = HARDWARE_SPECS[backend as (typeof BENCHMARK_HARDWARE_TARGETS)[number]]
      const fits = compiled.numQubits <= hw.qubits
      const oneQubitGates = Math.max(0, compiled.gates.length - compiled.metrics.twoQubitGates)
      const estimatedHqc = hw.quantinuumTarget
        ? estimateQuantinuumHqc(
            hw.quantinuumTarget,
            compiled.numQubits,
            compiled.metrics.twoQubitGates,
            input.shots,
            oneQubitGates,
            compiled.numQubits,
          )
        : null
      const estCost =
        estimatedHqc !== null
          ? Number((estimatedHqc * 10).toFixed(2))
          : Number(((input.shots / 1000) * hw.usdPer1kShots).toFixed(2))
      const elapsed = Math.max(1, Math.round(performance.now() - started))

      results.push({
        backend,
        kind: "hardware_estimate",
        status: fits ? "REQUIRES_TIER3_QPU_APPROVAL" : "REJECTED",
        evidenceClass: "STATIC_ESTIMATE",
        hardware: false,
        numQubits: compiled.numQubits,
        depth: compiled.metrics.depth,
        gateCount: compiled.gates.length,
        twoQubitGates: compiled.metrics.twoQubitGates,
        shots: input.shots,
        estimatedCostUsd: estCost,
        estimatedHqc,
        estimatedQueueSec: hw.typicalQueueSec,
        wallClockMs: elapsed,
        classicalOverlap: null,
        topOutcomes: [],
        note: fits
          ? `Static cost/queue estimate for ${hw.topology} (${hw.qubits}q)${estimatedHqc !== null ? ` · est. ${estimatedHqc} HQC` : ""}. No hardware job was submitted; dispatch requires a signed Tier 3 approvalToken.`
          : `Circuit requires ${compiled.numQubits} qubits, exceeding ${backend}'s ${hw.qubits}-qubit capacity.`,
      })
    }
  }

  return {
    ok: true,
    sourceSha256: compiled.sourceSha256,
    qasmSha256: compiled.qasmSha256,
    numQubits: compiled.numQubits,
    results,
  }
}

export function benchmarkMatrixToCsv(results: BackendBenchmarkEntry[]): string {
  return rowsToCsv(
    [
      "backend",
      "kind",
      "status",
      "evidenceClass",
      "hardware",
      "numQubits",
      "depth",
      "gateCount",
      "twoQubitGates",
      "shots",
      "estimatedCostUsd",
      "estimatedHqc",
      "estimatedQueueSec",
      "wallClockMs",
      "classicalOverlap",
    ],
    results.map((r) => ({ ...r })),
  )
}
