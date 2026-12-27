"use client"

import { TerminalLauncher } from "@/components/workbench/terminal-launcher"
import type React from "react"
import { useState, useRef, useEffect } from "react"
import Link from "next/link"
import { Button } from "@/components/ui/button"
import { GlassCard } from "@/components/ui/glass-card"
import { Terminal, ChevronRight, Cloud, BarChart3, LogIn } from "lucide-react"
import { useNativeNeon } from "@/components/neon-mode"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"
import { governedOutput, isTerminalVerb } from "@/lib/osiris/terminal-client"
import { OsirisLiveTerminal } from "@/components/workbench/osiris-live-terminal"
import { OsirisRunHistory } from "@/components/workbench/osiris-run-history"
import { BenchmarkMatrix } from "@/components/workbench/benchmark-matrix"
import type { CliRunRecord, LiveChunk } from "@/hooks/use-osiris-cli-stream"

interface TerminalLine {
  type: "input" | "output" | "error" | "success" | "info"
  content: string
}

const initialLines: TerminalLine[] = [
  { type: "info", content: "Quantum Agent Lab CLI Terminal" },
  {
    type: "info",
    content: "Type 'help' for local-daemon commands, or switch to 'Cloud CLI & Audit' or 'Backend Comparison' above.",
  },
  { type: "info", content: "" },
]

const commands: Record<string, (args: string[]) => string[]> = {
  help: () => [
    "Available commands:",
    "",
    "Local Quantum Agent Lab CLI daemon (available when running the local osiris-cli service):",
    "  ls                 - List the DNA-Lang examples shipped by the local service",
    "  cat <file>         - View an example's source from the local service",
    "  express <file>     - Run an example on the local simulator and print its receipt",
    "  status             - Show local Quantum Agent Lab daemon status",
    "  osiris <command>   - status, repos, governance, jobs, receipts, claims, examples",
    "",
    "  clear              - Clear terminal",
    "",
    "On the public web deployment, use the 'Cloud CLI & Audit' or 'Backend Comparison' tabs above,",
    "or install osiris-cli locally to run daemon commands.",
  ],
}

const lineType = (line: string): TerminalLine["type"] =>
  line.startsWith("[ERROR]") ? "error" : line.startsWith("[SUCCESS]") ? "success" : line.startsWith("[") ? "info" : "output"

export default function TerminalPage() {
  const [activeTab, setActiveTab] = useState<"local" | "cloud" | "benchmarks">("benchmarks")
  const [lines, setLines] = useState<TerminalLine[]>(initialLines)
  const [input, setInput] = useState("")
  const [history, setHistory] = useState<string[]>([])
  const [historyIndex, setHistoryIndex] = useState(-1)
  const [authStatus, setAuthStatus] = useState<"checking" | "guest" | "authenticated">("checking")
  const [cloudOrgId, setCloudOrgId] = useState("")
  const [cloudWorkspaceId, setCloudWorkspaceId] = useState("")
  const [cloudFile, setCloudFile] = useState("bell_state.dna")
  const [cloudCmd, setCloudCmd] = useState<"compile" | "sim" | "inspect">("sim")
  const [activeRunId, setActiveRunId] = useState<string | null>(null)
  const [cloudLabel, setCloudLabel] = useState<string>("Quantum Agent Lab Hosted CLI Runner")
  const [cloudError, setCloudError] = useState<string | null>(null)
  const [cloudRunning, setCloudRunning] = useState(false)
  const [fallbackChunks, setFallbackChunks] = useState<LiveChunk[]>([])
  const [fallbackCompletion, setFallbackCompletion] = useState<{
    exitCode: number
    durationMs: number
    artifactSha256: string
  } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const terminalRef = useRef<HTMLDivElement>(null)

  const runCloudCli = async () => {
    if (!cloudOrgId.trim() || !cloudWorkspaceId.trim()) {
      setCloudError("Organization UUID and Workspace UUID are required (sign in at /auth first).")
      return
    }
    const nextRunId = crypto.randomUUID()
    setActiveRunId(nextRunId)
    setCloudLabel(`osiris ${cloudCmd} ${cloudFile}`)
    setCloudError(null)
    setFallbackChunks([])
    setFallbackCompletion(null)
    setCloudRunning(true)

    const commandPayload =
      cloudCmd === "compile"
        ? { cmd: "compile" as const, file: cloudFile, target: "openqasm3" as const }
        : cloudCmd === "inspect"
          ? { cmd: "inspect" as const, file: cloudFile }
          : { cmd: "sim" as const, file: cloudFile, shots: 1024, noiseModel: "ideal" as const }

    try {
      const res = await fetch("/api/osiris/cli", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          runId: nextRunId,
          orgId: cloudOrgId.trim(),
          workspaceId: cloudWorkspaceId.trim(),
          command: commandPayload,
        }),
      })
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
      if (!res.ok) {
        setCloudError(
          res.status === 401
            ? "Sign in at /auth to dispatch hosted CLI runs."
            : typeof body?.error === "string"
              ? body.error
              : `Request failed (${res.status})`,
        )
        return
      }
      const nextChunks: LiveChunk[] = []
      if (typeof body?.stdout === "string" && body.stdout) {
        nextChunks.push({ stream: "stdout", text: body.stdout, seq: 1 })
      }
      if (typeof body?.stderr === "string" && body.stderr) {
        nextChunks.push({ stream: "stderr", text: body.stderr, seq: 2 })
      }
      setFallbackChunks(nextChunks)
      if (typeof body?.exitCode === "number" && typeof body?.artifactSha256 === "string") {
        setFallbackCompletion({
          exitCode: body.exitCode,
          durationMs: typeof body.durationMs === "number" ? body.durationMs : 0,
          artifactSha256: body.artifactSha256,
        })
      }
    } catch (err) {
      setCloudError(err instanceof Error ? err.message : "Network error invoking /api/osiris/cli")
    } finally {
      setCloudRunning(false)
    }
  }

  const handleSelectHistoryRun = (run: CliRunRecord) => {
    setActiveRunId(run.id)
    setCloudLabel(`osiris ${run.command} ${(run.args ?? []).slice(1).join(" ")}`.trim())
    const chunks: LiveChunk[] = []
    if (run.stdout_excerpt) chunks.push({ stream: "stdout", text: run.stdout_excerpt, seq: 1 })
    if (run.stderr_excerpt) chunks.push({ stream: "stderr", text: run.stderr_excerpt, seq: 2 })
    setFallbackChunks(chunks)
    setFallbackCompletion(
      run.artifact_sha256
        ? {
            exitCode: run.exit_code ?? -1,
            durationMs: run.duration_ms ?? 0,
            artifactSha256: run.artifact_sha256,
          }
        : null,
    )
  }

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
        setCloudOrgId(session.orgId)
        setCloudWorkspaceId(session.workspaceId)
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
          if (payload.orgId) setCloudOrgId((prev) => prev || String(payload.orgId))
          if (payload.workspaceId) setCloudWorkspaceId((prev) => prev || String(payload.workspaceId))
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
    if (terminalRef.current) {
      terminalRef.current.scrollTop = terminalRef.current.scrollHeight
    }
  }, [lines])

  const handleCommand = (cmd: string) => {
    const trimmed = cmd.trim()
    if (!trimmed) return

    setHistory([...history, trimmed])
    setHistoryIndex(-1)

    const newLines: TerminalLine[] = [{ type: "input", content: `> ${trimmed}` }]
    const [command, ...args] = trimmed.split(" ")

    if (command === "clear") {
      setLines(initialLines)
      setInput("")
      return
    }

    if (isTerminalVerb(command)) {
      setLines((prev) => [...prev, ...newLines])
      setInput("")
      void governedOutput(command, args).then((output) => {
        const publicDisabled = output.some((l) => /disabled on this public deployment/i.test(l))
        const display = publicDisabled
          ? [
              "[INFO] Available in the local CLI (osiris-cli) when connected to a local Quantum Agent Lab service. Use 'Backend Comparison' or 'Cloud CLI & Audit' above on this public site.",
            ]
          : output
        setLines((prev) => [...prev, ...display.map((line) => ({ type: lineType(line), content: line }))])
      })
      return
    }

    if (commands[command]) {
      commands[command](args).forEach((line) => {
        newLines.push({ type: lineType(line), content: line })
      })
    } else {
      newLines.push({
        type: "error",
        content: `Command not found: ${command}. Type 'help' for available commands.`,
      })
    }

    setLines((prev) => [...prev, ...newLines])
    setInput("")
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      handleCommand(input)
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      if (history.length > 0 && historyIndex < history.length - 1) {
        const newIndex = historyIndex + 1
        setHistoryIndex(newIndex)
        setInput(history[history.length - 1 - newIndex])
      }
    } else if (e.key === "ArrowDown") {
      e.preventDefault()
      if (historyIndex > 0) {
        const newIndex = historyIndex - 1
        setHistoryIndex(newIndex)
        setInput(history[history.length - 1 - newIndex])
      } else if (historyIndex === 0) {
        setHistoryIndex(-1)
        setInput("")
      }
    }
  }

  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-card">
        <div className="flex items-center gap-2">
          <Link
            href={authStatus === "authenticated" ? "/ide-platform" : "/"}
            aria-label={authStatus === "authenticated" ? "Back to Platform Hub" : "Back to Workbench"}
          >
            <Button variant="ghost" size="sm">
              <ChevronRight className="h-4 w-4 rotate-180" />
            </Button>
          </Link>
          <Terminal className="h-5 w-5 text-primary" />
          <h1 className="font-semibold text-base">Terminal &amp; Backend Comparison</h1>
        </div>
        <TerminalLauncher key={authStatus} source="" filename="main.py" />
        <Link href="/docs" className="text-xs font-mono text-cyan-400 hover:underline">
          CLI Documentation
        </Link>
      </div>

      <div className="p-4 min-h-[calc(100vh-140px)] space-y-3">
        {authStatus === "guest" && (
          <div
            data-testid="terminal-guest-banner"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-4 py-2.5 text-xs"
          >
            <span className="text-cyan-100">
              Viewing public read-only Multi-QPU Benchmark Matrix. Sign in to connect BYOK keys or dispatch cloud jobs.
            </span>
            <Link href="/auth?next=%2Fide-platform%2Fterminal">
              <Button size="sm" variant="secondary" className="gap-1.5">
                <LogIn className="h-3.5 w-3.5" />
                Sign In
              </Button>
            </Link>
          </div>
        )}

        <GlassCard depth={3} className="min-h-[600px] flex flex-col">
          {/* Terminal Tabs */}
          <div className="flex flex-wrap items-center gap-1 px-2 py-1 border-b border-border">
            <button
              type="button"
              onClick={() => setActiveTab("benchmarks")}
              className={`flex items-center gap-2 px-3 py-1 rounded text-sm transition ${
                activeTab === "benchmarks" ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50"
              }`}
            >
              <BarChart3 className="h-3.5 w-3.5 text-emerald-400" />
              <span>Backend Comparison</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("cloud")}
              className={`flex items-center gap-2 px-3 py-1 rounded text-sm transition ${
                activeTab === "cloud" ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50"
              }`}
            >
              <Cloud className="h-3.5 w-3.5 text-cyan-400" />
              <span>Cloud CLI &amp; Audit</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("local")}
              className={`flex items-center gap-2 px-3 py-1 rounded text-sm transition ${
                activeTab === "local" ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50"
              }`}
            >
              <Terminal className="h-3.5 w-3.5" />
              <span>Local CLI Daemon</span>
            </button>
          </div>

          {activeTab === "local" ? (
            <div
              ref={terminalRef}
              className="flex-1 p-4 font-mono text-sm overflow-auto"
              onClick={() => inputRef.current?.focus()}
            >
              {lines.map((line, i) => (
                <div
                  key={i}
                  className={`
                    ${line.type === "input" ? "text-primary" : ""}
                    ${line.type === "error" ? "text-destructive" : ""}
                    ${line.type === "success" ? "text-secondary" : ""}
                    ${line.type === "info" ? "text-accent" : ""}
                    ${line.type === "output" ? "text-foreground" : ""}
                    whitespace-pre-wrap
                  `}
                >
                  {line.content || "\u00A0"}
                </div>
              ))}

              <div className="flex items-center">
                <span className="text-primary mr-2">{">"}</span>
                <input
                  ref={inputRef}
                  type="text"
                  aria-label="Local CLI terminal command"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={handleKeyDown}
                  className="flex-1 bg-transparent outline-none text-foreground"
                  spellCheck={false}
                />
              </div>
            </div>
          ) : activeTab === "cloud" ? (
            <div className="flex-1 overflow-auto p-4 space-y-4">
              {authStatus !== "authenticated" ? (
                <div
                  data-testid="terminal-cloud-guest-gate"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-cyan-500/30 bg-cyan-500/10 p-4 text-xs"
                >
                  <div className="space-y-1">
                    <div className="font-semibold text-foreground">
                      Sign in to connect BYOK keys or dispatch cloud jobs
                    </div>
                    <p className="text-muted-foreground">
                      Your workspace automatically provisions organization &amp; workspace context so you can compile,
                      inspect, and simulate circuits with immutable <code className="font-mono">cli_runs</code> SHA-256
                      audit receipts.
                    </p>
                  </div>
                  <Link href="/auth?next=%2Fide-platform%2Fterminal">
                    <Button size="sm" className="gap-1.5">
                      <LogIn className="h-3.5 w-3.5" />
                      Sign In
                    </Button>
                  </Link>
                </div>
              ) : (
                <div className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-card/50 p-3 text-xs font-mono">
                  <label className="flex flex-col gap-1">
                    <span className="text-muted-foreground">Command (Tier 1)</span>
                    <select
                      value={cloudCmd}
                      onChange={(e) => setCloudCmd(e.target.value as "compile" | "sim" | "inspect")}
                      className="rounded border border-border bg-background px-2.5 py-1.5 text-xs"
                    >
                      <option value="sim">sim (1,024 shots · ideal)</option>
                      <option value="compile">compile (OpenQASM 3.0)</option>
                      <option value="inspect">inspect (metrics &amp; SHA-256)</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-muted-foreground">Circuit / Template</span>
                    <select
                      value={cloudFile}
                      onChange={(e) => setCloudFile(e.target.value)}
                      className="rounded border border-border bg-background px-2.5 py-1.5 text-xs"
                    >
                      <option value="bell_state.dna">bell_state.dna (2Q Bell)</option>
                      <option value="ghz_4q.dna">ghz_4q.dna (4Q GHZ)</option>
                      <option value="h2_qccd_qec_starter.qasm">5Q repetition code (local QCCD simulation)</option>
                      <option value="bitflip_qec.qasm">bitflip_qec.qasm (3Q Bit-Flip)</option>
                      <option value="steane_qec.dna">steane_qec.dna (7Q Steane)</option>
                      <option value="vqe_h2.qasm">vqe_h2.qasm (2Q H2 VQE)</option>
                    </select>
                  </label>
                  <Button
                    size="sm"
                    onClick={() => {
                      void runCloudCli()
                    }}
                    disabled={cloudRunning || !cloudOrgId}
                  >
                    {cloudRunning ? "Running..." : "Dispatch CLI"}
                  </Button>
                  <span className="ml-auto text-[11px] text-emerald-300">
                    {cloudOrgId ? "Workspace connected" : "Loading workspace…"}
                  </span>
                  {cloudError && <p className="w-full text-destructive">{cloudError}</p>}
                </div>
              )}

              <OsirisLiveTerminal
                orgId={cloudOrgId.trim() || null}
                activeRunId={activeRunId}
                commandLabel={cloudLabel}
                fallbackChunks={fallbackChunks}
                fallbackCompletion={fallbackCompletion}
              />

              <OsirisRunHistory
                orgId={cloudOrgId.trim() || null}
                selectedRunId={activeRunId}
                onSelectRun={handleSelectHistoryRun}
              />
            </div>
          ) : (
            <div className="flex-1 overflow-auto p-4">
              <BenchmarkMatrix
                orgId={cloudOrgId.trim() || undefined}
                workspaceId={cloudWorkspaceId.trim() || undefined}
              />
            </div>
          )}
        </GlassCard>
      </div>
    </div>
  )
}
