import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import test from "node:test"
import config from "../next.config.mjs"
import { compileSource, sha256Hex, simulateSource } from "../lib/quantum/engine.ts"
import {
  activeText, appendNote, checkpoint, convertPassage, currentTrace, importStudioFile,
  nameFile, ORIGINAL, originalProject, readoutWarning, selectFile,
} from "../lib/horus/studio-project.ts"

const bytes = text => new TextEncoder().encode(text).buffer
const bell = "Prepare a Bell pair with YY readout."

test("both Studio aliases route to the canonical Workbench and no standalone editor is built", async () => {
  const redirects = await config.redirects()
  for (const source of ["/studio", "/horus-capture.html"]) {
    assert.equal(redirects.find(r => r.source === source)?.destination, "/?studio=1")
  }
  assert.equal(existsSync(new URL("../public/horus-capture.html", import.meta.url)), false)
  for (const path of ["../app/page.tsx", "../app/workbench/page.tsx"]) {
    assert.match(readFileSync(new URL(path, import.meta.url), "utf8"), /<IdeWorkbench/)
  }
})

test("capture preserves the full source and a selection, avoiding collisions on conversion", () => {
  const full = "Unrelated sentence.\n" + bell + "\nKeep the rest."
  const lo = full.indexOf(bell)
  const p = convertPassage(full, "circuit", lo, lo + bell.length)
  assert.equal(p.source, full)
  assert.equal(p.files["excerpt.txt"], bell)
  assert.match(p.messages[0].text, /source\.txt L2/)
  assert.deepEqual(Object.keys(simulateSource(activeText(p), { seed: 1, shots: 256 }).counts).sort(), ["01", "10"])
  const again = convertPassage(full, "circuit", lo, lo + bell.length, selectFile(p, ORIGINAL))
  assert.equal(again.active, "bellpair-2.dna")
  assert.equal(again.files["excerpt-2.txt"], bell)
  assert.equal(again.files[p.active], p.files[p.active])
  assert.throws(() => convertPassage(full, "research", 1, full.length + 1))
})

test("versioned DNA and raw OpenQASM are never replaced by a matching example", () => {
  for (const code of [
    "lang dna 0.5;\norganism Bell { genome { pair() @ [0,1]; } }\n",
    "// GHZ\nOPENQASM 3.0;\nqubit[3] q;\nh q[0];\n",
  ]) {
    const p = convertPassage(code, "circuit")
    assert.equal(activeText(p), code)
    assert.equal(p.source, code)
    assert.equal(activeText(checkpoint(selectFile(p, ORIGINAL), "attempted overwrite")), code)
  }
})

test("file changes checkpoint only the live buffer, and stale traces cannot attach", () => {
  const initial = originalProject("Example", "test", "h q[0];", "demo.qasm")
  const trace = { file: initial.active, sourceSha256: sha256Hex(activeText(initial)) }
  assert.equal(currentTrace(initial, trace), trace)
  const modified = checkpoint(initial, "x q[0];")
  assert.equal(currentTrace(modified, trace), undefined)
  const notes = checkpoint(nameFile(modified, "lab.md"), "Private note")
  const renamed = nameFile(appendNote(notes, "Compare basis choices"), "notes.md", true)
  assert.equal(activeText(renamed), "Private note")
  assert.equal(renamed.messages.length, 1)
  assert.equal(activeText(selectFile(renamed, initial.active)), "x q[0];")
  assert.equal(renamed.source, initial.source)
  for (const name of ["Demo..dna", "SOURCE.txt", "demo.qasm", "../file.py", "file.sh", ""]) {
    assert.throws(() => nameFile(renamed, name))
  }
  assert.throws(() => nameFile(selectFile(initial, ORIGINAL), "file.txt", true))
})

test("strict snapshot import detaches identifiers, validates bytes, and rejects duplicate or dangerous keys", () => {
  const current = originalProject("Example", "test", "α\nβ", "notes.md")
  const raw = JSON.stringify({ ...current, active: undefined, owner: "external", revision: 1 })
  const next = importStudioFile("snapshot.horus.json", bytes(raw))
  assert.notEqual(next.id, current.id)
  assert.equal(next.active, "notes.md")
  assert.equal(activeText(next), "α\nβ")
  assert.ok(!("owner" in next || "revision" in next))
  for (const invalid of [raw.replace("{", '{"title":"shadow",'), raw.replace("notes.md", "../note.md"),
    raw.replace("notes.md", "__proto__"), raw.replace("notes.md", "source.txt")]) {
    assert.throws(() => importStudioFile("snapshot.horus.json", bytes(invalid)))
  }
  assert.throws(() => importStudioFile("bad.txt", Uint8Array.of(0xff).buffer))
  assert.throws(() => importStudioFile("b.horus.json", new ArrayBuffer(2 * 1024 * 1024 + 1)))
  assert.equal(activeText(importStudioFile("source.txt", bytes("hello\r\n"))), "hello\r\n")
})

test("ambiguous instructions produce a requirements note and code templates do not embed source text", () => {
  for (const text of ["Bell pair", "Do not prepare a Bell pair YY.", "Bell pair YX", "Bell state XX or ZZ", "Bell pair ZZ then execute()", "GHZ with wait 10ns"]) {
    assert.equal(convertPassage(text, "circuit").active, "requirements.md")
  }
  const p = convertPassage("Study\nprint('source only')", "code")
  assert.equal(p.active, "analysis.py")
  assert.doesNotMatch(activeText(p), /source only/)
})

test("out-of-order readout keeps a warning tied to the active compiler result", () => {
  const reversed = "organism Reverse { gene pair() on a, b { flip a; cleave b -> cb; cleave a -> ca; } genome { pair() @ [0, 1]; } }"
  assert.match(readoutWarning(compileSource(reversed)), /Check measurement order/)
  assert.equal(readoutWarning(compileSource(activeText(convertPassage(bell, "circuit")))), null)
  assert.equal(readoutWarning(compileSource("unsupported")), null)
})

test("the browser accepts only a matching revision and independently linked trace for the loaded workspace", async t => {
  const { revisionLinks } = await import("../lib/horus/revision-links.ts")
  const { saveRevision, readRevision, listHistory } = await import("../lib/horus/studio-history.ts")
  const { jcsSha256Hex } = await import("../lib/osiris/jcs.ts")
  const scope = { owner: crypto.randomUUID(), orgId: crypto.randomUUID(), workspaceId: crypto.randomUUID() }
  const project = convertPassage(bell, "circuit")
  const trace = {
    evidence: "[SIM]", file: project.active, sourceSha256: sha256Hex(activeText(project)),
    shots: 16, counts: { "01": 7, "10": 9 }, seed: 42, noiseKey: "ideal",
  }
  const row = {
    id: project.id, title: project.title, revision: 1, projectSha256: jcsSha256Hex(project),
    traceSequence: 1, traceSha256: jcsSha256Hex(trace), previousTraceEntrySha256: "0".repeat(64),
    previousEntrySha256: "0".repeat(64), updatedAt: "2026-12-25T00:00:00.000Z",
  }
  const metadata = { ...row, ...revisionLinks(scope, row) }
  let response = { ...scope, ...metadata }
  const key = crypto.randomUUID()
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.match(path, /^\/api\/horus\/workspaces/)
    if (init.method === "POST") {
      assert.equal(init.headers["Idempotency-Key"], key)
      assert.deepEqual(JSON.parse(init.body), { ...scope, project, expectedRevision: 0, trace })
    }
    return Response.json(response)
  })
  const head = await saveRevision(scope, project, null, key, trace)
  assert.equal(head.entrySha256, metadata.entrySha256)
  response = { ...scope, projects: [metadata], nextOffset: null }
  const history = await listHistory("workspace", scope)
  response = { ...scope, ...metadata, project, trace }
  assert.deepEqual((await readRevision(history, history.rows[0])).project, project)
  response.trace = { ...trace, seed: 1 }
  await assert.rejects(readRevision(history, history.rows[0]), /digest mismatch/)
  response = { ...scope, ...metadata, traceEntrySha256: "a".repeat(64) }
  await assert.rejects(saveRevision(scope, project, null, key, trace), /digest mismatch/)
  response = { ...scope, ...metadata, owner: crypto.randomUUID() }
  await assert.rejects(saveRevision(scope, project, null, key, trace), /workspace changed/)
})
