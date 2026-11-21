"use client"

import { Suspense, useEffect, useState } from "react"
import Link from "next/link"
import {
  ArrowRight,
  Check,
  ChevronRight,
  Dna,
  FileCode2,
  GitBranch,
  GitFork,
  Search,
  Sparkles,
} from "lucide-react"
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

const DIFFICULTIES = ["all", "beginner", "intermediate", "advanced", "expert"] as const

function TemplatesContent() {
  const [templates, setTemplates] = useState<MarketplacePackageView[]>(BUILTIN_MARKETPLACE_PACKAGES)
  const [searchQuery, setSearchQuery] = useState("")
  const [selectedCategory, setSelectedCategory] = useState("all")
  const [selectedDifficulty, setSelectedDifficulty] = useState("all")

  useEffect(() => {
    let cancelled = false
    queueMicrotask(() => {
      void fetch("/api/osiris/marketplace", { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { ok?: boolean; packages?: MarketplacePackageView[] } | null) => {
          if (!cancelled && data?.ok && Array.isArray(data.packages) && data.packages.length > 0) {
            setTemplates(data.packages)
          }
        })
        .catch(() => {})
    })
    return () => {
      cancelled = true
    }
  }, [])

  const filteredTemplates = templates.filter((t) => {
    const q = searchQuery.trim().toLowerCase()
    const matchesSearch =
      !q ||
      t.name.toLowerCase().includes(q) ||
      t.description.toLowerCase().includes(q) ||
      t.tags.some((tag) => tag.toLowerCase().includes(q))
    const matchesCategory = selectedCategory === "all" || t.category === selectedCategory
    const matchesDifficulty = selectedDifficulty === "all" || t.difficulty === selectedDifficulty
    return matchesSearch && matchesCategory && matchesDifficulty
  })

  return (
    <div className="min-h-screen bg-background">
      <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-card">
        <div className="flex items-center gap-2">
          <Link href="/ide-platform">
            <Button variant="ghost" size="sm">
              <ChevronRight className="h-4 w-4 rotate-180" />
            </Button>
          </Link>
          <FileCode2 className="h-5 w-5 text-primary" />
          <span className="font-semibold">Project Templates</span>
          <Badge variant="outline" className="ml-2">
            {templates.length} verified circuits
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/ide-platform/marketplace">
            <Button variant="outline" size="sm" className="bg-transparent">
              Package Registry
            </Button>
          </Link>
          <Link href="/ide-platform/editor">
            <QuantumButton variant="compliance" size="sm">
              <Sparkles className="h-4 w-4 mr-1" />
              Open Editor
            </QuantumButton>
          </Link>
        </div>
      </div>

      <div className="max-w-[1400px] mx-auto p-6 space-y-8">
        <section className="flex flex-col sm:flex-row gap-4">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search DNA-Lang & OpenQASM 3.0 templates..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9"
            />
          </div>
          <div className="flex gap-2 flex-wrap">
            <select
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="px-3 py-2 rounded-md border border-border bg-background text-sm"
            >
              <option value="all">All Categories</option>
              {MARKETPLACE_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
            <select
              value={selectedDifficulty}
              onChange={(e) => setSelectedDifficulty(e.target.value)}
              className="px-3 py-2 rounded-md border border-border bg-background text-sm"
            >
              {DIFFICULTIES.map((diff) => (
                <option key={diff} value={diff}>
                  {diff === "all" ? "All Levels" : diff}
                </option>
              ))}
            </select>
          </div>
        </section>

        <section>
          <h2 className="text-xl font-semibold mb-4">Templates ({filteredTemplates.length})</h2>
          <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredTemplates.map((template) => (
              <GlassCard key={template.id} depth={1} className="group flex flex-col justify-between gap-4">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <Badge variant="outline" className="text-xs font-mono">
                      {template.category} · {template.language}
                    </Badge>
                    <div className="flex items-center gap-1.5">
                      {template.is_verified && (
                        <Badge variant="outline" className="text-[10px] border-emerald-500/40 text-emerald-300">
                          <Check className="h-3 w-3 mr-0.5" /> Verified
                        </Badge>
                      )}
                      <Badge variant="secondary" className="text-[10px]">
                        {template.difficulty}
                      </Badge>
                    </div>
                  </div>
                  <h3 className="font-semibold text-base mb-1 group-hover:text-primary transition-colors">
                    {template.name}
                  </h3>
                  <p className="text-xs text-muted-foreground mb-3">{template.description}</p>
                  <div className="flex flex-wrap gap-1">
                    {template.tags.map((tag) => (
                      <Badge key={tag} variant="outline" className="text-[10px]">
                        {tag}
                      </Badge>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between text-xs text-muted-foreground pt-3 border-t border-border">
                  <span className="inline-flex items-center gap-1 font-mono">
                    <GitFork className="h-3 w-3" /> {template.fork_count} forks
                  </span>
                  <Link href="/ide-platform/editor">
                    <Button size="sm" variant="ghost" className="gap-1 h-7 px-2">
                      Open in Editor <ArrowRight className="h-3 w-3" />
                    </Button>
                  </Link>
                </div>
              </GlassCard>
            ))}
          </div>
        </section>

        <section>
          <GlassCard depth={2} className="text-center py-8">
            <Dna className="h-12 w-12 text-primary mx-auto mb-4" />
            <h2 className="text-xl font-semibold mb-2">Publish Your Verified Circuit</h2>
            <p className="text-muted-foreground mb-4 max-w-md mx-auto text-sm">
              Share reproducible DNA-Lang or OpenQASM 3.0 packages internally with your organization or publicly with a
              linked Zenodo DOI.
            </p>
            <Link href="/ide-platform/marketplace">
              <QuantumButton variant="compliance">
                <GitBranch className="h-4 w-4 mr-2" />
                Open Package Marketplace
              </QuantumButton>
            </Link>
          </GlassCard>
        </section>
      </div>
    </div>
  )
}

export default function TemplatesPage() {
  return (
    <Suspense fallback={null}>
      <TemplatesContent />
    </Suspense>
  )
}
