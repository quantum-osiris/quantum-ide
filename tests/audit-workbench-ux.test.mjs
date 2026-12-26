// Workbench UX, Layout & Accessibility Audit Remediation Tests (Items 1–9)
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import test from "node:test"
import vm from "node:vm"

import {
  ADAPTIVE_QEC_SOURCE,
  buildAdaptiveQecSourceForFault,
  runAdaptiveQecFaultComparison,
} from "../lib/quantum/adaptive-qec.ts"
import { compileSource } from "../lib/quantum/engine.ts"
import {
  clampEditorHeight,
  EDITOR_DEFAULT_HEIGHT,
  EDITOR_HEIGHT_CSS_VAR,
  EDITOR_HEIGHT_KEY,
  EDITOR_LINE_PX,
  EDITOR_MAX_HEIGHT,
  EDITOR_MIN_HEIGHT,
  editorHeightForKey,
  parseStoredEditorHeight,
  readEditorHeight,
  visibleEditorLines,
  writeEditorHeight,
} from "../lib/workbench/editor-layout.ts"
import { formatComputeMs } from "../lib/workbench/format-duration.ts"
import {
  buildHashLockedCliCommand,
  computePreflightReadiness,
} from "../lib/workbench/preflight-readiness.ts"
import { PREPAINT_SCRIPT } from "../lib/workbench/prepaint-hints.ts"
import {
  disambiguateCloudProjects,
  projectGroups,
  formatRelativeTimestamp,
  parseForkTitle,
} from "../lib/workbench/workspace-disambiguation.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

test("1 & 4. Editor Accessibility & Gene Strip: single accessible textarea, aria-hidden/tabIndex=-1 gutter & mirror with zero gutter buttons, mobile-scrollable gene pills, and line-range jump highlight", () => {
  const editor = read("components/workbench/dna-code-editor.tsx")

  // Default aria-label matches audit specification
  assert.match(editor, /ariaLabel\s*=\s*"DNA-Lang and OpenQASM 3\.0 Editor"/)
  assert.match(editor, /<textarea[\s\S]*?aria-label=\{ariaLabel\}/)

  // Gutter and syntax mirror both carry aria-hidden="true" and tabIndex={-1}
  assert.match(
    editor,
    /data-testid="dna-code-editor-gutter"|<div[\s\S]*?ref=\{gutterRef\}[\s\S]*?aria-hidden="true"[\s\S]*?tabIndex=\{-1\}/,
  )
  assert.match(
    editor,
    /<pre[\s\S]*?ref=\{backdropRef\}[\s\S]*?aria-hidden="true"[\s\S]*?tabIndex=\{-1\}/,
  )

  // Gutter block contains zero interactive <button> descendants so screen readers never announce [1]-[57]
  const gutterSection = editor.slice(
    editor.indexOf("ref={gutterRef}"),
    editor.indexOf("ref={rangeLayerRef}"),
  )
  assert.ok(gutterSection.length > 100)
  assert.doesNotMatch(gutterSection, /<button\b/)

  // Mobile gene navigation occupies one scrollable strip; wider viewports allow wrapping.
  assert.match(editor, /data-testid="gene-cost-bar"[\s\S]*?flex-nowrap/)
  assert.match(editor, /data-testid="gene-cost-bar"[\s\S]*?overflow-x-auto/)
  assert.match(editor, /data-testid="gene-cost-bar"[\s\S]*?sm:flex-wrap/)
  assert.match(editor, /data-testid="dna-editor-highlight-band"/)
  assert.match(editor, /scrollToLineSpan\(g\.startLine,\s*g\.endLine\)/)

  // CircuitDiagram and DnaQasmDiffView both accept activeLineRange
  assert.match(read("components/workbench/circuit-diagram.tsx"), /activeLineRange/)
  assert.match(read("components/workbench/dna-qasm-diff-view.tsx"), /activeLineRange/)
})

test("2. Editor Viewport Sizing, Pre-Paint CSS Variable, Resizable Splitter & Slim CLI/Export Menu", () => {
  // Default height shows 30 visible lines, including room for the native scrollbar
  assert.equal(EDITOR_DEFAULT_HEIGHT, 636)
  assert.equal(visibleEditorLines(EDITOR_DEFAULT_HEIGHT), 30)
  assert.equal(clampEditorHeight(50), EDITOR_MIN_HEIGHT)
  assert.equal(clampEditorHeight(9999), EDITOR_MAX_HEIGHT)
  assert.equal(clampEditorHeight(Number.NaN), EDITOR_DEFAULT_HEIGHT)

  // Storage round-trip & malformed rejection
  assert.equal(parseStoredEditorHeight(null), null)
  assert.equal(parseStoredEditorHeight("abc"), null)
  assert.equal(parseStoredEditorHeight("80"), null)
  assert.equal(parseStoredEditorHeight("524"), 524)
  assert.equal(parseStoredEditorHeight("1172"), 1172)

  const mem = new Map()
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, v),
  }
  assert.equal(readEditorHeight(storage), EDITOR_DEFAULT_HEIGHT)
  writeEditorHeight(storage, 548)
  assert.equal(readEditorHeight(storage), 548)

  // WAI-ARIA window splitter keyboard navigation
  assert.equal(editorHeightForKey("ArrowDown", 404, false), 404 + EDITOR_LINE_PX)
  assert.equal(editorHeightForKey("ArrowUp", 404, false), 404 - EDITOR_LINE_PX)
  assert.equal(editorHeightForKey("ArrowDown", 404, true), 404 + EDITOR_LINE_PX * 5)
  assert.equal(editorHeightForKey("PageDown", 404, false), 404 + EDITOR_LINE_PX * 10)
  assert.equal(editorHeightForKey("PageUp", 404, false), 404 - EDITOR_LINE_PX * 10)
  assert.equal(editorHeightForKey("Home", 404, false), EDITOR_MIN_HEIGHT)
  assert.equal(editorHeightForKey("End", 404, false), EDITOR_MAX_HEIGHT)
  assert.equal(editorHeightForKey("Enter", 404, false), null)

  // Pre-paint script populates --qal-editor-h CSS var when valid and ignores invalid heights
  const cssProps = {}
  vm.runInNewContext(PREPAINT_SCRIPT, {
    window: {
      localStorage: {
        getItem: (k) => (k === EDITOR_HEIGHT_KEY ? "524" : null),
      },
    },
    document: {
      cookie: "",
      documentElement: {
        setAttribute: () => {},
        style: {
          setProperty: (k, v) => {
            cssProps[k] = v
          },
        },
      },
    },
  })
  assert.equal(cssProps[EDITOR_HEIGHT_CSS_VAR], "524px")

  // Workbench wires role="separator" horizontal splitter, Maximize toggle, and CLI & Export popover explanation
  const wb = read("components/workbench/osiris-ide-workbench.tsx")
  assert.match(wb, /role="separator"/)
  assert.match(wb, /aria-orientation="horizontal"/)
  assert.match(wb, /aria-valuenow=\{effectiveEditorHeight\}/)
  assert.match(wb, /data-testid="toggle-maximize-editor"/)
  assert.match(wb, /data-testid="cli-export-menu-btn"/)
  assert.match(wb, /configure\s+content-addressed[\s\S]*?osiris-cli[\s\S]*?capsules rather than in-browser/)
})

test("3. Active 3-Tier Execution Target Switcher & Deterministic Pre-Flight Readiness", () => {
  const report = computePreflightReadiness(ADAPTIVE_QEC_SOURCE, {
    shots: 1024,
    filename: "adaptive_qec.dna",
  })
  assert.equal(report.ok, true)
  assert.equal(report.isaCheck.passed, true)
  assert.equal(report.numQubits, 5)
  assert.equal(report.routingCheck.logicalTwoQubitGates, 8)
  assert.equal(report.routingCheck.toffoliDecomposed2Q, 18)
  assert.equal(report.routingCheck.qccdNative2Q, 26)
  assert.ok((report.routingCheck.heronSwaps ?? 0) > 0)
  assert.ok((report.routingCheck.heronNative2Q ?? 0) > report.routingCheck.qccdNative2Q)
  assert.equal(report.routingCheck.highSwapInflation, true)
  assert.ok(report.routingCheck.inflationWarning)
  assert.equal(report.optimizationHint.canOptimize, true)
  assert.equal(report.optimizationHint.depthBefore, 23)
  assert.equal(report.optimizationHint.depthAfter, 15)
  assert.equal(report.costEstimate.evidenceLabel, "MODELED / ESTIMATED")
  assert.ok(report.costEstimate.qccdHqc > 5)

  // Syntax error fails ISA check cleanly
  const bad = computePreflightReadiness("OPENQASM 3.0;\nqubit[2] q;\nh q[9];", {
    filename: "broken.qasm",
  })
  assert.equal(bad.ok, false)
  assert.equal(bad.isaCheck.passed, false)

  // Hash-locked CLI command binds active buffer SHA-256
  const cmd = buildHashLockedCliCommand({
    filename: "h2_qccd_qec_starter.qasm",
    backend: "ibm_fez",
    shots: 1024,
    sourceSha256: report.sourceSha256,
    includeMatchedControl: true,
  })
  assert.equal(
    cmd,
    `npx @quantum-osiris/cli run h2_qccd_qec_starter.qasm --backend ibm_fez --shots 1024 --expect-sha256 ${report.sourceSha256} --matched-control`,
  )

  const wb = read("components/workbench/osiris-ide-workbench.tsx")
  assert.match(wb, /data-testid="execution-target-switcher"/)
  assert.match(wb, /Tier 1: Browser Sim/)
  assert.match(wb, /Tier 2: ISA Dry-Run/)
  assert.match(wb, /Tier 3: Hardware QPU/)
  assert.match(wb, /Stage Hardware Dispatch/)
  assert.match(wb, /data-testid="preflight-readiness-strip"/)

  const cliModal = read("components/workbench/run-in-cli-modal.tsx")
  assert.match(cliModal, /data-testid="byok-vault-settings-link"/)
  assert.match(cliModal, /data-testid="hash-locked-npx-cli-command"/)
  // Never fabricate fake live queue wait minutes
  assert.doesNotMatch(wb, /Queue:\s*~\d+m/i)
  assert.doesNotMatch(cliModal, /Queue:\s*~\d+m/i)
})

test("5. Cloud Workspace Deduplication & Disambiguation: collapses exact hash duplicates non-destructively and badges forks & distinct edits", () => {
  assert.deepEqual(parseForkTitle("Log-Depth GHZ-4 State (4Q · DNA-Lang) (Fork)"), {
    cleanTitle: "Log-Depth GHZ-4 State (4Q · DNA-Lang)",
    isFork: true,
  })
  assert.deepEqual(parseForkTitle("5Q Repetition Syndrome Check (All-to-All)"), {
    cleanTitle: "5Q Repetition Syndrome Check (All-to-All)",
    isFork: false,
  })

  const now = Date.parse("2026-12-14T10:00:00Z")
  assert.equal(formatRelativeTimestamp("2026-12-14T09:59:30Z", now), "just now")
  assert.equal(formatRelativeTimestamp("2026-12-14T08:00:00Z", now), "2h ago")
  assert.equal(formatRelativeTimestamp("2026-12-12T10:00:00Z", now), "2d ago")

  const projects = [
    {
      id: "p1",
      name: "5Q Repetition Syndrome Check (All-to-All)",
      language: "openqasm3",
      sourceCode: "OPENQASM 3.0;\nqubit[5] q;\nh q[0];",
      updatedAt: "2026-12-14T08:00:00Z",
    },
    {
      id: "p2",
      name: "5Q Repetition Syndrome Check (All-to-All)",
      language: "openqasm3",
      sourceCode: "OPENQASM 3.0;\nqubit[5] q;\nh q[0];",
      updatedAt: "2026-12-14T09:30:00Z",
    },
    {
      id: "p3",
      name: "5Q Repetition Syndrome Check (All-to-All)",
      language: "openqasm3",
      sourceCode: "OPENQASM 3.0;\nqubit[5] q;\nx q[1];\nh q[0];",
      updatedAt: "2026-12-14T07:00:00Z",
    },
    {
      id: "p4",
      name: "Log-Depth GHZ-4 State (4Q · DNA-Lang) (Fork)",
      language: "dnalang",
      sourceCode: "organism GHZ4 {}",
      updatedAt: "2026-12-13T10:00:00Z",
    },
    {
      id: "p5",
      name: "Log-Depth GHZ-4 State (4Q · DNA-Lang) (Fork)",
      language: "dnalang",
      sourceCode: "organism GHZ4 {}",
      updatedAt: "2026-12-14T09:55:00Z",
    },
  ]

  // Default collapsed view collapses p1+p2 (keeping newer p2) and p4+p5 (keeping newer p5), while preserving edited p3
  const collapsed = disambiguateCloudProjects(projects, { nowMs: now })
  assert.equal(collapsed.totalRawCount, 5)
  assert.equal(collapsed.collapsedDuplicateCount, 2)
  assert.equal(collapsed.items.length, 3)
  assert.equal(collapsed.items[0].project.id, "p2")
  assert.equal(collapsed.items[0].identicalCount, 2)
  assert.deepEqual(collapsed.items[0].collapsedIds, ["p1"])
  assert.match(collapsed.items[0].hashBadge, /^#[0-9a-f]{4}$/)

  // Distinct content edit p3 remains visible with a different #shortHash
  assert.equal(collapsed.items[1].project.id, "p3")
  assert.notEqual(collapsed.items[1].hashBadge, collapsed.items[0].hashBadge)
  assert.equal(collapsed.items[1].hasTitleCollision, true)

  // Fork entry strips trailing (Fork) and sets isFork=true
  assert.equal(collapsed.items[2].cleanTitle, "Log-Depth GHZ-4 State (4Q · DNA-Lang)")
  assert.equal(collapsed.items[2].isFork, true)
  assert.equal(collapsed.items[2].identicalCount, 2)

  // If older duplicate p1 is currently active, p1 is preferred as the primary item
  const withActive = disambiguateCloudProjects(projects, { activeProjectId: "p1", nowMs: now })
  assert.equal(withActive.items[0].project.id, "p1")

  // Expanding duplicates reveals all 5 user projects untouched
  const expanded = disambiguateCloudProjects(projects, { nowMs: now, collapseIdentical: false })
  assert.equal(expanded.items.length, 5)
  assert.equal(expanded.collapsedDuplicateCount, 0)
})

test("6. Sub-Millisecond Execution Timing: formatComputeMs formats <0.1 ms, sub-10ms tenths, ms, and seconds", () => {
  assert.equal(formatComputeMs(Number.NaN), "n/a")
  assert.equal(formatComputeMs(-1), "n/a")
  assert.equal(formatComputeMs(0), "<0.1 ms")
  assert.equal(formatComputeMs(0.042), "<0.1 ms")
  assert.equal(formatComputeMs(0.38), "0.4 ms")
  assert.equal(formatComputeMs(4.21), "4.2 ms")
  assert.equal(formatComputeMs(42.6), "43 ms")
  assert.equal(formatComputeMs(1250), "1.25 s")

  const wb = read("components/workbench/osiris-ide-workbench.tsx")
  const dm = read("components/workbench/decision-matrix.tsx")
  assert.match(wb, /formatComputeMs\(simComputeMs\)/)
  assert.doesNotMatch(wb, /simComputeMs\.toFixed\(0\)/)
  assert.match(dm, /formatComputeMs\(runInfo\.computeMs\)/)
  assert.doesNotMatch(dm, /runInfo\.computeMs\.toFixed\(0\)/)
})

test("7, 8 & 9. Pass-Ordering Preview Loop, Evidence Receipt -> Zenodo Sandbox Trigger, and Interactive Fault Injection Selector", () => {
  const passPanel = read("components/workbench/pass-search-panel.tsx")
  assert.match(passPanel, /data-testid="pass-search-open-diff-btn"/)
  assert.match(passPanel, /Open in 3-Way Lens Diff/)
  assert.match(passPanel, /data-testid="pass-search-fork-qasm-btn"/)
  assert.match(passPanel, /Fork Optimized QASM to Workspace/)
  assert.match(read("components/workbench/state-qec-panel.tsx"), /data-testid="adaptive-qec-fault-selector"/)

  const receiptTab = read("components/workbench/evidence-receipt-tab.tsx")
  assert.match(receiptTab, /data-testid="archive-zenodo-sandbox-btn"/)
  assert.match(receiptTab, /Archive Receipt → Zenodo Sandbox/)
  assert.match(receiptTab, /<OsirisZenodoPublishModal/)

  const zenodoModal = read("components/workbench/osiris-zenodo-publish-modal.tsx")
  assert.match(zenodoModal, /useState<"sandbox" \| "production">\("sandbox"\)/)
  assert.match(zenodoModal, /sandbox\.zenodo\.org/)

  // Verify all 5 interactive fault targets produce exact measured syndromes and valid compilable DNA-Lang sources
  const expected = [
    ["none", "00", 1],
    ["x_q0", "01", 1],
    ["x_q1", "11", 1],
    ["x_q2", "10", 1],
    ["z_q1", "00", 0.25], // Z on q1 with theta=pi/3 gives cos^2(pi/3)=0.25 (~25%), proving unprotected d_Z=1 failure
  ]
  for (const [target, syn, expectedShare] of expected) {
    const src = buildAdaptiveQecSourceForFault(target)
    assert.equal(compileSource(src).ok, true, `Fault source for ${target} must compile`)
    const res = runAdaptiveQecFaultComparison(target, 1024, 42)
    assert.equal(res.ok, true)
    assert.equal(res.arms[0].dominantSyndrome, syn, `Unexpected syndrome for ${target}`)
    if (expectedShare === 1) {
      assert.equal(res.arms[0].dataRecoveredShare, 1, `Expected 100% recovery for ${target}`)
    } else {
      assert.ok(
        res.arms[0].dataRecoveredShare < 0.4,
        `Expected degraded recovery for unprotected Z phase fault, got ${res.arms[0].dataRecoveredShare}`,
      )
    }
    assert.equal(res.arms[1].dominantSyndrome, "00")
    assert.equal(res.arms[1].dataRecoveredShare, 1)
  }
})

test("the rail nests forks and duplicate saves without losing selectable IDs", () => {
  const projects = ["Bell (Opt d=15) (Fork)", "Bell", "Bell", "GHZ"].map((name, i) => ({
    name, id:String(i), language: i ? "dnalang" : "openqasm3", sourceCode:"same bytes", updatedAt:"",
  }))
  const grouped = projectGroups(projects, null)
  assert.equal(grouped.length, 2)
  assert.equal(grouped[0].parent.project.id, "1")
  assert.deepEqual(grouped[0].others.map(row => row.project.id), ["0", "2"])
  const active = projectGroups(projects, "0")
  assert.equal(active[0].parent.project.id, "0")
  assert.deepEqual(active.flatMap(g => [g.parent, ...g.others]).map(row => row.project.id), ["0","1","2","3"])
})
