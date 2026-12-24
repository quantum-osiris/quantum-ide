"use client"

import Link from "next/link"
import { useState } from "react"
import { ArrowRight, Download, Search } from "lucide-react"
import { MAX_QUBITS, sha256Hex } from "@/lib/quantum/engine"
import {
  describeResearch, PROSPECTIVE, RESEARCH_BUILD, type ResearchCase, type ResearchFormat,
} from "@/lib/quantum/prospective"

const programs = [
  { id: "P4", label: "Angular echo", summary: "Compare 51.843° with 40 controls in two readout bases after an 8 µs wait." },
  { id: "P5", label: "Staggered XY4 × 2", summary: "Compare idle, synchronous and staggered pulse trains on eight sites." },
  { id: "P6", label: "GHZ-18 coherence", summary: "Compare the GHZ tree with negative-phase and product controls across readout bases." },
]
const control = "mt-1 block min-h-10 w-full rounded-md border border-slate-700 bg-[#080e17] px-2 text-sm text-slate-100 focus:border-cyan-400"
const action = "inline-flex min-h-10 items-center justify-center gap-2 rounded-md bg-cyan-300 px-3 text-sm font-semibold text-slate-950 hover:bg-cyan-200"

export function ProgramLibrary({onLoad}: {onLoad?: (item: ResearchCase, format: ResearchFormat) => void}) {
  const [program, setProgram] = useState("all")
  const [query, setQuery] = useState("")
  const [selection, setSelection] = useState("P4_a20_X")
  const [format, setFormat] = useState<ResearchFormat>("dna")
  const matches = PROSPECTIVE.filter(item =>
    (program === "all" || item.program === program) &&
    (item.id + " " + describeResearch(item).title).toLowerCase().includes(query.trim().toLowerCase()))
  const current = matches.find(item => item.id === selection) ?? matches[0]
  const family = programs.find(p => p.id === current?.program)
  const filename = current && current.id + "." + format
  const valid = current && sha256Hex(current.dna) === current.sourceSha256 && sha256Hex(current.qasm) === current.qasmSha256
  const loadLabel = <>{onLoad ? "Load in editor" : "Open in workbench"}<ArrowRight size={15} aria-hidden /></>
  return (
    <section aria-label="Research program library" className="grid min-w-0 items-start gap-4 text-slate-100 md:grid-cols-[17rem_minmax(0,1fr)]">
      <div className="min-w-0 space-y-4 rounded-xl border border-slate-800 bg-[#0d141f] p-4">
        <div>
          <h2 className="text-lg font-semibold">Research programs</h2>
          <p className="text-sm text-slate-400">{PROSPECTIVE.length} circuits · dna::{"}{"}::lang 0.5</p>
        </div>
        <label className="block text-sm text-slate-300">Program
          <select data-testid="research-program" className={control} value={program}
            onChange={e => { setProgram(e.target.value); setQuery(""); setSelection("") }}>
            <option value="all">All programs</option>
            {programs.map(p => <option key={p.id} value={p.id}>{p.id} · {p.label}</option>)}
          </select>
        </label>
        <label className="block text-sm text-slate-300">
          <span className="flex items-center gap-1.5"><Search size={14} aria-hidden /> Search ID or setting</span>
          <input type="search" data-testid="research-search" className={control} value={query}
            onChange={e => setQuery(e.target.value)} placeholder="e.g. 51.843 or P5_stag" />
        </label>
        <label className="block text-sm text-slate-300">Circuit · <span aria-live="polite">{matches.length} matching</span>
          <select data-testid="research-case" className={control + " font-mono"} value={current?.id ?? ""}
            disabled={!current} onChange={e => setSelection(e.target.value)}>
            {matches.map(item => <option key={item.id} value={item.id}>{item.id}</option>)}
          </select>
        </label>
        {family && <p className="text-sm leading-relaxed text-slate-400">{family.summary}</p>}
      </div>
      {!current ? <p className="p-5 text-slate-300">No matching circuits. Clear the search or choose another program.</p> :
        !valid ? <p role="alert" className="p-5 text-amber-300">Source integrity check failed. This circuit is unavailable.</p> :
        <article className="min-w-0 space-y-4 rounded-xl border border-slate-800 bg-[#0d141f] p-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-cyan-300">
              <span>{current.id}</span><span>· {current.qubits} qubits</span><span>· {current.cx} CX</span>
              <span>· depth {current.depth}</span>
            </div>
            <h3 className="mt-1 text-xl font-semibold tracking-tight">{describeResearch(current).title}</h3>
          </div>
          <div data-testid="research-ideal" className="space-y-1 border-l-2 border-cyan-400 pl-3 text-sm">
            <p className="font-medium text-cyan-200">{describeResearch(current).ideal}</p>
            <p className="text-xs leading-5 text-slate-300">Offline ideal check · Qiskit {RESEARCH_BUILD.qiskit} · total variation distance {current.tvd.toExponential(2)} · tolerance {RESEARCH_BUILD.tolerance}</p>
            <p className="text-xs text-slate-400">Waits act as identity. Physical scheduling and hardware runs remain untested.</p>
            {current.qubits > MAX_QUBITS && <p className="text-xs text-amber-200">Reference only. The {MAX_QUBITS}-qubit browser limit permits editing and export, with no local simulation.</p>}
          </div>
          <div>
            <div className="flex flex-wrap gap-1.5">
              {(["dna", "qasm"] as const).map(f =>
                <button type="button" data-testid={"research-" + f} key={f} onClick={() => setFormat(f)} aria-pressed={format === f}
                  className="min-h-9 rounded-md px-3 text-sm text-slate-400 aria-pressed:bg-cyan-400/10 aria-pressed:text-cyan-200">
                  {f === "dna" ? "DNA source" : "OpenQASM 3"}
                </button>)}
            </div>
            <pre tabIndex={0} data-testid="research-preview" className="mt-2 h-52 overflow-auto rounded-lg bg-[#070b12] p-3 font-mono text-xs leading-5 text-slate-200">{current[format]}</pre>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <a data-testid="research-download" download={filename} href={"data:text/plain;charset=utf-8," + encodeURIComponent(current[format])}
              className="inline-flex min-h-10 items-center gap-2 text-sm text-slate-200 hover:text-cyan-200">
              <Download size={15} aria-hidden />{filename}
            </a>
            {onLoad ? <button data-testid="research-load" type="button" className={action} onClick={() => onLoad(current, format)}>{loadLabel}</button>
              : <Link data-testid="research-load" className={action} href={"/workbench?research=" + current.id + "&format=" + format}>{loadLabel}</Link>}
          </div>
          <details className="border-t border-slate-800 pt-2">
            <summary className="cursor-pointer py-1 text-sm text-slate-300">Compiler and SHA-256 provenance</summary>
            <dl className="mt-2 grid gap-2 text-xs">
              {Object.entries({"dnalang-core revision": RESEARCH_BUILD.compiler, Source: current.sourceSha256,
                OpenQASM: current.qasmSha256, IR: current.irSha256, LCID: current.lcid,
                Manifest: RESEARCH_BUILD.manifest, Verification: RESEARCH_BUILD.verification}).map(([label, value]) =>
                  <div key={label}><dt className="text-slate-400">{label}</dt><dd className="select-all break-all font-mono">{value}</dd></div>)}
            </dl>
          </details>
        </article>}
    </section>
  )
}
