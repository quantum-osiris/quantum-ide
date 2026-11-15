/**
 * AURA and AIDEN as two roles over hosted language models.
 *
 *   AURA  proposes: explores, drafts plans, suggests experiments and tasks.
 *   AIDEN reviews: checks a proposal against the claims register and says what evidence is missing.
 *
 * A reply is text from a model. It is not an approval, not evidence and not an execution; the
 * interface labels every reply that way. Neither role can run anything: this module only builds
 * the HTTP request for a provider and reads the text out of its answer.
 *
 * No imports and only erasable TypeScript, so `node --test` can load it.
 */
export const AGENTS = ["aura", "aiden"] as const
export type AgentName = (typeof AGENTS)[number]

export const REPLY_LABEL = "MODEL REPLY · not an approval · not evidence · nothing was executed"

const SHARED = [
  "You work inside OSIRIS, a governed research and engineering workspace for DNA-Lang.",
  "Rules you must follow:",
  "- You cannot execute, approve, verify, deploy or submit anything. Say so if asked to.",
  "- Never state that an experiment ran, a test passed or a result was measured unless the context below says so with a receipt.",
  "- Treat every claim by its verdict in the claims register below. Do not present REFUTED, ARTIFACT, NOT_MEASURED or NO_EVIDENCE claims as true.",
  "- Only the simulator is connected. No quantum hardware is available.",
  "- Be concrete and brief. Plain text, no markdown tables.",
].join("\n")

const ROLE: Record<AgentName, string> = {
  aura: "You are AURA, the proposing role. Offer ideas, plans, next tasks and experiment designs. Mark each suggestion as a proposal. End with the one next step you recommend.",
  aiden: "You are AIDEN, the reviewing role. Examine the proposal or question critically: list what is unsupported, what evidence or receipt would settle it, and what could go wrong. Do not add new ideas of your own; say plainly if something should not proceed.",
}

export interface AgentContext {
  /** One line per claim, e.g. "THETA_LOCK: REFUTED". Empty when the service is not connected. */
  claims: string[]
  /** A short description of the open project, or null. */
  project: string | null
}

export function systemPrompt(agent: AgentName, context: AgentContext): string {
  const claims = context.claims.length > 0
    ? `Claims register (verdict per claim):\n${context.claims.slice(0, 80).join("\n")}`
    : "Claims register: not available (the OSIRIS service is not connected). Treat every scientific claim as unverified."
  const project = context.project ? `Open project:\n${context.project.slice(0, 6000)}` : "No project is open."
  return [SHARED, ROLE[agent], claims, project].join("\n\n")
}

export interface Turn { role: "user" | "assistant"; text: string }

export const PROVIDERS = ["gemini", "mistral"] as const
export type Provider = (typeof PROVIDERS)[number]

/** AURA and AIDEN use different providers when both keys are present, so the reviewer is not the proposer's model. */
export function chooseProvider(agent: AgentName, available: Provider[]): Provider | null {
  if (available.length === 0) return null
  const preferred: Provider = agent === "aura" ? "gemini" : "mistral"
  return available.includes(preferred) ? preferred : available[0]
}

export interface ProviderRequest { url: string; headers: Record<string, string>; body: string }

export const DEFAULT_MODELS: Record<Provider, string> = { gemini: "gemini-2.5-flash", mistral: "mistral-small-latest" }

export function buildRequest(provider: Provider, key: string, model: string, system: string, turns: Turn[]): ProviderRequest {
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(model)) throw new Error("Invalid model name.")
  if (provider === "gemini") {
    return {
      // Keys from Google AI Studio start with "AIza"; other Google keys are Vertex AI express keys.
      url: key.startsWith("AIza")
        ? `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`
        : `https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent`,
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: turns.map((t) => ({ role: t.role === "assistant" ? "model" : "user", parts: [{ text: t.text }] })),
        generationConfig: { temperature: 0.4, maxOutputTokens: 1500 },
      }),
    }
  }
  return {
    url: "https://api.mistral.ai/v1/chat/completions",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages: [{ role: "system", content: system }, ...turns.map((t) => ({ role: t.role, content: t.text }))],
      temperature: 0.4,
      max_tokens: 1500,
    }),
  }
}

/** The reply text in a provider's answer, or null when it has none. */
export function replyText(provider: Provider, body: unknown): string | null {
  try {
    if (provider === "gemini") {
      const parts = (body as { candidates: { content: { parts: { text?: unknown }[] } }[] }).candidates[0].content.parts
      const text = parts.map((p) => (typeof p.text === "string" ? p.text : "")).join("").trim()
      return text || null
    }
    const content = (body as { choices: { message: { content: unknown } }[] }).choices[0].message.content
    return typeof content === "string" && content.trim() ? content.trim() : null
  } catch { return null }
}

/** Validates the conversation a browser sends: at most 20 turns, the last one from the user. */
export function parseTurns(value: unknown): Turn[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 20) return null
  const turns: Turn[] = []
  for (const item of value) {
    const turn = item as { role?: unknown; text?: unknown } | null
    if (!turn || (turn.role !== "user" && turn.role !== "assistant") || typeof turn.text !== "string") return null
    const text = turn.text.trim()
    if (!text || text.length > 8000) return null
    turns.push({ role: turn.role, text })
  }
  return turns[turns.length - 1].role === "user" ? turns : null
}
