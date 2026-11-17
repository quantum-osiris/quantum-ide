// Tests for the serverless DNA-Lang/OpenQASM 3.0 quantum engine, QEC syndrome decoder, and rebranded workspace shell.
import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import path from "node:path"
import { DEFAULT_BRAND_CONFIG, sanitizeBrandConfig } from "../lib/brand/config.ts"
import {
  compileSource,
  QUANTUM_TEMPLATES,
  runQecSyndromeCheck,
  sha256Hex,
  simulateSource,
} from "../lib/quantum/engine.ts"
import { analyzeCircuitWithTeam } from "../lib/quantum/workspace-data.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

test("FIPS 180-4 sha256Hex matches node:crypto across empty, short, Unicode, and multi-block strings", () => {
  for (const sample of ["", "abc", "organism Bell {}", "🧬π/4".repeat(40), "x".repeat(500)]) {
    const expected = createHash("sha256").update(sample, "utf8").digest("hex")
    assert.equal(sha256Hex(sample), expected)
  }
})

test("all six built-in quantum templates compile and simulate cleanly with SIMULATED receipts", () => {
  for (const tpl of QUANTUM_TEMPLATES) {
    const sim = simulateSource(tpl.source, { shots: 512, seed: 42 })
    assert.equal(sim.ok, true, `${tpl.id} failed: ${JSON.stringify(sim.compile.diagnostics)}`)
    assert.equal(sim.status, "COMPLETED")
    assert.equal(sim.compile.numQubits, tpl.qubits)
    assert.ok(sim.receipt)
    assert.equal(sim.receipt.evidence_class, "SIMULATED")
    assert.equal(sim.receipt.hardware, false)
    const total = Object.values(sim.counts).reduce((a, b) => a + b, 0)
    assert.equal(total, 512)
  }
})

test("Bell pair |Φ+⟩ produces exact stabilizer expectations and zero |01⟩/|10⟩ leakage", () => {
  const bell = QUANTUM_TEMPLATES.find((t) => t.id === "bell-2q")
  const sim = simulateSource(bell.source, { shots: 2000, seed: 20261117 })
  assert.equal(sim.ok, true)
  assert.equal(sim.counts["01"], undefined)
  assert.equal(sim.counts["10"], undefined)
  assert.equal((sim.counts["00"] ?? 0) + (sim.counts["11"] ?? 0), 2000)
  assert.ok(sim.bellWitness)
  assert.equal(sim.bellWitness.xx, 1)
  assert.equal(sim.bellWitness.yy, -1)
  assert.equal(sim.bellWitness.zz, 1)
  assert.equal(sim.bellWitness.exactBellFidelity, 1)
})

test("Log-depth GHZ-4 schedules in depth 4 (3 unitary layers + readout) and d=3 syndrome flags ancillas 11", () => {
  const ghz = QUANTUM_TEMPLATES.find((t) => t.id === "ghz-4q")
  const simGhz = simulateSource(ghz.source, { shots: 1024, seed: 7 })
  assert.equal(simGhz.compile.metrics.depth, 4)
  assert.deepEqual(Object.keys(simGhz.counts).sort(), ["0000", "1111"])

  const rep = QUANTUM_TEMPLATES.find((t) => t.id === "rep-d3-syndrome")
  const simRep = simulateSource(rep.source, { shots: 256, seed: 9 })
  // q4=1 (s1), q3=1 (s0), q2=0, q1=1 (flipped), q0=0 => MSB bitstring "11010"
  assert.deepEqual(simRep.counts, { "11010": 256 })
})

test("malformed DNA-Lang and OpenQASM fail closed without fabricating counts or receipts", () => {
  const badDna = simulateSource("organism Broken { gene g() on a { unknown_gate a; } genome { g() @ [0]; } }")
  assert.equal(badDna.ok, false)
  assert.equal(badDna.status, "REJECTED")
  assert.equal(badDna.receipt, null)
  assert.deepEqual(badDna.counts, {})

  const badQasm = simulateSource("OPENQASM 3.0;\nqubit[2] q;\ncx q[0], q[5];")
  assert.equal(badQasm.ok, false)
  assert.equal(badQasm.status, "REJECTED")
})

test("Steane [[7,1,3]], Repetition [5,1,5], and Tesseract [[16,6,4]] decoders satisfy exact code distances", () => {
  // Exhaustive weight-1 X, Z, Y errors on Steane [[7, 1, 3]]
  for (let q = 0; q < 7; q++) {
    for (const [bx, bz] of [[1, 0], [0, 1], [1, 1]]) {
      const xm = Array.from({ length: 7 }, (_, i) => (i === q ? bx : 0))
      const zm = Array.from({ length: 7 }, (_, i) => (i === q ? bz : 0))
      const res = runQecSyndromeCheck("steane_7_1_3", xm, zm)
      assert.equal(res.status, "CORRECTED_LOGICAL_OK", `Steane failed on q=${q}, x=${bx}, z=${bz}`)
    }
  }

  // Exhaustive weight-2 X errors on Repetition [5, 1, 5]
  for (let i = 0; i < 5; i++) {
    for (let j = i + 1; j < 5; j++) {
      const xm = Array.from({ length: 5 }, (_, k) => (k === i || k === j ? 1 : 0))
      const res = runQecSyndromeCheck("rep_d5", xm, [0, 0, 0, 0, 0])
      assert.equal(res.status, "CORRECTED_LOGICAL_OK")
    }
  }

  // Weight-1, 2, 3 X errors detected on Tesseract [[16, 6, 4]]
  for (const indices of [[3], [2, 11], [0, 5, 14]]) {
    const xm = Array.from({ length: 16 }, (_, k) => (indices.includes(k) ? 1 : 0))
    const res = runQecSyndromeCheck("tesseract_16_6_4", xm, new Array(16).fill(0))
    assert.equal(res.status, "DETECTED_UNCORRECTABLE")
  }
})

test("rebranded shell and workspace purge legacy .sh1ft, OSIRIS, Z3BRA, 11D-CRSM, WardenClyffe, and fake metrics bar", () => {
  const files = [
    "app/layout.tsx",
    "app/page.tsx",
    "app/workspace/page.tsx",
    "components/navigation.tsx",
    "components/mobile-nav.tsx",
    "components/workbench/quantum-workspace.tsx",
  ]
  const banned = [/\.sh1ft/i, /\bOSIRIS\b/, /\bZ3BRA\b/i, /\bENKI-420\b/i, /\b11D-CRSM\b/i, /\bWardenClyffe\b/i, /\bAURA\b/, /\bAIDEN\b/, /\bIRIS\b/]
  for (const rel of files) {
    const src = read(rel)
    for (const pat of banned) {
      assert.doesNotMatch(src, pat, `${rel} still contains legacy token ${pat}`)
    }
  }
  assert.doesNotMatch(read("app/layout.tsx"), /QuantumMetricsBar/)

  const brand = sanitizeBrandConfig({ wordmark: "  APEX  ", productName: "Apex Quantum Studio" })
  assert.equal(brand.wordmark, "APEX")
  assert.equal(brand.productName, "Apex Quantum Studio")
  assert.equal(brand.roles.architect.name, DEFAULT_BRAND_CONFIG.roles.architect.name)

  const bell = QUANTUM_TEMPLATES[0]
  const findings = analyzeCircuitWithTeam(bell.source, compileSource(bell.source), simulateSource(bell.source), brand)
  assert.equal(findings.length, 4)
  assert.ok(findings[0].proposedSourcePatch)
})
