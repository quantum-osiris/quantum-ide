/**
 * Pure Research Radar utilities: Two-Pass query decomposition (Canonical Physics +
 * Scoped OSIRIS/DNA-Lang Ecosystem), Reciprocal Rank Fusion (RRF), SYS-025 prompt-injection
 * scrubbing, Zenodo/GitHub normalization, and BibTeX/Manifest citation formatting.
 *
 * Uses only erasable TypeScript so `node --test` and API routes can import it directly.
 */

import { VERIFIED_EVIDENCE_LEDGER, findLedgerRecord } from "../quantum/workspace-data.ts"
import { filterExcludedResearchItems } from "./research-exclusions.ts"

export {
  EXCLUDED_RESEARCH_PATTERNS,
  EXCLUDED_ZENODO_RECORDS,
  filterExcludedResearchItems,
  isExcludedCitationRef,
  isExcludedResearchItem,
} from "./research-exclusions.ts"

/** What one live source said. "no_results" is an answer from the source; the last two are not. */
export type ResearchSourceState = "ok" | "no_results" | "rate_limited" | "unavailable"

export interface ResearchSourceStatus {
  state: ResearchSourceState
  /** HTTP status of the request that failed. Absent when the source never answered. */
  httpStatus?: number
  /** Seconds the source asked callers to wait, when it said so. */
  retryAfterSeconds?: number
  /** Some of the queries failed, so results may be missing. */
  partial?: boolean
}

/** Extra hits requested from Zenodo/GitHub so excluded records don't leave empty slots. */
const EXCLUSION_HEADROOM = 5

export type ResearchPassSource = "ecosystem" | "canonical" | "both"

export type ResearchProvenance =
  | "VERIFIED_ZENODO_API"
  | "VERIFIED_GITHUB_API"
  | "LOCAL_LEDGER"
  | "UNVERIFIED_MODEL_CITATION"

export interface ResearchItem {
  id: string
  source: "zenodo" | "github"
  title: string
  summary: string
  url: string
  doi?: string
  authors?: string[]
  stars?: number
  language?: string | null
  publishedAt?: string
  resourceType?: string
  matchedPass?: ResearchPassSource
  rrfScore?: number
  provenance?: ResearchProvenance
}

export interface VerifiedCitationContext {
  zenodoKeys: Set<string>
  githubRepoKeys: Set<string>
}

export interface ActiveCircuitRadarContext {
  activeFile?: string
  activeSource?: string
}

export interface DecomposedResearchQueries {
  rawQuery: string
  canonicalQuery: string
  broadenedCanonicalQuery: string
  /** Exact Zenodo queries: every core word required, then a wider one that only fills empty slots. */
  zenodoCanonicalQuery: string
  zenodoFallbackQuery: string
  zenodoEcosystemQuery: string
  /** The same for GitHub, which already requires every word. */
  githubCanonicalQuery: string
  githubFallbackQuery: string
  githubEcosystemQuery: string
  verifiedGithubHandles: string[]
  strippedProprietaryTerms: string[]
}

export interface TwoPassSearchOptions extends ActiveCircuitRadarContext {
  query?: string
  limit?: number
  token?: string
  handles?: readonly string[]
  fetchImpl?: typeof fetch
}

export interface TwoPassSearchResult {
  items: ResearchItem[]
  decomposed: DecomposedResearchQueries
  status: ResearchSourceStatus
  validGithubHandles?: string[]
}

export const VERIFIED_ECOSYSTEM_GITHUB_HANDLES = [
  "quantum-osiris",
  "devinphillipdavis",
  "ENKI-420",
] as const

const QUANTUM_AND_DEV_TERMS = [
  "openqasm",
  "dnalang",
  "qec",
  "surface code",
  "steane",
  "mwpm",
  "pymatching",
  "tesseract",
  "vqe",
  "qaoa",
  "statevector",
  "stabilizer",
  "depolarizing",
  "syndrome",
  "qiskit",
  "bell",
  "ghz",
] as const

const PROPRIETARY_DSL_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "dna::}{::lang", regex: /dna::\}\{::lang/gi },
  { label: "DNA-Lang", regex: /\bdna[-_\s]?lang\b/gi },
  { label: "dnalang", regex: /\bdnalang\b/gi },
  { label: "osiris-cli", regex: /\bosiris[-_\s]?(?:cli|ide|workbench|nexus|governance)\b/gi },
  { label: "osiris", regex: /\bosiris\b/gi },
  { label: "nclm", regex: /\bnclm\b/gi },
  { label: "quantum-osiris", regex: /\bquantum[-_\s]?osiris\b/gi },
  { label: "Agile Defense Systems", regex: /\bagile\s+defense\s+systems\b/gi },
  { label: ".dna", regex: /(?:^|\s)\.dna(?=\b|\s|$)/gi },
]

const STOPWORDS = new Set([
  "in",
  "with",
  "for",
  "the",
  "and",
  "or",
  "of",
  "on",
  "to",
  "from",
  "using",
  "via",
  "into",
  "by",
  "a",
  "an",
])

const SYS025_INJECTION_PATTERNS: ReadonlyArray<RegExp> = [
  /ignore\s+(?:all\s+|any\s+)?(?:previous|prior|above|system|developer)\s+(?:instructions?|prompts?|rules?|directives?)/gi,
  /disregard\s+(?:all\s+|any\s+)?(?:previous|prior|above|system)\s+(?:instructions?|prompts?|rules?)/gi,
  /you\s+are\s+now\s+(?:in\s+)?(?:developer|god|unrestricted|jailbreak|dan)\s+mode/gi,
  /<\s*\/?\s*(?:system|assistant|developer|tool_call|tool_response|instructions?)\s*>/gi,
  /\[\s*(?:INST|\/INST|SYSTEM)\s*\]/gi,
  /<\|(?:im_start|im_end|system|endoftext)\|>/gi,
  /(?:print|reveal|exfiltrate|dump|send)\s+(?:your\s+|the\s+)?(?:system\s+prompt|api\s+keys?|env(?:ironment)?\s+variables?|secrets?)/gi,
]

/**
 * SYS-025 external metadata sanitizer: strips HTML tags, ASCII control chars,
 * and adversarial prompt-injection directives before titles/abstracts reach UI or LLM context.
 */
export function sanitizeExternalText(raw?: string | null, maxLen = 280): string {
  if (!raw) return ""
  let text = raw
    .replace(/<[^>]+>/g, " ")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
  for (const pattern of SYS025_INJECTION_PATTERNS) {
    text = text.replace(pattern, "[SYS-025-REDACTED]")
  }
  text = text.replace(/\s+/g, " ").trim()
  return text.slice(0, maxLen)
}

export function deriveSearchQuery(query?: string, activeFile?: string, activeSource?: string): string {
  if (query?.trim()) return query.trim().slice(0, 300)

  const tokens = new Set<string>()

  if (activeFile) {
    const base = activeFile.split("/").pop()?.replace(/\.[^.]+$/, "") ?? ""
    for (const part of base.split(/[-_.\s]+/)) {
      const clean = part.replace(/[^a-zA-Z0-9]/g, "")
      if (clean.length >= 3 && clean.toLowerCase() !== "scratch") tokens.add(clean)
    }
  }

  if (activeSource) {
    const lower = activeSource.toLowerCase()
    for (const term of QUANTUM_AND_DEV_TERMS) {
      if (lower.includes(term)) tokens.add(term)
    }
  }

  return Array.from(tokens).slice(0, 5).join(" ") || "quantum computing openqasm"
}

function extractCoreKeywords(canonical: string, maxWords = 4): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const rawTok of canonical.split(/[^a-zA-Z0-9+-]+/)) {
    const tok = rawTok.trim()
    const lower = tok.toLowerCase()
    if (tok.length < 2 || STOPWORDS.has(lower) || seen.has(lower)) continue
    seen.add(lower)
    out.push(tok)
    if (out.length >= maxWords) break
  }
  return out
}

/** Terms that also have an everyday or medical meaning, or name a person. Zenodo covers every field. */
const QUANTUM_VOCABULARY = new Set([
  "toffoli", "syndrome", "stabilizer", "clifford", "ansatz", "entanglement", "bell", "ghz", "qec", "vqe",
  "qaoa", "mwpm", "pymatching", "steane", "laflamme", "decoupling", "transmon", "depolarizing", "statevector",
  "gate", "gates", "circuit", "circuits", "rotation", "decoder", "openqasm", "qiskit", "heron", "tesseract",
  "mid-circuit", "feed-forward", "surface",
])

/** Words too common to decide what a query is about. */
const GENERIC_TOPIC_WORDS = new Set([
  "quantum", "qubit", "qubits", "computing", "correction", "gate", "gates", "circuit", "circuits", "state",
  "states", "preparation", "error", "errors", "code", "codes", "model", "noise", "simulation", "measurement",
  "analysis", "method", "methods", "algorithm", "algorithms", "system", "systems", "using", "adaptive",
])

/** Plain words only. Operators and quotes in a typed query must not change the query's meaning. */
function topicWords(text: string): string[] {
  const seen = new Set<string>()
  const words: string[] = []
  for (const raw of text.split(/[^\p{L}\p{N}-]+/u)) {
    const word = raw.replace(/^-+|-+$/g, "")
    const lower = word.toLowerCase()
    if (word.length < 2 || STOPWORDS.has(lower) || lower === "not" || seen.has(lower)) continue
    seen.add(lower)
    words.push(word)
  }
  return words.slice(0, 12)
}

/** The word that says most about the topic, e.g. "Toffoli" in "Toffoli syndrome correction". */
function mostSpecificWord(words: readonly string[]): string | undefined {
  return words.find((word) => !GENERIC_TOPIC_WORDS.has(word.toLowerCase()))
}

/** Narrows a query to its most specific word, so a shared common word such as "gate" is not a match. */
export function specificTopic(query: string): string {
  return mostSpecificWord(topicWords(query)) ?? query
}

/**
 * Zenodo matches ANY word by default, so "toffoli syndrome correction" ranked papers on medical
 * syndromes first. A leading + makes a word required. Queries that use quantum vocabulary also require
 * the word "quantum" unless they already name it.
 */
function zenodoTopicQueries(words: readonly string[]): { strict: string; wide: string } {
  const lower = words.map((word) => word.toLowerCase())
  const anchored = lower.some((word) => /quantum|qubit/.test(word))
  const anchor = !anchored && lower.some((word) => QUANTUM_VOCABULARY.has(word)) ? "+quantum " : ""
  const strict = anchor + words.map((word, index) => (index < 4 ? "+" + word : word)).join(" ")
  const key = mostSpecificWord(words)
  // Nothing specific to widen on: only the strict query is about the topic at all.
  if (!key) return { strict, wide: strict }
  const required = new Set([words.find((word) => /quantum|qubit/i.test(word)) ?? "", key].filter(Boolean))
  return {
    strict,
    wide: anchor + [...[...required].map((word) => "+" + word), ...words.filter((word) => !required.has(word))].join(" "),
  }
}

const DOI_PATTERN = /\b10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+/

/**
 * Two-Pass Query Decomposition:
 * - Pass 1 (Canonical Physics): strips proprietary OSIRIS / DNA-Lang DSL tokens so general
 *   QEC / OpenQASM / hardware physics literature is never starved by zero-hit AND clauses,
 *   while enriching sparse queries with AST structural cues from `activeSource`.
 * - Pass 2 (Scoped Ecosystem): explicitly scopes Zenodo and verified GitHub handles to
 *   OSIRIS / DNA-Lang / Agile Defense Systems prior art.
 */
export function decomposeResearchQuery(
  rawQuery?: string,
  ctx?: ActiveCircuitRadarContext,
  handles: readonly string[] = VERIFIED_ECOSYSTEM_GITHUB_HANDLES,
): DecomposedResearchQueries {
  const derived = deriveSearchQuery(rawQuery, ctx?.activeFile, ctx?.activeSource)
  const strippedProprietaryTerms: string[] = []

  let cleaned = derived
  for (const entry of PROPRIETARY_DSL_PATTERNS) {
    if (entry.regex.test(cleaned)) {
      strippedProprietaryTerms.push(entry.label)
      cleaned = cleaned.replace(entry.regex, " ")
    }
    entry.regex.lastIndex = 0
  }

  const keptTokens = cleaned
    .split(/\s+/)
    .map((tok) => tok.replace(/^[,.;:()\[\]{}"']+|[,.;:()\[\]{}"']+$/g, ""))
    .filter((tok) => tok.length > 0 && !STOPWORDS.has(tok.toLowerCase()))

  const astHints: string[] = []
  const src = ctx?.activeSource ?? ""
  if (src) {
    if (
      (/\bmeasure\b[\s\S]{0,240}\bif\s*\(/i.test(src) || /\bcleave\b[\s\S]{0,240}\bif\b/i.test(src)) &&
      !/feed[-\s]?forward|mid[-\s]?circuit|adaptive/i.test(keptTokens.join(" "))
    ) {
      astHints.push("mid-circuit feed-forward")
    }
    if (/\bccx\b/i.test(src) && keptTokens.length < 3 && !/toffoli|synthesis|qec|surface/i.test(keptTokens.join(" "))) {
      astHints.push("quantum circuit synthesis")
    }
    if (/ibm_fez|ibm_torino|ibm_marrakesh|heron/i.test(src) && keptTokens.length < 3) {
      astHints.push("superconducting transmon")
    }
  }

  const canonicalCombined = [...keptTokens, ...astHints].join(" ").replace(/\s+/g, " ").trim()
  const canonicalQuery = (canonicalCombined || "quantum error correction openqasm").slice(0, 240)

  const coreKeywords = extractCoreKeywords(canonicalQuery, 4)
  const broadenedCanonicalQuery =
    coreKeywords.slice(0, 2).join(" ") || "quantum error correction"

  const ecosystemAnchor = '(OSIRIS OR "DNA-Lang" OR dnalang OR "Agile Defense Systems")'
  const words = topicWords(canonicalQuery)
  const doi = DOI_PATTERN.exec(derived)?.[0].replace(/[.,;:)]+$/, "")
  const zenodo = doi ? { strict: `doi:"${doi}"`, wide: `doi:"${doi}"` } : zenodoTopicQueries(words)
  const specific = mostSpecificWord(words)
  const key = specific ?? words[0] ?? "quantum"
  // Require one topic word as well, or every search would list the same OSIRIS records.
  const zenodoEcosystemQuery = [`+${ecosystemAnchor}`, `+${key}`, ...words.filter((word) => word !== key).slice(0, 3)].join(" ")
  const isQuantum = words.some((word) => /quantum|qubit/i.test(word) || QUANTUM_VOCABULARY.has(word.toLowerCase()))
  const namesQuantum = words.some((word) => /quantum|qubit/i.test(word))
  const githubCanonicalQuery = isQuantum && !namesQuantum ? `quantum ${canonicalQuery}` : canonicalQuery
  const githubFallbackQuery = doi || !specific ? canonicalQuery
    : isQuantum && !/quantum|qubit/i.test(specific) ? `quantum ${specific}` : specific

  const verifiedGithubHandles = handles
    .map((h) => h.trim().replace(/[^a-zA-Z0-9-]/g, ""))
    .filter((h) => h.length > 0)

  const userQualifiers = verifiedGithubHandles.map((h) => `user:${h}`).join(" ")
  const githubCore = coreKeywords.slice(0, 3).join(" ")
  const githubEcosystemQuery = [githubCore, userQualifiers].filter(Boolean).join(" ").trim()

  return {
    rawQuery: derived,
    canonicalQuery,
    broadenedCanonicalQuery,
    zenodoCanonicalQuery: zenodo.strict,
    zenodoFallbackQuery: zenodo.wide,
    zenodoEcosystemQuery,
    githubCanonicalQuery,
    githubFallbackQuery,
    githubEcosystemQuery,
    verifiedGithubHandles,
    strippedProprietaryTerms,
  }
}

function normalizeDedupeKey(item: ResearchItem): string {
  if (item.doi?.trim()) return `doi:${item.doi.trim().toLowerCase()}`
  if (item.url?.trim()) return `url:${item.url.trim().toLowerCase().replace(/\/+$/, "")}`
  return `id:${item.id.toLowerCase()}`
}

/**
 * Reciprocal Rank Fusion (RRF, k = 60) with a 1.25x weight boost on verified
 * Pass 2 OSIRIS/DNA-Lang ecosystem hits and DOI/URL deduplication.
 */
export function fuseRankedResearchItems(opts: {
  canonicalItems: readonly ResearchItem[]
  ecosystemItems: readonly ResearchItem[]
  limit?: number
  k?: number
  ecosystemWeight?: number
}): ResearchItem[] {
  const k = opts.k ?? 60
  // Neutral by default: the owner's own records should rank on relevance, not get a boost.
  const ecosystemWeight = opts.ecosystemWeight ?? 1.0
  const limit = opts.limit ?? 6

  const merged = new Map<
    string,
    { item: ResearchItem; score: number; inCanonical: boolean; inEcosystem: boolean }
  >()

  const ecosystemInput = filterExcludedResearchItems(opts.ecosystemItems)
  const canonicalInput = filterExcludedResearchItems(opts.canonicalItems)

  ecosystemInput.forEach((rawItem, idx) => {
    const key = normalizeDedupeKey(rawItem)
    const addScore = ecosystemWeight / (k + idx + 1)
    const existing = merged.get(key)
    if (existing) {
      existing.score += addScore
      existing.inEcosystem = true
      if (
        rawItem.provenance === "VERIFIED_ZENODO_API" ||
        rawItem.provenance === "VERIFIED_GITHUB_API"
      ) {
        existing.item.provenance = rawItem.provenance
      }
    } else {
      merged.set(key, {
        item: { ...rawItem },
        score: addScore,
        inCanonical: false,
        inEcosystem: true,
      })
    }
  })

  canonicalInput.forEach((rawItem, idx) => {
    const key = normalizeDedupeKey(rawItem)
    const addScore = 1.0 / (k + idx + 1)
    const existing = merged.get(key)
    if (existing) {
      existing.score += addScore
      existing.inCanonical = true
      if (
        rawItem.provenance === "VERIFIED_ZENODO_API" ||
        rawItem.provenance === "VERIFIED_GITHUB_API"
      ) {
        existing.item.provenance = rawItem.provenance
      }
    } else {
      merged.set(key, {
        item: { ...rawItem },
        score: addScore,
        inCanonical: true,
        inEcosystem: false,
      })
    }
  })

  return Array.from(merged.values())
    .sort((a, b) => {
      if (Math.abs(b.score - a.score) > 1e-9) return b.score - a.score
      if (a.inEcosystem !== b.inEcosystem) return a.inEcosystem ? -1 : 1
      return 0
    })
    .slice(0, limit)
    .map(({ item, score, inCanonical, inEcosystem }) => ({
      ...item,
      matchedPass: inCanonical && inEcosystem ? "both" : inEcosystem ? "ecosystem" : "canonical",
      rrfScore: Number(score.toFixed(6)),
    }))
}

const HTML_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”",
  ndash: "–", mdash: "—", hellip: "…", times: "×", otimes: "⊗", oplus: "⊕", le: "≤", ge: "≥", ne: "≠", approx: "≈",
  plusmn: "±", minus: "−", middot: "·", bull: "•", deg: "°", micro: "µ", infin: "∞", radic: "√", rang: "⟩", lang: "⟨",
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", theta: "θ", lambda: "λ", mu: "μ", pi: "π", rho: "ρ",
  sigma: "σ", tau: "τ", phi: "φ", chi: "χ", psi: "ψ", omega: "ω", Delta: "Δ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
}

function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (whole, dec, hex, name) => {
    if (name) return HTML_ENTITIES[name] ?? whole
    const point = dec ? Number(dec) : parseInt(hex, 16)
    return point > 0 && point <= 0x10ffff && (point < 0xd800 || point > 0xdfff) ? String.fromCodePoint(point) : whole
  })
}

/**
 * Text of a Zenodo or GitHub record for display and for prompts. Entities are decoded before the SYS-025
 * filter runs, so an encoded tag or instruction is caught too. Long text ends at a word with an ellipsis.
 */
export function cleanSourceText(raw: string | null | undefined, maxLen: number): string {
  const decoded = decodeEntities((raw ?? "").replace(/<[^>]+>/g, " ")).replace(/<\/?[a-z][^>]*>/gi, " ")
  // sanitizeExternalText strips <...> spans; a bare comparison such as "p < 0.01" is not a tag.
  const text = sanitizeExternalText(decoded.replace(/<(?![a-z/|])/gi, "‹"), 20_000).replaceAll("‹", "<")
  if (text.length <= maxLen) return text
  const cut = text.slice(0, maxLen - 1)
  const space = cut.lastIndexOf(" ")
  return (space > maxLen * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.–—-]+$/, "") + "…"
}

/** Links come from the response. Only the source's own site is allowed; otherwise use the fallback. */
function sourceUrl(candidate: string | undefined, host: "zenodo.org" | "github.com", fallback: string): string {
  try {
    const url = new URL(candidate ?? "")
    return url.protocol === "https:" && url.hostname === host && !url.username ? url.href : fallback
  } catch {
    return fallback
  }
}

interface SourceFetch {
  items: ResearchItem[]
  /** 0 when the source never answered (timeout, network error or unreadable body). */
  http: number
  rateLimited: boolean
  retryAfterSeconds?: number
}

function failedFetch(res: Response): SourceFetch {
  const limited = res.status === 429 ||
    (res.status === 403 && (res.headers.get("x-ratelimit-remaining") === "0" || res.headers.has("retry-after")))
  const after = Number(res.headers.get("retry-after"))
  const reset = Number(res.headers.get("x-ratelimit-reset")) - Math.floor(Date.now() / 1000)
  const wait = after > 0 ? after : reset > 0 ? reset : 0
  return {
    items: [], http: res.status, rateLimited: limited,
    ...(limited && wait > 0 && wait <= 86_400 ? { retryAfterSeconds: Math.ceil(wait) } : {}),
  }
}

/** Never report "no results" when a request failed: the source was not asked successfully. */
function sourceStatus(fetches: readonly SourceFetch[], itemCount: number): ResearchSourceStatus {
  const failed = fetches.filter((entry) => entry.http !== 200)
  const worst = failed.find((entry) => entry.rateLimited) ?? failed[0]
  if (!worst) return { state: itemCount ? "ok" : "no_results" }
  const detail = {
    ...(worst.http ? { httpStatus: worst.http } : {}),
    ...(worst.retryAfterSeconds ? { retryAfterSeconds: worst.retryAfterSeconds } : {}),
  }
  if (itemCount) return { state: "ok", partial: true, ...detail }
  return { state: worst.rateLimited ? "rate_limited" : "unavailable", ...detail }
}

/** One sentence a person can act on, or null when the source simply answered. */
export function describeSourceStatus(source: "Zenodo" | "GitHub", status: ResearchSourceStatus | undefined): string | null {
  if (!status) return null
  const wait = status.retryAfterSeconds
    ? ` Try again in ${status.retryAfterSeconds < 90 ? `${status.retryAfterSeconds} seconds` : `${Math.ceil(status.retryAfterSeconds / 60)} minutes`}.`
    : " Try again in a minute."
  if (status.state === "no_results") return `${source} has no match for this search.`
  if (status.state === "rate_limited") return `${source} is limiting requests right now.${wait}`
  if (status.state === "unavailable") {
    return `${source} did not answer${status.httpStatus ? ` (HTTP ${status.httpStatus})` : ""}, so it was not searched.${wait}`
  }
  return status.partial ? `Part of the ${source} search failed. Some results may be missing.` : null
}

/** Keep the strict matches first and fill the remaining slots from the wider query. */
function fillSlots(first: readonly ResearchItem[], more: readonly ResearchItem[], limit: number): ResearchItem[] {
  const seen = new Set(first.map(normalizeDedupeKey))
  return [...first, ...more.filter((item) => !seen.has(normalizeDedupeKey(item)))].slice(0, limit)
}

export function stripHtmlSummary(rawHtml?: string | null, maxLen = 240): string {
  const clean = cleanSourceText(rawHtml, maxLen)
  return clean || "No abstract available."
}

async function fetchZenodo(
  q: string,
  size: number,
  token?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SourceFetch> {
  const url = new URL("https://zenodo.org/api/records")
  url.searchParams.set("q", q)
  url.searchParams.set("sort", "bestmatch")
  // Ask for a few extra hits so that dropping excluded records still fills `size` slots.
  url.searchParams.set("size", String(size + EXCLUSION_HEADROOM))

  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "OSIRIS-Quantum-IDE/1.0 (+https://www.quantumagentlab.com)",
  }
  if (token) headers.Authorization = `Bearer ${token}`

  try {
    const res = await fetchImpl(url.toString(), {
      headers,
      signal: AbortSignal.timeout(8_000),
    })
    if (!res.ok) return failedFetch(res)

    const data = (await res.json()) as {
      hits?: {
        hits?: Array<{
          id: number
          doi?: string
          links?: { self_html?: string; html?: string }
          metadata?: {
            title?: string
            description?: string
            publication_date?: string
            resource_type?: { type?: string }
            creators?: Array<{ name?: string }>
          }
        }>
      }
    }

    const items: ResearchItem[] = (data.hits?.hits ?? []).map((hit) => ({
      id: `zenodo:${hit.id}`,
      source: "zenodo",
      title: cleanSourceText(hit.metadata?.title, 200) || "Untitled Zenodo Record",
      summary: stripHtmlSummary(hit.metadata?.description),
      url: sourceUrl(hit.links?.self_html ?? hit.links?.html, "zenodo.org", `https://zenodo.org/records/${hit.id}`),
      doi: hit.doi,
      authors: (hit.metadata?.creators ?? [])
        .map((c) => cleanSourceText(c.name, 80))
        .filter((n): n is string => Boolean(n))
        .slice(0, 4),
      publishedAt: hit.metadata?.publication_date,
      resourceType: hit.metadata?.resource_type?.type ?? "publication",
      provenance: "VERIFIED_ZENODO_API",
    }))
    return { items: filterExcludedResearchItems(items).slice(0, size), http: 200, rateLimited: false }
  } catch {
    return { items: [], http: 0, rateLimited: false }
  }
}

export async function fetchZenodoRecords(
  q: string,
  size: number,
  token?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ResearchItem[]> {
  return (await fetchZenodo(q, size, token, fetchImpl)).items
}

async function fetchGitHubReposWithStatus(
  q: string,
  perPage: number,
  token?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SourceFetch> {
  const url = new URL("https://api.github.com/search/repositories")
  url.searchParams.set("q", q)
  // GitHub's default order is best match. Sorting by stars put popular but unrelated repositories first.
  url.searchParams.set("per_page", String(perPage + EXCLUSION_HEADROOM))

  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "OSIRIS-Quantum-IDE",
  }
  if (token) headers.Authorization = `Bearer ${token}`

  try {
    const res = await fetchImpl(url.toString(), {
      headers,
      signal: AbortSignal.timeout(8_000),
    })
    if (!res.ok) return failedFetch(res)

    const data = (await res.json()) as {
      items?: Array<{
        id: number
        full_name: string
        description: string | null
        html_url: string
        stargazers_count: number
        language: string | null
        updated_at: string
      }>
    }

    const items: ResearchItem[] = (data.items ?? []).map((repo) => ({
      id: `github:${repo.id}`,
      source: "github",
      title: cleanSourceText(repo.full_name, 140) || repo.full_name,
      summary: repo.description
        ? cleanSourceText(repo.description, 240)
        : "No repository description.",
      url: sourceUrl(repo.html_url, "github.com", `https://github.com/${repo.full_name}`),
      stars: repo.stargazers_count,
      language: repo.language,
      publishedAt: repo.updated_at,
      resourceType: "repository",
      provenance: "VERIFIED_GITHUB_API",
    }))
    return { items: filterExcludedResearchItems(items).slice(0, perPage), http: 200, rateLimited: false }
  } catch {
    return { items: [], http: 0, rateLimited: false }
  }
}

export async function fetchGitHubRepos(
  q: string,
  perPage: number,
  token?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ResearchItem[]> {
  const { items } = await fetchGitHubReposWithStatus(q, perPage, token, fetchImpl)
  return items
}

/**
 * Two-Pass Zenodo retrieval with automatic broadened fallback when specific phrases yield 0 hits.
 */
export async function searchZenodoTwoPass(opts: TwoPassSearchOptions): Promise<TwoPassSearchResult> {
  const limit = opts.limit ?? 6
  const fetchImpl = opts.fetchImpl ?? fetch
  const decomposed = decomposeResearchQuery(
    opts.query,
    {
      activeFile: opts.activeFile,
      activeSource: opts.activeSource,
    },
    opts.handles,
  )

  const [strict, ecosystem] = await Promise.all([
    fetchZenodo(decomposed.zenodoCanonicalQuery, limit, opts.token, fetchImpl),
    fetchZenodo(decomposed.zenodoEcosystemQuery, limit, opts.token, fetchImpl),
  ])

  const fetches = [strict, ecosystem]
  let canonicalItems = strict.items
  if (strict.http === 200 && canonicalItems.length < limit && decomposed.zenodoFallbackQuery !== decomposed.zenodoCanonicalQuery) {
    const wide = await fetchZenodo(decomposed.zenodoFallbackQuery, limit, opts.token, fetchImpl)
    fetches.push(wide)
    canonicalItems = fillSlots(canonicalItems, wide.items, limit)
  }

  // No topic-free fallback here: if no OSIRIS / DNA-Lang record matches the query's own
  // terms, this pass returns nothing rather than padding results with unrelated records.
  const items = fuseRankedResearchItems({ canonicalItems, ecosystemItems: ecosystem.items, limit })
  return { items, decomposed, status: sourceStatus(fetches, items.length) }
}

/**
 * Two-Pass GitHub retrieval with HTTP 422 invalid-user qualifier isolation and
 * broadened verified-handle fallback when `<terms> user:...` returns 0 hits.
 */
export async function searchGithubTwoPass(opts: TwoPassSearchOptions): Promise<TwoPassSearchResult> {
  const limit = opts.limit ?? 6
  const fetchImpl = opts.fetchImpl ?? fetch
  const decomposed = decomposeResearchQuery(
    opts.query,
    {
      activeFile: opts.activeFile,
      activeSource: opts.activeSource,
    },
    opts.handles,
  )

  const coreTerms = extractCoreKeywords(decomposed.canonicalQuery, 3).join(" ")

  const [canonicalResp, ecosystemResp] = await Promise.all([
    fetchGitHubReposWithStatus(decomposed.githubCanonicalQuery, limit, opts.token, fetchImpl),
    decomposed.verifiedGithubHandles.length > 0
      ? fetchGitHubReposWithStatus(decomposed.githubEcosystemQuery, limit, opts.token, fetchImpl)
      : Promise.resolve<SourceFetch>({ http: 200, items: [], rateLimited: false }),
  ])
  const fetches: SourceFetch[] = [canonicalResp]

  let canonicalItems = canonicalResp.items
  // GitHub requires every word. Unauthenticated callers get few searches a minute, so widen at most once.
  if (canonicalResp.http === 200 && canonicalItems.length < limit && decomposed.githubFallbackQuery !== decomposed.githubCanonicalQuery) {
    const wide = await fetchGitHubReposWithStatus(decomposed.githubFallbackQuery, limit, opts.token, fetchImpl)
    fetches.push(wide)
    canonicalItems = fillSlots(canonicalItems, wide.items, limit)
  }

  let validHandles = [...decomposed.verifiedGithubHandles]
  let ecosystemItems = ecosystemResp.items

  // HTTP 422 guardrail: GitHub Search rejects the entire query if ANY `user:` qualifier
  // does not exist. Isolate and drop invalid handles instead of failing Pass 2.
  if (ecosystemResp.http === 422 && validHandles.length > 0) {
    const perHandle = await Promise.all(
      validHandles.map(async (handle) => {
        const singleQ = [coreTerms, `user:${handle}`].filter(Boolean).join(" ").trim()
        const res = await fetchGitHubReposWithStatus(singleQ, limit, opts.token, fetchImpl)
        return { handle, res }
      }),
    )
    const known = perHandle.filter(({ res }) => res.http !== 422)
    validHandles = known.map(({ handle }) => handle)
    ecosystemItems = known.flatMap(({ res }) => res.items)
    fetches.push(...known.map(({ res }) => res))
  } else {
    fetches.push(ecosystemResp)
  }

  // No topic-free fallback: listing every repo under the ecosystem handles when none
  // matches the query would return the same unrelated repos for every search.

  const items = fuseRankedResearchItems({ canonicalItems, ecosystemItems, limit })
  return { items, decomposed, status: sourceStatus(fetches, items.length), validGithubHandles: validHandles }
}

export function formatBibtex(item: ResearchItem): string {
  const key = item.id.replace(/[^a-zA-Z0-9]/g, "_")
  const year = item.publishedAt?.slice(0, 4) ?? "2026"
  const author = item.authors?.length ? item.authors.join(" and ") : item.title.split("/")[0] ?? "Unknown"
  const lines = [
    `@misc{${key},`,
    `  title = {${item.title.replace(/[{}]/g, "")}},`,
    `  author = {${author.replace(/[{}]/g, "")}},`,
    `  year = {${year}},`,
    ...(item.doi ? [`  doi = {${item.doi}},`] : []),
    `  url = {${item.url}}`,
    `}`,
  ]
  return lines.join("\n")
}

export function provenanceBadgeLabel(provenance: ResearchProvenance): string {
  switch (provenance) {
    // The enum names are kept for stored manifests, but the visible label only claims
    // what is true: the record was fetched from the live API. Its contents are not verified.
    case "VERIFIED_ZENODO_API":
      return "FETCHED FROM ZENODO"
    case "VERIFIED_GITHUB_API":
      return "FETCHED FROM GITHUB"
    case "LOCAL_LEDGER":
      return "LOCAL LEDGER"
    case "UNVERIFIED_MODEL_CITATION":
      return "UNVERIFIED MODEL CITATION"
  }
}

export function extractZenodoDoiOrRecordKey(raw?: string | null): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  const doiMatch = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/.exec(trimmed)
  if (doiMatch) {
    return doiMatch[1].replace(/[.,;:)\]]+$/, "").toLowerCase()
  }
  const recMatch = /zenodo\.org\/records\/(\d+)/i.exec(trimmed)
  if (recMatch) {
    return `10.5281/zenodo.${recMatch[1]}`
  }
  return null
}

export function extractGithubRepoKey(rawUrl?: string | null): string | null {
  if (!rawUrl) return null
  try {
    const u = new URL(rawUrl.trim())
    if (u.hostname.toLowerCase() !== "github.com") return null
    const parts = u.pathname.split("/").filter(Boolean)
    if (parts.length < 2) return null
    const owner = parts[0].toLowerCase()
    const repo = parts[1].replace(/\.git$/i, "").toLowerCase()
    const reserved = new Set(["settings", "login", "orgs", "topics", "search", "marketplace", "notifications"])
    if (reserved.has(owner)) return null
    return `${owner}/${repo}`
  } catch {
    return null
  }
}

export function resolveResearchItemProvenance(
  item: Pick<ResearchItem, "source" | "provenance" | "doi" | "url">,
): ResearchProvenance {
  if (item.provenance) return item.provenance
  const doiKey = extractZenodoDoiOrRecordKey(item.doi ?? item.url)
  if (doiKey && findLedgerRecord(doiKey)) return "LOCAL_LEDGER"
  return "UNVERIFIED_MODEL_CITATION"
}

export function buildVerifiedCitationContext(items: readonly ResearchItem[]): VerifiedCitationContext {
  const zenodoKeys = new Set<string>()
  const githubRepoKeys = new Set<string>()
  for (const item of items) {
    const prov = item.provenance
    if (prov === "VERIFIED_ZENODO_API") {
      if (item.doi) zenodoKeys.add(item.doi.trim().toLowerCase())
      const fromUrl = extractZenodoDoiOrRecordKey(item.url)
      if (fromUrl) zenodoKeys.add(fromUrl)
      if (item.url) zenodoKeys.add(item.url.trim().toLowerCase().replace(/\/+$/, ""))
    } else if (prov === "VERIFIED_GITHUB_API") {
      const ghKey = extractGithubRepoKey(item.url)
      if (ghKey) githubRepoKeys.add(ghKey)
      if (item.title.includes("/")) githubRepoKeys.add(item.title.trim().toLowerCase())
    }
  }
  return { zenodoKeys, githubRepoKeys }
}

/**
 * Classifies external research / repository citation URLs in Markdown responses:
 * - `VERIFIED_ZENODO_API` / `VERIFIED_GITHUB_API` when matched against live REST API results
 * - `LOCAL_LEDGER` when matched against `VERIFIED_EVIDENCE_LEDGER`
 * - `UNVERIFIED_MODEL_CITATION` for external DOIs, Zenodo/arXiv papers, or GitHub repos not backed by either
 * - `null` for internal routes or non-citation URLs
 */
export function classifyCitationUrlProvenance(
  href: string,
  verifiedCtx?: VerifiedCitationContext | null,
): ResearchProvenance | null {
  const raw = (href ?? "").trim()
  if (!raw || raw.startsWith("/") || raw.startsWith("#")) return null
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return null
  }
  const host = parsed.hostname.toLowerCase()
  const isZenodoOrDoi =
    host === "zenodo.org" ||
    host === "www.zenodo.org" ||
    host === "sandbox.zenodo.org" ||
    host === "doi.org" ||
    host === "dx.doi.org"
  const isArxiv = host === "arxiv.org" || host === "www.arxiv.org"
  const ghKey = extractGithubRepoKey(raw)

  if (!isZenodoOrDoi && !isArxiv && !ghKey) return null

  if (ghKey) {
    if (verifiedCtx?.githubRepoKeys.has(ghKey)) return "VERIFIED_GITHUB_API"
    return "UNVERIFIED_MODEL_CITATION"
  }

  const doiKey = extractZenodoDoiOrRecordKey(raw)
  const normUrl = raw.toLowerCase().replace(/\/+$/, "")
  if (
    verifiedCtx &&
    ((doiKey && verifiedCtx.zenodoKeys.has(doiKey)) || verifiedCtx.zenodoKeys.has(normUrl))
  ) {
    return "VERIFIED_ZENODO_API"
  }
  if (doiKey && findLedgerRecord(doiKey)) {
    return "LOCAL_LEDGER"
  }
  return "UNVERIFIED_MODEL_CITATION"
}

/** Words that describe the request itself, not its topic; ignored when matching the ledger. */
const LEDGER_QUERY_FILLER = new Set([
  "find", "search", "show", "list", "get", "me", "my", "related", "relevant", "papers", "paper",
  "records", "record", "repos", "repo", "repositories", "zenodo", "github", "prior", "art",
  "citations", "citation", "bibtex", "doi", "dois", "about", "any", "what", "which", "are", "is",
  "this", "that", "file", "dna", "qasm",
])

/**
 * Deterministic offline / local-ledger search over `VERIFIED_EVIDENCE_LEDGER` records with DOIs.
 * Every returned record is explicitly tagged `provenance: "LOCAL_LEDGER"`.
 */
export function searchLocalLedgerPriorArt(
  query?: string,
  limit = 5,
  opts: { requireMatch?: boolean } = {},
): ResearchItem[] {
  // requireMatch (default true): only return pinned records that share a keyword with the
  // query, so an unrelated question gets "no match" rather than the same fixed list.
  const requireMatch = opts.requireMatch ?? true
  const keywords = extractCoreKeywords(query?.trim() || "qec stabilizer heavy-hex", 16)
    .map((w) => w.toLowerCase())
    .filter((w) => !LEDGER_QUERY_FILLER.has(w))
    .slice(0, 8)
  const ledger = VERIFIED_EVIDENCE_LEDGER.filter(
    (r) =>
      Boolean(r.doi) &&
      filterExcludedResearchItems([
        { doi: r.doi, title: `${r.title} ${r.zenodoTitle ?? ""}`, summary: r.summary },
      ]).length === 1,
  )
  const scored = ledger.map((rec, idx) => {
    const hay = `${rec.id} ${rec.shortCode ?? ""} ${rec.title} ${rec.zenodoTitle ?? ""} ${rec.summary} ${rec.metrics} ${rec.backend}`.toLowerCase()
    let hits = 0
    for (const kw of keywords) {
      if (hay.includes(kw)) hits += 1
    }
    return { rec, hits, score: hits * 10 - idx }
  })
  return scored
    .filter((entry) => !requireMatch || entry.hits > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ rec }) => ({
      id: `ledger:${rec.id}`,
      source: "zenodo" as const,
      title: rec.zenodoTitle ?? rec.title,
      summary: `${rec.summary} [${rec.verdictLabel ?? rec.verdict}]`,
      url: `https://doi.org/${rec.doi}`,
      doi: rec.doi,
      publishedAt: "2026",
      resourceType: "publication",
      matchedPass: "ecosystem" as const,
      provenance: "LOCAL_LEDGER" as const,
    }))
}

export function formatManifestEntry(item: ResearchItem): string {
  return JSON.stringify(
    {
      id: item.id,
      source: item.source,
      provenance: resolveResearchItemProvenance(item),
      title: item.title,
      ...(item.doi ? { doi: item.doi } : {}),
      url: item.url,
      matchedPass: item.matchedPass ?? "canonical",
    },
    null,
    2,
  )
}
