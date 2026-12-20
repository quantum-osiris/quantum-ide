"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useLiveRunOutput, type LiveChunk } from "@/hooks/use-osiris-cli-stream"
import { parseAnsi, stripAnsi } from "@/lib/osiris/ansi-parser"

const STATUS_DOT: Record<string, string> = {
  idle: "bg-zinc-600",
  unconfigured: "bg-zinc-500",
  connecting: "bg-amber-400 animate-pulse",
  live: "bg-emerald-400 animate-pulse",
  complete: "bg-cyan-400",
  error: "bg-red-500",
}

export function OsirisLiveTerminal({
  orgId,
  activeRunId,
  commandLabel,
  fallbackChunks,
  fallbackCompletion,
}: {
  orgId: string | null
  activeRunId: string | null
  commandLabel?: string
  fallbackChunks?: LiveChunk[]
  fallbackCompletion?: { exitCode: number; durationMs: number; artifactSha256: string } | null
}) {
  const { chunks: liveChunks, completion: liveCompletion, status } = useLiveRunOutput(orgId, activeRunId)
  const chunks = useMemo(
    () => (liveChunks.length > 0 ? liveChunks : (fallbackChunks ?? [])),
    [liveChunks, fallbackChunks],
  )
  const completion = liveCompletion ?? fallbackCompletion ?? null

  const viewportRef = useRef<HTMLDivElement>(null)
  const [copied, setCopied] = useState(false)
  const [exported, setExported] = useState(false)

  useEffect(() => {
    const el = viewportRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [chunks.length, completion])

  const parsedChunks = useMemo(
    () =>
      chunks.map((chunk) => ({
        ...chunk,
        spans: parseAnsi(chunk.text, chunk.stream === "stderr" ? "#f87171" : undefined),
      })),
    [chunks],
  )

  const plainTextOutput = useMemo(
    () => stripAnsi(chunks.map((c) => c.text).join("")),
    [chunks],
  )

  const hasOutput = plainTextOutput.length > 0

  const handleCopy = useCallback(async () => {
    if (!hasOutput || typeof navigator === "undefined" || !navigator.clipboard) return
    try {
      await navigator.clipboard.writeText(plainTextOutput)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      /* ignore clipboard denial */
    }
  }, [hasOutput, plainTextOutput])

  const handleExport = useCallback(() => {
    if (!hasOutput || typeof document === "undefined") return
    const header = [
      `# Quantum Agent Lab — CLI Execution Log`,
      `# Run ID:          ${activeRunId ?? "n/a"}`,
      `# Command:         ${commandLabel ?? "osiris-cli"}`,
      `# Exit Code:       ${completion?.exitCode ?? "running"}`,
      `# Artifact SHA-256:${completion ? ` ${completion.artifactSha256}` : " pending"}`,
      `# Exported:        ${new Date().toISOString()}`,
      `${"-".repeat(72)}`,
      "",
    ].join("\n")

    const blob = new Blob([header + plainTextOutput], { type: "text/plain;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `osiris-run-${(activeRunId ?? "output").slice(0, 8)}.txt`
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
    setExported(true)
    window.setTimeout(() => setExported(false), 1800)
  }, [activeRunId, commandLabel, completion, hasOutput, plainTextOutput])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey) return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return
      }

      const key = e.key.toLowerCase()
      if (key === "c") {
        e.preventDefault()
        void handleCopy()
      } else if (key === "s") {
        e.preventDefault()
        handleExport()
      }
    }

    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [handleCopy, handleExport])

  return (
    <div className="flex flex-col rounded-lg border border-zinc-800 bg-zinc-950 font-mono text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-3 py-1.5 text-zinc-400">
        <div className="flex items-center gap-2">
          <span className={`h-2 w-2 rounded-full ${STATUS_DOT[status] ?? "bg-zinc-600"}`} />
          <span className="font-semibold text-zinc-200">
            {commandLabel ?? "Quantum Agent Lab Live Terminal"}
          </span>
          {activeRunId && (
            <span className="text-[10px] text-zinc-500">run:{activeRunId.slice(0, 8)}</span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {completion && (
            <span
              className={`mr-1 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                completion.exitCode === 0
                  ? "bg-emerald-950 text-emerald-300"
                  : "bg-red-950 text-red-300"
              }`}
            >
              exit {completion.exitCode} · {completion.durationMs}ms
            </span>
          )}

          <button
            type="button"
            onClick={() => {
              void handleCopy()
            }}
            disabled={!hasOutput}
            title="Copy plain-text output (Cmd/Ctrl + Shift + C)"
            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300 transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {copied ? "Copied" : "Copy"}
          </button>

          <button
            type="button"
            onClick={handleExport}
            disabled={!hasOutput}
            title="Export log as .txt with SHA-256 provenance header (Cmd/Ctrl + Shift + S)"
            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300 transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {exported ? "Saved .txt" : "Export .txt"}
          </button>
        </div>
      </div>

      <div
        ref={viewportRef}
        className="h-72 overflow-y-auto whitespace-pre-wrap break-words p-3 leading-relaxed text-zinc-200"
      >
        {parsedChunks.length === 0 ? (
          <span className="text-zinc-500">
            {status === "live" || status === "connecting"
              ? "Awaiting sandboxed osiris-cli output..."
              : status === "unconfigured"
                ? "Realtime broadcast channel unconfigured (NEXT_PUBLIC_SUPABASE_URL not set). Final CLI output will appear here on completion."
                : "Select or execute an Quantum Agent Lab CLI command to stream live ANSI output."}
          </span>
        ) : (
          parsedChunks.map((chunk) => (
            <span key={chunk.seq}>
              {chunk.spans.map((span, idx) => (
                <span
                  key={`${chunk.seq}-${idx}`}
                  style={{
                    color: span.color,
                    fontWeight: span.bold ? 700 : undefined,
                    opacity: span.dim ? 0.65 : undefined,
                  }}
                >
                  {span.text}
                </span>
              ))}
            </span>
          ))
        )}
      </div>

      {completion && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800 bg-zinc-900/40 px-3 py-1 text-[10px] text-zinc-500">
          <span>Artifact SHA-256: {completion.artifactSha256}</span>
          <span>Shortcuts: Ctrl/Cmd+Shift+C (Copy) · Ctrl/Cmd+Shift+S (Export .txt)</span>
        </div>
      )}
    </div>
  )
}
