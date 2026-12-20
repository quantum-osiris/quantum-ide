// Dumps engine results for the compiler/simulator verification (audit Phase 4, part 1).
// Usage: node dump_engine.mjs <repoRoot> <specs.json> <out.json>
import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
const [root, specsPath, outPath] = process.argv.slice(2)
const eng = await import(pathToFileURL(path.join(root, "lib/quantum/engine.ts")).href)
const { compileSource, applyUnitaryGate, QUANTUM_TEMPLATES } = eng

function stateOf(compile) {
  const n = compile.numQubits
  const re = new Float64Array(1 << n), im = new Float64Array(1 << n)
  re[0] = 1
  const unitary = []
  for (const g of compile.gates) {
    if (g.op === "measure") continue
    if (g.op === "reset" || g.condition) return { n, skipped: `non-unitary op ${g.op}${g.condition ? " (conditional)" : ""}` }
    applyUnitaryGate(re, im, n, g)
    unitary.push({ op: g.op, qubits: g.qubits, params: g.params })
  }
  return { n, re: Array.from(re), im: Array.from(im), gates: unitary }
}

const specs = JSON.parse(readFileSync(specsPath, "utf8"))
const out = { specs: [], templates: [] }
for (const s of specs) {
  const c = compileSource(s.qasm)
  out.specs.push({ id: s.id, ok: c.ok, diagnostics: c.diagnostics, ...(c.ok ? stateOf(c) : {}) })
}
for (const t of QUANTUM_TEMPLATES) {
  const c = compileSource(t.source)
  const entry = { id: t.id, language: t.language, ok: c.ok }
  if (c.ok && c.numQubits <= 12) {
    entry.direct = stateOf(c)
    const c2 = compileSource(c.openqasm3)
    entry.roundtripOk = c2.ok
    entry.roundtrip = c2.ok ? stateOf(c2) : { diagnostics: c2.diagnostics }
  } else entry.note = c.ok ? `numQubits ${c.numQubits} > 12` : JSON.stringify(c.diagnostics).slice(0, 300)
  out.templates.push(entry)
}
writeFileSync(outPath, JSON.stringify(out))
console.log(`specs ${out.specs.length}, templates ${out.templates.length}`)
