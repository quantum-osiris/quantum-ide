/**
 * Neon AI Gateway settings and the models this site may call with its credit.
 *
 * Only priced models are listed, because an unpriced one could not be held to
 * the daily cap. IDs and prices come from https://neon.com/docs/ai-gateway/overview
 * and https://neon.com/models.json (checked 2026-12-28). Update both together.
 *
 * Pure and browser-safe: no SDK or node imports.
 */
interface Rates {
  /** USD per million tokens, which is also micro-dollars per token. */
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export interface NeonModel extends Rates {
  id: string
  label: string
  /** Rates that apply to the whole call once its input passes `over` tokens. */
  long?: Rates & { over: number }
}

export const NEON_EVERYDAY_MODEL = "gpt-6-luna"
export const NEON_ADVANCED_MODEL = "claude-sonnet-5-6"

export const NEON_MODELS: readonly NeonModel[] = [
  {
    id: NEON_EVERYDAY_MODEL,
    label: "Neon (GPT-6 Luna · Everyday)",
    input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125,
    long: { over: 272_000, input: 0.2, output: 0.75, cacheRead: 0.02, cacheWrite: 0.25 },
  },
  {
    id: "claude-haiku-5-5",
    label: "Neon (Claude Haiku 5.5 · Everyday)",
    input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125,
    long: { over: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 },
  },
  {
    // models.json listed this one at $0 while the docs and console said $2/$10. Use the higher.
    id: NEON_ADVANCED_MODEL,
    label: "Neon (Claude Sonnet 5.6 · Circuits & Code)",
    input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5,
  },
]

export function neonModel(id: string): NeonModel | null {
  return NEON_MODELS.find((m) => m.id === id) ?? null
}

export interface TokenCounts {
  input: number
  output: number
  cacheRead?: number
  cacheWrite?: number
}

/** Cost of one call in whole micro-dollars, rounded up. `input` includes cached tokens. */
export function neonCostMicros(model: NeonModel, t: TokenCounts): number {
  const rates = model.long && t.input > model.long.over ? model.long : model
  const read = Math.min(t.cacheRead ?? 0, t.input)
  const write = Math.min(t.cacheWrite ?? 0, t.input - read)
  return Math.ceil(
    (t.input - read - write) * rates.input + read * rates.cacheRead + write * rates.cacheWrite + t.output * rates.output,
  )
}

type Env = Record<string, string | undefined>

export interface NeonGatewaySettings {
  token: string
  /** Branch gateway origin, no path. */
  baseUrl: string
  capMicros: number
}

/**
 * The gateway is used only when the key, the branch host and a daily cap are all
 * set, on a deployment whose cap ledger lives in Neon. Anything missing keeps it off.
 */
export function neonGatewaySettings(env: Env):
  | { settings: NeonGatewaySettings; problem: null }
  | { settings: null; problem: string | null } {
  const token = env.NEON_AI_GATEWAY_TOKEN?.trim()
  if (!token) return { settings: null, problem: null }
  const off = (problem: string) => ({ settings: null, problem: `Neon AI is off: ${problem}` })

  let host: URL | null = null
  try {
    host = new URL(env.NEON_AI_GATEWAY_BASE_URL?.trim() ?? "")
  } catch {
    /* reported below */
  }
  // The key is sent to this host, so accept a Neon gateway origin and nothing else.
  if (
    !host || host.protocol !== "https:" || host.port || host.username || host.password ||
    host.pathname !== "/" || host.search || host.hash || !/^br-[a-z0-9-]+\.ai\.[a-z0-9.-]+\.neon\.tech$/.test(host.hostname)
  ) {
    return off("set NEON_AI_GATEWAY_BASE_URL to the branch gateway address from the Neon console, with no path.")
  }
  const cap = env.QAL_NEON_AI_DAILY_CAP_USD?.trim() ?? ""
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(cap) || Number(cap) <= 0) {
    return off("set QAL_NEON_AI_DAILY_CAP_USD to the most it may spend per day in US dollars, for example 5.")
  }
  if (env.QAL_IDENTITY_BACKEND !== "neon") {
    return off("the daily cap is kept in the Neon database, so QAL_IDENTITY_BACKEND must be neon.")
  }
  return { settings: { token, baseUrl: host.origin, capMicros: Math.round(Number(cap) * 1_000_000) }, problem: null }
}
