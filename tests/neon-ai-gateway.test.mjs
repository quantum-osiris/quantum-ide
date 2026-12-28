import assert from "node:assert/strict"
import { test } from "node:test"
import { generateText, streamText, tool } from "ai"
import { z } from "zod"
import { describeCapabilities, describeProviderError, platformCopilotProvider } from "../lib/osiris/capabilities.ts"
import { classifyCopilotError } from "../lib/osiris/copilot-errors.ts"
import { NEON_MAX_OUTPUT_TOKENS, NeonSpendError, neonChatModel, neonReserveMicros } from "../lib/osiris/neon-gateway.ts"
import { NEON_MODELS, neonCostMicros, neonGatewaySettings, neonModel } from "../lib/osiris/neon-models.ts"
import { INTENT_PREFERENCE_MATRIX, previewAutoRouterTarget } from "../lib/osiris/router-preview.ts"
import { buildCandidateChain, resetCircuitBreakersForTests } from "../lib/osiris/router.ts"

// Real provider package and AI SDK over a fake network. Nothing here calls Neon.
const env = {
  NEON_AI_GATEWAY_TOKEN: "nt_test_fixture",
  NEON_AI_GATEWAY_BASE_URL: "https://br-test-fixture-api.ai.c-1.us-east-1.aws.neon.tech",
  QAL_NEON_AI_DAILY_CAP_USD: "5",
  QAL_IDENTITY_BACKEND: "neon",
}
const { settings } = neonGatewaySettings(env)

/** In-memory ledger with the same rule as migration 017. */
function ledger(capMicros = settings.capMicros) {
  const rows = new Map()
  const used = () => [...rows.values()].reduce((n, r) => n + (r.charged ?? r.reserved), 0)
  return {
    rows, used,
    async reserve({ model, reserveMicros }) {
      if (used() + reserveMicros > capMicros) return null
      const id = String(rows.size)
      rows.set(id, { model, reserved: reserveMicros })
      return id
    },
    async settle(id, micros) { rows.get(id).charged = micros },
  }
}

const sse = (events) => new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), {
  headers: { "content-type": "text/event-stream" },
})
const item = { id: "msg_1", type: "message", role: "assistant", status: "completed", content: [] }
const openai = (usage) => sse([
  { type: "response.created", response: { id: "r1", created_at: 1, model: "gpt-6-luna" } },
  { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress" } },
  { type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: "Bell pair" },
  { type: "response.output_item.done", output_index: 0, item },
  { type: "response.completed", response: { id: "r1", usage } },
])
const claude = sseFactory({ input_tokens: 1000 }, 200)
function sseFactory(input, output_tokens) {
  return () => sse([
    { type: "message_start", message: { id: "m1", type: "message", role: "assistant", model: "claude-sonnet-5-6", content: [], usage: { ...input, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Bell pair" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens } },
    { type: "message_stop" },
  ])
}
function network(reply) {
  const calls = []
  return { calls, fetch: async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) })
    return reply()
  } }
}
async function run(model, extra = {}) {
  const errors = []
  const result = streamText({ model, prompt: "Explain a Bell pair.", maxRetries: 0, onError: ({ error }) => errors.push(error), ...extra })
  let text = ""
  for await (const part of result.fullStream) if (part.type === "text-delta") text += part.text
  return { text, errors }
}

test("Neon stays off unless key, Neon host, cap and Neon identity are all set, and says what is missing", () => {
  assert.deepEqual(settings, { token: "nt_test_fixture", baseUrl: env.NEON_AI_GATEWAY_BASE_URL, capMicros: 5_000_000 })
  assert.deepEqual(neonGatewaySettings({ ...env, NEON_AI_GATEWAY_TOKEN: " " }), { settings: null, problem: null })
  const problem = (over) => {
    const r = neonGatewaySettings({ ...env, ...over })
    assert.equal(r.settings, null)
    assert.doesNotMatch(r.problem, /nt_test_fixture/)
    return r.problem
  }
  for (const url of [undefined, "", "not a url", "http://br-a-api.ai.c-1.us-east-1.aws.neon.tech", env.NEON_AI_GATEWAY_BASE_URL + "/v1",
    "https://br-a-api.ai.c-1.us-east-1.aws.neon.tech.evil.test", "https://user@br-a-api.ai.c-1.us-east-1.aws.neon.tech",
    "https://ep-a.us-east-1.aws.neon.tech", "https://evil.test"]) {
    assert.match(problem({ NEON_AI_GATEWAY_BASE_URL: url }), /NEON_AI_GATEWAY_BASE_URL/)
  }
  for (const cap of [undefined, "", "0", "0.00", "-5", "5 dollars", "1e3", "Infinity", "1000", "5.001"]) {
    assert.match(problem({ QAL_NEON_AI_DAILY_CAP_USD: cap }), /QAL_NEON_AI_DAILY_CAP_USD/)
  }
  assert.match(problem({ QAL_IDENTITY_BACKEND: "supabase" }), /QAL_IDENTITY_BACKEND/)
  assert.equal(neonGatewaySettings({ ...env, QAL_NEON_AI_DAILY_CAP_USD: "2.50" }).settings.capMicros, 2_500_000)
})

test("capability report: Neon leads the server keys when ready, and without a key nothing changes", () => {
  assert.equal(platformCopilotProvider({ ...env, MISTRAL_API_KEY: "x" }), "neon")
  assert.equal(platformCopilotProvider({ ...env, OSIRIS_NO_CLOUD: "1" }), null)
  const noKey = { ...env, NEON_AI_GATEWAY_TOKEN: undefined }
  assert.equal(platformCopilotProvider({ ...noKey, MISTRAL_API_KEY: "x" }), "mistral")
  assert.ok(!describeCapabilities(noKey).actions.some((a) => a.includes("Neon AI")))
  assert.ok(describeCapabilities({ ...env, QAL_NEON_AI_DAILY_CAP_USD: "" }).actions.some((a) => a.includes("QAL_NEON_AI_DAILY_CAP_USD")))
})

test("prices: long-context and cache rates apply, and rounding is up", () => {
  const luna = neonModel("gpt-6-luna"), sonnet = neonModel("claude-sonnet-5-6"), haiku = neonModel("claude-haiku-5-5")
  assert.equal(neonCostMicros(luna, { input: 1_000_000 / 4, output: 1_000 }), 25_500)
  assert.equal(neonCostMicros(luna, { input: 1, output: 0 }), 1)
  assert.equal(neonCostMicros(sonnet, { input: 1_000, output: 200 }), 4_000)
  assert.equal(neonCostMicros(sonnet, { input: 1_000, output: 0, cacheRead: 600, cacheWrite: 100 }), 600 + 120 + 250)
  assert.equal(neonCostMicros(haiku, { input: 100_000, output: 0 }), 10_000)
  assert.equal(neonCostMicros(haiku, { input: 100_001, output: 0 }), 50_001)
  assert.ok(NEON_MODELS.every((m) => m.input > 0 && m.output > 0), "a free or unpriced model cannot be capped")
})

test("GPT goes to the Responses route and Claude to the Messages route, with the key only in the header", async () => {
  const gpt = network(() => openai({ input_tokens: 1000, output_tokens: 100, input_tokens_details: { cached_tokens: 0 } }))
  const book = ledger()
  const a = await run(neonChatModel("gpt-6-luna", settings, book, gpt.fetch))
  assert.deepEqual([a.text, a.errors], ["Bell pair", []])
  assert.equal(gpt.calls[0].url, env.NEON_AI_GATEWAY_BASE_URL + "/openai/v1/responses")
  assert.equal(gpt.calls[0].headers.get("authorization"), "Bearer nt_test_fixture")
  assert.equal(gpt.calls[0].body.model, "gpt-6-luna")
  assert.equal(gpt.calls[0].body.max_output_tokens, NEON_MAX_OUTPUT_TOKENS)
  assert.doesNotMatch(JSON.stringify(gpt.calls[0].body), /nt_test_fixture/)
  assert.deepEqual([...book.rows.values()].map((r) => r.charged), [150])

  const anthropic = network(claude)
  const b = await run(neonChatModel("claude-sonnet-5-6", settings, book, anthropic.fetch), {
    maxOutputTokens: 100_000, toolChoice: "required",
    tools: { inspect: tool({ inputSchema: z.object({}), execute: async () => "ok" }) },
  })
  assert.deepEqual([b.text, b.errors], ["Bell pair", []])
  assert.equal(anthropic.calls[0].url, env.NEON_AI_GATEWAY_BASE_URL + "/anthropic/v1/messages")
  assert.equal(anthropic.calls[0].body.max_tokens, NEON_MAX_OUTPUT_TOKENS)
  assert.deepEqual(anthropic.calls[0].body.tool_choice, { type: "auto" })
  assert.equal(book.rows.get("1").charged, 4_000)
  assert.ok(book.rows.get("1").reserved > 4_000)
  assert.throws(() => neonChatModel("gpt-5-5-pro", settings, book), /priced list/)
})

test("the cap refuses before sending, on the first call or on a later tool step", async () => {
  const net = network(() => openai({ input_tokens: 10, output_tokens: 10 }))
  const full = await run(neonChatModel("gpt-6-luna", settings, ledger(1), net.fetch))
  assert.equal(full.errors[0].code, "DAILY_LIMIT")
  assert.equal(net.calls.length, 0)

  // Room for one call; the tool result then needs a second one.
  const call = { id: "fc_1", type: "function_call", call_id: "c1", name: "inspect", arguments: "{}", status: "completed" }
  const step = network(() => sse([
    { type: "response.created", response: { id: "r1", created_at: 1, model: "claude" } },
    { type: "response.output_item.added", output_index: 0, item: { ...call, arguments: "" } },
    { type: "response.output_item.done", output_index: 0, item: call },
    { type: "response.completed", response: { id: "r1", usage: { input_tokens: 40_000, output_tokens: 4_000 } } },
  ]))
  const { stepCountIs } = await import("ai")
  const later = await run(neonChatModel("gpt-6-luna", settings, ledger(6_000), step.fetch), {
    stopWhen: stepCountIs(6),
    tools: { inspect: tool({ inputSchema: z.object({}), execute: async () => "depth 2" }) },
  })
  assert.equal(step.calls.length, 1)
  assert.equal(later.errors[0].code, "DAILY_LIMIT")
})

test("parallel calls hold their reservations, so together they stay under the cap", async () => {
  const net = network(() => openai({ input_tokens: 10, output_tokens: 10 }))
  const one = neonReserveMicros(neonModel("gpt-6-luna"), { prompt: [{ role: "user", content: [{ type: "text", text: "Explain a Bell pair." }] }] })
  const book = ledger(one * 3.5)
  let peak = 0
  const slow = { ...book, settle: async (id, n) => { peak = Math.max(peak, book.used()); await new Promise((r) => setTimeout(r, 20)); return book.settle(id, n) } }
  const runs = await Promise.all(Array.from({ length: 10 }, () => run(neonChatModel("gpt-6-luna", settings, slow, net.fetch))))
  assert.equal(runs.filter((r) => r.errors.length === 0).length, 3)
  assert.equal(net.calls.length, 3)
  assert.ok(peak <= one * 3.5)
})

test("unknown outcomes keep the full reservation; a refused request is released", async () => {
  const outcome = async (reply, send) => {
    const book = ledger()
    const { errors } = await send(neonChatModel("gpt-6-luna", settings, book, network(reply).fetch))
    return { charged: book.rows.get("0").charged, errors }
  }
  const status = (code) => () => Response.json({ error_code: "REQUEST_LIMIT_EXCEEDED", message: "limit" }, { status: code })
  assert.equal((await outcome(status(429), run)).charged, 0)
  assert.equal((await outcome(status(401), run)).charged, 0)
  assert.equal((await outcome(status(503), run)).charged, undefined)
  assert.equal((await outcome(() => { throw new Error("socket closed") }, run)).charged, undefined)
  assert.equal((await outcome(() => openai(undefined), run)).charged, undefined, "no usage reported")
  assert.equal((await outcome(() => sse([{ type: "response.created", response: { id: "r1", created_at: 1, model: "m" } }]), run)).charged, undefined)
  const plain = await outcome(
    () => Response.json({ id: "r", created_at: 1, model: "gpt-6-luna", output: [{ ...item, content: [{ type: "output_text", text: "ok", annotations: [] }] }], usage: { input_tokens: 1000, output_tokens: 100 } }),
    async (model) => { await generateText({ model, prompt: "hi", maxRetries: 0 }); return { errors: [] } },
  )
  assert.equal(plain.charged, 150)
})

test("an unreachable ledger or an attachment stops the call, and a failed settle does not lose the answer", async () => {
  const net = network(() => openai({ input_tokens: 10, output_tokens: 10 }))
  const down = { reserve: async () => { throw new Error("password=secret") }, settle: async () => {} }
  const a = await run(neonChatModel("gpt-6-luna", settings, down, net.fetch))
  assert.equal(a.errors[0].code, "LEDGER_UNAVAILABLE")
  assert.doesNotMatch(describeProviderError(a.errors[0], "neon"), /secret/)
  const b = await run(neonChatModel("gpt-6-luna", settings, ledger(), net.fetch), {
    prompt: undefined,
    messages: [{ role: "user", content: [{ type: "file", mediaType: "application/pdf", data: new Uint8Array([1]) }] }],
  })
  assert.equal(b.errors[0].code, "TEXT_ONLY")
  assert.equal(net.calls.length, 0)
  const log = console.error
  console.error = () => {}
  try {
    const c = await run(neonChatModel("gpt-6-luna", settings, { ...ledger(), settle: async () => { throw new Error("down") } }, net.fetch))
    assert.deepEqual([c.text, c.errors], ["Bell pair", []])
  } finally { console.error = log }
})

test("the reservation covers the dearest price of the same request", () => {
  const text = "量子 ".repeat(2_000)
  for (const model of NEON_MODELS) {
    const held = neonReserveMicros(model, { prompt: [{ role: "user", content: [{ type: "text", text }] }] })
    const worst = neonCostMicros(model, { input: Buffer.byteLength(text), cacheWrite: Buffer.byteLength(text), output: NEON_MAX_OUTPUT_TOKENS })
    assert.ok(held >= worst, model.id)
  }
})

test("auto-router: a member's own key first, then Neon by task, then the other server keys", () => {
  resetCircuitBreakersForTests()
  const others = {
    mistral: { token: "platform", source: "platform_env" },
    google: { token: "own", source: "tenant_byok" },
    gateway: { token: "vercel", source: "platform_env" },
  }
  const neon = { token: settings.token, source: "platform_env", settings, ledger: ledger() }
  const names = (intent, keyring) => buildCandidateChain({ intent, keyring }).map((c) => c.provider + ":" + c.modelId)
  assert.deepEqual(names("general", { ...others, neon }),
    ["google:gemini-2.5-flash", "neon:gpt-6-luna", "mistral:codestral-latest", "gateway:anthropic/claude-sonnet-4.5"])
  for (const intent of Object.keys(INTENT_PREFERENCE_MATRIX)) {
    const withNeon = names(intent, { ...others, neon })
    const id = ["codegen_patch", "quantum_reasoning"].includes(intent) ? "claude-sonnet-5-6" : "gpt-6-luna"
    assert.equal(withNeon[1], "neon:" + id)
    assert.deepEqual(withNeon.filter((n) => !n.startsWith("neon:")), names(intent, others))
  }
  const availableModels = NEON_MODELS.map((m) => ({ id: "neon:" + m.id, provider: "neon", modelId: m.id, source: "platform_env" }))
  assert.equal(previewAutoRouterTarget({ prompt: "Derive the surface code threshold", availableModels }).target.modelId, "claude-sonnet-5-6")
  assert.equal(previewAutoRouterTarget({ prompt: "Hello", availableModels }).target.modelId, "gpt-6-luna")
})

test("a visitor sees the allowance message, not a rejected key", () => {
  const shown = classifyCopilotError(new Error(describeProviderError(new NeonSpendError("DAILY_LIMIT"), "neon")))
  assert.equal(shown.title, "Daily AI allowance reached")
  assert.match(shown.detail, /resets at 00:00 UTC/)
  assert.equal(shown.code, "UNCONFIGURED")
  assert.equal(classifyCopilotError(new Error(new NeonSpendError("LEDGER_UNAVAILABLE").message)).title, "Daily AI allowance unavailable")
})
