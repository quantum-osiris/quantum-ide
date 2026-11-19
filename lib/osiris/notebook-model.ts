/** OSIRIS Notebook: the `*.dnanb` file format (version 1) and the pure rules of the notebook page.
 *
 *  A notebook is an ordinary project file in the editor store, so saving, revisions, conflicts and
 *  ownership are the store's (the same row level security as every other file). Running a cell asks
 *  OSIRIS to read that cell from a *stored* revision (POST /api/v1/notebook/run, IDE API 1.4.0); the
 *  receipt names the notebook, its revision and digest, the cell id and the cell's source digest.
 *  The format must stay in step with osiris-cli osiris_cli/notebook_format.py.
 */
// No imports: Node runs this file directly in tests (type stripping needs explicit extensions).
// validPath is the same rule as editor-model.ts validPath (tests/notebook-model.test.mjs checks both agree).
const SEGMENT = "[A-Za-z0-9_][A-Za-z0-9_.-]*"
const PATH = new RegExp(`^${SEGMENT}(/${SEGMENT})*$`)
function validPath(path: unknown): path is string {
  return typeof path === "string" && path.length > 0 && path.length <= 200 && PATH.test(path) && !path.includes("..")
}

export const NOTEBOOK_FORMAT = "osiris-notebook"
export const NOTEBOOK_VERSION = 1
export const NOTEBOOK_EXT = ".dnanb"
export const MAX_CELLS = 200
export const CELL_TYPES = ["dnalang", "markdown"] as const
export type CellType = (typeof CELL_TYPES)[number]
export type CellExecutionKind = "executable" | "template" | "markdown"
const CELL_ID = /^[A-Za-z0-9_-]{1,40}$/

export interface Cell { id: string; type: CellType; source: string }
export interface Notebook { format: typeof NOTEBOOK_FORMAT; version: typeof NOTEBOOK_VERSION; title: string; cells: Cell[] }

/** Only organism declarations are executable by the configured notebook adapter. */
export function isRunnableDnaLang(source: string): boolean {
  let rest = source.trimStart()
  while (rest.startsWith("//") || rest.startsWith("/*")) {
    if (rest.startsWith("//")) {
      const newline = rest.indexOf("\n")
      if (newline < 0) return false
      rest = rest.slice(newline + 1).trimStart()
    } else {
      const close = rest.indexOf("*/", 2)
      if (close < 0) return false
      rest = rest.slice(close + 2).trimStart()
    }
  }
  return /^organism\s+[A-Za-z_][A-Za-z0-9_]*\s*\{/.test(rest)
}

/** Classify whether a cell is an executable organism DSL cell, a non-executable code template, or Markdown text. */
export function describeCellExecutionKind(cell: Cell): CellExecutionKind {
  if (cell.type === "markdown") return "markdown"
  return isRunnableDnaLang(cell.source) ? "executable" : "template"
}

export function newNotebook(title: string, firstCode: string, makeId: () => string = randomId): Notebook {
  return {
    format: NOTEBOOK_FORMAT, version: NOTEBOOK_VERSION, title,
    cells: [
      { id: makeId(), type: "markdown", source: `# ${title}\n\nA Bell pair, compiled by dnalang and run on the noiseless Aer simulator.` },
      { id: makeId(), type: "dnalang", source: firstCode },
    ],
  }
}

/** Stable text form: fixed key order, two-space indent, trailing newline. Saving the same notebook twice gives the same bytes. */
export function serialize(nb: Notebook): string {
  return JSON.stringify({ format: nb.format, version: nb.version, title: nb.title, cells: nb.cells.map((c) => ({ id: c.id, type: c.type, source: c.source })) }, null, 2) + "\n"
}

export type ParseResult = { ok: true; notebook: Notebook } | { ok: false; error: string }

export function parseNotebook(text: string): ParseResult {
  let v: unknown
  try { v = JSON.parse(text) } catch { return { ok: false, error: "not an OSIRIS notebook: content is not JSON" } }
  const o = v as Record<string, unknown>
  if (!o || typeof o !== "object" || Array.isArray(o) || o.format !== NOTEBOOK_FORMAT) return { ok: false, error: `not an OSIRIS notebook: format must be "${NOTEBOOK_FORMAT}"` }
  if (o.version !== NOTEBOOK_VERSION) return { ok: false, error: `unsupported notebook version ${JSON.stringify(o.version)}` }
  if (!Array.isArray(o.cells) || o.cells.length > MAX_CELLS) return { ok: false, error: `cells must be a list of at most ${MAX_CELLS}` }
  const seen = new Set<string>()
  const cells: Cell[] = []
  for (const raw of o.cells as Record<string, unknown>[]) {
    if (!raw || typeof raw.id !== "string" || !CELL_ID.test(raw.id)) return { ok: false, error: "every cell needs an id of 1-40 letters, digits, '_' or '-'" }
    if (seen.has(raw.id)) return { ok: false, error: `duplicate cell id "${raw.id}"` }
    seen.add(raw.id)
    if (!CELL_TYPES.includes(raw.type as CellType)) return { ok: false, error: `cell ${raw.id}: unsupported cell type ${JSON.stringify(raw.type)} (must be dnalang or markdown)` }
    if (typeof raw.source !== "string") return { ok: false, error: `cell ${raw.id}: source must be text` }
    cells.push({ id: raw.id, type: raw.type as CellType, source: raw.source })
  }
  return { ok: true, notebook: { format: NOTEBOOK_FORMAT, version: NOTEBOOK_VERSION, title: typeof o.title === "string" ? o.title : "Untitled", cells } }
}

export function randomId(): string {
  const bytes = new Uint8Array(6)
  globalThis.crypto.getRandomValues(bytes)
  return "c" + [...bytes].map((b) => b.toString(36).padStart(2, "0")).join("").slice(0, 10)
}

/** Notebook name -> project path. Null if the name has nothing usable. */
export function notebookPath(name: string): string | null {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80)
  if (!slug) return null
  const path = `notebooks/${slug.endsWith(NOTEBOOK_EXT) ? slug : slug + NOTEBOOK_EXT}`
  return validPath(path) ? path : null
}
export const isNotebookPath = (path: string) => path.endsWith(NOTEBOOK_EXT)

// ── cell operations (pure: each returns a new notebook) ──
export function insertCell(nb: Notebook, index: number, type: CellType, makeId: () => string = randomId): { notebook: Notebook; id: string } {
  if (nb.cells.length >= MAX_CELLS) return { notebook: nb, id: "" }
  let id = makeId()
  while (nb.cells.some((c) => c.id === id)) id = makeId()
  const cells = [...nb.cells]
  cells.splice(Math.max(0, Math.min(index, cells.length)), 0, { id, type, source: "" })
  return { notebook: { ...nb, cells }, id }
}

export function duplicateCell(nb: Notebook, id: string, makeId: () => string = randomId): { notebook: Notebook; id: string } {
  if (nb.cells.length >= MAX_CELLS) return { notebook: nb, id: "" }
  const idx = nb.cells.findIndex((c) => c.id === id)
  if (idx < 0) return { notebook: nb, id: "" }
  let copyId = makeId()
  while (nb.cells.some((c) => c.id === copyId)) copyId = makeId()
  const srcCell = nb.cells[idx]
  const cells = [...nb.cells]
  cells.splice(idx + 1, 0, { id: copyId, type: srcCell.type, source: srcCell.source })
  return { notebook: { ...nb, cells }, id: copyId }
}

export const deleteCell = (nb: Notebook, id: string): Notebook => ({ ...nb, cells: nb.cells.filter((c) => c.id !== id) })
export const editCell = (nb: Notebook, id: string, source: string): Notebook => ({ ...nb, cells: nb.cells.map((c) => (c.id === id ? { ...c, source } : c)) })
export const setCellType = (nb: Notebook, id: string, type: CellType): Notebook => ({ ...nb, cells: nb.cells.map((c) => (c.id === id ? { ...c, type } : c)) })
export function moveCell(nb: Notebook, id: string, delta: number): Notebook {
  const i = nb.cells.findIndex((c) => c.id === id), j = i + delta
  if (i < 0 || j < 0 || j >= nb.cells.length) return nb
  const cells = [...nb.cells];[cells[i], cells[j]] = [cells[j], cells[i]]
  return { ...nb, cells }
}

/** Which DNA-Lang cells a run command covers, in notebook order. */
export function runPlan(nb: Notebook, mode: "cell" | "above" | "below" | "all", fromId?: string): string[] {
  const code = (cs: Cell[]) => cs.filter((c) => c.type === "dnalang").map((c) => c.id)
  if (mode === "all") return code(nb.cells)
  const i = nb.cells.findIndex((c) => c.id === fromId)
  if (i < 0) return []
  if (mode === "cell") return nb.cells[i].type === "dnalang" ? [nb.cells[i].id] : []
  return code(mode === "above" ? nb.cells.slice(0, i) : nb.cells.slice(i))
}

// ── undo / redo ──
export interface History { past: Notebook[]; present: Notebook; future: Notebook[] }
export const HISTORY_LIMIT = 100
export const history = (nb: Notebook): History => ({ past: [], present: nb, future: [] })
export function commit(h: History, next: Notebook): History {
  if (next === h.present) return h
  return { past: [...h.past, h.present].slice(-HISTORY_LIMIT), present: next, future: [] }
}
export const undo = (h: History): History => (h.past.length ? { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] } : h)
export const redo = (h: History): History => (h.future.length ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) } : h)

// ── receipted runs, grouped by cell ──
export interface CellRun { runId: string; ts: string; revision: number; cellId: string; cellSourceSha256: string; receiptHash: string; counts: Record<string, number> | null; shots: number | null; seed: number | null; kind: string }

export function runsByCell(runs: unknown): Map<string, CellRun[]> {
  const out = new Map<string, CellRun[]>()
  if (!Array.isArray(runs)) return out
  for (const r of runs as Record<string, unknown>[]) {
    const b = (r?.source_binding ?? {}) as Record<string, unknown>
    if (typeof b.cell_id !== "string") continue
    const run: CellRun = {
      runId: String(r.run_id), ts: String(r.ts), revision: Number(b.revision), cellId: b.cell_id,
      cellSourceSha256: String(b.cell_source_sha256 ?? ""), receiptHash: String(r.receipt_hash ?? ""),
      counts: r.counts && typeof r.counts === "object" ? (r.counts as Record<string, number>) : null,
      shots: typeof r.shots === "number" ? r.shots : null, seed: typeof r.seed === "number" ? r.seed : null, kind: String(r.kind ?? ""),
    }
    out.set(run.cellId, [...(out.get(run.cellId) ?? []), run])
  }
  return out
}

/** Side-by-side comparison of two count tables: every outcome either run produced, with shares. */
export function compareCounts(a: Record<string, number>, b: Record<string, number>) {
  const ta = Object.values(a).reduce((s, n) => s + n, 0) || 1, tb = Object.values(b).reduce((s, n) => s + n, 0) || 1
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()
  const rows = keys.map((k) => ({ outcome: k, a: (a[k] ?? 0) / ta, b: (b[k] ?? 0) / tb }))
  const tvd = rows.reduce((s, r) => s + Math.abs(r.a - r.b), 0) / 2
  return { rows, tvd }
}

/** Case-insensitive search over cell sources; returns matching cell ids. */
export function searchCells(nb: Notebook, query: string): string[] {
  const q = query.trim().toLowerCase()
  return q ? nb.cells.filter((c) => c.source.toLowerCase().includes(q)).map((c) => c.id) : []
}

// ── notebook-aware assistant context ──
export interface AssistContextOptions {
  selectedCellIds?: string[]
  highlightedText?: string
  instruction?: string
  lastOutcomeSummary?: string
  includeNotebookContext?: boolean
  maxChars?: number
}

/** Build bounded notebook + selected-cell context for OSIRIS AURA without exceeding the 2,000-char API limit. */
export function buildNotebookAssistContext(
  nb: Notebook,
  targetCellId: string,
  opts: AssistContextOptions = {},
): { contextSummary: string; effectiveSelection: string; composedInstruction: string; compositeSource: string } {
  const idx = nb.cells.findIndex((c) => c.id === targetCellId)
  const target = idx >= 0 ? nb.cells[idx] : null
  const pickedSet = new Set(opts.selectedCellIds ?? [])
  const rawHighlight = (opts.highlightedText ?? "").trim()
  const effectiveSelection = (rawHighlight || target?.source || "").slice(0, 1800)

  if (opts.includeNotebookContext === false || !target) {
    const plainInst = (opts.instruction ?? "").trim().slice(0, 1900)
    return {
      contextSummary: "",
      effectiveSelection,
      composedInstruction: plainInst,
      compositeSource: target?.source ?? "",
    }
  }

  const maxChars = Math.min(opts.maxChars ?? 900, 1200)
  const header = `Notebook "${nb.title}" · target cell [${idx + 1}/${nb.cells.length}] (${target.id}, ${describeCellExecutionKind(target)})`
  const outline = nb.cells.map((c, i) => {
    const role = c.id === targetCellId ? "TARGET" : pickedSet.has(c.id) ? "SELECTED" : "CELL"
    const rawFirst = c.source.split("\n").map((l) => l.trim()).find(Boolean) ?? "(empty)"
    // Strip leading Markdown '#' heading markers so small local models do not copy '#' as a DNA-Lang comment
    const firstLine = c.type === "markdown" ? (rawFirst.replace(/^#+\s*/, "").trim() || "(heading)") : rawFirst
    return `[${i + 1} ${role} ${c.type}] ${firstLine.slice(0, 80)}`
  }).join("\n")

  const selectedBodies = nb.cells
    .filter((c) => c.id !== targetCellId && pickedSet.has(c.id))
    .map((c) => {
      const body = c.type === "markdown"
        ? c.source.trim().slice(0, 400).split("\n").map((l) => `// ${l.replace(/^#+\s*/, "")}`).join("\n")
        : c.source.trim().slice(0, 400)
      return `// Context from cell ${c.id} (${c.type}):\n${body}`
    })
    .join("\n\n")

  const extra = opts.lastOutcomeSummary ? `\nLatest cell outcome: ${opts.lastOutcomeSummary.slice(0, 180)}` : ""
  const selNote = rawHighlight ? `\nHighlighted snippet (${rawHighlight.length} chars): ${rawHighlight.slice(0, 160)}` : ""
  const contextSummary = `${header}\n${outline}${selectedBodies ? "\n" + selectedBodies : ""}${extra}${selNote}`.slice(0, maxChars)

  const userInst = (opts.instruction ?? "").trim()
  const ctxTag = "[Notebook context — reference only; DNA-Lang comments use //, never #]"
  const composedInstruction = userInst
    ? `${userInst}\n\n${ctxTag}\n${contextSummary}`.slice(0, 1950)
    : `${ctxTag}\n${contextSummary}`.slice(0, 1950)

  // For explain_selection, prepend concise surrounding cell comments so `source` carries notebook context too
  const contextComments = nb.cells
    .filter((c) => c.id !== targetCellId && (pickedSet.has(c.id) || c.type === "markdown"))
    .slice(0, 4)
    .map((c) => `/* Notebook context (${c.id}, ${c.type}): ${c.source.replace(/\*\//g, "* /").trim().slice(0, 240)} */`)
    .join("\n")
  const compositeSource = (contextComments ? `${contextComments}\n${target.source}` : target.source).slice(0, 15_500)

  return { contextSummary, effectiveSelection, composedInstruction, compositeSource }
}

// ── highlighting ──
const ENTITY: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" }
const unescapeHtml = (t: string) => t.replace(/&(?:amp|lt|gt|quot|#39);/g, (m) => ENTITY[m])

/** Turn the shared highlighter's output (escaped text and `<span class="...">escaped text</span>`, nothing
 * else) into plain tokens, so the page renders them as React elements and never injects HTML. Joining the
 * token texts gives back exactly the source that was highlighted. */
export function spanTokens(html: string): { text: string; className?: string }[] {
  const out: { text: string; className?: string }[] = []
  let last = 0
  for (const m of html.matchAll(/<span class="([^"<>]*)">([^<]*)<\/span>/g)) {
    const at = m.index ?? 0
    if (at > last) out.push({ text: unescapeHtml(html.slice(last, at)) })
    out.push({ text: unescapeHtml(m[2]), className: unescapeHtml(m[1]) })
    last = at + m[0].length
  }
  if (last < html.length) out.push({ text: unescapeHtml(html.slice(last)) })
  return out
}
