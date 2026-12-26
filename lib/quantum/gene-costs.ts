/**
 * Deterministic DNA-Lang gene block & gate-cost extractor for inline editor cost pills
 * and 3-way (.dna <-> OpenQASM 3.0 <-> SVG Circuit) compiler lens navigation.
 *
 * Erasable TypeScript, relative `.ts` imports only, so `node --test` loads it directly.
 */
import { stripCommentsPreserveLines, type CompileResult } from "./engine.ts"

export interface GeneCostSummary {
  name: string
  startLine: number
  endLine: number
  invocations: number
  oneQubitOps: number
  twoQubitOps: number
  threeQubitOps: number
  measureOps: number
  badgeText: string
}

const GENE_HEADER_RE = /^\s*gene\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/

export function extractGeneCostSummaries(source: string, compiled: CompileResult): GeneCostSummary[] {
  // Match the compiler's line numbers. Braces and calls inside comments do not count.
  const lines = stripCommentsPreserveLines(source).split("\n")
  const rawBlocks: Array<{ name: string; startLine: number; endLine: number }> = []

  for (let i = 0; i < lines.length; i++) {
    const m = GENE_HEADER_RE.exec(lines[i])
    if (!m) continue
    const name = m[1]
    const startLine = i + 1
    let depth = 0
    let opened = false
    let endLine = startLine
    for (let j = i; j < lines.length; j++) {
      for (const ch of lines[j]) {
        if (ch === "{") {
          depth++
          opened = true
        } else if (ch === "}") {
          depth--
        }
      }
      if (opened && depth <= 0) {
        endLine = j + 1
        i = j
        break
      }
    }
    rawBlocks.push({ name, startLine, endLine })
  }

  if (rawBlocks.length === 0 || !compiled.ok) return []

  // Count genome invocations of each gene name outside its own declaration
  const summaries: GeneCostSummary[] = []
  for (const blk of rawBlocks) {
    const callRe = new RegExp(`\\b${blk.name}\\s*\\(`, "g")
    let invocations = 0
    for (let lnIdx = 0; lnIdx < lines.length; lnIdx++) {
      const lnNo = lnIdx + 1
      if (lnNo >= blk.startLine && lnNo <= blk.endLine) continue
      const matches = lines[lnIdx].match(callRe)
      if (matches) invocations += matches.length
    }

    const blockGates = compiled.gates.filter((g) => g.line >= blk.startLine && g.line <= blk.endLine)
    const divisor = Math.max(1, invocations)
    let oneQ = 0
    let twoQ = 0
    let threeQ = 0
    let meas = 0
    for (const g of blockGates) {
      if (g.op === "measure") meas++
      else if (g.qubits.length === 1) oneQ++
      else if (g.qubits.length === 2) twoQ++
      else if (g.qubits.length >= 3) threeQ++
    }

    const perCall1Q = Math.round(oneQ / divisor)
    const perCall2Q = Math.round(twoQ / divisor)
    const perCall3Q = Math.round(threeQ / divisor)
    const perCallM = Math.round(meas / divisor)

    const parts: string[] = []
    if (perCall1Q > 0) parts.push(`${perCall1Q}×1Q`)
    if (perCall2Q > 0) parts.push(`${perCall2Q}×2Q`)
    if (perCall3Q > 0) parts.push(`${perCall3Q}×CCX`)
    if (perCallM > 0) parts.push(`${perCallM}×M`)
    if (invocations > 1) parts.push(`×${invocations} calls`)

    summaries.push({
      name: blk.name,
      startLine: blk.startLine,
      endLine: blk.endLine,
      invocations,
      oneQubitOps: oneQ,
      twoQubitOps: twoQ,
      threeQubitOps: threeQ,
      measureOps: meas,
      badgeText: parts.length > 0 ? parts.join(" · ") : "0 ops",
    })
  }

  return summaries
}
