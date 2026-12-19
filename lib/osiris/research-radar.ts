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
  zenodoEcosystemQuery: string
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
  const zenodoCore = coreKeywords.slice(0, 3).join(" ")
  const zenodoEcosystemQuery = zenodoCore
    ? `${zenodoCore} ${ecosystemAnchor}`
    : ecosystemAnchor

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
    zenodoEcosystemQuery,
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

export function stripHtmlSummary(rawHtml?: string | null, maxLen = 240): string {
  const clean = sanitizeExternalText(rawHtml, maxLen)
  return clean || "No abstract available."
}

export async function fetchZenodoRecords(
  q: string,
  size: number,
  token?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ResearchItem[]> {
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
    if (!res.ok) return []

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
      title: sanitizeExternalText(hit.metadata?.title, 200) || "Untitled Zenodo Record",
      summary: stripHtmlSummary(hit.metadata?.description),
      url: hit.links?.self_html ?? hit.links?.html ?? `https://zenodo.org/records/${hit.id}`,
      doi: hit.doi,
      authors: (hit.metadata?.creators ?? [])
        .map((c) => sanitizeExternalText(c.name, 80))
        .filter((n): n is string => Boolean(n))
        .slice(0, 4),
      publishedAt: hit.metadata?.publication_date,
      resourceType: hit.metadata?.resource_type?.type ?? "publication",
      provenance: "VERIFIED_ZENODO_API",
    }))
    return filterExcludedResearchItems(items).slice(0, size)
  } catch {
    return []
  }
}

async function fetchGitHubReposWithStatus(
  q: string,
  perPage: number,
  token?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: number; items: ResearchItem[] }> {
  const url = new URL("https://api.github.com/search/repositories")
  url.searchParams.set("q", q)
  url.searchParams.set("sort", "stars")
  url.searchParams.set("order", "desc")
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
    if (!res.ok) return { status: res.status, items: [] }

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
      title: sanitizeExternalText(repo.full_name, 140) || repo.full_name,
      summary: repo.description
        ? sanitizeExternalText(repo.description, 240)
        : "No repository description.",
      url: repo.html_url,
      stars: repo.stargazers_count,
      language: repo.language,
      publishedAt: repo.updated_at,
      resourceType: "repository",
      provenance: "VERIFIED_GITHUB_API",
    }))
    return { status: res.status, items: filterExcludedResearchItems(items).slice(0, perPage) }
  } catch {
    return { status: 0, items: [] }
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

  const [initialCanonical, initialEcosystem] = await Promise.all([
    fetchZenodoRecords(decomposed.canonicalQuery, limit, opts.token, fetchImpl),
    fetchZenodoRecords(decomposed.zenodoEcosystemQuery, limit, opts.token, fetchImpl),
  ])

  let canonicalItems = initialCanonical
  if (
    canonicalItems.length === 0 &&
    decomposed.broadenedCanonicalQuery &&
    decomposed.broadenedCanonicalQuery !== decomposed.canonicalQuery
  ) {
    canonicalItems = await fetchZenodoRecords(
      decomposed.broadenedCanonicalQuery,
      limit,
      opts.token,
      fetchImpl,
    )
  }

  // No topic-free fallback here: if no OSIRIS / DNA-Lang record matches the query's own
  // terms, this pass returns nothing rather than padding results with unrelated records.
  const ecosystemItems = initialEcosystem

  return {
    items: fuseRankedResearchItems({ canonicalItems, ecosystemItems, limit }),
    decomposed,
  }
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
    fetchGitHubReposWithStatus(decomposed.canonicalQuery, limit, opts.token, fetchImpl),
    decomposed.verifiedGithubHandles.length > 0
      ? fetchGitHubReposWithStatus(decomposed.githubEcosystemQuery, limit, opts.token, fetchImpl)
      : Promise.resolve({ status: 200, items: [] as ResearchItem[] }),
  ])

  let canonicalItems = canonicalResp.items
  if (
    canonicalItems.length === 0 &&
    decomposed.broadenedCanonicalQuery &&
    decomposed.broadenedCanonicalQuery !== decomposed.canonicalQuery
  ) {
    const retryCanonical = await fetchGitHubReposWithStatus(
      decomposed.broadenedCanonicalQuery,
      limit,
      opts.token,
      fetchImpl,
    )
    canonicalItems = retryCanonical.items
  }

  let validHandles = [...decomposed.verifiedGithubHandles]
  let ecosystemItems = ecosystemResp.items

  // HTTP 422 guardrail: GitHub Search rejects the entire query if ANY `user:` qualifier
  // does not exist. Isolate and drop invalid handles instead of failing Pass 2.
  if (ecosystemResp.status === 422 && validHandles.length > 0) {
    const perHandle = await Promise.all(
      validHandles.map(async (handle) => {
        const singleQ = [coreTerms, `user:${handle}`].filter(Boolean).join(" ").trim()
        const res = await fetchGitHubReposWithStatus(singleQ, limit, opts.token, fetchImpl)
        return { handle, status: res.status, items: res.items }
      }),
    )
    validHandles = perHandle.filter((r) => r.status !== 422).map((r) => r.handle)
    ecosystemItems = perHandle.filter((r) => r.status !== 422).flatMap((r) => r.items)
  }

  // No topic-free fallback: listing every repo under the ecosystem handles when none
  // matches the query would return the same unrelated repos for every search.

  return {
    items: fuseRankedResearchItems({ canonicalItems, ecosystemItems, limit }),
    decomposed,
    validGithubHandles: validHandles,
  }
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
