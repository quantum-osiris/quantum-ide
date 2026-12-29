import { NextResponse } from "next/server"
import { identityBackend, storageFailure } from "@/lib/neon/identity"
import { copilotQuery, copilotScope } from "@/lib/neon/copilot-scope"
import { StorageError } from "@/lib/neon/database"
import { vaultStore, type VaultStore } from "@/lib/osiris/vault-store"
import { cloudModelsDisabled, describeCapabilities, isLocalOllamaUrl, probeOsirisIdeApi, probeWorker } from "@/lib/osiris/capabilities"
import {
  classifyModelFamily,
  getOllamaBaseUrl,
  ollamaModelSupportsTools,
  probeOllamaModels,
  type DiscoveredCopilotModel,
} from "@/lib/osiris/ai-model-resolver"
import { NEON_MODELS, neonGatewaySettings } from "@/lib/osiris/neon-models"

export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store" }

function formatOllamaLabel(modelId: string): string {
  const lower = modelId.toLowerCase()
  if (lower === "gemma4:e4b") return "Gemma 4 E4B (Local Ollama · Tools)"
  if (lower === "gemma3:4b") return "Gemma 3 4B (Local Ollama)"
  if (lower === "qwen2.5-coder:7b") return "Qwen 2.5 Coder 7B (Local Ollama)"
  if (lower === "qwen3.5:9b") return "Qwen 3.5 9B (Local Ollama · Tools)"
  if (lower === "qwen3.5:4b") return "Qwen 3.5 4B (Local Ollama · Tools)"
  if (lower === "qwen3:8b") return "Qwen 3 8B (Local Ollama)"
  return `${modelId} (Local Ollama)`
}

/**
 * Signed-in capability report: what the workflow can actually do for the caller's organization.
 * Presence only; no secret value or prefix is ever returned. Executes nothing and calls no model.
 */
export async function GET(request: Request) {
  let store: VaultStore
  try {
    store = await vaultStore(request)
  } catch (error) {
    if (error instanceof StorageError && error.status === 401) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE })
    }
    return NextResponse.json(
      { ...describeCapabilities(process.env), error_code: "WORKSPACE_UNCONFIGURED" },
      { status: 503, headers: NO_STORE },
    )
  }

  // Both reads are limited to organizations the caller belongs to.
  let scope: Awaited<ReturnType<typeof copilotScope>> | undefined
  if (identityBackend() === "neon") {
    try {
      scope = await copilotScope(store.userId, copilotQuery(request))
    } catch (error) { return storageFailure(error) }
  }
  const orgId = scope?.orgId ?? await store.defaultOrg().catch(() => null)
  let tenantByok: { anthropic: boolean; openai: boolean; mistral?: boolean; google?: boolean } | null = null
  const noCloud = cloudModelsDisabled(process.env)
  if (orgId && !noCloud) {
    const providers = await store.providers(orgId, ["anthropic", "openai", "mistral", "google"]).catch(() => new Set<string>())
    tenantByok = {
      anthropic: providers.has("anthropic"),
      openai: providers.has("openai"),
      mistral: providers.has("mistral"),
      google: providers.has("google"),
    }
  }

  const workerUrl = process.env.OSIRIS_CLI_WORKER_URL?.trim()
  const [worker, ollama, osirisIdeApi] = await Promise.all([
    workerUrl
      ? probeWorker({ workerUrl, workerToken: process.env.OSIRIS_CLI_WORKER_TOKEN })
      : Promise.resolve(null),
    probeOllamaModels(getOllamaBaseUrl(process.env)),
    probeOsirisIdeApi(process.env),
  ])

  const report = describeCapabilities(process.env, { tenantByok, worker })
  const availableModels: DiscoveredCopilotModel[] = []
  if (!noCloud && scope && neonGatewaySettings(process.env).settings) {
    for (const model of NEON_MODELS) {
      availableModels.push({
        id: `neon:${model.id}`,
        provider: "neon",
        modelId: model.id,
        label: model.label,
        family: classifyModelFamily(model.id),
        supportsTools: true,
        source: "platform_env",
        verified: true,
      })
    }
  }
  const hasMistral = !noCloud && Boolean(process.env.MISTRAL_API_KEY?.trim() || tenantByok?.mistral)
  const mistralModelId = process.env.OSIRIS_MISTRAL_MODEL?.trim() || "codestral-latest"

  if (hasMistral) {
    const mistralSource = tenantByok?.mistral ? "tenant_byok" : "platform_env"
    availableModels.push({
      id: `mistral:${mistralModelId}`,
      provider: "mistral",
      modelId: mistralModelId,
      label: `Mistral (${mistralModelId})`,
      family: "mistral",
      supportsTools: true,
      source: mistralSource,
      verified: true,
    })
    if (mistralModelId !== "mistral-large-latest") {
      availableModels.push({
        id: "mistral:mistral-large-latest",
        provider: "mistral",
        modelId: "mistral-large-latest",
        label: "Mistral (mistral-large-latest · Reasoning)",
        family: "mistral",
        supportsTools: true,
        source: mistralSource,
        verified: true,
      })
    }
  }

  const hasGoogle =
    !noCloud &&
    Boolean(
      process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() ||
        process.env.GEMINI_API_KEY?.trim() ||
        tenantByok?.google,
    )
  if (hasGoogle) {
    const googlePrimary = process.env.OSIRIS_GOOGLE_MODEL?.trim() || "gemini-2.5-pro"
    availableModels.push({
      id: `google:${googlePrimary}`,
      provider: "google",
      modelId: googlePrimary,
      label: `Google Gemini (${googlePrimary})`,
      family: "gemini",
      supportsTools: true,
      source: tenantByok?.google ? "tenant_byok" : "platform_env",
      verified: true,
    })
    if (googlePrimary !== "gemini-2.5-flash") {
      availableModels.push({
        id: "google:gemini-2.5-flash",
        provider: "google",
        modelId: "gemini-2.5-flash",
        label: "Google Gemini (gemini-2.5-flash)",
        family: "gemini",
        supportsTools: true,
        source: tenantByok?.google ? "tenant_byok" : "platform_env",
        verified: true,
      })
    }
  }

  if (ollama.reachable && (!noCloud || isLocalOllamaUrl(ollama.baseUrl))) {
    const priorityOrder = [
      "gemma4:e4b",
      "qwen3.5:4b",
      "qwen3.5:9b",
      "qwen2.5-coder:7b",
      "qwen3:8b",
      "gemma3:4b",
    ]
    const sortedOllama = [...ollama.models].sort((a, b) => {
      const ia = priorityOrder.indexOf(a)
      const ib = priorityOrder.indexOf(b)
      if (ia !== -1 && ib !== -1) return ia - ib
      if (ia !== -1) return -1
      if (ib !== -1) return 1
      return a.localeCompare(b)
    })

    for (const modelId of sortedOllama) {
      availableModels.push({
        id: `ollama:${modelId}`,
        provider: "ollama",
        modelId,
        label: formatOllamaLabel(modelId),
        family: classifyModelFamily(modelId, "ollama"),
        supportsTools: ollamaModelSupportsTools(modelId),
        source: "local_ollama",
        verified: true,
      })
    }
  }

  if (!noCloud && Boolean(process.env.ANTHROPIC_API_KEY?.trim() || tenantByok?.anthropic)) {
    const anthropicSource = tenantByok?.anthropic ? "tenant_byok" : "platform_env"
    const primaryAnthropic = process.env.OSIRIS_ANTHROPIC_MODEL?.trim() || "claude-sonnet-4-5"
    const anthropicRoster: Array<{ modelId: string; label: string }> = [
      { modelId: primaryAnthropic, label: `Anthropic (${primaryAnthropic})` },
      ...(primaryAnthropic !== "claude-opus-4-5"
        ? [{ modelId: "claude-opus-4-5", label: "Anthropic (claude-opus-4-5 · Deep Reasoning)" }]
        : []),
    ]
    for (const entry of anthropicRoster) {
      availableModels.push({
        id: `anthropic:${entry.modelId}`,
        provider: "anthropic",
        modelId: entry.modelId,
        label: entry.label,
        family: "claude",
        supportsTools: true,
        source: anthropicSource,
        verified: true,
      })
    }
  }

  if (!noCloud && Boolean(process.env.OPENAI_API_KEY?.trim() || tenantByok?.openai)) {
    const openAiSource = tenantByok?.openai ? "tenant_byok" : "platform_env"
    const configuredOpenAi = process.env.OSIRIS_OPENAI_MODEL?.trim()
    const openAiRoster: Array<{ modelId: string; label: string }> = [
      ...(configuredOpenAi && !["gpt-4.1", "o4-mini", "o3-mini", "gpt-4o"].includes(configuredOpenAi)
        ? [{ modelId: configuredOpenAi, label: `OpenAI (${configuredOpenAi})` }]
        : []),
      { modelId: "gpt-4.1", label: "OpenAI (gpt-4.1 · Coding & Tools)" },
      { modelId: "o4-mini", label: "OpenAI (o4-mini · Fast Reasoning)" },
      { modelId: "o3-mini", label: "OpenAI (o3-mini · Reasoning)" },
      { modelId: "gpt-4o", label: "OpenAI (gpt-4o)" },
    ]
    for (const entry of openAiRoster) {
      availableModels.push({
        id: `openai:${entry.modelId}`,
        provider: "openai",
        modelId: entry.modelId,
        label: entry.label,
        family: "openai",
        supportsTools: true,
        source: openAiSource,
        verified: true,
      })
    }
  }

  if (availableModels.length > 0) {
    const anyByok = Boolean(
      tenantByok && (tenantByok.anthropic || tenantByok.openai || tenantByok.mistral || tenantByok.google),
    )
    availableModels.unshift({
      id: "auto:router",
      provider: "auto",
      modelId: "auto",
      label: "HORUS Auto-Router (Task-Aware)",
      family: "auto",
      supportsTools: true,
      source: anyByok ? "tenant_byok" : "platform_env",
      verified: true,
    })
  }

  return NextResponse.json(
    {
      orgId: orgId ?? null,
      ...(scope && { owner: scope.owner, workspaceId: scope.workspaceId, canChat: scope.canChat }),
      ...report,
      copilot: {
        ...report.copilot,
        configured: report.copilot.configured || availableModels.length > 0,
        // Provider discovery checks presence only. A live response verifies the credential.
        verified: !scope && availableModels.length > 0,
        availableModels: scope ? availableModels.map(model => ({ ...model, verified: false })) : availableModels,
      },
      ollama,
      osirisCli: {
        ideApiReachable: osirisIdeApi.reachable,
        ideApiBaseUrl: osirisIdeApi.baseUrl,
        ideApiVersion: osirisIdeApi.version,
        ideApiAuthenticated: osirisIdeApi.authenticated,
        workerReachable: worker?.reachable === true,
        workerAuthValid: worker?.authAccepted !== false,
      },
    },
    { headers: NO_STORE },
  )
}
