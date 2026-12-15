// Projects & Tasks: no hand-made VERIFIED, opportunities route by projectId, QPU figure from the ledger.
import { test } from "node:test"
import assert from "node:assert/strict"
import { QUANTUM_TEMPLATES, sha256Hex, simulateSource } from "../lib/quantum/engine.ts"
import { INITIAL_OPPORTUNITIES, INITIAL_PROJECTS, INITIAL_TASKS, MEASURED_QEC_FEZ_ROWS, VERIFIED_EVIDENCE_LEDGER } from "../lib/quantum/workspace-data.ts"
import { canVerifyTask, demoteUnbackedVerified, nextManualStatus, projectForOpportunity, qpuEvidenceSummary, receiptRecomputes } from "../lib/quantum/task-gate.ts"

test("people can move a card to review but never to VERIFIED", () => {
  assert.equal(nextManualStatus("BACKLOG"), "IN_PROGRESS")
  assert.equal(nextManualStatus("IN_PROGRESS"), "IN_REVIEW")
  assert.equal(nextManualStatus("IN_REVIEW"), null)
  assert.equal(nextManualStatus("VERIFIED"), null)
})

test("no seed task starts VERIFIED, and saved unbacked VERIFIED cards are demoted", () => {
  assert.equal(INITIAL_TASKS.filter((t) => t.status === "VERIFIED").length, 0)
  const out = demoteUnbackedVerified([{ id: "a", status: "VERIFIED" }, { id: "b", status: "VERIFIED", verifiedReceiptId: "sim-1" }, { id: "c", status: "BACKLOG" }])
  assert.deepEqual(out.map((t) => t.status), ["IN_REVIEW", "VERIFIED", "BACKLOG"])
  assert.deepEqual(demoteUnbackedVerified("junk"), [])
})

const D = { templates: QUANTUM_TEMPLATES, sha256Hex }

function run(templateId) {
  const t = QUANTUM_TEMPLATES.find((x) => x.id === templateId)
  return { t, sim: simulateSource(t.source, { shots: 256, seed: 7 }) }
}

test("a task is verified only by an intact receipt for its own circuit", () => {
  const task = { id: "x", projectId: "proj-qldpc", title: "t", status: "IN_REVIEW", priority: "P1", assignee: "a", linkedTemplateId: QUANTUM_TEMPLATES[0].id, createdAt: "" }
  const { sim } = run(QUANTUM_TEMPLATES[0].id)
  assert.ok(sim.receipt && receiptRecomputes(sim.receipt, sha256Hex))
  assert.deepEqual(canVerifyTask(task, sim.receipt, D), { ok: true, receiptId: sim.receipt.receipt_id })
  assert.equal(canVerifyTask(task, null, D).ok, false)
  assert.equal(canVerifyTask({ ...task, status: "IN_PROGRESS" }, sim.receipt, D).ok, false)
  assert.equal(canVerifyTask({ ...task, linkedTemplateId: undefined }, sim.receipt, D).ok, false)
  const other = run(QUANTUM_TEMPLATES[1].id).sim
  assert.match(canVerifyTask(task, other.receipt, D).reason, /different circuit/)
  assert.match(canVerifyTask(task, { ...sim.receipt, shots: sim.receipt.shots + 1 }, D).reason, /altered/)
})

test("every opportunity names an existing project; NSF card is PESOSE, not the expired POSE", () => {
  const ids = INITIAL_PROJECTS.map((p) => p.id)
  for (const o of INITIAL_OPPORTUNITIES) assert.ok(projectForOpportunity(o, ids), o.id)
  const nsf = INITIAL_OPPORTUNITIES.find((o) => /NSF/.test(o.organization))
  assert.equal(projectForOpportunity(nsf, ids), "proj-compiler")
  assert.match(nsf.organization, /NSF 26-506/)
  assert.doesNotMatch(nsf.sourceUrl, /pathways-enable-open-source-ecosystems-pose/)
})

test("QPU evidence figure counts only hardware-attested, supported records", () => {
  // SUPPORTED hardware records: HP-004 + 4 Dec-2026 Heron r2 records
  assert.deepEqual(qpuEvidenceSummary(VERIFIED_EVIDENCE_LEDGER), { shots: 585728 + 704512 + 368640 + 36864 + 61440, dois: 5 })
})

test("ibm_fez table rows carry their Pauli sector and the published d=7,R=7 values", () => {
  for (const r of MEASURED_QEC_FEZ_ROWS) {
    assert.match(r.sector, /^(bit_flip_z|phase_flip_x)$/)
    assert.ok(Math.abs(r.majorityErrorPct / r.mwpmErrorPct - r.suppressionFactor) < 0.05, JSON.stringify(r))
  }
  const top = MEASURED_QEC_FEZ_ROWS.find((r) => r.sector === "bit_flip_z" && r.distance === 7 && r.rounds === 7)
  assert.deepEqual([top.majorityErrorPct, top.mwpmErrorPct, top.suppressionFactor], [9.74, 1.35, 7.22])
})
