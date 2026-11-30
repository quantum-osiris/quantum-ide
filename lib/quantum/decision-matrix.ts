/**
 * Client-side, offline Decision Matrix: the same source and shots compared across a noiseless
 * statevector simulation, an IBM Heron r2 heavy-hex model, and a QCCD trapped-ion all-to-all model.
 *
 * Every cell carries an evidence label:
 *   MEASURED        produced by running the engine (compileSource / simulateSource) on this source
 *   MODELED         produced by a stated formula with parameters from lib/config/backend-assumptions.ts
 *   ESTIMATED       a heuristic (the greedy SWAP-insertion routing) or an illustrative price/error preset
 *   UNAVAILABLE     the model in this release cannot support a value (shown as "unavailable", never 0)
 *   NOT_APPLICABLE  the quantity does not exist for that backend
 *
 * Deterministic: the same source, shots and seed always give byte-identical results and CSV.
 * Erasable TypeScript, relative `.ts` imports only, so `node --test` can load it.
 */
import { BACKEND_ASSUMPTIONS, BACKEND_IDS, type BackendId } from "../config/backend-assumptions.ts"
import { compileSource, MAX_SHOTS_EXACT, MAX_SHOTS_TRAJECTORY, simulateSource, type NoiseConfig } from "./engine.ts"
import { opsFromGates } from "./circuit-ops.ts"
import { estimateRoutingSwaps, heavyHexPatch, nativeTwoQubitCount } from "./routing.ts"

export type EvidenceLabel = "MEASURED" | "MODELED" | "ESTIMATED" | "UNAVAILABLE" | "NOT_APPLICABLE"

export interface MatrixCell {
  display: string
  value: number | null
  label: EvidenceLabel
  note?: string
}

export interface MatrixRow {
  id: string
  metric: string
  unit: string
  cells: Record<BackendId, MatrixCell>
  /** Formula, parameters and the source of each parameter, for the expandable "Assumptions" row. */
  assumptions: string[]
}

export interface BackendColumn {
  id: BackendId
  displayName: string
  topology: string
  compiler: string
  noiseModel: string
}

export interface DecisionMatrixResult {
  ok: true
  sourceSha256: string
  qasmSha256: string
  numQubits: number
  shots: number
  seed: number
  assumptionsAsOf: string
  ownerReview: string
  columns: BackendColumn[]
  rows: MatrixRow[]
}

export interface DecisionMatrixError {
  ok: false
  error: string
}

export const DEFAULT_MATRIX_SEED = 42

const A = BACKEND_ASSUMPTIONS
const HERON = A.heron_r2_heavy_hex
const QCCD = A.qccd_all_to_all
const SC = A.surfaceCode

const pct = (x: number) => (x === 0 ? "0%" : x < 1e-4 ? `${(x * 100).toExponential(2)}%` : `${(x * 100).toFixed(x < 0.01 ? 3 : 2)}%`)
const usd = (x: number) => (x === 0 ? "$0.00" : x < 0.01 ? `$${x.toFixed(6)}` : `$${x.toFixed(2)}`)
const cell = (value: number | null, display: string, label: EvidenceLabel, note?: string): MatrixCell => ({ value, display, label, ...(note ? { note } : {}) })
const na = (note: string) => cell(null, "n/a", "NOT_APPLICABLE", note)

function noiseOf(p1: number, p2: number, pm: number): NoiseConfig {
  return { depolarizing1Q: p1, depolarizing2Q: p2, readoutError: pm }
}

function bhattacharyya(a: Record<string, number>, b: Record<string, number>): number {
  const ta = Object.values(a).reduce((s, x) => s + x, 0)
  const tb = Object.values(b).reduce((s, x) => s + x, 0)
  if (ta <= 0 || tb <= 0) return 0
  let sum = 0
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) sum += Math.sqrt(((a[k] ?? 0) / ta) * ((b[k] ?? 0) / tb))
  return Number(Math.min(1, sum).toFixed(4))
}

function failureProbability(n1: number, n2: number, nm: number, p1: number, p2: number, pm: number): number {
  return 1 - Math.pow(1 - p1, n1) * Math.pow(1 - p2, n2) * Math.pow(1 - pm, nm)
}

export function computeDecisionMatrix(input: { source: string; shots: number; seed?: number }): DecisionMatrixResult | DecisionMatrixError {
  const seed = (input.seed ?? DEFAULT_MATRIX_SEED) >>> 0
  const shots = Math.max(1, Math.min(MAX_SHOTS_EXACT, Math.floor(input.shots)))
  const compiled = compileSource(input.source)
  if (!compiled.ok) {
    return { ok: false, error: compiled.diagnostics.map((d) => `Line ${d.line}: ${d.message}`).join("; ") || "Compilation failed; nothing was computed." }
  }
  const n = compiled.numQubits
  const m = compiled.metrics
  const ops = opsFromGates(compiled.gates)

  // ── gate accounting ──
  const map = heavyHexPatch(HERON.coupling.rows, HERON.coupling.cols)
  const routing = estimateRoutingSwaps(ops, n, map)
  const heronNative = nativeTwoQubitCount(ops, HERON.decomposition) + (routing.ok ? routing.swaps * HERON.decomposition.swap.value : 0)
  const qccdNative = nativeTwoQubitCount(ops, QCCD.decomposition)

  // ── seeded simulations (logical circuit; routing SWAPs are not simulated) ──
  const ideal = simulateSource(input.source, { shots, seed, noise: noiseOf(0, 0, 0) })
  const heronSim = simulateSource(input.source, { shots, seed, noise: noiseOf(HERON.p1.value, HERON.p2.value, HERON.pm.value) })
  const qccdSim = simulateSource(input.source, { shots, seed, noise: noiseOf(QCCD.p1.value, QCCD.p2.value, QCCD.pm.value) })
  const idealSelf = simulateSource(input.source, { shots, seed, noise: noiseOf(0, 0, 0) })

  // ── cost ──
  const heronPerShot = HERON.usdPer1kShots.value / 1000
  const hqc = 5 + (shots * (m.oneQubitGates + 10 * qccdNative + 5 * m.measurements)) / 5000
  const qccdTotal = hqc * QCCD.usdPerHqc.value

  // ── error models ──
  const heronFail = failureProbability(m.oneQubitGates, heronNative, m.measurements, HERON.p1.value, HERON.p2.value, HERON.pm.value)
  const qccdFail = failureProbability(m.oneQubitGates, qccdNative, m.measurements, QCCD.p1.value, QCCD.p2.value, QCCD.pm.value)
  const de = (SC.d.value + 1) / 2
  const surface = (p2: number): MatrixCell =>
    p2 >= SC.pTh.value
      ? cell(null, "unavailable", "UNAVAILABLE", `p2 = ${p2} is at or above p_th = ${SC.pTh.value}; the below-threshold heuristic does not apply.`)
      : (() => {
          const v = SC.A.value * Math.pow(p2 / SC.pTh.value, de)
          return cell(Number(v.toPrecision(4)), v.toExponential(2), "MODELED")
        })()

  const threeQNote = m.threeQubitGates > 0 ? ` (+ ${m.threeQubitGates} three-qubit CCX)` : ""
  const trajShots = Math.min(shots, MAX_SHOTS_TRAJECTORY)

  const rows: MatrixRow[] = [
    {
      id: "logical_2q",
      metric: "Two-qubit gates before transpilation",
      unit: "gates",
      cells: {
        statevector: cell(m.twoQubitGates, `${m.twoQubitGates}${threeQNote}`, "MEASURED"),
        heron_r2_heavy_hex: cell(m.twoQubitGates, `${m.twoQubitGates}${threeQNote}`, "MEASURED"),
        qccd_all_to_all: cell(m.twoQubitGates, `${m.twoQubitGates}${threeQNote}`, "MEASURED"),
      },
      assumptions: ["Counted by compileSource (lib/quantum/engine.ts) on the editor source. Identical input for every column."],
    },
    {
      id: "native_2q",
      metric: "Two-qubit gates after transpilation",
      unit: "native 2Q gates",
      cells: {
        statevector: cell(m.twoQubitGates, `${m.twoQubitGates}${threeQNote}`, "MEASURED", "No transpilation: the simulator applies compiled gates directly, CCX included."),
        heron_r2_heavy_hex: routing.ok
          ? cell(heronNative, String(heronNative), "ESTIMATED", "Decomposition counts + 3 × routing SWAPs. Estimate, not an IBM transpiler result.")
          : cell(null, "unavailable", "UNAVAILABLE", routing.reason),
        qccd_all_to_all: cell(qccdNative, String(qccdNative), "MODELED", "Decomposition counts only; all-to-all connectivity, so no routing."),
      },
      assumptions: [
        `Heron decomposition: CX ${HERON.decomposition.cx.value}, CZ ${HERON.decomposition.cz.value}, RZZ ${HERON.decomposition.rzz.value}, SWAP ${HERON.decomposition.swap.value}, CCX ${HERON.decomposition.ccx.value} native 2Q gates. Sources: ${HERON.decomposition.rzz.source} ${HERON.decomposition.swap.source} ${HERON.decomposition.ccx.source}`,
        `QCCD decomposition: CX ${QCCD.decomposition.cx.value}, CZ ${QCCD.decomposition.cz.value}, RZZ ${QCCD.decomposition.rzz.value}, SWAP ${QCCD.decomposition.swap.value}, CCX ${QCCD.decomposition.ccx.value}. ${QCCD.decomposition.rzz.source} ${QCCD.decomposition.swap.source}`,
        "Single-qubit gates added by decompositions are not counted.",
      ],
    },
    {
      id: "routing_swaps",
      metric: "Routing SWAPs inserted",
      unit: "SWAPs",
      cells: {
        statevector: cell(0, "0", "MODELED", "No connectivity constraint."),
        heron_r2_heavy_hex: routing.ok ? cell(routing.swaps, String(routing.swaps), "ESTIMATED") : cell(null, "unavailable", "UNAVAILABLE", routing.reason),
        qccd_all_to_all: cell(0, "0", "MODELED", "All-to-all connectivity assumed."),
      },
      assumptions: [
        `Coupling map: ${map.label} (${HERON.topology})`,
        "Greedy rule (lib/quantum/routing.ts): fixed snake layout; for each non-adjacent two-qubit interaction, SWAP the first qubit one step along a BFS shortest path until adjacent. No look-ahead or layout search.",
        "This is an estimate, not a vendor transpiler result. Real transpilers usually insert fewer SWAPs.",
      ],
    },
    {
      id: "transport",
      metric: "Ion transport operations",
      unit: "operations",
      cells: {
        statevector: na("No physical qubits."),
        heron_r2_heavy_hex: na("Fixed superconducting qubits; no transport."),
        qccd_all_to_all: cell(null, "unavailable", "UNAVAILABLE", "No QCCD transport model in this release."),
      },
      assumptions: ["QCCD shuttling, splitting and merging are not modeled, so the count is shown as unavailable rather than 0."],
    },
    {
      id: "circuit_failure",
      metric: "Circuit failure probability (no QEC)",
      unit: "probability",
      cells: {
        statevector: cell(0, "0%", "MODELED", "Ideal simulation."),
        heron_r2_heavy_hex: routing.ok ? cell(Number(heronFail.toPrecision(4)), pct(heronFail), "MODELED") : cell(null, "unavailable", "UNAVAILABLE", routing.reason),
        qccd_all_to_all: cell(Number(qccdFail.toPrecision(4)), pct(qccdFail), "MODELED"),
      },
      assumptions: [
        "P_fail = 1 − (1−p1)^N1 · (1−p2)^N2 · (1−pm)^Nm, independent errors, no error correction.",
        `N1 = ${m.oneQubitGates} compiled 1Q gates, N2 = native 2Q gates from the row above, Nm = ${m.measurements} measurements.`,
        `Heron: p1 = ${HERON.p1.value}, p2 = ${HERON.p2.value}, pm = ${HERON.pm.value} (${HERON.p1.label}). Source: ${HERON.p1.source}`,
        `QCCD: p1 = ${QCCD.p1.value}, p2 = ${QCCD.p2.value}, pm = ${QCCD.pm.value} (${QCCD.p1.label}). Source: ${QCCD.p1.source}`,
      ],
    },
    {
      id: "logical_error_per_cycle",
      metric: `Projected logical error per QEC cycle (surface code, d=${SC.d.value})`,
      unit: "per cycle",
      cells: {
        statevector: na("Ideal simulation has no physical error rate."),
        heron_r2_heavy_hex: surface(HERON.p2.value),
        qccd_all_to_all: surface(QCCD.p2.value),
      },
      assumptions: [
        `${SC.formula}, d_e = (d+1)/2 = ${de}. Describes a surface-code memory under each error model, not the circuit in the editor.`,
        `A = ${SC.A.value} (${SC.A.source})`,
        `p_th = ${SC.pTh.value} (${SC.pTh.source})`,
        `d = ${SC.d.value} (${SC.d.source})`,
        "Valid only below threshold (p2 < p_th); otherwise shown as unavailable.",
      ],
    },
    {
      id: "overlap_vs_ideal",
      metric: "Output overlap with ideal (seeded noisy simulation)",
      unit: "Bhattacharyya coefficient",
      cells: {
        statevector: idealSelf.ok && ideal.ok ? cell(bhattacharyya(ideal.counts, idealSelf.counts), bhattacharyya(ideal.counts, idealSelf.counts).toFixed(4), "MEASURED", `${ideal.shots} shots, seed ${seed}`) : cell(null, "unavailable", "UNAVAILABLE", "simulation rejected"),
        heron_r2_heavy_hex: heronSim.ok && ideal.ok ? cell(bhattacharyya(ideal.counts, heronSim.counts), bhattacharyya(ideal.counts, heronSim.counts).toFixed(4), "MEASURED", `${heronSim.shots} trajectories, seed ${seed}`) : cell(null, "unavailable", "UNAVAILABLE", "simulation rejected"),
        qccd_all_to_all: qccdSim.ok && ideal.ok ? cell(bhattacharyya(ideal.counts, qccdSim.counts), bhattacharyya(ideal.counts, qccdSim.counts).toFixed(4), "MEASURED", `${qccdSim.shots} trajectories, seed ${seed}`) : cell(null, "unavailable", "UNAVAILABLE", "simulation rejected"),
      },
      assumptions: [
        "Σ√(p_noisy(x)·p_ideal(x)) over sampled bitstrings, from simulateSource with the same seed.",
        `The engine's depolarizing/readout trajectory model with each column's p1, p2, pm. Noisy runs are capped at ${MAX_SHOTS_TRAJECTORY} trajectories (this run: ${trajShots}).`,
        "Simulates the logical circuit: routing SWAPs and decompositions are not simulated. This is a simulation, not a hardware measurement.",
      ],
    },
    {
      id: "cost_per_shot",
      metric: "Cost per shot",
      unit: "USD",
      cells: {
        statevector: cell(0, usd(0), "MODELED", A.statevector.usdPerShot.source),
        heron_r2_heavy_hex: cell(heronPerShot, usd(heronPerShot), "ESTIMATED"),
        qccd_all_to_all: cell(Number((qccdTotal / shots).toPrecision(6)), usd(qccdTotal / shots), "ESTIMATED", "Total HQC cost divided by shots (includes the fixed 5-HQC term)."),
      },
      assumptions: [
        `Heron: ${HERON.usdPer1kShots.value} ${HERON.usdPer1kShots.unit} (${HERON.usdPer1kShots.label}). Source: ${HERON.usdPer1kShots.source}`,
        `QCCD: ${QCCD.hqc.formula}; ${QCCD.usdPerHqc.value} ${QCCD.usdPerHqc.unit} (${QCCD.usdPerHqc.label}). Sources: ${QCCD.hqc.source} ${QCCD.usdPerHqc.source}`,
        `Assumptions recorded ${A.asOf}. ${A.ownerReview}`,
      ],
    },
    {
      id: "cost_total",
      metric: `Cost for ${shots.toLocaleString("en-US")} shots`,
      unit: "USD",
      cells: {
        statevector: cell(0, usd(0), "MODELED"),
        heron_r2_heavy_hex: cell(Number((heronPerShot * shots).toFixed(4)), usd(heronPerShot * shots), "ESTIMATED"),
        qccd_all_to_all: cell(Number(qccdTotal.toFixed(4)), `${usd(qccdTotal)} (${hqc.toFixed(2)} HQC)`, "ESTIMATED"),
      },
      assumptions: [`HQC inputs: N1q = ${m.oneQubitGates}, N2q = ${qccdNative} (native, QCCD row), Nm = ${m.measurements}, C = ${shots}.`],
    },
  ]

  const columns: BackendColumn[] = BACKEND_IDS.map((id) => {
    const b = A[id]
    return {
      id,
      displayName: b.displayName,
      topology: b.topology,
      compiler: b.compiler,
      noiseModel:
        id === "statevector"
          ? "Noiseless"
          : `p1=${(b as typeof HERON).p1.value}, p2=${(b as typeof HERON).p2.value}, pm=${(b as typeof HERON).pm.value} (illustrative preset)`,
    }
  })

  return {
    ok: true,
    sourceSha256: compiled.sourceSha256,
    qasmSha256: compiled.qasmSha256,
    numQubits: n,
    shots,
    seed,
    assumptionsAsOf: A.asOf,
    ownerReview: A.ownerReview,
    columns,
    rows,
  }
}

function csvField(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
}

export function decisionMatrixToCsv(r: DecisionMatrixResult): string {
  const lines: string[] = [
    "# Quantum Agent Lab decision matrix (client-side)",
    `# source_sha256=${r.sourceSha256} qasm_sha256=${r.qasmSha256} qubits=${r.numQubits} shots=${r.shots} seed=${r.seed} assumptions_as_of=${r.assumptionsAsOf}`,
    ["metric_id", "metric", "unit", ...r.columns.flatMap((c) => [c.id, `${c.id}_label`, `${c.id}_note`])].join(","),
  ]
  for (const row of r.rows) {
    const vals = [row.id, row.metric, row.unit]
    for (const c of r.columns) {
      const x = row.cells[c.id]
      vals.push(x.value === null ? x.display : String(x.value), x.label, x.note ?? "")
    }
    lines.push(vals.map(csvField).join(","))
  }
  lines.push("", "metric_id,assumption")
  for (const row of r.rows) for (const a of row.assumptions) lines.push([row.id, a].map(csvField).join(","))
  return lines.join("\n") + "\n"
}
