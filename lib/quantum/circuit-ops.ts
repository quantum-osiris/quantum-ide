/**
 * A small, mutable-free representation of a compiled circuit used by the optimisation passes
 * (lib/quantum/optimizer.ts), the equivalence checker (lib/quantum/equivalence.ts) and the routing
 * estimate (lib/quantum/routing.ts), plus an OpenQASM 3.0 emitter whose output the real compiler
 * (`compileSource`) accepts, so every metric of an optimised circuit is measured by the engine itself.
 *
 * Erasable TypeScript, relative `.ts` imports only, so `node --test` can load it.
 */
import type { ClassicalCondition, CompiledGate, GateOp } from "./engine.ts"

export interface CircuitOp {
  op: GateOp
  qubits: number[]
  params: number[]
  clbit?: string
  flatClbit?: number
  condition?: ClassicalCondition
}

export function cloneCondition(cond: ClassicalCondition): ClassicalCondition {
  return {
    expr: cond.expr,
    checks: cond.checks.map((c) => ({ reg: c.reg, bit: c.bit, expected: c.expected })),
  }
}

export function cloneOp(g: CircuitOp): CircuitOp {
  return {
    op: g.op,
    qubits: [...g.qubits],
    params: [...g.params],
    ...(g.clbit !== undefined ? { clbit: g.clbit } : {}),
    ...(g.flatClbit !== undefined ? { flatClbit: g.flatClbit } : {}),
    ...(g.condition !== undefined ? { condition: cloneCondition(g.condition) } : {}),
  }
}

export function opsFromGates(gates: readonly CompiledGate[]): CircuitOp[] {
  return gates.map((g) =>
    cloneOp({
      op: g.op,
      qubits: g.qubits,
      params: g.params,
      clbit: g.clbit,
      flatClbit: g.flatClbit,
      condition: g.condition,
    }),
  )
}

/** Shortest round-trip decimal form, so an emitted angle re-parses to the same IEEE-754 double. */
function formatAngle(rad: number): string {
  return Object.is(rad, -0) ? "0" : String(rad)
}

/**
 * Emits OpenQASM 3.0 in the same layout as the engine's own lowering (lib/quantum/engine.ts,
 * finalizeCompiledCircuit): four header lines, then one line per operation, `c[q] = measure q[q];`
 * (or `c[flatClbit] = measure q[q];` and `if (...) <gate>;` when dynamic classical feed-forward is present).
 */
export function emitOpenQasm3(numQubits: number, ops: readonly CircuitOp[]): string {
  const measCount = ops.filter((g) => g.op === "measure").length
  let maxFlatBit = Math.max(numQubits, measCount || numQubits) - 1
  for (const g of ops) {
    if (g.flatClbit !== undefined && g.flatClbit > maxFlatBit) maxFlatBit = g.flatClbit
    if (g.condition) {
      for (const chk of g.condition.checks) {
        if (chk.reg === "c" && chk.bit > maxFlatBit) maxFlatBit = chk.bit
      }
    }
  }
  const lines: string[] = [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    `qubit[${numQubits}] q;`,
    `bit[${Math.max(1, maxFlatBit + 1)}] c;`,
  ]
  for (const g of ops) {
    const qs = g.qubits.map((q) => `q[${q}]`).join(", ")
    const prefix = g.condition ? `if (${g.condition.expr}) ` : ""
    if (g.op === "measure") {
      const targetBit = g.flatClbit !== undefined ? g.flatClbit : g.qubits[0]
      lines.push(`c[${targetBit}] = measure q[${g.qubits[0]}];`)
    } else if (g.op === "reset") {
      lines.push(`${prefix}reset q[${g.qubits[0]}];`)
    } else if (g.params.length > 0) {
      lines.push(`${prefix}${g.op}(${g.params.map(formatAngle).join(", ")}) ${qs};`)
    } else {
      lines.push(`${prefix}${g.op} ${qs};`)
    }
  }
  return lines.join("\n")
}
