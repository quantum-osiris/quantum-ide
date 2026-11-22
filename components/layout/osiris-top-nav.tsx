"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import {
  Briefcase,
  Cpu,
  Dna,
  GitBranch,
  LogIn,
  LogOut,
  Menu,
  Puzzle,
  Settings,
  ShieldCheck,
  Terminal,
  UserCheck,
  X,
} from "lucide-react"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"

export const PRIMARY_NAV_ITEMS = [
  { href: "/", label: "Workbench & Copilot", icon: Cpu },
  { href: "/ide-platform/terminal", label: "Terminal & Benchmarks", icon: Terminal },
  { href: "/ide-platform/marketplace", label: "Templates & Marketplace", icon: Puzzle },
  { href: "/ide-platform/integrations", label: "GitHub & Zenodo", icon: GitBranch },
  { href: "/verify", label: "Verify", icon: ShieldCheck },
] as const

function isRouteActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/"
  return pathname === href || pathname.startsWith(`${href}/`)
}

export function TopNav() {
  const pathname = usePathname() ?? "/"
  const router = useRouter()
  const [mobileOpen, setMobileOpen] = useState(false)
  const [userLabel, setUserLabel] = useState<string | null>(null)

  const handleSignOut = async () => {
    const client = getOsirisRealtimeClient()
    if (client) {
      await client.auth.signOut().catch(() => {})
    }
    setUserLabel(null)
    router.refresh()
  }

  useEffect(() => {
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
  }, [])

  // Hidden on legacy /archive/* routes
  if (pathname.startsWith("/archive")) return null

  return (
    <header className="sticky top-0 z-50 border-b border-[#1a2436] bg-[#080b12]/95 backdrop-blur-md">
      <div className="mx-auto flex h-13 max-w-[1600px] items-center justify-between gap-3 px-3 sm:px-5">
        {/* Brand */}
        <div className="flex items-center gap-3 min-w-0">
          <Link
            href="/"
            className="flex items-center gap-2 rounded-md px-1 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-cyan-500/40 bg-cyan-500/10 text-cyan-300">
              <Dna className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="font-semibold text-sm tracking-tight whitespace-nowrap text-slate-100">
              Quantum Agent Lab
            </span>
            <span className="rounded border border-cyan-500/40 bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wider text-cyan-300">
              OSIRIS
            </span>
          </Link>

          {/* Primary 5 Desktop Links */}
          <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-1 ml-1">
            {PRIMARY_NAV_ITEMS.map((item) => {
              const Icon = item.icon
              const active = isRouteActive(pathname, item.href)
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
                    active
                      ? "border border-cyan-500/40 bg-cyan-500/15 text-cyan-200"
                      : "border border-transparent text-slate-300 hover:bg-slate-800/70 hover:text-slate-100"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="hidden xl:inline">{item.label}</span>
                  <span className="xl:hidden">{item.label.split(" & ")[0]}</span>
                </Link>
              )
            })}
          </nav>
        </div>

        {/* Right Controls */}
        <div className="flex items-center gap-2 shrink-0">
          <Link
            href="/ide-platform/quantinuum"
            aria-current={isRouteActive(pathname, "/ide-platform/quantinuum") ? "page" : undefined}
            className={`hidden lg:inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
              isRouteActive(pathname, "/ide-platform/quantinuum")
                ? "border-cyan-500/40 bg-cyan-500/15 text-cyan-200"
                : "border-[#223049] bg-[#0e1420] text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200"
            }`}
          >
            <Cpu className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
            <span>QCCD / Nexus</span>
          </Link>

          <Link
            href="/consulting"
            aria-current={isRouteActive(pathname, "/consulting") ? "page" : undefined}
            className={`hidden sm:inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
              isRouteActive(pathname, "/consulting")
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                : "border-[#223049] bg-[#0e1420] text-slate-300 hover:border-emerald-500/40 hover:text-emerald-200"
            }`}
          >
            <Briefcase className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
            <span>Consulting</span>
          </Link>

          <Link
            href="/ide-platform/settings"
            aria-current={isRouteActive(pathname, "/ide-platform/settings") ? "page" : undefined}
            className={`hidden sm:inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
              isRouteActive(pathname, "/ide-platform/settings")
                ? "border-cyan-500/40 bg-cyan-500/15 text-cyan-200"
                : "border-[#223049] bg-[#0e1420] text-slate-300 hover:border-slate-600 hover:text-slate-100"
            }`}
          >
            <Settings className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Settings</span>
          </Link>

          <Link
            href={userLabel ? "/mission-control/workspace" : "/auth"}
            title={userLabel ? "Open Workspace Overview" : "Sign In or Create Account"}
            className="inline-flex items-center gap-1.5 rounded-md bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-cyan-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
          >
            {userLabel ? (
              <>
                <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="max-w-[110px] truncate">{userLabel}</span>
              </>
            ) : (
              <>
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Sign In / Get Started</span>
              </>
            )}
          </Link>

          {userLabel && (
            <button
              type="button"
              onClick={() => void handleSignOut()}
              title="Sign out"
              aria-label="Sign out"
              className="hidden sm:inline-flex items-center justify-center rounded-md border border-[#223049] bg-[#0e1420] p-1.5 text-slate-300 hover:border-rose-500/40 hover:text-rose-300"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          )}

          {/* Mobile Drawer Trigger */}
          <button
            type="button"
            aria-label={mobileOpen ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={mobileOpen}
            onClick={() => setMobileOpen((prev) => !prev)}
            className="inline-flex md:hidden items-center justify-center rounded-md border border-[#223049] bg-[#0e1420] p-1.5 text-slate-200 hover:border-cyan-500/40"
          >
            {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Mobile Navigation Drawer (<768px) */}
      {mobileOpen && (
        <nav
          aria-label="Mobile navigation"
          className="md:hidden border-t border-[#1a2436] bg-[#080b12] px-3 py-3 space-y-1"
        >
          {PRIMARY_NAV_ITEMS.map((item) => {
            const Icon = item.icon
            const active = isRouteActive(pathname, item.href)
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileOpen(false)}
                className={`flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium ${
                  active
                    ? "border border-cyan-500/40 bg-cyan-500/15 text-cyan-200"
                    : "text-slate-300 hover:bg-slate-800/70 hover:text-slate-100"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </Link>
            )
          })}
          <Link
            href="/ide-platform/quantinuum"
            onClick={() => setMobileOpen(false)}
            className="flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium text-cyan-300 hover:bg-slate-800/70"
          >
            <Cpu className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>QCCD / Nexus Console</span>
          </Link>
          <Link
            href="/consulting"
            onClick={() => setMobileOpen(false)}
            className="flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium text-emerald-300 hover:bg-slate-800/70"
          >
            <Briefcase className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Consulting &amp; Contact</span>
          </Link>
          <Link
            href="/ide-platform/settings"
            onClick={() => setMobileOpen(false)}
            className="flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800/70 hover:text-slate-100"
          >
            <Settings className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Settings</span>
          </Link>
        </nav>
      )}
    </header>
  )
}

export const OsirisTopNav = TopNav
