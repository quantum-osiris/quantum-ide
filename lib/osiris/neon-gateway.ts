/**
 * Neon AI Gateway chat models, held to the site's daily spending cap.
 *
 * Every provider call (each tool step, not each turn) reserves its worst-case
 * cost in the shared ledger before anything is sent, then settles at the cost
 * Neon reports. No reservation, no call.
 */
import { createNeon } from "@neon/ai-sdk-provider"
import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai"
import { neonCostMicros, neonModel, type NeonGatewaySettings, type NeonModel } from "./neon-models.ts"

type StreamWrap = Parameters<NonNullable<LanguageModelMiddleware["wrapStream"]>>[0]
type CallOptions = StreamWrap["params"]
type Usage = Awaited<ReturnType<StreamWrap["doGenerate"]>>["usage"]

/** Longest reply per call, reasoning included. It also bounds what one call can cost. */
export const NEON_MAX_OUTPUT_TOKENS = 8_192
/** Tokens a provider may add around the request, such as its own tool-use instructions. */
const REQUEST_OVERHEAD_TOKENS = 2_000

export interface NeonSpendLedger {
  /** Returns a reservation id, or null when it would pass today's cap. */
  reserve(call: { model: string; reserveMicros: number; capMicros: number }): Promise<string | null>
  settle(id: string, chargedMicros: number): Promise<void>
}

export type NeonSpendCode = "DAILY_LIMIT" | "LEDGER_UNAVAILABLE" | "TEXT_ONLY"

const MESSAGES: Record<NeonSpendCode, string> = {
  DAILY_LIMIT:
    "[OSIRIS] Daily AI allowance reached: the shared AI budget for today is used up and resets at 00:00 UTC. " +
    "Compile, simulate and verify still work, and your own provider key in Integrations is not affected.",
  LEDGER_UNAVAILABLE:
    "[OSIRIS] Daily AI allowance could not be checked, so no model was called. Try again in a minute.",
  TEXT_ONLY: "[OSIRIS] This model accepts text only here. Remove the attachment and send the message again.",
}

/** Refused before any request reached the provider. Safe to show as is. */
export class NeonSpendError extends Error {
  readonly code: NeonSpendCode
  constructor(code: NeonSpendCode, options?: ErrorOptions) {
    super(MESSAGES[code], options)
    this.name = "NeonSpendError"
    this.code = code
  }
}

/** A file's token cost cannot be bounded from the request, so it cannot be reserved. */
function hasFile(options: CallOptions): boolean {
  return options.prompt.some(
    (m) =>
      typeof m.content !== "string" &&
      m.content.some((p) => p.type === "file" || (p.type === "tool-result" && p.output.type === "content")),
  )
}

/**
 * The most this call can cost. A token is at least one byte, and input counts
 * twice because writing it to a provider's cache can cost up to double.
 */
export function neonReserveMicros(model: NeonModel, options: CallOptions): number {
  const bytes = Buffer.byteLength(JSON.stringify([options.prompt, options.tools ?? []]), "utf8")
  const input = bytes + REQUEST_OVERHEAD_TOKENS
  const output = options.maxOutputTokens ?? NEON_MAX_OUTPUT_TOKENS
  return neonCostMicros(model, { input, output }) + neonCostMicros(model, { input, output: 0 })
}

/** Null when the provider did not report usage; the reservation then stands. */
function chargedMicros(model: NeonModel, usage: Usage): number | null {
  const { inputTokens, outputTokens } = usage
  if (inputTokens.total === undefined || outputTokens.total === undefined) return null
  return neonCostMicros(model, {
    input: inputTokens.total,
    output: outputTokens.total,
    cacheRead: inputTokens.cacheRead,
    cacheWrite: inputTokens.cacheWrite,
  })
}

export function neonChatModel(
  modelId: string,
  settings: NeonGatewaySettings,
  ledger: NeonSpendLedger,
  fetchImpl?: typeof fetch,
): LanguageModel {
  const priced = neonModel(modelId)
  if (!priced) throw new Error(`Neon model is not on the priced list: ${modelId}`)

  async function reserve(options: CallOptions): Promise<string> {
    if (hasFile(options)) throw new NeonSpendError("TEXT_ONLY")
    let id: string | null
    try {
      id = await ledger.reserve({
        model: modelId,
        reserveMicros: neonReserveMicros(priced!, options),
        capMicros: settings.capMicros,
      })
    } catch (cause) {
      throw new NeonSpendError("LEDGER_UNAVAILABLE", { cause })
    }
    if (id === null) throw new NeonSpendError("DAILY_LIMIT")
    return id
  }

  // Failing to settle leaves the larger reservation in place, so it never loosens the cap.
  async function settle(id: string, micros: number | null) {
    if (micros === null) return
    await ledger.settle(id, micros).catch(() => console.error("QAL_AI_SPEND_NOT_SETTLED"))
  }

  /** A 4xx means the request was refused and not billed. Anything else may have been. */
  async function release(id: string, error: unknown) {
    const status = (error as { statusCode?: unknown } | null)?.statusCode
    if (typeof status === "number" && status >= 400 && status < 500) await settle(id, 0)
  }

  const neon = createNeon({ baseURL: settings.baseUrl, apiKey: settings.token, fetch: fetchImpl })
  return wrapLanguageModel({
    model: neon.languageModel(modelId),
    middleware: {
      specificationVersion: "v3",
      transformParams: async ({ params }) => ({
        ...params,
        maxOutputTokens: Math.min(params.maxOutputTokens ?? NEON_MAX_OUTPUT_TOKENS, NEON_MAX_OUTPUT_TOKENS),
        // Claude refuses a forced tool call while it is reasoning, and these models decide that themselves.
        ...(modelId.startsWith("claude-") && ["required", "tool"].includes(params.toolChoice?.type ?? "")
          ? { toolChoice: { type: "auto" as const } }
          : {}),
      }),
      wrapGenerate: async ({ doGenerate, params }) => {
        const id = await reserve(params)
        try {
          const result = await doGenerate()
          await settle(id, chargedMicros(priced, result.usage))
          return result
        } catch (error) {
          await release(id, error)
          throw error
        }
      },
      wrapStream: async ({ doStream, params }) => {
        const id = await reserve(params)
        let result: Awaited<ReturnType<typeof doStream>>
        try {
          result = await doStream()
        } catch (error) {
          await release(id, error)
          throw error
        }
        return {
          ...result,
          stream: result.stream.pipeThrough(
            new TransformStream({
              async transform(part, controller) {
                // Settle before the last part goes out: the server may be frozen right after it.
                if (part.type === "finish") await settle(id, chargedMicros(priced, part.usage))
                controller.enqueue(part)
              },
            }),
          ),
        }
      },
    },
  })
}
