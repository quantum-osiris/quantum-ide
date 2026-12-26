"use client"

import { useNativeNeon } from "@/components/neon-mode"

import { useCallback, useEffect, useRef, useState } from "react"
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { useTheme } from "next-themes"
import {
  BarChart3,
  Briefcase,
  Cpu,
  Dna,
  FolderKanban,
  FlaskConical,
  GitBranch,
  LogIn,
  LogOut,
  Menu,
  Moon,
  Puzzle,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  UserCheck,
  X,
} from "lucide-react"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useFocusTrap } from "@/hooks/use-focus-trap"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"

/** Exactly four primary anchors (Phase 1 navigation contract, tests/phase1-workbench.test.mjs). */
export const PRIMARY_NAV_ITEMS = [
  { href: "/", label: "Workbench", icon: Cpu, activePrefixes: [] as string[] },
  {
    href: "/ide-platform/terminal",
    label: "Benchmarks",
    icon: BarChart3,
    activePrefixes: ["/ide-platform/terminal", "/benchmarks"] as string[],
  },
  { href: "/verify", label: "Verify & Ledger", icon: ShieldCheck, activePrefixes: ["/verify"] as string[] },
  { href: "/consulting", label: "Consulting & Pilots", icon: Briefcase, activePrefixes: ["/consulting"] as string[] },
] as const

/** Every destination that used to be in the top bar stays reachable from the utility cluster. */
export const UTILITY_NAV_ITEMS = [
  { href: "/research", label: "Research lab", short: "Research", icon: FlaskConical },
  { href: "/horus", label: "HORUS Engineering", short: "HORUS", icon: FolderKanban },
  { href: "/mission-control", label: "Council & Tasks", short: "Council & Tasks", icon: FolderKanban },
  { href: "/ide-platform/marketplace", label: "Templates & Marketplace", short: "Marketplace", icon: Puzzle },
  {
    href: "/ide-platform/integrations",
    label: "GitHub, Zenodo & BYOK Integrations",
    short: "Integrations",
    icon: GitBranch,
  },
  { href: "/ide-platform/settings", label: "BYOK & Settings", short: "Settings", icon: Settings },
] as const

function isRouteActive(pathname: string, href: string, activePrefixes: readonly string[] = []): boolean {
  if (href === "/") return pathname === "/" || pathname === "/workbench" || pathname.startsWith("/workbench/")
  if (pathname === href || pathname.startsWith(`${href}/`)) return true
  return activePrefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))
}

export function TopNav() {
  const pathname = usePathname() ?? "/"
  const router = useRouter()
  const { theme, setTheme } = useTheme()
  useEffect(() => {
    // Next may replace viewport metadata during a client-side navigation.
    const color = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    if (color) color.content = theme === "dark" ? "#060b13" : "#eef2f6"
  }, [theme, pathname])
  // The menu remembers the path it was opened on, so any navigation closes it without an effect.
  const [menuOpenedAt, setMenuOpenedAt] = useState<string | null>(null)
  const mobileOpen = menuOpenedAt === pathname
  const setMobileOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) =>
      setMenuOpenedAt((prevAt) => {
        const prev = prevAt === pathname
        const value = typeof next === "function" ? next(prev) : next
        return value ? pathname : null
      }),
    [pathname],
  )
  const nativeNeon = useNativeNeon()
  const [userLabel, setUserLabel] = useState<string | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const closeMenu = useCallback(() => setMobileOpen(false), [setMobileOpen])
  useFocusTrap(menuRef, mobileOpen, closeMenu, toggleRef)

  const handleSignOut = async () => {
    const client = getOsirisRealtimeClient()
    if (client) {
      await client.auth.signOut().catch(() => {})
    }
    setUserLabel(null)
    router.refresh()
  }

  useEffect(() => {
    if (nativeNeon) return
    let cancelled = false
    const client = getOsirisRealtimeClient()
    if (!client) return

    void client.auth
      .getUser()
      .then(({ data }) => {
        if (!cancelled && data.user) {
          const email = data.user.email ?? "Workspace"
          setUserLabel(email.split("@")[0].slice(0, 18))
        }
      })
      .catch(() => {})

    const { data: sub } = client.auth.onAuthStateChange((_event, session) => {
      if (cancelled) return
      if (session?.user) {
        const email = session.user.email ?? "Workspace"
        setUserLabel(email.split("@")[0].slice(0, 18))
      } else {
        setUserLabel(null)
      }
    })

    return () => {
      cancelled = true
      sub.subscription.unsubscribe()
    }
  }, [nativeNeon])

  // Hidden on legacy /archive/* routes
  if (pathname.startsWith("/archive")) return null

  // The editor owns its Neon sign-in button via the account portal. Keep
  // the legacy fallback reachable if this deployment has no auth service.
  const routeToWorkbench = nativeNeon && pathname !== "/" && pathname !== "/workbench"
  const authHref = routeToWorkbench ? "/?account=neon" : userLabel ? "/mission-control/workspace" : "/auth"

  return (
    <header className="sticky top-0 z-50 border-b border-border bg-card text-card-foreground pt-[env(safe-area-inset-top)]">
      <div className="mx-auto flex h-13 max-w-[1600px] items-center justify-between gap-3 px-3 sm:px-5">
        {/* Brand + four primary anchors */}
        <div className="flex items-center gap-3 min-w-0">
          <Link
            href="/"
            aria-label="Quantum Agent Lab home"
            className="flex items-center gap-1 min-[480px]:gap-2 rounded-md px-1 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-primary/30 bg-primary/10 text-primary">
              <Dna className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="font-semibold text-xs leading-tight min-[480px]:text-sm tracking-tight whitespace-nowrap text-foreground">
              Quantum <span className="block min-[390px]:inline">Agent Lab</span>
            </span>
            <span className="hidden min-[480px]:inline lg:max-xl:hidden rounded border border-primary/30 bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wider text-primary">
              HORUS
            </span>
          </Link>

          <nav aria-label="Primary navigation" className="hidden lg:flex items-center gap-1 ml-1">
            {PRIMARY_NAV_ITEMS.map((item) => {
              const Icon = item.icon
              const active = isRouteActive(pathname, item.href, item.activePrefixes)
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  title={item.label}
                  aria-current={active ? "page" : undefined}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    active
                      ? "border border-primary/30 bg-primary/10 text-primary"
                      : "border border-transparent text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </Link>
              )
            })}
          </nav>
        </div>

        {/* Utility cluster: command palette + secondary destinations + account */}
        <div className="flex items-center gap-1.5 shrink-0">
          {(pathname === "/" || pathname === "/workbench" || pathname.startsWith("/workbench/")) && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label="Open command palette (Ctrl+K)"
                  data-testid="topnav-command-palette-btn"
                  onClick={() => {
                    if (typeof window !== "undefined") {
                      window.dispatchEvent(new CustomEvent("osiris:open-command-palette"))
                    }
                  }}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-mono text-foreground hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring xl:min-h-8 xl:min-w-0"
                >
                  <Search className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                  <span className="hidden xl:inline">Commands</span>
                  <kbd className="hidden xl:inline rounded border border-border bg-card px-1 text-[10px] text-muted-foreground">⌘K</kbd>
                </button>
              </TooltipTrigger>
              <TooltipContent sideOffset={6}>Open Quantum Agent Lab Command Palette (⌘K / Ctrl+K)</TooltipContent>
            </Tooltip>
          )}

          <nav aria-label="Utility" className="hidden 2xl:flex items-center gap-0.5">
            {UTILITY_NAV_ITEMS.map((item) => {
              const Icon = item.icon
              const active = isRouteActive(pathname, item.href)
              return (
                <Tooltip key={item.href}>
                  <TooltipTrigger asChild>
                    <Link
                      href={item.href}
                      title={item.label}
                      aria-label={item.label}
                      aria-current={active ? "page" : undefined}
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                        active
                          ? "bg-primary/10 text-primary"
                          : "text-muted-foreground hover:bg-muted hover:text-foreground"
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      <span className="sr-only">{item.short}</span>
                    </Link>
                  </TooltipTrigger>
                  <TooltipContent sideOffset={6}>{item.label}</TooltipContent>
                </Tooltip>
              )
            })}
          </nav>

          {/* CSS selects the matching icon and label before React hydrates the saved preference. */}
          <button
            type="button"
            data-testid="theme-toggle"
            title="Toggle light and dark mode"
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            className="inline-flex size-11 items-center justify-center rounded-md border border-border text-foreground transition-colors hover:bg-muted hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring xl:size-8"
          >
            <span className="inline-flex dark:hidden">
              <Moon className="size-4" aria-hidden="true" />
              <span className="sr-only">Switch to dark mode</span>
            </span>
            <span className="hidden dark:inline-flex">
              <Sun className="size-4" aria-hidden="true" />
              <span className="sr-only">Switch to light mode</span>
            </span>
          </button>

          {/* The mounted Workbench owns the account dialog and its verified session. */}
          <div id="horus-nav-account" className="peer empty:hidden" />
          <Link
            href={authHref}
            title={userLabel ? "Open Workspace Overview" : "Sign In or Create Account"}
            aria-label={userLabel ? `Open Workspace Overview (${userLabel})` : "Sign In or Create Account"}
            className={`inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring xl:min-h-8 ${userLabel ? "max-xl:peer-[:not(:empty)]:hidden" : "peer-[:not(:empty)]:hidden"}`}
          >
            {userLabel ? (
              <>
                <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden max-w-[110px] truncate sm:inline lg:max-xl:hidden">{userLabel}</span>
              </>
            ) : (
              <>
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Sign In</span>
              </>
            )}
          </Link>

          {userLabel && (
            <button
              type="button"
              onClick={() => void handleSignOut()}
              title="Sign out"
              aria-label="Sign out"
              className="hidden sm:inline-flex items-center justify-center rounded-md border border-border bg-background p-1.5 text-foreground hover:border-destructive/40 hover:text-destructive"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          )}

          {/* Menu trigger for collapsed primary and utility links */}
          <button
            ref={toggleRef}
            type="button"
            aria-label={mobileOpen ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={mobileOpen}
            aria-controls="site-menu"
            aria-haspopup="dialog"
            onClick={() => setMobileOpen((prev) => !prev)}
            className="inline-flex 2xl:hidden min-h-11 min-w-11 items-center justify-center rounded-md border border-border bg-background p-1.5 text-foreground hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Modal menu (< 2xl): focus trapped, Escape closes, focus returns to the trigger */}
      {mobileOpen && (
        <div
          ref={menuRef}
          id="site-menu"
          role="dialog"
          aria-modal="true"
          aria-label="Site menu"
          className="2xl:hidden fixed inset-x-0 top-[calc(52px+env(safe-area-inset-top))] bottom-0 z-50 overflow-y-auto border-t border-border bg-card px-3 py-3"
        >
          <div className="flex items-center justify-between pb-2">
            <span className="text-[11px] font-mono uppercase tracking-wider text-muted-foreground">Menu</span>
            <button
              type="button"
              onClick={closeMenu}
              aria-label="Close navigation menu"
              className="rounded-md border border-border p-1.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <nav aria-label="Primary navigation (menu)" className="space-y-1">
            {PRIMARY_NAV_ITEMS.map((item) => {
              const Icon = item.icon
              const active = isRouteActive(pathname, item.href, item.activePrefixes)
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  title={item.label}
                  onClick={closeMenu}
                  aria-current={active ? "page" : undefined}
                  className={`flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    active ? "border border-primary/30 bg-primary/10 text-primary" : "text-foreground hover:bg-muted"
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </Link>
              )
            })}
          </nav>
          <nav aria-label="Utility (menu)" className="mt-3 space-y-1 border-t border-border pt-3">
            {UTILITY_NAV_ITEMS.map((item) => {
              const Icon = item.icon
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  title={item.label}
                  aria-label={item.label}
                  onClick={closeMenu}
                  className="flex items-center gap-2 min-h-11 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </Link>
              )
            })}
            <Link
              href={authHref}
              onClick={closeMenu}
              className="flex items-center gap-2 rounded-md px-3 py-2 text-sm text-primary hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <LogIn className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{userLabel ? "Workspace overview" : "Sign In / Get Started"}</span>
            </Link>
          </nav>
        </div>
      )}
    </header>
  )
}

export const OsirisTopNav = TopNav
