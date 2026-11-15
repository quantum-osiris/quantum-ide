// Tests for the AURA and AIDEN roles (lib/osiris/agents.ts).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { buildRequest, chooseProvider, parseTurns, REPLY_LABEL, replyText, systemPrompt } from "../lib/osiris/agents.ts"

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8")

test("AURA proposes, AIDEN reviews, and neither is told it can act", () => {
  const context = { claims: ["THETA_LOCK: REFUTED"], project: "Project: Bell" }
  const aura = systemPrompt("aura", context)
  const aiden = systemPrompt("aiden", context)
  assert.match(aura, /You are AURA, the proposing role/)
  assert.match(aiden, /You are AIDEN, the reviewing role/)
  for (const prompt of [aura, aiden]) {
    assert.match(prompt, /You cannot execute, approve, verify, deploy or submit anything/)
    assert.match(prompt, /THETA_LOCK: REFUTED/)
    assert.match(prompt, /No quantum hardware is available/)
    assert.match(prompt, /Project: Bell/)
  }
  assert.match(systemPrompt("aura", { claims: [], project: null }), /Treat every scientific claim as unverified/)
  assert.match(REPLY_LABEL, /not an approval · not evidence · nothing was executed/)
})

test("the reviewer uses a different provider from the proposer when both exist", () => {
  assert.equal(chooseProvider("aura", ["gemini", "mistral"]), "gemini")
  assert.equal(chooseProvider("aiden", ["gemini", "mistral"]), "mistral")
  assert.equal(chooseProvider("aiden", ["gemini"]), "gemini")
  assert.equal(chooseProvider("aura", ["mistral"]), "mistral")
  assert.equal(chooseProvider("aura", []), null)
})

test("requests go to the provider's own address with the key in a header, never in the URL", () => {
  const turns = [{ role: "user", text: "plan" }, { role: "assistant", text: "idea" }, { role: "user", text: "more" }]
  const studio = buildRequest("gemini", "AIzaKEY", "gemini-2.5-flash", "SYS", turns)
  assert.equal(studio.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent")
  const g = buildRequest("gemini", "KEY", "gemini-2.5-flash", "SYS", turns)
  assert.equal(g.url, "https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent")
  assert.equal(g.headers["x-goog-api-key"], "KEY")
  assert.ok(!g.url.includes("KEY") && !g.body.includes("KEY"))
  assert.deepEqual(JSON.parse(g.body).contents.map((c) => c.role), ["user", "model", "user"])
  assert.equal(JSON.parse(g.body).systemInstruction.parts[0].text, "SYS")
  const m = buildRequest("mistral", "KEY", "mistral-small-latest", "SYS", turns)
  assert.equal(m.url, "https://api.mistral.ai/v1/chat/completions")
  assert.equal(m.headers.Authorization, "Bearer KEY")
  assert.deepEqual(JSON.parse(m.body).messages.map((x) => x.role), ["system", "user", "assistant", "user"])
  assert.throws(() => buildRequest("gemini", "KEY", "../other?x=", "SYS", turns), /Invalid model name/)
})

test("reply text is read from each provider's answer; anything else is no reply", () => {
  assert.equal(replyText("gemini", { candidates: [{ content: { parts: [{ text: "a" }, { text: "b " }] } }] }), "ab")
  assert.equal(replyText("mistral", { choices: [{ message: { content: " hi " } }] }), "hi")
  for (const bad of [null, {}, { candidates: [] }, { candidates: [{ content: { parts: [{}] } }] }]) assert.equal(replyText("gemini", bad), null)
  for (const bad of [null, {}, { choices: [{ message: { content: "" } }] }, { choices: [{ message: { content: [1] } }] }]) assert.equal(replyText("mistral", bad), null)
})

test("a conversation must be 1 to 20 turns ending with the user's", () => {
  assert.deepEqual(parseTurns([{ role: "user", text: " hi " }]), [{ role: "user", text: "hi" }])
  const bad = [null, [], "x", [{ role: "assistant", text: "a" }], [{ role: "system", text: "a" }], [{ role: "user", text: "" }],
    [{ role: "user", text: "x".repeat(8001) }], Array.from({ length: 21 }, () => ({ role: "user", text: "a" }))]
  for (const value of bad) assert.equal(parseTurns(value), null)
})

test("the route keeps keys on the server, is loopback-only and fails closed without a key", () => {
  const route = read("app/api/osiris/agents/chat/route.ts")
  assert.match(route, /readClientJSON\(req\)/)
  assert.match(route, /verifyLocalRequest\(req\)/)
  assert.match(route, /No model provider is configured/)
  assert.match(route, /redirect: "error"/)
  assert.doesNotMatch(route, /NEXT_PUBLIC/)
  const panel = read("components/osiris-agent-chat.tsx")
  assert.doesNotMatch(panel, /API_KEY|process\.env/)
})
