"use client"

import { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import {
  AlertTriangle,
  BookOpen,
  Copy,
  Database,
  ExternalLink,
  FileJson,
  GitBranch,
  LogIn,
  Search,
  ShieldCheck,
  Sparkles,
} from "lucide-react"

import { useNativeNeon } from "@/components/neon-mode"
import { verifiedNeonScope, type VerifiedScope } from "./verified-neon-scope"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"

import {
  formatBibtex,
  describeSourceStatus,
  formatManifestEntry,
  provenanceBadgeLabel,
  resolveResearchItemProvenance,
  searchLocalLedgerPriorArt,
  type DecomposedResearchQueries,
  type ResearchItem,
  type ResearchProvenance,
  type ResearchSourceStatus,
} from "@/lib/osiris/research-radar"
import { comparisonPrompt } from "@/lib/osiris/research-prompts"

function provenanceBadgeClasses(provenance: ResearchProvenance): {
  cls: string
  tooltip: string
} {
  switch (provenance) {
    case "VERIFIED_ZENODO_API":
      return {
        cls: "border-emerald-500/40 bg-emerald-950/55 text-emerald-200",
        tooltip:
          "Fetched live from the Zenodo REST API (zenodo.org/api/records). This shows where the record came from; its contents are not independently verified.",
      }

    case "VERIFIED_GITHUB_API":
      return {
        cls: "border-emerald-500/40 bg-emerald-950/55 text-emerald-200",
        tooltip:
          "Fetched live from the GitHub Search REST API (api.github.com/search/repositories). This shows where the repository came from; its contents are not independently verified.",
      }

    case "LOCAL_LEDGER":
      return {
        cls: "border-violet-500/40 bg-violet-950/55 text-violet-200",
        tooltip:
          "Resolved from pinned Quantum Agent Lab Published Evidence Ledger (VERIFIED_EVIDENCE_LEDGER)",
      }

    case "UNVERIFIED_MODEL_CITATION":
      return {
        cls: "border-amber-500/45 bg-amber-950/55 text-amber-200",
        tooltip:
          "Model citation not verified against live Zenodo/GitHub REST APIs or local ledger",
      }
  }
}

export function OsirisResearchRadarPanel({
  visible = true,
  activeFile,
  activeSource,
  initialOrgId = "",
  initialWorkspaceId = "",
  expectedOwner,
  onOpenAccount,
  onCiteInEditor,
  onCiteInManifest,
  onAskCopilot,
  getRelatedExample,
}: {
  visible?: boolean
  activeFile: string
  activeSource: string
  initialOrgId?: string
  initialWorkspaceId?: string
  expectedOwner?: string | null
  onOpenAccount?: () => void
  onCiteInEditor?: (citationComment: string) => void
  onCiteInManifest?: (manifestJson: string) => void
  onAskCopilot?: (prompt: string) => void
  getRelatedExample?: (item: ResearchItem) => { title: string; open: () => void; disabled: boolean } | null
}) {
  const native = useNativeNeon()
  const [scope, setScope] = useState<VerifiedScope | null>(null)
  const [authStatus, setAuthStatus] = useState<
    "checking" | "guest" | "authenticated"
  >("checking")

  const [orgId, setOrgId] = useState(initialOrgId)
  const [query, setQuery] = useState("")
  const [autoScan, setAutoScan] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [resolvedQuery, setResolvedQuery] = useState<string | null>(null)

  const [decomposed, setDecomposed] =
    useState<DecomposedResearchQueries | null>(null)

  const [items, setItems] = useState<ResearchItem[]>([])
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [copiedManifestId, setCopiedManifestId] = useState<string | null>(null)

  useEffect(() => {
    let active = true

    if (native) {
      const controller = new AbortController()
      void verifiedNeonScope(expectedOwner, initialOrgId, initialWorkspaceId, controller.signal).catch(() => null).then(data => {
        if (!active) return
        setScope(data)
        setOrgId(data?.orgId ?? "")
        setAuthStatus(data ? "authenticated" : "guest")
      })
      return () => { active = false; controller.abort() }
    }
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
        const res = await fetch("/api/osiris/onboarding", {
          cache: "no-store",
        })

        if (!active || !res.ok) return

        const data = (await res.json().catch(() => null)) as {
          orgId?: string | null
        } | null

        if (active && data?.orgId) {
          setOrgId((prev) => prev || String(data.orgId))
        }
      } catch {
        // Non-fatal onboarding failure.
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

    const { data: sub } = client.auth.onAuthStateChange(
      (_event, session) => {
        if (!active) return

        if (session?.user) {
          setAuthStatus("authenticated")
          void hydrate()
        } else {
          setAuthStatus("guest")
        }
      },
    )

    return () => {
      active = false
      sub.subscription.unsubscribe()
    }
  }, [native, initialOrgId, initialWorkspaceId, expectedOwner])

  const effectiveOrgId = orgId.trim() || initialOrgId.trim()
  const isAuthenticated = authStatus === "authenticated" && (!native || (Boolean(scope) &&
    (!expectedOwner || scope?.owner === expectedOwner) && (!initialOrgId || scope?.orgId === initialOrgId) &&
    (!initialWorkspaceId || scope?.workspaceId === initialWorkspaceId)))

  const loadLocalLedgerFallback = useCallback(() => {
    const ledgerHits = searchLocalLedgerPriorArt(
      `${query} ${activeFile}`,
      5,
      { requireMatch: false },
    )

    setItems(ledgerHits)
    setError(null)
  }, [query, activeFile])

  const runSearch = useCallback(async () => {
    if (!isAuthenticated) {
      setError(
        "Sign in at /auth to scan live Zenodo DOIs and GitHub repositories.",
      )
      return
    }

    setLoading(true)
    setError(null)

    try {
      const res = await fetch("/api/osiris/research-radar", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({
          ...(effectiveOrgId ? { orgId: effectiveOrgId } : {}),
          ...(scope && { workspaceId: scope.workspaceId, expectedOwner: scope.owner }),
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
        status?: { zenodo?: ResearchSourceStatus; github?: ResearchSourceStatus }
        error?: string
      } | null

      if (!res.ok) {
        setError(
          data?.error ??
            `Research Radar request failed (${res.status})`,
        )
        return
      }

      setResolvedQuery(data?.query ?? null)
      setDecomposed(data?.decomposedQueries ?? null)
      // Say when a source could not be searched, so a failure never reads as "no results".
      const searchProblems = ([["Zenodo", data?.status?.zenodo], ["GitHub", data?.status?.github]] as const)
        .filter(([, status]) => status && status.state !== "no_results")
        .map(([source, status]) => describeSourceStatus(source, status))
        .filter(Boolean).join(" ")

      const combined = Array.isArray(data?.combined)
        ? data.combined
        : []

      if (combined.length > 0) {
        setItems(
          combined.map((it) => ({
            ...it,
            provenance:
              it.provenance ??
              "UNVERIFIED_MODEL_CITATION",
          })),
        )
        if (searchProblems) setError(searchProblems)
      } else if (searchProblems) {
        setItems([])
        setError(searchProblems)
      } else {
        setItems([])

        setError(
          `No Zenodo records or GitHub repositories matched "${
            data?.query ?? query
          }". Try different terms, or use Browse Local Ledger for pinned OSIRIS records.`,
        )
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Network error contacting Research Radar",
      )
    } finally {
      setLoading(false)
    }
  }, [
    isAuthenticated,
    scope,
    effectiveOrgId,
    query,
    activeFile,
    activeSource,
  ])

  useEffect(() => {
    if (!visible || !autoScan || !isAuthenticated) return

    const timer = window.setTimeout(() => {
      void runSearch()
    }, 900)

    return () => window.clearTimeout(timer)
  }, [
    visible,
    autoScan,
    isAuthenticated,
    activeFile,
    activeSource,
    runSearch,
  ])

  const copyBibtex = async (item: ResearchItem) => {
    if (
      typeof navigator === "undefined" ||
      !navigator.clipboard
    ) {
      return
    }

    try {
      await navigator.clipboard.writeText(formatBibtex(item))
      setCopiedId(item.id)

      window.setTimeout(() => {
        setCopiedId(null)
      }, 1500)
    } catch {
      // Clipboard unavailable.
    }
  }

  const citeManifest = async (item: ResearchItem) => {
    const manifestJson = formatManifestEntry(item)

    if (onCiteInManifest) {
      onCiteInManifest(manifestJson)
    } else if (
      typeof navigator !== "undefined" &&
      navigator.clipboard
    ) {
      try {
        await navigator.clipboard.writeText(manifestJson)
      } catch {
        // Clipboard unavailable.
      }
    }

    setCopiedManifestId(item.id)

    window.setTimeout(() => {
      setCopiedManifestId(null)
    }, 1500)
  }

  return (
    <div className="flex h-full min-w-0 flex-col gap-3 overflow-hidden text-xs">
      <div className="space-y-2 rounded-md border border-border bg-muted/20 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 font-semibold">
            <BookOpen className="h-3.5 w-3.5 shrink-0 text-primary" />

            <span className="truncate">
              Similar Research & Prior Art (Two-Pass RRF)
            </span>
          </div>

          {isAuthenticated ? (
            <label className="flex shrink-0 items-center gap-1 text-[10px] text-muted-foreground">
              <input
                type="checkbox"
                checked={autoScan}
                onChange={(e) => setAutoScan(e.target.checked)}
              />

              <span>Auto-scan</span>
            </label>
          ) : authStatus !== "checking" ? (
            native && onOpenAccount ? <button type="button" onClick={onOpenAccount}
              className="rounded bg-primary px-2 py-1 text-primary-foreground">Sign in</button> : <Link
              href={native ? "/?account=neon" : "/auth"}
              className="inline-flex shrink-0 items-center gap-1 rounded bg-cyan-500 px-2 py-0.5 text-[10px] font-semibold text-slate-950 hover:bg-cyan-400"
            >
              <LogIn className="h-3 w-3" />
              Sign in
            </Link>
          ) : null}
        </div>

        <div className="flex min-w-0 gap-1.5">
          <input
            type="text"
            value={query}
            disabled={!isAuthenticated}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Research radar keywords"
            placeholder={
              isAuthenticated
                ? "Keywords (Canonical Physics + Quantum Agent Lab/DNA-Lang two-pass)"
                : "Sign in to search live Zenodo & GitHub prior art"
            }
            className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-[11px] disabled:opacity-50"
          />

          <button
            type="button"
            disabled={loading || !isAuthenticated}
            onClick={() => {
              void runSearch()
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground disabled:opacity-40"
          >
            <Search className="h-3 w-3" />

            {loading ? "Scanning..." : "Scan"}
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10px] text-muted-foreground">
          <span>
            Provenance badges:{" "}

            <code className="font-mono text-emerald-300">
              FETCHED FROM ZENODO/GITHUB
            </code>

            {" · "}

            <code className="font-mono text-violet-300">
              LOCAL LEDGER
            </code>
          </span>

          <button
            type="button"
            data-testid="radar-load-local-ledger-btn"
            onClick={loadLocalLedgerFallback}
            className="inline-flex items-center gap-1 rounded border border-violet-500/35 bg-violet-950/35 px-1.5 py-0.5 font-mono text-[10px] text-violet-200 hover:bg-violet-900/45"
          >
            <Database
              className="h-2.5 w-2.5"
              aria-hidden="true"
            />

            Browse Local Ledger
          </button>
        </div>

        {resolvedQuery && (
          <div className="space-y-0.5 font-mono text-[10px] text-muted-foreground">
            <p className="break-words">
              Pass 1 (Physics):{" "}
              {decomposed?.canonicalQuery ?? resolvedQuery}
            </p>

            {decomposed?.strippedProprietaryTerms?.length ? (
              <p className="break-words text-cyan-400/90">
                Pass 2 (Ecosystem): Quantum Agent Lab / DNA-Lang
                scoped (
                {decomposed.strippedProprietaryTerms.join(", ")}
                {" isolated)"}
              </p>
            ) : null}
          </div>
        )}

        {error && (
          <p className="text-[11px] text-destructive">
            {error}
          </p>
        )}
      </div>

      <div className="flex-1 min-h-0 space-y-2 overflow-auto pr-1">
        {items.length === 0 && !loading && (
          <p className="text-muted-foreground leading-relaxed">
            {isAuthenticated
              ? "Click Scan to retrieve live Zenodo DOIs and GitHub repositories (badged FETCHED FROM ZENODO / FETCHED FROM GITHUB), or Browse Local Ledger for pinned OSIRIS DOIs."
              : "Sign in to search live Zenodo & GitHub APIs, or click Browse Local Ledger to inspect pinned OSIRIS Evidence Ledger DOIs."}
          </p>
        )}

        {items.map((item) => {
          const isEcosystem =
            item.matchedPass === "ecosystem" ||
            item.matchedPass === "both"

          const provenance =
            resolveResearchItemProvenance(item)

          const provStyle =
            provenanceBadgeClasses(provenance)

          const provLabel =
            provenanceBadgeLabel(provenance)

          const relatedExample = getRelatedExample?.(item)

          return (
            <div
              key={item.id}
              data-testid="research-radar-item"
              className="space-y-1.5 rounded-md border border-border bg-card/70 p-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-start gap-1.5">
                  {item.source === "zenodo" ? (
                    <BookOpen className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-400" />
                  ) : (
                    <GitBranch className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  )}

                  <a
                    href={item.url}
                    target="_blank"
                    rel="noreferrer"
                    className="break-words font-medium hover:underline"
                  >
                    {item.title}
                  </a>
                </div>

                <a
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Open ${item.title}`}
                  className="shrink-0 text-muted-foreground hover:text-foreground"
                >
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>

              <p className="break-words text-[11px] text-muted-foreground">
                {item.summary}
              </p>

              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-muted-foreground">
                <span
                  data-testid="research-provenance-badge"
                  data-provenance={provenance}
                  title={provStyle.tooltip}
                  className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${provStyle.cls}`}
                >
                  {provenance ===
                  "UNVERIFIED_MODEL_CITATION" ? (
                    <AlertTriangle
                      className="h-2.5 w-2.5 shrink-0"
                      aria-hidden="true"
                    />
                  ) : provenance === "LOCAL_LEDGER" ? (
                    <Database
                      className="h-2.5 w-2.5 shrink-0"
                      aria-hidden="true"
                    />
                  ) : (
                    <ShieldCheck
                      className="h-2.5 w-2.5 shrink-0"
                      aria-hidden="true"
                    />
                  )}

                  <span>{provLabel}</span>
                </span>

                <span
                  className={
                    isEcosystem
                      ? "rounded bg-cyan-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-cyan-300"
                      : "rounded bg-muted px-1.5 py-0.5 text-[9px] text-muted-foreground"
                  }
                >
                  {item.matchedPass === "both"
                    ? "Quantum Agent Lab + Canonical"
                    : isEcosystem
                      ? "Quantum Agent Lab Ecosystem"
                      : "Canonical Physics"}
                </span>

                {item.doi && (
                  <span>DOI: {item.doi}</span>
                )}

                {typeof item.stars === "number" && (
                  <span>
                    ★ {item.stars.toLocaleString()}
                  </span>
                )}

                {item.language && (
                  <span>{item.language}</span>
                )}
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

                  {copiedId === item.id
                    ? "Copied BibTeX"
                    : "BibTeX"}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    void citeManifest(item)
                  }}
                  className="inline-flex items-center gap-1 rounded border border-border px-2 py-0.5 text-[10px] hover:bg-muted"
                >
                  <FileJson className="h-2.5 w-2.5" />

                  {copiedManifestId === item.id
                    ? "Copied Manifest"
                    : "Cite in Manifest"}
                </button>

                {onCiteInEditor && (
                  <button
                    type="button"
                    onClick={() =>
                      onCiteInEditor(
                        `// Experiment Brief Citation [${provLabel}]: ${item.title}${
                          item.doi
                            ? ` · DOI ${item.doi}`
                            : ""
                        } · ${item.url}`,
                      )
                    }
                    className="rounded border border-cyan-500/35 bg-cyan-500/10 px-2 py-0.5 text-[10px] text-cyan-200 hover:bg-cyan-500/20"
                  >
                    Cite in Experiment Brief
                  </button>
                )}

                {relatedExample && (
                  <button
                    type="button"
                    disabled={relatedExample.disabled}
                    onClick={relatedExample.open}
                    title="Open and simulate a bundled example matched by topic. The research record stays separate."
                    className="rounded border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-50"
                  >
                    Open related local example · {relatedExample.title}
                  </button>
                )}

                {onAskCopilot && (
                  <button
                    type="button"
                    onClick={() =>
                      onAskCopilot(
                        comparisonPrompt(activeFile, "Which assumptions match, and what would I need to check to compare results?", item),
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
