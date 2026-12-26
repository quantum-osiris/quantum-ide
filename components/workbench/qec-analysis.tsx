"use client"

import { useEffect, useState } from "react"
import { ChartNoAxesCombined, Download, GitFork } from "lucide-react"
import { runSimulationJob, type SimRun } from "@/lib/quantum/sim-client"
import type { SimJob } from "@/lib/quantum/sim-protocol"
import styles from "./state-qec-panel.module.css"

type Recovery = Extract<SimJob, { kind: "rewrite-recovery" }>
type Sweep = Extract<SimJob, { kind: "repetition-sweep" }>
const signed = (v: number, digits = 0) => (v > 0 ? "+" : "") + v.toFixed(digits)
const rate = (v: number) => v === 0 ? "0" : v < .001 ? v.toExponential(2) : v.toPrecision(3)

function download(qasm: string, hash: string) {
  const link = document.createElement("a")
  link.href = URL.createObjectURL(new Blob([qasm + "\n"], { type: "text/plain;charset=utf-8" }))
  link.download = "feed-forward-" + hash.slice(0, 10) + ".qasm"
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

export function RecoveryPreview({ source }: { source: string }) {
  const [requested, setRequested] = useState(false)
  const [report, setReport] = useState<SimRun<Recovery> | null>(null)
  const [error, setError] = useState("")
  useEffect(() => {
    if (!requested) return
    const controller = new AbortController()
    void runSimulationJob({ kind: "rewrite-recovery", source }, { signal: controller.signal, allowUiThreadFallback: false })
      .then(run => { if (!controller.signal.aborted) setReport(run) })
      .catch(err => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message.replace(/^Worker error: /, "") : "Recovery preview unavailable.")
      })
    return () => controller.abort()
  }, [requested, source])
  const result = report?.result
  return <section className={styles.section} aria-label="Dynamic recovery" data-testid="recovery-preview">
    <div className={styles.row}>
      <h3><GitFork size={16} aria-hidden />Dynamic recovery <span className={styles.badge}>[SIM]</span></h3>
      {!requested && <button className={styles.action} type="button" onClick={() => setRequested(true)}>Preview feed-forward</button>}
      {result && <button className={styles.action} type="button" onClick={() => download(result.qasm, result.sourceSha256)}>
        <Download size={14} aria-hidden />Download QASM</button>}
    </div>
    {!requested ? <p>Replace coherent CCX recovery with syndrome readout, conditional X gates and reset. Preview keeps your source intact.</p>
      : error ? <p role="status">{error}</p>
      : !result ? <p role="status">Checking the data channel and syndrome outcomes…</p> : <>
        <p role="status" className={styles.verified}>{result.corrections} corrections · Data and syndrome equivalent · max |ΔJ| {result.verdict.max_delta_choi?.toExponential(2)}</p>
        <div className={styles.recoveryGrid}>
          {result.rows.map(r => <section key={r.target} className={styles.arm}>
            <h4>{r.target === "heron" ? "Heron r2 · Heavy-Hex" : "QCCD · All-to-all"}</h4>
            <table className={styles.metrics}>
              <thead><tr><th>Metric</th><th>CCX</th><th>Dynamic</th><th>Δ</th></tr></thead>
              <tbody>
                <tr><th>Native 2Q</th><td>{r.before.twoQ}</td><td>{r.after.twoQ}</td><td>{signed(r.delta.twoQ)}</td></tr>
                <tr><th>Depth</th><td>{r.before.depth}</td><td>{r.after.depth}</td><td>{signed(r.delta.depth)}</td></tr>
                <tr><th>SWAPs</th><td>{r.before.swaps}</td><td>{r.after.swaps}</td><td>{signed(r.after.swaps - r.before.swaps)}</td></tr>
                <tr><th>Fidelity</th><td>{r.before.fidelity?.toFixed(4) ?? "—"}</td><td>{r.after.fidelity?.toFixed(4) ?? "—"}</td>
                  <td>{r.delta.fidelity === null ? "—" : signed(r.delta.fidelity, 4)}</td></tr>
              </tbody>
            </table>
            <span>p₁ {r.noise.p1} · p₂ {r.noise.p2} · readout {r.noise.pm}</span>
          </section>)}
        </div>
        <p>Exact density simulation with illustrative Pauli noise. Logical fidelity compares the data with its ideal coherent output before readout. Mixed targets show —.</p>
        <details><summary>Rewritten OpenQASM 3 and assumptions</summary>
          <p>Classical controls use c[{result.controls.join("], c[")}]. The Choi check compares all data inputs with syndrome ancillas initialized to zero. It excludes final data readout.</p>
          <p>Both schedules count every conditional instruction. Heron uses linear snake placement. Each native gate receives independent depolarizing noise and syndrome readout can flip. Reset is ideal. Timing and transport noise are excluded.</p>
          <pre className={styles.preview}>{result.qasm}</pre>
        </details>
      </>}
  </section>
}

function SweepChart({ run }: { run: SimRun<Sweep> }) {
  const { points, trials, distance, seed } = run.result
  const x = (p: number) => 59 + 202 * (Math.log10(p) + 3)
  // A separate zero row avoids inventing positive rates on the log axis.
  const y = (p: number) => p === 0 ? 220 : 24 + 34 * (-1 - Math.log10(p))
  const below = points.filter(p => p.ci[1] < p.p).length
  return <>
    <div className={styles.legend}>
      <span>● Logical error</span><span>┿ 95% Wilson interval</span><span>┄ Break-even p<sub>L</sub> = p</span>
    </div>
    <svg className={styles.chart} viewBox="0 0 490 266" role="img"
      aria-label={"Logical error versus physical bit-flip probability. " + below + " of 13 upper confidence bounds below break-even."}
      data-testid="logical-error-chart">
      {[.1, .01, .001, .0001, .00001, .000001, 0].map(v => <g key={v}>
        <line x1={59} x2={461} y1={y(v)} y2={y(v)} stroke="var(--border)" />
        <text x={50} y={y(v) + 4} textAnchor="end">{v === 0 ? "0" : "1e" + Math.log10(v)}</text>
      </g>)}
      {[0, 3, 6, 9, 12].map(i => <g key={i}>
        <line x1={x(points[i].p)} x2={x(points[i].p)} y1={24} y2={220} stroke="var(--border)" />
        <text x={x(points[i].p)} y={238} textAnchor="middle">{rate(points[i].p)}</text>
      </g>)}
      <text x={260} y={258} textAnchor="middle">Physical error rate p</text>
      <text x={59} y={14}>Logical error rate p<tspan dy={3} fontSize="10">L</tspan></text>
      <line x1={x(.001)} x2={x(.1)} y1={y(.001)} y2={y(.1)} stroke="var(--muted-foreground)" strokeWidth={1.7} strokeDasharray="6 4"/>
      <polyline points={points.map(r => x(r.p) + "," + y(r.rate)).join(" ")} fill="none" stroke="var(--primary)" strokeWidth={2}/>
      {points.map(r => <g key={r.p} transform={"translate(" + x(r.p) + " 0)"}>
        <title>p {rate(r.p)} · pL {rate(r.rate)} · 95% CI [{r.ci.map(rate).join(", ")}]</title>
        <line y1={y(r.ci[0])} y2={y(r.ci[1])} stroke="var(--secondary)" strokeWidth={1.5} />
        {r.ci.map((v, i) => <line key={i} x1={-5} x2={5} y1={y(v)} y2={y(v)} stroke="var(--secondary)" strokeWidth={2} />)}
        <circle cy={y(r.rate)} r={3.8} fill="var(--primary)" stroke="var(--card)" />
      </g>)}
    </svg>
    <p role="status">d = {distance} · {trials.toLocaleString("en-US")} trials per point · seed {seed} · {run.executor}</p>
    <p>{below} of 13 upper bounds below break-even. Zero counts use a separate row. This single-round model cannot establish a fault-tolerance threshold.</p>
    <details><summary>View sweep data</summary>
      <table className={styles.metrics}>
        <thead><tr><th>Physical p</th><th>Errors</th><th>Logical p<sub>L</sub></th><th>95% Wilson CI</th></tr></thead>
        <tbody>{points.map(p => <tr key={p.p}><td>{rate(p.p)}</td><td>{p.failures}</td><td>{rate(p.rate)}</td>
          <td>{p.ci.map(rate).join(" – ")}</td></tr>)}</tbody>
      </table>
    </details>
  </>
}

function SweepRun({ distance, seed }: Pick<Sweep, "distance" | "seed">) {
  const [run, setRun] = useState<SimRun<Sweep> | null>()
  useEffect(() => {
    const controller = new AbortController()
    void runSimulationJob({ kind: "repetition-sweep", distance, seed }, { signal: controller.signal, allowUiThreadFallback: false })
      .then(next => { if (!controller.signal.aborted) setRun(next) })
      .catch(() => { if (!controller.signal.aborted) setRun(null) })
    return () => controller.abort()
  }, [distance, seed])
  if (run === undefined) return <p role="status">Sampling physical errors…</p>
  if (!run) return <p role="alert">The sweep needs a simulation worker and valid seed.</p>
  return <SweepChart run={run} />
}

export function ThresholdSweep({ seed }: { seed: number }) {
  const [distance, setDistance] = useState<Sweep["distance"]>(3)
  return <section className={styles.section} aria-label="Logical error sweep" data-testid="logical-error-sweep">
    <div className={styles.row}>
      <h3><ChartNoAxesCombined size={16} aria-hidden />Logical error sweep <span className={styles.badge}>[SIM]</span></h3>
      <div role="group" aria-label="Repetition code distance" className={styles.selector}>
        {([3, 5, 7] as const).map(d => <button type="button" key={d} onClick={() => setDistance(d)}
          aria-pressed={d === distance}>d = {d}</button>)}
      </div>
    </div>
    <p>Reference repetition memory · one independent X error opportunity per data wire · perfect parity checks and majority decoding.</p>
    <SweepRun key={distance + "/" + seed} distance={distance} seed={seed} />
  </section>
}
