// Regression & contract tests for the D1-D10 Quantum Agent Lab Workbench UI/UX overhaul:
// - D1/D6/D7/D9/D10: h-dvh resizable 3-pane desktop shell, mobile 4-tab bar, foldable 2-pane split, Radix tooltips, @vercel/analytics, Cmd+K Command Palette
// - D2: Balanced unified hunk & side-by-side diff (preventing 40-line all-red truncation on adaptive_qec.dna) + XSS-safe Markdown AST parser
// - D3/D4/D8: Zero user-facing TODO(owner) in BACKEND_ASSUMPTIONS, custom calibration overrides, surface-code p2 threshold scrubber across d=3,5,7, 32Q heavy-hex placement modes, canonical 4-class provenance
// - D5: Per-gene gate-cost extraction & 3-way (.dna <-> OpenQASM 3.0 <-> SVG Circuit) compiler lens
// - D7/QR: ISO-18004 QR matrix generator & RFC 8785 receipt permalink round-trip verification
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { BACKEND_ASSUMPTIONS } from "../lib/config/backend-assumptions.ts"
import { runDeterministicCopilotTurn } from "../lib/osiris/copilot-tools.ts"
import {
  buildBalancedUnifiedPreview,
  buildSideBySideRows,
  buildUnifiedDiffHunks,
} from "../lib/osiris/diff-hunks.ts"
import { isSafeHref, parseInlineSpans, parseMarkdownBlocks } from "../lib/osiris/markdown-blocks.ts"
import {
  buildQrMatrix,
  decodeCompactReceiptHash,
  decodeFullReceiptBundleHash,
  deriveCanonicalExecutionClass,
  encodeCompactReceiptHash,
  encodeFullReceiptBundleHash,
} from "../lib/osiris/qr-svg.ts"
import { ADAPTIVE_QEC_FILENAME, ADAPTIVE_QEC_SOURCE } from "../lib/quantum/adaptive-qec.ts"
import { opsFromGates } from "../lib/quantum/circuit-ops.ts"
import { computeDecisionMatrix, projectSurfaceCodeLogicalError } from "../lib/quantum/decision-matrix.ts"
import { compileSource, QUANTUM_TEMPLATES, simulateSource } from "../lib/quantum/engine.ts"
import { buildEvidenceReceiptV2, verifyEvidenceReceiptBundle } from "../lib/quantum/evidence-receipt.ts"
import { extractGeneCostSummaries } from "../lib/quantum/gene-costs.ts"
import { estimateRoutingSwapsWithPlacement, heavyHexPatch } from "../lib/quantum/routing.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

test("D2-DIFF-HUNKS: adaptive_qec.dna optimization patch preview surfaces BOTH removed and added lines (no all-red 40-line truncation)", () => {
  const turn = runDeterministicCopilotTurn({
    prompt: "Explain this circuit and optimize its gate depth",
    activeFile: ADAPTIVE_QEC_FILENAME,
    activeSource: ADAPTIVE_QEC_SOURCE,
  })
  assert.ok(turn.patch, "Expected GovernedCopilotPatch on adaptive_qec.dna")
  const preview = buildBalancedUnifiedPreview(ADAPTIVE_QEC_SOURCE, turn.patch.updatedContent, 28)
  assert.ok(preview.lines.length <= 28)
  const hasRemoved = preview.lines.some((l) => l.kind === "remove")
  const hasAdded = preview.lines.some((l) => l.kind === "add")
  assert.equal(hasRemoved, true, "Preview must include removed .dna context lines")
  assert.equal(hasAdded, true, "Preview must include added optimized circuit lines inside the preview budget")

  const split = buildSideBySideRows(ADAPTIVE_QEC_SOURCE, turn.patch.updatedContent)
  assert.ok(split.length > 0)
  assert.ok(split[0].left?.kind === "remove")
  assert.ok(split[0].right?.kind === "add")

  // Surgical single-line edit produces compact contextual unified hunk
  const edited = ADAPTIVE_QEC_SOURCE.replace("flip d;", "helix d;")
  const hunks = buildUnifiedDiffHunks(ADAPTIVE_QEC_SOURCE, edited, 2)
  assert.equal(hunks.length, 1)
  assert.match(hunks[0].header, /^@@ -\d+,\d+ \+\d+,\d+ @@$/)
})

test("D2-MARKDOWN-XSS: parseMarkdownBlocks structures headings, code blocks, lists, and tables while rejecting XSS schemes", () => {
  const md = [
    "### Circuit Analysis",
    "**Program:** `adaptive_qec.dna` ([Zenodo](https://zenodo.org/records/1) and [Evil](javascript:alert(1)))",
    "",
    "| Metric | Before | After |",
    "| --- | --- | --- |",
    "| Depth | 23 | 15 |",
    "",
    "```qasm",
    "OPENQASM 3.0;",
    "h q[0];",
    "```",
    "<script>alert('xss')</script>",
  ].join("\n")

  const blocks = parseMarkdownBlocks(md)
  assert.equal(blocks[0].kind, "heading")
  assert.equal(blocks[0].level, 3)
  assert.equal(blocks[1].kind, "paragraph")
  assert.equal(blocks[2].kind, "table")
  assert.equal(blocks[2].rows[0][2][0].text, "15")
  assert.equal(blocks[3].kind, "code")
  assert.equal(blocks[3].language, "qasm")

  // javascript:, data:, vbscript:, and protocol-relative // links are strictly rejected
  assert.equal(isSafeHref("https://www.quantumagentlab.com/verify"), true)
  assert.equal(isSafeHref("/verify"), true)
  assert.equal(isSafeHref("javascript:alert(1)"), false)
  assert.equal(isSafeHref("data:text/html,<script>alert(1)</script>"), false)
  assert.equal(isSafeHref("vbscript:msgbox(1)"), false)
  assert.equal(isSafeHref("//evil.example.com"), false)

  const spans = parseInlineSpans("[Click](javascript:alert(1))")
  assert.equal(spans.some((s) => s.kind === "link"), false)
})

test("D3-D4-MATRIX-CALIBRATION: zero TODO(owner) in BACKEND_ASSUMPTIONS, live p2 surface-code threshold crossing, and heavy-hex placement modes", () => {
  assert.doesNotMatch(BACKEND_ASSUMPTIONS.ownerReview, /TODO\(owner\)/i)
  assert.doesNotMatch(read("lib/config/backend-assumptions.ts"), /TODO\(owner\)/i)
  assert.doesNotMatch(read("components/workbench/decision-matrix.tsx"), /TODO\(owner\)/i)

  // Default Heron p2=0.006 >= p_th=0.0057 is above threshold; scrubbing p2=0.0020 crosses below threshold across d=3,5,7
  const above = projectSurfaceCodeLogicalError(0.006, 3)
  assert.equal(above.belowThreshold, false)
  const d3 = projectSurfaceCodeLogicalError(0.002, 3)
  const d5 = projectSurfaceCodeLogicalError(0.002, 5)
  const d7 = projectSurfaceCodeLogicalError(0.002, 7)
  assert.equal(d3.belowThreshold, true)
  assert.ok(d7.value < d5.value && d5.value < d3.value, "Higher code distance must suppress logical error below p_th")

  const overridden = computeDecisionMatrix({
    source: ADAPTIVE_QEC_SOURCE,
    shots: 512,
    seed: 42,
    overrides: { heronP2: 0.002, surfaceCodeDistance: 5, routingMode: "degree_centered" },
  })
  assert.equal(overridden.ok, true)
  const logicalRow = overridden.rows.find((r) => r.id === "logical_error_per_cycle")
  assert.equal(logicalRow.cells.heron_r2_heavy_hex.label, "MODELED")
  assert.match(logicalRow.metric, /d=5/)

  const compiled = compileSource(ADAPTIVE_QEC_SOURCE)
  const map = heavyHexPatch(3, 9)
  const hubRouting = estimateRoutingSwapsWithPlacement(opsFromGates(compiled.gates), compiled.numQubits, map, "degree_centered")
  assert.equal(hubRouting.ok, true)
  assert.equal(hubRouting.initialLayout.length, 5)
  assert.ok(Array.isArray(hubRouting.swapEdges))
})

test("D5-GENE-COSTS: extractGeneCostSummaries extracts all 8 AdaptiveQEC genes with per-call gate costs and call counts", () => {
  const compiled = compileSource(ADAPTIVE_QEC_SOURCE)
  assert.equal(compiled.ok, true)
  const genes = extractGeneCostSummaries(ADAPTIVE_QEC_SOURCE, compiled)
  assert.equal(genes.length, 8)
  const zcheck = genes.find((g) => g.name === "zcheck")
  assert.ok(zcheck)
  assert.equal(zcheck.invocations, 4)
  assert.match(zcheck.badgeText, /2×1Q/)
  assert.match(zcheck.badgeText, /1×2Q/)
  assert.match(zcheck.badgeText, /×4 calls/)

  const edge = genes.find((g) => g.name === "correct_edge")
  assert.ok(edge)
  assert.equal(edge.invocations, 2)
  assert.match(edge.badgeText, /1×CCX/)
})

test("D7-D8-QR-RECEIPT: ISO-18004 QR matrix generation, canonical 4-class provenance, and RFC 8785 permalink round-trip", () => {
  const bell = QUANTUM_TEMPLATES.find((t) => t.id === "bell-2q")
  const sim = simulateSource(bell.source, { shots: 1024, seed: 42 })
  assert.equal(sim.ok, true)
  const bundle = buildEvidenceReceiptV2(sim, {
    source: bell.source,
    templateId: "bell-2q",
    executionMode: "web-worker-ts",
    createdAt: "2026-11-30T00:00:00.000Z",
  })

  assert.equal(deriveCanonicalExecutionClass(bundle), "CLASSICAL_SIMULATOR")

  const compactHash = encodeCompactReceiptHash(bundle)
  const decodedCard = decodeCompactReceiptHash(compactHash)
  assert.ok(decodedCard)
  assert.equal(decodedCard.sha, bundle.receipt.receipt_sha256)
  assert.equal(decodedCard.cls, "CLASSICAL_SIMULATOR")

  const qrUrl = `https://www.quantumagentlab.com/verify#r=${compactHash}`
  const qr = buildQrMatrix(qrUrl)
  assert.ok(qr.length >= 21 && (qr.length - 17) % 4 === 0, "QR size must equal 4*V + 17")
  // Top-left, top-right, bottom-left 7x7 finder outer corners + mandatory dark module [size-8][8]
  assert.equal(qr[0][0], true)
  assert.equal(qr[0][6], true)
  assert.equal(qr[3][3], true)
  assert.equal(qr[0][qr.length - 1], true)
  assert.equal(qr[qr.length - 1][0], true)
  assert.equal(qr[qr.length - 8][8], true)

  const fullHash = encodeFullReceiptBundleHash(bundle)
  const fullJson = decodeFullReceiptBundleHash(fullHash)
  assert.ok(fullJson)
  const verified = verifyEvidenceReceiptBundle(fullJson)
  assert.equal(verified.dimensions.payload_integrity, "INTEGRITY_VERIFIED")
})

test("D1-D6-D9-D10-SHELL-CONTRACTS: h-dvh resizable shell, Analytics, Radix tooltips, Cmd+K palette, and mobile 4-tab bar are wired", () => {
  const layout = read("app/layout.tsx")
  assert.match(layout, /from "@vercel\/analytics\/react"/)
  assert.match(layout, /<Analytics \/>/)

  const nav = read("components/layout/osiris-top-nav.tsx")
  assert.match(nav, /TooltipContent/)
  assert.match(nav, /osiris:open-command-palette/)

  const wb = read("components/workbench/osiris-ide-workbench.tsx")
  assert.match(wb, /ResizablePanelGroup/)
  assert.match(wb, /DnaCodeEditor/)
  assert.match(wb, /WorkbenchCommandPalette/)
  assert.match(wb, /mobile-bottom-tabbar/)
  assert.match(wb, /CLASSICAL_SIMULATOR/)
  assert.match(wb, /SIMULATED · hardware=false/)
})
