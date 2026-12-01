import assert from "node:assert/strict"
import test from "node:test"
import { callWorker } from "../lib/osiris/worker-client.ts"

const env = { OSIRIS_API_BASE_URL: "http://worker.test", OSIRIS_API_SESSION_TOKEN: "tok" }
const reply = (status, body) => async () => new Response(JSON.stringify(body), { status })

test("worker client fails closed without a session token", async () => {
  const r = await callWorker("/api/v1/models", { method: "GET" }, {}, reply(200, {}))
  assert.equal(r.ok, false)
  assert.equal(r.error_code, "WORKER_UNAUTHENTICATED")
})

test("worker client passes through a 1.8 response and sends the token header", async () => {
  let seen
  const f = async (url, init) => {
    seen = { url, headers: init.headers }
    return new Response(JSON.stringify({ api_version: "1.8.0", models: [] }), { status: 200 })
  }
  const r = await callWorker("/api/v1/models", { method: "GET" }, env, f)
  assert.equal(r.ok, true)
  assert.equal(seen.url, "http://worker.test/api/v1/models")
  assert.equal(seen.headers["X-OSIRIS-Token"], "tok")
})

test("worker client rejects old API versions, auth failures and unreachable workers", async () => {
  assert.equal((await callWorker("/x", { method: "GET" }, env, reply(200, { api_version: "1.7.0" }))).error_code, "WORKER_API_TOO_OLD")
  assert.equal((await callWorker("/x", { method: "GET" }, env, reply(401, {}))).error_code, "WORKER_UNAUTHENTICATED")
  const down = async () => {
    throw new Error("ECONNREFUSED")
  }
  assert.equal((await callWorker("/x", { method: "GET" }, env, down)).error_code, "WORKER_UNREACHABLE")
})
