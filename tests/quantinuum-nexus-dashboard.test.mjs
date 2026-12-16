// Regression tests for Quantinuum Nexus Governance & Job Dashboard
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  classifyAttestationBadge,
  estimateDashboardHqc,
  QUANTINUUM_STARTER_CIRCUITS,
  runLocalQccdPreflight,
} from "../lib/osiris/quantinuum-dashboard.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

test("QNT-DASH-01: /ide-platform/quantinuum renders hydration-safe read-only guest preview and nav wiring", () => {
  const page = read("app/ide-platform/quantinuum/page.tsx")
  assert.doesNotMatch(page, /Math\.random\(/)
  assert.match(page, /Sign In to Connect Quantinuum Nexus/)
  assert.match(page, /H2-1SC \/ H2-2SC/)
  assert.match(page, /H2-1E/)
  assert.match(page, /98Q QCCD \+ Real-Time QEC/)
  assert.match(page, /Download Signed Audit CSV/)
  assert.match(page, /\/api\/osiris\/audit\/export/)
  // Must check auth session before calling authenticated dashboard API to avoid 401 console errors
  assert.match(page, /client\.auth\s*\n?\s*\.getUser\(\)/)

  // Navigation wiring in integrations and global top nav
  const integrations = read("app/ide-platform/integrations/page.tsx")
  assert.match(integrations, /Open Nexus Dashboard/)
  assert.match(integrations, /\/ide-platform\/quantinuum/)

  const topNav = read("components/layout/osiris-top-nav.tsx")
  assert.match(topNav, /\/ide-platform\/quantinuum/)
})

test("QNT-DASH-02: Quantinuum API endpoints enforce fail-closed 401/403 and never return plaintext secrets", () => {
  for (const rel of [
    "app/api/osiris/providers/quantinuum/test/route.ts",
    "app/api/osiris/providers/quantinuum/submit/route.ts",
    "app/api/osiris/providers/quantinuum/dashboard/route.ts",
  ]) {
    const src = read(rel)
    assert.match(src, /"Cache-Control": "no-store"/, `${rel} must set Cache-Control: no-store`)
    assert.match(src, /401/, `${rel} must fail closed 401 unauthenticated`)
    assert.match(src, /403/, `${rel} must fail closed 403 unauthorized role/approval`)
    assert.doesNotMatch(src, /return jsonNoStore\([^)]*apiToken/, `${rel} must never return plaintext apiToken`)
  }
})

test("QNT-DASH-03: SIMULATED vs HARDWARE_ATTESTED badge enforcement never elevates syntax-checker or emulator runs", () => {
  // Syntax checkers & emulators MUST ALWAYS be SIMULATED even if caller passes hardware=true / HARDWARE_ATTESTED
  for (const nonHw of ["H2-1SC", "H2-2SC", "H2-1E", "H2-2E", "Helios-E"]) {
    const badge = classifyAttestationBadge({
      target: nonHw,
      hardware: true,
      evidenceClass: "HARDWARE_ATTESTED",
      providerJobId: "nx_spoofed_123",
    })
    assert.equal(badge, "SIMULATED", `${nonHw} must never display HARDWARE_ATTESTED`)
  }

  // Live hardware without providerJobId or hardware=false must stay SIMULATED
  assert.equal(
    classifyAttestationBadge({
      target: "Helios",
      hardware: true,
      evidenceClass: "HARDWARE_ATTESTED",
      providerJobId: "",
    }),
    "SIMULATED",
  )
  assert.equal(
    classifyAttestationBadge({
      target: "H2-1",
      hardware: false,
      evidenceClass: "SIMULATED",
      providerJobId: "nx_job_1",
    }),
    "SIMULATED",
  )

  // Live hardware with real providerJobId and attested evidenceClass displays HARDWARE_ATTESTED
  assert.equal(
    classifyAttestationBadge({
      target: "Helios",
      hardware: true,
      evidenceClass: "HARDWARE_ATTESTED",
      providerJobId: "nx_helios_9001",
    }),
    "HARDWARE_ATTESTED",
  )

  // Deterministic HQC estimate: 0 for syntax checker, >0 for emulator/hardware
  const qec = QUANTINUUM_STARTER_CIRCUITS[0].source
  assert.equal(estimateDashboardHqc("H2-1SC", qec, 1000), 0)
  assert.ok(estimateDashboardHqc("H2-1E", qec, 1000) > 0)
  assert.ok(estimateDashboardHqc("Helios", qec, 1000) > estimateDashboardHqc("H2-1E", qec, 1000))
})

test("QNT-DASH-LOCAL: unconfigured Tier 1 action runs a real local check and never contacts Nexus", (t) => {
  t.mock.method(globalThis, "fetch", () => {
    throw new Error("local pre-flight must not use the network")
  })
  for (const starter of QUANTINUUM_STARTER_CIRCUITS) {
    const check = runLocalQccdPreflight(starter.source, "H2-1SC")
    assert.equal(check.ok, true, `${starter.id}: ${JSON.stringify(check.diagnostics)}`)
    assert.equal(check.numQubits, starter.qubits)
  }

  const header = 'OPENQASM 3.0;\ninclude "stdgates.inc";\n'
  const unknownGate = runLocalQccdPreflight(`${header}qubit[2] q;\nfoo q[0];\n`, "H2-1SC")
  assert.equal(unknownGate.ok, false)
  assert.match(unknownGate.diagnostics[0].message, /Unsupported OpenQASM gate/)

  const wide = `${header}qubit[60] q;\nh q[0];\n`
  assert.equal(runLocalQccdPreflight(wide, "H2-1SC").ok, false, "60 qubits exceed the 56Q cap")
  assert.equal(runLocalQccdPreflight(wide, "Helios").ok, true, "60 qubits fit the 98Q cap")
  assert.equal(runLocalQccdPreflight("", "H2-1SC").ok, false)

  const page = read("app/ide-platform/quantinuum/page.tsx")
  assert.match(page, /dashboard\.configured \? void dispatchJob\("H2-1SC"\) : runLocalPreflight\(\)/)
  assert.match(
    page,
    /dashboard\.configured \? "Dispatch H2-1SC Syntax Check" : "Run Local QCCD Pre-Flight Check \(0 HQC\)"/,
  )
})
