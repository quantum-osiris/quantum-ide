"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { BarChart3, LogIn, ShieldCheck, Terminal } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { GlassCard } from "@/components/ui/glass-card"
import { BenchmarkMatrix } from "@/components/workbench/benchmark-matrix"
import { useNativeNeon } from "@/components/neon-mode"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"

export default function BenchmarksPage() {
  const [authStatus, setAuthStatus] = useState<"checking" | "guest" | "authenticated">("checking")
  const [orgId, setOrgId] = useState("")
  const [workspaceId, setWorkspaceId] = useState("")

  const native = useNativeNeon()
  useEffect(() => {
    let active = true
    if (native) {
      const abort = new AbortController()
      void fetch("/api/horus/identity",{cache:"no-store",signal:abort.signal}).then(async res => {
        const session = res.ok ? await res.json() : null
        if (!active) return
        if (!session?.orgId || !session?.workspaceId) return setAuthStatus("guest")
        setAuthStatus("authenticated")
        setOrgId(session.orgId)
        setWorkspaceId(session.workspaceId)
      }).catch(() => { if (active) setAuthStatus("guest") })
      return () => { active=false; abort.abort() }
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
          if (payload.orgId) setOrgId(String(payload.orgId))
          if (payload.workspaceId) setWorkspaceId(String(payload.workspaceId))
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

  return (
    <div className="min-h-screen bg-background py-8 px-4 sm:px-6">
      <div className="mx-auto max-w-[1280px] space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <Badge className="border-cyan-500/30 bg-cyan-500/15 text-cyan-300 font-mono text-xs">
              <BarChart3 className="mr-1.5 h-3.5 w-3.5" />
              Deterministic Multi-QPU Decision Matrix
            </Badge>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">
              Multi-QPU Benchmarks &amp; Topology Cost Matrix
            </h1>
            <p className="max-w-2xl text-xs sm:text-sm text-muted-foreground">
              Compare statevector, IBM Heron r2 and QCCD trapped-ion models in your browser.
              HQC and dollar estimates use illustrative rates. This comparison makes no provider requests.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/ide-platform/terminal">
              <Button variant="outline" size="sm" className="gap-1.5 bg-transparent">
                <Terminal className="h-3.5 w-3.5 text-cyan-400" />
                CLI Terminal &amp; Audit
              </Button>
            </Link>
            <Link href="/verify">
              <Button variant="outline" size="sm" className="gap-1.5 bg-transparent">
                <ShieldCheck className="h-3.5 w-3.5 text-cyan-300" />
                Evidence Ledger
              </Button>
            </Link>
          </div>
        </header>

        {authStatus === "guest" && (
          <div
            data-testid="benchmarks-guest-banner"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-4 py-3 text-xs sm:text-sm"
          >
            <span className="text-cyan-100">
              Sign in to connect BYOK keys or dispatch cloud jobs and persist benchmark snapshots to your organization
              ledger.
            </span>
            <Link href="/auth?next=%2Fbenchmarks">
              <Button size="sm" variant="secondary" className="gap-1.5">
                <LogIn className="h-3.5 w-3.5" />
                Sign In
              </Button>
            </Link>
          </div>
        )}

        <GlassCard depth={2} className="p-4 sm:p-5">
          <BenchmarkMatrix
            orgId={orgId.trim() || undefined}
            workspaceId={workspaceId.trim() || undefined}
          />
        </GlassCard>
      </div>
    </div>
  )
}
