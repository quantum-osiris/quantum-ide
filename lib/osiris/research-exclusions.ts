/**
 * Records that must never be suggested by Research Radar or the OSIRIS Copilot.
 *
 * These are the owner's own legacy Zenodo deposits about a legal matter. They are not
 * research outputs and should not be surfaced to visitors, whatever a live Zenodo or
 * GitHub search returns. Removing them here does not change anything on Zenodo itself.
 * Third-party names are deliberately not listed in this public file.
 *
 * Matching is deliberately layered:
 *   1. Exact Zenodo record ids / DOIs (most reliable).
 *   2. Title or summary phrases that only occur in those legal-matter records, so that
 *      a new version (new record id) of the same deposit is still caught.
 *
 * Uses only erasable TypeScript so `node --test` can import it directly.
 */

export interface ExcludedResearchRecord {
  /** Zenodo record id (the number in zenodo.org/records/<id>). */
  zenodoRecordId: string
  /** Why it is excluded, for maintainers. Never shown to visitors. */
  note: string
}

export const EXCLUDED_ZENODO_RECORDS: readonly ExcludedResearchRecord[] = [
  { zenodoRecordId: "24025547", note: "Legacy legal-matter record" },
  { zenodoRecordId: "19482796", note: "Legacy legal-matter record" },
  { zenodoRecordId: "23968474", note: "Legacy legal-matter record" },
  { zenodoRecordId: "23968569", note: "Legacy legal-matter record" },
  { zenodoRecordId: "24011422", note: "Legacy legal-matter record" },
]

/**
 * Phrases that identify legal-matter records. Kept narrow on purpose: generic words
 * such as "forensic" or "audit" alone are NOT excluded, because legitimate erratum and
 * audit records (e.g. statistical re-analyses) use them.
 */
export const EXCLUDED_RESEARCH_PATTERNS: readonly RegExp[] = [
  /\bcase\s*#\s*\d{5,}/i,
  /\blitigation\s+hold\b/i,
  /\bIP\s+encumbrance\b/i,
  /\bforensic\s+intellectual\s+property\b/i,
  /\bcease\s+and\s+desist\b/i,
  /\blaw\s+enforcement\s+case\b/i,
]

const EXCLUDED_ID_SET = new Set(EXCLUDED_ZENODO_RECORDS.map((r) => r.zenodoRecordId))

function zenodoRecordIdsIn(text: string): string[] {
  const ids: string[] = []
  const re = /(?:zenodo\.|zenodo\.org\/(?:records?|api\/records)\/|^zenodo:)(\d{5,})/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) ids.push(m[1])
  return ids
}

export interface ExclusionCandidate {
  id?: string
  title?: string
  summary?: string
  url?: string
  doi?: string
}

/** True when an item is one of the excluded dispute records. */
export function isExcludedResearchItem(item: ExclusionCandidate): boolean {
  const idFields = [item.id ?? "", item.doi ?? "", item.url ?? ""]
  for (const field of idFields) {
    for (const recId of zenodoRecordIdsIn(field.trim())) {
      if (EXCLUDED_ID_SET.has(recId)) return true
    }
  }
  const text = `${item.title ?? ""}\n${item.summary ?? ""}`
  return EXCLUDED_RESEARCH_PATTERNS.some((re) => re.test(text))
}

export function filterExcludedResearchItems<T extends ExclusionCandidate>(items: readonly T[]): T[] {
  return items.filter((item) => !isExcludedResearchItem(item))
}

/** True when a citation URL or DOI string points at an excluded record. */
export function isExcludedCitationRef(ref: string): boolean {
  return zenodoRecordIdsIn((ref ?? "").trim()).some((id) => EXCLUDED_ID_SET.has(id))
}
