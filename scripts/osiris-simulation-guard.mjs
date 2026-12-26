import crypto from "node:crypto"

export const FILE_INPUT_COMMANDS = new Set(["compile", "sim", "inspect"])

/** Neon never dispatches a provider, agent, or physical hardware command. */
export function verifiedSimulation(job, parsed) {
  if (job.governance_tier !== 1 || !FILE_INPUT_COMMANDS.has(job.command) || !parsed?.input ||
      crypto.createHash("sha256").update(parsed.input.content).digest("hex") !== parsed.input.sha256) return false
  const { argv, input } = parsed
  if (argv[0] !== job.command || argv[1] !== input.path || !/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(input.path)) return false
  if (job.command === "inspect") return argv.length === 2
  if (job.command === "compile") return argv.length === 4 && argv[2] === "--target" &&
    ["openqasm3", "qiskit", "ir"].includes(argv[3])
  return argv[2] === "--shots" && /^[1-9]\d*$/.test(argv[3]) && Number(argv[3]) <= 100000 &&
    argv[4] === "--noise" && ["ideal", "depolarizing", "heron_r2", "qccd"].includes(argv[5]) &&
    (argv.length === 6 || (argv.length === 8 && argv[6] === "--seed" &&
      /^\d+$/.test(argv[7]) && Number(argv[7]) <= 2147483647))
}
