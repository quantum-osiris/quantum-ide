// Rules of the DNA-Lang editor (lib/osiris/editor-model.ts) and what the editor's sources may contain.
// These are unit tests of pure functions and of source text. The end-to-end journey against a running
// OSIRIS service is scripts/editor-e2e.mjs.
import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import {
  BELL_TEMPLATE, BELL_TEMPLATE_SHA256, LEGACY_EXAMPLE, LEGACY_EXAMPLE_LABEL, RUN_STATES, SAVE_STATUS_LABEL,
  acceptProposal, applySaveResponse, countsView, diagnosticsOf, draftOffer, editText, isDirty, lineDiff, modelLabel,
  parseDraft, resultFacts, saveStatus, stageOutcome, validPath,
} from "../lib/osiris/editor-model.ts"
import { highlightDnaLang } from "../lib/osiris/highlight.ts"

const sha = (t) => createHash("sha256").update(t).digest("hex")
const stored = { id: "f1", projectId: "p1", path: "src/bell.dna", revision: 3, contentSha256: sha("abc") }
const fileDoc = (over = {}) => ({ key: "f1", kind: "file", title: "src/bell.dna", text: "abc", stored, storedText: "abc", lastSave: null, draftWritten: false, readOnly: false, ...over })
const scratch = { key: "scratch", kind: "scratch", title: "scratch.dna", text: BELL_TEMPLATE, stored: null, storedText: null, lastSave: null, draftWritten: false, readOnly: false }

test("the default template is byte-for-byte the example the real compiler is tested with", () => {
  // osiris-cli tests/test_editor_api.py compiles docs/dnalang/templates/bell.dna (the same bytes) with dnalang.
  assert.equal(sha(BELL_TEMPLATE), BELL_TEMPLATE_SHA256)
  assert.match(BELL_TEMPLATE, /^\/\/ The smallest organism/)
  for (const unsupported of ["consciousness", "ibm_", "EVOLUTION", "PHENOTYPE", "print(", "LAMBDA_PHI", "#"]) assert.ok(!BELL_TEMPLATE.includes(unsupported), unsupported)
})

test("the legacy example is labelled as not executable and is not the template", () => {
  assert.match(LEGACY_EXAMPLE_LABEL, /not executable by this compiler/)
  assert.notEqual(LEGACY_EXAMPLE, BELL_TEMPLATE)
})

test("only a store-confirmed revision equal to the buffer counts as saved", () => {
  assert.equal(saveStatus(fileDoc()), "saved-remote")
  assert.equal(saveStatus(scratch), "local-only")
  const edited = editText(fileDoc(), "abcd")
  assert.equal(saveStatus(edited), "unsaved")
  assert.equal(saveStatus({ ...edited, draftWritten: true }), "local-draft")
  assert.match(SAVE_STATUS_LABEL["local-draft"], /this browser only/)
  assert.ok(!/saved to project/i.test(SAVE_STATUS_LABEL["local-draft"]))
  assert.ok(isDirty(edited) && !isDirty(fileDoc()) && !isDirty(scratch))
})

test("a failed save and a conflict never read as saved, and keep the user's text", () => {
  const edited = editText(fileDoc(), "mine")
  const failed = applySaveResponse(edited, "mine", { status: "ERROR", message: "The file store did not answer." })
  assert.equal(saveStatus(failed), "save-failed")
  assert.equal(failed.text, "mine"); assert.deepEqual(failed.stored, stored); assert.equal(failed.storedText, "abc")
  const conflict = applySaveResponse(edited, "mine", { status: "CONFLICT", currentRevision: 5 })
  assert.equal(saveStatus(conflict), "conflict")
  assert.equal(conflict.text, "mine"); assert.equal(conflict.stored.revision, 3)
})

test("a save confirms the text that was sent, not text typed while the request was in flight", () => {
  const sent = editText(fileDoc(), "sent")
  const typedMore = editText(sent, "sent and more")
  const after = applySaveResponse(typedMore, "sent", { status: "SAVED", file: { ...stored, revision: 4, contentSha256: sha("sent") } })
  assert.equal(after.stored.revision, 4); assert.equal(after.storedText, "sent")
  assert.equal(saveStatus(after), "unsaved")           // the buffer is ahead of revision 4
  const clean = applySaveResponse(sent, "sent", { status: "SAVED", file: { ...stored, revision: 4, contentSha256: sha("sent") } })
  assert.equal(saveStatus(clean), "saved-remote")
})

test("a read-only document cannot be edited", () => {
  const legacy = { ...scratch, key: "legacy", kind: "legacy", text: LEGACY_EXAMPLE, readOnly: true }
  assert.equal(editText(legacy, "x"), legacy)
  assert.equal(saveStatus(legacy), "read-only")
})

test("path rule matches the store's: relative, plain segments, no traversal", () => {
  for (const good of ["bell.dna", "src/organisms/bell.dna", "a_b-c.1/d.dna"]) assert.ok(validPath(good), good)
  for (const bad of ["../x", "/abs", "a/../b", "a//b", "a\\b", ".hidden", "a/.git/config", "", "a b", "x".repeat(201), "a..b", null, "a/", "~/x", "%2e%2e/x"]) assert.ok(!validPath(bad), String(bad))
})

test("a local draft is offered only when it differs, and is marked stale when the file moved on", () => {
  const draft = { text: "draft", baseRevision: 3, savedAt: "2026-11-16T10:00:00.000Z" }
  assert.equal(draftOffer(null, { revision: 3, text: "abc" }), null)
  assert.equal(draftOffer({ ...draft, text: "abc" }, { revision: 3, text: "abc" }), null)
  assert.deepEqual(draftOffer(draft, { revision: 3, text: "abc" }), { draft, stale: false })
  assert.equal(draftOffer(draft, { revision: 4, text: "abc" }).stale, true)
  assert.equal(parseDraft("not json"), null); assert.equal(parseDraft('{"text":1}'), null); assert.equal(parseDraft(null), null)
  assert.equal(parseDraft(JSON.stringify({ ...draft, text: "x".repeat(70000) })), null)
  assert.deepEqual(parseDraft(JSON.stringify(draft)), draft)
})

test("diagnostics keep the compiler's position and never invent one", () => {
  const compile = { ok: false, diagnostics: { errors: [{ stage: "parse", message: "1:1: unexpected character '#'", line: 1, column: 1 }, { stage: "lower", message: "organism has no genome to execute" }], warnings: ["dd-parity: odd echo count"], notes: [{ stage: "lower", code: "metadata-not-compiled", message: "kept as metadata only" }] } }
  const list = diagnosticsOf(compile)
  assert.deepEqual(list.map((d) => [d.severity, d.stage, d.line, d.column]), [["error", "parse", 1, 1], ["error", "lower", null, null], ["warning", "check", null, null], ["note", "lower", null, null]])
  assert.deepEqual(diagnosticsOf(null), []); assert.deepEqual(diagnosticsOf({ diagnostics: { errors: [{ line: 3 }] } }), [])
  assert.equal(diagnosticsOf({ diagnostics: { errors: [{ message: "m", line: 0, column: -2 }] } })[0].line, null)
})

test("parsing, semantic checks and lowering are reported separately", () => {
  const at = (stage) => stageOutcome({ ok: false, diagnostics: { errors: [{ stage, message: "m" }], warnings: [] } })
  assert.deepEqual(at("parse"), { parse: "failed", check: "not-reached", lower: "not-reached" })
  assert.deepEqual(at("check"), { parse: "passed", check: "failed", lower: "not-reached" })
  assert.deepEqual(at("lower"), { parse: "passed", check: "passed", lower: "failed" })
  assert.deepEqual(stageOutcome({ ok: true, diagnostics: { errors: [], warnings: [] } }), { parse: "passed", check: "passed", lower: "passed" })
  assert.deepEqual(stageOutcome({}), { parse: "unknown", check: "unknown", lower: "unknown" })
})

test("counts are shown as returned and a wrong shot total is flagged", () => {
  const ok = countsView({ counts: { "11": 1010, "00": 990 }, shots: 2000 })
  assert.deepEqual(ok.rows.map((r) => r.outcome), ["00", "11"]); assert.equal(ok.total, 2000); assert.ok(ok.totalMatchesShots)
  assert.equal(countsView({ counts: { "00": 5 }, shots: 8 }).totalMatchesShots, false)
  assert.equal(countsView({ counts: {} }), null); assert.equal(countsView(undefined), null)
  assert.equal(countsView({ counts: { "00": "many" }, shots: 1 }), null); assert.equal(countsView({ counts: { "00": 1.5 } }), null)
})

test("the run states are the explicit set, with no queued or cancelled state", () => {
  assert.deepEqual([...RUN_STATES], ["IDLE", "COMPILING", "RUNNING", "SUCCEEDED", "REJECTED", "FAILED", "UNAVAILABLE"])
})

const completed = (text) => ({ status: "COMPLETED", compile: { ok: true, source_sha256: "sha256:" + sha(text) }, simulation: { counts: { "00": 3, "11": 5 }, shots: 8 }, receipt: { hash: "h", prev: "p", chain_valid: true, kind: "slice.evidence" } })
const state = (facts, id) => facts.find((f) => f.id === id).state

test("a result is tied to the source it ran: a digest mismatch is reported", () => {
  assert.equal(state(resultFacts(completed("ran this"), sha("ran this")), "source-digest"), "yes")
  assert.equal(state(resultFacts(completed("ran this"), sha("screen shows this")), "source-digest"), "no")
  assert.equal(state(resultFacts(completed("ran this"), null), "source-digest"), "not-checked")
  assert.equal(state(resultFacts({ status: "COMPLETED" }, sha("x")), "source-digest"), "not-checked")
})

test("a valid receipt, a matching digest and a completed run do not establish a scientific claim", () => {
  const facts = resultFacts(completed("t"), sha("t"))
  assert.deepEqual(facts.map((f) => [f.id, f.state]), [["source-digest", "yes"], ["receipt-chain", "yes"], ["compiler-accepted", "yes"], ["simulation-completed", "yes"], ["scientific-claim", "no"]])
  assert.match(facts[4].detail, /nothing about quantum hardware/)
  // every input, including a malformed one, leaves the claim unestablished
  for (const r of [completed("t"), {}, null, { status: "COMPLETED", claim: { category: "SIMULATOR_VALIDATED" } }, { verified: true }]) assert.equal(state(resultFacts(r, null), "scientific-claim"), "no")
})

test("failed, rejected and receipt-less results are not shown as completed or intact", () => {
  const failed = { status: "FAILED", compile: { ok: true, source_sha256: sha("t") }, receipt: { hash: "h", chain_valid: true } }
  assert.equal(state(resultFacts(failed, sha("t")), "simulation-completed"), "no")
  assert.equal(state(resultFacts(failed, sha("t")), "receipt-chain"), "yes")      // chain intact, run failed: separate facts
  const rejected = { status: "REJECTED", compile: { ok: false, source_sha256: sha("t") } }
  assert.deepEqual(["receipt-chain", "compiler-accepted", "simulation-completed"].map((id) => state(resultFacts(rejected, sha("t")), id)), ["not-applicable", "no", "no"])
  assert.equal(state(resultFacts({ ...completed("t"), receipt: { hash: "h", chain_valid: false } }, sha("t")), "receipt-chain"), "no")
  assert.equal(state(resultFacts({ ...completed("t"), simulation: {} }, sha("t")), "simulation-completed"), "no")   // COMPLETED without counts
})

test("line diff marks exactly the changed lines", () => {
  assert.deepEqual(lineDiff("a\nb\nc", "a\nB\nc\nd"), [{ kind: "same", text: "a" }, { kind: "remove", text: "b" }, { kind: "add", text: "B" }, { kind: "same", text: "c" }, { kind: "add", text: "d" }])
  assert.ok(lineDiff("same", "same").every((l) => l.kind === "same"))
})

test("an assistance proposal changes nothing until accepted, and only against the text it was made for", () => {
  const doc = fileDoc()
  const proposal = { baseText: "abc", proposedText: "abc\n// more", compiles: true, model: "gemma3:4b", leftDevice: false }
  assert.equal(doc.text, "abc")                                  // holding a proposal does not touch the document
  assert.equal(acceptProposal(doc, proposal), "abc\n// more")
  assert.equal(doc.text, "abc")                                  // accepting returns text; the caller applies it as an unsaved edit
  assert.equal(saveStatus(editText(doc, acceptProposal(doc, proposal))), "unsaved")
  assert.equal(acceptProposal(editText(doc, "user typed"), proposal), null)
  assert.equal(acceptProposal({ ...doc, readOnly: true }, proposal), null)
})

test("the model is named as resolved; native NCLM only when the route says so", () => {
  assert.deepEqual(modelLabel({ runtime: "ollama", resolved_model: "gemma3:4b", left_device: false }), { label: "ollama: gemma3:4b", isNativeNclm: false, leftDevice: false })
  assert.equal(modelLabel({ runtime: "gemini", resolved_model: "vertex:gemini-2.5", left_device: true }).leftDevice, true)
  assert.equal(modelLabel({ runtime: "ollama", resolved_model: "nclm-like-name" }).isNativeNclm, false)
  assert.match(modelLabel({ runtime: "nclm", resolved_model: "crsm-1" }).label, /^native NCLM/)
  assert.equal(modelLabel({ status: "MODEL_UNAVAILABLE" }).label, "no model answered")
})

test("DNA-Lang highlighting: // and /* */ are comments, # is not, markup is escaped", () => {
  const palette = { word: (w) => (w === "organism" ? "kw" : undefined), string: "str", comment: "com", number: "num" }
  const html = highlightDnaLang('organism B { // note <b>\n /* multi\nline */ meta { a: "s" } wait(100ns) q; # not a comment\n}', palette)
  assert.ok(html.includes('<span class="kw">organism</span>'))
  assert.ok(html.includes('<span class="com">// note &lt;b&gt;</span>') && html.includes('<span class="com">/* multi\nline */</span>'))
  assert.ok(html.includes('<span class="num">100ns</span>') && html.includes('<span class="str">&quot;s&quot;</span>'))
  assert.ok(html.includes("# not a comment") && !html.includes('<span class="com"># not'))
  assert.ok(!html.includes("<b>"))
})

// ── what the editor's sources may contain ──
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8")
const PAGE = read("app/ide-platform/editor/page.tsx") + read("app/ide-platform/editor/panels.tsx")

test("the editor page has no canned results, timers that emit output, or fabricated identifiers", () => {
  for (const banned of ["ibm_brisbane", "quantum-job-", "Math.random", "setInterval", "Consciousness", "Coherence:", "Generation 1/100", "Fidelity: 0", "8192 shots", "v1.0.0", "Resonance", "[SUCCESS]", "T1 Time"]) {
    assert.ok(!PAGE.includes(banned), `page contains ${banned}`)
  }
  assert.ok(PAGE.includes("Hardware: unavailable"))
  assert.ok(!/setTimeout\([^)]*log\(/.test(PAGE))
})

test("browser code holds no credential and calls only its own server route", () => {
  const client = PAGE + read("lib/osiris/editor-model.ts")
  for (const banned of ["process.env", "SERVICE_KEY", "service_role", "supabase.co", "apikey", "Authorization", "X-OSIRIS-Token", "access_token", "refresh_token", "generativelanguage", "api.mistral", "11434", "8765"]) {
    assert.ok(!client.includes(banned), `client code contains ${banned}`)
  }
  const urls = [...PAGE.matchAll(/fetch\(\s*["'`]([^"'`]+)/g)].map((m) => m[1])
  assert.deepEqual([...new Set(urls)], ["/api/osiris/editor"])
})

test("the server route forwards to OSIRIS only and keeps tokens in httpOnly cookies", () => {
  const route = read("app/api/osiris/editor/route.ts"), server = read("lib/osiris/editor-server.ts")
  assert.ok(server.startsWith("/** Server-only") && server.includes('import "server-only"'))
  assert.ok(server.includes("httpOnly: true") && server.includes('sameSite: "strict"'))
  for (const banned of ["SERVICE_KEY", "service_role", "supabase.co", "child_process", "exec(", "eval(", "fs."]) assert.ok(!(route + server).includes(banned), banned)
  assert.ok(!/access_token|refresh_token/.test(route))            // the route never puts a token in a response body
  assert.ok(route.includes("verifyLocalRequest(req)") && server.includes("verifyLocalRequest(req)"))
  // the public fail-closed guard is still in place
  assert.ok(read("lib/osiris/workbench.ts").includes('if (process.env.VERCEL === "1") throw new WorkbenchError("Local OSIRIS access is disabled on this public deployment.")'))
})

test("a built client bundle, when present, contains no key material and no value from .env.local", (t) => {
  const dir = new URL("../.next/static", import.meta.url).pathname
  if (!existsSync(dir)) return t.skip("no build output (.next/static); run `next build` first")
  const files = []
  const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p) : /\.(js|css|json)$/.test(n) && files.push(p) } }
  walk(dir)
  assert.ok(files.length > 0)
  // Values, not names: a page may mention the name of a setting in help text (Mission Control does), which reveals nothing.
  const patterns = [/sb_secret_[A-Za-z0-9_-]{10,}/, /eyJhbGciOi[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\./, /AIza[0-9A-Za-z_-]{30,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/]
  const values = []
  const env = new URL("../.env.local", import.meta.url).pathname
  if (existsSync(env)) {
    for (const line of readFileSync(env, "utf8").split("\n")) {
      const k = line.slice(0, line.indexOf("=")).trim()
      const v = line.slice(line.indexOf("=") + 1).trim()
      const isBrowserPublic = k.startsWith("NEXT_PUBLIC_") || /PUBLISHABLE_KEY$/.test(k) || v.startsWith("sb_publishable_")
      if (!isBrowserPublic && /(TOKEN|KEY|SECRET)=/.test(line) && v.length >= 16) values.push(v)
    }
  }
  for (const f of files) {
    const text = readFileSync(f, "utf8")
    for (const p of patterns) assert.ok(!p.test(text), `${f} matches ${p}`)
    for (const v of values) assert.ok(!text.includes(v), `${f} contains a value from .env.local`)
  }
})
