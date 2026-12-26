"use client"

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { busWidth, type DiagramGate } from "@/lib/workbench/circuit-inspection"
import type { useInspection } from "./inspection-context"
import ui from "./circuit-suite.module.css"

export type Inspection = NonNullable<ReturnType<typeof useInspection>>
export interface CircuitDiagramProps {
  numQubits: number
  gates: DiagramGate[]
  activeSourceLine?: number | null
  activeLineRange?: { startLine: number; endLine: number } | null
  onSelectSourceLine?: (line: number | null) => void
  inspection?: Inspection | null
}

const yOf = (q: number) => 44 + q * 44
const labelWidth = 76

function activate(event: KeyboardEvent, action: () => void) {
  if (event.key === " " || event.key === "Enter") {
    event.preventDefault()
    event.stopPropagation()
    action()
  }
}

export function qubitButton(inspection: Inspection | null | undefined, q: number, location: string) {
  if (!inspection) return {}
  const hover = () => inspection.hoverQubit(q)
  const leave = () => inspection.hoverQubit(null)
  const select = () => inspection.selectQubit(q)
  return {
    role: "button", tabIndex: 0, "aria-label": location + " · " + inspection.qubitLabel(q),
    "data-qubit": q, "data-highlighted": inspection.qubits.includes(q),
    onMouseEnter: hover, onMouseLeave: leave, onFocus: hover, onBlur: leave, onClick: select,
    onKeyDown: (event: KeyboardEvent) => activate(event, select),
  }
}

export function matchesGate(g: DiagramGate, i: number, props: CircuitDiagramProps) {
  const { inspection, activeLineRange, activeSourceLine } = props
  if (inspection?.gateIndices.length) return (g.origins ?? [i]).some(id => inspection.gateIndices.includes(id))
  if (inspection?.qubits.length) return g.qubits.some(q => inspection.qubits.includes(q))
  return (g.sourceLines ?? [g.line]).some(line => line === activeSourceLine ||
    !!activeLineRange && line >= activeLineRange.startLine && line <= activeLineRange.endLine)
}

function angle(rad: number) {
  if (rad === 0) return "0"
  for (const d of [1, 2, 3, 4, 6, 8]) {
    const n = Math.round(Math.abs(rad) * d / Math.PI)
    if (n && n <= 9 && Math.abs(n * Math.PI / d - Math.abs(rad)) < 1e-8) {
      return (rad < 0 ? "−" : "") + (n === 1 ? "" : n) + "π" + (d === 1 ? "" : "/" + d)
    }
  }
  return Number(rad.toPrecision(3)).toString()
}

function gateLabel(g: DiagramGate) {
  const bits = [g.flatClbit ?? g.qubits[0], ...(g.extraFlatClbits ?? [])]
  return [
    g.op.toUpperCase() + (g.params.length ? "(" + g.params.join(", ") + ")" : ""),
    g.qubits.map(q => "q[" + q + "]").join(", "),
    g.op === "measure" ? "→ " + bits.map(i => "c[" + i + "]").join(", ") : "",
    g.condition ? "if " + g.condition.expr : "",
    "Column " + (g.column + 1),
    "Source " + (g.sourceLines ?? [g.line]).map(n => "L" + n).join(", "),
  ].filter(Boolean).join(" · ")
}

// Keep each compiler column intact. Parallel readouts use separate vertical
// lanes so the arrows and classical destinations remain individually visible.
function layout(gates: DiagramGate[], available: number) {
  const columns: { main: boolean, lanes: number, x: number, w: number }[] = []
  const lanes = gates.map(g => {
    const c = columns[g.column] ??= { main: false, lanes: 0, x: 0, w: 0 }
    if (g.op === "measure") return c.lanes++
    c.main = true
    return -1
  })
  const base = columns.reduce((n, col) => {
    col.w = (col.main ? 68 : 0) + col.lanes * 44 + (col.main ? 0 : 12)
    return n + col.w
  }, 0)
  const pad = Math.max(0, (available - base - labelWidth - 22) / Math.max(1, columns.length))
  let width = labelWidth
  columns.forEach(c => {
    c.x = width
    c.w += pad
    width += c.w
  })
  const centers = gates.map((g, i) => {
    const c = columns[g.column]
    return c.x + pad / 2 + (lanes[i] < 0 ? 34 : (c.main ? 68 : 6) + 22 + lanes[i] * 44)
  })
  return { columns, centers, width: Math.max(width + 22, available, 200) }
}

function GateMark({ g, busY }: { g: DiagramGate, busY: number }) {
  const [a, b] = g.qubits.map(yOf)
  const ys = g.qubits.map(yOf)
  const lo = Math.min(...ys), hi = Math.max(...ys)
  const target = ys[ys.length - 1]
  if (ys.length > 1) return <>
    <line y1={lo} y2={hi} stroke="currentColor" strokeWidth={2.5} className={ui.glow} />
    {g.op === "swap" ? ys.map(y => <path key={y} transform={"translate(0 " + y + ")"}
      d="M-7 -7 7 7 M-7 7 7 -7" stroke="currentColor" strokeWidth={3} />)
      : ys.slice(0, g.op === "cx" || g.op === "ccx" ? -1 : undefined).map(y =>
        <circle key={y} cy={y} r={5.5} fill="currentColor" />)}
    {(g.op === "cx" || g.op === "ccx") && <g transform={"translate(0 " + target + ")"}>
      <circle r={12} fill="var(--well)" stroke="currentColor" strokeWidth={2.5} />
      <path d="M-8 0H8 M0 -8V8" stroke="currentColor" strokeWidth={2} />
    </g>}
    {g.op === "rzz" && <g transform={"translate(0 " + (a + b) / 2 + ")"}>
      <rect x={-25} y={-10} width={50} height={20} rx={5} className={ui.block} />
      <text y={4} fontSize={10} textAnchor="middle" fill="currentColor">RZZ</text>
    </g>}
  </>
  if (g.op === "measure") return <>
    <path d={"M0 " + (a + 15) + " V" + (busY - 6)} stroke="currentColor" strokeWidth={1.8} strokeDasharray="4 3" />
    <path d={"M-5 " + (busY - 8) + " h10 l-5 7 Z"} fill="currentColor" />
    <text y={busY + 17} fill="currentColor" textAnchor="middle" fontSize={11}>{g.flatClbit ?? g.qubits[0]}{g.extraFlatClbits?.length ? "+" : ""}</text>
    <rect x={-17} y={a - 15} width={34} height={30} rx={6} className={ui.block} />
    <text y={a + 5} fill="currentColor" textAnchor="middle" fontSize={14}>M</text>
  </>
  const w = g.params.length || g.op === "reset" ? 54 : 36
  const rad = g.params.length ? angle(g.params[0]) : ""
  return <>
    <rect x={-w / 2} y={a - 16} width={w} height={32} rx={6} className={ui.block} />
    <text y={a + (rad ? -2 : 4)} fill="currentColor" textAnchor="middle" fontSize={g.op === "reset" ? 11 : 13}>{g.op.toUpperCase()}</text>
    {rad && <text y={a + 10} fontSize={10} textAnchor="middle" fill="currentColor"
      textLength={rad.length > 7 ? 46 : undefined} lengthAdjust="spacingAndGlyphs">{rad}</text>}
  </>
}

export function CircuitDiagram(props: CircuitDiagramProps) {
  const { gates, numQubits, inspection, onSelectSourceLine } = props
  const viewport = useRef<HTMLDivElement>(null)
  const [viewportWidth, setWidth] = useState(0)
  const { columns, centers, width } = useMemo(() => layout(gates, viewportWidth), [gates, viewportWidth])
  const count = busWidth(gates, numQubits)
  const busY = yOf(numQubits) - 3
  const height = count ? busY + 28 : yOf(numQubits - 1) + 30
  const highlighted = gates.map((g, i) => matchesGate(g, i, props))
  const activeColumns = new Set(gates.filter((_, i) => highlighted[i]).map(g => g.column))
  // Reveal calls and genes selected in the source, without moving the
  // diagram out from under a pointer hovering a wire or gate.
  const first = inspection?.active?.kind === "qubit" || inspection?.active?.kind === "gate"
    ? undefined : centers[highlighted.indexOf(true)]
  useEffect(() => {
    const element = viewport.current
    if (!element) return
    const observer = new ResizeObserver(() => setWidth(element.clientWidth))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const el = viewport.current
    if (el && first !== undefined && (first < el.scrollLeft + 36 || first > el.scrollLeft + el.clientWidth - 36)) {
      el.scrollLeft = first - el.clientWidth / 2
    }
  }, [first])
  if (numQubits < 1) return null
  return <div ref={viewport} className={ui.viewport} data-testid="circuit-wires">
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={ui.diagram}
      role={inspection || onSelectSourceLine ? "group" : "img"}
      aria-label={`Quantum circuit diagram with ${numQubits} qubits and ${gates.length} operations`}>
      {columns.map((col, i) => <g key={i} data-column={i} data-highlighted={activeColumns.has(i)}>
        {activeColumns.has(i) && <rect x={col.x + 2} y={3} width={col.w - 4} height={height - 6} rx={7} className={ui.column} />}
        <text x={col.x + col.w / 2} y={17} fontSize={10.5} fill={activeColumns.has(i) ? "var(--primary)" : "var(--muted-foreground)"}
          textAnchor="middle">{String(i + 1).padStart(2, "0")}</text>
      </g>)}
      {Array.from({ length: numQubits }, (_, q) => <g key={q} transform={"translate(0 " + yOf(q) + ")"}
        className={ui.wire} {...qubitButton(inspection, q, "Wire")}>
        <title>{inspection?.qubitLabel(q) ?? "q[" + q + "]"}</title>
        <rect x={4} y={-18} height={36} width={width - 8} rx={6} className={ui.hit} />
        <text x={11} y={4} fill="currentColor" fontSize={12}>q[{q}]</text>
        <text x={54} y={4} fontSize={11} fill="var(--muted-foreground)">|0⟩</text>
        <line x1={labelWidth} x2={width - 13} stroke="currentColor" strokeWidth={1.5} />
      </g>)}
      {!!count && <g fill="var(--accent)" stroke="var(--accent)">
        <text x={11} y={busY + 4} fontSize={12} stroke="none">c[{count}]</text>
        {[-2, 2].map(d => <line key={d} x1={labelWidth} x2={width - 13} y1={busY + d} y2={busY + d} strokeWidth={1.5} />)}
      </g>}
      {gates.map((g, i) => {
        const ids = g.origins ?? [i]
        const origin = ids.find(id => inspection?.gateIndices.includes(id)) ?? ids[0]
        const ys = g.qubits.map(yOf)
        const top = Math.min(...ys), bottom = Math.max(...ys)
        const hitWidth = g.params.length || g.op === "reset" ? 60 : 40
        const label = gateLabel(g)
        const select = () => {
          if (inspection) inspection.selectGate(origin)
          else onSelectSourceLine?.(highlighted[i] ? null : g.line)
        }
        const hover = () => inspection?.hoverGate(origin), leave = () => inspection?.hoverGate(null)
        return <g key={i} transform={"translate(" + centers[i] + " 0)"}
          data-gate={g.op} data-source-indices={ids.join(",")} data-source-line={g.line} data-highlighted={highlighted[i]}
          className={ui.gate} {...(inspection || onSelectSourceLine ? {
            role: "button", tabIndex: 0, "aria-label": label, onClick: select,
            onMouseEnter: hover, onMouseLeave: leave, onFocus: hover, onBlur: leave,
            onKeyDown: (event: KeyboardEvent) => activate(event, select),
          } : {})}>
          <title>{label}</title>
          <rect x={-hitWidth / 2} y={top - 19} width={hitWidth} height={bottom - top + 38} rx={7} className={ui.hit} />
          <GateMark g={g} busY={busY} />
          {g.condition && <g transform={"translate(22 " + (top - 10) + ")"}>
            <circle r={8.5} fill="var(--accent)" />
            <text y={3} textAnchor="middle" fill="var(--accent-foreground)" fontSize={9}>if</text>
          </g>}
        </g>
      })}
    </svg>
  </div>
}
