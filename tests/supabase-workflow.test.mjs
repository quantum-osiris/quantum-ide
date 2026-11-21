// Tests for the persisted Supabase workflow (project -> task -> OSIRIS proposal -> saved disposition -> UI retrieval).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { parseAgentTask, runAgentTask } from "../lib/osiris/agent-task.ts"
import { apply, agentTaskReceiptHashes, EMPTY_STATE, MissionError } from "../lib/osiris/mission-store.ts"
import {
  STORE_ROUTE,
  SUPABASE_EXPECTED_REF,
  extractSupabaseRef,
  fetchStoreOverview,
  fetchStoreProjectDetail,
  parseStoreDispositionRow,
  parseStoreProjectDetail,
  parseStoreStatus,
  postStoreMutation,
} from "../lib/osiris/supabase-workflow.ts"

const TEST_PROJECT_REF = "tenant-project-ref"

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8")

const PROJECT_ID = "11111111-1111-4111-8111-111111111111"
const TASK_ID = "22222222-2222-4222-8222-222222222222"
const DISP_ID = "33333333-3333-4333-8333-333333333333"
const RECEIPT_HASH = "cd".repeat(32)

test("end-to-end Supabase workflow: project -> task -> OSIRIS proposal -> saved disposition -> UI retrieval", async () => {
  const calls = []
  const db = { projects: [], tasks: [], dispositions: [] }

  const mockFetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    calls.push({ url, method: init.method ?? "GET", body })

    if (url === STORE_ROUTE && (!init.method || init.method === "GET")) {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          status: { configured: true, project_ref: TEST_PROJECT_REF, reason: null },
          projects: db.projects,
        }),
      }
    }

    if (url === STORE_ROUTE && init.method === "POST") {
      if (body.action === "project.create") {
        const proj = { id: PROJECT_ID, name: body.name, description: body.description, archived: false, created_at: "2026-11-16T12:00:00Z" }
        db.projects.push(proj)
        return { ok: true, json: async () => ({ ok: true, result: { project: proj } }) }
      }
      if (body.action === "task.create") {
        const task = {
          id: TASK_ID,
          project_id: body.project_id,
          title: body.title,
          status: body.status ?? "todo",
          created_at: "2026-11-16T12:01:00Z",
          updated_at: "2026-11-16T12:01:00Z",
        }
        db.tasks.push(task)
        return { ok: true, json: async () => ({ ok: true, result: { task } }) }
      }
      if (body.action === "task.update") {
        const task = db.tasks.find((t) => t.id === body.task_id)
        task.status = body.status
        return { ok: true, json: async () => ({ ok: true, result: { task } }) }
      }
      if (body.action === "project.detail") {
        const proj = db.projects.find((p) => p.id === body.project_id)
        return {
          ok: true,
          json: async () => ({
            ok: true,
            result: {
              project: {
                ...proj,
                osiris_tasks: db.tasks.filter((t) => t.project_id === proj.id),
                osiris_dispositions: db.dispositions.filter((d) => d.project_id === proj.id),
              },
            },
          }),
        }
      }
    }

    if (url === "/api/osiris/agents/task" && init.method === "POST") {
      const saved = {
        id: DISP_ID,
        project_id: body.project_id,
        task_id: body.task_id,
        council_task_id: "council-42",
        objective_sha256: "ef".repeat(32),
        objective_excerpt: body.objective,
        decision: "PENDING_HUMAN_APPROVAL",
        reason: "AIDEN reviewed and marked PROCEED; awaiting operator authorization.",
        aiden_verdict: "PROCEED",
        allow_cloud: false,
        receipt_kind: "agents.task",
        receipt_hash: RECEIPT_HASH,
        executed: false,
        created_at: "2026-11-16T12:02:00Z",
      }
      db.dispositions.push(saved)
      return {
        ok: true,
        json: async () => ({
          ok: true,
          result: {
            schema: "osiris-agent-task/v1",
            task_id: "council-42",
            objective: body.objective,
            evidence_class: "MODEL_OUTPUT",
            decision: "PENDING_HUMAN_APPROVAL",
            reason: saved.reason,
            aiden_verdict: "PROCEED",
            authority: { execution: "NONE", executed: false },
            agents: [{ role: "AURA", text: "Proposal", provider: "ollama:gemma3:4b", text_sha256: "11".repeat(32), firewall: "ACCEPT", findings: [], route: null }],
            events: [{ seq: 1, actor: "OSIRIS", event: "TASK_ACCEPTED", detail: "ok" }],
            receipt: { kind: "agents.task", hash: RECEIPT_HASH, prev: "00".repeat(32), chain_valid: true },
            saved_disposition: saved,
          },
        }),
      }
    }
    throw new Error(`Unexpected call: ${url}`)
  }

  // 1. Check store readiness
  const overview = await fetchStoreOverview(mockFetch)
  assert.equal(overview.status.configured, true)
  assert.equal(overview.status.projectRef, TEST_PROJECT_REF)
  assert.equal(extractSupabaseRef("https://demo-proj123.supabase.co"), "demo-proj123")
  assert.equal(extractSupabaseRef("https://example.com"), "")
  assert.equal(typeof SUPABASE_EXPECTED_REF, "string")

  // 2. Create project
  const createdProj = await postStoreMutation({ action: "project.create", name: "HP-004 Audit", description: "9-basis stabilizer" }, mockFetch)
  assert.equal(createdProj.ok, true)

  // 3. Create task & move to doing
  const createdTask = await postStoreMutation({ action: "task.create", project_id: PROJECT_ID, title: "Verify layout lock" }, mockFetch)
  assert.equal(createdTask.ok, true)
  const movedTask = await postStoreMutation({ action: "task.update", task_id: TASK_ID, status: "doing" }, mockFetch)
  assert.equal(movedTask.ok, true)

  // 4. Run OSIRIS council proposal scoped to project + task
  const taskReply = await runAgentTask("Draft layout-locked transpilation check", "Project: HP-004 Audit", mockFetch, false, {
    projectId: PROJECT_ID,
    taskId: TASK_ID,
  })
  assert.equal(taskReply.ok, true)
  assert.equal(taskReply.task.savedDisposition?.id, DISP_ID)
  assert.equal(taskReply.task.savedDisposition?.projectId, PROJECT_ID)
  assert.equal(taskReply.task.savedDisposition?.taskId, TASK_ID)
  assert.equal(taskReply.task.savedDisposition?.receiptHash, RECEIPT_HASH)

  // 5. Retrieve full persisted state for UI
  const detailReply = await fetchStoreProjectDetail(PROJECT_ID, mockFetch)
  assert.equal(detailReply.ok, true)
  assert.equal(detailReply.detail.tasks.length, 1)
  assert.equal(detailReply.detail.tasks[0].column, "doing")
  assert.equal(detailReply.detail.dispositions.length, 1)
  assert.equal(detailReply.detail.dispositions[0].councilTaskId, "council-42")
  assert.equal(detailReply.detail.dispositions[0].receiptHash, RECEIPT_HASH)
  assert.equal(detailReply.detail.dispositions[0].executed, false)
})

test("unconfigured or tampered Supabase payloads fail closed", async () => {
  assert.deepEqual(
    parseStoreStatus({ configured: false, project_ref: TEST_PROJECT_REF, reason: "NOT_CONFIGURED" }),
    { configured: false, projectRef: TEST_PROJECT_REF, reason: "NOT_CONFIGURED", reachable: true },
  )
  // executed: true is never accepted in a disposition or agent task
  const badDisp = {
    id: DISP_ID,
    project_id: PROJECT_ID,
    council_task_id: "c-1",
    decision: "PENDING_HUMAN_APPROVAL",
    receipt_hash: RECEIPT_HASH,
    executed: true,
  }
  assert.equal(parseStoreDispositionRow(badDisp), null)
  assert.equal(
    parseStoreProjectDetail({
      id: PROJECT_ID,
      name: "P",
      osiris_tasks: [],
      osiris_dispositions: [badDisp],
    }),
    null,
  )
  assert.equal(
    parseAgentTask({
      schema: "osiris-agent-task/v1",
      task_id: "c-1",
      objective: "o",
      evidence_class: "MODEL_OUTPUT",
      decision: "PENDING_HUMAN_APPROVAL",
      reason: "r",
      aiden_verdict: "PROCEED",
      authority: { execution: "NONE", executed: false },
      agents: [],
      events: [],
      receipt: { kind: "agents.task", hash: RECEIPT_HASH, chain_valid: true },
      saved_disposition: badDisp,
    }),
    null,
  )
})

test("local Mission Control records council dispositions only when the receipt is verified in OSIRIS's chain", () => {
  let n = 0
  const ctx = (extra = {}) => ({ now: "2026-11-16T12:00:00.000Z", newId: () => `id${++n}`, ...extra })
  let s = apply(EMPTY_STATE, { type: "project.create", name: "Local Bell" }, ctx())
  const projectId = s.projects[0].id
  s = apply(s, { type: "task.add", projectId, title: "Check parity" }, ctx())
  const taskId = s.projects[0].tasks[0].id

  // Unverified receipt is rejected
  assert.throws(
    () =>
      apply(
        s,
        {
          type: "disposition.record",
          projectId,
          taskId,
          councilTaskId: "task-9",
          objectiveExcerpt: "Check parity",
          decision: "PENDING_HUMAN_APPROVAL",
          reason: "ok",
          aidenVerdict: "PROCEED",
          receiptHash: RECEIPT_HASH,
        },
        ctx({ receiptKnown: false }),
      ),
    MissionError,
  )

  // Verified receipt in agentTasks chain succeeds
  const hashes = agentTaskReceiptHashes({ chain_valid: true, rows: [{ hash: RECEIPT_HASH.toUpperCase() }] })
  assert.equal(hashes.has(RECEIPT_HASH), true)
  assert.equal(agentTaskReceiptHashes({ chain_valid: false, rows: [{ hash: RECEIPT_HASH }] }), null)

  s = apply(
    s,
    {
      type: "disposition.record",
      projectId,
      taskId,
      councilTaskId: "task-9",
      objectiveExcerpt: "Check parity",
      decision: "PENDING_HUMAN_APPROVAL",
      reason: "ok",
      aidenVerdict: "PROCEED",
      receiptHash: RECEIPT_HASH,
    },
    ctx({ receiptKnown: true }),
  )
  assert.equal(s.projects[0].dispositions.length, 1)
  assert.equal(s.projects[0].dispositions[0].taskId, taskId)
  assert.equal(s.projects[0].dispositions[0].receiptHash, RECEIPT_HASH)
})

test("Next.js store route holds zero Supabase secrets and delegates through the loopback workbench", () => {
  const route = read("app/api/osiris/workbench/store/route.ts")
  assert.match(route, /verifyLocalRequest\(req\)/)
  assert.match(route, /readClientJSON\(req\)/)
  assert.match(route, /requestWorkbench\("storeStatus"\)/)
  assert.doesNotMatch(route, /SUPABASE_SERVICE_KEY|createClient|@supabase|supabase\.co/)
})
