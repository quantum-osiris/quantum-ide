"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Book,
  ChevronLeft,
  ChevronRight,
  Code2,
  Cpu,
  Dna,
  FolderKanban,
  Home,
  LayoutDashboard,
  Menu,
  Plug,
  Puzzle,
  Settings,
  ShieldCheck,
  Terminal,
} from "lucide-react"
import { useState, useEffect } from "react"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"

const sidebarItems = [
  { icon: Home, label: "Platform Hub", href: "/ide-platform", shortcut: "O" },
  { icon: Cpu, label: "Workbench & Copilot", href: "/", shortcut: "W" },
  { icon: Code2, label: "Genome Editor", href: "/ide-platform/editor", shortcut: "E" },
  { icon: Terminal, label: "Terminal & Benchmarks", href: "/ide-platform/terminal", shortcut: "T" },
  { icon: Cpu, label: "QCCD / Nexus Governance", href: "/ide-platform/quantinuum", shortcut: "Q" },
  { icon: FolderKanban, label: "Council & Tasks", href: "/mission-control", shortcut: "C" },
  { icon: LayoutDashboard, label: "Templates", href: "/ide-platform/templates", shortcut: "L" },
  { icon: Puzzle, label: "Template Registry", href: "/ide-platform/marketplace", shortcut: "M" },
  { icon: Plug, label: "GitHub, Zenodo & BYOK Integrations", href: "/ide-platform/integrations", shortcut: "I" },
  { icon: ShieldCheck, label: "Verify & Ledger", href: "/verify", shortcut: "V" },
  { icon: Book, label: "Docs", href: "/docs", shortcut: "?" },
  { icon: Settings, label: "Settings", href: "/ide-platform/settings", shortcut: "," },
]

export function IDESidebar() {
  const pathname = usePathname()
  const [collapsed, setCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    const id = window.requestAnimationFrame(() => setMounted(true))
    return () => window.cancelAnimationFrame(id)
  }, [])

  return (
    <>
      <TooltipProvider delayDuration={0}>
        <aside
          aria-label="Platform sidebar"
          className={cn(
            "fixed left-0 top-14 h-[calc(100vh-3.5rem)] bg-card/50 backdrop-blur-sm border-r border-border z-40 transition-all duration-300",
            "hidden md:block",
            collapsed ? "w-14" : "w-56",
          )}
        >
          <div className="flex flex-col h-full">
            <div
              className={cn(
                "flex items-center gap-2 p-3 border-b border-border",
                collapsed ? "justify-center" : "justify-between",
              )}
            >
              {!collapsed && (
                <div className="flex items-center gap-2">
                  <Dna className="h-5 w-5 text-primary" />
                  <span className="font-semibold text-sm">Platform</span>
                </div>
              )}
              <button
                type="button"
                onClick={() => setCollapsed(!collapsed)}
                className="p-1 hover:bg-muted rounded transition-colors"
                aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              >
                {collapsed ? (
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                ) : (
                  <ChevronLeft className="h-4 w-4 text-muted-foreground" />
                )}
              </button>
            </div>

            <ScrollArea className="flex-1 py-2">
              <ul className="space-y-1 px-2">
                {sidebarItems.map((item) => {
                  const isActive = pathname === item.href
                  const ItemIcon = item.icon

                  const linkContent = (
                    <Link
                      href={item.href}
                      title={item.label}
                      aria-label={item.label}
                      className={cn(
                        "flex items-center gap-3 px-3 py-2 rounded-md text-sm transition-all",
                        isActive
                          ? "bg-primary/20 text-primary border border-primary/30"
                          : "text-muted-foreground hover:text-foreground hover:bg-muted",
                        collapsed && "justify-center px-2",
                      )}
                    >
                      <ItemIcon className={cn("h-4 w-4 shrink-0", isActive && "text-primary")} aria-hidden="true" />
                      {!collapsed && (
                        <>
                          <span className="flex-1 truncate">{item.label}</span>
                          <kbd className="hidden lg:inline-flex h-5 select-none items-center gap-1 rounded border bg-muted px-1.5 font-mono text-[10px] font-medium text-muted-foreground opacity-100">
                            {item.shortcut}
                          </kbd>
                        </>
                      )}
                    </Link>
                  )

                  if (collapsed) {
                    return (
                      <li key={item.href}>
                        <Tooltip>
                          <TooltipTrigger asChild>{linkContent}</TooltipTrigger>
                          <TooltipContent side="right" className="flex items-center gap-2">
                            {item.label}
                            <kbd className="h-5 select-none items-center gap-1 rounded border bg-muted px-1.5 font-mono text-[10px] font-medium text-muted-foreground">
                              {item.shortcut}
                            </kbd>
                          </TooltipContent>
                        </Tooltip>
                      </li>
                    )
                  }

                  return <li key={item.href}>{linkContent}</li>
                })}
              </ul>
            </ScrollArea>

            {!collapsed && (
              <div className="p-3 border-t border-border">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>DNA-Lang v0.4</span>
                  <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                    OSIRIS
                  </Badge>
                </div>
              </div>
            )}
          </div>
        </aside>
      </TooltipProvider>

      {mounted && (
        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          <SheetTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="md:hidden fixed top-16 left-2 z-50 h-10 w-10 p-0 bg-background/80 backdrop-blur-sm border border-border rounded-lg shadow-sm"
              aria-label="Open platform menu"
            >
              <Menu className="h-5 w-5" />
            </Button>
          </SheetTrigger>
          <SheetContent side="left" className="w-72 p-0">
            <SheetHeader className="p-4 border-b border-border">
              <SheetTitle className="flex items-center gap-2">
                <Dna className="h-5 w-5 text-primary" />
                <span>Quantum Agent Lab</span>
              </SheetTitle>
              <SheetDescription className="sr-only">Platform navigation sidebar</SheetDescription>
            </SheetHeader>
            <ScrollArea className="h-[calc(100vh-80px)]">
              <div className="py-2">
                {sidebarItems.map((item) => {
                  const isActive = pathname === item.href
                  const ItemIcon = item.icon

                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => setMobileOpen(false)}
                      className={cn(
                        "flex items-center gap-3 px-4 py-3 text-sm transition-all active:bg-muted/80",
                        isActive
                          ? "bg-primary/10 text-primary border-l-2 border-primary"
                          : "text-muted-foreground hover:text-foreground hover:bg-muted",
                      )}
                    >
                      <ItemIcon className={cn("h-5 w-5", isActive && "text-primary")} />
                      <span className="flex-1">{item.label}</span>
                    </Link>
                  )
                })}
              </div>
              <div className="p-4 border-t border-border">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>DNA-Lang v0.4</span>
                  <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                    OSIRIS
                  </Badge>
                </div>
              </div>
            </ScrollArea>
          </SheetContent>
        </Sheet>
      )}
    </>
  )
}
