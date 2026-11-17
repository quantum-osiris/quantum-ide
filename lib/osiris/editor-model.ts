/**
 * State rules of the DNA-Lang editor, kept apart from React so they can be tested directly.
 *
 * The rules this file exists to enforce:
 *   - what the page says about a document (saved, draft, unsaved, failed, conflict) is derived from
 *     what the store confirmed, never from the fact that a request was sent;
 *   - a run result is shown against the source revision and digest OSIRIS reported for it;
 *   - the separate facts "digest matches", "receipt chain intact", "compiler accepted", "simulation
 *     completed" and "scientific claim established" are never merged into one badge.
 *
 * No imports and only erasable TypeScript, so `node --test` can load it.
 */

/** A copy of dnalang-core/examples/bell.dna (dnalang 0.4.0). tests/editor-model.test.mjs pins its SHA-256,
 *  and osiris-cli tests/test_editor_api.py compiles the same bytes with the real compiler. */
export const BELL_TEMPLATE = `// The smallest organism: one gene, one instance, a Bell pair.
organism Bell {
  meta { author: "Devin Phillip Davis", purpose: "smoke test" }

  gene bell_pair() on a, b {
    helix a;          // H
    bond a, b;        // CX
    cleave a -> ca;
    cleave b -> cb;
  }

  genome {
    bell_pair() @ [0, 1];
  }
}
`
export const BELL_TEMPLATE_SHA256 = "76b46a09124517667733157c90152ffc83ebe575aee7f9d449af58d27d94c9bd"

/** The example this page used to show. Kept for reference only: the compiler rejects it at 1:1. */
export const LEGACY_EXAMPLE_LABEL = "Legacy illustrative syntax — not executable by this compiler."
export const LEGACY_EXAMPLE = `# DNA::}{::LANG Organism Definition
# Quantum Bell State Generator with Evolution

ORGANISM BellStateOrganism {
    META {
        version: "1.0.0"
        habitat: "ibm_brisbane"
        consciousness_target: 0.7734
        LAMBDA_PHI: 2.176435e-8
    }
    GENOME EntangledPair {
        CHROMOSOME qubits: 2
        GENE create_superposition: helix {
            codon: "ΨΨΨ"
            express { HELIX chromosome[0] }
        }
        GENE create_entanglement: bond {
            codon: "ΦΦΦ"
            express { BOND chromosome[0] -> chromosome[1] }
        }
    }
    EVOLUTION {
        fitness_function: "fidelity * (1 - error_rate)"
        generations: 100
    }
    PHENOTYPE {
        expected_outcomes: ["00", "11"]
        consciousness_phi: 0.85
    }
}

result = BellStateOrganism.express()
print(f"Phenotype: {result}")
`

// ── paths ──
const SEGMENT = "[A-Za-z0-9_][A-Za-z0-9_.-]*"
const PATH = new RegExp(`^${SEGMENT}(/${SEGMENT})*$`)
export const MAX_FILE_BYTES = 65536

/** The same rule as osiris_cli.editor_store.valid_path and the table's check constraints. */
export function validPath(path: unknown): path is string {
  return typeof path === "string" && path.length > 0 && path.length <= 200 && PATH.test(path) && !path.includes("..")
}

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length
}

// ── documents ──
export interface StoredFile { id: string; projectId: string; path: string; revision: number; contentSha256: string }

export interface EditorDocument {
  /** Stable key of the tab: the stored file's id, or "scratch" / "legacy" for the two local buffers. */
  key: string
  kind: "file" | "scratch" | "legacy"
  title: string
  text: string
  /** What the store last confirmed for this file; null for local buffers. */
  stored: StoredFile | null
  /** The text of the confirmed revision, to know whether the buffer differs from it. */
  storedText: string | null
  lastSave: null | { outcome: "saved" } | { outcome: "failed"; message: string } | { outcome: "conflict"; currentRevision: number }
  /** True once the current text has been written to this browser's local draft store. */
  draftWritten: boolean
  readOnly: boolean
}

export type SaveStatus = "saved-remote" | "local-draft" | "unsaved" | "save-failed" | "conflict" | "local-only" | "read-only"

export const SAVE_STATUS_LABEL: Record<SaveStatus, string> = {
  "saved-remote": "Saved to project",
  "local-draft": "Unsaved changes · draft kept in this browser only",
  unsaved: "Unsaved changes",
  "save-failed": "Save failed · not stored",
  conflict: "Conflict · a newer revision is stored",
  "local-only": "Scratch buffer · not stored anywhere",
  "read-only": "Read-only",
}

/** "saved-remote" requires a confirmed stored revision whose text equals the buffer. Nothing else yields it. */
export function saveStatus(doc: EditorDocument): SaveStatus {
  if (doc.readOnly) return "read-only"
  if (doc.kind !== "file" || !doc.stored || doc.storedText === null) return "local-only"
  if (doc.text === doc.storedText) return "saved-remote"
  if (doc.lastSave?.outcome === "conflict") return "conflict"
  if (doc.lastSave?.outcome === "failed") return "save-failed"
  return doc.draftWritten ? "local-draft" : "unsaved"
}

export const isDirty = (doc: EditorDocument): boolean => doc.kind === "file" && doc.storedText !== null && doc.text !== doc.storedText

export type SaveResponse =
  | { status: "SAVED"; file: StoredFile }
  | { status: "CONFLICT"; currentRevision: number }
  | { status: "ERROR"; message: string }

/** Apply the store's answer to a save of `sentText`. The buffer may have changed while the request ran. */
export function applySaveResponse(doc: EditorDocument, sentText: string, response: SaveResponse): EditorDocument {
  if (response.status === "SAVED") {
    return { ...doc, stored: response.file, storedText: sentText, lastSave: { outcome: "saved" }, draftWritten: doc.text === sentText ? false : doc.draftWritten }
  }
  if (response.status === "CONFLICT") return { ...doc, lastSave: { outcome: "conflict", currentRevision: response.currentRevision } }
  return { ...doc, lastSave: { outcome: "failed", message: response.message } }
}

export function editText(doc: EditorDocument, text: string): EditorDocument {
  if (doc.readOnly || text === doc.text) return doc
  return { ...doc, text, draftWritten: false, lastSave: doc.lastSave?.outcome === "saved" ? null : doc.lastSave }
}

// ── local drafts (this browser only) ──
export const draftKey = (fileId: string): string => `osiris-editor-draft:${fileId}`
export interface Draft { text: string; baseRevision: number; savedAt: string }

export function parseDraft(raw: string | null): Draft | null {
  if (!raw) return null
  try {
    const d = JSON.parse(raw) as Partial<Draft>
    if (typeof d.text !== "string" || typeof d.baseRevision !== "number" || typeof d.savedAt !== "string") return null
    if (utf8Bytes(d.text) > MAX_FILE_BYTES) return null
    return { text: d.text, baseRevision: d.baseRevision, savedAt: d.savedAt }
  } catch { return null }
}

/** A draft is offered only when it differs from the stored text; `stale` says the file moved on since. */
export function draftOffer(draft: Draft | null, stored: { revision: number; text: string }): null | { draft: Draft; stale: boolean } {
  if (!draft || draft.text === stored.text) return null
  return { draft, stale: draft.baseRevision !== stored.revision }
}

// ── operations ──
export const RUN_STATES = ["IDLE", "COMPILING", "RUNNING", "SUCCEEDED", "REJECTED", "FAILED", "UNAVAILABLE"] as const
export type RunState = (typeof RUN_STATES)[number]

export interface Diagnostic { severity: "error" | "warning" | "note"; stage: string; message: string; line: number | null; column: number | null }

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const int = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null)

/** Diagnostics exactly as the compiler returned them. A position is shown only when the compiler gave one. */
export function diagnosticsOf(compile: unknown): Diagnostic[] {
  const d = rec(rec(compile).diagnostics)
  const out: Diagnostic[] = []
  for (const [field, severity] of [["errors", "error"], ["warnings", "warning"], ["notes", "note"]] as const) {
    const list = Array.isArray(d[field]) ? (d[field] as unknown[]) : []
    for (const item of list) {
      const r = typeof item === "string" ? { message: item } : rec(item)
      if (typeof r.message !== "string") continue
      out.push({ severity, stage: typeof r.stage === "string" ? r.stage : "check", message: r.message, line: int(r.line), column: int(r.column) })
    }
  }
  return out
}

/** Which of parse / check / lower were reached and passed, from the diagnostics' own stage field. */
export function stageOutcome(compile: unknown): { parse: StageMark; check: StageMark; lower: StageMark } {
  const c = rec(compile)
  const errors = diagnosticsOf(compile).filter((d) => d.severity === "error")
  if (c.ok === true) return { parse: "passed", check: "passed", lower: "passed" }
  const failed = errors[0]?.stage
  if (failed === "parse") return { parse: "failed", check: "not-reached", lower: "not-reached" }
  if (failed === "check") return { parse: "passed", check: "failed", lower: "not-reached" }
  if (failed === "lower") return { parse: "passed", check: "passed", lower: "failed" }
  return { parse: "unknown", check: "unknown", lower: "unknown" }
}
export type StageMark = "passed" | "failed" | "not-reached" | "unknown"

export interface CountsView { rows: { outcome: string; count: number; share: number }[]; total: number; requestedShots: number | null; totalMatchesShots: boolean }

/** Counts as returned. `totalMatchesShots` is false when the sum differs from the shots OSIRIS says it ran. */
export function countsView(simulation: unknown): CountsView | null {
  const s = rec(simulation)
  const counts = rec(s.counts)
  const entries = Object.entries(counts).filter(([k, v]) => /^[01 ]+$/.test(k) && typeof v === "number" && Number.isInteger(v) && v >= 0) as [string, number][]
  if (!entries.length || entries.length !== Object.keys(counts).length) return null
  const total = entries.reduce((n, [, v]) => n + v, 0)
  const requested = int(s.shots)
  return {
    rows: entries.sort(([a], [b]) => a.localeCompare(b)).map(([outcome, count]) => ({ outcome, count, share: total ? count / total : 0 })),
    total, requestedShots: requested, totalMatchesShots: requested !== null && requested === total,
  }
}

// ── what a result does and does not establish ──
export type FactState = "yes" | "no" | "not-checked" | "not-applicable"
export interface Fact { id: "source-digest" | "receipt-chain" | "compiler-accepted" | "simulation-completed" | "scientific-claim"; label: string; state: FactState; detail: string }

const hex = (v: unknown): string | null => (typeof v === "string" ? v.replace(/^sha256:/, "") : null)

/**
 * Five separate statements about one run result. `localSourceSha256` is the digest this browser computed
 * for the text it believes was run (null when it could not compute one).
 * "scientific-claim" is never "yes" here: a simulator run that matches its own exact distribution, a valid
 * hash and an intact receipt chain establish nothing about a physical system.
 */
export function resultFacts(result: unknown, localSourceSha256: string | null): Fact[] {
  const r = rec(result)
  const compile = rec(r.compile)
  const receipt = rec(r.receipt)
  const reported = hex(compile.source_sha256)
  const digest: Fact = !reported
    ? { id: "source-digest", label: "Source digest matches", state: "not-checked", detail: "OSIRIS reported no source digest for this result." }
    : localSourceSha256 === null
      ? { id: "source-digest", label: "Source digest matches", state: "not-checked", detail: "This browser could not compute a digest to compare." }
      : reported === localSourceSha256
        ? { id: "source-digest", label: "Source digest matches", state: "yes", detail: `OSIRIS compiled the text with SHA-256 ${reported.slice(0, 16)}…, the same as the text shown here.` }
        : { id: "source-digest", label: "Source digest matches", state: "no", detail: "OSIRIS compiled different text from the text shown here." }
  const chain: Fact = receipt.hash === undefined
    ? { id: "receipt-chain", label: "Receipt chain intact", state: "not-applicable", detail: "No receipt was written for this result (nothing was executed)." }
    : { id: "receipt-chain", label: "Receipt chain intact", state: receipt.chain_valid === true ? "yes" : "no",
        detail: receipt.chain_valid === true ? "OSIRIS re-read its local receipt chain after appending this entry and every link matched. This browser did not re-verify it." : "OSIRIS reported that its receipt chain did not verify." }
  const accepted: Fact = { id: "compiler-accepted", label: "Compiler accepted the source", state: compile.ok === true ? "yes" : compile.ok === false ? "no" : "not-checked",
    detail: compile.ok === true ? "Parse, check and lowering passed." : compile.ok === false ? "The compiler reported errors; nothing was lowered or run." : "No compile result." }
  const completed: Fact = { id: "simulation-completed", label: "Simulation completed", state: r.status === "COMPLETED" && countsView(r.simulation) !== null ? "yes" : r.status === undefined ? "not-checked" : "no",
    detail: r.status === "COMPLETED" ? "Noiseless simulator run; results are SIMULATED." : r.status === "FAILED" ? "A stage after admission failed; there are no results." : r.status === "REJECTED" ? "Rejected before execution." : "No run." }
  const claim: Fact = { id: "scientific-claim", label: "Scientific claim established", state: "no",
    detail: "None. A matching digest, an intact receipt chain and a completed simulation show what was run and that the record is unaltered. They say nothing about quantum hardware, noise, advantage or any physical effect." }
  return [digest, chain, accepted, completed, claim]
}

// ── line diff for proposed changes ──
export interface DiffLine { kind: "same" | "add" | "remove"; text: string }

/** Longest-common-subsequence line diff. Inputs are bounded by the file size limit (at most a few thousand lines). */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split("\n"), b = after.split("\n")
  if (a.length * b.length > 4_000_000) return [...a.map((text) => ({ kind: "remove" as const, text })), ...b.map((text) => ({ kind: "add" as const, text }))]
  const w = b.length + 1
  const lcs = new Uint32Array((a.length + 1) * w)
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) lcs[i * w + j] = a[i] === b[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1])
  const out: DiffLine[] = []
  let i = 0, j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push({ kind: "same", text: a[i] }); i++; j++ }
    else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) out.push({ kind: "remove", text: a[i++] })
    else out.push({ kind: "add", text: b[j++] })
  }
  while (i < a.length) out.push({ kind: "remove", text: a[i++] })
  while (j < b.length) out.push({ kind: "add", text: b[j++] })
  return out
}

// ── assistance: a proposal changes nothing until accepted ──
export interface Proposal { baseText: string; proposedText: string; compiles: boolean | null; model: string | null; leftDevice: boolean | null }

/** Returns the new buffer text, or null when the buffer changed since the proposal was made (it must be re-requested). */
export function acceptProposal(doc: EditorDocument, proposal: Proposal): string | null {
  if (doc.readOnly || doc.text !== proposal.baseText) return null
  return proposal.proposedText
}

/** How to name the model that answered: the resolved model, and "native NCLM" only when the route says so. */
export function modelLabel(route: unknown): { label: string; isNativeNclm: boolean; leftDevice: boolean | null } {
  const r = rec(route)
  const runtime = typeof r.runtime === "string" ? r.runtime : null
  const resolved = typeof r.resolved_model === "string" ? r.resolved_model : null
  const isNativeNclm = runtime === "nclm"
  const leftDevice = typeof r.left_device === "boolean" ? r.left_device : null
  if (!resolved) return { label: "no model answered", isNativeNclm: false, leftDevice }
  return { label: isNativeNclm ? `native NCLM (${resolved})` : `${runtime ?? "unknown runtime"}: ${resolved}`, isNativeNclm, leftDevice }
}
