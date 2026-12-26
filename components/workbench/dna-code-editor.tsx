"use client"

import { useLayoutEffect, useEffect, useMemo, useRef, useState } from "react"
import { InspectionReadout, useInspection } from "./inspection-context"
import { AlertCircle, ChevronDown, Cpu, Sparkles } from "lucide-react"
import { applyFoldEdit, circuitBlocks, foldView, gateHint } from "@/lib/workbench/editor-tools"
import { highlightCell } from "@/lib/osiris/highlight"
import type { CompileResult } from "@/lib/quantum/engine"
import { extractGeneCostSummaries } from "@/lib/quantum/gene-costs"
import {
  EDITOR_DEFAULT_HEIGHT,
  EDITOR_HEIGHT_CSS_VAR,
  EDITOR_LINE_PX,
  EDITOR_PADDING_PX,
} from "@/lib/workbench/editor-layout"

export interface EditorLineRange {
  startLine: number
  endLine: number
  label?: string
}

export interface DnaCodeEditorProps {
  source: string
  onChange: (next: string) => void
  compiled: CompileResult
  activeSourceLine?: number | null
  onSelectSourceLine?: (line: number | null) => void
  activeLineRange?: EditorLineRange | null
  onAskCopilot?: (startLine: number, endLine: number) => void
  onSelectLineRange?: (range: EditorLineRange | null) => void
  /** Explicit pixel height once hydrated/resized; falls back to CSS var `--qal-editor-h` pre-paint. */
  editorHeightPx?: number | null
  showAsk?: boolean
  ariaLabel?: string
}

/**
 * Line-numbered, syntax-colored DNA-Lang & OpenQASM 3.0 editor with single-textbox screen-reader
 * semantics (decorative gutter & syntax mirror carry `aria-hidden="true"` and `tabIndex={-1}` with
 * zero focusable descendants), wrapped per-gene gate-cost pills, line-range jump/highlight, and
 * resizable viewport height.
 */
export function DnaCodeEditor({
  source,
  onChange,
  compiled,
  activeSourceLine = null,
  onSelectSourceLine,
  activeLineRange,
  onSelectLineRange,
  onAskCopilot,
  editorHeightPx = null,
  showAsk = true,
  ariaLabel = "DNA-Lang and OpenQASM 3.0 Editor",
}: DnaCodeEditorProps) {
  const inspection = useInspection()
  const [outline, setOutline] = useState(false)
  const charWidth = useRef<HTMLSpanElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const backdropRef = useRef<HTMLPreElement>(null)
  const rangeLayerRef = useRef<HTMLDivElement>(null)
  const gutterRef = useRef<HTMLDivElement>(null)
  const [internalRange, setInternalRange] = useState<EditorLineRange | null>(null)

  const effectiveRange = activeLineRange !== undefined ? activeLineRange : internalRange

  const [wrap, setWrap] = useState(false)
  const [folds, setFolds] = useState<{ source:string, lines:number[] }>({source:"", lines:[]})
  const [hint, setHint] = useState<{ text:NonNullable<ReturnType<typeof gateHint>>, x:number, y:number } | null>(null)
  const blocks = useMemo(() => circuitBlocks(source), [source])
  const view = useMemo(() => foldView(source,blocks,folds.source === source ? folds.lines : []), [source,blocks,folds])
  const lines = useMemo(() => source.split("\n"), [source])
  const geneCosts = useMemo(() => extractGeneCostSummaries(source,compiled), [source,compiled])
  const diagByLine = useMemo(() => new Map(compiled.diagnostics.map(d=>[d.line,d])),[compiled])
  const highlighted = useMemo(() => view.rows.map(({text,line})=>{
    const d=diagByLine.get(line)
    if (!d) return highlightCell(text,"code")
    const start=Math.max(d.column-1,text.search(/\S/),0)
    const end=start+(text.slice(start).match(/^\w+/)?.[0].length ?? 1)
    return highlightCell(text.slice(0,start),"code")+'<span class="wb-squiggle">'+
      highlightCell(text.slice(start,end)||" ","code")+"</span>"+highlightCell(text.slice(end),"code")
  }),[view,diagByLine])
  const toggleFold = (line:number) => {
    const current=folds.source===source?folds.lines:[]
    setFolds({source,lines:current.includes(line)?current.filter(n=>n!==line):[...current,line]})
    setHint(null)
  }
  const edit = (value:string, caret:number) => {
    const update=applyFoldEdit(view,value,caret)
    if (view.spans.length) setFolds({source,lines:[]})
    if (!update) return
    onChange(update.source)
    if (view.spans.length) requestAnimationFrame(()=>textareaRef.current?.setSelectionRange(update.caret,update.caret))
  }
  const [geometry,setGeometry] = useState<Map<number,{top:number,height:number}>>(new Map())
  const lineBox=(n:number)=>geometry.get(n) ?? {top:EDITOR_PADDING_PX/2+(n-1)*EDITOR_LINE_PX,height:EDITOR_LINE_PX}

  const syncScroll = () => {
    const ta = textareaRef.current
    if (!ta) return
    if (backdropRef.current) {
      backdropRef.current.scrollTop = ta.scrollTop
      backdropRef.current.scrollLeft = ta.scrollLeft
    }
    if (rangeLayerRef.current) {
      rangeLayerRef.current.style.transform = `translateY(${-ta.scrollTop}px)`
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = ta.scrollTop
    }
  }

  // Use the browser's rendered rows for wrap, scrolling and pinning. Keep the
  // mirror's content area identical even with non-overlay native scrollbars.
  useLayoutEffect(()=>{
    const ta=textareaRef.current, pre=backdropRef.current
    if (!ta || !pre) return
    const measure=()=>{
      pre.style.width=ta.clientWidth+"px"
      pre.style.height=ta.clientHeight+"px"
      const boxes=new Map<number,{top:number,height:number}>()
      if (wrap || view.spans.length) {
        for (const el of Array.from(pre.children) as HTMLElement[])
          boxes.set(Number(el.dataset.row), {top:el.offsetTop,height:el.offsetHeight})
      }
      setGeometry(boxes)
      syncScroll()
    }
    const observer=new ResizeObserver(measure)
    observer.observe(ta)
    measure()
    return ()=>observer.disconnect()
  },[view,wrap])

  const scrollToLineSpan = (startLine: number, endLine: number) => {
    const ta = textareaRef.current
    if (!ta) return
    if (view.spans.length && !view.rows.some(r=>r.line===startLine)) {
      setFolds({source,lines:[]})
      requestAnimationFrame(()=>{ ta.scrollTop=Math.max(0,(startLine-3)*EDITOR_LINE_PX); syncScroll() })
      return
    }
    const topPx = lineBox(startLine).top
    const spanPx = lineBox(endLine).top+lineBox(endLine).height-topPx
    const viewH = ta.clientHeight || EDITOR_DEFAULT_HEIGHT
    const frame = ta.closest(".wb-center")
    const occluded = frame ? Math.max(0, Math.min(viewH - EDITOR_LINE_PX,
      frame.getBoundingClientRect().top - ta.getBoundingClientRect().top)) : 0
    const desiredScrollTop = Math.max(0, Math.round(topPx - occluded - Math.max(0, (viewH - occluded - spanPx) / 3)))
    ta.scrollTop = desiredScrollTop
    syncScroll()
  }

  useEffect(() => {
    if (effectiveRange) {
      scrollToLineSpan(effectiveRange.startLine, effectiveRange.endLine)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveRange?.startLine, effectiveRange?.endLine])

  useEffect(() => {
    const pin = inspection.pinned
    if (!pin || (pin.kind !== "qubit" && pin.kind !== "gate")) return
    const selected = [...inspection.lines].sort((a,b) => a-b)
    const first = selected.find(n => lines[n-1]?.includes("@")) ?? selected[0]
    if (first) scrollToLineSpan(first, first)
    // Scroll only on explicit pinning. Hovering should never move the viewport.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inspection.pinned])

  const pointAtSource = (e: React.MouseEvent<HTMLTextAreaElement>, pin = false) => {
    const el = e.currentTarget
    if (pin && el.selectionStart !== el.selectionEnd) return
    const rect = el.getBoundingClientRect()
    const y = e.clientY - rect.top + el.scrollTop - EDITOR_PADDING_PX / 2
    const x = e.clientX - rect.left + el.scrollLeft - 14
    const hit = wrap || view.spans.length ? view.rows.find(r=>{
      const box=lineBox(r.line)
      return box.top+box.height>y+EDITOR_PADDING_PX/2
    }) : null
    const line = hit?.line ?? Math.floor(y / EDITOR_LINE_PX) + 1
    let column = Math.floor(x / (charWidth.current?.getBoundingClientRect().width || 8)) + 1
    if (wrap && hit) {
      const row=backdropRef.current?.querySelector<HTMLElement>('[data-row="'+line+'"]')
      if (row) {
        const walk=document.createTreeWalker(row,NodeFilter.SHOW_TEXT)
        const range=document.createRange()
        let offset=0
        column=0
        for (let node=walk.nextNode();node && !column;node=walk.nextNode()) {
          range.selectNodeContents(node)
          for (const box of range.getClientRects()) {
            if(e.clientY>=box.top && e.clientY<=box.bottom && e.clientX>=box.left && e.clientX<=box.right){
              column=offset+Math.floor((e.clientX-box.left)/(charWidth.current?.offsetWidth||8))+1
              break
            }
            offset+=Math.round(box.width/(charWidth.current?.getBoundingClientRect().width||8))
          }
        }
      }
    }
    const text=gateHint(lines[line-1]??"",column)
    setHint(text?{text,x:Math.max(4,Math.min(el.clientWidth-238,e.clientX-rect.left)),y:Math.max(3,e.clientY-rect.top+(e.clientY-rect.top>el.clientHeight-160?-152:17))}:null)
    if (pin) {
      updateLineRange(null)
      onSelectSourceLine?.(null)
    }
    inspection.inspectLine(line, column, pin)
  }

  const askAboutSelection = () => {
    const el = textareaRef.current
    if (!onAskCopilot || !el) return
    const first = view.value.slice(0, el.selectionStart).split("\n").length
    const last = view.value.slice(0, el.selectionEnd).replace(/\n$/, "").split("\n").length
    onAskCopilot(view.rows[first-1]?.line??first,view.rows[Math.max(first,last)-1]?.line??last)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.altKey && e.key === "z") { e.preventDefault(); setWrap(!wrap); return }
    if (e.key === "Escape") { setHint(null); inspection.clear(); updateLineRange(null); onSelectSourceLine?.(null) }
    if (onAskCopilot && e.altKey && e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault()
      askAboutSelection()
      return
    }
    if (e.key === "Tab") {
      e.preventDefault()
      const ta = e.currentTarget
      const start = ta.selectionStart
      const end = ta.selectionEnd
      const next = view.value.slice(0,start)+"  "+view.value.slice(end)
      edit(next,start+2)
      if(view.spans.length) return
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.selectionStart = start + 2
          textareaRef.current.selectionEnd = start + 2
        }
      })
    }
  }

  const updateLineRange = (next: EditorLineRange | null) => {
    if (activeLineRange === undefined) {
      setInternalRange(next)
    }
    onSelectLineRange?.(next)
  }

  const viewportStyle = useMemo(
    () => ({
      height:
        typeof editorHeightPx === "number"
          ? `${editorHeightPx}px`
          : `var(${EDITOR_HEIGHT_CSS_VAR}, ${EDITOR_DEFAULT_HEIGHT}px)`,
    }),
    [editorHeightPx],
  )

  const highlightBand = (() => {
    if (effectiveRange) {
      const start = Math.max(1, effectiveRange.startLine)
      const end = Math.max(start, effectiveRange.endLine)
      return {
        top: lineBox(start).top,
        height: lineBox(end).top+lineBox(end).height-lineBox(start).top,
      }
    }
    if (activeSourceLine !== null && activeSourceLine >= 1) {
      return {
        ...lineBox(activeSourceLine),
      }
    }
    return null
  })()

  return (
    <div className="bg-well" data-testid="dna-code-editor">
      {/* Inline Per-Gene Gate-Cost Bar (wraps cleanly so no gene pill clips mid-badge) */}
      {(geneCosts.length > 0 || onAskCopilot) && (
        <div
          data-testid="gene-cost-bar"
          role="toolbar"
          aria-label="DNA-Lang gene navigation and gate costs"
          className="flex max-w-full flex-wrap items-center gap-1.5 border-b border-border bg-card px-2.5 py-1 font-mono text-[11px]"
        >
          {onAskCopilot && showAsk && (
            <button
              type="button"
              onClick={askAboutSelection}
              aria-keyshortcuts="Alt+Enter"
              title="Ask Copilot about the selected lines or current line (Alt + Enter)"
              className="inline-flex min-h-6 shrink-0 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 font-sans text-xs font-medium text-primary hover:bg-muted"
            >
              <Sparkles aria-hidden="true" className="size-3.5" />
              Ask Copilot
            </button>
          )}

          {geneCosts.length > 0 && (
            <button type="button" aria-expanded={outline} onClick={() => setOutline(o => !o)}
              className="inline-flex min-h-7 items-center gap-1.5 rounded px-2 font-sans text-xs font-medium text-primary hover:bg-muted">
              <Cpu size={14} aria-hidden /> Genes ({geneCosts.length})
              <ChevronDown size={13} className={outline ? "rotate-180" : ""} aria-hidden />
            </button>
          )}
          <button type="button" className="wb-option" aria-pressed={wrap} title="Toggle soft wrap (Alt+Z)" onClick={()=>setWrap(!wrap)}>Soft wrap</button>
          {blocks.size>0 && <select className="wb-option" aria-label="Fold code block" value="" onChange={e=>{
            if(e.target.value==="all")setFolds({source,lines:[]})
            else toggleFold(Number(e.target.value))
          }}>
            <option value="" disabled>Fold{view.spans.length?" ("+view.spans.length+")":""}</option>
            <option value="all">Expand all</option>
            {view.rows.filter(r=>blocks.has(r.line)).map(({line})=><option key={line} value={line}>
              {folds.source===source && folds.lines.includes(line)?"Expand":"Fold"} {blocks.get(line)?.label} · L{line}
            </option>)}
          </select>}
          <InspectionReadout compact />
          {outline && <div className="flex w-full flex-nowrap gap-1.5 overflow-x-auto py-1 sm:flex-wrap">
          {geneCosts.map((g) => {
            const active = inspection.pinned?.kind === "gene" && inspection.pinned.name === g.name
            const lit = inspection.active?.kind === "gene" ? inspection.active.name === g.name :
              [...inspection.lines].some(line => line >= g.startLine && line <= g.endLine)
            return (
              <button
                key={`${g.name}-${g.startLine}`}
                type="button"
                data-testid={`gene-pill-${g.name}`}
                aria-pressed={active}
                onMouseEnter={() => inspection.hoverGene(g.name)}
                onMouseLeave={() => inspection.hoverGene(null)}
                onFocus={() => inspection.hoverGene(g.name)}
                onBlur={() => inspection.hoverGene(null)}
                onClick={() => {
                  inspection.selectGene(g.name)
                  if (active) {
                    updateLineRange(null)
                    onSelectSourceLine?.(null)
                    return
                  }
                  const nextRange: EditorLineRange = {
                    startLine: g.startLine,
                    endLine: g.endLine,
                    label: g.name,
                  }
                  updateLineRange(nextRange)
                  const firstGateLine = compiled.ok
                    ? (compiled.gates.find((gt) => gt.line >= g.startLine && gt.line <= g.endLine)?.line ??
                        g.startLine)
                    : g.startLine
                  onSelectSourceLine?.(firstGateLine)
                  scrollToLineSpan(g.startLine, g.endLine)
                }}
                title={`Jump to gene ${g.name} (lines ${g.startLine}–${g.endLine}) and highlight across QASM 3.0 & circuit SVG`}
                className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 transition ${
                  lit
                    ? "border-cyan-400/70 bg-cyan-500/20 text-cyan-100 shadow-[0_0_0_1px_rgba(34,211,238,0.25)]"
                    : "border-[#1e2b42] bg-[#0d1422] text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200"
                }`}
              >
                <span className="font-semibold text-cyan-300">{g.name}</span>
                <span className="text-slate-400">({g.badgeText})</span>
              </button>
            )
          })}
          </div>}
        </div>
      )}

      {!compiled.ok && compiled.diagnostics[0] && <button className="wb-diagnostic" type="button"
        onClick={()=>scrollToLineSpan(compiled.diagnostics[0].line,compiled.diagnostics[0].line)}>
        L{compiled.diagnostics[0].line} · {compiled.diagnostics[0].message}
      </button>}
      {/* Decorative Gutter + Decorative Syntax Mirror + Single Accessible Native Textarea */}
      <div
        data-testid="dna-code-editor-viewport"
        style={viewportStyle}
        className="relative flex overflow-hidden font-mono text-xs"
      >
        <div
          ref={gutterRef}
          aria-hidden="true"
          tabIndex={-1}
          data-testid="dna-code-editor-gutter"
          className="w-11 shrink-0 select-none overflow-hidden border-r border-[#162033] bg-[#090d16] py-2.5 text-right text-[11px] leading-[20px] text-slate-500"
        >
          {view.rows.map(({line:lineNo}) => {
            const errMsg = diagByLine.get(lineNo)?.message
            const inRange =
              effectiveRange !== null &&
              lineNo >= effectiveRange.startLine &&
              lineNo <= effectiveRange.endLine
            const isSelected = inspection.active ? inspection.lines.has(lineNo) : inRange || activeSourceLine === lineNo
            return (
              <div
                key={lineNo}
                style={{height:lineBox(lineNo).height,alignItems:"flex-start"}}
                aria-hidden="true"
                title={errMsg ?? `Pin line ${lineNo} in 3-Way Lens`}
                onClick={() => {
                  inspection.inspectLine(lineNo, undefined, true)
                  const togglingOff = activeSourceLine === lineNo && !effectiveRange
                  updateLineRange(null)
                  onSelectSourceLine?.(togglingOff ? null : lineNo)
                }}
                className={`flex h-5 w-full cursor-pointer items-center justify-end gap-0.5 pr-2 transition ${
                  errMsg
                    ? "bg-red-950/60 font-bold text-red-300"
                    : isSelected
                      ? "bg-cyan-500/25 font-semibold text-cyan-200"
                      : "hover:bg-slate-800/50 hover:text-slate-300"
                }`}
              >
                {errMsg && <AlertCircle className="h-2.5 w-2.5 text-red-400" aria-hidden="true" />}
                {blocks.has(lineNo) && <span className="mr-auto pl-1" title={"Toggle "+blocks.get(lineNo)?.label}
                  onClick={e=>{e.stopPropagation();toggleFold(lineNo)}}>{folds.source===source && folds.lines.includes(lineNo)?"▸":"▾"}</span>}
                <span>{lineNo}</span>
              </div>
            )
          })}
        </div>

        <div className="relative flex-1 min-w-0 overflow-hidden">
          {/* Decorative active gene / line-span highlight band */}
          <div
            ref={rangeLayerRef}
            aria-hidden="true"
            tabIndex={-1}
            className="pointer-events-none absolute inset-x-0 top-0 z-0"
          >
            {[...inspection.lines].map(n => (
              <div key={n} data-highlight-line={n} className="absolute inset-x-0 border-l-[3px] border-primary bg-primary/15"
                style={lineBox(n)} />
            ))}
            {!inspection.active && highlightBand && (
              <div
                data-testid="dna-editor-highlight-band"
                style={{ top: `${highlightBand.top}px`, height: `${highlightBand.height}px` }}
                className="absolute inset-x-0 border-y border-cyan-400/35 bg-cyan-500/12"
              />
            )}
          </div>

          {/* Decorative syntax-colored read-only mirror */}
          <pre
            ref={backdropRef}
            aria-hidden="true"
            tabIndex={-1}
            data-testid="dna-code-editor-mirror"
            className="pointer-events-none absolute inset-0 z-[1] m-0 overflow-hidden whitespace-pre py-2.5 pl-3.5 pr-3 font-mono text-xs leading-[20px] text-slate-100"
            style={{whiteSpace:wrap?"pre-wrap":"pre",overflowWrap:wrap?"anywhere":"normal"}}
          >{view.rows.map(({line},i)=><span key={line} data-row={line} style={{display:"block",minHeight:EDITOR_LINE_PX}}
            dangerouslySetInnerHTML={{__html:highlighted[i]}} />)}</pre>
          {hint && <aside role="tooltip" className="wb-gate-hint" style={{left:hint.x,top:hint.y}}>
            <strong>{hint.text.keyword}</strong> · {hint.text.name}
            <code>{hint.text.matrix}</code><small>OpenQASM 3</small> {hint.text.qasm}
          </aside>}

          {/* Single interactive accessible textarea (caret + selection + IME + screen readers remain 100% native) */}
          <span aria-hidden ref={charWidth} className="invisible absolute w-[1ch] font-mono text-xs">0</span>
          <textarea
            ref={textareaRef}
            onMouseMove={e => { if (!e.buttons) pointAtSource(e) }}
            onMouseLeave={() => {setHint(null);inspection.inspectLine(null)}}
            onClick={e => pointAtSource(e, true)}
            onKeyUp={e => {
              if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return
              if (e.key === "Home" && e.currentTarget.selectionStart === 0) e.currentTarget.scrollLeft = 0
              const before = view.value.slice(0, e.currentTarget.selectionStart).split("\n")
              inspection.inspectLine(view.rows[before.length-1]?.line??before.length, before[before.length-1].length+1)
            }}
            onBlur={() => inspection.inspectLine(null)}
            value={view.value}
            onChange={e=>edit(e.target.value,e.target.selectionStart)}
            onScroll={()=>{syncScroll();setHint(null)}}
            aria-invalid={!compiled.ok}
            data-folded={view.spans.length>0}
            onKeyDown={handleKeyDown}
            spellCheck={false}
            wrap={wrap?"soft":"off"}
            style={{whiteSpace:wrap?"pre-wrap":"pre",overflowWrap:wrap?"anywhere":"normal",overflowX:wrap?"hidden":"scroll"}}
            aria-label={ariaLabel}
            className="relative z-10 h-full w-full resize-none overflow-auto whitespace-pre bg-transparent py-2.5 pl-3.5 pr-3 font-mono text-xs leading-[20px] text-transparent caret-cyan-300 selection:bg-cyan-500/30 focus:outline-none"
          />
        </div>
      </div>
    </div>
  )
}
