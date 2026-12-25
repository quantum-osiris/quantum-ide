// Local routes use the real Next server, Supabase SDK, pg pool, SQL and simulation engine.
// Only the identity/legacy service is replaced with an in-process synthetic fixture.
import { createServer } from "node:http"
import { randomUUID } from "node:crypto"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { setTimeout as delay } from "node:timers/promises"
import assert from "node:assert/strict"
import { jcsSha256Hex } from "../lib/osiris/jcs.ts"
const mode = process.env.QAL_HTTP_TEST_MODE ?? "neon"
assert.ok(["neon", "legacy", "shadow-outage", "primary-outage"].includes(mode))
const enabled = ["neon", "primary-outage"].includes(mode)
const connection = new URL(process.env.NEON_DATABASE_URL)
const local = connection.hostname === "127.0.0.1" && process.env.QAL_LOCAL_PG_TEST === "1"
if (!local) {
  assert.match(connection.pathname, /^\/qal_test_[a-z0-9_]{6,48}$/)
  assert.match(connection.hostname, /^ep-[-a-z0-9]+-pooler\.[a-z0-9.-]+\.neon\.tech$/)
  assert.equal(process.env.NEON_TEST_ENDPOINT, connection.hostname.split(".")[0].replace(/-pooler$/, ""))
}
assert.equal(process.env.VERCEL, undefined)
const orgId = randomUUID(),
  workspaceId = randomUUID(),
  user = randomUUID(),
  other = randomUUID(),
  alt = randomUUID()
const fixtures = new Map()
const token = "test.owner.session",
  foreign = "test.foreign.session"
let revoked = false,
  legacyUnavailable = false
const identity = createServer(async (req, res) => {
  const actor =
    req.headers.authorization === "Bearer " + token
      ? user
      : req.headers.authorization === "Bearer " + foreign
        ? other
        : null
  const url = new URL(req.url, "http://127.0.0.1")
  const send = (data, status = 200) => {
    res.writeHead(status, { "Content-Type": "application/json" })
    res.end(JSON.stringify(data))
  }
  if (!actor) return send({ message: "Unauthorized" }, 401)
  if (url.pathname === "/auth/v1/user")
    return send({ id: actor, role: "authenticated", aud: "authenticated" })
  const table = url.pathname.split("/").at(-1)
  const matches = (row) =>
    Array.from(url.searchParams).every(
      ([key, val]) => !val.startsWith("eq.") || String(row[key]) === val.slice(3),
    )
  if (table === "organization_members")
    return send(
      revoked
        ? []
        : [{ org_id: actor === user ? orgId : alt, user_id: actor, role: "owner" }].filter(matches),
    )
  if (table === "workspaces") return send([{ id: workspaceId, org_id: orgId }].filter(matches))
  if (["substrate_nodes", "benchmark_runs"].includes(table)) return send([])
  if (table === "projects") {
    if (legacyUnavailable && req.method !== "GET") return send({ message: "Synthetic write outage" }, 403)
    let buf = ""
    for await (const chunk of req) buf += chunk
    if (req.method === "POST") {
      const row = JSON.parse(buf)
      fixtures.set(row.id, row)
      return send(null, 201)
    }
    const data = [...fixtures.values()].filter(matches)
    if (req.method === "PATCH") {
      for (const row of data) Object.assign(row, JSON.parse(buf))
      return send(data[0] ? { id: data[0].id } : null)
    }
    return send(data)
  }
  send({}, 404)
})
identity.listen(0, "127.0.0.1")
await once(identity, "listening")
const port = Number(process.env.QAL_TEST_PORT ?? 32891)
const base = "http://127.0.0.1:" + port
const next = spawn(
  process.execPath,
  ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "-p", String(port)],
  {
    detached: process.platform !== "win32",
    stdio: ["ignore", "inherit", "inherit"],
    env: {
      ...Object.fromEntries(
        [
          "PATH",
          "HOME",
          "SystemRoot",
          "TMPDIR",
          "TEMP",
          "TMP",
          "NODE_EXTRA_CA_CERTS",
          "NEXT_TURBOPACK_EXPERIMENTAL_USE_SYSTEM_TLS_CERTS",
          "NEON_DATABASE_URL",
          "QAL_LOCAL_PG_TEST",
        ]
          .filter((key) => process.env[key] !== undefined)
          .map((key) => [key, process.env[key]]),
      ),
      NEXT_TELEMETRY_DISABLED: "1",
      NEON_DATABASE_URL: mode === "neon" ? process.env.NEON_DATABASE_URL : "",
      FF_NEON_RESEARCH: enabled ? "1" : "0",
      FF_NEON_WRITE: enabled ? "1" : "0",
      FF_NEON_SHADOW: mode === "shadow-outage" ? "1" : "0",
      FF_NEON_RECEIPTS: enabled ? "1" : "0",
      OSIRIS_WORKSPACE_SUPABASE_URL: "http://127.0.0.1:" + identity.address().port,
      OSIRIS_WORKSPACE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic",
    },
  },
)
let requests = 0
async function call(path, status, method = "GET", data, auth = token, key) {
  const headers = { "content-type": "application/json" }
  if (auth) headers.authorization = "Bearer " + auth
  if (key) headers["idempotency-key"] = key
  const res = await fetch(base + "/api/osiris/" + path, {
    method,
    headers,
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(90000),
  })
  const json = await res.json().catch(() => ({ error_code: "NON_JSON" }))
  assert.equal(
    res.status,
    status,
    method + " " + path.split("?")[0] + " " + String(json.error_code || res.status),
  )
  assert.match(res.headers.get("cache-control"), /no-store/)
  requests++
  return json
}
try {
  for (let i = 0; i < 120; i++) {
    if (next.exitCode !== null) throw new Error("server stopped")
    if (
      await fetch(base + "/api/osiris/projects").then(
        () => true,
        () => false,
      )
    )
      break
    await delay(250)
  }
  await call("projects", 401, "GET", undefined, null)
  if (!enabled) {
    const projects = await call("projects?orgId=" + orgId, 200)
    assert.deepEqual(projects.projects, [])
    await call("research-projects?orgId=" + orgId, 404)
  } else if (mode === "primary-outage") {
    await call("projects?orgId=" + orgId, 503)
    await call("execution-receipts?orgId=" + orgId, 503)
    await call("research-projects?orgId=" + orgId, 503)
  } else {
    const sourceCode =
      'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nx q[0];\nc[0] = measure q[0];\nc[1] = measure q[1];\n'
    const record = { orgId, workspaceId, sourceCode, language: "openqasm3", name: "Fixture" }
    const key = randomUUID()
    await call("projects", 404, "POST", { ...record, workspaceId: randomUUID() })
    const saved = await call("projects", 200, "POST", record, token, key)
    assert.equal(saved.compatibilitySync, "complete")
    assert.equal(fixtures.size, 1)
    assert.equal((await call("projects", 200, "POST", record, token, key)).project.id, saved.project.id)
    await call("projects", 409, "POST", { ...record, name: "different" }, token, key)
    await call("projects?orgId=" + orgId, 403, "GET", undefined, foreign)
    const patch = { projectId: saved.project.id, expectedRevision: 1, name: "Edited" }
    await call("projects", 404, "PATCH", patch, foreign)
    assert.equal((await call("projects", 200, "PATCH", patch)).project.revision, 2)
    assert.equal(fixtures.get(saved.project.id).name, "Edited")
    await call("projects", 409, "PATCH", patch)
    assert.equal((await call("projects?orgId=" + orgId, 200)).projects[0].name, "Edited")
    fixtures.get(saved.project.id).zenodo_doi = "10.0000/synthetic"
    assert.equal((await call("projects?orgId=" + orgId, 200)).projects[0].zenodoDoi, "10.0000/synthetic")
    const editKey = randomUUID()
    const retry = { ...patch, expectedRevision: 2, name: "Retry" }
    legacyUnavailable = true
    assert.equal((await call("projects", 200, "PATCH", retry, token, editKey)).compatibilitySync, "pending")
    legacyUnavailable = false
    const recovered = await call("projects", 200, "PATCH", retry, token, editKey)
    assert.equal(recovered.compatibilitySync, "complete")
    assert.equal(recovered.project.revision, 3)
    assert.equal(fixtures.get(saved.project.id).name, "Retry")
    assert.equal(fixtures.get(saved.project.id).zenodo_doi, "10.0000/synthetic")
    const research = await call("research-projects", 201, "POST", {
      action: "project.create",
      orgId,
      workspaceId,
      title: "Fixture",
    })
    const input = {
      orgId,
      action: "run.simulate",
      projectId: research.project.projectId,
      source: sourceCode,
      shots: 64,
      seed: 9,
    }
    const simulated = await call("research-projects", 201, "POST", input)
    assert.equal(simulated.outputCounts["01"], 64)
    assert.equal(simulated.run.hardware, false)
    await call("research-projects", 403, "POST", { ...input, action: "run.record" })
    const paddedRecord = await call("research-projects", 403, "POST", { ...input, action: " \trun.record\n" })
    assert.equal(paddedRecord.error_code, "TRUSTED_RECORDER_REQUIRED")
    const paddedSimulation = await call("research-projects", 400, "POST", {
      ...input, action: "\u00a0run.simulate ", backendName: "unapproved-backend",
    })
    assert.equal(paddedSimulation.error_code, "INVALID_SIMULATOR_BACKEND")
    await call("research-projects?orgId=" + orgId, 403, "GET", undefined, foreign)
    const receiptJson = { hardware: false, test: true }
    const receipt = {
      orgId,
      workspaceId,
      receiptId: randomUUID(),
      nodeId: "test-node",
      ledgerSequence: 0,
      evidenceClass: "SIMULATED",
      receiptJson,
      receiptSha256: jcsSha256Hex(receiptJson),
      sourceSha256: "a".repeat(64),
      qasmSha256: "b".repeat(64),
      outputSha256: "c".repeat(64),
      capsuleSha256: "d".repeat(64),
      entrySha256: "e".repeat(64),
      previousEntrySha256: "0".repeat(64),
    }
    await call("execution-receipts", 201, "POST", receipt)
    await call("execution-receipts", 200, "POST", receipt)
    await call("execution-receipts", 422, "POST", { ...receipt, receiptJson: { hardware: true } })
    await call("execution-receipts?orgId=" + orgId, 200)
    revoked = true
    await call("projects?orgId=" + orgId, 403)
  }
  console.log("PASS HTTP", requests, "requests. Synthetic auth, workspace and legacy projection.")
} finally {
  if (next.exitCode === null) {
    if (process.platform === "win32") next.kill()
    else process.kill(-next.pid, "SIGTERM")
    await once(next, "exit")
  }
  identity.closeAllConnections()
  identity.close()
}
