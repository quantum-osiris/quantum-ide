import assert from "node:assert/strict"
import { test } from "node:test"
import { ADAPTIVE_QEC_SOURCE as adaptive } from "../lib/quantum/adaptive-qec.ts"
import { compileSource, simulateSource } from "../lib/quantum/engine.ts"
import { compileInspection, qubitSummary, resolveInspection, selectionAt } from "../lib/workbench/inspection.ts"

const bell = `OPENQASM 3.0;
include "stdgates.inc";
qubit[2] q;
bit[2] c;
h q[0];
cx q[0], q[1];
c[0] = measure q[0];
c[1] = measure q[1];`
const invalid = adaptive.replace("readout() @", "unknown_gene() @")
const empty = { gateIndices: [], qubits: [], lines: new Set() }
const callText = "zcheck() @ [0, 3];"
const lineOf = (source, body) => {
  const line = source.split("\n").findIndex(text => text.includes(body))
  assert.notEqual(line, -1, "Missing source fragment " + body)
  return line + 1
}

test("inspection is deterministic and leaves the compiler IR, QASM, diagnostics and evidence hashes intact", () => {
  for (const source of [adaptive, adaptive.replaceAll("\n", "\r\n"), bell, invalid]) {
    const expected = compileSource(source)
    const model = compileInspection(source)
    assert.deepEqual(model.compiled, expected)
    assert.deepEqual(compileInspection(source), model)
  }
})

test("adaptive zcheck gene selects all four invocations, while a genome call selects only its own H-CZ-H", () => {
  const model = compileInspection(adaptive)
  const start = lineOf(adaptive, "gene zcheck")
  const first = lineOf(adaptive, callText)
  const pick = selectionAt(model, start + 1)
  assert.deepEqual(pick, { kind: "gene", name: "zcheck" })
  const all = resolveInspection(model, pick)
  assert.deepEqual(all.gateIndices, [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])
  assert.deepEqual(all.qubits, [0, 1, 2, 3, 4])
  assert.deepEqual(all.lines, new Set([start, start + 1, start + 2, start + 3, start + 4, first, first + 1, first + 2, first + 3]))
  for (const [offset, wires] of [[0, 3], [1, 3], [1, 4], [2, 4]].entries()) {
    const call = selectionAt(model, first + offset, 5)
    assert.equal(call.kind, "call")
    const match = resolveInspection(model, call)
    assert.deepEqual(match.qubits, wires)
    assert.deepEqual(match.lines, new Set([start + 1, start + 2, start + 3, first + offset]))
    assert.deepEqual(match.gateIndices, all.gateIndices.slice(offset * 3, offset * 3 + 3))
    assert.deepEqual(match.gateIndices.map(i => model.compiled.gates[i].op), ["h", "cz", "h"])
  }
})

test("column boundaries distinguish adjacent calls and a call spanning several lines", () => {
  const source = adaptive.replace(callText, "zcheck() @ [0,\n        3]; zcheck() @ [2, 4];")
  const model = compileInspection(source)
  const line = lineOf(source, "zcheck() @ [0,")
  const second = source.split("\n")[line].indexOf("zcheck") + 1
  assert.equal(selectionAt(model, line, 1), null)
  assert.deepEqual(selectionAt(model, line, 5), selectionAt(model, line + 1, 9))
  const a = resolveInspection(model, selectionAt(model, line + 1, 9))
  const b = resolveInspection(model, selectionAt(model, line + 1, second))
  assert.deepEqual(a.gateIndices, [4, 5, 6])
  assert.ok(a.lines.has(line) && a.lines.has(line + 1))
  assert.deepEqual(b.gateIndices, [7, 8, 9])
  assert.ok(!b.lines.has(line) && b.lines.has(line + 1))
})

test("same-line genome primitives preserve separate gate ranges, including a broadcast", () => {
  const source = adaptive.replace(callText, "flip @ [0, 1]; flip @ [2];")
  const model = compileInspection(source)
  const line = lineOf(source, "flip @ [0, 1]")
  const first = resolveInspection(model, selectionAt(model, line, 5))
  const second = resolveInspection(model, selectionAt(model, line, 20))
  assert.deepEqual(first, { gateIndices: [4, 5], qubits: [0, 1], lines: new Set([line]) })
  assert.deepEqual(second, { gateIndices: [6], qubits: [2], lines: new Set([line]) })
  assert.deepEqual(model.compiled, compileSource(source))
})

test("a gate maps to the exact declaration and invocation, and a wire selects just the gates touching it", () => {
  const model = compileInspection(adaptive)
  const sourceLine = lineOf(adaptive, "cz d, a;")
  const callLine = lineOf(adaptive, "zcheck() @ [1, 4];")
  assert.deepEqual(resolveInspection(model, { kind: "gate", index: 11 }), {
    gateIndices: [11], qubits: [1, 4], lines: new Set([sourceLine, callLine]),
  })
  const q3 = resolveInspection(model, { kind: "qubit", index: 3 })
  assert.deepEqual(q3.qubits, [3])
  assert.deepEqual(q3.gateIndices, [4, 5, 6, 7, 8, 9, 16, 18, 20, 21, 22, 29])
  assert.ok(q3.lines.has(sourceLine) && !q3.lines.has(callLine))
  assert.ok(q3.lines.has(lineOf(adaptive, "correct_middle() @ [3, 4, 1]")))
})

test("qubit readouts count distinct two-qubit neighbors and hide stale or absent expectations", () => {
  const { compiled } = compileInspection(adaptive)
  const { qubitExpectations } = simulateSource(adaptive, { shots: 8, seed: 42 })
  assert.equal(qubitSummary(compiled, 3, qubitExpectations), "q[3] · 12 ops · 2Q degree 2 · ⟨X, Y, Z⟩ 0.000, 0.000, -1.000")
  // Encoding and decoding both touch (0,1) and (0,2). Repeated edges count only once.
  const missing = "q[0] · 9 ops · 2Q degree 3 · ⟨X, Y, Z⟩ unavailable"
  assert.equal(qubitSummary(compiled, 0, []), missing)
  assert.equal(qubitSummary(compiled, 0, qubitExpectations.slice(1)), missing)
})

test("QASM lines select gates directly, and invalid DNA exposes no partial genome calls or selections", () => {
  const model = compileInspection(bell)
  assert.equal(model.compiled.ok, true)
  assert.deepEqual(model.calls, [])
  assert.deepEqual(model.genes, [])
  assert.equal(selectionAt(model, 3), null)
  assert.deepEqual(selectionAt(model, 6), { kind: "line", index: 6 })
  assert.deepEqual(resolveInspection(model, selectionAt(model, 6)), {
    gateIndices: [1], qubits: [0, 1], lines: new Set([6]),
  })
  assert.deepEqual(resolveInspection(model, null), empty)
  const rejected = compileInspection(invalid)
  assert.equal(rejected.compiled.ok, false)
  assert.deepEqual(rejected.calls, [])
  assert.deepEqual(rejected.genes, [])
  assert.equal(selectionAt(rejected, lineOf(invalid, callText)), null)
  assert.deepEqual(resolveInspection(rejected, { kind: "qubit", index: 3 }), empty)
})

test("comment braces, declarations and fake invocations cannot change gene spans or costs", () => {
  const source = adaptive.replace("    helix a;", "    helix a; // } ignored")
    .replace("    cz d, a;", "    cz d, a; /* { ignored */")
    .replace("  genome {", "  /*\n  gene hidden() on a { flip a; }\n  zcheck() @ [2, 3];\n  */\n  genome {")
  const model = compileInspection(source)
  const original = compileInspection(adaptive)
  assert.deepEqual(model.genes, original.genes)
  const selection = { kind: "gene", name: "zcheck" }
  assert.deepEqual(resolveInspection(model, selection).gateIndices, resolveInspection(original, selection).gateIndices)
  assert.equal(selectionAt(model, lineOf(source, "gene hidden")), null)
})

test("inline comments before and inside calls retain original textarea columns", () => {
  const text = "/* preparation */ zcheck() @ [0, /* ancilla */ 3];"
  const source = adaptive.replace(callText, text)
  const model = compileInspection(source)
  const line = lineOf(source, text)
  assert.equal(selectionAt(model, line, 6), null)
  assert.deepEqual(resolveInspection(model, selectionAt(model, line, text.length + 2)).gateIndices, [4, 5, 6])
  assert.deepEqual(model.compiled, compileSource(source))
})
