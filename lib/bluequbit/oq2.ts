import type { IR } from "./circuit.ts"

// CPU-only Cirq_OQ2 wire representation, based on the BlueQubit 0.20.0b1
// transport. Rebuild from typed operations at each boundary. The comment
// distinguishes its digest from historical Qiskit OpenQASM 2 receipts.
const widths = new Map([
  ...["x", "y", "z", "h", "s", "sdg", "t", "tdg", "sx", "rx", "ry", "rz", "p"].map(name => [name, 1] as const),
  ...["cx", "cz", "swap", "rzz"].map(name => [name, 2] as const),
  ["ccx", 3] as const,
])
const angles = new Set(["rx", "ry", "rz", "p", "rzz"])

export function cpuOq2(ir: IR): string {
  const n = ir?.qubits
  if (!Number.isInteger(n) || n < 1 || n > 12 || Object.keys(ir).sort().join() !== "measurements,ops,qubits" ||
      !Array.isArray(ir.measurements) || ir.measurements.length !== n || ir.measurements.some((q, i) => q !== i) ||
      !Array.isArray(ir.ops) || !ir.ops.length || ir.ops.length > 2000) throw new Error("INVALID_CIRCUIT")
  const out = ["// Quantum Agent Lab CPU v1", "OPENQASM 2.0;", 'include "qelib1.inc";', `qreg q[${n}];`, `creg c[${n}];`]
  for (const gate of ir.ops) {
    const { op, qubits, params } = gate
    if (Object.keys(gate).sort().join() !== "op,params,qubits" || !Array.isArray(qubits) ||
        widths.get(op) !== qubits.length || new Set(qubits).size !== qubits.length ||
        qubits.some(q => !Number.isInteger(q) || q < 0 || q >= n) ||
        !Array.isArray(params) || params.length !== Number(angles.has(op)) ||
        params.some(x => !Number.isFinite(x))) throw new Error("INVALID_GATE")
    const wires = qubits.map(q => `q[${q}]`)
    const targets = wires.join(",")
    // Stay within qelib1. An isolated global phase never affects readout.
    if (op === "rzz") out.push(`cx ${targets};`, `rz(${params[0]}) ${wires[1]};`, `cx ${targets};`)
    else if (op === "sx") out.push(`rx(pi/2) ${targets};`)
    else if (op === "p") out.push(`rz(${params[0]}) ${targets};`)
    else out.push(`${op}${params.length ? `(${params[0]})` : ""} ${targets};`)
  }
  for (const q of ir.measurements) out.push(`measure q[${q}] -> c[${q}];`)
  return out.join("\n")
}
