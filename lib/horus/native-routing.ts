import { compileLocalSource, type CompileResult } from "../quantum/engine.ts"
import { jcsCanonicalize } from "../osiris/jcs.ts"

const stimOps = new Set(["h", "x", "y", "z", "s", "sdg", "sx", "cx", "cz", "swap", "measure"])

// Use the exact same frontend and expansion limits for approval, execution and receipt checks.
export function compileForReview(source: string): CompileResult | null {
  if (new TextEncoder().encode(source).length > 65536) return null
  try {
    const ir = compileLocalSource(source, { preserveClassicalSlots: true, onGenomeCall({ first, count }) {
      if (first + count > 8192) throw new RangeError("Too many operations")
    } })
    return ir.gates.length > 8192 ? null : ir
  } catch (error) {
    if (error instanceof RangeError) return null
    throw error
  }
}

// The static backend needs a terminal, one-to-one measurement map. The metrics
// flag alone misses operations on a different wire after a measurement.
export function requiresTrajectories(ir: CompileResult) {
  if (ir.hasClassicalFeedForward || ir.metrics.hasMidCircuitMeasurement) return true
  const wires = new Set<number>(), slots = new Set<number>()
  for (const g of ir.gates) {
    if (g.op === "reset" || g.condition || g.extraFlatClbits?.length) return true
    if (g.op === "measure") {
      const q = g.qubits[0], slot = g.flatClbit ?? q
      if (wires.has(q) || slots.has(slot) || slot >= ir.numQubits) return true
      wires.add(q)
      slots.add(slot)
    } else if (wires.size) return true
  }
  return false
}

export function circuitPlan(ir: CompileResult) {
  const dynamic = requiresTrajectories(ir)
  // The pinned QIR emitter has no P instruction. Retain P exactly in the
  // Workbench IR, without silently replacing it by a different phase convention.
  const workbenchIR = dynamic || ir.gates.some(g => g.op === "p")
  const simulator = !workbenchIR && ir.gates.every(g => stimOps.has(g.op)) ? "stim" as const : "statevector" as const
  const slots = new Set<number>()
  for (const g of ir.gates) {
    if (g.op !== "measure") continue
    slots.add(g.flatClbit ?? g.qubits[0])
    for (const other of g.extraFlatClbits ?? []) slots.add(other)
  }
  return { dynamic, workbenchIR, simulator, slots: [...slots].sort((a, b) => b - a) }
}

// Preserve order, full precision angles and classical dependencies. The compact
// IR stores no source comments, editor metadata or untrusted register labels.
export function workbenchArtifacts(ir: CompileResult) {
  const results: { step: number; qubit: number; slots: number[] }[] = []
  const gates = ir.gates.map((g, step) => {
    const slots = g.op === "measure" ? [g.flatClbit ?? g.qubits[0], ...g.extraFlatClbits ?? []] : []
    if (slots.length) results.push({ step, qubit: g.qubits[0], slots })
    return {
      op: g.op, qubits: g.qubits, params: g.params,
      ...(slots.length && { slots }),
      ...(g.condition && { checks: g.condition.checks.map(({ bit, expected }) => ({ bit, expected })) }),
    }
  })
  const profile = "Workbench OpenQASM 3"
  return {
    "circuit.ir.json": jcsCanonicalize({ schema: "qal.circuit.v1", qubits: ir.numQubits, gates }),
    "manifest.json": jcsCanonicalize({ language: ir.language, profile, qubits: ir.numQubits, operations: gates.length,
      sourceSha256: ir.sourceSha256, qasmSha256: ir.qasmSha256, results }),
  }
}
