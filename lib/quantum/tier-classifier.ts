/**
 * Static Capability Classifier & Tier-1 / Tier-2 Execution Auto-Router.
 *
 * Inspects DNA-Lang (v0.4 / v2) and OpenQASM 3.0 buffers in < 1 ms to classify:
 * - Qubit footprint (`estimatedQubits` vs `MAX_QUBITS = 12`)
 * - Non-unitary dynamic CPTP constructs (`if (...)`, `when (...)`, `reset`, `recycle`, `for` loops)
 * - Extended macro / v2 constructs (`def`, `gate`, register slices `q[0:5]`, `inverse(...)`, `qubits`/`syndromes` headers)
 * - Coherent multi-qubit Toffoli (`ccx` / `toffoli`) overhead
 *
 * Routing policy (aligned with OSIRIS hybrid execution model):
 * - Circuits `<= MAX_QUBITS` (including dynamic CPTP `if`/`when`/`reset` circuits!) execute natively
 *   in the browser trajectory engine (`tier: "tier1_browser_worker"`), while dynamic CPTP circuits
 *   surface a live `DYNAMIC CPTP` badge and 1-click `osiris-cli` Tier-2 capsule handoff.
 * - Above 12Q, the local tableau profile can run Clifford circuits. Other wide circuits and runs with `deepQecRequested` / `hardwareRequested`,
 *   auto-route directly to `osiris-cli` Tier 2 (`tier: "tier2_osiris_cli"`).
 *
 * Pure erasable TypeScript, relative `.ts` imports only, so `node --test` loads it directly.
 */

import { compileSource, compileLocalSource, MAX_QUBITS, usesTableau, type SimulationMode } from "./engine.ts"

export type ExecutionTier = "tier1_browser_worker" | "tier2_osiris_cli"
export type RuntimeExecutionPlane =
  | "tier1_browser_unitary"
  | "tier1_browser_dynamic_cptp"
  | "tier2_osiris_cli"

export interface DetectedCircuitCapabilities {
  language: "dna-lang" | "openqasm"
  estimatedQubits: number
  hasClassicalFeedForward: boolean
  hasMidCircuitReset: boolean
  hasControlFlowLoops: boolean
  hasSubroutineDefs: boolean
  hasDnaDynamicSugar: boolean
  hasToffoli3Q: boolean
}

export interface TierRoutingDecision {
  tier: ExecutionTier
  plane: RuntimeExecutionPlane
  isDynamicCptp: boolean
  browserRunnable: boolean
  autoToggleDeepQecCli: boolean
  reasons: string[]
  dynamicReasons: string[]
  detectedCapabilities: DetectedCircuitCapabilities
  suggestedCliCommand: string
}

export function classifyExecutionTier(
  rawSource: string,
  options: {
    mode?: SimulationMode
    filename?: string
    shots?: number
    seed?: number
    noiseProfile?: string
    deepQecCliChecked?: boolean
    hardwareTrueChecked?: boolean
  } = {},
): TierRoutingDecision {
  const filename = options.filename ?? "adaptive_qec.dna"
  const shots = options.shots ?? 1024
  const seed = options.seed ?? 42
  const noiseProfile = options.noiseProfile ?? "ideal"

  // Strip comments so commented-out keywords never trigger false capability flags
  const code = (rawSource ?? "")
    .replace(/\/\/.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")

  const isQasm = /^\s*OPENQASM\b/i.test(code) || /^\s*(?:qubit\s*\[|qreg\s+)/m.test(code)
  const language: "dna-lang" | "openqasm" = isQasm ? "openqasm" : "dna-lang"

  // Fast lexical capability scan
  let lexicalQubits = 0
  if (language === "openqasm") {
    for (const m of code.matchAll(/\b(?:qubit\s*\[\s*(\d+)\s*\]|qreg\s+[A-Za-z_]\w*\s*\[\s*(\d+)\s*\])/g)) {
      lexicalQubits += Number(m[1] ?? m[2] ?? 0)
    }
  } else {
    const headerMatch = code.match(/\bqubits\s+(\d+)/)
    const wireMatches = Array.from(code.matchAll(/@\s*\[([^\]]+)\]/g)).flatMap((m) =>
      m[1]
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((v) => Number.isFinite(v) && v >= 0),
    )
    const maxWire = wireMatches.length > 0 ? Math.max(...wireMatches) + 1 : 0
    lexicalQubits = headerMatch ? Math.max(Number(headerMatch[1]), maxWire) : maxWire
  }

  const compile = options.mode ? compileLocalSource : compileSource
  const compiled = rawSource?.trim() ? compile(rawSource) : null
  const tableau = compiled && usesTableau(compiled, options.mode)
  const estimatedQubits = compiled?.ok ? compiled.numQubits : Math.max(1, lexicalQubits)

  const hasClassicalFeedForward =
    Boolean(compiled?.hasClassicalFeedForward) ||
    (language === "openqasm" ? /\bif\s*\(/.test(code) : /\bwhen\s*\(/.test(code))

  const hasMidCircuitReset =
    (compiled?.ok ? compiled.metrics.resets > 0 : false) ||
    (language === "openqasm" ? /\breset\s+[A-Za-z_]/.test(code) : /\b(?:recycle|reset)\b/.test(code))

  const hasControlFlowLoops = /\b(?:for|while)\s+/.test(code)

  const hasSubroutineDefs =
    language === "openqasm"
      ? /\b(?:def|gate)\s+[A-Za-z_]/.test(code) || /\[\s*\d+\s*:\s*\d+\s*\]/.test(code)
      : /\b(?:qubits|syndromes|readouts)\s+\d+/.test(code) || /\binverse\s*\(/.test(code)

  const hasDnaDynamicSugar =
    language === "dna-lang" && (hasClassicalFeedForward || hasMidCircuitReset || hasSubroutineDefs)

  const hasToffoli3Q =
    (compiled?.ok ? compiled.metrics.threeQubitGates > 0 : false) || /\b(?:ccx|toffoli)\b/.test(code)

  const dynamicReasons: string[] = []
  if (hasClassicalFeedForward) dynamicReasons.push("Classical feed-forward branching (if / when)")
  if (hasMidCircuitReset) dynamicReasons.push("Mid-circuit ancilla reset / recycle")
  if (hasControlFlowLoops) dynamicReasons.push("Multi-round loop unrolling (for)")
  if (hasSubroutineDefs) dynamicReasons.push("Extended OpenQASM 3.0 / DNA-Lang v2 macros & slices")

  const tier2Reasons: string[] = []
  if (options.hardwareTrueChecked) tier2Reasons.push("hardware=true (CLI) flag enabled")
  if (options.deepQecCliChecked) tier2Reasons.push("Deep QEC (CLI) flag enabled")
  if (estimatedQubits > MAX_QUBITS && !tableau) {
    tier2Reasons.push(`Qubit count (${estimatedQubits}Q) exceeds ${MAX_QUBITS}Q browser statevector limit`)
  }

  const requiresTier2 = tier2Reasons.length > 0
  const isDynamicCptp =
    hasClassicalFeedForward || hasMidCircuitReset || hasControlFlowLoops || Boolean(compiled?.metrics.hasMidCircuitMeasurement)

  const plane: RuntimeExecutionPlane = requiresTier2
    ? "tier2_osiris_cli"
    : isDynamicCptp
      ? "tier1_browser_dynamic_cptp"
      : "tier1_browser_unitary"

  const reasons = requiresTier2 ? [...tier2Reasons, ...dynamicReasons] : dynamicReasons

  return {
    tier: requiresTier2 ? "tier2_osiris_cli" : "tier1_browser_worker",
    plane,
    isDynamicCptp,
    browserRunnable: Boolean(compiled?.ok) && !requiresTier2,
    autoToggleDeepQecCli: requiresTier2 && (hasClassicalFeedForward || hasControlFlowLoops),
    reasons,
    dynamicReasons,
    detectedCapabilities: {
      language,
      estimatedQubits,
      hasClassicalFeedForward,
      hasMidCircuitReset,
      hasControlFlowLoops,
      hasSubroutineDefs,
      hasDnaDynamicSugar,
      hasToffoli3Q,
    },
    suggestedCliCommand: `osiris sim ${filename} --shots ${shots} --seed ${seed} --noise ${noiseProfile}`,
  }
}
