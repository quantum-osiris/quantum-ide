"use client"

import { useEffect, useRef, useState } from "react"
import { CheckCircle2, Cpu, Download, LoaderCircle, Play, X } from "lucide-react"
import { runNativeCircuit, type NativeResult } from "@/lib/horus/native-client"
import { privateText } from "@/lib/terminal-lab/research"
import type { NativeMode, NativeTurn, ReviewRequest } from "./native-compiler"
import styles from "./native-compiler.module.css"

const actions = {
  compile: ["Compile", "Lower the circuit in Rust and assemble verified QIR 2.0 bitcode without sampling."],
  simulate: ["Simulate", "Compile to QIR and sample the corresponding Clifford circuit with Stim."],
  verify: ["Verify", "Check QIR bitcode and artifact hashes. Sample with Stim when the circuit is eligible."],
} as const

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

function summarize(result: NativeResult): NativeTurn {
  const { mode, counts, operations, qubits, shots, seed, sourceSha256, receiptSha256, files } = result
  const top = ranked(result).slice(0, 4).map(([key, value]) => key + " × " + value).join(", ")
  const sampling = counts ? `Stim · ${shots} ideal shots · seed ${seed}. Top results: ${top}.` :
    result.skipReason ? "Stim skipped. " + result.skipReason : "No samples requested."
  return {
    mode, tier: counts ? "[SIM]" : "[DRY-RUN]", receipt: files["receipt.json"],
    text: `Rust → QIR 2.0 · ${qubits} qubits · ${operations} operations. LLVM bitcode and artifact hashes verified.\n${sampling}\nSource ${sourceSha256.slice(0, 12)} · Receipt ${receiptSha256.slice(0, 12)}`,
  }
}

function Results({ result }: { result: NativeResult }) {
  const rows = ranked(result)
  const preview = ["circuit.ll", "circuit.stim", "circuit.qasm", "manifest.json", "receipt.json"].filter(name => name in result.files)
  const [selected, setSelected] = useState(preview[0])
  return <section data-testid="native-result" className={styles.output}>
    <div role="status" className={styles.success}>
      <CheckCircle2 size={19} aria-hidden />
      <div>
        <h3>QIR 2.0 verified</h3>
        <p>LLVM bitcode and artifact hashes passed · {result.qubits} qubits · {result.operations} operations</p>
      </div>
      <code>{result.counts ? "[SIM]" : "[DRY-RUN]"}</code>
    </div>
    {result.support && <p>Tableau checked {result.support.checkedOutcomes} distinct outcome{result.support.checkedOutcomes !== 1 && "s"} · {result.support.randomBits} random bit{result.support.randomBits !== 1 && "s"}.
      This checks which outcomes are allowed, independently of their frequencies.</p>}
    {result.counts ? <>
      <h3>Stim measurements</h3>
      <p>Ideal · {result.shots.toLocaleString()} shots · seed {result.seed} · measured bits [{result.slots.join(", ")}] from left to right</p>
      <ol className={styles.counts} data-testid="native-counts">
        {rows.slice(0, 16).map(([key, n]) => <li key={key}>
          <code>{key}</code>
          <span aria-hidden><i style={{ width: n / result.shots * 100 + "%" }} /></span>
          <b>{n}</b><small>{(n / result.shots * 100).toFixed(2)}%</small>
        </li>)}
      </ol>
      {rows.length > 16 && <p>Showing 16 of {rows.length} outcomes. Download counts.json for the complete histogram.</p>}
    </> : <p>{result.skipReason ? "Stim skipped. " + result.skipReason : "Compiled without sampling."}</p>}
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
  const { source, filename, shots, seed, onResult } = request
  const [mode, setMode] = useState<NativeMode>(request.mode)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<NativeResult | null>(null)
  const [error, setError] = useState("")
  const dialog = useRef<HTMLDialogElement>(null)
  const active = useRef<AbortController | null>(null)
  const blocked = !source.trim() ? "Open a circuit in the Workbench first."
    : privateText.test(source) ? "Remove credentials from the source before compiling." : ""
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
      <div><h2>Rust compiler</h2><p>Workbench · {filename}</p></div>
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
        <div className={styles.route}>
          <span>Rust lowering</span><span>QIR 2.0 Base</span>{mode !== "compile" && <span>Stim · ideal</span>}
        </div>
        {mode !== "compile" && <p>{shots.toLocaleString()} shots · seed {seed}. Stim requires Clifford gates and final measurements. Browser noise settings do not apply.</p>}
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
