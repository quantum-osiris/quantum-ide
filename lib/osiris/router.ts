/**
 * OSIRIS L1 Deterministic Task-Aware Model Router & Sliding-Window Circuit Breaker.
 *
 * Implements "Models propose, code decides":
 *   - Sub-millisecond intent classification (`codegen_patch`, `quantum_reasoning`,
 *     `research_synthesis`, `general`) over user prompt + active circuit AST cues.
 *   - Masked credential fingerprinting (`provider:len<N>:<sha256_8>`, zero raw key prefixes).
 *   - Sliding-window circuit breaker (60s cooldown on 429/5xx or 2 transient failures;
 *     300s cooldown on 401/403 rejected keys).
 *   - AI SDK v6 `.chat(modelId)` instantiation across Mistral, Google Gemini, OpenAI,
 *     and Local Ollama/Edge (never hitting OpenAI's proprietary `/v1/responses` endpoint).
 *
 * Pure erasable TypeScript so `node --test` and Next.js routes import it directly.
 */
import { createHash } from "node:crypto"
import { createAnthropic } from "@ai-sdk/anthropic"
import { createOpenAI } from "@ai-sdk/openai"
import type { LanguageModel } from "ai"
import { ollamaModelSupportsTools } from "./capabilities.ts"
import { neonChatModel, type NeonSpendLedger } from "./neon-gateway.ts"
import type { NeonGatewaySettings } from "./neon-models.ts"
import {
  INTENT_PREFERENCE_MATRIX,
  classifyIntent,
  extractActiveCircuitContext,
  type ActiveCircuitContext,
  type RoutableProvider,
  type RoutingIntent,
} from "./router-preview.ts"

export {
  INTENT_PREFERENCE_MATRIX,
  classifyIntent,
  extractActiveCircuitContext,
  type ActiveCircuitContext,
  type RoutableProvider,
  type RoutingIntent,
}

export interface ProviderCredentialEntry {
  token: string
  source: "tenant_byok" | "platform_env"
  modelId?: string
}

export interface RouterKeyring {
  anthropic?: ProviderCredentialEntry
  openai?: ProviderCredentialEntry
  mistral?: ProviderCredentialEntry
  google?: ProviderCredentialEntry
  gateway?: ProviderCredentialEntry
  neon?: ProviderCredentialEntry & { settings: NeonGatewaySettings; ledger: NeonSpendLedger }
  ollama?: {
    baseUrl: string
    models: string[]
    preferredModelId?: string
  }
}

export interface CandidateModelSpec {
  model: LanguageModel
  provider: RoutableProvider
  modelId: string
  source: "tenant_byok" | "platform_env"
  keyFingerprint: string
  tier: number
  supportsTools: boolean
}

export interface RouteTraceTelemetry {
  intent: RoutingIntent
  mode: "auto" | "pinned"
  selectedProvider: string
  selectedModel: string
  source: string
  tier: number
  fallbackCount: number
  attemptedChain: string[]
}

interface BreakerEntry {
  failureTimestampsMs: number[]
  openUntilMs: number
  lastStatus: number | null
}

const TRANSIENT_WINDOW_MS = 60_000
const TRANSIENT_COOLDOWN_MS = 60_000
const AUTH_COOLDOWN_MS = 300_000

const breakerState = new Map<string, BreakerEntry>()

export function maskCredentialFingerprint(provider: string, secret: string): string {
  const digest8 = createHash("sha256").update(secret, "utf8").digest("hex").slice(0, 8)
  return `${provider}:len${secret.length}:${digest8}`
}

function extractErrorStatus(errOrStatus: unknown): { status: number | null; text: string } {
  if (typeof errOrStatus === "number") {
    return { status: errOrStatus, text: `HTTP ${errOrStatus}` }
  }
  if (typeof errOrStatus === "string") {
    const m = errOrStatus.match(/\b(401|403|429|5\d\d)\b/)
    return { status: m ? Number(m[1]) : null, text: errOrStatus }
  }
  const queue: unknown[] = [errOrStatus]
  const visited = new Set<object>()
  const msgs: string[] = []
  let status: number | null = null

  while (queue.length > 0 && visited.size < 16) {
    const cur = queue.shift()
    if (!cur || typeof cur !== "object" || visited.has(cur)) continue
    visited.add(cur)
    const rec = cur as Record<string, unknown>
    if (status === null) {
      if (typeof rec.statusCode === "number") status = rec.statusCode
      else if (typeof rec.status === "number") status = rec.status
    }
    if (typeof rec.message === "string") msgs.push(rec.message)
    if (typeof rec.responseBody === "string") msgs.push(rec.responseBody)
    if (rec.lastError) queue.push(rec.lastError)
    if (rec.cause) queue.push(rec.cause)
    if (Array.isArray(rec.errors)) queue.push(...rec.errors)
  }
  const combined = msgs.join(" ")
  if (status === null) {
    const m = combined.match(/\bHTTP\s+(401|403|429|5\d\d)\b/i)
    if (m) status = Number(m[1])
  }
  return { status, text: combined }
}

export function isCircuitOpen(fingerprint: string, nowMs: number = Date.now()): boolean {
  const entry = breakerState.get(fingerprint)
  if (!entry) return false
  if (entry.openUntilMs > nowMs) return true
  return false
}

export function recordProviderFailure(
  fingerprint: string,
  errOrStatus: unknown,
  nowMs: number = Date.now(),
): { tripped: boolean; cooldownMs: number; status: number | null } {
  const { status, text } = extractErrorStatus(errOrStatus)
  const existing = breakerState.get(fingerprint) ?? {
    failureTimestampsMs: [],
    openUntilMs: 0,
    lastStatus: null,
  }

  const recent = existing.failureTimestampsMs.filter((t) => nowMs - t <= TRANSIENT_WINDOW_MS)
  recent.push(nowMs)

  const isAuthFailure =
    status === 401 ||
    status === 403 ||
    /invalid api key|unauthorized|authentication|api key not valid|forbidden/i.test(text)
  const isImmediateTransient =
    status === 429 ||
    (status !== null && status >= 500) ||
    /rate[-\s]?limit|quota|overloaded|service unavailable/i.test(text)

  let cooldownMs = 0
  if (isAuthFailure) {
    cooldownMs = AUTH_COOLDOWN_MS
  } else if (isImmediateTransient || recent.length >= 2) {
    cooldownMs = TRANSIENT_COOLDOWN_MS
  }

  const openUntilMs = cooldownMs > 0 ? Math.max(existing.openUntilMs, nowMs + cooldownMs) : existing.openUntilMs
  breakerState.set(fingerprint, {
    failureTimestampsMs: recent,
    openUntilMs,
    lastStatus: status,
  })

  return { tripped: openUntilMs > nowMs, cooldownMs, status }
}

export function recordProviderSuccess(fingerprint: string): void {
  breakerState.delete(fingerprint)
}

export function resetCircuitBreakersForTests(): void {
  breakerState.clear()
}

export function instantiateProviderChatModel(opts: {
  /** Neon models are built with their spend ledger by neonChatModel instead. */
  provider: Exclude<RoutableProvider, "neon">
  modelId: string
  token: string
  baseUrl?: string
}): LanguageModel {
  switch (opts.provider) {
    case "anthropic": {
      const anthropic = createAnthropic({ apiKey: opts.token })
      return anthropic(opts.modelId)
    }
    case "mistral": {
      const mistral = createOpenAI({
        baseURL: opts.baseUrl ?? "https://api.mistral.ai/v1",
        apiKey: opts.token,
      })
      return mistral.chat(opts.modelId)
    }
    case "google": {
      const google = createOpenAI({
        baseURL: opts.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta/openai/",
        apiKey: opts.token,
      })
      return google.chat(opts.modelId)
    }
    case "openai": {
      const openai = createOpenAI({
        ...(opts.baseUrl ? { baseURL: opts.baseUrl } : {}),
        apiKey: opts.token,
      })
      return openai.chat(opts.modelId)
    }
    case "ollama": {
      const cleanBase = (opts.baseUrl ?? "http://127.0.0.1:11434").replace(/\/+$/, "")
      const ollama = createOpenAI({
        baseURL: `${cleanBase}/v1`,
        apiKey: "ollama",
      })
      return ollama.chat(opts.modelId)
    }
    case "gateway": {
      return opts.modelId as unknown as LanguageModel
    }
  }
}

function selectBestOllamaModel(models: readonly string[], intent: RoutingIntent, preferred?: string): string | null {
  if (preferred?.trim()) return preferred.trim()
  if (models.length === 0) return null
  const order =
    intent === "codegen_patch"
      ? ["gemma4:e4b", "qwen3.5:9b", "qwen3.5:4b", "qwen2.5-coder:7b", "qwen3:8b", "gemma3:4b"]
      : ["gemma4:e4b", "qwen3.5:9b", "qwen3.5:4b", "qwen3:8b", "qwen2.5-coder:7b", "gemma3:4b"]
  for (const candidate of order) {
    if (models.includes(candidate)) return candidate
  }
  return models[0] ?? null
}

/**
 * Builds the ordered candidate chain for a turn:
 *   1. Tenant BYOK credentials ordered by `INTENT_PREFERENCE_MATRIX[intent]`
 *   2. Platform env credentials ordered by `INTENT_PREFERENCE_MATRIX[intent]`
 *   3. Local Ollama / Edge fallback when reachable
 * Any candidate with an open circuit breaker is demoted behind all healthy candidates.
 */
export function buildCandidateChain(opts: {
  intent: RoutingIntent
  keyring: RouterKeyring
  nowMs?: number
}): CandidateModelSpec[] {
  const nowMs = opts.nowMs ?? Date.now()
  const slots = INTENT_PREFERENCE_MATRIX[opts.intent]
  const rawSpecs: Array<Omit<CandidateModelSpec, "tier"> & { open: boolean }> = []

  for (const desiredSource of ["tenant_byok", "platform_env"] as const) {
    for (const slot of slots) {
      if (slot.provider === "ollama") continue
      const cred = opts.keyring[slot.provider]
      if (!cred?.token?.trim() || cred.source !== desiredSource) continue
      const modelId = cred.modelId?.trim() || slot.defaultModelId
      const fp = maskCredentialFingerprint(slot.provider, cred.token.trim())
      rawSpecs.push({
        model:
          slot.provider === "neon"
            ? neonChatModel(modelId, opts.keyring.neon!.settings, opts.keyring.neon!.ledger)
            : instantiateProviderChatModel({
                provider: slot.provider,
                modelId,
                token: cred.token.trim(),
              }),
        provider: slot.provider,
        modelId,
        source: cred.source,
        keyFingerprint: fp,
        supportsTools: true,
        open: isCircuitOpen(fp, nowMs),
      })
    }
  }

  if (opts.keyring.ollama) {
    const chosenOllama = selectBestOllamaModel(
      opts.keyring.ollama.models,
      opts.intent,
      opts.keyring.ollama.preferredModelId,
    )
    if (chosenOllama) {
      const fp = maskCredentialFingerprint("ollama", `${opts.keyring.ollama.baseUrl}:${chosenOllama}`)
      rawSpecs.push({
        model: instantiateProviderChatModel({
          provider: "ollama",
          modelId: chosenOllama,
          token: "ollama",
          baseUrl: opts.keyring.ollama.baseUrl,
        }),
        provider: "ollama",
        modelId: chosenOllama,
        source: "platform_env",
        keyFingerprint: fp,
        supportsTools: ollamaModelSupportsTools(chosenOllama),
        open: isCircuitOpen(fp, nowMs),
      })
    }
  }

  const healthy = rawSpecs.filter((s) => !s.open)
  const tripped = rawSpecs.filter((s) => s.open)
  const ordered = healthy.length > 0 ? [...healthy, ...tripped] : tripped

  return ordered.map((spec, idx) => ({
    model: spec.model,
    provider: spec.provider,
    modelId: spec.modelId,
    source: spec.source,
    keyFingerprint: spec.keyFingerprint,
    supportsTools: spec.supportsTools,
    tier: idx + 1,
  }))
}

/** Terminal requests use our CPU only. Never consult the billable provider keyring. */
export function routeFreeAssist(prompt: string, file: { path: string; content: string } | null) {
  const intent = classifyIntent(prompt, extractActiveCircuitContext(file?.path, file?.content))
  const key = "terminal:cpu"
  return { intent, key, available: !isCircuitOpen(key) }
}
