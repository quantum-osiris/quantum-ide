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
