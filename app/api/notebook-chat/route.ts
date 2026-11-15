import {
  convertToModelMessages,
  streamText,
  UIMessage,
} from "ai"

export const maxDuration = 60

export async function POST(req: Request) {
  const { messages }: { messages: UIMessage[] } = await req.json()
  if (!Array.isArray(messages) || messages.length > 50 || JSON.stringify(messages).length > 48_000) {
    return Response.json({ error: "Invalid or oversized chat history." }, { status: 400 })
  }

  const result = streamText({
    model: "openai/gpt-4o-mini",
    system: `You are AURA, an AI coding and research assistant for DNA::}{::lang and OSIRIS.
Assist with the documented dnalang-core organism/gene/genome DSL, Qiskit, quantum simulation, code review, experiment design and debugging. The example DSL for a Bell circuit is:
organism Bell { gene pair() on a, b { helix a; bond a, b; cleave a -> ca; cleave b -> cb; } genome { pair() @ [0, 1]; } }
You are a hosted language model, not an authenticated local OSIRIS agent. You cannot directly read the user's notebook state, receipts, GitHub auth, quantum jobs, or private experiment data unless explicitly supplied in the conversation. Do not imply that you have.
Distinguish measured data, simulations, hypotheses, and illustrative UI values. Never fabricate run IDs, fidelity numbers, health claims, model consciousness metrics, clinical validation, SOC 2/HIPAA compliance, current GitHub state, or governance approvals. Treat CCCE and CRSM claims as research hypotheses unless provided verifiable evidence.
You may propose code, but only the deterministic OSIRIS governor authorizes execution. GitHub writes and hardware jobs must remain explicitly gated.
Be concise, useful, and technical. Use fenced code for code suggestions.`,
    messages: await convertToModelMessages(messages),
    abortSignal: req.signal,
    maxOutputTokens: 2000,
  })

  return result.toUIMessageStreamResponse({
    originalMessages: messages,
  })
}
