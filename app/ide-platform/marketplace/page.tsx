"use client"

import { Suspense, useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { useNativeNeon } from "@/components/neon-mode"
import { verifiedNeonScope } from "@/components/workbench/verified-neon-scope"
import {
  Activity,
  BookOpen,
  Check,
  ChevronRight,
  Cpu,
  ExternalLink,
  FlaskConical,
  GitFork,
  LogIn,
  Plus,
  Puzzle,
  Search,
  Shield,
  Sparkles,
} from "lucide-react"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { GlassCard } from "@/components/ui/glass-card"
import { Input } from "@/components/ui/input"
import { QuantumButton } from "@/components/ui/quantum-button"
import {
  BUILTIN_MARKETPLACE_PACKAGES,
  MARKETPLACE_CATEGORIES,
  type MarketplacePackageView,
} from "@/lib/osiris/marketplace"

const CATEGORY_META = [
  { id: "all", label: "All Packages", icon: Puzzle },
  { id: "fundamentals", label: "Fundamentals", icon: Cpu },
  { id: "algorithms", label: "Algorithms", icon: Sparkles },
  { id: "qec", label: "QEC & Error Mitigation", icon: Shield },
  { id: "chemistry", label: "Chemistry", icon: FlaskConical },
  { id: "optimization", label: "Optimization", icon: Activity },
  { id: "visualization", label: "Visualization", icon: BookOpen },
] as const

function MarketplaceContent() {
  const native = useNativeNeon()
  const [packages, setPackages] = useState<MarketplacePackageView[]>(BUILTIN_MARKETPLACE_PACKAGES)
  const [searchQuery, setSearchQuery] = useState("")
  const [activeCategory, setActiveCategory] = useState("all")
  const [visibilityFilter, setVisibilityFilter] = useState<"all" | "public" | "org">("all")
  const [authStatus, setAuthStatus] = useState<"checking" | "guest" | "authenticated">("checking")
  const [orgId, setOrgId] = useState("")
  const [workspaceId, setWorkspaceId] = useState("")
  const [loading, setLoading] = useState(false)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)
  const [forkingId, setForkingId] = useState<string | null>(null)

  const [showPublish, setShowPublish] = useState(false)
  const [pubSlug, setPubSlug] = useState("")
  const [pubName, setPubName] = useState("")
  const [pubDesc, setPubDesc] = useState("")
  const [pubCategory, setPubCategory] = useState<(typeof MARKETPLACE_CATEGORIES)[number]>("algorithms")
  const [pubVisibility, setPubVisibility] = useState<"org" | "public">("org")
  const [pubSource, setPubSource] = useState(BUILTIN_MARKETPLACE_PACKAGES[0]?.source_code ?? "")
  const [pubDoi, setPubDoi] = useState("")
  const [publishing, setPublishing] = useState(false)

  const loadCatalog = useCallback(async () => {
    setLoading(true)
    try {
      const params = new URLSearchParams()
      if (activeCategory !== "all") params.set("category", activeCategory)
      if (visibilityFilter !== "all") params.set("visibility", visibilityFilter)
      if (searchQuery.trim()) params.set("q", searchQuery.trim())
      if (orgId.trim()) params.set("orgId", orgId.trim())

      const res = await fetch(`/api/osiris/marketplace?${params.toString()}`, { cache: "no-store" })
      const data = (await res.json().catch(() => null)) as { ok?: boolean; packages?: MarketplacePackageView[] } | null
      if (res.ok && data?.ok && Array.isArray(data.packages)) {
        setPackages(data.packages)
      }
    } finally {
      setLoading(false)
    }
  }, [activeCategory, visibilityFilter, searchQuery, orgId])

  useEffect(() => {
    let active = true
    if (native) {
      const controller = new AbortController()
      void verifiedNeonScope(undefined, "", "", controller.signal)
        .then(scope => {
          if (controller.signal.aborted) return
          setOrgId(scope?.orgId ?? "")
          setWorkspaceId(scope?.workspaceId ?? "")
          setAuthStatus(scope ? "authenticated" : "guest")
        })
        .catch(() => {
          if (!controller.signal.aborted) setAuthStatus("guest")
        })
      return () => controller.abort()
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
    void client.auth
      .getUser()
      .then(async ({ data }) => {
        if (!active) return
        if (!data.user) {
          setAuthStatus("guest")
          return
        }
        setAuthStatus("authenticated")
        try {
          const res = await fetch("/api/osiris/onboarding", { cache: "no-store" })
          const payload = (await res.json().catch(() => null)) as {
            orgId?: string | null
            workspaceId?: string | null
          } | null
          if (!active || !res.ok || !payload) return
          if (payload.orgId) setOrgId((prev) => prev || String(payload.orgId))
          if (payload.workspaceId) setWorkspaceId((prev) => prev || String(payload.workspaceId))
        } catch {
          /* non-fatal */
        }
      })
      .catch(() => {
        if (active) setAuthStatus("guest")
      })
    return () => {
      active = false
    }
  }, [native])

  useEffect(() => {
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) void loadCatalog()
    })
    return () => {
      cancelled = true
    }
  }, [loadCatalog])

  const handleFork = async (pkg: MarketplacePackageView) => {
    if (!orgId.trim() || !workspaceId.trim()) {
      setStatusMsg("Sign in to an active workspace to fork this package.")
      return
    }
    setForkingId(pkg.id)
    setStatusMsg(null)
    try {
      const res = await fetch("/api/osiris/marketplace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          action: "fork",
          orgId: orgId.trim(),
          workspaceId: workspaceId.trim(),
          packageId: pkg.id,
        }),
      })
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean
        error?: string
        project?: { name: string }
      } | null
      if (!res.ok || !data?.ok) {
        setStatusMsg(data?.error ?? `Fork failed (${res.status})`)
        return
      }
      setStatusMsg(`Forked "${data.project?.name ?? pkg.name}" into your workspace.`)
      void loadCatalog()
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Network error while forking package")
    } finally {
      setForkingId(null)
    }
  }

  const handlePublish = async () => {
    if (!orgId.trim()) {
      setStatusMsg("Sign in to an active workspace before publishing to the registry.")
      return
    }
    setPublishing(true)
    setStatusMsg(null)
    try {
      const res = await fetch("/api/osiris/marketplace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          orgId: orgId.trim(),
          slug: pubSlug.trim().toLowerCase(),
          name: pubName.trim(),
          description: pubDesc.trim(),
          category: pubCategory,
          language: "dnalang",
          visibility: pubVisibility,
          sourceCode: pubSource,
          zenodoDoi: pubDoi.trim() || undefined,
        }),
      })
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null
      if (!res.ok || !data?.ok) {
        setStatusMsg(data?.error ?? `Publish failed (${res.status})`)
        return
      }
      setStatusMsg(`Published package "${pubSlug.trim().toLowerCase()}" (${pubVisibility}).`)
      setShowPublish(false)
      setPubSlug("")
      setPubName("")
      setPubDesc("")
      setPubDoi("")
      void loadCatalog()
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Network error publishing package")
    } finally {
      setPublishing(false)
    }
  }

  return (
    <div className="min-h-screen bg-background">
      <div className="border-b border-border bg-card">
        <div className="max-w-[1200px] mx-auto px-4 py-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Link href="/ide-platform">
                <Button variant="ghost" size="sm">
                  <ChevronRight className="h-4 w-4 rotate-180" />
                </Button>
              </Link>
              <Puzzle className="h-6 w-6 text-primary" />
              <h1 className="text-2xl font-bold">Circuit Templates &amp; Registry</h1>
            </div>
            <div className="flex items-center gap-2">
              <Link href="/ide-platform/templates">
                <Button variant="outline" size="sm" className="bg-transparent">
                  Templates View
                </Button>
              </Link>
              <QuantumButton size="sm" variant="compliance" onClick={() => setShowPublish((prev) => !prev)}>
                <Plus className="h-4 w-4 mr-1" />
                Publish Template
              </QuantumButton>
            </div>
          </div>

          <p className="text-sm text-muted-foreground">
            Built-in DNA-Lang &amp; OpenQASM 3.0 starter templates plus a registry of public and organization packages.
            The <code className="font-mono text-xs">VERIFIED</code> badge means the template compiles and simulates
            deterministically in the local TypeScript engine (it is not a hardware result).
          </p>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[260px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                aria-label="Search packages"
                placeholder="Search packages, slugs, or tags..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-10"
              />
            </div>
            {authStatus === "authenticated" ? (
              <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-mono text-emerald-300">
                Workspace connected · 1-click Fork &amp; Publish ready
              </span>
            ) : authStatus === "guest" ? (
              <Link
                href={native ? "/?account=neon" : "/auth?next=%2Fide-platform%2Fmarketplace"}
                className="inline-flex items-center gap-1.5 rounded-md border border-cyan-500/40 bg-cyan-500/15 px-3 py-2 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25"
              >
                <LogIn className="h-3.5 w-3.5" />
                Sign in to Fork or Publish
              </Link>
            ) : null}
          </div>

          {statusMsg && (
            <p role="status" className="text-xs font-mono text-cyan-300">
              {statusMsg}
            </p>
          )}
        </div>
      </div>

      <div className="max-w-[1200px] mx-auto px-4 py-6 space-y-6">
        {showPublish && (
          <GlassCard depth={2} className="space-y-3">
            <h2 className="text-base font-semibold">Publish Verified Package to Registry</h2>
            <div className="grid gap-3 sm:grid-cols-3">
              <Input
                placeholder="slug (e.g. steane-qec-v1)"
                value={pubSlug}
                onChange={(e) => setPubSlug(e.target.value)}
                className="font-mono text-xs"
              />
              <Input placeholder="Package Name" value={pubName} onChange={(e) => setPubName(e.target.value)} />
              <Input
                placeholder="Zenodo DOI (optional, e.g. 10.5281/zenodo...)"
                value={pubDoi}
                onChange={(e) => setPubDoi(e.target.value)}
                className="font-mono text-xs"
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <Input
                placeholder="Short technical description"
                value={pubDesc}
                onChange={(e) => setPubDesc(e.target.value)}
                className="sm:col-span-1"
              />
              <select
                value={pubCategory}
                onChange={(e) => setPubCategory(e.target.value as (typeof MARKETPLACE_CATEGORIES)[number])}
                className="rounded-md border border-border bg-background px-3 py-2 text-sm"
              >
                {MARKETPLACE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <select
                value={pubVisibility}
                onChange={(e) => setPubVisibility(e.target.value as "org" | "public")}
                className="rounded-md border border-border bg-background px-3 py-2 text-sm"
              >
                <option value="org">Private to Organization</option>
                <option value="public">Public Registry</option>
              </select>
            </div>
            <textarea
              value={pubSource}
              onChange={(e) => setPubSource(e.target.value)}
              rows={5}
              spellCheck={false}
              className="w-full rounded-md border border-border bg-background p-2.5 font-mono text-xs"
            />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setShowPublish(false)}>
                Cancel
              </Button>
              <Button size="sm" disabled={publishing} onClick={() => void handlePublish()}>
                {publishing ? "Publishing..." : "Publish Package"}
              </Button>
            </div>
          </GlassCard>
        )}

        <div className="flex flex-col md:flex-row gap-6">
          <div className="w-full md:w-56 shrink-0 space-y-6">
            <div className="space-y-1">
              <h3 className="text-xs font-medium text-muted-foreground uppercase mb-2">Categories</h3>
              {CATEGORY_META.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setActiveCategory(cat.id)}
                  className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm transition-colors ${
                    activeCategory === cat.id ? "bg-primary/20 text-primary" : "text-muted-foreground hover:bg-muted"
                  }`}
                >
                  <cat.icon className="h-4 w-4" />
                  {cat.label}
                </button>
              ))}
            </div>

            <div className="space-y-1">
              <h3 className="text-xs font-medium text-muted-foreground uppercase mb-2">Visibility</h3>
              {(["all", "public", "org"] as const).map((vis) => (
                <button
                  key={vis}
                  type="button"
                  onClick={() => setVisibilityFilter(vis)}
                  className={`w-full text-left px-3 py-2 rounded-lg text-sm transition-colors ${
                    visibilityFilter === vis ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50"
                  }`}
                >
                  {vis === "all" ? "All Visible" : vis === "public" ? "Public Packages" : "Org-Private Only"}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1">
            <div className="flex items-center justify-between mb-4 text-sm text-muted-foreground">
              <span>{loading ? "Refreshing registry..." : `${packages.length} packages`}</span>
            </div>

            <div className="grid md:grid-cols-2 gap-4">
              {packages.map((pkg) => (
                <GlassCard key={pkg.id} depth={1} className="flex flex-col justify-between gap-4">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-semibold truncate">{pkg.name}</h3>
                      <div className="flex items-center gap-1.5">
                        {pkg.is_verified && (
                          <Badge variant="outline" className="text-[11px] border-emerald-500/40 text-emerald-300">
                            <Check className="h-3 w-3 mr-1" />
                            VERIFIED
                          </Badge>
                        )}
                        <Badge variant="secondary" className="text-[11px] font-mono">
                          {pkg.language}
                        </Badge>
                      </div>
                    </div>

                    <p className="text-xs text-muted-foreground">{pkg.description}</p>

                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground font-mono">
                      <span>slug: {pkg.slug}</span>
                      <span>·</span>
                      <span>{pkg.visibility}</span>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1">
                        <GitFork className="h-3 w-3" /> {pkg.fork_count} forks
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {pkg.tags.map((tag) => (
                        <Badge key={tag} variant="outline" className="text-[10px]">
                          {tag}
                        </Badge>
                      ))}
                      {pkg.zenodo_doi && (
                        <a
                          href={`https://doi.org/${encodeURIComponent(pkg.zenodo_doi)}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded border border-cyan-500/40 px-1.5 py-0.5 text-[10px] font-mono text-cyan-300 hover:underline"
                        >
                          DOI: {pkg.zenodo_doi} <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      )}
                      {pkg.verified_disposition_id && (
                        <Link
                          href={`/verify/${pkg.verified_disposition_id}`}
                          className="inline-flex items-center gap-1 rounded border border-emerald-500/40 px-1.5 py-0.5 text-[10px] font-mono text-emerald-300 hover:underline"
                        >
                          Proof
                        </Link>
                      )}
                    </div>
                  </div>

                  <div className="pt-3 border-t border-border flex items-center justify-between gap-2">
                    <Link href={`/?template=${encodeURIComponent(pkg.slug)}`}>
                      <Button variant="ghost" size="sm" className="text-xs">
                        Open in Workbench
                      </Button>
                    </Link>
                    <QuantumButton
                      size="sm"
                      variant="compliance"
                      disabled={forkingId === pkg.id || authStatus !== "authenticated"}
                      onClick={() => void handleFork(pkg)}
                    >
                      <GitFork className="h-3.5 w-3.5 mr-1" />
                      {forkingId === pkg.id ? "Forking..." : "Fork to Workspace"}
                    </QuantumButton>
                  </div>
                </GlassCard>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default function MarketplacePage() {
  return (
    <Suspense fallback={null}>
      <MarketplaceContent />
    </Suspense>
  )
}
