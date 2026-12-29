/**
 * Pure, browser-safe L1 Task-Aware Intent Classifier & Auto-Router Target Preview.
 *
 * Zero `node:*` or provider-SDK imports so both `"use client"` UI components
 * (`osiris-copilot-panel.tsx`), server routes (`lib/osiris/router.ts`), and `node --test`
 * share identical intent classification and preference ordering.
 */
import type { DiscoveredCopilotModel } from "./capabilities.ts"
import { NEON_ADVANCED_MODEL, NEON_EVERYDAY_MODEL } from "./neon-models.ts"

export type RoutingIntent =
  | "codegen_patch"
  | "quantum_reasoning"
  | "research_synthesis"
  | "general"

export type RoutableProvider =
  | "mistral"
  | "anthropic"
  | "google"
  | "openai"
  | "ollama"
  | "gateway"
  | "neon"

export interface ActiveCircuitContext {
  activeFile?: string
  language: "dna-lang" | "openqasm3" | "unknown"
  lineCount: number
  hasSyntaxError: boolean
  hasMidCircuitFeedForward: boolean
}

export interface IntentSlot {
  provider: RoutableProvider
  defaultModelId: string
}

export const INTENT_PREFERENCE_MATRIX: Record<RoutingIntent, readonly IntentSlot[]> = {
  codegen_patch: [
    { provider: "neon", defaultModelId: NEON_ADVANCED_MODEL },
    { provider: "mistral", defaultModelId: "codestral-latest" },
    { provider: "anthropic", defaultModelId: "claude-sonnet-4-5" },
    { provider: "openai", defaultModelId: "gpt-4o" },
    { provider: "google", defaultModelId: "gemini-2.5-flash" },
    { provider: "ollama", defaultModelId: "qwen2.5-coder:7b" },
    { provider: "gateway", defaultModelId: "anthropic/claude-sonnet-4.5" },
  ],
  quantum_reasoning: [
    { provider: "neon", defaultModelId: NEON_ADVANCED_MODEL },
    { provider: "google", defaultModelId: "gemini-2.5-pro" },
    { provider: "anthropic", defaultModelId: "claude-sonnet-4-5" },
    { provider: "openai", defaultModelId: "gpt-4o" },
    { provider: "mistral", defaultModelId: "codestral-latest" },
    { provider: "ollama", defaultModelId: "gemma4:e4b" },
    { provider: "gateway", defaultModelId: "anthropic/claude-sonnet-4.5" },
  ],
  research_synthesis: [
    { provider: "neon", defaultModelId: NEON_EVERYDAY_MODEL },
    { provider: "google", defaultModelId: "gemini-2.5-flash" },
    { provider: "openai", defaultModelId: "gpt-4o" },
    { provider: "anthropic", defaultModelId: "claude-sonnet-4-5" },
    { provider: "mistral", defaultModelId: "codestral-latest" },
    { provider: "ollama", defaultModelId: "gemma4:e4b" },
    { provider: "gateway", defaultModelId: "anthropic/claude-sonnet-4.5" },
  ],
  general: [
    { provider: "neon", defaultModelId: NEON_EVERYDAY_MODEL },
    { provider: "anthropic", defaultModelId: "claude-sonnet-4-5" },
    { provider: "google", defaultModelId: "gemini-2.5-flash" },
    { provider: "openai", defaultModelId: "gpt-4o" },
    { provider: "mistral", defaultModelId: "codestral-latest" },
    { provider: "ollama", defaultModelId: "gemma4:e4b" },
    { provider: "gateway", defaultModelId: "anthropic/claude-sonnet-4.5" },
  ],
}

export function extractActiveCircuitContext(
  activeFile?: string,
  activeSource?: string,
  hasSyntaxError = false,
): ActiveCircuitContext {
  const src = activeSource ?? ""
  const lowerFile = (activeFile ?? "").toLowerCase()
  let language: ActiveCircuitContext["language"] = "unknown"
  if (lowerFile.endsWith(".dna") || /\borganism\s+[A-Za-z_]/.test(src)) {
    language = "dna-lang"
  } else if (lowerFile.endsWith(".qasm") || /OPENQASM\s+[23]/i.test(src)) {
    language = "openqasm3"
  }
  const lineCount = src ? src.split(/\r?\n/).length : 0
  const hasMidCircuitFeedForward =
    /\bmeasure\b[\s\S]{0,240}\bif\s*\(/i.test(src) ||
    /\bcleave\b[\s\S]{0,240}\bif\b/i.test(src) ||
    /\bwhen\s*\(/i.test(src)

  return {
    activeFile,
    language,
    lineCount,
    hasSyntaxError,
    hasMidCircuitFeedForward,
  }
}

/**
 * Deterministic `< 1 ms` L1 intent classifier.
 */
export function classifyIntent(prompt: string, circuit?: ActiveCircuitContext): RoutingIntent {
  const text = (prompt ?? "").trim()
  const hasExplicitCodeEdit =
    /\b(propose_patch|patch|refactor|rewrite|implement|convert|translate|fix\s+(?:the\s+)?(?:syntax|line|bug|compile|error)|synthesize|add\s+3-qubit|optimize\s+(?:its\s+|the\s+)?(?:gate|circuit|depth))\b/i.test(
      text,
    )

  if (
    !hasExplicitCodeEdit &&
    /\b(zenodo|arxiv|doi|bibtex|prior\s+art|literature|citations?|cite|papers?|related\s+research|github\s+repos(?:itories)?)\b/i.test(
      text,
    )
  ) {
    return "research_synthesis"
  }

  if (hasExplicitCodeEdit || circuit?.hasSyntaxError) {
    return "codegen_patch"
  }

  if (
    /\b(threshold|stabilizer|syndrome|pauli|clifford|fidelity|decoherence|depolariz|statevector|unitary|equivalence|eigenvalue|hamiltonian|vqe|qaoa|surface\s+code|steane|mwpm|pymatching|tesseract|heron|qccd|helios|derive|prove)\b/i.test(
      text,
    ) ||
    circuit?.hasMidCircuitFeedForward
  ) {
    return "quantum_reasoning"
  }

  return "general"
}

/**
 * Previews which concrete provider/model `OSIRIS Auto-Router` will target for a prompt and circuit
 * given the workspace's discovered `availableModels` (`tenant_byok` -> `platform_env` -> `local_ollama`).
 */
export function previewAutoRouterTarget(opts: {
  prompt: string
  availableModels: readonly DiscoveredCopilotModel[]
  activeFile?: string
  activeSource?: string
  hasSyntaxError?: boolean
}): {
  intent: RoutingIntent
  target: DiscoveredCopilotModel | null
} {
  const circuitCtx = extractActiveCircuitContext(
    opts.activeFile,
    opts.activeSource,
    Boolean(opts.hasSyntaxError),
  )
  const intent = classifyIntent(opts.prompt, circuitCtx)
  const candidates = opts.availableModels.filter((m) => m.provider !== "auto")
  if (candidates.length === 0) {
    return { intent, target: null }
  }

  const slots = INTENT_PREFERENCE_MATRIX[intent]
  for (const desiredSource of ["tenant_byok", "platform_env"] as const) {
    for (const slot of slots) {
      if (slot.provider === "ollama") continue
      const exact = candidates.find(
        (m) =>
          m.source === desiredSource &&
          m.provider === slot.provider &&
          m.modelId === slot.defaultModelId,
      )
      if (exact) return { intent, target: exact }
      const sameProvider = candidates.find(
        (m) => m.source === desiredSource && m.provider === slot.provider,
      )
      if (sameProvider) return { intent, target: sameProvider }
    }
  }

  const ollamaOrder =
    intent === "codegen_patch"
      ? ["gemma4:e4b", "qwen3.5:9b", "qwen3.5:4b", "qwen2.5-coder:7b", "qwen3:8b", "gemma3:4b"]
      : ["gemma4:e4b", "qwen3.5:9b", "qwen3.5:4b", "qwen3:8b", "qwen2.5-coder:7b", "gemma3:4b"]
  for (const preferredId of ollamaOrder) {
    const found = candidates.find((m) => m.provider === "ollama" && m.modelId === preferredId)
    if (found) return { intent, target: found }
  }
  const anyOllama = candidates.find((m) => m.provider === "ollama")
  if (anyOllama) return { intent, target: anyOllama }

  return { intent, target: candidates[0] ?? null }
}
