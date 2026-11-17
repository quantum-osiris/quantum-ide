"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { BookMarked, Cpu, FolderKanban, Layers, MessageSquare, TerminalSquare } from "lucide-react"

const MOBILE_ITEMS = [
  { view: "command", href: "/?view=command", label: "Command", icon: TerminalSquare },
  { view: "workbench", href: "/?view=workbench", label: "Workbench", icon: Cpu },
  { view: "qec", href: "/?view=qec", label: "QEC Lab", icon: Layers },
  { view: "projects", href: "/?view=projects", label: "Projects", icon: FolderKanban },
  { view: "teams", href: "/?view=teams", label: "Teams", icon: MessageSquare },
  { view: "research", href: "/?view=research", label: "Evidence", icon: BookMarked },
] as const

export function MobileNav() {
  const pathname = usePathname()
  const [activeView, setActiveView] = useState<string>("command")
  const onWorkspaceRoot = pathname === "/" || pathname === "/workspace"

  useEffect(() => {
    const sync = () => {
      try {
        const params = new URLSearchParams(window.location.search)
        setActiveView(params.get("view") || "command")
      } catch {
        setActiveView("command")
      }
    }
    sync()
    window.addEventListener("helix-view-changed", sync)
    window.addEventListener("popstate", sync)
    return () => {
      window.removeEventListener("helix-view-changed", sync)
      window.removeEventListener("popstate", sync)
    }
  }, [pathname])

  return (
    <nav
      aria-label="Mobile workspace navigation"
      className="fixed bottom-0 left-0 right-0 z-50 border-t border-[#192231] bg-[#080b12]/95 backdrop-blur-md lg:hidden"
    >
      <div className="grid grid-cols-6 gap-0.5 px-1 py-1.5">
        {MOBILE_ITEMS.map((item) => {
          const Icon = item.icon
          const active = onWorkspaceRoot && activeView === item.view
          if (onWorkspaceRoot) {
            return (
              <button
                key={item.view}
                type="button"
                onClick={() => {
                  setActiveView(item.view)
                  const nextUrl = item.view === "command" ? "/" : `/?view=${item.view}`
                  window.history.pushState({}, "", nextUrl)
                  window.dispatchEvent(new CustomEvent("helix-select-view", { detail: item.view }))
                  window.dispatchEvent(new Event("helix-view-changed"))
                }}
                className={`flex flex-col items-center justify-center gap-0.5 rounded-md py-1 text-[10px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
                  active ? "text-cyan-300 bg-cyan-500/10" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span className="truncate max-w-full px-0.5">{item.label}</span>
              </button>
            )
          }
          return (
            <Link
              key={item.view}
              href={item.href}
              className="flex flex-col items-center justify-center gap-0.5 rounded-md py-1 text-[10px] font-medium text-slate-400 hover:text-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span className="truncate max-w-full px-0.5">{item.label}</span>
            </Link>
          )
        })}
      </div>
    </nav>
  )
}
