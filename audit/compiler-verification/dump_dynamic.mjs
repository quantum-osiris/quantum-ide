// Dumps engine results for the dynamic-circuit verification (audit Phase 4, part 3).
// For each case it records: the source, the engine's compile status, the OpenQASM 3 the engine
// emits, and the engine's own sampled counts (noise off, fixed seed).
// Usage: node dump_dynamic.mjs <repoRoot> <out.json>
import { writeFileSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"

const [root, outPath] = process.argv.slice(2)
const eng = await import(pathToFileURL(path.join(root, "lib/quantum/engine.ts")).href)
const laf = await import(pathToFileURL(path.join(root, "lib/quantum/laflamme-513.ts")).href)

const SHOTS = 4096 // MAX_SHOTS_TRAJECTORY: the engine's cap for circuits with mid-circuit measurement
const SEED = 20261220

// Deterministic angle pairs for the [[5,1,3]] input state: the source's own pair plus two fixed others.
// Each entry: [ry angle, rz angle, -ry angle, -rz angle], written as plain literals the engine reads.
const ANGLES = [
  ["pi / 3", "pi / 5", "-pi / 3", "-pi / 5"],
  ["1.234", "-0.777", "-1.234", "0.777"],
  ["2.9", "0.41", "-2.9", "-0.41"],
]

function replaceLineOnce(src, exact, replacement) {
  const lines = src.split("\n")
  const idx = lines.findIndex((l) => l.trim() === exact)
  if (idx < 0) throw new Error(`line not found: ${exact}`)
  if (lines.findIndex((l, i) => i > idx && l.trim() === exact) >= 0) throw new Error(`line not unique: ${exact}`)
  lines[idx] = replacement
  return lines.join("\n")
}

const cases = []
const PAULIS = ["X", "Y", "Z"]

// 1. [[5,1,3]] Laflamme, OpenQASM 3 source: no fault + every single-qubit Pauli on every data qubit.
for (const [a, b, na, nb] of ANGLES) {
  let base = replaceLineOnce(laf.LAFLAMME_513_QASM_SOURCE, "ry(pi / 3) q[0];", `ry(${a}) q[0];`)
  base = replaceLineOnce(base, "rz(pi / 5) q[0];", `rz(${b}) q[0];`)
  base = replaceLineOnce(base, "rz(-pi / 5) q[0];", `rz(${nb}) q[0];`)
  base = replaceLineOnce(base, "ry(-pi / 3) q[0];", `ry(${na}) q[0];`)
  const faults = [["I", null], ...PAULIS.flatMap((p) => [0, 1, 2, 3, 4].map((q) => [p, q]))]
  for (const [p, q] of faults) {
    const src = replaceLineOnce(base, "y q[2];", p === "I" ? "// no fault" : `${p.toLowerCase()} q[${q}];`)
    cases.push({ family: "laflamme513_qasm", id: `laf-qasm[${a}|${b}]-${p}${q ?? ""}`, fault: p, faultQubit: q, correctable: true, dataQubits: [0, 1, 2, 3, 4], source: src })
  }
}

// 2. [[5,1,3]] Laflamme, DNA-Lang source through the engine's own variant builder.
for (const [p, q] of [["I", null], ...PAULIS.flatMap((p) => [0, 1, 2, 3, 4].map((q) => [p, q]))]) {
  const src = laf.buildLaflamme513DnaVariant(p, q ?? 0)
  cases.push({ family: "laflamme513_dna", id: `laf-dna-${p}${q ?? ""}`, fault: p, faultQubit: q, correctable: true, dataQubits: [0, 1, 2, 3, 4], source: src })
}

// 3./4. 3-qubit bit-flip code with feed-forward (single round, and three rounds with ancilla reset).
// X faults are correctable; Z faults are outside a bit-flip code's scope and are included as negative controls.
for (const [family, base] of [["bitflip_dynamic", laf.ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE], ["bitflip_multiround", laf.ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE]]) {
  const faults = [["I", null], ...[0, 1, 2].map((q) => ["X", q]), ...[0, 1, 2].map((q) => ["Z", q])]
  for (const [p, q] of faults) {
    const src = replaceLineOnce(base, "x q[1];", p === "I" ? "// no fault" : `${p.toLowerCase()} q[${q}];`)
    cases.push({ family, id: `${family}-${p}${q ?? ""}`, fault: p, faultQubit: q, correctable: p !== "Z", dataQubits: [0, 1, 2], source: src })
  }
}

const out = { shots: SHOTS, seed: SEED, cases: [] }
for (const c of cases) {
  const compile = eng.compileSource(c.source)
  const entry = { ...c, compileOk: compile.ok, diagnostics: compile.diagnostics.filter((d) => d.severity === "error") }
  if (compile.ok) {
    entry.numQubits = compile.numQubits
    entry.emittedQasm = compile.openqasm3
    const sim = eng.simulateSource(c.source, { shots: SHOTS, seed: SEED, noise: { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 } })
    entry.simOk = sim.ok
    entry.simShots = sim.shots
    entry.counts = sim.counts
  }
  out.cases.push(entry)
}

const suite = laf.runLaflamme513ValidationSuite(128, 42)
out.engineSelfCheck = { ok: suite.ok, cases: suite.cases.length, passed: suite.cases.filter((x) => x.passed).length }
writeFileSync(outPath, JSON.stringify(out, null, 1))
console.log(`dumped ${out.cases.length} cases; engine self-check ${out.engineSelfCheck.passed}/${out.engineSelfCheck.cases}`)
