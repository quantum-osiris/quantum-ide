"use client"

import { useCallback, useEffect, useState } from "react"
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Loader2,
  Play,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  StopCircle,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { useNativeNeon } from "@/components/neon-mode"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"
import type { CouncilRunStatus, CouncilTurnRecord } from "@/lib/osiris/council-runner"

interface CouncilRunSummary {
  id: string
  objective: string
  status: CouncilRunStatus
  max_iterations: number
  iterations_completed: number
  token_budget: number
  tokens_used: number
  final_disposition_id: string | null
  proposed_patch: string | null
  receipt_hash: string | null
  created_at: string
}

interface PendingApprovalPrompt {
  estimate: {
    maxTokens: number
    maxIterations: number
    estimatedShots: number
    estimatedUsd: number
  }
  argsHash: string
}

export function OsirisCouncilPanel({ defaultOrgId = "" }: { defaultOrgId?: string }) {
  const [authStatus, setAuthStatus] = useState<"checking" | "guest" | "authenticated">("checking")
  const [orgId, setOrgId] = useState(defaultOrgId)
  const [objective, setObjective] = useState(
    "Design a 3-qubit bit-flip QEC circuit in OpenQASM 3.0, simulate under depolarizing noise, and verify logical parity.",
  )
  const [maxIterations, setMaxIterations] = useState(3)
  const [tokenBudget, setTokenBudget] = useState(12000)
  const [shots, setShots] = useState(1024)

  const [runs, setRuns] = useState<CouncilRunSummary[]>([])
  const [activeRunId, setActiveRunId] = useState<string | null>(null)
  const [turns, setTurns] = useState<CouncilTurnRecord[]>([])
  const [proposedPatch, setProposedPatch] = useState<string | null>(null)
  const [tokensUsed, setTokensUsed] = useState(0)
  const [runStatus, setRunStatus] = useState<CouncilRunStatus | null>(null)
  const [pendingApproval, setPendingApproval] = useState<PendingApprovalPrompt | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const loadRunHistory = useCallback(
    async (selectedRunId?: string) => {
      const trimmed = orgId.trim()
      if (!trimmed) return
      const params = new URLSearchParams({ orgId: trimmed })
      if (selectedRunId) params.set("runId", selectedRunId)
      const res = await fetch(`/api/osiris/council?${params.toString()}`, { cache: "no-store" })
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean
        runs?: CouncilRunSummary[]
        turns?: Array<{
          turn_index: number
          agent_role: "AURA" | "AIDEN" | "IRIS"
          verdict: "PROCEED" | "PASS" | "REVISE" | "QUARANTINE" | "STOP"
          summary: string
          content: string
          tool_calls: Array<{ tool: string; status: string; detail: string }>
          tokens_used: number
          artifact_sha256: string
        }>
      } | null
      if (!res.ok || !data?.ok) return
      setRuns(data.runs ?? [])
      if (selectedRunId && Array.isArray(data.turns)) {
        setTurns(
          data.turns.map((t) => ({
            turnIndex: t.turn_index,
            agentRole: t.agent_role,
            verdict: t.verdict ?? "PROCEED",
            summary: t.summary,
            content: t.content,
            toolCalls: Array.isArray(t.tool_calls) ? t.tool_calls : [],
            tokensUsed: t.tokens_used,
            artifactSha256: t.artifact_sha256 ?? "",
          })),
        )
        const match = (data.runs ?? []).find((r) => r.id === selectedRunId)
        if (match) {
          setRunStatus(match.status)
          setTokensUsed(match.tokens_used)
          setProposedPatch(match.proposed_patch)
        }
      }
    },
    [orgId],
  )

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
          const payload = (await res.json().catch(() => null)) as { orgId?: string | null } | null
          if (active && res.ok && payload?.orgId) {
            const nextOrg = String(payload.orgId)
            setOrgId((prev) => prev || nextOrg)
          }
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
    if (authStatus !== "authenticated" || orgId.trim().length !== 36) return
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) void loadRunHistory()
    })
    return () => {
      cancelled = true
    }
  }, [authStatus, orgId, loadRunHistory])

  useEffect(() => {
    const trimmed = orgId.trim()
    if (!trimmed || !activeRunId || native) return
    const client = getOsirisRealtimeClient()
    if (!client) return

    const channel = client
      .channel(`council-stream:${trimmed}:${activeRunId}`, { config: { private: true } })
      .on("broadcast", { event: "council_turn" }, ({ payload }) => {
        if (!payload || typeof payload !== "object") return
        const turn = payload as CouncilTurnRecord
        setTurns((prev) =>
          prev.some((t) => t.turnIndex === turn.turnIndex) ? prev : [...prev, turn],
        )
        setTokensUsed((prev) => prev + (typeof turn.tokensUsed === "number" ? turn.tokensUsed : 0))
      })
      .on("broadcast", { event: "council_complete" }, () => {
        void loadRunHistory(activeRunId)
      })
      .subscribe()

    return () => {
      void client.removeChannel(channel)
    }
  }, [orgId, activeRunId, loadRunHistory, native])

  const submitCouncil = async (approvalToken?: string) => {
    const trimmed = orgId.trim()
    if (!trimmed) {
      setError("Enter your Organization UUID to launch an autonomous council run.")
      return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch("/api/osiris/council", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          orgId: trimmed,
          objective: objective.trim(),
          maxIterations,
          tokenBudget,
          shots,
          approvalToken,
        }),
      })
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean
        error?: string
        requiresApproval?: boolean
        argsHash?: string
        estimate?: PendingApprovalPrompt["estimate"]
        councilRunId?: string
        outcome?: {
          status: CouncilRunStatus
          tokensUsed: number
          proposedPatch: string
          turns: CouncilTurnRecord[]
        }
      } | null

      if (res.status === 409 && data?.requiresApproval && data.estimate && data.argsHash) {
        setPendingApproval({ estimate: data.estimate, argsHash: data.argsHash })
        setNotice("Tier 3 budget approval required before running AURA → AIDEN → IRIS.")
        return
      }

      if (!res.ok || !data?.ok || !data.outcome) {
        setError(data?.error ?? `Council launch failed (${res.status})`)
        return
      }

      setPendingApproval(null)
      setActiveRunId(data.councilRunId ?? null)
      setTurns(data.outcome.turns)
      setTokensUsed(data.outcome.tokensUsed)
      setRunStatus(data.outcome.status)
      setProposedPatch(data.outcome.proposedPatch || null)
      setNotice(`Council finished (${data.outcome.status}); immutable disposition recorded.`)
      void loadRunHistory(data.councilRunId)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error invoking /api/osiris/council")
    } finally {
      setBusy(false)
    }
  }

  const approveAndLaunch = async () => {
    const trimmed = orgId.trim()
    if (!trimmed) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch("/api/osiris/approvals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          orgId: trimmed,
          councilRun: {
            objective: objective.trim(),
            maxIterations,
            tokenBudget,
            shots,
          },
        }),
      })
      const data = (await res.json().catch(() => null)) as { approvalToken?: string; error?: string } | null
      if (!res.ok || !data?.approvalToken) {
        setError(data?.error ?? `Failed to issue Tier 3 approval token (${res.status})`)
        return
      }
      await submitCouncil(data.approvalToken)
    } finally {
      setBusy(false)
    }
  }

  const cancelActiveRun = async () => {
    if (!orgId.trim() || !activeRunId) return
    const res = await fetch(
      `/api/osiris/council?orgId=${encodeURIComponent(orgId.trim())}&runId=${encodeURIComponent(activeRunId)}`,
      { method: "DELETE", cache: "no-store" },
    )
    if (res.ok) {
      setRunStatus("cancelled")
      setNotice("Council run cancelled.")
      void loadRunHistory(activeRunId)
    }
  }

  const budgetPct = Math.min(100, Math.round((tokensUsed / Math.max(1, tokenBudget)) * 100))

  return (
    <section className="rounded-xl border border-border bg-card/60 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold">
            <Bot aria-hidden="true" className="mr-2 inline-block h-4 w-4 text-cyan-400" />
            Autonomous Quantum Agent Lab Council (AURA → AIDEN → IRIS)
          </h2>
          <Badge variant="outline" className="max-w-full whitespace-normal font-mono text-[10px]">
            Tier 3 Governed · Zero Autonomous Writes
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            className="bg-transparent text-xs"
            onClick={() => void loadRunHistory(activeRunId ?? undefined)}
          >
            Refresh History
          </Button>
          {activeRunId && runStatus && ["queued", "running", "awaiting_approval"].includes(runStatus) && (
            <Button size="sm" variant="destructive" onClick={() => void cancelActiveRun()} className="gap-1 text-xs">
              <StopCircle className="h-3.5 w-3.5" /> Cancel
            </Button>
          )}
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-4 text-xs">
        <label className="flex flex-col gap-1 md:col-span-2">
          <span className="text-muted-foreground">Organization UUID</span>
          <Input
            value={orgId}
            onChange={(e) => setOrgId(e.target.value)}
            placeholder="00000000-0000-4000-8000-000000000000"
            className="font-mono text-xs h-8"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-muted-foreground">Max Iterations (1–5)</span>
          <Input
            type="number"
            min={1}
            max={5}
            value={maxIterations}
            onChange={(e) => setMaxIterations(Math.min(5, Math.max(1, Number(e.target.value) || 3)))}
            className="font-mono text-xs h-8"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-muted-foreground">Token Budget</span>
          <Input
            type="number"
            min={500}
            max={100000}
            step={500}
            value={tokenBudget}
            onChange={(e) => setTokenBudget(Math.min(100000, Math.max(500, Number(e.target.value) || 12000)))}
            className="font-mono text-xs h-8"
          />
        </label>
      </div>

      <div className="space-y-2">
        <Textarea
          value={objective}
          onChange={(e) => setObjective(e.target.value)}
          rows={3}
          placeholder="Describe the quantum circuit design, QEC protocol, or verification objective..."
          className="text-xs"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex items-center gap-2 text-xs text-muted-foreground font-mono">
            <span>Shots/iter:</span>
            <input
              type="number"
              min={64}
              max={16384}
              step={64}
              value={shots}
              onChange={(e) => setShots(Math.min(16384, Math.max(64, Number(e.target.value) || 1024)))}
              className="w-24 rounded border border-border bg-background px-2 py-1 text-xs"
            />
          </label>
          <Button size="sm" disabled={busy || objective.trim().length < 8} onClick={() => void submitCouncil()} className="gap-1.5">
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            Launch Council
          </Button>
        </div>
      </div>

      {pendingApproval && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 space-y-2 text-xs">
          <div className="flex items-center gap-2 font-semibold text-amber-200">
            <AlertTriangle className="h-4 w-4" />
            Tier 3 Approval Gate — Confirm Budget Before Dispatch
          </div>
          <p className="font-mono text-amber-100/90">
            maxTokens={pendingApproval.estimate.maxTokens.toLocaleString()} · maxIterations=
            {pendingApproval.estimate.maxIterations} · estShots=
            {pendingApproval.estimate.estimatedShots.toLocaleString()} · estUsd=$
            {pendingApproval.estimate.estimatedUsd.toFixed(4)} · hardware=false
          </p>
          <Button size="sm" disabled={busy} onClick={() => void approveAndLaunch()} className="gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5" />
            Approve &amp; Sign Single-Use Token
          </Button>
        </div>
      )}

      {error && (
        <p role="alert" className="text-xs text-destructive flex items-center gap-1.5">
          <ShieldAlert className="h-3.5 w-3.5" />
          {error}
        </p>
      )}
      {notice && <p className="text-xs font-mono text-cyan-300">{notice}</p>}

      {(turns.length > 0 || runStatus) && (
        <div className="space-y-3 border-t border-border pt-3">
          <div className="space-y-1">
            <div className="flex justify-between text-[11px] font-mono text-muted-foreground">
              <span>Token Budget Meter ({runStatus ?? "active"})</span>
              <span>
                {tokensUsed.toLocaleString()} / {tokenBudget.toLocaleString()} ({budgetPct}%)
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-muted overflow-hidden">
              <div className="h-full bg-cyan-400" style={{ width: `${budgetPct}%` }} />
            </div>
          </div>

          <ol className="space-y-2">
            {turns.map((turn) => (
              <li
                key={`${turn.turnIndex}-${turn.agentRole}`}
                className="rounded-md border border-border bg-background/70 p-2.5 text-xs space-y-1"
              >
                <div className="flex flex-wrap items-center gap-2 font-mono">
                  <Badge
                    variant="outline"
                    className={
                      turn.agentRole === "AURA"
                        ? "border-sky-500/50 text-sky-300"
                        : turn.agentRole === "AIDEN"
                          ? "border-cyan-500/50 text-cyan-300"
                          : "border-emerald-500/50 text-emerald-300"
                    }
                  >
                    <Sparkles className="h-3 w-3 mr-1" />
                    {turn.agentRole}
                  </Badge>
                  <Badge variant="secondary" className="text-[10px]">
                    {turn.verdict}
                  </Badge>
                  <span className="text-muted-foreground ml-auto">{turn.tokensUsed} tok</span>
                </div>
                <p className="font-medium">{turn.summary}</p>
                <pre className="whitespace-pre-wrap font-mono text-[11px] text-muted-foreground">{turn.content}</pre>
              </li>
            ))}
          </ol>

          {proposedPatch && (
            <div className="rounded-md border border-emerald-500/40 bg-emerald-500/5 p-3 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Proposed Tier 2 Diff (Awaiting Human Approval — Not Auto-Written)
              </div>
              <pre className="overflow-x-auto rounded bg-background p-2 font-mono text-[11px] text-emerald-200">
                {proposedPatch}
              </pre>
            </div>
          )}
        </div>
      )}

      {runs.length > 0 && (
        <div className="border-t border-border pt-3 space-y-1.5">
          <div className="text-[11px] font-mono uppercase text-muted-foreground">Recent Council Runs</div>
          <div className="flex flex-wrap gap-1.5">
            {runs.slice(0, 6).map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => {
                  setActiveRunId(r.id)
                  void loadRunHistory(r.id)
                }}
                className={`rounded border px-2 py-1 text-[11px] font-mono transition ${
                  activeRunId === r.id
                    ? "border-cyan-400 bg-cyan-500/15 text-cyan-200"
                    : "border-border bg-background text-muted-foreground hover:text-foreground"
                }`}
              >
                {r.status} · {r.objective.slice(0, 32)}…
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
