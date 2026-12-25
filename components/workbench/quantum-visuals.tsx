"use client"

/**
 * Inspection visuals for the Workbench: Heavy-Hex vs QCCD coupling maps and a per-qubit Bloch array.
 *
 * Everything here is derived deterministically from the compiler output (CompiledGate[]), the routing
 * estimator in lib/quantum/routing.ts and the simulator's per-qubit expectations. Topologies are static
 * fixtures ([FIXTURE]); expectations come from the browser simulator ([SIM]). Nothing here contacts a
 * provider, and nothing here feeds a receipt or IR hash.
 */
import { useMemo } from "react"
import { sha256Hex, type CompiledGate, type QubitExpectation } from "@/lib/quantum/engine"
import { cancelAdjacentInverses, commuteSchedule, fuseRotations } from "@/lib/quantum/optimizer"
import { opsFromGates } from "@/lib/quantum/circuit-ops"
import { estimateRoutingSwapsWithPlacement, heavyHexPatch, twoQubitInteractions } from "@/lib/quantum/routing"

export type LineRange = { startLine: number; endLine: number } | null

export interface QubitSelectionProps {
  /** Logical qubit currently hovered or pinned anywhere in the Workbench. */
  highlightQubit?: number | null
  onHighlightQubit?: (q: number | null) => void
  /** Pin (click / Enter) a qubit; clicking the pinned qubit again clears it. */
  onPinQubit?: (q: number) => void
}

const HEX_ROWS = 3
const HEX_COLS = 9

function inRange(line: number, activeLine: number | null, range: LineRange): boolean {
  return (activeLine !== null && line === activeLine) || (range !== null && line >= range.startLine && line <= range.endLine)
}

function qubitHandlers(q: number, p: QubitSelectionProps) {
  return {
    role: "button" as const,
    tabIndex: 0,
    "aria-pressed": p.highlightQubit === q,
    onMouseEnter: () => p.onHighlightQubit?.(q),
    onMouseLeave: () => p.onHighlightQubit?.(null),
    onFocus: () => p.onHighlightQubit?.(q),
    onBlur: () => p.onHighlightQubit?.(null),
    onClick: () => p.onPinQubit?.(q),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault()
        p.onPinQubit?.(q)
      }
    },
    style: { cursor: "pointer" },
  }
}

/** Per-qubit facts shown in the shared tooltip strip. */
export function qubitFacts(gates: readonly CompiledGate[], q: number) {
  let gateCount = 0
  const partners = new Set<number>()
  for (const g of gates) {
    if (!g.qubits.includes(q)) continue
    gateCount++
    if (g.qubits.length > 1) for (const o of g.qubits) if (o !== q) partners.add(o)
  }
  return { gateCount, degree: partners.size }
}

export function TopologyMaps({
  numQubits,
  gates,
  activeSourceLine = null,
  activeLineRange = null,
  ...sel
}: {
  numQubits: number
  gates: CompiledGate[]
  activeSourceLine?: number | null
  activeLineRange?: LineRange
} & QubitSelectionProps) {
  const model = useMemo(() => {
    const map = heavyHexPatch(HEX_ROWS, HEX_COLS)
    const ops = opsFromGates(gates)
    const route = estimateRoutingSwapsWithPlacement(ops, numQubits, map, "degree_centered")
    const layout = route.initialLayout ?? route.finalLayout ?? []
    // Physical coordinates: row qubits on a grid, bridges between rows, matching heavyHexPatch's loop order.
    const pos: Array<[number, number]> = []
    for (let r = 0; r < HEX_ROWS; r++) for (let c = 0; c < HEX_COLS; c++) pos.push([c, r * 2])
    for (let r = 0; r + 1 < HEX_ROWS; r++) for (let c = 0; c < HEX_COLS; c++) {
      if (c % 4 === (r % 2 === 0 ? 0 : 2)) pos.push([c, r * 2 + 1])
    }
    const edgeKey = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`)
    const adjacent = new Set(map.edges.map(([a, b]) => edgeKey(a, b)))
    const pairs: Array<{ a: number; b: number; line: number }> = []
    ops.forEach((op, i) => {
      for (const [a, b] of twoQubitInteractions(op)) pairs.push({ a, b, line: gates[i]?.line ?? -1 })
    })
    return { map, route, layout, pos, edgeKey, adjacent, pairs }
  }, [gates, numQubits])

  const { map, route, layout, pos, edgeKey, adjacent, pairs } = model
  const physToLogical = new Map<number, number>()
  layout.forEach((p, l) => physToLogical.set(p, l))
  const activeEdges = new Set<string>()
  const focusEdges = new Set<string>()
  const focusLogical = new Set<string>()
  for (const { a, b, line } of pairs) {
    const pa = layout[a]
    const pb = layout[b]
    if (pa === undefined || pb === undefined) continue
    const k = edgeKey(pa, pb)
    if (adjacent.has(k)) activeEdges.add(k)
    const focused = inRange(line, activeSourceLine, activeLineRange) || (sel.highlightQubit != null && (a === sel.highlightQubit || b === sel.highlightQubit))
    if (focused) {
      focusEdges.add(k)
      focusLogical.add(edgeKey(a, b))
    }
  }
  const swapEdges = new Set((route.swapEdges ?? []).map(([a, b]) => edgeKey(a, b)))
  const dx = 34
  const dy = 26
  const hexW = (HEX_COLS - 1) * dx + 40
  const hexH = (HEX_ROWS - 1) * 2 * dy + 40
  const P = (q: number) => [20 + pos[q][0] * dx, 20 + pos[q][1] * dy] as const

  // QCCD: logical qubits on a circle; every pair is directly coupled (all-to-all), so routing needs 0 SWAPs.
  const R = 70
  const C = 90
  const ring = (l: number) => {
    const t = -Math.PI / 2 + (2 * Math.PI * l) / Math.max(1, numQubits)
    return [C + R * Math.cos(t), C + R * Math.sin(t)] as const
  }
  const usedLogical = new Set(pairs.map(({ a, b }) => edgeKey(a, b)))

  return (
    <div className="grid gap-3 lg:grid-cols-2" data-testid="topology-maps">
      <figure className="min-w-0 rounded-lg border border-[#1c2536] bg-[#070a10] p-2.5">
        <figcaption className="mb-1 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-slate-300">
          <span className="font-semibold text-slate-100">IBM Heron r2 · Heavy-Hex patch</span>
          <span data-testid="heavy-hex-swaps" className={route.ok && route.swaps > 0 ? "text-amber-300" : "text-emerald-300"}>
            {route.ok ? `≈${route.swaps} routing SWAPs (estimate)` : route.reason}
          </span>
        </figcaption>
        <div className="overflow-x-auto">
          <svg viewBox={`0 0 ${hexW} ${hexH}`} width={hexW} height={hexH} role="img" aria-label={`Heavy-hex coupling map, ${map.numQubits} physical qubits`} className="block max-w-full font-mono">
            {map.edges.map(([a, b]) => {
              const k = edgeKey(a, b)
              const [x1, y1] = P(a)
              const [x2, y2] = P(b)
              const swap = swapEdges.has(k)
              const active = activeEdges.has(k)
              const focus = focusEdges.has(k)
              return (
                <line key={k} x1={x1} y1={y1} x2={x2} y2={y2}
                  stroke={focus ? "#67e8f9" : swap ? "#f59e0b" : active ? "#22d3ee" : "#1e293b"}
                  strokeWidth={focus ? 4 : swap || active ? 2.6 : 1.4}
                  strokeDasharray={swap && !active ? "4 3" : undefined} />
              )
            })}
            {pos.map((_, p) => {
              const [x, y] = P(p)
              const l = physToLogical.get(p)
              const bridge = p >= HEX_ROWS * HEX_COLS
              const hi = l !== undefined && l === sel.highlightQubit
              if (l === undefined || l >= numQubits) {
                return <circle key={p} cx={x} cy={y} r={bridge ? 3.5 : 4} fill={bridge ? "#3b2f16" : "#111827"} stroke={bridge ? "#b45309" : "#334155"} strokeWidth={1} />
              }
              return (
                <g key={p} {...qubitHandlers(l, sel)} aria-label={`Logical q[${l}] on physical qubit ${p}${bridge ? " (degree-3 bridge)" : ""}`}>
                  <circle cx={x} cy={y} r={hi ? 11 : 9} fill={hi ? "#0e7490" : "#0b1522"} stroke={hi ? "#a5f3fc" : "#22d3ee"} strokeWidth={hi ? 2.4 : 1.6} />
                  <text x={x} y={y + 3.5} textAnchor="middle" fontSize={9} fontWeight={700} fill="#e0f2fe">{l}</text>
                </g>
              )
            })}
          </svg>
        </div>
        <p className="mt-1 font-mono text-[10px] text-slate-400">
          <span className="text-cyan-300">cyan</span> couplers used directly · <span className="text-amber-300">amber</span> SWAP routing path · small amber nodes are degree-3 bridges · [FIXTURE] degree-centred placement, greedy router
        </p>
      </figure>

      <figure className="min-w-0 rounded-lg border border-[#1c2536] bg-[#070a10] p-2.5">
        <figcaption className="mb-1 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-slate-300">
          <span className="font-semibold text-slate-100">QCCD trapped-ion · all-to-all</span>
          <span data-testid="qccd-swaps" className="text-emerald-300">0 routing SWAPs</span>
        </figcaption>
        <svg viewBox="0 0 180 180" width={180} height={180} role="img" aria-label={`All-to-all coupling graph, ${numQubits} ions`} className="mx-auto block font-mono">
          {Array.from({ length: numQubits }, (_, a) =>
            Array.from({ length: numQubits }, (_, b) => {
              if (b <= a) return null
              const k = edgeKey(a, b)
              const [x1, y1] = ring(a)
              const [x2, y2] = ring(b)
              const focus = focusLogical.has(k)
              const used = usedLogical.has(k)
              return <line key={k} x1={x1} y1={y1} x2={x2} y2={y2} stroke={focus ? "#6ee7b7" : used ? "#10b981" : "#1e293b"} strokeWidth={focus ? 3.4 : used ? 2 : 1} />
            }),
          )}
          {Array.from({ length: numQubits }, (_, l) => {
            const [x, y] = ring(l)
            const hi = l === sel.highlightQubit
            return (
              <g key={l} {...qubitHandlers(l, sel)} aria-label={`Ion q[${l}]`}>
                <circle cx={x} cy={y} r={hi ? 12 : 10} fill={hi ? "#047857" : "#06281e"} stroke={hi ? "#a7f3d0" : "#10b981"} strokeWidth={hi ? 2.4 : 1.6} />
                <text x={x} y={y + 3.5} textAnchor="middle" fontSize={9} fontWeight={700} fill="#ecfdf5">{l}</text>
              </g>
            )
          })}
        </svg>
        <p className="mt-1 font-mono text-[10px] text-slate-400">
          <span className="text-emerald-300">green</span> chords are the circuit&apos;s two-qubit interactions; every pair is coupled, so none need routing. Transport time is not modelled. [FIXTURE]
        </p>
      </figure>
    </div>
  )
}

/** Oblique projection of a Bloch vector onto a 2D card. */
function project(x: number, y: number, z: number, r: number): [number, number] {
  return [r * (y - 0.45 * x), -r * (z - 0.3 * x)]
}

export function BlochArray({
  expectations,
  ...sel
}: { expectations: QubitExpectation[] | null } & QubitSelectionProps) {
  if (!expectations || expectations.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-slate-700 p-3 text-xs text-slate-400" data-testid="bloch-array-empty">
        Run <strong>Compile &amp; Verify</strong> to see each qubit&apos;s Bloch vector from the browser simulator.
      </p>
    )
  }
  const r = 34
  return (
    <div className="flex gap-2 overflow-x-auto pb-1" data-testid="bloch-array" role="list" aria-label="Per-qubit Bloch spheres">
      {expectations.map((e) => {
        const purity = (1 + e.x * e.x + e.y * e.y + e.z * e.z) / 2
        const [vx, vy] = project(e.x, e.y, e.z, r)
        const hi = sel.highlightQubit === e.qubit
        return (
          <div key={e.qubit} role="listitem" className={`w-[118px] shrink-0 rounded-lg border p-1.5 font-mono text-[10px] ${hi ? "border-cyan-400 bg-cyan-500/10" : "border-[#1c2536] bg-[#070a10]"}`}>
            <svg viewBox="-45 -45 90 90" width={90} height={90} className="mx-auto block" {...qubitHandlers(e.qubit, sel)}
              aria-label={`q[${e.qubit}] Bloch vector X ${e.x.toFixed(2)}, Y ${e.y.toFixed(2)}, Z ${e.z.toFixed(2)}`} data-testid={`bloch-q${e.qubit}`}>
              <circle r={r} fill="#0b1220" stroke="#334155" strokeWidth={1} />
              <ellipse rx={r} ry={r * 0.32} fill="none" stroke="#334155" strokeDasharray="2 2" strokeWidth={0.8} />
              <ellipse rx={r * 0.32} ry={r} fill="none" stroke="#1e293b" strokeWidth={0.8} />
              <text x={0} y={-r - 3} textAnchor="middle" fontSize={7} fill="#94a3b8">|0⟩</text>
              <text x={0} y={r + 9} textAnchor="middle" fontSize={7} fill="#94a3b8">|1⟩</text>
              <line x1={0} y1={0} x2={vx} y2={vy} stroke={hi ? "#a5f3fc" : "#22d3ee"} strokeWidth={2.2} strokeLinecap="round" />
              <circle cx={vx} cy={vy} r={3.2} fill="#10b981" />
            </svg>
            <div className="mt-1 text-center font-semibold text-slate-100">q[{e.qubit}]</div>
            <div className="grid grid-cols-2 gap-x-1 text-slate-300">
              <span>⟨X⟩ {e.x.toFixed(2)}</span><span>⟨Y⟩ {e.y.toFixed(2)}</span>
              <span>⟨Z⟩ {e.z >= 0 ? "+" : ""}{e.z.toFixed(2)}</span><span>P {purity.toFixed(2)}</span>
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function QubitInfoStrip({ q, gates, expectations }: { q: number | null; gates: CompiledGate[]; expectations: QubitExpectation[] | null }) {
  // Always rendered at the same size so hovering in and out never shifts the panels below.
  if (q === null) {
    return (
      <div role="status" data-testid="qubit-info-strip" className="min-h-7 whitespace-nowrap rounded-md border border-transparent px-2 py-1 font-mono text-[11px] text-slate-400">
        Hover or select a qubit to compare it across views
      </div>
    )
  }
  const f = qubitFacts(gates, q)
  const e = expectations?.find((x) => x.qubit === q)
  return (
    <div role="status" data-testid="qubit-info-strip" className="flex min-h-7 flex-nowrap items-center gap-x-3 overflow-x-auto whitespace-nowrap rounded-md border border-cyan-500/40 bg-cyan-500/10 px-2 py-1 font-mono text-[11px] text-cyan-100">
      <strong>q[{q}]</strong>
      <span>{f.gateCount} gates</span>
      <span>2Q degree {f.degree}</span>
      {e ? <span>⟨X,Y,Z⟩ = ({e.x.toFixed(2)}, {e.y.toFixed(2)}, {e.z.toFixed(2)}) [SIM]</span> : <span>run the simulator for ⟨X,Y,Z⟩</span>}
    </div>
  )
}

/**
 * Pass-optimized IR for display only: cancel adjacent inverses → fuse rotations → commute-schedule, then
 * ASAP columns. Source lines are not tracked through passes, so these gates carry line -1. Display only:
 * nothing here enters a receipt or the evidence hash.
 */
export function optimizedIr(gates: readonly CompiledGate[]): { gates: CompiledGate[]; depth: number; ops: number; irSha256: string } {
  const ops = commuteSchedule(fuseRotations(cancelAdjacentInverses(opsFromGates(gates))))
  const nextFree = new Map<number, number>()
  const out: CompiledGate[] = ops.map((op) => {
    const column = Math.max(0, ...op.qubits.map((q) => nextFree.get(q) ?? 0))
    const lo = Math.min(...op.qubits)
    const hi = Math.max(...op.qubits)
    // Block every wire the gate's vertical line crosses, so drawings never overlap.
    for (let q = lo; q <= hi; q++) nextFree.set(q, column + 1)
    return { op: op.op, qubits: [...op.qubits], params: [...op.params], clbit: op.clbit, flatClbit: op.flatClbit, condition: op.condition, column, line: -1 }
  })
  const depth = out.length === 0 ? 0 : Math.max(...out.map((g) => g.column)) + 1
  const irSha256 = sha256Hex(JSON.stringify(out.map((g) => [g.op, g.qubits, g.params])))
  return { gates: out, depth, ops: out.length, irSha256 }
}
