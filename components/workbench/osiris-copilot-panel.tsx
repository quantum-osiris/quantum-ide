"use client"

import { nativeIntent } from "@/lib/horus/native-client"
import { nativeCommand, useNativeCompiler, type NativeMode, type NativeTurn } from "./native-compiler"
import { describeDocument, evidenceForTurn } from "@/lib/horus/analysis"
import { useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Cpu,
  Database,
  ExternalLink,
  GitBranch,
  Hash,
  ListTree,
  Lock,
  LogIn,
  Play,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Square,
  Terminal,
  Plus,
  SquareSlash,
  Wrench,
  X,
} from "lucide-react"
import { useEscapeKey } from "@/hooks/use-escape-key"
import { useOsirisCopilot } from "@/hooks/use-osiris-copilot"
import { verifiedNeonScope } from "./verified-neon-scope"
import { useNativeNeon } from "@/components/neon-mode"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"
import {
  buildBalancedUnifiedPreview,
  buildSideBySideRows,
  numberDiffLines,
  summarizeDiffStats,
} from "@/lib/osiris/diff-hunks"
import { lineDiff } from "@/lib/osiris/editor-model"
import {
  buildVerifiedCitationContext,
  filterExcludedResearchItems,
  provenanceBadgeLabel,
  resolveResearchItemProvenance,
  type ResearchItem,
} from "@/lib/osiris/research-radar"
import { previewAutoRouterTarget, type RoutableProvider } from "@/lib/osiris/router-preview"
import {
  buildWorkbenchContextSnapshot,
  formatWorkbenchSnapshotForPrompt,
  generateDynamicPrompts,
  type WorkbenchContextSnapshot,
} from "@/lib/osiris/workbench-context"
import { sha256Hex } from "@/lib/quantum/engine"
import { CopilotActions } from "./copilot-actions"
import { CopilotResearch } from "./copilot-research"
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

const CUSTOM_MODEL_OPTION_ID = "custom:slug"

// The capability API may still supply the legacy label. Its model IDs stay unchanged.
function modelLabel(model: DiscoveredCopilotModel) {
  return model.id === "auto:router" ? "HORUS Auto-Router" : model.label
}

const DEFAULT_MODEL_CATALOG: DiscoveredCopilotModel[] = [
  {
    id: "auto:router",
    provider: "auto",
    modelId: "auto",
    label: "HORUS Auto-Router",
    family: "auto",
    supportsTools: true,
    source: "platform_env",
    verified: true,
  },
  {
    id: "google:gemini-2.5-pro",
    provider: "google",
    modelId: "gemini-2.5-pro",
    label: "Google Gemini (gemini-2.5-pro · Reasoning)",
    family: "gemini",
    supportsTools: true,
    source: "platform_env",
    verified: true,
  },
  {
    id: "google:gemini-2.5-flash",
    provider: "google",
    modelId: "gemini-2.5-flash",
    label: "Google Gemini (gemini-2.5-flash · Fast Synthesis)",
    family: "gemini",
    supportsTools: true,
    source: "platform_env",
    verified: true,
  },
  {
    id: "mistral:codestral-latest",
    provider: "mistral",
    modelId: "codestral-latest",
    label: "Mistral (codestral-latest · QASM/DNA Codegen)",
    family: "mistral",
    supportsTools: true,
    source: "platform_env",
    verified: true,
  },
  {
    id: "mistral:mistral-large-latest",
    provider: "mistral",
    modelId: "mistral-large-latest",
    label: "Mistral (mistral-large-latest · Reasoning)",
    family: "mistral",
    supportsTools: true,
    source: "platform_env",
    verified: true,
  },
  {
    id: "anthropic:claude-sonnet-4-5",
    provider: "anthropic",
    modelId: "claude-sonnet-4-5",
    label: "Anthropic (claude-sonnet-4-5 · Coding & Reasoning)",
    family: "claude",
    supportsTools: true,
    source: "platform_env",
    verified: true,
  },
  {
    id: "anthropic:claude-opus-4-5",
    provider: "anthropic",
    modelId: "claude-opus-4-5",
    label: "Anthropic (claude-opus-4-5 · Deep Reasoning)",
    family: "claude",
    supportsTools: true,
    source: "platform_env",
    verified: true,
  },
  {
    id: "openai:gpt-4.1",
    provider: "openai",
    modelId: "gpt-4.1",
    label: "OpenAI (gpt-4.1 · Coding & Tools)",
    family: "openai",
    supportsTools: true,
    source: "platform_env",
    verified: true,
  },
  {
    id: "openai:o4-mini",
    provider: "openai",
    modelId: "o4-mini",
    label: "OpenAI (o4-mini · Fast Reasoning)",
    family: "openai",
    supportsTools: true,
    source: "platform_env",
    verified: true,
  },
  {
    id: "openai:o3-mini",
    provider: "openai",
    modelId: "o3-mini",
    label: "OpenAI (o3-mini · Reasoning)",
    family: "openai",
    supportsTools: true,
    source: "platform_env",
    verified: true,
  },
  {
    id: "openai:gpt-4o",
    provider: "openai",
    modelId: "gpt-4o",
    label: "OpenAI (gpt-4o)",
    family: "openai",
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

function describeKeyStoragePosture(source: string, provider: string | null): {
  label: string
  tooltip: string
} {
  if (source === "tenant_byok") {
    return {
      label: "AES-256-GCM vaulted BYOK",
      tooltip:
        "BYOK keys are encrypted with AES-256-GCM in tenant_provider_secrets. Only the server decrypts credentials for the active organization.",
    }
  }
  if (source === "local_ollama") {
    return {
      label: "local Ollama · loopback",
      tooltip:
        "Local loopback Ollama inference (127.0.0.1:11434) — zero external cloud API key transmission.",
    }
  }
  return {
    label: `${provider ?? "server key"} · server env`,
    tooltip:
      "Server-managed platform credential in isolated runtime environment — never stored in browser storage; masked SHA-256 fingerprint logged only.",
  }
}

interface ResearchToolOutput {
  source: "zenodo" | "github"
  items: ResearchItem[]
}

function isResearchToolOutput(toolName: string, val: unknown): val is ResearchToolOutput {
  if (toolName !== "search_zenodo_research" && toolName !== "search_github_context") return false
  const v = val as Record<string, unknown> | null
  return Boolean(v && Array.isArray(v.items))
}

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
  onApplyPatch: applyCircuitPatch,
  workbenchContext,
  onRefreshSimulation,
  commands = [],
  bufferId,
  documentMode = false,
  onOpenCliModal: openCli,
  onToggleDiffLens: toggleLens,
  expectedOwner,
  onOpenAccount,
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
  bufferId: string
  commands?: import("@/lib/horus/tools").HorusCommand[]
  documentMode?: boolean
  onOpenCliModal?: () => void
  onToggleDiffLens?: () => void
  expectedOwner?: string | null
  onOpenAccount?: () => void
  initialOrgId?: string
  initialWorkspaceId?: string
}) {
  const onApplyPatch = documentMode ? undefined : applyCircuitPatch
  const onOpenCliModal = documentMode ? undefined : openCli
  const onToggleDiffLens = documentMode ? undefined : toggleLens
  const native = useNativeNeon()
  const [nativeOwner, setNativeOwner] = useState("")
  const [authStatus, setAuthStatus] = useState<"checking" | "guest" | "authenticated">("checking")
  const turnSeqRef = useRef(0)
  const [orgId, setOrgId] = useState(initialOrgId)
  const [workspaceId, setWorkspaceId] = useState(initialWorkspaceId)
  const [input, setInput] = useState("")
  const [availableModels, setAvailableModels] = useState<DiscoveredCopilotModel[]>(native ? [] : DEFAULT_MODEL_CATALOG)
  const [selectedModelId, setSelectedModelId] = useState<string>("auto:router")
  const [customProvider, setCustomProvider] = useState<RoutableProvider>("openai")
  const [customModelSlug, setCustomModelSlug] = useState<string>("o3-mini")
  const [routeTrace, setRouteTrace] = useState<CopilotRouteTraceView | null>(null)
  const [routeTraceByMsgId, setRouteTraceByMsgId] = useState<Record<string, CopilotRouteTraceView>>({})
  const pendingTraceRef = useRef<CopilotRouteTraceView | null>(null)
  const [toolsOpen, setToolsOpen] = useState(false)
  const conversationRef = useRef<HTMLDivElement>(null)
  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const [chatHashCopied, setChatHashCopied] = useState<string | null>(null)
  const [osirisCliStatus, setOsirisCliStatus] = useState<OsirisCliStatus | null>(null)
  // What the server reports it would use for a reply; "configured" is not "verified" (a provider can still refuse).
  const [modelStatus, setModelStatus] = useState<{
    source: string
    provider: string | null
    modelId?: string | null
    verified?: boolean
  } | null>(null)
  const [appliedKeys, setAppliedKeys] = useState<Record<string, "applied" | "rejected">>({})
  const reviewCompiler = useNativeCompiler()
  const [localTurns, setLocalTurns] = useState<Array<{ id: string; file: string; turn: LocalCopilotTurnResult; compilerTier?: NativeTurn["tier"] }>>([])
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

  const scopeMatches = !native || (Boolean(nativeOwner) &&
    (expectedOwner === undefined || nativeOwner === expectedOwner) &&
    (!initialOrgId || orgId === initialOrgId) && (!initialWorkspaceId || workspaceId === initialWorkspaceId))
  const isAuthenticated = authStatus === "authenticated" && scopeMatches
  useEffect(() => {
    if (!isAuthenticated) return
    let cancelled = false
    const ctrl = new AbortController()
    const timer = window.setTimeout(() => ctrl.abort(), 4500)
    const query = native ? "?" + new URLSearchParams({ orgId, workspaceId }) : ""
    fetch("/api/osiris/capabilities" + query, { cache: "no-store", redirect: "error", signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          cap: {
            owner?: string
            orgId?: string
            workspaceId?: string
            canChat?: boolean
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
          if (!cap?.copilot || (native && (cap.owner !== nativeOwner || cap.orgId !== orgId ||
              cap.workspaceId !== workspaceId || cap.canChat !== true || !cap.copilot.availableModels?.length))) {
            if (native) setAvailableModels([])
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
            source: native && primary ? primary.source
              : cap.copilot.expectedSource ?? (primary ? "platform_env" : "deterministic_fallback"),
            provider: primary?.provider ?? cap.copilot.platformProvider ?? null,
            modelId: primary?.modelId ?? null,
            verified: Boolean(cap.copilot.verified),
          })
        },
      )
      .catch(() => {
        if (!cancelled) {
          if (native) setAvailableModels([])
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
  }, [isAuthenticated, native, nativeOwner, orgId, workspaceId])

  useEffect(() => {
    let active = true
    if (native) {
      const ctrl = new AbortController()
      void verifiedNeonScope(expectedOwner, initialOrgId, initialWorkspaceId, ctrl.signal).catch(() => null).then(data => {
        if (!active) return
        setNativeOwner(data?.owner ?? "")
        setOrgId(data?.orgId ?? "")
        setWorkspaceId(data?.workspaceId ?? "")
        setAuthStatus(data ? "authenticated" : "guest")
      })
      return () => { active = false; ctrl.abort() }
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
  }, [native, initialOrgId, initialWorkspaceId, expectedOwner])

  const effectiveOrgId = orgId.trim() || initialOrgId.trim()
  const effectiveWorkspaceId = workspaceId.trim() || initialWorkspaceId.trim()
  const isCustomSlugSelected = selectedModelId === CUSTOM_MODEL_OPTION_ID
  const activeModelOption = isCustomSlugSelected
    ? null
    : availableModels.find((m) => m.id === selectedModelId) ?? availableModels[0] ?? null
  const engineLabel = osirisCliStatus?.ideApiReachable && osirisCliStatus.ideApiAuthenticated
    ? (osirisCliStatus.ideApiVersion ? `HORUS CLI v${osirisCliStatus.ideApiVersion}` : "HORUS CLI")
    : osirisCliStatus?.workerReachable && osirisCliStatus.workerAuthValid
      ? "HORUS worker"
      : "HORUS Tier 1"
  const selectedModelLabel = isCustomSlugSelected
    ? "Custom model"
    : activeModelOption ? modelLabel(activeModelOption) : selectedModelId

  const handleModelChange = (newId: string) => {
    setSelectedModelId(newId)
    if (newId === CUSTOM_MODEL_OPTION_ID) {
      const matchingProvider = availableModels.find((m) => m.provider === customProvider)
      setModelStatus({
        source:
          customProvider === "ollama"
            ? "local_ollama"
            : matchingProvider?.source === "tenant_byok"
              ? "tenant_byok"
              : "platform_env",
        provider: customProvider,
        modelId: customModelSlug.trim() || "custom",
        verified: false,
      })
      return
    }
    const found = availableModels.find((m) => m.id === newId)
    if (found) {
      setModelStatus({
        source: found.source,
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
  const activeSourceSha256 = useMemo(() => sha256Hex(activeSource), [activeSource])
  const isAstStale =
    effectiveContext.simulation.isStale || effectiveContext.sourceSha256 !== activeSourceSha256
  const telemetrySummary = useMemo(
    () => formatWorkbenchSnapshotForPrompt(effectiveContext),
    [effectiveContext],
  )
  const dynamicChips = useMemo(
    () => generateDynamicPrompts(effectiveContext),
    [effectiveContext],
  )

  const selectedModelInput = useMemo(() => {
    if (isCustomSlugSelected) {
      return {
        provider: customProvider,
        modelId: customModelSlug.trim() || "gpt-4.1",
      }
    }
    if (activeModelOption) {
      return {
        provider: activeModelOption.provider,
        modelId: activeModelOption.modelId,
      }
    }
    return null
  }, [isCustomSlugSelected, customProvider, customModelSlug, activeModelOption])

  const copilot = useOsirisCopilot({
    expectedOwner: native ? nativeOwner : undefined,
    orgId: effectiveOrgId,
    workspaceId: effectiveWorkspaceId,
    activeFile,
    activeSource,
    workbenchTelemetrySummary: telemetrySummary,
    selectedModel: selectedModelInput,
    onSourceHeader: (header) => {
      if (!header) return
      if (header.startsWith("live;")) {
        const keyMatch = /\bkey=([a-z_]+)/.exec(header)
        setModelStatus((prev) =>
          prev
            ? {
                ...prev,
                source: keyMatch?.[1] ?? prev.source,
                verified: true,
              }
            : prev,
        )
      } else if (header.includes("reason=provider_error")) {
        setModelStatus((prev) => (prev ? { ...prev, verified: false } : prev))
      }
    },
    onRouteTraceHeader: (traceJson) => {
      if (!traceJson) return
      try {
        const parsed = JSON.parse(traceJson) as CopilotRouteTraceView
        if (parsed && typeof parsed === "object") {
          pendingTraceRef.current = parsed
          setRouteTrace(parsed)
        }
      } catch {
        /* ignore malformed trace header */
      }
    },
  })

  const effectiveInput = externalPrompt ? `${externalPrompt}\n${input}`.trim() : input
  const isStreaming = copilot.status === "submitted" || copilot.status === "streaming"

  const localOnly = documentMode || !isAuthenticated || modelStatus?.source === "deterministic_fallback" ||
    (native && (!modelStatus || availableModels.length === 0))
  const assist = /^\s*\/assist(?:\s|$)/i.test(input)
  const intent = assist ? nativeIntent(input.trim()) : null
  const slash = input.trim().startsWith("/") && commands.length > 0
  const compilerShortcuts = (["compile", "simulate", "verify", "noisy", "sweep", "distance", "refine", "adaptive"] as const).filter(action =>
    reviewCompiler && (!slash || intent === action || ("/assist " + nativeCommand(action)).startsWith(input.trim().toLowerCase())))
  function reviewAction(mode: NativeMode) {
    if (isStreaming || !reviewCompiler) return
    setToolsOpen(false)
    reviewCompiler(mode, ({ mode: selected, tier, text }) => {
      const id = "compiler-" + Date.now() + "-" + ++turnSeqRef.current
      const turn = { prompt: "/assist " + nativeCommand(selected), replyText: text, toolCalls: [], patch: null, equivalenceClassification: null }
      setLocalTurns(prev => [...prev, { id, file: bufferId, turn, compilerTier: tier }])
      if (slash) setInput("")
    })
  }
  const suggestions = slash ? commands.filter((c) => c.name.startsWith(input.trim().toLowerCase())) : commands
  const executeCommand = (command: (typeof commands)[number]) => {
    if (slash) setInput("")
    setToolsOpen(false)
    command.action()
  }

  const autoRouterPreview = useMemo(
    () =>
      previewAutoRouterTarget({
        prompt: effectiveInput,
        availableModels,
        activeFile,
        activeSource,
        hasSyntaxError: !effectiveContext.astSummary.parseSuccess,
      }),
    [effectiveInput, availableModels, activeFile, activeSource, effectiveContext.astSummary.parseSuccess],
  )

  // Bind the latest turn's server route trace onto its corresponding assistant message card
  useEffect(() => {
    const trace = pendingTraceRef.current
    if (!trace) return
    const lastAssistant = [...copilot.messages].reverse().find((m) => m.role === "assistant")
    if (!lastAssistant) return
    setRouteTraceByMsgId((prev) => {
      if (prev[lastAssistant.id]) return prev
      return { ...prev, [lastAssistant.id]: trace }
    })
  }, [copilot.messages, routeTrace])

  // Auto-grow prompt composer textarea without clipping
  useEffect(() => {
    const el = promptTextareaRef.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 24), 112)}px`
  }, [input, externalPrompt])

  useEffect(() => {
    if (externalPrompt) promptTextareaRef.current?.focus()
  }, [externalPrompt])

  // Keep the start of the new turn visible, including long verification reports.
  useEffect(() => {
    const stream = conversationRef.current
    const turn = stream?.querySelectorAll<HTMLElement>('[data-testid="copilot-local-turn"]')[localTurns.length - 1]
    if (stream && turn) stream.scrollTop += turn.getBoundingClientRect().top - stream.getBoundingClientRect().top
  }, [localTurns.length])

  useEffect(() => {
    const stream = conversationRef.current
    if (stream && copilot.messages.length) stream.scrollTop = stream.scrollHeight
  }, [copilot.messages.length])

  const hasThreadHistory = copilot.messages.length > 0 || localTurns.length > 0

  const handleClearThread = () => {
    if (isStreaming) {
      void copilot.stop()
    }
    setToolsOpen(false)
    setInput("")
    onClearExternalPrompt?.()
    copilot.setMessages([])
    copilot.dismissError()
    setLocalTurns([])
    setRouteTrace(null)
    setRouteTraceByMsgId({})
    pendingTraceRef.current = null
    setAppliedKeys({})
    setUndoSnapshots({})
    setPatchErrorByKey({})
    setNonUnitaryConfirmed({})
    setPromptsForcedOpen(false)
    setChatHashCopied(null)
  }

  const handleCopyTranscriptSha256 = async () => {
    const canonicalTranscript = JSON.stringify({
      activeFile,
      activeSourceSha256,
      localTurns: localTurns.map(({ id, file, turn, compilerTier }) => ({
        id, file,
        prompt: turn.prompt,
        evidence: compilerTier ?? evidenceForTurn(turn.toolCalls),
        replyText: turn.replyText,
        patchSha256: turn.patch?.updatedSourceSha256 ?? null,
      })),
      cloudMessages: copilot.messages.map((m) => ({
        evidence: m.role === "assistant" ? "[ASSERTED]" : null,
        id: m.id,
        role: m.role,
        text: m.parts
          .map((p) => (p.type === "text" ? p.text : `[${p.type}]`))
          .join("\n"),
        route: routeTraceByMsgId[m.id] ?? null,
      })),
    })
    const digest = sha256Hex(canonicalTranscript)
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(`osiris-copilot-sha256:${digest}`)
      } catch {
        /* ignore clipboard rejection */
      }
    }
    setChatHashCopied(digest.slice(0, 8))
    window.setTimeout(() => setChatHashCopied(null), 1800)
  }

  const runLocalDeterministicTurn = (promptText: string) => {
    const turn: LocalCopilotTurnResult = documentMode ? {
      prompt: promptText,
      replyText: describeDocument(activeFile, activeSource, promptText),
      toolCalls: [], patch: null, equivalenceClassification: null,
    } : runDeterministicCopilotTurn({
      prompt: promptText,
      activeFile,
      activeSource,
    })
    const turnId = `local-${Date.now()}-${++turnSeqRef.current}`
    setLocalTurns((prev) => [...prev, { id: turnId, file: bufferId, turn }])
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("osiris:onboarding-step", { detail: { step: "usedCopilot" } }))
    }
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const text = effectiveInput.trim()
    if (!text || isStreaming) return
    // Reserve /assist independently of attached context and the model picker.
    // Even an unrecognized task must not fall through to hosted chat.
    if (assist) {
      if (intent && reviewCompiler) reviewAction(intent)
      else setToolsOpen(true)
      return
    }
    if (slash) {
      const match = commands.find((item) => item.name === input.trim().toLowerCase())
      if (match) executeCommand(match)
      else setToolsOpen(true)
      return
    }
    setToolsOpen(false)
    if (localOnly) {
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

  const keyPosture = describeKeyStoragePosture(
    modelStatus?.source ?? "platform_env",
    modelStatus?.provider ?? null,
  )

  return (
    <div className="horus-copilot flex h-full min-w-0 flex-col gap-3 overflow-hidden text-xs">
      <div className="horus-thread flex min-w-0 flex-wrap items-center justify-between gap-1 font-medium">
        <span
          data-testid="osiris-cli-connection-badge"
          className="inline-flex min-w-0 items-center gap-1.5 font-semibold text-secondary"
          title={engineLabel === "HORUS Tier 1" ? "Local compiler and browser simulator" : "Connected command-line service"}
        >
          <Terminal className="size-4 shrink-0" aria-hidden />
          {engineLabel}
        </span>
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {hasThreadHistory && (
            <button
              type="button"
              data-testid="copilot-copy-chat-hash-btn"
              onClick={() => {
                void handleCopyTranscriptSha256()
              }}
              aria-label={chatHashCopied ? "Copied chat digest" : "Copy SHA-256 digest of Copilot transcript"}
              title="Copy canonical SHA-256 transcript digest for Evidence Receipt auditing"
              className="horus-copy inline-flex min-h-8 min-w-7 items-center justify-center gap-1 rounded px-1.5 text-primary hover:bg-muted"
            >
              {chatHashCopied ? <Check className="size-3.5" aria-hidden /> : <Hash className="size-3.5" aria-hidden />}
              <span>{chatHashCopied ? `${chatHashCopied}…` : "Chat SHA-256"}</span>
            </button>
          )}
          <button
            type="button"
            data-testid="copilot-new-thread-btn"
            disabled={!hasThreadHistory && !isStreaming && !effectiveInput}
            onClick={handleClearThread}
            aria-label="New thread and clear Copilot chat"
            title="Clear current thread and start a fresh Copilot session"
            className="horus-new inline-flex min-h-8 items-center gap-1 rounded-md border border-input bg-card px-1.5 text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:border-border disabled:text-muted-foreground"
          >
            <Plus className="size-3.5" />
            <span>New thread</span>
          </button>
          {!isAuthenticated && authStatus !== "checking" && (
            native && onOpenAccount ? <button type="button" onClick={onOpenAccount}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-md px-1 text-xs font-medium text-primary hover:bg-muted">
              <LogIn className="h-3 w-3" />Sign in
            </button> : <Link
              href={native ? "/?account=neon" : "/auth"}
              title="Sign in to use Quantum Agent Lab Copilot with cloud models"
              className="inline-flex min-h-8 items-center gap-1 rounded-md px-1 text-xs font-medium text-primary hover:bg-muted"
            >
              <LogIn className="h-3 w-3" />
              Sign in
            </Link>
          )}
        </div>
      </div>

      {/* Keep the native model picker accessible when a long thread scrolls to its latest message. */}
      {isAuthenticated && (!native || availableModels.length > 0) && (
        <div data-testid="copilot-model-row" className="relative flex shrink-0 min-w-0 items-center gap-2 rounded-md border border-input bg-muted px-2.5 py-2 focus-within:outline-2 focus-within:outline-primary">
          <Cpu className="size-4 shrink-0 text-primary" aria-hidden />
          <span data-testid="copilot-model-label" aria-hidden className="min-w-0 flex-1 text-[13px] font-semibold">
            {selectedModelLabel}
          </span>
          <ChevronDown className="size-4 shrink-0" aria-hidden />
          <select
            id="copilot-model-select"
            aria-label="Select Copilot AI Model"
            data-testid="copilot-model-selector"
            title={selectedModelLabel}
            value={selectedModelId}
            onChange={(event) => handleModelChange(event.target.value)}
            className="absolute inset-0 size-full min-w-0 cursor-pointer opacity-0"
          >
            {availableModels.map((model) => (
              <option key={model.id} value={model.id}>{modelLabel(model)}</option>
            ))}
            <option value={CUSTOM_MODEL_OPTION_ID}>Custom model (BYOK / Ollama / Gateway)</option>
          </select>
        </div>
      )}

      <div ref={conversationRef} className="horus-stream min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-0.5 pb-1">
        {isAuthenticated ? (
          <div className="min-w-0 space-y-2">
            {isCustomSlugSelected && (
              <div
                data-testid="copilot-custom-model-controls"
                className="flex min-w-0 flex-wrap items-center gap-2"
              >
                <label htmlFor="copilot-custom-provider" className="sr-only">
                  Custom Model Provider
                </label>
                <select
                  id="copilot-custom-provider"
                  aria-label="Custom Model Provider"
                  value={customProvider}
                  onChange={(e) => {
                    const nextProv = e.target.value as RoutableProvider
                    setCustomProvider(nextProv)
                    const matching = availableModels.find((m) => m.provider === nextProv)
                    setModelStatus({
                      source:
                        nextProv === "ollama"
                          ? "local_ollama"
                          : matching?.source === "tenant_byok"
                            ? "tenant_byok"
                            : "platform_env",
                      provider: nextProv,
                      modelId: customModelSlug.trim() || "custom",
                      verified: false,
                    })
                  }}
                  className="min-w-0 flex-[1_1_7rem] rounded border border-input bg-muted p-1.5 text-foreground"
                >
                  <option value="openai">openai</option>
                  <option value="anthropic">anthropic</option>
                  <option value="google">google</option>
                  <option value="mistral">mistral</option>
                  <option value="ollama">ollama</option>
                  <option value="gateway">gateway</option>
                </select>
                <label htmlFor="copilot-custom-slug" className="sr-only">
                  Custom Model Slug
                </label>
                <input
                  id="copilot-custom-slug"
                  type="text"
                  value={customModelSlug}
                  onChange={(e) => setCustomModelSlug(e.target.value)}
                  placeholder="Model slug"
                  aria-label="Custom Model Slug"
                  className="min-w-0 flex-[2_1_8rem] rounded border border-input bg-muted p-1.5 text-foreground"
                />
              </div>
            )}

            {/* Row 2: Transparent Key-Storage Padlock Posture + Auto-Router Target Disclosure */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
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
                <span
                  className="inline-flex min-w-0 flex-[1_1_12rem] items-center gap-1.5 text-secondary"
                  data-copilot-model="configured"
                  data-testid="copilot-key-storage-posture"
                  title={keyPosture.tooltip}
                >
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" aria-hidden="true" />
                  <Lock className="h-3 w-3 shrink-0 text-emerald-400" aria-hidden="true" />
                  <span className="min-w-0">
                    {modelStatus.verified && !copilot.error ? (
                      <>Model active · {keyPosture.label}</>
                    ) : (
                      <>{keyPosture.label} · not yet verified</>
                    )}
                  </span>
                </span>
              )}
              <Link
                href="/ide-platform/integrations"
                className="shrink-0 font-medium text-primary hover:underline"
              >
                BYOK Models
              </Link>
            </div>

            {!assist && !localOnly && selectedModelId === "auto:router" && autoRouterPreview.target && (
              <div
                data-testid="copilot-auto-router-preview"
                className="flex flex-wrap items-center justify-between gap-x-2 rounded-md bg-primary/5 px-2 py-1.5 text-primary"
              >
                <span>
                  Routing → {autoRouterPreview.target.provider}/{autoRouterPreview.target.modelId}
                </span>
                <span className="text-slate-400">intent: {autoRouterPreview.intent}</span>
              </div>
            )}

            {routeTrace?.selectedProvider && (
              <div
                data-testid="copilot-route-trace-badge"
                className="flex flex-wrap items-center gap-1.5 rounded-md bg-primary/5 px-2 py-1.5 text-primary"
              >
                <span>
                  {routeTrace.mode === "auto" ? "Dispatched (Auto)" : "Dispatched (Pinned)"} ·{" "}
                  {routeTrace.intent ?? "general"} → {routeTrace.selectedProvider}/{routeTrace.selectedModel}
                </span>
                {typeof routeTrace.fallbackCount === "number" && routeTrace.fallbackCount > 0 ? (
                  <span className="rounded bg-amber-500/20 px-1 text-amber-300">
                    failover ×{routeTrace.fallbackCount}
                  </span>
                ) : null}
              </div>
            )}
          </div>
        ) : null}

        {documentMode ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/50 p-2 text-xs">
            <strong className="font-mono">{activeFile}</strong>
            <span className="text-muted-foreground">Local document · {activeSource.split("\n").length} lines</span>
          </div>
        ) : (
          <div data-testid="copilot-workbench-context-bar" className="grid gap-1.5 rounded-lg border border-border bg-muted/60 p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="font-mono text-[13px] font-semibold text-foreground">{effectiveContext.fileName}</span>
              <span className={`inline-flex items-center gap-1 font-semibold ${
                effectiveContext.astSummary.parseSuccess ? "text-secondary" : "text-destructive"
              }`}>
                {effectiveContext.astSummary.parseSuccess
                  ? <><Check className="size-3.5" aria-hidden />PARSE OK</>
                  : `AST ERR (${effectiveContext.diagnostics.length})`}
              </span>
            </div>
            {effectiveContext.astSummary.parseSuccess && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono font-medium text-code-ink">
                <span>{effectiveContext.astSummary.qubitCount}Q</span>
                <span>Depth {effectiveContext.astSummary.gateCounts.depth}</span>
                <span>2Q={effectiveContext.astSummary.gateCounts.n2q}</span>
                {effectiveContext.astSummary.gateCounts.n3q > 0 && <span>3Q={effectiveContext.astSummary.gateCounts.n3q}</span>}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-muted-foreground">
              <span>{effectiveContext.simulation.shots} shots · seed {effectiveContext.simulation.seed}</span>
              <span className="font-medium text-primary">
                {effectiveContext.tierRouting.plane === "tier2_osiris_cli"
                  ? "Tier 2 CLI"
                  : effectiveContext.tierRouting.plane === "tier1_browser_dynamic_cptp"
                    ? "Dynamic CPTP"
                    : "Tier 1 unitary"}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1 empty:hidden">
              {effectiveContext.simulation.isStale && onRefreshSimulation && hasThreadHistory && !promptsForcedOpen && (
                <button
                  type="button"
                  data-testid="copilot-refresh-stale-run-btn"
                  onClick={onRefreshSimulation}
                  className="inline-flex min-h-8 items-center gap-1 rounded border border-accent bg-card px-2 text-xs font-medium text-accent hover:bg-muted"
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
                    className="inline-flex min-h-8 items-center gap-1 rounded border border-primary bg-card px-2 text-xs font-medium text-primary hover:bg-muted"
                    title={effectiveContext.tierRouting.suggestedCliCommand}
                  >
                    <Terminal className="h-2.5 w-2.5" />
                    HORUS CLI
                  </button>
                )}
            </div>
          </div>
        )}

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
                className="rounded p-0.5 text-destructive hover:bg-muted"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <p className="text-destructive">{copilot.errorInfo.detail}</p>

            <div className="flex flex-wrap items-center gap-2">
              {copilot.errorInfo.retryable && (
                <button
                  type="button"
                  onClick={copilot.retryLastTurn}
                  className="inline-flex items-center gap-1 rounded bg-destructive px-2.5 py-1 text-xs font-medium text-destructive-foreground hover:brightness-110"
                >
                  <RotateCcw className="h-3 w-3" />
                  Retry turn
                </button>
              )}
              {copilot.errorInfo.code === "AUTH" && (
                native && onOpenAccount ? <button type="button" onClick={onOpenAccount}
                  className="rounded bg-muted px-2.5 py-1 text-xs font-medium text-foreground">Sign in</button> : <Link
                  href={native ? "/?account=neon" : "/auth"}
                  className="rounded bg-zinc-800 px-2.5 py-1 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
                >
                  Sign in
                </Link>
              )}
              {copilot.errorInfo.code === "QUOTA" && (
                <Link
                  href="/ide-platform/settings"
                  className="rounded bg-zinc-800 px-2.5 py-1 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
                >
                  View quotas
                </Link>
              )}
              {copilot.errorInfo.code === "UNCONFIGURED" && (
                <>
                  <Link
                    href="/ide-platform/integrations"
                    className="rounded bg-zinc-800 px-2.5 py-1 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
                  >
                    Manage BYOK keys
                  </Link>
                  <button
                    type="button"
                    onClick={() => {
                      copilot.dismissError()
                      runLocalDeterministicTurn("Explain this circuit and optimize its gate depth")
                    }}
                    className="rounded bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground hover:brightness-110"
                  >
                    Run with Local Engine
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {/* Message stream */}
        {hasThreadHistory && (
          <button
            type="button"
            onClick={() => setPromptsForcedOpen((prev) => !prev)}
            aria-expanded={promptsForcedOpen}
            className="inline-flex min-h-8 items-center gap-1 rounded-md border border-border px-2 font-medium text-primary hover:bg-muted"
          >
            {promptsForcedOpen ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
            Suggested actions
          </button>
        )}
        {(!hasThreadHistory || promptsForcedOpen) && documentMode && (
          <div className="space-y-2">
            <h2 className="text-sm font-semibold">Work with this file</h2>
            <p className="leading-relaxed text-muted-foreground">Find passages locally or select text in the editor to prepare a new draft. The original stays intact.</p>
            {["Explain this file", "Suggest a control"].map(label => <button
              key={label} type="button" className="mr-1 min-h-10 rounded-lg border px-3 hover:bg-muted"
              onClick={() => runLocalDeterministicTurn(label)}>{label}</button>)}
            {commands.filter(c => ["/convert", "/notes", "/drive"].includes(c.name)).map(c =>
              <button key={c.name} type="button" className="flex min-h-10 w-full items-center justify-between rounded-lg border px-3 hover:bg-muted"
                onClick={c.action}>{c.label}<code className="text-primary">{c.name}</code></button>)}
          </div>
        )}
        {(!hasThreadHistory || promptsForcedOpen) && !documentMode && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <h2 className="text-sm font-semibold">Suggested for this circuit</h2>
              {isAstStale && onRefreshSimulation && !dynamicChips.some(chip => chip.id === "refresh-stale-simulation") && (
                <button
                  type="button"
                  data-testid="copilot-ast-stale-recompile-btn"
                  onClick={onRefreshSimulation}
                  className="rounded-md bg-amber-500/10 px-2 py-1 text-xs font-medium text-amber-200 hover:bg-amber-500/20"
                  title="AST STALE · Re-compile with the active editor settings"
                >
                  Run out of date
                </button>
              )}
            </div>
            <CopilotActions
              chips={dynamicChips}
              localOnly={localOnly}
              disabled={isStreaming}
              onRefresh={onRefreshSimulation}
              onLocal={(prompt) => {
                setPromptsForcedOpen(false)
                runLocalDeterministicTurn(prompt)
              }}
              onDraft={(prompt) => {
                setInput((draft) => draft ? `${draft}\n${prompt}` : prompt)
                promptTextareaRef.current?.focus()
              }}
            />
            {localOnly && (
              <p className="text-xs leading-relaxed text-muted-foreground">
                Review local changes before applying them.
              </p>
            )}
            <CopilotResearch
              context={effectiveContext}
              disabled={isStreaming}
              onUse={(prompt) => {
                if (localOnly) {
                  setPromptsForcedOpen(false)
                  runLocalDeterministicTurn(prompt)
                } else {
                  setInput((draft) => draft ? `${draft}\n${prompt}` : prompt)
                  promptTextareaRef.current?.focus()
                }
              }}
            />
          </div>
        )}

        {/* Local Deterministic Governed Tool-Calling Turns */}
        {localTurns.map(({ id, file, turn, compilerTier }) => {
          const patch: GovernedCopilotPatch | null = turn.patch
          const patchKey = `local-patch-${id}`
          const decision = appliedKeys[patchKey]
          const confirmed = Boolean(nonUnitaryConfirmed[patchKey])
          const check = patch ? validatePatchApplication(patch, activeSource, confirmed) : null
          const isStale = (file !== bufferId || check?.errorCode === "STALE_BUFFER_SHA256_MISMATCH") && decision !== "applied"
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
                <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  You
                </div>
                <div className="whitespace-pre-wrap break-words leading-relaxed">{turn.prompt}</div>
              </div>

              <div className="space-y-2.5 rounded-md border border-border bg-card/80 p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-1 text-xs font-semibold text-muted-foreground">
                  <span>{compilerTier ? "HORUS · Circuit compiler" : "HORUS · Local analysis"}</span>
                  <span className="font-mono text-primary">{compilerTier ?? evidenceForTurn(turn.toolCalls)}</span>
                </div>

                {turn.toolCalls.length > 0 && <div>
                  <button
                    type="button"
                    aria-expanded={loopExpanded}
                    data-testid="copilot-tool-loop-pill"
                    onClick={() => setExpandedToolLoops((prev) => ({ ...prev, [id]: !prev[id] }))}
                    className="flex min-h-8 w-full flex-wrap items-center justify-between gap-1.5 rounded border border-input bg-muted/50 px-2 py-1 text-xs font-medium text-primary hover:bg-muted"
                  >
                    <span className="inline-flex min-w-0 items-center gap-1.5 text-left">
                      {loopExpanded ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
                      <span>
                        {turn.toolCalls.length} local {turn.toolCalls.length === 1 ? "step" : "steps"}
                        {patch ? ` · sha256:${patch.baseSourceSha256.slice(0, 8)}` : ""}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">{loopExpanded ? "Hide trace" : "Inspect trace"}</span>
                  </button>

                  {loopExpanded && (
                    <div className="mt-1.5 space-y-1">
                      {turn.toolCalls.map((tc, tIdx) => (
                        <div
                          key={tIdx}
                          className="flex flex-wrap items-center gap-1.5 rounded border border-border bg-muted/30 px-2 py-1 font-mono text-xs text-muted-foreground"
                        >
                          <Wrench className="h-3 w-3 text-cyan-400" />
                          <span className="text-slate-200">{tc.tool}</span>
                          <span className="min-w-0 text-muted-foreground">({tc.inputSummary})</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>}

                <OsirisMarkdown
                  content={turn.replyText}
                  baseSource={activeSource}
                  activeFile={activeFile}
                  onOpenThreeWayDiff={onToggleDiffLens ? () => onToggleDiffLens() : undefined}
                  onApplyProposal={
                    onApplyPatch
                      ? (proposedCode, v) =>
                          onApplyPatch(
                            proposedCode,
                            `Applied Copilot ${v.kind} circuit proposal (${activeFile})`,
                          )
                      : undefined
                  }
                  onStageBackend={documentMode ? undefined : commands.find(c => c.name === "/backends")?.action}
                  enableCitationBadges
                />

                {patch && (
                  <div
                    className="space-y-2 rounded border border-cyan-800/60 bg-cyan-950/20 p-2.5"
                    data-testid="copilot-governed-patch"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs text-cyan-300">
                      <span>Tier 2 Governed Patch · {patch.filePath}</span>
                      <span className="rounded bg-slate-900 px-1.5 py-0.5 text-xs text-emerald-300">
                        {patch.equivalence.classification}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 rounded bg-slate-950/70 p-2 font-mono text-xs">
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

                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs text-slate-400">
                      <span>
                        Bound base SHA-256: <code>{patch.baseSourceSha256.slice(0, 16)}…</code> ·{" "}
                        <span className="text-rose-300">-{diffStats.removedCount}</span> /{" "}
                        <span className="text-emerald-300">+{diffStats.addedCount}</span>
                      </span>
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setDiffModeByKey((p) => ({ ...p, [patchKey]: "unified" }))}
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs ${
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
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs ${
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
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-slate-400 hover:text-cyan-200"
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
                        className="rounded border border-amber-500/50 bg-amber-950/40 p-2 text-xs text-amber-200"
                      >
                        <strong>STALE PATCH BLOCKED:</strong> {check?.reason}
                      </div>
                    )}

                    {patch.requiresNonUnitaryConfirmation && decision !== "applied" && (
                      <label className="flex items-start gap-2 rounded border border-amber-600/40 bg-amber-950/20 p-2 text-xs text-amber-200">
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
                      <div className="text-xs text-red-400">{patchErrorByKey[patchKey]}</div>
                    )}

                    {diffMode === "split" ? (
                      <div className="max-h-52 overflow-auto rounded border border-[#1a2436] bg-[#070a10] font-mono text-xs">
                        <div className="grid grid-cols-2 border-b border-[#182234] bg-[#0c121e] px-2 py-1 text-xs uppercase tracking-wider text-slate-400">
                          <span>Current Buffer (-{diffStats.removedCount})</span>
                          <span>Optimized Circuit (+{diffStats.addedCount})</span>
                        </div>
                        {(diffExpanded ? splitRows : splitRows.slice(0, 22)).map((row, ri) => (
                          <div key={ri} className="grid grid-cols-2 divide-x divide-[#182234]">
                            <div
                              className={`whitespace-pre-wrap px-1.5 py-0.5 ${
                                row.left?.kind === "remove"
                                  ? "bg-red-950/55 text-red-300"
                                  : "text-slate-500"
                              }`}
                            >
                              {row.left ? `${String(row.left.lineNo).padStart(2, " ")} ${row.left.kind === "remove" ? "-" : " "} ${row.left.text}` : ""}
                            </div>
                            <div
                              className={`whitespace-pre-wrap px-1.5 py-0.5 ${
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
                      <pre className="max-h-52 overflow-auto rounded border border-[#1a2436] bg-[#070a10] p-1.5 font-mono text-xs">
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
                                  <div key={li} className="bg-cyan-950/40 px-1 py-0.5 text-xs text-cyan-300">
                                    {line.text}
                                  </div>
                                )
                              }
                              if (line.kind === "elided") {
                                return (
                                  <div key={li} className="bg-slate-900/80 px-1 py-0.5 text-xs italic text-slate-400">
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
                        className="text-xs font-mono text-cyan-300 hover:underline"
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
                            disabled={!onApplyPatch || isStale || !check?.allowed}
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
                            className="inline-flex items-center gap-1 rounded bg-secondary px-2.5 py-1 text-xs font-medium text-secondary-foreground hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Check className="h-3 w-3" />
                            Apply Patch &amp; Mint Receipt
                          </button>
                          <button
                            type="button"
                            onClick={() => setAppliedKeys((prev) => ({ ...prev, [patchKey]: "rejected" }))}
                            className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                          >
                            Reject
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="rounded bg-emerald-950/60 px-2 py-1 font-mono text-xs text-emerald-300">
                            APPLIED TO EDITOR
                          </span>
                          {undoSource !== undefined && (
                            <button
                              type="button"
                              data-testid="copilot-undo-patch-btn"
                              disabled={!onApplyPatch || file !== bufferId || activeSource !== patch.updatedContent}
                              onClick={() => {
                                onApplyPatch?.(undoSource, "Reverted Copilot optimization patch")
                                setAppliedKeys((prev) => {
                                  const next = { ...prev }
                                  delete next[patchKey]
                                  return next
                                })
                              }}
                              className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-200 hover:bg-amber-500/20"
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

        {copilot.messages.map((msg) => {
          const msgTrace = msg.role === "assistant" ? (routeTraceByMsgId[msg.id] ?? routeTrace) : null
          const msgResearchItems: ResearchItem[] = []
          if (msg.role === "assistant") {
            for (const p of msg.parts) {
              if (p.type.startsWith("tool-") || p.type === "dynamic-tool") {
                const rec = p as unknown as Record<string, unknown>
                const tName =
                  typeof rec.toolName === "string" ? rec.toolName : p.type.replace(/^tool-/, "")
                if (isResearchToolOutput(tName, rec.output)) {
                  for (const item of filterExcludedResearchItems(rec.output.items)) {
                    msgResearchItems.push({
                      ...item,
                      provenance:
                        item.provenance ??
                        (rec.output.source === "zenodo"
                          ? "VERIFIED_ZENODO_API"
                          : "VERIFIED_GITHUB_API"),
                    })
                  }
                }
              }
            }
          }
          const msgVerifiedCitations =
            msgResearchItems.length > 0 ? buildVerifiedCitationContext(msgResearchItems) : null

          return (
            <div
              key={msg.id}
              className={`min-w-0 rounded-md border p-2.5 ${
                msg.role === "user"
                  ? "border-primary/40 bg-primary/10"
                  : "border-border bg-card/80"
              }`}
            >
              <div className="mb-1 flex flex-wrap items-center justify-between gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <span>{msg.role === "user" ? "You" : "HORUS [ASSERTED]"}</span>
                {msg.role === "assistant" &&
                  (msgTrace?.selectedModel ? (
                    <span
                      data-testid="copilot-message-route-badge"
                      className="rounded border border-cyan-500/30 bg-cyan-950/30 px-1.5 py-0.5 font-mono text-xs font-normal normal-case text-cyan-300"
                    >
                      Routing → {msgTrace.selectedProvider}/{msgTrace.selectedModel}
                    </span>
                  ) : selectedModelId === "auto:router" && autoRouterPreview.target ? (
                    <span
                      data-testid="copilot-message-route-badge"
                      className="rounded border border-cyan-500/30 bg-cyan-950/30 px-1.5 py-0.5 font-mono text-xs font-normal normal-case text-cyan-300"
                    >
                      Routing → {autoRouterPreview.target.provider}/{autoRouterPreview.target.modelId}
                    </span>
                  ) : selectedModelInput ? (
                    <span
                      data-testid="copilot-message-route-badge"
                      className="rounded border border-slate-700 bg-slate-900/70 px-1.5 py-0.5 font-mono text-xs font-normal normal-case text-slate-300"
                    >
                      Routing → {selectedModelInput.provider}/{selectedModelInput.modelId}
                    </span>
                  ) : null)}
              </div>

              <div className="min-w-0 space-y-2">
                {msg.parts.map((part, idx) => {
                  if (part.type === "text") {
                    return msg.role === "assistant" ? (
                      <OsirisMarkdown
                        key={idx}
                        content={part.text}
                        baseSource={activeSource}
                        activeFile={activeFile}
                        onOpenThreeWayDiff={onToggleDiffLens ? () => onToggleDiffLens() : undefined}
                        onApplyProposal={
                          onApplyPatch
                            ? (proposedCode, v) =>
                                onApplyPatch(
                                  proposedCode,
                                  `Applied Copilot ${v.kind} circuit proposal (${activeFile})`,
                                )
                            : undefined
                        }
                        onStageBackend={documentMode ? undefined : commands.find(c => c.name === "/backends")?.action}
                        enableCitationBadges
                        verifiedCitations={msgVerifiedCitations}
                      />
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
                      (output.filePath !== activeFile || output.baseSourceSha256 !== currentBufferSha) &&
                        decision !== "applied",
                    )
                    return (
                      <div key={idx} className="space-y-2 rounded border border-cyan-800/60 bg-cyan-950/20 p-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs text-cyan-300">
                          <span>Tier 2 Patch · {output.filePath}</span>
                          {compileFailed ? (
                            <span className="rounded bg-red-950/80 px-1.5 py-0.5 text-xs uppercase text-red-300">
                              COMPILE_REFUSED
                            </span>
                          ) : (
                            decision && (
                              <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-xs uppercase">
                                {decision}
                              </span>
                            )
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">{output.summary}</p>
                        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs text-slate-400">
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
                              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs ${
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
                              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs ${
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
                                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-slate-400 hover:text-cyan-200"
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
                            className="rounded border border-amber-500/50 bg-amber-950/40 p-2 text-xs text-amber-200"
                          >
                            <strong>STALE PATCH BLOCKED:</strong> Editor buffer changed since this patch was proposed (
                            <code>{output.baseSourceSha256?.slice(0, 12)}…</code> ≠{" "}
                            <code>{currentBufferSha.slice(0, 12)}…</code>).
                          </div>
                        )}
                        {compileFailed && compileInfo?.stderr && (
                          <div className="rounded border border-red-800/50 bg-red-950/30 p-1.5 font-mono text-xs text-red-300">
                            {compileInfo.stderr.trim()}
                          </div>
                        )}
                        {diffMode === "split" ? (
                          <div className="max-h-44 overflow-auto rounded border border-[#1a2436] bg-[#070a10] font-mono text-xs">
                            {splitRows.slice(0, 32).map((row, ri) => (
                              <div key={ri} className="grid grid-cols-2 divide-x divide-[#182234]">
                                <div
                                  className={`whitespace-pre-wrap px-1.5 py-0.5 ${
                                    row.left?.kind === "remove" ? "bg-red-950/55 text-red-300" : "text-slate-500"
                                  }`}
                                >
                                  {row.left
                                    ? `${String(row.left.lineNo).padStart(2, " ")} ${row.left.kind === "remove" ? "-" : " "} ${row.left.text}`
                                    : ""}
                                </div>
                                <div
                                  className={`whitespace-pre-wrap px-1.5 py-0.5 ${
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
                          <pre className="max-h-44 overflow-auto rounded bg-background/80 p-1.5 font-mono text-xs">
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
                                disabled={!onApplyPatch || compileFailed || baseMismatch}
                                onClick={() => {
                                  if (compileFailed) return
                                  if (output.baseSourceSha256 && output.baseSourceSha256 !== sha256Hex(activeSource)) {
                                    return
                                  }
                                  setUndoSnapshots((prev) => ({ ...prev, [partKey]: activeSource }))
                                  onApplyPatch?.(output.updatedContent, output.summary)
                                  setAppliedKeys((p) => ({ ...p, [partKey]: "applied" }))
                                }}
                                className="inline-flex items-center gap-1 rounded bg-secondary px-2 py-1 text-xs font-medium text-secondary-foreground hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                <Check className="h-3 w-3" />
                                Apply Patch &amp; Simulate
                              </button>
                              <button
                                type="button"
                                onClick={() => setAppliedKeys((p) => ({ ...p, [partKey]: "rejected" }))}
                                className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                              >
                                Reject
                              </button>
                            </>
                          ) : (
                            <>
                              <span className="rounded bg-emerald-950/60 px-2 py-1 font-mono text-xs text-emerald-300">
                                APPLIED TO EDITOR
                              </span>
                              {undoSource !== undefined && (
                                <button
                                  type="button"
                                  disabled={!onApplyPatch || output.filePath !== activeFile || activeSource !== output.updatedContent}
                                  onClick={() => {
                                    onApplyPatch?.(undoSource, "Reverted Copilot patch")
                                    setAppliedKeys((prev) => {
                                      const next = { ...prev }
                                      delete next[partKey]
                                      return next
                                    })
                                  }}
                                  className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-200 hover:bg-amber-500/20"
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
                        <div className="flex items-center gap-1.5 font-mono text-xs font-semibold text-amber-300">
                          <ShieldAlert className="h-3.5 w-3.5" />
                          <span>Tier 3 QPU Submission Requires Signed Approval</span>
                        </div>
                        <p className="font-mono text-xs text-amber-200/90">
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
                          className="inline-flex items-center gap-1 rounded bg-accent px-2.5 py-1 text-xs font-medium text-accent-foreground hover:brightness-110"
                        >
                          <Cpu className="h-3 w-3" />
                          Review &amp; Sign Approval Token
                        </button>
                      </div>
                    )
                  }

                  const visibleResearchItems = isResearchToolOutput(toolName, output)
                    ? filterExcludedResearchItems(output.items)
                    : []
                  if (isResearchToolOutput(toolName, output) && visibleResearchItems.length > 0) {
                    return (
                      <div
                        key={idx}
                        data-testid="copilot-prior-art-results"
                        className="space-y-1.5 rounded border border-cyan-500/30 bg-cyan-950/15 p-2"
                      >
                        <div className="flex items-center justify-between font-mono text-xs text-cyan-300">
                          <span className="inline-flex items-center gap-1">
                            {output.source === "zenodo" ? (
                              <BookOpen className="h-3 w-3 text-cyan-400" aria-hidden="true" />
                            ) : (
                              <GitBranch className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                            )}
                            <span>
                              {output.source === "zenodo" ? "Zenodo REST Records" : "GitHub REST Repositories"} (
                              {visibleResearchItems.length})
                            </span>
                          </span>
                          <span className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-950/55 px-1.5 py-0.5 text-xs font-semibold text-emerald-200">
                            <ShieldCheck className="h-2.5 w-2.5" aria-hidden="true" />
                            {provenanceBadgeLabel(
                              output.source === "zenodo" ? "VERIFIED_ZENODO_API" : "VERIFIED_GITHUB_API",
                            )}
                          </span>
                        </div>
                        <div className="space-y-1">
                          {visibleResearchItems.slice(0, 4).map((item) => {
                            const prov = resolveResearchItemProvenance({
                              ...item,
                              provenance:
                                item.provenance ??
                                (output.source === "zenodo"
                                  ? "VERIFIED_ZENODO_API"
                                  : "VERIFIED_GITHUB_API"),
                            })
                            return (
                              <div
                                key={item.id}
                                data-testid="copilot-prior-art-item"
                                className="flex items-start justify-between gap-2 rounded border border-border/60 bg-background/60 px-2 py-1 text-xs"
                              >
                                <div className="min-w-0 space-y-0.5">
                                  <a
                                    href={item.url}
                                    target="_blank"
                                    rel="noreferrer noopener"
                                    className="block break-words font-medium text-slate-100 hover:text-cyan-200 hover:underline"
                                  >
                                    {item.title}
                                  </a>
                                  {item.summary ? (
                                    <p
                                      data-testid="copilot-prior-art-description"
                                      title="The record's own description, shown as published. Not a model summary."
                                      className="line-clamp-3 text-xs leading-snug text-slate-300"
                                    >
                                      {item.summary}
                                    </p>
                                  ) : null}
                                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs text-slate-400">
                                    <span className="inline-flex items-center gap-0.5 text-emerald-300">
                                      {prov === "LOCAL_LEDGER" ? (
                                        <Database className="h-2.5 w-2.5" aria-hidden="true" />
                                      ) : (
                                        <ShieldCheck className="h-2.5 w-2.5" aria-hidden="true" />
                                      )}
                                      {provenanceBadgeLabel(prov)}
                                    </span>
                                    {item.doi ? <span>DOI: {item.doi}</span> : null}
                                    {typeof item.stars === "number" ? <span>★ {item.stars}</span> : null}
                                  </div>
                                </div>
                                <a
                                  href={item.url}
                                  target="_blank"
                                  rel="noreferrer noopener"
                                  aria-label={`Open ${item.title}`}
                                  className="mt-0.5 shrink-0 text-slate-400 hover:text-cyan-200"
                                >
                                  <ExternalLink className="h-3 w-3" />
                                </a>
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    )
                  }

                  return (
                    <div
                      key={idx}
                      className={`rounded border px-2 py-1 font-mono text-xs ${
                        isToolError
                          ? "border-red-900/60 bg-red-950/25 text-red-300"
                          : "border-border bg-muted/30 text-muted-foreground"
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <Wrench className="h-3 w-3" />
                        <span>{toolName}</span>
                        <span className="ml-auto text-xs uppercase">{state}</span>
                      </div>
                    </div>
                  )
                }

                return null
              })}
            </div>
          </div>
        )})}
      </div>

      {/* Tier 3 Confirmation Modal */}
      {approvalModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="min-h-24 max-h-[50%] overflow-y-auto space-y-2 rounded-md border border-amber-600/70 bg-zinc-950 p-3 font-mono text-xs"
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
          <div className="space-y-1 text-xs text-zinc-300">
            <div>File: {approvalModal.gate.file}</div>
            <div>Backend: {approvalModal.gate.backend}</div>
            <div>Shots: {approvalModal.gate.shots.toLocaleString()}</div>
            <div>Estimated Cost: ${approvalModal.estimateUsd.toFixed(2)} USD</div>
          </div>
          {approvalModal.error && <p className="text-red-400">{approvalModal.error}</p>}
          {approvalModal.result && <p className="text-emerald-400">{approvalModal.result}</p>}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={approvalModal.loading || !orgId.trim() || !workspaceId.trim()}
              onClick={() => {
                void handleApproveQpu()
              }}
              className="rounded bg-accent px-2.5 py-1 text-xs font-medium text-accent-foreground hover:brightness-110 disabled:opacity-40"
            >
              {approvalModal.loading ? "Signing & Dispatching..." : "Sign Token & Submit"}
            </button>
            <button
              type="button"
              onClick={() => setApprovalModal(null)}
              className="rounded border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Prompt composer (auto-growing textarea in min-w-0 flex-1 prevents right-edge clipping) */}
      <form
        onSubmit={handleSubmit}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setToolsOpen(false)
            if (slash || assist) setInput("")
            promptTextareaRef.current?.focus()
          }
        }}
        className="relative min-w-0 shrink-0 space-y-2 border-t border-divider px-0.5 pt-2.5"
      >
        <div role="group" aria-label="HORUS tools" className="horus-quick grid grid-cols-4 gap-1.5">
          {([["/compile", "Compile", Terminal], ["/run", "Run", Play], ["/drive", "Drive", Database],
            ["/vercel", "Vercel", Activity]] as const).map(([name, label, Icon]) => {
            const command = commands.find(c => c.name === name)
            return command && <button key={name} type="button" title={command.label + " (" + name + ")"}
              onClick={command.action} className="inline-flex min-h-9 items-center justify-center gap-1 rounded-md border border-input bg-card px-1 font-medium text-foreground hover:border-primary hover:bg-muted">
              <Icon className="size-3.5 text-primary" aria-hidden />{label}
            </button>
          })}
        </div>
        {isStreaming && <p role="status" className="text-xs text-muted-foreground">
          {copilot.status === "submitted" ? "Waiting for a response…" : "Receiving response…"}
        </p>}
        {externalPrompt && (
          <div className="flex items-start gap-2 rounded-lg border border-primary/25 bg-primary/5 p-2" data-testid="copilot-attached-context">
            <details className="min-w-0 flex-1">
              <summary className="cursor-pointer font-medium text-primary" title={externalPrompt}>
                Attached context
              </summary>
              <p className="mt-2 max-h-24 overflow-y-auto whitespace-pre-wrap break-words">{externalPrompt}</p>
            </details>
            <button type="button" aria-label="Remove attached context" className="shrink-0 rounded hover:bg-muted" onClick={onClearExternalPrompt}>
              <X className="size-4" />
            </button>
          </div>
        )}
        {(toolsOpen || slash || assist) && (
          <div role="group" aria-label="Workbench shortcuts" className="absolute inset-x-1 bottom-full z-20 max-h-44 overflow-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg">
            {compilerShortcuts.map(action => (
              <button type="button" key={action} disabled={isStreaming} aria-haspopup="dialog" onClick={() => reviewAction(action)}
                className="flex min-h-9 w-full flex-wrap items-center gap-x-3 rounded px-2 text-left hover:bg-muted focus:bg-muted">
                <code className="font-semibold text-primary">/assist {nativeCommand(action)}</code>
                {({ compile: "QIR or dynamic OpenQASM", simulate: "Use Workbench noise settings", verify: "Check artifacts and results",
                  noisy: "Sample a Clifford circuit with noise", sweep: "Sweep one decoded bit",
                  distance: "Compare repetition codes at d = 3, 5, 7, 9", refine: "Refine QEC crossings and test confidence",
                  adaptive: "Export adaptive LLVM bitcode" })[action]}
              </button>
            ))}
            {assist && !intent && <p role="status" className="p-2">For free text generation, use /assist in Terminal → HORUS Copilot.</p>}
            {assist && intent && !reviewCompiler && <p role="status" className="p-2">Open a DNA-Lang or OpenQASM circuit in the Workbench first.</p>}
            {suggestions.map((command) => (
              <button
                type="button"
                key={command.name}
                onClick={() => executeCommand(command)}
                className="flex min-h-9 w-full items-center gap-3 rounded px-2 text-left hover:bg-muted focus:bg-muted"
              >
                <code className="min-w-[5.5rem] font-semibold text-primary">{command.name}</code>
                {command.label}
              </button>
            ))}
            {!assist && !suggestions.length && !compilerShortcuts.length && <p role="status" className="p-2">Unknown shortcut. Press Escape to clear it.</p>}
          </div>
        )}
        <div className="flex min-w-0 items-end gap-1.5 rounded-lg border border-input bg-well p-1.5 shadow-sm focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/15">
          {commands.length > 0 && (
            <button
              type="button"
              aria-label="Workbench shortcuts"
              aria-expanded={toolsOpen || slash}
              title="Workbench shortcuts (/)"
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-primary"
              onClick={() => {
                if (slash || assist) setInput("")
                setToolsOpen(!toolsOpen && !slash)
              }}
            >
              <SquareSlash className="size-4" />
            </button>
          )}
          <label htmlFor="osiris-copilot-prompt" className="sr-only">
            Quantum Agent Lab Copilot prompt
          </label>
          <textarea
            id="osiris-copilot-prompt"
            ref={promptTextareaRef}
            rows={1}
            value={input}
            onChange={(e) => {
              setToolsOpen(false)
              setInput(e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                handleSubmit(e)
              }
            }}
            placeholder={
              documentMode ? "Find a passage or type / for tools…" : externalPrompt ? "Add a question or send the context…" : localOnly ? "Ask about this circuit…" : "Ask Copilot…"
            }
            aria-label="Quantum Agent Lab Copilot prompt"
            className="max-h-28 min-h-8 min-w-0 flex-1 resize-none bg-transparent py-1 pr-1 text-sm leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none disabled:opacity-50"
          />
          {isStreaming ? (
            <button
              type="button"
              onClick={() => {
                void copilot.stop()
              }}
              aria-label="Stop generation"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded border border-border bg-muted text-xs hover:bg-muted/80"
            >
              <Square className="h-3.5 w-3.5" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!effectiveInput.trim()}
              aria-label="Send message"
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-xs text-primary-foreground transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <p className="flex flex-wrap justify-between gap-x-2 gap-y-1 px-1 text-xs text-muted-foreground">
          <span>{assist ? "Compiler tools · no inference" : documentMode ? "Local file search" : (localOnly ? "Local engine" : "Cloud model") + " · " + effectiveContext.simulation.noiseModel}</span>
          <span>Shift + Enter for newline</span>
        </p>
      </form>
    </div>
  )
}
