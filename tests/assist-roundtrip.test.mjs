import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { compileLocalSource } from "../lib/quantum/engine.ts"
import {
  ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE, ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE,
  LAFLAMME_513_DNA_SOURCE, LAFLAMME_513_QASM_SOURCE,
} from "../lib/quantum/laflamme-513.ts"

const compile = source => compileLocalSource(source, {preserveClassicalSlots: true})
function roundtrip(source) {
  const ir = compile(source)
  assert.ok(ir.ok, JSON.stringify(ir.diagnostics))
  const again = compile(ir.openqasm3)
  assert.ok(again.ok, JSON.stringify(again.diagnostics))
  assert.equal(again.openqasm3, ir.openqasm3)
  return ir.gates
}

test("assist preserves all canonical QEC, Bell and GHZ18 output digests", () => {
  for (const source of [
    ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE, ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE,
    LAFLAMME_513_DNA_SOURCE, LAFLAMME_513_QASM_SOURCE,
    ...["bell", "ghz18"].map(name => readFileSync("tools/horus-compiler/"+name+".dna","utf8")),
  ]) {
    roundtrip(source)
    assert.equal(compile(source).qasmSha256, compileLocalSource(source).qasmSha256)
  }
})

test("a single recycled wire can write two independent bits without an if", () => {
  for (const reg of ["c","out"]) {
    const gates = roundtrip(`OPENQASM 3.0; qubit[1] q; bit[2] ${reg};
      x q[0]; ${reg}[1]=measure q[0]; reset q[0]; ${reg}[0]=measure q[0];`)
    assert.deepEqual(gates.map(g=>g.flatClbit), [undefined,1,undefined,0])
  }
})

test("preserve copied syndrome history and reject ambiguous delayed copies", () => {
  const head = "OPENQASM 3.0; qubit[1] q; bit[1] a; bit[1] b; bit[1] d; a[0]=measure q[0];"
  const gates = roundtrip(head+"b[0]=a[0]; d[0]=b[0];")
  assert.deepEqual(gates[0].extraFlatClbits,[1,2])
  for (const tail of ["b[0]=d[0];", "b[0]=measure q[0]; b[0]=a[0];", "b[1]=a[0];"]) {
    assert.equal(compile(head+tail).ok,false)
  }
})

test("scalar QASM syndromes, register resets and bare DNA names keep their control dependency", () => {
  const [measurement, r0, r1, flip] = roundtrip(`OPENQASM 3.0; qubit[2] q; bit s;
    s=measure q[0]; if (s) reset q; if (!s[0]) x q[1];`)
  assert.deepEqual([r0, r1].map(g=>[g.op,g.qubits[0]]), [["reset",0],["reset",1]])
  assert.deepEqual([r0,r1,flip].map(g=>g.condition.checks[0].expected),[1,1,0])
  for (const g of [r0,r1,flip]) assert.equal(g.condition.checks[0].bit, measurement.flatClbit)
  const [first, recovery] = roundtrip(`organism Test {
    gene read() on a,b { cleave a -> flag; when (flag == 1) { flip b; } cleave b -> out; }
    genome {read() @ [0,1];} }`)
  assert.equal(recovery.condition.checks[0].bit, first.flatClbit)
})

test("conditional gates reject misspelled registers and non-integer wires", () => {
  const prefix="OPENQASM 3.0; qubit[2] q; bit[2] c; c[0] = measure q[0]; if (c[0]) reset "
  for (const operand of ["other[1]", "q[0.6]", "q[0.1:1]"]) {
    assert.equal(compile(prefix + operand + ";").ok,false)
  }
  assert.equal(compile("OPENQASM 3.0; qubit q; bit s; typo[0] = measure q;").ok,false)
})
