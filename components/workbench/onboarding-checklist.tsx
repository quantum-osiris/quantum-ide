"use client"

import { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { CheckCircle2, Circle, Plug, Play, Sparkles, X } from "lucide-react"
import { useNativeNeon } from "@/components/neon-mode"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"
import type { OnboardingSteps } from "@/lib/osiris/onboarding"

interface OnboardingApiState {
  onboarded: boolean
  orgId: string | null
  projectId: string | null
  dismissed: boolean
  steps: OnboardingSteps
}

export function OnboardingChecklist() {
  const native = useNativeNeon()
  const [visible, setVisible] = useState(false)
  const [loading, setLoading] = useState(false)
  const [state, setState] = useState<OnboardingApiState | null>(null)

  const patchStep = useCallback(async (patch: Partial<OnboardingSteps & { dismissed: boolean }>) => {
    setState((prev) =>
      prev
        ? {
            ...prev,
            dismissed: patch.dismissed ?? prev.dismissed,
            steps: {
              ranSimulation: patch.ranSimulation ?? prev.steps.ranSimulation,
              usedCopilot: patch.usedCopilot ?? prev.steps.usedCopilot,
              connectedProvider: patch.connectedProvider ?? prev.steps.connectedProvider,
            },
          }
        : prev,
    )
    if (patch.dismissed) setVisible(false)

    try {
      await fetch("/api/osiris/onboarding", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify(patch),
      })
    } catch {
      /* ignore transient network error */
    }
  }, [])

  useEffect(() => {
    let active = true
    const client = native ? null : getOsirisRealtimeClient()
    if (!native && !client) return

    const signedIn = client ? client.auth.getUser().then(({ data }) => Boolean(data.user)) : Promise.resolve(true)
    void signedIn.then(async allowed => {
        if (!active || !allowed) return
        setLoading(true)
        try {
          const res = await fetch("/api/osiris/onboarding", { cache: "no-store" })
          if (!active || !res.ok) return
          let payload = (await res.json().catch(() => null)) as
            | (OnboardingApiState & { ok?: boolean })
            | null
          if (!active || !payload?.ok) return

          // Auto-provision default org + starter project + 3 starter files idempotently on first login
          if (!native && !payload.onboarded) {
            const provRes = await fetch("/api/osiris/onboarding", {
              method: "POST",
              cache: "no-store",
            })
            if (provRes.ok) {
              const provData = (await provRes.json().catch(() => null)) as
                | (OnboardingApiState & { ok?: boolean })
                | null
              if (provData?.ok) payload = provData
            }
          }

          if (!active) return
          const allDone =
            payload.steps.ranSimulation &&
            payload.steps.usedCopilot &&
            payload.steps.connectedProvider
          setState(payload)
          setVisible(!payload.dismissed && !allDone)
        } finally {
          if (active) setLoading(false)
        }
      })
      .catch(() => {})

    return () => {
      active = false
    }
  }, [native])

  useEffect(() => {
    if (!state || state.dismissed) return
    const onStep = (event: Event) => {
      const detail = (event as CustomEvent<{ step?: keyof OnboardingSteps }>).detail
      const step = detail?.step
      if (!step) return
      if (state.steps[step]) return
      void patchStep({ [step]: true })
    }
    window.addEventListener("osiris:onboarding-step", onStep)
    return () => window.removeEventListener("osiris:onboarding-step", onStep)
  }, [state, patchStep])

  if (!visible || !state || loading) return null

  const completedCount = [
    state.steps.ranSimulation,
    state.steps.usedCopilot,
    state.steps.connectedProvider,
  ].filter(Boolean).length

  if (completedCount === 3) return null

  return (
    <section
      aria-label="Getting Started with Quantum Agent Lab Checklist"
      className="rounded-xl border border-emerald-500/30 bg-[#08131a] px-3.5 py-2.5 text-xs text-slate-200"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
          <span className="font-semibold text-slate-100">Getting Started with Quantum Agent Lab</span>
          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
            {completedCount}/3 complete
          </span>
        </div>
        <button
          type="button"
          onClick={() => void patchStep({ dismissed: true })}
          className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-100"
        >
          <X className="h-3 w-3" />
          Skip / Dismiss
        </button>
      </div>

      <div className="grid sm:grid-cols-3 gap-2">
        <div
          className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 ${
            state.steps.ranSimulation
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
              : "border-[#1f3242] bg-[#0b1620] text-slate-300"
          }`}
        >
          {state.steps.ranSimulation ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
          ) : (
            <Circle className="h-4 w-4 text-slate-500 shrink-0" />
          )}
          <Play className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
          <span className={state.steps.ranSimulation ? "line-through opacity-80" : "font-medium"}>
            1. Run a Simulation
          </span>
        </div>

        <div
          className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 ${
            state.steps.usedCopilot
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
              : "border-[#1f3242] bg-[#0b1620] text-slate-300"
          }`}
        >
          {state.steps.usedCopilot ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
          ) : (
            <Circle className="h-4 w-4 text-slate-500 shrink-0" />
          )}
          <Sparkles className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
          <span className={state.steps.usedCopilot ? "line-through opacity-80" : "font-medium"}>
            2. Try Quantum Agent Lab Copilot
          </span>
        </div>

        <Link
          href="/ide-platform/integrations"
          className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 transition-colors ${
            state.steps.connectedProvider
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
              : "border-[#1f3242] bg-[#0b1620] text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200"
          }`}
        >
          {state.steps.connectedProvider ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
          ) : (
            <Circle className="h-4 w-4 text-slate-500 shrink-0" />
          )}
          <Plug className="h-3.5 w-3.5 text-amber-400 shrink-0" />
          <span className={state.steps.connectedProvider ? "line-through opacity-80" : "font-medium"}>
            3. Connect GitHub, Zenodo, or IBM Quantum
          </span>
        </Link>
      </div>
    </section>
  )
}
