// Regression tests for Routes, Ledger Parity, Guest Evaluators, Consulting Brief Preview & Nav Accessibility
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import {
  VERIFIED_EVIDENCE_LEDGER,
  findLedgerRecord,
  formatHypothesisBadges,
  ledgerErrataRecords,
  ledgerVerdictLabel,
  qec001R7HeadlineMetrics,
  requireLedgerRecord,
} from "../lib/quantum/workspace-data.ts"
import {
  isProtectedWorkspacePath,
  publicGuestWorkspacePaths,
} from "../lib/osiris-hosted-workspace/config.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

test("1. Zenodo ledger parity across 22870279, 24293756, 24287505, and 24425627 + /verify metric disambiguation", () => {
  // 10.5281/zenodo.22870279 (ERRATA-KINGSTON-40Q) matches v2.0.0 Zenodo deposit
  const kingston = requireLedgerRecord("10.5281/zenodo.22870279")
  assert.equal(kingston.id, "ERRATA-KINGSTON-40Q")
  assert.equal(
    kingston.title,
    'Re-execution and Errata for "Hardware-Verified 1,000,000x Quantum Error Suppression via 40-Qubit Tesseract Resonance": Null Result on ibm_kingston, September 2026',
  )
  assert.equal(kingston.zenodoVersion, "2.0.0")
  assert.equal(kingston.verdict, "NULL")
  assert.equal(ledgerVerdictLabel(kingston), "NULL (ERRATA / WITHDRAWN)")
  assert.match(kingston.backend, /ibm_kingston.*dansntf8gn2s739n32e0/)
  assert.equal(kingston.shots, 60000)
  assert.equal(kingston.shotsBreakdown, "3 circuits × 20,000 shots")
  assert.deepEqual(
    ledgerErrataRecords().map((r) => r.id),
    ["ERRATA-KINGSTON-40Q"],
  )

  // 10.5281/zenodo.24293756 (QEC-001) carries structured H1/H2/H3 outcomes
  const qec = requireLedgerRecord("QEC-001")
  assert.equal(qec.doi, "10.5281/zenodo.24293756")
  assert.equal(qec.shots, 393216)
  assert.equal(ledgerVerdictLabel(qec), "SUPPORTED (H1, H2); H3 not met")
  assert.equal(formatHypothesisBadges(qec), "H1 ✓ · H2 ✓ · H3 ✗")

  // 10.5281/zenodo.24287505 (HP-004-004B) & 10.5281/zenodo.24425627 (XTOP-005)
  const hp004 = requireLedgerRecord("10.5281/zenodo.24287505")
  assert.equal(hp004.shots, 585728)
  assert.equal(ledgerVerdictLabel(hp004), "SUPPORTED")

  const xtop = findLedgerRecord("10.5281/zenodo.24425627")
  assert.ok(xtop)
  assert.equal(xtop.shots, 216000)
  assert.equal(formatHypothesisBadges(xtop), "H1 ✗ · H2 ✓ · H3 ✓ · H4 ✗")

  // QEC-001 R=7 headline disambiguation helper: Decoder Gain vs Distance Scaling Lambda(3->7)
  const headline = qec001R7HeadlineMetrics()
  assert.deepEqual(headline, {
    lambda3to7Z: 3.75,
    lambda3to7X: 8.69,
    decoderGainZ: 7.22,
    decoderGainX: 4.86,
  })

  // /verify page & layout checks
  const verifyLayout = read("app/verify/layout.tsx")
  assert.match(verifyLayout, /title:\s*"Verify & Published Evidence Ledger"/)

  const verifyPage = read("app/verify/page.tsx")
  assert.match(verifyPage, /Decoder gain \(MWPM vs majority\)/)
  assert.match(verifyPage, /data-testid="decoder-vs-distance-note"/)
  assert.match(verifyPage, /QEC001_HEADLINE\.decoderGainZ/)
  assert.match(verifyPage, /QEC001_HEADLINE\.decoderGainX/)
  assert.match(verifyPage, /QEC001_HEADLINE\.lambda3to7Z/)
  assert.match(verifyPage, /QEC001_HEADLINE\.lambda3to7X/)
  assert.match(verifyPage, /5Q repetition-syndrome static fixture,\s*simulated, hardware=false/)
  assert.match(verifyPage, /data-testid="inspect-hardware-attested-record"/)
  assert.equal(VERIFIED_EVIDENCE_LEDGER.length, 11)
})

test("2. Single source of truth: /about and /consulting derive dispositions, shots, and hypothesis badges from workspace-data helpers", () => {
  for (const rel of ["app/about/page.tsx", "app/consulting/page.tsx", "app/verify/page.tsx"]) {
    const src = read(rel)
    assert.match(src, /requireLedgerRecord\(/, `${rel} must look up records via requireLedgerRecord`)
    assert.match(src, /ledgerVerdictLabel\(/, `${rel} must derive verdicts via ledgerVerdictLabel`)
    assert.match(src, /formatHypothesisBadges\(/, `${rel} must derive hypothesis badges via formatHypothesisBadges`)
  }

  const about = read("app/about/page.tsx")
  assert.match(about, /ledgerErrataRecords\(\)/)
  assert.doesNotMatch(about, /585,728 shots/)
  assert.doesNotMatch(about, /393,216 shots/)
  assert.doesNotMatch(about, /SUPPORTED H1, H2; H3 not met/)

  const consulting = read("app/consulting/page.tsx")
  assert.match(consulting, /ledgerErrataRecords\(\)/)
  assert.doesNotMatch(consulting, /status:\s*"SUPPORTED \(H1, H2\); H3 not met"/)
  assert.doesNotMatch(consulting, /585,728 shots/)
  assert.doesNotMatch(consulting, /393,216 shots/)
})

test("3. /consulting offers General Inquiry / Custom Scope toggle and renders an editable brief preview above SMS/Email actions", () => {
  const consulting = read("app/consulting/page.tsx")
  assert.match(consulting, /const GENERAL_INQUIRY_SCOPE = "General Inquiry \/ Custom Scope"/)
  assert.match(consulting, /data-testid="select-general-inquiry-scope"/)
  assert.match(consulting, /data-testid="bound-scope-indicator"/)
  assert.match(consulting, /data-testid="inquiry-brief-preview"/)
  assert.match(consulting, /aria-label="Editable inquiry brief preview"/)

  const previewIdx = consulting.indexOf('data-testid="inquiry-brief-preview"')
  const smsIdx = consulting.indexOf("Open Pre-Filled Text")
  const emailIdx = consulting.indexOf("Open Pre-Filled Email")
  assert.ok(previewIdx > 0, "Editable brief preview textarea must exist")
  assert.ok(smsIdx > previewIdx, "Editable brief preview must appear above Open Pre-Filled Text")
  assert.ok(emailIdx > previewIdx, "Editable brief preview must appear above Open Pre-Filled Email")
})

test("4. /benchmarks exists and /ide-platform/terminal allows read-only guests while gating cloud mutations", () => {
  assert.ok(existsSync(path.join(ROOT, "app/benchmarks/page.tsx")), "app/benchmarks/page.tsx must exist")
  assert.ok(existsSync(path.join(ROOT, "app/benchmarks/layout.tsx")), "app/benchmarks/layout.tsx must exist")

  assert.deepEqual([...publicGuestWorkspacePaths], ["/ide-platform/terminal"])
  assert.equal(isProtectedWorkspacePath("/benchmarks"), false)
  assert.equal(isProtectedWorkspacePath("/ide-platform/terminal"), false)
  assert.equal(isProtectedWorkspacePath("/ide-platform/integrations"), true)
  assert.equal(isProtectedWorkspacePath("/ide-platform/settings"), true)
  assert.equal(isProtectedWorkspacePath("/ide-platform/editor"), true)

  const benchmarksPage = read("app/benchmarks/page.tsx")
  assert.match(benchmarksPage, /BenchmarkMatrix/)
  assert.match(benchmarksPage, /Sign in to connect BYOK keys or dispatch cloud jobs/)
  assert.match(benchmarksPage, /\/auth\?next=%2Fbenchmarks/)

  const terminalPage = read("app/ide-platform/terminal/page.tsx")
  assert.match(terminalPage, /Sign in to connect BYOK keys or dispatch cloud jobs/)
  assert.match(terminalPage, /\/auth\?next=%2Fide-platform%2Fterminal/)

})

test("5. Navigation IA & accessibility: TopNav utility links carry aria-label + title, and Council & Tasks access", () => {
  const topNav = read("components/layout/osiris-top-nav.tsx")
  assert.match(topNav, /label:\s*"GitHub, Zenodo & BYOK Integrations"/)
  assert.match(topNav, /href:\s*"\/mission-control",\s*label:\s*"Council & Tasks"/)
  assert.match(topNav, /title=\{item\.label\}/)
  assert.match(topNav, /aria-label=\{item\.label\}/)
  assert.doesNotMatch(topNav, /short:\s*"Quantinuum"/)

  const sidebar = read("components/ide-sidebar.tsx")
  assert.match(sidebar, /label:\s*"Council & Tasks",\s*href:\s*"\/mission-control"/)
  assert.match(sidebar, /aria-label=\{item\.label\}/)
  assert.match(sidebar, /title=\{item\.label\}/)

  const footer = read("components/layout/site-footer.tsx")
  assert.match(footer, /href="\/mission-control"/)
  assert.match(footer, /Council &amp; Tasks/)
})

test("6. Quantinuum page takedown (2026-12-18): nothing links to /ide-platform/quantinuum, it is out of the sitemap, and H2-1 is not offered as a hardware target", () => {
  for (const rel of [
    "components/layout/osiris-top-nav.tsx",
    "components/ide-sidebar.tsx",
    "components/ui/command-palette.tsx",
    "components/workbench/run-in-cli-modal.tsx",
    "app/benchmarks/page.tsx",
    "app/consulting/page.tsx",
    "app/ide-platform/integrations/page.tsx",
    "app/sitemap.ts",
  ]) {
    assert.doesNotMatch(read(rel), /\/ide-platform\/quantinuum/, `${rel} must not link to the taken-down Quantinuum page`)
  }
  assert.doesNotMatch(read("lib/workbench/preflight-readiness.ts"), /id:\s*"quantinuum_h2"/)
})

test("7. Quantinuum offerings removed (2026-12-19): Nexus console, provider routes and adapter are deleted and no live page offers Quantinuum targets", () => {
  for (const rel of [
    "app/ide-platform/quantinuum/page.tsx",
    "app/ide-platform/quantinuum/layout.tsx",
    "app/api/osiris/providers/quantinuum/test/route.ts",
    "app/api/osiris/providers/quantinuum/submit/route.ts",
    "app/api/osiris/providers/quantinuum/dashboard/route.ts",
    "lib/osiris/providers/quantinuum.ts",
    "lib/osiris/quantinuum-dashboard.ts",
  ]) {
    assert.equal(existsSync(path.join(ROOT, rel)), false, `${rel} must stay removed`)
  }
  for (const rel of [
    "app/consulting/page.tsx",
    "app/docs/page.tsx",
    "app/ide-platform/page.tsx",
    "app/ide-platform/editor/page.tsx",
    "app/ide-platform/integrations/page.tsx",
    "app/api/osiris/approvals/route.ts",
    "app/api/osiris/providers/test/route.ts",
    "lib/osiris/benchmarks.ts",
    "lib/brand/qal-canonical.ts",
  ]) {
    const src = read(rel)
    assert.doesNotMatch(src, /H2-1SC|H2-1E|Helios-E|quantinuum_h2_1|quantinuum_helios|Quantinuum Nexus|Guppy|Startup Partner/, `${rel} must not offer Quantinuum targets or services`)
    assert.doesNotMatch(src, /providers\/quantinuum/, `${rel} must not call the removed Quantinuum provider`)
  }
})
