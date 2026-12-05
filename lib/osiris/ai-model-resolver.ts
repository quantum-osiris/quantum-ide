import "server-only"
import {
  classifyModelFamily,
  cloudModelsDisabled,
  getOllamaBaseUrl,
  isLocalOllamaUrl,
  ollamaModelSupportsTools,
  probeOllamaModels,
  type DiscoveredCopilotModel,
} from "./capabilities.ts"

import { createAnthropic } from "@ai-sdk/anthropic"
import { createOpenAI } from "@ai-sdk/openai"
import type { LanguageModel } from "ai"
import type { SupabaseClient } from "@supabase/supabase-js"
import { compileSource, simulateSource } from "../quantum/engine.ts"
import { isBitFlipQecPrompt, synthesizeBitFlipQecProposal } from "./copilot-circuit.ts"
import { resolveTenantProviderToken } from "./oauth-providers.ts"

export {
  classifyModelFamily,
  getOllamaBaseUrl,
  isLocalOllamaUrl,
  ollamaModelSupportsTools,
  probeOllamaModels,
  type DiscoveredCopilotModel,
}

export interface ResolvedCopilotModel {
  model: LanguageModel
  provider: "anthropic" | "openai" | "mistral" | "ollama" | "gateway"
  modelId: string
  source: "tenant_byok" | "platform_env"
}

export interface CopilotModelSelection {
  provider?: "anthropic" | "openai" | "mistral" | "ollama" | "gateway"
  modelId?: string
}

/**
 * Resolves the live AI SDK v6 model for an organization:
 *  0. Local loopback Ollama selection (gemma4:e4b, gemma3:4b, qwen2.5-coder:7b, qwen3.5:9b, qwen3.5:4b, qwen3:8b) — permitted even when OSIRIS_NO_CLOUD=1 provided baseURL is loopback
 *  1. Tenant BYOK Anthropic / OpenAI / Mistral secret from `tenant_provider_secrets`
 *  2. Server `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`
 *  3. Server `MISTRAL_API_KEY` (`codestral-latest` via OpenAI-compatible chat API)
 *  4. Server `AI_GATEWAY_API_KEY`
 */
export async function resolveCopilotModel(
  supabase: SupabaseClient | null,
  orgId?: string | null,
  selection?: CopilotModelSelection,
): Promise<ResolvedCopilotModel | null> {
  const requestedProvider = selection?.provider
  const requestedModelId = selection?.modelId?.trim()
  const noCloud = cloudModelsDisabled(process.env)

  if (
    requestedProvider === "ollama" ||
    (requestedModelId && /^(gemma|qwen)/i.test(requestedModelId)) ||
    (noCloud && !requestedProvider && Boolean(process.env.OSIRIS_OLLAMA_MODEL?.trim()))
  ) {
    const ollamaBase = getOllamaBaseUrl(process.env)
    if (!noCloud || isLocalOllamaUrl(ollamaBase)) {
      const modelId = requestedModelId || process.env.OSIRIS_OLLAMA_MODEL?.trim() || "gemma4:e4b"
      const ollama = createOpenAI({
        baseURL: `${ollamaBase}/v1`,
        apiKey: "ollama",
      })
      return {
        model: ollama.chat(modelId),
        provider: "ollama",
        modelId,
        source: "platform_env",
      }
    }
  }

  // Checked before any tenant key is decrypted or any cloud provider client is built.
  if (cloudModelsDisabled(process.env)) return null

  if (supabase && orgId) {
    const [tenantAnthropic, tenantOpenAi, tenantMistral] = await Promise.all([
      resolveTenantProviderToken(supabase, orgId, "anthropic"),
      resolveTenantProviderToken(supabase, orgId, "openai"),
      resolveTenantProviderToken(supabase, orgId, "mistral"),
    ])

    if (tenantAnthropic && (!requestedProvider || requestedProvider === "anthropic")) {
      const anthropic = createAnthropic({ apiKey: tenantAnthropic })
      const modelId =
        (requestedProvider === "anthropic" && requestedModelId) ||
        process.env.OSIRIS_ANTHROPIC_MODEL?.trim() ||
        "claude-sonnet-4-5"
      return {
        model: anthropic(modelId),
        provider: "anthropic",
        modelId,
        source: "tenant_byok",
      }
    }

    if (tenantOpenAi && (!requestedProvider || requestedProvider === "openai")) {
      const openai = createOpenAI({ apiKey: tenantOpenAi })
      const modelId =
        (requestedProvider === "openai" && requestedModelId) ||
        process.env.OSIRIS_OPENAI_MODEL?.trim() ||
        "gpt-4o"
      return {
        model: openai.chat(modelId),
        provider: "openai",
        modelId,
        source: "tenant_byok",
      }
    }

    if (tenantMistral && (!requestedProvider || requestedProvider === "mistral")) {
      const mistral = createOpenAI({
        baseURL: "https://api.mistral.ai/v1",
        apiKey: tenantMistral,
      })
      const modelId =
        (requestedProvider === "mistral" && requestedModelId) ||
        process.env.OSIRIS_MISTRAL_MODEL?.trim() ||
        "codestral-latest"
      return {
        model: mistral.chat(modelId),
        provider: "mistral",
        modelId,
        source: "tenant_byok",
      }
    }
  }

  const envAnthropic = process.env.ANTHROPIC_API_KEY?.trim()
  if (envAnthropic && (!requestedProvider || requestedProvider === "anthropic")) {
    const anthropic = createAnthropic({ apiKey: envAnthropic })
    const modelId =
      (requestedProvider === "anthropic" && requestedModelId) ||
      process.env.OSIRIS_ANTHROPIC_MODEL?.trim() ||
      "claude-sonnet-4-5"
    return {
      model: anthropic(modelId),
      provider: "anthropic",
      modelId,
      source: "platform_env",
    }
  }

  const envOpenAi = process.env.OPENAI_API_KEY?.trim()
  if (envOpenAi && (!requestedProvider || requestedProvider === "openai")) {
    const openai = createOpenAI({ apiKey: envOpenAi })
    const modelId =
      (requestedProvider === "openai" && requestedModelId) ||
      process.env.OSIRIS_OPENAI_MODEL?.trim() ||
      "gpt-4o"
    return {
      model: openai.chat(modelId),
      provider: "openai",
      modelId,
      source: "platform_env",
    }
  }

  const envMistral = process.env.MISTRAL_API_KEY?.trim()
  if (envMistral && (!requestedProvider || requestedProvider === "mistral")) {
    const mistral = createOpenAI({
      baseURL: "https://api.mistral.ai/v1",
      apiKey: envMistral,
    })
    const modelId =
      (requestedProvider === "mistral" && requestedModelId) ||
      process.env.OSIRIS_MISTRAL_MODEL?.trim() ||
      "codestral-latest"
    return {
      model: mistral.chat(modelId),
      provider: "mistral",
      modelId,
      source: "platform_env",
    }
  }

  const envGateway = process.env.AI_GATEWAY_API_KEY?.trim()
  if (envGateway && (!requestedProvider || requestedProvider === "gateway")) {
    const modelId = process.env.OSIRIS_COPILOT_MODEL?.trim() || "anthropic/claude-sonnet-4.5"
    return {
      model: modelId as unknown as LanguageModel,
      provider: "gateway",
      modelId,
      source: "platform_env",
    }
  }

  return null
}

/**
 * Deterministic reply used ONLY when no language model is configured for the
 * workspace. It opens with FALLBACK_BANNER so it is never mistaken for a model
 * answer; provider errors are reported as errors instead (describeProviderError).
 */
/** First line of every fallback reply, so it can never be mistaken for a model answer. */
export const FALLBACK_BANNER =
  "> **No language model answered this turn.** None is configured for this workspace, so this reply was produced by the deterministic in-browser engine. Add an Anthropic or OpenAI key in **Integrations** to enable Copilot."

function buildBitFlipFallbackBody(opts: {
  prompt: string
  activeFile?: string
  src: string
}): string[] {
  const qec = synthesizeBitFlipQecProposal(opts.src || undefined, opts.activeFile || "bitflip_qec.qasm", {
    prompt: opts.prompt,
    noiseModel: "depolarizing",
    shots: 1024,
    seed: 1337,
  })
  const topNoisy = qec.noisyTopOutcomes
    .slice(0, 4)
    .map(
      (o) =>
        `- \`|${o.bitstring}⟩\` (syndrome=\`${o.bitstring.slice(0, 2)}\`, data=\`${o.bitstring.slice(-3)}\`): **${o.count}** / ${qec.shots} (${(o.observedProb * 100).toFixed(1)}%)`,
    )
    .join("\n")
  return [
    "",
    `**[OSIRIS Deterministic 3-Qubit Bit-Flip QEC · \`${qec.filePath}\` · SIMULATED (\`hardware=false\`)]**`,
    "",
    `- **Logical State:** \`|${qec.logicalState}_L⟩\` · **Qubits:** ${qec.metrics.numQubits} (3 data + 2 syndrome ancillas) · **Depth:** ${qec.metrics.depth} · **2Q Gates:** ${qec.metrics.twoQubitGates} · **3Q (Toffoli) Gates:** ${qec.metrics.threeQubitGates}`,
    `- **Depolarizing Noise Config:** \`${qec.effectiveNoise}\` (\`shots=${qec.shots}\`, \`seed=${qec.seed}\`)`,
    `- **Codespace Survival Rate:** **${(qec.codespaceSurvivalRate * 100).toFixed(2)}%** · **Majority-Vote Logical Error:** **${(qec.majorityVoteLogicalErrorRate * 100).toFixed(2)}%**`,
    `- **Single-Flip Recovery Check (ideal + injected X on q0, q1, q2):** ${qec.singleFlipInjectionChecks.map((c) => `X_q${c.flippedQubit} -> syndrome \`${c.expectedSyndromeMsb}\` (${(c.recoveredRate * 100).toFixed(0)}% recovered)`).join(", ")}`,
    `- **Receipt SHA-256:** \`${(qec.noisyReceiptSha256 ?? "").slice(0, 24)}…\``,
    `- **Top Depolarizing Outcomes (\`q[4]q[3]_q[2]q[1]q[0]\`):**`,
    topNoisy,
    "",
    `**Synthesized ${qec.language === "dna-lang" ? "DNA-Lang v0.4" : "OpenQASM 3.0"} Circuit:**`,
    `\`\`\`${qec.language === "dna-lang" ? "dna" : "qasm"}`,
    qec.source,
    "```",
  ]
}

export function buildDeterministicCopilotFallback(opts: {
  prompt: string
  activeFile?: string
  activeSource?: string
}): string {
  const fileLabel = opts.activeFile || "active_circuit"
  const src = (opts.activeSource ?? "").trim()
  const qecExtra = isBitFlipQecPrompt(opts.prompt)
    ? buildBitFlipFallbackBody({ prompt: opts.prompt, activeFile: opts.activeFile, src })
    : []

  if (!src) {
    return [
      FALLBACK_BANNER,
      ...(qecExtra.length > 0
        ? qecExtra
        : [
            "",
            "Open a DNA-Lang or OpenQASM 3.0 circuit in the editor to run deterministic compilation, gate-depth analysis, and statevector/noise simulation.",
          ]),
    ].join("\n")
  }

  const compiled = compileSource(src)
  if (!compiled.ok) {
    const errs = compiled.diagnostics.map((d) => `- Line ${d.line}: ${d.message}`).join("\n")
    return [
      FALLBACK_BANNER,
      "",
      `**[OSIRIS Local Compiler Analysis · \`${fileLabel}\`]**`,
      "",
      "Compilation reported the following syntax diagnostics:",
      errs || "- Unable to parse circuit source.",
      "",
      "Fix the syntax lines above and re-run **Compile** or **Run Simulation**.",
    ].join("\n")
  }

  const sim = simulateSource(src, {
    shots: 1024,
    seed: 20261121,
    noise: opts.prompt.toLowerCase().includes("noise")
      ? { depolarizing1Q: 0.001, depolarizing2Q: 0.006, readoutError: 0.01 }
      : { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 },
  })

  const top = sim.topOutcomes
    .slice(0, 4)
    .map((o) => `- \`|${o.bitstring}⟩\`: **${o.count}** / ${sim.shots} (${(o.observedProb * 100).toFixed(1)}%)`)
    .join("\n")

  return [
    FALLBACK_BANNER,
    "",
    `**[OSIRIS Local Circuit Analysis · \`${fileLabel}\` · SIMULATED (\`hardware=false\`)]**`,
    "",
    `- **Qubits:** ${compiled.numQubits} · **Circuit Depth:** ${compiled.metrics.depth} · **2Q Gates:** ${compiled.metrics.twoQubitGates} · **Total Ops:** ${compiled.gates.length}`,
    `- **Source SHA-256:** \`${compiled.sourceSha256.slice(0, 24)}…\``,
    `- **Top Measurement Outcomes (${sim.shots} shots, little-endian \`q[n-1]…q[0]\`):**`,
    top,
    "",
    "**Lowered OpenQASM 3.0:**",
    "```qasm",
    compiled.openqasm3.trim(),
    "```",
    ...qecExtra,
  ].join("\n")
}
