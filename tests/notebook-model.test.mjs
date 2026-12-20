// Rules of the OSIRIS Notebook (lib/osiris/notebook-model.ts) and what the notebook page may contain.
// The journey against a running OSIRIS service is scripts/notebook-e2e.mjs; full browser journey is scripts/notebook-browser-acceptance.mjs.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { BELL_TEMPLATE, validPath } from "../lib/osiris/editor-model.ts"
import {
  MAX_CELLS, buildNotebookAssistContext, commit, compareCounts, deleteCell, describeCellExecutionKind, duplicateCell,
  editCell, history, insertCell, isRunnableDnaLang, moveCell, newNotebook, notebookPath, parseNotebook, parseNotebookAssistResponse,
  redo, runPlan, runsByCell, searchCells, serialize, undo,
} from "../lib/osiris/notebook-model.ts"

let n = 0
const ids = () => `c${++n}`

test("a new notebook holds a text cell and the supported Bell template, and round-trips", () => {
  const nb = newNotebook("Bell", BELL_TEMPLATE, ids)
  assert.deepEqual(nb.cells.map((c) => c.type), ["markdown", "dnalang"])
  assert.equal(nb.cells[1].source, BELL_TEMPLATE)
  const text = serialize(nb)
  const back = parseNotebook(text)
  assert.ok(back.ok); assert.deepEqual(back.notebook, nb); assert.equal(serialize(back.notebook), text)
})

test("the parser refuses what the OSIRIS service refuses", () => {
  const cell = (id, type, source = "") => ({ id, type, source })
  const wrap = (cells, over = {}) => JSON.stringify({ format: "osiris-notebook", version: 1, title: "t", cells, ...over })
  for (const bad of ["x", "{}", wrap([], { version: 2 }), wrap([cell("a", "python")]), wrap([cell("a", "markdown"), cell("a", "markdown")]), wrap([cell("bad id!", "markdown")]), wrap([{ id: "a", type: "markdown" }])]) {
    assert.equal(parseNotebook(bad).ok, false, bad)
  }
})

test("cell operations including duplicateCell are pure and undo/redo restores each step", () => {
  const nb0 = newNotebook("t", BELL_TEMPLATE, ids)
  let h = history(nb0)
  const { notebook: nb1, id } = insertCell(nb0, 1, "dnalang", ids)
  h = commit(h, nb1)
  h = commit(h, editCell(h.present, id, "organism X {}"))
  const { notebook: nbDup, id: dupId } = duplicateCell(h.present, id, ids)
  assert.notEqual(dupId, id)
  assert.equal(nbDup.cells[2].id, dupId)
  assert.equal(nbDup.cells[2].source, "organism X {}")
  h = commit(h, nbDup)
  assert.equal(h.present.cells.length, 4)
  h = undo(h); assert.equal(h.present.cells.length, 3)
  h = redo(h); assert.equal(h.present.cells.length, 4); assert.equal(h.present.cells[2].id, dupId)
  h = commit(h, deleteCell(h.present, dupId))
  h = commit(h, moveCell(h.present, id, -1))
  assert.equal(h.present.cells[0].id, id)
  assert.equal(nb0.cells.length, 2, "the original is unchanged")
  h = undo(h); assert.equal(h.present.cells[1].id, id)
  h = commit(h, deleteCell(h.present, id)); assert.equal(h.future.length, 0); assert.equal(h.present.cells.length, 2)
  assert.equal(moveCell(h.present, h.present.cells[0].id, -1), h.present, "moving past the top changes nothing")

  const full = { format: "osiris-notebook", version: 1, title: "full", cells: Array.from({ length: MAX_CELLS }, (_, i) => ({ id: `f${i}`, type: "markdown", source: "" })) }
  assert.equal(duplicateCell(full, "f0", ids).id, "")
  assert.equal(duplicateCell(nb0, "missing-id", ids).id, "")
})

test("run plans cover only DNA-Lang cells in order", () => {
  const nb = { format: "osiris-notebook", version: 1, title: "t", cells: [
    { id: "m1", type: "markdown", source: "" }, { id: "a", type: "dnalang", source: "" }, { id: "m2", type: "markdown", source: "" }, { id: "b", type: "dnalang", source: "" }] }
  assert.deepEqual(runPlan(nb, "all"), ["a", "b"])
  assert.deepEqual(runPlan(nb, "above", "m2"), ["a"])
  assert.deepEqual(runPlan(nb, "below", "m2"), ["b"])
  assert.deepEqual(runPlan(nb, "cell", "m1"), [])
  assert.deepEqual(runPlan(nb, "cell", "b"), ["b"])
})

test("only organism DSL declarations are eligible for notebook execution", () => {
  assert.equal(isRunnableDnaLang(BELL_TEMPLATE), true)
  assert.equal(isRunnableDnaLang(" \n// Bell experiment\n/* governed example */\norganism Bell {\n}"), true)
  assert.equal(isRunnableDnaLang("organism Bell {"), true, "syntax errors still reach the compiler")
  assert.equal(describeCellExecutionKind({ id: "c1", type: "dnalang", source: BELL_TEMPLATE }), "executable")
  assert.equal(describeCellExecutionKind({ id: "c2", type: "markdown", source: "# Notes" }), "markdown")
  for (const template of [
    "SEQUENCE: ATGCGATCGATC",
    "CCCE.report_metrics(cycle=1764)",
    "from dna_lang.pharma import MolecularDock",
    "-- genomic query\nSELECT * FROM variants",
    "// organism Fake {}\nCCCE.report_metrics(cycle=1)",
    "/* organism Fake {} */\nSELECT * FROM variants",
    "const example = 'organism Fake {}'",
    "organism",
  ]) {
    assert.equal(isRunnableDnaLang(template), false, template)
    assert.equal(describeCellExecutionKind({ id: "t", type: "dnalang", source: template }), "template", template)
  }
})

test("buildNotebookAssistContext embeds notebook outline, selected cells, and highlighted text within API bounds", () => {
  const nb = {
    format: "osiris-notebook",
    version: 1,
    title: "GHZ Study",
    cells: [
      { id: "m1", type: "markdown", source: "# Hypothesis\nExtend Bell pair to 3 qubits." },
      { id: "c1", type: "dnalang", source: BELL_TEMPLATE },
      { id: "t1", type: "dnalang", source: "SEQUENCE: ATGC" },
    ],
  }
  const ctx = buildNotebookAssistContext(nb, "c1", {
    selectedCellIds: ["m1", "t1"],
    highlightedText: "bond a, b;",
    instruction: "Add qubit c entangled with b.",
    lastOutcomeSummary: 'run r1 succeeded ({"00":1005,"11":995})',
  })
  assert.equal(ctx.effectiveSelection, "bond a, b;")
  assert.match(ctx.contextSummary, /Notebook "GHZ Study"/)
  assert.match(ctx.contextSummary, /\[1 SELECTED markdown\] Hypothesis/)
  assert.doesNotMatch(ctx.contextSummary, /# Hypothesis/, "Markdown # headings are stripped so local models do not echo # comments")
  assert.match(ctx.contextSummary, /\[2 TARGET dnalang\] \(active target cell/)
  assert.doesNotMatch(ctx.contextSummary, /The smallest organism/, "Target cell first line is not echoed inside context outline")
  assert.match(ctx.contextSummary, /Context from cell t1/)
  assert.match(ctx.composedInstruction, /^\[Notebook context — surrounding read-only reference; DNA-Lang comments use \/\/, never #\]/)
  assert.match(ctx.composedInstruction, /Requested edit to the Program above: Add qubit c entangled with b\.$/)
  assert.ok(ctx.composedInstruction.length <= 2000)
  assert.ok(ctx.compositeSource.includes(BELL_TEMPLATE) && ctx.compositeSource.includes("Hypothesis"))

  const isolated = buildNotebookAssistContext(nb, "c1", {
    includeNotebookContext: false,
    instruction: "Keep isolated",
  })
  assert.equal(isolated.contextSummary, "")
  assert.equal(isolated.composedInstruction, "Keep isolated")
  assert.equal(isolated.compositeSource, BELL_TEMPLATE)
})

test("notebook names map to safe project paths", () => {
  assert.equal(notebookPath("Bell State Benchmark"), "notebooks/bell-state-benchmark.dnanb")
  assert.equal(notebookPath("x.dnanb"), "notebooks/x.dnanb")
  assert.equal(notebookPath("   "), null)
  const p = notebookPath("../../etc"); assert.ok(p === null || (p.startsWith("notebooks/") && p.split("/").length === 2 && !p.includes("/..")), p)
})

test("receipted runs are grouped by cell; non-notebook runs are ignored", () => {
  const runs = [
    { run_id: "r1", ts: "t1", kind: "slice.run", receipt_hash: "h1", counts: { "00": 5, "11": 5 }, shots: 10, source_binding: { cell_id: "a", revision: 1, cell_source_sha256: "sha256:x" } },
    { run_id: "r2", ts: "t2", kind: "slice.run", receipt_hash: "h2", counts: null, shots: 10, source_binding: { file_id: "f" } },
    { run_id: "r3", ts: "t3", kind: "slice.run", receipt_hash: "h3", counts: { "00": 10 }, shots: 10, source_binding: { cell_id: "a", revision: 2, cell_source_sha256: "sha256:y" } },
  ]
  const by = runsByCell(runs)
  assert.deepEqual([...by.keys()], ["a"]); assert.deepEqual(by.get("a").map((r) => r.revision), [1, 2])
  const cmp = compareCounts(by.get("a")[0].counts, by.get("a")[1].counts)
  assert.equal(cmp.tvd, 0.5); assert.deepEqual(cmp.rows.map((r) => r.outcome), ["00", "11"])
})

test("notebook paths satisfy the editor's own path rule", () => {
  for (const name of ["Bell State Benchmark", "a.b_c-d", "x".repeat(200), "ünïcode name"]) {
    const p = notebookPath(name); if (p !== null) assert.ok(validPath(p), p)
  }
})

test("search finds cells by source text", () => {
  const nb = newNotebook("Bell", BELL_TEMPLATE, ids)
  assert.deepEqual(searchCells(nb, "BELL_PAIR"), [nb.cells[1].id])
  assert.deepEqual(searchCells(nb, ""), [])
})

test("the notebook page shows no invented metrics and runs only through OSIRIS", () => {
  const src = readFileSync(new URL("../app/dna-notebook/page.tsx", import.meta.url), "utf8")
  for (const banned of [/consciousness/i, /\bphi\b\s*[:=]/i, /lambda\s*:/i, /Math\.random/, /coherence/i, /fidelity\s*[:=]/i, /ibm_/i, /useChat/]) {
    assert.doesNotMatch(src, banned, String(banned))
  }
  assert.match(src, /api\("notebook\.run"/)
  assert.match(src, /do not establish state fidelity/)
})

test("the page separates compilation, execution and correctness, distinguishes cell kinds, and never claims correctness", () => {
  const src = readFileSync(new URL("../app/dna-notebook/page.tsx", import.meta.url), "utf8")
  assert.match(src, /<dt className="text-muted-foreground">Compiled<\/dt>/)
  assert.match(src, /<dt className="text-muted-foreground">Executed<\/dt>/)
  assert.match(src, /Correct\?<\/dt><dd>Not assessed\./)
  for (const claim of [/>\s*Verified\s*</i, /high[- ]fidelity/i, /\bis correct\b/i, /✓ correct/i]) assert.doesNotMatch(src, claim, String(claim))
  assert.match(src, /Result from an older version of this cell/)
  assert.match(src, /api\("files\.rename"/)
  assert.match(src, /no compile or run request was made for it/)
  assert.match(src, /Executable · organism DSL/)
  assert.match(src, /Template \(not executable\)/)
  assert.match(src, /Markdown \(not executable\)/)
  assert.match(src, /title="Duplicate cell"/)
  assert.match(src, /buildNotebookAssistContext/)
})

test("template cells are gated before compile and run requests", () => {
  const src = readFileSync(new URL("../app/dna-notebook/page.tsx", import.meta.url), "utf8")
  const compileStart = src.indexOf("const compileCell = async")
  const runStart = src.indexOf("const runCells = async")
  const runEnd = src.indexOf("// ── AURA assistance", runStart)
  const compile = src.slice(compileStart, runStart)
  const run = src.slice(runStart, runEnd)
  assert.ok(compile.indexOf("if (!isRunnableDnaLang(cell.source))") < compile.indexOf('api("compile"'))
  assert.ok(run.indexOf("if (!executable.length)") < run.indexOf('api("notebook.run"'))
  assert.match(run, /Cell \$\{cell\.id\} is a template; no compile or run request was made for it\./)
})

test("recovered runs keep their seed", () => {
  const by = runsByCell([{ run_id: "r", ts: "t", kind: "k", receipt_hash: "h", counts: { "0": 1 }, shots: 1, seed: 7, source_binding: { cell_id: "a", revision: 1 } }])
  assert.equal(by.get("a")[0].seed, 7)
})

test("import refuses malformed notebooks with a reason, and accepts a round-trip of an export", () => {
  const good = newNotebook("imp", BELL_TEMPLATE, () => `c${++n}`)
  const back = parseNotebook(serialize(good))
  assert.equal(back.ok, true); assert.deepEqual(back.notebook, good)
  const cell = (o) => JSON.stringify({ format: good.format, version: good.version, title: "t", cells: [o] })
  const bad = {
    "not JSON": "{oops",
    "a JSON array": "[]",
    "wrong format": JSON.stringify({ ...JSON.parse(serialize(good)), format: "jupyter" }),
    "wrong version": JSON.stringify({ ...JSON.parse(serialize(good)), version: 2 }),
    "python cell": cell({ id: "p", type: "python", source: "import os" }),
    "qiskit cell": cell({ id: "q", type: "qiskit", source: "" }),
    "openqasm cell": cell({ id: "o", type: "openqasm", source: "" }),
    "bad cell id": cell({ id: "../x", type: "dnalang", source: "" }),
    "missing source": cell({ id: "a", type: "dnalang" }),
    "too many cells": JSON.stringify({ format: good.format, version: good.version, title: "t", cells: Array.from({ length: 201 }, (_, i) => ({ id: `c${i}`, type: "markdown", source: "" })) }),
    "duplicate ids": JSON.stringify({ format: good.format, version: good.version, title: "t", cells: [{ id: "a", type: "markdown", source: "" }, { id: "a", type: "markdown", source: "" }] }),
  }
  for (const [why, text] of Object.entries(bad)) {
    const r = parseNotebook(text)
    assert.equal(r.ok, false, why); assert.ok(r.error.length > 10, why)
  }
})

test("duplicate and import create a new file and never write to the original", () => {
  const src = readFileSync(new URL("../app/dna-notebook/page.tsx", import.meta.url), "utf8")
  const body = (name) => src.slice(src.indexOf(`const ${name} = async`), src.indexOf("\n  }\n", src.indexOf(`const ${name} = async`)))
  for (const name of ["duplicate", "importNotebook"]) {
    assert.match(body(name), /createNotebook\(/, name)
    assert.doesNotMatch(body(name), /files\.(save|delete|rename)|api\(/, name)
  }
  assert.match(body("importNotebook"), /if \(!parsed\.ok\)[^\n]*return/)
})

test("code cells show the source text, coloured, never the highlighter's markup", async () => {
  const { highlightDnaLang } = await import("../lib/osiris/highlight.ts")
  const { spanTokens } = await import("../lib/osiris/notebook-model.ts")
  const palette = { word: (w) => (w === "organism" || w === "gene" ? "text-primary font-medium" : undefined), string: "text-chart-5", comment: "text-muted-foreground italic", number: "text-chart-4" }
  for (const src of [BELL_TEMPLATE, 'organism X { meta { a: "<b>&\'x\'</b>" } } // <span class="evil">', "a < b && c > d \"q\" 1e3 /* x"]) {
    const toks = spanTokens(highlightDnaLang(src, palette))
    assert.equal(toks.map((t) => t.text).join(""), src)
    assert.ok(toks.some((t) => t.className), "something is coloured")
    assert.ok(toks.every((t) => !/<span|class=/.test(t.className ?? "")))
  }
  const page = readFileSync(new URL("../app/dna-notebook/page.tsx", import.meta.url), "utf8")
  assert.doesNotMatch(page, /\{paint\(value\)\}/, "the overlay must not render the HTML string as text")
  assert.match(page, /spanTokens\(paint\(value\)\)/)
})

test("each form control in the notebook toolbar and sidebar has its own accessible name", () => {
  const page = readFileSync(new URL("../app/dna-notebook/page.tsx", import.meta.url), "utf8")
  const labels = [...page.matchAll(/aria-label="([^"{}]+)"/g)].map((m) => m[1])
  const dupes = labels.filter((l, i) => labels.indexOf(l) !== i)
  assert.deepEqual([...new Set(dupes)], [])
})

test("the notebook's sticky bars are offset by the site header's measured height", () => {
  const page = readFileSync(new URL("../app/dna-notebook/page.tsx", import.meta.url), "utf8")
  assert.match(page, /header\[role="banner"\]/)
  assert.doesNotMatch(page, /sticky top-0 z-20|sticky top-\[49px\]/)
})

test("saves are queued, and a run that cannot save says so on the cell", () => {
  const page = readFileSync(new URL("../app/dna-notebook/page.tsx", import.meta.url), "utf8")
  assert.match(page, /saveChain\.current\.then\(\(\) => saveNow\(/)
  assert.match(page, /openRef\.current = \{ file, storedText: sent \}/)
  assert.match(page, /Nothing ran: the notebook could not be saved first \(see the save state at the top\)/)
})

test("banner actions wrap on narrow screens (conflict and draft banners)", () => {
  const page = readFileSync(new URL("../app/dna-notebook/page.tsx", import.meta.url), "utf8")
  assert.doesNotMatch(page, /<div className="mt-2 flex gap-2">/)
  assert.equal([...page.matchAll(/<div className="mt-2 flex flex-wrap gap-2">/g)].length, 2)
})

test("run path: one activation, one visible outcome; no second concurrent run; truthful pending and unknown states", () => {
  const page = readFileSync(new URL("../app/dna-notebook/page.tsx", import.meta.url), "utf8")
  const body = page.slice(page.indexOf("const runCells = async"), page.indexOf("// ── AURA assistance"))
  assert.match(body, /if \(runningRef\.current\) \{[\s\S]*?setRunNotice\("A run is already in progress\. This one was not started\."\)[\s\S]*?return/)
  assert.ok(body.indexOf("runningRef.current = true") < body.indexOf("await save()"), "the guard is taken before the save")
  assert.ok(body.indexOf('phase: "saving"') < body.indexOf("await save()"))
  assert.match(body, /phase: "submitted"/)
  assert.match(body, /res\.kind === "NETWORK" \|\| res\.kind === "TIMEOUT"[\s\S]*?phase: "unknown"[\s\S]*?may or may not have happened/)
  assert.match(body, /finally \{\s*runningRef\.current = false; setBusy\(null\)/)
  assert.doesNotMatch(page, /["'`>]\s*Queued|queue position|position in (the )?queue/i)
  assert.match(page, /api\("files\.save", [^\n]*SAVE_TIMEOUT_MS\)/)
  assert.match(page, /api\("notebook\.run", [^\n]*RUN_TIMEOUT_MS\)/)
  assert.doesNotMatch(page, /disabled=\{busy === "run"\} onClick=\{\(\) => void runCells/)
  assert.match(page, /setRefusedFor\((ids|runIds)\)/)
  assert.match(page, /Not started: another run is in progress\. Run this cell again when it finishes\./)
  for (const via of ['"key"', '"click"', '"above"', '"below"', '"run-all"']) assert.ok(body.length && page.includes(`, ${via})`), via)
})

test("disconnection says which hop failed", () => {
  const page = readFileSync(new URL("../app/dna-notebook/page.tsx", import.meta.url), "utf8")
  assert.match(page, /cannot reach the notebook's web server\. Quantum Agent Lab itself may be fine\./)
  assert.match(page, /The notebook's web server answered, but the Quantum Agent Lab service behind it did not\./)
  assert.doesNotMatch(page, /The notebook needs the local Quantum Agent Lab service, and it did not answer\./)
})

test("the run trace never records cell text or credentials", () => {
  const page = readFileSync(new URL("../app/dna-notebook/page.tsx", import.meta.url), "utf8")
  for (const m of page.matchAll(/trace\("[^"]+", \{([^}]*)\}\)/g)) assert.doesNotMatch(m[1], /source|content|token|code|email|cookie/i, m[1])
})

test("parseNotebookAssistResponse validates structured proposals and never fabricates code from plain text", () => {
  const updatedSource = "// Bell pair circuit\n" + BELL_TEMPLATE
  // 1. Valid compiling proposal
  const valid = parseNotebookAssistResponse({
    action: "propose_change",
    targetCellId: "c_bell_1",
    baseText: BELL_TEMPLATE,
    instruction: "Add a top comment naming the circuit.",
    usedNotebookContext: true,
    apiResult: {
      ok: true,
      result: {
        status: "ANSWERED",
        action: "propose_change",
        text: "Added a comment naming the Bell pair circuit.\n```dnalang\n" + updatedSource + "```",
        proposed_source: updatedSource,
        proposal_compiles: true,
        proposal_diagnostics: [],
        route: { runtime: "ollama", resolved_model: "gemma3:4b", left_device: false },
      },
    },
  })
  assert.equal(valid.failure, null)
  assert.ok(valid.proposal)
  assert.equal(valid.proposal.targetCellId, "c_bell_1")
  assert.equal(valid.proposal.intendedChange, "Added a comment naming the Bell pair circuit.")
  assert.equal(valid.proposal.proposedText, updatedSource)
  assert.equal(valid.proposal.compiles, true)
  assert.deepEqual(valid.proposal.diagnostics, [])
  assert.equal(valid.proposal.model, "gemma3:4b")
  assert.equal(valid.proposal.leftDevice, false)

  // 2. Valid non-compiling proposal retains compiler diagnostics
  const rejected = parseNotebookAssistResponse({
    action: "propose_change",
    targetCellId: "c_bell_1",
    baseText: BELL_TEMPLATE,
    instruction: "Add unknown gate.",
    usedNotebookContext: false,
    apiResult: {
      ok: true,
      result: {
        status: "ANSWERED",
        action: "propose_change",
        text: "Added teleport gate.",
        proposed_source: "organism Broken {\n  genome { X() @ [0]; }\n}\n",
        proposal_compiles: false,
        proposal_diagnostics: [{ stage: "check", severity: "error", message: "unknown gene X", line: 2, column: 12 }],
        route: { runtime: "ollama", resolved_model: "gemma3:4b", left_device: false },
      },
    },
  })
  assert.equal(rejected.failure, null)
  assert.ok(rejected.proposal)
  assert.equal(rejected.proposal.compiles, false)
  assert.equal(rejected.proposal.diagnostics.length, 1)
  assert.equal(rejected.proposal.diagnostics[0].message, "unknown gene X")

  // 3. Malformed proposal (non-organism code or missing compiler check) is refused
  const malformed = parseNotebookAssistResponse({
    action: "propose_change",
    targetCellId: "c_bell_1",
    baseText: BELL_TEMPLATE,
    instruction: "Add a top comment.",
    usedNotebookContext: true,
    apiResult: {
      ok: true,
      result: {
        status: "ANSWERED",
        action: "propose_change",
        text: "Updated code.",
        proposed_source: "# invalid python comment\nprint('hello')\n",
        proposal_compiles: false,
        proposal_diagnostics: [],
        route: { runtime: "ollama", resolved_model: "gemma3:4b", left_device: false },
      },
    },
  })
  assert.equal(malformed.proposal, null)
  assert.equal(malformed.failure?.kind, "malformed_proposal")
  assert.equal(malformed.failure?.canRetryCellOnly, true)

  // 4. Plain-text conversational answer is NEVER converted into a fabricated proposal
  const plainText = parseNotebookAssistResponse({
    action: "propose_change",
    targetCellId: "c_bell_1",
    baseText: BELL_TEMPLATE,
    instruction: "Add a top comment.",
    usedNotebookContext: true,
    apiResult: {
      ok: true,
      result: {
        status: "ANSWERED",
        action: "propose_change",
        text: "You can add `// Bell circuit` above `organism BellPair` to label the circuit.",
        proposed_source: null,
        proposal_compiles: null,
        proposal_diagnostics: null,
        route: { runtime: "ollama", resolved_model: "gemma3:4b", left_device: false },
      },
    },
  })
  assert.equal(plainText.proposal, null)
  assert.equal(plainText.failure?.kind, "plain_text_only")
  assert.equal(plainText.failure?.canRetryCellOnly, true)
  assert.match(plainText.text ?? "", /You can add/)

  // 5. Empty response is refused explicitly
  const empty = parseNotebookAssistResponse({
    action: "propose_change",
    targetCellId: "c_bell_1",
    baseText: BELL_TEMPLATE,
    instruction: "Add a top comment.",
    usedNotebookContext: true,
    apiResult: {
      ok: true,
      result: {
        status: "ANSWERED",
        action: "propose_change",
        text: "   ",
        proposed_source: null,
        proposal_compiles: null,
        route: { runtime: "ollama", resolved_model: "gemma3:4b", left_device: false },
      },
    },
  })
  assert.equal(empty.proposal, null)
  assert.equal(empty.failure?.kind, "empty_response")
  assert.equal(empty.text, null)

  // 6. Unchanged source is refused explicitly
  const unchanged = parseNotebookAssistResponse({
    action: "propose_change",
    targetCellId: "c_bell_1",
    baseText: BELL_TEMPLATE,
    instruction: "Add a top comment.",
    usedNotebookContext: false,
    apiResult: {
      ok: true,
      result: {
        status: "ANSWERED",
        action: "propose_change",
        text: "Kept as is.",
        proposed_source: BELL_TEMPLATE,
        proposal_compiles: true,
        proposal_diagnostics: [],
        route: { runtime: "ollama", resolved_model: "gemma3:4b", left_device: false },
      },
    },
  })
  assert.equal(unchanged.proposal, null)
  assert.equal(unchanged.failure?.kind, "unchanged_source")
  assert.equal(unchanged.failure?.canRetryCellOnly, false)

  // 7. Model timeout produces explicit failure + recovery guidance
  const timedOut = parseNotebookAssistResponse({
    action: "propose_change",
    targetCellId: "c_bell_1",
    baseText: BELL_TEMPLATE,
    instruction: "Add a top comment.",
    usedNotebookContext: true,
    apiResult: {
      ok: false,
      status: 0,
      kind: "TIMEOUT",
      error: "No answer from the notebook's web server within 120 s.",
    },
  })
  assert.equal(timedOut.proposal, null)
  assert.equal(timedOut.failure?.kind, "timeout")
  assert.equal(timedOut.failure?.canRetryCellOnly, true)

  // 8. NO_MODEL preserves exact status message for offline/no-model mode
  const noModel = parseNotebookAssistResponse({
    action: "propose_change",
    targetCellId: "c_bell_1",
    baseText: BELL_TEMPLATE,
    instruction: "Add a top comment.",
    usedNotebookContext: true,
    apiResult: { ok: true, result: { status: "NO_MODEL", route: null } },
  })
  assert.equal(noModel.proposal, null)
  assert.equal(noModel.failure?.kind, "no_model")
  assert.match(noModel.status ?? "", /No model is available/)

  // 9. Page wires ASSIST_TIMEOUT_MS, parseNotebookAssistResponse, and recovery button
  const page = readFileSync(new URL("../app/dna-notebook/page.tsx", import.meta.url), "utf8")
  assert.match(page, /ASSIST_TIMEOUT_MS/)
  assert.match(page, /parseNotebookAssistResponse\(/)
  assert.match(page, /Retry on active cell only/)
})

test("the run trace keeps only allow-listed fields, and an error is recorded by type, not message", () => {
  const page = readFileSync(new URL("../app/dna-notebook/page.tsx", import.meta.url), "utf8")
  const allow = page.match(/const TRACE_FIELDS = new Set\(\[([^\]]*)\]\)/)
  assert.ok(allow, "trace() must filter through TRACE_FIELDS")
  const fields = [...allow[1].matchAll(/"([^"]+)"/g)].map((m) => m[1])
  for (const bad of ["message", "source", "content", "text", "token", "code", "email"]) assert.ok(!fields.includes(bad), bad)
  assert.match(page, /Object\.entries\(data\)\.filter\(\(\[key\]\) => TRACE_FIELDS\.has\(key\)\)/)
  // every field a trace() call passes is on the list, so filtering drops nothing the page relies on
  for (const m of page.matchAll(/trace\("[^"]+", \{([^}]*)\}\)/g))
    for (const part of m[1].split(",")) {
      const key = part.trim().match(/^([A-Za-z_]\w*)/)
      if (key) assert.ok(fields.includes(key[1]), `trace field ${key[1]} is not allow-listed`)
    }
})
