/**
 * A small, mutable-free representation of a compiled circuit used by the optimisation passes
 * (lib/quantum/optimizer.ts), the equivalence checker (lib/quantum/equivalence.ts) and the routing
 * estimate (lib/quantum/routing.ts), plus an OpenQASM 3.0 emitter whose output the real compiler
 * (`compileSource`) accepts, so every metric of an optimised circuit is measured by the engine itself.
 *
 * Erasable TypeScript, relative `.ts` imports only, so `node --test` can load it.
 */
import type { CompiledGate, GateOp } from "./engine.ts"

export interface CircuitOp {
  op: GateOp
  qubits: number[]
  params: number[]
  clbit?: string
}

export function cloneOp(g: CircuitOp): CircuitOp {
  return { op: g.op, qubits: [...g.qubits], params: [...g.params], ...(g.clbit !== undefined ? { clbit: g.clbit } : {}) }
}

export function opsFromGates(gates: readonly CompiledGate[]): CircuitOp[] {
  return gates.map((g) => cloneOp({ op: g.op, qubits: g.qubits, params: g.params, clbit: g.clbit }))
}

/** Shortest round-trip decimal form, so an emitted angle re-parses to the same IEEE-754 double. */
function formatAngle(rad: number): string {
  return Object.is(rad, -0) ? "0" : String(rad)
}

/**
 * Emits OpenQASM 3.0 in the same layout as the engine's own lowering (lib/quantum/engine.ts,
 * finalizeCompiledCircuit): four header lines, then one line per operation, `c[q] = measure q[q];`.
 */
export function emitOpenQasm3(numQubits: number, ops: readonly CircuitOp[]): string {
  const measCount = ops.filter((g) => g.op === "measure").length
  const lines: string[] = [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    `qubit[${numQubits}] q;`,
    `bit[${Math.max(numQubits, measCount || numQubits)}] c;`,
  ]
  for (const g of ops) {
    const qs = g.qubits.map((q) => `q[${q}]`).join(", ")
    if (g.op === "measure") lines.push(`c[${g.qubits[0]}] = measure q[${g.qubits[0]}];`)
    else if (g.op === "reset") lines.push(`reset q[${g.qubits[0]}];`)
    else if (g.params.length > 0) lines.push(`${g.op}(${g.params.map(formatAngle).join(", ")}) ${qs};`)
    else lines.push(`${g.op} ${qs};`)
  }
  return lines.join("\n")
}
