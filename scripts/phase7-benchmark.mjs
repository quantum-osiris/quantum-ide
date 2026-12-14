#!/usr/bin/env node
/**
 * phase7-benchmark.mjs — Adaptive QEC comparative qualification (directive §4–§5).
 *
 * Runs controlled comparisons A–D on identical logical workloads and compatible
 * noise assumptions, with full resource accounting and binomial (Wilson) 95% CIs:
 *   A. unencoded physical circuit
 *   B. static encoded circuit (coherent Toffoli correction)
 *   C. measurement-conditioned correction (dynamic feed-forward)
 *   D. adaptive/reactive QEC with topology routing
 *
 * Writes docs/phase7/SCIENTIFIC-BENCHMARKS.json. CLASSICAL_SIMULATOR only;
 * every number is measured in this process. Null results are recorded as null.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"

import { compileSource, simulateSource, getQecCodeSpec, runQecSyndromeCheck } from "../lib/quantum/engine.ts"
import { opsFromGates } from "../lib/quantum/circuit-ops.ts"
import { searchPassOrderings } from "../lib/quantum/optimizer.ts"
import { CANONICAL_QEC_NOISE_REGIMES, evaluateLaflamme513BreakEven } from "../lib/quantum/qec-breakeven.ts"
import {
  ADAPTIVE_QEC_SOURCE,
  ADAPTIVE_QEC_CONTROL_SOURCE,
  ADAPTIVE_QEC_FAULT_OPTIONS,
  runAdaptiveQecFaultComparison,
} from "../lib/quantum/adaptive-qec.ts"
import { ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE, LAFLAMME_513_DNA_SOURCE, runLaflamme513ValidationSuite } from "../lib/quantum/laflamme-513.ts"
import { jcsSha256Hex } from "../lib/osiris/jcs.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const OUT = path.join(ROOT, "docs", "phase7")
mkdirSync(OUT, { recursive: true })

const SHOTS = 2048
const SEED = 20261213
const REGIME = CANONICAL_QEC_NOISE_REGIMES[0] // heron_r2_heavy_hex

function wilson(k, n, z = 1.959964) {
  if (n === 0) return [0, 0]
  const p = k / n
  const denom = 1 + (z * z) / n
  const center = (p + (z * z) / (2 * n)) / denom
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom
  return [Math.max(0, center - half), Math.min(1, center + half)]
}

function resourceAccounting(source) {
  const compiled = compileSource(source)
  if (!compiled.ok) throw new Error(`compile failed: ${compiled.diagnostics.map((d) => d.message).join(";")}`)
  const ops = opsFromGates(compiled.gates)
  return {
    compiled_ok: true,
    num_qubits: compiled.numQubits,
    depth: compiled.metrics.depth,
    two_qubit_gates: compiled.metrics.twoQubitGates,
    three_qubit_gates: compiled.metrics.threeQubitGates,
    total_ops: compiled.metrics.totalOps,
    measurements: ops.filter((g) => g.op === "measure").length,
    resets: ops.filter((g) => g.op === "reset").length,
    conditional_ops: ops.filter((g) => g.condition).length,
    has_mid_circuit_measurement: compiled.metrics.hasMidCircuitMeasurement,
  }
}

function noisyLogicalError(source, noise, shots, seed) {
  const sim = simulateSource(source, { shots, seed, noise })
  const total = Object.values(sim.counts).reduce((a, b) => a + b, 0)
  // logical failure = any outcome that is not the all-zero logical state
  const failures = Object.entries(sim.counts).filter(([k]) => k !== "0".repeat(k.length)).reduce((a, [, v]) => a + v, 0)
  return { failures, total, ci95: wilson(failures, total), counts: sim.counts }
}

// ── QEC code parameter records (§4) ──────────────────────────────────────────

const steane = getQecCodeSpec("steane_7_1_3")
// Independent hook-error check for [[5,1,3]]: an X fault on the single unflagged
// ancilla during a weight-4 stabilizer extraction propagates through two CZ bonds
// into a weight-2 data error whose syndrome equals a correctable weight-1 syndrome.
function hookErrorSyndrome() {
  // stabilizers cyclic XZZXI (q0..q4), from the production spec comment; computed here independently
  const base = ["X", "Z", "Z", "X", "I"]
  const gens = []
  for (let s = 0; s < 4; s++) {
    const g = { x: 0, z: 0 }
    for (let i = 0; i < 5; i++) {
      const L = base[(i + s) % 5]
      if (L === "X" || L === "Y") g.x |= 1 << i
      if (L === "Z" || L === "Y") g.z |= 1 << i
    }
    gens.push(g)
  }
  const commute = (a, b) => {
    let s = 0
    for (let i = 0; i < 5; i++) s += ((a.x >> i) & (b.z >> i) & 1) ^ ((a.z >> i) & (b.x >> i) & 1)
    return s % 2 === 0
  }
  // ancilla X fault during measure_xzzx(0) hits data qubits 0 and 3 (the X-support of the
  // first stabilizer, via the two CX/bond directions) -> weight-2 data X error on {0,3}
  const hook = { x: (1 << 0) | (1 << 3), z: 0 }
  const hookSyndrome = gens.map((g) => (commute(g, hook) ? 0 : 1)).join("")
  // compare with all weight-1 X syndromes
  const weight1 = []
  for (let q = 0; q < 5; q++) {
    const e = { x: 1 << q, z: 0 }
    weight1.push({ q, syndrome: gens.map((g) => (commute(g, e) ? 0 : 1)).join("") })
  }
  const ambiguous = weight1.find((w) => w.syndrome === hookSyndrome && hookSyndrome !== "0000")
  return { hookSyndrome, ambiguousWeight1: ambiguous ?? null }
}

const codeRecords = [
  {
    code: "laflamme_513",
    name: "[[5,1,3]] Laflamme perfect code (dynamic, unflagged 6Q layout)",
    n: 5, k: 1, d: 3,
    stabilizers: ["XZZXI", "IXZZX", "XIXZZ", "ZXIXZ"],
    syndrome_extraction: "4 cyclic weight-4 measurements, 1 recycled unflagged ancilla q[5], 9-2Q encoder",
    decoder: "syndrome lookup table (15 distinct weight-1 syndromes), feed-forward via when()",
    fault_model: "ideal simulation, single-qubit Pauli faults {X,Y,Z} x {q0..q4} + no-fault control",
    measured: (() => {
      const suite = runLaflamme513ValidationSuite(256, SEED)
      return {
        cases: suite.cases.length,
        recovered: suite.cases.filter((c) => c.passed).length,
        logical_error_rate: (suite.cases.length - suite.cases.filter((c) => c.passed).length) / suite.cases.length,
        ci95: wilson(suite.cases.length - suite.cases.filter((c) => c.passed).length, suite.cases.length),
      }
    })(),
    hook_error_finding: hookErrorSyndrome(),
    claims: {
      fault_tolerant_computation: "NOT_CLAIMED — error-detection/correction demonstration under ideal simulation only; unflagged ancilla permits weight-2 hook errors (weight-2 hook error is beyond the d=3 correction radius (t=1), as recorded in hook_error_finding)",
      threshold: "NOT_CLAIMED — requires multi-distance scaling evidence; single-distance d=3 result only",
    },
  },
  {
    code: "steane_7_1_3",
    name: steane.name,
    n: steane.n, k: steane.k, d: steane.d,
    stabilizers: steane.hz.map((row) => row.map((b) => (b ? "Z" : "I")).join("")),
    syndrome_extraction: "CSS: hz for X errors, hx for Z errors (production runQecSyndromeCheck)",
    decoder: "minimum-weight decoder, max correctable weight floor((d-1)/2)=1",
    fault_model: "single-qubit X/Z faults, exact GF(2) syndrome algebra",
    measured: (() => {
      let corrected = 0, total = 0
      for (let q = 0; q < steane.n; q++) {
        const x = new Array(steane.n).fill(0); x[q] = 1
        const r = runQecSyndromeCheck("steane_7_1_3", x, new Array(steane.n).fill(0))
        total++
        if (/^CORRECTED/.test(r.status)) corrected++
      }
      return { weight1_faults: total, corrected, ci95: wilson(total - corrected, total) }
    })(),
  },
]

// ── Comparative benchmark A–D (§5) ─────────────────────────────────────────────

const noise = { depolarizing1Q: REGIME.p1q, depolarizing2Q: REGIME.p2q, readoutError: REGIME.eMeas }

const unencodedSrc = `organism Unencoded {\n  qubits 1\n  readouts 1\n  gene go() [a] {\n    cleave a -> r[0]\n  }\n  genome { go() @ [0]; }\n}\n`

const faultArms = {}
for (const opt of ADAPTIVE_QEC_FAULT_OPTIONS.filter((o) => o.op !== "none").slice(0, 3)) {
  const r = runAdaptiveQecFaultComparison(opt.id, 512, SEED)
  faultArms[opt.id] = r.ok
    ? {
        injected_logical_failure: 1 - (r.arms[0].recoveredShare ?? 0),
        control_logical_failure: 1 - (r.arms[1].recoveredShare ?? 0),
        expected_syndrome: opt.expectedSyndrome,
      }
    : { error: r.error }
}

const laflammeSweep = evaluateLaflamme513BreakEven(REGIME, { maxRounds: 5, shots: 256, seed: SEED })

const benchmark = {
  schema: "osiris.phase7.scientific-benchmarks.v1",
  execution_class: "CLASSICAL_SIMULATOR",
  hardware: false,
  seed: SEED,
  shots: SHOTS,
  noise_regime: { id: REGIME.id, label: REGIME.label, ...noise },
  strategies: {
    A_unencoded: {
      description: "unencoded 1-physical-qubit workload under regime noise",
      resources: resourceAccounting(unencodedSrc),
      measurement: noisyLogicalError(unencodedSrc, noise, SHOTS, SEED),
    },
    B_static_encoded_coherent: {
      description: "static encoded AdaptiveQEC (coherent Toffoli correction), control arm",
      resources: resourceAccounting(ADAPTIVE_QEC_CONTROL_SOURCE),
      fault_injection: faultArms,
    },
    C_measurement_conditioned_dynamic: {
      description: "dynamic feed-forward QEC (mid-circuit measure + when), Laflamme [[5,1,3]] DNA",
      resources: resourceAccounting(LAFLAMME_513_DNA_SOURCE),
      break_even_sweep_R1_5: laflammeSweep.points.map((p) => ({ rounds: p.rounds, breakEven: p.breakEvenAchieved })),
      break_even_verdict: laflammeSweep.points.some((p) => p.breakEvenAchieved) ? "ACHIEVED" : "NULL_RESULT (no break-even at R=1..5 under this regime)",
    },
    D_adaptive_routed: {
      description: "adaptive QEC + topology-aware routing (heavy-hex pass search)",
      resources: resourceAccounting(ADAPTIVE_QEC_SOURCE),
      routing: (() => {
        const r = searchPassOrderings(ADAPTIVE_QEC_SOURCE, { topology: "heavy_hex", seed: SEED })
        const rDyn = searchPassOrderings(ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE, { topology: "heavy_hex", seed: SEED })
        return {
          coherent_post_routing_2q: r.best?.hardwareBreakdown?.post_routing_metrics?.native_2q_count ?? null,
          dynamic_post_routing_2q: rDyn.best?.hardwareBreakdown?.post_routing_metrics?.native_2q_count ?? null,
        }
      })(),
    },
  },
  claim_separation: {
    optimization_benefit: "measured gate-count reduction (see D.routing) — a compilation/resource claim only",
    simulation_performance: "not measured here — out of scope",
    logical_error_suppression: "see C.break_even_verdict and B.fault_injection — simulator estimates only",
    quantum_advantage: "NOT_CLAIMED — requires HARDWARE_VERIFIED evidence + classical baselines + uncertainty analysis (claims firewall blocks simulator-based advantage claims)",
  },
}
const hashable = JSON.parse(JSON.stringify(benchmark)) // drops undefined, normalizes numbers
benchmark.content_sha256 = jcsSha256Hex(hashable)
writeFileSync(path.join(OUT, "SCIENTIFIC-BENCHMARKS.json"), JSON.stringify(benchmark, null, 2) + "\n")

console.log("code records:", codeRecords.map((c) => `${c.code} d=${c.d}`).join(", "))
console.log("hook error: syndrome", benchmark && hookErrorSyndrome().hookSyndrome, "ambiguous with weight-1:", JSON.stringify(hookErrorSyndrome().ambiguousWeight1))
console.log("A unencoded logical failure:", benchmark.strategies.A_unencoded.measurement.failures + "/" + benchmark.strategies.A_unencoded.measurement.total, "ci95", benchmark.strategies.A_unencoded.measurement.ci95.map((x) => x.toFixed(4)))
console.log("C break-even:", benchmark.strategies.C_measurement_conditioned_dynamic.break_even_verdict)
console.log("D routed 2Q:", JSON.stringify(benchmark.strategies.D_adaptive_routed.routing))
console.log("wrote", path.join(OUT, "SCIENTIFIC-BENCHMARKS.json"), "sha256:", benchmark.content_sha256.slice(0, 16))
