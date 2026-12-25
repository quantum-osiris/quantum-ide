import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createClient } from "@supabase/supabase-js"
import { draftCapture } from "../lib/horus/capture-draft.ts"
import { handleCaptureRequest, isStudioProject } from "../lib/horus/captures.ts"
import { limitedJson } from "../lib/horus/limited-json.ts"

const origin = "https://www.quantumagentlab.com"
const a = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
const b = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
const id = "ffffffff-1111-2222-3333-444444444444"
const project = {
  schema: "horus.studio/1", id, title: "Bell controls", origin: "paper.pdf",
  source: "\n  Φ+\nXX, YY and ZZ.\r\n", files: { "bell.dna": "draft" },
  messages: [{ role: "user", text: "Check sign of YY" }, { role: "assistant", text: "Review the controls" }],
}

function request(method = "GET", body, suffix = "", headers = {}) {
  const h = new Headers({ origin, "content-type": "application/json" })
  for (const [key, v] of Object.entries(headers)) {
    if (v == null) h.delete(key)
    else h.set(key, v)
  }
  return new Request(origin + "/api/horus/captures" + suffix, {
    method, headers: h, body: body === undefined ? undefined : JSON.stringify(body),
  })
}

// Deliberately NO simulated RLS. Each missing owner filter is observable in the tests.
// This harness does not qualify the review-only SQL or a live Supabase instance.
function client(db, userId, options = {}) {
  return async () => ({
    bearerToken: options.token ?? null,
    supabase: {
      auth: {
        async getUser(token) {
          assert.equal(token, options.token)
          return {
            data: { user: userId ? { id: userId, is_anonymous: options.anonymous } : null },
            error: null,
          }
        },
      },
      from(table) {
        assert.equal(table, "horus_studio_projects")
        let op, patch, fields
        const filters = {}
        const matched = (r) => Object.entries(filters).every(([k, v]) => r[k] === v)
        const projectRow = (r) => Object.fromEntries(fields.split(",").map(k => [k, r[k]]))
        return {
          insert(data) { op = "insert"; patch = data; return this },
          update(data) { op = "update"; patch = data; return this },
          delete() { op = "delete"; return this },
          eq(k, v) { filters[k] = v; return this },
          select(names) { fields = names; return this },
          order() { return this },
          range(lo, hi) { return { data: db.filter(matched).slice(lo, hi + 1).map(projectRow) } },
          maybeSingle() {
            if (op === "insert") {
              assert.deepEqual(Object.keys(patch).sort(), ["id", "project"])
              if (db.some(r => r.owner_id === userId && r.id === patch.id)) return { error: { code: "23505" } }
              const r = { ...patch, title: patch.project.title, owner_id: userId, revision: 1, updated_at: "now" }
              db.push(r)
              return { data: projectRow(r) }
            }
            const r = db.find(matched)
            if (!r) return { data: null }
            if (op === "update") Object.assign(r, patch, { revision: r.revision + 1, title: patch.project.title })
            if (op === "delete") db.splice(db.indexOf(r), 1)
            return { data: projectRow(r) }
          },
        }
      },
    },
  })
}
async function invoke(c, ...args) {
  const r = await handleCaptureRequest(request(...args), c)
  assert.match(r.headers.get("cache-control"), /no-store/)
  return { status: r.status, body: await r.json() }
}
const save = (owner, revision = 0, p = project) => ({ owner, revision, project: p })

test("requires a verified signed-in account, refuses malformed bearer fallback", async () => {
  assert.equal((await invoke(async () => null)).status, 503)
  assert.equal((await invoke(client([], null))).status, 401)
  assert.equal((await invoke(client([], a, { anonymous: true }))).status, 401)
  assert.equal((await invoke(client([], "invalid"))).status, 401)
  assert.equal((await invoke(client([], a), "GET", undefined, "", { authorization: "bad" })).status, 401)
  const token = "u.s.r"
  const auth = client([], a, { token })
  assert.equal((await invoke(auth, "POST", save(a), "", { authorization: "Bearer " + token, origin: null })).status, 200)
  const unavailable = await invoke(async () => { throw Error("private error with secret") })
  assert.equal(unavailable.status, 503)
  assert.doesNotMatch(JSON.stringify(unavailable), /secret/)
})

test("browser mutations require a matching account and origin", async () => {
  const db = []
  const c = client(db, a)
  for (const h of [
    { origin: "https://other.example" }, { origin: "http://www.quantumagentlab.com" },
    { origin: null }, { "sec-fetch-site": "cross-site" }, { "x-forwarded-host": "other.example" },
  ]) assert.equal((await invoke(c, "POST", save(a), "", h)).status, 403)
  assert.equal((await invoke(c, "POST", save(b))).status, 403)
  assert.equal((await invoke(c, "DELETE", { owner: b, id, revision: 1 })).status, 403)
  assert.equal((await invoke(c, "POST", save(a), "", { "content-type": "text/plain" })).status, 415)
  assert.equal(db.length, 0)
})

test("independent accounts can reuse IDs and never see, mutate or delete each other's records", async () => {
  const db = []
  const first = client(db, a)
  const second = client(db, b)
  const read = ["GET", undefined, "?id=" + id]
  assert.deepEqual((await invoke(first, "POST", save(a))).body, { owner: a, revision: 1 })
  assert.equal((await invoke(second, ...read)).status, 404)
  assert.equal((await invoke(second, "POST", save(b, 1))).status, 409)
  assert.equal((await invoke(second, "DELETE", { owner: b, revision: 1, id })).status, 409)
  const other = { ...project, source: "different paper", title: "GHZ" }
  assert.equal((await invoke(second, "POST", save(b, 0, other))).status, 200)
  assert.deepEqual((await invoke(second, ...read)).body.project, other)
  assert.deepEqual((await invoke(first, ...read)).body.project, project)
  assert.deepEqual((await invoke(first)).body.projects, [{ id, title: project.title, revision: 1, updatedAt: "now" }])
  assert.deepEqual((await invoke(second)).body.projects, [{ id, title: other.title, revision: 1, updatedAt: "now" }])
  assert.equal((await invoke(second, "DELETE", { owner: b, revision: 1, id })).status, 200)
  assert.equal((await invoke(second, ...read)).status, 404)
  assert.deepEqual((await invoke(first, ...read)).body.project, project)
})

test("create cannot upsert. Only one concurrent save or deletion can match a revision", async () => {
  const c = client([], a)
  assert.equal((await invoke(c, "POST", save(a))).status, 200)
  assert.equal((await invoke(c, "POST", save(a))).status, 409)
  const writes = await Promise.all(["A", "B"].map(title => invoke(c, "POST", save(a, 1, { ...project, title }))))
  assert.deepEqual(writes.map(x => x.status).sort(), [200, 409])
  assert.equal(writes.find(x => x.status === 200).body.revision, 2)
  assert.equal((await invoke(c, "DELETE", { owner: a, revision: 1, id })).status, 409)
  assert.equal((await invoke(c, "DELETE", { owner: a, revision: 2, id })).status, 200)
})

test("rejects forged files and roles, limits decoded source and HTTP bytes", async () => {
  const db = []
  const c = client(db, a)
  assert.equal(isStudioProject({ ...project, source: "Φ".repeat(150000) }), true)
  for (const bad of [
    { id: "short" }, { schema: "anything" }, { title: " " }, { origin: "" },
    { source: " " }, { files: { "SOURCE.txt": "test" } },
    { source: "Φ".repeat(150001) }, { source: "\u0000" }, { files: { "../bad.py": "" } },
    { files: { "readme.md": 1 } }, { files: { ".env": "" } },
    { messages: [{ role: "system", text: "run" }] }, { messages: "no" },
    { constructor: {} }, { metadata: { count: 2 ** 53 } },
    { active: "__proto__" }, { active: "missing.dna" }, { active: null },
    { reference: { original: "bad" } }, { reference: null },
  ]) assert.equal((await invoke(c, "POST", save(a, 0, { ...project, ...bad }))).status, 422)
  // An unpaired surrogate fails at the strict JSON boundary, before snapshot validation.
  assert.equal((await invoke(c, "POST", save(a, 0, { ...project, source: "\ud800" }))).status, 400)
  assert.equal((await invoke(c, "POST", save(a, 0, { ...project, pad: "x".repeat(2100000) }))).status, 413)
  assert.equal((await invoke(c, "POST", save(a, -1))).status, 400)
  assert.equal((await invoke(c, "POST", save(a, "1"))).status, 400)
  assert.equal((await invoke(c, "GET", undefined, "?id=bad")).status, 400)
  const bad = new Request(origin, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{" })
  assert.equal((await handleCaptureRequest(bad, c)).status, 400)
  assert.equal(db.length, 0)
})

test("project lists page through metadata only", async () => {
  const db = Array.from({ length: 101 }, (_, i) => ({
    id: id.slice(0, -3) + String(i).padStart(3, "0"), owner_id: a, title: String(i),
    project, revision: 1, updated_at: "2026-12-01T00:00:00Z",
  }))
  const c = client(db, a)
  const first = (await invoke(c)).body
  assert.equal(first.projects.length, 100)
  assert.equal(first.nextOffset, 100)
  assert.equal(first.projects.some(r => "project" in r), false)
  const next = (await invoke(c, "GET", undefined, "?offset=100")).body
  assert.equal(next.projects[0].title, "100")
  assert.equal(next.nextOffset, null)
})

test("Next route wires real workspace authentication without privileged credentials", () => {
  const route = readFileSync(new URL("../app/api/horus/captures/route.ts", import.meta.url), "utf-8")
  assert.match(route, /handleCaptureRequest\(request, workspaceClientForRequest\)/)
  assert.doesNotMatch(route, /service_role|SERVICE_ROLE|createClient\(/)
})

test("Workbench drafts, active tabs and portable reference metadata round-trip unchanged", async () => {
  const c = client([], a)
  const draft = draftCapture("Prepare a Bell pair with YY readout.", "circuit")
  const snapshot = {
    ...draft, active: "source.txt", metadata: { confidence: 0.25, notes: [true, null] },
    reference: { original: "a".repeat(64), forSource: "f".repeat(64), distribution: { "00": 0.5, "11": 0.5 } },
  }
  assert.equal(isStudioProject(draft), true)
  assert.equal((await invoke(c, "POST", save(a, 0, snapshot))).status, 200)
  assert.deepEqual((await invoke(c, "GET", undefined, "?id=" + draft.id)).body.project, snapshot)
  assert.equal(isStudioProject({ ...snapshot, reference: { ...snapshot.reference, distribution: "live" } }), false)
  assert.equal(isStudioProject({ ...snapshot, reference: { ...snapshot.reference, forSource: "abc" } }), false)
  const nested = Array.from({ length: 32 }).reduce(child => [child], null)
  assert.equal(isStudioProject({ ...draft, nested }), false)
})

test("ambiguous envelopes and query parameters cannot change stored data", async () => {
  const db = []
  const c = client(db, a)
  for (const query of ["?id=" + id + "&offset=0", "?id=" + id + "&id=" + id, "?owner=" + b, "?offset=-1"]) {
    assert.equal((await invoke(c, "GET", undefined, query)).status, 400)
  }
  assert.equal((await invoke(c, "POST", save(a), "?id=" + id)).status, 400)
  assert.equal((await invoke(c, "POST", { ...save(a), owner_id: b })).status, 400)
  assert.equal((await invoke(c, "DELETE", { ...save(a, 1), id })).status, 400)
  const duplicate = new Request(origin, {
    method: "POST", headers: { origin, "content-type": "application/json" },
    body: '{"owner":"' + b + '","\\u006fwner":"' + a + '","revision":0,"project":' + JSON.stringify(project) + '}',
  })
  assert.equal((await handleCaptureRequest(duplicate, c)).status, 400)
  assert.equal(db.length, 0)
})

test("bounded input validates UTF-8 and cancels streams without losing the original error", async () => {
  const bytes = new TextEncoder().encode('"Φ"')
  const split = new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, 2))
      controller.enqueue(bytes.slice(2))
      controller.close()
    },
  }))
  assert.equal(await limitedJson(split, 4), "Φ")
  assert.equal(split.body.locked, false)
  for (const declared of [null, "100", "1"]) {
    let canceled = false
    const stream = new Response(new ReadableStream({
      start(controller) { controller.enqueue(bytes) },
      cancel() { canceled = true; throw Error("private transport failure") },
    }), { headers: declared ? { "content-length": declared } : {} })
    await assert.rejects(limitedJson(stream, 3), RangeError)
    assert.equal(canceled, true)
    assert.equal(stream.body.locked, false)
  }
  await assert.rejects(limitedJson(new Response(new Uint8Array([0x22, 0xff, 0x22])), 4), TypeError)
  await assert.rejects(limitedJson(new Response("{}", { headers: { "content-length": "3" } }), 4), SyntaxError)
  await assert.rejects(limitedJson(new Response("{}", { headers: { "content-length": "-1" } }), 4), SyntaxError)
})

test("Supabase client sends owner and revision filters and returns conflicts for empty writes", async () => {
  const token = "u.s.r"
  const calls = []
  let replyRows
  // All transport is mocked. No auth or database service is contacted.
  const supabase = createClient("https://studio.invalid", "sb_publishable_test", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      headers: { Authorization: "Bearer " + token },
      fetch: async (url, init) => {
        const r = new Request(url, init)
        const target = new URL(r.url)
        assert.equal(r.headers.get("authorization"), "Bearer " + token)
        if (target.pathname === "/auth/v1/user") return Response.json({ id: a, is_anonymous: false })
        assert.equal(target.pathname, "/rest/v1/horus_studio_projects")
        calls.push([r.method, target.searchParams, r.body ? await r.json() : null])
        return Response.json(replyRows ?? (r.method === "POST" ? [{ owner_id: a, id, revision: 1 }] : []))
      },
    },
  })
  const c = async (_request, options) => {
    assert.equal(options.writable, true)
    return { supabase, bearerToken: token }
  }
  const headers = { authorization: "Bearer " + token, origin: null }
  assert.equal((await invoke(c, "POST", save(a), "", headers)).status, 200)
  assert.equal((await invoke(c, "POST", save(a, 1), "", headers)).status, 409)
  assert.equal((await invoke(c, "DELETE", { owner: a, revision: 1, id }, "", headers)).status, 409)
  assert.deepEqual(calls.map(([method]) => method), ["POST", "PATCH", "DELETE"])
  assert.deepEqual(calls[0][2], { project, id })
  assert.deepEqual(calls[1][2], { project })
  for (const [, query] of calls.slice(1)) {
    assert.equal(query.get("owner_id"), "eq." + a)
    assert.equal(query.get("id"), "eq." + id)
    assert.equal(query.get("revision"), "eq.1")
  }
  // A misconfigured response must not expose a different account or report a false save.
  replyRows = [{ owner_id: b, id, revision: 2, project, title: project.title, updated_at: "2026-12-01T00:00:00Z" }]
  const read = await invoke(c, "GET", undefined, "?id=" + id, headers)
  assert.equal(read.status, 404)
  assert.equal("project" in read.body, false)
  const list = await invoke(c, "GET", undefined, "", headers)
  assert.equal(list.status, 503)
  assert.equal("projects" in list.body, false)
  assert.equal((await invoke(c, "POST", save(a, 1), "", headers)).status, 503)
  replyRows = [{ owner_id: a, id, revision: 1 }]
  assert.equal((await invoke(c, "POST", save(a, 1), "", headers)).status, 503)
})
