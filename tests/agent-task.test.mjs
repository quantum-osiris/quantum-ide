// Tests for the display model of an OSIRIS agent task (lib/osiris/agent-task.ts).
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { AGENT_TASK_ROUTE, DECISIONS, DECISION_TEXT, parseAgentTask, runAgentTask } from "../lib/osiris/agent-task.ts"

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8")
const HASH = "ab".repeat(32)
const agent = (role, extra = {}) => ({ role, text: `${role} text`, provider: "vertex:gemini", text_sha256: HASH, firewall: "ACCEPT", findings: [], ...extra })

/** POST /api/v1/agents/task as the IDE API 1.1.0 contract defines it. */
const TASK = {
  schema: "osiris-agent-task/v1", task_id: "task-1", objective: "Bell baseline", evidence_class: "MODEL_OUTPUT",
  orchestrator: "osiris_cli.orchestration.council", decision: "PENDING_HUMAN_APPROVAL", reason: "operator decides", aiden_verdict: "PROCEED",
  authority: { execution: "NONE", executed: false, note: "n" },
  agents: [agent("AURA"), agent("AIDEN"), agent("IRIS")],
  events: [{ seq: 1, actor: "OSIRIS", event: "TASK_ACCEPTED", detail: "d" }, { seq: 2, actor: "AURA", event: "PROPOSAL", detail: "d" }],
  receipt: { kind: "agents.task", hash: HASH, prev: "0".repeat(64), chain_valid: true },
}

test("a task from OSIRIS is shown with its roles, events, decision and receipt", () => {
  const task = parseAgentTask(TASK)
  assert.equal(task.decision, "PENDING_HUMAN_APPROVAL")
  assert.deepEqual(task.agents.map((a) => a.role), ["AURA", "AIDEN", "IRIS"])
  assert.equal(task.events.length, 2)
  assert.deepEqual(task.receipt, { kind: "agents.task", hash: HASH, chainValid: true })
  assert.equal(parseAgentTask({ ...TASK, aiden_verdict: null, decision: "FAILED", agents: [agent("AURA")] }).agents.length, 1)
})

test("an answer that claims authority or execution, or has another shape, is not shown", () => {
  const cases = {
    "executed true": { ...TASK, authority: { execution: "NONE", executed: true } },
    "execution granted": { ...TASK, authority: { execution: "GRANTED", executed: false } },
    "no authority": { ...TASK, authority: undefined },
    "decision APPROVED": { ...TASK, decision: "APPROVED" },
    "decision EXECUTED": { ...TASK, decision: "EXECUTED" },
    "measured evidence class": { ...TASK, evidence_class: "MEASURED" },
    "other schema": { ...TASK, schema: "x" },
    "unknown role": { ...TASK, agents: [agent("OSIRIS")] },
    "firewall value": { ...TASK, agents: [agent("AURA", { firewall: "PASS" })] },
    "bad finding": { ...TASK, agents: [agent("AURA", { findings: [{ kind: "x" }] })] },
    "bad event actor": { ...TASK, events: [{ seq: 1, actor: "USER", event: "e", detail: "d" }] },
    "bad receipt hash": { ...TASK, receipt: { ...TASK.receipt, hash: "abc" } },
    "chain_valid text": { ...TASK, receipt: { ...TASK.receipt, chain_valid: "true" } },
    "bad verdict": { ...TASK, aiden_verdict: "APPROVE" },
  }
  for (const [label, body] of Object.entries(cases)) assert.equal(parseAgentTask(body), null, label)
  for (const body of [null, undefined, "task", [], 3]) assert.equal(parseAgentTask(body), null)
})

test("no decision means approved or executed", () => {
  assert.ok(!DECISIONS.some((d) => /APPROVED|EXECUTED|VERIFIED/.test(d)))
  for (const d of DECISIONS) assert.ok(DECISION_TEXT[d].length > 0)
  assert.match(DECISION_TEXT.PENDING_HUMAN_APPROVAL, /Nothing was executed/)
})

test("runAgentTask posts to this app's route and never throws", async () => {
  const calls = []
  const reply = await runAgentTask("Bell baseline", "Project: Bell", async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => ({ ok: true, result: TASK }) } })
  assert.equal(reply.ok, true)
  assert.equal(calls[0].url, AGENT_TASK_ROUTE)
  assert.deepEqual(JSON.parse(calls[0].init.body), { objective: "Bell baseline", context: "Project: Bell", allow_cloud: false })
  assert.deepEqual(await runAgentTask("x", null, async () => { throw new Error("offline") }), { ok: false, error: "Cannot reach the local Next.js server." })
  assert.deepEqual(await runAgentTask("x", null, async () => ({ ok: false, json: async () => ({ ok: false, error: "OSIRIS rejected agentTask (HTTP 502)." }) })), { ok: false, error: "OSIRIS rejected agentTask (HTTP 502)." })
  assert.deepEqual(await runAgentTask("x", null, async () => ({ ok: true, json: async () => ({ ok: true, result: { ...TASK, decision: "APPROVED" } }) })), { ok: false, error: "OSIRIS answered in an unexpected shape; nothing is shown." })
})

test("the web app holds no model key and makes no model call: OSIRIS is the orchestrator", () => {
  const route = read("app/api/osiris/agents/task/route.ts")
  assert.match(route, /requestWorkbench\("agentTask", \{ objective: body\.objective, context, allow_cloud: body\.allow_cloud === true \}\)/)
  assert.match(route, /readClientJSON\(req\)/)
  assert.doesNotMatch(route, /API_KEY|googleapis|mistral|fetch\(/)
  for (const gone of ["app/api/osiris/agents/chat/route.ts", "lib/osiris/agents.ts"]) assert.equal(existsSync(new URL(`../${gone}`, import.meta.url)), false, gone)
  const adapter = read("lib/osiris/workbench.ts")
  assert.match(adapter, /agentTask: "\/api\/v1\/agents\/task"/)
  const panel = read("components/osiris-agent-task.tsx")
  assert.match(panel, /runAgentTask\(/)
  assert.doesNotMatch(panel, /API_KEY|process\.env|Math\.random|setInterval/)
})

test("the IRIS page runs tasks through OSIRIS and no longer scripts its stages", () => {
  const page = read("app/shift-platform/iris/page.tsx")
  assert.match(page, /const reply = await runAgentTask\(objective, null\)/)
  assert.doesNotMatch(page, /Math\.random|setTimeout|Simulate workflow execution|Brain Agent/)
  assert.match(page, /Quantum Agent Lab decision:/)
})

test("a route record is parsed, a malformed one hides the task, and cloud use is opt-in", async () => {
  const { parseAgentTask, runAgentTask } = await import("../lib/osiris/agent-task.ts")
  const agent = (route) => ({ role: "AURA", text: "t", provider: "ollama:gemma3:4b", text_sha256: "a".repeat(64), firewall: "ACCEPT", findings: [], route })
  const task = (route) => ({
    schema: "osiris-agent-task/v1", task_id: "task-1", objective: "o", evidence_class: "MODEL_OUTPUT", decision: "REVISION_REQUESTED", reason: "r",
    aiden_verdict: null, authority: { execution: "NONE", executed: false }, agents: [agent(route)], events: [],
    receipt: { kind: "agents.task", hash: "b".repeat(64), prev: "", chain_valid: true },
  })
  const good = parseAgentTask(task({ runtime: "ollama", requested_model: "gemma3:4b", resolved_model: "gemma3:4b", resolved_digest: "abc", left_device: false, fallback_used: false }))
  assert.deepEqual(good.agents[0].route, { runtime: "ollama", requestedModel: "gemma3:4b", resolvedModel: "gemma3:4b", digest: "abc", leftDevice: false, fallbackUsed: false })
  assert.equal(parseAgentTask(task(null)).agents[0].route, null)
  assert.equal(parseAgentTask(task({ runtime: "gemini", resolved_model: "x" })), null)   // no left_device: not shown
  const sent = []
  const fetchImpl = async (_url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ ok: true, result: task(null) }) } }
  await runAgentTask("o", null, fetchImpl)
  await runAgentTask("o", null, fetchImpl, true)
  assert.deepEqual(sent.map((b) => b.allow_cloud), [false, true])
})
