/** Deterministic basis lowering using the same placement and SWAP trace as the inspector.
 * Counts are exact for this recipe, including every static conditional instruction.
 * We do not merge virtual rotations or use provider calibrations. */
import type { CompiledGate, GateOp } from "./engine.ts"
import type { RoutingPlacementMode } from "./routing.ts"
import { inspectRoutes } from "../workbench/circuit-inspection.ts"

export type NativeTarget = "heron" | "qccd"
export type NativeSequence = {
  target: NativeTarget
  gates: CompiledGate[]
  // Logical to physical wire indices, needed to interpret measurements and check equivalence.
  initial: number[]
  final: number[]
  swaps: number
  depth: number
  twoQ: number
  counts: Record<string, number>
}

const pi = Math.PI
const half = pi / 2

export function nativeSequence(input: readonly CompiledGate[], width: number, target: NativeTarget,
    mode: RoutingPlacementMode = "greedy_snake"): NativeSequence {
  if (!Number.isInteger(width) || width < 1 || width > 256 || input.length > 4000)
    throw new Error("Native preview supports up to 256 wires and 4,000 logical operations.")
  const heron = target === "heron"
  if (heron && mode === "degree_centered" && input.length > 400)
    throw new Error("Degree-centered preview supports up to 400 operations.")
  const trace = heron ? inspectRoutes(input, width, mode) : null
  const route = trace && "heavy" in trace ? trace.heavy : undefined
  if (heron && !route) throw new Error(trace?.reason || "No routing available for this patch.")
  const initial = route?.initial ?? Array.from({ length: width }, (_, i) => i)
  const layout = [...initial]
  const gates: CompiledGate[] = []
  const counts: Record<string, number> = heron ? { CZ: 0, RZ: 0, SX: 0, X: 0 } : { ZZPhase: 0, RZ: 0, RY: 0 }
  const free: number[] = []
  const bits = new Map<number, number>()
  const lastRead = new Map<number, number>()
  let step = 0, depth = 0, twoQ = 0
  for (const [index, g] of input.entries()) {
    let condition = g.condition
    function emit(op: GateOp, qubits: number[], angle?: number) {
      if (gates.length >= 100_000) throw new Error("Native schedule exceeds 100,000 instructions.")
      const writes = op === "measure" ? [g.flatClbit ?? g.qubits[0], ...(g.extraFlatClbits ?? [])] : []
      const reads = condition?.checks ?? []
      // Parallel reads can share a layer. Reusing a slot waits until every
      // earlier gate conditioned on the old value has finished executing.
      let earliest = Math.max(0, ...qubits.map(q => free[q] ?? 0))
      for (const { bit } of reads) earliest = Math.max(earliest, bits.get(bit) ?? 0)
      for (const bit of writes) earliest = Math.max(earliest, bits.get(bit) ?? 0, lastRead.get(bit) ?? 0)
      const column = earliest + 1
      for (const q of qubits) free[q] = column
      for (const { bit } of reads) lastRead.set(bit, Math.max(column, lastRead.get(bit) ?? 0))
      for (const bit of writes) bits.set(bit, column)
      depth = Math.max(depth, column)
      if (qubits.length === 2) twoQ++
      if (op !== "reset" && op !== "measure") {
        const name = op === "rzz" ? "ZZPhase" : op.toUpperCase()
        counts[name]++
      }
      gates.push({ op, qubits, params: angle === undefined ? [] : [angle], line: g.line, column: earliest,
        ...(condition && { condition }),
        ...(op === "measure" && { flatClbit: g.flatClbit ?? g.qubits[0], extraFlatClbits: g.extraFlatClbits }) })
    }
    function rz(q: number, angle: number) { emit("rz", [q], angle) }
    function h(q: number) {
      if (heron) { rz(q, half); emit("sx", [q]); rz(q, half) }
      else { rz(q, pi); emit("ry", [q], half) }
    }
    function rx(q: number, angle: number) {
      if (heron) { h(q); rz(q, angle); h(q) }
      else { rz(q, half); emit("ry", [q], angle); rz(q, -half) }
    }
    function cz(a: number, b: number) {
      if (heron) emit("cz", [a, b])
      else { rz(a, -half); rz(b, -half); emit("rzz", [a, b], half) }
    }
    function cx(a: number, b: number) { h(b); cz(a, b); h(b) }
    function swap(a: number, b: number) { cx(a, b); cx(b, a); cx(a, b) }
    function pair(a: number, b: number, op = cx) {
      if (route) {
        const motion = route.steps[step++]
        if (!motion || motion.index !== index || !motion.pair.includes(a) || !motion.pair.includes(b))
          throw new Error("Native schedule diverged from routing trace.")
        // Routing SWAPs must run unconditionally to keep all branches in a common layout.
        condition = undefined
        for (const [u, v] of motion.swaps) {
          swap(u, v)
          const first = layout.indexOf(u), second = layout.indexOf(v)
          if (first !== -1) layout[first] = v
          if (second !== -1) layout[second] = u
        }
        condition = g.condition
      }
      op(layout[a], layout[b])
    }
    const [a, b, c] = g.qubits
    const q = layout[a], angle = g.params[0]
    switch (g.op) {
      case "measure":
      case "reset": emit(g.op, [q]); break
      case "h": h(q); break
      case "z": rz(q, pi); break
      case "s": rz(q, half); break
      case "sdg": rz(q, -half); break
      case "t": rz(q, pi / 4); break
      case "tdg": rz(q, -pi / 4); break
      case "p":
      case "rz": rz(q, angle); break
      case "sx": if (heron) emit("sx", [q]); else rx(q, half); break
      case "rx": rx(q, angle); break
      case "ry":
        if (heron) { rz(q, -half); rx(q, angle); rz(q, half) }
        else emit("ry", [q], angle)
        break
      case "x":
        if (heron) emit("x", [q])
        else { rz(q, pi); emit("ry", [q], pi) }
        break
      case "y":
        if (heron) { rz(q, pi); emit("x", [q]) }
        else emit("ry", [q], pi)
        break
      case "cx": pair(a, b); break
      case "cz": pair(a, b, cz); break
      case "swap": pair(a, b); pair(b, a); pair(a, b); break
      case "rzz":
        if (heron) { pair(a, b); rz(layout[b], angle); pair(a, b) }
        else emit("rzz", [a, b], angle)
        break
      case "ccx":
        // Standard six-CX Toffoli. Re-resolve physical indices after each interaction.
        h(layout[c])
        pair(b, c); rz(layout[c], -pi / 4)
        pair(a, c); rz(layout[c], pi / 4)
        pair(b, c); rz(layout[c], -pi / 4)
        pair(a, c); rz(layout[b], pi / 4); rz(layout[c], pi / 4)
        h(layout[c])
        pair(a, b); rz(layout[a], pi / 4); rz(layout[b], -pi / 4); pair(a, b)
        break
      default: throw new Error("Unsupported operation in native preview.")
    }
  }
  if (route && (step !== route.steps.length || route.native !== twoQ))
    throw new Error("Native preview failed its interaction count check.")
  return { gates, initial, final: layout, twoQ, swaps: route?.swaps ?? 0, counts, depth, target }
}
