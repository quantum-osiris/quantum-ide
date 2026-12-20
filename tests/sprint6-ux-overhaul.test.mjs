// Sprint 6 UI/UX overhaul regression tests (S6-01 through S6-05)
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { compileSource, simulateSource } from "../lib/quantum/engine.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

test("S6-01: persistent global top nav includes all 5 primary routes, Settings, Sign In CTA, and zero /archive links", () => {
  const nav = read("components/layout/osiris-top-nav.tsx")
  const layout = read("app/layout.tsx")

  assert.match(layout, /from "@\/components\/layout\/osiris-top-nav"/)
  assert.match(layout, /<TopNav \/>/)

  const requiredRoutes = [
    "/",
    "/ide-platform/terminal",
    "/ide-platform/marketplace",
    "/ide-platform/integrations",
    "/verify",
    "/ide-platform/settings",
    "/mission-control/workspace",
  ]
  for (const route of requiredRoutes) {
    assert.ok(nav.includes(`"${route}"`), `TopNav must link to ${route}`)
    const pageRel = route === "/" ? "app/page.tsx" : `app${route}/page.tsx`
    assert.ok(existsSync(path.join(ROOT, pageRel)), `Target page ${pageRel} must exist`)
  }

  assert.doesNotMatch(nav, /href="\/archive/)
  assert.match(nav, /pathname\.startsWith\("\/archive"\)/)
  assert.match(nav, /Quantum Agent Lab/)
  assert.match(nav, />\s*HORUS\s*</)
})

test("S6-02..S6-05: homepage renders 3-pane Quantum Agent Lab IDE workbench without static audit clutter", () => {
  const home = read("app/page.tsx")
  assert.match(home, /IdeWorkbench/)
  assert.doesNotMatch(home, /Engineering Team Live Audit/)

  const wb = read("components/workbench/osiris-ide-workbench.tsx")
  assert.doesNotMatch(wb, /Engineering Team Live Audit/)
  assert.doesNotMatch(wb, /3 Cells · ≤12Q/)
  assert.doesNotMatch(wb, /Math\.random\(/)

  // Collapsed-by-default guide and compact status replace the former guest banner.
  const drawer = read("components/workbench/how-it-works-drawer.tsx")
  assert.match(wb, /<HowItWorksDrawer/)
  assert.match(drawer, /Build, simulate, and verify quantum programs with Quantum Agent Lab\./)
  assert.match(wb, /useState<DrawerState>\("collapsed"\)/)
  assert.match(wb, /open=\{drawerState === "open"\}/)
  assert.match(wb, /simResult\?\.ok \? \(simExecutor === EXECUTOR_WORKER \? "Last simulation: Web Worker" : "Last simulation: UI thread"\) : "Simulator not verified"/)
  assert.match(wb, /data-testid="mobile-bottom-tabbar"/)
  assert.doesNotMatch(wb, /data-signed-out-banner/)
  assert.match(wb, /OsirisLiveTerminal/)
  assert.match(wb, /OsirisCopilotPanel/)
  assert.match(wb, /OsirisResearchRadarPanel/)
  assert.match(wb, /data-testid="measurement-histogram"[\s\S]*?CLASSICAL_SIMULATOR[\s\S]*?SIMULATED · hardware=false/)

  // Starter prompt chips wired inside Copilot panel
  const copilot = read("components/workbench/osiris-copilot-panel.tsx")
  assert.match(copilot, /Explain this circuit and optimize its gate depth/)
  assert.match(copilot, /Add 3-qubit bit-flip QEC and simulate with depolarizing noise/)
  assert.match(copilot, /Find related Zenodo papers & GitHub repos for this circuit/)
})

test("S6-03: Bit-Flip QEC and VQE H2 OpenQASM 3.0 starter circuits compile & simulate cleanly", () => {
  const bitFlip = [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    "qubit[3] q;",
    "bit[3] c;",
    "h q[0];",
    "cx q[0], q[1];",
    "cx q[0], q[2];",
    "measure q -> c;",
  ].join("\n")

  const vqeH2 = [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    "qubit[2] q;",
    "bit[2] c;",
    "x q[0];",
    "ry(0.38) q[0];",
    "cx q[0], q[1];",
    "rz(-0.22) q[1];",
    "cx q[0], q[1];",
    "measure q -> c;",
  ].join("\n")

  for (const [name, src] of [
    ["Bit-Flip QEC", bitFlip],
    ["VQE H2", vqeH2],
  ]) {
    const c = compileSource(src)
    assert.equal(c.ok, true, `${name} compile failed: ${JSON.stringify(c.diagnostics)}`)
    const s = simulateSource(src, { shots: 512, seed: 42 })
    assert.equal(s.ok, true, `${name} sim failed`)
    assert.equal(s.receipt.evidence_class, "SIMULATED")
    assert.equal(s.receipt.hardware, false)
  }
})
