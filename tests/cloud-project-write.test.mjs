import assert from "node:assert/strict"
import { test } from "node:test"
import { writeCloudProject } from "../components/workbench/cloud-project-write.ts"

const circuit = { sourceCode: "OPENQASM 3.0;\r\n// Δ\n", language: "openqasm3" }
const project = { ...circuit, id: "project-a", name: "Draft", workspaceId: "workspace-a" }

function mockServer(...replies) {
  const requests = []
  async function send(url, init) {
    requests.push({ url, ...init, body: JSON.parse(init.body) })
    const reply = replies.shift()
    return reply instanceof Response ? reply : Response.json({ ok: true, project: reply })
  }
  return { requests, send }
}

test("create and subsequent saves use fresh action keys and the last acknowledged revision", async () => {
  const { requests, send } = mockServer(...[1, 2, 3].map(revision => ({ ...project, revision })))
  const body = { ...circuit, name: project.name, description: "", workspaceId: project.workspaceId }
  let result = await writeCloudProject({ method: "POST", body }, send)
  assert.equal(result.ok, true)
  for (const revision of [1, 2]) {
    const { id: projectId, revision: expectedRevision } = result.project
    result = await writeCloudProject({ method: "PATCH", body: { ...circuit, projectId, expectedRevision } }, send)
    assert.equal(result.ok, true)
    assert.equal(result.project.revision, revision + 1)
  }
  assert.deepEqual(requests.map(r => r.body), [body, ...[1, 2].map(expectedRevision => ({
    ...circuit, projectId: project.id, expectedRevision,
  }))])
  assert.deepEqual(requests.map(r => r.method), ["POST", "PATCH", "PATCH"])
  const keys = requests.map(r => r.headers["Idempotency-Key"])
  assert.equal(new Set(keys).size, 3)
  for (const key of keys) assert.match(key, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i)
  assert.ok(requests.every(r => r.url === "/api/osiris/projects"))
})

test("unversioned legacy projects do not send a guessed expectedRevision", async () => {
  const { requests, send } = mockServer(project)
  const body = { ...circuit, projectId: project.id, expectedRevision: undefined }
  assert.equal((await writeCloudProject({ method: "PATCH", body }, send)).ok, true)
  assert.equal(Object.hasOwn(requests[0].body, "expectedRevision"), false)
})

test("conflicts never retry, discard the draft, or accept a remote row as the new base", async () => {
  const { requests, send } = mockServer(Response.json({ project: { ...project, revision: 3 } }, { status: 409 }))
  const body = Object.freeze({ ...circuit, projectId: project.id, expectedRevision: 2, sourceCode: "local edits" })
  const result = await writeCloudProject({ method: "PATCH", body }, send)
  assert.equal(result.ok, false)
  assert.equal(result.conflict, true)
  assert.equal(result.project, undefined)
  assert.equal(requests.length, 1)
  assert.deepEqual(requests[0].body, body)
})

test("malformed revisions cannot cause blind PATCH or acknowledge a stale or mismatched snapshot", async () => {
  const { requests, send } = mockServer(project, { ...project, revision: 1 }, { ...project, revision: 2, sourceCode: "other" })
  const patch = expectedRevision => writeCloudProject({
    method: "PATCH", body: { ...circuit, projectId: project.id, expectedRevision },
  }, send)
  for (const invalid of [null, 0, "1", 1.2, NaN, 2 ** 54]) assert.equal((await patch(invalid)).ok, false)
  assert.equal(requests.length, 0)
  for (let i = 0; i < 3; i++) assert.equal((await patch(1)).ok, false)
  assert.equal(requests.length, 3)
})
