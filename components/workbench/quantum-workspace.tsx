"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FileCode2,
  FolderKanban,
  Layers,
  MessageSquare,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TerminalSquare,
  Trash2,
  Upload,
  X,
} from "lucide-react"
import { useEscapeKey } from "@/hooks/use-escape-key"
import {
  BRAND_STORAGE_KEY,
  type BrandConfig,
  DEFAULT_BRAND_CONFIG,
  sanitizeBrandConfig,
} from "@/lib/brand/config"
import {
  compileSource,
  getQecCodeSpec,
  type NoiseConfig,
  QUANTUM_TEMPLATES,
  type QecCodeId,
  type QecDecodeResult,
  runQecSyndromeCheck,
  sha256Hex,
  type SimulationResult,
  simulateSource,
} from "@/lib/quantum/engine"
import { resolveQuantumRun, type ResolvedRun, type RunRefusal } from "@/lib/quantum/run-fallback"
import {
  analyzeCircuitWithTeam,
  type ChannelMessage,
  INITIAL_CHANNELS,
  INITIAL_MESSAGES,
  INITIAL_OPPORTUNITIES,
  INITIAL_PROJECTS,
  INITIAL_TASKS,
  MEASURED_QEC_FEZ_ROWS,
  type ResearchOpportunity,
  type TopicChannel,
  VERIFIED_EVIDENCE_LEDGER,
  type WorkspaceProject,
  type WorkspaceTask,
} from "@/lib/quantum/workspace-data"
import { summarizeEvidenceKpi } from "@/lib/brand/qal-canonical"
import { canVerifyTask, demoteUnbackedVerified, nextManualStatus, projectForOpportunity } from "@/lib/quantum/task-gate"
import { CircuitDiagram } from "./circuit-diagram"
import { WorkspacePresenceBar } from "./workspace-presence"

export type WorkspaceView = "command" | "workbench" | "qec" | "projects" | "teams" | "research"

interface NotebookCell {
  id: string
  kind: "code" | "markdown"
  title: string
  source: string
  shots: number
  seed: number
  noisePreset: "ideal" | "qccd" | "heron"
  lastResult: SimulationResult | null
  previousCounts: Record<string, number> | null
}

const GATE_DEPS = { templates: QUANTUM_TEMPLATES, sha256Hex }

const NOISE_PRESETS: Record<"ideal" | "qccd" | "heron", { label: string; config: NoiseConfig }> = {
  ideal: {
    label: "Noiseless Exact Statevector",
    config: { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 },
  },
  qccd: {
    label: "QCCD Trapped-Ion Profile (p2=0.15%, ro=0.3%)",
    config: { depolarizing1Q: 0.0003, depolarizing2Q: 0.0015, readoutError: 0.003 },
  },
  heron: {
    label: "Planar Transmon Profile (p2=0.6%, ro=1.2%)",
    config: { depolarizing1Q: 0.001, depolarizing2Q: 0.006, readoutError: 0.012 },
  },
}

const STORAGE_KEYS = {
  projects: "helix.workspace.projects.v1",
  tasks: "helix.workspace.tasks.v1",
  channels: "helix.workspace.channels.v1",
  messages: "helix.workspace.messages.v1",
  // v2: opportunities carry projectId; the expired NSF POSE card became PESOSE (NSF 26-506).
  opportunities: "helix.workspace.opportunities.v2",
  cells: "helix.workspace.cells.v1",
}

function computeTvd(
  countsA: Record<string, number>,
  countsB: Record<string, number>,
): number {
  const totalA = Object.values(countsA).reduce((a, b) => a + b, 0) || 1
  const totalB = Object.values(countsB).reduce((a, b) => a + b, 0) || 1
  const keys = new Set([...Object.keys(countsA), ...Object.keys(countsB)])
  let sum = 0
  for (const k of keys) {
    sum += Math.abs((countsA[k] ?? 0) / totalA - (countsB[k] ?? 0) / totalB)
  }
  return Number((0.5 * sum).toFixed(4))
}

const INITIAL_NOTEBOOK_CELLS: NotebookCell[] = [
  {
    id: "cell-1",
    kind: "markdown",
    title: "Experiment Protocol",
    source:
      "### Entanglement & Syndrome Verification Notebook\nEvery code cell below compiles **DNA-Lang** or **OpenQASM 3.0** to validated gate IR, executes on the deterministic statevector/trajectory engine, and binds a FIPS 180-4 SHA-256 receipt (`SIMULATED`, `hardware=false`).",
    shots: 2048,
    seed: 20261117,
    noisePreset: "ideal",
    lastResult: null,
    previousCounts: null,
  },
  {
    id: "cell-2",
    kind: "code",
    title: QUANTUM_TEMPLATES[0].title,
    source: QUANTUM_TEMPLATES[0].source,
    shots: 2048,
    seed: 20261117,
    noisePreset: "ideal",
    lastResult: null,
    previousCounts: null,
  },
  {
    id: "cell-3",
    kind: "code",
    title: QUANTUM_TEMPLATES[1].title,
    source: QUANTUM_TEMPLATES[1].source,
    shots: 2048,
    seed: 20261118,
    noisePreset: "heron",
    lastResult: null,
    previousCounts: null,
  },
]

export function QuantumWorkspace({ initialView = "command" }: { initialView?: WorkspaceView }) {
  const [view, setView] = useState<WorkspaceView>(initialView)
  const [brand, setBrand] = useState<BrandConfig>(DEFAULT_BRAND_CONFIG)
  const [brandModalOpen, setBrandModalOpen] = useState(false)
  useEscapeKey(brandModalOpen, () => setBrandModalOpen(false))
  const [brandDraft, setBrandDraft] = useState<BrandConfig>(DEFAULT_BRAND_CONFIG)

  // Command bar
  const [commandInput, setCommandInput] = useState("")
  const [commandFeedback, setCommandFeedback] = useState<string | null>(null)

  // Quick-runner state (Command view)
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(QUANTUM_TEMPLATES[0].id)
  const [runnerSource, setRunnerSource] = useState<string>(QUANTUM_TEMPLATES[0].source)
  const [runnerShots, setRunnerShots] = useState<number>(2048)
  const [runnerSeed, setRunnerSeed] = useState<number>(20261117)
  const [runnerNoise, setRunnerNoise] = useState<"ideal" | "qccd" | "heron">("ideal")
  const [runnerResult, setRunnerResult] = useState<SimulationResult | null>(null)
  const [runRefusal, setRunRefusal] = useState<RunRefusal | null>(null)
  const [runnerBusy, setRunnerBusy] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [pendingPatch, setPendingPatch] = useState<{ label: string; updatedSource: string } | null>(null)

  // Multi-cell workbench state
  const [cells, setCells] = useState<NotebookCell[]>(INITIAL_NOTEBOOK_CELLS)
  const [runningCellId, setRunningCellId] = useState<string | null>(null)
  const [notebookNotice, setNotebookNotice] = useState<string | null>(null)

  // QEC Lab state
  const [qecCode, setQecCode] = useState<QecCodeId>("steane_7_1_3")
  const [qecXMask, setQecXMask] = useState<number[]>(() => [0, 0, 1, 0, 0, 0, 0])
  const [qecZMask, setQecZMask] = useState<number[]>(() => [0, 0, 0, 0, 0, 0, 0])

  // Projects & Tasks state
  const [projects, setProjects] = useState<WorkspaceProject[]>(INITIAL_PROJECTS)
  const [tasks, setTasks] = useState<WorkspaceTask[]>(INITIAL_TASKS)
  const [projectFilter, setProjectFilter] = useState<string>("ALL")
  const [newTaskTitle, setNewTaskTitle] = useState("")
  const [newTaskPriority, setNewTaskPriority] = useState<"P0" | "P1" | "P2">("P1")
  const [newTaskProject, setNewTaskProject] = useState<string>(INITIAL_PROJECTS[0].id)

  // Channels & Teams state
  const [channels, setChannels] = useState<TopicChannel[]>(INITIAL_CHANNELS)
  const [activeChannelId, setActiveChannelId] = useState<string>(INITIAL_CHANNELS[0].id)
  const [messages, setMessages] = useState<ChannelMessage[]>(INITIAL_MESSAGES)
  const [chatInput, setChatInput] = useState("")
  const [newChannelName, setNewChannelName] = useState("")

  // Evidence & Opportunities state
  const [verdictFilter, setVerdictFilter] = useState<"ALL" | "SUPPORTED" | "NULL" | "REFUTED">("ALL")
  const [opportunities, setOpportunities] = useState<ResearchOpportunity[]>(INITIAL_OPPORTUNITIES)
  const [verifyHashStatus, setVerifyHashStatus] = useState<string | null>(null)

  // Switch view helper keeping URL synchronized
  const switchView = useCallback((next: WorkspaceView) => {
    setView(next)
    if (typeof window !== "undefined") {
      const url = next === "command" ? "/" : `/?view=${next}`
      window.history.replaceState({}, "", url)
      window.dispatchEvent(new Event("helix-view-changed"))
    }
  }, [])

  // Hydrate persisted state & execute initial Bell Pair so the page opens alive with real data
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search)
      const qv = params.get("view")
      if (qv && ["command", "workbench", "qec", "projects", "teams", "research"].includes(qv)) {
        setView(qv as WorkspaceView)
      }
      const savedBrand = window.localStorage.getItem(BRAND_STORAGE_KEY)
      if (savedBrand) {
        const parsed = sanitizeBrandConfig(JSON.parse(savedBrand))
        setBrand(parsed)
        setBrandDraft(parsed)
      }
      const sp = window.localStorage.getItem(STORAGE_KEYS.projects)
      if (sp) setProjects(JSON.parse(sp))
      const st = window.localStorage.getItem(STORAGE_KEYS.tasks)
      if (st) setTasks(demoteUnbackedVerified(JSON.parse(st)))
      const sc = window.localStorage.getItem(STORAGE_KEYS.channels)
      if (sc) setChannels(JSON.parse(sc))
      const sm = window.localStorage.getItem(STORAGE_KEYS.messages)
      if (sm) setMessages(JSON.parse(sm))
      const so = window.localStorage.getItem(STORAGE_KEYS.opportunities)
      if (so) setOpportunities(JSON.parse(so))
    } catch {
      // Keep clean defaults if storage is unavailable
    }

    // Run initial deterministic Bell simulation immediately so first paint has real counts & receipt
    const initialSim = simulateSource(QUANTUM_TEMPLATES[0].source, {
      shots: 2048,
      seed: 20261117,
      noise: NOISE_PRESETS.ideal.config,
    })
    setRunnerResult(initialSim)
    setCells((prev) =>
      prev.map((c) => (c.id === "cell-2" ? { ...c, lastResult: initialSim } : c)),
    )

    const onSelectView = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail
      if (detail && ["command", "workbench", "qec", "projects", "teams", "research"].includes(detail)) {
        setView(detail as WorkspaceView)
      }
    }
    const onOpenBrand = () => {
      setBrandModalOpen(true)
    }
    window.addEventListener("helix-select-view", onSelectView)
    window.addEventListener("helix-open-brand-modal", onOpenBrand)
    return () => {
      window.removeEventListener("helix-select-view", onSelectView)
      window.removeEventListener("helix-open-brand-modal", onOpenBrand)
    }
  }, [])

  // Persist workspace mutations
  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEYS.projects, JSON.stringify(projects))
    } catch {}
  }, [projects])

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEYS.tasks, JSON.stringify(tasks))
    } catch {}
  }, [tasks])

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEYS.channels, JSON.stringify(channels))
    } catch {}
  }, [channels])

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEYS.messages, JSON.stringify(messages))
    } catch {}
  }, [messages])

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEYS.opportunities, JSON.stringify(opportunities))
    } catch {}
  }, [opportunities])

  // Prefer /api/quantum/run. Fall back to simulateSource only on network failure,
  // and only when that local result is still SIMULATED with hardware false.
  const executeQuantumRun = useCallback(
    async (source: string, shots: number, seed: number, noiseKey: "ideal" | "qccd" | "heron"): Promise<ResolvedRun> => {
      const noise = NOISE_PRESETS[noiseKey].config
      const local = () => simulateSource(source, { shots, seed, noise })
      try {
        const res = await fetch("/api/quantum/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({ mode: "simulate", source, shots, seed, noise }),
        })
        let body: unknown = null
        try {
          body = await res.json()
        } catch {
          body = null
        }
        return resolveQuantumRun(res.status, body, local)
      } catch {
        return resolveQuantumRun(null, null, local)
      }
    },
    [],
  )

  const commitRunner = useCallback(
    async (source: string, shots: number, seed: number, noiseKey: "ideal" | "qccd" | "heron") => {
      const outcome = await executeQuantumRun(source, shots, seed, noiseKey)
      if (outcome.kind === "refusal") {
        setRunRefusal(outcome.refusal)
        setRunnerResult(null)
        return null
      }
      setRunRefusal(null)
      setRunnerResult(outcome.result)
      return outcome.result
    },
    [executeQuantumRun],
  )

  const handleRunQuickCircuit = useCallback(async () => {
    setRunnerBusy(true)
    try {
      await commitRunner(runnerSource, runnerShots, runnerSeed, runnerNoise)
    } finally {
      setRunnerBusy(false)
    }
  }, [commitRunner, runnerNoise, runnerSeed, runnerShots, runnerSource])

  const loadTemplate = useCallback(
    async (templateId: string, switchTab?: WorkspaceView) => {
      const tpl = QUANTUM_TEMPLATES.find((t) => t.id === templateId)
      if (!tpl) return
      setSelectedTemplateId(tpl.id)
      setRunnerSource(tpl.source)
      setPendingPatch(null)
      if (switchTab) switchView(switchTab)
      setRunnerBusy(true)
      try {
        await commitRunner(tpl.source, runnerShots, runnerSeed, runnerNoise)
      } finally {
        setRunnerBusy(false)
      }
    },
    [commitRunner, runnerNoise, runnerSeed, runnerShots, switchView],
  )

  // Live compile preview of quick-runner buffer
  const liveCompile = useMemo(() => compileSource(runnerSource), [runnerSource])

  // Live deterministic 4-role team findings on the active circuit
  const teamFindings = useMemo(
    () => analyzeCircuitWithTeam(runnerSource, liveCompile, runnerResult, brand),
    [brand, liveCompile, runnerResult, runnerSource],
  )

  // Live QEC syndrome calculation
  const qecSpec = useMemo(() => getQecCodeSpec(qecCode), [qecCode])
  const qecResult: QecDecodeResult = useMemo(
    () => runQecSyndromeCheck(qecCode, qecXMask, qecZMask),
    [qecCode, qecXMask, qecZMask],
  )

  const handleSelectQecCode = (next: QecCodeId) => {
    const spec = getQecCodeSpec(next)
    setQecCode(next)
    setQecXMask(new Array<number>(spec.n).fill(0))
    setQecZMask(new Array<number>(spec.n).fill(0))
  }

  const cycleQubitPauliError = (idx: number) => {
    const x = qecXMask[idx] ?? 0
    const z = qecZMask[idx] ?? 0
    // Cycle: I (0,0) -> X (1,0) -> Z (0,1) -> Y (1,1) -> I (0,0)
    let nx = 0
    let nz = 0
    if (x === 0 && z === 0) {
      nx = 1
      nz = 0
    } else if (x === 1 && z === 0) {
      nx = 0
      nz = 1
    } else if (x === 0 && z === 1) {
      nx = 1
      nz = 1
    }
    setQecXMask((prev) => prev.map((v, i) => (i === idx ? nx : v)))
    setQecZMask((prev) => prev.map((v, i) => (i === idx ? nz : v)))
  }

  // Universal Command Bar handler
  const handleCommandSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const raw = commandInput.trim()
    if (!raw) return
    const lower = raw.toLowerCase()

    if (lower.startsWith("new task:")) {
      const title = raw.slice(9).trim()
      if (title) {
        void createTaskViaOsiris(title, "prompt")
        setCommandInput("")
        switchView("projects")
        return
      }
    }

    if (lower.includes("steane")) {
      await loadTemplate("steane-7q", lower.includes("qec") ? "qec" : "command")
      if (lower.includes("qec")) handleSelectQecCode("steane_7_1_3")
      setCommandFeedback("Loaded Steane [[7, 1, 3]] encoder & syndrome workspace.")
      setCommandInput("")
      return
    }
    if (lower.includes("ghz")) {
      await loadTemplate("ghz-4q", "command")
      setCommandFeedback("Compiled & executed 4-qubit log-depth GHZ circuit.")
      setCommandInput("")
      return
    }
    if (lower.includes("bell")) {
      const shotMatch = /(\d{2,5})/.exec(lower)
      const nextShots = shotMatch ? Math.min(50000, Math.max(64, Number(shotMatch[1]))) : runnerShots
      setRunnerShots(nextShots)
      const outcome = await executeQuantumRun(QUANTUM_TEMPLATES[0].source, nextShots, runnerSeed, runnerNoise)
      setSelectedTemplateId("bell-2q")
      setRunnerSource(QUANTUM_TEMPLATES[0].source)
      if (outcome.kind === "refusal") {
        setRunRefusal(outcome.refusal)
        setRunnerResult(null)
        setCommandFeedback(`${outcome.refusal.error_code}: ${outcome.refusal.message}`)
        setCommandInput("")
        return
      }
      setRunRefusal(null)
      setRunnerResult(outcome.result)
      setCommandFeedback(`Executed Bell Pair (${nextShots.toLocaleString()} shots) → Receipt ${outcome.result.receipt?.receipt_id}.`)
      setCommandInput("")
      return
    }
    if (lower.includes("tesseract")) {
      handleSelectQecCode("tesseract_16_6_4")
      setQecXMask([0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
      switchView("qec")
      setCommandFeedback("Opened Tesseract [[16, 6, 4]] hypercube syndrome detector with single X error on q[3].")
      setCommandInput("")
      return
    }
    if (lower.includes("workbench") || lower.includes("notebook")) {
      switchView("workbench")
      setCommandFeedback("Switched to Multi-Cell Quantum Workbench.")
      setCommandInput("")
      return
    }
    if (lower.includes("evidence") || lower.includes("zenodo") || lower.includes("claim")) {
      switchView("research")
      setCommandFeedback("Opened Verified Evidence Ledger & Claims Firewall.")
      setCommandInput("")
      return
    }
    if (lower.includes("channel") || lower.includes("team")) {
      switchView("teams")
      setCommandFeedback("Opened Agent Engineering Teams & Topic Channels.")
      setCommandInput("")
      return
    }

    // Search across templates, tasks, and evidence
    const hitTask = tasks.find((t) => t.title.toLowerCase().includes(lower))
    if (hitTask) {
      switchView("projects")
      setCommandFeedback(`Matched task: "${hitTask.title}" (${hitTask.status}).`)
      setCommandInput("")
      return
    }
    const hitEv = VERIFIED_EVIDENCE_LEDGER.find(
      (ev) => ev.title.toLowerCase().includes(lower) || (ev.doi ?? "").toLowerCase().includes(lower),
    )
    if (hitEv) {
      switchView("research")
      setCommandFeedback(`Matched evidence record ${hitEv.id}: ${hitEv.title} (${hitEv.verdict}).`)
      setCommandInput("")
      return
    }

    setCommandFeedback(
      `No direct match for "${raw}". Try: "run bell 4096", "open ghz", "steane", "tesseract", "new task: <title>", or "evidence".`,
    )
  }

  // Notebook multi-cell actions
  const runNotebookCell = async (cellId: string) => {
    const target = cells.find((c) => c.id === cellId)
    if (!target || target.kind !== "code") return
    setRunningCellId(cellId)
    try {
      const outcome = await executeQuantumRun(target.source, target.shots, target.seed, target.noisePreset)
      if (outcome.kind === "refusal") {
        setNotebookNotice(`${outcome.refusal.error_code}: ${outcome.refusal.message}`)
        return
      }
      setNotebookNotice(null)
      setCells((prev) =>
        prev.map((c) =>
          c.id === cellId
            ? {
                ...c,
                previousCounts: c.lastResult?.ok ? c.lastResult.counts : c.previousCounts,
                lastResult: outcome.result,
              }
            : c,
        ),
      )
    } finally {
      setRunningCellId(null)
    }
  }

  const runAllNotebookCells = async () => {
    for (const c of cells) {
      if (c.kind === "code") {
        // Sequential deterministic run
        await runNotebookCell(c.id)
      }
    }
    setNotebookNotice("Executed all code cells sequentially.")
  }

  const exportNotebookJson = () => {
    const payload = {
      format: "helix-quantum-notebook/1",
      exportedAt: new Date().toISOString(),
      cells: cells.map((c) => ({
        id: c.id,
        kind: c.kind,
        title: c.title,
        source: c.source,
        shots: c.shots,
        seed: c.seed,
        noisePreset: c.noisePreset,
      })),
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = "quantum-workbench.dnanb"
    a.click()
    URL.revokeObjectURL(url)
  }

  const importNotebookJson = (file: File) => {
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result ?? "")) as Record<string, unknown>
        if (!Array.isArray(parsed.cells) || parsed.cells.length === 0) {
          setNotebookNotice("Import refused: file does not contain a non-empty `cells` array.")
          return
        }
        const imported: NotebookCell[] = parsed.cells.slice(0, 30).map((raw, idx) => {
          const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
          const kind = item.kind === "markdown" || item.kind === "text" ? "markdown" : "code"
          return {
            id: `imp-${Date.now()}-${idx}`,
            kind,
            title: typeof item.title === "string" && item.title.trim() ? item.title : `Imported Cell ${idx + 1}`,
            source: typeof item.source === "string" ? item.source : "",
            shots: typeof item.shots === "number" ? item.shots : 1024,
            seed: typeof item.seed === "number" ? item.seed : 20261117 + idx,
            noisePreset:
              item.noisePreset === "qccd" || item.noisePreset === "heron" ? item.noisePreset : "ideal",
            lastResult: null,
            previousCounts: null,
          }
        })
        setCells(imported)
        setNotebookNotice(`Imported ${imported.length} notebook cell(s). Active code was not auto-executed.`)
      } catch {
        setNotebookNotice("Import refused: malformed JSON file.")
      }
    }
    reader.readAsText(file)
  }

  // Channel message + deterministic agent mention responder
  const handleSendMessage = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = chatInput.trim()
    if (!trimmed) return
    const userMsg: ChannelMessage = {
      id: `msg-${Date.now()}`,
      channelId: activeChannelId,
      author: "Operator",
      authorKind: "human",
      text: trimmed,
      timestamp: new Date().toISOString(),
      linkedReceiptId: runnerResult?.receipt?.receipt_id,
    }
    const nextMessages: ChannelMessage[] = [userMsg]

    const lower = trimmed.toLowerCase()
    const mentionedRole =
      lower.includes("@architect") || lower.includes(brand.roles.architect.name.toLowerCase())
        ? "architect"
        : lower.includes("@verifier") || lower.includes(brand.roles.verifier.name.toLowerCase())
          ? "verifier"
          : lower.includes("@engineer") || lower.includes("quantum") || lower.includes("qec") || lower.includes("circuit")
            ? "engineer"
            : lower.includes("@coordinator")
              ? "coordinator"
              : null

    if (mentionedRole) {
      const finding = teamFindings.find((f) => f.roleId === mentionedRole) ?? teamFindings[0]
      const roleMeta = brand.roles[mentionedRole]
      if (finding) {
        nextMessages.push({
          id: `msg-${Date.now()}-agent`,
          channelId: activeChannelId,
          author: roleMeta.name,
          authorKind: "agent",
          roleBadge: roleMeta.title,
          text: `${finding.headline} — ${finding.detail}`,
          timestamp: new Date().toISOString(),
          linkedReceiptId: runnerResult?.receipt?.receipt_id,
        })
      }
    }

    setMessages((prev) => [...prev, ...nextMessages])
    setChatInput("")
  }

  const copyText = (key: string, value: string) => {
    navigator.clipboard?.writeText(value).catch(() => {})
    setCopiedKey(key)
    setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800)
  }

  // Route task creation through the backend task endpoint (deterministic project
  // routing + execution + independent receipt verification). If the endpoint is
  // unreachable the task is queued locally in BACKLOG only — never marked done.
  const createTaskViaOsiris = async (
    title: string,
    sourceKind: string,
    projectIdHint?: string,
    extraBody?: Record<string, unknown>,
  ) => {
    const fallback = (): WorkspaceTask => ({
      id: `task-${Date.now()}`,
      projectId: projectIdHint ?? projects[0]?.id ?? "proj-qldpc",
      title,
      status: "BACKLOG",
      priority: "P1",
      assignee: brand.roles.engineer.name,
      linkedTemplateId: selectedTemplateId,
      createdAt: new Date().toISOString(),
    })
    try {
      const res = await fetch("/api/osiris/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create_and_execute", sourceKind, title, projectId: projectIdHint, source: runnerSource, ...(extraBody ?? {}) }),
      })
      const data = await res.json()
      if (data?.ok && data.task) {
        const rt = data.task
        // REQ-Q-1 / G-8 / G-9: Public preview simulations never set VERIFIED on the board.
        const mapped: WorkspaceTask = {
          id: String(rt.id),
          projectId: String(rt.projectId),
          title: String(rt.title),
          status: rt.status === "PREVIEW_COMPLETE" || rt.status === "AWAITING_APPROVAL" ? "IN_REVIEW" : "BACKLOG",
          priority: rt.priority === "P0" || rt.priority === "P1" || rt.priority === "P2" ? rt.priority : "P1",
          assignee: brand.roles.engineer.name,
          linkedTemplateId: selectedTemplateId,
          verifiedReceiptId: undefined,
          createdAt: String(rt.createdAt ?? new Date().toISOString()),
        }
        setTasks((prev) => [mapped, ...prev])
        const note =
          rt.status === "PREVIEW_COMPLETE"
            ? `preview complete (${rt.execution?.receiptId}, PREVIEW / unverified — VERIFIED requires local loopback task-graph verifier)`
            : rt.status === "AWAITING_APPROVAL"
              ? "awaiting human approval (SYS-021)"
              : rt.status === "BLOCKED" || rt.status === "FAILED"
                ? `blocked/failed: ${rt.blockReason ?? "see server response"}`
                : "created in BACKLOG"
        setCommandFeedback(`Task "${mapped.title}" → ${note}.`)
        return
      }
      throw new Error(typeof data?.error === "string" ? data.error : "endpoint returned ok:false")
    } catch {
      const created = fallback()
      setTasks((prev) => [created, ...prev])
      setCommandFeedback(`Task endpoint unavailable — "${title}" queued locally in BACKLOG (no execution, no verification).`)
    }
  }

  const addFindingAsTask = (title: string) => {
    void createTaskViaOsiris(title, "finding")
  }

  const saveBrandSettings = () => {
    const clean = sanitizeBrandConfig(brandDraft)
    setBrand(clean)
    setBrandDraft(clean)
    try {
      window.localStorage.setItem(BRAND_STORAGE_KEY, JSON.stringify(clean))
      window.dispatchEvent(new Event("helix-brand-updated"))
    } catch {}
    setBrandModalOpen(false)
  }

  const resetBrandSettings = () => {
    setBrand(DEFAULT_BRAND_CONFIG)
    setBrandDraft(DEFAULT_BRAND_CONFIG)
    try {
      window.localStorage.removeItem(BRAND_STORAGE_KEY)
      window.dispatchEvent(new Event("helix-brand-updated"))
    } catch {}
    setBrandModalOpen(false)
  }

  const activeTaskCount = tasks.filter((t) => t.status !== "VERIFIED").length
  const verifiedTaskCount = tasks.filter((t) => t.status === "VERIFIED").length
  const evidenceKpi = summarizeEvidenceKpi(VERIFIED_EVIDENCE_LEDGER)

  return (
    <div className="mx-auto max-w-[1600px] px-3 py-4 sm:px-5 sm:py-5 space-y-4">
      {/* Top Workspace Strip: Brand Context + Universal Command Bar + Quick KPIs */}
      <section
        aria-label="Command and status bar"
        className="rounded-xl border border-[#1a2436] bg-[#0b0f18] p-3.5 sm:p-4 shadow-lg shadow-black/30"
      >
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base sm:text-lg font-semibold tracking-tight text-slate-100">
                {brand.productName}
              </h1>
              <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-[11px] text-cyan-300">
                {brand.organization}
              </span>
              <WorkspacePresenceBar
                projectId={projects[0]?.id ?? "default"}
                activeFile={selectedTemplateId}
                editingPatch={Boolean(pendingPatch)}
              />
            </div>
            <p className="mt-0.5 text-xs text-slate-400 line-clamp-2">{brand.tagline}</p>
          </div>

          <div className="grid grid-cols-3 gap-2 sm:flex sm:items-center sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => switchView("workbench")}
              className="rounded-lg border border-[#1d293d] bg-[#0f1522] px-3 py-1.5 text-left hover:border-cyan-500/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
            >
              <div className="text-[10px] uppercase tracking-wider text-slate-400">Workbench</div>
              <div className="font-mono text-xs font-semibold text-cyan-300">{cells.length} Cells · ≤12Q</div>
            </button>
            <button
              type="button"
              onClick={() => switchView("projects")}
              className="rounded-lg border border-[#1d293d] bg-[#0f1522] px-3 py-1.5 text-left hover:border-cyan-500/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
            >
              <div className="text-[10px] uppercase tracking-wider text-slate-400">Sprint Tasks</div>
              <div className="font-mono text-xs font-semibold text-slate-100">
                {activeTaskCount} Open · {verifiedTaskCount} Verified
              </div>
            </button>
            <button
              type="button"
              onClick={() => switchView("research")}
              className="rounded-lg border border-[#1d293d] bg-[#0f1522] px-3 py-1.5 text-left hover:border-emerald-500/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
            >
              <div className="text-[10px] uppercase tracking-wider text-slate-400">QPU Evidence</div>
              <div
                className="font-mono text-xs font-semibold text-emerald-300"
                title={`Computed from the evidence ledger: ${evidenceKpi.hardwareQpuShots.toLocaleString("en-US")} hardware QPU shots across ${evidenceKpi.hardwareDoiCount} hardware DOIs; ${evidenceKpi.simulatedShots.toLocaleString("en-US")} simulated shots; ${evidenceKpi.quarantinedCount} quarantined records`}
              >
                {evidenceKpi.hardwareQpuShots.toLocaleString("en-US")} QPU Shots · {evidenceKpi.hardwareDoiCount} HW DOIs
              </div>
            </button>
          </div>
        </div>

        <form onSubmit={handleCommandSubmit} className="mt-3 flex flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="text"
              value={commandInput}
              onChange={(e) => setCommandInput(e.target.value)}
              aria-label="Universal workspace command and search input"
              placeholder='Command or search: "run bell 4096", "open ghz", "steane", "tesseract", "new task: benchmark BP+OSD", "evidence"...'
              className="w-full rounded-lg border border-[#223049] bg-[#070a10] py-2 pl-9 pr-3 text-xs sm:text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
            >
              <TerminalSquare className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Execute</span>
            </button>
            <div className="hidden xl:flex items-center gap-1">
              {[
                { label: "Bell 2Q", cmd: () => loadTemplate("bell-2q", "command") },
                { label: "GHZ-4", cmd: () => loadTemplate("ghz-4q", "command") },
                { label: "Steane [[7,1,3]]", cmd: () => loadTemplate("steane-7q", "command") },
                { label: "QEC Lab", cmd: () => switchView("qec") },
              ].map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  onClick={chip.cmd}
                  className="rounded-md border border-[#1f2b40] bg-[#0e1420] px-2 py-1.5 font-mono text-[11px] text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200"
                >
                  {chip.label}
                </button>
              ))}
            </div>
          </div>
        </form>

        {commandFeedback && (
          <div
            role="status"
            className="mt-2 flex items-center justify-between gap-2 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-xs text-cyan-200"
          >
            <span>{commandFeedback}</span>
            <button
              type="button"
              aria-label="Dismiss command message"
              onClick={() => setCommandFeedback(null)}
              className="text-cyan-300 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </section>

      {/* ═══════════════════════════ VIEW 1: COMMAND CENTER ═══════════════════════════ */}
      {view === "command" && (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
          {/* Left/Center 8 cols: Live Interactive DNA-Lang & OpenQASM 3.0 Quick-Runner */}
          <div className="xl:col-span-8 space-y-4">
            <div className="rounded-xl border border-[#1a2436] bg-[#0b0f18] p-4 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#182234] pb-3">
                <div>
                  <div className="flex items-center gap-2">
                    <Cpu className="h-4 w-4 text-cyan-400" aria-hidden="true" />
                    <h2 className="text-sm font-semibold text-slate-100">
                      Live DNA-Lang &amp; OpenQASM 3.0 Compiler + Statevector Runner
                    </h2>
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Compiles real AST to OpenQASM 3.0, renders circuit topology, and executes exact statevector or noisy quantum trajectories on the serverless engine.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => switchView("workbench")}
                  className="rounded-md border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20"
                >
                  Open Multi-Cell Workbench →
                </button>
              </div>

              {/* Template & Parameter Controls */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                <div className="sm:col-span-5">
                  <label htmlFor="quick-template-select" className="block text-[11px] font-medium text-slate-400 mb-1">
                    Validated Circuit Template
                  </label>
                  <select
                    id="quick-template-select"
                    value={selectedTemplateId}
                    onChange={(e) => loadTemplate(e.target.value)}
                    className="w-full rounded-md border border-[#223049] bg-[#070a10] px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                  >
                    {QUANTUM_TEMPLATES.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.title}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-4">
                  <label htmlFor="quick-noise-select" className="block text-[11px] font-medium text-slate-400 mb-1">
                    Noise &amp; Channel Profile
                  </label>
                  <select
                    id="quick-noise-select"
                    value={runnerNoise}
                    onChange={(e) => setRunnerNoise(e.target.value as "ideal" | "qccd" | "heron")}
                    className="w-full rounded-md border border-[#223049] bg-[#070a10] px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                  >
                    {Object.entries(NOISE_PRESETS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-3 flex items-end gap-2">
                  <div className="flex-1">
                    <label htmlFor="quick-shots-select" className="block text-[11px] font-medium text-slate-400 mb-1">
                      Shots
                    </label>
                    <select
                      id="quick-shots-select"
                      value={runnerShots}
                      onChange={(e) => setRunnerShots(Number(e.target.value))}
                      className="w-full rounded-md border border-[#223049] bg-[#070a10] px-2 py-1.5 font-mono text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                    >
                      {[256, 1024, 2048, 4096, 8192].map((n) => (
                        <option key={n} value={n}>
                          {n.toLocaleString()}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="button"
                    onClick={handleRunQuickCircuit}
                    disabled={runnerBusy}
                    className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                    <span>{runnerBusy ? "Running…" : "Run"}</span>
                  </button>
                </div>
              </div>

              {/* Proposed Patch Diff Banner (when user clicks Review Patch from Architect) */}
              {pendingPatch && (
                <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-amber-200">
                      Proposed {brand.roles.architect.name} Patch: {pendingPatch.label}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          const nextSrc = pendingPatch.updatedSource
                          setRunnerSource(nextSrc)
                          setPendingPatch(null)
                          await commitRunner(nextSrc, runnerShots, runnerSeed, runnerNoise)
                        }}
                        className="rounded bg-emerald-500 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                      >
                        Accept &amp; Re-Simulate
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingPatch(null)}
                        className="rounded border border-slate-600 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-800"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                  <pre className="max-h-40 overflow-auto rounded bg-[#070a10] p-2 font-mono text-[11px] text-emerald-300">
                    {pendingPatch.updatedSource}
                  </pre>
                </div>
              )}

              {/* Source Editor + Live OpenQASM 3.0 Split */}
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label htmlFor="runner-source-editor" className="font-mono text-[11px] text-slate-300">
                      Source ({liveCompile.language === "openqasm" ? "OpenQASM 3.0" : "DNA-Lang organism DSL"})
                    </label>
                    <span
                      className={`font-mono text-[11px] ${
                        liveCompile.ok ? "text-emerald-400" : "text-rose-400"
                      }`}
                    >
                      {liveCompile.ok
                        ? `VALID · ${liveCompile.numQubits}Q · depth ${liveCompile.metrics.depth} · ${liveCompile.metrics.twoQubitGates}×2Q`
                        : `SYNTAX ERROR (${liveCompile.diagnostics.length})`}
                    </span>
                  </div>
                  <textarea
                    id="runner-source-editor"
                    value={runnerSource}
                    onChange={(e) => setRunnerSource(e.target.value)}
                    spellCheck={false}
                    rows={11}
                    className="w-full rounded-lg border border-[#223049] bg-[#06090f] p-2.5 font-mono text-xs leading-relaxed text-slate-100 focus:border-cyan-400 focus:outline-none"
                  />
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <span className="font-mono text-[11px] text-slate-300">Lowered Canonical OpenQASM 3.0</span>
                    {liveCompile.ok && (
                      <button
                        type="button"
                        onClick={() => copyText("qasm", liveCompile.openqasm3)}
                        className="inline-flex items-center gap-1 font-mono text-[11px] text-cyan-300 hover:text-cyan-200"
                      >
                        {copiedKey === "qasm" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        <span>{copiedKey === "qasm" ? "Copied" : "Copy QASM"}</span>
                      </button>
                    )}
                  </div>
                  {liveCompile.ok ? (
                    <pre className="h-[234px] overflow-auto rounded-lg border border-[#1c2536] bg-[#06090f] p-2.5 font-mono text-xs leading-relaxed text-cyan-200/90">
                      {liveCompile.openqasm3}
                    </pre>
                  ) : (
                    <div className="h-[234px] overflow-auto rounded-lg border border-rose-500/40 bg-rose-950/20 p-3 space-y-1.5">
                      <div className="text-xs font-semibold text-rose-300">Compiler Diagnostics (Fail-Closed):</div>
                      {liveCompile.diagnostics.map((d, idx) => (
                        <div key={idx} className="font-mono text-xs text-rose-200">
                          Line {d.line}: {d.message}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* SVG Circuit Diagram */}
              {liveCompile.ok && (
                <div>
                  <div className="mb-1 flex items-center justify-between text-[11px] text-slate-400">
                    <span>Scheduled Gate Topology ({liveCompile.metrics.totalOps} operations)</span>
                    <span className="font-mono">qasm_sha256: {liveCompile.qasmSha256.slice(0, 16)}…</span>
                  </div>
                  <CircuitDiagram numQubits={liveCompile.numQubits} gates={liveCompile.gates} />
                </div>
              )}

              {runRefusal && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-950/20 p-3 space-y-1">
                  <div className="font-mono text-xs font-semibold text-rose-300">{runRefusal.error_code}</div>
                  <div className="text-xs text-rose-200">{runRefusal.message}</div>
                </div>
              )}

              {/* Simulation Output: Histogram + Bloch/Correlators + SHA-256 Receipt */}
              {runnerResult && runnerResult.ok && (
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-12 pt-1">
                  {/* Shot Histogram */}
                  <div className="lg:col-span-6 rounded-lg border border-[#1c2536] bg-[#070a10] p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-200">
                        Measurement Counts ({runnerResult.shots.toLocaleString()} shots)
                      </span>
                      <span className="font-mono text-[11px] text-emerald-300">
                        H = {runnerResult.shannonEntropyBits.toFixed(3)} bits
                      </span>
                    </div>
                    <div className="space-y-1.5">
                      {runnerResult.topOutcomes.slice(0, 8).map((row) => (
                        <div key={row.bitstring} className="space-y-0.5">
                          <div className="flex items-center justify-between font-mono text-[11px]">
                            <span className="text-cyan-300">|{row.bitstring}⟩</span>
                            <span className="text-slate-300">
                              {row.count} ({(row.observedProb * 100).toFixed(1)}%
                              {row.exactProb !== null ? ` · exact ${(row.exactProb * 100).toFixed(1)}%` : ""})
                            </span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded bg-slate-800/80">
                            <div
                              className="h-full rounded bg-gradient-to-r from-cyan-500 to-emerald-400"
                              style={{ width: `${Math.max(2, Math.min(100, row.observedProb * 100))}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Statevector Observables & Stabilizer Expectations */}
                  <div className="lg:col-span-6 rounded-lg border border-[#1c2536] bg-[#070a10] p-3 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-200">
                        Bloch Coordinates &amp; Stabilizer Correlators
                      </span>
                      <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                        SIMULATED · hw=false
                      </span>
                    </div>

                    {runnerResult.bellWitness && (
                      <div className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-200">
                        <div className="font-mono font-semibold">
                          Bell Statevector Fidelity ⟨Φ⁺|ρ|Φ⁺⟩ = {runnerResult.bellWitness.exactBellFidelity.toFixed(4)}{" "}
                          (⟨XX⟩={runnerResult.bellWitness.xx}, ⟨YY⟩={runnerResult.bellWitness.yy}, ⟨ZZ⟩={runnerResult.bellWitness.zz})
                        </div>
                        <div className="text-[10px] text-emerald-300/80 mt-0.5">{runnerResult.bellWitness.note}</div>
                      </div>
                    )}

                    <div className="overflow-x-auto">
                      <table className="w-full font-mono text-[11px] text-left">
                        <thead>
                          <tr className="border-b border-slate-800 text-slate-400">
                            <th className="py-1 pr-2">Qubit</th>
                            <th className="py-1 px-2">⟨X⟩</th>
                            <th className="py-1 px-2">⟨Y⟩</th>
                            <th className="py-1 px-2">⟨Z⟩</th>
                            <th className="py-1 pl-2">P(|1⟩)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {runnerResult.qubitExpectations.map((qe) => (
                            <tr key={qe.qubit} className="border-b border-slate-900/80 text-slate-200">
                              <td className="py-1 pr-2 text-cyan-300">q[{qe.qubit}]</td>
                              <td className="py-1 px-2">{qe.x.toFixed(3)}</td>
                              <td className="py-1 px-2">{qe.y.toFixed(3)}</td>
                              <td className="py-1 px-2">{qe.z.toFixed(3)}</td>
                              <td className="py-1 pl-2">{(qe.p1 * 100).toFixed(1)}%</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {runnerResult.correlators.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {runnerResult.correlators.map((c) => (
                          <span
                            key={c.label}
                            className="rounded border border-[#223049] bg-[#0c121e] px-2 py-0.5 font-mono text-[10px] text-slate-300"
                          >
                            {c.label} = <strong className="text-cyan-300">{c.value.toFixed(3)}</strong>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Provenance Receipt Strip */}
                  {runnerResult.receipt && (
                    <div className="lg:col-span-12 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#1d293d] bg-[#090d15] px-3 py-2 font-mono text-[11px] text-slate-300">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                        <span className="text-emerald-300 font-semibold">
                          Receipt {runnerResult.receipt.receipt_id}
                        </span>
                        <span>sha256:{runnerResult.receipt.receipt_sha256.slice(0, 20)}…</span>
                        <span>{runnerResult.executionMs} ms</span>
                        <span className="text-slate-400">seed={runnerResult.seed}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          copyText("receipt", JSON.stringify(runnerResult.receipt, null, 2))
                        }
                        className="inline-flex items-center gap-1 text-cyan-300 hover:text-cyan-200"
                      >
                        {copiedKey === "receipt" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        <span>{copiedKey === "receipt" ? "Copied JSON" : "Copy Receipt JSON"}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Right 4 cols: Live Engineering Team Audit + Verified Hardware Benchmarks */}
          <div className="xl:col-span-4 space-y-4">
            {/* Multi-Agent Engineering Audit */}
            <div className="rounded-xl border border-[#1a2436] bg-[#0b0f18] p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-[#182234] pb-2.5">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-cyan-400" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-slate-100">Engineering Team Live Audit</h2>
                </div>
                <button
                  type="button"
                  onClick={() => switchView("teams")}
                  className="text-xs text-cyan-300 hover:underline"
                >
                  Channels →
                </button>
              </div>

              <div className="space-y-2.5">
                {teamFindings.map((f, idx) => (
                  <div
                    key={`${f.roleId}-${idx}`}
                    className={`rounded-lg border p-2.5 space-y-1.5 ${
                      f.severity === "warning"
                        ? "border-amber-500/35 bg-amber-500/5"
                        : f.severity === "action"
                          ? "border-cyan-500/35 bg-cyan-500/5"
                          : "border-[#1d293d] bg-[#080c14]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] font-semibold text-cyan-300">{f.agentName}</span>
                      <span className="text-[10px] text-slate-400">{f.roleTitle}</span>
                    </div>
                    <div className="text-xs font-medium text-slate-100">{f.headline}</div>
                    <p className="text-[11px] leading-relaxed text-slate-400">{f.detail}</p>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {f.proposedSourcePatch && (
                        <button
                          type="button"
                          onClick={() => setPendingPatch(f.proposedSourcePatch!)}
                          className="rounded border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/25"
                        >
                          Review Patch Diff
                        </button>
                      )}
                      {f.suggestedTaskTitle && (
                        <button
                          type="button"
                          onClick={() => addFindingAsTask(f.suggestedTaskTitle!)}
                          className="rounded border border-[#25344d] bg-[#0e1524] px-2 py-0.5 text-[11px] text-slate-300 hover:border-slate-500"
                        >
                          + Create Task
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Verified QPU Hardware Evidence Panel */}
            <div className="rounded-xl border border-[#1a2436] bg-[#0b0f18] p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-[#182234] pb-2.5">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-slate-100">Hardware-Attested QPU Benchmarks</h2>
                </div>
                <button
                  type="button"
                  onClick={() => switchView("research")}
                  className="text-xs text-cyan-300 hover:underline"
                >
                  All Records →
                </button>
              </div>

              <div className="space-y-2.5">
                {VERIFIED_EVIDENCE_LEDGER.slice(0, 3).map((rec) => (
                  <div key={rec.id} className="rounded-lg border border-[#1d293d] bg-[#080c14] p-2.5 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                        {rec.verdict}
                      </span>
                      {rec.doi && (
                        <a
                          href={`https://doi.org/${rec.doi}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-[10px] text-cyan-300 hover:underline"
                        >
                          <span>{rec.doi}</span>
                          <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                        </a>
                      )}
                    </div>
                    <div className="text-xs font-medium text-slate-100">{rec.title}</div>
                    <div className="font-mono text-[11px] text-slate-400">{rec.metrics}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════════════════ VIEW 2: MULTI-CELL WORKBENCH ═══════════════════════════ */}
      {view === "workbench" && (
        <section className="rounded-xl border border-[#1a2436] bg-[#0b0f18] p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#182234] pb-3">
            <div>
              <h2 className="text-sm sm:text-base font-semibold text-slate-100">
                Multi-Cell Quantum Workbench (DNA-Lang + OpenQASM 3.0 + Markdown)
              </h2>
              <p className="text-xs text-slate-400">
                Serverless &amp; offline-capable execution with per-cell noise profiles, TVD run comparison, and `.dnanb` export/import.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={runAllNotebookCells}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Run All Code Cells</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  setCells((prev) => [
                    ...prev,
                    {
                      id: `cell-${Date.now()}`,
                      kind: "code",
                      title: `Circuit Cell ${prev.length + 1}`,
                      source: QUANTUM_TEMPLATES[0].source,
                      shots: 1024,
                      seed: 20261117 + prev.length,
                      noisePreset: "ideal",
                      lastResult: null,
                      previousCounts: null,
                    },
                  ])
                }
                className="inline-flex items-center gap-1 rounded-md border border-[#223049] bg-[#0e1524] px-2.5 py-1.5 text-xs text-slate-200 hover:border-cyan-400"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>+ Code Cell</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  setCells((prev) => [
                    ...prev,
                    {
                      id: `cell-${Date.now()}`,
                      kind: "markdown",
                      title: `Notes ${prev.length + 1}`,
                      source: "### Observation Note\nRecord hypothesis, noise parameters, and acceptance criteria.",
                      shots: 1024,
                      seed: 20261117,
                      noisePreset: "ideal",
                      lastResult: null,
                      previousCounts: null,
                    },
                  ])
                }
                className="inline-flex items-center gap-1 rounded-md border border-[#223049] bg-[#0e1524] px-2.5 py-1.5 text-xs text-slate-200 hover:border-cyan-400"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>+ Note Cell</span>
              </button>
              <button
                type="button"
                onClick={exportNotebookJson}
                className="inline-flex items-center gap-1 rounded-md border border-[#223049] bg-[#0e1524] px-2.5 py-1.5 text-xs text-slate-200 hover:border-cyan-400"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export .dnanb</span>
              </button>
              <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#223049] bg-[#0e1524] px-2.5 py-1.5 text-xs text-slate-200 hover:border-cyan-400">
                <Upload className="h-3.5 w-3.5" />
                <span>Import .dnanb</span>
                <input
                  type="file"
                  accept=".dnanb,.json,application/json"
                  className="sr-only"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) importNotebookJson(f)
                    e.currentTarget.value = ""
                  }}
                />
              </label>
            </div>
          </div>

          {notebookNotice && (
            <div className="flex items-center justify-between rounded-md border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-xs text-cyan-200">
              <span>{notebookNotice}</span>
              <button type="button" aria-label="Dismiss notebook notice" onClick={() => setNotebookNotice(null)}>
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <div className="space-y-4">
            {cells.map((cell, idx) => {
              const comp = cell.kind === "code" ? compileSource(cell.source) : null
              const tvd =
                cell.lastResult?.ok && cell.previousCounts
                  ? computeTvd(cell.lastResult.counts, cell.previousCounts)
                  : null

              return (
                <div key={cell.id} className="rounded-xl border border-[#1e2a3f] bg-[#070a10] p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs text-slate-400">[{idx + 1}]</span>
                      <input
                        type="text"
                        aria-label={`Cell ${idx + 1} title`}
                        value={cell.title}
                        onChange={(e) =>
                          setCells((prev) =>
                            prev.map((c) => (c.id === cell.id ? { ...c, title: e.target.value } : c)),
                          )
                        }
                        className="rounded border border-transparent bg-transparent px-1.5 py-0.5 text-xs font-semibold text-slate-100 hover:border-slate-700 focus:border-cyan-400 focus:bg-[#0c111c] focus:outline-none"
                      />
                      <span className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                        {cell.kind === "markdown"
                          ? "Markdown (not executable)"
                          : comp?.language === "openqasm"
                            ? "Executable · OpenQASM 3.0"
                            : "Executable · DNA-Lang"}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {cell.kind === "code" && (
                        <>
                          <select
                            aria-label={`Cell ${idx + 1} noise profile`}
                            value={cell.noisePreset}
                            onChange={(e) =>
                              setCells((prev) =>
                                prev.map((c) =>
                                  c.id === cell.id
                                    ? { ...c, noisePreset: e.target.value as "ideal" | "qccd" | "heron" }
                                    : c,
                                ),
                              )
                            }
                            className="rounded border border-[#223049] bg-[#0c111c] px-2 py-1 text-[11px] text-slate-200"
                          >
                            <option value="ideal">Noiseless</option>
                            <option value="qccd">QCCD Noise</option>
                            <option value="heron">Transmon Noise</option>
                          </select>
                          <select
                            aria-label={`Cell ${idx + 1} shots`}
                            value={cell.shots}
                            onChange={(e) =>
                              setCells((prev) =>
                                prev.map((c) =>
                                  c.id === cell.id ? { ...c, shots: Number(e.target.value) } : c,
                                ),
                              )
                            }
                            className="rounded border border-[#223049] bg-[#0c111c] px-2 py-1 font-mono text-[11px] text-slate-200"
                          >
                            {[256, 1024, 2048, 4096].map((s) => (
                              <option key={s} value={s}>
                                {s} shots
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => runNotebookCell(cell.id)}
                            disabled={runningCellId === cell.id}
                            className="inline-flex items-center gap-1 rounded bg-emerald-500 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                          >
                            <Play className="h-3 w-3 fill-current" />
                            <span>{runningCellId === cell.id ? "Running…" : "Run"}</span>
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        aria-label={`Move cell ${idx + 1} up`}
                        disabled={idx === 0}
                        onClick={() =>
                          setCells((prev) => {
                            if (idx === 0) return prev
                            const copy = [...prev]
                            ;[copy[idx - 1], copy[idx]] = [copy[idx], copy[idx - 1]]
                            return copy
                          })
                        }
                        className="rounded border border-slate-800 p-1 text-slate-400 hover:text-slate-200 disabled:opacity-30"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Move cell ${idx + 1} down`}
                        disabled={idx === cells.length - 1}
                        onClick={() =>
                          setCells((prev) => {
                            if (idx >= prev.length - 1) return prev
                            const copy = [...prev]
                            ;[copy[idx], copy[idx + 1]] = [copy[idx + 1], copy[idx]]
                            return copy
                          })
                        }
                        className="rounded border border-slate-800 p-1 text-slate-400 hover:text-slate-200 disabled:opacity-30"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete cell ${idx + 1}`}
                        disabled={cells.length <= 1}
                        onClick={() => setCells((prev) => prev.filter((c) => c.id !== cell.id))}
                        className="rounded border border-slate-800 p-1 text-slate-400 hover:text-rose-400 disabled:opacity-30"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <textarea
                    aria-label={`Cell ${idx + 1} source editor`}
                    value={cell.source}
                    onChange={(e) =>
                      setCells((prev) =>
                        prev.map((c) => (c.id === cell.id ? { ...c, source: e.target.value } : c)),
                      )
                    }
                    onKeyDown={(e) => {
                      if (e.shiftKey && e.key === "Enter" && cell.kind === "code") {
                        e.preventDefault()
                        runNotebookCell(cell.id)
                      }
                    }}
                    rows={cell.kind === "markdown" ? 3 : 8}
                    spellCheck={false}
                    className="w-full rounded-lg border border-[#1c2536] bg-[#05070c] p-2.5 font-mono text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                  />

                  {cell.kind === "code" && comp && comp.ok && (
                    <CircuitDiagram numQubits={comp.numQubits} gates={comp.gates} />
                  )}

                  {cell.lastResult && (
                    <div className="rounded-lg border border-[#1c2536] bg-[#0a0e17] p-3 space-y-2">
                      {!cell.lastResult.ok ? (
                        <div className="text-xs text-rose-300 font-mono">
                          Rejected:{" "}
                          {cell.lastResult.compile.diagnostics.map((d) => `L${d.line}: ${d.message}`).join(" | ")}
                        </div>
                      ) : (
                        <>
                          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                            <span className="text-emerald-300">
                              COMPLETED · {cell.lastResult.shots} shots · Receipt {cell.lastResult.receipt?.receipt_id}
                            </span>
                            {tvd !== null && (
                              <span className="text-cyan-300">
                                TVD vs previous run: {tvd.toFixed(4)}
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {cell.lastResult.topOutcomes.slice(0, 8).map((o) => (
                              <span
                                key={o.bitstring}
                                className="rounded border border-[#223049] bg-[#070a10] px-2 py-1 font-mono text-xs text-slate-200"
                              >
                                |{o.bitstring}⟩: <strong className="text-cyan-300">{o.count}</strong> (
                                {(o.observedProb * 100).toFixed(1)}%)
                              </span>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </section>
      )}

      {/* ═══════════════════════════ VIEW 3: QEC & SYNDROME LAB ═══════════════════════════ */}
      {view === "qec" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="lg:col-span-7 rounded-xl border border-[#1a2436] bg-[#0b0f18] p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#182234] pb-3">
              <div>
                <h2 className="text-sm sm:text-base font-semibold text-slate-100">
                  Interactive Stabilizer &amp; Syndrome Decoder Lab
                </h2>
                <p className="text-xs text-slate-400">
                  Click any physical qubit to inject Pauli X (bit-flip), Z (phase-flip), or Y (combined) errors and inspect live parity-check syndromes.
                </p>
              </div>
              <select
                aria-label="Select error-correcting code"
                value={qecCode}
                onChange={(e) => handleSelectQecCode(e.target.value as QecCodeId)}
                className="rounded-md border border-[#223049] bg-[#070a10] px-2.5 py-1.5 text-xs text-slate-100"
              >
                <option value="steane_7_1_3">Steane [[7, 1, 3]] CSS Code</option>
                <option value="rep_d3">Repetition Code [3, 1, 3]</option>
                <option value="rep_d5">Repetition Code [5, 1, 5]</option>
                <option value="tesseract_16_6_4">Tesseract [[16, 6, 4]] Hypercube</option>
              </select>
            </div>

            {/* Quick Error Injection Buttons */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setQecXMask(new Array<number>(qecSpec.n).fill(0))
                  setQecZMask(new Array<number>(qecSpec.n).fill(0))
                }}
                className="rounded-md border border-slate-700 bg-[#0e1524] px-2.5 py-1 text-xs text-slate-200 hover:border-slate-500"
              >
                Clear All Errors
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = new Array<number>(qecSpec.n).fill(0)
                  next[Math.min(2, qecSpec.n - 1)] = 1
                  setQecXMask(next)
                  setQecZMask(new Array<number>(qecSpec.n).fill(0))
                }}
                className="rounded-md border border-cyan-500/35 bg-cyan-500/10 px-2.5 py-1 text-xs text-cyan-200 hover:bg-cyan-500/20"
              >
                Inject Weight-1 X Error
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = new Array<number>(qecSpec.n).fill(0)
                  next[0] = 1
                  if (qecSpec.n > 1) next[1] = 1
                  setQecXMask(next)
                  setQecZMask(new Array<number>(qecSpec.n).fill(0))
                }}
                className="rounded-md border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-200 hover:bg-amber-500/20"
              >
                Inject Weight-2 X Error
              </button>
            </div>

            {/* Physical Qubit Interactive Grid */}
            <div className="grid grid-cols-4 gap-2 sm:grid-cols-7">
              {Array.from({ length: qecSpec.n }, (_, i) => {
                const x = qecXMask[i] ?? 0
                const z = qecZMask[i] ?? 0
                const pauli = x && z ? "Y" : x ? "X" : z ? "Z" : "I"
                const corrected = (qecResult.decodedXCorrection[i] ?? 0) === 1 || (qecResult.decodedZCorrection[i] ?? 0) === 1
                return (
                  <button
                    key={i}
                    type="button"
                    onClick={() => cycleQubitPauliError(i)}
                    className={`flex flex-col items-center justify-center rounded-lg border p-2.5 font-mono transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
                      pauli === "I"
                        ? "border-[#223049] bg-[#070a10] text-slate-300 hover:border-cyan-500/50"
                        : pauli === "X"
                          ? "border-rose-500/60 bg-rose-500/15 text-rose-200"
                          : pauli === "Z"
                            ? "border-amber-500/60 bg-amber-500/15 text-amber-200"
                            : "border-purple-500/60 bg-purple-500/15 text-purple-200"
                    }`}
                  >
                    <span className="text-[10px] text-slate-400">q[{i}]</span>
                    <span className="text-base font-bold">{pauli}</span>
                    {corrected && <span className="text-[9px] text-emerald-300 mt-0.5">corr ✓</span>}
                  </button>
                )
              })}
            </div>

            {/* Decoder Verdict & Syndromes */}
            <div
              className={`rounded-lg border p-3 space-y-2 ${
                qecResult.status === "NO_ERROR" || qecResult.status === "CORRECTED_LOGICAL_OK"
                  ? "border-emerald-500/40 bg-emerald-500/10"
                  : qecResult.status === "DETECTED_UNCORRECTABLE"
                    ? "border-amber-500/40 bg-amber-500/10"
                    : "border-rose-500/40 bg-rose-500/10"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
                <span className="font-bold text-slate-100">
                  [[{qecResult.n}, {qecResult.k}, {qecResult.d}]] Verdict: {qecResult.status}
                </span>
                <span>
                  s_Z = [{qecResult.syndromeZ.join(", ")}]
                  {qecResult.syndromeX.length > 0 ? ` · s_X = [${qecResult.syndromeX.join(", ")}]` : ""}
                </span>
              </div>
              <p className="text-xs text-slate-200">{qecResult.explanation}</p>
            </div>

            {/* Parity-Check Matrix Display */}
            <div className="overflow-x-auto rounded-lg border border-[#1c2536] bg-[#070a10] p-3">
              <div className="mb-2 text-xs font-semibold text-slate-300">
                Stabilizer Parity-Check Matrix H_Z ({qecSpec.hz.length} × {qecSpec.n})
              </div>
              <table className="w-full font-mono text-xs">
                <tbody>
                  {qecSpec.hz.map((row, rIdx) => {
                    const triggered = qecResult.syndromeZ[rIdx] === 1
                    return (
                      <tr
                        key={rIdx}
                        className={triggered ? "bg-rose-500/15 text-rose-200" : "text-slate-300"}
                      >
                        <td className="py-1 pr-3 text-slate-400">S_{rIdx}</td>
                        {row.map((bit, cIdx) => (
                          <td key={cIdx} className="py-1 px-1.5 text-center">
                            {bit}
                          </td>
                        ))}
                        <td className="py-1 pl-3 text-right font-semibold">
                          → {qecResult.syndromeZ[rIdx]}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Right 5 cols: Pre-Registered IBM Heron r2 Hardware Benchmark Table */}
          <div className="lg:col-span-5 rounded-xl border border-[#1a2436] bg-[#0b0f18] p-4 space-y-3">
            <div className="border-b border-[#182234] pb-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-100">
                  Measured QPU Syndrome Scaling (ibm_fez · 156Q)
                </h3>
                <a
                  href="https://doi.org/10.5281/zenodo.24293756"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-[11px] text-cyan-300 hover:underline"
                >
                  <span>10.5281/zenodo.24293756</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
              <p className="text-xs text-slate-400 mt-1">
                393,216 raw unmitigated QPU shots; cumulative logical error, final-round majority vote vs Blossom space-time MWPM, per Pauli sector (16,384 shots per cell).
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full font-mono text-xs text-left">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="py-1.5">Sector</th>
                    <th className="py-1.5">Code (d, R)</th>
                    <th className="py-1.5">Majority</th>
                    <th className="py-1.5">MWPM</th>
                    <th className="py-1.5 text-right">Gain</th>
                  </tr>
                </thead>
                <tbody>
                  {MEASURED_QEC_FEZ_ROWS.map((r) => (
                    <tr key={`${r.sector}-${r.distance}-${r.rounds}`} className="border-b border-slate-900 text-slate-200">
                      <td className="py-2 text-slate-400">{r.sector}</td>
                      <td className="py-2 text-cyan-300">
                        d={r.distance}, R={r.rounds}
                      </td>
                      <td className="py-2 text-slate-400">{r.majorityErrorPct.toFixed(2)}%</td>
                      <td className="py-2 text-emerald-300 font-semibold">{r.mwpmErrorPct.toFixed(2)}%</td>
                      <td className="py-2 text-right text-cyan-200">{r.suppressionFactor.toFixed(2)}×</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="rounded-lg border border-[#1d293d] bg-[#070a10] p-3 text-xs text-slate-300 space-y-1.5">
              <div className="font-semibold text-slate-100">Hardware Bottleneck Quantified</div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Each mid-circuit syndrome round on planar transmons incurred <code className="text-cyan-300">3.344 μs</code>{" "}
                (<code className="text-slate-300">1.660 μs</code> measure + <code className="text-slate-300">1.684 μs</code> reset),
                producing a <code className="text-amber-300">0.1265–0.1284</code> phase-flip detector defect floor on spectator data qubits.
              </p>
              <button
                type="button"
                onClick={() => loadTemplate("rep-d3-syndrome", "command")}
                className="mt-1 inline-flex items-center gap-1.5 rounded border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20"
              >
                <Play className="h-3 w-3 fill-current" />
                <span>Simulate d=3 Syndrome Extraction Circuit →</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════════════════ VIEW 4: PROJECTS & TASKS ═══════════════════════════ */}
      {view === "projects" && (
        <div className="space-y-4">
          {/* Project Portfolio Cards */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {projects.map((proj) => {
              const pct = Math.min(100, Math.round((proj.shotsUsed / Math.max(1, proj.shotBudget)) * 100))
              const selected = projectFilter === proj.id
              return (
                <button
                  key={proj.id}
                  type="button"
                  onClick={() => setProjectFilter(selected ? "ALL" : proj.id)}
                  className={`rounded-xl border p-3.5 text-left transition-colors ${
                    selected
                      ? "border-cyan-400 bg-cyan-500/10"
                      : "border-[#1a2436] bg-[#0b0f18] hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs font-bold text-cyan-300">{proj.code}</span>
                    <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                      {proj.status}
                    </span>
                  </div>
                  <div className="mt-1 text-sm font-semibold text-slate-100">{proj.name}</div>
                  <p className="mt-1 text-xs text-slate-400 line-clamp-2">{proj.objective}</p>
                  <div className="mt-2.5 space-y-1">
                    <div className="flex justify-between font-mono text-[10px] text-slate-400">
                      <span>Shot Budget</span>
                      <span>
                        {proj.shotsUsed.toLocaleString()} / {proj.shotBudget.toLocaleString()} ({pct}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded bg-slate-800">
                      <div className="h-full rounded bg-cyan-400" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                </button>
              )
            })}
          </div>

          {/* Add Task Form */}
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (!newTaskTitle.trim()) return
              void createTaskViaOsiris(newTaskTitle.trim(), "prompt", newTaskProject)
              setNewTaskTitle("")
            }}
            className="flex flex-col gap-2 rounded-xl border border-[#1a2436] bg-[#0b0f18] p-3 sm:flex-row"
          >
            <select
              aria-label="Task project"
              value={newTaskProject}
              onChange={(e) => setNewTaskProject(e.target.value)}
              className="rounded-md border border-[#223049] bg-[#070a10] px-2.5 py-1.5 text-xs text-slate-100"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code}
                </option>
              ))}
            </select>
            <select
              aria-label="Task priority"
              value={newTaskPriority}
              onChange={(e) => setNewTaskPriority(e.target.value as "P0" | "P1" | "P2")}
              className="rounded-md border border-[#223049] bg-[#070a10] px-2.5 py-1.5 font-mono text-xs text-slate-100"
            >
              <option value="P0">P0</option>
              <option value="P1">P1</option>
              <option value="P2">P2</option>
            </select>
            <input
              type="text"
              aria-label="New task title"
              value={newTaskTitle}
              onChange={(e) => setNewTaskTitle(e.target.value)}
              placeholder="Add engineering or experiment task…"
              className="flex-1 rounded-md border border-[#223049] bg-[#070a10] px-3 py-1.5 text-xs text-slate-100"
            />
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1 rounded-md bg-cyan-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Task</span>
            </button>
          </form>

          {/* 4-Column Kanban Board */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            {(
              [
                ["BACKLOG", "Backlog"],
                ["IN_PROGRESS", "In Progress"],
                ["IN_REVIEW", "In Review"],
                ["VERIFIED", "Verified"],
              ] as const
            ).map(([statusKey, label]) => {
              const colTasks = tasks.filter(
                (t) => t.status === statusKey && (projectFilter === "ALL" || t.projectId === projectFilter),
              )
              return (
                <div key={statusKey} className="rounded-xl border border-[#1a2436] bg-[#0b0f18] p-3 space-y-2.5">
                  <div className="flex items-center justify-between border-b border-[#182234] pb-2">
                    <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">{label}</span>
                    <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                      {colTasks.length}
                    </span>
                  </div>
                  <div className="space-y-2">
                    {colTasks.map((t) => {
                      const proj = projects.find((p) => p.id === t.projectId)
                      const next = nextManualStatus(t.status)
                      const gate = t.status === "IN_REVIEW" ? canVerifyTask(t, runnerResult?.receipt, GATE_DEPS) : null
                      return (
                        <div key={t.id} className="rounded-lg border border-[#1e2a3f] bg-[#070a10] p-2.5 space-y-2">
                          <div className="flex items-center justify-between gap-1 font-mono text-[10px]">
                            <span
                              className={
                                t.priority === "P0"
                                  ? "text-rose-300 font-bold"
                                  : t.priority === "P1"
                                    ? "text-amber-300"
                                    : "text-slate-400"
                              }
                            >
                              {t.priority} · {proj?.code ?? "PROJ"}
                            </span>
                            <span className="text-slate-400">{t.assignee}</span>
                          </div>
                          <div className="text-xs text-slate-100 leading-snug">{t.title}</div>
                          {gate && !gate.ok && <div className="text-[10px] text-slate-400">{gate.reason}</div>}
                          {t.status === "VERIFIED" && (
                            <div className="font-mono text-[10px] text-emerald-300">
                              {t.verifiedReceiptId ? `SIMULATED receipt ${t.verifiedReceiptId}` : "no receipt recorded"}
                            </div>
                          )}
                          <div className="flex flex-wrap items-center justify-between gap-1 pt-1">
                            <div className="flex items-center gap-1">
                              {t.linkedTemplateId && (
                                <button
                                  type="button"
                                  onClick={() => loadTemplate(t.linkedTemplateId!, "command")}
                                  className="rounded border border-cyan-500/35 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] text-cyan-300 hover:bg-cyan-500/20"
                                >
                                  Open Circuit
                                </button>
                              )}
                              {next && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setTasks((prev) => prev.map((x) => (x.id === t.id ? { ...x, status: next } : x)))
                                  }
                                  className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/20"
                                >
                                  Advance →
                                </button>
                              )}
                              {gate && (
                                <button
                                  type="button"
                                  data-verify-task={t.id}
                                  disabled={!gate.ok}
                                  title={gate.ok ? "Recomputes the latest receipt and checks it is for this task's circuit" : gate.reason}
                                  onClick={() => {
                                    const d = canVerifyTask(t, runnerResult?.receipt, GATE_DEPS)
                                    if (!d.ok) { setCommandFeedback(d.reason); return }
                                    setTasks((prev) => prev.map((x) => (x.id === t.id ? { ...x, status: "VERIFIED", verifiedReceiptId: d.receiptId } : x)))
                                    setCommandFeedback(`Verified "${t.title}" by receipt ${d.receiptId} (SIMULATED).`)
                                  }}
                                  className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                                >
                                  Verify by receipt
                                </button>
                              )}
                            </div>
                            <button
                              type="button"
                              aria-label={`Delete task ${t.title}`}
                              onClick={() => setTasks((prev) => prev.filter((x) => x.id !== t.id))}
                              className="text-slate-500 hover:text-rose-400"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* ═══════════════════════════ VIEW 5: TEAMS & CHANNELS ═══════════════════════════ */}
      {view === "teams" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Channel Sidebar */}
          <div className="lg:col-span-3 rounded-xl border border-[#1a2436] bg-[#0b0f18] p-3.5 space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Topic Channels</h2>
            <div className="space-y-1">
              {channels.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => setActiveChannelId(ch.id)}
                  className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs ${
                    activeChannelId === ch.id
                      ? "bg-cyan-500/15 text-cyan-200 font-semibold"
                      : "text-slate-300 hover:bg-slate-800/60"
                  }`}
                >
                  <span># {ch.name}</span>
                  <span className="font-mono text-[10px] text-slate-500">
                    {messages.filter((m) => m.channelId === ch.id).length}
                  </span>
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault()
                const slug = newChannelName
                  .trim()
                  .toLowerCase()
                  .replace(/[^a-z0-9-]+/g, "-")
                  .replace(/^-|-$/g, "")
                if (!slug) return
                const ch: TopicChannel = { id: `ch-${Date.now()}`, name: slug, topic: `Custom channel #${slug}` }
                setChannels((prev) => [...prev, ch])
                setActiveChannelId(ch.id)
                setNewChannelName("")
              }}
              className="flex gap-1.5 pt-2 border-t border-[#182234]"
            >
              <input
                type="text"
                aria-label="New channel name"
                value={newChannelName}
                onChange={(e) => setNewChannelName(e.target.value)}
                placeholder="new-channel"
                className="min-w-0 flex-1 rounded border border-[#223049] bg-[#070a10] px-2 py-1 text-xs text-slate-100"
              />
              <button
                type="submit"
                aria-label="Create channel"
                className="rounded bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
              >
                +
              </button>
            </form>
          </div>

          {/* Active Channel Feed */}
          <div className="lg:col-span-6 rounded-xl border border-[#1a2436] bg-[#0b0f18] p-4 flex flex-col justify-between space-y-3">
            <div>
              <div className="border-b border-[#182234] pb-2.5">
                <div className="text-sm font-semibold text-slate-100">
                  # {channels.find((c) => c.id === activeChannelId)?.name ?? "general"}
                </div>
                <div className="text-xs text-slate-400">
                  {channels.find((c) => c.id === activeChannelId)?.topic}
                </div>
              </div>

              <div className="mt-3 max-h-[420px] overflow-y-auto space-y-2.5 pr-1">
                {messages
                  .filter((m) => m.channelId === activeChannelId)
                  .map((m) => (
                    <div
                      key={m.id}
                      className={`rounded-lg border p-2.5 space-y-1 ${
                        m.authorKind === "agent"
                          ? "border-cyan-500/30 bg-cyan-500/5"
                          : "border-[#1d293d] bg-[#070a10]"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-slate-100">{m.author}</span>
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                              m.authorKind === "agent"
                                ? "bg-cyan-500/15 text-cyan-300"
                                : "bg-slate-800 text-slate-300"
                            }`}
                          >
                            {m.authorKind === "agent" ? `AGENT · ${m.roleBadge ?? "Role"}` : "HUMAN"}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => addFindingAsTask(m.text.slice(0, 90))}
                          className="text-[10px] text-slate-400 hover:text-cyan-300"
                        >
                          + Task
                        </button>
                      </div>
                      <p className="text-xs text-slate-200 leading-relaxed">{m.text}</p>
                      {m.linkedReceiptId && (
                        <div className="font-mono text-[10px] text-emerald-300">
                          Bound receipt: {m.linkedReceiptId}
                        </div>
                      )}
                    </div>
                  ))}
              </div>
            </div>

            <form onSubmit={handleSendMessage} className="flex gap-2 pt-2 border-t border-[#182234]">
              <input
                type="text"
                aria-label="Channel message input"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder={`Post or mention @${brand.roles.architect.name}, @${brand.roles.engineer.name}, @${brand.roles.verifier.name}…`}
                className="flex-1 rounded-lg border border-[#223049] bg-[#070a10] px-3 py-2 text-xs text-slate-100"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
              >
                <Send className="h-3.5 w-3.5" />
                <span>Send</span>
              </button>
            </form>
          </div>

          {/* Agent Role Roster */}
          <div className="lg:col-span-3 rounded-xl border border-[#1a2436] bg-[#0b0f18] p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Configured Team</h2>
              <button
                type="button"
                onClick={() => setBrandModalOpen(true)}
                className="text-xs text-cyan-300 hover:underline"
              >
                Rename Roles
              </button>
            </div>
            <div className="space-y-2">
              {Object.values(brand.roles).map((r) => (
                <div key={r.id} className="rounded-lg border border-[#1d293d] bg-[#070a10] p-2.5 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs font-semibold text-cyan-300">{r.name}</span>
                    <span className="text-[10px] text-emerald-300 font-mono">DETERMINISTIC</span>
                  </div>
                  <div className="text-[11px] font-medium text-slate-200">{r.title}</div>
                  <p className="text-[11px] text-slate-400">{r.specialty}</p>
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                const summary = teamFindings.map((f) => `[${f.agentName}] ${f.headline}`).join(" | ")
                setMessages((prev) => [
                  ...prev,
                  {
                    id: `msg-${Date.now()}-audit`,
                    channelId: activeChannelId,
                    author: brand.roles.coordinator.name,
                    authorKind: "agent",
                    roleBadge: brand.roles.coordinator.title,
                    text: `Circuit Audit (${liveCompile.programName}): ${summary}`,
                    timestamp: new Date().toISOString(),
                    linkedReceiptId: runnerResult?.receipt?.receipt_id,
                  },
                ])
              }}
              className="w-full rounded-md border border-cyan-500/40 bg-cyan-500/10 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20"
            >
              Post Active Circuit Audit to Channel
            </button>
          </div>
        </div>
      )}

      {/* ═══════════════════════════ VIEW 6: EVIDENCE & RESEARCH ═══════════════════════════ */}
      {view === "research" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Evidence & Claims Firewall Register */}
          <div className="lg:col-span-7 rounded-xl border border-[#1a2436] bg-[#0b0f18] p-4 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#182234] pb-3">
              <div>
                <h2 className="text-sm sm:text-base font-semibold text-slate-100">
                  Evidence Ledger &amp; Claims Firewall
                </h2>
                <p className="text-xs text-slate-400">
                  Separates peer-verifiable QPU &amp; compiler artifacts from null benchmarks and falsified legacy hypotheses.
                </p>
              </div>
              <div className="flex items-center gap-1">
                {(["ALL", "SUPPORTED", "NULL", "REFUTED"] as const).map((vf) => (
                  <button
                    key={vf}
                    type="button"
                    onClick={() => setVerdictFilter(vf)}
                    className={`rounded px-2 py-1 font-mono text-[11px] ${
                      verdictFilter === vf
                        ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
                        : "bg-[#0e1420] text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {vf}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2.5">
              {VERIFIED_EVIDENCE_LEDGER.filter(
                (r) => verdictFilter === "ALL" || r.verdict === verdictFilter,
              ).map((rec) => (
                <div key={rec.id} className="rounded-lg border border-[#1d293d] bg-[#070a10] p-3 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded px-2 py-0.5 font-mono text-[10px] font-semibold ${
                          rec.verdict === "SUPPORTED"
                            ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                            : rec.verdict === "NULL"
                              ? "bg-amber-500/15 text-amber-300 border border-amber-500/30"
                              : "bg-rose-500/15 text-rose-300 border border-rose-500/30"
                        }`}
                      >
                        {rec.verdict}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400">{rec.backend}</span>
                    </div>
                    {rec.doi && (
                      <a
                        href={`https://doi.org/${rec.doi}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-xs text-cyan-300 hover:underline"
                      >
                        <span>DOI: {rec.doi}</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                  <div className="text-xs sm:text-sm font-semibold text-slate-100">{rec.title}</div>
                  <p className="text-xs text-slate-400 leading-relaxed">{rec.summary}</p>
                  <div className="font-mono text-[11px] text-cyan-200/90">{rec.metrics}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Right 5 cols: Live Receipt Verifier + Opportunity Intelligence */}
          <div className="lg:col-span-5 space-y-4">
            {/* Receipt Digest Verifier */}
            <div className="rounded-xl border border-[#1a2436] bg-[#0b0f18] p-4 space-y-3">
              <div className="flex items-center gap-2 border-b border-[#182234] pb-2.5">
                <FileCode2 className="h-4 w-4 text-cyan-400" />
                <h3 className="text-sm font-semibold text-slate-100">Active Run Receipt Integrity Check</h3>
              </div>
              {runnerResult?.receipt ? (
                <div className="space-y-2 font-mono text-[11px] text-slate-300">
                  <div>Receipt ID: {runnerResult.receipt.receipt_id}</div>
                  <div className="truncate">source_sha256: {runnerResult.receipt.source_sha256}</div>
                  <div className="truncate">qasm_sha256:   {runnerResult.receipt.qasm_sha256}</div>
                  <div className="truncate">output_sha256: {runnerResult.receipt.output_sha256}</div>
                  <button
                    type="button"
                    onClick={() => {
                      const r = runnerResult.receipt!
                      const recomputed = sha256Hex(
                        JSON.stringify({
                          engine: r.engine,
                          evidence_class: r.evidence_class,
                          hardware: r.hardware,
                          output_sha256: r.output_sha256,
                          qasm_sha256: r.qasm_sha256,
                          seed: r.seed,
                          shots: r.shots,
                          source_sha256: r.source_sha256,
                          timestamp: r.timestamp,
                        }),
                      )
                      setVerifyHashStatus(
                        recomputed === r.receipt_sha256
                          ? `VERIFIED · FIPS 180-4 SHA-256 matches ${recomputed.slice(0, 24)}…`
                          : "MISMATCH · Receipt tampered",
                      )
                    }}
                    className="rounded-md bg-emerald-500 px-3 py-1.5 font-sans text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                  >
                    Recompute &amp; Verify SHA-256 Chain
                  </button>
                  {verifyHashStatus && (
                    <div className="rounded border border-emerald-500/30 bg-emerald-500/10 p-2 text-emerald-300">
                      {verifyHashStatus}
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs text-slate-400">Run any circuit to inspect and verify its cryptographic receipt.</p>
              )}
            </div>

            {/* Opportunity Intelligence */}
            <div className="rounded-xl border border-[#1a2436] bg-[#0b0f18] p-4 space-y-3">
              <div className="border-b border-[#182234] pb-2.5">
                <h3 className="text-sm font-semibold text-slate-100">Opportunity &amp; Allocation Intelligence</h3>
                <p className="text-xs text-slate-400">
                  Firewalled facility allocations, commercial startup tracks, and open-source grants.
                </p>
              </div>
              <div className="space-y-2.5">
                {opportunities.map((opp) => (
                  <div key={opp.id} className="rounded-lg border border-[#1d293d] bg-[#070a10] p-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10px] text-cyan-300">{opp.programType}</span>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                        {opp.status}
                      </span>
                    </div>
                    <div className="text-xs font-semibold text-slate-100">{opp.organization}</div>
                    <div className="text-xs text-slate-300">{opp.title}</div>
                    <p className="text-[11px] text-slate-400">{opp.relevance}</p>
                    <div className="flex items-center justify-between pt-1">
                      <a
                        href={opp.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] text-cyan-300 hover:underline"
                      >
                        <span>Program Source</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                      <button
                        type="button"
                        onClick={() =>
                          void createTaskViaOsiris(`${opp.organization}: ${opp.nextAction}`, "opportunity", projectForOpportunity(opp, projects.map((p) => p.id)) ?? undefined, {
                            opportunityId: opp.id,
                            organization: opp.organization,
                            sourceUrl: opp.sourceUrl,
                          })
                        }
                        className="rounded border border-[#223049] px-2 py-0.5 text-[11px] text-slate-300 hover:border-cyan-400"
                      >
                        + Convert to Task
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════════════════ BRAND & ROLE IDENTITY MODAL ═══════════════════════════ */}
      {brandModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Workspace brand and agent role identity settings"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <div className="w-full max-w-lg rounded-xl border border-[#24324a] bg-[#0b0f18] p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#182234] pb-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">Workspace Brand &amp; Role Identity</h2>
                <p className="text-xs text-slate-400">
                  Customize the wordmark, platform title, organization, and engineering team role names immediately.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close identity modal"
                onClick={() => setBrandModalOpen(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Header Wordmark</label>
                <input
                  type="text"
                  value={brandDraft.wordmark}
                  onChange={(e) => setBrandDraft({ ...brandDraft, wordmark: e.target.value })}
                  className="w-full rounded border border-[#223049] bg-[#070a10] px-2.5 py-1.5 font-mono text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Product Name</label>
                <input
                  type="text"
                  value={brandDraft.productName}
                  onChange={(e) => setBrandDraft({ ...brandDraft, productName: e.target.value })}
                  className="w-full rounded border border-[#223049] bg-[#070a10] px-2.5 py-1.5 text-xs text-slate-100"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] text-slate-400 mb-1">Organization</label>
                <input
                  type="text"
                  value={brandDraft.organization}
                  onChange={(e) => setBrandDraft({ ...brandDraft, organization: e.target.value })}
                  className="w-full rounded border border-[#223049] bg-[#070a10] px-2.5 py-1.5 text-xs text-slate-100"
                />
              </div>
              {(["architect", "engineer", "verifier", "coordinator"] as const).map((rk) => (
                <div key={rk}>
                  <label className="block text-[11px] text-slate-400 mb-1 capitalize">{rk} Role Name</label>
                  <input
                    type="text"
                    value={brandDraft.roles[rk].name}
                    onChange={(e) =>
                      setBrandDraft({
                        ...brandDraft,
                        roles: {
                          ...brandDraft.roles,
                          [rk]: { ...brandDraft.roles[rk], name: e.target.value },
                        },
                      })
                    }
                    className="w-full rounded border border-[#223049] bg-[#070a10] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-[#182234]">
              <button
                type="button"
                onClick={resetBrandSettings}
                className="rounded border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                Reset Default
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setBrandModalOpen(false)}
                  className="rounded border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={saveBrandSettings}
                  className="rounded bg-cyan-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
                >
                  Save Identity
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
