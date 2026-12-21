"use client"

import { useState } from "react"
import { REFERENCE_INDEX } from "@/lib/quantum/reference-index"

const PAGE_SIZE = 10
const passed = REFERENCE_INDEX.filter(s => s.result === "pass").length
const rejected = REFERENCE_INDEX.length - passed
const overLimit = REFERENCE_INDEX.filter(s => s.width > 12).length
const reasons = {
  pass: "Pass",
  truncated: "Rejected · Omitted probabilities leave the reference sum more than 10⁻¹² below one.",
  "above-one": "Rejected · The reference assigns a probability above one.",
}
const field = "mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-[#0b1626] px-3 text-sm text-slate-100 focus-visible:outline-2 focus-visible:outline-cyan-300"
const button = "min-h-10 rounded-lg border border-slate-700 px-3 text-sm hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-default disabled:opacity-40"

export function ReferenceLibrary() {
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState("all")
  const [page, setPage] = useState(0)
  const needle = query.trim().toLowerCase()
  const samples = REFERENCE_INDEX.filter(s => {
    if (filter === "rejected" && s.result === "pass") return false
    if (filter === "passed" && s.result !== "pass") return false
    if (filter === "wide" && s.width <= 12) return false
    return s.name.toLowerCase().includes(needle) || s.source.includes(needle) || s.qasm.includes(needle)
  })
  const start = page * PAGE_SIZE
  const visible = samples.slice(start, start + PAGE_SIZE)
  return (
    <details className="mt-5 min-w-0 rounded-2xl border border-slate-800 bg-[#091320] text-slate-100">
      <summary className="cursor-pointer rounded-2xl p-4 text-base font-medium marker:text-cyan-300 focus-visible:outline-2 focus-visible:outline-cyan-300 sm:p-5">
        Circuit reference library
        <span className="mt-1 block text-sm font-normal text-slate-300">
          {REFERENCE_INDEX.length} CPU simulations · {passed} passed · <span className="text-amber-300">{rejected} references rejected</span>
        </span>
      </summary>
      <div className="border-t border-slate-800 p-4 sm:p-5">
        <p className="max-w-3xl text-sm leading-6 text-slate-300">
          This catalog records an offline Python audit. All samples compiled to OpenQASM 3 and ran in an ideal simulator.
          The check compared terminal probabilities at a total variation tolerance of 10⁻¹². Invalid reference values were kept unchanged.
        </p>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-400">
          {overLimit} samples exceed the browser’s 12-qubit limit. Width alone cannot establish compatibility.
          Waits acted as identity operations. No hardware was used.
        </p>
        <div className="mt-4 grid gap-3 text-sm text-slate-300 sm:grid-cols-3">
          <label className="min-w-0 sm:col-span-2">
            Find a sample
            <input className={field} type="search" autoComplete="off" maxLength={128} placeholder="Circuit name or SHA-256"
              value={query} onChange={e => { setQuery(e.target.value); setPage(0) }} />
          </label>
          <label className="min-w-0">
            Show
            <select className={field} value={filter} onChange={e => { setFilter(e.target.value); setPage(0) }}>
              <option value="all">All samples</option>
              <option value="rejected">Rejected references</option>
              <option value="passed">Passed checks</option>
              <option value="wide">Over 12 qubits</option>
            </select>
          </label>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <p role="status" className="text-sm text-slate-300">
            {samples.length ? (start + 1) + "–" + (start + visible.length) + " of " + samples.length : "No matching samples"}
          </p>
          <div className="flex gap-2">
            <button type="button" className={button} disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
            <button type="button" className={button} disabled={start + PAGE_SIZE >= samples.length} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        </div>
        <ul className="mt-3 divide-y divide-slate-800 border-t border-slate-800">
          {visible.map(s => (
            <li key={s.source} className="py-2">
              <details>
                <summary className="cursor-pointer rounded py-2 text-sm marker:text-cyan-300 focus-visible:outline-2 focus-visible:outline-cyan-300">
                  <span className="break-all font-mono text-slate-100">{s.name}</span>
                  <span className="ml-2 inline-block text-xs text-slate-400">
                    {s.width} qubits · {s.width <= 12 ? "Within width limit" : "Over width limit"}
                  </span>
                  <span className={s.result === "pass" ? "ml-2 text-cyan-300" : "mt-1 block text-amber-300"}>{reasons[s.result]}</span>
                </summary>
                <dl className="grid gap-2 rounded-lg bg-slate-950/60 p-3 text-xs leading-5">
                  <div><dt className="text-slate-400">Source SHA-256</dt><dd className="select-all break-all font-mono">{s.source}</dd></div>
                  <div><dt className="text-slate-400">OpenQASM SHA-256</dt><dd className="select-all break-all font-mono">{s.qasm}</dd></div>
                </dl>
              </details>
            </li>
          ))}
        </ul>
      </div>
    </details>
  )
}
