// Phase 1 unit & contract tests:
// - Four-anchor primary navigation contract + utility cluster + accessibility attributes
// - How It Works drawer persistence, legacy localStorage migration, and single auto-collapse
// - Unitary/statevector equivalence across all 3 passes (starter circuits + seeded random circuits)
// - DNA-Lang Adaptive QEC starter (first in list, syndrome-dependent correction vs control, measured pass search)
// - Source-to-OpenQASM 3.0 line mapping from CompiledGate.line
// - Offline Decision Matrix reproducibility for fixed seeds, assumptions config, and CSV export
// - Company single-source config (content/company.ts) & zero "WebAssembly" claims in UI/docs
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { COMPANY } from "../content/company.ts"
import { BACKEND_ASSUMPTIONS, BACKEND_IDS } from "../lib/config/backend-assumptions.ts"
import {
  ADAPTIVE_QEC_CONTROL_SOURCE,
  ADAPTIVE_QEC_FILENAME,
  ADAPTIVE_QEC_ID,
  ADAPTIVE_QEC_SOURCE,
  ADAPTIVE_QEC_TITLE,
  runAdaptiveQecDemo,
} from "../lib/quantum/adaptive-qec.ts"
import { emitOpenQasm3, opsFromGates } from "../lib/quantum/circuit-ops.ts"
import { computeDecisionMatrix, decisionMatrixToCsv } from "../lib/quantum/decision-matrix.ts"
import { compileSource, createSeededRng, QUANTUM_TEMPLATES, simulateSource } from "../lib/quantum/engine.ts"
import { checkEquivalence } from "../lib/quantum/equivalence.ts"
import { buildLineMap, QASM_HEADER_LINES } from "../lib/quantum/line-map.ts"
import {
  applyPass,
  applyPasses,
  cancelAdjacentInverses,
  commuteSchedule,
  FIXED_PIPELINE,
  fuseRotations,
  PASS_NAMES,
  searchPassOrderings,
} from "../lib/quantum/optimizer.ts"
import { estimateRoutingSwaps, heavyHexPatch } from "../lib/quantum/routing.ts"
import {
  HOW_IT_WORKS_KEY,
  LEGACY_ONBOARDING_KEY,
  readDrawerState,
  shouldAutoCollapse,
  writeDrawerState,
} from "../lib/workbench/how-it-works-storage.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      map.set(k, String(v))
    },
    removeItem: (k) => {
      map.delete(k)
    },
    dump: () => Object.fromEntries(map.entries()),
  }
}

test("P1-NAV: TopNav exposes exactly four primary anchors (Workbench, Benchmarks, Verify & Ledger, Consulting & Pilots) and keeps utility routes", () => {
  const nav = read("components/layout/osiris-top-nav.tsx")

  // Extract PRIMARY_NAV_ITEMS block and verify exactly 4 entries with required labels
  const primaryBlock = nav.slice(nav.indexOf("export const PRIMARY_NAV_ITEMS"), nav.indexOf("] as const"))
  const labels = [...primaryBlock.matchAll(/label:\s*"([^"]+)"/g)].map((m) => m[1])
  assert.deepEqual(labels, ["Workbench", "Benchmarks", "Verify & Ledger", "Consulting & Pilots"])

  const hrefs = [...primaryBlock.matchAll(/href:\s*"([^"]+)"/g)].map((m) => m[1])
  assert.deepEqual(hrefs, ["/", "/ide-platform/terminal", "/verify", "/consulting"])

  // Utility cluster preserves secondary destinations so no route is lost
  for (const route of [
    "/ide-platform/marketplace",
    "/ide-platform/integrations",
    "/ide-platform/quantinuum",
    "/ide-platform/settings",
    "/mission-control/workspace",
    "/auth",
  ]) {
    assert.ok(nav.includes(`"${route}"`), `TopNav must keep route ${route} reachable`)
  }

  // Mobile menu uses focus trap and dialog semantics
  assert.match(nav, /useFocusTrap/)
  assert.match(nav, /role="dialog"/)
  assert.match(nav, /aria-modal="true"/)
})

test("P1-DRAWER: HowItWorksDrawer migrates legacy localStorage key, persists open/collapsed state, and auto-collapses once on first edit or run", () => {
  // Fresh storage defaults to fallback ("open")
  const fresh = makeMemoryStorage()
  assert.equal(readDrawerState(fresh, "open"), "open")
  assert.equal(shouldAutoCollapse("open", false), true)
  assert.equal(shouldAutoCollapse("open", true), false)
  assert.equal(shouldAutoCollapse("collapsed", false), false)

  // Legacy dismissed key ("1") migrates cleanly to collapsed
  const legacy = makeMemoryStorage({ [LEGACY_ONBOARDING_KEY]: "1" })
  assert.equal(readDrawerState(legacy, "open"), "collapsed")
  assert.equal(legacy.getItem(HOW_IT_WORKS_KEY), "collapsed")

  // Reopening writes "open" and removes legacy dismissed flag; collapsing restores both
  writeDrawerState(legacy, "open")
  assert.equal(readDrawerState(legacy, "collapsed"), "open")
  assert.equal(legacy.getItem(LEGACY_ONBOARDING_KEY), null)

  writeDrawerState(legacy, "collapsed")
  assert.equal(readDrawerState(legacy, "open"), "collapsed")
  assert.equal(legacy.getItem(LEGACY_ONBOARDING_KEY), "1")
})

test("P1-STARTER: DNA-Lang Adaptive QEC is first in STARTER_CIRCUITS, followed by 5Q Repetition Syndrome Check, and demonstrates syndrome-dependent correction vs matched control", () => {
  const wb = read("components/workbench/osiris-ide-workbench.tsx")
  const starterBlock = wb.slice(wb.indexOf("export const STARTER_CIRCUITS"), wb.indexOf("const HERON_A"))
  const adaptiveIdx = starterBlock.indexOf("id: ADAPTIVE_QEC_ID")
  const heliosIdx = starterBlock.indexOf('id: "h2-qccd-qec-5q"')
  assert.ok(adaptiveIdx > 0, "ADAPTIVE_QEC_ID must be in STARTER_CIRCUITS")
  assert.ok(heliosIdx > adaptiveIdx, "5Q Repetition Syndrome Check must appear second, after DNA-Lang Adaptive QEC")
  assert.equal(ADAPTIVE_QEC_TITLE, "DNA-Lang Adaptive QEC")
  assert.equal(ADAPTIVE_QEC_FILENAME, "adaptive_qec.dna")
  assert.equal(ADAPTIVE_QEC_ID, "dnalang-adaptive-qec-5q")

  // Compile both injected and matched-control organisms
  const cInj = compileSource(ADAPTIVE_QEC_SOURCE)
  const cCtrl = compileSource(ADAPTIVE_QEC_CONTROL_SOURCE)
  assert.equal(cInj.ok, true)
  assert.equal(cCtrl.ok, true)
  assert.equal(cInj.numQubits, 5)
  assert.equal(cCtrl.numQubits, 5)

  // Run demo: injected X error on q1 triggers syndrome 11 and still recovers data qubits |000⟩ 100% of shots;
  // matched control has syndrome 00 and data qubits |000⟩ 100% of shots.
  const demo = runAdaptiveQecDemo(1024, 42)
  assert.equal(demo.ok, true)
  assert.equal(demo.arms.length, 2)
  const [injectedArm, controlArm] = demo.arms
  assert.equal(injectedArm.dominantSyndrome, "11")
  assert.equal(injectedArm.dataRecoveredShare, 1)
  assert.equal(injectedArm.counts["11000"], 1024)
  assert.equal(controlArm.dominantSyndrome, "00")
  assert.equal(controlArm.dataRecoveredShare, 1)
  assert.equal(controlArm.counts["00000"], 1024)
})

test("P1-OPTIMIZER: every pass and seeded search preserves unitary equivalence on all starter templates and Adaptive QEC", () => {
  const sources = [
    ["adaptive-qec", ADAPTIVE_QEC_SOURCE],
    ...QUANTUM_TEMPLATES.map((t) => [t.id, t.source]),
  ]

  for (const [id, src] of sources) {
    const compiled = compileSource(src)
    assert.equal(compiled.ok, true, `${id} must compile`)
    const baseOps = opsFromGates(compiled.gates)

    for (const pass of PASS_NAMES) {
      const outOps = applyPass(baseOps, pass)
      const verdict = checkEquivalence(baseOps, outOps, compiled.numQubits)
      assert.equal(
        verdict.status,
        "EQUIVALENT",
        `Pass ${pass} broke equivalence on ${id}: ${verdict.reason}`,
      )
    }

    const search = searchPassOrderings(src, { seed: 20261130 })
    assert.equal(search.ok, true, `searchPassOrderings failed on ${id}`)
    assert.equal(search.equivalence.status, "EQUIVALENT", `search best not equivalent on ${id}`)
    assert.ok(search.best.fitness <= search.baseline.fitness, `search best fitness must be <= baseline on ${id}`)
    assert.ok(search.best.fitness <= search.fixedPipeline.fitness, `search best fitness must be <= fixedPipeline on ${id}`)
  }

  // Verify measured reduction on DNA-Lang Adaptive QEC specifically
  const qecSearch = searchPassOrderings(ADAPTIVE_QEC_SOURCE, { seed: 20261130 })
  assert.equal(qecSearch.baseline.metrics.depth, 23)
  assert.equal(qecSearch.baseline.metrics.totalOps, 31)
  assert.equal(qecSearch.best.metrics.depth, 15)
  assert.equal(qecSearch.best.metrics.totalOps, 27)
  assert.equal(qecSearch.best.metrics.twoQubitGates, 8)
  assert.equal(qecSearch.equivalence.status, "EQUIVALENT")

  // Reproducibility: identical seed produces identical pass sequence and metrics
  const qecSearch2 = searchPassOrderings(ADAPTIVE_QEC_SOURCE, { seed: 20261130 })
  assert.deepEqual(qecSearch.best.passes, qecSearch2.best.passes)
  assert.deepEqual(qecSearch.best.metrics, qecSearch2.best.metrics)
})

test("P1-OPTIMIZER-RANDOM: cancel-inverses, fuse-rotations, commute-schedule, and fixed pipeline preserve unitary equivalence on 25 seeded random circuits", () => {
  const rng = createSeededRng(20261130)
  const randInt = (k) => Math.floor(rng() * k)
  const oneQOps = ["h", "x", "y", "z", "s", "sdg", "t", "tdg", "sx", "rx", "ry", "rz", "p"]
  const twoQOps = ["cx", "cz", "swap", "rzz"]
  const angles = [Math.PI / 4, -Math.PI / 4, Math.PI / 2, -Math.PI / 2, Math.PI / 3, 0.37, -0.37]

  for (let trial = 0; trial < 25; trial++) {
    const n = 2 + (trial % 4) // 2..5 qubits -> full 2^n unitary equivalence check
    const len = 14 + randInt(16)
    const ops = []
    for (let k = 0; k < len; k++) {
      // Frequently inject adjacent inverses or same-axis rotations so cancellation & fusion actually fire
      if (ops.length > 0 && rng() < 0.3) {
        const prev = ops[ops.length - 1]
        if (prev.op === "rx" || prev.op === "ry" || prev.op === "rz" || prev.op === "p" || prev.op === "rzz") {
          ops.push({
            op: prev.op,
            qubits: [...prev.qubits],
            params: [rng() < 0.5 ? -prev.params[0] : angles[randInt(angles.length)]],
          })
          continue
        }
        if (["h", "x", "y", "z", "cx", "cz", "swap"].includes(prev.op)) {
          ops.push({ op: prev.op, qubits: [...prev.qubits], params: [] })
          continue
        }
      }
      if (rng() < 0.65) {
        const op = oneQOps[randInt(oneQOps.length)]
        const q = randInt(n)
        const hasParam = ["rx", "ry", "rz", "p"].includes(op)
        ops.push({ op, qubits: [q], params: hasParam ? [angles[randInt(angles.length)]] : [] })
      } else {
        const op = twoQOps[randInt(twoQOps.length)]
        const q0 = randInt(n)
        const q1 = (q0 + 1 + randInt(n - 1)) % n
        ops.push({ op, qubits: [q0, q1], params: op === "rzz" ? [angles[randInt(angles.length)]] : [] })
      }
    }
    for (let q = 0; q < n; q++) ops.push({ op: "measure", qubits: [q], params: [] })

    for (const [name, transformed] of [
      ["cancel-inverses", cancelAdjacentInverses(ops)],
      ["fuse-rotations", fuseRotations(ops)],
      ["commute-schedule", commuteSchedule(ops)],
      ["fixed-pipeline", applyPasses(ops, FIXED_PIPELINE)],
    ]) {
      const eq = checkEquivalence(ops, transformed, n)
      assert.equal(eq.status, "EQUIVALENT", `Trial ${trial} (${n}q) failed on ${name}: ${eq.reason}`)
      assert.equal(eq.method, "unitary (all basis states)")

      // Emitted OpenQASM 3.0 must re-parse and stay equivalent
      const qasm = emitOpenQasm3(n, transformed)
      const recompiled = compileSource(qasm)
      assert.equal(recompiled.ok, true, `Trial ${trial} emitted QASM failed to compile`)
      const eqQasm = checkEquivalence(ops, opsFromGates(recompiled.gates), n)
      assert.equal(eqQasm.status, "EQUIVALENT", `Trial ${trial} round-trip QASM failed equivalence`)
    }
  }

  // Negative check: mutating an X gate onto q0 must be detected as NOT_EQUIVALENT
  const bell = compileSource(QUANTUM_TEMPLATES[0].source)
  const bellOps = opsFromGates(bell.gates)
  const broken = [{ op: "x", qubits: [0], params: [] }, ...bellOps]
  assert.equal(checkEquivalence(bellOps, broken, bell.numQubits).status, "NOT_EQUIVALENT")
})

test("P1-LINEMAP: buildLineMap maps DNA-Lang gene statements to every lowered OpenQASM 3.0 gate line", () => {
  const compiled = compileSource(ADAPTIVE_QEC_SOURCE)
  assert.equal(compiled.ok, true)
  const qasmLines = compiled.openqasm3.split("\n")
  const map = buildLineMap(compiled)

  assert.equal(map.mappings.length, compiled.gates.length)
  assert.equal(qasmLines.length, QASM_HEADER_LINES + compiled.gates.length)

  // Every mapping's qasmLine points to the exact lowered gate instruction in openqasm3
  for (const m of map.mappings) {
    const qasmText = qasmLines[m.qasmLine - 1]
    assert.ok(qasmText, `Missing qasm line ${m.qasmLine}`)
    if (m.op === "measure") {
      assert.match(qasmText, /=\s*measure\s+q\[\d+\];$/)
    } else {
      assert.ok(qasmText.startsWith(m.op), `Expected QASM line '${qasmText}' to start with '${m.op}'`)
    }
    assert.equal(map.qasmToSource.get(m.qasmLine), m.sourceLine)
    assert.ok(map.sourceToQasm.get(m.sourceLine)?.includes(m.qasmLine))
  }

  // zcheck() is invoked 4 times in genome, so each of its 3 body lines maps to 4 lowered QASM lines
  const fourCallLines = [...map.sourceToQasm.entries()].filter(([, qLines]) => qLines.length === 4)
  assert.equal(fourCallLines.length, 3, "Each of the 3 statements in zcheck() must map to 4 lowered OpenQASM lines")
})

test("P1-DECISION-MATRIX: computeDecisionMatrix is deterministic for a fixed seed, uses config assumptions, labels every cell, and exports valid CSV", () => {
  const m1 = computeDecisionMatrix({ source: ADAPTIVE_QEC_SOURCE, shots: 1024, seed: 42 })
  const m2 = computeDecisionMatrix({ source: ADAPTIVE_QEC_SOURCE, shots: 1024, seed: 42 })
  assert.equal(m1.ok, true)
  assert.equal(m2.ok, true)
  assert.deepEqual(m1, m2)

  assert.equal(m1.assumptionsAsOf, BACKEND_ASSUMPTIONS.asOf)
  assert.deepEqual(
    m1.columns.map((c) => c.id),
    [...BACKEND_IDS],
  )

  const byId = Object.fromEntries(m1.rows.map((r) => [r.id, r]))
  // Post-transpilation 2Q count: Statevector=8 (MEASURED), Heron=107 (ESTIMATED with 27 routing SWAPs), QCCD=26 (MODELED)
  assert.equal(byId.native_2q.cells.statevector.value, 8)
  assert.equal(byId.native_2q.cells.statevector.label, "MEASURED")
  assert.equal(byId.native_2q.cells.heron_r2_heavy_hex.value, 107)
  assert.equal(byId.native_2q.cells.heron_r2_heavy_hex.label, "ESTIMATED")
  assert.equal(byId.native_2q.cells.qccd_all_to_all.value, 26)
  assert.equal(byId.native_2q.cells.qccd_all_to_all.label, "MODELED")

  assert.equal(byId.routing_swaps.cells.heron_r2_heavy_hex.value, 27)
  assert.equal(byId.routing_swaps.cells.qccd_all_to_all.value, 0)

  // Surface-code logical error per cycle: Heron p2=0.006 >= pTh=0.0057 -> UNAVAILABLE; QCCD p2=0.0015 < pTh -> MODELED
  assert.equal(byId.logical_error_per_cycle.cells.heron_r2_heavy_hex.label, "UNAVAILABLE")
  assert.equal(byId.logical_error_per_cycle.cells.heron_r2_heavy_hex.display, "unavailable")
  assert.equal(byId.logical_error_per_cycle.cells.qccd_all_to_all.label, "MODELED")
  assert.ok(byId.logical_error_per_cycle.cells.qccd_all_to_all.value > 0)

  // Every row has non-empty assumptions
  for (const row of m1.rows) {
    assert.ok(row.assumptions.length > 0, `Row ${row.id} must document its assumptions`)
  }

  // CSV export includes metadata header, every row, and assumptions section
  const csv = decisionMatrixToCsv(m1)
  assert.match(csv, /# source_sha256=/)
  assert.match(csv, /metric_id,metric,unit,statevector,statevector_label/)
  assert.match(csv, /native_2q,Two-qubit gates after transpilation,native 2Q gates,8,MEASURED/)
  assert.match(csv, /metric_id,assumption/)
})

test("P1-COMPANY-AND-WORDING: content/company.ts is the single source with TODO(owner), and UI/docs make zero WebAssembly claims", () => {
  const companySrc = read("content/company.ts")
  assert.match(companySrc, /TODO\(owner\): confirm before launch/)
  assert.equal(COMPANY.legalName, "Agile Defense Systems LLC")
  assert.equal(COMPANY.cageCode, "9HUP5")
  assert.match(COMPANY.locality, /Lexington, KY/)

  // No Phase 1 UI component or doc claims WebAssembly
  for (const rel of [
    "components/workbench/osiris-ide-workbench.tsx",
    "components/workbench/how-it-works-drawer.tsx",
    "components/workbench/dna-qasm-diff-view.tsx",
    "components/workbench/pass-search-panel.tsx",
    "components/workbench/decision-matrix.tsx",
    "components/workbench/benchmark-matrix.tsx",
    "lib/quantum/sim-protocol.ts",
    "lib/quantum/sim-client.ts",
    "lib/quantum/sim.worker.ts",
  ]) {
    assert.doesNotMatch(read(rel), /WebAssembly/i, `${rel} must not claim WebAssembly before a .wasm kernel exists`)
  }
})

test("P1-12Q-BENCHMARK: 12-qubit ideal simulation, noisy trajectory simulation, routing, and Decision Matrix execute deterministically", () => {
  const ghz12 = [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    "qubit[12] q;",
    "bit[12] c;",
    "h q[0];",
    ...Array.from({ length: 11 }, (_, i) => `cx q[${i}], q[${i + 1}];`),
    "cx q[0], q[11];",
    "measure q -> c;",
  ].join("\n")

  const tIdeal0 = performance.now()
  const ideal = simulateSource(ghz12, { shots: 1024, seed: 42, noise: { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 } })
  const idealMs = performance.now() - tIdeal0
  assert.equal(ideal.ok, true)
  assert.equal(ideal.compile.numQubits, 12)

  const tNoisy0 = performance.now()
  const noisy = simulateSource(ghz12, {
    shots: 1024,
    seed: 42,
    noise: { depolarizing1Q: 0.001, depolarizing2Q: 0.006, readoutError: 0.012 },
  })
  const noisyMs = performance.now() - tNoisy0
  assert.equal(noisy.ok, true)

  const map = heavyHexPatch(3, 9)
  const routing = estimateRoutingSwaps(opsFromGates(ideal.compile.gates), 12, map)
  assert.equal(routing.ok, true)
  assert.ok(routing.swaps > 0, "Long-range cx q[0], q[11] on heavy-hex must require routing SWAPs")

  const tMatrix0 = performance.now()
  const matrix = computeDecisionMatrix({ source: ghz12, shots: 1024, seed: 42 })
  const matrixMs = performance.now() - tMatrix0
  assert.equal(matrix.ok, true)
  assert.ok(idealMs < 5000 && noisyMs < 15000 && matrixMs < 30000)
})
