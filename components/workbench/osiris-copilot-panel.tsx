"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Cpu,
  ListTree,
  LogIn,
  Play,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  Terminal,
  Wrench,
  X,
} from "lucide-react"
import { useEscapeKey } from "@/hooks/use-escape-key"
import { useOsirisCopilot } from "@/hooks/use-osiris-copilot"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"
import {
  buildBalancedUnifiedPreview,
  buildSideBySideRows,
  numberDiffLines,
  summarizeDiffStats,
} from "@/lib/osiris/diff-hunks"
import { lineDiff } from "@/lib/osiris/editor-model"
import {
  buildWorkbenchContextSnapshot,
  formatWorkbenchSnapshotForPrompt,
  generateDynamicPrompts,
  type WorkbenchContextSnapshot,
} from "@/lib/osiris/workbench-context"
import { sha256Hex } from "@/lib/quantum/engine"
import { OsirisMarkdown } from "./osiris-markdown"
import type { DiscoveredCopilotModel } from "@/lib/osiris/capabilities"
import {
  type GovernedCopilotPatch,
  type LocalCopilotTurnResult,
  runDeterministicCopilotTurn,
  validatePatchApplication,
} from "@/lib/osiris/copilot-tools"

interface OsirisCliStatus {
  ideApiReachable: boolean
  ideApiBaseUrl: string
  ideApiVersion: string | null
  ideApiAuthenticated: boolean
  workerReachable: boolean
  workerAuthValid: boolean
}

interface CopilotRouteTraceView {
  intent?: string
  mode?: string
  selectedProvider?: string
  selectedModel?: string
  fallbackCount?: number
}

const DEFAULT_MODEL_CATALOG: DiscoveredCopilotModel[] = [
  {
    id: "auto:router",
    provider: "auto",
    modelId: "auto",
    label: "OSIRIS Auto-Router (Task-Aware)",
    family: "auto",
    supportsTools: true,
    source: "platform_env",
    verified: true,
  },
  {
    id: "google:gemini-2.5-pro",
    provider: "google",
    modelId: "gemini-2.5-pro",
    label: "Google Gemini (gemini-2.5-pro)",
    family: "gemini",
    supportsTools: true,
    source: "platform_env",
    verified: true,
  },
  {
    id: "mistral:codestral-latest",
    provider: "mistral",
    modelId: "codestral-latest",
    label: "Mistral (codestral-latest)",
    family: "mistral",
    supportsTools: true,
    source: "platform_env",
    verified: true,
  },
  {
    id: "ollama:gemma4:e4b",
    provider: "ollama",
    modelId: "gemma4:e4b",
    label: "Gemma 4 E4B (Local Ollama · Tools)",
    family: "gemma",
    supportsTools: true,
    source: "local_ollama",
    verified: true,
  },
  {
    id: "ollama:qwen3.5:4b",
    provider: "ollama",
    modelId: "qwen3.5:4b",
    label: "Qwen 3.5 4B (Local Ollama · Tools)",
    family: "qwen",
    supportsTools: true,
    source: "local_ollama",
    verified: true,
  },
  {
    id: "ollama:qwen3.5:9b",
    provider: "ollama",
    modelId: "qwen3.5:9b",
    label: "Qwen 3.5 9B (Local Ollama · Tools)",
    family: "qwen",
    supportsTools: true,
    source: "local_ollama",
    verified: true,
  },
  {
    id: "ollama:qwen2.5-coder:7b",
    provider: "ollama",
    modelId: "qwen2.5-coder:7b",
    label: "Qwen 2.5 Coder 7B (Local Ollama)",
    family: "qwen",
    supportsTools: true,
    source: "local_ollama",
    verified: true,
  },
  {
    id: "ollama:qwen3:8b",
    provider: "ollama",
    modelId: "qwen3:8b",
    label: "Qwen 3 8B (Local Ollama)",
    family: "qwen",
    supportsTools: true,
    source: "local_ollama",
    verified: true,
  },
  {
    id: "ollama:gemma3:4b",
    provider: "ollama",
    modelId: "gemma3:4b",
    label: "Gemma 3 4B (Local Ollama)",
    family: "gemma",
    supportsTools: false,
    source: "local_ollama",
    verified: true,
  },
]

interface PatchOutput {
  status: "AWAITING_USER_APPROVAL"
  governanceTier: 2
  filePath: string
  summary: string
  updatedContent: string
  baseSourceSha256?: string | null
}

interface QpuGateOutput {
  status: "AWAITING_APPROVAL_TOKEN"
  governanceTier: 3
  command: "submit"
  file: string
  backend: string
  shots: number
  dryRun?: boolean
}

function isPatchOutput(val: unknown): val is PatchOutput {
  const v = val as Record<string, unknown> | null
  return Boolean(
    v &&
      v.status === "AWAITING_USER_APPROVAL" &&
      typeof v.filePath === "string" &&
      typeof v.updatedContent === "string",
  )
}

function isQpuGateOutput(val: unknown): val is QpuGateOutput {
  const v = val as Record<string, unknown> | null
  return Boolean(
    v &&
      v.status === "AWAITING_APPROVAL_TOKEN" &&
      v.command === "submit" &&
      typeof v.file === "string" &&
      typeof v.backend === "string" &&
      typeof v.shots === "number",
  )
}

export const COPILOT_STARTER_PROMPTS = [
  "Explain this circuit and optimize its gate depth",
  "Add 3-qubit bit-flip QEC and simulate with depolarizing noise",
  "Find related Zenodo papers & GitHub repos for this circuit",
] as const

export function OsirisCopilotPanel({
  activeFile,
  activeSource,
  externalPrompt,
  onClearExternalPrompt,
  onApplyPatch,
  workbenchContext,
  onRefreshSimulation,
  onOpenCliModal,
  onToggleDiffLens,
  initialOrgId = "",
  initialWorkspaceId = "",
}: {
  activeFile: string
  activeSource: string
  externalPrompt?: string | null
  onClearExternalPrompt?: () => void
  onApplyPatch?: (updatedContent: string, summary: string) => void
  workbenchContext?: WorkbenchContextSnapshot
  onRefreshSimulation?: () => void
  onOpenCliModal?: () => void
  onToggleDiffLens?: () => void
  initialOrgId?: string
  initialWorkspaceId?: string
}) {
  const [authStatus, setAuthStatus] = useState<"checking" | "guest" | "authenticated">("checking")
  const turnSeqRef = useRef(0)
  const [orgId, setOrgId] = useState(initialOrgId)
  const [workspaceId, setWorkspaceId] = useState(initialWorkspaceId)
  const [input, setInput] = useState("")
  const [availableModels, setAvailableModels] = useState<DiscoveredCopilotModel[]>(DEFAULT_MODEL_CATALOG)
  const [selectedModelId, setSelectedModelId] = useState<string>("auto:router")
  const [routeTrace, setRouteTrace] = useState<CopilotRouteTraceView | null>(null)
  const [osirisCliStatus, setOsirisCliStatus] = useState<OsirisCliStatus | null>(null)
  // What the server reports it would use for a reply; "configured" is not "verified" (a provider can still refuse).
  const [modelStatus, setModelStatus] = useState<{
    source: string
    provider: string | null
    modelId?: string | null
    verified?: boolean
  } | null>(null)
  const [appliedKeys, setAppliedKeys] = useState<Record<string, "applied" | "rejected">>({})
  const [localTurns, setLocalTurns] = useState<Array<{ id: string; turn: LocalCopilotTurnResult }>>([])
  const [nonUnitaryConfirmed, setNonUnitaryConfirmed] = useState<Record<string, boolean>>({})
  const [undoSnapshots, setUndoSnapshots] = useState<Record<string, string>>({})
  const [patchErrorByKey, setPatchErrorByKey] = useState<Record<string, string | null>>({})
  const [expandedToolLoops, setExpandedToolLoops] = useState<Record<string, boolean>>({})
  const [diffModeByKey, setDiffModeByKey] = useState<Record<string, "unified" | "split">>({})
  const [diffExpandedByKey, setDiffExpandedByKey] = useState<Record<string, boolean>>({})
  const [promptsForcedOpen, setPromptsForcedOpen] = useState(false)
  const [approvalModal, setApprovalModal] = useState<{
    gate: QpuGateOutput
    loading: boolean
    error: string | null
    result: string | null
    estimateUsd: number
  } | null>(null)
  useEscapeKey(approvalModal !== null && !approvalModal.loading, () => setApprovalModal(null))

  useEffect(() => {
    if (authStatus !== "authenticated") return
    let cancelled = false
    const ctrl = new AbortController()
    const timer = window.setTimeout(() => ctrl.abort(), 4500)
    fetch("/api/osiris/capabilities", { cache: "no-store", signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          cap: {
            copilot?: {
              expectedSource?: string
              platformProvider?: string | null
              verified?: boolean
              availableModels?: DiscoveredCopilotModel[]
            }
            osirisCli?: OsirisCliStatus
          } | null,
        ) => {
          if (cancelled) return
          if (!cap?.copilot) {
            setModelStatus({
              source: "deterministic_fallback",
              provider: null,
              modelId: null,
              verified: false,
            })
            return
          }
          const models =
            Array.isArray(cap.copilot.availableModels) && cap.copilot.availableModels.length > 0
              ? cap.copilot.availableModels
              : DEFAULT_MODEL_CATALOG
          setAvailableModels(models)
          if (cap.osirisCli) {
            setOsirisCliStatus(cap.osirisCli)
          }
          const primary = models[0]
          if (primary) {
            setSelectedModelId(primary.id)
          }
          setModelStatus({
            source: cap.copilot.expectedSource ?? (primary ? "platform_env" : "deterministic_fallback"),
            provider: primary?.provider ?? cap.copilot.platformProvider ?? null,
            modelId: primary?.modelId ?? null,
            verified: Boolean(cap.copilot.verified),
          })
        },
      )
      .catch(() => {
        if (!cancelled) {
          setModelStatus({
            source: "deterministic_fallback",
            provider: null,
            modelId: null,
            verified: false,
          })
        }
      })
      .finally(() => window.clearTimeout(timer))
    return () => {
      cancelled = true
      ctrl.abort()
      window.clearTimeout(timer)
    }
  }, [authStatus])

  useEffect(() => {
    let active = true
    const client = getOsirisRealtimeClient()
    if (!client) {
      queueMicrotask(() => {
        if (active) setAuthStatus("guest")
      })
      return () => {
        active = false
      }
    }

    const hydrateTenant = async () => {
      try {
        const res = await fetch("/api/osiris/onboarding", { cache: "no-store" })
        if (!active || !res.ok) return
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean
          orgId?: string | null
          workspaceId?: string | null
        } | null
        if (!active || !data?.ok) return
        if (data.orgId) setOrgId((prev) => prev || String(data.orgId))
        if (data.workspaceId) setWorkspaceId((prev) => prev || String(data.workspaceId))
      } catch {
        /* ignore */
      }
    }

    void client.auth
      .getUser()
      .then(({ data }) => {
        if (!active) return
        if (data.user) {
          setAuthStatus("authenticated")
          void hydrateTenant()
        } else {
          setAuthStatus("guest")
        }
      })
      .catch(() => {
        if (active) setAuthStatus("guest")
      })

    const { data: sub } = client.auth.onAuthStateChange((_event, session) => {
      if (!active) return
      if (session?.user) {
        setAuthStatus("authenticated")
        void hydrateTenant()
      } else {
        setAuthStatus("guest")
      }
    })

    return () => {
      active = false
      sub.subscription.unsubscribe()
    }
  }, [])

  const isAuthenticated = authStatus === "authenticated"
  const effectiveOrgId = orgId.trim() || initialOrgId.trim()
  const effectiveWorkspaceId = workspaceId.trim() || initialWorkspaceId.trim()
  const activeModelOption =
    availableModels.find((m) => m.id === selectedModelId) ?? availableModels[0] ?? null
  const cliConnected = Boolean(
    osirisCliStatus?.ideApiReachable || osirisCliStatus?.workerReachable,
  )

  const handleModelChange = (newId: string) => {
    setSelectedModelId(newId)
    const found = availableModels.find((m) => m.id === newId)
    if (found) {
      setModelStatus({
        source: found.source === "tenant_byok" ? "tenant_byok" : "platform_env",
        provider: found.provider,
        modelId: found.modelId,
        verified: false,
      })
    }
  }

  const effectiveContext = useMemo(
    () => workbenchContext ?? buildWorkbenchContextSnapshot({ activeFile, activeSource }),
    [workbenchContext, activeFile, activeSource],
  )
  const telemetrySummary = useMemo(
    () => formatWorkbenchSnapshotForPrompt(effectiveContext),
    [effectiveContext],
  )
  const dynamicChips = useMemo(
    () => generateDynamicPrompts(effectiveContext),
    [effectiveContext],
  )

  const copilot = useOsirisCopilot({
    orgId: effectiveOrgId,
    workspaceId: effectiveWorkspaceId,
    activeFile,
    activeSource,
    workbenchTelemetrySummary: telemetrySummary,
    selectedModel: activeModelOption
      ? { provider: activeModelOption.provider, modelId: activeModelOption.modelId }
      : null,
    onSourceHeader: (header) => {
      if (!header) return
      if (header.startsWith("live;")) {
        setModelStatus((prev) => (prev ? { ...prev, verified: true } : prev))
      } else if (header.includes("reason=provider_error")) {
        setModelStatus((prev) => (prev ? { ...prev, verified: false } : prev))
      }
    },
    onRouteTraceHeader: (traceJson) => {
      if (!traceJson) return
      try {
        const parsed = JSON.parse(traceJson) as CopilotRouteTraceView
        if (parsed && typeof parsed === "object") {
          setRouteTrace(parsed)
        }
      } catch {
        /* ignore malformed trace header */
      }
    },
  })

  const effectiveInput = externalPrompt ? `${externalPrompt}\n${input}`.trim() : input
  const isStreaming = copilot.status === "submitted" || copilot.status === "streaming"

  const runLocalDeterministicTurn = (promptText: string) => {
    const turn = runDeterministicCopilotTurn({
      prompt: promptText,
      activeFile,
      activeSource,
    })
    const turnId = `local-${Date.now()}-${++turnSeqRef.current}`
    setLocalTurns((prev) => [...prev, { id: turnId, turn }])
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("osiris:onboarding-step", { detail: { step: "usedCopilot" } }))
    }
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const text = effectiveInput.trim()
    if (!text || isStreaming) return
    if (!isAuthenticated) {
      runLocalDeterministicTurn(text)
      setInput("")
      onClearExternalPrompt?.()
      return
    }
    void copilot.sendMessage({ text })
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("osiris:onboarding-step", { detail: { step: "usedCopilot" } }))
    }
    setInput("")
    onClearExternalPrompt?.()
  }

  const handleApproveQpu = async () => {
    if (!approvalModal) return
    setApprovalModal((prev) => (prev ? { ...prev, loading: true, error: null, result: null } : null))
    const { gate } = approvalModal
    const command = {
      cmd: "submit" as const,
      file: gate.file,
      backend: gate.backend,
      shots: gate.shots,
      dryRun: false,
    }

    try {
      const tokenRes = await fetch("/api/osiris/approvals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ orgId: effectiveOrgId, command }),
      })
      const tokenBody = (await tokenRes.json().catch(() => null)) as {
        approvalToken?: string
        error?: string
      } | null
      if (!tokenRes.ok || !tokenBody?.approvalToken) {
        setApprovalModal((prev) =>
          prev
            ? {
                ...prev,
                loading: false,
                error: tokenBody?.error ?? `Approval token request failed (${tokenRes.status})`,
              }
            : null,
        )
        return
      }

      const cliRes = await fetch("/api/osiris/cli", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          orgId: effectiveOrgId,
          workspaceId: effectiveWorkspaceId,
          command,
          approvedByHuman: true,
          approvalToken: tokenBody.approvalToken,
        }),
      })
      const cliBody = (await cliRes.json().catch(() => null)) as {
        runId?: string
        error?: string
        evidenceClass?: string
      } | null

      if (!cliRes.ok) {
        setApprovalModal((prev) =>
          prev
            ? {
                ...prev,
                loading: false,
                error: cliBody?.error ?? `CLI submission failed (${cliRes.status})`,
              }
            : null,
        )
        return
      }

      setApprovalModal((prev) =>
        prev
          ? {
              ...prev,
              loading: false,
              result: `Dispatched run ${cliBody?.runId ?? "ok"} (${cliBody?.evidenceClass ?? "HARDWARE_SUBMITTED"}).`,
            }
          : null,
      )
    } catch (err) {
      setApprovalModal((prev) =>
        prev
          ? {
              ...prev,
              loading: false,
              error: err instanceof Error ? err.message : "Network error during QPU approval",
            }
          : null,
      )
    }
  }

  return (
    <div className="flex h-full flex-col gap-3 text-xs">
      {/* Copilot Header & Auth State */}
      <div className="space-y-2 rounded-md border border-border bg-muted/20 p-2.5">
        <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-foreground">
          <span className="inline-flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 text-primary" />
            <span>OSIRIS Quantum Copilot</span>
          </span>
          {!isAuthenticated && authStatus !== "checking" && (
            <Link
              href="/auth"
              className="inline-flex items-center gap-1 rounded bg-cyan-500 px-2 py-0.5 text-[10px] font-semibold text-slate-950 hover:bg-cyan-400"
            >
              <LogIn className="h-3 w-3" />
              Sign in
            </Link>
          )}
        </div>

        {!isAuthenticated && authStatus !== "checking" ? (
          <p className="text-[11px] text-muted-foreground leading-relaxed">
            Sign in to use OSIRIS Copilot cloud LLMs, BYOK models, and cloud{" "}
            <code className="font-mono">osiris-cli</code> workers. Local Governed Engine &amp; Tier 1 browser
            compilation/simulation work immediately without an account.
          </p>
        ) : isAuthenticated ? (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
              {modelStatus === null ? (
                <span className="inline-flex items-center gap-1.5 text-slate-400">
                  <span className="h-1.5 w-1.5 rounded-full bg-slate-500" />
                  Checking model configuration…
                </span>
              ) : modelStatus.source === "deterministic_fallback" ? (
                <span className="inline-flex items-center gap-1.5 text-amber-300" data-copilot-model="fallback">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                  No language model: replies are the labelled local fallback
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-emerald-300" data-copilot-model="configured">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  {modelStatus.verified && !copilot.error ? (
                    <>Model active ({modelStatus.source === "tenant_byok" ? "your key" : modelStatus.provider ?? "server key"} · live session)</>
                  ) : (
                    <>Model configured ({modelStatus.source === "tenant_byok" ? "your key" : modelStatus.provider ?? "server key"}), not yet verified</>
                  )}
                </span>
              )}
              <Link href="/ide-platform/integrations" className="text-[10px] font-mono text-cyan-400 hover:underline">
                BYOK Models
              </Link>
            </div>
            {routeTrace?.selectedProvider && (
              <div
                data-testid="copilot-route-trace-badge"
                className="flex flex-wrap items-center gap-1.5 rounded border border-cyan-500/30 bg-cyan-950/20 px-2 py-0.5 font-mono text-[10px] text-cyan-300"
              >
                <span>
                  {routeTrace.mode === "auto" ? "Auto" : "Pinned"} · {routeTrace.intent ?? "general"} →{" "}
                  {routeTrace.selectedProvider}/{routeTrace.selectedModel}
                </span>
                {typeof routeTrace.fallbackCount === "number" && routeTrace.fallbackCount > 0 ? (
                  <span className="rounded bg-amber-500/20 px-1 text-amber-300">
                    failover ×{routeTrace.fallbackCount}
                  </span>
                ) : null}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <Cpu className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                <select
                  aria-label="Select Copilot AI Model"
                  data-testid="copilot-model-selector"
                  value={selectedModelId}
                  onChange={(e) => handleModelChange(e.target.value)}
                  className="min-w-0 flex-1 truncate rounded border border-border bg-background px-2 py-1 text-[11px] text-foreground focus:border-cyan-400 focus:outline-none"
                >
                  {availableModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
              <span
                data-testid="osiris-cli-connection-badge"
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                  cliConnected
                    ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-300"
                    : "border-border bg-muted/40 text-muted-foreground"
                }`}
              >
                <Terminal className="h-2.5 w-2.5" />
                {osirisCliStatus?.ideApiReachable && osirisCliStatus.ideApiAuthenticated
                  ? `osiris-cli v${osirisCliStatus.ideApiVersion ?? "1.7.0"}`
                  : osirisCliStatus?.workerReachable
                    ? "osiris-cli worker"
                    : "osiris-cli Tier 1"}
              </span>
            </div>
          </div>
        ) : null}

        {/* Live Reactive Workbench Telemetry Bar */}
        <div
          data-testid="copilot-workbench-context-bar"
          className="flex flex-wrap items-center justify-between gap-1.5 rounded border border-[#1d2a40] bg-[#070b13] px-2 py-1 font-mono text-[10px]"
        >
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span
              className={`rounded px-1.5 py-0.5 font-semibold ${
                effectiveContext.astSummary.parseSuccess
                  ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                  : "bg-red-500/15 text-red-300 border border-red-500/35"
              }`}
            >
              {effectiveContext.astSummary.parseSuccess
                ? "PARSE OK"
                : `AST ERR (${effectiveContext.diagnostics.length})`}
            </span>
            <span className="text-slate-300 truncate">
              {effectiveContext.astSummary.qubitCount}Q · d={effectiveContext.astSummary.gateCounts.depth} · 2Q=
              {effectiveContext.astSummary.gateCounts.n2q}
              {effectiveContext.astSummary.gateCounts.n3q > 0
                ? ` · 3Q=${effectiveContext.astSummary.gateCounts.n3q}`
                : ""}
            </span>
            <span
              className={`rounded px-1.5 py-0.5 ${
                effectiveContext.tierRouting.plane === "tier2_osiris_cli"
                  ? "bg-amber-500/15 text-amber-200 border border-amber-500/35"
                  : effectiveContext.tierRouting.plane === "tier1_browser_dynamic_cptp"
                    ? "bg-violet-500/15 text-violet-200 border border-violet-500/35"
                    : "bg-cyan-500/10 text-cyan-200 border border-cyan-500/30"
              }`}
            >
              {effectiveContext.tierRouting.plane === "tier2_osiris_cli"
                ? "TIER-2 CLI"
                : effectiveContext.tierRouting.plane === "tier1_browser_dynamic_cptp"
                  ? "DYNAMIC CPTP"
                  : "TIER-1 UNITARY"}
            </span>
          </div>
          <div className="flex items-center gap-1">
            {effectiveContext.simulation.isStale && onRefreshSimulation && (
              <button
                type="button"
                data-testid="copilot-refresh-stale-run-btn"
                onClick={onRefreshSimulation}
                className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-200 hover:bg-amber-500/25"
                title="Re-run browser simulation on the edited buffer"
              >
                <Play className="h-2.5 w-2.5" />
                Refresh Run
              </button>
            )}
            {(effectiveContext.tierRouting.isDynamicCptp ||
              effectiveContext.tierRouting.tier === "tier2_osiris_cli") &&
              onOpenCliModal && (
                <button
                  type="button"
                  data-testid="copilot-stage-cli-btn"
                  onClick={onOpenCliModal}
                  className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] text-cyan-200 hover:bg-cyan-500/20"
                  title={effectiveContext.tierRouting.suggestedCliCommand}
                >
                  <Terminal className="h-2.5 w-2.5" />
                  osiris-cli
                </button>
              )}
          </div>
        </div>
      </div>

      {/* Actionable error banner */}
      {copilot.errorInfo && (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-md border border-red-900/70 bg-red-950/30 p-3 text-xs"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-red-300">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-400" />
              <span>{copilot.errorInfo.title}</span>
            </div>
            <button
              type="button"
              onClick={copilot.dismissError}
              aria-label="Dismiss error"
              className="rounded p-0.5 text-red-400/70 hover:bg-red-900/40 hover:text-red-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <p className="text-red-200/80">{copilot.errorInfo.detail}</p>

          <div className="flex items-center gap-2">
            {copilot.errorInfo.retryable && (
              <button
                type="button"
                onClick={copilot.retryLastTurn}
                className="inline-flex items-center gap-1 rounded bg-red-600/80 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-red-500"
              >
                <RotateCcw className="h-3 w-3" />
                Retry turn
              </button>
            )}
            {copilot.errorInfo.code === "AUTH" && (
              <Link
                href="/auth"
                className="rounded bg-zinc-800 px-2.5 py-1 text-[11px] font-medium text-zinc-100 hover:bg-zinc-700"
              >
                Sign in
              </Link>
            )}
            {copilot.errorInfo.code === "QUOTA" && (
              <Link
                href="/ide-platform/settings"
                className="rounded bg-zinc-800 px-2.5 py-1 text-[11px] font-medium text-zinc-100 hover:bg-zinc-700"
              >
                View quotas
              </Link>
            )}
            {copilot.errorInfo.code === "UNCONFIGURED" && (
              <>
                <Link
                  href="/ide-platform/integrations"
                  className="rounded bg-zinc-800 px-2.5 py-1 text-[11px] font-medium text-zinc-100 hover:bg-zinc-700"
                >
                  Manage BYOK keys
                </Link>
                <button
                  type="button"
                  onClick={() => {
                    copilot.dismissError()
                    runLocalDeterministicTurn("Explain this circuit and optimize its gate depth")
                  }}
                  className="rounded bg-cyan-600/80 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-cyan-500"
                >
                  Run with Local Engine
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Message stream */}
      <div className="flex-1 min-h-0 space-y-2.5 overflow-y-auto pr-1">
        {(copilot.messages.length > 0 || localTurns.length > 0) && (
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => setPromptsForcedOpen((prev) => !prev)}
              aria-expanded={promptsForcedOpen}
              className="inline-flex items-center gap-1 rounded border border-cyan-500/30 bg-cyan-500/5 px-2 py-0.5 font-mono text-[10px] text-cyan-300 hover:bg-cyan-500/15"
            >
              {promptsForcedOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
              <span>Quick Starter Prompts</span>
            </button>
          </div>
        )}

        {(copilot.messages.length === 0 && localTurns.length === 0) || promptsForcedOpen ? (
          <div className="space-y-3 py-1">
            {copilot.messages.length === 0 && localTurns.length === 0 && (
              <p className="text-muted-foreground leading-relaxed">
                Ask OSIRIS to explain circuits, refactor DNA-Lang / OpenQASM 3.0, run Tier 1 simulations, or search
                Zenodo &amp; GitHub prior art.
              </p>
            )}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
                <span>Live AST-Anchored Actions</span>
                <span className="text-cyan-400/90">{effectiveContext.fileName}</span>
              </div>
              {dynamicChips.map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  disabled={isStreaming}
                  data-testid={chip.testId}
                  onClick={() => {
                    onClearExternalPrompt?.()
                    setInput("")
                    setPromptsForcedOpen(false)
                    if (
                      chip.preferLocalEngine ||
                      !isAuthenticated ||
                      modelStatus?.source === "deterministic_fallback"
                    ) {
                      runLocalDeterministicTurn(chip.prompt)
                      return
                    }
                    void copilot.sendMessage({ text: chip.prompt })
                  }}
                  className="w-full rounded-md border border-cyan-500/30 bg-cyan-500/5 px-2.5 py-2 text-left text-[11px] text-slate-200 transition hover:border-cyan-400/60 hover:bg-cyan-500/15 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <span className="mr-1.5 inline-flex items-center gap-1 rounded border border-cyan-400/35 bg-cyan-950/60 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wide text-cyan-300">
                    <Sparkles className="h-2.5 w-2.5 text-cyan-400" aria-hidden="true" />
                    {chip.badge}
                  </span>
                  <span>{chip.label}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {/* Local Deterministic Governed Tool-Calling Turns */}
        {localTurns.map(({ id, turn }) => {
          const patch: GovernedCopilotPatch | null = turn.patch
          const patchKey = `local-patch-${id}`
          const decision = appliedKeys[patchKey]
          const confirmed = Boolean(nonUnitaryConfirmed[patchKey])
          const check = patch ? validatePatchApplication(patch, activeSource, confirmed) : null
          const isStale = check?.errorCode === "STALE_BUFFER_SHA256_MISMATCH" && decision !== "applied"
          const rawDiff = patch ? lineDiff(activeSource, patch.updatedContent) : []
          const diffStats = summarizeDiffStats(rawDiff)
          const previewDiff = patch ? buildBalancedUnifiedPreview(activeSource, patch.updatedContent, 28) : null
          const fullNumbered = patch ? numberDiffLines(rawDiff) : []
          const splitRows = patch ? buildSideBySideRows(activeSource, patch.updatedContent) : []
          const diffMode = diffModeByKey[patchKey] ?? (diffStats.isFullReplacement ? "split" : "unified")
          const diffExpanded = Boolean(diffExpandedByKey[patchKey])
          const loopExpanded = Boolean(expandedToolLoops[id])
          const undoSource = undoSnapshots[patchKey]

          return (
            <div key={id} className="space-y-2" data-testid="copilot-local-turn">
              <div className="rounded-md border border-primary/40 bg-primary/10 p-2.5">
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Operator
                </div>
                <div className="whitespace-pre-wrap break-words leading-relaxed">{turn.prompt}</div>
              </div>

              <div className="space-y-2.5 rounded-md border border-border bg-card/80 p-2.5">
                <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  <span>OSIRIS Copilot · Local Governed Tool Loop</span>
                  <span className="rounded bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                    DETERMINISTIC
                  </span>
                </div>

                {/* Collapsible Deterministic Tool-Loop Summary Pill (D10) */}
                <div>
                  <button
                    type="button"
                    aria-expanded={loopExpanded}
                    data-testid="copilot-tool-loop-pill"
                    onClick={() => setExpandedToolLoops((prev) => ({ ...prev, [id]: !prev[id] }))}
                    className="flex w-full items-center justify-between gap-1.5 rounded border border-emerald-500/35 bg-emerald-950/25 px-2 py-1 font-mono text-[10px] text-emerald-200 hover:bg-emerald-950/40"
                  >
                    <span className="inline-flex items-center gap-1.5 truncate">
                      {loopExpanded ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
                      <Wrench className="h-3 w-3 shrink-0 text-cyan-400" />
                      <span>
                        ✓ DETERMINISTIC LOOP · {turn.toolCalls.length}/{turn.toolCalls.length} VERIFIED
                        {patch ? ` · sha256:${patch.baseSourceSha256.slice(0, 8)}` : ""}
                      </span>
                    </span>
                    <span className="text-[9px] uppercase text-slate-400">{loopExpanded ? "Hide trace" : "Inspect"}</span>
                  </button>

                  {loopExpanded && (
                    <div className="mt-1.5 space-y-1">
                      {turn.toolCalls.map((tc, tIdx) => (
                        <div
                          key={tIdx}
                          className="flex items-center gap-1.5 rounded border border-border bg-muted/30 px-2 py-1 font-mono text-[11px] text-muted-foreground"
                        >
                          <Wrench className="h-3 w-3 text-cyan-400" />
                          <span className="text-slate-200">{tc.tool}</span>
                          <span className="truncate text-[10px] text-slate-400">({tc.inputSummary})</span>
                          <span className="ml-auto text-[10px] uppercase text-emerald-400">VERIFIED</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <OsirisMarkdown content={turn.replyText} />

                {patch && (
                  <div
                    className="space-y-2 rounded border border-cyan-800/60 bg-cyan-950/20 p-2.5"
                    data-testid="copilot-governed-patch"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-cyan-300">
                      <span>Tier 2 Governed Patch · {patch.filePath}</span>
                      <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] text-emerald-300">
                        {patch.equivalence.classification}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 rounded bg-slate-950/70 p-2 font-mono text-[10px]">
                      <div>
                        <span className="text-slate-400">Depth:</span>{" "}
                        <span className="text-slate-100">
                          {patch.beforeMetrics.depth} → {patch.afterMetrics.depth}
                        </span>{" "}
                        <span className="text-emerald-400">
                          ({patch.depthDelta <= 0 ? patch.depthDelta : `+${patch.depthDelta}`})
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400">2Q Gates:</span>{" "}
                        <span className="text-slate-100">
                          {patch.beforeMetrics.twoQubitGates} → {patch.afterMetrics.twoQubitGates}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400">Total Ops:</span>{" "}
                        <span className="text-slate-100">
                          {patch.beforeMetrics.totalOps} → {patch.afterMetrics.totalOps}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-slate-400">
                      <span>
                        Bound base SHA-256: <code>{patch.baseSourceSha256.slice(0, 16)}…</code> ·{" "}
                        <span className="text-rose-300">-{diffStats.removedCount}</span> /{" "}
                        <span className="text-emerald-300">+{diffStats.addedCount}</span>
                      </span>
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setDiffModeByKey((p) => ({ ...p, [patchKey]: "unified" }))}
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${
                            diffMode === "unified"
                              ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
                              : "text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          <ListTree className="h-3 w-3" />
                          Hunks
                        </button>
                        <button
                          type="button"
                          onClick={() => setDiffModeByKey((p) => ({ ...p, [patchKey]: "split" }))}
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${
                            diffMode === "split"
                              ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
                              : "text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          <Columns2 className="h-3 w-3" />
                          Side-by-Side
                        </button>
                        {onToggleDiffLens && (
                          <button
                            type="button"
                            onClick={onToggleDiffLens}
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:text-cyan-200"
                            title="Toggle Workbench 3-Way .dna ↔ QASM Lens"
                          >
                            <ArrowLeftRight className="h-3 w-3" />
                            3-Way Lens
                          </button>
                        )}
                      </div>
                    </div>

                    {isStale && (
                      <div
                        role="alert"
                        data-testid="copilot-patch-stale-warning"
                        className="rounded border border-amber-500/50 bg-amber-950/40 p-2 text-[11px] text-amber-200"
                      >
                        <strong>STALE PATCH BLOCKED:</strong> {check?.reason}
                      </div>
                    )}

                    {patch.requiresNonUnitaryConfirmation && decision !== "applied" && (
                      <label className="flex items-start gap-2 rounded border border-amber-600/40 bg-amber-950/20 p-2 text-[11px] text-amber-200">
                        <input
                          type="checkbox"
                          checked={confirmed}
                          onChange={(e) =>
                            setNonUnitaryConfirmed((prev) => ({ ...prev, [patchKey]: e.target.checked }))
                          }
                          className="mt-0.5"
                        />
                        <span>
                          Confirm applying patch with <strong>{patch.equivalence.classification}</strong> (
                          {patch.equivalence.method})
                        </span>
                      </label>
                    )}

                    {patchErrorByKey[patchKey] && (
                      <div className="text-[11px] text-red-400">{patchErrorByKey[patchKey]}</div>
                    )}

                    {diffMode === "split" ? (
                      <div className="max-h-52 overflow-auto rounded border border-[#1a2436] bg-[#070a10] font-mono text-[10px]">
                        <div className="grid grid-cols-2 border-b border-[#182234] bg-[#0c121e] px-2 py-1 text-[9px] uppercase tracking-wider text-slate-400">
                          <span>Current Buffer (-{diffStats.removedCount})</span>
                          <span>Optimized Circuit (+{diffStats.addedCount})</span>
                        </div>
                        {(diffExpanded ? splitRows : splitRows.slice(0, 22)).map((row, ri) => (
                          <div key={ri} className="grid grid-cols-2 divide-x divide-[#182234]">
                            <div
                              className={`truncate px-1.5 py-0.5 ${
                                row.left?.kind === "remove"
                                  ? "bg-red-950/55 text-red-300"
                                  : "text-slate-500"
                              }`}
                            >
                              {row.left ? `${String(row.left.lineNo).padStart(2, " ")} ${row.left.kind === "remove" ? "-" : " "} ${row.left.text}` : ""}
                            </div>
                            <div
                              className={`truncate px-1.5 py-0.5 ${
                                row.right?.kind === "add"
                                  ? "bg-emerald-950/55 text-emerald-300"
                                  : "text-slate-400"
                              }`}
                            >
                              {row.right ? `${String(row.right.lineNo).padStart(2, " ")} ${row.right.kind === "add" ? "+" : " "} ${row.right.text}` : ""}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <pre className="max-h-52 overflow-auto rounded border border-[#1a2436] bg-[#070a10] p-1.5 font-mono text-[10.5px]">
                        {diffExpanded
                          ? fullNumbered.map((line, li) => (
                              <div
                                key={li}
                                className={
                                  line.kind === "add"
                                    ? "bg-emerald-950/60 text-emerald-300 px-1"
                                    : line.kind === "remove"
                                      ? "bg-red-950/60 text-red-300 px-1"
                                      : "text-muted-foreground px-1"
                                }
                              >
                                {line.kind === "add" ? "+ " : line.kind === "remove" ? "- " : "  "}
                                {line.text}
                              </div>
                            ))
                          : (previewDiff?.lines ?? []).map((line, li) => {
                              if (line.kind === "hunk") {
                                return (
                                  <div key={li} className="bg-cyan-950/40 px-1 py-0.5 text-[10px] text-cyan-300">
                                    {line.text}
                                  </div>
                                )
                              }
                              if (line.kind === "elided") {
                                return (
                                  <div key={li} className="bg-slate-900/80 px-1 py-0.5 text-[10px] italic text-slate-400">
                                    {line.text}
                                  </div>
                                )
                              }
                              return (
                                <div
                                  key={li}
                                  className={
                                    line.kind === "add"
                                      ? "bg-emerald-950/60 text-emerald-300 px-1"
                                      : line.kind === "remove"
                                        ? "bg-red-950/60 text-red-300 px-1"
                                        : "text-muted-foreground px-1"
                                  }
                                >
                                  {line.kind === "add" ? "+ " : line.kind === "remove" ? "- " : "  "}
                                  {line.text}
                                </div>
                              )
                            })}
                      </pre>
                    )}

                    {(previewDiff?.truncated || splitRows.length > 22) && (
                      <button
                        type="button"
                        onClick={() => setDiffExpandedByKey((p) => ({ ...p, [patchKey]: !p[patchKey] }))}
                        className="text-[10px] font-mono text-cyan-300 hover:underline"
                      >
                        {diffExpanded ? "Collapse diff preview" : `Expand all ${fullNumbered.length} diff lines`}
                      </button>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      {decision !== "applied" ? (
                        <>
                          <button
                            type="button"
                            data-testid="copilot-apply-diff-btn"
                            disabled={!check?.allowed}
                            onClick={() => {
                              const verifyNow = validatePatchApplication(patch, activeSource, confirmed)
                              if (!verifyNow.allowed) {
                                setPatchErrorByKey((prev) => ({ ...prev, [patchKey]: verifyNow.reason }))
                                return
                              }
                              setPatchErrorByKey((prev) => ({ ...prev, [patchKey]: null }))
                              setUndoSnapshots((prev) => ({ ...prev, [patchKey]: activeSource }))
                              onApplyPatch?.(patch.updatedContent, patch.summary)
                              setAppliedKeys((prev) => ({ ...prev, [patchKey]: "applied" }))
                            }}
                            className="inline-flex items-center gap-1 rounded bg-emerald-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-600 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Check className="h-3 w-3" />
                            Apply Patch &amp; Mint Receipt
                          </button>
                          <button
                            type="button"
                            onClick={() => setAppliedKeys((prev) => ({ ...prev, [patchKey]: "rejected" }))}
                            className="rounded border border-border px-2 py-1 text-[11px] hover:bg-muted"
                          >
                            Reject
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="rounded bg-emerald-950/60 px-2 py-1 font-mono text-[10px] text-emerald-300">
                            APPLIED TO EDITOR
                          </span>
                          {undoSource !== undefined && (
                            <button
                              type="button"
                              data-testid="copilot-undo-patch-btn"
                              onClick={() => {
                                onApplyPatch?.(undoSource, "Reverted Copilot optimization patch")
                                setAppliedKeys((prev) => {
                                  const next = { ...prev }
                                  delete next[patchKey]
                                  return next
                                })
                              }}
                              className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200 hover:bg-amber-500/20"
                            >
                              <RotateCcw className="h-3 w-3" />
                              Undo Patch
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )
        })}

        {copilot.messages.map((msg) => (
          <div
            key={msg.id}
            className={`rounded-md border p-2.5 ${
              msg.role === "user"
                ? "border-primary/40 bg-primary/10"
                : "border-border bg-card/80"
            }`}
          >
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              {msg.role === "user" ? "Operator" : "OSIRIS Copilot"}
            </div>

            <div className="space-y-2">
              {msg.parts.map((part, idx) => {
                if (part.type === "text") {
                  return msg.role === "assistant" ? (
                    <OsirisMarkdown key={idx} content={part.text} />
                  ) : (
                    <div key={idx} className="whitespace-pre-wrap break-words leading-relaxed">
                      {part.text}
                    </div>
                  )
                }

                // Tool call / output part
                if (part.type.startsWith("tool-") || part.type === "dynamic-tool") {
                  const rec = part as unknown as Record<string, unknown>
                  const toolName =
                    typeof rec.toolName === "string"
                      ? rec.toolName
                      : part.type.replace(/^tool-/, "")
                  const state = typeof rec.state === "string" ? rec.state : "pending"
                  const output = rec.output

                  const isToolError =
                    state === "output-error" ||
                    (typeof output === "object" &&
                      output !== null &&
                      "exitCode" in output &&
                      (output as { exitCode?: number }).exitCode !== 0)

                  const partKey = `${msg.id}-${idx}`

                  if (isPatchOutput(output)) {
                    const diff = lineDiff(activeSource, output.updatedContent)
                    const diffStats = summarizeDiffStats(diff)
                    const splitRows = buildSideBySideRows(activeSource, output.updatedContent)
                    const decision = appliedKeys[partKey]
                    const undoSource = undoSnapshots[partKey]
                    const diffMode = diffModeByKey[partKey] ?? (diffStats.isFullReplacement ? "split" : "unified")
                    const compileInfo = (output as unknown as { compile?: { ok?: boolean; stderr?: string } }).compile
                    const compileFailed = Boolean(compileInfo && compileInfo.ok === false)
                    const currentBufferSha = sha256Hex(activeSource)
                    const baseMismatch = Boolean(
                      output.baseSourceSha256 &&
                        output.baseSourceSha256 !== currentBufferSha &&
                        decision !== "applied",
                    )
                    return (
                      <div key={idx} className="space-y-2 rounded border border-cyan-800/60 bg-cyan-950/20 p-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-cyan-300">
                          <span>Tier 2 Patch · {output.filePath}</span>
                          {compileFailed ? (
                            <span className="rounded bg-red-950/80 px-1.5 py-0.5 text-[10px] uppercase text-red-300">
                              COMPILE_REFUSED
                            </span>
                          ) : (
                            decision && (
                              <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] uppercase">
                                {decision}
                              </span>
                            )
                          )}
                        </div>
                        <p className="text-[11px] text-muted-foreground">{output.summary}</p>
                        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-slate-400">
                          <span>
                            {output.baseSourceSha256 ? (
                              <>
                                Bound SHA-256: <code>{output.baseSourceSha256.slice(0, 12)}…</code> ·{" "}
                              </>
                            ) : null}
                            <span className="text-rose-300">-{diffStats.removedCount}</span> /{" "}
                            <span className="text-emerald-300">+{diffStats.addedCount}</span>
                          </span>
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setDiffModeByKey((p) => ({ ...p, [partKey]: "unified" }))}
                              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${
                                diffMode === "unified"
                                  ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
                                  : "text-slate-400 hover:text-slate-200"
                              }`}
                            >
                              <ListTree className="h-3 w-3" />
                              Hunks
                            </button>
                            <button
                              type="button"
                              onClick={() => setDiffModeByKey((p) => ({ ...p, [partKey]: "split" }))}
                              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${
                                diffMode === "split"
                                  ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
                                  : "text-slate-400 hover:text-slate-200"
                              }`}
                            >
                              <Columns2 className="h-3 w-3" />
                              Side-by-Side
                            </button>
                            {onToggleDiffLens && (
                              <button
                                type="button"
                                onClick={onToggleDiffLens}
                                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:text-cyan-200"
                              >
                                <ArrowLeftRight className="h-3 w-3" />
                                3-Way Lens
                              </button>
                            )}
                          </div>
                        </div>
                        {baseMismatch && (
                          <div
                            role="alert"
                            data-testid="copilot-patch-stale-warning"
                            className="rounded border border-amber-500/50 bg-amber-950/40 p-2 text-[11px] text-amber-200"
                          >
                            <strong>STALE PATCH BLOCKED:</strong> Editor buffer changed since this patch was proposed (
                            <code>{output.baseSourceSha256?.slice(0, 12)}…</code> ≠{" "}
                            <code>{currentBufferSha.slice(0, 12)}…</code>).
                          </div>
                        )}
                        {compileFailed && compileInfo?.stderr && (
                          <div className="rounded border border-red-800/50 bg-red-950/30 p-1.5 font-mono text-[10px] text-red-300">
                            {compileInfo.stderr.trim()}
                          </div>
                        )}
                        {diffMode === "split" ? (
                          <div className="max-h-44 overflow-auto rounded border border-[#1a2436] bg-[#070a10] font-mono text-[10px]">
                            {splitRows.slice(0, 32).map((row, ri) => (
                              <div key={ri} className="grid grid-cols-2 divide-x divide-[#182234]">
                                <div
                                  className={`truncate px-1.5 py-0.5 ${
                                    row.left?.kind === "remove" ? "bg-red-950/55 text-red-300" : "text-slate-500"
                                  }`}
                                >
                                  {row.left
                                    ? `${String(row.left.lineNo).padStart(2, " ")} ${row.left.kind === "remove" ? "-" : " "} ${row.left.text}`
                                    : ""}
                                </div>
                                <div
                                  className={`truncate px-1.5 py-0.5 ${
                                    row.right?.kind === "add" ? "bg-emerald-950/55 text-emerald-300" : "text-slate-400"
                                  }`}
                                >
                                  {row.right
                                    ? `${String(row.right.lineNo).padStart(2, " ")} ${row.right.kind === "add" ? "+" : " "} ${row.right.text}`
                                    : ""}
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <pre className="max-h-44 overflow-auto rounded bg-background/80 p-1.5 font-mono text-[11px]">
                            {diff.map((line, li) => (
                              <div
                                key={li}
                                className={
                                  line.kind === "add"
                                    ? "bg-emerald-950/60 text-emerald-300"
                                    : line.kind === "remove"
                                      ? "bg-red-950/60 text-red-300"
                                      : "text-muted-foreground"
                                }
                              >
                                {line.kind === "add" ? "+ " : line.kind === "remove" ? "- " : "  "}
                                {line.text}
                              </div>
                            ))}
                          </pre>
                        )}
                        <div className="flex flex-wrap items-center gap-2">
                          {decision !== "applied" ? (
                            <>
                              <button
                                type="button"
                                disabled={compileFailed || baseMismatch}
                                onClick={() => {
                                  if (compileFailed) return
                                  if (output.baseSourceSha256 && output.baseSourceSha256 !== sha256Hex(activeSource)) {
                                    return
                                  }
                                  setUndoSnapshots((prev) => ({ ...prev, [partKey]: activeSource }))
                                  onApplyPatch?.(output.updatedContent, output.summary)
                                  setAppliedKeys((p) => ({ ...p, [partKey]: "applied" }))
                                }}
                                className="inline-flex items-center gap-1 rounded bg-emerald-700 px-2 py-1 text-[11px] font-medium text-white hover:bg-emerald-600 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                <Check className="h-3 w-3" />
                                Apply Patch &amp; Simulate
                              </button>
                              <button
                                type="button"
                                onClick={() => setAppliedKeys((p) => ({ ...p, [partKey]: "rejected" }))}
                                className="rounded border border-border px-2 py-1 text-[11px] hover:bg-muted"
                              >
                                Reject
                              </button>
                            </>
                          ) : (
                            <>
                              <span className="rounded bg-emerald-950/60 px-2 py-1 font-mono text-[10px] text-emerald-300">
                                APPLIED TO EDITOR
                              </span>
                              {undoSource !== undefined && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onApplyPatch?.(undoSource, "Reverted Copilot patch")
                                    setAppliedKeys((prev) => {
                                      const next = { ...prev }
                                      delete next[partKey]
                                      return next
                                    })
                                  }}
                                  className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200 hover:bg-amber-500/20"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  Undo Patch
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    )
                  }

                  if (isQpuGateOutput(output)) {
                    return (
                      <div key={idx} className="space-y-2 rounded border border-amber-700/60 bg-amber-950/20 p-2">
                        <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold text-amber-300">
                          <ShieldAlert className="h-3.5 w-3.5" />
                          <span>Tier 3 QPU Submission Requires Signed Approval</span>
                        </div>
                        <p className="font-mono text-[11px] text-amber-200/90">
                          {output.file} → {output.backend} ({output.shots.toLocaleString()} shots)
                        </p>
                        <button
                          type="button"
                          onClick={() =>
                            setApprovalModal({
                              gate: output,
                              loading: false,
                              error: null,
                              result: null,
                              estimateUsd: Number(((output.shots / 1000) * 0.35).toFixed(2)),
                            })
                          }
                          className="inline-flex items-center gap-1 rounded bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-amber-500"
                        >
                          <Cpu className="h-3 w-3" />
                          Review &amp; Sign Approval Token
                        </button>
                      </div>
                    )
                  }

                  return (
                    <div
                      key={idx}
                      className={`rounded border px-2 py-1 font-mono text-[11px] ${
                        isToolError
                          ? "border-red-900/60 bg-red-950/25 text-red-300"
                          : "border-border bg-muted/30 text-muted-foreground"
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <Wrench className="h-3 w-3" />
                        <span>{toolName}</span>
                        <span className="ml-auto text-[10px] uppercase">{state}</span>
                      </div>
                    </div>
                  )
                }

                return null
              })}
            </div>
          </div>
        ))}
      </div>

      {/* Tier 3 Confirmation Modal */}
      {approvalModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="space-y-2 rounded-md border border-amber-600/70 bg-zinc-950 p-3 font-mono text-xs"
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-amber-300">Confirm Tier 3 QPU Execution</span>
            <button
              type="button"
              onClick={() => setApprovalModal(null)}
              aria-label="Close approval modal"
              className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="space-y-1 text-[11px] text-zinc-300">
            <div>File: {approvalModal.gate.file}</div>
            <div>Backend: {approvalModal.gate.backend}</div>
            <div>Shots: {approvalModal.gate.shots.toLocaleString()}</div>
            <div>Estimated Cost: ${approvalModal.estimateUsd.toFixed(2)} USD</div>
          </div>
          {approvalModal.error && <p className="text-red-400">{approvalModal.error}</p>}
          {approvalModal.result && <p className="text-emerald-400">{approvalModal.result}</p>}
          <div className="flex gap-2">
            <button
              type="button"
              disabled={approvalModal.loading || !orgId.trim() || !workspaceId.trim()}
              onClick={() => {
                void handleApproveQpu()
              }}
              className="rounded bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-amber-500 disabled:opacity-40"
            >
              {approvalModal.loading ? "Signing & Dispatching..." : "Sign Token & Submit"}
            </button>
            <button
              type="button"
              onClick={() => setApprovalModal(null)}
              className="rounded border border-zinc-700 px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Prompt composer */}
      <form onSubmit={handleSubmit} className="flex gap-1.5 border-t border-border pt-2">
        <input
          type="text"
          value={effectiveInput}
          onChange={(e) => {
            onClearExternalPrompt?.()
            setInput(e.target.value)
          }}
          placeholder={
            isAuthenticated
              ? "Ask OSIRIS Copilot to compile, simulate, or patch..."
              : "Ask OSIRIS Local Engine to optimize, synthesize QEC, or repair AST..."
          }
          aria-label="OSIRIS Copilot prompt"
          className="flex-1 rounded border border-border bg-background px-2.5 py-1.5 text-xs focus:outline-none disabled:opacity-50"
        />
        {isStreaming ? (
          <button
            type="button"
            onClick={() => {
              void copilot.stop()
            }}
            aria-label="Stop generation"
            className="rounded border border-border bg-muted px-2.5 py-1.5 text-xs hover:bg-muted/80"
          >
            <Square className="h-3.5 w-3.5" />
          </button>
        ) : (
          <button
            type="submit"
            disabled={!effectiveInput.trim()}
            aria-label="Send message"
            className="rounded bg-primary px-2.5 py-1.5 text-xs text-primary-foreground disabled:opacity-40"
          >
            <Send className="h-3.5 w-3.5" />
          </button>
        )}
      </form>
    </div>
  )
}
