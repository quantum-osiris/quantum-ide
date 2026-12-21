import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { prepareCircuit } from "../lib/bluequbit/circuit.ts"
import { jcsSha256Hex } from "../lib/osiris/jcs.ts"
import { QUANTUM_TEMPLATES } from "../lib/quantum/engine.ts"

const dna = `organism BlueQubitCheck {
  gene check() on a, b, c {
    flip a;
    helix b;
    bond b, c;
    cleave a -> ca;
    cleave b -> cb;
    cleave c -> cc;
  }
  genome {
    check() @ [0, 1, 2];
  }
}`
const expected = {
  qubits: 3,
  ops: [
    { op: "x", qubits: [0], params: [] },
    { op: "h", qubits: [1], params: [] },
    { op: "cx", qubits: [1, 2], params: [] },
  ],
  measurements: [0, 1, 2],
}
const digest = s => createHash("sha256").update(s).digest("hex")
const qasm = 'OPENQASM 3.0; include "stdgates.inc"; qubit[2] q; bit[2] c; x q[0]; c[0] = measure q[0]; c[1] = measure q[1];'

test("BlueQubit preview freezes the exact editable source, emitted QASM and typed circuit", () => {
  for (const source of [dna, "// Ω\r\n" + dna.replaceAll("\n","\r\n")]) {
    const f = prepareCircuit(source)
    assert.equal(f.source, source)
    assert.equal(f.sourceSha256, digest(source))
    assert.equal(f.qasmSha256, digest(f.qasm))
    assert.equal(f.irSha256, jcsSha256Hex(expected))
    assert.deepEqual(f.ir, expected)
    assert.deepEqual(prepareCircuit(f.qasm).ir, expected)
  }
  const edited = prepareCircuit(dna.replace("flip a", "rz(0.000000001) a"))
  assert.deepEqual(edited.ir.ops[0], {op:"rz", qubits:[0], params:[1e-9]})
  assert.notEqual(edited.irSha256, jcsSha256Hex(expected))
})

test("static identity readout supports Bell, GHZ, asymmetric X and arbitrary rotations", () => {
  for (const name of ["bell-2q", "ghz-4q"]) {
    const item = QUANTUM_TEMPLATES.find(x => x.id === name)
    assert.equal(prepareCircuit(item.source).ir.qubits, item.qubits)
  }
  assert.deepEqual(prepareCircuit(qasm).ir.ops, [{op:"x",qubits:[0],params:[]}])
  assert.deepEqual(prepareCircuit(qasm.replace("x q[0]", "rzz(pi/4) q[1], q[0]")).ir.ops, [
    {op:"rzz", qubits:[1,0], params:[Math.PI/4]},
  ])
  assert.deepEqual(prepareCircuit(dna.replace("ca;", "c[0];").replace("cb;", "c[1];").replace("cc;", "c[2];")).ir, expected)
})

test("reject measurement remapping, classical overwrite, unsupported control, timing and malformed input locally", () => {
  const bad = [
    "", "print(42)", dna+"\udabc", dna+"/*", dna + " // " + "Ω".repeat(33000),
    dna.replace("flip a;", "reset a;"),
    dna.replace("cleave c -> cc;", ""),
    dna.replace("cleave c -> cc;", "flip c; cleave c -> cc;"),
    dna.replace("cleave c -> cc;", "cleave a -> cc;"),
    dna.replace("ca;", "cb;"),
    dna.replace("ca;", "c[1];").replace("cb;", "c[0];"),
    dna.replace("ca;", "c[0.1];"),
    dna.replace("flip a;", "when (s == 0) { flip a; }"),
    dna.replace("flip a;", "wait(10ns) a;"),
    dna.replace("genome {", "genome { flip @ [0]; } genome {"),
    dna.replace("flip a;", "flip a;".repeat(2001)),
    "organism Big { genome { flip @ [12]; readout() @ [0,1,2,3,4,5,6,7,8,9,10,11,12]; } }",
    qasm.replace("q[0]; c[1] = measure q[1]", "q[1]; c[1] = measure q[0]"),
    qasm.replace("c[1]", "c[0]"),
    qasm.replace("c[1]", "c[3]"),
    qasm.replace("q[0]", "q[0.25]"),
    qasm.replace("x q[0];", "delay[20ns] q[0];"),
    qasm.replace("x q[0];", "barrier q[1];"),
    qasm.replace("x q[0];", "if (c[0] == 1) x q[0];"),
    qasm.replace("x q[0];", "x y[0];"),
    qasm.replace("x q[0];", "for int i in [0:5] { x q[0]; }"),
    qasm + " c[1] = c[0];",
    qasm.replace("bit[2]", "bit[3]"),
    qasm.replace("stdgates.inc", "other.inc")
  ]
  for (const source of bad) assert.throws(() => prepareCircuit(source), undefined, source.slice(0,128))
})

test("named and indexed DNA measurement assignments cannot hide a permutation or overwrite", () => {
  for (const bad of [
    dna.replace("ca;", "cb;").replace("b -> cb;", "b -> ca;"),
    dna.replace("ca;", "c;").replace("cb;", "c;"),
    dna.replace("ca;", "out;").replace("cb;", "out;"),
    dna.replace("ca;", "m[0];").replace("cb;", "m[1];").replace("cc;", "m[2];"),
    dna.replace("flip a;", "flip a\n".repeat(35)).replace("check() @ [0, 1, 2];", "check() @ [0, 1, 2];".repeat(1500)),
  ]) assert.throws(() => prepareCircuit(bad))
})
