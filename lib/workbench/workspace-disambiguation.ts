/**
 * Non-destructive Cloud Workspace deduplication and title disambiguation.
 *
 * Cloud workspaces frequently accumulate repeated saves or forks of the same starter circuit
 * (e.g., two "5Q Repetition Syndrome Check (All-to-All)" rows or two "Log-Depth GHZ-4 State (Fork)"
 * rows). Without deleting any user data:
 *   1. Trailing "(Fork)" / "[Fork]" suffixes are separated into a clean `isFork` badge + `cleanTitle`.
 *   2. Each entry receives a deterministic 4-hex content hash (`#80bf`) and relative timestamp (`2h ago`).
 *   3. Exact `(cleanTitle, language, contentSha256)` duplicates are collapsed by default into one primary
 *      item (preferring the active project if selected, otherwise the newest revision), while exposing
 *      `collapsedDuplicateCount` so the user can expand all revisions at any time.
 *
 * Erasable TypeScript, relative `.ts` imports only, so `node --test` can load it directly.
 */
import { sha256Hex } from "../quantum/engine.ts"

export interface CloudWorkspaceLike {
  id: string
  name: string
  language: "dnalang" | "openqasm3"
  sourceCode: string
  updatedAt: string
}

export interface DisambiguatedCloudProject<T extends CloudWorkspaceLike = CloudWorkspaceLike> {
  project: T
  cleanTitle: string
  isFork: boolean
  contentSha256: string
  /** 4-char lowercase hex prefix without `#`, e.g. `"80bf"`. */
  shortHash: string
  /** Formatted `#80bf` badge text. */
  hashBadge: string
  relativeTime: string
  /** True when another workspace item shares the same normalized `cleanTitle`. */
  hasTitleCollision: boolean
  /** Total identical `(cleanTitle, language, contentSha256)` rows grouped under this item (>= 1). */
  identicalCount: number
  /** IDs of secondary identical rows collapsed under this primary row. */
  collapsedIds: string[]
}

export interface DisambiguatedWorkspaceResult<T extends CloudWorkspaceLike = CloudWorkspaceLike> {
  items: Array<DisambiguatedCloudProject<T>>
  totalRawCount: number
  collapsedDuplicateCount: number
}

const FORK_SUFFIX_RE = /(?:\s*(?:\(\s*fork\s*\)|\[\s*fork\s*\]|—\s*fork|-\s*fork))+$/i

export function parseForkTitle(rawName: string): { cleanTitle: string; isFork: boolean } {
  const trimmed = rawName.trim()
  if (!trimmed) return { cleanTitle: "Untitled Circuit", isFork: false }
  const isFork = FORK_SUFFIX_RE.test(trimmed) || /\(\s*fork\s*\)/i.test(trimmed)
  const stripped = trimmed.replace(FORK_SUFFIX_RE, "").replace(/\s*\(\s*fork\s*\)/gi, "").trim()
  return {
    cleanTitle: stripped || trimmed,
    isFork,
  }
}

export function formatRelativeTimestamp(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return "saved"
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return "saved"
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000))
  if (diffSec < 45) return "just now"
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  const diffDay = Math.floor(diffHr / 24)
  if (diffDay < 14) return `${diffDay}d ago`
  const diffWk = Math.floor(diffDay / 7)
  if (diffWk < 8) return `${diffWk}w ago`
  return new Date(parsed).toISOString().slice(0, 10)
}

function timestampScore(iso: string): number {
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : 0
}

export function disambiguateCloudProjects<T extends CloudWorkspaceLike>(
  projects: readonly T[],
  options: {
    activeProjectId?: string | null
    nowMs?: number
    collapseIdentical?: boolean
  } = {},
): DisambiguatedWorkspaceResult<T> {
  const nowMs = options.nowMs ?? Date.now()
  const activeId = options.activeProjectId ?? null
  const collapseIdentical = options.collapseIdentical ?? true

  const enriched = projects.map((project) => {
    const { cleanTitle, isFork } = parseForkTitle(project.name)
    const normalizedSource = (project.sourceCode ?? "").replace(/\r\n/g, "\n").trim()
    const contentSha256 = sha256Hex(normalizedSource)
    const shortHash = contentSha256.slice(0, 4)
    return {
      project,
      cleanTitle,
      titleKey: cleanTitle.toLowerCase(),
      isFork,
      contentSha256,
      shortHash,
      hashBadge: `#${shortHash}`,
      relativeTime: formatRelativeTimestamp(project.updatedAt, nowMs),
    }
  })

  // Count distinct visible items per normalized cleanTitle
  const titleCounts = new Map<string, number>()
  for (const item of enriched) {
    titleCounts.set(item.titleKey, (titleCounts.get(item.titleKey) ?? 0) + 1)
  }

  if (!collapseIdentical) {
    return {
      totalRawCount: projects.length,
      collapsedDuplicateCount: 0,
      items: enriched.map((e) => ({
        project: e.project,
        cleanTitle: e.cleanTitle,
        isFork: e.isFork,
        contentSha256: e.contentSha256,
        shortHash: e.shortHash,
        hashBadge: e.hashBadge,
        relativeTime: e.relativeTime,
        hasTitleCollision: (titleCounts.get(e.titleKey) ?? 0) > 1,
        identicalCount: 1,
        collapsedIds: [],
      })),
    }
  }

  // Group exact (titleKey, isFork, language, contentSha256) duplicates while preserving first-seen order
  const groups = new Map<string, typeof enriched>()
  const groupOrder: string[] = []
  for (const item of enriched) {
    const exactKey = `${item.titleKey}::${item.isFork ? "fork" : "orig"}::${item.project.language}::${item.contentSha256}`
    const existing = groups.get(exactKey)
    if (existing) {
      existing.push(item)
    } else {
      groups.set(exactKey, [item])
      groupOrder.push(exactKey)
    }
  }

  // Recompute title collisions across post-collapse groups so distinct hashes with the same title still flag collision
  const postCollapseTitleCounts = new Map<string, number>()
  for (const key of groupOrder) {
    const members = groups.get(key)!
    const tk = members[0].titleKey
    postCollapseTitleCounts.set(tk, (postCollapseTitleCounts.get(tk) ?? 0) + 1)
  }

  let collapsedDuplicateCount = 0
  const items: Array<DisambiguatedCloudProject<T>> = []

  for (const key of groupOrder) {
    const members = groups.get(key)!
    // Pick active project if it belongs to this identical group, otherwise pick the most recently updated member
    const sorted = [...members].sort((a, b) => {
      if (activeId && a.project.id === activeId) return -1
      if (activeId && b.project.id === activeId) return 1
      return timestampScore(b.project.updatedAt) - timestampScore(a.project.updatedAt)
    })
    const primary = sorted[0]
    const collapsedIds = sorted.slice(1).map((m) => m.project.id)
    collapsedDuplicateCount += collapsedIds.length

    items.push({
      project: primary.project,
      cleanTitle: primary.cleanTitle,
      isFork: primary.isFork,
      contentSha256: primary.contentSha256,
      shortHash: primary.shortHash,
      hashBadge: primary.hashBadge,
      relativeTime: primary.relativeTime,
      hasTitleCollision:
        (postCollapseTitleCounts.get(primary.titleKey) ?? 0) > 1 ||
        (titleCounts.get(primary.titleKey) ?? 0) > 1,
      identicalCount: members.length,
      collapsedIds,
    })
  }

  return {
    items,
    totalRawCount: projects.length,
    collapsedDuplicateCount,
  }
}

// A visual grouping only. Related titles are not proof of common ancestry.
// Keep every ID selectable, even for identical bytes and cross-language forks.
export function projectGroups<T extends CloudWorkspaceLike>(projects: readonly T[], activeId: string | null) {
  const { items } = disambiguateCloudProjects(projects, { collapseIdentical: false })
  const groups = new Map<string, typeof items>()
  for (const item of items) {
    const key = item.cleanTitle.replace(/\s*\(opt d=\d+\)$/i, "").trim().toLowerCase()
    const rows = groups.get(key) ?? []
    rows.push(item)
    groups.set(key, rows)
  }
  return Array.from(groups, ([key, rows]) => {
    const parent = rows.find(r => r.project.id === activeId) ?? rows.find(r => !r.isFork) ?? rows[0]
    return { key, parent, others: rows.filter(r => r !== parent) }
  })
}

// Cloud rail groups exact source bytes, independent of save name and the four-character display badge.
// Treat byte-identical empty drafts as separate work until the user has entered source.
export function revisionGroups<T extends CloudWorkspaceLike>(projects: readonly T[], activeId:string|null) {
  const {items} = disambiguateCloudProjects(projects,{collapseIdentical:false})
  const groups = new Map<string,typeof items>()
  for (const item of items) {
    const bytes = item.project.sourceCode
    const key = bytes ? sha256Hex(bytes) : "draft:"+item.project.id
    const list = groups.get(key) ?? []
    list.push(item)
    groups.set(key,list)
  }
  return Array.from(groups,([key,rows])=>{
    rows.sort((a,b)=>timestampScore(b.project.updatedAt)-timestampScore(a.project.updatedAt))
    const parent = rows.find(r=>r.project.id===activeId) ?? rows[0]
    return {key, parent, others:rows.filter(r=>r!==parent)}
  })
}
