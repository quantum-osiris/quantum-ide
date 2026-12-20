// Consulting Profile, Contact & 5Q QEC starter tests (Quantinuum offerings removed 2026-12-19)
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { compileSource, simulateSource } from "../lib/quantum/engine.ts"
import { COMPANY } from "../content/company.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

test("consulting page publishes Devin Phillip Davis profile, verified contact, hardware DOIs, and non-affiliation notice", () => {
  const page = read("app/consulting/page.tsx")
  assert.match(page, /from "@\/content\/company"/)
  assert.match(page, /Devin Phillip Davis/)
  assert.equal(COMPANY.contactEmail, "engineering@quantumosiris.com")
  assert.equal(COMPANY.contactPhoneDisplay, "(859) 513-2080")
  assert.equal(COMPANY.contactPhoneE164, "+18595132080")
  assert.match(page, /COMPANY\.contactEmail/)
  assert.match(page, /COMPANY\.contactPhoneDisplay/)
  assert.match(page, /COMPANY\.contactPhoneE164/)
  assert.match(page, /TEXT PREFERRED/)
  assert.match(page, /mailto:/)
  assert.match(page, /sms:/)
  assert.match(page, /github\.com\/quantum-osiris/)
  // HP-004/004B: v2.1.0 (24486953) supersedes v2.0.0 (24287505); the old DOI is shown as history from the ledger.
  assert.match(page, /10\.5281\/zenodo\.24486953/)
  assert.match(page, /supersededDois/)
  assert.match(page, /10\.5281\/zenodo\.24293756/)
  assert.match(page, /Not affiliated with or endorsed by Quantinuum/)
  assert.doesNotMatch(page, /from<code>SIMULATED/)
  assert.doesNotMatch(page, /Quantinuum Nexus Ready/)
  assert.match(page, /Multi-Tenant QPU Governance Reference App/)
  assert.doesNotMatch(page, /Nexus Enterprise Governance Reference App/)
  assert.doesNotMatch(page, /H-Series|Helios|Guppy|H2-1SC|pytket|QCCD/)
  assert.match(page, /Regulated Vertical Proof-of-Concept/)
  assert.doesNotMatch(page, /Math\.random\(/)
  assert.doesNotMatch(page, /\/archive\//)

  const nav = read("components/layout/osiris-top-nav.tsx")
  assert.match(nav, /href:\s*"\/consulting"|href="\/consulting"/)
})

test("5Q Repetition Syndrome Check starter compiles and simulates (SIMULATED)", () => {
  const wb = read("components/workbench/osiris-ide-workbench.tsx")
  assert.match(wb, /5Q Repetition Syndrome Check \(All-to-All\)/)
  assert.match(wb, /h2_qccd_qec_starter\.qasm/)

  const heliosQec = [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    "qubit[5] q;",
    "bit[5] c;",
    "h q[0];",
    "cx q[0], q[1];",
    "cx q[0], q[2];",
    "x q[1];",
    "cx q[0], q[3];",
    "cx q[1], q[3];",
    "cx q[1], q[4];",
    "cx q[2], q[4];",
    "measure q -> c;",
  ].join("\n")

  const compiled = compileSource(heliosQec)
  assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics))
  assert.equal(compiled.numQubits, 5)

  const sim = simulateSource(heliosQec, { shots: 512, seed: 42 })
  assert.equal(sim.ok, true)
  assert.equal(sim.receipt.evidence_class, "SIMULATED")
  assert.equal(sim.receipt.hardware, false)

})
