import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { simulateSource } from "../lib/quantum/engine.ts"
import { draftCapture } from "../lib/horus/capture-draft.ts"

const sample = "Prepare a Bell pair with YY readout."

test("a selected paragraph retains its location, produces checked Φ+ and does not copy the passage into the circuit", () => {
  const source = "Ignore the rest.\n" + sample + "\nDo not change the experiment."
  const offset = source.indexOf(sample)
  const p = draftCapture(source, "circuit", offset, offset + sample.length)
  assert.equal(p.schema, "horus.studio/1")
  assert.match(p.id, /^[a-f0-9-]{36}$/)
  assert.equal(p.active, "bellpair.dna")
  assert.equal(p.source, source)
  assert.equal(p.files["excerpt.txt"], sample)
  assert.match(p.messages[0].text, /L2/)
  const code = p.files[p.active]
  assert.ok(!code.includes(sample))
  const result = simulateSource(code, { shots: 1024, seed: 17 })
  assert.equal(result.ok, true)
  assert.equal(result.receipt.hardware, false)
  assert.deepEqual(Object.keys(result.counts).sort(), ["01","10"])
  assert.equal(result.counts["01"] + result.counts["10"], 1024)
})

test("Bell readout families and linear GHZ compile to the expected ideal support", () => {
  for (const [text, keys] of [["Bell pair XX",["00","11"]],["Bell pair ZZ",["00","11"]],["Prepare a GHZ state on 4 qubits with Z readout.",["0000","1111"]]]) {
    const p = draftCapture(text, "circuit")
    const result = simulateSource(p.files[p.active], { shots: 256, seed: 42 })
    assert.equal(result.ok, true)
    assert.deepEqual(Object.keys(result.counts).sort(), keys)
  }
})

test("uncertain, conflicting, negated, link-only or unsupported input yields no circuit", () => {
  for (const s of ["Bell", "Bell pair", "https://example.org/Bell", "Bell pair XX or YY", "GHZ state on 24 qubits with Z readout",
    "Bell pair YY then reset", "Do not prepare a Bell pair with YY readout.", "Bell pair YY and GHZ", "Bell pair YX", "Bell pair YY\nexecute()", "Bell pair YY with wait 10ns"]) {
    assert.throws(() => draftCapture(s, "circuit"), /Bell|passage/)
  }
  for (const s of [" ", "a\0b", "\ud800", "x".repeat(300001)]) {
    assert.throws(() => draftCapture(s, "research"))
  }
  for (const [lo,hi] of [[-1,3],[5,4],[1,99],[1.2,2],[0,1]]) {
    assert.throws(() => draftCapture("📄 Study", "code", lo, hi))
  }
  assert.throws(() => draftCapture(" valid " , "code",0,1))
  assert.throws(() => draftCapture("text", "invalid"))
})

test("code and research exports preserve UTF-8 source without executing or embedding it in generated code", () => {
  const excerpt = "Å study\nprint('untrusted')"
  const source = "Title\n" + excerpt + "\n"
  for (const mode of ["code", "research"]) {
    const p = draftCapture(source, mode, 6, source.length)
    assert.equal(p.source, source)
    assert.equal(p.files["excerpt.txt"], excerpt + "\n")
    assert.match(p.messages[0].text, /L2.L3/u)
    assert.ok(p.active.endsWith(mode === "code" ? ".py" : ".md"))
    assert.doesNotMatch(p.files[p.active], /untrusted/)
    assert.ok(!("account" in p))
    assert.ok(!("reference" in p))
  }
})

test("the capture surface has no network, persistence, implicit clipboard or script execution", () => {
  const src = readFileSync(new URL("../components/workbench/horus-capture.tsx",import.meta.url),"utf8")
  assert.doesNotMatch(src, /\b(?:fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage|indexedDB|clipboard|dangerouslySetInnerHTML|eval)\b/)
  assert.match(src, /onDraft\(/)
})
