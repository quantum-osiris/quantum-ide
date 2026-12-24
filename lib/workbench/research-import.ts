import type { ResearchItem } from "../osiris/research-radar.ts"
import { ADAPTIVE_QEC_ID } from "../quantum/adaptive-qec.ts"
import { ADAPTIVE_QEC_DYNAMIC_ID, LAFLAMME_513_ID } from "../quantum/laflamme-513.ts"

// A keyword match suggests a local teaching example only. Never treat the
// record's text as circuit source or attach the record to a simulation receipt.
const examples: ReadonlyArray<[RegExp, string]> = [
  [/\bsteane\b/i, "steane-7q"],
  [/\blaflamme\b/i, LAFLAMME_513_ID],
  [/\bghz\b/i, "ghz-4q"],
  [/\bbell (?:state|pair|circuit)s?\b/i, "bell-2q"],
  [/\b(?:vqe|variational quantum eigensolver)\b/i, "vqe-h2-2q"],
  [/\b(?:dynamic|feed forward) qec\b/i, ADAPTIVE_QEC_DYNAMIC_ID],
  [/\b(?:qec|quantum error correction|syndrome extraction)\b/i, ADAPTIVE_QEC_ID],
]

export function findRelatedExample<T extends { id: string }>(
  item: Pick<ResearchItem, "title" | "summary">,
  starters: readonly T[],
): T | null {
  for (const field of [item.title, item.summary]) {
    const text = field.replace(/[-_\s]+/g, " ")
    const match = examples.find(([pattern]) => pattern.test(text))
    if (match) return starters.find((starter) => starter.id === match[1]) ?? null
  }
  return null
}

export function allowResearchImport(
  editor: { source: string; savedSource: string | null; initialSource: string; busy: boolean },
  confirmReplace: () => boolean,
): boolean {
  if (editor.busy) return false
  return editor.source === (editor.savedSource ?? editor.initialSource) || confirmReplace()
}
