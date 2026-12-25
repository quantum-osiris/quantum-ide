"use client"

import { projectFilename } from "@/lib/osiris/language-files"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import dynamic from "next/dynamic"
import Link from "next/link"
import { takeStudioCircuit } from "@/lib/horus/studio-transfer"
import { useRouter } from "next/navigation"
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  BarChart3,
  BookOpen,
  Check,
  ChevronDown,
  Code2,
  Dna,
  Download,
  ExternalLink,
  FileCheck2,
  FileCode2,
  FolderOpen,
  GitBranch,
  GripHorizontal,
  Info,
  KeyRound,
  Maximize2,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Plus,
  Rocket,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
  Zap,
} from "lucide-react"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"
import { BUILTIN_MARKETPLACE_PACKAGES } from "@/lib/osiris/marketplace"
import { EvidenceLedger } from "@/lib/osiris/evidence-ledger"
import { buildWorkbenchContextSnapshot } from "@/lib/osiris/workbench-context"
import { ADAPTIVE_QEC_ID } from "@/lib/quantum/adaptive-qec"
import { ProgramLibrary } from "@/components/research/program-library"
import { researchCase, researchSelection, type ResearchCase, type ResearchFormat } from "@/lib/quantum/prospective"
import { tauEditorFile } from "@/lib/quantum/tau-family"
import { searchPassOrderings } from "@/lib/quantum/optimizer"
import { classifyExecutionTier } from "@/lib/quantum/tier-classifier"
import {
  compileSource,
  MAX_QUBITS,
  sha256Hex,
  type SimulationResult,
} from "@/lib/quantum/engine"
import {
  buildEvidenceReceiptV2,
  buildEvidenceReceiptV3,
  type EvidenceReceiptBundleV2,
} from "@/lib/quantum/evidence-receipt"
import {
  mintFrontierCandidateReceiptBundle,
  type FrontierEvaluatedCandidate,
} from "@/lib/quantum/frontier-discovery"
import { runSimulationJob, warmSimWorker } from "@/lib/quantum/sim-client"
import { EXECUTOR_UI_THREAD, EXECUTOR_WORKER, type SimExecutor } from "@/lib/quantum/sim-protocol"
import {
  clampEditorHeight,
  EDITOR_DEFAULT_HEIGHT,
  EDITOR_LINE_PX,
  EDITOR_MAX_HEIGHT,
  EDITOR_MIN_HEIGHT,
  EDITOR_PADDING_PX,
  editorHeightForKey,
  readEditorHeight,
  visibleEditorLines,
  writeEditorHeight,
} from "@/lib/workbench/editor-layout"
import { formatComputeMs } from "@/lib/workbench/format-duration"
import {
  readDrawerState,
  shouldAutoCollapse,
  writeDrawerState,
  type DrawerState,
} from "@/lib/workbench/how-it-works-storage"
import {
  computePreflightReadiness,
  HARDWARE_TARGET_BACKENDS,
  isHardwareTargetBackendId,
  type ExecutionTargetTier,
  type HardwareTargetBackendId,
} from "@/lib/workbench/preflight-readiness"
import { clearPrepaintHints } from "@/lib/workbench/prepaint-hints"
import { allowResearchImport, findRelatedExample } from "@/lib/workbench/research-import"
import { disambiguateCloudProjects } from "@/lib/workbench/workspace-disambiguation"
import type { LiveChunk } from "@/hooks/use-osiris-cli-stream"
import { useFocusTrap } from "@/hooks/use-focus-trap"
import { EvidenceReceiptTab } from "@/components/workbench/evidence-receipt-tab"
import { RunInCliModal } from "@/components/workbench/run-in-cli-modal"
import { BenchmarkMatrix } from "./benchmark-matrix"
import { BlochArray, QubitInfoStrip, TopologyMaps, optimizedIr } from "./quantum-visuals"
import { CircuitDiagram } from "./circuit-diagram"
import { WorkbenchCommandPalette, type WorkbenchLayoutPreset } from "./command-palette"
import { DnaCodeEditor, type EditorLineRange } from "./dna-code-editor"
import { DnaQasmDiffView, type PassComparisonPreview } from "./dna-qasm-diff-view"
import { EvidenceBadge } from "./evidence-badge"
import { FrontierDiscoveryPanel, type MintedCandidateReceiptSummary } from "./frontier-discovery-panel"
import { HardwareStagingDrawer } from "./hardware-staging-drawer"
import { HowItWorksDrawer } from "./how-it-works-drawer"
import { OsirisCopilotPanel } from "./osiris-copilot-panel"
import { OsirisLiveTerminal } from "./osiris-live-terminal"
import { AdaptiveQecPanel, PassSearchPanel, type PassSearchActionPayload } from "./pass-search-panel"
import { StudioDialogs, StudioExplorer, StudioFileBar, StudioTextEditor, useStudioProject } from "./studio-project"
import { useHorusAccount } from "./horus-account"
import { workspaceCommands, type WorkspaceActions } from "@/lib/horus/tools"
const HorusBackends = dynamic(() => import("./horus-backends").then(m => m.HorusBackends))
const HorusConnections = dynamic(() => import("./horus-connections").then(m => m.HorusConnections))
import { writeCloudProject } from "./cloud-project-write"
import { resolveRunWorkspace } from "./bluequbit-client"
import { BlueQubitPanel } from "./bluequbit-panel"
import { WorkspacePresenceBar } from "./workspace-presence"
import {
  BROWSER_ENGINE_LABEL,
  BLUEQUBIT_EXAMPLE,
  NOISE_OPTIONS,
  STARTER_CIRCUITS,
  WORKER_NOISE,
  type CloudProjectItem,
  type StarterCircuitFile,
} from "./workbench-catalog"

export { STARTER_CIRCUITS, type StarterCircuitFile }

const loadingResearch = () => <p role="status" className="p-3 text-sm text-muted-foreground">Loading research tools…</p>
const OsirisResearchRadarPanel = dynamic(() => import("./osiris-research-radar").then((m) => m.OsirisResearchRadarPanel), { loading: loadingResearch })
const ResearchIntegrationsPanel = dynamic(() => import("./research-integrations-panel").then((m) => m.ResearchIntegrationsPanel), { loading: loadingResearch })

const workbenchTools = [
  ["copilot", "HORUS", "Quantum Agent Lab Copilot", Sparkles],
  ["radar", "Radar", "Research Radar", BookOpen],
  ["integrations", "Integrations", "GitHub & Zenodo", GitBranch],
] as const

// Privacy settings can block access to the storage object itself before getItem runs.
function preferenceStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage
  } catch {
    return null
  }
}

export function IdeWorkbench() {
  // Hydration-safe defaults; localStorage & auth state read inside useEffect only
  const { identity, openAccount, dialog: accountDialog } = useHorusAccount()
  const [connection, setConnection] = useState<"backends" | "drive" | "vercel" | null>(null)
  const [captureIssue, setCaptureIssue] = useState<string | null>(null)
  const [drawerState, setDrawerState] = useState<DrawerState>("collapsed")
  const [drawerHydrated, setDrawerHydrated] = useState(false)
  const [autoCollapsed, setAutoCollapsed] = useState(false)
  const [diffViewOpen, setDiffViewOpen] = useState(false)
  const [simExecutor, setSimExecutor] = useState<SimExecutor>(EXECUTOR_UI_THREAD)
  const [simComputeMs, setSimComputeMs] = useState<number>(0)
  const simReqIdRef = useRef(0)
  const programsDialog = useRef<HTMLDialogElement>(null)

  const [isSignedIn, setIsSignedIn] = useState<boolean | null>(null)
  const [ownerId, setOwnerId] = useState<string | null>(null)
  const [orgId, setOrgId] = useState("")
  const [workspaceId, setWorkspaceId] = useState("")
  const [cloudProjects, setCloudProjects] = useState<CloudProjectItem[]>([])
  const [activeCloudProjectId, setActiveCloudProjectId] = useState<string | null>(null)
  // Pin to the snapshot actually opened or acknowledged. A refreshed list may contain someone else's edits.
  const [activeCloudRevision, setActiveCloudRevision] = useState<number | undefined>(undefined)
  const [cloudWriteIssue, setCloudWriteIssue] = useState<{ file: StarterCircuitFile; error: string; conflict: boolean } | null>(null)
  const [savingCloud, setSavingCloud] = useState(false)
  /** Source as last saved to / loaded from the active cloud project; the worker runs this, never unsaved edits. */
  const [savedSource, setSavedSource] = useState<string | null>(null)
  const [workerRunning, setWorkerRunning] = useState(false)
  const [saveBanner, setSaveBanner] = useState<string | null>(null)

  const [activeCircuit, setActiveCircuit] = useState<StarterCircuitFile>(STARTER_CIRCUITS[0])
  const [source, setSource] = useState<string>(STARTER_CIRCUITS[0].source)
  const untouchedInitialBuffer = useRef(true)
  const linkedProjectOpened = useRef(false)
  const pendingFork = useRef<{ file: StarterCircuitFile; scope: string } | null>(null)
  const accountScope = JSON.stringify([isSignedIn, ownerId, orgId, workspaceId, identity?.owner, identity?.workspaceId])
  useLayoutEffect(() => {
    const pending = pendingFork.current
    if (pending && (activeCircuit !== pending.file || pending.scope !== accountScope || activeCloudProjectId)) {
      pendingFork.current = null
    }
  }, [activeCircuit, accountScope, activeCloudProjectId])
  const [shots, setShots] = useState<number>(1024)
  const [seed, setSeed] = useState<number>(42)
  const [noiseKey, setNoiseKey] = useState<"ideal" | "heron" | "qccd">("ideal")
  const [cliModalOpen, setCliModalOpen] = useState(false)
  const [hardwareStagingOpen, setHardwareStagingOpen] = useState(false)
  const [hardwareStagingStatus, setHardwareStagingStatus] = useState<"none" | "HARDWARE_STAGED">("none")
  const [hardwareRequested, setHardwareRequested] = useState(false)
  const [deepQecRequested, setDeepQecRequested] = useState(false)

  const router = useRouter()
  const [centerTab, setCenterTab] = useState<"visualizer" | "state" | "passes" | "terminal" | "benchmarks" | "receipt" | "frontier">("visualizer")
  const [circuitView, setCircuitView] = useState<"wire" | "ir" | "topology">("wire")
  // Shared qubit selection across circuit wires, topology nodes, Bloch cards and syndrome bits.
  const [hoverQubit, setHoverQubit] = useState<number | null>(null)
  const [pinnedQubit, setPinnedQubit] = useState<number | null>(null)
  const highlightQubit = hoverQubit ?? pinnedQubit
  const pinQubit = useCallback((q: number) => setPinnedQubit((prev) => (prev === q ? null : q)), [])
  const [rightTab, setRightTab] = useState<"copilot" | "radar" | "integrations">("copilot")
  // Defer the research tools until first use. Hiding a panel preserves its draft,
  // results and undo state without persisting circuit source in browser storage.
  const [visitedTools, setVisitedTools] = useState({ radar: false, integrations: false })
  const showTool = (tab: typeof rightTab) => {
    if (tab !== "copilot") setVisitedTools((prev) => ({ ...prev, [tab]: true }))
    setRightTab(tab)
  }
  const [integrationTab, setIntegrationTab] = useState<"github" | "zenodo">("github")
  const [copilotOpen, setCopilotOpen] = useState(true)
  const [starterRailOpen, setStarterRailOpen] = useState(true)
  const [foldDrawerOpen, setFoldDrawerOpen] = useState(false)
  const [mobilePane, setMobilePane] = useState<"files" | "editor" | "matrix" | "copilot">("editor")
  const [activeSourceLine, setActiveSourceLine] = useState<number | null>(null)
  const [activeLineRange, setActiveLineRange] = useState<EditorLineRange | null>(null)
  const [diffComparisonQasm, setDiffComparisonQasm] = useState<PassComparisonPreview | null>(null)
  const [sessionForks, setSessionForks] = useState<StarterCircuitFile[]>([])
  const [showAllCloudDuplicates, setShowAllCloudDuplicates] = useState(false)
  const [editorHeight, setEditorHeight] = useState<number | null>(null)
  const [editorMaximized, setEditorMaximized] = useState(false)
  const preMaximizeHeightRef = useRef<number>(EDITOR_DEFAULT_HEIGHT)
  const [executionTier, setExecutionTier] = useState<ExecutionTargetTier>("tier1_browser")
  const [selectedHardwareBackend, setSelectedHardwareBackend] = useState<HardwareTargetBackendId | "">("ibm_fez")
  const selectHardwareBackend = (value: string) => {
    setSelectedHardwareBackend(isHardwareTargetBackendId(value) ? value : "")
    setHardwareStagingStatus("none")
  }
  const [includeMatchedControl, setIncludeMatchedControl] = useState<boolean>(true)
  const [cliMenuOpen, setCliMenuOpen] = useState(false)
  const [blueQubitOpen, setBlueQubitOpen] = useState(false)
  const cliMenuRef = useRef<HTMLDivElement>(null)
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const [isDesktopLg, setIsDesktopLg] = useState(false)
  const [isFoldableMd, setIsFoldableMd] = useState(false)
  const foldDrawerRef = useRef<HTMLDivElement>(null)
  const foldDrawerTriggerRef = useRef<HTMLButtonElement>(null)
  const closeFoldDrawer = useCallback(() => setFoldDrawerOpen(false), [])
  useFocusTrap(foldDrawerRef, foldDrawerOpen && isFoldableMd, closeFoldDrawer, foldDrawerTriggerRef)

  const [context, setContext] = useState<{ file: string; source: string; prompt: string } | null>(null)
  const setExternalPrompt = (prompt: string | null) => {
    setContext(prompt ? { file: activeCircuit.filename, source, prompt } : null)
  }
  const externalPrompt = context?.file === activeCircuit.filename && context.source === source ? context.prompt : null
  const [simResult, setSimResult] = useState<SimulationResult | null>(null)
  const [receiptBundle, setReceiptBundle] = useState<EvidenceReceiptBundleV2 | null>(null)
  const [lastRunSnapshot, setLastRunSnapshot] = useState<{
    source: string
    filename: string
    shots: number
    seed: number
    noiseKey: "ideal" | "heron" | "qccd"
  } | null>(null)
  const [sessionLedger] = useState(() => new EvidenceLedger("osiris-browser-session-ledger-v1"))
  const [, setLedgerVersion] = useState(0)
  const [terminalChunks, setTerminalChunks] = useState<LiveChunk[]>([])
  const [terminalCompletion, setTerminalCompletion] = useState<{
    exitCode: number
    durationMs: number
    artifactSha256: string
  } | null>(null)
  const [terminalLabel, setTerminalLabel] = useState(`osiris sim ${STARTER_CIRCUITS[0].filename}`)
  const [qasmCopied, setQasmCopied] = useState(false)

  const collapseOnFirstInteraction = useCallback(() => {
    if (shouldAutoCollapse(drawerState, autoCollapsed)) {
      setDrawerState("collapsed")
      setAutoCollapsed(true)
      writeDrawerState(preferenceStorage(), "collapsed")
    }
  }, [drawerState, autoCollapsed])

  const runSimulation = useCallback(
    (
      codeToRun: string,
      filename: string,
      shotCount: number,
      preset: "ideal" | "heron" | "qccd",
      note?: string,
      seedToRun = 42,
      templateId: string | null = null,
    ) => {
      const reqId = ++simReqIdRef.current
      const started = performance.now()
      const compiled = compileSource(codeToRun)
      if (!compiled.ok) {
        const diagText = compiled.diagnostics.map((d) => `Line ${d.line}: ${d.message}`).join("\n")
        setSimResult(null)
        setReceiptBundle(null)
        setTerminalLabel(`osiris compile ${filename}`)
        setTerminalChunks([
          { stream: "stdout", text: `\x1b[36m${BROWSER_ENGINE_LABEL} · compile ${filename}\x1b[0m\n`, seq: 1 },
          { stream: "stderr", text: `${diagText || "Compilation failed."}\n`, seq: 2 },
        ])
        setTerminalCompletion({
          exitCode: 1,
          durationMs: Math.max(1, Math.round(performance.now() - started)),
          artifactSha256: compiled.sourceSha256,
        })
        return
      }

      // Circuits > 12 qubits automatically route to the osiris-cli Execution Capsule modal
      if (compiled.numQubits > MAX_QUBITS) {
        setCliModalOpen(true)
        setTerminalLabel(`osiris capsule ${filename}`)
        setTerminalChunks([
          {
            stream: "stdout",
            text: `\x1b[33m[capsule-handoff]\x1b[0m ${filename} declares ${compiled.numQubits} qubits (> ${MAX_QUBITS}-qubit browser statevector limit). Opened Run in osiris-cli capsule modal.\n`,
            seq: 1,
          },
        ])
        return
      }

      const ledger = sessionLedger
      const reqKey = `browser-run-${reqId}-${compiled.sourceSha256.slice(0, 12)}-${shotCount}-${seedToRun}-${preset}`
      const reqSha = sha256Hex(`${compiled.sourceSha256}:${compiled.qasmSha256}:${shotCount}:${seedToRun}:${preset}`)
      ledger.recordExecutionIntent({
        requestId: reqKey,
        idempotencyKey: reqKey,
        requestSha256: reqSha,
        sourceSha256: compiled.sourceSha256,
        qasmSha256: compiled.qasmSha256,
        target: "browser-statevector-ts",
        hardware: false,
      })
      ledger.recordAuthDisposition({
        requestId: reqKey,
        idempotencyKey: reqKey,
        allowed: true,
        scope: "local:sim-only",
        signerStatus: "UNSIGNED",
        reason: `Browser statevector simulation (${compiled.numQubits}Q <= ${MAX_QUBITS}Q limit).`,
      })

      void runSimulationJob({
        kind: "simulate",
        source: codeToRun,
        shots: shotCount,
        seed: seedToRun,
        noise: NOISE_OPTIONS[preset].config,
      }).then((run) => {
        if (reqId !== simReqIdRef.current) return
        const sim = run.result
        const durationMs = Math.max(1, Math.round(run.wallMs))
        const execMode = run.executor === EXECUTOR_WORKER ? "web-worker-ts" : "ui-thread-ts"
        ledger.recordExecutionStart({
          requestId: reqKey,
          idempotencyKey: reqKey,
          executor: "dna-lang-ts-statevector",
          executionMode: execMode,
        })

        const passProof =
          sim.ok && compiled.gates.length <= 400 ? searchPassOrderings(codeToRun) : null
        const buildReceipt = process.env.NEXT_PUBLIC_FF_EVIDENCE_V3 === "1" ? buildEvidenceReceiptV3 : buildEvidenceReceiptV2
        const simulationBundle = sim.ok
          ? buildReceipt(sim, {
              source: codeToRun,
              templateId,
              executionMode: execMode,
              verificationExtension: passProof?.ok
                ? {
                    local_window_verification: passProof.localWindowVerification ?? null,
                    cptp_channel_verification: passProof.cptpEquivalence ?? null,
                  }
                : undefined,
            })
          : null

        ledger.recordTerminalOutcome({
          requestId: reqKey,
          idempotencyKey: reqKey,
          status: sim.ok ? "COMPLETED" : "FAILED",
          outputSha256: simulationBundle?.receipt.output_sha256 ?? null,
          errorCode: sim.ok ? null : "SIM_REJECTED",
        })
        setLedgerVersion((v) => v + 1)

        setSimResult(sim)
        setReceiptBundle(simulationBundle)
        setLastRunSnapshot({
          filename,
          source: codeToRun,
          shots: shotCount,
          seed: seedToRun,
          noiseKey: preset,
        })
        setSimExecutor(run.executor)
        setSimComputeMs(run.computeMs)
        setTerminalLabel(`osiris sim ${filename} --shots ${shotCount} --seed ${seedToRun} --noise ${preset}`)

        const topLines = sim.topOutcomes
          .slice(0, 6)
          .map((o) => `  |${o.bitstring}⟩ : ${String(o.count).padStart(4, " ")} (${(o.observedProb * 100).toFixed(1)}%)`)
          .join("\n")

        const stdout = [
          `\x1b[36m${BROWSER_ENGINE_LABEL} · ${run.executor} · sim ${filename} --shots ${shotCount} --seed ${seedToRun} --noise ${preset}\x1b[0m`,
          note ? `\x1b[33m[patch] ${note}\x1b[0m` : null,
          `\x1b[32m[compile]\x1b[0m ${compiled.numQubits} qubits · depth=${compiled.metrics.depth} · 2Q=${compiled.metrics.twoQubitGates} · gates=${compiled.gates.length}`,
          `\x1b[32m[evidence]\x1b[0m SIMULATED (hardware=false, PREVIEW_COMPLETE — not a hardware QPU run)`,
          `[counts]\n${topLines}`,
          (sim.resetEvents?.length ?? 0) > 0
            ? `\x1b[33m[resets]\x1b[0m ${sim.resetEvents.map((ev) => `q[${ev.qubit}]@step${ev.step} P1=${ev.meanPreResetP1 === null ? "n/a" : ev.meanPreResetP1.toFixed(3)}`).join(", ")} (bits show each qubit's last measurement; reset qubits end in |0⟩)`
            : null,
          `[sha256] source=${compiled.sourceSha256.slice(0, 24)}… receipt_${simulationBundle?.receipt.schema_version.split(".").pop() ?? "unknown"}=${simulationBundle?.receipt.receipt_sha256.slice(0, 24) ?? "n/a"}…`,
          "",
        ]
          .filter(Boolean)
          .join("\n")

        setTerminalChunks([{ stream: "stdout", text: stdout, seq: 1 }])
        setTerminalCompletion({
          exitCode: sim.ok ? 0 : 1,
          durationMs,
          artifactSha256: simulationBundle?.receipt.receipt_sha256 ?? sim.receipt?.receipt_sha256 ?? compiled.sourceSha256,
        })
        if (sim.ok && typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("osiris:onboarding-step", { detail: { step: "ranSimulation" } }))
        }
      })
    },
    [sessionLedger],
  )

  // Imported files start on a clean browser target. A prior result or cloud project
  // must never become attached to the incoming source, even for editor-only circuits.
  const loadLocalCircuit = useCallback((item: StarterCircuitFile, templateId: string | null, simulate = true) => {
    ++simReqIdRef.current
    setActiveCloudProjectId(null)
    setActiveCloudRevision(undefined)
    setCloudWriteIssue(null)
    setSavedSource(null)
    setSaveBanner(null)
    setCaptureIssue(null)
    setContext(null)
    setActiveCircuit(item)
    setSource(item.source)
    setActiveLineRange(null)
    setActiveSourceLine(null)
    setDiffComparisonQasm(null)
    setDiffViewOpen(false)
    setFoldDrawerOpen(false)
    setMobilePane("editor")
    setExecutionTier("tier1_browser")
    setHardwareRequested(false)
    setHardwareStagingOpen(false)
    setHardwareStagingStatus("none")
    setCliModalOpen(false)
    setDeepQecRequested(false)
    setShots(1024)
    setSeed(42)
    setNoiseKey("ideal")
    setSimResult(null)
    setReceiptBundle(null)
    setLastRunSnapshot(null)
    setTerminalCompletion(null)
    setTerminalLabel(item.filename)
    setTerminalChunks([])
    setCenterTab("visualizer")
    if (simulate && item.qubits <= MAX_QUBITS) runSimulation(item.source, item.filename, 1024, "ideal", undefined, 42, templateId)
  }, [runSimulation])

  const loadResearch = useCallback((item: ResearchCase, format: ResearchFormat) => {
    const code = item[format]
    if (sha256Hex(code) !== (format === "dna" ? item.sourceSha256 : item.qasmSha256)) {
      setSaveBanner("Circuit integrity error. Nothing loaded.")
      return
    }
    programsDialog.current?.close()
    loadLocalCircuit({
      id: item.id, filename: item.id + "." + format, title: item.id, subtitle: "Offline research circuit",
      qubits: item.qubits, language: format === "dna" ? "dna-lang" : "openqasm", source: code,
    }, item.id)
  }, [loadLocalCircuit])

  const runCompileOnly = () => {
    const started = performance.now()
    const compiled = compileSource(source)
    const durationMs = Math.max(1, Math.round(performance.now() - started))
    setTerminalLabel(`osiris compile ${activeCircuit.filename}`)
    if (!compiled.ok) {
      setTerminalChunks([
        { stream: "stdout", text: `\x1b[36m${BROWSER_ENGINE_LABEL} · compile ${activeCircuit.filename}\x1b[0m\n`, seq: 1 },
        { stream: "stderr", text: `${compiled.diagnostics.map((d) => `Line ${d.line}: ${d.message}`).join("\n")}\n`, seq: 2 },
      ])
      setTerminalCompletion({ exitCode: 1, durationMs, artifactSha256: compiled.sourceSha256 })
      setCenterTab("terminal")
      return
    }
    setTerminalChunks([
      {
        stream: "stdout",
        text: [
          `\x1b[36m${BROWSER_ENGINE_LABEL} · compile ${activeCircuit.filename} --target openqasm3\x1b[0m`,
          `\x1b[32m[ok]\x1b[0m Lowered to OpenQASM 3.0 (${compiled.numQubits}q, depth=${compiled.metrics.depth}, 2Q=${compiled.metrics.twoQubitGates})`,
          compiled.openqasm3,
          "",
        ].join("\n"),
        seq: 1,
      },
    ])
    setTerminalCompletion({ exitCode: 0, durationMs, artifactSha256: compiled.qasmSha256 })
    setCenterTab("terminal")
  }

  const handleExportQasm = () => {
    const compiled = compileSource(source)
    if (!compiled.ok) {
      runCompileOnly()
      return
    }
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(compiled.openqasm3).catch(() => {})
    }
    const blob = new Blob([compiled.openqasm3], { type: "text/plain;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `${activeCircuit.id}.qasm`
    a.click()
    URL.revokeObjectURL(url)
    setQasmCopied(true)
    window.setTimeout(() => setQasmCopied(false), 1800)
  }

  const loadCloudWorkspace = useCallback(
    async (wantedProjectId?: string | null) => {
      try {
        const res = await fetch("/api/osiris/projects", { cache: "no-store" })
        if (!res.ok) return
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean
          orgId?: string
          workspaceId?: string | null
          projects?: CloudProjectItem[]
        } | null
        if (!data?.ok) return
        if (data.orgId) setOrgId(data.orgId)
        if (data.workspaceId) setWorkspaceId(data.workspaceId)
        const list = Array.isArray(data.projects) ? data.projects : []
        setCloudProjects(list)
        if (wantedProjectId) {
          const found = list.find((p) => p.id === wantedProjectId)
          if (found && typeof found.sourceCode === "string" && untouchedInitialBuffer.current && !linkedProjectOpened.current) {
            linkedProjectOpened.current = true
            const filename = projectFilename(found.name, found.language)
            setActiveCloudProjectId(found.id)
            setActiveCloudRevision(found.revision)
            setActiveCircuit({
              id: found.id,
              filename,
              title: found.name,
              subtitle: "Saved cloud circuit",
              qubits: compileSource(found.sourceCode).numQubits || 2,
              language: found.language === "openqasm3" ? "openqasm" : "dna-lang",
              source: found.sourceCode,
            })
            setSource(found.sourceCode)
            setSavedSource(found.sourceCode)
            runSimulation(found.sourceCode, filename, 1024, "ideal")
          }
        }
      } catch {
        /* non-fatal */
      }
    },
    [runSimulation],
  )

  const syncCircuitToProject = useCallback((proj: CloudProjectItem) => {
    setActiveCloudProjectId(proj.id)
    setActiveCloudRevision(proj.revision)
    setActiveCircuit((prev) => ({
      ...prev,
      id: proj.id,
      title: proj.name,
      filename: projectFilename(proj.name, proj.language),
      language: proj.language === "openqasm3" ? "openqasm" : "dna-lang",
    }))
  }, [])

  const handleSaveToWorkspace = useCallback(async (saveAsCopy = false) => {
    if (!isSignedIn || savingCloud) return
    if (pendingFork.current) {
      setCloudWriteIssue({ file: activeCircuit, error: "Fork save in progress. Save your edits once it finishes.", conflict: false })
      return
    }
    setSavingCloud(true)
    setSaveBanner(null)
    setCloudWriteIssue(null)
    const openQasm = source.trim() ? /^\s*OPENQASM/im.test(source) : activeCircuit.language === "openqasm"
    const language = openQasm ? "openqasm3" : "dnalang"
    try {
      if (activeCloudProjectId && !saveAsCopy) {
        const data = await writeCloudProject({
          method: "PATCH",
          body: { projectId: activeCloudProjectId, expectedRevision: activeCloudRevision, language, sourceCode: source },
        })
        if (!data.ok) {
          setCloudWriteIssue({ file: activeCircuit, error: data.error, conflict: data.conflict })
          return
        }
        setCloudProjects((prev) => [data.project, ...prev.filter((p) => p.id !== data.project.id)])
        setSavedSource(source)
        // The file name follows the language just saved (a starter's .qasm must not label DNA-Lang source).
        syncCircuitToProject(data.project)
        setSaveBanner(data.compatibilitySync === "pending" ? "Saved · sync pending" : "Saved")
      } else {
        const destination = saveAsCopy ? resolveRunWorkspace(cloudProjects, activeCloudProjectId, workspaceId) : workspaceId
        if (saveAsCopy && !destination) {
          setCloudWriteIssue({ file: activeCircuit, error: "Could not verify the original workspace. Edits kept.", conflict: true })
          return
        }
        const data = await writeCloudProject({
          method: "POST",
          body: {
            ...(orgId ? { orgId } : {}),
            ...(destination ? { workspaceId: destination } : {}),
            name: saveAsCopy ? activeCircuit.title.slice(0, 153) + " (copy)" : activeCircuit.title,
            description: activeCircuit.subtitle,
            language,
            sourceCode: source,
          },
        })
        if (!data.ok) {
          setCloudWriteIssue({ file: activeCircuit, error: data.error, conflict: saveAsCopy })
          return
        }
        setCloudProjects((prev) => [data.project, ...prev.filter((p) => p.id !== data.project.id)])
        setSavedSource(source)
        syncCircuitToProject(data.project)
        setSaveBanner(data.compatibilitySync === "pending" ? "Saved · sync pending" : "Saved to workspace")
      }
      window.setTimeout(() => setSaveBanner(null), 2200)
    } finally {
      setSavingCloud(false)
    }
  }, [isSignedIn, savingCloud, source, activeCloudProjectId, activeCloudRevision, cloudProjects, orgId, workspaceId, activeCircuit, syncCircuitToProject])

  // A Studio transfer is a one-time copy. Give edited files the same protection
  // when changing starters or projects as when opening a research record.
  const researchImportBusy = savingCloud || workerRunning
  const editorState = { source, savedSource, initialSource: activeCircuit.source, busy: researchImportBusy }
  const replacePrompt = (filename: string) => () => window.confirm(`Replace your unsaved editor changes with ${filename}?`)
  const compiledPreview = useMemo(() => compileSource(source), [source])
  const selectedResearch = researchCase(activeCircuit.id)
  const isResultStale =
    !lastRunSnapshot ||
    lastRunSnapshot.filename !== activeCircuit.filename ||
    lastRunSnapshot.source !== source ||
    lastRunSnapshot.shots !== shots ||
    lastRunSnapshot.seed !== seed ||
    lastRunSnapshot.noiseKey !== noiseKey

  const studio = useStudioProject({
    source, activeCircuit, identity, busy: researchImportBusy,
    canReplace: name => allowResearchImport(editorState, replacePrompt(name)),
    openFile: (file, isCircuit) => {
      untouchedInitialBuffer.current = false
      const qubits = isCircuit ? compileSource(file.source).numQubits : 0
      loadLocalCircuit({ ...file, qubits }, null, false)
    },
    trace: !isResultStale && simResult?.ok && compiledPreview.ok && !selectedResearch
      ? { evidence: "[SIM]", file: activeCircuit.filename, sourceSha256: compiledPreview.sourceSha256,
          shots, counts: simResult.counts, seed, noiseKey }
      : null,
  })
  const { openCapture } = studio
  const canOpenResearch = (filename: string, confirmReplace = replacePrompt(filename)) => {
    if (studio.busy) return false
    if (studio.active) return !studio.dirty || confirmReplace()
    return allowResearchImport(editorState, confirmReplace)
  }
  useEffect(() => {
    if (activeCircuit !== STARTER_CIRCUITS[0] || source !== activeCircuit.source || studio.active) untouchedInitialBuffer.current = false
  }, [activeCircuit, source, studio.active])
  const dirty = studio.active ? studio.dirty : source !== (savedSource ?? activeCircuit.source)
  const confirmLeave = useCallback(() => !dirty || window.confirm("Leave the Workbench and discard unsaved changes?"), [dirty])
  useEffect(() => {
    if (!dirty) return
    // Next.js Link and the palette can leave the Workbench without beforeunload.
    const guardLink = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null
      if (!(link instanceof HTMLAnchorElement) || link.hasAttribute("download") || (link.target && link.target !== "_self")) return
      if (link.origin === location.origin && link.pathname !== location.pathname && !confirmLeave()) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const protect = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true }
    window.addEventListener("beforeunload", protect)
    document.addEventListener("click", guardLink, true)
    return () => {
      window.removeEventListener("beforeunload", protect)
      document.removeEventListener("click", guardLink, true)
    }
  }, [dirty, confirmLeave])
  const currentSource = useRef(source)
  useEffect(() => { currentSource.current = source }, [source])

  const handleCreateNewCircuit = async () => {
    if (!isSignedIn || !canOpenResearch("a new circuit")) return
    const index = cloudProjects.length + 1
    const defaultName = `Quantum Circuit ${index}`
    setSavingCloud(true)
    setCloudWriteIssue(null)
    try {
      const data = await writeCloudProject({
        method: "POST",
        body: {
          ...(orgId ? { orgId } : {}),
          ...(workspaceId ? { workspaceId } : {}),
          name: defaultName,
          description: "Custom workspace circuit",
          language: "openqasm3",
          sourceCode: STARTER_CIRCUITS[3].source,
        },
      })
      if (!data.ok) {
        setCloudWriteIssue({ file: activeCircuit, error: data.error, conflict: false })
        return
      }
      setCloudProjects((prev) => [data.project, ...prev])
      // Keep any edits made while the project was being created.
      if (currentSource.current === source) selectCloudProject(data.project)
    } finally {
      setSavingCloud(false)
    }
  }

  /**
   * Runs the SAVED revision of the active cloud project on the osiris-cli worker. The server reads the project
   * row at submission, hashes it and delivers those bytes; the worker re-hashes before running. Unsaved edits
   * are refused here rather than silently saved or ignored.
   */
  const runOnWorker = async () => {
    if (!isSignedIn || !activeCloudProjectId || workerRunning) return
    const filename = activeCircuit.filename
    setCenterTab("terminal")
    setTerminalLabel(`worker sim ${filename}`)
    if (savedSource === null || source !== savedSource) {
      setTerminalChunks([{ stream: "stderr", text: "Unsaved changes: save first. The worker runs the saved revision of this project, not the editor buffer.\n", seq: 1 }])
      setTerminalCompletion(null)
      return
    }
    if (compileSource(savedSource).schedule) {
      setTerminalChunks([{ stream: "stderr", text: "This schedule is available in local simulation only. Export OpenQASM to preserve waits and barriers.", seq: 1 }])
      setTerminalCompletion(null)
      return
    }
    setWorkerRunning(true)
    const started = performance.now()
    // The hash of the revision this editor saved or loaded; the server refuses if the stored project differs.
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(savedSource))
    const expectedInputSha256 = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
    const runId = crypto.randomUUID()
    setTerminalChunks([{ stream: "stdout", text: `\x1b[36m[submit] ${filename} (saved revision of project ${activeCloudProjectId}) → osiris-cli worker\x1b[0m\n`, seq: 1 }])
    try {
      const res = await fetch("/api/osiris/cli", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          orgId,
          workspaceId,
          projectId: activeCloudProjectId,
          runId,
          expectedInputSha256,
          command: { cmd: "sim", file: filename, shots, noiseModel: WORKER_NOISE[noiseKey], seed: 20261121 },
        }),
      })
      const body = (await res.json().catch(() => null)) as {
        runId?: string
        stdout?: string
        stderr?: string
        exitCode?: number
        durationMs?: number
        artifactSha256?: string
        inputSha256?: string
        evidenceClass?: string
        executionStatus?: string
        replayed?: boolean
        savedInputSha256?: string
        error?: string
        error_code?: string
      } | null
      const chunks: LiveChunk[] = [{ stream: "stdout", text: `\x1b[36m[submit] ${filename} → osiris-cli worker\x1b[0m\n`, seq: 1 }]
      if (body?.stdout) chunks.push({ stream: "stdout", text: body.stdout, seq: 2 })
      if (body?.stderr) chunks.push({ stream: "stderr", text: body.stderr, seq: 3 })
      if (!body?.stdout && !body?.stderr) {
        chunks.push({ stream: "stderr", text: `${body?.error ?? `Run request failed (HTTP ${res.status})`}${body?.error_code ? ` [${body.error_code}]` : ""}\n`, seq: 3 })
      }
      chunks.push({
        stream: "stdout",
        text: `[run] ${body?.runId ?? runId} · status=${body?.executionStatus ?? (res.ok ? "completed" : "refused")}${body?.replayed ? " (stored result, not re-run)" : ""} · evidence=${body?.evidenceClass ?? "none"} · input sha256=${body?.inputSha256 ?? "n/a"} (expected ${expectedInputSha256.slice(0, 12)}…)\n`,
        seq: 4,
      })
      setTerminalChunks(chunks)
      setTerminalCompletion({
        exitCode: typeof body?.exitCode === "number" ? body.exitCode : -1,
        durationMs: body?.durationMs ?? Math.round(performance.now() - started),
        artifactSha256: body?.artifactSha256 ?? "",
      })
    } catch (err) {
      setTerminalChunks([{ stream: "stderr", text: `Lost contact with the IDE server (${err instanceof Error ? err.message : "network error"}). Execution status unknown: check run ${runId} in run history before retrying.\n`, seq: 1 }])
      setTerminalCompletion(null)
    } finally {
      setWorkerRunning(false)
    }
  }

  const selectCloudProject = (proj: CloudProjectItem) => {
    studio.close()
    const filename = projectFilename(proj.name, proj.language)
    const nextCode = proj.sourceCode
    setActiveCloudProjectId(proj.id)
    setActiveCloudRevision(proj.revision)
    setCloudWriteIssue(null)
    setActiveCircuit({
      id: proj.id,
      filename,
      title: proj.name,
      subtitle: "Saved cloud circuit",
      qubits: compileSource(nextCode).numQubits || 2,
      language: proj.language === "openqasm3" ? "openqasm" : "dna-lang",
      source: nextCode,
    })
    setSource(nextCode)
    setSavedSource(proj.sourceCode ?? null)
    setActiveSourceLine(null)
    setActiveLineRange(null)
    setDiffComparisonQasm(null)
    runSimulation(nextCode, filename, shots, noiseKey)
    setMobilePane("editor")
  }

  // CLS guard: app/layout.tsx sets pre-paint hints on <html> from localStorage and the auth
  // cookie so the prerendered "How it works" panel / signed-out banner are hidden before first
  // paint. Once React's own drawer + auth state has committed, drop the hints so React owns it.
  useEffect(() => {
    if (!drawerHydrated || isSignedIn === null) return
    clearPrepaintHints(document.documentElement)
  }, [drawerHydrated, isSignedIn])

  // Hydrate onboarding preference, URL params, auth state, and initial circuit preview
  useEffect(() => {
    let cancelled = false
    warmSimWorker()
    const params = new URLSearchParams(window.location.search)
    const captures = params.getAll("capture")
    // Even an invalid capture must block asynchronous cloud loads for this navigation.
    const wantedProject = captures.length ? null : params.get("project")
    const wantedTemplate = params.get("template")

    queueMicrotask(() => {
      if (cancelled) return
      const storage = preferenceStorage()
      const initialDrawer = readDrawerState(storage, "collapsed")
      setDrawerState(initialDrawer)
      setEditorHeight(readEditorHeight(storage))
      setDrawerHydrated(true)

      if (captures.length) {
        window.history.replaceState(null, "", window.location.pathname)
        // Burn a single-use key even when a conflicting link blocks its import.
        const item = captures.length === 1 ? takeStudioCircuit(captures[0]) : null
        if (captures.length !== 1 || ["project", "template", "research", "tau"].some((key) => params.has(key))) {
          setCaptureIssue("Conflicting circuit links. Open one transfer at a time.")
          return
        }
        if (!item) {
          setCaptureIssue("Studio transfer unavailable or expired. Use Capture or Import to reopen the original.")
          return
        }
        const compiled = compileSource(item.code)
        if (!compiled.ok) {
          setCaptureIssue("This file did not compile in the workbench. Use Import to review the original.")
          return
        }
        // The lookup key is transient and must never become a template ID in a receipt.
        loadLocalCircuit({
          id: "studio-" + compiled.sourceSha256.slice(0, 12),
          filename: item.filename,
          title: item.filename.replace(/\.(dna|qasm)$/, ""),
          source: item.code,
          subtitle: "HORUS Studio draft",
          qubits: compiled.numQubits,
          language: compiled.language,
        }, null)
        return
      }

      if (params.get("studio") === "1" && !["project","template","research","tau"].some(key => params.has(key))) {
        openCapture()
        params.delete("studio")
        window.history.replaceState(window.history.state, "", window.location.pathname +
          (params.size ? "?" + params.toString() : "") + window.location.hash)
      }
      if (params.has("research")) {
        const selected = researchSelection(params)
        if (selected) loadResearch(selected.item, selected.format)
        else setSaveBanner("Unknown or conflicting research selection. No research circuit was loaded.")
        return
      }
      const researchFile = tauEditorFile(params)
      if (researchFile) {
        setActiveCircuit(researchFile)
        setSource(researchFile.source)
        runSimulation(researchFile.source, researchFile.filename, 1024, "ideal")
        return
      }

      if (wantedTemplate) {
        const pkg = BUILTIN_MARKETPLACE_PACKAGES.find((p) => p.slug === wantedTemplate)
        if (pkg) {
          const ext = pkg.language === "openqasm3" ? "qasm" : "dna"
          const fname = `${pkg.slug.replace(/[^a-z0-9_-]/gi, "_")}.${ext}`
          setActiveCircuit({
            id: pkg.id,
            filename: fname,
            title: pkg.name,
            subtitle: pkg.category,
            qubits: compileSource(pkg.source_code).numQubits || 2,
            language: pkg.language === "openqasm3" ? "openqasm" : "dna-lang",
            source: pkg.source_code,
          })
          setSource(pkg.source_code)
          runSimulation(pkg.source_code, fname, 1024, "ideal")
          return
        }
      }

      runSimulation(STARTER_CIRCUITS[0].source, STARTER_CIRCUITS[0].filename, 1024, "ideal")
    })

    const client = getOsirisRealtimeClient()
    if (!client) {
      queueMicrotask(() => {
        if (!cancelled) setIsSignedIn(false)
      })
      return () => {
        cancelled = true
      }
    }

    void client.auth
      .getUser()
      .then(({ data }) => {
        if (cancelled) return
        const authed = Boolean(data.user)
        setOwnerId(data.user?.id ?? null)
        setIsSignedIn(authed)
        if (authed) {
          void loadCloudWorkspace(wantedProject)
        }
      })
      .catch(() => {
        if (!cancelled) setIsSignedIn(false)
      })

    const { data: sub } = client.auth.onAuthStateChange((_ev, session) => {
      if (cancelled) return
      const authed = Boolean(session?.user)
      setOwnerId(session?.user.id ?? null)
      setIsSignedIn(authed)
      if (authed) {
        void loadCloudWorkspace(wantedProject)
      } else {
        setOrgId("")
        setWorkspaceId("")
        setCloudProjects([])
        setActiveCloudProjectId(null)
        setActiveCloudRevision(undefined)
        setCloudWriteIssue(null)
        setSavedSource(null)
      }
    })

    return () => {
      cancelled = true
      sub.subscription.unsubscribe()
    }
  }, [runSimulation, loadCloudWorkspace, loadResearch, loadLocalCircuit, openCapture])

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)")
    const foldMq = window.matchMedia("(min-width: 768px) and (max-width: 1023px)")
    const sync = () => {
      setIsDesktopLg(mq.matches)
      setIsFoldableMd(foldMq.matches)
      if (!foldMq.matches) setFoldDrawerOpen(false)
    }
    sync()
    mq.addEventListener("change", sync)
    foldMq.addEventListener("change", sync)
    const openPalette = () => setCommandPaletteOpen(true)
    window.addEventListener("osiris:open-command-palette", openPalette)
    return () => {
      mq.removeEventListener("change", sync)
      foldMq.removeEventListener("change", sync)
      window.removeEventListener("osiris:open-command-palette", openPalette)
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") e.preventDefault()
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault()
        if (studio.active || !isSignedIn || identity) studio.save()
        else void handleSaveToWorkspace()
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
        e.preventDefault()
        if (isDesktopLg) setStarterRailOpen((prev) => !prev)
        else if (isFoldableMd) setFoldDrawerOpen((prev) => !prev)
        else setMobilePane((prev) => prev === "files" ? "editor" : "files")
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [isSignedIn, handleSaveToWorkspace, isDesktopLg, isFoldableMd, studio, identity])

  const applyLayoutPreset = useCallback((preset: WorkbenchLayoutPreset) => {
    if (preset === "full_3pane") {
      setStarterRailOpen(true)
      setCopilotOpen(true)
    } else if (preset === "code_focus") {
      setStarterRailOpen(false)
      setCopilotOpen(false)
      setCenterTab("visualizer")
      setMobilePane("editor")
    } else if (preset === "matrix_compare") {
      setStarterRailOpen(false)
      setCopilotOpen(true)
      setCenterTab("benchmarks")
      setMobilePane("matrix")
    }
  }, [])

  const toggleDrawer = () => {
    const next: DrawerState = drawerState === "open" ? "collapsed" : "open"
    setDrawerState(next)
    writeDrawerState(preferenceStorage(), next)
  }

  const closeDrawer = () => {
    setDrawerState("collapsed")
    writeDrawerState(preferenceStorage(), "collapsed")
  }

  const selectStarter = (item: StarterCircuitFile, confirmReplace = replacePrompt(item.filename)) => {
    if (!canOpenResearch(item.filename, confirmReplace)) return
    studio.close()
    setActiveCloudProjectId(null)
    setActiveCloudRevision(undefined)
    setCloudWriteIssue(null)
    setSavedSource(null)
    setActiveCircuit(item)
    setSource(item.source)
    setExternalPrompt(null)
    setActiveSourceLine(null)
    setActiveLineRange(null)
    setDiffComparisonQasm(null)
    setFoldDrawerOpen(false)
    if (item.id === BLUEQUBIT_EXAMPLE.id || item.id === "horus-capture") {
      setShots(4096)
      setNoiseKey("ideal")
      setExecutionTier("tier1_browser")
      setHardwareRequested(false)
      runSimulation(item.source, item.filename, 4096, "ideal", undefined, seed, item.id)
    } else {
      runSimulation(item.source, item.filename, shots, noiseKey, undefined, seed, item.id)
    }
    setMobilePane("editor")
  }

  const tierDecision = useMemo(
    () =>
      classifyExecutionTier(source, {
        filename: activeCircuit.filename,
        shots,
        seed,
        noiseProfile: WORKER_NOISE[noiseKey],
        deepQecCliChecked: deepQecRequested,
        hardwareTrueChecked: hardwareRequested,
      }),
    [source, activeCircuit.filename, shots, seed, noiseKey, deepQecRequested, hardwareRequested],
  )

  const workbenchContext = useMemo(
    () =>
      buildWorkbenchContextSnapshot({
        activeFile: activeCircuit.filename,
        activeSource: source,
        compiled: compiledPreview,
        simResult,
        receiptSha256: receiptBundle?.receipt.receipt_sha256 ?? null,
        isResultStale,
        noiseModel: WORKER_NOISE[noiseKey],
        shots,
        seed,
        deepQecRequested,
        hardwareRequested,
      }),
    [
      activeCircuit.filename,
      source,
      compiledPreview,
      simResult,
      receiptBundle,
      isResultStale,
      noiseKey,
      shots,
      seed,
      deepQecRequested,
      hardwareRequested,
    ],
  )

  const handleIncludeCurrentReceiptInLedger = useCallback(() => {
    if (!receiptBundle) return
    const ledger = sessionLedger
    const { proof } = ledger.includeReceipt(receiptBundle.receipt, {
      requestId: receiptBundle.receipt.receipt_id,
      idempotencyKey: `include-${receiptBundle.receipt.receipt_sha256}`,
    })
    setReceiptBundle((prev) =>
      prev
        ? {
            ...prev,
            receipt: {
              ...prev.receipt,
              ledger_proof: proof,
            },
          }
        : null,
    )
    setLedgerVersion((v) => v + 1)
  }, [receiptBundle, sessionLedger])

  const handleApplyFrontierCandidate = useCallback(
    (candidateDna: string, summary: string) => {
      collapseOnFirstInteraction()
      setSource(candidateDna)
      runSimulation(candidateDna, activeCircuit.filename, shots, noiseKey, summary, seed, activeCircuit.id)
    },
    [collapseOnFirstInteraction, runSimulation, activeCircuit.filename, activeCircuit.id, shots, noiseKey, seed],
  )

  const handleMintFrontierCandidateReceipt = useCallback(
    (candidate: FrontierEvaluatedCandidate): MintedCandidateReceiptSummary | null => {
      const minted = mintFrontierCandidateReceiptBundle(candidate, { shots, seed })
      if (!minted) return null
      const ledger = sessionLedger
      const reqKey = `frontier-${candidate.genome.genomeId}-${minted.receipt.receipt_sha256.slice(0, 12)}`
      const reqSha = sha256Hex(`${minted.receipt.source_sha256}:${minted.receipt.qasm_sha256}:${shots}:${seed}`)
      ledger.recordExecutionIntent({
        requestId: reqKey,
        idempotencyKey: reqKey,
        requestSha256: reqSha,
        sourceSha256: minted.receipt.source_sha256,
        qasmSha256: minted.receipt.qasm_sha256,
        target: "browser-frontier-discovery-ts",
        hardware: false,
      })
      ledger.recordAuthDisposition({
        requestId: reqKey,
        idempotencyKey: reqKey,
        allowed: true,
        scope: "local:sim-only",
        signerStatus: "UNSIGNED",
        reason: `Frontier candidate ${candidate.genome.genomeId} simulated locally (${candidate.numQubits}Q, hardware=false).`,
      })
      ledger.recordExecutionStart({
        requestId: reqKey,
        idempotencyKey: reqKey,
        executor: "dna-lang-ts-statevector",
        executionMode: "ui-thread-ts",
      })
      ledger.recordTerminalOutcome({
        requestId: reqKey,
        idempotencyKey: reqKey,
        status: "COMPLETED",
        outputSha256: minted.receipt.output_sha256,
        errorCode: null,
      })
      const { proof } = ledger.includeReceipt(minted.receipt, {
        requestId: reqKey,
        idempotencyKey: reqKey,
      })
      const includedBundle: EvidenceReceiptBundleV2 = {
        ...minted,
        receipt: {
          ...minted.receipt,
          ledger_proof: proof,
        },
      }
      setReceiptBundle(includedBundle)
      setLedgerVersion((v) => v + 1)
      return {
        receiptId: includedBundle.receipt.receipt_id,
        receiptSha256: includedBundle.receipt.receipt_sha256,
        genomeId: candidate.genome.genomeId,
        ledgerIncluded: true,
      }
    },
    [shots, seed, sessionLedger],
  )

  useEffect(() => {
    if (!cliMenuOpen) return
    const handlePointerDown = (e: MouseEvent) => {
      if (cliMenuRef.current && !cliMenuRef.current.contains(e.target as Node)) {
        setCliMenuOpen(false)
      }
    }
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCliMenuOpen(false)
    }
    window.addEventListener("mousedown", handlePointerDown)
    window.addEventListener("keydown", handleEscape)
    return () => {
      window.removeEventListener("mousedown", handlePointerDown)
      window.removeEventListener("keydown", handleEscape)
    }
  }, [cliMenuOpen])

  const effectiveEditorHeight = useMemo(() => {
    const base = editorHeight ?? EDITOR_DEFAULT_HEIGHT
    if (!editorMaximized) return base
    const expandedTarget = EDITOR_PADDING_PX + EDITOR_LINE_PX * 30
    return base >= expandedTarget ? EDITOR_MAX_HEIGHT : expandedTarget
  }, [editorHeight, editorMaximized])

  const commitEditorHeight = useCallback((nextPx: number) => {
    const clamped = clampEditorHeight(nextPx)
    setEditorMaximized(false)
    setEditorHeight(clamped)
    writeEditorHeight(preferenceStorage(), clamped)
  }, [])

  const handleToggleMaximizeEditor = useCallback(() => {
    collapseOnFirstInteraction()
    setEditorMaximized((prev) => {
      if (!prev) {
        preMaximizeHeightRef.current = editorHeight ?? EDITOR_DEFAULT_HEIGHT
        return true
      }
      setEditorHeight(preMaximizeHeightRef.current)
      return false
    })
  }, [collapseOnFirstInteraction, editorHeight])

  const handleSplitterPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault()
      collapseOnFirstInteraction()
      const startY = e.clientY
      const startHeight = effectiveEditorHeight
      let latest = startHeight

      const onMove = (ev: PointerEvent) => {
        latest = clampEditorHeight(startHeight + (ev.clientY - startY))
        setEditorMaximized(false)
        setEditorHeight(latest)
      }
      const onUp = () => {
        window.removeEventListener("pointermove", onMove)
        window.removeEventListener("pointerup", onUp)
        writeEditorHeight(preferenceStorage(), latest)
      }
      window.addEventListener("pointermove", onMove)
      window.addEventListener("pointerup", onUp)
    },
    [collapseOnFirstInteraction, effectiveEditorHeight],
  )

  const preflightReport = useMemo(
    () =>
      computePreflightReadiness(source, {
        shots,
        filename: activeCircuit.filename,
      }),
    [source, shots, activeCircuit.filename],
  )

  const handleRunPreflightCheck = useCallback(() => {
    collapseOnFirstInteraction()
    const started = performance.now()
    const report = computePreflightReadiness(source, { shots, filename: activeCircuit.filename })
    const durationMs = Math.max(1, Math.round(performance.now() - started))
    setTerminalLabel(`osiris preflight ${activeCircuit.filename} --shots ${shots}`)
    if (!report.ok) {
      setTerminalChunks([
        {
          stream: "stderr",
          text: `[preflight] ISA check failed for ${activeCircuit.filename}:\n${report.isaCheck.detail}\n`,
          seq: 1,
        },
      ])
      setTerminalCompletion({ exitCode: 1, durationMs, artifactSha256: report.sourceSha256 })
      return
    }
    const summaryLines = [
      `\x1b[36m${BROWSER_ENGINE_LABEL} · preflight ${activeCircuit.filename} --shots ${shots}\x1b[0m`,
      `\x1b[32m[isa]\x1b[0m ${report.isaCheck.detail}`,
      `[routing] Heron r2 Heavy-Hex: ${report.routingCheck.heronSwaps ?? "n/a"} SWAPs → ${report.routingCheck.heronNative2Q ?? "n/a"} native 2Q (est. process survival ${report.routingCheck.heronProcessFidelity !== null ? `${(report.routingCheck.heronProcessFidelity * 100).toFixed(1)}%` : "n/a"})`,
      `[routing] QCCD Trapped-Ion (offline model): 0 SWAPs → ${report.routingCheck.qccdNative2Q} native 2Q (est. process survival ${(report.routingCheck.qccdProcessFidelity * 100).toFixed(1)}%)`,
      `[cost] ${report.costEstimate.evidenceLabel} · offline QCCD model ~${report.costEstimate.qccdHqc} HQC ($${report.costEstimate.qccdEstimatedUsd.toFixed(2)}) · Heron r2 ~$${report.costEstimate.heronEstimatedUsd.toFixed(2)}`,
      report.routingCheck.inflationWarning ? `\x1b[33m[warning] ${report.routingCheck.inflationWarning}\x1b[0m` : null,
      `[sha256] source=${report.sourceSha256}`,
      "",
    ]
      .filter(Boolean)
      .join("\n")
    setTerminalChunks([{ stream: "stdout", text: summaryLines, seq: 1 }])
    setTerminalCompletion({
      exitCode: 0,
      durationMs,
      artifactSha256: report.qasmSha256 ?? report.sourceSha256,
    })
  }, [collapseOnFirstInteraction, source, shots, activeCircuit.filename])

  const handleOpenPassInDiffLens = useCallback(
    (payload: PassSearchActionPayload) => {
      collapseOnFirstInteraction()
      setDiffComparisonQasm({
        qasm: payload.qasm,
        label: `Optimized OpenQASM 3.0 (${payload.passes.join(" → ") || "identity"})`,
        passes: payload.passes,
        depthBefore: payload.depthBefore,
        depthAfter: payload.depthAfter,
      })
      setDiffViewOpen(true)
    },
    [collapseOnFirstInteraction],
  )

  const handleForkOptimizedQasm = (
    (payload: { qasm: string; passes: string[]; depthBefore: number; depthAfter: number }) => {
      collapseOnFirstInteraction()
      const baseStem = activeCircuit.filename.replace(/\.(dna|qasm)$/i, "")
      const passDesc = payload.passes.length ? payload.passes.join(" -> ") : "identity"
      const forkedSource = `// Forked from ${activeCircuit.filename} via seeded pass search [${passDesc}] (depth ${payload.depthBefore} -> ${payload.depthAfter})\n${payload.qasm.trim()}\n`
      const forkHash = sha256Hex(forkedSource).slice(0, 8)
      const forkedFilename = `${baseStem}_opt_d${payload.depthAfter}.qasm`
      const forkedTitle = `${activeCircuit.title.replace(/\s*\(Fork\)\s*$/i, "")} (Opt d=${payload.depthAfter}) (Fork)`
      const compiledFork = compileSource(forkedSource)
      const forkItem: StarterCircuitFile = {
        id: `fork-${forkHash}`,
        filename: forkedFilename,
        title: forkedTitle,
        subtitle: `${payload.passes.join(" → ") || "optimized"} · depth ${payload.depthBefore}→${payload.depthAfter}`,
        qubits: compiledFork.ok ? compiledFork.numQubits : activeCircuit.qubits,
        language: "openqasm",
        source: forkedSource,
      }
      if (!canOpenResearch(forkedFilename)) return
      const localProject = studio.active
      studio.close()
      setSessionForks((prev) => [forkItem, ...prev.filter((item) => item.id !== forkItem.id)])
      setActiveCloudProjectId(null)
      setActiveCloudRevision(undefined)
      setCloudWriteIssue(null)
      setSavedSource(null)
      setActiveCircuit(forkItem)
      setSource(forkedSource)
      setActiveSourceLine(null)
      setActiveLineRange(null)
      setDiffComparisonQasm(null)
      setSaveBanner(`Forked ${forkedFilename}`)
      window.setTimeout(() => setSaveBanner(null), 2400)
      runSimulation(
        forkedSource,
        forkedFilename,
        shots,
        noiseKey,
        `Forked optimized OpenQASM 3.0 (depth ${payload.depthBefore} → ${payload.depthAfter})`,
        seed,
        forkItem.id,
      )

      if (!localProject && isSignedIn) {
        const pending = { file: forkItem, scope: accountScope }
        pendingFork.current = pending
        void writeCloudProject({
          method: "POST",
          body: {
            ...(orgId ? { orgId } : {}),
            ...(workspaceId ? { workspaceId } : {}),
            name: forkedTitle,
            description: forkItem.subtitle,
            language: "openqasm3",
            sourceCode: forkedSource,
          },
        }).then((data) => {
          if (pendingFork.current !== pending) return
          pendingFork.current = null
          if (!data.ok) {
            setCloudWriteIssue({ file: forkItem, error: data.error, conflict: false })
            return
          }
          setCloudProjects((prev) => [data.project, ...prev.filter((p) => p.id !== data.project.id)])
          setCloudWriteIssue(null)
          setActiveCloudProjectId(data.project.id)
          setActiveCloudRevision(data.project.revision)
          setSavedSource(forkedSource)
        })
      }
    }
  )

  const optimizedPreview = useMemo(
    () => (compiledPreview.ok && circuitView === "ir" ? optimizedIr(compiledPreview.gates) : null),
    [compiledPreview, circuitView],
  )

  const disambiguatedCloud = useMemo(
    () =>
      disambiguateCloudProjects(cloudProjects, {
        activeProjectId: activeCloudProjectId,
        collapseIdentical: !showAllCloudDuplicates,
      }),
    [cloudProjects, activeCloudProjectId, showAllCloudDuplicates],
  )

  const starterRailContent = (
    <aside
      aria-label="Starter templates and workspace files"
      className="h-full min-w-0 overflow-y-auto overflow-x-hidden rounded-xl border border-[#1a2436] bg-[#0b0f18] p-3 space-y-2.5"
    >
      <StudioExplorer studio={studio} />
      {isSignedIn && (
        <div className="space-y-1.5 border-b border-[#1a2436] pb-2.5" data-testid="cloud-workspace-section">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
            <span className="whitespace-nowrap text-[11px] font-mono uppercase tracking-wider text-emerald-300">Cloud workspace</span>
            <div className="flex shrink-0 items-center gap-1">
              {(disambiguatedCloud.collapsedDuplicateCount > 0 || showAllCloudDuplicates) && (
                <button
                  type="button"
                  data-testid="toggle-cloud-duplicates-btn"
                  onClick={() => setShowAllCloudDuplicates((prev) => !prev)}
                  title="Exact content-hash duplicates are collapsed non-destructively by default"
                  className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[9px] text-slate-300 hover:border-emerald-500/40 hover:text-emerald-200"
                >
                  {showAllCloudDuplicates
                    ? "Collapse identical"
                    : `+${disambiguatedCloud.collapsedDuplicateCount} identical`}
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleCreateNewCircuit()}
                disabled={researchImportBusy}
                className="inline-flex items-center gap-0.5 rounded border border-cyan-500/40 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] font-medium text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
              >
                <Plus className="h-3 w-3" />
                New
              </button>
            </div>
          </div>
          {cloudProjects.length === 0 ? (
            <p className="text-[11px] text-slate-400">
              Click <strong>Save</strong> in the toolbar to store any circuit in your workspace.
            </p>
          ) : (
            <ul className="space-y-1 max-h-48 overflow-y-auto overflow-x-hidden pr-0.5">
              {disambiguatedCloud.items.map((item) => {
                const proj = item.project
                const selected =
                  activeCloudProjectId === proj.id ||
                  (activeCloudProjectId !== null && item.collapsedIds.includes(activeCloudProjectId))
                return (
                  <li key={proj.id}>
                    <button
                      type="button"
                      disabled={researchImportBusy}
                      onClick={() => {
                        if (canOpenResearch(proj.name)) selectCloudProject(proj)
                      }}
                      title={`${item.cleanTitle}${item.isFork ? " (Fork)" : ""} · ${item.hashBadge} · ${item.relativeTime}`}
                      className={`w-full rounded-lg border px-2.5 py-1.5 text-left transition ${
                        selected
                          ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-100"
                          : "border-transparent bg-[#0f1522]/70 text-slate-300 hover:border-[#223049] hover:text-slate-100"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-medium truncate">{item.cleanTitle}</span>
                        <span className="inline-flex shrink-0 items-center gap-1">
                          {item.isFork && (
                            <span
                              data-testid="cloud-project-fork-badge"
                              className="rounded border border-amber-500/40 bg-amber-500/15 px-1 py-0.2 font-mono text-[9px] font-semibold text-amber-200"
                            >
                              Fork
                            </span>
                          )}
                          <span className="font-mono text-[9px] uppercase text-emerald-300">
                            {proj.language === "openqasm3" ? "QASM" : "DNA"}
                          </span>
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-1 font-mono text-[10px] text-slate-400">
                        <span>
                          {item.hashBadge} · {item.relativeTime}
                        </span>
                        {item.identicalCount > 1 && (
                          <span className="rounded bg-slate-800/90 px-1 text-[9px] text-slate-300">
                            ×{item.identicalCount}
                          </span>
                        )}
                      </div>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}

      {sessionForks.length > 0 && (
        <div className="space-y-1.5 border-b border-[#1a2436] pb-2.5" data-testid="session-forks-section">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-mono uppercase tracking-wider text-amber-300">Workspace Forks</span>
            <GitBranch className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
          </div>
          <ul className="space-y-1">
            {sessionForks.map((fork) => {
              const selected = activeCircuit.id === fork.id
              const forkParsed = disambiguateCloudProjects([
                {
                  id: fork.id,
                  name: fork.title,
                  language: fork.language === "openqasm" ? "openqasm3" : "dnalang",
                  sourceCode: fork.source,
                  updatedAt: "",
                },
              ]).items[0]
              return (
                <li key={fork.id}>
                  <button
                    type="button"
                    onClick={() => selectStarter(fork)}
                    className={`w-full rounded-lg border px-2.5 py-1.5 text-left transition ${
                      selected
                        ? "border-amber-500/45 bg-amber-500/15 text-amber-100"
                        : "border-transparent bg-[#0f1522]/70 text-slate-300 hover:border-[#223049] hover:text-slate-100"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold truncate">{forkParsed.cleanTitle}</span>
                      <span className="inline-flex shrink-0 items-center gap-1">
                        <span className="rounded border border-amber-500/40 bg-amber-500/15 px-1 font-mono text-[9px] text-amber-200">
                          Fork
                        </span>
                        <span className="font-mono text-[10px] text-cyan-300">{fork.qubits}Q</span>
                      </span>
                    </div>
                    <div className="mt-0.5 text-[10px] font-mono text-slate-400 truncate">
                      {forkParsed.hashBadge} · {fork.subtitle}
                    </div>
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      <div className="flex items-center justify-between">
        <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">Starter Circuits</span>
        <FileCode2 className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
      </div>

      <ul className="space-y-1">
        {STARTER_CIRCUITS.map((item) => {
          const selected = activeCircuit.id === item.id
          return (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => selectStarter(item)}
                className={`w-full rounded-lg border px-2.5 py-1.5 text-left transition ${
                  selected
                    ? "border-cyan-500/40 bg-cyan-500/15 text-cyan-100"
                    : "border-transparent bg-[#0f1522]/70 text-slate-300 hover:border-[#223049] hover:text-slate-100"
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold truncate">{item.title}</span>
                  <span className="font-mono text-[10px] text-cyan-300">{item.qubits}Q</span>
                </div>
                <div className="mt-0.5 text-[11px] text-slate-400 truncate">{item.subtitle}</div>
              </button>
            </li>
          )
        })}
      </ul>

      <div className="border-t border-[#1a2436] pt-2 space-y-1 text-xs">
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="flex w-full items-center justify-between rounded-md px-2 py-1 text-slate-300 hover:bg-slate-800/70 hover:text-cyan-200"
        >
          <span className="inline-flex items-center gap-2">
            <Search className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
            <span>Command Palette</span>
          </span>
          <kbd className="rounded border border-slate-700 bg-slate-900 px-1 font-mono text-[10px] text-slate-400">
            ⌘K
          </kbd>
        </button>
        <Link
          href="/mission-control"
          className="flex items-center gap-2 rounded-md px-2 py-1 text-slate-300 hover:bg-slate-800/70 hover:text-cyan-200"
        >
          <ShieldCheck className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
          <span>Council &amp; Tasks</span>
        </Link>
        <Link
          href="/verify"
          className="flex items-center gap-2 rounded-md px-2 py-1 text-slate-300 hover:bg-slate-800/70 hover:text-emerald-200"
        >
          <FileCheck2 className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
          <span>Verify &amp; Ledger</span>
        </Link>
      </div>
    </aside>
  )

  const centerWorkbenchContent = (
    <section
      aria-label="Quantum code editor and simulation workbench"
      className="h-full min-w-0 overflow-x-hidden overflow-y-auto space-y-2 pr-0.5"
    >
      <StudioFileBar studio={studio} compiled={compiledPreview} />
      {!studio.isCircuit ? <StudioTextEditor studio={studio} onChange={setSource} /> : <>
      {/* Editor Card */}
      <div className="rounded-xl border border-[#1a2436] bg-[#0b0f18] overflow-hidden">
        {/* Compact Header Toolbar: File + Active 3-Tier Execution Target Switcher + Dynamic Primary CTA + CLI/Export Menu */}
        <div data-testid="workbench-primary-toolbar" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-[#1a2436] bg-[#0e1422] px-2.5 py-1.5 sm:px-3">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <button
              ref={foldDrawerTriggerRef}
              type="button"
              onClick={() => {
                if (isDesktopLg) setStarterRailOpen((prev) => !prev)
                else setFoldDrawerOpen((prev) => !prev)
              }}
              title={(isDesktopLg ? starterRailOpen : foldDrawerOpen) ? "Collapse Starter Circuits rail (Ctrl+B)" : "Expand Starter Circuits rail (Ctrl+B)"}
              aria-label={(isDesktopLg ? starterRailOpen : foldDrawerOpen) ? "Collapse Starter Circuits rail" : "Expand Starter Circuits rail"}
              aria-expanded={isDesktopLg ? starterRailOpen : foldDrawerOpen}
              className="hidden md:inline-flex items-center justify-center rounded-md border border-[#24324c] bg-[#101828] p-1 text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200"
            >
              {(isDesktopLg ? starterRailOpen : foldDrawerOpen) ? <PanelLeftClose className="h-3.5 w-3.5" /> : <PanelLeftOpen className="h-3.5 w-3.5" />}
            </button>
            <button type="button" data-testid="research-programs-open" aria-haspopup="dialog"
              className="inline-flex min-h-7 items-center gap-1 rounded border border-cyan-800 px-2 text-xs text-cyan-200 hover:bg-cyan-900/40"
              aria-label="Research programs" title="Research programs"
              onClick={() => programsDialog.current?.showModal()}>
              <BookOpen size={14} aria-hidden /> <span className="sr-only">Research programs</span>
            </button>
            <span className="font-mono text-xs font-semibold text-slate-100 truncate">{activeCircuit.filename}</span>
            <span
              data-testid="canonical-execution-class-badge"
              className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                executionTier === "tier3_hardware"
                  ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
                  : executionTier === "tier2_preflight"
                    ? "border-sky-500/40 bg-sky-500/15 text-sky-200"
                    : "border-cyan-500/35 bg-cyan-500/10 text-cyan-200"
              }`}
            >
              {executionTier === "tier3_hardware"
                ? "HARDWARE_DISPATCH_STAGED"
                : executionTier === "tier2_preflight"
                  ? "PREFLIGHT_DRY_RUN"
                  : "CLASSICAL_SIMULATOR"}
            </span>
            <span
              data-testid="sim-executor"
              className="sr-only"
            >
              {simExecutor}
            </span>
            <span className="hidden min-[1800px]:inline-flex"><WorkspacePresenceBar activeFile={activeCircuit.filename} /></span>
            <button
              type="button"
              aria-label="Toggle 3-Way Lens"
              aria-pressed={diffViewOpen}
              data-testid="toggle-diff-view"
              onClick={() => {
                collapseOnFirstInteraction()
                setDiffViewOpen((prev) => !prev)
              }}
              className={`inline-flex items-center gap-1 rounded-md border px-1 py-1 text-xs font-medium transition sm:px-2 ${
                diffViewOpen
                  ? "border-cyan-500/50 bg-cyan-500/20 text-cyan-100"
                  : "border-[#24324c] bg-[#101828] text-slate-200 hover:border-cyan-500/40"
              }`}
            >
              <ArrowLeftRight className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
              <span className="sr-only">3-Way Lens</span>
            </button>

            <button
              type="button"
              aria-pressed={editorMaximized}
              data-testid="toggle-maximize-editor"
              onClick={handleToggleMaximizeEditor}
              title={editorMaximized ? "Restore custom editor height" : "Maximize editor viewport (~30 visible lines)"}
              aria-label={editorMaximized ? "Restore editor height" : "Maximize editor"}
              className={`inline-flex items-center gap-1 rounded-md border px-1 py-1 text-xs font-medium transition sm:px-2 ${
                editorMaximized
                  ? "border-cyan-500/50 bg-cyan-500/20 text-cyan-100"
                  : "border-[#24324c] bg-[#101828] text-slate-200 hover:border-cyan-500/40"
              }`}
            >
              {editorMaximized ? (
                <Minimize2 className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
              )}
              <span className="sr-only">{editorMaximized ? "Restore" : "Maximize"}</span>
            </button>

            {/* Grouped Secondary CLI & Export Controls with Inline Explanation */}
            <div ref={cliMenuRef} className="relative">
              <button
                type="button"
                aria-expanded={cliMenuOpen}
                aria-haspopup="dialog"
                aria-label="CLI and export options"
                title="CLI and export options"
                data-testid="cli-export-menu-btn"
                onClick={() => setCliMenuOpen((prev) => !prev)}
                className={`inline-flex items-center gap-1 rounded-md border px-1 py-1 text-xs font-medium transition sm:px-2 ${
                  cliMenuOpen || deepQecRequested || hardwareRequested
                    ? "border-cyan-500/50 bg-cyan-500/15 text-cyan-100"
                    : "border-[#24324c] bg-[#101828] text-slate-200 hover:border-cyan-500/40"
                }`}
              >
                <Terminal className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
                <span className="hidden xl:inline">CLI &amp; Export</span>
                <ChevronDown className="hidden h-3 w-3 text-slate-400 sm:inline" aria-hidden="true" />
              </button>

              <div
                role="dialog"
                aria-label="CLI execution capsule flags and OpenQASM export options"
                data-testid="cli-export-popover"
                hidden={!cliMenuOpen}
                className="absolute right-0 top-full z-30 mt-1.5 w-80 rounded-lg border border-cyan-500/35 bg-[#0b101b] p-3 text-xs text-slate-200 shadow-2xl space-y-2.5"
              >
                <div className="flex items-start gap-2 rounded-md border border-slate-800 bg-slate-950/90 p-2 text-[11px] text-slate-300">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-400" aria-hidden="true" />
                  <span>
                    In-browser runs always execute the deterministic TypeScript simulator (≤{MAX_QUBITS}Q,{" "}
                    <code className="text-emerald-300">SIMULATED · hardware=false</code>). The flags below configure
                    content-addressed <code className="text-cyan-300">osiris-cli</code> capsules rather than in-browser
                    statevector execution.
                  </span>
                </div>

                <div className="space-y-1.5 rounded-md border border-slate-800/80 bg-slate-900/50 p-2 font-mono text-[11px]">
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={deepQecRequested}
                      data-testid="toggle-deep-qec-checkbox"
                      onChange={(e) => {
                        setDeepQecRequested(e.target.checked)
                        if (e.target.checked) {
                          setCliMenuOpen(false)
                          setCliModalOpen(true)
                        }
                      }}
                      className="mt-0.5"
                    />
                    <span>
                      <span className="font-semibold text-slate-100">Deep QEC (CLI)</span>
                      <span className="block font-sans text-[10px] text-slate-400">
                        Multi-round syndrome MWPM decoding via Python/CLI capsule
                      </span>
                    </span>
                  </label>

                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={hardwareRequested}
                      data-testid="toggle-hardware-checkbox"
                      onChange={(e) => {
                        setHardwareRequested(e.target.checked)
                        if (e.target.checked) {
                          setExecutionTier("tier3_hardware")
                          setCliMenuOpen(false)
                          setCliModalOpen(true)
                        } else if (executionTier === "tier3_hardware") {
                          setExecutionTier("tier1_browser")
                        }
                      }}
                      className="mt-0.5"
                    />
                    <span>
                      <span className="font-semibold text-amber-200">hardware=true (CLI)</span>
                      <span className="block font-sans text-[10px] text-slate-400">
                        Requires local Ed25519 signature or Tier-3 BYOK Vault approval
                      </span>
                    </span>
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    data-testid="open-cli-modal-btn"
                    onClick={() => {
                      collapseOnFirstInteraction()
                      setCliMenuOpen(false)
                      setCliModalOpen(true)
                    }}
                    className="inline-flex items-center justify-center gap-1 rounded-md border border-cyan-500/40 bg-cyan-500/15 px-2 py-1.5 text-[11px] font-medium text-cyan-100 hover:bg-cyan-500/25"
                  >
                    <Terminal className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
                    Run in osiris-cli
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      collapseOnFirstInteraction()
                      setCliMenuOpen(false)
                      handleExportQasm()
                    }}
                    className="inline-flex items-center justify-center gap-1 rounded-md border border-[#24324c] bg-[#101828] px-2 py-1.5 text-[11px] font-medium text-slate-200 hover:border-cyan-500/40"
                  >
                    {qasmCopied ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                    ) : (
                      <Download className="h-3.5 w-3.5 text-slate-300" aria-hidden="true" />
                    )}
                    Export QASM
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      collapseOnFirstInteraction()
                      setCliMenuOpen(false)
                      runCompileOnly()
                    }}
                    className="inline-flex items-center justify-center gap-1 rounded-md border border-[#24324c] bg-[#101828] px-2 py-1.5 text-[11px] font-medium text-slate-200 hover:border-cyan-500/40"
                  >
                    <Code2 className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
                    Compile to Log
                  </button>
                  {isSignedIn && activeCloudProjectId && (
                    <button
                      type="button"
                      onClick={() => {
                        setCliMenuOpen(false)
                        void runOnWorker()
                      }}
                      disabled={workerRunning}
                      title={
                        savedSource !== null && source === savedSource
                          ? "Run the saved revision on the osiris-cli worker"
                          : "Save first: the worker runs the saved revision"
                      }
                      className="inline-flex items-center justify-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-1.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-60"
                    >
                      <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
                      {workerRunning ? "Running…" : "Run on worker"}
                    </button>
                  )}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setCopilotOpen((prev) => !prev)}
              title={copilotOpen ? "Collapse Copilot pane" : "Expand Copilot pane"}
              aria-label={copilotOpen ? "Collapse Copilot pane" : "Expand Copilot pane"}
              className="hidden md:inline-flex items-center justify-center rounded-md border border-[#24324c] bg-[#101828] p-1 text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200"
            >
              {copilotOpen ? <PanelRightClose className="h-4 w-4" /> : <PanelRightOpen className="h-4 w-4" />}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {isSignedIn && !studio.active && (
              <button
                type="button"
                disabled={savingCloud}
                onClick={() => void handleSaveToWorkspace()}
                className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
              >
                {saveBanner ? (
                  <Check className="h-3.5 w-3.5 text-emerald-300" aria-hidden="true" />
                ) : (
                  <Save className="h-3.5 w-3.5 text-emerald-300" aria-hidden="true" />
                )}
                {savingCloud ? "Saving…" : saveBanner ?? "Save"}
              </button>
            )}

            {isSignedIn && !studio.active && cloudWriteIssue?.file === activeCircuit && (
              <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive">
                {cloudWriteIssue.error}
                {cloudWriteIssue.conflict && activeCloudProjectId && (
                  <button type="button" disabled={savingCloud} onClick={() => void handleSaveToWorkspace(true)}
                    className="rounded border border-current px-2 py-1 text-foreground disabled:opacity-50">
                    Save as copy
                  </button>
                )}
              </div>
            )}

            {/* Three-tier target selector stays readable without overflowing narrow screens. */}
            <div
              role="group"
              aria-label="Execution target tier"
              data-testid="execution-target-switcher"
              className="grid w-full min-w-0 grid-cols-3 gap-1 rounded-lg border border-zinc-800 bg-zinc-900/80 p-1 text-[11px] font-medium md:inline-flex md:w-auto"
            >
              <button
                type="button"
                data-testid="exec-tier-browser"
                aria-pressed={executionTier === "tier1_browser"}
                onClick={() => {
                  setExecutionTier("tier1_browser")
                  setHardwareRequested(false)
                }}
                title="Tier 1: Free, instant deterministic statevector/trajectory simulation in your browser (hardware=false)"
                className={`flex min-w-0 items-center justify-center gap-1 rounded px-1.5 py-1 transition ${
                  executionTier === "tier1_browser"
                    ? "border-[1.5px] border-emerald-500 bg-emerald-600 font-semibold text-white"
                    : "border-[1.5px] border-transparent text-slate-300 hover:text-slate-100"
                }`}
              >
                <span className="truncate md:hidden">1 · Sim</span>
                <span className="hidden whitespace-nowrap md:inline">Browser Sim</span>
                <span className="shrink-0 rounded border border-emerald-500/30 px-1 text-[8px] text-emerald-300 sm:text-[9px] md:hidden">Free</span>
              </button>
              <button
                type="button"
                data-testid="exec-tier-preflight"
                aria-pressed={executionTier === "tier2_preflight"}
                onClick={() => {
                  setExecutionTier("tier2_preflight")
                  setHardwareRequested(false)
                }}
                title="Tier 2: Local compilation and offline Heavy-Hex vs QCCD routing and cost estimates"
                className={`min-w-0 rounded px-1.5 py-1 transition ${
                  executionTier === "tier2_preflight"
                    ? "border-[1.5px] border-emerald-500 bg-emerald-600 font-semibold text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <span className="block truncate md:hidden">2 · Dry Run</span>
                <span className="hidden whitespace-nowrap md:block">ISA Dry-Run</span>
              </button>
              <button
                type="button"
                data-testid="exec-tier-hardware"
                aria-pressed={executionTier === "tier3_hardware"}
                onClick={() => {
                  setExecutionTier("tier3_hardware")
                  setHardwareRequested(true)
                }}
                title="Tier 3: Stage hash-locked QPU execution capsule or BYOK Vault hardware dispatch (zero auto-charge)"
                className={`min-w-0 rounded px-1.5 py-1 transition ${
                  executionTier === "tier3_hardware"
                    ? "border-[1.5px] border-emerald-500 bg-emerald-600 font-semibold text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <span className="block truncate md:hidden">3 · QPU</span>
                <span className="hidden whitespace-nowrap md:block">Hardware QPU</span>
              </button>
            </div>

            {/* One Backend Target selector, grouped by provider. Cloud simulators open their account sheet;
                selecting them never changes the staged hardware target. */}
            <label className="inline-flex shrink-0 items-center gap-1 text-[11px] text-slate-400">
              <span className="sr-only">Backend target</span>
              <select
                value={selectedHardwareBackend}
                aria-label="Backend target"
                data-testid="workbench-target-backend-select"
                onChange={(e) => {
                  const v = e.target.value
                  if (v === "bluequbit:cpu") {
                    if (drawerHydrated) setBlueQubitOpen(true)
                    return
                  }
                  if (v === "integrations:open-quantum") {
                    setCopilotOpen(true)
                    showTool("integrations")
                    return
                  }
                  selectHardwareBackend(v)
                }}
                className="max-w-40 rounded border border-zinc-800 bg-zinc-950 px-1.5 py-1 font-mono text-[11px] text-slate-200"
              >
                {!selectedHardwareBackend && <option disabled value="">Select a target</option>}
                <optgroup label="IBM Heron r2 (Heavy-Hex)">
                  {HARDWARE_TARGET_BACKENDS.map((backend) => (
                    <option key={backend.id} value={backend.id} title={backend.label}>{backend.shortLabel}</option>
                  ))}
                </optgroup>
                <optgroup label="BlueQubit">
                  <option value="bluequbit:cpu">BlueQubit CPU (account sheet)</option>
                  <option value="bluequbit:gpu" disabled>BlueQubit GPU (not enabled)</option>
                </optgroup>
                <optgroup label="Open Quantum">
                  <option value="integrations:open-quantum">Open Quantum (Integrations)</option>
                </optgroup>
              </select>
            </label>

            <BlueQubitPanel key={ownerId ?? "guest"} open={blueQubitOpen} onOpenChange={setBlueQubitOpen} ownerId={isSignedIn ? ownerId : null} orgId={orgId}
              workspaceId={resolveRunWorkspace(cloudProjects, activeCloudProjectId, workspaceId)} projectId={activeCloudProjectId} source={source} shots={shots}
              onLoadExample={() => selectStarter(BLUEQUBIT_EXAMPLE, replacePrompt("the example"))} />

            {/* Dynamic Primary CTA bound to active Execution Target Tier */}
            {executionTier === "tier1_browser" ? (
              <button
                type="button"
                data-testid="run-in-browser-btn"
                onClick={() => {
                  collapseOnFirstInteraction()
                  if (deepQecRequested || (compiledPreview.ok && compiledPreview.numQubits > MAX_QUBITS)) {
                    setCliModalOpen(true)
                    return
                  }
                  runSimulation(source, activeCircuit.filename, shots, noiseKey, undefined, seed, activeCircuit.id)
                }}
                className="inline-flex items-center gap-1 rounded-md bg-cyan-500 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Compile &amp; Verify</span>
                <span className="sm:hidden">Compile &amp; Run</span>
              </button>
            ) : executionTier === "tier2_preflight" ? (
              <button
                type="button"
                data-testid="run-preflight-btn"
                onClick={handleRunPreflightCheck}
                className="inline-flex items-center gap-1 rounded-md bg-sky-400 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-sky-300"
              >
                <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                Run Pre-Flight Check
              </button>
            ) : (
              <button
                type="button"
                data-testid="stage-hardware-dispatch-btn"
                disabled={!selectedHardwareBackend}
                onClick={() => {
                  collapseOnFirstInteraction()
                  setHardwareRequested(true)
                  setCliModalOpen(true)
                }}
                className="inline-flex items-center gap-1 rounded-md border border-amber-400/60 bg-amber-500 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-amber-400"
              >
                <Rocket className="h-3.5 w-3.5" aria-hidden="true" />
                Stage Hardware Dispatch
              </button>
            )}

          </div>
        </div>

        {/* Sticky proof/compile telemetry: reports only values available from the existing engine. */}
        <div
          data-testid="live-proof-telemetry"
          className="sticky top-0 z-20 flex flex-wrap items-center gap-1 border-b border-zinc-800 bg-zinc-950/90 px-3 py-1 font-mono text-[11px] backdrop-blur-md"
        >
          <span className="rounded border border-zinc-800 bg-zinc-900 px-1 py-0.5 text-slate-300 transition-colors duration-300 sm:px-2">
            <span className="sm:hidden">D{compiledPreview.ok ? compiledPreview.metrics.depth : "—"}{compiledPreview.ok && ` · ${compiledPreview.numQubits}Q/${compiledPreview.metrics.twoQubitGates}×2Q`}</span>
            <span className="hidden sm:inline">Depth <strong className="text-slate-100">{compiledPreview.ok ? compiledPreview.metrics.depth : "—"}</strong>{compiledPreview.ok && <span className="ml-1 text-slate-500">· {compiledPreview.numQubits}Q / {compiledPreview.metrics.twoQubitGates} 2Q</span>}</span>
          </span>
          <span
            data-testid="unitary-proof-status"
            title={tierDecision.isDynamicCptp ? "Dynamic channel; no unitary equivalence claim is made." : "Unitary equivalence is not computed by this workbench preview."}
            className={`rounded border px-1 py-0.5 transition-colors duration-300 sm:px-2 ${
              tierDecision.isDynamicCptp
                ? "border-cyan-500/30 bg-cyan-500/10 text-cyan-200"
                : "border-amber-500/30 bg-amber-500/10 text-amber-200"
            }`}
          >
            <span className="sm:hidden">{tierDecision.isDynamicCptp ? "DYN·CPTP" : "ΔU N/A"}</span>
            <span className="hidden sm:inline">{tierDecision.isDynamicCptp ? "DYNAMIC · CPTP" : "Unitary: not computed"}</span>
          </span>
          <span className="rounded border border-zinc-800 bg-zinc-900 px-1 py-0.5 text-slate-300 sm:px-2">
            <span className="sm:hidden">F—·{selectedHardwareBackend ? "HR2" : "—"}</span>
            <span className="hidden sm:inline">Fitness — · {selectedHardwareBackend ? "Heron r2" : "Select a target"}</span>
          </span>
          {receiptBundle ? (
            <button
              type="button"
              data-testid="telemetry-receipt-link"
              onClick={() => setCenterTab("receipt")}
              title="Open RFC 8785 evidence receipt"
              className="max-w-full truncate rounded border border-emerald-500/30 bg-emerald-500/10 px-1 py-0.5 text-emerald-300 hover:bg-emerald-500/20 sm:px-2"
            >
              <span className="sm:hidden">SHA: {receiptBundle.receipt.receipt_sha256.slice(0, 8)}…</span>
              <span className="hidden sm:inline">SHA-256: {receiptBundle.receipt.receipt_sha256.slice(0, 8)}…</span>
            </button>
          ) : (
            <span className="max-w-full truncate rounded border border-zinc-800 bg-zinc-900 px-1 py-0.5 text-slate-500 sm:px-2">
              <span className="sm:hidden">SHA: pending</span>
              <span className="hidden sm:inline">SHA-256: awaiting receipt</span>
            </span>
          )}
        </div>

        {/* Single Simulation Parameters Strip (shared with Decision Matrix) */}
        <div className="flex flex-wrap items-center gap-2 border-b border-[#182234] bg-[#0a0f1a] px-3 py-1 text-[11px] font-mono text-slate-400">
          <label className="flex items-center gap-1.5">
            <span>Noise:</span>
            <select
              value={noiseKey}
              onChange={(e) => setNoiseKey(e.target.value as "ideal" | "heron" | "qccd")}
              className="w-32 max-w-32 truncate rounded border border-[#223049] bg-[#070a10] px-1.5 py-0.5 text-[11px] text-slate-200 sm:w-auto sm:max-w-none"
            >
              {Object.entries(NOISE_OPTIONS).map(([key, opt]) => (
                <option key={key} value={key}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            <span>Shots:</span>
            <select
              value={shots}
              onChange={(e) => setShots(Number(e.target.value))}
              className="rounded border border-[#223049] bg-[#070a10] px-1.5 py-0.5 text-[11px] text-slate-200"
            >
              <option value={256}>256</option>
              <option value={1024}>1,024</option>
              <option value={4096}>4,096</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            <span>Seed:</span>
            <input
              type="number"
              min={0}
              max={4294967295}
              value={seed}
              data-testid="sim-seed-input"
              onChange={(e) => {
                const v = Number(e.target.value)
                setSeed(Number.isFinite(v) && v >= 0 ? Math.floor(v) : 42)
              }}
              className="w-20 rounded border border-[#223049] bg-[#070a10] px-1.5 py-0.5 text-[11px] text-slate-200"
            />
          </label>
          {lastRunSnapshot && isResultStale && (
            <span
              data-testid="sim-stale-badge"
              className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300"
            >
              <AlertTriangle className="h-3 w-3" />
              STALE · Run to refresh
            </span>
          )}
          {compiledPreview.ok && (
            <span className="ml-auto flex items-center gap-1.5 text-slate-300">
              {compiledPreview.schedule && (
                <span className="rounded bg-cyan-950 px-2 py-1 text-[11px] text-cyan-200">Ideal idle · QASM retains timing</span>
              )}
              {tierDecision.isDynamicCptp && (
                <button
                  type="button"
                  data-testid="dynamic-cptp-plane-badge"
                  onClick={() => setCliModalOpen(true)}
                  title={`${tierDecision.dynamicReasons.join(" · ")} — runs natively in browser (≤${MAX_QUBITS}Q) or click to stage in osiris-cli Tier 2`}
                  className="rounded border border-violet-500/40 bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-violet-200 hover:bg-violet-500/25"
                >
                  DYNAMIC CPTP
                </button>
              )}
              {compiledPreview.numQubits > MAX_QUBITS ? (
                <span
                  data-testid="exceeds-browser-limit-badge"
                  className="rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-200"
                >
                  &gt;{MAX_QUBITS}Q · Requires osiris-cli
                </span>
              ) : (
                <EvidenceBadge label="MEASURED" />
              )}
            </span>
          )}
        </div>

        {/* Tier 2 & Tier 3 Persistent Pre-Flight Readiness Strip (ISA + SWAP Inflation + Modeled HQC/Cost + BYOK Vault) */}
        {(executionTier === "tier2_preflight" || executionTier === "tier3_hardware") && (
          <div
            data-testid="preflight-readiness-strip"
            className="border-b border-[#182234] bg-[#080d17] px-3 py-2 text-[11px] space-y-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 font-mono">
                <span
                  className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                    preflightReport.isaCheck.passed
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                      : "border-rose-500/40 bg-rose-500/15 text-rose-200"
                  }`}
                >
                  {preflightReport.isaCheck.passed ? "✓ " : "✕ "}
                  {preflightReport.isaCheck.statusLabel}
                </span>
                <span className="text-slate-300">{preflightReport.isaCheck.detail}</span>
                <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300">
                  sha256:{preflightReport.sourceSha256.slice(0, 12)}…
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
                <label className="inline-flex items-center gap-1 text-slate-300">
                  <span>Target:</span>
                  <select
                    value={selectedHardwareBackend}
                    aria-label="Pre-flight target QPU backend"
                    data-testid="preflight-target-backend-select"
                    onChange={(e) => selectHardwareBackend(e.target.value)}
                    className="rounded border border-[#24324c] bg-[#070a10] px-1.5 py-0.5 text-[10px] text-slate-100"
                  >
                    {!selectedHardwareBackend && <option disabled value="">Select a target</option>}
                    {HARDWARE_TARGET_BACKENDS.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="inline-flex items-center gap-1 text-slate-300">
                  <input
                    type="checkbox"
                    checked={includeMatchedControl}
                    onChange={(e) => setIncludeMatchedControl(e.target.checked)}
                  />
                  <span>Matched reference control</span>
                </label>
                <Link
                  href="/ide-platform/settings"
                  data-testid="preflight-byok-vault-link"
                  className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 font-semibold text-cyan-100 hover:bg-cyan-500/25"
                >
                  <KeyRound className="h-3 w-3 text-cyan-300" aria-hidden="true" />
                  BYOK Vault
                  <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                </Link>
                {executionTier === "tier3_hardware" && (
                  <button
                    type="button"
                    data-testid="open-pcid-staging-btn"
                    onClick={() => setHardwareStagingOpen(true)}
                    className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 font-semibold text-amber-100 hover:bg-amber-500/25"
                  >
                    <ShieldCheck className="h-3 w-3 text-amber-300" aria-hidden="true" />
                    PCID v2 Staging
                    {hardwareStagingStatus === "HARDWARE_STAGED" ? " · STAGED" : ""}
                  </button>
                )}
              </div>
            </div>

            {preflightReport.ok && (
              <div className="grid gap-2 sm:grid-cols-3 font-mono text-[10.5px]">
                <div className="rounded border border-[#1a253a] bg-[#0b1220] px-2.5 py-1.5 text-slate-300">
                  <div className="text-[10px] uppercase tracking-wider text-slate-400">Heron r2 Heavy-Hex Routing</div>
                  <div className="mt-0.5 text-slate-100">
                    {preflightReport.routingCheck.logicalTwoQubitGates} logical 2Q →{" "}
                    <strong>{preflightReport.routingCheck.heronNative2Q ?? "n/a"}</strong> native 2Q (+
                    {preflightReport.routingCheck.heronSwaps ?? 0} SWAPs) · est. survival{" "}
                    <span
                      className={
                        preflightReport.routingCheck.highSwapInflation ? "text-amber-300 font-semibold" : "text-emerald-300"
                      }
                    >
                      {preflightReport.routingCheck.heronProcessFidelity !== null
                        ? `${(preflightReport.routingCheck.heronProcessFidelity * 100).toFixed(1)}%`
                        : "n/a"}
                    </span>
                  </div>
                </div>

                <div className="rounded border border-[#1a253a] bg-[#0b1220] px-2.5 py-1.5 text-slate-300">
                  <div className="text-[10px] uppercase tracking-wider text-slate-400">QCCD All-to-All · offline model</div>
                  <div className="mt-0.5 text-slate-100">
                    0 SWAPs → <strong>{preflightReport.routingCheck.qccdNative2Q}</strong> native 2Q · est. survival{" "}
                    <span className="text-emerald-300">
                      {(preflightReport.routingCheck.qccdProcessFidelity * 100).toFixed(1)}%
                    </span>
                  </div>
                </div>

                <div className="rounded border border-[#1a253a] bg-[#0b1220] px-2.5 py-1.5 text-slate-300">
                  <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-400">
                    <span>Offline budget estimate</span>
                    <span className="text-cyan-300">{preflightReport.costEstimate.evidenceLabel}</span>
                  </div>
                  <div className="mt-0.5 text-slate-100">
                    QCCD ~<strong>{preflightReport.costEstimate.qccdHqc} HQC</strong> ($
                    {preflightReport.costEstimate.qccdEstimatedUsd.toFixed(2)}) · Heron ~$
                    {preflightReport.costEstimate.heronEstimatedUsd.toFixed(2)} ({shots.toLocaleString()} shots)
                  </div>
                </div>
              </div>
            )}

            {preflightReport.routingCheck.inflationWarning && (
              <div
                role="status"
                data-testid="preflight-swap-inflation-alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-500/40 bg-amber-950/35 px-2.5 py-1.5 text-[11px] text-amber-200"
              >
                <span className="inline-flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
                  <span>{preflightReport.routingCheck.inflationWarning}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setCenterTab("benchmarks")}
                  className="rounded border border-amber-400/50 bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-100 hover:bg-amber-500/25"
                >
                  Open Decision Matrix
                </button>
              </div>
            )}
          </div>
        )}

        {activeCircuit.id.startsWith("studio-") && (
          <p role="status" data-testid="studio-transfer-status" className="border-b border-border bg-muted px-3 py-1.5 text-xs text-foreground">
            HORUS · Local copy of a legacy transfer. Save to keep this revision.
            {compiledPreview.ok && compiledPreview.numQubits > MAX_QUBITS &&
              ` Editor only. ${compiledPreview.numQubits} qubits exceed the ${MAX_QUBITS}-qubit browser simulation limit.`}
          </p>
        )}
        {selectedResearch && (
          <p role="status" data-testid="research-status" className="border-b border-slate-800 bg-slate-950 px-3 py-1.5 text-xs text-cyan-200">
            {source !== activeCircuit.source
              ? "Edited copy. The library verification no longer applies. Compile edited 0.5 DNA with dnalang-core."
              : selectedResearch.qubits > MAX_QUBITS
                ? `Offline ideal reference · ${selectedResearch.qubits} qubits exceed the ${MAX_QUBITS}-qubit simulator limit. Edit or export only.`
                : "Exact catalog pair · local ideal reference · idle time has no physical evolution."}
          </p>
        )}
        {/* Line-Numbered, Syntax-Colored Code Editor with Per-Gene Gate-Cost Pills */}
        <DnaCodeEditor
          source={source}
          onChange={(next) => {
            collapseOnFirstInteraction()
            setSource(next)
          }}
          compiled={compiledPreview}
          activeSourceLine={activeSourceLine}
          onSelectSourceLine={setActiveSourceLine}
          activeLineRange={activeLineRange}
          onSelectLineRange={setActiveLineRange}
          onAskCopilot={(start, end) => {
            const gates = compiledPreview.gates.filter((g) => g.line >= start && g.line <= end)
            const ops = [...new Set(gates.map((g) => g.op))].join(", ")
            const scope = start === end ? `line ${start}` : `lines ${start}–${end}`
            setExternalPrompt(
              `Explain ${scope} of ${activeCircuit.filename} and how the selection affects the circuit.` +
              (compiledPreview.ok && !compiledPreview.schedule && gates.length ? ` The compiler maps ${gates.length} operations here (${ops}).` : ""),
            )
            setCopilotOpen(true)
            setRightTab("copilot")
            setMobilePane("copilot")
          }}
          editorHeightPx={editorMaximized ? effectiveEditorHeight : editorHeight}
        />

        {/* Accessible Draggable Horizontal Splitter (WAI-ARIA Window Splitter Pattern) */}
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize code editor height"
          aria-valuemin={EDITOR_MIN_HEIGHT}
          aria-valuemax={EDITOR_MAX_HEIGHT}
          aria-valuenow={effectiveEditorHeight}
          tabIndex={0}
          data-testid="editor-height-splitter"
          onPointerDown={handleSplitterPointerDown}
          onDoubleClick={() => commitEditorHeight(EDITOR_DEFAULT_HEIGHT)}
          onKeyDown={(e) => {
            const next = editorHeightForKey(e.key, effectiveEditorHeight, e.shiftKey)
            if (next !== null) {
              e.preventDefault()
              commitEditorHeight(next)
            }
          }}
          title="Drag vertically, press Up/Down Arrow keys, or double-click to reset editor height"
          className="group flex cursor-row-resize select-none items-center justify-between border-t border-[#162033] bg-[#0a0f1a] px-3 py-0.5 font-mono text-[10px] text-slate-500 transition hover:bg-cyan-500/15 hover:text-cyan-200 focus-visible:bg-cyan-500/20 focus-visible:text-cyan-100"
        >
          <span>{visibleEditorLines(effectiveEditorHeight)} visible lines</span>
          <GripHorizontal className="h-3.5 w-3.5 text-slate-500 group-hover:text-cyan-300" aria-hidden="true" />
          <span className="hidden sm:inline">Drag or ↑/↓ to resize</span>
        </div>

        {diffViewOpen && (
          <DnaQasmDiffView
            source={source}
            compiled={compiledPreview}
            externalSourceLine={activeSourceLine}
            activeLineRange={activeLineRange}
            onSelectSourceLine={setActiveSourceLine}
            comparisonQasm={diffComparisonQasm}
            onClearComparisonQasm={() => setDiffComparisonQasm(null)}
            onForkComparisonQasm={(qasm) => {
              if (diffComparisonQasm) {
                handleForkOptimizedQasm({
                  qasm,
                  passes: diffComparisonQasm.passes,
                  depthBefore: diffComparisonQasm.depthBefore,
                  depthAfter: diffComparisonQasm.depthAfter,
                })
              }
            }}
          />
        )}
      </div>

      {/* Lower Center Tabs: Visualizer & Histogram vs Live Terminal vs Decision Matrix vs Evidence Receipt */}
      <div className="rounded-xl border border-[#1a2436] bg-[#0b0f18] overflow-hidden">
        <div role="tablist" aria-label="Inspection panels" data-testid="inspection-tab-bar"
          className="flex flex-nowrap items-center gap-1 overflow-x-auto border-b border-[#1a2436] bg-[#0e1422] px-2 py-1.5">
          {([
            ["visualizer", "tab-visualizer", "Circuit & Topology", Activity],
            ["state", "tab-state-qec", "State & QEC", Dna],
            ["passes", "tab-pass-search", "Pass Search & Proof", Zap],
            ["benchmarks", "tab-decision-matrix", "Backend Matrix", BarChart3],
            ["terminal", "tab-terminal", terminalLabel.startsWith("worker ") ? "Run Log" : "Simulation Log", Terminal],
            ["receipt", "tab-evidence-receipt", "RFC 8785 Receipt", FileCheck2],
            ["frontier", "tab-frontier-discovery", "Frontier", Sparkles],
          ] as const).map(([id, testId, label, Icon]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={centerTab === id}
              data-testid={testId}
              onClick={() => setCenterTab(id)}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border-[1.5px] px-2.5 py-1 text-xs font-medium transition ${
                centerTab === id
                  ? "border-cyan-500 bg-cyan-500/15 text-cyan-100"
                  : "border-transparent text-slate-300 hover:text-slate-100"
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1a2436] px-3 py-1.5" data-testid="inspection-panel-subtitle">
          <p className="text-[11px] text-slate-300">
            {{
              visualizer: "Circuit diagram, measurement histogram, pass-optimized IR and Heavy-Hex vs QCCD routing [SIM · FIXTURE]",
              state: "Per-qubit Bloch vectors from the browser statevector, and syndrome fault injection vs matched control [SIM]",
              passes: "Deterministic pass-ordering search with rewrite certificates; open any result in the 3-Way Lens",
              benchmarks: "Decision matrix · Backend comparison (simulated + cost estimates)",
              terminal: terminalLabel.startsWith("worker ") ? "Run log from the osiris-cli worker" : "Simulation log from the browser Web Worker",
              receipt: "Evidence receipt, canonical JSON per RFC 8785 (JCS), SHA-256",
              frontier: "Frontier discovery: candidate circuits with mintable receipts",
            }[centerTab]}
          </p>
          <QubitInfoStrip q={highlightQubit} gates={compiledPreview.ok ? compiledPreview.gates : []} expectations={simResult?.ok ? simResult.qubitExpectations : null} />
        </div>

        {centerTab === "visualizer" ? (
          <div>
            <div className="p-3 space-y-2.5">
              <div role="tablist" aria-label="Circuit views" className="inline-flex flex-wrap rounded-md border border-[#223049] bg-[#070a10] p-0.5 text-[11px]">
                {([["wire", "Parallel Wire Diagram"], ["ir", "Pass-Optimized IR"], ["topology", "Heavy-Hex vs QCCD Map"]] as const).map(([id, label]) => (
                  <button key={id} type="button" role="tab" aria-selected={circuitView === id} data-testid={`circuit-view-${id}`}
                    onClick={() => setCircuitView(id)}
                    className={`whitespace-nowrap rounded px-2 py-0.5 font-medium ${circuitView === id ? "bg-cyan-600 text-white" : "text-slate-300 hover:text-slate-100"}`}>
                    {label}
                  </button>
                ))}
              </div>
              {compiledPreview.ok && circuitView === "topology" ? (
                <TopologyMaps
                  numQubits={compiledPreview.numQubits}
                  gates={compiledPreview.gates}
                  activeSourceLine={activeSourceLine}
                  activeLineRange={activeLineRange}
                  highlightQubit={highlightQubit}
                  onHighlightQubit={setHoverQubit}
                  onPinQubit={pinQubit}
                />
              ) : compiledPreview.ok && circuitView === "ir" ? (
                <div data-testid="pass-optimized-ir" className="space-y-1.5">
                  <CircuitDiagram numQubits={compiledPreview.numQubits} gates={optimizedPreview?.gates ?? []}
                    highlightQubit={highlightQubit} onHighlightQubit={setHoverQubit} onPinQubit={pinQubit} />
                  {optimizedPreview && (
                    <p className="font-mono text-[11px] text-slate-300" data-testid="ir-rewrite-footer">
                      Depth {compiledPreview.metrics.depth} → <strong className="text-emerald-300">{optimizedPreview.depth}</strong> · Ops {compiledPreview.gates.length} → <strong className="text-emerald-300">{optimizedPreview.ops}</strong> · Fitness {compiledPreview.metrics.depth > 0 ? (1 - optimizedPreview.depth / compiledPreview.metrics.depth).toFixed(2) : "—"} · merkle {optimizedPreview.irSha256.slice(0, 12)}… · display only, not in the receipt
                    </p>
                  )}
                </div>
              ) : compiledPreview.ok ? (
                <CircuitDiagram
                  numQubits={compiledPreview.numQubits}
                  gates={compiledPreview.gates}
                  activeSourceLine={activeSourceLine}
                  activeLineRange={activeLineRange}
                  onSelectSourceLine={(ln) => {
                    setActiveLineRange(null)
                    setActiveSourceLine(ln)
                  }}
                  highlightQubit={highlightQubit}
                  onHighlightQubit={setHoverQubit}
                  onPinQubit={pinQubit}
                />
              ) : (
                <div className="rounded-lg border border-red-500/40 bg-red-950/20 p-3 font-mono text-xs text-red-300">
                  {compiledPreview.diagnostics.map((d, i) => (
                    <div key={i}>
                      Line {d.line}: {d.message}
                    </div>
                  ))}
                </div>
              )}

              {simResult && simResult.ok && (
                <div className="space-y-2 border-t border-[#1a2436] pt-2.5" data-testid="measurement-histogram">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span>
                        Measurement Histogram ({simResult.shots.toLocaleString()} shots · CLASSICAL_SIMULATOR ·{" "}
                        SIMULATED · hardware=false · {simExecutor} · {formatComputeMs(simComputeMs)} · bitstrings q[n-1]…q[0])
                      </span>
                      <EvidenceBadge label="MEASURED" />
                    </span>
                    {simResult.receipt && (
                      <span className="text-emerald-300">sha256:{simResult.receipt.receipt_sha256.slice(0, 16)}…</span>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    {simResult.topOutcomes.slice(0, 6).map((row) => (
                      <div key={row.bitstring} className="flex items-center gap-2 font-mono text-xs">
                        <span className="w-16 shrink-0 text-cyan-300">|{row.bitstring}⟩</span>
                        <div className="h-2.5 flex-1 rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className="h-full bg-cyan-400"
                            style={{ width: `${Math.max(2, Math.round(row.observedProb * 100))}%` }}
                          />
                        </div>
                        <span className="w-24 shrink-0 text-right text-slate-300">
                          {row.count} ({(row.observedProb * 100).toFixed(1)}%)
                        </span>
                      </div>
                    ))}
                  </div>
                  {(simResult.resetEvents?.length ?? 0) > 0 && (
                    <div className="space-y-1 rounded border border-amber-500/30 bg-amber-500/5 p-2 font-mono text-[11px] text-amber-200" data-testid="reset-events">
                      <div>
                        {simResult.resetEvents.length} reset{simResult.resetEvents.length === 1 ? "" : "s"}. Each bit above is
                        that qubit&apos;s last measurement; a reset qubit ends in |0⟩ even when its bit reads 1.
                      </div>
                      {simResult.resetEvents.map((ev) => (
                        <div key={ev.step} className="text-amber-300/90">
                          reset q[{ev.qubit}] · step {ev.step} · P(|1⟩) before reset{" "}
                          {ev.meanPreResetP1 === null ? "n/a (never ran)" : ev.meanPreResetP1.toFixed(3)}
                          {ev.firedShots < simResult.shots ? ` · ran in ${ev.firedShots}/${simResult.shots} shots` : ""} · after: 0
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

          </div>
        ) : centerTab === "state" ? (
          <div data-testid="state-qec-panel">
            <div className="p-3">
              <BlochArray expectations={simResult?.ok ? simResult.qubitExpectations : null}
                highlightQubit={highlightQubit} onHighlightQubit={setHoverQubit} onPinQubit={pinQubit} />
            </div>
            {activeCircuit.id === ADAPTIVE_QEC_ID && (
              <AdaptiveQecPanel
                highlightQubit={highlightQubit}
                onHighlightQubit={setHoverQubit}
                onPinQubit={pinQubit}
                shots={shots}
                seed={seed}
                onSyncFaultToEditor={(updatedSource, faultLabel) => {
                  collapseOnFirstInteraction()
                  setSource(updatedSource)
                  runSimulation(
                    updatedSource,
                    activeCircuit.filename,
                    shots,
                    noiseKey,
                    `Injected fault target: ${faultLabel}`,
                    seed,
                    activeCircuit.id,
                  )
                }}
              />
            )}
            {activeCircuit.id !== ADAPTIVE_QEC_ID && (
              <p className="border-t border-[#182234] p-3 text-xs text-slate-400">Open the DNA-Lang Adaptive QEC starter for the syndrome fault-injection comparison.</p>
            )}
          </div>
        ) : centerTab === "passes" ? (
          <div>
            <PassSearchPanel
              source={source}
              onOpenInThreeWayDiff={handleOpenPassInDiffLens}
              onForkOptimizedToWorkspace={handleForkOptimizedQasm}
            />
          </div>
        ) : centerTab === "terminal" ? (
          <div className="p-3">
            <OsirisLiveTerminal
              orgId={orgId || null}
              activeRunId={null}
              commandLabel={terminalLabel}
              fallbackChunks={terminalChunks}
              fallbackCompletion={terminalCompletion}
            />
          </div>
        ) : centerTab === "benchmarks" ? (
          <div className="p-3">
            <BenchmarkMatrix
              key={activeCircuit.id}
              initialSource={source}
              controlledShots={shots}
              controlledSeed={seed}
              orgId={orgId || undefined}
              workspaceId={workspaceId || undefined}
            />
          </div>
        ) : centerTab === "frontier" ? (
          <FrontierDiscoveryPanel
            source={source}
            defaultSeed={seed}
            onApplyCandidateSource={handleApplyFrontierCandidate}
            onMintCandidateReceipt={handleMintFrontierCandidateReceipt}
            onOpenReceiptTab={() => setCenterTab("receipt")}
          />
        ) : (
          <div className="p-3">
            {receiptBundle ? (
              <EvidenceReceiptTab
                bundle={receiptBundle}
                isStale={isResultStale}
                sessionLedger={sessionLedger}
                onIncludeInLedger={handleIncludeCurrentReceiptInLedger}
                activeFile={activeCircuit.filename}
                activeSource={source}
                defaultOrgId={orgId}
                defaultProjectId={activeCloudProjectId ?? ""}
              />
            ) : (
              <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-4 font-mono text-xs text-slate-400">
                No active simulation receipt. Click <strong>Run in browser</strong> to execute the circuit and mint an
                RFC 8785 Evidence Receipt.
              </div>
            )}
          </div>
        )}
      </div>
      </>}
    </section>
  )

  const openResearchCircuit = (item: StarterCircuitFile) => {
    if (!canOpenResearch(item.filename)) return false
    studio.close()

    // Detach before the next save and ignore any in-flight simulation of the previous file.
    setActiveCloudProjectId(null)
    setActiveCloudRevision(undefined)
    setCloudWriteIssue(null)
    setSavedSource(null)
    setSaveBanner(null)
    setActiveCircuit(item)
    setSource(item.source)
    setActiveSourceLine(null)
    setActiveLineRange(null)
    setDiffComparisonQasm(null)
    setDiffViewOpen(false)
    setExecutionTier("tier1_browser")
    setHardwareRequested(false)
    setHardwareStagingStatus("none")
    setDeepQecRequested(false)
    setExternalPrompt(null)
    ++simReqIdRef.current
    setSimResult(null)
    setLastRunSnapshot(null)
    setReceiptBundle(null)
    setTerminalLabel(item.filename)
    setTerminalChunks([])
    setTerminalCompletion(null)
    runSimulation(item.source, item.filename, shots, noiseKey, undefined, seed, item.id)
    setMobilePane("editor")
    return true
  }

  function revealTab(tab: typeof centerTab) {
    setCenterTab(tab)
    setMobilePane(tab === "benchmarks" ? "matrix" : "editor")
    requestAnimationFrame(() => document.querySelector('[data-testid="tab-' +
      (tab === "receipt" ? "evidence-receipt" : tab === "benchmarks" ? "decision-matrix" : tab) + '"]')?.scrollIntoView({ block: "nearest" }))
  }
  const runEditor = () => {
    if (studio.isCircuit) runSimulation(source, activeCircuit.filename, shots, noiseKey, undefined, seed, activeCircuit.id)
  }
  const actions: WorkspaceActions = {
    help: () => setCommandPaletteOpen(true), account: openAccount,
    capture: openCapture, import: studio.openImport, history: () => studio.openHistory(),
    save: studio.save, notes: studio.active && studio.openNotes, convert: studio.active && studio.openConvert,
    export: studio.active && studio.exportProject, backends: () => setConnection("backends"),
    drive: () => setConnection("drive"), vercel: () => setConnection("vercel"),
    radar: () => showTool("radar"),
    github: () => { setIntegrationTab("github"); showTool("integrations") },
    zenodo: () => { setIntegrationTab("zenodo"); showTool("integrations") },
    run: studio.isCircuit && runEditor,
    compile: studio.isCircuit && (() => { runCompileOnly(); revealTab("terminal") }),
    circuit: studio.isCircuit && (() => revealTab("visualizer")),
    terminal: studio.isCircuit && (() => revealTab("terminal")),
    matrix: studio.isCircuit && (() => revealTab("benchmarks")),
    evidence: studio.isCircuit && (() => revealTab("receipt")),
    cli: studio.isCircuit && (() => setCliModalOpen(true)),
    lens: studio.isCircuit && (() => { setDiffViewOpen(prev => !prev); setMobilePane("editor") }),
  }
  const commands = workspaceCommands.filter(({ key }) => actions[key]).map(({ name, label, invoke }) => ({
    name, label, action: () => invoke(actions),
  }))

  const rightCopilotContent = (
    <aside
      aria-label="Quantum Agent Lab AI Copilot and Research Radar"
      className="flex h-[calc(100dvh-12rem)] min-h-[420px] min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-sm lg:h-full lg:min-h-0"
    >
      <div role="group" aria-label="Workbench tools" className="flex shrink-0 gap-1 border-b border-border bg-muted/50 p-1.5">
        {workbenchTools.map(([id, title, name, Icon]) => (
          <button
            key={id}
            type="button"
            title={name}
            data-testid={`right-tab-${id}`}
            aria-label={name}
            aria-pressed={rightTab === id}
            onClick={() => showTool(id)}
            className={`inline-flex min-h-9 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md px-1 text-xs font-medium transition-colors ${
              rightTab === id
                ? "bg-card text-primary shadow-sm ring-1 ring-border"
                : "text-muted-foreground hover:bg-card hover:text-foreground"
            }`}
          >
            <Icon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{title}</span>
          </button>
        ))}
      </div>

      <div className="flex-1 min-h-0 overflow-hidden p-3">
        <div className="h-full" hidden={rightTab !== "copilot"}>
          <OsirisCopilotPanel
            commands={commands}
            documentMode={!studio.isCircuit}
            bufferId={activeCircuit.id}
            activeFile={activeCircuit.filename}
            activeSource={source}
            initialOrgId={orgId}
            initialWorkspaceId={workspaceId}
            externalPrompt={externalPrompt}
            onClearExternalPrompt={() => setExternalPrompt(null)}
            workbenchContext={workbenchContext}
            onRefreshSimulation={studio.isCircuit ? runEditor : undefined}
            onOpenCliModal={() => setCliModalOpen(true)}
            onToggleDiffLens={() => setDiffViewOpen((prev) => !prev)}
            onApplyPatch={(updatedContent, summary) => {
              if (!studio.isCircuit) return
              setSource(updatedContent)
              runSimulation(updatedContent, activeCircuit.filename, shots, noiseKey, summary, seed, activeCircuit.id)
            }}
          />
        </div>
        <div className="h-full overflow-y-auto" hidden={rightTab !== "radar"}>
          {visitedTools.radar && <OsirisResearchRadarPanel
            visible={rightTab === "radar" && (isDesktopLg || isFoldableMd || mobilePane === "copilot")}
            activeFile={activeCircuit.filename}
            activeSource={source}
            initialOrgId={orgId}
            onCiteInEditor={(line) => { if (!studio.readOnly) setSource((prev) => `${line}\n${prev}`) }}
            getRelatedExample={(item) => {
              const matched = findRelatedExample(item, STARTER_CIRCUITS)
              if (!matched) return null
              return {
                title: matched.title,
                disabled: researchImportBusy,
                open: () => openResearchCircuit(matched),
              }
            }}
            onAskCopilot={(prompt) => {
              setExternalPrompt(prompt)
              setRightTab("copilot")
            }}
          />}
        </div>
        <div className="h-full overflow-y-auto" hidden={rightTab !== "integrations"}>
          {visitedTools.integrations && <ResearchIntegrationsPanel
            activeSource={source}
            activeFilename={activeCircuit.filename}
            receiptSha256={!isResultStale ? receiptBundle?.receipt.receipt_sha256 ?? null : null}
            tab={integrationTab}
            onTabChange={setIntegrationTab}
            importDisabled={researchImportBusy}
            onLoadSource={(nextSource, filename, origin) => {
              const language = filename.toLowerCase().endsWith(".qasm") ? "openqasm" : "dna-lang"
              const compiled = compileSource(nextSource)
              const imported: StarterCircuitFile = {
                id: `public-import-${sha256Hex(nextSource).slice(0, 12)}`,
                filename,
                title: filename.replace(/\.(?:dna|qasm)$/i, ""),
                subtitle: `Read-only import from ${origin}`,
                qubits: compiled.numQubits || 1,
                language,
                source: nextSource,
              }
              return studio.importSource(imported)
            }}
          />}
        </div>
      </div>
    </aside>
  )

  return (
    <div
      data-testid="workbench-root-shell"
      className="mx-auto flex w-full max-w-[1640px] flex-col gap-2 px-3 py-2 pb-[calc(4.5rem+env(safe-area-inset-bottom))] sm:px-4 md:pb-2.5 lg:h-[calc(100dvh-5.4rem)] lg:overflow-hidden"
    >
      <StudioDialogs studio={studio} />
      {accountDialog}
      {connection === "backends" && <HorusBackends key={[identity?.owner, identity?.orgId, identity?.workspaceId, identity?.role].join("/")}
        identity={identity} source={studio.isCircuit ? source : ""}
        qasm={studio.isCircuit && compiledPreview.ok ? compiledPreview.openqasm3 : ""} shots={shots}
        onClose={() => setConnection(null)} onSignIn={() => { setConnection(null); openAccount() }} />}
      {connection && connection !== "backends" && <HorusConnections key={[connection, identity?.owner, identity?.orgId, identity?.workspaceId].join("/")} mode={connection}
        filename={activeCircuit.filename} source={source} onClose={() => setConnection(null)}
        onSignIn={() => { setConnection(null); openAccount() }} onImport={studio.importSource} />}
      <dialog ref={programsDialog} aria-label="Research programs"
        className="m-auto max-h-[92dvh] w-[min(58rem,96vw)] overflow-auto rounded-2xl border border-slate-700 bg-[#080e17] p-4 text-slate-100 backdrop:bg-black/75">
        <div className="mb-3 flex items-center justify-between gap-3">
          <span className="text-xs text-slate-400">
            {researchImportBusy ? "Wait for the current operation to finish before loading." : "Loading replaces the current editor text."}
          </span>
          <button type="button" aria-label="Close research programs" className="rounded-md p-2 hover:bg-slate-800"
            onClick={() => programsDialog.current?.close()}><X size={18} aria-hidden /></button>
        </div>
        <ProgramLibrary onLoad={(item, format) => {
          if (!canOpenResearch(`${item.id}.${format}`)) return
          studio.close()
          setExternalPrompt(null)
          loadResearch(item, format)
        }} />
      </dialog>
      {captureIssue && (
        <div role="alert" className="flex items-center justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 text-sm text-amber-300">
          <p>{captureIssue}</p>
          <button
            type="button"
            aria-label="Dismiss Studio transfer error"
            className="shrink-0 rounded p-2 focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setCaptureIssue(null)}
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
      )}
      {/* Compact system status replaces the default-open onboarding wall. */}
      <div className="shrink-0">
        <HowItWorksDrawer
          open={drawerState === "open"}
          onToggle={toggleDrawer}
          onClose={closeDrawer}
        >
          <span role="status" className="max-sm:sr-only inline-flex min-w-0 items-center gap-1.5 truncate text-slate-300">
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-slate-400" />
            {!studio.isCircuit ? "Local document" : isResultStale && simResult ? "Run out of date" : simResult?.ok ? (simExecutor === EXECUTOR_WORKER ? "Last simulation: Web Worker" : "Last simulation: UI thread") : "Simulator not verified"}
          </span>
          <button type="button" className="shrink-0 rounded px-1 py-1 font-sans font-semibold text-primary hover:bg-muted sm:hidden"
            onClick={() => setCommandPaletteOpen(true)}>Tools</button>
          <button type="button" className="shrink-0 rounded px-1.5 py-1 font-sans font-semibold text-primary hover:bg-muted"
            onClick={() => setConnection("backends")}>Backends</button>
          <button type="button" className="shrink-0 rounded px-1.5 py-1 font-sans font-semibold text-primary hover:bg-muted"
            aria-label="Workspace account" title={identity ? "Signed in to Neon" : "Check Neon workspace access"} onClick={openAccount}>{identity ? "Neon · " + identity.role : "Neon access"}</button>
          <span className="hidden shrink-0 whitespace-nowrap text-muted-foreground md:inline">RFC 8785 JCS</span>
          {!copilotOpen && <button type="button" className="inline-flex items-center gap-1 px-1 font-semibold text-primary"
            onClick={() => { setCopilotOpen(true); showTool("copilot") }}><Sparkles size={14} /> HORUS</button>}
        </HowItWorksDrawer>
      </div>

      {/* Foldable / Tablet Slide-Over Starter Drawer (768px..1023px) */}
      {foldDrawerOpen && isFoldableMd && (
        <div
          ref={foldDrawerRef}
          role="dialog"
          aria-modal="true"
          aria-label="Starter Circuits Drawer"
          className="fixed inset-0 z-40 hidden md:flex lg:hidden bg-slate-950/70 backdrop-blur-xs"
          onClick={() => setFoldDrawerOpen(false)}
        >
          <div className="flex h-full w-72 max-w-[80vw] flex-col overflow-y-auto p-3" onClick={(e) => e.stopPropagation()}>
            <div className="mb-1.5 flex items-center justify-between rounded-lg border border-[#1a2436] bg-[#0e1422] px-2.5 py-1.5 text-xs font-semibold text-slate-200">
              <span>Circuits &amp; Files</span>
              <button
                type="button"
                onClick={() => setFoldDrawerOpen(false)}
                aria-label="Close circuits drawer"
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded text-slate-400 hover:text-slate-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="min-h-0 flex-1">{starterRailContent}</div>
          </div>
        </div>
      )}

      {/* Keep one tree mounted across resize, panel collapse and tab changes.
          Only the desktop split uses the resizer's inline flex dimensions. */}
      <div className="min-h-0 min-w-0 lg:flex-1">
        <ResizablePanelGroup direction="horizontal"
          className="gap-1.5 max-lg:grid! max-lg:h-auto! max-lg:overflow-visible! md:max-lg:grid-cols-12">
          <ResizablePanel defaultSize={17} minSize={13} maxSize={28}
            className={`min-h-0 min-w-0 md:max-lg:hidden lg:h-full ${mobilePane === "files" ? "" : "max-md:hidden"} ${starterRailOpen ? "" : "lg:hidden"}`}>
            {starterRailContent}
          </ResizablePanel>
          <ResizableHandle withHandle disabled={!isDesktopLg || !starterRailOpen}
            className={`bg-border hover:bg-primary/40 ${starterRailOpen ? "max-lg:hidden" : "hidden"}`} />
          <ResizablePanel defaultSize={51} minSize={34}
            className={`min-w-0 min-h-0 lg:h-full ${copilotOpen ? "md:max-lg:col-span-7" : "md:max-lg:col-span-12"} ${mobilePane === "editor" ? "" : "max-md:hidden"}`}>
            {centerWorkbenchContent}
          </ResizablePanel>
          <ResizableHandle withHandle disabled={!isDesktopLg || !copilotOpen}
            className={`bg-border hover:bg-primary/40 ${copilotOpen ? "max-lg:hidden" : "hidden"}`} />
          <ResizablePanel defaultSize={32} minSize={24} maxSize={48}
            className={`min-h-0 min-w-0 md:max-lg:col-span-5 lg:h-full ${copilotOpen ? "" : "hidden"} ${mobilePane === "copilot" ? "" : "max-md:hidden"}`}>
            {rightCopilotContent}
          </ResizablePanel>
        </ResizablePanelGroup>
        {mobilePane === "matrix" && studio.isCircuit && !isDesktopLg && !isFoldableMd && (
          <div className="rounded-xl border border-border bg-card p-3 md:hidden">
            <BenchmarkMatrix key={`mobile-${activeCircuit.id}`} initialSource={source}
              controlledShots={shots} controlledSeed={seed}
              orgId={orgId || undefined} workspaceId={workspaceId || undefined} />
          </div>
        )}
      </div>

      {/* Mobile (< 768px) Sticky Bottom 4-Tab Bar (Circuits · Editor · Matrix · Copilot) (D7) */}
      <nav
        aria-label="Mobile workbench tabs"
        data-testid="mobile-bottom-tabbar"
        className="fixed inset-x-0 bottom-0 z-40 flex md:hidden border-t border-[#1a2436] bg-[#080b12]/95 pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] pt-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))] backdrop-blur-md"
      >
        {(
          [
            ["files", "Circuits", FolderOpen],
            ["editor", "Editor", Code2],
            ["matrix", "Matrix", BarChart3],
            ["copilot", "Copilot", Sparkles],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            disabled={key === "matrix" && !studio.isCircuit}
            aria-pressed={mobilePane === key}
            onClick={() => {
              setMobilePane(key)
              if (key === "matrix") setCenterTab("benchmarks")
              if (key === "copilot") setCopilotOpen(true)
            }}
            className={`flex min-h-12 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-md py-1 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
              mobilePane === key ? "bg-cyan-500/20 text-cyan-200" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      <HardwareStagingDrawer
        key={`${hardwareStagingOpen}:${selectedHardwareBackend}:${compiledPreview.sourceSha256}`}
        open={hardwareStagingOpen}
        onClose={() => setHardwareStagingOpen(false)}
        compiled={compiledPreview}
        initialBackend={selectedHardwareBackend}
        onStageStatus={setHardwareStagingStatus}
      />

      <RunInCliModal
        open={cliModalOpen}
        onClose={() => setCliModalOpen(false)}
        filename={activeCircuit.filename}
        source={source}
        qasm={compiledPreview.ok ? compiledPreview.openqasm3 : undefined}
        templateId={activeCircuit.id}
        shots={shots}
        seed={seed}
        noise={{
          depolarizing: NOISE_OPTIONS[noiseKey].config.depolarizing1Q,
          dephasing: NOISE_OPTIONS[noiseKey].config.depolarizing2Q,
          readout: NOISE_OPTIONS[noiseKey].config.readoutError,
        }}
        hardwareRequested={hardwareRequested}
        deepQecRequested={deepQecRequested}
        selectedBackend={selectedHardwareBackend}
        onBackendChange={selectHardwareBackend}
        defaultMatchedControl={includeMatchedControl}
      />

      <WorkbenchCommandPalette
        open={commandPaletteOpen}
        circuitMode={studio.isCircuit}
        horusCommands={commands.filter(c => c.name !== "/help").map(c => ({
          ...c, action: () => {
            if (["/github","/zenodo","/radar"].includes(c.name)) {
              setMobilePane("copilot")
              setCopilotOpen(true)
            }
            c.action()
          },
        }))}
        onOpenChange={setCommandPaletteOpen}
        starters={STARTER_CIRCUITS.map((s) => ({
          id: s.id,
          title: s.title,
          filename: s.filename,
          qubits: s.qubits,
        }))}
        onSelectStarter={(id) => {
          const found = STARTER_CIRCUITS.find((s) => s.id === id)
          if (found) selectStarter(found)
        }}
        onRunInBrowser={() => {
          collapseOnFirstInteraction()
          runSimulation(source, activeCircuit.filename, shots, noiseKey, undefined, seed, activeCircuit.id)
        }}
        onOpenDecisionMatrix={() => {
          setCenterTab("benchmarks")
          setMobilePane("matrix")
        }}
        onOpenEvidenceReceipt={() => {
          setCenterTab("receipt")
          setMobilePane("editor")
        }}
        onOpenFrontierDiscovery={() => {
          setCenterTab("frontier")
          setMobilePane("editor")
        }}
        onToggleThreeWayLens={() => setDiffViewOpen((p) => !p)}
        onOpenCliCapsule={() => setCliModalOpen(true)}
        onCopyQasm={handleExportQasm}
        onSetLayoutPreset={applyLayoutPreset}
        onToggleStarterRail={() => {
          if (isDesktopLg) setStarterRailOpen((p) => !p)
          else if (isFoldableMd) setFoldDrawerOpen((p) => !p)
          else setMobilePane((p) => p === "files" ? "editor" : "files")
        }}
        onAskCopilotOptimize={() => {
          setCopilotOpen(true)
          setRightTab("copilot")
          setMobilePane("copilot")
          setExternalPrompt("Explain this circuit and optimize its gate depth")
        }}
        onNavigate={(href) => { if (confirmLeave()) router.push(href) }}
      />
    </div>
  )
}
