import { clientError, readClientJSON, requestWorkbench, verifyLocalRequest, WorkbenchError } from "@/lib/osiris/workbench"
import { AGENTS, buildRequest, chooseProvider, DEFAULT_MODELS, parseTurns, REPLY_LABEL, replyText, systemPrompt, type AgentName, type Provider, type Turn } from "@/lib/osiris/agents"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
const NO_STORE = { "Cache-Control": "no-store" }

const KEYS: Record<Provider, string> = { gemini: "GEMINI_API_KEY", mistral: "MISTRAL_API_KEY" }
const MODELS: Record<Provider, string> = { gemini: "OSIRIS_GEMINI_MODEL", mistral: "OSIRIS_MISTRAL_MODEL" }

function available(): Provider[] {
  return (Object.keys(KEYS) as Provider[]).filter((p) => Boolean(process.env[KEYS[p]]))
}

/** Which roles can answer, and through which provider. No key values are returned. */
export async function GET(req: Request) {
  try {
    verifyLocalRequest(req)
    const providers = available()
    return Response.json({
      ok: true,
      label: REPLY_LABEL,
      agents: AGENTS.map((agent) => ({ agent, provider: chooseProvider(agent, providers) })),
    }, { headers: NO_STORE })
  } catch (error) { return clientError(error) }
}

/** The claims register as "ID: VERDICT" lines; empty if the service is not reachable. */
async function claimLines(): Promise<string[]> {
  try {
    const payload = (await requestWorkbench("claims")) as { claims?: unknown }
    if (!Array.isArray(payload.claims)) return []
    return payload.claims.flatMap((c) => {
      const claim = c as { id?: unknown; claim_id?: unknown; verdict?: unknown }
      const id = typeof claim.id === "string" ? claim.id : typeof claim.claim_id === "string" ? claim.claim_id : null
      return id && typeof claim.verdict === "string" ? [`${id}: ${claim.verdict}`] : []
    })
  } catch { return [] }
}

async function askProvider(provider: Provider, model: string, system: string, turns: Turn[]): Promise<string> {
  const request = buildRequest(provider, process.env[KEYS[provider]] as string, model, system, turns)
  let response: Response
  try {
    response = await fetch(request.url, { method: "POST", headers: request.headers, body: request.body, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(60_000) })
  } catch {
    throw new WorkbenchError(`Could not reach ${provider}.`, 502)
  }
  const answer: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const detail = answer as { error?: { message?: unknown }; message?: unknown } | null
    const message = typeof detail?.error?.message === "string" ? detail.error.message : typeof detail?.message === "string" ? detail.message : ""
    throw new WorkbenchError(`${provider} refused the request (${response.status}). ${message}`.trim().slice(0, 400), 502)
  }
  const text = replyText(provider, answer)
  if (!text) throw new WorkbenchError(`${provider} returned no text.`, 502)
  return text
}

export async function POST(req: Request) {
  try {
    const body = await readClientJSON(req)
    if (!AGENTS.includes(body.agent as AgentName)) return Response.json({ ok: false, error: "Agent must be aura or aiden." }, { status: 400 })
    const agent = body.agent as AgentName
    const turns = parseTurns(body.turns)
    if (!turns) return Response.json({ ok: false, error: "Send 1 to 20 turns of up to 8000 characters, ending with yours." }, { status: 400 })
    const project = typeof body.project === "string" ? body.project : null

    const provider = chooseProvider(agent, available())
    if (!provider) throw new WorkbenchError("No model provider is configured. Set GEMINI_API_KEY or MISTRAL_API_KEY in .env.local on this machine.", 503)

    const claims = await claimLines()
    const system = systemPrompt(agent, { claims, project })

    // The role's own provider first; if it fails (rate limit, outage) the other one, and the reply says so.
    const order = [provider, ...available().filter((p) => p !== provider)]
    let failure: WorkbenchError | null = null
    for (const current of order) {
      try {
        const model = process.env[MODELS[current]] || DEFAULT_MODELS[current]
        const text = await askProvider(current, model, system, turns)
        return Response.json({
          ok: true, agent, provider: current, model, label: REPLY_LABEL, claimsInContext: claims.length, reply: text,
          fallbackFrom: current === provider ? null : provider, fallbackReason: current === provider ? null : failure?.message ?? null,
        }, { headers: NO_STORE })
      } catch (error) {
        failure = error instanceof WorkbenchError ? error : new WorkbenchError(`${current} failed.`, 502)
      }
    }
    throw failure ?? new WorkbenchError("No provider answered.", 502)
  } catch (error) { return clientError(error) }
}
