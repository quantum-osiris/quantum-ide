/**
 * Pure Research Radar utilities: technical query extraction, Zenodo/GitHub response
 * normalization, and BibTeX citation formatting (Sprint 2).
 *
 * Uses only erasable TypeScript so `node --test` and API routes can import it directly.
 */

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
}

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

export function stripHtmlSummary(rawHtml?: string | null, maxLen = 240): string {
  if (!rawHtml) return "No abstract available."
  const clean = rawHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
  return clean ? clean.slice(0, maxLen) : "No abstract available."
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
  url.searchParams.set("size", String(size))

  const headers: Record<string, string> = { Accept: "application/json" }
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

    return (data.hits?.hits ?? []).map((hit) => ({
      id: `zenodo:${hit.id}`,
      source: "zenodo",
      title: hit.metadata?.title ?? "Untitled Zenodo Record",
      summary: stripHtmlSummary(hit.metadata?.description),
      url: hit.links?.self_html ?? hit.links?.html ?? `https://zenodo.org/records/${hit.id}`,
      doi: hit.doi,
      authors: (hit.metadata?.creators ?? [])
        .map((c) => c.name)
        .filter((n): n is string => Boolean(n))
        .slice(0, 4),
      publishedAt: hit.metadata?.publication_date,
      resourceType: hit.metadata?.resource_type?.type ?? "publication",
    }))
  } catch {
    return []
  }
}

export async function fetchGitHubRepos(
  q: string,
  perPage: number,
  token?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ResearchItem[]> {
  const url = new URL("https://api.github.com/search/repositories")
  url.searchParams.set("q", q)
  url.searchParams.set("sort", "stars")
  url.searchParams.set("order", "desc")
  url.searchParams.set("per_page", String(perPage))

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
    if (!res.ok) return []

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

    return (data.items ?? []).map((repo) => ({
      id: `github:${repo.id}`,
      source: "github",
      title: repo.full_name,
      summary: repo.description ?? "No repository description.",
      url: repo.html_url,
      stars: repo.stargazers_count,
      language: repo.language,
      publishedAt: repo.updated_at,
      resourceType: "repository",
    }))
  } catch {
    return []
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
