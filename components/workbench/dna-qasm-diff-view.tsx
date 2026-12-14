"use client"

import { useMemo, useRef, useState } from "react"
import { ArrowLeftRight, GitBranch, X } from "lucide-react"
import { buildSideBySideRows } from "@/lib/osiris/diff-hunks"
import type { CompileResult } from "@/lib/quantum/engine"
import { buildLineMap } from "@/lib/quantum/line-map"

type Active = { side: "source" | "qasm"; line: number } | null

export interface PassComparisonPreview {
  qasm: string
  label: string
  passes: string[]
  depthBefore: number
  depthAfter: number
}

/**
 * Side-by-side editor source ↔ lowered OpenQASM 3.0, both from the real compiler (compileSource).
 * Mappings come from CompiledGate.line; nothing is inferred from text similarity.
 * Also supports comparing baseline lowered OpenQASM 3.0 against a verified PassSearchPanel QASM candidate.
 */
export function DnaQasmDiffView({
  source,
  compiled,
  externalSourceLine = null,
  activeLineRange = null,
  onSelectSourceLine,
  comparisonQasm = null,
  onClearComparisonQasm,
  onForkComparisonQasm,
}: {
  source: string
  compiled: CompileResult
  externalSourceLine?: number | null
  activeLineRange?: { startLine: number; endLine: number } | null
  onSelectSourceLine?: (line: number | null) => void
  comparisonQasm?: PassComparisonPreview | null
  onClearComparisonQasm?: () => void
  onForkComparisonQasm?: (qasm: string) => void
}) {
  const lineMap = useMemo(() => buildLineMap(compiled), [compiled])
  const [hover, setHover] = useState<Active>(null)
  const [internalSelected, setInternalSelected] = useState<Active>(null)
  const leftRef = useRef<HTMLDivElement>(null)
  const rightRef = useRef<HTMLDivElement>(null)
  const syncing = useRef<"left" | "right" | null>(null)

  const selected: Active =
    externalSourceLine !== null ? { side: "source", line: externalSourceLine } : internalSelected
  const active = hover ?? selected
  const { srcHi, qasmHi } = useMemo(() => {
    const srcHi = new Set<number>()
    const qasmHi = new Set<number>()
    if (!hover && activeLineRange) {
      for (let ln = activeLineRange.startLine; ln <= activeLineRange.endLine; ln++) {
        srcHi.add(ln)
        for (const q of lineMap.sourceToQasm.get(ln) ?? []) qasmHi.add(q)
      }
      return { srcHi, qasmHi }
    }
    if (active?.side === "source") {
      srcHi.add(active.line)
      for (const q of lineMap.sourceToQasm.get(active.line) ?? []) qasmHi.add(q)
    } else if (active?.side === "qasm") {
      qasmHi.add(active.line)
      const s = lineMap.qasmToSource.get(active.line)
      if (s !== undefined) srcHi.add(s)
    }
    return { srcHi, qasmHi }
  }, [active, hover, activeLineRange, lineMap])

  const sourceLines = source.split("\n")
  const qasmLines = compiled.ok ? compiled.openqasm3.split("\n") : []
  const leftTitle = compiled.language === "dna-lang" ? "DNA-Lang source (.dna)" : "OpenQASM source"

  const passDiffRows = useMemo(() => {
    if (!comparisonQasm || !compiled.ok) return null
    return buildSideBySideRows(compiled.openqasm3.trimEnd(), comparisonQasm.qasm.trimEnd())
  }, [comparisonQasm, compiled])

  const syncScroll = (from: "left" | "right") => {
    if (syncing.current && syncing.current !== from) return
    const a = from === "left" ? leftRef.current : rightRef.current
    const b = from === "left" ? rightRef.current : leftRef.current
    if (!a || !b) return
    syncing.current = from
    const ratio = a.scrollHeight > a.clientHeight ? a.scrollTop / (a.scrollHeight - a.clientHeight) : 0
    b.scrollTop = ratio * Math.max(0, b.scrollHeight - b.clientHeight)
    requestAnimationFrame(() => {
      syncing.current = null
    })
  }

  const reveal = (pane: HTMLDivElement | null, line: number | undefined) => {
    if (!pane || line === undefined) return
    const el = pane.querySelector<HTMLElement>(`[data-line="${line}"]`)
    if (!el) return
    syncing.current = pane === leftRef.current ? "left" : "right"
    pane.scrollTop = Math.max(0, el.offsetTop - pane.clientHeight / 3)
    requestAnimationFrame(() => {
      syncing.current = null
    })
  }

  const select = (side: "source" | "qasm", line: number) => {
    const resolvedSourceLine = side === "source" ? line : (lineMap.qasmToSource.get(line) ?? null)
    const isTogglingOff = selected?.side === side && selected.line === line
    setInternalSelected(isTogglingOff ? null : { side, line })
    onSelectSourceLine?.(isTogglingOff ? null : resolvedSourceLine)
    if (side === "source") reveal(rightRef.current, lineMap.sourceToQasm.get(line)?.[0])
    else reveal(leftRef.current, lineMap.qasmToSource.get(line))
  }

  const renderLine = (side: "source" | "qasm", text: string, idx: number, mapped: boolean, hi: boolean) => {
    const line = idx + 1
    const base = `flex w-full text-left font-mono text-[11px] leading-5 ${hi ? "bg-cyan-500/20 text-cyan-100" : mapped ? "text-slate-200 hover:bg-slate-800/60" : "text-slate-500"}`
    const gutter = (
      <span className={`w-9 shrink-0 select-none pr-2 text-right ${mapped ? "text-cyan-500/70" : "text-slate-600"}`}>{line}</span>
    )
    const body = <span className="whitespace-pre pr-3">{text || " "}</span>
    if (!mapped) {
      return (
        <div key={idx} data-line={line} className={base}>
          {gutter}
          {body}
        </div>
      )
    }
    return (
      <button
        key={idx}
        type="button"
        data-line={line}
        aria-pressed={selected?.side === side && selected.line === line}
        onMouseEnter={() => setHover({ side, line })}
        onMouseLeave={() => setHover(null)}
        onFocus={() => setHover({ side, line })}
        onBlur={() => setHover(null)}
        onClick={() => select(side, line)}
        className={`${base} focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cyan-400`}
      >
        {gutter}
        {body}
      </button>
    )
  }

  if (comparisonQasm && passDiffRows && compiled.ok) {
    return (
      <div className="border-t border-[#182234]" data-testid="dna-qasm-diff-view">
        <div className="flex flex-wrap items-center justify-between gap-2 bg-[#0a0f1a] px-3 py-1.5 text-[11px] font-mono text-slate-300">
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <ArrowLeftRight className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
            <span>
              3-Way Lens Pass Diff: Baseline Lowered OpenQASM 3.0 ↔{" "}
              <strong className="text-emerald-300">{comparisonQasm.label}</strong> (depth {comparisonQasm.depthBefore} →{" "}
              {comparisonQasm.depthAfter})
            </span>
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {onForkComparisonQasm && (
              <button
                type="button"
                data-testid="lens-fork-optimized-btn"
                onClick={() => onForkComparisonQasm(comparisonQasm.qasm)}
                className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-sans text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25"
              >
                <GitBranch className="h-3 w-3" aria-hidden="true" />
                Fork Optimized QASM to Workspace
              </button>
            )}
            {onClearComparisonQasm && (
              <button
                type="button"
                data-testid="lens-clear-pass-diff-btn"
                onClick={onClearComparisonQasm}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-sans text-[11px] text-slate-300 hover:border-slate-500"
              >
                <X className="h-3 w-3" aria-hidden="true" />
                Back to .dna ↔ QASM Map
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-[#182234]">
          <div>
            <div className="px-3 py-1 text-[10px] font-mono uppercase tracking-wider text-slate-400 bg-[#0b111c]">
              Baseline Lowered OpenQASM 3.0 (depth {comparisonQasm.depthBefore})
            </div>
            <div
              ref={leftRef}
              onScroll={() => syncScroll("left")}
              className="relative max-h-[22rem] overflow-auto bg-[#070a10] py-1"
              data-testid="diff-pass-baseline-pane"
            >
              {passDiffRows.map((row, idx) => (
                <div
                  key={idx}
                  className={`flex font-mono text-[11px] leading-5 ${
                    row.left?.kind === "remove"
                      ? "bg-rose-500/15 text-rose-200"
                      : row.left
                        ? "text-slate-300"
                        : "bg-slate-900/40 text-slate-700"
                  }`}
                >
                  <span className="w-9 shrink-0 select-none pr-2 text-right text-slate-500">
                    {row.left ? row.left.lineNo : ""}
                  </span>
                  <span className="w-4 shrink-0 select-none text-center text-rose-400">
                    {row.left?.kind === "remove" ? "−" : " "}
                  </span>
                  <span className="whitespace-pre pr-3">{row.left ? row.left.text || " " : " "}</span>
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="px-3 py-1 text-[10px] font-mono uppercase tracking-wider text-emerald-300 bg-[#0b111c]">
              Optimized OpenQASM 3.0 ({comparisonQasm.passes.join(" → ") || "identity"} · depth {comparisonQasm.depthAfter})
            </div>
            <div
              ref={rightRef}
              onScroll={() => syncScroll("right")}
              className="relative max-h-[22rem] overflow-auto bg-[#070a10] py-1"
              data-testid="diff-pass-optimized-pane"
            >
              {passDiffRows.map((row, idx) => (
                <div
                  key={idx}
                  className={`flex font-mono text-[11px] leading-5 ${
                    row.right?.kind === "add"
                      ? "bg-emerald-500/15 text-emerald-200"
                      : row.right
                        ? "text-slate-200"
                        : "bg-slate-900/40 text-slate-700"
                  }`}
                >
                  <span className="w-9 shrink-0 select-none pr-2 text-right text-slate-500">
                    {row.right ? row.right.lineNo : ""}
                  </span>
                  <span className="w-4 shrink-0 select-none text-center text-emerald-400">
                    {row.right?.kind === "add" ? "+" : " "}
                  </span>
                  <span className="whitespace-pre pr-3">{row.right ? row.right.text || " " : " "}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="border-t border-[#182234]" data-testid="dna-qasm-diff-view">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-[#0a0f1a] px-3 py-1.5 text-[11px] font-mono text-slate-400">
        <span className="inline-flex items-center gap-1.5">
          <ArrowLeftRight className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
          3-Way Compiler Lens (<code className="text-cyan-300">.dna ↔ OpenQASM 3.0 ↔ Circuit SVG</code> via{" "}
          <code className="text-cyan-300">CompiledGate.line</code>)
        </span>
        <span>
          {lineMap.mappings.length} gate{lineMap.mappings.length === 1 ? "" : "s"} · {lineMap.sourceToQasm.size} source line
          {lineMap.sourceToQasm.size === 1 ? "" : "s"} mapped
        </span>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-[#182234]">
        <div>
          <div className="px-3 py-1 text-[10px] font-mono uppercase tracking-wider text-slate-400 bg-[#0b111c]">{leftTitle}</div>
          <div
            ref={leftRef}
            onScroll={() => syncScroll("left")}
            className="relative max-h-[22rem] overflow-auto bg-[#070a10] py-1"
            aria-label={`${leftTitle}, read-only`}
            data-testid="diff-source-pane"
          >
            {sourceLines.map((t, i) => renderLine("source", t, i, lineMap.sourceToQasm.has(i + 1), srcHi.has(i + 1)))}
          </div>
        </div>
        <div>
          <div className="px-3 py-1 text-[10px] font-mono uppercase tracking-wider text-slate-400 bg-[#0b111c]">
            Lowered OpenQASM 3.0 {compiled.ok ? `· sha256 ${compiled.qasmSha256.slice(0, 12)}…` : ""}
          </div>
          {compiled.ok ? (
            <div
              ref={rightRef}
              onScroll={() => syncScroll("right")}
              className="relative max-h-[22rem] overflow-auto bg-[#070a10] py-1"
              aria-label="Lowered OpenQASM 3.0, read-only"
              data-testid="diff-qasm-pane"
            >
              {qasmLines.map((t, i) => renderLine("qasm", t, i, lineMap.qasmToSource.has(i + 1), qasmHi.has(i + 1)))}
            </div>
          ) : (
            <div role="alert" className="p-3 font-mono text-xs text-red-300 bg-red-950/20" data-testid="diff-lowering-error">
              <div className="mb-1 font-semibold">Lowering failed: no OpenQASM 3.0 is shown.</div>
              {compiled.diagnostics.map((d, i) => (
                <div key={i}>
                  Line {d.line}: {d.message}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      <p className="bg-[#0a0f1a] px-3 py-1 text-[10px] text-slate-500">
        Hover or select a highlighted line to see its counterpart. A DNA-Lang gene body line maps to one OpenQASM line per genome
        call of that gene. Comments, declarations and genome calls produce no gate and stay unhighlighted.
      </p>
    </div>
  )
}
