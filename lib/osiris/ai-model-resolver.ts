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
import type { VaultStore } from "./vault-store.ts"
import { compileSource, simulateSource } from "../quantum/engine.ts"
import { isBitFlipQecPrompt, synthesizeBitFlipQecProposal } from "./copilot-circuit.ts"
import { neonChatModel, type NeonSpendLedger } from "./neon-gateway.ts"
import { NEON_ADVANCED_MODEL, neonGatewaySettings, neonModel } from "./neon-models.ts"
import { resolveTenantProviderToken } from "./oauth-providers.ts"
import {
  buildCandidateChain,
  classifyIntent,
  extractActiveCircuitContext,
  maskCredentialFingerprint,
  type RouterKeyring,
  type RoutingIntent,
} from "./router.ts"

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
  provider: "anthropic" | "openai" | "mistral" | "google" | "ollama" | "gateway" | "neon"
  modelId: string
  source: "tenant_byok" | "platform_env"
  keyFingerprint?: string
  tier?: number
}

export interface CopilotModelSelection {
  provider?: "auto" | "anthropic" | "openai" | "mistral" | "google" | "ollama" | "gateway" | "neon"
  modelId?: string
}

/**
 * Resolves the live AI SDK v6 model for an organization:
 *  0. Local loopback Ollama selection (gemma4:e4b, gemma3:4b, qwen2.5-coder:7b, qwen3.5:9b, qwen3.5:4b, qwen3:8b) — permitted even when OSIRIS_NO_CLOUD=1 provided baseURL is loopback
 *  1. Tenant BYOK Anthropic / OpenAI / Mistral / Google Gemini secret from `tenant_provider_secrets`
 *  2. Server `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`
 *  3. Server `MISTRAL_API_KEY` (`codestral-latest` via OpenAI-compatible chat API)
 *  4. Server `GOOGLE_GENERATIVE_AI_API_KEY` / `GEMINI_API_KEY` (`gemini-2.5-flash` / `gemini-2.5-pro`)
 *  5. Server `AI_GATEWAY_API_KEY`
 *
 * Neon AI Gateway models are paid from the site's own credit, so they need the
 * daily-cap ledger: they resolve only when `neonSpend` is passed and Neon is asked
 * for by name here, or through the auto-router (first among server keys, after BYOK).
 */
export async function resolveCopilotModel(
  supabase: SupabaseClient | Pick<VaultStore, "secret"> | null,
  orgId?: string | null,
  selection?: CopilotModelSelection,
  neonSpend?: NeonSpendLedger,
): Promise<ResolvedCopilotModel | null> {
  const rawProvider = selection?.provider
  const requestedProvider = rawProvider === "auto" ? undefined : rawProvider
  const rawModelId = selection?.modelId?.trim()
  const requestedModelId = rawModelId === "auto" ? undefined : rawModelId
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
        keyFingerprint: maskCredentialFingerprint("ollama", `${ollamaBase}:${modelId}`),
        tier: 1,
      }
    }
  }

  // Checked before any tenant key is decrypted or any cloud provider client is built.
  if (cloudModelsDisabled(process.env)) return null

  if (requestedProvider === "neon") {
    const { settings } = neonGatewaySettings(process.env)
    const modelId = requestedModelId ?? NEON_ADVANCED_MODEL
    if (!settings || !neonSpend || !neonModel(modelId)) return null
    return {
      model: neonChatModel(modelId, settings, neonSpend),
      provider: "neon",
      modelId,
      source: "platform_env",
      keyFingerprint: maskCredentialFingerprint("neon", settings.token),
      tier: 1,
    }
  }

  if (supabase && orgId) {
    const [tenantAnthropic, tenantOpenAi, tenantMistral, tenantGoogle] = await Promise.all([
      resolveTenantProviderToken(supabase, orgId, "anthropic"),
      resolveTenantProviderToken(supabase, orgId, "openai"),
      resolveTenantProviderToken(supabase, orgId, "mistral"),
      resolveTenantProviderToken(supabase, orgId, "google"),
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
        keyFingerprint: maskCredentialFingerprint("anthropic", tenantAnthropic),
        tier: 1,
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
        keyFingerprint: maskCredentialFingerprint("openai", tenantOpenAi),
        tier: 1,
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
        keyFingerprint: maskCredentialFingerprint("mistral", tenantMistral),
        tier: 1,
      }
    }

    if (tenantGoogle && (!requestedProvider || requestedProvider === "google")) {
      const google = createOpenAI({
        baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
        apiKey: tenantGoogle,
      })
      const modelId =
        (requestedProvider === "google" && requestedModelId) ||
        process.env.OSIRIS_GOOGLE_MODEL?.trim() ||
        "gemini-2.5-flash"
      return {
        model: google.chat(modelId),
        provider: "google",
        modelId,
        source: "tenant_byok",
        keyFingerprint: maskCredentialFingerprint("google", tenantGoogle),
        tier: 1,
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
      keyFingerprint: maskCredentialFingerprint("anthropic", envAnthropic),
      tier: 1,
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
      keyFingerprint: maskCredentialFingerprint("openai", envOpenAi),
      tier: 1,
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
      keyFingerprint: maskCredentialFingerprint("mistral", envMistral),
      tier: 1,
    }
  }

  const envGoogle =
    process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() || process.env.GEMINI_API_KEY?.trim()
  if (envGoogle && (!requestedProvider || requestedProvider === "google")) {
    const google = createOpenAI({
      baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
      apiKey: envGoogle,
    })
    const modelId =
      (requestedProvider === "google" && requestedModelId) ||
      process.env.OSIRIS_GOOGLE_MODEL?.trim() ||
      "gemini-2.5-flash"
    return {
      model: google.chat(modelId),
      provider: "google",
      modelId,
      source: "platform_env",
      keyFingerprint: maskCredentialFingerprint("google", envGoogle),
      tier: 1,
    }
  }

  const envGateway = process.env.AI_GATEWAY_API_KEY?.trim()
  if (envGateway && (!requestedProvider || requestedProvider === "gateway")) {
    const modelId =
      (requestedProvider === "gateway" && requestedModelId) ||
      process.env.OSIRIS_COPILOT_MODEL?.trim() ||
      "anthropic/claude-sonnet-4.5"
    return {
      model: modelId as unknown as LanguageModel,
      provider: "gateway",
      modelId,
      source: "platform_env",
      keyFingerprint: maskCredentialFingerprint("gateway", envGateway),
      tier: 1,
    }
  }

  return null
}

/**
 * Resolves a task-aware failover chain of Copilot models for `POST /api/osiris/copilot`.
 */
export async function resolveCopilotModelChain(
  supabase: SupabaseClient | Pick<VaultStore, "secret"> | null,
  orgId?: string | null,
  opts?: {
    provider?: CopilotModelSelection["provider"]
    modelId?: string
    prompt?: string
    activeFile?: string
    activeSource?: string
    neonSpend?: NeonSpendLedger
  },
): Promise<{
  chain: ResolvedCopilotModel[]
  intent: RoutingIntent
  mode: "auto" | "pinned"
}> {
  const hasSyntaxError = opts?.activeSource?.trim()
    ? !compileSource(opts.activeSource).ok
    : false
  const circuitCtx = extractActiveCircuitContext(opts?.activeFile, opts?.activeSource, hasSyntaxError)
  const intent = classifyIntent(opts?.prompt ?? "", circuitCtx)
  const isAuto = !opts?.provider || opts.provider === "auto"
  const mode: "auto" | "pinned" = isAuto ? "auto" : "pinned"

  if (!isAuto) {
    const pinned = await resolveCopilotModel(supabase, orgId, {
      provider: opts?.provider,
      modelId: opts?.modelId,
    }, opts?.neonSpend)
    if (!pinned) return { chain: [], intent, mode }
    // Also attach healthy auto-router backups behind the pinned selection for 429/5xx resilience
    if (cloudModelsDisabled(process.env)) {
      return { chain: [pinned], intent, mode }
    }
    const autoBackups = await resolveAutoCandidates(supabase, orgId, intent, opts?.neonSpend)
    const rest = autoBackups.filter(
      (c) => !(c.provider === pinned.provider && c.modelId === pinned.modelId),
    )
    return {
      chain: [pinned, ...rest].map((m, idx) => ({ ...m, tier: idx + 1 })),
      intent,
      mode,
    }
  }

  if (cloudModelsDisabled(process.env)) {
    const localOnly = await resolveCopilotModel(supabase, orgId, {
      provider: opts?.provider,
      modelId: opts?.modelId,
    })
    return { chain: localOnly ? [localOnly] : [], intent, mode }
  }

  const chain = await resolveAutoCandidates(supabase, orgId, intent, opts?.neonSpend)
  return { chain, intent, mode }
}

async function resolveAutoCandidates(
  supabase: SupabaseClient | Pick<VaultStore, "secret"> | null,
  orgId: string | null | undefined,
  intent: RoutingIntent,
  neonSpend?: NeonSpendLedger,
): Promise<ResolvedCopilotModel[]> {
  let tenantAnthropic: string | undefined
  let tenantOpenAi: string | undefined
  let tenantMistral: string | undefined
  let tenantGoogle: string | undefined

  if (supabase && orgId) {
    ;[tenantAnthropic, tenantOpenAi, tenantMistral, tenantGoogle] = await Promise.all([
      resolveTenantProviderToken(supabase, orgId, "anthropic"),
      resolveTenantProviderToken(supabase, orgId, "openai"),
      resolveTenantProviderToken(supabase, orgId, "mistral"),
      resolveTenantProviderToken(supabase, orgId, "google"),
    ])
  }

  const envAnthropic = process.env.ANTHROPIC_API_KEY?.trim()
  const envOpenAi = process.env.OPENAI_API_KEY?.trim()
  const envMistral = process.env.MISTRAL_API_KEY?.trim()
  const envGoogle =
    process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() || process.env.GEMINI_API_KEY?.trim()
  const envGateway = process.env.AI_GATEWAY_API_KEY?.trim()
  const neon = neonGatewaySettings(process.env).settings

  const ollamaBase = getOllamaBaseUrl(process.env)
  const envOllamaModel = process.env.OSIRIS_OLLAMA_MODEL?.trim()

  const keyring: RouterKeyring = {
    ...(neon && neonSpend
      ? { neon: { token: neon.token, source: "platform_env", settings: neon, ledger: neonSpend } }
      : {}),
    ...(tenantAnthropic
      ? {
          anthropic: {
            token: tenantAnthropic,
            source: "tenant_byok",
            modelId: process.env.OSIRIS_ANTHROPIC_MODEL?.trim(),
          },
        }
      : envAnthropic
        ? {
            anthropic: {
              token: envAnthropic,
              source: "platform_env",
              modelId: process.env.OSIRIS_ANTHROPIC_MODEL?.trim(),
            },
          }
        : {}),
    ...(tenantOpenAi
      ? {
          openai: {
            token: tenantOpenAi,
            source: "tenant_byok",
            modelId: process.env.OSIRIS_OPENAI_MODEL?.trim(),
          },
        }
      : envOpenAi
        ? {
            openai: {
              token: envOpenAi,
              source: "platform_env",
              modelId: process.env.OSIRIS_OPENAI_MODEL?.trim(),
            },
          }
        : {}),
    ...(tenantMistral
      ? {
          mistral: {
            token: tenantMistral,
            source: "tenant_byok",
            modelId: process.env.OSIRIS_MISTRAL_MODEL?.trim(),
          },
        }
      : envMistral
        ? {
            mistral: {
              token: envMistral,
              source: "platform_env",
              modelId: process.env.OSIRIS_MISTRAL_MODEL?.trim(),
            },
          }
        : {}),
    ...(tenantGoogle
      ? {
          google: {
            token: tenantGoogle,
            source: "tenant_byok",
            modelId: process.env.OSIRIS_GOOGLE_MODEL?.trim(),
          },
        }
      : envGoogle
        ? {
            google: {
              token: envGoogle,
              source: "platform_env",
              modelId: process.env.OSIRIS_GOOGLE_MODEL?.trim(),
            },
          }
        : {}),
    ...(envGateway
      ? {
          gateway: {
            token: envGateway,
            source: "platform_env",
            modelId: process.env.OSIRIS_COPILOT_MODEL?.trim(),
          },
        }
      : {}),
    ...(envOllamaModel
      ? {
          ollama: {
            baseUrl: ollamaBase,
            models: [envOllamaModel],
            preferredModelId: envOllamaModel,
          },
        }
      : {}),
  }

  return buildCandidateChain({ intent, keyring }).map((spec) => ({
    model: spec.model,
    provider: spec.provider,
    modelId: spec.modelId,
    source: spec.source,
    keyFingerprint: spec.keyFingerprint,
    tier: spec.tier,
  }))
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
