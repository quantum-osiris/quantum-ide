"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import {
  Activity,
  BookMarked,
  Cpu,
  Dna,
  FolderKanban,
  Layers,
  MessageSquare,
  ShieldCheck,
  TerminalSquare,
} from "lucide-react"
import { BRAND_STORAGE_KEY, type BrandConfig, DEFAULT_BRAND_CONFIG, sanitizeBrandConfig } from "@/lib/brand/config"

const WORKSPACE_TABS = [
  { view: "command", href: "/?view=command", label: "Command", icon: TerminalSquare },
  { view: "workbench", href: "/?view=workbench", label: "Quantum Workbench", icon: Cpu },
  { view: "qec", href: "/?view=qec", label: "QEC & Syndrome Lab", icon: Layers },
  { view: "projects", href: "/?view=projects", label: "Projects & Tasks", icon: FolderKanban },
  { view: "teams", href: "/?view=teams", label: "Teams & Channels", icon: MessageSquare },
  { view: "research", href: "/?view=research", label: "Evidence & Research", icon: BookMarked },
] as const

export function Navigation() {
  const pathname = usePathname()
  const [brand, setBrand] = useState<BrandConfig>(DEFAULT_BRAND_CONFIG)
  const [activeView, setActiveView] = useState<string>("command")

  useEffect(() => {
    const readBrand = () => {
      try {
        const raw = window.localStorage.getItem(BRAND_STORAGE_KEY)
        if (raw) setBrand(sanitizeBrandConfig(JSON.parse(raw)))
        else setBrand(DEFAULT_BRAND_CONFIG)
      } catch {
        setBrand(DEFAULT_BRAND_CONFIG)
      }
    }
    const readView = () => {
      try {
        const params = new URLSearchParams(window.location.search)
        setActiveView(params.get("view") || "command")
      } catch {
        setActiveView("command")
      }
    }
    readBrand()
    readView()
    window.addEventListener("helix-brand-updated", readBrand)
    window.addEventListener("helix-view-changed", readView)
    window.addEventListener("popstate", readView)
    return () => {
      window.removeEventListener("helix-brand-updated", readBrand)
      window.removeEventListener("helix-view-changed", readView)
      window.removeEventListener("popstate", readView)
    }
  }, [pathname])

  const onWorkspaceRoot = pathname === "/" || pathname === "/workspace"

  const selectWorkspaceTab = (view: string) => {
    setActiveView(view)
    if (onWorkspaceRoot && typeof window !== "undefined") {
      const nextUrl = view === "command" ? "/" : `/?view=${view}`
      window.history.pushState({}, "", nextUrl)
      window.dispatchEvent(new CustomEvent("helix-select-view", { detail: view }))
      window.dispatchEvent(new Event("helix-view-changed"))
    }
  }

  return (
    <header className="sticky top-0 z-50 border-b border-[#192231] bg-[#080b12]/95 backdrop-blur-md">
      <div className="mx-auto flex h-12 max-w-[1600px] items-center justify-between gap-3 px-3 sm:px-5">
        <div className="flex items-center gap-3 min-w-0">
          <Link
            href="/"
            aria-label={`${brand.productName} home`}
            onClick={(e) => {
              if (onWorkspaceRoot) {
                e.preventDefault()
                selectWorkspaceTab("command")
              }
            }}
            className="flex items-center gap-2.5 rounded-md px-1.5 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-cyan-500/40 bg-cyan-500/10 text-cyan-300">
              <Dna className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="flex items-baseline gap-2 truncate">
              <span className="font-mono text-sm font-bold tracking-wide whitespace-nowrap text-slate-100">{brand.wordmark}</span>
              <span className="hidden 2xl:inline text-xs text-slate-400 truncate">{brand.compilerLabel}</span>
            </span>
          </Link>

          <nav aria-label="Workspace sections" className="hidden lg:flex items-center gap-1 ml-2">
            {WORKSPACE_TABS.map((item) => {
              const Icon = item.icon
              const isCurrent = onWorkspaceRoot && activeView === item.view
              if (onWorkspaceRoot) {
                return (
                  <button
                    key={item.view}
                    type="button"
                    title={item.label}
                    aria-label={item.label}
                    onClick={() => selectWorkspaceTab(item.view)}
                    className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
                      isCurrent
                        ? "bg-cyan-500/15 text-cyan-300 border border-cyan-500/30"
                        : "text-slate-300 hover:bg-slate-800/70 hover:text-slate-100 border border-transparent"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="hidden xl:inline">{item.label}</span>
                  </button>
                )
              }
              return (
                <Link
                  key={item.view}
                  href={item.href}
                  title={item.label}
                  aria-label={item.label}
                  className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800/70 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="hidden xl:inline">{item.label}</span>
                </Link>
              )
            })}
          </nav>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span
            title="Serverless exact statevector & syndrome engine active"
            className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[11px] text-emerald-300"
          >
            <Activity className="h-3 w-3" aria-hidden="true" />
            <span>SIMULATOR READY</span>
          </span>

          <Link
            href="/verify"
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
              pathname === "/verify"
                ? "border-cyan-500/40 bg-cyan-500/15 text-cyan-200"
                : "border-[#222e42] bg-[#0e1420] text-slate-300 hover:border-slate-600 hover:text-slate-100"
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
            <span className="hidden sm:inline">Verify Receipt</span>
            <span className="sm:hidden">Verify</span>
          </Link>

          <button
            type="button"
            aria-label="Customize workspace brand and agent names"
            onClick={() => {
              if (typeof window !== "undefined") {
                window.dispatchEvent(new Event("helix-open-brand-modal"))
              }
            }}
            className="inline-flex items-center gap-1 rounded-md border border-[#222e42] bg-[#0e1420] px-2.5 py-1 font-mono text-[11px] text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
          >
            <span>Identity</span>
          </button>
        </div>
      </div>
    </header>
  )
}
