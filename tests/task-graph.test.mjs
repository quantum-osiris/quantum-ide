// Phase C tests: preview isolation (REQ-Q-1, G-8, G-9), server-owned task graph parser (REQ-GRAPH-3, REQ-EV-6),
// and loopback guardrails on /api/osiris/workbench/task-graph.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { QUANTUM_TEMPLATES } from "../lib/quantum/engine.ts"
import { handleTaskRequest } from "../lib/osiris/task-runtime.ts"
import {
  TASK_GRAPH_STATES,
  isGraphId,
  parseTaskGraphDetailResponse,
  parseTaskGraphsResponse,
} from "../lib/osiris/task-graph.ts"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")
const BELL = QUANTUM_TEMPLATES.find((t) => t.id === "bell-2q").source

test("REQ-Q-1 / G-8 / G-9: IDE preview engine results are PREVIEW / PREVIEW_COMPLETE and never VERIFIED", () => {
  const info = handleTaskRequest({ action: "info" })
  assert.equal(info.httpStatus, 200)
  assert.equal(info.body.evidenceClass, "PREVIEW")
  assert.equal(info.body.authoritative, false)
  assert.ok(!info.body.statuses.includes("VERIFIED"))
  assert.ok(info.body.statuses.includes("PREVIEW_COMPLETE"))

  // Circuit simulation preview
  const simRes = handleTaskRequest({
    action: "create_and_execute",
    sourceKind: "circuit",
    title: "Bell preview",
    source: BELL,
    shots: 512,
    noisePreset: "qccd",
  })
  assert.equal(simRes.httpStatus, 200)
  assert.equal(simRes.body.task.status, "PREVIEW_COMPLETE")
  assert.equal(simRes.body.task.execution.evidenceClass, "PREVIEW")
  assert.equal(simRes.body.task.execution.hardware, false)
  assert.equal(simRes.body.task.execution.metrics.noisePresetLabel, "ILLUSTRATIVE")
  assert.equal(simRes.body.verification.verified, false)
  assert.equal(simRes.body.verification.previewOnly, true)

  // QEC syndrome preview
  const qecRes = handleTaskRequest({
    action: "create_and_execute",
    sourceKind: "qec",
    title: "Steane syndrome preview",
  })
  assert.equal(qecRes.httpStatus, 200)
  assert.notEqual(qecRes.body.task.status, "VERIFIED")
  assert.equal(qecRes.body.task.execution.evidenceClass, "PREVIEW")
  assert.equal(qecRes.body.verification.verified, false)

  // Workspace component never promotes /api/osiris/tasks response to VERIFIED
  const workspaceSrc = read("components/workbench/quantum-workspace.tsx")
  assert.doesNotMatch(workspaceSrc, /rt\.status === "VERIFIED" \? "VERIFIED"/)
  assert.match(workspaceSrc, /PREVIEW_COMPLETE/)
})

test("REQ-GRAPH-3 & REQ-EV-6: task-graph parser enforces server-owned states and flags inconsistent VERIFIED", () => {
  assert.deepEqual([...TASK_GRAPH_STATES], [
    "DRAFT",
    "AWAITING_APPROVAL",
    "AUTHORIZED",
    "EXECUTING",
    "VERIFYING",
    "VERIFIED",
    "FAILED",
    "BLOCKED",
    "CANCELLED",
  ])
  assert.equal(isGraphId("graph-0123456789ab"), true)
  assert.equal(isGraphId("../etc/passwd"), false)
  assert.equal(isGraphId("graph-XYZ"), false)

  const list = parseTaskGraphsResponse({
    chain_valid: false,
    chain_error: "line 2: hash mismatch",
    receipt_count: 5,
    graphs: [
      {
        graph_id: "graph-0123456789ab",
        objective: "Test graph",
        status: "AWAITING_APPROVAL",
        node_count: 2,
        state_counts: { AWAITING_APPROVAL: 2 },
        created_ms: 1000,
        updated_ms: 2000,
      },
    ],
  })
  assert.ok(list)
  assert.equal(list.chainValid, false)
  assert.equal(list.chainError, "line 2: hash mismatch")
  assert.equal(parseTaskGraphsResponse({ graphs: [] }), null)

  // Consistent VERIFIED requires BOTH integrity=PASS and acceptance=PASS
  const validDetail = parseTaskGraphDetailResponse({
    chain_valid: true,
    graph: {
      graph_id: "graph-0123456789ab",
      objective: "Verify Bell",
      status: "VERIFIED",
      workdir: "/repo",
      nodes: [
        {
          node_id: "n1",
          title: "Read",
          kind: "run_command",
          state: "VERIFIED",
          tier: "READ",
          policy_decision: "ALLOW",
          policy_reasons: ["read"],
          depends_on: [],
          action_digest: "a".repeat(64),
          argv: ["ls"],
          cwd: "/repo",
          verification: { integrity: "PASS", acceptance: "PASS", verifier_version: "task-verifier/1.0", verifier_pid: 42, code: "VERIFIED" },
        },
      ],
    },
    receipts: [],
  })
  assert.ok(validDetail)
  assert.equal(validDetail.nodes[0].consistent, true)

  // Forged VERIFIED without passing integrity & acceptance is flagged inconsistent
  const forgedDetail = parseTaskGraphDetailResponse({
    chain_valid: true,
    graph: {
      graph_id: "graph-0123456789ab",
      objective: "Forged",
      status: "VERIFIED",
      workdir: "/repo",
      nodes: [
        {
          node_id: "n1",
          title: "Tampered",
          kind: "run_command",
          state: "VERIFIED",
          tier: "MUTATE",
          policy_decision: "ASK",
          policy_reasons: [],
          depends_on: [],
          action_digest: "b".repeat(64),
          verification: { integrity: "FAIL", acceptance: "PASS", verifier_version: "task-verifier/1.0", verifier_pid: 42, code: "INTEGRITY_FAIL" },
        },
      ],
    },
    receipts: [],
  })
  assert.ok(forgedDetail)
  assert.equal(forgedDetail.nodes[0].consistent, false)
})

test("task-graph workbench route enforces loopback checks, human-only approval, and Mission Control mounts the board", () => {
  const routeSrc = read("app/api/osiris/workbench/task-graph/route.ts")
  assert.match(routeSrc, /verifyLocalRequest\(req\)/)
  assert.match(routeSrc, /readClientJSON\(req\)/)
  assert.match(routeSrc, /actor_origin !== "human"/)
  assert.match(routeSrc, /actor_origin: "human"/)

  const mcSrc = read("app/mission-control/page.tsx")
  assert.match(mcSrc, /import \{ OsirisTaskGraph \} from "@\/components\/osiris-task-graph"/)
  assert.match(mcSrc, /<OsirisTaskGraph/)
})
