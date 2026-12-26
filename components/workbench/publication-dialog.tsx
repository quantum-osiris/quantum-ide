"use client"

import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { ArrowLeftRight, Download, FileCode2, FileImage, History, PackageCheck, X } from "lucide-react"
import { listHistory, readRevision, type HistoryPage, type HistoryRow, type Scope } from "@/lib/horus/studio-history"
import { circuitFile } from "@/lib/horus/studio-project"
import { compileLocalSource, type SimulationResult } from "@/lib/quantum/engine"
import { runSimulationJob } from "@/lib/quantum/sim-client"
import { circuitQuantikz, circuitSvg } from "@/lib/quantum/publication-diagram"
import { buildReplicationCapsule } from "@/lib/quantum/replication-capsule"
import { compareBenchmarks } from "@/lib/quantum/benchmark-comparator"
import { NOISE_OPTIONS } from "./workbench-catalog"
import type { PublicationProps } from "./publication-tools"
import styles from "./publication.module.css"

type Noise = PublicationProps["noiseKey"]
type Choice = { name: string; source: string }
const profiles = { ideal:"Ideal", heron:"Heron r2 noise", qccd:"QCCD noise" }
const pct = (p: number) => (p * 100).toFixed(2) + "%"
const delta = (n: number) => n > 0 ? "+" + n : String(n)

function download(name: string, content: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([content], {type}))
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

function errorText(e: unknown) {
  return e instanceof Error ? e.message : "Action failed. Try again."
}

function ExportPanel({source, filename, result, shots, seed, noiseKey, mode}: PublicationProps) {
  const [creator, setCreator] = useState("Quantum Agent Lab")
  const [digest, setDigest] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const task = useRef<AbortController | null>(null)
  useEffect(() => () => task.current?.abort(), [])
  const prefix = filename.replace(/\.(dna|qasm)$/i, "").replace(/[^A-Za-z0-9_.-]/g,"_") || "circuit"
  async function save(type: "svg" | "tex" | "zip") {
    const abort = new AbortController()
    task.current = abort
    setError("")
    try {
      const compiled = compileLocalSource(source)
      if (!compiled.ok) throw Error(compiled.diagnostics[0]?.message || "Resolve compiler errors before export.")
      if (type === "svg") return download(prefix + ".svg", circuitSvg(compiled), "image/svg+xml;charset=utf-8")
      if (type === "tex") return download(prefix + ".tex", circuitQuantikz(compiled), "application/x-tex;charset=utf-8")
      setBusy(true)
      setDigest("")
      const sim = result?.ok && result.compile.sourceSha256 === compiled.sourceSha256 ? result :
        (await runSimulationJob({kind:"simulate", source, noise:NOISE_OPTIONS[noiseKey].config, seed, shots, mode:mode ?? "auto"},
          {signal:abort.signal, allowUiThreadFallback:false})).result
      if (!sim.ok) throw Error(sim.scientificNote)
      const capsule = await buildReplicationCapsule(source, sim, creator)
      if (abort.signal.aborted) return
      download(prefix + ".qal.zip", capsule.archive.buffer, "application/zip")
      setDigest(capsule.digest)
    } catch (err) {
      if (!abort.signal.aborted) setError(errorText(err))
    } finally {
      if (!abort.signal.aborted) setBusy(false)
    }
  }
  return <>
    <section>
      <h3>Publication figures</h3>
      <p>Logical gates from the editor. Timing is omitted and angles are rounded for display.</p>
      <div className={styles.pair}>
        <button type="button" disabled={busy} onClick={() => save("svg")}><FileImage size={16}/>Circuit SVG</button>
        <button type="button" disabled={busy} onClick={() => save("tex")}><FileCode2 size={16}/>LaTeX · quantikz</button>
      </div>
    </section>
    <section>
      <h3>Replication capsule</h3>
      <p>Includes your full source, lowered and optimized QASM, figures, counts CSV, citation, Zenodo draft and a signed SHA-256 Merkle receipt.</p>
      <label>Author or organization
        <input value={creator} onChange={e => { setCreator(e.target.value); setDigest("") }} disabled={busy} maxLength={120} />
      </label>
      <button type="button" className={styles.primary} disabled={busy || !creator.trim()} onClick={() => save("zip")}>
        <PackageCheck size={16}/>{busy ? "Preparing capsule…" : "Download signed .qal.zip"}
      </button>
      <p>Uses the current simulation or reruns locally. A one-time Ed25519 key signs the files. Author identity is unverified. Nothing is published.</p>
      {digest && <div role="status" className={styles.digest}>Save this receipt SHA-256 separately for verification.<code>{digest}</code></div>}
    </section>
    {error && <p role="alert">{error}</p>}
  </>
}

function RevisionPicker({ scope, onPick, dismiss }: { scope: Scope; onPick: (item: Choice) => void; dismiss: () => void }) {
  const [page, setPage] = useState<HistoryPage>()
  const [files, setFiles] = useState<Choice[]>()
  const [loading, setLoading] = useState(false)
  const [error,setError] = useState("")
  async function read(id?: string, more?: HistoryPage, row?: HistoryRow) {
    setLoading(true)
    setError("")
    try {
      if (page && row) {
        const {project} = await readRevision(page, row)
        const choices = Object.keys(project.files).filter(circuitFile).map(file => ({
          name: `${row.title} · r${row.revision} · ${file}`, source: project.files[file],
        }))
        if (!choices.length) throw Error("This revision has no circuit files.")
        if (choices.length === 1) onPick(choices[0])
        else setFiles(choices)
      } else {
        setFiles(undefined)
        setPage(await listHistory("workspace", scope, id, more))
      }
    } catch (e) { setError(errorText(e)) }
    finally { setLoading(false) }
  }
  return <div className={styles.picker}>
    <div className={styles.row}>
      <strong>{files ? "Select file" : page?.id ? "Select revision" : "Saved projects"}</strong>
      <button type="button" onClick={dismiss}>Cancel</button>
    </div>
    <fieldset disabled={loading}>
      {!page && <button type="button" onClick={() => read()}>Load Neon history</button>}
      {files ? files.map(item => <button key={item.name} type="button" onClick={() => onPick(item)}>{item.name}</button>) :
        page?.rows.map(row => <button type="button" key={row.entrySha256}
          onClick={() => page.id ? read(undefined, undefined, row) : read(row.id)}>
          {row.title} · r{row.revision} · {new Date(row.updatedAt).toLocaleString()}
        </button>)}
      {page && !page.rows.length && <p>No saved revisions yet.</p>}
      {page?.next != null && !files && <button type="button" onClick={() => read(page.id, page)}>Load more</button>}
      {page?.id && <button type="button" onClick={() => files ? setFiles(undefined) : read()}>Back</button>}
    </fieldset>
    {loading && <p role="status">Checking revision history…</p>}
    {error && <p role="alert">{error}</p>}
  </div>
}

function Results({a, b, syndrome}: {a:SimulationResult; b:SimulationResult; syndrome:number[] | undefined}) {
  let report
  try { report = compareBenchmarks(a,b,syndrome) }
  catch (err) { return <p role="alert">{errorText(err)}</p> }
  const wires = report.common.length <= 8 ? report.common.map(q => "q" + q).join(", ") : report.common.length + " qubits"
  return <section aria-label="Benchmark results" data-testid="benchmark-comparison">
    <div className={styles.row}>
      <h3>[SIM] Comparison</h3>
      <span className={styles.tag}>B − A</span>
    </div>
    <dl className={styles.numbers}>
      <div><dt>Hellinger fidelity</dt><dd>{report.hellingerFidelity.toFixed(5)}</dd></div>
      <div><dt>TVD</dt><dd>{report.totalVariation.toFixed(5)}</dd></div>
      <div><dt>Depth Δ</dt><dd>{delta(report.depthDelta)}</dd></div>
      <div><dt>2Q gates Δ</dt><dd>{delta(report.twoQubitDelta)}</dd></div>
    </dl>
    <p>Shared readout on {wires}. The fidelity is the squared overlap of sampled distributions. TVD is total variation distance.</p>
    <div className={styles.outcomes}>
      {report.outcomes.map(({key,left,right}) => <div key={key}>
        <code title={key}>{key}</code>
        <span><i style={{width:pct(left)}}/><i style={{width:pct(right)}}/></span>
        <b>A {pct(left)}</b><b>B {pct(right)}</b>
      </div>)}
    </div>
    <p><strong>Ideal unitary</strong> · {report.ideal}</p>
    <p><strong>Odd parity</strong> · {report.wires.map(q => "q" + q).join(" ⊕ ")} · A {pct(report.parity[0])} · B {pct(report.parity[1])}</p>
    <p>A {a.shots} shots · B {b.shots} shots · seed {a.seed}. Parity uses each wire’s last measured value.</p>
  </section>
}

function ComparisonPanel({source, filename, projects, scope, seed, shots, noiseKey, mode}: PublicationProps) {
  const [picker, setPicker] = useState<0 | 1>()
  const [selected, setSelected] = useState(["", ""])
  const [saved,setSaved] = useState<(Choice | null)[]>([null,null])
  const [profilesAB,setProfiles] = useState<Noise[]>([noiseKey, noiseKey === "ideal" ? "heron" : "ideal"])
  const [syndrome, setSyndrome] = useState("")
  const [pair,setPair] = useState<SimulationResult[]>()
  const [error,setError] = useState("")
  const [busy,setBusy] = useState(false)
  const task = useRef<AbortController | null>(null)
  useEffect(() => () => task.current?.abort(), [])
  function input(i:number) {
    const id = selected[i]
    return id === "saved" ? saved[i]?.source : id ? projects.find(p => p.id === id)?.sourceCode : source
  }
  function edit() { setPair(undefined); setError("") }
  async function compare() {
    edit()
    const abort = new AbortController()
    task.current = abort
    setBusy(true)
    try {
      const results: SimulationResult[] = []
      for (const i of [0,1]) {
        const code = input(i)
        if (!code) throw Error("Select a nonempty circuit on both sides.")
        const {result} = await runSimulationJob({kind:"simulate", source:code, seed, shots, mode:mode ?? "auto",
          noise:NOISE_OPTIONS[profilesAB[i]].config}, {signal:abort.signal, allowUiThreadFallback:false})
        if (!result.ok) throw Error((i ? "B · " : "A · ") + (result.compile.diagnostics[0]?.message || result.scientificNote))
        results.push(result)
      }
      if (!abort.signal.aborted) setPair(results)
    } catch (err) {
      if (!abort.signal.aborted) setError(errorText(err))
    } finally {
      if (!abort.signal.aborted) setBusy(false)
    }
  }
  return <>
    <p>Compare two simulations using the same seed and shot setting. Each input can use a different circuit or noise preset.</p>
    <fieldset disabled={busy} className={styles.pair}>
      {([0,1] as const).map(i => <div key={i}>
        <label>Run {i ? "B" : "A"}
          <select value={selected[i]} onChange={e => { edit(); setSelected(selected.with(i, e.target.value)) }}>
            <option value="">Editor · {filename}</option>
            {saved[i] && <option value="saved">{saved[i].name}</option>}
            {projects.map(p => <option key={p.id} value={p.id}>{p.name} · {p.revision ? "r"+p.revision : p.id.slice(0,6)}</option>)}
          </select>
        </label>
        <label>Noise {i ? "B" : "A"}
          <select value={profilesAB[i]} onChange={e => { edit(); setProfiles(profilesAB.with(i, e.target.value as Noise)) }}>
            {Object.entries(profiles).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        {scope && <button type="button" onClick={() => setPicker(i)}><History size={15}/>Revision {i ? "B" : "A"}</button>}
      </div>)}
    </fieldset>
    {picker !== undefined && scope && <RevisionPicker key={picker} scope={scope} dismiss={() => setPicker(undefined)}
      onPick={item => { edit(); setSaved(saved.with(picker,item)); setSelected(selected.with(picker,"saved")); setPicker(undefined) }} />}
    {!scope && <p>Sign in to Neon for saved revision history.</p>}
    <label>Syndrome wires (optional)
      <input value={syndrome} placeholder="e.g. 4,3" onChange={e => { edit(); setSyndrome(e.target.value) }} disabled={busy} maxLength={100} />
    </label>
    <p>Defaults to the two highest shared readout indices. Choose your circuit’s syndrome ancillas for QEC.</p>
    <button type="button" className={styles.primary} onClick={compare} disabled={busy || picker !== undefined}>
      <ArrowLeftRight size={16}/>{busy ? "Running locally…" : "Compare runs"}
    </button>
    {error && <p role="alert">{error}</p>}
    {pair && <Results a={pair[0]} b={pair[1]} syndrome={syndrome.trim() ? syndrome.split(",").map(s => /^\s*\d+\s*$/.test(s) ? Number(s) : NaN) : undefined}/>}
  </>
}

export default function PublicationDialog({dismiss, ...props}: PublicationProps & {dismiss: () => void}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [compare, setCompare] = useState(false)
  useEffect(() => {
    const d = dialog.current!
    d.showModal()
    return () => d.close()
  }, [])
  return createPortal(<dialog ref={dialog} className={styles.dialog} onCancel={dismiss} aria-label="Research tools">
    <header>
      <div className={styles.row}>
        <h2>Research tools</h2>
        <button type="button" aria-label="Close research tools" onClick={dismiss}><X size={17}/></button>
      </div>
      <p>{props.filename} · {props.shots.toLocaleString()} shots · seed {props.seed}</p>
      <div className={styles.tabs}>
        <button type="button" aria-pressed={!compare} onClick={() => setCompare(false)}><Download size={15}/>Export</button>
        <button type="button" aria-pressed={compare} onClick={() => setCompare(true)}><ArrowLeftRight size={15}/>Compare</button>
      </div>
    </header>
    <div className={styles.content} key={props.source}>
      {compare ? <ComparisonPanel {...props}/> : <ExportPanel {...props}/>}
    </div>
  </dialog>, document.body)
}
