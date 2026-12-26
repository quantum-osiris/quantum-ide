"use client"

import { NativeGateCounts } from "./native-gate-counts"

import { useId, useMemo, useRef } from "react"
import { GitGraph, Network, WandSparkles } from "lucide-react"
import type { CompileResult } from "@/lib/quantum/engine"
import { fitnessOf, FITNESS_FORMULA } from "@/lib/quantum/optimizer"
import { edgeId, inspectRoutes, passDisplay, patch } from "@/lib/workbench/circuit-inspection"
import { CircuitDiagram, matchesGate, qubitButton, type CircuitDiagramProps, type Inspection } from "./circuit-diagram"
import { useInspection } from "./inspection-context"
import ui from "./circuit-suite.module.css"

type Placement = { centered: boolean, setCentered: (value: boolean) => void }
type Props = Placement & Omit<CircuitDiagramProps, "numQubits" | "gates" | "inspection"> & {
  source: string, compiled: CompileResult, mode: number, setMode: (value: number) => void
}
const modes = [
  { label: "Parallel Wire Diagram", icon: GitGraph },
  { label: "Pass-Optimized IR", icon: WandSparkles },
  { label: "Heavy-Hex vs QCCD Map", icon: Network },
]
type Point = { x: number, y: number }
type Edge = [number, number]

function Site({ q, point, inspection, physical }: {
  q: number, point: Point, inspection: Inspection, physical?: number
}) {
  const label = physical === undefined ? "QCCD" : "Heron site " + physical
  return <g transform={`translate(${point.x} ${point.y})`} className={ui.node}
    {...qubitButton(inspection, q, label)}>
    <title>{label + " · " + inspection.qubitLabel(q)}</title>
    <circle r={19} className={ui.hit} />
    {physical !== undefined && patch.adjacency[physical].length === 3 &&
      <circle r={18} stroke="currentColor" strokeWidth={1.3} fill="none" />}
    <circle r={14} className={ui.core} />
    <text y={5} textAnchor="middle">{q}</text>
  </g>
}

function connection(points: Point[], [a, b]: Edge) {
  return { x1: points[a].x, y1: points[a].y, x2: points[b].x, y2: points[b].y }
}

const sites: Point[] = patch.adjacency.map((neighbors, physical) => {
  // Bridges have two neighbours, one on each of the fixture's horizontal rows.
  const p = physical < 27 ? physical : neighbors[0]
  return { x: 24 + (p % 9) * 42, y: 26 + Math.floor(p / 9) * 82 + (physical < 27 ? 0 : 41) }
})

function Topology({ diagram, inspection, centered, setCentered }: Placement & { diagram: CircuitDiagramProps, inspection: Inspection }) {
  const { gates, numQubits: n } = diagram
  const canSearch = n > 0 && n <= patch.numQubits && gates.length <= 400
  const mode = canSearch && centered ? "degree_centered" : "greedy_snake"
  const trace = useMemo(() => inspectRoutes(gates, n, mode), [gates, n, mode])
  const heavy = "heavy" in trace ? trace.heavy : undefined
  const selected = gates.map((g, i) => matchesGate(g, i, diagram))
  const focused = selected.includes(true) || !!inspection.active
  const swapEdges = new Set<string>(), directEdges = new Set<string>(), chords = new Set<string>()
  const hotSwaps = new Set<string>(), hotDirect = new Set<string>(), hotChords = new Set<string>()
  function include(edge: Edge, index: number, all: Set<string>, active: Set<string>, pair: Edge) {
    const key = edgeId(...edge)
    all.add(key)
    if (selected[index] && (inspection.active?.kind !== "qubit" || pair.includes(inspection.active.index))) active.add(key)
  }
  for (const step of heavy?.steps ?? []) {
    include(step.direct, step.index, directEdges, hotDirect, step.pair)
    for (const edge of step.swaps) include(edge, step.index, swapEdges, hotSwaps, step.pair)
  }
  for (const { pair, index } of trace.qccd.links) include(pair, index, chords, hotChords, pair)
  const draw = (edge: Edge, points: Point[], all: Set<string>, hot: Set<string>, tone: string) => {
    const key = edgeId(...edge)
    if (!all.has(key)) return null
    // Separate parallel SWAP and direct paths when they traverse the same coupler.
    const endpoints = connection(points, edge)
    const offset = tone === ui.swap && directEdges.has(key)
      ? endpoints.x1 === endpoints.x2 ? "translate(6 0)" : "translate(0 6)" : undefined
    return <line key={key} {...endpoints} transform={offset} data-edge={key} data-active={!focused || hot.has(key)}
      data-highlighted={hot.has(key)} className={[ui.path, tone, hot.has(key) ? ui.lit : ""].join(" ")}
      strokeDasharray={tone === ui.swap ? "4 5" : undefined} />
  }
  const radius = Math.max(80, n * 6.65)
  const center = { x: Math.max(192, radius + 24), y: radius + 28 }
  const ions = Array.from({ length: n }, (_, i) => {
    const t = i * 2 * Math.PI / n
    return n === 1 ? center : { x: center.x + radius * Math.sin(t), y: center.y - radius * Math.cos(t) }
  })
  const pairs: Edge[] = ions.flatMap((_, i) => ions.slice(0, i).map((_, j): Edge => [j, i]))
  return <>
    <div className={ui.placement}>
      <strong>[FIXTURE] Initial placement</strong>
      <label>Heavy-Hex
        <select value={mode} aria-label="Heavy-Hex placement" onChange={e => setCentered(e.target.value === "degree_centered")}>
          <option value="greedy_snake">Linear snake</option>
          <option value="degree_centered" disabled={!canSearch}>Degree-centered</option>
        </select>
      </label>
    </div>
    <div className={ui.maps} data-testid="coupling-map">
      <section className={ui.card}>
        <div className={ui.heading}><h4>IBM Heron r2 · Heavy-Hex</h4>
          {heavy && <span className={ui.counts}>{heavy.native} native 2Q</span>}</div>
        {heavy ? <>
          <div className={ui.mapBox}>
            <svg viewBox="0 0 384 216" role="group" aria-label="Heron heavy-hex routing fixture"
              className={ui.map + " " + ui.direct} style={{ minWidth: 260 }}>
              {patch.edges.map(edge => <line key={edgeId(...edge)} {...connection(sites, edge)} className={ui.edge} />)}
              {patch.edges.map(edge => draw(edge, sites, directEdges, hotDirect, ui.direct))}
              {patch.edges.map(edge => draw(edge, sites, swapEdges, hotSwaps, ui.swap))}
              {sites.map(({ x, y }, p) => {
                if (heavy.initial.includes(p)) return null
                const hub = patch.adjacency[p].length === 3
                const touched = patch.adjacency[p].some(v => hotSwaps.has(edgeId(p, v)) || hotDirect.has(edgeId(p, v)))
                return <circle key={p} cx={x} cy={y} r={hub ? 7 : 5}
                  stroke={touched ? "var(--accent)" : "var(--input)"} fill={touched ? "var(--accent)" : "var(--muted)"} strokeWidth={1.6}>
                  <title>Physical site {p} · degree {patch.adjacency[p].length}</title>
                </circle>
              })}
              {heavy.initial.map((p, q) => <Site key={q} q={q} point={sites[p]} physical={p} inspection={inspection} />)}
            </svg>
          </div>
          <div className={ui.legend}><span className={ui.direct}>Active couplers</span>
            <span className={ui.swap}>{heavy.swaps} routing SWAP{heavy.swaps === 1 ? "" : "s"}</span></div>
        </> : <p className={ui.note}>{trace.reason}</p>}
      </section>
      <section className={ui.card}>
        <div className={ui.heading}><h4>QCCD · All-to-all</h4><span className={ui.counts}>{trace.qccd.native} native 2Q</span></div>
        <div className={ui.mapBox}>
          <svg viewBox={`0 0 ${center.x * 2} ${center.y * 2}`} role="group" aria-label="QCCD trapped-ion routing fixture"
            className={ui.map + " " + ui.ion} style={{ minWidth: Math.max(260, radius * 1.9) }}>
            <circle cx={center.x} cy={center.y} r={radius} stroke="currentColor" opacity={.5} strokeDasharray="3 5" fill="none" />
            {pairs.map(edge => <line key={edgeId(...edge)} {...connection(ions, edge)} className={ui.chord} />)}
            {pairs.map(edge => draw(edge, ions, chords, hotChords, ui.ion))}
            {ions.map((point, q) => <Site key={q} q={q} point={point} inspection={inspection} />)}
          </svg>
        </div>
        <div className={ui.legend}><span className={ui.ion}>{chords.size} active pair{chords.size === 1 ? "" : "s"}</span>
          <strong>0 routing SWAPs</strong></div>
      </section>
    </div>
    <p className={ui.note}>Labels show the initial placement. Paths include all routing steps. Larger sites mark degree-3 hubs.
      The trapped-ion model assumes direct connectivity and excludes transport time.</p>
  </>
}

function WirePanel({ diagram, source, compiled, optimized }: {
  diagram: CircuitDiagramProps, source: string, compiled: CompileResult, optimized: boolean
}) {
  const pass = useMemo(() => optimized ? passDisplay(source, compiled) : null, [source, compiled, optimized])
  if (pass && "error" in pass) return <p role="status" className={ui.note}>{pass.error}</p>
  const gates = pass?.gates ?? compiled.gates
  const before = compiled.metrics
  const after = pass?.best.metrics
  const show = (x: number, y?: number) => y !== undefined && y !== x ? x + " → " + y : x
  const surviving = new Set(pass?.gates.flatMap(g => g.origins ?? []))
  const removed = pass && diagram.inspection?.gateIndices.filter(id => !surviving.has(id)).length
  return <>
    <CircuitDiagram {...diagram} gates={gates} />
    <div className={ui.stats} data-testid="circuit-stats">
      <span>Depth <strong>{show(before.depth, after?.depth)}</strong></span>
      <span>Ops <strong>{show(before.totalOps, after?.totalOps)}</strong></span>
      <span title={FITNESS_FORMULA}>Fitness <strong>{show(fitnessOf(before), pass?.best.fitness)}</strong></span>
      {pass ? <>
        <span>{pass.report.rewrite_count} local rewrite{pass.report.rewrite_count === 1 ? "" : "s"}</span>
        <details><summary>Merkle · {pass.report.certificates_merkle_root.slice(0, 12)}…</summary>
          <code>{pass.report.certificates_merkle_root}</code></details>
      </> : <span>{before.measurements} measurement{before.measurements === 1 ? "" : "s"}</span>}
    </div>
    {pass && <NativeGateCounts gates={gates} numQubits={compiled.numQubits} />}
    {pass && <p className={ui.note}>[SIM] {pass.best.passes.join(" → ") || "Search retained the original circuit."}
      {!!removed && " · " + removed + " selected operation" + (removed === 1 ? "" : "s") + " removed."}</p>}
    {!pass && compiled.schedule && <p className={ui.note}>Ideal gates only. Delays and barriers remain in the original schedule.</p>}
  </>
}

export function CircuitSuite({ source, compiled, mode, setMode, centered, setCentered, ...props }: Props) {
  const inspection = useInspection()
  const id = useId()
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  const diagram = { ...props, numQubits: compiled.numQubits, gates: compiled.gates, inspection }
  return <section className={ui.suite} data-testid="circuit-suite">
    <div role="tablist" aria-label="Circuit views" className={ui.tabs}>
      {modes.map(({ label, icon: Icon }, i) =>
        <button key={label} type="button" id={id + "-tab-" + i} role="tab" ref={el => { tabs.current[i] = el }}
          aria-selected={mode === i} aria-controls={id + "-panel"} tabIndex={mode === i ? 0 : -1}
          onClick={() => setMode(i)}
          onKeyDown={event => {
            const next = event.key === "Home" ? 0 : event.key === "End" ? modes.length - 1
              : event.key === "ArrowRight" ? (i + 1) % modes.length
              : event.key === "ArrowLeft" ? (i + modes.length - 1) % modes.length : -1
            if (next < 0) return
            event.preventDefault()
            tabs.current[next]?.focus()
            setMode(next)
          }}>
          <Icon size={15} aria-hidden />{label}
        </button>)}
    </div>
    <div id={id + "-panel"} role="tabpanel" aria-labelledby={id + "-tab-" + mode}>
      {mode === 2 ? <Topology diagram={diagram} inspection={inspection} centered={centered} setCentered={setCentered} />
        : <WirePanel diagram={diagram} source={source} compiled={compiled} optimized={mode === 1} />}
    </div>
  </section>
}
