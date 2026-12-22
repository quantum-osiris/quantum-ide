import { jcsSha256Hex } from "../osiris/jcs.ts"
import { sha256Hex, simulateSource } from "../quantum/engine.ts"
import { IDS, analyze } from "./analysis.ts"
import { programs } from "./programs.ts"

export const SHOTS = 1000

/** Execute the compiled programs on the same statevector engine as the workbench.
 * The caller supplies only fresh entropy and time. Neither the predictions nor a
 * stored histogram enter the simulation. Each case has a distinct seeded stream. */
export function runSimulation(seed: number, timestamp: string) {
  if (!Number.isSafeInteger(seed) || seed < 1 || seed > 0xffffffff ||
    new Date(timestamp).toISOString() !== timestamp) throw Error("Invalid run metadata")
  const {planSha256, ...plan} = programs
  if (planSha256 !== "ca391d61dee26a86a95bd6019dfe1f963d97ea24bc0f4edcb245ec2389c88e9a" ||
    jcsSha256Hex(plan) !== planSha256 || plan.shots !== SHOTS || plan.cases.length !== IDS.length ||
    plan.bitOrder !== "q3q2q1q0") throw Error("Plan mismatch")
  const counts: Record<string, Record<string,number>> = {}
  const streams = new Set<number>()
  const runs = plan.cases.map((c,i) => {
    if (IDS[i] !== c.id || sha256Hex(c.qasm) !== c.qasmSha256 || sha256Hex(c.dna) !== c.sourceSha256)
      throw Error("Program mismatch")
    let stream = Number.parseInt(sha256Hex([planSha256,seed,c.id].join("/")).slice(0,8),16)
    while (!stream || streams.has(stream)) stream=(stream+1)>>>0
    streams.add(stream)
    const r=simulateSource(c.qasm,{shots:SHOTS,seed:stream,timestamp})
    if (!r.ok || r.receipt?.hardware !== false || r.receipt.source_sha256 !== c.qasmSha256 ||
      r.compile.numQubits !== 4 || r.compile.metrics.measurements !== 4 || r.shots !== SHOTS ||
      r.compile.metrics.hasMidCircuitMeasurement || r.compile.gates.slice(-4).some((g,j)=>
        g.op!=="measure" || g.qubits[0]!==j || g.flatClbit!==j)) throw Error("Simulation failed")
    counts[c.id]=r.counts
    return {id:c.id, dnaSha256:c.sourceSha256, inputQasmSha256:c.qasmSha256,
      counts:r.counts, receipt:r.receipt}
  })
  const report = {schema:"horus.reversal.simulation.v1",planSha256,timestamp,seed,
    evidenceClass:"SIMULATED",hardware:false,shotsPerCase:SHOTS,totalShots:SHOTS*runs.length,
    runs,statistics:analyze(counts)}
  return {...report,sha256:jcsSha256Hex(report)}
}
export type Report = ReturnType<typeof runSimulation>

export function verifySimulation(report: Report) {
  const {sha256,...payload} = report
  if (jcsSha256Hex(payload)!==sha256 || runSimulation(report.seed,report.timestamp).sha256!==sha256)
    throw Error("Simulation replay mismatch")
  return report
}
