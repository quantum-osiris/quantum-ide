"use client"

import Link from "next/link"
import { useEffect, useMemo, useState } from "react"
import { Activity, ArrowRight, Check, CircleCheck, Clipboard, Download, ListChecks, Play, Waves } from "lucide-react"
import { applyUnitaryGate, compileSource, sha256Hex, simulateSource } from "@/lib/quantum/engine"
import { buildTauCircuit, TAU_CASES, type TauArm, type TauCase } from "@/lib/quantum/tau-family"
import { ProgramLibrary } from "./program-library"
import { FloquetPanel } from "@/components/research/floquet"
import { AcceptancePanel } from "@/components/research/acceptance"

const tabs = [
  { key: "tau", name: "τ-phase", Icon: Waves },
  { key: "floquet", name: "Floquet", Icon: Activity },
  { key: "checks", name: "Circuit checks", Icon: ListChecks },
  { key: "programs", name: "Programs", Icon: Activity },
] as const

export function ResearchLab() {
  const [active, setActive] = useState(0)
  useEffect(() => {
    function sync() {
      const index = tabs.findIndex(t => "#" + t.key === window.location.hash)
      setActive(Math.max(0, index))
    }
    sync()
    window.addEventListener("hashchange", sync)
    return () => window.removeEventListener("hashchange", sync)
  }, [])
  function selectTab(index: number) {
    window.history.replaceState(window.history.state, "", "#" + tabs[index].key)
    setActive(index)
    document.getElementById("lab-tab-" + index)?.focus({ preventScroll: true })
  }
  return (
    <>
      <div role="tablist" aria-label="Research tools" className="mb-5 flex flex-wrap gap-1 border-b border-slate-800 sm:gap-5">
        {tabs.map(({ key, name, Icon }, i) => (
          <button key={key} type="button" role="tab" id={"lab-tab-" + i} aria-selected={active === i}
            aria-controls={"lab-panel-" + i} tabIndex={active === i ? 0 : -1} onClick={() => selectTab(i)}
            onKeyDown={event => {
              const next = { ArrowLeft: (i + tabs.length - 1) % tabs.length, ArrowRight: (i + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key as "ArrowLeft" | "ArrowRight" | "Home" | "End"]
              if (next !== undefined) {
                event.preventDefault()
                selectTab(next)
              }
            }}
            className="flex min-h-12 flex-1 items-center justify-center gap-1.5 border-b-2 border-transparent px-1 text-sm font-medium text-slate-400 hover:text-white aria-selected:border-cyan-300 aria-selected:text-cyan-300 sm:flex-none sm:px-3">
            <Icon size={16} aria-hidden className="hidden min-[420px]:block" />{name}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="lab-panel-0" aria-labelledby="lab-tab-0" hidden={active !== 0}><TauPanel /></div>
      <div role="tabpanel" id="lab-panel-1" aria-labelledby="lab-tab-1" hidden={active !== 1}>{active === 1 && <FloquetPanel />}</div>
      <div role="tabpanel" id="lab-panel-3" aria-labelledby="lab-tab-3" hidden={active !== 3}>{active === 3 && <ProgramLibrary />}</div>
      <div role="tabpanel" id="lab-panel-2" aria-labelledby="lab-tab-2" hidden={active !== 2}>{active === 2 && <AcceptancePanel />}</div>
    </>
  )
}

const names: Record<TauArm, string> = {
  bell: "Bell pair · Φ+", echo: "Hahn echo · Φ+", odd: "Odd parity · Ψ+",
  zero: "Ground state · 00", ones: "Excited pair · 11", ramA: "Ramsey · q0",
  ramB: "Ramsey · q1", excA: "Excitation · q0", excB: "Excitation · q1", angle: "Phase rotation · q0",
}
const outcomes = ["00", "01", "10", "11"] as const
const defaultCase = TAU_CASES.find(c => c.id === "tau_bell_046000_XX") ?? TAU_CASES[0]
const panel = "min-w-0 rounded-xl border border-slate-800 bg-[#0d141f]"
const select = "block mt-1.5 min-h-11 w-full rounded-md border border-slate-700 bg-[#080e17] px-2.5 text-base text-slate-100 focus:border-cyan-300"
const utility = "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-md border border-slate-700 px-3 text-sm text-slate-200 hover:bg-slate-800"
const shots = 1024
const seed = 7
const tolerance = 1e-12
type Circuit = ReturnType<typeof buildTauCircuit>

function inspect(circuit: Circuit) {
  const compiled = compileSource(circuit.qasm)
  if (!compiled.ok || compiled.numQubits !== 2 || compiled.metrics.hasMidCircuitMeasurement) return null
  const re = new Float64Array([1, 0, 0, 0])
  const im = new Float64Array(4)
  for (const gate of compiled.gates) {
    if (gate.op !== "measure") applyUnitaryGate(re, im, 2, gate)
  }
  const ideal = Array.from(re, (v, i) => v * v + im[i] * im[i])
  const tv = outcomes.reduce((s, k, i) => s + Math.abs(circuit.probabilities[k] - ideal[i]), 0) / 2
  if (!Number.isFinite(tv)) return null
  return { ideal, tv, passes: tv <= tolerance }
}

function TauPanel() {
  const [selected, setSelected] = useState<TauCase>(defaultCase)
  const family = TAU_CASES.filter(c => c.arm === selected.arm)
  const bases = Array.from(new Set(family.map(c => c.basis)))
  const delays = Array.from(new Set(family.map(c => c.waitNs))).sort((a, b) => a - b)
  const angles = Array.from(new Set(family.map(c => c.angle))).sort((a, b) => a - b)
  const circuit = buildTauCircuit(selected)
  function change(key: "basis" | "angle" | "waitNs", value: string | number) {
    const next = { ...selected, [key]: value }
    const match = family.find(c => c.basis === next.basis && c.angle === next.angle && c.waitNs === next.waitNs)
    if (match) setSelected(match)
  }
  function changeFamily(arm: string) {
    const subset = TAU_CASES.filter(c => c.arm === arm)
    const matching = subset.filter(c => c.basis === selected.basis)
    const options = matching.length ? matching : subset
    const distance = (c: TauCase) => Math.abs(c.waitNs - selected.waitNs) * 1000 + Math.abs(c.angle - 51.843)
    if (options.length) setSelected(options.reduce((a, b) => distance(a) <= distance(b) ? a : b))
  }
  return (
    <div className="grid min-w-0 items-start gap-4 md:grid-cols-[16rem_minmax(0,1fr)] lg:grid-cols-[18rem_minmax(0,1fr)]">
      <section className={panel + " p-4 sm:p-5"} aria-label="Select a circuit">
        <h2 className="text-lg font-semibold">τ-phase library</h2>
        <p className="mb-5 text-sm text-slate-400">{TAU_CASES.length.toLocaleString("en-US")} circuits · 2 qubits</p>
        <div className="grid gap-4 text-sm text-slate-300 min-[460px]:grid-cols-2 md:grid-cols-1">
          <label>Circuit family
            <select className={select} value={selected.arm} onChange={e => changeFamily(e.target.value)}>
              {Object.entries(names).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </select>
          </label>
          <label>Readout basis · q0, q1
            <select className={select} value={selected.basis} onChange={e => change("basis", e.target.value)}>
              {bases.map(b => <option key={b}>{b}</option>)}
            </select>
          </label>
          {angles.length > 1 && <label>Rotation on q0
            <select className={select} value={selected.angle} onChange={e => change("angle", Number(e.target.value))}>
              {angles.map(deg => <option key={deg} value={deg}>{deg > 0 ? "+" : ""}{deg}°</option>)}
            </select>
          </label>}
          <div className="col-span-full">
            <label>Programmed wait
              <select className={select} value={selected.waitNs} onChange={e => change("waitNs", Number(e.target.value))}>
                {delays.map(ns => <option key={ns} value={ns}>{ns / 1000} µs</option>)}
              </select>
            </label>
            <input aria-label="Sweep wait" aria-valuetext={selected.waitNs / 1000 + " microseconds"} type="range"
              className="mt-1 block h-9 w-full accent-cyan-300" min={0} max={delays.length - 1}
              value={delays.indexOf(selected.waitNs)} onChange={e => change("waitNs", delays[Number(e.target.value)])} />
            <div className="flex justify-between font-mono text-xs text-slate-400"><span>0 µs</span><span>138 µs</span></div>
          </div>
        </div>
        <p className="mt-5 border-t border-slate-800 pt-4 text-sm leading-relaxed text-slate-400">
          The ideal simulator treats waits as identity operations. Changing the wait updates the schedule without modeling physical decay.
        </p>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2">
          <button type="button" className="min-h-9 text-sm text-cyan-300 hover:underline" onClick={() => setSelected(defaultCase)}>Reset</button>
          <a href="#checks" className="inline-flex min-h-9 items-center gap-1 text-sm text-cyan-300 hover:underline">Circuit checks <ArrowRight size={14} aria-hidden /></a>
        </div>
      </section>
      <div className="grid min-w-0 gap-4">
        <CaseView key={selected.id} circuit={circuit} />
        <details className={panel + " p-4 text-sm text-slate-300"}>
          <summary className="cursor-pointer font-medium text-slate-100">What did the archived measurements establish?</summary>
          <p className="mt-3 leading-relaxed">
            In eight Bell-labeled records, 16,027 of 16,384 outcomes were 00 or 11 (97.821%).
            This measures even parity in one basis. A classical mixture can give the same result.
          </p>
          <p className="mt-2 leading-relaxed">
            The phase-group difference changed from +0.705 percentage points using the saved clock
            to −0.368 using UTC job starts. The records lack a controlled delay sweep.
            A 46 µs revival remains unconfirmed. The circuits above let you inspect a proposed test.
          </p>
        </details>
      </div>
    </div>
  )
}

// Render only the fixed library's two-wire reference strings, never free-form user input.
function Schematic({ circuit }: { circuit: Circuit }) {
  const gates = circuit.qasm.trim().split("\n").slice(4).filter(s => !s.startsWith("barrier"))
  const columns: { wire: number; label: string; both: boolean }[][] = []
  for (const gate of gates) {
    const wire = gate.endsWith("q[1];") ? 1 : 0
    const label = gate.includes("measure") ? "M" : gate.startsWith("delay") ? "Δt" : gate.split(/[ (]/)[0].toUpperCase()
    const both = label === "CX"
    const last = columns[columns.length - 1]
    const item = { wire, label, both }
    if (!both && last?.length === 1 && !last[0].both && last[0].wire !== wire && last[0].label === label) last.push(item)
    else columns.push([item])
  }
  const width = columns.length * 47 + 90
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-800 bg-[#080e17] px-2">
      <svg role="img" aria-label={"Logical circuit. " + gates.join(" ")} className="mx-auto h-28 w-full" style={{ minWidth: width * 0.82 }} viewBox={`0 0 ${width} 100`}>
        {[0, 1].map(q => (
          <g key={q} transform={`translate(0,${q * 44 + 28})`} className="font-mono text-xs" fill="#b6c7df">
            <text x="6" y="4">q{q}</text>
            <path d={`M30 0 H${width - 30}`} stroke="#445870" />
            <text x={width - 21} y="4">c{q}</text>
          </g>
        ))}
        {columns.map((col, i) => (
          <g key={i} transform={`translate(${68 + 47 * i},0)`}>
            {col.map(({ wire, label, both }) => both ? (
              <g key="bond" stroke="#65e3ed" strokeWidth="2">
                <path d="M0 28 V72" /><circle cy="28" r="4" fill="#65e3ed" />
                <circle cy="72" r="10" fill="#0d141f" /><path d="M-10 72 H10 M0 62 V82" />
              </g>
            ) : (
              <g key={wire} transform={`translate(0,${28 + 44 * wire})`} color={label === "Δt" ? "#f5c575" : label === "M" ? "#c4b5fd" : "#65e3ed"}>
                <rect x="-16" y="-14" width="32" height="28" rx="5" stroke="currentColor" fill="#102233" />
                <text textAnchor="middle" y="4" className="font-mono text-xs" fill="currentColor">{label}</text>
              </g>
            ))}
          </g>
        ))}
      </svg>
    </div>
  )
}

function download(name: string, content: string) {
  const link = document.createElement("a")
  const url = URL.createObjectURL(new Blob([content], { type: name.endsWith(".json") ? "application/json" : "text/plain;charset=utf-8" }))
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function CaseView({ circuit }: { circuit: Circuit }) {
  const stats = useMemo(() => inspect(circuit), [circuit])
  const [run, setRun] = useState<{ counts: Record<string, number>; json: string } | null>(null)
  const [error, setError] = useState("")
  const [format, setFormat] = useState<"dna" | "qasm">("dna")
  const [clipboard, setClipboard] = useState("")
  const text = circuit[format]
  const file = circuit.id + "." + format
  const sample = () => {
    if (!stats?.passes) return
    const result = simulateSource(circuit.qasm, { shots, seed })
    const total = Object.values(result.counts).reduce((s, n) => s + n, 0)
    if (!result.ok || !result.receipt || result.receipt.hardware !== false || result.receipt.evidence_class !== "SIMULATED" ||
      result.receipt.source_sha256 !== sha256Hex(circuit.qasm) || total !== shots || result.seed !== seed ||
      !Object.entries(result.counts).every(([bits, count]) => /^[01]{2}$/.test(bits) && Number.isSafeInteger(count) && count >= 0)) {
      setError("The simulator could not produce a complete receipt. No result was saved.")
      setRun(null)
      return
    }
    const json = JSON.stringify({
      schema: "qal.tau.replay.v1", evidence_class: "SIMULATED", hardware: false,
      fixture: circuit.id, reference_compiler: "dnalang-core@4069d445e5bba91ec151fe01ef5b80dfc776fd72",
      wait_ns: circuit.waitNs, delay_model: "identity", basis_q0_q1: circuit.basis, angle_degrees: circuit.angle,
      source_dna: circuit.dna, source_dna_sha256: sha256Hex(circuit.dna), simulation_input_qasm: circuit.qasm,
      compiled_qasm: result.compile.openqasm3, receipt: result.receipt, counts: result.counts, bit_order: "c1c0",
      analytic: circuit.probabilities, ideal: Object.fromEntries(outcomes.map((k, i) => [k, stats.ideal[i]])),
      total_variation: stats.tv, tolerance,
    }, null, 2)
    setRun({ counts: result.counts, json })
    setError("")
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setClipboard("Copied " + format.toUpperCase())
    } catch {
      setClipboard("Select the source below to copy manually.")
    }
  }
  return (
    <div className="grid min-w-0 gap-4">
      <section className={panel + " p-4 sm:p-5"} aria-label="Circuit and probabilities">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-lg font-semibold">{names[circuit.arm]}</h3>
          <div className="font-mono text-sm text-slate-300">{circuit.basis} · {circuit.waitNs / 1000} µs{circuit.angle !== 0 && " · " + circuit.angle + "°"}</div>
        </div>
        <Schematic circuit={circuit} />
        <div className="mt-2 flex flex-wrap justify-between gap-1 text-xs text-slate-400">
          <span>Logical order · barriers in source</span>
          <span>{circuit.waitNs > 0 && (circuit.arm === "echo" ? "Δt = " + circuit.waitNs / 2000 + " µs per half · " : "Δt = wait · ")}M = readout</span>
        </div>
        <div className="mb-3 mt-6 flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium">Outcome probabilities</h3>
          {stats?.passes && <span className="flex items-center gap-1.5 text-sm text-teal-300"><CircleCheck size={15} aria-hidden /> Matches analytic reference</span>}
        </div>
        {stats ? (
          <table className="w-full text-right font-mono text-xs tabular-nums sm:text-sm">
            <thead className="text-slate-400">
              <tr className="border-b border-slate-800">
                <th className="pb-2 text-left font-normal" scope="col">c1c0</th>
                <th aria-label="Ideal probability bar" scope="col" />
                <th className="pb-2 font-sans font-normal" scope="col">Ideal</th>
                <th className="pb-2 font-sans font-normal" scope="col">Analytic</th>
                <th className="pb-2 font-sans font-normal" scope="col">Counts</th>
              </tr>
            </thead>
            <tbody>
              {outcomes.map((bits, i) => (
                <tr key={bits}>
                  <th scope="row" className="py-2 text-left font-medium text-cyan-200">{bits}</th>
                  <td className="w-1/3 px-2 sm:w-2/5 sm:px-4">
                    <div className="relative h-2.5 rounded-sm bg-slate-800">
                      <div className="h-full rounded-sm bg-cyan-400" style={{ width: Math.min(100, stats.ideal[i] * 100) + "%" }} />
                      {run && <i className="absolute -top-1 h-4 w-0.5 bg-amber-300" style={{ left: ((run.counts[bits] ?? 0) * 100 / shots) + "%" }} />}
                    </div>
                  </td>
                  <td>{(stats.ideal[i] * 100).toFixed(2)}%</td>
                  <td className="text-slate-300">{(circuit.probabilities[bits] * 100).toFixed(2)}%</td>
                  <td className={run ? "text-amber-200" : "text-slate-500"}>{run ? run.counts[bits] ?? 0 : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p role="alert" className="text-amber-200">This circuit did not compile for ideal simulation.</p>}
        {stats && <p className={"mt-2 text-xs " + (stats.passes ? "text-slate-400" : "text-amber-200")}>
          Total variation {stats.passes ? "≤" : ">"} 10⁻¹² between the two ideal distributions.
          {run && " Amber markers show sampled frequencies."}
        </p>}
        <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-slate-800 pt-4">
          <button type="button" disabled={!stats?.passes} onClick={sample}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-cyan-300 px-4 text-sm font-semibold text-slate-950 hover:bg-cyan-200 disabled:opacity-40">
            <Play size={15} aria-hidden /> {run ? "Repeat" : "Simulate"} 1,024 shots
          </button>
          <span className="text-sm text-slate-400">Seed {seed}</span>
          {run && <button type="button" onClick={() => download(circuit.id + ".json", run.json)} className={utility + " sm:ml-auto"}>
            <Download size={15} aria-hidden /> Receipt JSON
          </button>}
        </div>
        <p role="status" className={error ? "mt-2 text-sm text-amber-200" : "sr-only"}>
          {error || (run ? "Local simulation complete. Receipt ready to download." : "")}
        </p>
      </section>
      <section className={panel + " overflow-hidden"} aria-label="Selected source">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 p-3">
          <div className="flex gap-1">
            {(["dna", "qasm"] as const).map(ext => (
              <button type="button" key={ext} aria-pressed={format === ext} onClick={() => { setFormat(ext); setClipboard("") }}
                className="min-h-10 rounded-md px-2 font-mono text-sm text-slate-400 hover:text-white aria-pressed:bg-cyan-400/10 aria-pressed:text-cyan-200">
                {ext === "dna" ? "dna::}{::lang" : "OpenQASM 3"}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Link className={utility} target="_blank" rel="noopener noreferrer" prefetch={false}
              href={`/?tau=${circuit.id}&format=${format}`} aria-label="Open in IDE in a new tab">
              Open in IDE <ArrowRight size={14} aria-hidden />
            </Link>
            <button type="button" onClick={copy} className={utility}>{clipboard.startsWith("Copied") ? <Check size={14} aria-hidden /> : <Clipboard size={14} aria-hidden />} Copy</button>
            <button type="button" className={utility} onClick={() => download(file, text)}><Download size={14} aria-hidden /> Save .{format}</button>
          </div>
        </div>
        <p role="status" className={clipboard ? "px-4 pt-2 text-xs text-slate-300" : "sr-only"}>{clipboard}</p>
        <pre aria-label={file} tabIndex={0} className="max-h-80 overflow-auto bg-[#080e17] p-4 font-mono text-xs leading-6 text-slate-200 sm:text-sm"><code>{text}</code></pre>
        <p className="break-all px-4 py-3 font-mono text-xs text-slate-400">{file} · SHA-256 {sha256Hex(text).slice(0, 12)}…</p>
      </section>
      <details className="px-1 text-sm leading-relaxed text-slate-400">
        <summary className="cursor-pointer text-slate-300">What can this test establish?</summary>
        <p className="mt-2">The simulator compares a two-qubit statevector with an analytic prediction for the selected basis. The 46 µs setting is a hypothesis to test. Ideal probabilities alone cannot establish a physical revival or a change in coherence.</p>
        <p className="mt-2">Try Phase rotation with XY readout and switch between +90° and −90°. The parity flips. With ZZ readout, the two angles give the same distribution.</p>
      </details>
    </div>
  )
}
