"use client"

import type React from "react"

import { useState, useRef, useEffect } from "react"
import Link from "next/link"
import { Button } from "@/components/ui/button"
import { GlassCard } from "@/components/ui/glass-card"
import { Badge } from "@/components/ui/badge"
import { Terminal, ChevronRight, Plus, X, Activity, Cloud, BarChart3 } from "lucide-react"
import { claimStatus } from "@/lib/osiris/evidence"
import { governedOutput, isTerminalVerb } from "@/lib/osiris/terminal-client"
import { OsirisLiveTerminal } from "@/components/workbench/osiris-live-terminal"
import { OsirisRunHistory } from "@/components/workbench/osiris-run-history"
import { BenchmarkMatrix } from "@/components/workbench/benchmark-matrix"
import type { CliRunRecord, LiveChunk } from "@/hooks/use-osiris-cli-stream"

interface TerminalLine {
  type: "input" | "output" | "error" | "success" | "info"
  content: string
  timestamp: Date
}

const initialLines: TerminalLine[] = [
  { type: "info", content: "DNA-Lang Quantum Terminal v4.0.0-singularity", timestamp: new Date() },
  { type: "info", content: "Type 'help' for available commands", timestamp: new Date() },
  {
    type: "info",
    content: "ls, cat, express, status and osiris use the local governed OSIRIS service. [DEMO] marks sample output.",
    timestamp: new Date(),
  },
  { type: "info", content: "", timestamp: new Date() },
]

const commands: Record<string, (args: string[]) => string[]> = {
  help: () => [
    "Available commands:",
    "",
    "Local OSIRIS service (governed, simulator only):",
    "  ls                 - List the DNA-Lang examples the service ships",
    "  cat <file>         - View an example's source",
    "  express <file>     - Run an example on the simulator; prints the result and its receipt",
    "  status             - Show the service's status",
    "  osiris <command>   - status, repos, governance, jobs, receipts, claims, examples",
    "",
    "Demo output (nothing is run, created or connected):",
    "  organism <name>    - Create new organism",
    "  evolve <gen>       - Run evolution for N generations",
    "  habitat <name>     - Connect to quantum habitat",
    "  phi                - Show current Φ metrics",
    "",
    "  clear              - Clear terminal",
  ],
  phi: () => [
    "Φ, ΛΦ and the 51.843° angle are REFUTED in the evidence register (Claims Firewall).",
    "No such metric is measured or reported here.",
  ],
  habitat: (args) => {
    if (args.length === 0) return ["Current habitat: ibm_fez", "Use 'habitat <name>' to switch"]
    return [`Connecting to habitat: ${args[0]}...`, `[SUCCESS] Connected to ${args[0]}`, `Qubits available: 156`]
  },
  evolve: (args) => {
    const gens = Number.parseInt(args[0]) || 10
    return [
      `Starting evolution for ${gens} generations...`,
      `[EVOLUTION] Gen 1/${gens} - Fitness: 0.72`,
      `[EVOLUTION] Gen ${Math.floor(gens / 2)}/${gens} - Fitness: 0.85`,
      `[EVOLUTION] Gen ${gens}/${gens} - Fitness: 0.94`,
      `[SUCCESS] Evolution complete. Best fitness: 0.94`,
    ]
  },
  organism: (args) => {
    if (args.length === 0) return ["[ERROR] Usage: organism <name>"]
    return [`Creating organism: ${args[0]}`, `[SUCCESS] Organism ${args[0]}.dna created`]
  },
}

/** Printed before the output of the commands that have no backend: what follows is sample text. */
const DEMO_NOTE = "[DEMO] Sample output. Nothing was run, created or connected."
const PHI_NOTE = `[DEMO] These values are not measured. Claims register: ${claimStatus("CCCE_METRICS")}; ${claimStatus("LAMBDA_PHI")}; ${claimStatus("THETA_LOCK")}.`

const lineType = (line: string): TerminalLine["type"] =>
  line.startsWith("[ERROR]") ? "error" : line.startsWith("[SUCCESS]") ? "success" : line.startsWith("[") ? "info" : "output"

export default function TerminalPage() {
  const [activeTab, setActiveTab] = useState<"local" | "cloud" | "benchmarks">("local")
  const [lines, setLines] = useState<TerminalLine[]>(initialLines)
  const [input, setInput] = useState("")
  const [history, setHistory] = useState<string[]>([])
  const [historyIndex, setHistoryIndex] = useState(-1)
  const [phi] = useState(0.847)
  const [cloudOrgId, setCloudOrgId] = useState("")
  const [cloudWorkspaceId, setCloudWorkspaceId] = useState("")
  const [cloudFile, setCloudFile] = useState("bell.dna")
  const [cloudCmd, setCloudCmd] = useState<"compile" | "sim" | "inspect">("sim")
  const [activeRunId, setActiveRunId] = useState<string | null>(null)
  const [cloudLabel, setCloudLabel] = useState<string>("OSIRIS Live Terminal")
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
      setCloudError("Organization UUID and Workspace UUID are required.")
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
        setCloudError(typeof body?.error === "string" ? body.error : `Request failed (${res.status})`)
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

    const newLines: TerminalLine[] = [{ type: "input", content: `> ${trimmed}`, timestamp: new Date() }]

    const [command, ...args] = trimmed.split(" ")

    if (command === "clear") {
      setLines(initialLines)
      return
    }

    if (isTerminalVerb(command)) {
      // Answered by the governed OSIRIS service; the lines arrive when it replies.
      setLines((prev) => [...prev, ...newLines])
      setInput("")
      void governedOutput(command, args).then((output) => {
        setLines((prev) => [...prev, ...output.map((line) => ({ type: lineType(line), content: line, timestamp: new Date() }))])
      })
      return
    }

    if (commands[command]) {
      const output = command === "help" ? commands[command](args) : [command === "phi" ? PHI_NOTE : DEMO_NOTE, ...commands[command](args)]
      output.forEach((line) => {
        newLines.push({ type: lineType(line), content: line, timestamp: new Date() })
      })
    } else {
      newLines.push({
        type: "error",
        content: `Command not found: ${command}. Type 'help' for available commands.`,
        timestamp: new Date(),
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
          <Link href="/ide-platform">
            <Button variant="ghost" size="sm">
              <ChevronRight className="h-4 w-4 rotate-180" />
            </Button>
          </Link>
          <Terminal className="h-5 w-5 text-primary" />
          <span className="font-semibold">Quantum Terminal</span>
          <Badge variant="outline" className="ml-2">
            <Activity className="h-3 w-3 mr-1 text-secondary" />
            Φ: {phi.toFixed(3)}
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm">
            <Plus className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="p-4 h-[calc(100vh-180px)]">
        <GlassCard depth={3} className="h-full flex flex-col">
          {/* Terminal Tabs */}
          <div className="flex items-center gap-1 px-2 py-1 border-b border-border">
            <button
              type="button"
              onClick={() => setActiveTab("local")}
              className={`flex items-center gap-2 px-3 py-1 rounded text-sm transition ${
                activeTab === "local" ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50"
              }`}
            >
              <Terminal className="h-3 w-3" />
              <span>Terminal 1</span>
              <X className="h-3 w-3 opacity-60" />
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("cloud")}
              className={`flex items-center gap-2 px-3 py-1 rounded text-sm transition ${
                activeTab === "cloud" ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50"
              }`}
            >
              <Cloud className="h-3 w-3 text-cyan-400" />
              <span>Cloud CLI &amp; Audit</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("benchmarks")}
              className={`flex items-center gap-2 px-3 py-1 rounded text-sm transition ${
                activeTab === "benchmarks" ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50"
              }`}
            >
              <BarChart3 className="h-3 w-3 text-emerald-400" />
              <span>Benchmarks</span>
            </button>
          </div>

          {activeTab === "local" ? (
            /* Terminal Content */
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

              {/* Input Line */}
              <div className="flex items-center">
                <span className="text-primary mr-2">{">"}</span>
                <input
                  ref={inputRef}
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={handleKeyDown}
                  className="flex-1 bg-transparent outline-none text-foreground"
                  autoFocus
                  spellCheck={false}
                />
              </div>
            </div>
          ) : activeTab === "cloud" ? (
            <div className="flex-1 overflow-auto p-4 space-y-4">
              <div className="flex flex-wrap items-end gap-2 rounded-lg border border-border bg-card/50 p-3 text-xs font-mono">
                <label className="flex flex-col gap-1">
                  <span className="text-muted-foreground">Organization UUID</span>
                  <input
                    type="text"
                    value={cloudOrgId}
                    onChange={(e) => setCloudOrgId(e.target.value)}
                    placeholder="00000000-0000-4000-8000-000000000000"
                    className="w-64 rounded border border-border bg-background px-2 py-1 text-xs"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-muted-foreground">Workspace UUID</span>
                  <input
                    type="text"
                    value={cloudWorkspaceId}
                    onChange={(e) => setCloudWorkspaceId(e.target.value)}
                    placeholder="00000000-0000-4000-8000-000000000001"
                    className="w-64 rounded border border-border bg-background px-2 py-1 text-xs"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-muted-foreground">Command (Tier 1)</span>
                  <select
                    value={cloudCmd}
                    onChange={(e) => setCloudCmd(e.target.value as "compile" | "sim" | "inspect")}
                    className="rounded border border-border bg-background px-2 py-1 text-xs"
                  >
                    <option value="sim">sim</option>
                    <option value="compile">compile</option>
                    <option value="inspect">inspect</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-muted-foreground">File</span>
                  <input
                    type="text"
                    value={cloudFile}
                    onChange={(e) => setCloudFile(e.target.value)}
                    className="w-36 rounded border border-border bg-background px-2 py-1 text-xs"
                  />
                </label>
                <Button
                  size="sm"
                  onClick={() => {
                    void runCloudCli()
                  }}
                  disabled={cloudRunning}
                >
                  {cloudRunning ? "Running..." : "Dispatch CLI"}
                </Button>
                {cloudError && <p className="w-full text-destructive">{cloudError}</p>}
              </div>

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
