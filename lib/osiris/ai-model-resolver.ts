import "server-only"
import { cloudModelsDisabled } from "@/lib/osiris/capabilities"

import { createAnthropic } from "@ai-sdk/anthropic"
import { createOpenAI } from "@ai-sdk/openai"
import type { LanguageModel } from "ai"
import type { SupabaseClient } from "@supabase/supabase-js"
import { compileSource, simulateSource } from "@/lib/quantum/engine"
import { resolveTenantProviderToken } from "./oauth-providers"

export interface ResolvedCopilotModel {
  model: LanguageModel
  provider: "anthropic" | "openai" | "mistral" | "gateway"
  modelId: string
  source: "tenant_byok" | "platform_env"
}

/**
 * Resolves the live AI SDK v6 model for an organization:
 *  1. Tenant BYOK Anthropic / OpenAI secret from `tenant_provider_secrets`
 *  2. Server `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`
 *  3. Server `MISTRAL_API_KEY` (`codestral-latest` via OpenAI-compatible chat API)
 *  4. Server `AI_GATEWAY_API_KEY`
 */
export async function resolveCopilotModel(
  supabase: SupabaseClient | null,
  orgId?: string | null,
): Promise<ResolvedCopilotModel | null> {
  // Checked first, before any tenant key is decrypted or any provider client is built.
  if (cloudModelsDisabled(process.env)) return null
  if (supabase && orgId) {
    const [tenantAnthropic, tenantOpenAi] = await Promise.all([
      resolveTenantProviderToken(supabase, orgId, "anthropic"),
      resolveTenantProviderToken(supabase, orgId, "openai"),
    ])

    if (tenantAnthropic) {
      const anthropic = createAnthropic({ apiKey: tenantAnthropic })
      const modelId = process.env.OSIRIS_ANTHROPIC_MODEL?.trim() || "claude-sonnet-4-5"
      return {
        model: anthropic(modelId),
        provider: "anthropic",
        modelId,
        source: "tenant_byok",
      }
    }

    if (tenantOpenAi) {
      const openai = createOpenAI({ apiKey: tenantOpenAi })
      const modelId = process.env.OSIRIS_OPENAI_MODEL?.trim() || "gpt-4o"
      return {
        model: openai.chat(modelId),
        provider: "openai",
        modelId,
        source: "tenant_byok",
      }
    }
  }

  const envAnthropic = process.env.ANTHROPIC_API_KEY?.trim()
  if (envAnthropic) {
    const anthropic = createAnthropic({ apiKey: envAnthropic })
    const modelId = process.env.OSIRIS_ANTHROPIC_MODEL?.trim() || "claude-sonnet-4-5"
    return {
      model: anthropic(modelId),
      provider: "anthropic",
      modelId,
      source: "platform_env",
    }
  }

  const envOpenAi = process.env.OPENAI_API_KEY?.trim()
  if (envOpenAi) {
    const openai = createOpenAI({ apiKey: envOpenAi })
    const modelId = process.env.OSIRIS_OPENAI_MODEL?.trim() || "gpt-4o"
    return {
      model: openai.chat(modelId),
      provider: "openai",
      modelId,
      source: "platform_env",
    }
  }

  const envMistral = process.env.MISTRAL_API_KEY?.trim()
  if (envMistral) {
    const mistral = createOpenAI({
      baseURL: "https://api.mistral.ai/v1",
      apiKey: envMistral,
    })
    const modelId = process.env.OSIRIS_MISTRAL_MODEL?.trim() || "codestral-latest"
    return {
      model: mistral.chat(modelId),
      provider: "mistral",
      modelId,
      source: "platform_env",
    }
  }

  const envGateway = process.env.AI_GATEWAY_API_KEY?.trim()
  if (envGateway) {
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

export function buildDeterministicCopilotFallback(opts: {
  prompt: string
  activeFile?: string
  activeSource?: string
}): string {
  const fileLabel = opts.activeFile || "active_circuit"
  const src = (opts.activeSource ?? "").trim()
  if (!src) {
    return [
      FALLBACK_BANNER,
      "",
      "Open a DNA-Lang or OpenQASM 3.0 circuit in the editor to run deterministic compilation, gate-depth analysis, and statevector/noise simulation.",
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
  ].join("\n")
}
