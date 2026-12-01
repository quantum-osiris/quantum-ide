/**
 * OSIRIS Local Intelligence, Capability-Based Model Router & OSIRIS-VOICE-1 Gate Verifier
 * (`lib/osiris/local-intelligence-router.ts`).
 *
 * Implements Iteration 6 governance & routing rules:
 * 1. Verifies actual workstation environment against `OSIRIS-VOICE-1` Step 1 & Step 2 gates:
 *    - Requires WSL2 memory >= 12 GiB (`free -g` check; currently 11 GiB total / 10 GiB available)
 *    - Requires `ollama` installed and reachable
 *    - Requires Step 2 untouched base `Qwen/Qwen3.5-4B` (or `google/gemma-4-E4B-it`) GGUF Q4_K_M export
 *    - Never conflates `"osiris-voice-1 (Qwen3.5-4B + OSIRIS LoRA)"` with the native `"osiris.nclm"` core
 *    - Never modifies `SYS-026` (`SPEAK_BPB = 2.0` speaking gate in `osiris_cli/living.py`)
 * 2. Routes requests across:
 *    - `ANDROID_LOCAL_INFERENCE` (Node Alpha edge inference)
 *    - `DESKTOP_GPU_INFERENCE` (Node Beta RTX 5070 Ti 12,227 MiB VRAM Ollama inference)
 *    - `DESKTOP_CPU_DETERMINISTIC_FALLBACK` (Local AST/optimizer/QEC deterministic tool loop, zero cloud dependency)
 *    - `AUTHORIZED_EXTERNAL_PROVIDER` (Only when explicitly opted in by authenticated tenant BYOK policy)
 */

export const VOICE1_CANONICAL_LABEL = "osiris-voice-1 (Qwen3.5-4B + OSIRIS LoRA)"
export const NCLM_CORE_CANONICAL_LABEL = "osiris.nclm (Native Continual Learning Core · SYS-026 gated)"
export const SYS026_SPEAK_BPB_THRESHOLD = 2.0
export const SYS026_HELD_OUT_WINDOW = 30
export const VOICE1_MIN_WSL_RAM_GIB = 12

export interface WorkstationHardwareProbe {
  gpuDetected: boolean
  gpuName: string
  vramMiB: number
  cudaDriverVersion: string
  wslTotalRamGiB: number
  wslAvailableRamGiB: number
  wslSwapGiB: number
  ollamaInstalled: boolean
  ollamaReachable: boolean
  voice0BaseExportVerified: boolean
}

export const MEASURED_WORKSTATION_PROBE_2026_11_30: WorkstationHardwareProbe = {
  gpuDetected: true,
  gpuName: "NVIDIA GeForce RTX 5070 Ti Laptop GPU",
  vramMiB: 12227,
  cudaDriverVersion: "592.15",
  wslTotalRamGiB: 11,
  wslAvailableRamGiB: 10,
  wslSwapGiB: 16,
  ollamaInstalled: false,
  ollamaReachable: false,
  voice0BaseExportVerified: false,
}

export const RECOVERED_WINDOWS_WSL2_PROBE_2026_11_30: WorkstationHardwareProbe = {
  gpuDetected: true,
  gpuName: "NVIDIA GeForce RTX 5070 Ti Laptop GPU",
  vramMiB: 12227,
  cudaDriverVersion: "592.15",
  wslTotalRamGiB: 13.65,
  wslAvailableRamGiB: 12.61,
  wslSwapGiB: 16,
  ollamaInstalled: true,
  ollamaReachable: true,
  voice0BaseExportVerified: false,
}

export type Voice1GateBlocker =
  | "WSL_RAM_BELOW_12GIB"
  | "OLLAMA_BINARY_MISSING"
  | "OLLAMA_DAEMON_UNREACHABLE"
  | "GPU_UNAVAILABLE"
  | "STEP2_BASE_GGUF_EXPORT_NOT_VERIFIED"

export interface Voice1GateEvaluation {
  readyToResumeTraining: boolean
  status: "GATE_OPEN" | "BLOCKED_AT_STEP_1" | "BLOCKED_AT_STEP_2"
  blockers: Voice1GateBlocker[]
  modelIdentityLabel: typeof VOICE1_CANONICAL_LABEL
  isNativeNclmCore: false
  sys026Modified: false
  remediationSteps: string[]
}

export function evaluateVoice1EnvironmentGate(
  probe: WorkstationHardwareProbe = MEASURED_WORKSTATION_PROBE_2026_11_30,
): Voice1GateEvaluation {
  const blockers: Voice1GateBlocker[] = []
  const remediationSteps: string[] = []

  if (!probe.gpuDetected || probe.vramMiB < 8000) {
    blockers.push("GPU_UNAVAILABLE")
    remediationSteps.push("Ensure CUDA GPU with >= 8 GiB VRAM is visible to WSL2 via nvidia-smi.")
  }
  if (probe.wslTotalRamGiB < VOICE1_MIN_WSL_RAM_GIB) {
    blockers.push("WSL_RAM_BELOW_12GIB")
    remediationSteps.push(
      "Set `memory=14GB` and `swap=16GB` under `[wsl2]` in `%UserProfile%\\.wslconfig`, then run `wsl --shutdown`.",
    )
  }
  if (!probe.ollamaInstalled) {
    blockers.push("OLLAMA_BINARY_MISSING")
    remediationSteps.push("Install Ollama in WSL2 (`curl -fsSL https://ollama.com/install.sh | sh`).")
  } else if (!probe.ollamaReachable) {
    blockers.push("OLLAMA_DAEMON_UNREACHABLE")
    remediationSteps.push("Start the local Ollama service (`ollama serve`) on 127.0.0.1:11434.")
  }

  const step1Blocked = blockers.length > 0
  if (!step1Blocked && !probe.voice0BaseExportVerified) {
    blockers.push("STEP2_BASE_GGUF_EXPORT_NOT_VERIFIED")
    remediationSteps.push(
      "Complete Step 2: export untouched Qwen/Qwen3.5-4B to GGUF Q4_K_M (`ollama create osiris-voice-0 -f Modelfile`).",
    )
  }

  const status = step1Blocked
    ? "BLOCKED_AT_STEP_1"
    : blockers.includes("STEP2_BASE_GGUF_EXPORT_NOT_VERIFIED")
      ? "BLOCKED_AT_STEP_2"
      : "GATE_OPEN"

  return {
    readyToResumeTraining: blockers.length === 0,
    status,
    blockers,
    modelIdentityLabel: VOICE1_CANONICAL_LABEL,
    isNativeNclmCore: false,
    sys026Modified: false,
    remediationSteps,
  }
}

export type IntelligenceRouteTarget =
  | "ANDROID_LOCAL_INFERENCE"
  | "DESKTOP_GPU_INFERENCE"
  | "DESKTOP_CPU_DETERMINISTIC_FALLBACK"
  | "AUTHORIZED_EXTERNAL_PROVIDER"

export interface IntelligenceRoutingRequest {
  preferredSubstrate: "NODE_ALPHA_ANDROID" | "NODE_BETA_DESKTOP"
  androidLocalModelAvailable: boolean
  desktopGpuOllamaReady: boolean
  voice1ValidatedAndExported: boolean
  externalProviderAuthorized: boolean
  externalProviderName: string | null
  offlineMode: boolean
}

export interface IntelligenceRoutingDecision {
  target: IntelligenceRouteTarget
  modelLabel: string
  requiresNetwork: boolean
  isNativeNclmCore: false
  reason: string
}

export function routeLocalIntelligence(req: IntelligenceRoutingRequest): IntelligenceRoutingDecision {
  if (req.preferredSubstrate === "NODE_ALPHA_ANDROID" && req.androidLocalModelAvailable) {
    return {
      target: "ANDROID_LOCAL_INFERENCE",
      modelLabel: "gemma-2b-it-q4 (Node Alpha Local Edge)",
      requiresNetwork: false,
      isNativeNclmCore: false,
      reason: "Routed to Node Alpha on-device local inference (zero network dependency).",
    }
  }

  if (req.desktopGpuOllamaReady) {
    const label = req.voice1ValidatedAndExported
      ? VOICE1_CANONICAL_LABEL
      : "qwen3.5:4b-q4_K_M (Node Beta Local Ollama GPU)"
    return {
      target: "DESKTOP_GPU_INFERENCE",
      modelLabel: label,
      requiresNetwork: false,
      isNativeNclmCore: false,
      reason: "Routed to Node Beta RTX 5070 Ti local Ollama GPU inference.",
    }
  }

  if (!req.offlineMode && req.externalProviderAuthorized && req.externalProviderName) {
    return {
      target: "AUTHORIZED_EXTERNAL_PROVIDER",
      modelLabel: `external:${req.externalProviderName} (Authorized Tenant BYOK)`,
      requiresNetwork: true,
      isNativeNclmCore: false,
      reason: `Local GPU Ollama unavailable; routed to explicitly authorized external provider (${req.externalProviderName}).`,
    }
  }

  return {
    target: "DESKTOP_CPU_DETERMINISTIC_FALLBACK",
    modelLabel: "osiris-deterministic-tools/1.0 (Local CPU AST + Pass Search + QEC Verifier)",
    requiresNetwork: false,
    isNativeNclmCore: false,
    reason: "Zero-cloud local deterministic fallback: AST parser, pass search optimizer, and RFC 8785 verifier run locally on CPU.",
  }
}

// ── Section 5: Policy-Governed Adaptive Model Router ─────────────────────────

export const ADAPTIVE_ROUTING_POLICIES = [
  "LOCAL_ONLY",
  "OFFLINE_ONLY",
  "PRIVACY_FIRST",
  "LOW_LATENCY",
  "LOW_COST",
  "CODE_GENERATION",
  "SCIENTIFIC_REASONING",
  "QUANTUM_RESEARCH",
  "MULTI_MODEL_VERIFICATION",
  "MAXIMUM_VERIFIED_QUALITY",
] as const

export type AdaptiveRoutingPolicy = (typeof ADAPTIVE_ROUTING_POLICIES)[number]

export interface AdaptiveRoutingInput {
  policy: AdaptiveRoutingPolicy
  taskComplexity: "low" | "medium" | "high"
  availableRamGiB: number
  availableVramMiB: number
  networkAvailable: boolean
  localOllamaReady: boolean
  androidEdgeReady: boolean
  cloudProviderAuthorized: boolean
  cloudProviderModelId?: string | null
  maxCostUsd: number
  privacyRequired: boolean
}

export interface AdaptiveRoutingReceipt {
  policy: AdaptiveRoutingPolicy
  policyVersion: "osiris.routing-policy.v2"
  selectedModel: string
  substrate: "NODE_ALPHA_ANDROID" | "NODE_BETA_WORKSTATION" | "AUTHORIZED_CLOUD" | "DETERMINISTIC_CPU"
  privacyPreserved: boolean
  authorizationVerified: boolean
  estimatedCostUsd: number
  rationale: string
}

export function evaluateAdaptiveModelRoute(input: AdaptiveRoutingInput): AdaptiveRoutingReceipt {
  const localCapable = input.localOllamaReady && input.availableRamGiB >= 12 && input.availableVramMiB >= 8000
  const strictLocal =
    input.policy === "LOCAL_ONLY" ||
    input.policy === "OFFLINE_ONLY" ||
    input.policy === "PRIVACY_FIRST" ||
    input.privacyRequired ||
    !input.networkAvailable

  // Local inference is the preferred default whenever capable or when policy/privacy forbids remote dispatch.
  if (localCapable && (strictLocal || input.policy !== "MAXIMUM_VERIFIED_QUALITY" || !input.cloudProviderAuthorized)) {
    const model =
      input.policy === "CODE_GENERATION" || input.policy === "QUANTUM_RESEARCH"
        ? "qwen2.5-coder:7b (Node Beta Local Ollama)"
        : "gemma4:e4b (Node Beta Local Ollama)"
    return {
      policy: input.policy,
      policyVersion: "osiris.routing-policy.v2",
      selectedModel: model,
      substrate: "NODE_BETA_WORKSTATION",
      privacyPreserved: true,
      authorizationVerified: true,
      estimatedCostUsd: 0,
      rationale: `Selected local workstation model (${model}) under policy ${input.policy} (RAM=${input.availableRamGiB}GiB, VRAM=${input.availableVramMiB}MiB, zero cloud cost).`,
    }
  }

  if (strictLocal && input.androidEdgeReady) {
    return {
      policy: input.policy,
      policyVersion: "osiris.routing-policy.v2",
      selectedModel: "qwen2.5-coder:7b (Node Alpha Fold 8 Termux Ollama)",
      substrate: "NODE_ALPHA_ANDROID",
      privacyPreserved: true,
      authorizationVerified: true,
      estimatedCostUsd: 0,
      rationale: `Selected Node Alpha Fold 8 on-device model under strict local/privacy policy ${input.policy}.`,
    }
  }

  if (!strictLocal && input.cloudProviderAuthorized && input.maxCostUsd > 0) {
    const cloudModel = input.cloudProviderModelId?.trim() || "codestral-latest"
    return {
      policy: input.policy,
      policyVersion: "osiris.routing-policy.v2",
      selectedModel: cloudModel,
      substrate: "AUTHORIZED_CLOUD",
      privacyPreserved: !input.privacyRequired,
      authorizationVerified: true,
      estimatedCostUsd: 0.002,
      rationale: `Routed to authorized remote model (${cloudModel}) under policy ${input.policy} within budget ($${input.maxCostUsd.toFixed(4)}).`,
    }
  }

  // Fail-closed privacy & authorization fallback: never silently downgrade privacy or bypass authorization.
  return {
    policy: input.policy,
    policyVersion: "osiris.routing-policy.v2",
    selectedModel: "osiris-deterministic-tools/1.0",
    substrate: "DETERMINISTIC_CPU",
    privacyPreserved: true,
    authorizationVerified: true,
    estimatedCostUsd: 0,
    rationale:
      "Local LLM unavailable and remote dispatch forbidden by policy/privacy/authorization; routed to local deterministic compiler/verifier engine.",
  }
}

// ── Section 6: 13-Agent Research & Engineering Council ───────────────────────

export const COUNCIL_SPECIALIST_AGENTS = [
  "Principal Architecture Agent",
  "Software Engineering Agent",
  "Quantum Circuit Synthesis Agent",
  "Quantum Error Correction Agent",
  "Mathematical Verification Agent",
  "Classical Simulation Agent",
  "Experimental Design Agent",
  "Statistical Analysis Agent",
  "Research Literature Agent",
  "Adversarial Review Agent",
  "Security and Governance Agent",
  "Publication and Reproducibility Agent",
  "Integration and Deployment Agent",
] as const

export type CouncilSpecialistAgent = (typeof COUNCIL_SPECIALIST_AGENTS)[number]

export interface CouncilAgentProposal {
  agent: CouncilSpecialistAgent
  verdict: "APPROVE" | "REJECT" | "REVISE"
  confidence: number
  rationale: string
}

export interface CouncilDeliberationResult {
  approved: boolean
  disagreementDetected: boolean
  consensusOverridesExecutableTests: false
  iterationsUsed: number
  maxIterations: number
  blockingReasons: string[]
}

export function evaluateMultiAgentCouncilVerdict(opts: {
  proposals: ReadonlyArray<CouncilAgentProposal>
  executableTestsPassed: boolean
  mathematicalProofVerified: boolean
  iterationsUsed: number
  maxIterations: number
}): CouncilDeliberationResult {
  const blockingReasons: string[] = []
  if (opts.iterationsUsed > opts.maxIterations || opts.maxIterations <= 0) {
    blockingReasons.push(`Iteration bound exceeded (${opts.iterationsUsed}/${opts.maxIterations}).`)
  }
  if (!opts.executableTestsPassed) {
    blockingReasons.push("Executable verification tests failed; LLM consensus cannot substitute for passing tests.")
  }
  if (!opts.mathematicalProofVerified) {
    blockingReasons.push("Mathematical/invariant verification failed; LLM consensus cannot override proof failures.")
  }
  const verdicts = new Set(opts.proposals.map((p) => p.verdict))
  const disagreementDetected = verdicts.size > 1
  for (const p of opts.proposals) {
    if (p.verdict === "REJECT") {
      blockingReasons.push(`${p.agent} rejected: ${p.rationale}`)
    }
  }
  return {
    approved: blockingReasons.length === 0 && opts.proposals.length > 0,
    disagreementDetected,
    consensusOverridesExecutableTests: false,
    iterationsUsed: opts.iterationsUsed,
    maxIterations: opts.maxIterations,
    blockingReasons,
  }
}

// ── Section 8: Zenodo Research Intelligence Evidence Tier Classifier ─────────

export const RESEARCH_EVIDENCE_TIERS = [
  "PEER_REVIEWED_PUBLICATION",
  "PREPRINT",
  "TECHNICAL_REPORT",
  "INDEPENDENTLY_REPRODUCED",
  "AUTHOR_REPORTED",
  "NULL_RESULT",
  "REFUTED_HYPOTHESIS",
  "UNTESTED_THEORETICAL_PROPOSAL",
] as const

export type ResearchEvidenceTier = (typeof RESEARCH_EVIDENCE_TIERS)[number]

export function classifyResearchEvidenceTier(meta: {
  peerReviewed?: boolean
  independentlyReproduced?: boolean
  refuted?: boolean
  nullResult?: boolean
  hasExperimentalData?: boolean
  isPreprint?: boolean
  isTechnicalReport?: boolean
}): {
  tier: ResearchEvidenceTier
  requiresExplicitAuthorizationForDeposit: true
} {
  let tier: ResearchEvidenceTier = "UNTESTED_THEORETICAL_PROPOSAL"
  if (meta.refuted) tier = "REFUTED_HYPOTHESIS"
  else if (meta.nullResult) tier = "NULL_RESULT"
  else if (meta.peerReviewed && meta.independentlyReproduced) tier = "INDEPENDENTLY_REPRODUCED"
  else if (meta.peerReviewed) tier = "PEER_REVIEWED_PUBLICATION"
  else if (meta.independentlyReproduced) tier = "INDEPENDENTLY_REPRODUCED"
  else if (meta.isPreprint) tier = "PREPRINT"
  else if (meta.isTechnicalReport) tier = "TECHNICAL_REPORT"
  else if (meta.hasExperimentalData) tier = "AUTHOR_REPORTED"

  return {
    tier,
    requiresExplicitAuthorizationForDeposit: true,
  }
}

// ── OSIRIS-ECHO Drift Spearman Rank Correlation & Readout Outlier Gate ───────

export function computeEchoSpearmanRankCorrelation(
  probeRanks: ReadonlyArray<number>,
  targetWorkloadRanks: ReadonlyArray<number>,
): number {
  const n = probeRanks.length
  if (n !== targetWorkloadRanks.length || n < 2) {
    throw new Error("Spearman rank correlation requires equal-length rank arrays with n >= 2.")
  }
  let sumD2 = 0
  for (let i = 0; i < n; i++) {
    const d = probeRanks[i] - targetWorkloadRanks[i]
    sumD2 += d * d
  }
  return Number((1 - (6 * sumD2) / (n * (n * n - 1))).toFixed(6))
}

export function evaluateDriftEchoDispatchGate(opts: {
  rhoEcho: number
  rhoCal: number
  qubitReadoutErrors?: Readonly<Record<number, number>>
  readoutOutlierThreshold?: number
}): {
  delta: number
  action: "DISPATCH_PAYLOAD" | "TRIGGER_REMAP_OR_REQUEUE"
  excludedOutlierQubits: number[]
} {
  const threshold = opts.readoutOutlierThreshold ?? 0.05
  const excludedOutlierQubits = Object.entries(opts.qubitReadoutErrors ?? {})
    .filter(([, err]) => err > threshold)
    .map(([q]) => Number(q))
    .sort((a, b) => a - b)

  const delta = Number((opts.rhoEcho - opts.rhoCal).toFixed(6))
  const action =
    delta > 0 && excludedOutlierQubits.length === 0 ? "DISPATCH_PAYLOAD" : "TRIGGER_REMAP_OR_REQUEUE"
  return {
    delta,
    action,
    excludedOutlierQubits,
  }
}
