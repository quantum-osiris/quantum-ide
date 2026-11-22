/**
 * Capability diagnostics for the authenticated IDE workflow
 * (workspace store -> Copilot model -> CLI executor).
 *
 * Reports PRESENCE only: never a secret value, never a prefix of one.
 * Each capability is reported at the strongest level this code can actually establish:
 *   source_supported  the code path exists
 *   configured        the settings it needs are present
 *   reachable         a live, unauthenticated-cost probe answered (worker only)
 * "Tested" is never claimed here: only a real model turn or a real worker run establishes that,
 * and those are recorded by the run itself (cli_runs / response headers), not by this report.
 *
 * Erasable TypeScript only, so `node --test` can import it directly.
 */

export type PlatformCopilotProvider = "anthropic" | "openai" | "mistral" | "gateway"
export type CopilotSource = "tenant_byok" | "platform_env" | "deterministic_fallback"
export type CliExecutor = "osiris_cli_worker" | "in_process_typescript_engine"

type Env = Record<string, string | undefined>

const present = (env: Env, key: string) => Boolean(env[key]?.trim())

/**
 * OSIRIS_NO_CLOUD=1 (or true/yes): no model provider may be called, whatever keys are present in the
 * environment or in tenant BYOK storage. Used for local and CI runs that must not make paid calls.
 */
export function cloudModelsDisabled(env: Env): boolean {
  return /^(1|true|yes)$/i.test(env.OSIRIS_NO_CLOUD?.trim() ?? "")
}

/** Same precedence as resolveCopilotModel's server-env branch (after tenant BYOK). */
export function platformCopilotProvider(env: Env): PlatformCopilotProvider | null {
  if (cloudModelsDisabled(env)) return null
  if (present(env, "ANTHROPIC_API_KEY")) return "anthropic"
  if (present(env, "OPENAI_API_KEY")) return "openai"
  if (present(env, "MISTRAL_API_KEY")) return "mistral"
  if (present(env, "AI_GATEWAY_API_KEY")) return "gateway"
  return null
}

export function workspaceStoreConfigured(env: Env): boolean {
  return present(env, "OSIRIS_WORKSPACE_SUPABASE_URL") &&
    Boolean(env.OSIRIS_WORKSPACE_SUPABASE_PUBLISHABLE_KEY?.trim().startsWith("sb_publishable_"))
}

export interface WorkerProbe {
  reachable: boolean
  authAccepted: boolean | null
  httpStatus: number | null
  error: string | null
}

/**
 * GET <worker>/v1/health with the configured token. Costs nothing and executes nothing.
 * 401/403 => reachable but the token was rejected.
 */
export async function probeWorker(opts: {
  workerUrl: string
  workerToken?: string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): Promise<WorkerProbe> {
  const fetchImpl = opts.fetchImpl ?? fetch
  const headers: Record<string, string> = { Accept: "application/json" }
  if (opts.workerToken?.trim()) headers.Authorization = `Bearer ${opts.workerToken.trim()}`
  try {
    const res = await fetchImpl(`${opts.workerUrl.replace(/\/$/, "")}/v1/health`, {
      method: "GET",
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(opts.timeoutMs ?? 3000),
    })
    if (res.status === 401 || res.status === 403) {
      return { reachable: true, authAccepted: false, httpStatus: res.status, error: "worker rejected the token" }
    }
    if (!res.ok) return { reachable: true, authAccepted: null, httpStatus: res.status, error: `HTTP ${res.status}` }
    return { reachable: true, authAccepted: true, httpStatus: res.status, error: null }
  } catch (err) {
    return { reachable: false, authAccepted: null, httpStatus: null, error: err instanceof Error ? err.message : "unreachable" }
  }
}

export interface CapabilityReport {
  workspaceStore: { sourceSupported: true; configured: boolean }
  copilot: {
    sourceSupported: true
    configured: boolean
    expectedSource: CopilotSource
    platformProvider: PlatformCopilotProvider | null
    tenantByok: { anthropic: boolean; openai: boolean } | null
    note: string
  }
  cliExecutor: {
    executor: CliExecutor
    workerUrlConfigured: boolean
    workerTokenConfigured: boolean
    worker: WorkerProbe | null
    note: string
  }
  actions: string[]
}

export function describeCapabilities(
  env: Env,
  opts: { tenantByok?: { anthropic: boolean; openai: boolean } | null; worker?: WorkerProbe | null } = {},
): CapabilityReport {
  const noCloud = cloudModelsDisabled(env)
  const tenant = noCloud ? null : opts.tenantByok ?? null
  const platform = platformCopilotProvider(env)
  const expectedSource: CopilotSource =
    tenant && (tenant.anthropic || tenant.openai) ? "tenant_byok" : platform ? "platform_env" : "deterministic_fallback"
  const storeOk = workspaceStoreConfigured(env)
  const workerUrl = present(env, "OSIRIS_CLI_WORKER_URL")
  const workerToken = present(env, "OSIRIS_CLI_WORKER_TOKEN")
  const worker = opts.worker ?? null

  const actions: string[] = []
  if (!storeOk) actions.push("Set OSIRIS_WORKSPACE_SUPABASE_URL and an sb_publishable_ OSIRIS_WORKSPACE_SUPABASE_PUBLISHABLE_KEY.")
  if (noCloud) {
    actions.push("OSIRIS_NO_CLOUD is set: no model provider will be called; Copilot replies come from the labelled local fallback.")
  } else if (expectedSource === "deterministic_fallback") {
    actions.push("No language model is configured: add an Anthropic or OpenAI key in Integrations, or set a provider key on the server.")
  }
  if (!workerUrl) {
    actions.push("OSIRIS_CLI_WORKER_URL is unset: compile/sim/inspect run in the in-process TypeScript engine, not osiris-cli; other commands are refused.")
  } else if (worker && !worker.reachable) {
    actions.push(`The CLI worker is configured but unreachable (${worker.error ?? "no response"}).`)
  } else if (worker && worker.authAccepted === false) {
    actions.push("The CLI worker rejected OSIRIS_CLI_WORKER_TOKEN; the IDE and worker tokens differ.")
  }

  return {
    workspaceStore: { sourceSupported: true, configured: storeOk },
    copilot: {
      sourceSupported: true,
      configured: expectedSource !== "deterministic_fallback",
      expectedSource,
      platformProvider: platform,
      tenantByok: tenant,
      note: "Configured is not verified: a provider can still reject the key. Each reply carries X-OSIRIS-Copilot-Source.",
    },
    cliExecutor: {
      executor: workerUrl ? "osiris_cli_worker" : "in_process_typescript_engine",
      workerUrlConfigured: workerUrl,
      workerTokenConfigured: workerToken,
      worker,
      note: workerUrl
        ? "Runs are dispatched to the worker; nothing runs in-process."
        : "No worker: Tier 1 compile/sim/inspect use the browser-parity TypeScript engine and are labelled as such.",
    },
    actions,
  }
}

/** Header value saying where a Copilot reply came from. */
export function copilotSourceHeader(
  resolved: { provider: string; modelId: string; source: string } | null,
  outcome: "ok" | "provider_error" | "cloud_disabled" = "ok",
): string {
  if (!resolved) return `deterministic_fallback; reason=${outcome === "cloud_disabled" ? "cloud_disabled" : "no_model_configured"}`
  if (outcome === "provider_error") return `deterministic_fallback; reason=provider_error; provider=${resolved.provider}`
  return `live; provider=${resolved.provider}; model=${resolved.modelId}; key=${resolved.source}`
}

/**
 * Text shown in the chat when the model provider fails mid-stream. It must read as an error,
 * never as an answer, and it never echoes the provider's response body (which can quote keys).
 */
export function describeProviderError(err: unknown, provider: string): string {
  const e = (err ?? {}) as { statusCode?: unknown; status?: unknown; message?: unknown }
  const status = typeof e.statusCode === "number" ? e.statusCode : typeof e.status === "number" ? e.status : null
  const msg = typeof e.message === "string" ? e.message : ""
  let reason = "the request failed"
  if (status === 401 || /invalid api key|unauthorized|authentication/i.test(msg)) reason = "the API key was rejected"
  else if (status === 403 || /credit card|forbidden|customer_verification/i.test(msg)) reason = "the account is not allowed to make this request (billing or permissions)"
  else if (status === 429 || /rate limit|quota/i.test(msg)) reason = "the provider rate-limited or the quota is exhausted"
  else if (status !== null && status >= 500) reason = "the provider had a server error"
  return `[OSIRIS] Model provider error (${provider}${status !== null ? `, HTTP ${status}` : ""}): ${reason}. ` +
    "No model answer was produced for this turn."
}
