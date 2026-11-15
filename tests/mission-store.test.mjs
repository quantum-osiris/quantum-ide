// Tests for the Mission Control data model (lib/osiris/mission-store.ts).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { apply, EMPTY_STATE, isMissionState, MissionError, receiptHashes, summarise } from "../lib/osiris/mission-store.ts"

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8")
let n = 0
const ctx = (extra = {}) => ({ now: "2026-11-15T18:00:00.000Z", newId: () => `id${++n}`, ...extra })
const HASH = "ab".repeat(32)

function seeded() {
  let s = apply(EMPTY_STATE, { type: "project.create", name: "  Bell study ", description: "first" }, ctx())
  const projectId = s.projects[0].id
  s = apply(s, { type: "task.add", projectId, title: "write circuit" }, ctx())
  s = apply(s, { type: "milestone.add", projectId, title: "first run", due: "2026-12-01" }, ctx())
  s = apply(s, { type: "research.add", projectId, kind: "hypothesis", title: "Bell pair is 50/50", statement: "counts" }, ctx())
  return { s, projectId }
}

test("a project is created, edited, archived and restored", () => {
  let { s, projectId } = seeded()
  assert.equal(s.projects[0].name, "Bell study")
  assert.equal(isMissionState(s), true)
  s = apply(s, { type: "project.update", projectId, name: "Bell study 2", description: "" }, ctx())
  assert.equal(s.projects[0].name, "Bell study 2")
  s = apply(s, { type: "project.archive", projectId }, ctx())
  assert.equal(s.projects[0].archived, true)
  s = apply(s, { type: "project.restore", projectId }, ctx())
  assert.equal(s.projects[0].archived, false)
  assert.match(s.projects[0].activity[0].text, /restored/)
  assert.equal(EMPTY_STATE.projects.length, 0, "the empty state is never mutated")
})

test("tasks move between the three columns and milestones toggle", () => {
  let { s, projectId } = seeded()
  const taskId = s.projects[0].tasks[0].id
  assert.equal(s.projects[0].tasks[0].column, "todo")
  s = apply(s, { type: "task.move", projectId, taskId, column: "done" }, ctx())
  assert.deepEqual(summarise(s.projects[0]).tasks, { todo: 0, doing: 0, done: 1, total: 1 })
  assert.throws(() => apply(s, { type: "task.move", projectId, taskId, column: "shipped" }, ctx()), MissionError)
  const milestoneId = s.projects[0].milestones[0].id
  s = apply(s, { type: "milestone.toggle", projectId, milestoneId }, ctx())
  assert.deepEqual(summarise(s.projects[0]).milestones, { done: 1, total: 1 })
  s = apply(s, { type: "task.remove", projectId, taskId }, ctx())
  assert.equal(s.projects[0].tasks.length, 0)
})

test("a research record starts proposed and is verified only with a receipt the service knows", () => {
  let { s, projectId } = seeded()
  const recordId = s.projects[0].research[0].id
  assert.equal(s.projects[0].research[0].state, "proposed")
  // Not approved yet: evidence cannot be attached.
  assert.throws(() => apply(s, { type: "research.verify", projectId, recordId, receiptHash: HASH }, ctx({ receiptKnown: true })), /Approve the record/)
  s = apply(s, { type: "research.approve", projectId, recordId }, ctx())
  assert.equal(s.projects[0].research[0].state, "approved")
  // A hash the service does not know, or no answer from the service, verifies nothing.
  for (const receiptKnown of [false, undefined, "true", 1]) {
    assert.throws(() => apply(s, { type: "research.verify", projectId, recordId, receiptHash: HASH }, ctx({ receiptKnown })), /not in the OSIRIS service's receipt chain/)
  }
  for (const bad of ["", "abc", "zz".repeat(32), HASH + "0", null, 7]) {
    assert.throws(() => apply(s, { type: "research.verify", projectId, recordId, receiptHash: bad }, ctx({ receiptKnown: true })), /64 hexadecimal/)
  }
  assert.equal(s.projects[0].research[0].state, "approved")
  s = apply(s, { type: "research.verify", projectId, recordId, receiptHash: HASH.toUpperCase() }, ctx({ receiptKnown: true }))
  assert.equal(s.projects[0].research[0].state, "verified")
  assert.equal(s.projects[0].research[0].receiptHash, HASH)
  assert.equal(summarise(s.projects[0]).research.verified, 1)
  s = apply(s, { type: "research.unverify", projectId, recordId }, ctx())
  assert.equal(s.projects[0].research[0].state, "unverified")
  assert.equal(s.projects[0].research[0].receiptHash, null)
})

test("no action can set a governance state directly", () => {
  const { s, projectId } = seeded()
  const recordId = s.projects[0].research[0].id
  const added = apply(s, { type: "research.add", projectId, kind: "experiment", title: "x", state: "verified", receiptHash: HASH }, ctx({ receiptKnown: true }))
  const record = added.projects[0].research[1]
  assert.equal(record.state, "proposed")
  assert.equal(record.receiptHash, null)
  assert.throws(() => apply(s, { type: "research.set", projectId, recordId, state: "verified" }, ctx()), /Unknown action/)
  assert.throws(() => apply(s, { type: "research.approve", projectId: "nope", recordId }, ctx()), /No such project/)
})

test("bad input is refused with a message", () => {
  const { s, projectId } = seeded()
  assert.throws(() => apply(s, { type: "project.create", name: "  " }, ctx()), /Project name is required/)
  assert.throws(() => apply(s, { type: "project.create", name: "x".repeat(121) }, ctx()), /longer than 120/)
  assert.throws(() => apply(s, { type: "milestone.add", projectId, title: "m", due: "tomorrow" }, ctx()), /YYYY-MM-DD/)
  assert.throws(() => apply(s, { type: "research.add", projectId, kind: "theorem", title: "t" }, ctx()), /Kind must be one of/)
  assert.throws(() => apply(s, {}, ctx()), /Unknown action/)
})

test("a stored file in another shape is not accepted", () => {
  for (const bad of [null, {}, { schema: "other", projects: [] }, { schema: "osiris-mission-control/v1", projects: [{ id: "a" }] }, []]) {
    assert.equal(isMissionState(bad), false)
  }
})

test("receipt hashes are read from both chains, or nothing is trusted", () => {
  const ok = { slice: { rows: [{ hash: HASH }] }, github: { rows: [{ hash: "CD".repeat(32) }] } }
  assert.deepEqual([...receiptHashes(ok)].sort(), [HASH, "cd".repeat(32)])
  for (const bad of [null, {}, { slice: { rows: [] } }, { slice: { rows: [{}] }, github: { rows: [] } }, { slice: {}, github: { rows: [] } }]) {
    assert.equal(receiptHashes(bad), null)
  }
})

test("the route checks the receipt with the service and the page shows all four states", () => {
  const route = read("app/api/mission/route.ts")
  assert.match(route, /receiptHashes\(await requestWorkbench\("receipts"\)\)/)
  assert.match(route, /catch \{ return false \}/)
  assert.match(route, /verifyLocalRequest\(req\)/)
  assert.match(route, /readClientJSON\(req\)/)
  const page = read("app/mission-control/page.tsx")
  assert.match(page, /GOVERNANCE_STATES\.map/)
  assert.doesNotMatch(page, /Math\.random|setInterval/)
  for (const href of ["/ide-platform/editor", "/ide-platform/terminal", "/dna-notebook"]) assert.ok(page.includes(`href: "${href}"`), href)
})
