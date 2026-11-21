"use client"

import { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import {
  Activity,
  BarChart3,
  BookOpen,
  Check,
  Code2,
  Download,
  FileCode2,
  FolderOpen,
  LogIn,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Puzzle,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
} from "lucide-react"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"
import {
  compileSource,
  QUANTUM_TEMPLATES,
  simulateSource,
  type NoiseConfig,
  type SimulationResult,
} from "@/lib/quantum/engine"
import type { LiveChunk } from "@/hooks/use-osiris-cli-stream"
import { BenchmarkMatrix } from "./benchmark-matrix"
import { CircuitDiagram } from "./circuit-diagram"
import { OnboardingChecklist } from "./onboarding-checklist"
import { OsirisCopilotPanel } from "./osiris-copilot-panel"
import { OsirisLiveTerminal } from "./osiris-live-terminal"
import { OsirisResearchRadarPanel } from "./osiris-research-radar"
import { WorkspacePresenceBar } from "./workspace-presence"

const ONBOARDING_STORAGE_KEY = "qal.onboarding.dismissed.v1"

export interface StarterCircuitFile {
  id: string
  filename: string
  title: string
  subtitle: string
  qubits: number
  language: "dna-lang" | "openqasm"
  source: string
}

export const STARTER_CIRCUITS: StarterCircuitFile[] = [
  {
    id: "helios-qec-5q",
    filename: "helios_qec_starter.qasm",
    title: "Quantinuum Helios QEC",
    subtitle: "5Q all-to-all QCCD syndrome check",
    qubits: 5,
    language: "openqasm",
    source: [
      "OPENQASM 3.0;",
      'include "stdgates.inc";',
      "qubit[5] q;",
      "bit[5] c;",
      "// 3 data qubits q[0..2] + 2 syndrome ancillas q[3..4] (QCCD all-to-all)",
      "h q[0];",
      "cx q[0], q[1];",
      "cx q[0], q[2];",
      "x q[1];",
      "cx q[0], q[3];",
      "cx q[1], q[3];",
      "cx q[1], q[4];",
      "cx q[2], q[4];",
      "measure q -> c;",
    ].join("\n"),
  },
  {
    id: "bell-2q",
    filename: "bell_state.dna",
    title: "Bell State 2Q",
    subtitle: "Maximally entangled |Φ+⟩ pair",
    qubits: 2,
    language: "dna-lang",
    source: QUANTUM_TEMPLATES[0].source,
  },
  {
    id: "ghz-4q",
    filename: "ghz_4q.dna",
    title: "GHZ 4Q",
    subtitle: "4-qubit log-depth entanglement",
    qubits: 4,
    language: "dna-lang",
    source: QUANTUM_TEMPLATES[1].source,
  },
  {
    id: "bitflip-3q-qec",
    filename: "bitflip_qec.qasm",
    title: "Bit-Flip QEC",
    subtitle: "3-qubit repetition encoding",
    qubits: 3,
    language: "openqasm",
    source: [
      "OPENQASM 3.0;",
      'include "stdgates.inc";',
      "qubit[3] q;",
      "bit[3] c;",
      "h q[0];",
      "cx q[0], q[1];",
      "cx q[0], q[2];",
      "measure q -> c;",
    ].join("\n"),
  },
  {
    id: "vqe-h2-2q",
    filename: "vqe_h2.qasm",
    title: "VQE H2",
    subtitle: "2-qubit H2 variational ansatz",
    qubits: 2,
    language: "openqasm",
    source: [
      "OPENQASM 3.0;",
      'include "stdgates.inc";',
      "qubit[2] q;",
      "bit[2] c;",
      "x q[0];",
      "ry(0.38) q[0];",
      "cx q[0], q[1];",
      "rz(-0.22) q[1];",
      "cx q[0], q[1];",
      "measure q -> c;",
    ].join("\n"),
  },
  {
    id: "steane-7q",
    filename: "steane_qec.dna",
    title: "Steane [[7,1,3]]",
    subtitle: "7-qubit CSS logical state",
    qubits: 7,
    language: "dna-lang",
    source: QUANTUM_TEMPLATES.find((t) => t.id === "steane-7q")?.source ?? QUANTUM_TEMPLATES[0].source,
  },
]

const NOISE_OPTIONS: Record<"ideal" | "heron" | "qccd", { label: string; config: NoiseConfig }> = {
  ideal: { label: "Statevector (Ideal)", config: { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 } },
  heron: { label: "Heron r2 Noise", config: { depolarizing1Q: 0.001, depolarizing2Q: 0.006, readoutError: 0.012 } },
  qccd: { label: "QCCD Trapped-Ion", config: { depolarizing1Q: 0.0003, depolarizing2Q: 0.0015, readoutError: 0.003 } },
}

export function IdeWorkbench() {
  // Hydration-safe defaults; localStorage & auth state read inside useEffect only
  const [onboardingDismissed, setOnboardingDismissed] = useState(false)
  const [isSignedIn, setIsSignedIn] = useState<boolean | null>(null)

  const [activeCircuit, setActiveCircuit] = useState<StarterCircuitFile>(STARTER_CIRCUITS[0])
  const [source, setSource] = useState<string>(STARTER_CIRCUITS[0].source)
  const [shots, setShots] = useState<number>(1024)
  const [noiseKey, setNoiseKey] = useState<"ideal" | "heron" | "qccd">("ideal")

  const [centerTab, setCenterTab] = useState<"visualizer" | "terminal" | "benchmarks">("visualizer")
  const [rightTab, setRightTab] = useState<"copilot" | "radar">("copilot")
  const [copilotOpen, setCopilotOpen] = useState(true)
  const [mobilePane, setMobilePane] = useState<"files" | "editor" | "copilot">("editor")

  const [externalPrompt, setExternalPrompt] = useState<string | null>(null)
  const [simResult, setSimResult] = useState<SimulationResult | null>(null)
  const [terminalChunks, setTerminalChunks] = useState<LiveChunk[]>([])
  const [terminalCompletion, setTerminalCompletion] = useState<{
    exitCode: number
    durationMs: number
    artifactSha256: string
  } | null>(null)
  const [terminalLabel, setTerminalLabel] = useState("osiris sim bell_state.dna")
  const [qasmCopied, setQasmCopied] = useState(false)

  const runSimulation = useCallback(
    (codeToRun: string, filename: string, shotCount: number, preset: "ideal" | "heron" | "qccd", note?: string) => {
      const started = performance.now()
      const compiled = compileSource(codeToRun)
      if (!compiled.ok) {
        const diagText = compiled.diagnostics.map((d) => `Line ${d.line}: ${d.message}`).join("\n")
        setSimResult(null)
        setTerminalLabel(`osiris compile ${filename}`)
        setTerminalChunks([
          { stream: "stdout", text: `\x1b[36m$ osiris compile ${filename} --target openqasm3\x1b[0m\n`, seq: 1 },
          { stream: "stderr", text: `${diagText || "Compilation failed."}\n`, seq: 2 },
        ])
        setTerminalCompletion({
          exitCode: 1,
          durationMs: Math.max(1, Math.round(performance.now() - started)),
          artifactSha256: compiled.sourceSha256,
        })
        return
      }

      const sim = simulateSource(codeToRun, {
        shots: shotCount,
        seed: 20261121,
        noise: NOISE_OPTIONS[preset].config,
      })
      const durationMs = Math.max(1, Math.round(performance.now() - started))
      setSimResult(sim)
      setTerminalLabel(`osiris sim ${filename} --shots ${shotCount} --noise ${preset}`)

      const topLines = sim.topOutcomes
        .slice(0, 6)
        .map((o) => `  |${o.bitstring}⟩ : ${String(o.count).padStart(4, " ")} (${(o.observedProb * 100).toFixed(1)}%)`)
        .join("\n")

      const stdout = [
        `\x1b[36m$ osiris sim ${filename} --shots ${shotCount} --noise ${preset}\x1b[0m`,
        note ? `\x1b[33m[patch] ${note}\x1b[0m` : null,
        `\x1b[32m[compile]\x1b[0m ${compiled.numQubits} qubits · depth=${compiled.metrics.depth} · 2Q=${compiled.metrics.twoQubitGates} · gates=${compiled.gates.length}`,
        `\x1b[32m[evidence]\x1b[0m SIMULATED (hardware=false, PREVIEW_COMPLETE — not a hardware QPU run)`,
        `[counts]\n${topLines}`,
        `[sha256] source=${compiled.sourceSha256.slice(0, 24)}… receipt=${sim.receipt?.receipt_sha256.slice(0, 24) ?? "n/a"}…`,
        "",
      ]
        .filter(Boolean)
        .join("\n")

      setTerminalChunks([{ stream: "stdout", text: stdout, seq: 1 }])
      setTerminalCompletion({
        exitCode: sim.ok ? 0 : 1,
        durationMs,
        artifactSha256: sim.receipt?.receipt_sha256 ?? compiled.sourceSha256,
      })
      if (sim.ok && typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("osiris:onboarding-step", { detail: { step: "ranSimulation" } }))
      }
    },
    [],
  )

  const runCompileOnly = () => {
    const started = performance.now()
    const compiled = compileSource(source)
    const durationMs = Math.max(1, Math.round(performance.now() - started))
    setTerminalLabel(`osiris compile ${activeCircuit.filename}`)
    if (!compiled.ok) {
      setTerminalChunks([
        { stream: "stdout", text: `\x1b[36m$ osiris compile ${activeCircuit.filename}\x1b[0m\n`, seq: 1 },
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
          `\x1b[36m$ osiris compile ${activeCircuit.filename} --target openqasm3\x1b[0m`,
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

  // Hydrate onboarding preference, auth state, and run initial deterministic Bell preview
  useEffect(() => {
    let cancelled = false
    queueMicrotask(() => {
      if (cancelled) return
      try {
        if (window.localStorage.getItem(ONBOARDING_STORAGE_KEY) === "1") {
          setOnboardingDismissed(true)
        }
      } catch {
        // ignore storage restrictions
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
        if (!cancelled) setIsSignedIn(Boolean(data.user))
      })
      .catch(() => {
        if (!cancelled) setIsSignedIn(false)
      })

    return () => {
      cancelled = true
    }
  }, [runSimulation])

  const dismissOnboarding = () => {
    setOnboardingDismissed(true)
    try {
      window.localStorage.setItem(ONBOARDING_STORAGE_KEY, "1")
    } catch {
      // ignore
    }
  }

  const selectStarter = (item: StarterCircuitFile) => {
    setActiveCircuit(item)
    setSource(item.source)
    runSimulation(item.source, item.filename, shots, noiseKey)
    setMobilePane("editor")
  }

  const compiledPreview = simResult?.compile ?? compileSource(source)

  return (
    <div className="mx-auto max-w-[1600px] px-3 py-3 sm:px-5 sm:py-4 space-y-3">
      {/* S6-02: Compact Plain-English Onboarding Strip (collapsible + persisted) */}
      {!onboardingDismissed && (
        <section
          aria-label="Getting started with OSIRIS"
          className="rounded-xl border border-cyan-500/25 bg-gradient-to-r from-[#0b1322] via-[#0b101b] to-[#0b1420] p-3.5 sm:p-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <h1 className="text-base sm:text-lg font-semibold tracking-tight text-slate-100">
                Build, simulate, and verify quantum programs with OSIRIS AI.
              </h1>
              <p className="text-xs text-slate-400">
                Edit DNA-Lang or OpenQASM 3.0 on the left, stream governed <code className="text-cyan-300">osiris-cli</code>{" "}
                runs below, and collaborate with OSIRIS Copilot on the right.
              </p>
            </div>
            <button
              type="button"
              aria-label="Dismiss getting started strip"
              onClick={dismissOnboarding}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-3 grid gap-2 sm:grid-cols-3 text-xs">
            <div className="flex items-start gap-2.5 rounded-lg border border-[#1d2b42] bg-[#090e18]/80 p-2.5">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-cyan-500/20 font-mono text-[11px] font-bold text-cyan-300">
                1
              </span>
              <div>
                <div className="font-semibold text-slate-100">Prompt OSIRIS Copilot</div>
                <p className="text-slate-400">Generate or refactor DNA-Lang &amp; OpenQASM 3.0 circuits.</p>
              </div>
            </div>
            <div className="flex items-start gap-2.5 rounded-lg border border-[#1d2b42] bg-[#090e18]/80 p-2.5">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-cyan-500/20 font-mono text-[11px] font-bold text-cyan-300">
                2
              </span>
              <div>
                <div className="font-semibold text-slate-100">Run osiris-cli</div>
                <p className="text-slate-400">Compile, simulate statevector/noise, and decode QEC syndromes.</p>
              </div>
            </div>
            <div className="flex items-start gap-2.5 rounded-lg border border-[#1d2b42] bg-[#090e18]/80 p-2.5">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-cyan-500/20 font-mono text-[11px] font-bold text-cyan-300">
                3
              </span>
              <div>
                <div className="font-semibold text-slate-100">Verify &amp; Publish</div>
                <p className="text-slate-400">Get SHA-256 proofs, open GitHub PRs, or mint Zenodo DOIs.</p>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* S6-05: Non-Blocking Guest Banner */}
      {isSignedIn === false && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#223049] bg-[#0c1220] px-3.5 py-2 text-xs text-slate-300"
        >
          <span>
            Tier 1 preview compilation &amp; statevector simulation work right away.{" "}
            <strong className="text-slate-100">
              Sign in to save workspaces, run cloud <code className="font-mono text-cyan-300">osiris-cli</code> jobs,
              and connect GitHub/Zenodo.
            </strong>
          </span>
          <Link
            href="/auth"
            className="inline-flex items-center gap-1 rounded-md border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 font-medium text-cyan-200 hover:bg-cyan-500/25"
          >
            <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
            Sign In / Get Started
          </Link>
        </div>
      )}

      {/* Guided 3-step onboarding checklist for newly registered users */}
      <OnboardingChecklist />

      {/* S6-05: Mobile Pane Switcher (<1024px) */}
      <div className="flex lg:hidden rounded-lg border border-[#1a2436] bg-[#0b0f18] p-1 gap-1" role="tablist">
        {(
          [
            ["files", "Files", FolderOpen],
            ["editor", "Editor & Run", Code2],
            ["copilot", "OSIRIS Copilot", Sparkles],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={mobilePane === key}
            onClick={() => setMobilePane(key)}
            className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition ${
              mobilePane === key
                ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
                : "text-slate-400 hover:text-slate-100"
            }`}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* S6-03 & S6-04: 3-Pane Interactive IDE Workspace Above the Fold */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12 items-start">
        {/* LEFT PANE: Starter Circuits & Files */}
        <aside
          aria-label="Starter templates and workspace files"
          className={`lg:col-span-2 rounded-xl border border-[#1a2436] bg-[#0b0f18] p-3 space-y-3 ${
            mobilePane === "files" ? "block" : "hidden lg:block"
          }`}
        >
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
                    className={`w-full rounded-lg border px-2.5 py-2 text-left transition ${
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

          <div className="border-t border-[#1a2436] pt-2.5 space-y-1.5 text-xs">
            <Link
              href="/ide-platform/marketplace"
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-slate-300 hover:bg-slate-800/70 hover:text-cyan-200"
            >
              <Puzzle className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
              <span>Browse Marketplace</span>
            </Link>
            <Link
              href="/ide-platform/terminal"
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-slate-300 hover:bg-slate-800/70 hover:text-cyan-200"
            >
              <BarChart3 className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              <span>Multi-QPU Benchmarks</span>
            </Link>
            <Link
              href="/mission-control"
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-slate-300 hover:bg-slate-800/70 hover:text-cyan-200"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
              <span>Council &amp; Tasks</span>
            </Link>
            <Link
              href="/consulting"
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-slate-300 hover:bg-slate-800/70 hover:text-emerald-200"
            >
              <Sparkles className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              <span>Consulting &amp; Pilots</span>
            </Link>
          </div>
        </aside>

        {/* CENTER PANE: Editor + Circuit Diagram + Histogram + Live Terminal */}
        <section
          aria-label="Quantum code editor and simulation workbench"
          className={`${copilotOpen ? "lg:col-span-6" : "lg:col-span-10"} space-y-3 min-w-0 ${
            mobilePane === "editor" ? "block" : "hidden lg:block"
          }`}
        >
          {/* Editor Card */}
          <div className="rounded-xl border border-[#1a2436] bg-[#0b0f18] overflow-hidden">
            {/* Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1a2436] bg-[#0e1422] px-3 py-2">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <span className="font-mono text-xs font-semibold text-slate-100 truncate">
                  {activeCircuit.filename}
                </span>
                <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                  SIMULATED · hardware=false
                </span>
                <WorkspacePresenceBar activeFile={activeCircuit.filename} />
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={runCompileOnly}
                  className="inline-flex items-center gap-1 rounded-md border border-[#24324c] bg-[#101828] px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-cyan-500/40"
                >
                  <Code2 className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
                  Compile
                </button>
                <button
                  type="button"
                  onClick={() => runSimulation(source, activeCircuit.filename, shots, noiseKey)}
                  className="inline-flex items-center gap-1 rounded-md bg-cyan-500 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  Run Simulation
                </button>
                <button
                  type="button"
                  onClick={handleExportQasm}
                  className="inline-flex items-center gap-1 rounded-md border border-[#24324c] bg-[#101828] px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-cyan-500/40"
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
                  onClick={() => setCopilotOpen((prev) => !prev)}
                  title={copilotOpen ? "Collapse Copilot pane" : "Expand Copilot pane"}
                  aria-label={copilotOpen ? "Collapse Copilot pane" : "Expand Copilot pane"}
                  className="hidden lg:inline-flex items-center justify-center rounded-md border border-[#24324c] bg-[#101828] p-1 text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200"
                >
                  {copilotOpen ? <PanelRightClose className="h-4 w-4" /> : <PanelRightOpen className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {/* Sim Parameters Strip */}
            <div className="flex flex-wrap items-center gap-3 border-b border-[#182234] bg-[#0a0f1a] px-3 py-1.5 text-[11px] font-mono text-slate-400">
              <label className="flex items-center gap-1.5">
                <span>Noise:</span>
                <select
                  value={noiseKey}
                  onChange={(e) => setNoiseKey(e.target.value as "ideal" | "heron" | "qccd")}
                  className="rounded border border-[#223049] bg-[#070a10] px-1.5 py-0.5 text-[11px] text-slate-200"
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
              {compiledPreview.ok && (
                <span className="ml-auto text-slate-400">
                  {compiledPreview.numQubits}q · depth {compiledPreview.metrics.depth} · 2Q{" "}
                  {compiledPreview.metrics.twoQubitGates}
                </span>
              )}
            </div>

            {/* Code Editor */}
            <textarea
              value={source}
              onChange={(e) => setSource(e.target.value)}
              spellCheck={false}
              rows={11}
              aria-label="DNA-Lang or OpenQASM 3.0 source editor"
              className="w-full resize-y bg-[#070a10] p-3 font-mono text-xs leading-relaxed text-slate-100 focus:outline-none"
            />
          </div>

          {/* Lower Center Tabs: Visualizer & Histogram vs Live Terminal */}
          <div className="rounded-xl border border-[#1a2436] bg-[#0b0f18] overflow-hidden">
            <div className="flex items-center gap-1 border-b border-[#1a2436] bg-[#0e1422] px-2 py-1.5">
              <button
                type="button"
                onClick={() => setCenterTab("visualizer")}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  centerTab === "visualizer"
                    ? "bg-cyan-500/15 text-cyan-200 border border-cyan-500/30"
                    : "text-slate-400 hover:text-slate-100"
                }`}
              >
                <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                Circuit &amp; Measurement Histogram
              </button>
              <button
                type="button"
                onClick={() => setCenterTab("terminal")}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  centerTab === "terminal"
                    ? "bg-cyan-500/15 text-cyan-200 border border-cyan-500/30"
                    : "text-slate-400 hover:text-slate-100"
                }`}
              >
                <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
                Live Terminal (osiris-cli)
              </button>
              <button
                type="button"
                onClick={() => setCenterTab("benchmarks")}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  centerTab === "benchmarks"
                    ? "bg-cyan-500/15 text-cyan-200 border border-cyan-500/30"
                    : "text-slate-400 hover:text-slate-100"
                }`}
              >
                <BarChart3 className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                QPU Benchmark (QCCD vs IBM)
              </button>
            </div>

            {centerTab === "visualizer" ? (
              <div className="p-3 space-y-3">
                {compiledPreview.ok ? (
                  <CircuitDiagram numQubits={compiledPreview.numQubits} gates={compiledPreview.gates} />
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
                  <div className="space-y-2 border-t border-[#1a2436] pt-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                      <span>
                        Measurement Histogram ({simResult.shots.toLocaleString()} shots · SIMULATED · hardware=false)
                      </span>
                      {simResult.receipt && (
                        <span className="text-emerald-300">
                          sha256:{simResult.receipt.receipt_sha256.slice(0, 16)}…
                        </span>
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
                  </div>
                )}
              </div>
            ) : centerTab === "terminal" ? (
              <div className="p-3">
                <OsirisLiveTerminal
                  orgId={null}
                  activeRunId={null}
                  commandLabel={terminalLabel}
                  fallbackChunks={terminalChunks}
                  fallbackCompletion={terminalCompletion}
                />
              </div>
            ) : (
              <div className="p-3">
                <BenchmarkMatrix key={activeCircuit.id} initialSource={source} />
              </div>
            )}
          </div>
        </section>

        {/* RIGHT PANE: Docked OSIRIS AI Copilot + Research Radar (OPEN BY DEFAULT) */}
        {copilotOpen && (
          <aside
            aria-label="OSIRIS AI Copilot and Research Radar"
            className={`lg:col-span-4 rounded-xl border border-[#1a2436] bg-[#0b0f18] overflow-hidden flex flex-col min-h-[560px] max-h-[820px] ${
              mobilePane === "copilot" ? "flex" : "hidden lg:flex"
            }`}
          >
            <div className="flex items-center gap-1 border-b border-[#1a2436] bg-[#0e1422] px-2 py-1.5">
              <button
                type="button"
                onClick={() => setRightTab("copilot")}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  rightTab === "copilot"
                    ? "bg-cyan-500/15 text-cyan-200 border border-cyan-500/30"
                    : "text-slate-400 hover:text-slate-100"
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                OSIRIS Copilot
              </button>
              <button
                type="button"
                onClick={() => setRightTab("radar")}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  rightTab === "radar"
                    ? "bg-cyan-500/15 text-cyan-200 border border-cyan-500/30"
                    : "text-slate-400 hover:text-slate-100"
                }`}
              >
                <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                Research Radar
              </button>
            </div>

            <div className="flex-1 overflow-hidden p-3">
              {rightTab === "copilot" ? (
                <OsirisCopilotPanel
                  activeFile={activeCircuit.filename}
                  activeSource={source}
                  externalPrompt={externalPrompt}
                  onClearExternalPrompt={() => setExternalPrompt(null)}
                  onApplyPatch={(updatedContent, summary) => {
                    setSource(updatedContent)
                    runSimulation(updatedContent, activeCircuit.filename, shots, noiseKey, summary)
                  }}
                />
              ) : (
                <OsirisResearchRadarPanel
                  activeFile={activeCircuit.filename}
                  activeSource={source}
                  onCiteInEditor={(line) => setSource((prev) => `${line}\n${prev}`)}
                  onAskCopilot={(prompt) => {
                    setExternalPrompt(prompt)
                    setRightTab("copilot")
                  }}
                />
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  )
}
