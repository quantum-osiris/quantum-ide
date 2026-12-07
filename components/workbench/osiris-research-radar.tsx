"use client"

import { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { BookOpen, Copy, ExternalLink, FileJson, GitBranch, LogIn, Search, Sparkles } from "lucide-react"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"
import {
  formatBibtex,
  formatManifestEntry,
  type DecomposedResearchQueries,
  type ResearchItem,
} from "@/lib/osiris/research-radar"

export function OsirisResearchRadarPanel({
  activeFile,
  activeSource,
  initialOrgId = "",
  onCiteInEditor,
  onCiteInManifest,
  onAskCopilot,
  onLoadReferenceCircuit,
}: {
  activeFile: string
  activeSource: string
  initialOrgId?: string
  onCiteInEditor?: (citationComment: string) => void
  onCiteInManifest?: (manifestJson: string) => void
  onAskCopilot?: (prompt: string) => void
  onLoadReferenceCircuit?: (item: ResearchItem) => void
}) {
  const [authStatus, setAuthStatus] = useState<"checking" | "guest" | "authenticated">("checking")
  const [orgId, setOrgId] = useState(initialOrgId)
  const [query, setQuery] = useState("")
  const [autoScan, setAutoScan] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [resolvedQuery, setResolvedQuery] = useState<string | null>(null)
  const [decomposed, setDecomposed] = useState<DecomposedResearchQueries | null>(null)
  const [items, setItems] = useState<ResearchItem[]>([])
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [copiedManifestId, setCopiedManifestId] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    const client = getOsirisRealtimeClient()
    if (!client) {
      queueMicrotask(() => {
        if (active) setAuthStatus("guest")
      })
      return () => {
        active = false
      }
    }

    const hydrate = async () => {
      try {
        const res = await fetch("/api/osiris/onboarding", { cache: "no-store" })
        if (!active || !res.ok) return
        const data = (await res.json().catch(() => null)) as { orgId?: string | null } | null
        if (active && data?.orgId) {
          setOrgId((prev) => prev || String(data.orgId))
        }
      } catch {
        /* non-fatal */
      }
    }

    void client.auth
      .getUser()
      .then(({ data }) => {
        if (!active) return
        if (data.user) {
          setAuthStatus("authenticated")
          void hydrate()
        } else {
          setAuthStatus("guest")
        }
      })
      .catch(() => {
        if (active) setAuthStatus("guest")
      })

    const { data: sub } = client.auth.onAuthStateChange((_e, session) => {
      if (!active) return
      if (session?.user) {
        setAuthStatus("authenticated")
        void hydrate()
      } else {
        setAuthStatus("guest")
      }
    })

    return () => {
      active = false
      sub.subscription.unsubscribe()
    }
  }, [])

  const effectiveOrgId = orgId.trim() || initialOrgId.trim()
  const isAuthenticated = authStatus === "authenticated"

  const runSearch = useCallback(async () => {
    if (!isAuthenticated) {
      setError("Sign in at /auth to scan Zenodo DOIs and GitHub repositories.")
      return
    }
    setLoading(true)
    setError(null)
    try {
      const res = await fetch("/api/osiris/research-radar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          ...(effectiveOrgId ? { orgId: effectiveOrgId } : {}),
          ...(query.trim() ? { query: query.trim() } : {}),
          activeFile,
          activeSource: activeSource.slice(0, 10_000),
          limit: 6,
        }),
      })
      const data = (await res.json().catch(() => null)) as {
        query?: string
        decomposedQueries?: DecomposedResearchQueries
        combined?: ResearchItem[]
        error?: string
      } | null
      if (!res.ok) {
        setError(data?.error ?? `Research Radar request failed (${res.status})`)
        return
      }
      setResolvedQuery(data?.query ?? null)
      setDecomposed(data?.decomposedQueries ?? null)
      setItems(Array.isArray(data?.combined) ? data.combined : [])
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error contacting Research Radar")
    } finally {
      setLoading(false)
    }
  }, [isAuthenticated, effectiveOrgId, query, activeFile, activeSource])

  useEffect(() => {
    if (!autoScan || !isAuthenticated) return
    const timer = window.setTimeout(() => {
      void runSearch()
    }, 900)
    return () => window.clearTimeout(timer)
  }, [autoScan, isAuthenticated, activeFile, activeSource, runSearch])

  const copyBibtex = async (item: ResearchItem) => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return
    try {
      await navigator.clipboard.writeText(formatBibtex(item))
      setCopiedId(item.id)
      window.setTimeout(() => setCopiedId(null), 1500)
    } catch {
      /* ignore clipboard error */
    }
  }

  const citeManifest = async (item: ResearchItem) => {
    const manifestJson = formatManifestEntry(item)
    if (onCiteInManifest) {
      onCiteInManifest(manifestJson)
    } else if (typeof navigator !== "undefined" && navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(manifestJson)
      } catch {
        /* ignore clipboard error */
      }
    }
    setCopiedManifestId(item.id)
    window.setTimeout(() => setCopiedManifestId(null), 1500)
  }

  return (
    <div className="flex h-full flex-col gap-3 text-xs">
      <div className="space-y-2 rounded-md border border-border bg-muted/20 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-semibold">
            <BookOpen className="h-3.5 w-3.5 text-primary" />
            <span>Similar Research &amp; Prior Art (Two-Pass RRF)</span>
          </div>
          {isAuthenticated ? (
            <label className="flex items-center gap-1 text-[10px] text-muted-foreground">
              <input
                type="checkbox"
                checked={autoScan}
                onChange={(e) => setAutoScan(e.target.checked)}
              />
              <span>Auto-scan</span>
            </label>
          ) : authStatus !== "checking" ? (
            <Link
              href="/auth"
              className="inline-flex items-center gap-1 rounded bg-cyan-500 px-2 py-0.5 text-[10px] font-semibold text-slate-950 hover:bg-cyan-400"
            >
              <LogIn className="h-3 w-3" />
              Sign in
            </Link>
          ) : null}
        </div>

        <div className="flex gap-1.5">
          <input
            type="text"
            value={query}
            disabled={!isAuthenticated}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Research radar keywords"
            placeholder={
              isAuthenticated
                ? "Keywords (Canonical Physics + OSIRIS/DNA-Lang two-pass)"
                : "Sign in to search Zenodo & GitHub prior art"
            }
            className="flex-1 rounded border border-border bg-background px-2 py-1 text-[11px] disabled:opacity-50"
          />
          <button
            type="button"
            disabled={loading || !isAuthenticated}
            onClick={() => {
              void runSearch()
            }}
            className="inline-flex items-center gap-1 rounded bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground disabled:opacity-40"
          >
            <Search className="h-3 w-3" />
            {loading ? "Scanning..." : "Scan"}
          </button>
        </div>
        {resolvedQuery && (
          <div className="space-y-0.5 font-mono text-[10px] text-muted-foreground">
            <p>Pass 1 (Physics): {decomposed?.canonicalQuery ?? resolvedQuery}</p>
            {decomposed?.strippedProprietaryTerms?.length ? (
              <p className="text-cyan-400/90">
                Pass 2 (Ecosystem): OSIRIS / DNA-Lang scoped ({decomposed.strippedProprietaryTerms.join(", ")} isolated)
              </p>
            ) : null}
          </div>
        )}
        {error && <p className="text-[11px] text-destructive">{error}</p>}
      </div>

      <div className="flex-1 space-y-2 overflow-auto pr-1">
        {items.length === 0 && !loading && (
          <p className="text-muted-foreground leading-relaxed">
            {isAuthenticated
              ? "Click Scan to retrieve matching Zenodo DOIs and GitHub repositories using Two-Pass RRF."
              : "Sign in to search Zenodo papers, datasets, and GitHub quantum reference implementations."}
          </p>
        )}

        {items.map((item) => {
          const isEcosystem = item.matchedPass === "ecosystem" || item.matchedPass === "both"
          return (
            <div key={item.id} className="space-y-1.5 rounded-md border border-border bg-card/70 p-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {item.source === "zenodo" ? (
                    <BookOpen className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                  ) : (
                    <GitBranch className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  )}
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noreferrer"
                    className="font-medium hover:underline"
                  >
                    {item.title}
                  </a>
                </div>
                <a
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Open ${item.title}`}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>

              <p className="text-[11px] text-muted-foreground">{item.summary}</p>

              <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-muted-foreground">
                <span className="uppercase">{item.source}</span>
                <span
                  className={
                    isEcosystem
                      ? "rounded bg-cyan-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-cyan-300"
                      : "rounded bg-muted px-1.5 py-0.5 text-[9px] text-muted-foreground"
                  }
                >
                  {item.matchedPass === "both"
                    ? "OSIRIS + Canonical"
                    : isEcosystem
                      ? "OSIRIS Ecosystem"
                      : "Canonical Physics"}
                </span>
                {item.doi && <span>DOI: {item.doi}</span>}
                {typeof item.stars === "number" && <span>★ {item.stars.toLocaleString()}</span>}
                {item.language && <span>{item.language}</span>}
              </div>

              <div className="flex flex-wrap gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    void copyBibtex(item)
                  }}
                  className="inline-flex items-center gap-1 rounded border border-border px-2 py-0.5 text-[10px] hover:bg-muted"
                >
                  <Copy className="h-2.5 w-2.5" />
                  {copiedId === item.id ? "Copied BibTeX" : "BibTeX"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void citeManifest(item)
                  }}
                  className="inline-flex items-center gap-1 rounded border border-border px-2 py-0.5 text-[10px] hover:bg-muted"
                >
                  <FileJson className="h-2.5 w-2.5" />
                  {copiedManifestId === item.id ? "Copied Manifest" : "Cite in Manifest"}
                </button>
                {onCiteInEditor && (
                  <button
                    type="button"
                    onClick={() =>
                      onCiteInEditor(
                        `// Experiment Brief Citation (${item.source.toUpperCase()}): ${item.title}${item.doi ? ` · DOI ${item.doi}` : ""} · ${item.url}`,
                      )
                    }
                    className="rounded border border-cyan-500/35 bg-cyan-500/10 px-2 py-0.5 text-[10px] text-cyan-200 hover:bg-cyan-500/20"
                  >
                    Cite in Experiment Brief
                  </button>
                )}
                {onLoadReferenceCircuit && (
                  <button
                    type="button"
                    onClick={() => onLoadReferenceCircuit(item)}
                    className="rounded border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-200 hover:bg-emerald-500/20"
                  >
                    Load Reference Circuit
                  </button>
                )}
                {onAskCopilot && (
                  <button
                    type="button"
                    onClick={() =>
                      onAskCopilot(
                        `Compare my active file (${activeFile}) against "${item.title}" (${item.doi ? `DOI ${item.doi}` : item.url}): ${item.summary}`,
                      )
                    }
                    className="inline-flex items-center gap-1 rounded border border-primary/40 bg-primary/10 px-2 py-0.5 text-[10px] text-primary hover:bg-primary/20"
                  >
                    <Sparkles className="h-2.5 w-2.5" />
                    Ask Copilot
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
