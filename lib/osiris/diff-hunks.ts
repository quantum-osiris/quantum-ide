/**
 * Unified hunk and side-by-side diff builders for GovernedPatchProposal cards.
 *
 * Solves the 40-line all-red truncation bug when comparing DNA-Lang source (.dna) against lowered/optimized
 * OpenQASM 3.0 or multi-hunk edits: both removed and added lines are surfaced immediately with line numbers.
 *
 * Erasable TypeScript, relative `.ts` imports only, so `node --test` can load it directly.
 */
import { lineDiff, type DiffLine } from "./editor-model.ts"

export interface NumberedDiffLine {
  kind: "same" | "add" | "remove"
  text: string
  oldLine: number | null
  newLine: number | null
}

export interface DiffHunk {
  header: string
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  lines: NumberedDiffLine[]
}

export interface SideBySideRow {
  left: { lineNo: number; text: string; kind: "same" | "remove" } | null
  right: { lineNo: number; text: string; kind: "same" | "add" } | null
}

export interface DiffSummaryStats {
  addedCount: number
  removedCount: number
  unchangedCount: number
  isFullReplacement: boolean
}

export function numberDiffLines(raw: readonly DiffLine[]): NumberedDiffLine[] {
  let oldNo = 1
  let newNo = 1
  return raw.map((d) => {
    if (d.kind === "same") {
      return { kind: "same", text: d.text, oldLine: oldNo++, newLine: newNo++ }
    }
    if (d.kind === "remove") {
      return { kind: "remove", text: d.text, oldLine: oldNo++, newLine: null }
    }
    return { kind: "add", text: d.text, oldLine: null, newLine: newNo++ }
  })
}

export function summarizeDiffStats(raw: readonly DiffLine[]): DiffSummaryStats {
  let addedCount = 0
  let removedCount = 0
  let unchangedCount = 0
  for (const line of raw) {
    if (line.kind === "add") addedCount++
    else if (line.kind === "remove") removedCount++
    else unchangedCount++
  }
  const changedTotal = addedCount + removedCount
  const isFullReplacement = changedTotal > 0 && unchangedCount <= Math.max(2, Math.floor(changedTotal * 0.08))
  return { addedCount, removedCount, unchangedCount, isFullReplacement }
}

export function buildUnifiedDiffHunks(before: string, after: string, contextLines = 2): DiffHunk[] {
  const raw = lineDiff(before, after)
  const numbered = numberDiffLines(raw)
  const changeIndices: number[] = []
  for (let i = 0; i < numbered.length; i++) {
    if (numbered[i].kind !== "same") changeIndices.push(i)
  }
  if (changeIndices.length === 0) return []

  const ranges: Array<[number, number]> = []
  const ctx = Math.max(0, Math.floor(contextLines))
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - ctx)
    const end = Math.min(numbered.length - 1, idx + ctx)
    const last = ranges[ranges.length - 1]
    if (last && start <= last[1] + 1) {
      last[1] = Math.max(last[1], end)
    } else {
      ranges.push([start, end])
    }
  }

  return ranges.map(([start, end]) => {
    const slice = numbered.slice(start, end + 1)
    let oldStart = 1
    let newStart = 1
    for (const ln of slice) {
      if (ln.oldLine !== null) {
        oldStart = ln.oldLine
        break
      }
    }
    for (const ln of slice) {
      if (ln.newLine !== null) {
        newStart = ln.newLine
        break
      }
    }
    const oldCount = slice.filter((l) => l.kind !== "add").length
    const newCount = slice.filter((l) => l.kind !== "remove").length
    return {
      header: `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
      oldStart,
      oldCount,
      newStart,
      newCount,
      lines: slice,
    }
  })
}

/**
 * Builds a bounded unified preview that guarantees BOTH `-` (removed) and `+` (added) lines appear
 * within `maxLines`, even when a `.dna -> OpenQASM 3.0` lowering replaces a 45-line organism wholesale.
 */
export function buildBalancedUnifiedPreview(
  before: string,
  after: string,
  maxLines = 28,
): { lines: Array<NumberedDiffLine | { kind: "hunk" | "elided"; text: string }>; truncated: boolean; stats: DiffSummaryStats } {
  const raw = lineDiff(before, after)
  const stats = summarizeDiffStats(raw)
  const hunks = buildUnifiedDiffHunks(before, after, 2)
  if (hunks.length === 0) {
    return { lines: [], truncated: false, stats }
  }

  const flat: Array<NumberedDiffLine | { kind: "hunk" | "elided"; text: string }> = []
  for (const h of hunks) {
    flat.push({ kind: "hunk", text: h.header })
    for (const ln of h.lines) flat.push(ln)
  }

  if (flat.length <= maxLines) {
    return { lines: flat, truncated: false, stats }
  }

  // Ensure both removals and additions are represented inside the preview window
  const numbered = numberDiffLines(raw)
  const removes = numbered.filter((l) => l.kind === "remove")
  const adds = numbered.filter((l) => l.kind === "add")
  if (stats.isFullReplacement && removes.length > 0 && adds.length > 0) {
    const halfBudget = Math.max(6, Math.floor((maxLines - 3) / 2))
    const remSlice = removes.slice(0, halfBudget)
    const addSlice = adds.slice(0, maxLines - 3 - remSlice.length)
    const out: Array<NumberedDiffLine | { kind: "hunk" | "elided"; text: string }> = [
      { kind: "hunk", text: hunks[0].header },
      ...remSlice,
    ]
    if (removes.length > remSlice.length) {
      out.push({ kind: "elided", text: `… ${removes.length - remSlice.length} more removed line(s) …` })
    }
    out.push(...addSlice)
    if (adds.length > addSlice.length) {
      out.push({ kind: "elided", text: `… ${adds.length - addSlice.length} more added line(s) …` })
    }
    return { lines: out, truncated: true, stats }
  }

  return {
    lines: [...flat.slice(0, maxLines - 1), { kind: "elided", text: `… ${flat.length - (maxLines - 1)} more diff line(s) …` }],
    truncated: true,
    stats,
  }
}

export function buildSideBySideRows(before: string, after: string): SideBySideRow[] {
  const numbered = numberDiffLines(lineDiff(before, after))
  const rows: SideBySideRow[] = []
  let i = 0
  while (i < numbered.length) {
    const cur = numbered[i]
    if (cur.kind === "same") {
      rows.push({
        left: { lineNo: cur.oldLine ?? 1, text: cur.text, kind: "same" },
        right: { lineNo: cur.newLine ?? 1, text: cur.text, kind: "same" },
      })
      i++
      continue
    }
    const remBlock: NumberedDiffLine[] = []
    const addBlock: NumberedDiffLine[] = []
    while (i < numbered.length && numbered[i].kind !== "same") {
      if (numbered[i].kind === "remove") remBlock.push(numbered[i])
      else addBlock.push(numbered[i])
      i++
    }
    const span = Math.max(remBlock.length, addBlock.length)
    for (let k = 0; k < span; k++) {
      const r = remBlock[k]
      const a = addBlock[k]
      rows.push({
        left: r ? { lineNo: r.oldLine ?? 1, text: r.text, kind: "remove" } : null,
        right: a ? { lineNo: a.newLine ?? 1, text: a.text, kind: "add" } : null,
      })
    }
  }
  return rows
}
