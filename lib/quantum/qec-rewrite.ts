import { compileSource, type ClassicalBitCheck } from "./engine.ts"
import { emitOpenQasm3, opsFromGates, type CircuitOp } from "./circuit-ops.ts"
import { checkCptpChannelEquivalence } from "./equivalence.ts"
import { BACKEND_ASSUMPTIONS } from "../config/backend-assumptions.ts"
import { nativeSequence, type NativeTarget } from "./native-isa.ts"
import { dataOutput, logicalFidelity } from "./qec-native-fidelity.ts"

/** Deferred measurement in reverse. Restrict to two controls measured in Z
 * after a balanced CCX recovery block. No operation may reuse the controls.
 * Verify the emitted program as a data + classical syndrome instrument. */
export function rewriteRecovery(source: string) {
  const compiled = compileSource(source)
  const n = compiled.numQubits
  if (!compiled.ok) throw new Error("Compile the source before rewriting recovery.")
  if (compiled.schedule || compiled.fixtureId || compiled.gates.some(g => g.extraFlatClbits?.length || g.condition || g.op === "reset"))
    throw new Error("Use a coherent source without delays, classical copies, resets or feed-forward.")
  const ops = opsFromGates(compiled.gates)
  const start = ops.findIndex(g => g.op === "ccx")
  if (start < 0) throw new Error("No coherent CCX recovery found. Try DNA-Lang Adaptive QEC.")
  if (n > 5 || n < 3 || ops.length > 400)
    throw new Error("Exact recovery checks support 3–5 qubits and up to 400 operations.")
  const [a, b] = ops[start].qubits
  const controls = [a, b]
  const data = Array.from({ length: n }, (_, i) => i).filter(q => !controls.includes(q))
  const readout = ops.findIndex(g => g.op === "measure")
  const terminal = ops.slice(readout)
  if (readout < 0 || terminal.length !== n || terminal.some(g => g.op !== "measure"
      || (compiled.language === "openqasm" && g.flatClbit === undefined)
      || (g.flatClbit ?? g.qubits[0]) !== g.qubits[0])
      || new Set(terminal.map(g => g.qubits[0])).size !== n)
    throw new Error("Require one terminal Z readout per wire into its matching bit.")
  let end = start
  const toggled = new Set<number>()
  const corrections: CircuitOp[] = []
  for (; end < readout; end++) {
    const { op, qubits: [u, v, t] } = ops[end]
    if (op === "x" && controls.includes(u)) {
      if (toggled.has(u)) toggled.delete(u)
      else toggled.add(u)
      continue
    }
    if (op !== "ccx") break
    if (!controls.includes(u) || !controls.includes(v) || !data.includes(t))
      throw new Error("All CCX corrections must share the same two syndrome controls.")
    const checks: ClassicalBitCheck[] = controls.map(bit => ({ reg: "c", bit, expected: toggled.has(bit) ? 0 : 1 }))
    const expr = checks.map(c => "c[" + c.bit + "] == " + c.expected).join(" && ")
    corrections.push({ op: "x", qubits: [t], params: [], condition: { checks, expr } })
  }
  if (toggled.size || ops.slice(end, readout).some(g => g.op === "ccx" || g.qubits.some(q => controls.includes(q))))
    throw new Error("Restore both syndrome polarities and finish using the ancillas before terminal readout.")
  const instrument = [
    ...ops.slice(0, start),
    ...terminal.filter(g => controls.includes(g.qubits[0])),
    ...corrections,
    ...controls.map(q => ({ op: "reset" as const, qubits: [q], params: [] })),
    ...ops.slice(end, readout),
  ]
  const qasm = emitOpenQasm3(n, [...instrument, ...terminal.filter(g => data.includes(g.qubits[0]))])
  const dynamic = compileSource(qasm)
  if (!dynamic.ok || !dynamic.hasClassicalFeedForward || dynamic.metrics.resets !== 2)
    throw new Error("Rewritten program failed re-compilation.")
  // Compare the quantum data before destructive readout and preserve each syndrome subchannel.
  const beforeReadout = (g: CircuitOp) => g.op !== "measure" || controls.includes(g.qubits[0])
  const verdict = checkCptpChannelEquivalence(ops.filter(beforeReadout), opsFromGates(dynamic.gates).filter(beforeReadout), n,
    { dataQubits: data, preserveClassicalOutcomes: true, classicalSlots: controls })
  if (!verdict.verified || verdict.classification !== "CQ_INSTRUMENT_EQUIVALENT")
    throw new Error("Data channel or syndrome parity could not be certified.")
  return { compiled, dynamic, qasm, controls, data, verdict, corrections: corrections.length }
}

export function compareRecovery(source: string) {
  const { compiled, dynamic, qasm, controls, data, verdict, corrections } = rewriteRecovery(source)
  const width = compiled.numQubits
  const direct = Array.from({ length: width }, (_, i) => i)
  const reference = dataOutput({ gates: compiled.gates, initial: direct, final: direct }, data)
  const rows = (["heron", "qccd"] as const).map((target: NativeTarget) => {
    const profile = target === "heron" ? BACKEND_ASSUMPTIONS.heron_r2_heavy_hex : BACKEND_ASSUMPTIONS.qccd_all_to_all
    const noise = { p1: profile.p1.value, p2: profile.p2.value, pm: profile.pm.value }
    const [before, after] = [compiled, dynamic].map(program => {
      const schedule = nativeSequence(program.gates, width, target)
      const ideal = logicalFidelity(reference, dataOutput(schedule, data))
      if (ideal !== null && ideal < 1 - 1e-9) throw new Error("Native decomposition failed its noiseless fidelity check.")
      const fidelity = logicalFidelity(reference, dataOutput(schedule, data, noise))
      return { twoQ: schedule.twoQ, depth: schedule.depth, swaps: schedule.swaps, fidelity }
    })
    const delta = {
      twoQ: after.twoQ - before.twoQ, depth: after.depth - before.depth,
      fidelity: after.fidelity === null || before.fidelity === null ? null : after.fidelity - before.fidelity,
    }
    return { target, before, after, delta, noise }
  })
  return { qasm, controls, data, corrections, verdict, rows, sourceSha256: compiled.sourceSha256, evidence: "[SIM]" as const }
}
