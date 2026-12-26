"use client"

import { useEffect, useId, useMemo, useState, type ButtonHTMLAttributes } from "react"
import { Axis3d, RotateCw, ShieldCheck } from "lucide-react"
import { ADAPTIVE_QEC_FAULT_OPTIONS, buildAdaptiveQecSourceForFault, type AdaptiveQecArm,
  type AdaptiveQecFaultTarget } from "@/lib/quantum/adaptive-qec"
import { sha256Hex, type SimulationResult, type QubitExpectation } from "@/lib/quantum/engine"
import { runSimulationJob, type SimRun } from "@/lib/quantum/sim-client"
import type { SimJob } from "@/lib/quantum/sim-protocol"
import { RecoveryPreview, ThresholdSweep } from "./qec-analysis"
import { useInspection } from "./inspection-context"
import styles from "./state-qec-panel.module.css"

type Props = {
  source: string
  simResult: SimulationResult | null
  stale: boolean
  shots: number
  seed: number
  onSyncFaultToEditor?: (updatedSource: string, faultLabel: string) => void
}

const faults = ADAPTIVE_QEC_FAULT_OPTIONS.map(option => ({
  ...option, source: buildAdaptiveQecSourceForFault(option.id),
}))

function QubitButton({ qubit, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { qubit: number }) {
  const { qubits, hoverQubit, selectQubit, qubitLabel } = useInspection()
  return <button type="button" {...props} aria-pressed={qubits.includes(qubit)}
    aria-label={props["aria-label"] + ". " + qubitLabel(qubit)}
    onMouseEnter={() => hoverQubit(qubit)} onMouseLeave={() => hoverQubit(null)}
    onFocus={() => hoverQubit(qubit)} onBlur={() => hoverQubit(null)} onClick={() => selectQubit(qubit)} />
}

// Orthographic projection of a unit sphere. The horizontal and vertical bases
// are perpendicular to the view vector. A great circle with normal n projects
// to an ellipse with minor radius R |n · view| perpendicular to its major axis.
const radius = 40
const elevation = Math.PI / 8
function projection(turn: number) {
  const angle = Math.PI / 5 + turn * Math.PI / 2
  const c = Math.cos(angle), s = Math.sin(angle)
  const ce = Math.cos(elevation), se = Math.sin(elevation)
  function project(x: number, y: number, z: number) {
    const radial = c * x + s * y
    return { x: radius * (-s * x + c * y), y: radius * (se * radial - ce * z), depth: ce * radial + se * z }
  }
  return {
    project,
    axes: [
      { name: "X", ...project(1, 0, 0) },
      { name: "Y", ...project(0, 1, 0) },
      { name: "Z", ...project(0, 0, 1) },
    ],
  }
}

function Sphere({ state, view }: { state: QubitExpectation, view: ReturnType<typeof projection> }) {
  const id = useId()
  const tip = view.project(state.x, state.y, state.z)
  const length = Math.hypot(tip.x, tip.y)
  const direction = Math.atan2(tip.y, tip.x) * 180 / Math.PI
  return <svg className={styles.sphere} viewBox="-58 -55 116 110" aria-hidden="true">
    <defs>
      <radialGradient id={id} cx="35%" cy="25%" r="80%">
        <stop offset="0" stopColor="var(--primary)" stopOpacity=".03" />
        <stop offset=".8" stopColor="var(--primary)" stopOpacity=".12" />
        <stop offset="1" stopColor="var(--primary)" stopOpacity=".25" />
      </radialGradient>
    </defs>
    <circle r={radius} fill={`url(#${id})`} stroke="var(--primary)" strokeWidth="1" />
    {view.axes.map(({ name, x, y, depth }) => {
      const tilt = Math.atan2(y, x) * 180 / Math.PI + 90
      const arc = (front: boolean) => `M40 0 A40 ${radius * Math.abs(depth)} 0 0 ${(depth > 0) === front ? 1 : 0} -40 0`
      return <g key={name} fill="none" stroke="var(--primary)" strokeWidth=".85">
        <g transform={`rotate(${tilt})`}>
          <path d={arc(false)} strokeDasharray="2 2" opacity=".43" />
          <path d={arc(true)} opacity=".76" />
        </g>
        <line x1={-x} y1={-y} x2={x} y2={y} stroke="var(--muted-foreground)" strokeDasharray="2 2" />
        {name !== "Z" && <text x={Math.sign(x) * 49} y={y * 1.35 + 3} stroke="none">{name}</text>}
      </g>
    })}
    <text y="-44">|0⟩</text><text y="52">|1⟩</text>
    <circle r="2.4" fill="var(--foreground)" />
    {length >= 6 ? <g transform={`rotate(${direction})`} className={styles.arrow}>
      <path d={`M0 0 H${length - 3}`} stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
      <path d={`M${length + 1} 0 l-9 -4.6 1.6 4.6 -1.6 4.6 Z`} fill="currentColor" />
    </g> : <circle cx={tip.x} cy={tip.y} r="4" fill="var(--secondary)" stroke="var(--well)" strokeWidth="1.2" />}
  </svg>
}

function shown(value: number) {
  return Math.abs(value) < .0005 ? "0.000" : value.toFixed(3)
}

function BlochArray({ result }: { result: SimulationResult }) {
  const [turn, setTurn] = useState(0)
  const view = projection(turn)
  const basis = result.compile.metrics.hasMidCircuitMeasurement ? "Last sampled trajectory after measurement"
    : Object.values(result.noise).some(value => value > 0) ? "Ideal reference before noise and readout"
    : "Exact state before readout"
  return <>
    <div className={styles.row}>
      <span>{basis}</span>
      <button className={styles.action} type="button" onClick={() => setTurn(n => (n + 1) % 4)}
        title="Rotate every sphere by 90° around Z"><RotateCw size={13} aria-hidden />Rotate view</button>
    </div>
    <div className={styles.array}>
      {result.qubitExpectations.map(state => (
        <QubitButton key={state.qubit} qubit={state.qubit} data-testid={`bloch-q${state.qubit}`}
          className={styles.qubit} aria-label={`Bloch sphere q[${state.qubit}], purity ${shown(state.purity)}`}>
          <strong>q[{state.qubit}]</strong>
          <Sphere state={state} view={view} />
          {(["z", "x", "y", "purity"] as const).map(field => (
            <span key={field} className={styles.readout}>
              <span>{field === "purity" ? "Purity" : `⟨${field.toUpperCase()}⟩`}</span>
              <b>{shown(state[field])}</b>
            </span>
          ))}
        </QubitButton>
      ))}
    </div>
  </>
}

function Arm({ arm, control, width }: { arm: AdaptiveQecArm, control: boolean, width: number }) {
  const counts = Object.entries(arm.counts).sort(([a, n], [b, m]) => m - n || a.localeCompare(b))
  const [ket, count] = counts[0]
  const recovered = arm.dataRecoveredShare
  const syndrome = arm.dominantSyndrome
  return <section className={styles.arm} data-testid={control ? "qec-control" : "qec-injected"}>
    <div className={styles.row}>
      <h4>{control ? "Matched control" : "Injected"}</h4>
      <strong className={styles.tag} data-warning={recovered < 1}>
        Recovery {recovered === 1 ? "100" : (recovered * 100).toFixed(1)}%
      </strong>
    </div>
    <div className={styles.row}>
      <strong className={styles.ket}>|{[...ket].map((bit, index) => {
        const q = ket.length - 1 - index
        const warning = q >= 3 ? ket.slice(0, 2) !== "00" : undefined
        return q < width
          ? <QubitButton key={q} qubit={q} data-warning={warning}
              aria-label={`Outcome q[${q}] = ${bit}`}>{bit}</QubitButton>
          : <span key={q} data-warning={warning}>{bit}</span>
      })}⟩</strong>
      <span>{count.toLocaleString("en-US")} / {arm.shots.toLocaleString("en-US")} shots</span>
    </div>
    <div className={styles.row}>
      <strong className={styles.tag} data-warning={syndrome !== "00"}>Syndrome {syndrome}</strong>
      <span className={styles.bits}>
        {[4, 3].map((q, index) => {
          const text = `q${q}:${syndrome[index]}`
          return q < width ? <QubitButton key={q} qubit={q} className={styles.bit}
            aria-label={`Syndrome q[${q}] = ${syndrome[index]}`}>{text}</QubitButton> : <span key={q}>{text}</span>
        })}
      </span>
    </div>
    {counts.length > 1 && <details>
      <summary>All outcomes</summary>
      {counts.map(([bits, n]) => <div key={bits} className={styles.row}><code>|{bits}⟩</code>{n} shots</div>)}
    </details>}
  </section>
}

type ComparisonJob = Extract<SimJob, { kind: "qec-comparison" }>
type ComparisonProps = Omit<ComparisonJob, "kind"> & { width: number }
function Comparison({ fault, shots, seed, width }: ComparisonProps) {
  const [run, setRun] = useState<SimRun<ComparisonJob> | null>()
  useEffect(() => {
    const controller = new AbortController()
    void runSimulationJob({ kind: "qec-comparison", fault, shots, seed }, { signal: controller.signal })
      .then(next => { if (!controller.signal.aborted) setRun(next) })
      .catch(() => { if (!controller.signal.aborted) setRun(null) })
    return () => controller.abort()
  }, [fault, shots, seed])
  if (run === undefined) return <p role="status">Simulating both arms…</p>
  if (!run?.result.ok) return <p role="alert">Comparison unavailable. Select a different fault to run it again.</p>
  const demo = run.result
  return <>
    {run.fallbackReason && <p role="status">Worker unavailable. Both arms ran locally on the UI thread.</p>}
    <div className={styles.pair} data-executor={run.executor} aria-live="polite">
      {demo.arms.map((arm, index) => <Arm key={arm.label} arm={arm} control={index === 1} width={width} />)}
    </div>
    <p>{demo.faultNote}</p>
    <p>Bits run from q4 to q0. Recovery counts shots with all three data bits at zero after coherent Toffoli correction and decoding.</p>
  </>
}

export function StateQecPanel({ source, simResult, stale, shots, seed, onSyncFaultToEditor }: Props) {
  const digest = useMemo(() => sha256Hex(source), [source])
  const result = simResult?.ok && !stale && simResult.compile.sourceSha256 === digest ? simResult : null
  const fixture = faults.find(option => option.source === source)
  const [fault, setFault] = useState<AdaptiveQecFaultTarget>(fixture?.id ?? "x_q1")
  const selected = faults.find(option => option.id === fault)!
  return <div className={styles.panel} data-testid="state-qec-panel">
    <section className={styles.section} aria-label="Per-qubit Bloch spheres">
      <h3><Axis3d size={16} aria-hidden />Bloch spheres {result && <span className={styles.badge}>[SIM]</span>}</h3>
      {result?.ok && !result.qubitExpectations.length ? <p>Bloch vectors are unavailable for this simulation mode.</p>
        : result ? <BlochArray result={result} />
        : <p role="status">{stale ? "The circuit changed. " : ""}Run the active circuit to inspect its qubit states.</p>}
    </section>
    <RecoveryPreview key={digest} source={source} />
    <ThresholdSweep seed={seed} />
    <section className={styles.section} aria-label="Syndrome comparison" data-testid="adaptive-qec-panel">
      <div className={styles.row}>
        <h3><ShieldCheck size={16} aria-hidden />Fault injection <span className={styles.badge}>[SIM]</span></h3>
        {onSyncFaultToEditor && <button type="button" className={styles.action} data-testid="sync-fault-to-editor-btn"
          onClick={() => onSyncFaultToEditor(selected.source, selected.shortLabel)}>Load in Editor</button>}
      </div>
      <p>Adaptive QEC reference · 5 qubits · ideal · {shots.toLocaleString("en-US")} shots per arm · seed {seed}</p>
      <div role="group" aria-label="Injected fault target for syndrome verification"
        data-testid="adaptive-qec-fault-selector" className={styles.selector}>
        {faults.map(option => <button key={option.id} type="button" data-testid={`fault-target-${option.id}`}
          aria-pressed={option.id === fault} onClick={() => setFault(option.id)}>
          {option.id === "none" ? "None (Control)" : option.shortLabel}
        </button>)}
      </div>
      <Comparison key={`${fault}/${shots}/${seed}`} fault={fault} shots={shots} seed={seed} width={result?.compile.numQubits ?? 0} />
    </section>
  </div>
}
