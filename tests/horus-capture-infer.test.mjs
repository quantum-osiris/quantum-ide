import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { inferStudioDraft } from "../lib/horus/capture-infer.ts"

const env = { NODE_ENV: "development" }
const response = { provider: "ollama", model: "local:7b", text: "draft", capability_class: "live_inference", is_fixture: false }
const ready = async () => true
function req(body = { prompt: "test" }, headers = {}) {
  const h = new Headers({
    host: "127.0.0.1:3000",
    origin: "http://127.0.0.1:3000",
    "content-type": "application/json",
  })
  for (const [k, v] of Object.entries(headers)) {
    if (v === null) h.delete(k)
    else h.set(k, v)
  }
  return new Request("http://127.0.0.1:3000/api/horus/capture-infer", {
    method: "POST", headers: h, body: JSON.stringify(body),
  })
}

test("local proxy is closed on hosted builds, untrusted origins and malformed targets", async () => {
  let called = 0
  const post = async () => { called++; return Response.json(response) }
  for (const override of [
    { VERCEL: "1" }, { NODE_ENV: "production" }, { HORUS_HOSTED: "1" },
    { HORUS_LOCAL_URL: "http://example.org:8775" },
    { HORUS_LOCAL_URL: "http://localhost:8775/api/sessions" },
    { HORUS_LOCAL_URL: "http://name:password@localhost:8775" },
    { HORUS_LOCAL_URL: "http://localhost:8775?redirect=x" },
  ]) {
    const r = await inferStudioDraft(req(), { ...env, ...override }, post, ready)
    assert.equal(r.status, 503)
  }
  for (const h of [
    { origin: null }, { origin: "https://127.0.0.1:3000" }, { origin: "http://127.0.0.1:3001" },
    { host: "example.org", origin: "http://example.org" },
    { host: "localhost:3001", origin: "http://localhost:3001" },
    { "x-forwarded-for": "10.0.0.8" }, { "x-forwarded-host": "example.org" },
    { "x-forwarded-proto": "https" }, { "x-forwarded-port": "3001" }, { "x-forwarded-for": "" },
    { "sec-fetch-site": "cross-site" },
  ]) {
    const r = await inferStudioDraft(req(undefined, h), env, post, ready)
    assert.equal(r.status, 403)
  }
  assert.equal(called, 0)
})

test("the request supplies only a prompt and cannot choose the provider, model, endpoint or memory", async () => {
  let called = 0
  const post = async () => { called++; return Response.json(response) }
  for (const body of [
    {}, null, [], { prompt: " " }, { prompt: "hello", provider: "auto" },
    { prompt: "hello", with_memory: true }, { prompt: "hello", model: "different" },
    { prompt: "hello", url: "http://localhost" }, { prompt: "a\u0000" },
  ]) assert.equal((await inferStudioDraft(req(body), env, post, ready)).status, 400)
  assert.equal((await inferStudioDraft(req({ prompt: "Φ".repeat(33000) }), env, post, ready)).status, 413)
  assert.equal((await inferStudioDraft(req(undefined, { "content-type": "text/plain" }), env, post, ready)).status, 415)
  assert.equal(called, 0)
})

test("explicit action forwards to one endpoint, omits cookies and secrets and only returns a draft", async () => {
  const home = await mkdtemp(join(tmpdir(), "horus-test-"))
  try {
    const options = { ...env, HORUS_HOME: home }
    let called = 0
    let upstream
    const post = async (url, init) => {
      called++
      upstream = { url, init }
      return Response.json({ ...response, metadata: { private: "omit" } })
    }
    assert.equal((await inferStudioDraft(req(), options, post)).status, 503)
    await writeFile(join(home, "serve.token"), "offline-marker")
    const r = await inferStudioDraft(req(undefined, { authorization: "Bearer browser", cookie: "hidden" }), options, post)
    assert.equal(called, 1)
    assert.equal(r.status, 200)
    assert.match(r.headers.get("cache-control"), /no-store/)
    assert.deepEqual(await r.json(), { text: "draft", model: "local:7b" })
    assert.equal(upstream.url, "http://127.0.0.1:8775/api/infer")
    assert.equal(upstream.init.redirect, "error")
    assert.equal(upstream.init.credentials, "omit")
    assert.doesNotMatch(JSON.stringify(upstream), /offline-marker|browser|hidden/)
    const payload = JSON.parse(upstream.init.body)
    assert.equal(payload.provider, "ollama")
    assert.equal(payload.with_memory, false)
    assert.equal(payload.prompt, "test")
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test("unverified, fixture, oversized and failed responses never supply drafts or private error details", async () => {
  for (const invalid of [
    { is_fixture: true }, { is_fixture: undefined }, { capability_class: "unverified" },
    { provider: "other" }, { text: "" }, { model: null }, { model: "tag\0" },
    { text: "unusable\0draft" }, { text: "字".repeat(50001) },
  ]) {
    const r = await inferStudioDraft(req(), env, async () => Response.json({ ...response, ...invalid }), ready)
    assert.equal(r.status, 502)
    assert.ok((await r.json()).error)
  }
  for (const post of [
    async () => Response.json({ error: "private details" }, { status: 503 }),
    async () => { throw Error("private details") },
    async () => Response.json({ ...response, text: "x".repeat(270000) }),
    async () => new Response(JSON.stringify(response), { headers: { "content-type": "text/html" } }),
    async () => Response.json({ ...response, text: "\ud800" }),
  ]) {
    const r = await inferStudioDraft(req(), env, post, ready)
    assert.ok(r.status >= 500)
    assert.doesNotMatch(await r.text(), /private details/)
  }
})

test("ambiguous or aborted prompts are never sent to the local provider", async () => {
  let calls = 0
  const post = async () => { calls++; return Response.json(response) }
  const ambiguous = new Request(req(), { body: '{"prompt":"first","prompt":"second"}' })
  assert.equal((await inferStudioDraft(ambiguous, env, post, ready)).status, 400)
  const aborted = new Request(req(), { signal: AbortSignal.abort() })
  assert.equal((await inferStudioDraft(aborted, env, post, ready)).status, 503)
  const unavailable = await inferStudioDraft(req(), env, post, async () => { throw Error("private path") })
  assert.equal(unavailable.status, 503)
  assert.doesNotMatch(await unavailable.text(), /private path/)
  assert.equal(calls, 0)
})

test("Next's loopback host normalization keeps local inference usable", async () => {
  const original = req(undefined, {
    "sec-fetch-site": "same-origin", "x-forwarded-host": "127.0.0.1:3000",
    "x-forwarded-for": "::ffff:127.0.0.1", "x-forwarded-port": "3000", "x-forwarded-proto": "http",
  })
  const normalized = new Request("http://localhost:3000/api/horus/capture-infer", {
    method: "POST", headers: original.headers, body: await original.text(),
  })
  const r = await inferStudioDraft(normalized, env, async () => Response.json(response), ready)
  assert.equal(r.status, 200)
  assert.deepEqual(await r.json(), { text: "draft", model: "local:7b" })
})
