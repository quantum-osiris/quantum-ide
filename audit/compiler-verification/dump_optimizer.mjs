// Runs the Copilot optimizer (lib/quantum/optimizer.ts) on each spec and dumps the optimized gate list,
// so reference_check_optimizer.py can compare it with the original circuit in an independent reference.
// Usage: node dump_optimizer.mjs <repoRoot> <specs.json> <out.json>
import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
const [root, specsPath, outPath] = process.argv.slice(2)
const imp = (p) => import(pathToFileURL(path.join(root, p)).href)
const { searchPassOrderings, cancelAdjacentInverses, fuseRotations, commuteSchedule } = await imp("lib/quantum/optimizer.ts")
const { compileSource } = await imp("lib/quantum/engine.ts")
const { opsFromGates, emitOpenQasm3 } = await imp("lib/quantum/circuit-ops.ts")
const strip = (ops) => ops.filter((g) => g.op !== "measure").map((g) => ({ op: g.op, qubits: g.qubits, params: g.params }))
const out = []
for (const s of JSON.parse(readFileSync(specsPath, "utf8"))) {
  const c = compileSource(s.qasm)
  const ops = opsFromGates(c.gates)
  const entry = { id: s.id, n: s.n, single: {} }
  for (const [name, fn] of [["cancel-inverses", cancelAdjacentInverses], ["fuse-rotations", fuseRotations], ["commute-schedule", commuteSchedule]]) {
    entry.single[name] = strip(fn(ops))
  }
  const search = searchPassOrderings(s.qasm, { seed: 20261220 })
  entry.search = search.best ? { passes: search.best.passes, ops: strip(search.best.ops) } : { error: search.error ?? "no result" }
  // Emitted QASM of the optimized circuit, recompiled by the engine (what a user would accept as the patch).
  if (search.best) entry.searchRecompiled = strip(opsFromGates(compileSource(emitOpenQasm3(search.numQubits, search.best.ops)).gates))
  out.push(entry)
}
writeFileSync(outPath, JSON.stringify(out))
console.log(`optimizer entries ${out.length}`)
