"use client"

import { useDeferredValue, useMemo, useRef } from "react"
import { AlertCircle, Cpu } from "lucide-react"
import { highlightCell } from "@/lib/osiris/highlight"
import type { CompileResult } from "@/lib/quantum/engine"
import { extractGeneCostSummaries } from "@/lib/quantum/gene-costs"

export interface DnaCodeEditorProps {
  source: string
  onChange: (next: string) => void
  compiled: CompileResult
  activeSourceLine?: number | null
  onSelectSourceLine?: (line: number | null) => void
  ariaLabel?: string
}

/**
 * Line-numbered, syntax-colored DNA-Lang & OpenQASM 3.0 editor with zero left-border clipping,
 * 2-space Tab indentation, compiler diagnostic markers, and clickable per-gene gate-cost pills.
 */
export function DnaCodeEditor({
  source,
  onChange,
  compiled,
  activeSourceLine = null,
  onSelectSourceLine,
  ariaLabel = "DNA-Lang or OpenQASM 3.0 source editor",
}: DnaCodeEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const backdropRef = useRef<HTMLPreElement>(null)
  const gutterRef = useRef<HTMLDivElement>(null)

  const deferredSource = useDeferredValue(source)
  const lines = useMemo(() => source.split("\n"), [source])
  const highlightedHtml = useMemo(() => highlightCell(deferredSource, "code"), [deferredSource])
  const geneCosts = useMemo(() => extractGeneCostSummaries(deferredSource, compiled), [deferredSource, compiled])

  const diagByLine = useMemo(() => {
    const map = new Map<number, string>()
    if (!compiled.ok) {
      for (const d of compiled.diagnostics) {
        if (!map.has(d.line)) map.set(d.line, d.message)
      }
    }
    return map
  }, [compiled])

  const syncScroll = () => {
    const ta = textareaRef.current
    if (!ta) return
    if (backdropRef.current) {
      backdropRef.current.scrollTop = ta.scrollTop
      backdropRef.current.scrollLeft = ta.scrollLeft
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = ta.scrollTop
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Tab") {
      e.preventDefault()
      const ta = e.currentTarget
      const start = ta.selectionStart
      const end = ta.selectionEnd
      const next = `${source.slice(0, start)}  ${source.slice(end)}`
      onChange(next)
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.selectionStart = start + 2
          textareaRef.current.selectionEnd = start + 2
        }
      })
    }
  }

  return (
    <div className="bg-[#070a10]" data-testid="dna-code-editor">
      {/* Inline Per-Gene Gate-Cost Bar */}
      {geneCosts.length > 0 && (
        <div
          data-testid="gene-cost-bar"
          className="flex items-center gap-1.5 overflow-x-auto border-b border-[#141d2e] bg-[#090e18] px-3 py-1 font-mono text-[10px]"
        >
          <span className="inline-flex shrink-0 items-center gap-1 text-slate-400">
            <Cpu className="h-3 w-3 text-cyan-400" aria-hidden="true" />
            <span>Genes:</span>
          </span>
          {geneCosts.map((g) => {
            const active = activeSourceLine !== null && activeSourceLine >= g.startLine && activeSourceLine <= g.endLine
            return (
              <button
                key={`${g.name}-${g.startLine}`}
                type="button"
                onClick={() => {
                  const nextLine = active ? null : g.startLine
                  onSelectSourceLine?.(nextLine)
                }}
                title={`Highlight ${g.name} (lines ${g.startLine}–${g.endLine}) across source, QASM 3.0, and circuit SVG`}
                className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 transition ${
                  active
                    ? "border-cyan-400/60 bg-cyan-500/20 text-cyan-100"
                    : "border-[#1e2b42] bg-[#0d1422] text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200"
                }`}
              >
                <span className="font-semibold text-cyan-300">{g.name}</span>
                <span className="text-slate-400">({g.badgeText})</span>
              </button>
            )
          })}
        </div>
      )}

      {/* Line-Number Gutter + Synchronized Syntax Overlay + Native Editable Textarea */}
      <div className="relative flex h-[230px] overflow-hidden font-mono text-xs">
        <div
          ref={gutterRef}
          aria-hidden="true"
          className="w-11 shrink-0 select-none overflow-hidden border-r border-[#162033] bg-[#090d16] py-2.5 text-right text-[11px] leading-[1.5rem] text-slate-500"
        >
          {lines.map((_, idx) => {
            const lineNo = idx + 1
            const errMsg = diagByLine.get(lineNo)
            const isSelected = activeSourceLine === lineNo
            return (
              <button
                key={lineNo}
                type="button"
                tabIndex={-1}
                title={errMsg ?? `Pin line ${lineNo} in 3-Way Lens`}
                onClick={() => onSelectSourceLine?.(isSelected ? null : lineNo)}
                className={`flex h-6 w-full items-center justify-end gap-0.5 pr-2 transition ${
                  errMsg
                    ? "bg-red-950/60 font-bold text-red-300"
                    : isSelected
                      ? "bg-cyan-500/25 font-semibold text-cyan-200"
                      : "hover:bg-slate-800/50 hover:text-slate-300"
                }`}
              >
                {errMsg && <AlertCircle className="h-2.5 w-2.5 text-red-400" />}
                <span>{lineNo}</span>
              </button>
            )
          })}
        </div>

        <div className="relative flex-1 min-w-0">
          {/* Syntax-colored read-only mirror */}
          <pre
            ref={backdropRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 m-0 overflow-hidden whitespace-pre py-2.5 pl-3.5 pr-3 font-mono text-xs leading-[1.5rem] text-slate-100"
            dangerouslySetInnerHTML={{
              __html: `${highlightedHtml}${deferredSource.endsWith("\n") ? " " : ""}`,
            }}
          />

          {/* Interactive transparent textarea (caret + selection + IME + screen readers remain 100% native) */}
          <textarea
            ref={textareaRef}
            value={source}
            onChange={(e) => onChange(e.target.value)}
            onScroll={syncScroll}
            onKeyDown={handleKeyDown}
            spellCheck={false}
            wrap="off"
            aria-label={ariaLabel}
            className="relative z-10 h-full w-full resize-none overflow-auto whitespace-pre bg-transparent py-2.5 pl-3.5 pr-3 font-mono text-xs leading-[1.5rem] text-transparent caret-cyan-300 selection:bg-cyan-500/30 focus:outline-none"
          />
        </div>
      </div>
    </div>
  )
}
