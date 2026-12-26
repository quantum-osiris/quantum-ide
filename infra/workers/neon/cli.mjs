// One local, deterministic tier-1 job per invocation. No network or subprocess
// executor. An immutable run and its lease commit together or roll back together.
import { randomUUID } from "node:crypto"
import { extractQueueJobArgs } from "../../../lib/osiris/queue-inputs.ts"
import { computeArtifactDigest } from "../../../lib/osiris/cli-worker-client.ts"
import { verifiedSimulation } from "../../../scripts/osiris-simulation-guard.mjs"
import { NOISE_MAP } from "../../../lib/osiris/cli-noise.ts"
import {
  compileLocalSource, simulateSource, usesTableau, MAX_QUBITS, MAX_SHOTS_EXACT, MAX_SHOTS_TRAJECTORY,
} from "../../../lib/quantum/engine.ts"

export function executeLocal(job) {
  const frozen = extractQueueJobArgs(job.args)
  if (!frozen.ok || !verifiedSimulation(job, frozen) || job.plugin_slug != null ||
      !/\.(dna|qasm)$/i.test(frozen.input.path) || !frozen.input.content.trim()) return { error: "INVALID_FROZEN_JOB" }
  const { input, argv } = frozen
  if (job.command === "compile" && argv[3] !== "openqasm3") return { error: "UNSUPPORTED_COMPILE_TARGET" }

  const start = Date.now()
  try {
    const ir = compileLocalSource(input.content)
    if (!ir.ok) return { error: "COMPILE_FAILED" }
    const lines = [
      "[SIM] BUILTIN_SERVER_SIMULATOR hardware=false",
      `[input] ${input.path} sha256=${input.sha256} (recomputed by in-process engine)`,
      `[compile] qubits=${ir.numQubits} depth=${ir.metrics.depth} gates=${ir.gates.length} 2Q=${ir.metrics.twoQubitGates}`,
      `[qasm] sha256=${ir.qasmSha256}`,
    ]
    let digest = ir.qasmSha256
    if (job.command === "compile") lines.push(ir.openqasm3)
    if (job.command === "sim") {
      const shots = Number(argv[3])
      const tableau = usesTableau(ir, "auto")
      const trajectory = argv[5] !== "ideal" || ir.metrics.hasMidCircuitMeasurement || ir.numQubits > MAX_QUBITS
      // Refuse a clamped shot count or a workload that could starve the lease.
      const effort = tableau ? ir.numQubits * shots : 2 ** ir.numQubits * (trajectory ? shots : 1)
      if ((!tableau && ir.numQubits > MAX_QUBITS) ||
          shots > (trajectory ? MAX_SHOTS_TRAJECTORY : MAX_SHOTS_EXACT) ||
          ir.gates.length * effort > 100_000_000) return { error: "SIMULATION_LIMIT_EXCEEDED" }
      const sim = simulateSource(input.content, {
        shots, seed: Number(argv[7] ?? 20261121), noise: NOISE_MAP[argv[5]], mode: "auto",
      })
      if (!sim.ok || sim.shots !== shots || !sim.receipt) return { error: "SIMULATION_FAILED" }
      digest = sim.receipt.output_sha256
      lines.push(`[engine] ${sim.receipt.engine} shots=${sim.shots} seed=${sim.seed} noise=${argv[5]}`,
        "[counts] " + JSON.stringify(sim.counts))
    }
    lines.push("[result] sha256=" + digest, "")
    const stdout = lines.join("\n")
    if (stdout.length > 65536) return { error: "OUTPUT_TOO_LARGE" }
    return { stdout, result_sha256: digest, artifact_sha256: computeArtifactDigest(argv, stdout, ""),
      duration_ms: Math.max(1, Date.now() - start) }
  } catch {
    return { error: "LOCAL_ENGINE_ERROR" }
  }
}

export async function tick(db) {
  const owner = "neon-cli:" + randomUUID()
  const stats = { claimed: 0, completed: 0, refused: 0 }
  await db.query("begin")
  try {
    await db.query("set local role qal_worker")
    await db.query("set local statement_timeout='7s'")
    await db.query("set local idle_in_transaction_session_timeout='15s'")
    const { rows: [job] } = await db.query("select * from qal.lease_simulation($1,4,null)", [owner])
    if (job) {
      stats.claimed++
      const result = executeLocal(job)
      if (result.error) {
        await db.query("select (qal.simulation_progress($1,$2,$3::jsonb)).status", [
          job.id, owner, { status: "dead_letter", error_message: result.error },
        ])
        stats.refused++
      } else {
        const { rows: [row] } = await db.query("select qal.complete_builtin_simulation($1,$2,$3::jsonb) as ok",
          [job.id, owner, result])
        if (row.ok === true) stats.completed++
        else stats.refused++
      }
    }
    if ((await db.query("commit")).command !== "COMMIT") throw new Error("CLI commit failed")
    return stats
  } catch {
    await db.query("rollback").catch(() => {})
    throw new Error("CLI transaction failed")
  }
}
