// Regression tests for Quantinuum Nexus Governance & Job Dashboard
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  classifyAttestationBadge,
  estimateDashboardHqc,
  QUANTINUUM_STARTER_CIRCUITS,
} from "../lib/osiris/quantinuum-dashboard.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

test("QNT-DASH-01: /ide-platform/quantinuum renders hydration-safe read-only guest preview and nav wiring", () => {
  const page = read("app/ide-platform/quantinuum/page.tsx")
  assert.doesNotMatch(page, /Math\.random\(/)
  assert.match(page, /Sign In to Connect Quantinuum Nexus/)
  assert.match(page, /H2-1SC \/ H2-2SC/)
  assert.match(page, /H2-1E \/ Helios-E/)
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
