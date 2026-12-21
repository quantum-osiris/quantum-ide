"use client"

import { useState } from "react"
import Link from "next/link"
import { ArrowDown, ArrowLeft, ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, Download, Info } from "lucide-react"
import catalog from "@/lib/horus-qpu/catalog.json"
import zeroTime from "@/public/horus-qpu/spreading/op_t0.qpu.json"

type Estimate = { estimate: number; interval: number[] }
type Measurement = Estimate & { sum: number }
type Study = (typeof catalog.studies)[number]
type Circuit = (typeof catalog.cases)[number]

// Group the randomized acquisition order by study and condition. Keep the
// select, circuit counter and next/previous controls in the same order.
const circuits = catalog.studies.flatMap(study => catalog.cases
  .filter(row => row.study === study.id)
  .sort((a, b) => a.title.localeCompare(b.title, "en-US", { numeric: true })))
const integers = new Intl.NumberFormat("en-US")
const count = (value: number) => integers.format(value)
const percent = (value: number) => (100 * value).toFixed(2) + "%"
const points = (value: number) => (value < 0 ? "−" : value > 0 ? "+" : "") + Math.abs(value * 100).toFixed(2)
const measure = (value: number, metric: string) => metric === "weight_sites" ? value.toFixed(3) : percent(value)
const arms = ["cpu", "qpu"] as const
const armLabel = { cpu: "CPU simulator", qpu: "Reported QPU" }
const armColor = { cpu: "text-cyan-300", qpu: "text-amber-300" }
const panel = "min-w-0 rounded-xl border border-slate-700/70 bg-[#0d1624]"
const action = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-sm font-medium text-slate-100 hover:border-cyan-400/60 hover:bg-cyan-400/5"
const link = "inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-cyan-300 hover:text-cyan-100 hover:underline"
const metricLabels: Record<string, string> = {
  x4: "Exact X₄ word", identity: "Identity return", weight_sites: "Mean Pauli weight (sites)",
  odd_parity: "Odd parity", outside_bilinear: "Nonidentity outside bilinears",
  even_outside_bilinear: "Even, nonidentity outside bilinears", either_edge: "Either end reached",
  p0: "Ancilla zero", decoded_error: "Incorrect decoded word", q2_one: "Decoded bit 2 equals one",
}

function circuit(id: string) {
  const item = circuits.find(row => row.id === id)
  if (!item) throw new Error("Missing published circuit " + id)
  return item
}

function observation(item: Circuit, arm: "cpu" | "qpu", metric: string) {
  const metrics: Partial<Record<string, Measurement>> = item[arm].metrics
  const value = metrics[metric]
  if (!value) throw new Error(`Missing ${metric} in published ${item.id} ${arm} data`)
  return value
}

function StudyMark({ chain }: { chain: boolean }) {
  return (
    <svg viewBox="0 0 96 48" aria-hidden="true" className="h-12 w-24 shrink-0 text-cyan-300 max-[400px]:hidden">
      {chain ? (
        <>
          <path d="M4 12H92" stroke="currentColor" opacity=".8" />
          {Array.from({ length: 9 }, (_, i) => (
            <g key={i} transform={`translate(${4 + i * 11},0)`}>
              <path d="M0 12V36" stroke="currentColor" strokeDasharray="2 3" opacity=".55" />
              <circle cy="12" r={i === 4 ? 4 : 2.4} fill={i === 4 ? "#fcd34d" : "currentColor"} />
              <circle cy="36" r="2.4" stroke="currentColor" fill="#0d1624" />
            </g>
          ))}
        </>
      ) : (
        <g fill="none" strokeLinecap="round">
          <path d="M12 9H94M12 24H94M12 39H94M27 1V47M53 1V47M79 1V47" stroke="currentColor" opacity=".4" />
          <path d="M12 9H53V24H94" stroke="currentColor" strokeWidth="2" />
          <path d="M12 39H79V24H94" stroke="#fcd34d" strokeWidth="2" strokeDasharray="3 4" />
          {[9, 24, 39].flatMap(y => [27, 53, 79].map(x => <circle key={x + "-" + y} cx={x} cy={y} r="2.5" fill="currentColor" />))}
        </g>
      )}
    </svg>
  )
}

// Both panels share a fixed scale in percentage points. Show the asymmetric
// bounds from the archived comparison, including negative differences.
const position = (value: number) => (value + 0.25) * 80 + "%"

function ContrastPlot({ title, data }: { title: string; data: { cpu: Estimate; qpu: Estimate } }) {
  const ticks = [-25, 0, 25, 50, 75, 100]
  return (
    <figure className="mt-5">
      <figcaption className="text-sm font-medium text-slate-200">{title} <span className="text-slate-400">· percentage points</span></figcaption>
      <div className="mt-2 grid grid-cols-[2.2rem_minmax(0,1fr)_4.1rem] items-center gap-x-4 font-mono text-xs tabular-nums">
        {arms.map(arm => {
          const { estimate, interval: [low, high] } = data[arm]
          return (
            <div key={arm} className={"contents " + armColor[arm]}>
              <span>{arm.toUpperCase()}</span>
              <div className="relative h-9" aria-hidden="true">
                {ticks.map(tick => (
                  <span key={tick} className={"absolute inset-y-0 border-l " + (tick === 0 ? "border-slate-400" : "border-slate-700/60")} style={{ left: position(tick / 100) }} />
                ))}
                <span className="absolute inset-x-0 top-1/2 border-t border-slate-700/80" />
                <span className="absolute top-1/2 flex h-4 -translate-y-1/2 items-center border-x border-current" style={{ left: position(low), width: (high - low) * 80 + "%" }}>
                  <span className="h-0.5 w-full bg-current" />
                </span>
                <span className={"absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 bg-current ring-1 ring-[#0d1624] " + (arm === "cpu" ? "rounded-full" : "rotate-45")} style={{ left: position(estimate) }} />
              </div>
              <span className="text-right text-sm font-semibold">
                {points(estimate)}
                <span className="sr-only"> percentage points, 95% simultaneous interval {points(low)} to {points(high)}</span>
              </span>
            </div>
          )
        })}
        <div className="relative col-start-2 h-5 text-[10px] text-slate-400" aria-hidden="true">
          {ticks.map(tick => <span key={tick} className="absolute -translate-x-1/2" style={{ left: position(tick / 100) }}>{tick}</span>)}
        </div>
      </div>
    </figure>
  )
}

function Controls({ chain, rows }: { chain: boolean; rows: Circuit[] }) {
  if (chain) {
    const zero = circuit("op_t0")
    const reversed = zeroTime.counts["000000000000010000"]
    return <>The exact X₄ word appeared in {count(observation(zero, "qpu", "x4").sum)} of {count(zero.qpu.shots)} hardware shots at zero kicks. The bit-reversed word appeared {count(reversed)} times.</>
  }
  const total = (arm: "cpu" | "qpu") => rows.reduce((sum, row) => sum + row[arm].shots, 0)
  const correct = (arm: "cpu" | "qpu") => total(arm) - rows.reduce((sum, row) => sum + observation(row, arm, "decoded_error").sum, 0)
  return <>The full decoded word matched in {count(correct("qpu"))} of {count(total("qpu"))} hardware shots and {count(correct("cpu"))} of {count(total("cpu"))} CPU shots.</>
}

function StudyResult({ study, inspect }: { study: Study; inspect: (id: string) => void }) {
  const chain = study.id === "spreading"
  const metric = chain ? "outside_bilinear" : "p0"
  const contrast = catalog.contrasts.find(row => row.study === study.id && row.metric === metric &&
    row.positive === (chain ? "op_tilt_t6" : "tor_bent_odd_y"))
  if (!contrast) throw new Error("Missing published comparison for " + study.id)
  const pair = [circuit(contrast.negative), circuit(contrast.positive)]
  const conditions = chain ? ["Free", "Tilted"] : ["Even", "Odd"]
  const title = chain ? "Kicked Ising chain" : "Toric-code loops"
  const rows = circuits.filter(item => item.study === study.id)
  return (
    <article id={study.id} className={panel + " flex scroll-mt-20 flex-col p-4 sm:p-6"}>
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="font-mono text-xs text-cyan-300">{study.width} qubits &nbsp;/&nbsp; {rows.length} circuits</div>
          <h2 className="mt-1 text-2xl font-semibold tracking-tight">{title}</h2>
        </div>
        <StudyMark chain={chain} />
      </div>
      <p className="mt-3 text-sm leading-6 text-slate-300">
        {chain
          ? "After six kicks, the simulator separated free and tilted drives. Nearly every hardware shot fell outside the bilinear sector in both settings."
          : "On the bent path, changing the overlap from two edges to one shifted the simulated Y readout. The hardware interval includes zero."}
      </p>
      <ContrastPlot title={chain ? "Tilted minus free" : "Odd minus even"} data={contrast} />
      <table className="mt-3 w-full text-right text-xs tabular-nums sm:text-sm">
        <caption className="mb-2 text-left text-sm font-medium text-slate-200">
          {chain ? "Nonidentity shots outside the bilinear sector" : "Ancilla zero on the bent path · Y readout"}
        </caption>
        <thead className="text-slate-400">
          <tr><th className="text-left font-normal">{chain ? "Drive" : "Overlap"}</th>{arms.map(arm => <th className="font-normal" key={arm}>{armLabel[arm]}</th>)}</tr>
        </thead>
        <tbody>
          {pair.map((item, index) => (
            <tr key={item.id} className="border-b border-slate-700/60">
              <th scope="row" className="text-left font-medium">{conditions[index]}</th>
              {arms.map(arm => {
                const obs = observation(item, arm, metric)
                return (
                  <td key={arm} className="py-2">
                    <span className={"font-mono " + armColor[arm]}>{percent(obs.estimate)}</span>
                    <span className="block text-[11px] text-slate-400">{count(obs.sum)} / {count(item[arm].shots)}</span>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-4 mb-2 text-sm leading-6 text-slate-300">
        <strong className="font-medium text-slate-100">Control. </strong>
        <Controls chain={chain} rows={rows} />
      </p>
      <div className="mt-auto flex flex-wrap items-center justify-between gap-x-3 pt-1">
        <a className={link} href={`https://doi.org/${study.doi}`} aria-label={title + " preprint v2.0 on Zenodo"} target="_blank" rel="noopener noreferrer">
          Preprint v2.0 <ArrowUpRight size={16} aria-hidden />
        </a>
        <a className={link} href="#circuits" onClick={() => inspect(contrast.positive)} aria-label={"Inspect " + title + " circuits"}>
          Inspect circuits <ArrowDown size={15} aria-hidden />
        </a>
      </div>
    </article>
  )
}

function CircuitInspector({ selected, inspect }: { selected: Circuit; inspect: (id: string) => void }) {
  const index = circuits.indexOf(selected)
  const files = [
    ["DNA source", selected.sourceUrl, selected.sourceSha256],
    ["OpenQASM", selected.qasmUrl, selected.qasmSha256],
    ["CPU counts", selected.cpu.countsUrl, selected.cpu.countsSha256],
    ["QPU counts", selected.qpu.countsUrl, selected.qpu.countsSha256],
  ]
  return (
    <section id="circuits" aria-labelledby="circuit-title" className={panel + " mt-7 scroll-mt-20 p-4 sm:p-6"}>
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h2 id="circuit-title" className="text-xl font-semibold">Circuit inspector</h2>
        <span className="font-mono text-xs text-slate-400">{index + 1} / {circuits.length}</span>
      </div>
      <div className="mt-4 grid grid-cols-[1fr_auto_auto] gap-2">
        <select className="min-h-11 min-w-0 truncate rounded-lg border border-slate-600 bg-[#080d16] px-2 text-base text-slate-100" aria-label="Published circuit" value={selected.id} onChange={event => inspect(event.target.value)}>
          {catalog.studies.map(study => (
            <optgroup key={study.id} label={study.id === "spreading" ? "Kicked Ising chain" : "Toric-code loops"}>
              {circuits.filter(item => item.study === study.id).map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
            </optgroup>
          ))}
        </select>
        <button type="button" aria-label="Previous circuit" className={action} onClick={() => inspect(circuits[(index + circuits.length - 1) % circuits.length].id)}><ChevronLeft size={18} aria-hidden /></button>
        <button type="button" aria-label="Next circuit" className={action} onClick={() => inspect(circuits[(index + 1) % circuits.length].id)}><ChevronRight size={18} aria-hidden /></button>
      </div>
      <p aria-live="polite" className="mt-3 flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs leading-5 text-slate-300">
        <span className="text-cyan-300">{selected.id}</span>
        <span>{selected.width} qubits</span>
        <span>{count(selected.gates)} gates</span>
        <span>{count(selected.twoQubit)} two-qubit gates</span>
        <span>Logical depth {count(selected.depth)}</span>
      </p>
      <div className="mt-5 grid grid-cols-2 gap-2 md:grid-cols-4">
        {files.map(([label, href]) => (
          <a key={label} className={action} href={href} download aria-label={`Download ${label} for ${selected.id}`}><Download size={15} aria-hidden />{label}</a>
        ))}
      </div>
      <details className="group mt-5 border-y border-slate-700/60">
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium">
          Raw estimates and 95% intervals <ChevronDown size={16} className="shrink-0 group-open:rotate-180" aria-hidden />
        </summary>
        <dl className="pb-3">
          {Object.keys(selected.cpu.metrics).map(metric => (
            <div key={metric} className="grid gap-2 border-t border-slate-800 py-3 sm:grid-cols-[1.6fr_1fr_1fr]">
              <dt className="text-sm text-slate-100">{metricLabels[metric] ?? metric}</dt>
              {arms.map(arm => {
                const m = observation(selected, arm, metric)
                return (
                  <dd key={arm} className="text-xs leading-5 tabular-nums">
                    <span className={armColor[arm]}>{arm.toUpperCase()} {measure(m.estimate, metric)}</span>{" "}
                    <span className="text-slate-400">[{m.interval.map(v => measure(v, metric)).join(", ")}]</span>
                  </dd>
                )
              })}
            </div>
          ))}
        </dl>
      </details>
      <details className="group">
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between text-sm font-medium">
          SHA-256 file digests <ChevronDown size={16} className="group-open:rotate-180" aria-hidden />
        </summary>
        <dl className="space-y-2 pb-3">
          {files.map(([label, , digest]) => <div key={label} className="grid gap-1 text-xs leading-5 sm:grid-cols-[8rem_1fr]"><dt>{label}</dt><dd className="font-mono break-all text-slate-400">{digest}</dd></div>)}
        </dl>
      </details>
      <div className="flex flex-wrap gap-x-6 border-t border-slate-700/60 pt-1">
        <a className={link} href={catalog.comparisonUrl} download><Download size={15} aria-hidden /> Full comparison</a>
        <a className={link} href={catalog.manifestUrl} download><Download size={15} aria-hidden /> Study manifest</a>
      </div>
    </section>
  )
}

export function HorusStudies() {
  const [selected, inspect] = useState("op_tilt_t6")
  const { totals } = catalog
  return (
    <div className="mx-auto w-full max-w-6xl px-4 pt-4 sm:px-6 sm:pt-6 lg:px-8">
      <header>
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <Link href="/" className={link}><ArrowLeft size={16} aria-hidden /> Quantum Agent Lab Workbench</Link>
          <a href="#cost" className={action}>Review costs <ArrowDown size={16} aria-hidden /></a>
        </div>
        <h1 className="mt-5 text-3xl font-semibold tracking-tight sm:text-4xl">HORUS circuit studies</h1>
        <p className="mt-2 max-w-3xl text-base leading-6 text-slate-300">
          Both CPU simulations separated the paired conditions. Neither hardware study resolved the predicted difference.
        </p>
        <dl className="my-5 grid grid-cols-2 gap-y-4 border-y border-slate-700/60 py-4 sm:grid-cols-4">
          {[
            ["Matched circuits", count(totals.cases)], ["CPU shots", count(totals.cpuShots)],
            ["Reported QPU shots", count(totals.qpuShots)], ["Historical QPU cost", "$" + totals.historicalCostUsd.toFixed(2)],
          ].map(([label, value]) => (
            <div key={label} className="even:border-l even:border-slate-700 even:pl-4 sm:not-first:border-l sm:not-first:border-slate-700 sm:not-first:pl-6">
              <dt className="text-xs text-slate-400 sm:text-sm">{label}</dt><dd className="mt-0.5 font-mono text-xl font-medium tabular-nums sm:text-2xl">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="mb-5 flex items-start gap-2.5 text-sm leading-6 text-slate-300">
          <Info size={17} className="mt-1 shrink-0 text-amber-300" aria-hidden />
          <p>BlueQubit reported the device as <code className="text-amber-200">quantum</code>. The records omit the processor name, final mapping, compiled gates and calibration. Hardware provenance remains unverified.</p>
        </div>
      </header>
      <div className="grid items-stretch gap-4 lg:grid-cols-2">
        {catalog.studies.map(study => <StudyResult key={study.id} study={study} inspect={inspect} />)}
      </div>
      <p className="mt-4 text-sm leading-6 text-slate-400">
        Whiskers show simultaneous 95% Hoeffding intervals across 180 means. Each estimate includes every shot.
        The bounds assume independent shots within each job and cannot account for drift or mapping errors.
      </p>
      <CircuitInspector selected={circuit(selected)} inspect={inspect} />
    </div>
  )
}
