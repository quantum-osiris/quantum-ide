"use client"

import { useCallback, useRef, useState } from "react"
import { Terminal, Send, Shield } from "lucide-react"

interface TranscriptLine { id: number; text: string; kind: "prompt" | "response" | "error" }

function formatResult(value: unknown): string {
  if (typeof value === "string") return value
  if (value === undefined || value === null) return "No result returned."
  return JSON.stringify(value, null, 2)
}

export function OsirisTerminal() {
  const [command, setCommand] = useState("")
  const [busy, setBusy] = useState(false)
  const [transcript, setTranscript] = useState<TranscriptLine[]>([
    { id: 0, kind: "response", text: "OSIRIS read-only console | Commands: help, status, repos, governance, jobs, receipts, claims, clear\nAll execution is governed. Shell and GitHub writes are disabled." },
  ])
  const history = useRef<string[]>([])
  const historyIndex = useRef(0)
  const counter = useRef(1)

  const append = useCallback((text: string, kind: TranscriptLine["kind"]) => {
    setTranscript(prev => [...prev.slice(-100), { id: counter.current++, kind, text }])
  }, [])

  async function submit(value = command) {
    const cmd = value.trim()
    if (!cmd || busy) return
    history.current.push(cmd)
    historyIndex.current = history.current.length
    setCommand("")
    if (cmd.toLowerCase() === "clear") { setTranscript([]); return }
    append(`osiris> ${cmd}`, "prompt")
    setBusy(true)
    try {
      const response = await fetch("/api/osiris/workbench/terminal", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ command: cmd }), cache: "no-store",
      })
      const data = await response.json() as { ok?: boolean; result?: unknown; error?: string }
      append(data.ok ? formatResult(data.result) : (data.error ?? `Request failed (${response.status})`), data.ok ? "response" : "error")
    } catch { append("Cannot reach the local Next.js terminal API.", "error") }
    finally { setBusy(false) }
  }

  return (
    <section className="h-full min-h-[300px] flex flex-col bg-background/70" aria-label="Read-only OSIRIS terminal">
      <div className="flex items-center gap-2 border-b border-border/40 p-3">
        <Terminal className="w-4 h-4 text-primary" />
        <strong className="text-xs">OSIRIS Terminal</strong>
        <span className="ml-auto text-[10px] text-muted-foreground flex items-center gap-1"><Shield className="w-3 h-3" /> READ ONLY</span>
      </div>
      <div className="flex-1 overflow-y-auto space-y-2 p-3 font-mono text-[11px] whitespace-pre-wrap break-all" role="log" aria-live="polite">
        {transcript.map(line => <div key={line.id} className={line.kind === "error" ? "text-destructive" : line.kind === "prompt" ? "text-primary" : "text-muted-foreground"}>{line.text}</div>)}
      </div>
      <form className="flex items-center gap-2 border-t border-border/40 p-2" onSubmit={event => { event.preventDefault(); void submit() }}>
        <label htmlFor="osiris-command" className="text-xs font-mono text-primary">$</label>
        <input id="osiris-command" className="flex-1 min-w-0 bg-transparent outline-none text-xs font-mono text-foreground" value={command} disabled={busy} placeholder="help" autoComplete="off" spellCheck={false}
          onChange={event => setCommand(event.target.value)}
          onKeyDown={event => {
            if (event.key === "ArrowUp") { event.preventDefault(); historyIndex.current = Math.max(0, historyIndex.current - 1); setCommand(history.current[historyIndex.current] ?? "") }
            if (event.key === "ArrowDown") { event.preventDefault(); historyIndex.current = Math.min(history.current.length, historyIndex.current + 1); setCommand(history.current[historyIndex.current] ?? "") }
          }} />
        <button type="submit" disabled={busy || !command.trim()} aria-label="Execute approved read-only command" className="text-primary disabled:opacity-40"><Send className="w-4 h-4" /></button>
      </form>
    </section>
  )
}
