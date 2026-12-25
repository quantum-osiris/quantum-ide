import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { allowResearchImport, findRelatedExample } from "../lib/workbench/research-import.ts"

const starters = [
  { id: "dnalang-adaptive-qec-5q", source: "local QEC" },
  { id: "adaptive-qec-dynamic-5q", source: "local dynamic QEC" },
  { id: "ghz-4q", source: "local GHZ" },
  { id: "bell-2q", source: "local Bell" },
  { id: "steane-7q", source: "local Steane" },
]

test("related examples use the local source unchanged and prioritize specific topics", () => {
  const record = { title: "GitHub/project_GHZ", summary: "QEC study", doi: "10.1234/test" }
  assert.equal(findRelatedExample(record, starters), starters[2])
  assert.equal(starters[2].source, "local GHZ")
  assert.equal(findRelatedExample({ title: "Steane QEC", summary: "" }, starters), starters[4])
  assert.equal(findRelatedExample({ title: "Dynamic QEC", summary: "" }, starters), starters[1])
  assert.equal(findRelatedExample({ title: "Experiment", summary: "Bell-state pair" }, starters), starters[3])
})

test("no example is offered for unrelated records, partial keywords or missing templates", () => {
  for (const title of ["", "Qubit calibration", "Bellows", "Variational inference", "VQE"]) {
    assert.equal(findRelatedExample({ title, summary: "" }, starters), null)
  }
})

test("a dirty editor requires confirmation against the saved revision or original local file", () => {
  const editor = { source: "edit", initialSource: "starter", savedSource: null, busy: false }
  for (const savedSource of [null, "saved", ""]) {
    const dirty = { ...editor, savedSource }
    assert.equal(allowResearchImport(dirty, () => false), false)
    assert.equal(allowResearchImport(dirty, () => true), true)
    const clean = { ...dirty, source: savedSource ?? editor.initialSource }
    assert.equal(allowResearchImport(clean, assert.fail), true)
    assert.equal(allowResearchImport({ ...clean, busy: true }, assert.fail), false)
  }
  assert.equal(allowResearchImport({ ...editor, source: "starter", savedSource: "saved" }, () => false), false)
})

test("both imports detach the old cloud project and invalidate its results before any new simulation", () => {
  const workbench = readFileSync(new URL("../components/workbench/osiris-ide-workbench.tsx", import.meta.url), "utf8")
  const handler = workbench.match(/const openResearchCircuit[\s\S]*?return true/)?.[0] ?? ""
  assert.match(workbench, /const canOpenResearch =[\s\S]*?!studio\.dirty \|\| confirmReplace\(\)[\s\S]*?allowResearchImport\(editorState, confirmReplace\)/)
  assert.match(handler, /if \(!canOpenResearch\(item\.filename\)\) return false[\s\S]*setActiveCloudProjectId\(null\)/)
  assert.match(workbench, /<ProgramLibrary onLoad=[\s\S]*?if \(!canOpenResearch\([^\n]+\)\) return[\s\S]*?loadResearch\(item, format\)/)
  for (const reset of ["setSavedSource", "setSimResult", "setLastRunSnapshot", "setReceiptBundle"]) {
    assert.ok(handler.includes(`${reset}(null)`))
  }
  assert.match(handler, /\+\+simReqIdRef\.current[\s\S]*runSimulation\(item\.source,/)
  assert.match(workbench, /openResearchCircuit\(matched\)/)
  // Public imports now enter through the project hook and must never auto-run.
  assert.match(workbench, /return studio\.importSource\(imported\)/)
  assert.match(workbench, /canReplace: name => allowResearchImport\(editorState,[\s\S]*?loadLocalCircuit\(\{ \.\.\.file, qubits \}, null, false\)/)
  const local = workbench.match(/const loadLocalCircuit[\s\S]*?\}, \[runSimulation\]\)/)?.[0] ?? ""
  for (const reset of ["setActiveCloudProjectId", "setSavedSource", "setSimResult", "setLastRunSnapshot", "setReceiptBundle"]) {
    assert.ok(local.includes(`${reset}(null)`))
  }
  assert.match(local, /\+\+simReqIdRef\.current[\s\S]*if \(simulate && item.qubits <= MAX_QUBITS\) runSimulation/)
  assert.doesNotMatch(workbench, /Loaded Reference Context/)
})
