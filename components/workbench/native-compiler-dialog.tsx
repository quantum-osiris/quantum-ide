"use client"

import { useEffect, useRef, useState } from "react"
import { CheckCircle2, Cpu, Download, LoaderCircle, Play, X } from "lucide-react"
import { runNativeCircuit, type NativeResult } from "@/lib/horus/native-client"
import { DISTANCES, DISTANCE_GRID, DISTANCE_POINTS } from "@/lib/horus/native-distance"
import { DistanceResults, distanceSummary } from "./native-compiler-distance"
import { refinementExample } from "@/lib/horus/native-example"
import { REFINE_SHOTS, refineBudget } from "@/lib/horus/native-refinement"
import { RefinementPlan, RefinementResults, refinementSummary, useRefinementBalance } from "./native-compiler-refinement"
import { adaptiveMap } from "@/lib/horus/native-experiments"
import { circuitPlan } from "@/lib/horus/native-routing"
import { MAX_QUBITS, type CompileResult } from "@/lib/quantum/engine"
import { NOISE_OPTIONS, sweepGrid, type NoiseKey } from "@/lib/quantum/assist-noise"
import { privateText } from "@/lib/terminal-lab/research"
import type { NativeMode, NativeTurn, ReviewRequest } from "./native-compiler"
import styles from "./native-compiler.module.css"

const actions = {
  compile: ["Compile", "Generate circuit files without taking shots."],
  simulate: ["Simulate", "Compile the circuit and sample its measured bits."],
  verify: ["Verify", "Check the compiled files and verify the simulation results."],
  noisy: ["Noisy Stim", "Sample a static Clifford circuit with a Workbench noise preset."],
  distance: ["Distances", "Compare generated bit-flip repetition codes and look for crossings between adjacent distances."],
  refine: ["Refine", "Locate crossings in the pilot grid, then test them with independent samples."],
  sweep: ["Sweep", "Estimate logical error at seven physical error rates for this circuit."],
  adaptive: ["Adaptive QIR", "Export LLVM text and bitcode with measurement, reset and classical control flow."],
} as const

const simulators = { stim: "Stim", statevector: "Statevector" } as const
const modelNames = { ideal: "Ideal", heron: "Heron r2", qccd: "QCCD" } as const
type Sweep = NonNullable<NativeResult["sweep"]>
type Preset = Exclude<NoiseKey, "ideal">
const percent = (x: number) => (x * 100).toLocaleString("en-US", { maximumFractionDigits: 3 }) + "%"

function NoiseRates({ preset }: { preset: Preset }) {
  const { depolarizing1Q, depolarizing2Q, readoutError } = NOISE_OPTIONS[preset].config
  return <p>{modelNames[preset]} preset · 1Q {percent(depolarizing1Q)} · 2Q {percent(depolarizing2Q)} · readout {percent(readoutError)}.
    {" "}Readout errors affect feed-forward. Resets are ideal.</p>
}

function slotLabels(compiled: CompileResult | null) {
  const labels = new Map<number, string>()
  for (const gate of compiled?.gates ?? []) {
    if (gate.op !== "measure") continue
    const wire = "q[" + gate.qubits[0] + "]"
    labels.set(gate.flatClbit ?? gate.qubits[0], gate.clbit?.replace(/_(\d+)$/, "[$1]") ?? wire)
    for (const copy of gate.extraFlatClbits ?? []) labels.set(copy, "Copy from " + wire)
  }
  return labels
}

function download(name: string, data: string) {
  const content = name === "circuit.bc" ? Uint8Array.from(atob(data), char => char.charCodeAt(0)) : data
  const type = name === "circuit.bc" ? "application/octet-stream" : name.endsWith(".json") ? "application/json" :
    name.endsWith(".csv") ? "text/csv;charset=utf-8" : "text/plain;charset=utf-8"
  const url = URL.createObjectURL(new Blob([content], { type }))
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

function ranked(result: NativeResult) {
  return Object.entries(result.counts ?? {}).sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
}

function dynamicEvents(stats: NonNullable<NativeResult["stats"]>) {
  return [
    ...stats.resets.map(({ step, qubit, firedShots }) => ({ step, label: `Reset q[${qubit}]`, firedShots })),
    ...stats.conditions.map(({ step, firedShots }) => ({ step, label: "Feed-forward", firedShots })),
  ].sort((a, b) => a.step - b.step)
}

function summarize(result: NativeResult): NativeTurn {
  const { mode, engine, dynamic, stats, operations, qubits, shots, seed, sourceSha256, receiptSha256, files } = result
  const top = ranked(result).slice(0, 4).map(([key, value]) => key + " × " + value).join(", ")
  const compiler = mode === "adaptive" ? "Rust → QIR 2.0 Adaptive" :
    result.workbenchIR ? (dynamic ? "Dynamic Workbench IR → OpenQASM 3" : "Workbench IR → OpenQASM 3") : "Rust → QIR 2.0"
  const model = modelNames[result.noiseKey ?? "ideal"]
  if (result.refinement) return {
    mode, tier: "[SIM]", receipt: files["receipt.json"],
    text: [model + " · " + refinementSummary(result.refinement), "Receipt " + receiptSha256.slice(0, 12)].join("\n"),
  }
  if (result.distance) return {
    mode, tier: "[SIM]", receipt: files["receipt.json"],
    text: [model + " · " + distanceSummary(result.distance), "Receipt " + receiptSha256.slice(0, 12)].join("\n"),
  }
  const { sweep } = result
  const sampling = sweep ? [
    `${model} sweep · ${sweep.shotsPerPoint} shots per point · seed ${seed}. Failure when slot ${sweep.logical.slot} differs from ${sweep.logical.expected}.`,
    "Physical → observed logical error (95% Wilson interval) · before final readout",
    ...sweep.points.map(row => `${percent(row.p)} → ${percent(row.rate)} (${percent(row.ci[0])}–${percent(row.ci[1])}) · ${percent(row.preReadoutRate)}`),
    "One circuit and readout cannot establish a code threshold.",
  ].join("\n") : engine ? `${simulators[engine]} · ${model} · ${shots} shots · seed ${seed}. Top outcomes · ${top}.` :
    result.skipReason ?? "Compiled without sampling."
  const checks = stats?.replayed ? "Seeded replay and normalization checks passed." :
    engine === "stim" && mode === "verify" && result.noiseKey ? "Noisy Stim counts matched on seeded replay." :
    result.support ? "Tableau confirmed the observed outcomes are allowed." : ""
  const events = dynamic && stats ? dynamicEvents(stats) : []
  const dynamics = events.length > 3 ? `Dynamic operations · ${events.length}. See statevector.json for per-step counts.` :
    events.map(e => `${e.label} · ${e.firedShots}/${shots} shots`).join(" · ")
  return {
    mode, tier: engine ? "[SIM]" : "[DRY-RUN]", receipt: files["receipt.json"],
    text: [`${compiler} · ${qubits} qubits · ${operations} operations. Artifact hashes verified.`, sampling, dynamics,
      checks, `Source ${sourceSha256.slice(0, 12)} · Receipt ${receiptSha256.slice(0, 12)}`].filter(Boolean).join("\n"),
  }
}

function DynamicSteps({ stats }: { stats: NonNullable<NativeResult["stats"]> }) {
  const events = dynamicEvents(stats)
  if (!events.length) return null
  return <details className={styles.details} data-testid="native-dynamic-steps" open={events.length <= 4}>
    <summary>Dynamic operations · {events.length}</summary>
    <p>Shots in which each operation ran, in circuit order.</p>
    <ul className={styles.events}>
      {events.slice(0, 64).map(({ step, label, firedShots }) => <li key={step + label}>
        <span>Step {step + 1} · {label}</span>
        <b>{firedShots.toLocaleString()} {firedShots === 1 ? "shot" : "shots"}</b>
      </li>)}
    </ul>
    {events.length > 64 && <p>Showing the first 64 steps. Download statevector.json for all operations.</p>}
  </details>
}

function SweepResults({ sweep }: { sweep: Sweep }) {
  const { logical, shotsPerPoint, model } = sweep
  const [beforeReadout, setBeforeReadout] = useState(false)
  const points = beforeReadout ? sweep.points.map(row => ({
    p: row.p, failures: row.preReadoutFailures, rate: row.preReadoutRate, ci: row.preReadoutCi,
  })) : sweep.points
  // A log x-axis spaces the seven physical rates evenly. A linear y-axis
  // preserves zero failures and the upper bounds of their Wilson intervals.
  const ceiling = Math.ceil(Math.max(0.1, ...sweep.points.map(row => Math.max(row.ci[1], row.preReadoutCi[1]))) * 10) / 10
  const x = (p: number) => 52 + (Math.log10(p) + 3) * 183
  const y = (rate: number) => 162 - rate / ceiling * 140
  const reference = Array.from({length: 61}, (_, i) => 10 ** (-3 + i / 30))
  return <div data-testid="native-sweep-results" className={styles.sweep}>
    <h3>Logical error rate · {modelNames[model]}</h3>
    <p>Each point uses {shotsPerPoint.toLocaleString()} shots. A failure means the final value in slot {logical.slot} differs from {logical.expected}.</p>
    <div role="group" aria-label="Readout comparison" className={styles.options}>
      <button type="button" aria-pressed={!beforeReadout} onClick={() => setBeforeReadout(false)}>Observed</button>
      <button type="button" aria-pressed={beforeReadout} onClick={() => setBeforeReadout(true)}>Before final readout</button>
    </div>
    <p aria-live="polite">{beforeReadout
      ? "This control excludes the selected bit’s final readout error. Earlier readout errors still affect feed-forward."
      : "Observed errors include noise in both feed-forward and the final readout."}</p>
    <figure>
      <svg viewBox="0 0 452 202" role="img" aria-label="Logical error vs physical 2Q error, with 95% Wilson intervals. Exact values follow."
        data-testid="native-sweep-chart">
        {[0, ceiling / 2, ceiling].map(rate => <g key={rate}>
          <line x1="52" x2="418" y1={y(rate)} y2={y(rate)} stroke="var(--divider)" />
          <text x="43" y={y(rate) + 5} textAnchor="end">{percent(rate)}</text>
        </g>)}
        {[0.001, 0.01, 0.1].map(p => <text key={p} x={x(p)} y="189" textAnchor="middle">{percent(p)}</text>)}
        <polyline fill="none" stroke="var(--muted-foreground)" strokeWidth="2" strokeDasharray="5 4"
          points={reference.map(p => x(p) + "," + y(p)).join(" ")} />
        <g stroke="var(--primary)" strokeWidth="2">
          <polyline fill="none" points={points.map(row => x(row.p) + "," + y(row.rate)).join(" ")} />
          {points.map(row => <g key={row.p} transform={`translate(${x(row.p)} 0)`}>
            <title>{percent(row.p)} physical → {percent(row.rate)} logical</title>
            <path d={`M-5 ${y(row.ci[0])}h10 M0 ${y(row.ci[0])}V${y(row.ci[1])} M-5 ${y(row.ci[1])}h10`} />
            <circle cx="0" cy={y(row.rate)} r="4" fill="var(--card)" />
          </g>)}
        </g>
      </svg>
      <figcaption>Logical error vs physical 2Q error (log scale). Bars show 95% Wilson intervals. The dashed line marks break-even (pₗ = p).</figcaption>
    </figure>
    <table>
      <caption className="sr-only">Error rates by physical 2Q noise, with 95% Wilson intervals</caption>
      <thead><tr><th scope="col">2Q error</th><th scope="col">Failures</th><th scope="col">Logical</th><th scope="col">95% interval</th></tr></thead>
      <tbody>{points.map(row => <tr key={row.p}>
        <th scope="row">{percent(row.p)}</th><td>{row.failures}</td><td>{percent(row.rate)}</td>
        <td>{percent(row.ci[0])}–<wbr />{percent(row.ci[1])}</td>
      </tr>)}</tbody>
    </table>
    <p>One circuit and readout cannot establish a code threshold. Both series are included in the downloads.</p>
  </div>
}

function Results({ result, example }: { result: NativeResult; example: boolean }) {
  const rows = ranked(result)
  const memory = result.refinement ?? result.distance
  const preview = ["refinement.csv", "refinement.json", "pilot.csv", "distance.csv", "distance.json", "circuits.json", "sweep.csv", "sweep.json", "circuit.ll",
    "circuit.stim", "circuit.qasm", "circuit.ir.json", "statevector.json", "manifest.json", "receipt.json"].filter(name => name in result.files)
  const [selected, setSelected] = useState(preview[0])
  return <section data-testid="native-result" className={styles.output}>
    {example && <strong className={styles.exampleLabel} data-testid="native-refine-example-label">
      Precomputed example · seed 42 · no new run
    </strong>}
    <div role="status" className={styles.success}>
      <CheckCircle2 size={19} aria-hidden />
      <div>
        {memory ? <>
          <h3>Stim · {modelNames[memory.model]} · Repetition memory</h3>
          <p>{result.shots.toLocaleString()} shots · seed {result.seed} · Artifact hashes verified</p>
        </> : <>
          <h3>{result.mode === "adaptive" ? "Adaptive QIR 2.0 exported" :
            result.workbenchIR ? (result.dynamic ? "Dynamic circuit compiled" : "Circuit compiled") : "QIR 2.0 verified"}</h3>
          <p>{result.workbenchIR ? "Workbench IR and OpenQASM 3" : "LLVM bitcode"} · {result.qubits} qubits · {result.operations} operations · Artifact hashes verified</p>
        </>}
      </div>
      <code>{result.engine ? "[SIM]" : "[DRY-RUN]"}</code>
    </div>
    {result.support && <p>Tableau checked {result.support.checkedOutcomes} distinct outcome{result.support.checkedOutcomes !== 1 && "s"} · {result.support.randomBits} random bit{result.support.randomBits !== 1 && "s"}.
      This checks which outcomes are allowed, independently of their frequencies.</p>}
    {result.stats?.replayed && <p data-testid="native-replay">
      Replay with seed {result.seed} matched the counts for {result.stats.checkedOutcomes} distinct outcome{result.stats.checkedOutcomes !== 1 && "s"}. State normalization passed.
    </p>}
    {result.mode === "verify" && result.engine === "stim" && result.noiseKey && <p data-testid="native-replay">
      Replay with seed {result.seed} matched the noisy Stim counts.
    </p>}
    {result.refinement ? <RefinementResults report={result.refinement} /> :
    result.distance ? <DistanceResults report={result.distance} /> :
    result.sweep ? <SweepResults sweep={result.sweep} /> :
    result.engine && result.counts ? <>
      <h3>{simulators[result.engine]} measurements</h3>
      <p>{modelNames[result.noiseKey ?? "ideal"]} · {result.shots.toLocaleString()} shots · seed {result.seed} · final classical bits [{result.slots.join(", ")}] from left to right</p>
      {result.noiseKey && <NoiseRates preset={result.noiseKey} />}
      <ol className={styles.counts} data-testid="native-counts">
        {rows.slice(0, 16).map(([key, n]) => <li key={key}>
          <code>{key}</code>
          <span aria-hidden><i style={{ width: n / result.shots * 100 + "%" }} /></span>
          <b>{n}</b><small>{(n / result.shots * 100).toFixed(2)}%</small>
        </li>)}
      </ol>
      {rows.length > 16 && <p>Showing 16 of {rows.length} outcomes. Download counts.json for the complete histogram.</p>}
    </> : <p>{result.skipReason ?? "Compiled without sampling."}</p>}
    {result.dynamic && result.stats && <DynamicSteps stats={result.stats} />}
    <details className={styles.details}>
      <summary>{memory ? "Inspect simulation files" : "Inspect compiler outputs"}</summary>
      <select aria-label="Preview artifact" value={selected} onChange={e => setSelected(e.target.value)}>
        {preview.map(name => <option key={name}>{name}</option>)}
      </select>
      <pre tabIndex={0}>{result.files[selected].slice(0, 16384)}</pre>
      {result.files[selected].length > 16384 && <p>Preview truncated. The download contains the full artifact.</p>}
    </details>
    <h3>Download artifacts</h3>
    <div className={styles.files}>
      {Object.entries(result.files).map(([name, contents]) =>
        <button type="button" key={name} data-testid={"native-artifact-" + name} onClick={() => download(name, contents)}>
          <Download size={14} aria-hidden />{name}
        </button>)}
    </div>
    <p>Receipt SHA-256 <code>{result.receiptSha256}</code></p>
    {!memory && <p>Source SHA-256 <code>{result.sourceSha256}</code></p>}
  </section>
}

export default function NativeCompilerDialog({ request, dismiss }: { request: ReviewRequest; dismiss(): void }) {
  const { source, compiled, filename, seed, onResult } = request
  const [refineShots, setRefineShots] = useState<number>(REFINE_SHOTS[0])
  const [pointShots, setPointShots] = useState(request.shots)
  const [mode, setMode] = useState<NativeMode>(request.mode)
  const [selectedNoise, setNoise] = useState<NoiseKey>(request.noiseKey)
  const [slot, setSlot] = useState("")
  const [expected, setExpected] = useState("")
  const [busy, setBusy] = useState(false)
  const [example, setExample] = useState(false)
  const [result, setResult] = useState<NativeResult | null>(null)
  const [error, setError] = useState("")
  const dialog = useRef<HTMLDialogElement>(null)
  const active = useRef<AbortController | null>(null)
  const plan = compiled?.ok && !compiled.schedule ? circuitPlan(compiled) : null
  const adaptive = mode === "adaptive"
  const sweep = mode === "sweep"
  const distance = mode === "distance"
  const refine = mode === "refine"
  const remaining = useRefinementBalance(refine)
  const quotaBlocked = refine && (remaining === undefined || (remaining !== null && remaining < refineBudget(refineShots).total))
  const memory = distance || refine
  const shots = refine ? refineShots : distance ? pointShots : request.shots
  const noisy = mode === "noisy"
  const noise = (noisy || memory) && selectedNoise === "ideal" ? "heron" : selectedNoise
  const sampling = memory ? "stim" : mode !== "compile" && !adaptive && plan?.slots.length
    ? sweep ? "statevector" : plan.simulator : null
  const preset = sampling && noise !== "ideal" ? noise : undefined
  const labels = sweep ? slotLabels(compiled) : null
  const grid = sweep && preset ? sweepGrid(preset, seed) : []
  const logical = sweep && slot !== "" && expected !== "" ? { slot: Number(slot), expected: Number(expected) as 0 | 1 } : undefined
  let adaptiveError = ""
  if (compiled && plan && adaptive) {
    try { adaptiveMap(compiled) } catch (e) {
      adaptiveError = e instanceof Error ? e.message : "Cannot export this circuit to adaptive QIR."
    }
  }
  const blocked = memory ? "" : !source.trim() ? "Open a circuit in the Workbench first."
    : privateText.test(source) ? "Remove credentials from the source before compiling."
    : compiled?.schedule ? "This compiler cannot preserve explicit timing schedules."
    : !plan ? compiled?.diagnostics.find(d => d.severity === "error")?.message ?? "Check the source before compiling."
    : noisy && plan.simulator !== "stim" ? "Noisy Stim needs a static Clifford circuit with final measurements. Choose Simulate to use statevector."
    : noisy && !sampling ? "Add a final measurement to sample with Stim."
    : sweep && !sampling ? "Measure a decoded output bit to run a sweep."
    : sampling === "statevector" && compiled && compiled.numQubits > MAX_QUBITS
      ? `This circuit has ${compiled.numQubits} qubits. Statevector supports up to ${MAX_QUBITS}. Choose Compile to export without sampling.` : adaptiveError
  const incomplete = sweep && (!preset || !logical)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => {
      active.current?.abort()
      el.close()
    }
  }, [])

  async function run(showExample = false) {
    if (blocked || incomplete || active.current || (!showExample && quotaBlocked)) return
    const job = new AbortController()
    active.current = job
    setBusy(true)
    setExample(showExample)
    setError("")
    try {
      if (showExample) {
        if (!refine || !preset) return
        const response = await refinementExample(preset)
        if (!job.signal.aborted) setResult(response)
        return
      }
      const response = await runNativeCircuit(memory ? "" : source, mode, shots, seed, job.signal, {
        ...(preset && { noiseKey: preset }), ...(logical && { logical }),
      })
      if (job.signal.aborted) return
      setResult(response)
      onResult?.(summarize(response))
    } catch (e) {
      if (!job.signal.aborted) {
        setError(showExample ? "Unable to load and verify the example. No sweep was run." :
          e instanceof Error ? e.message : "The compiler could not verify this circuit.")
      }
    } finally {
      active.current = null
      if (!job.signal.aborted) setBusy(false)
    }
  }

  return <dialog ref={dialog} className={styles.dialog} aria-label="HORUS native compiler" data-testid="native-review"
    onKeyDown={e => e.stopPropagation()} onCancel={dismiss}>
    <header>
      <Cpu size={20} aria-hidden />
      <div><h2>{refine ? "Adaptive QEC threshold" : distance ? "QEC distance sweep" : "Circuit compiler"}</h2>
        <p>{memory ? "Generated repetition codes" : "Workbench · " + filename}</p>
      </div>
      <button type="button" data-testid="native-close" aria-label="Close compiler" onClick={dismiss}><X size={18} /></button>
    </header>
    {result ? <Results result={result} example={example} /> :
      <article>
        <div role="group" aria-label="Compiler action" className={styles.options + " " + styles.actions}>
          {(Object.keys(actions) as NativeMode[]).map(key =>
            <button key={key} type="button" aria-pressed={mode === key} disabled={busy}
              onClick={() => { setMode(key); setError("") }}>{actions[key][0]}</button>)}
        </div>
        <p>{actions[mode][1]}</p>
        {sampling && !(noisy && blocked) && <div className={styles.setup}>
          <label>Noise model
            <select data-testid={memory || sweep ? "native-" + mode + "-noise" : "native-noise"} value={noise} disabled={busy}
              onChange={e => { setNoise(e.target.value as NoiseKey); setError("") }}>
              {!memory && !noisy && <option value="ideal" disabled={sweep}>{sweep ? "Choose model" : "Ideal"}</option>}
              <option value="heron">Heron r2</option>
              <option value="qccd">QCCD</option>
            </select>
          </label>
          {refine && <label>Fresh shots per point
            <select data-testid="native-refine-shots" value={refineShots} disabled={busy}
              onChange={e => { setRefineShots(Number(e.target.value)); setError("") }}>
              {REFINE_SHOTS.map(n => <option key={n} value={n}>{n.toLocaleString("en-US")}{n < 128 ? " · Preview" : ""}</option>)}
            </select>
          </label>}
          {distance && <label>Shots per point
            <select data-testid="native-distance-shots" value={pointShots} disabled={busy}
              onChange={e => { setPointShots(Number(e.target.value)); setError("") }}>
              {[16,32,64,128,256,512,1024,2048,4096].map(n => <option key={n} value={n}>{n.toLocaleString()}</option>)}
            </select>
          </label>}
          {sweep && <>
            <label>Decoded bit
              <select data-testid="native-logical-slot" value={slot} disabled={busy}
                onChange={e => { setSlot(e.target.value); setError("") }}>
                <option value="" disabled>Choose slot</option>
                {plan?.slots.map(bit => <option key={bit} value={bit}>{labels?.get(bit)} · slot {bit}</option>)}
              </select>
            </label>
            <label>Expected value
              <select data-testid="native-expected-bit" value={expected} disabled={busy}
                onChange={e => { setExpected(e.target.value); setError("") }}>
                <option value="" disabled>Choose bit</option>
                <option value="0">0</option>
                <option value="1">1</option>
              </select>
            </label>
            <p>Choose the final decoded logical bit. Every mismatch counts as a failure. Syndrome and other bits are ignored.</p>
          </>}
          {!sweep && <p>Workbench setting · {modelNames[request.noiseKey]}. Changes here apply only to this run.</p>}
        </div>}
        {refine && preset ? <RefinementPlan model={modelNames[preset]} shots={shots} seed={seed} remaining={remaining} /> :
        distance && preset ? <div className={styles.plan} role="status" data-testid="native-route">
          <div className={styles.route}>
            <span>Stim · {modelNames[preset]}</span>
            <span>d = {DISTANCES.join(", ")}</span>
            <span>Up to 17 qubits</span>
          </div>
          <p>Each code stores a logical 1. A Viterbi decoder estimates the original bit from d rounds of noisy parity checks and the final data readout.</p>
          <p>2Q noise settings · {DISTANCE_GRID.map(percent).join(", ")}. Each CX wire uses half the setting.
            {" "}Preparation error is the setting divided by {preset === "heron" ? 6 : 5}. Readout error is twice the setting and resets are ideal.</p>
          {shots < 256 && <p>Small sample size. Expect wide intervals and unstable crossing estimates.</p>}
          <strong>{DISTANCE_POINTS} × {shots.toLocaleString()} shots · {(DISTANCE_POINTS * shots).toLocaleString()} total · seed {seed}</strong>
        </div> : plan && !(noisy && blocked) && <div className={styles.plan} role="status" data-testid="native-route">
          <div className={styles.route}>
            <span>{adaptive ? "Rust · QIR 2.0 Adaptive" : plan.workbenchIR ? "Workbench IR" : "Rust · QIR 2.0 Base"}</span>
            {!adaptive && plan.workbenchIR && <span>OpenQASM 3</span>}
            {sampling && <span>{simulators[sampling]}{preset ? " · " + modelNames[preset] : sweep ? "" : " · ideal"}</span>}
          </div>
          {adaptive && <p>Verify LLVM structure and export .ll and .bc files. No sampling, noise or hardware execution.</p>}
          {mode === "compile" && plan.workbenchIR && plan.dynamic && <p>Choose Adaptive QIR to also export dynamic LLVM bitcode.</p>}
          {preset && <NoiseRates preset={preset} />}
          {!!grid.length && <p>2Q error varies from {percent(grid[0].p)} to {percent(grid[grid.length - 1].p)} on a logarithmic grid.
            {" "}1Q and readout errors scale proportionally. {grid.length} × {shots.toLocaleString()} shots · {(grid.length * shots).toLocaleString()} total · seed {seed}.</p>}
          {sampling && !sweep && <p>{shots.toLocaleString()} shots · seed {seed}.</p>}
          {sampling && mode === "verify" && <p>{sampling === "statevector"
            ? "Verification repeats the run with this seed and checks state normalization."
            : preset ? "Verification repeats the noisy Stim simulation with the same seed and compares counts."
            : "Verification checks observed outcomes against a stabilizer tableau."}</p>}
          {(mode === "simulate" || mode === "verify") && !sampling && <p>Add an explicit measurement to collect shots. This run will only compile.</p>}
        </div>}
        {refine && <div className={styles.example}>
          <button type="button" data-testid="native-refine-example" disabled={busy} onClick={() => run(true)}>
            {busy && example ? "Loading example…" : "View 16,384-shot example"}
          </button>
          <p>Precomputed [SIM] · seed 42 · no quota used</p>
        </div>}
        {memory ? <p>Only the preset, shots and seed go to Quantum Agent Lab. The editor stays private. No inference or hardware jobs.</p> : <>
          <details className={styles.details}>
            <summary>Review source · {source.length.toLocaleString()} characters</summary>
            <pre tabIndex={0}>{source}</pre>
          </details>
          <p>Send the full Workbench buffer and run settings to Quantum Agent Lab. No chat, terminal output, model inference or hardware jobs.</p>
        </>}
        {(blocked || error) && <p className={styles.error} role="alert" data-testid="native-error">{blocked || error}</p>}
      </article>}
    <footer>
      {result ? example ?
        <button type="button" className={styles.primary} onClick={() => { setResult(null); setExample(false) }}>Back to review</button> :
        <button type="button" className={styles.primary} onClick={dismiss}>Done</button> : <>
        <button type="button" onClick={dismiss}>Cancel</button>
        <button type="button" className={styles.primary} data-testid="native-confirm" disabled={!!blocked || incomplete || busy || quotaBlocked} onClick={() => run()}>
          {busy && !example ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : <Play size={16} aria-hidden />}
          {busy && !example ? "Running…" : sweep || memory ? "Run sweep" : adaptive ? "Export adaptive QIR" :
            noisy ? "Run noisy Stim" : actions[mode][0] + " circuit"}
        </button>
      </>}
    </footer>
  </dialog>
}
