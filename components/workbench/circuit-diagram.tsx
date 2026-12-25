"use client"

import type { CompiledGate } from "@/lib/quantum/engine"
import type { QubitSelectionProps } from "./quantum-visuals"

interface CircuitDiagramProps extends QubitSelectionProps {
  numQubits: number
  gates: CompiledGate[]
  activeSourceLine?: number | null
  activeLineRange?: { startLine: number; endLine: number } | null
  onSelectSourceLine?: (line: number | null) => void
}

const GATE_COLORS: Record<string, { fill: string; stroke: string; text: string }> = {
  h: { fill: "#0e2938", stroke: "#22d3ee", text: "#67e8f9" },
  x: { fill: "#2a1517", stroke: "#f87171", text: "#fecaca" },
  y: { fill: "#1e2038", stroke: "#818cf8", text: "#c7d2fe" },
  z: { fill: "#1e293b", stroke: "#38bdf8", text: "#bae6fd" },
  s: { fill: "#1f2433", stroke: "#60a5fa", text: "#bfdbfe" },
  sdg: { fill: "#1f2433", stroke: "#60a5fa", text: "#bfdbfe" },
  t: { fill: "#281e36", stroke: "#c084fc", text: "#e9d5ff" },
  tdg: { fill: "#281e36", stroke: "#c084fc", text: "#e9d5ff" },
  sx: { fill: "#162b2c", stroke: "#2dd4bf", text: "#99f6e4" },
  rx: { fill: "#2b2116", stroke: "#fb923c", text: "#fed7aa" },
  ry: { fill: "#0f2a20", stroke: "#10b981", text: "#6ee7b7" },
  rz: { fill: "#1b2838", stroke: "#38bdf8", text: "#bae6fd" },
  p: { fill: "#1b2838", stroke: "#38bdf8", text: "#bae6fd" },
  rzz: { fill: "#172536", stroke: "#22d3ee", text: "#a5f3fc" },
  measure: { fill: "#2b2110", stroke: "#f59e0b", text: "#fde68a" },
  reset: { fill: "#261c1c", stroke: "#f87171", text: "#fecaca" },
}

function formatAngleShort(rad: number): string {
  const ratio = rad / Math.PI
  const nice: Array<[number, string]> = [
    [1, "π"],
    [-1, "-π"],
    [0.5, "π/2"],
    [-0.5, "-π/2"],
    [0.25, "π/4"],
    [-0.25, "-π/4"],
    [1 / 3, "π/3"],
    [-1 / 3, "-π/3"],
    [2 / 3, "2π/3"],
  ]
  for (const [val, label] of nice) {
    if (Math.abs(ratio - val) < 1e-4) return label
  }
  return rad.toFixed(2)
}

export function CircuitDiagram({
  numQubits,
  gates,
  activeSourceLine = null,
  activeLineRange = null,
  onSelectSourceLine,
  highlightQubit = null,
  onHighlightQubit,
  onPinQubit,
}: CircuitDiagramProps) {
  if (numQubits < 1) return null
  const maxCol = gates.length === 0 ? 0 : Math.max(...gates.map((g) => g.column))
  const cols = Math.max(1, maxCol + 1)
  const leftPad = 62
  const colWidth = 54
  const rowHeight = 42
  const topPad = 26
  const width = Math.max(360, leftPad + cols * colWidth + 36)
  const hasMeasure = gates.some((g) => g.op === "measure")
  const busY = topPad + numQubits * rowHeight
  const height = topPad * 2 + (numQubits - 1) * rowHeight + 16 + (hasMeasure ? rowHeight : 0)

  const yOf = (q: number) => topPad + q * rowHeight
  const xOf = (c: number) => leftPad + c * colWidth + colWidth / 2
  const isGateHighlighted = (line: number) =>
    (activeSourceLine !== null && line === activeSourceLine) ||
    (activeLineRange !== null && line >= activeLineRange.startLine && line <= activeLineRange.endLine)
  const hiCols = new Set<number>()
  if (activeSourceLine !== null || activeLineRange !== null) {
    for (const g of gates) {
      if (isGateHighlighted(g.line)) hiCols.add(g.column)
    }
  }

  return (
    <div className="w-full overflow-x-auto rounded-lg border border-[#1c2536] bg-[#070a10] p-2.5">
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`Quantum circuit diagram with ${numQubits} qubits and ${gates.length} operations`}
        className="block font-mono select-none"
      >
        {/* Qubit labels & horizontal wires */}
        {Array.from({ length: numQubits }, (_, q) => {
          const y = yOf(q)
          return (
            <g
              key={`wire-${q}`}
              data-testid={`circuit-wire-q${q}`}
              role="button"
              tabIndex={0}
              aria-label={`Qubit q[${q}]`}
              aria-pressed={highlightQubit === q}
              style={{ cursor: "pointer" }}
              onMouseEnter={() => onHighlightQubit?.(q)}
              onMouseLeave={() => onHighlightQubit?.(null)}
              onFocus={() => onHighlightQubit?.(q)}
              onBlur={() => onHighlightQubit?.(null)}
              onClick={() => onPinQubit?.(q)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault()
                  onPinQubit?.(q)
                }
              }}
            >
              <rect x={0} y={y - rowHeight / 2} width={width} height={rowHeight} fill="transparent" />
              <text x={12} y={y + 4} fill={highlightQubit === q ? "#67e8f9" : "#94a3b8"} fontSize={11.5} fontWeight={600}>
                {`q[${q}]`}
              </text>
              <text x={42} y={y + 4} fill="#64748b" fontSize={10}>
                |0⟩
              </text>
              <line x1={leftPad - 4} y1={y} x2={width - 18} y2={y} stroke={highlightQubit === q ? "#22d3ee" : "#1e293b"} strokeWidth={highlightQubit === q ? 2.6 : 1.5} />
            </g>
          )
        })}

        {hasMeasure && (
          <g data-testid="classical-bus">
            <text x={12} y={busY + 4} fill="#fbbf24" fontSize={11} fontWeight={600}>c[{gates.filter((g) => g.op === "measure").length}]</text>
            <line x1={leftPad - 4} y1={busY - 2} x2={width - 18} y2={busY - 2} stroke="#78350f" strokeWidth={1.2} />
            <line x1={leftPad - 4} y1={busY + 2} x2={width - 18} y2={busY + 2} stroke="#78350f" strokeWidth={1.2} />
          </g>
        )}

        {/* 3-Way Compiler Lens Highlighted Columns */}
        {[...hiCols].map((col) => {
          const cx = xOf(col)
          return (
            <rect
              key={`hi-col-${col}`}
              x={cx - colWidth / 2 + 4}
              y={8}
              width={colWidth - 8}
              height={height - 16}
              rx={6}
              fill="#22d3ee"
              fillOpacity={0.13}
              stroke="#22d3ee"
              strokeOpacity={0.55}
              strokeWidth={1.3}
              strokeDasharray="3 2"
            />
          )
        })}

        {/* Gates */}
        {gates.map((g, idx) => {
          const x = xOf(g.column)
          const isPinned = isGateHighlighted(g.line)
          const clickProps = onSelectSourceLine
            ? {
                style: { cursor: "pointer" as const },
                onClick: () => onSelectSourceLine(isPinned ? null : g.line),
              }
            : {}
          if (g.op === "cx") {
            const yc = yOf(g.qubits[0])
            const yt = yOf(g.qubits[1])
            return (
              <g key={`g-${idx}`} {...clickProps}>
                <title>{`Line ${g.line}: cx q[${g.qubits[0]}], q[${g.qubits[1]}]`}</title>
                <line x1={x} y1={yc} x2={x} y2={yt} stroke="#22d3ee" strokeWidth={1.8} style={{ filter: "drop-shadow(0 0 3px #22d3ee)" }} />
                <circle cx={x} cy={yc} r={4.5} fill="#22d3ee" />
                <circle cx={x} cy={yt} r={11} fill="#0b1522" stroke="#22d3ee" strokeWidth={1.8} />
                <line x1={x - 6} y1={yt} x2={x + 6} y2={yt} stroke="#22d3ee" strokeWidth={1.6} />
                <line x1={x} y1={yt - 6} x2={x} y2={yt + 6} stroke="#22d3ee" strokeWidth={1.6} />
              </g>
            )
          }
          if (g.op === "ccx") {
            const y0 = yOf(g.qubits[0])
            const y1 = yOf(g.qubits[1])
            const yt = yOf(g.qubits[2])
            const yMin = Math.min(y0, y1, yt)
            const yMax = Math.max(y0, y1, yt)
            return (
              <g key={`g-${idx}`}>
                <line x1={x} y1={yMin} x2={x} y2={yMax} stroke="#22d3ee" strokeWidth={1.8} style={{ filter: "drop-shadow(0 0 3px #22d3ee)" }} />
                <circle cx={x} cy={y0} r={4.5} fill="#22d3ee" />
                <circle cx={x} cy={y1} r={4.5} fill="#22d3ee" />
                <circle cx={x} cy={yt} r={11} fill="#0b1522" stroke="#22d3ee" strokeWidth={1.8} />
                <line x1={x - 6} y1={yt} x2={x + 6} y2={yt} stroke="#22d3ee" strokeWidth={1.6} />
                <line x1={x} y1={yt - 6} x2={x} y2={yt + 6} stroke="#22d3ee" strokeWidth={1.6} />
              </g>
            )
          }
          if (g.op === "cz") {
            const y0 = yOf(g.qubits[0])
            const y1 = yOf(g.qubits[1])
            return (
              <g key={`g-${idx}`}>
                <line x1={x} y1={y0} x2={x} y2={y1} stroke="#38bdf8" strokeWidth={1.8} />
                <circle cx={x} cy={y0} r={4.5} fill="#38bdf8" />
                <circle cx={x} cy={y1} r={4.5} fill="#38bdf8" />
              </g>
            )
          }
          if (g.op === "swap") {
            const y0 = yOf(g.qubits[0])
            const y1 = yOf(g.qubits[1])
            return (
              <g key={`g-${idx}`}>
                <line x1={x} y1={y0} x2={x} y2={y1} stroke="#a78bfa" strokeWidth={1.6} />
                {[y0, y1].map((yy, k) => (
                  <g key={k}>
                    <line x1={x - 5} y1={yy - 5} x2={x + 5} y2={yy + 5} stroke="#a78bfa" strokeWidth={1.8} />
                    <line x1={x - 5} y1={yy + 5} x2={x + 5} y2={yy - 5} stroke="#a78bfa" strokeWidth={1.8} />
                  </g>
                ))}
              </g>
            )
          }
          if (g.op === "rzz") {
            const y0 = yOf(g.qubits[0])
            const y1 = yOf(g.qubits[1])
            const ym = (y0 + y1) / 2
            return (
              <g key={`g-${idx}`}>
                <line x1={x} y1={y0} x2={x} y2={y1} stroke="#22d3ee" strokeWidth={1.6} strokeDasharray="3 2" />
                <circle cx={x} cy={y0} r={4} fill="#22d3ee" />
                <circle cx={x} cy={y1} r={4} fill="#22d3ee" />
                <rect x={x - 20} y={ym - 10} width={40} height={20} rx={4} fill="#0e2938" stroke="#22d3ee" strokeWidth={1.2} />
                <text x={x} y={ym + 3.5} textAnchor="middle" fill="#a5f3fc" fontSize={8.5} fontWeight={600}>
                  {`ZZ(${formatAngleShort(g.params[0])})`}
                </text>
              </g>
            )
          }

          const y = yOf(g.qubits[0])
          const palette = GATE_COLORS[g.op] ?? GATE_COLORS.h
          if (g.op === "measure") {
            return (
              <g key={`g-${idx}`}>
                <line x1={x - 1.5} y1={y + 13} x2={x - 1.5} y2={busY - 2} stroke="#b45309" strokeWidth={1} />
                <line x1={x + 1.5} y1={y + 13} x2={x + 1.5} y2={busY - 2} stroke="#b45309" strokeWidth={1} />
                <rect x={x - 14} y={y - 13} width={28} height={26} rx={4} fill={palette.fill} stroke={palette.stroke} strokeWidth={1.4} />
                <path d={`M ${x - 8} ${y + 5} A 8 8 0 0 1 ${x + 8} ${y + 5}`} fill="none" stroke={palette.text} strokeWidth={1.3} />
                <line x1={x} y1={y + 5} x2={x + 5} y2={y - 5} stroke={palette.text} strokeWidth={1.3} />
              </g>
            )
          }

          const hasAngle = g.params.length > 0
          const boxW = hasAngle ? 42 : 30
          const boxH = hasAngle ? 28 : 26
          const label = g.op.toUpperCase()
          return (
            <g key={`g-${idx}`} {...clickProps}>
              <title>{`Line ${g.line}: ${g.op}`}</title>
              <rect
                x={x - boxW / 2}
                y={y - boxH / 2}
                width={boxW}
                height={boxH}
                rx={4}
                fill={palette.fill}
                stroke={isPinned ? "#67e8f9" : palette.stroke}
                strokeWidth={isPinned ? 2.2 : 1.4}
              />
              <text
                x={x}
                y={hasAngle ? y - 1.5 : y + 4}
                textAnchor="middle"
                fill={palette.text}
                fontSize={hasAngle ? 9.5 : 11}
                fontWeight={700}
              >
                {label}
              </text>
              {hasAngle && (
                <text x={x} y={y + 9} textAnchor="middle" fill="#cbd5e1" fontSize={8}>
                  {formatAngleShort(g.params[0])}
                </text>
              )}
            </g>
          )
        })}
      </svg>
    </div>
  )
}
