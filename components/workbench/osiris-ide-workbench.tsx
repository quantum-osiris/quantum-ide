"use client"

import { compileForReview } from "@/lib/horus/native-routing"
import { NativeCompiler, NativeLauncher } from "./native-compiler"
import { TerminalLauncher } from "@/components/workbench/terminal-launcher"
import { useNativeNeon } from "@/components/neon-mode"

import { projectFilename } from "@/lib/osiris/language-files"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import dynamic from "next/dynamic"
import Link from "next/link"
import { takeStudioCircuit } from "@/lib/horus/studio-transfer"
import { useRouter } from "next/navigation"
import {
  AlertTriangle,
  ArrowLeftRight, Columns2, Rows2, ChevronsUpDown,
  BarChart3,
  BookOpen,
  Check,
  ChevronDown,
  Code2,
  Download,
  ExternalLink,
  FileCheck2,
  FileCode2,
  FolderOpen,
  GitBranch,
  GripHorizontal,
  History,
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
import { EvidenceLedger } from "@/lib/osiris/evidence-ledger"
import { buildWorkbenchContextSnapshot } from "@/lib/osiris/workbench-context"
import { ADAPTIVE_QEC_ID } from "@/lib/quantum/adaptive-qec"
import type { ResearchCase, ResearchFormat } from "@/lib/quantum/prospective"
import { tauEditorFile } from "@/lib/quantum/tau-family"
import { fitnessOf } from "@/lib/quantum/optimizer"
import { passSearchFor } from "@/lib/workbench/pass-search-client"
import { classifyExecutionTier } from "@/lib/quantum/tier-classifier"
import {
  compileLocalSource as compileSource,
  MAX_QUBITS,
  MAX_TABLEAU_QUBITS,
  usesTableau,
  type SimulationMode,
  sha256Hex,
  type SimulationResult,
} from "@/lib/quantum/engine"
import {
  buildEvidenceReceiptV2,
  buildEvidenceReceiptV3,
  type EvidenceReceiptBundleV2,
} from "@/lib/quantum/evidence-receipt"
import type { mintFrontierCandidateReceiptBundle, FrontierEvaluatedCandidate } from "@/lib/quantum/frontier-discovery"
import type { PassSearchResult } from "@/lib/quantum/optimizer"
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
import { PublicationTools } from "./publication-tools"
import { ProjectTree } from "./project-tree"
import type { LiveChunk } from "@/hooks/use-osiris-cli-stream"
import { useFocusTrap } from "@/hooks/use-focus-trap"
import { useOnceTrue } from "@/hooks/use-once-true"
import { InspectionProvider, InspectionReadout } from "./inspection-context"
import { compileInspection } from "@/lib/workbench/inspection"
import "./workbench-shell.css"
import { CircuitSuite } from "./circuit-suite"
import type { WorkbenchLayoutPreset } from "./command-palette"
import { DnaCodeEditor, type EditorLineRange } from "./dna-code-editor"
import type { PassComparisonPreview } from "./dna-qasm-diff-view"
import { EvidenceBadge } from "./evidence-badge"
import { HashValue } from "./hash-value"
import { FactList, ResultKindBadge } from "./result-kind"
import { RunStatus } from "./run-status"
import {
  addSessionRun,
  dryRunFacts,
  simulatorFacts,
  simulatorRun,
  type SessionRun,
} from "@/lib/workbench/result-provenance"
import type { MintedCandidateReceiptSummary } from "./frontier-discovery-panel"
import { HowItWorksDrawer } from "./how-it-works-drawer"
import type { PassSearchActionPayload } from "./pass-search-panel"
import { StudioDialogs, StudioExplorer, StudioFileBar, StudioTextEditor, useStudioProject } from "./studio-project"
import { useHorusAccount } from "./horus-account"
import { workspaceCommands, type WorkspaceActions } from "@/lib/horus/tools"
import { writeCloudProject } from "./cloud-project-write"
import { resolveRunWorkspace } from "./bluequbit-client"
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

const loading = (what: string) => function LoadingPanel() {
  return <p role="status" className="p-3 text-sm text-muted-foreground">Loading {what}…</p>
}
const loadingResearch = loading("research tools")
// Closed dialogs and unselected tabs load on first use, so they cost nothing on the first page load.
const HorusBackends = dynamic(() => import("./horus-backends").then(m => m.HorusBackends))
const HorusConnections = dynamic(() => import("./horus-connections").then(m => m.HorusConnections))
const BlueQubitPanel = dynamic(() => import("./bluequbit-panel").then(m => m.BlueQubitPanel))
const HardwareStagingDrawer = dynamic(() => import("./hardware-staging-drawer").then(m => m.HardwareStagingDrawer))
const RunInCliModal = dynamic(() => import("./run-in-cli-modal").then(m => m.RunInCliModal))
const WorkbenchCommandPalette = dynamic(() => import("./command-palette").then(m => m.WorkbenchCommandPalette))
const ProgramLibrary = dynamic(() => import("@/components/research/program-library").then(m => m.ProgramLibrary), { loading: loading("research programs") })
const StateQecPanel = dynamic(() => import("./state-qec-panel").then(m => m.StateQecPanel), { loading: loading("state inspection") })
const PassSearchPanel = dynamic(() => import("./pass-search-panel").then(m => m.PassSearchPanel), { loading: loading("pass search") })
const OsirisLiveTerminal = dynamic(() => import("./osiris-live-terminal").then(m => m.OsirisLiveTerminal), { loading: loading("simulation log") })
const BenchmarkMatrix = dynamic(() => import("./benchmark-matrix").then(m => m.BenchmarkMatrix), { loading: loading("backend matrix") })
const FrontierDiscoveryPanel = dynamic(() => import("./frontier-discovery-panel").then(m => m.FrontierDiscoveryPanel), { loading: loading("frontier discovery") })
const SessionRuns = dynamic(() => import("./session-runs").then(m => m.SessionRuns), { loading: loading("session runs") })
const EvidenceReceiptTab = dynamic(() => import("./evidence-receipt-tab").then(m => m.EvidenceReceiptTab), { loading: loading("receipt") })
const DnaQasmDiffView = dynamic(() => import("./dna-qasm-diff-view").then(m => m.DnaQasmDiffView), { loading: loading("3-way lens") })
// The Copilot brings the AI SDK with it. It mounts once its pane is on screen, then stays mounted.
const OsirisCopilotPanel = dynamic(() => import("./osiris-copilot-panel").then(m => m.OsirisCopilotPanel), { ssr: false, loading: loading("HORUS Copilot") })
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
  const nativeNeon = useNativeNeon()
  const { identity, openAccount, dialog: accountDialog } = useHorusAccount()
  const [connection, setConnection] = useState<"backends" | "drive" | "vercel" | null>(null)
  const [captureIssue, setCaptureIssue] = useState<string | null>(null)
  const [drawerState, setDrawerState] = useState<DrawerState>("collapsed")
  const [drawerHydrated, setDrawerHydrated] = useState(false)
  const [autoCollapsed, setAutoCollapsed] = useState(false)
  const [split, setSplit] = useState(false)
  const [inspectLarge, setInspectLarge] = useState(false)
  const [diffViewOpen, setDiffViewOpen] = useState(false)
  const [simExecutor, setSimExecutor] = useState<SimExecutor>(EXECUTOR_UI_THREAD)
  const [simComputeMs, setSimComputeMs] = useState<number>(0)
  const simReqIdRef = useRef(0)
  const programsDialog = useRef<HTMLDialogElement>(null)
  const [programsOpened, setProgramsOpened] = useState(false)
  const [researchItem, setResearchItem] = useState<ResearchCase | null>(null)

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
  // Guest hydration updates cloud readiness without changing identity. Remount
  // the private conversation only when its verified account or scope changes.
  const conversationKey = nativeNeon
    ? JSON.stringify([identity?.owner, identity?.orgId, identity?.workspaceId, identity?.role])
    : "legacy"
  const accountScope = JSON.stringify([isSignedIn, ownerId, orgId, workspaceId, identity?.owner, identity?.workspaceId])
  useLayoutEffect(() => {
    const pending = pendingFork.current
    if (pending && (activeCircuit !== pending.file || pending.scope !== accountScope || activeCloudProjectId)) {
      pendingFork.current = null
    }
  }, [activeCircuit, accountScope, activeCloudProjectId])
  const [shots, setShots] = useState<number>(1024)
  const [seed, setSeed] = useState<number>(42)
  // Keep runSimulation stable. Re-running the hydration effect on a mode change
  // would replace unsaved source with the initial circuit.
  const [simulationMode, setSimulationMode] = useState<SimulationMode>("auto")
  const modeRef = useRef<SimulationMode>("auto")
  const [noiseKey, setNoiseKey] = useState<"ideal" | "heron" | "qccd">("ideal")
  const [cliModalOpen, setCliModalOpen] = useState(false)
  const [hardwareStagingOpen, setHardwareStagingOpen] = useState(false)
  const [hardwareStagingStatus, setHardwareStagingStatus] = useState<"none" | "HARDWARE_STAGED">("none")
  const [hardwareRequested, setHardwareRequested] = useState(false)
  const [deepQecRequested, setDeepQecRequested] = useState(false)

  const router = useRouter()
  const [circuitView, setCircuitView] = useState(0)
  const [centeredPlacement, setCenteredPlacement] = useState(false)
  const [centerTab, setCenterTab] = useState<"visualizer" | "state" | "pass" | "terminal" | "benchmarks" | "runs" | "receipt" | "frontier">("visualizer")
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
  const [editorHeight, setEditorHeight] = useState<number | null>(null)
  const [editorMaximized, setEditorMaximized] = useState(false)
  const preMaximizeHeightRef = useRef<number>(EDITOR_DEFAULT_HEIGHT)
  const [executionTier, setExecutionTier] = useState<ExecutionTargetTier>("tier1_browser")
  const [selectedHardwareBackend, setSelectedHardwareBackend] = useState<HardwareTargetBackendId | "">("ibm_fez")
  const chooseTier = (tier: ExecutionTargetTier) => {
    setExecutionTier(tier)
    setHardwareRequested(tier === "tier3_hardware")
  }
  const selectHardwareBackend = (value: string) => {
    setSelectedHardwareBackend(isHardwareTargetBackendId(value) ? value : "")
    setHardwareStagingStatus("none")
  }
  const [includeMatchedControl, setIncludeMatchedControl] = useState<boolean>(true)
  const [blueOpen, setBlueOpen] = useState(false)
  const [cliMenuOpen, setCliMenuOpen] = useState(false)
  const cliMenuRef = useRef<HTMLDivElement>(null)
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const [isDesktopLg, setIsDesktopLg] = useState(false)
  const [isFoldableMd, setIsFoldableMd] = useState(false)
  const paletteMounted = useOnceTrue(commandPaletteOpen)
  const cliModalMounted = useOnceTrue(cliModalOpen)
  const stagingMounted = useOnceTrue(hardwareStagingOpen)
  const blueQubitMounted = useOnceTrue(blueOpen)
  const copilotMounted = useOnceTrue(copilotOpen && rightTab === "copilot" && (isDesktopLg || isFoldableMd || mobilePane === "copilot"))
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
    mode: SimulationMode
    noiseKey: "ideal" | "heron" | "qccd"
  } | null>(null)
  // In memory only: circuit results are not written to browser storage.
  const [sessionRuns, setSessionRuns] = useState<SessionRun[]>([])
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

      const mode = modeRef.current
      const tableau = usesTableau(compiled, mode)
      if (compiled.numQubits > MAX_QUBITS && !tableau) {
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
      const reqSha = sha256Hex(`${compiled.sourceSha256}:${compiled.qasmSha256}:${shotCount}:${seedToRun}:${preset}:${mode}`)
      ledger.recordExecutionIntent({
        requestId: reqKey,
        idempotencyKey: reqKey,
        requestSha256: reqSha,
        sourceSha256: compiled.sourceSha256,
        qasmSha256: compiled.qasmSha256,
        target: tableau ? "browser-stabilizer-tableau" : "browser-statevector-ts",
        hardware: false,
      })
      ledger.recordAuthDisposition({
        requestId: reqKey,
        idempotencyKey: reqKey,
        allowed: true,
        scope: "local:sim-only",
        signerStatus: "UNSIGNED",
        reason: tableau ? `[SIM] STABILIZER_TABLEAU (${compiled.numQubits}Q).` : `Browser statevector simulation (${compiled.numQubits}Q <= ${MAX_QUBITS}Q limit).`,
      })

      void runSimulationJob({
        kind: "simulate", mode,
        source: codeToRun,
        shots: shotCount,
        seed: seedToRun,
        noise: NOISE_OPTIONS[preset].config,
      }, { allowUiThreadFallback: compiled.numQubits <= MAX_QUBITS }).then(async (run) => {
        if (reqId !== simReqIdRef.current) return
        const sim = run.result
        const passProof =
          sim.ok && compiled.numQubits <= MAX_QUBITS && compiled.gates.length <= 400 ? await passSearchFor(codeToRun) : null
        // The proof runs in the worker. A newer run may have started while it was computing.
        if (reqId !== simReqIdRef.current) return
        const durationMs = Math.max(1, Math.round(run.wallMs))
        const execMode = run.executor === EXECUTOR_WORKER ? "web-worker-ts" : "ui-thread-ts"
        ledger.recordExecutionStart({
          requestId: reqKey,
          idempotencyKey: reqKey,
          executor: tableau ? "STABILIZER_TABLEAU" : "dna-lang-ts-statevector",
          executionMode: execMode,
        })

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
          noiseKey: preset, mode,
        })
        setSimExecutor(run.executor)
        if (sim.ok) {
          setSessionRuns((runs) => addSessionRun(runs, simulatorRun({
            filename, result: sim, executor: run.executor, noise: preset,
            receiptSha256: simulationBundle?.receipt.receipt_sha256 ?? null,
          })))
        }
        setSimComputeMs(run.computeMs)
        setTerminalLabel(`osiris sim ${filename} --shots ${shotCount} --seed ${seedToRun} --noise ${preset}`)

        const topLines = sim.topOutcomes
          .slice(0, 6)
          .map((o) => `  |${o.bitstring}⟩ : ${String(o.count).padStart(4, " ")} (${(o.observedProb * 100).toFixed(1)}%)`)
          .join("\n")

        const stdout = [
          `\x1b[36m${tableau ? "[SIM] STABILIZER_TABLEAU" : BROWSER_ENGINE_LABEL} · ${run.executor} · sim ${filename} --shots ${shotCount} --seed ${seedToRun} --noise ${preset}\x1b[0m`,
          !sim.ok ? sim.scientificNote : mode === "tableau" && !tableau
            ? "Non-Clifford operation detected. Used the statevector simulator." : null,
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
      }).catch(() => {
        if (reqId !== simReqIdRef.current) return
        setSimResult(null)
        setReceiptBundle(null)
        setSaveBanner("Local simulation stopped. Check worker availability or reduce the circuit size.")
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
    setResearchItem(item)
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
    async (wantedProjectId?: string | null, scope?: NonNullable<typeof identity>, signal?: AbortSignal) => {
      try {
        const query = scope ? "?" + new URLSearchParams({ orgId: scope.orgId, workspaceId: scope.workspaceId }) : ""
        const res = await fetch("/api/osiris/projects" + query, { cache: "no-store", signal })
        if (!res.ok) return
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean
          orgId?: string
          workspaceId?: string | null
          projects?: CloudProjectItem[]
          owner?: string
        } | null
        if (signal?.aborted || !data?.ok) return
        if (scope && (data.owner !== scope.owner || data.orgId !== scope.orgId || data.workspaceId !== scope.workspaceId)) return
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
          body: { ...(nativeNeon ? { orgId, workspaceId } : {}), projectId: activeCloudProjectId, expectedRevision: activeCloudRevision, language, sourceCode: source },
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
  }, [nativeNeon, isSignedIn, savingCloud, source, activeCloudProjectId, activeCloudRevision, cloudProjects, orgId, workspaceId, activeCircuit, syncCircuitToProject])

  // A Studio transfer is a one-time copy. Give edited files the same protection
  // when changing starters or projects as when opening a research record.
  const researchImportBusy = savingCloud || workerRunning
  const editorState = { source, savedSource, initialSource: activeCircuit.source, busy: researchImportBusy }
  const replacePrompt = (filename: string) => () => window.confirm(`Replace your unsaved editor changes with ${filename}?`)
  const inspectionModel = useMemo(() => compileInspection(source), [source])
  const compiledPreview = inspectionModel.compiled
  const selectedResearch = researchItem?.id === activeCircuit.id ? researchItem : undefined
  const isResultStale =
    !lastRunSnapshot ||
    lastRunSnapshot.filename !== activeCircuit.filename ||
    lastRunSnapshot.source !== source ||
    lastRunSnapshot.shots !== shots ||
    lastRunSnapshot.seed !== seed ||
    lastRunSnapshot.mode !== simulationMode ||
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
        void import("@/lib/quantum/prospective").then(({ researchSelection }) => {
          if (cancelled) return
          const selected = researchSelection(params)
          if (!selected) setSaveBanner("Unknown or conflicting research selection. No research circuit was loaded.")
          // The catalog loads on demand, so typing can start first. Never replace those edits.
          else if (!untouchedInitialBuffer.current) setSaveBanner("Editor changed while the research circuit was loading. Open it from Research programs.")
          else loadResearch(selected.item, selected.format)
        }).catch(() => {
          if (!cancelled) setSaveBanner("Research catalog failed to load. Reload the page to try again.")
        })
        return
      }
      const researchFile = tauEditorFile(params)
      if (researchFile) {
        setActiveCircuit(researchFile)
        setSource(researchFile.source)
        runSimulation(researchFile.source, researchFile.filename, 1024, "ideal")
        return
      }

      const runStarter = () => runSimulation(STARTER_CIRCUITS[0].source, STARTER_CIRCUITS[0].filename, 1024, "ideal")
      if (wantedTemplate) {
        void import("@/lib/osiris/marketplace").then(({ BUILTIN_MARKETPLACE_PACKAGES }) => {
          if (cancelled) return
          const pkg = BUILTIN_MARKETPLACE_PACKAGES.find((p) => p.slug === wantedTemplate)
          if (!pkg) return runStarter()
          // The catalog loads on demand, so typing can start first. Never replace those edits.
          if (!untouchedInitialBuffer.current) {
            setSaveBanner("Editor changed while the template was loading. Open the template link again.")
            return
          }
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
        }).catch(() => {
          if (cancelled) return
          setSaveBanner("Template catalog failed to load. Reload the page to try again.")
          runStarter()
        })
        return
      }

      runStarter()
    })

    if (nativeNeon) return () => { cancelled = true }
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
  }, [runSimulation, loadCloudWorkspace, loadResearch, loadLocalCircuit, openCapture, nativeNeon])

  // A change of account must not replay a one-time capture or replace the editor.
  // Invalidate pending cloud loads before exposing a different tenant's rail.
  const scopeOwner = identity?.owner
  const scopeOrg = identity?.orgId
  const scopeWorkspace = identity?.workspaceId
  const scopeRole = identity?.role
  useEffect(() => {
    if (!nativeNeon) return
    const controller = new AbortController()
    queueMicrotask(() => {
      if (controller.signal.aborted) return
      setOwnerId(scopeOwner ?? null)
      setIsSignedIn(Boolean(scopeOwner))
      setOrgId(scopeOrg ?? "")
      setWorkspaceId(scopeWorkspace ?? "")
      setCloudProjects([])
      setActiveCloudProjectId(null)
      setActiveCloudRevision(undefined)
      setCloudWriteIssue(null)
      setSavedSource(null)
      if (!(scopeOwner && scopeOrg && scopeWorkspace && scopeRole)) return
      const params = new URLSearchParams(window.location.search)
      const wanted = params.has("capture") ? null : params.get("project")
      void loadCloudWorkspace(wanted, {
        owner: scopeOwner, orgId: scopeOrg, workspaceId: scopeWorkspace, role: scopeRole,
      }, controller.signal)
    })
    return () => controller.abort()
  }, [nativeNeon, scopeOwner, scopeOrg, scopeWorkspace, scopeRole, loadCloudWorkspace])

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

  // The palette handles its own shortcut once it has been opened. Until then, open it from here.
  useEffect(() => {
    if (paletteMounted) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k") return
      e.preventDefault()
      if (!document.querySelector("dialog[open]")) setCommandPaletteOpen(true)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [paletteMounted])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") e.preventDefault()
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault()
        if (studio.active || !isSignedIn || (identity && !activeCloudProjectId)) studio.save()
        else void handleSaveToWorkspace()
      } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.isComposing && !e.defaultPrevented) {
        // Runs the visible primary action for a simulation or dry run. It never opens hardware staging.
        const button = document.querySelector<HTMLButtonElement>("[data-testid=run-in-browser-btn],[data-testid=run-preflight-btn]")
        if (!button || button.disabled) return
        e.preventDefault()
        button.click()
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
        e.preventDefault()
        if (isDesktopLg) setStarterRailOpen((prev) => !prev)
        else if (isFoldableMd) setFoldDrawerOpen((prev) => !prev)
        else setMobilePane((prev) => prev === "files" ? "editor" : "files")
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [isSignedIn, handleSaveToWorkspace, isDesktopLg, isFoldableMd, studio, identity, activeCloudProjectId])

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
        mode: simulationMode,
        noiseProfile: WORKER_NOISE[noiseKey],
        deepQecCliChecked: deepQecRequested,
        hardwareTrueChecked: hardwareRequested,
      }),
    [source, activeCircuit.filename, shots, seed, noiseKey, simulationMode, deepQecRequested, hardwareRequested],
  )

  // Search pass orderings off the UI thread, after typing pauses. Until it answers, the Copilot
  // snapshot has no search winner rather than one that belongs to an older buffer.
  const [passSearch, setPassSearch] = useState<{ source: string; result: PassSearchResult | null } | null>(null)
  const passSearchable = copilotMounted && compiledPreview.ok && compiledPreview.gates.length <= 400
  useEffect(() => {
    if (!passSearchable) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void passSearchFor(source).then((result) => {
        if (!cancelled) setPassSearch({ source, result })
      })
    }, 250)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [source, passSearchable])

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
        passSearch: passSearch?.source === source ? passSearch.result : null,
      }),
    [
      passSearch,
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
    (candidate: FrontierEvaluatedCandidate, mint: typeof mintFrontierCandidateReceiptBundle): MintedCandidateReceiptSummary | null => {
      const minted = mint(candidate, { shots, seed })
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

  const requestedEditorHeight = useMemo(() => {
    const base = editorHeight ?? EDITOR_DEFAULT_HEIGHT
    if (!editorMaximized) return base
    const expandedTarget = EDITOR_PADDING_PX + EDITOR_LINE_PX * 30
    return base >= expandedTarget ? EDITOR_MAX_HEIGHT : expandedTarget
  }, [editorHeight, editorMaximized])

  // The grid can shrink the editor to keep the inspector accessible. Preserve
  // the saved height across viewport changes and drag from the actual divider.
  const [measuredEditor, setMeasuredEditor] = useState<{ height: number; lines: number } | null>(null)
  const observeSource = useCallback((node: HTMLDivElement | null) => {
    const frame = node?.querySelector<HTMLElement>("[data-testid=dna-code-editor-viewport]")
    const input = frame?.querySelector("textarea")
    if (!frame || !input || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => {
      const height = frame.clientHeight
      if (!height || !input.clientHeight) return
      // clientHeight excludes the platform's horizontal scrollbar.
      const lines = visibleEditorLines(input.clientHeight)
      setMeasuredEditor(old => old?.height === height && old.lines === lines ? old : { height, lines })
    })
    observer.observe(frame)
    observer.observe(input)
    return () => observer.disconnect()
  }, [])
  const effectiveEditorHeight = measuredEditor?.height ?? requestedEditorHeight

  const commitEditorHeight = useCallback((nextPx: number) => {
    const clamped = clampEditorHeight(nextPx)
    setEditorMaximized(false)
    setInspectLarge(false)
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
      let latest: number | null = null

      const onMove = (ev: PointerEvent) => {
        latest = clampEditorHeight(startHeight + (ev.clientY - startY))
        setEditorMaximized(false)
        setInspectLarge(false)
        setEditorHeight(latest)
      }
      const onUp = () => {
        window.removeEventListener("pointermove", onMove)
        window.removeEventListener("pointerup", onUp)
        window.removeEventListener("pointercancel", onUp)
        if (latest !== null) writeEditorHeight(preferenceStorage(), latest)
      }
      window.addEventListener("pointermove", onMove)
      window.addEventListener("pointerup", onUp)
      window.addEventListener("pointercancel", onUp)
    },
    [collapseOnFirstInteraction, effectiveEditorHeight],
  )

  const preflightReport = useMemo(
    // Only the Tier 2 and Tier 3 strip shows this report.
    () => executionTier === "tier1_browser" ? null :
      computePreflightReadiness(source, {
        shots,
        filename: activeCircuit.filename,
      }),
    [executionTier, source, shots, activeCircuit.filename],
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
    setSessionRuns((runs) => addSessionRun(runs, {
      kind: "dry_run",
      filename: activeCircuit.filename,
      at: new Date().toISOString(),
      facts: dryRunFacts({ target: selectedHardwareBackend || null, shots }),
      sourceSha256: report.sourceSha256,
      qasmSha256: report.qasmSha256,
      outputSha256: null,
      receiptSha256: null,
      shots,
      counts: null,
      summary: `Heron ${report.routingCheck.heronNative2Q ?? "n/a"} · QCCD ${report.routingCheck.qccdNative2Q} native 2Q (modeled)`,
    }))
  }, [collapseOnFirstInteraction, source, shots, activeCircuit.filename, selectedHardwareBackend])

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
      setInspectLarge(false)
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

  const localForks = useMemo(() => sessionForks.map(file => ({
    id: file.id, name: file.title, file, sourceCode: file.source, updatedAt: "",
    language: file.language === "openqasm" ? "openqasm3" as const : "dnalang" as const,
  })), [sessionForks])

  const starterRailContent = (
    <aside
      aria-label="Starter templates and workspace files"
      className="wb-rail h-full min-w-0 overflow-y-auto rounded-xl border border-border bg-card space-y-2.5"
    >
      <StudioExplorer studio={studio} newAction={
        <button type="button" disabled={studio.busy || savingCloud}
          title={isSignedIn && !identity ? "Create a cloud circuit" : "Start an unsaved OpenQASM project"}
          onClick={() => {
            if (isSignedIn && !identity) void handleCreateNewCircuit()
            else studio.importSource({
              ...STARTER_CIRCUITS[3], qubits: 2, title: "New circuit", filename: "circuit.qasm", language: "openqasm",
              subtitle: "Local draft", source: 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\n\nh q[0];\ncx q[0], q[1];\nc = measure q;\n',
            })
          }}>
          <Plus size={14} aria-hidden /> New
        </button>
      } />
      {isSignedIn && (
        <section className="space-y-1.5 border-b border-border pb-2.5" data-testid="cloud-workspace-section">
          <h3 className="wb-group-title">Cloud workspace</h3>
          {!cloudProjects.length ? <p className="text-xs text-muted-foreground">Save a circuit to see it here.</p> :
            <ProjectTree cloud projects={cloudProjects} activeId={activeCloudProjectId} busy={researchImportBusy}
              open={project => { if (canOpenResearch(project.name)) selectCloudProject(project) }} />}
        </section>
      )}
      {localForks.length > 0 && (
        <section className="space-y-1.5 border-b border-border pb-2.5" data-testid="session-forks-section">
          <h3 className="wb-group-title">Workspace forks <GitBranch size={14} aria-hidden /></h3>
          <ProjectTree projects={localForks} activeId={activeCircuit.id} busy={researchImportBusy}
            open={project => selectStarter(project.file)} />
        </section>
      )}
      <h3 className="wb-group-title">Circuit library <FileCode2 size={14} aria-hidden /></h3>

      <ul className="space-y-1">
        {STARTER_CIRCUITS.map((item) => {
          const selected = activeCircuit.id === item.id
          return (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => selectStarter(item)}
                aria-pressed={selected}
                className={`w-full rounded-lg border px-2.5 py-1.5 text-left transition ${
                  selected
                    ? "border-cyan-500/40 bg-cyan-500/15 text-cyan-100"
                    : "border-transparent bg-[#0f1522]/70 text-slate-300 hover:border-[#223049] hover:text-slate-100"
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold">{item.title}</span>
                  <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-cyan-300">{item.qubits}Q</span>
                </div>
                <div className="mt-0.5 text-[11px] text-slate-400">{item.subtitle}</div>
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

  const resultFacts = simResult?.ok && lastRunSnapshot
    ? simulatorFacts({ executor: simExecutor, engine: simResult.receipt?.engine ?? null, shots: simResult.shots, seed: simResult.seed, noise: lastRunSnapshot.noiseKey })
    : []
  const simulating = executionTier === "tier1_browser"

  const inspections = [
    ["visualizer", "tab-visualizer", "Circuit & Topology", "Parallel gates and routing from the current source", "Circuit"],
    ["state", "tab-state", "State & QEC", "Reduced states and fault recovery", "QEC"],
    ["pass", "tab-pass", "Pass Search & Proof", "Seeded optimization and equivalence checks", "Proof"],
    ["benchmarks", "tab-decision-matrix", "Backend Matrix", "Backend comparison (simulated + cost estimates)", "Matrix"],
    ["terminal", "tab-terminal", terminalLabel.startsWith("worker ") ? "Run Log" : "Simulation Log", terminalLabel.startsWith("worker ") ? "HORUS worker output" : "Browser simulation output", "Log"],
    ["runs", "tab-session-runs", "Runs", "This session's simulations and dry runs, with comparison", "Runs"],
    ["receipt", "tab-evidence-receipt", "RFC 8785 Receipt", "Canonical simulation evidence and verification", "Receipt"],
    ["frontier", "tab-frontier-discovery", "Frontier Discovery", "Candidate circuits and local Pareto search", "Frontier"],
  ] as const
  const inspector = useRef<HTMLDivElement>(null)
  const focusInspection = () => requestAnimationFrame(() => {
    const dock = inspector.current
    if (!dock) return
    dock.scrollTop = 0
    if (isDesktopLg) setInspectLarge(true)
    else dock.scrollIntoView({ block: "start" })
  })
  const centerWorkbenchContent = (
    <InspectionProvider model={inspectionModel}
      clearLens={() => { setActiveLineRange(null); setActiveSourceLine(null) }}
      expectations={!isResultStale && simResult?.ok ? simResult.qubitExpectations ?? [] : []}>
    <section
      aria-label="Quantum code editor and simulation workbench"
      className="wb-center h-full min-w-0 overflow-x-hidden overflow-y-auto space-y-2 pr-0.5" data-circuit={studio.isCircuit}
    >
      <StudioFileBar studio={studio} compiled={compiledPreview} />
      {!studio.isCircuit ? <StudioTextEditor studio={studio} onChange={setSource} /> : <>
      <div className="wb-controls rounded-xl border border-border bg-card">
        <div className="wb-primary" data-testid="workbench-primary-toolbar">
          <div className="wb-document">
            <FileCode2 size={16} aria-hidden />
            <strong title={activeCircuit.filename}>{activeCircuit.filename}</strong>
            <span data-testid="canonical-execution-class-badge">
              {executionTier === "tier3_hardware" ? "STAGING" : executionTier === "tier2_preflight" ? "DRY RUN" : "[SIM]"}
            </span>
          </div>
          <div className="wb-tier" role="group" aria-label="Execution target tier" data-testid="execution-target-switcher">
            {([
              ["tier1_browser", "browser", "Browser Sim", "Tier 1: Browser Sim · Local simulation"],
              ["tier2_preflight", "preflight", "ISA Dry-Run", "Tier 2: ISA Dry-Run · Offline routing and cost estimates"],
              ["tier3_hardware", "hardware", "Hardware QPU", "Tier 3: Hardware QPU · Stage only"],
            ] as const).map(([id, key, title, tip]) =>
              <button type="button" key={id} data-testid={`exec-tier-${key}`} aria-pressed={executionTier === id}
                title={tip} onClick={() => chooseTier(id)}>{title}</button>
            )}
          </div>
          <select className="wb-tier-select" aria-label="Execution tier" value={executionTier}
            onChange={e => chooseTier(e.target.value as ExecutionTargetTier)}>
            <option value="tier1_browser">Browser Sim</option>
            <option value="tier2_preflight">ISA Dry-Run</option>
            <option value="tier3_hardware">Hardware QPU</option>
          </select>
          <select className="wb-target" value={selectedHardwareBackend} aria-label="Backend target"
            data-unused={executionTier === "tier1_browser"}
            title={executionTier === "tier1_browser"
              ? "Not used by Browser Sim, which runs on this device. Choose an IBM target for ISA Dry-Run and Hardware QPU, or open a provider panel."
              : "Choose an IBM staging target or open a provider panel. Browser simulation stays local."}
            data-testid="workbench-target-backend-select" disabled={!drawerHydrated}
            onChange={e => {
              const value = e.target.value
              if (value === "bluequbit") setBlueOpen(true)
              else if (value === "open_quantum") setConnection("backends")
              else selectHardwareBackend(value)
            }}>
            {!selectedHardwareBackend && <option disabled value="">Select a target</option>}
            <optgroup label="IBM staging target">
              {HARDWARE_TARGET_BACKENDS.map(b => <option key={b.id} value={b.id}>{b.shortLabel}</option>)}
            </optgroup>
            <optgroup label="Open provider panel">
              <option value="bluequbit">BlueQubit CPU</option>
              <option value="open_quantum">Open Quantum</option>
            </optgroup>
          </select>
            {blueQubitMounted && <BlueQubitPanel controller={{open:blueOpen, change:setBlueOpen}} key={ownerId ?? "guest"} triggerDisabled={!drawerHydrated} ownerId={isSignedIn ? ownerId : null} orgId={orgId}
              workspaceId={resolveRunWorkspace(cloudProjects, activeCloudProjectId, workspaceId)} projectId={activeCloudProjectId} source={source} shots={shots}
              onLoadExample={() => selectStarter(BLUEQUBIT_EXAMPLE, replacePrompt("the example"))} />}

          <div className="wb-run">
            {/* Dynamic Primary CTA bound to active Execution Target Tier */}
            {executionTier === "tier1_browser" ? (
              <button
                type="button"
                data-testid="run-in-browser-btn"
                onClick={() => {
                  collapseOnFirstInteraction()
                  if (deepQecRequested || (compiledPreview.ok && compiledPreview.numQubits > MAX_QUBITS && !usesTableau(compiledPreview, simulationMode))) {
                    setCliModalOpen(true)
                    return
                  }
                  runSimulation(source, activeCircuit.filename, shots, noiseKey, undefined, seed, activeCircuit.id)
                }}
                className="inline-flex items-center gap-1 rounded-md bg-cyan-500 px-2.5 py-1 text-xs font-semibold hover:bg-cyan-400"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                Compile &amp; Verify
              </button>
            ) : executionTier === "tier2_preflight" ? (
              <button
                type="button"
                data-testid="run-preflight-btn"
                onClick={handleRunPreflightCheck}
                className="inline-flex items-center gap-1 rounded-md bg-sky-400 px-2.5 py-1 text-xs font-semibold hover:bg-sky-300"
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
                className="inline-flex items-center gap-1 rounded-md border border-amber-400/60 bg-amber-500 px-2.5 py-1 text-xs font-semibold hover:bg-amber-400"
              >
                <Rocket className="h-3.5 w-3.5" aria-hidden="true" />
                Stage Hardware Dispatch
              </button>
            )}

          </div>
          <button type="button" aria-label="Save" title="Save a project revision" className="wb-save"
            onClick={() => isSignedIn && !studio.active && (!identity || activeCloudProjectId) ? void handleSaveToWorkspace() : studio.save()}
            disabled={savingCloud || studio.busy || !source.trim() && (!isSignedIn || studio.active || !!identity)}>
            {saveBanner ? <Check size={15} aria-hidden /> : <Save size={15} aria-hidden />}
            <span>{savingCloud ? "Saving…" : "Save"}</span>
          </button>
            {/* Grouped Secondary CLI & Export Controls with Inline Explanation */}
            <div ref={cliMenuRef}>
              <button
                type="button"
                aria-expanded={cliMenuOpen}
                aria-haspopup="dialog"
                aria-label="View and export options"
                title="View and export options"
                data-testid="cli-export-menu-btn"
                onClick={() => setCliMenuOpen((prev) => !prev)}
                className={`inline-flex items-center gap-1 rounded-md border px-1 py-1 text-xs font-medium transition sm:px-2 ${
                  cliMenuOpen || deepQecRequested || hardwareRequested
                    ? "border-cyan-500/50 bg-cyan-500/15 text-cyan-100"
                    : "border-[#24324c] bg-[#101828] text-slate-200 hover:border-cyan-500/40"
                }`}
              >
                <Terminal className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
                <span className="wb-view-text">View / Export</span>
                <ChevronDown className="hidden h-3 w-3 text-slate-400 sm:inline" aria-hidden="true" />
              </button>

              <div
                role="dialog"
                aria-label="CLI execution capsule flags and OpenQASM export options"
                data-testid="cli-export-popover"
                hidden={!cliMenuOpen}
                className="wb-view-menu absolute right-1 top-full z-30 w-80 space-y-2.5 rounded-lg border border-input bg-card p-3 text-xs text-foreground shadow-xl"
              >
                <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              aria-pressed={editorMaximized}
              data-testid="toggle-maximize-editor"
              onClick={() => { setCliMenuOpen(false); handleToggleMaximizeEditor() }}
              title={editorMaximized ? "Restore custom editor height" : "Maximize editor viewport"}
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
              <span className="inline">{editorMaximized ? "Restore" : "Maximize"}</span>
            </button>

                </div>
                <WorkspacePresenceBar activeFile={activeCircuit.filename} />
                <h3 className="font-semibold">CLI &amp; Export</h3>
                <div className="flex items-start gap-2 rounded-md border border-slate-800 bg-slate-950/90 p-2 text-[11px] text-slate-300">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-400" aria-hidden="true" />
                  <span>
                    Local limits are {MAX_QUBITS} statevector qubits and {MAX_TABLEAU_QUBITS} Clifford tableau qubits ({" "}
                    <code className="text-emerald-300">SIMULATED · hardware=false</code>). The flags below configure
                    content-addressed <code className="text-cyan-300">osiris-cli</code> capsules rather than in-browser execution.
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

        </div>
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

        <div data-testid="live-proof-telemetry" className="wb-telemetry">
          <label title="Clifford circuits support up to 256 qubits. Non-Clifford gates need the 12-qubit statevector engine.">Engine
            <select aria-label="Simulation engine" data-testid="simulation-engine" value={simulationMode}
              onChange={event => {
                const value = event.target.value as SimulationMode
                modeRef.current = value
                setSimulationMode(value)
              }}>
              <option value="auto">Auto</option>
              <option value="statevector">Statevector</option>
              <option value="tableau">Stabilizer</option>
            </select>
          </label>
          <label>Noise:<select value={noiseKey} onChange={e => setNoiseKey(e.target.value as typeof noiseKey)}>
            <option value="ideal">Ideal</option><option value="heron">Heron r2</option><option value="qccd">QCCD</option>
          </select></label>
          <label>Shots:<select value={shots} onChange={e => setShots(Number(e.target.value))}>
            <option value={256}>256</option><option value={1024}>1,024</option><option value={4096}>4,096</option>
          </select></label>
          <label>Seed:<input type="number" min={0} max={4294967295} value={seed} data-testid="sim-seed-input"
            style={{width: Math.max(5, String(seed).length+3)+"ch"}}
            onChange={e => {
              const v = Number(e.target.value)
              setSeed(Number.isFinite(v) && v >= 0 ? Math.min(4294967295, Math.floor(v)) : 42)
            }} /></label>
          <div className="wb-stats">
            <span>Depth <b>{compiledPreview.ok ? compiledPreview.metrics.depth : "—"}</b></span>
            <span title="Logical circuit cost before routing" className="wb-fitness">Fitness <b>{compiledPreview.ok ? fitnessOf(compiledPreview.metrics) : "—"}</b></span>
            {tierDecision.isDynamicCptp ? <button type="button" data-testid="dynamic-cptp-plane-badge"
              title={tierDecision.dynamicReasons.join(" · ")} onClick={() => setCliModalOpen(true)}>Dynamic CPTP</button> :
              <button type="button" data-testid="unitary-proof-status" onClick={() => revealTab("pass")}
                title="Open Pass Search & Proof to check unitary equivalence">Unitary proof</button>}
          </div>
        </div>
        {compiledPreview.schedule && <p className="px-3 text-xs">Ideal idle · QASM retains timing</p>}
        {compiledPreview.ok && simulationMode === "tableau" && !usesTableau(compiledPreview, simulationMode) &&
          <p className="px-3 text-xs text-muted-foreground">Non-Clifford gates require statevector simulation.</p>}
        {compiledPreview.ok && compiledPreview.numQubits > MAX_QUBITS && !usesTableau(compiledPreview, simulationMode) &&
          <p className="px-3 text-xs text-amber-300" data-testid="exceeds-browser-limit-badge">&gt;{MAX_QUBITS}Q · Requires osiris-cli</p>}
        {/* Tier 2 & Tier 3 Persistent Pre-Flight Readiness Strip (ISA + SWAP Inflation + Modeled HQC/Cost + BYOK Vault) */}
        {preflightReport && (executionTier === "tier2_preflight" || executionTier === "tier3_hardware") && (
          <div
            data-testid="preflight-readiness-strip"
            className="wb-strip border-b border-[#182234] bg-[#080d17] px-3 py-2 text-[11px] space-y-2"
          >
            <div className="wb-strip-rows flex flex-wrap items-center justify-between gap-2 font-mono">
              <div className="flex flex-wrap items-center gap-2">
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
                <HashValue label="Source" value={preflightReport.sourceSha256} />
              </div>

              <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
                <span className="wb-strip-target text-muted-foreground">
                  {HARDWARE_TARGET_BACKENDS.find(target => target.id === selectedHardwareBackend)?.label ?? "Select a target above"}
                </span>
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

            {/* The estimates fold to one line, so a dry run leaves the editor in view. */}
            {preflightReport.ok && (
              <details className="wb-estimates" data-testid="preflight-estimates">
                <summary>
                  <span>Heron r2 <strong>{preflightReport.routingCheck.heronNative2Q ?? "n/a"}</strong> native 2Q{" "}
                    <span className="wb-detail">(+{preflightReport.routingCheck.heronSwaps ?? 0} SWAPs{preflightReport.routingCheck.heronProcessFidelity !== null &&
                      `, est. survival ${(preflightReport.routingCheck.heronProcessFidelity * 100).toFixed(1)}%`})</span></span>
                  <span>QCCD offline model <strong>{preflightReport.routingCheck.qccdNative2Q}</strong> native 2Q{" "}
                    <span className="wb-detail">(est. survival {(preflightReport.routingCheck.qccdProcessFidelity * 100).toFixed(1)}%)</span></span>
                  <span className="text-muted-foreground">{preflightReport.costEstimate.evidenceLabel} · show costs</span>
                  {preflightReport.routingCheck.inflationWarning && (
                    <span className="font-semibold text-accent">High SWAP inflation</span>
                  )}
                </summary>
              <div className="mt-2 grid gap-2 sm:grid-cols-3 font-mono text-[10.5px]">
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
              {preflightReport.routingCheck.inflationWarning && (
              <div
                role="note"
                data-testid="preflight-swap-inflation-alert"
                className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded border border-amber-500/40 bg-amber-950/35 px-2.5 py-1.5 text-[11px] text-amber-200"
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
              </details>
            )}
          </div>
        )}

        {activeCircuit.id.startsWith("studio-") && (
          <p role="status" data-testid="studio-transfer-status" className="border-b border-border bg-muted px-3 py-1.5 text-xs text-foreground">
            HORUS · Local copy of a legacy transfer. Save to keep this revision.
            {compiledPreview.ok && compiledPreview.numQubits > MAX_QUBITS &&
              ` ${compiledPreview.numQubits} qubits exceed the ${MAX_QUBITS}-qubit statevector limit. ${usesTableau(compiledPreview, simulationMode) ? "Run locally with Stabilizer." : "Editor only."}`}
          </p>
        )}
        {selectedResearch && (
          <p role="status" data-testid="research-status" className="border-b border-slate-800 bg-slate-950 px-3 py-1.5 text-xs text-cyan-200">
            {source !== activeCircuit.source
              ? "Edited copy. The library verification no longer applies. Compile edited 0.5 DNA with dnalang-core."
              : selectedResearch.qubits > MAX_QUBITS && !usesTableau(compiledPreview, simulationMode)
                ? `Offline ideal reference · ${selectedResearch.qubits} qubits exceed the ${MAX_QUBITS}-qubit simulator limit. Edit or export only.`
                : "Exact catalog pair · local ideal reference · idle time has no physical evolution."}
          </p>
        )}
        <div className="wb-views">
          <div role="group" aria-label="Editor view">
            <button type="button" aria-pressed={!diffViewOpen} onClick={()=>{setDiffViewOpen(false);setInspectLarge(false)}}><Code2 size={14}/> Source</button>
            <button type="button" data-testid="toggle-diff-view" aria-pressed={diffViewOpen}
              onClick={()=>{collapseOnFirstInteraction();setDiffViewOpen(true)}}><ArrowLeftRight size={14}/> 3-Way Lens</button>
          </div>
          <NativeLauncher />
          <PublicationTools mode={simulationMode} source={source} filename={activeCircuit.filename} result={isResultStale ? null : simResult}
            shots={shots} seed={seed} noiseKey={noiseKey} scope={identity} projects={isSignedIn ? cloudProjects : []} />
          <div role="group" aria-label="Viewport layout" className="wb-layout">
            <button type="button" aria-pressed={!split} aria-label="Stacked" title="Stacked"
              onClick={()=>{setSplit(false);setInspectLarge(false)}}><Rows2 size={14}/><span>Stacked</span></button>
            <button type="button" aria-pressed={split} aria-label="Side-by-Side Split" title="Side-by-Side Split"
              onClick={()=>setSplit(true)}><Columns2 size={14}/><span>Split</span></button>
          </div>
        </div>
      </div>
      <div className="wb-stage" data-split={split} data-expand={inspectLarge && !editorMaximized}>
      <div className="wb-editor-card rounded-xl border border-border bg-card" data-lens={diffViewOpen}>
        <div ref={observeSource} className="wb-source" hidden={diffViewOpen}>
        {/* Line-Numbered, Syntax-Colored Code Editor with Per-Gene Gate-Cost Pills */}
        <DnaCodeEditor
          source={source}
          onChange={(next) => {
            collapseOnFirstInteraction()
            setActiveLineRange(null)
            setActiveSourceLine(null)
            setSource(next)
          }}
          compiled={compiledPreview}
          activeSourceLine={activeSourceLine}
          onSelectSourceLine={setActiveSourceLine}
          activeLineRange={activeLineRange}
          onSelectLineRange={setActiveLineRange}
          showAsk={!copilotOpen || rightTab !== "copilot"}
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
          editorHeightPx={editorMaximized ? requestedEditorHeight : editorHeight}
        />

        {/* Accessible Draggable Horizontal Splitter (WAI-ARIA Window Splitter Pattern) */}
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize code editor height"
          aria-valuemin={Math.min(EDITOR_MIN_HEIGHT, effectiveEditorHeight)}
          aria-valuemax={Math.max(EDITOR_MAX_HEIGHT, effectiveEditorHeight)}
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
          <span>{measuredEditor?.lines ?? visibleEditorLines(requestedEditorHeight)} visible lines</span>
          <GripHorizontal className="h-3.5 w-3.5 text-slate-500 group-hover:text-cyan-300" aria-hidden="true" />
          <span className="hidden sm:inline">Drag or ↑/↓ to resize</span>
        </div>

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

      <div ref={inspector} className="wb-inspection scroll-mt-16 rounded-xl border border-border bg-card">
        <div className="wb-dock">
        <div className="wb-tabs" role="tablist" aria-label="Inspection panels" data-testid="inspection-tab-bar">
          {inspections.map(([id, testId, title, description, compact], index) => (
            <button key={id} type="button" role="tab" id={`inspection-${id}`} aria-controls="active-inspection"
              aria-selected={centerTab === id} tabIndex={centerTab === id ? 0 : -1} data-testid={testId}
              onKeyDown={e => {
                const count = inspections.length
                const target = e.key === "Home" ? 0 : e.key === "End" ? count - 1
                  : e.key === "ArrowLeft" ? (index + count - 1) % count
                  : e.key === "ArrowRight" ? (index + 1) % count : null
                if (target === null) return
                e.preventDefault()
                const tab = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[target]
                tab?.focus({ preventScroll: true })
                tab?.click()
              }}
              aria-label={title} title={title + " · " + description} onClick={e => {
                setCenterTab(id)
                e.currentTarget.scrollIntoView({block:"nearest", inline:"nearest"})
                focusInspection()
              }}>
              <span className="wb-title">{title}</span><span className="wb-short">{compact}</span>
            </button>
          ))}
        </div>
        <button type="button" className="wb-expand" title={inspectLarge?"Restore editor":"Expand inspector"}
          aria-label={inspectLarge?"Restore editor":"Expand inspector"} aria-pressed={inspectLarge}
          onClick={()=>{setEditorMaximized(false);setInspectLarge(!inspectLarge)}}><ChevronsUpDown size={15} /></button>
        </div>
        <div role="tabpanel" id="active-inspection" aria-labelledby={`inspection-${centerTab}`} tabIndex={0}>
        <div className="wb-inspection-summary">
          <span>{inspections.find(([id]) => id === centerTab)?.[3]}</span>
          <InspectionReadout />
        </div>
        {centerTab === "visualizer" ? (
          <div>
            <div className="p-3 space-y-2.5">
              {compiledPreview.ok ? (
                <CircuitSuite
                  mode={circuitView} setMode={setCircuitView}
                  centered={centeredPlacement} setCentered={setCenteredPlacement}
                  compiled={compiledPreview}
                  source={source}
                  activeSourceLine={activeSourceLine}
                  activeLineRange={activeLineRange}
                  onSelectSourceLine={(ln) => {
                    setActiveLineRange(null)
                    setActiveSourceLine(ln)
                  }}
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
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold">Measurement histogram</h3>
                    <ResultKindBadge kind="simulator" />
                    <EvidenceBadge label="MEASURED" />
                    {isResultStale && <strong className="text-xs text-accent">From an earlier version or setting</strong>}
                    {simResult.receipt && <HashValue label="Result" value={simResult.receipt.output_sha256} className="ml-auto"
                      title="Covers counts, shots, seed, noise and OpenQASM. An identical rerun gives the same value." />}
                  </div>
                  <FactList label="Simulation conditions" facts={resultFacts} />
                  <p className="font-mono text-[11px] text-muted-foreground">
                    CLASSICAL_SIMULATOR ·{" "}
                    {simResult.receipt?.engine === "STABILIZER_TABLEAU" ? "[SIM] STABILIZER_TABLEAU" : "[SIM] Statevector"} · SIMULATED · hardware=false · {simExecutor} · {formatComputeMs(simComputeMs)} · bitstrings q[n-1]…q[0]
                  </p>
                  <div className="space-y-1.5">
                    {simResult.topOutcomes.slice(0, 6).map((row) => (
                      <div key={row.bitstring} className="flex items-center gap-2 font-mono text-xs">
                        <span title={row.bitstring} className="max-w-[35%] min-w-16 overflow-x-auto whitespace-nowrap text-cyan-300">|{row.bitstring}⟩</span>
                        <div className="h-2.5 flex-1 rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className="result-bar"
                            data-kind="simulator"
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
          <StateQecPanel source={source} simResult={simResult} stale={isResultStale} shots={shots} seed={seed}
            onSyncFaultToEditor={activeCircuit.id === ADAPTIVE_QEC_ID && !studio.active ? (updatedSource, faultLabel) => {
              if (!canOpenResearch("the adaptive fault variant")) return
              collapseOnFirstInteraction()
              setSource(updatedSource)
              runSimulation(updatedSource, activeCircuit.filename, shots, noiseKey, `Injected fault target: ${faultLabel}`, seed, activeCircuit.id)
            } : undefined} />
        ) : centerTab === "pass" ? (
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
        ) : centerTab === "runs" ? (
          <SessionRuns runs={sessionRuns} />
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
      </div>
      </div>
      </>}
    </section>
    </InspectionProvider>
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
    focusInspection()
    setMobilePane(tab === "benchmarks" ? "matrix" : "editor")
    requestAnimationFrame(() => document.querySelector('[data-testid="tab-' +
      (tab === "receipt" ? "evidence-receipt" : tab === "benchmarks" ? "decision-matrix" : tab === "runs" ? "session-runs" : tab) + '"]')?.scrollIntoView({ block: "nearest" }))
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
    runs: studio.isCircuit && (() => revealTab("runs")),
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
      <div role="group" aria-label="Workbench tools" className="horus-tools flex shrink-0 gap-1 border-b border-border bg-muted/50 p-1.5">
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
            <span className="min-w-0">{title}</span>
          </button>
        ))}
      </div>

      <div className="flex-1 min-h-0 overflow-hidden p-3">
        <div className="h-full" hidden={rightTab !== "copilot"}>
          {copilotMounted && <OsirisCopilotPanel
            key={conversationKey}
            expectedOwner={identity?.owner ?? null}
            onOpenAccount={openAccount}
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
          />}
        </div>
        <div className="h-full overflow-y-auto" hidden={rightTab !== "radar"}>
          {visitedTools.radar && <OsirisResearchRadarPanel
            key={conversationKey}
            expectedOwner={identity?.owner ?? null}
            initialWorkspaceId={workspaceId}
            onOpenAccount={openAccount}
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
    <NativeCompiler compileForReview={compileForReview} source={source} filename={activeCircuit.filename} bufferId={activeCircuit.id} circuit={studio.isCircuit}
      shots={shots} seed={seed} noiseKey={noiseKey} scope={conversationKey}>
    <div
      data-testid="workbench-root-shell"
      className="wb-shell mx-auto flex w-full max-w-[2048px] flex-col gap-2 px-3 py-2 pb-[calc(4.5rem+env(safe-area-inset-bottom))] sm:px-4 md:pb-2.5 lg:h-[calc(100dvh-5.4rem)] lg:overflow-hidden"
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
        {programsOpened && <ProgramLibrary onLoad={(item, format) => {
          if (!canOpenResearch(`${item.id}.${format}`)) return
          studio.close()
          setExternalPrompt(null)
          loadResearch(item, format)
        }} />}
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
            <TerminalLauncher key={accountScope} source={source} filename={activeCircuit.filename} />
            <button type="button" data-testid="research-programs-open" aria-haspopup="dialog"
              className="inline-flex min-h-7 items-center gap-1 rounded border border-cyan-800 px-2 text-xs text-cyan-200 hover:bg-cyan-900/40"
              onClick={() => { setProgramsOpened(true); programsDialog.current?.showModal() }}>
              <BookOpen size={14} aria-hidden /> <span className="max-md:sr-only">Research programs</span>
            </button>
          <span data-testid="sim-executor" className="sr-only">{simExecutor}</span>
          <button type="button" className="shrink-0 rounded px-1 py-1 font-sans font-semibold text-primary hover:bg-muted sm:hidden"
            onClick={() => setCommandPaletteOpen(true)}>Tools</button>
          <button type="button" className="shrink-0 rounded px-1.5 py-1 font-sans font-semibold text-primary hover:bg-muted"
            onClick={() => setConnection("backends")}>Backends</button>
          <button type="button" className="shrink-0 rounded px-1.5 py-1 font-sans font-semibold text-primary hover:bg-muted"
            aria-label="Workspace account" title={identity ? "Signed in to Neon" : "Check Neon workspace access"} onClick={openAccount}>{identity ? "Neon · " + identity.role : "Neon access"}</button>
          {studio.isCircuit ? (
            <RunStatus
              kind={simulating ? "simulator" : "dry_run"}
              kindText={executionTier === "tier3_hardware" ? "STAGING ONLY" : undefined}
              facts={simulating ? resultFacts : dryRunFacts({ target: selectedHardwareBackend || null, shots })}
              stale={simulating && isResultStale && lastRunSnapshot !== null}
              outputSha256={simulating && !isResultStale ? simResult?.receipt?.output_sha256 : null}
              receiptSha256={simulating && !isResultStale ? receiptBundle?.receipt.receipt_sha256 : null}
              runCount={sessionRuns.length}
              onOpenReceipt={() => revealTab("receipt")}
              onOpenRuns={() => revealTab("runs")}
            >
              <span role="status" className="inline-flex min-w-0 items-center gap-1.5">
                <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-muted-foreground" />
                {executionTier === "tier2_preflight" ? "Nothing executed" : executionTier === "tier3_hardware" ? "No hardware result" : isResultStale && simResult ? "Run out of date" : simResult?.ok ? (simExecutor === EXECUTOR_WORKER ? "Last simulation: Web Worker" : "Last simulation: UI thread") : "Simulator not verified"}
              </span>
            </RunStatus>
          ) : <span role="status">Local document</span>}
          {saveBanner && <span role="status" className="text-secondary">{saveBanner}</span>}
          <div className="ml-auto hidden lg:flex">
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
      <div className="min-h-0 min-w-0 lg:flex lg:flex-1 lg:gap-1.5">
        <nav aria-label="Workbench activity bar" data-testid="activity-bar"
          className={`wb-activity hidden ${starterRailOpen ? "min-[1600px]:flex" : "lg:flex"}`}>
          {([
            ["Circuits", FolderOpen, "Circuits and files (Ctrl+B)", starterRailOpen, () => setStarterRailOpen((prev) => !prev)],
            ["Runs", History, "Session runs and comparison", centerTab === "runs", () => revealTab("runs")],
            ["Matrix", BarChart3, "Backend matrix", centerTab === "benchmarks", () => revealTab("benchmarks")],
            ["Receipt", FileCheck2, "RFC 8785 receipt", centerTab === "receipt", () => revealTab("receipt")],
            ["Copilot", Sparkles, "HORUS Copilot pane", copilotOpen, () => setCopilotOpen((prev) => !prev)],
          ] as const).map(([label, Icon, title, pressed, act]) => (
            <button key={label} type="button" title={title} aria-pressed={pressed} onClick={act}
              disabled={!studio.isCircuit && label !== "Circuits" && label !== "Copilot"}>
              <Icon size={16} aria-hidden /> {label}
            </button>
          ))}
        </nav>
        <div className="min-h-0 min-w-0 lg:flex-1">
        <ResizablePanelGroup direction="horizontal"
          className="gap-1.5 max-lg:grid! max-lg:h-auto! max-lg:overflow-visible! md:max-lg:grid-cols-12">
          <ResizablePanel defaultSize={17} minSize={13} maxSize={28}
            className={`min-h-0 min-w-0 md:max-lg:hidden lg:h-full ${mobilePane === "files" ? "" : "max-md:hidden"} ${starterRailOpen ? "" : "lg:hidden"}`}>
            {starterRailContent}
          </ResizablePanel>
          <ResizableHandle withHandle disabled={!isDesktopLg || !starterRailOpen}
            className={`bg-border hover:bg-primary/40 ${starterRailOpen ? "max-lg:hidden" : "hidden"}`} />
          <ResizablePanel defaultSize={55} minSize={34}
            className={`min-w-0 min-h-0 lg:h-full ${copilotOpen ? "md:max-lg:col-span-7" : "md:max-lg:col-span-12"} ${mobilePane === "editor" ? "" : "max-md:hidden"}`}>
            {centerWorkbenchContent}
          </ResizablePanel>
          <ResizableHandle withHandle disabled={!isDesktopLg || !copilotOpen}
            className={`bg-border hover:bg-primary/40 ${copilotOpen ? "max-lg:hidden" : "hidden"}`} />
          <ResizablePanel defaultSize={28} minSize={24} maxSize={48}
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

      {stagingMounted && <HardwareStagingDrawer
        key={`${hardwareStagingOpen}:${selectedHardwareBackend}:${compiledPreview.sourceSha256}`}
        open={hardwareStagingOpen}
        onClose={() => setHardwareStagingOpen(false)}
        compiled={compiledPreview}
        initialBackend={selectedHardwareBackend}
        onStageStatus={setHardwareStagingStatus}
      />}

      {cliModalMounted && <RunInCliModal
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
      />}

      {paletteMounted && <WorkbenchCommandPalette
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
        settings={[
          { label: "Target: Browser Sim", active: executionTier === "tier1_browser", action: () => chooseTier("tier1_browser") },
          { label: "Target: ISA Dry-Run", active: executionTier === "tier2_preflight", action: () => chooseTier("tier2_preflight") },
          { label: "Target: Hardware QPU (staging only)", active: executionTier === "tier3_hardware", action: () => chooseTier("tier3_hardware") },
          ...([256, 1024, 4096].map((n) => ({ label: `Shots: ${n.toLocaleString("en-US")}`, active: shots === n, action: () => setShots(n) }))),
          ...(([["ideal", "Ideal"], ["heron", "Heron r2 preset"], ["qccd", "QCCD preset"]] as const).map(([key, name]) => (
            { label: `Noise: ${name}`, active: noiseKey === key, action: () => setNoiseKey(key) }))),
        ]}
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
      />}
    </div>
    </NativeCompiler>
  )
}
