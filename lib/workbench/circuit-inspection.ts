/** Display-only provenance. Neither the compiler IR nor its receipts are mutated. */
import { compileSource, sha256Hex, type CompileResult, type CompiledGate } from "../quantum/engine.ts"
import { opsFromGates, type CircuitOp } from "../quantum/circuit-ops.ts"
import { applyPassWithCerts, searchPassOrderings, type PassName } from "../quantum/optimizer.ts"
import { estimateRoutingSwapsWithPlacement, heavyHexPatch, nativeTwoQubitCount, twoQubitInteractions } from "../quantum/routing.ts"
import { BACKEND_ASSUMPTIONS } from "../config/backend-assumptions.ts"

export type DiagramGate = CompiledGate & { origins?: number[], sourceLines?: number[] }
type Pair = [number, number]
const heron = BACKEND_ASSUMPTIONS.heron_r2_heavy_hex
export const patch = heavyHexPatch(heron.coupling.rows, heron.coupling.cols)
const key = (op: CircuitOp) => JSON.stringify([op.op, op.qubits, op.params, op.flatClbit, op.condition?.expr])

/** A certificate's span indexes the live list for that pass. Disjoint permutations
 * have no certificates, so derive the permutation from the actual pass output.
 * Equal operations on a wire retain their stable, original occurrence order. */
export function traceOrigins(input: readonly CompiledGate[], passes: readonly PassName[]) {
  let ops = opsFromGates(input)
  let origins = ops.map((_, i) => [i])
  for (const pass of passes) {
    const output = applyPassWithCerts(ops, pass)
    if (pass === "commute-schedule") {
      const queues = new Map<string, number[][]>()
      ops.forEach((op, i) => {
        const id = key(op)
        if (!queues.has(id)) queues.set(id, [])
        queues.get(id)!.push(origins[i])
      })
      origins = output.ops.map(op => {
        const indices = queues.get(key(op))?.shift()
        if (!indices) throw Error("Unknown scheduling permutation")
        return indices
      })
    } else {
      for (const cert of output.certificates) {
        const [a, b] = cert.gate_span_before
        if (!cert.verified || !cert.ops_after || !origins[a] || !origins[b] || b <= a) throw Error("Invalid rewrite span")
        const [right] = origins.splice(b, 1)
        if (cert.ops_after.length === 0) origins.splice(a, 1)
        else if (cert.ops_after.length === 1) origins[a] = origins[a].concat(right)
        else throw Error("Unknown rewrite shape")
      }
    }
    ops = output.ops
    if (ops.length !== origins.length) throw Error("Missing operation provenance")
  }
  return { ops, origins }
}

export function passDisplay(source: string, compiled: CompileResult) {
  if (!compiled.ok || compiled.sourceSha256 !== sha256Hex(source)) return { error: "Recompile the current source first." } as const
  if (compiled.schedule) return { error: "Timing barriers and delays are preserved in the original circuit." } as const
  if (compiled.gates.some(g => g.extraFlatClbits?.length)) {
    return { error: "Keep the original circuit to preserve classical bit copies." } as const
  }
  const result = searchPassOrderings(source, { maxOps: 400 })
  const { best, baseline, localWindowVerification: report } = result
  if (!result.ok || result.skippedReason || !best || !baseline || baseline.qasm !== compiled.openqasm3 || !report) {
    return { error: result.skippedReason ?? result.error ?? "No current pass result is available." } as const
  }
  if (result.equivalence?.status === "NOT_EQUIVALENT" || result.cptpEquivalence?.status === "NOT_EQUIVALENT") {
    return { error: "The selected rewrite did not pass the equivalence check." } as const
  }
  try {
    const { ops, origins } = traceOrigins(compiled.gates, best.passes)
    const output = best.passes.length ? compileSource(best.qasm) : compiled
    if (!output.ok || output.gates.length !== origins.length || best.ops.length !== ops.length
        || ops.some((op, i) => key(op) !== key(best.ops[i]))) throw Error()
    const gates: DiagramGate[] = output.gates.map((gate, i) => {
      const sourceLines = [...new Set(origins[i].map(index => compiled.gates[index].line))]
      return { ...gate, line: sourceLines[0], sourceLines, origins: origins[i] }
    })
    return { gates, best, report } as const
  } catch {
    return { error: "Could not trace this rewrite to the source. Use the original wire diagram." } as const
  }
}

export const edgeId = (a: number, b: number) => a < b ? a + "-" + b : b + "-" + a
export type RouteStep = { index: number, pair: Pair, direct: Pair, swaps: Pair[] }

/** Replay the routing engine's physical SWAP stream up to each adjacent interaction.
 * This preserves its placement, tie breaks and CCX decomposition exactly. */
export function inspectRoutes(gates: readonly CompiledGate[], n: number, mode: "greedy_snake" | "degree_centered" = "greedy_snake") {
  const result = estimateRoutingSwapsWithPlacement(gates, n, patch, mode)
  const qccd = {
    links: gates.flatMap((g, index) => twoQubitInteractions(g).map(pair => ({ index, pair }))),
    native: nativeTwoQubitCount(gates, BACKEND_ASSUMPTIONS.qccd_all_to_all.decomposition),
  }
  if (!result.ok || !result.initialLayout || !result.swapEdges) return { qccd, reason: result.reason }
  const positions = [...result.initialLayout]
  const steps: RouteStep[] = []
  let cursor = 0
  const fail = () => ({ qccd, reason: "Physical placement could not be verified." })
  for (let index = 0; index < gates.length; index++) {
    for (const pair of twoQubitInteractions(gates[index])) {
      const [a, b] = pair
      const swaps: Pair[] = []
      while (!patch.adjacency[positions[a]].includes(positions[b])) {
        const edge: Pair | undefined = result.swapEdges[cursor++]
        if (!edge || !patch.adjacency[edge[0]].includes(edge[1])) return fail()
        // Degree-centered placement can move either endpoint of an interaction.
        const moving = positions[a] === edge[0] ? a : b
        if (positions[moving] !== edge[0]) return fail()
        const occupant = positions.indexOf(edge[1])
        if (occupant >= 0) positions[occupant] = edge[0]
        positions[moving] = edge[1]
        swaps.push(edge)
      }
      steps.push({ index, pair, direct: [positions[a], positions[b]], swaps })
    }
  }
  if (cursor !== result.swaps || positions.some((p, i) => p !== result.finalLayout[i])) return fail()
  return { qccd, heavy: {
    initial: result.initialLayout, steps, swaps: cursor,
    native: nativeTwoQubitCount(gates, heron.decomposition) + cursor * heron.decomposition.swap.value,
  } }
}

export function busWidth(gates: readonly CompiledGate[], numQubits: number) {
  let count = 0, bits = numQubits
  for (const gate of gates) {
    if (gate.op === "measure") {
      count++
      bits = Math.max(bits, (gate.flatClbit ?? gate.qubits[0]) + 1)
      for (const slot of gate.extraFlatClbits ?? []) bits = Math.max(bits, slot + 1)
    }
    for (const check of gate.condition?.checks ?? []) bits = Math.max(bits, check.bit + 1)
  }
  return count || gates.some(g => g.condition) ? Math.max(bits, count) : 0
}
