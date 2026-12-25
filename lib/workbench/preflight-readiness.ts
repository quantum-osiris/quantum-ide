/**
 * Deterministic Tier-2 Pre-Flight & Tier-3 Hardware Readiness evaluator.
 *
 * Computes ISA compatibility, Heavy-Hex SWAP / QCCD all-to-all routing inflation,
 * modeled process survival, and deterministic HQC / shot cost estimates from
 * `lib/config/backend-assumptions.ts` and `lib/quantum/routing.ts` without fabricating
 * live queue wait times or silently spending QPU credits.
 *
 * Erasable TypeScript, relative `.ts` imports only, so `node --test` can load it directly.
 */
import { BACKEND_ASSUMPTIONS } from "../config/backend-assumptions.ts"
import { opsFromGates } from "../quantum/circuit-ops.ts"
import { compileSource, MAX_QUBITS } from "../quantum/engine.ts"
import { searchPassOrderings } from "../quantum/optimizer.ts"
import { estimateRoutingSwaps, heavyHexPatch, nativeTwoQubitCount } from "../quantum/routing.ts"

export type ExecutionTargetTier = "tier1_browser" | "tier2_preflight" | "tier3_hardware"

export const HARDWARE_TARGET_BACKENDS = [
  {
    id: "ibm_fez",
    label: "ibm_fez (156Q Heron r2 · Heavy-Hex)",
    shortLabel: "ibm_fez",
    architecture: "heavy_hex",
    providerLabel: "IBM Quantum BYOK",
  },
  {
    id: "ibm_kingston",
    label: "ibm_kingston (156Q Heron r2 · Heavy-Hex)",
    shortLabel: "ibm_kingston",
    architecture: "heavy_hex",
    providerLabel: "IBM Quantum BYOK",
  },
] as const

export type HardwareTargetBackendId = (typeof HARDWARE_TARGET_BACKENDS)[number]["id"]

export function isHardwareTargetBackendId(value: unknown): value is HardwareTargetBackendId {
  return HARDWARE_TARGET_BACKENDS.some((target) => target.id === value)
}

export interface PreflightReadinessReport {
  ok: boolean
  filename: string
  shots: number
  sourceSha256: string
  qasmSha256: string | null
  diagnostics: Array<{ line: number; message: string }>
  numQubits: number
  browserEligible: boolean
  isaCheck: {
    passed: boolean
    statusLabel: string
    hasDynamicFeedForward: boolean
    hasMidCircuitReset: boolean
    toffoliCount: number
    detail: string
  }
  routingCheck: {
    logicalTwoQubitGates: number
    toffoliDecomposed2Q: number
    heronSwaps: number | null
    heronNative2Q: number | null
    heronProcessFidelity: number | null
    qccdNative2Q: number
    qccdProcessFidelity: number
    highSwapInflation: boolean
    inflationWarning: string | null
  }
  optimizationHint: {
    canOptimize: boolean
    depthBefore: number
    depthAfter: number
    bestPasses: string[]
  }
  costEstimate: {
    evidenceLabel: "MODELED / ESTIMATED"
    assumptionsAsOf: string
    qccdHqc: number
    qccdEstimatedUsd: number
    heronEstimatedUsd: number
  }
}

function modeledProcessFidelity(
  n1: number,
  n2: number,
  nm: number,
  p1: number,
  p2: number,
  pm: number,
): number {
  return Math.pow(1 - p1, n1) * Math.pow(1 - p2, n2) * Math.pow(1 - pm, nm)
}

export function buildHashLockedCliCommand(params: {
  filename: string
  backend: HardwareTargetBackendId
  shots: number
  sourceSha256: string
  includeMatchedControl?: boolean
}): string {
  const { backend, sourceSha256 } = params
  if (!isHardwareTargetBackendId(backend)) throw new TypeError("Unsupported hardware backend.")
  if (typeof sourceSha256 !== "string" || !/^[0-9a-f]{64}$/i.test(sourceSha256)) {
    throw new TypeError("Expected a SHA-256 source digest.")
  }
  const safeFile = params.filename.replace(/[^A-Za-z0-9._-]/g, "_") || "circuit.qasm"
  const parts = [
    `npx @quantum-osiris/cli run ${safeFile}`,
    `--backend ${backend}`,
    `--shots ${Math.max(1, Math.floor(params.shots))}`,
    `--expect-sha256 ${sourceSha256}`,
  ]
  if (params.includeMatchedControl) {
    parts.push("--matched-control")
  }
  return parts.join(" ")
}

export function computePreflightReadiness(
  source: string,
  options: {
    shots?: number
    filename?: string
  } = {},
): PreflightReadinessReport {
  const shots = Math.max(1, Math.floor(options.shots ?? 1024))
  const filename = options.filename ?? "circuit.qasm"
  const compiled = compileSource(source)

  if (!compiled.ok) {
    return {
      ok: false,
      filename,
      shots,
      sourceSha256: compiled.sourceSha256,
      qasmSha256: null,
      diagnostics: compiled.diagnostics,
      numQubits: 0,
      browserEligible: false,
      isaCheck: {
        passed: false,
        statusLabel: "ISA / PARSE REJECTED",
        hasDynamicFeedForward: false,
        hasMidCircuitReset: false,
        toffoliCount: 0,
        detail: compiled.diagnostics.map((d) => `Line ${d.line}: ${d.message}`).join("; ") || "Compilation failed.",
      },
      routingCheck: {
        logicalTwoQubitGates: 0,
        toffoliDecomposed2Q: 0,
        heronSwaps: null,
        heronNative2Q: null,
        heronProcessFidelity: null,
        qccdNative2Q: 0,
        qccdProcessFidelity: 0,
        highSwapInflation: false,
        inflationWarning: null,
      },
      optimizationHint: {
        canOptimize: false,
        depthBefore: 0,
        depthAfter: 0,
        bestPasses: [],
      },
      costEstimate: {
        evidenceLabel: "MODELED / ESTIMATED",
        assumptionsAsOf: BACKEND_ASSUMPTIONS.asOf,
        qccdHqc: 0,
        qccdEstimatedUsd: 0,
        heronEstimatedUsd: 0,
      },
    }
  }

  const HERON = BACKEND_ASSUMPTIONS.heron_r2_heavy_hex
  const QCCD = BACKEND_ASSUMPTIONS.qccd_all_to_all
  const m = compiled.metrics
  const ops = opsFromGates(compiled.gates)
  const map = heavyHexPatch(HERON.coupling.rows, HERON.coupling.cols)
  const routing = estimateRoutingSwaps(ops, compiled.numQubits, map)

  const heronNative2Q = routing.ok
    ? nativeTwoQubitCount(ops, HERON.decomposition) + routing.swaps * HERON.decomposition.swap.value
    : null
  const qccdNative2Q = nativeTwoQubitCount(ops, QCCD.decomposition)
  const toffoliDecomposed2Q = m.threeQubitGates * HERON.decomposition.ccx.value

  const heronProcessFidelity =
    heronNative2Q !== null
      ? Number(
          modeledProcessFidelity(
            m.oneQubitGates,
            heronNative2Q,
            m.measurements,
            HERON.p1.value,
            HERON.p2.value,
            HERON.pm.value,
          ).toFixed(4),
        )
      : null

  const qccdProcessFidelity = Number(
    modeledProcessFidelity(
      m.oneQubitGates,
      qccdNative2Q,
      m.measurements,
      QCCD.p1.value,
      QCCD.p2.value,
      QCCD.pm.value,
    ).toFixed(4),
  )

  const highSwapInflation =
    routing.ok &&
    ((heronProcessFidelity !== null && heronProcessFidelity < 0.55) || routing.swaps >= 8)

  const inflationWarning = highSwapInflation
    ? `Heavy-Hex inserts ${routing.swaps} SWAPs (${m.twoQubitGates} logical 2Q${m.threeQubitGates > 0 ? ` + ${m.threeQubitGates}×CCX` : ""} → ${heronNative2Q} physical 2Q, est. process survival ${((heronProcessFidelity ?? 0) * 100).toFixed(1)}%). Consider commute-schedule or mid-circuit dynamic lowering before spending QPU budget.`
    : null

  const passRes = compiled.gates.length <= 400 ? searchPassOrderings(source) : null
  const depthBefore = passRes?.ok && passRes.baseline ? passRes.baseline.metrics.depth : m.depth
  const depthAfter = passRes?.ok && passRes.best ? passRes.best.metrics.depth : m.depth
  const bestPasses = passRes?.ok && passRes.best ? passRes.best.passes : []

  const qccdHqc = Number(
    (5 + (shots * (m.oneQubitGates + 10 * qccdNative2Q + 5 * m.measurements)) / 5000).toFixed(2),
  )
  const qccdEstimatedUsd = Number((qccdHqc * QCCD.usdPerHqc.value).toFixed(2))
  const heronEstimatedUsd = Number(((shots / 1000) * HERON.usdPer1kShots.value).toFixed(2))

  const isaNotes: string[] = ["Offline model only. Provider ISA unverified."]
  if (compiled.hasClassicalFeedForward) isaNotes.push("dynamic if feed-forward (requires dynamic ISA)")
  if (m.resets > 0) isaNotes.push(`${m.resets} mid-circuit reset${m.resets === 1 ? "" : "s"}`)
  if (m.threeQubitGates > 0) isaNotes.push(`${m.threeQubitGates}×CCX (${toffoliDecomposed2Q} decomposed 2Q)`)

  return {
    ok: true,
    filename,
    shots,
    sourceSha256: compiled.sourceSha256,
    qasmSha256: compiled.qasmSha256,
    diagnostics: [],
    numQubits: compiled.numQubits,
    browserEligible: compiled.numQubits <= MAX_QUBITS,
    isaCheck: {
      passed: true,
      statusLabel: "OPENQASM 3.0 · LOCAL COMPILE OK",
      hasDynamicFeedForward: Boolean(compiled.hasClassicalFeedForward),
      hasMidCircuitReset: m.resets > 0,
      toffoliCount: m.threeQubitGates,
      detail: isaNotes.join(" · "),
    },
    routingCheck: {
      logicalTwoQubitGates: m.twoQubitGates,
      toffoliDecomposed2Q,
      heronSwaps: routing.ok ? routing.swaps : null,
      heronNative2Q,
      heronProcessFidelity,
      qccdNative2Q,
      qccdProcessFidelity,
      highSwapInflation,
      inflationWarning,
    },
    optimizationHint: {
      canOptimize: depthAfter < depthBefore,
      depthBefore,
      depthAfter,
      bestPasses,
    },
    costEstimate: {
      evidenceLabel: "MODELED / ESTIMATED",
      assumptionsAsOf: BACKEND_ASSUMPTIONS.asOf,
      qccdHqc,
      qccdEstimatedUsd,
      heronEstimatedUsd,
    },
  }
}
