"use client"

import { useEffect, useRef, useState } from "react"
import { CheckCircle2, Cpu, Download, LoaderCircle, Play, X } from "lucide-react"
import { runNativeCircuit, type NativeResult } from "@/lib/horus/native-client"
import { circuitPlan } from "@/lib/horus/native-routing"
import { MAX_QUBITS } from "@/lib/quantum/engine"
import { privateText } from "@/lib/terminal-lab/research"
import type { NativeMode, NativeTurn, ReviewRequest } from "./native-compiler"
import styles from "./native-compiler.module.css"

const actions = {
  compile: ["Compile", "Generate circuit files without taking shots."],
  simulate: ["Simulate", "Compile the circuit and sample its measured bits."],
  verify: ["Verify", "Check the compiled files and verify the simulation results."],
} as const

const simulators = { stim: "Stim", statevector: "Statevector" } as const

function download(name: string, data: string) {
  const content = name === "circuit.bc" ? Uint8Array.from(atob(data), char => char.charCodeAt(0)) : data
  const type = name === "circuit.bc" ? "application/octet-stream" : name.endsWith(".json") ? "application/json" : "text/plain;charset=utf-8"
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
  const compiler = result.workbenchIR ? (dynamic ? "Dynamic Workbench IR → OpenQASM 3" : "Workbench IR → OpenQASM 3") : "Rust → QIR 2.0"
  const sampling = engine ? `${simulators[engine]} · ${shots} ideal shots · seed ${seed}. Top outcomes · ${top}.` :
    result.skipReason ?? "Compiled without sampling."
  const checks = stats?.replayed ? "Seeded replay and normalization checks passed." :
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

function Results({ result }: { result: NativeResult }) {
  const rows = ranked(result)
  const preview = ["circuit.ll", "circuit.stim", "circuit.qasm", "circuit.ir.json", "statevector.json", "manifest.json", "receipt.json"].filter(name => name in result.files)
  const [selected, setSelected] = useState(preview[0])
  return <section data-testid="native-result" className={styles.output}>
    <div role="status" className={styles.success}>
      <CheckCircle2 size={19} aria-hidden />
      <div>
        <h3>{result.workbenchIR ? (result.dynamic ? "Dynamic circuit compiled" : "Circuit compiled") : "QIR 2.0 verified"}</h3>
        <p>{result.workbenchIR ? "Workbench IR and OpenQASM 3" : "LLVM bitcode"} · {result.qubits} qubits · {result.operations} operations · Artifact hashes verified</p>
      </div>
      <code>{result.counts ? "[SIM]" : "[DRY-RUN]"}</code>
    </div>
    {result.support && <p>Tableau checked {result.support.checkedOutcomes} distinct outcome{result.support.checkedOutcomes !== 1 && "s"} · {result.support.randomBits} random bit{result.support.randomBits !== 1 && "s"}.
      This checks which outcomes are allowed, independently of their frequencies.</p>}
    {result.stats?.replayed && <p data-testid="native-replay">
      Replay with seed {result.seed} matched the counts for {result.stats.checkedOutcomes} distinct outcome{result.stats.checkedOutcomes !== 1 && "s"}. State normalization passed.
    </p>}
    {result.engine && result.counts ? <>
      <h3>{simulators[result.engine]} measurements</h3>
      <p>Ideal · {result.shots.toLocaleString()} shots · seed {result.seed} · final classical bits [{result.slots.join(", ")}] from left to right</p>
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
      <summary>Inspect compiler outputs</summary>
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
    <p>Source SHA-256 <code>{result.sourceSha256}</code></p>
  </section>
}

export default function NativeCompilerDialog({ request, dismiss }: { request: ReviewRequest; dismiss(): void }) {
  const { source, compiled, filename, shots, seed, onResult } = request
  const [mode, setMode] = useState<NativeMode>(request.mode)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<NativeResult | null>(null)
  const [error, setError] = useState("")
  const dialog = useRef<HTMLDialogElement>(null)
  const active = useRef<AbortController | null>(null)
  const plan = compiled?.ok && !compiled.schedule ? circuitPlan(compiled) : null
  const sampling = mode !== "compile" && plan && plan.slots.length > 0 ? plan.simulator : null
  const blocked = !source.trim() ? "Open a circuit in the Workbench first."
    : privateText.test(source) ? "Remove credentials from the source before compiling."
    : sampling === "statevector" && compiled && compiled.numQubits > MAX_QUBITS
      ? `This circuit has ${compiled.numQubits} qubits. Statevector supports up to ${MAX_QUBITS}. Choose Compile to export without sampling.` : ""
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => {
      active.current?.abort()
      el.close()
    }
  }, [])

  async function run() {
    if (blocked || active.current) return
    const job = new AbortController()
    active.current = job
    setBusy(true)
    setError("")
    try {
      const response = await runNativeCircuit(source, mode, shots, seed, job.signal)
      if (job.signal.aborted) return
      setResult(response)
      onResult?.(summarize(response))
    } catch (e) {
      if (!job.signal.aborted) setError(e instanceof Error ? e.message : "The compiler could not verify this circuit.")
    } finally {
      active.current = null
      if (!job.signal.aborted) setBusy(false)
    }
  }

  return <dialog ref={dialog} className={styles.dialog} aria-label="HORUS native compiler" data-testid="native-review"
    onKeyDown={e => e.stopPropagation()} onCancel={dismiss}>
    <header>
      <Cpu size={20} aria-hidden />
      <div><h2>Circuit compiler</h2><p>Workbench · {filename}</p></div>
      <button type="button" data-testid="native-close" aria-label="Close compiler" onClick={dismiss}><X size={18} /></button>
    </header>
    {result ? <Results result={result} /> :
      <article>
        <div role="group" aria-label="Compiler action" className={styles.options}>
          {(Object.keys(actions) as NativeMode[]).map(key =>
            <button key={key} type="button" aria-pressed={mode === key} disabled={busy}
              onClick={() => { setMode(key); setError("") }}>{actions[key][0]}</button>)}
        </div>
        <p>{actions[mode][1]}</p>
        {plan && <div className={styles.plan} role="status" data-testid="native-route">
          <div className={styles.route}>
            <span>{plan.workbenchIR ? "Workbench IR" : "Rust · QIR 2.0 Base"}</span>
            {plan.workbenchIR && <span>OpenQASM 3</span>}
            {sampling && <span>{simulators[sampling]} · ideal</span>}
          </div>
          {plan.workbenchIR && <p>{plan.dynamic
            ? "OpenQASM 3 preserves the order of measurements and classical operations. This circuit falls outside the static QIR profile."
            : "OpenQASM 3 preserves the phase gate, which the QIR exporter does not support."}</p>}
          {sampling && <p>{shots.toLocaleString()} shots · seed {seed}. Browser noise settings do not apply.</p>}
          {sampling && mode === "verify" && <p>{sampling === "statevector"
            ? "Verification repeats the run with this seed and checks state normalization."
            : "Verification checks observed outcomes against a stabilizer tableau."}</p>}
          {mode !== "compile" && !sampling && <p>Add an explicit measurement to collect shots. This run will only compile.</p>}
        </div>}
        <details className={styles.details}>
          <summary>Review source · {source.length.toLocaleString()} characters</summary>
          <pre tabIndex={0}>{source}</pre>
        </details>
        <p>Send the full Workbench buffer and run settings to Quantum Agent Lab. No chat, terminal output, model inference or hardware jobs.</p>
        {(blocked || error) && <p className={styles.error} role="alert" data-testid="native-error">{blocked || error}</p>}
      </article>}
    <footer>
      {result ? <button type="button" className={styles.primary} onClick={dismiss}>Done</button> : <>
        <button type="button" onClick={dismiss}>Cancel</button>
        <button type="button" className={styles.primary} data-testid="native-confirm" disabled={!!blocked || busy} onClick={run}>
          {busy ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : <Play size={16} aria-hidden />}
          {busy ? "Running…" : actions[mode][0] + " circuit"}
        </button>
      </>}
    </footer>
  </dialog>
}
