"use client"

import { useMemo, useState } from "react"
import { FLOQUET_DRIVES, PATCH_WIDTHS, SITE_TOLERANCE, floquetSweep } from "@/lib/quantum/floquet"

const control = "mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-[#0b1626] px-3 text-sm text-slate-100 focus-visible:outline-2 focus-visible:outline-cyan-300"
const fmt = (value: number) => (Math.abs(value) < 0.000005 ? 0 : value).toFixed(5)

export function FloquetPanel() {
  const [drive, setDrive] = useState(2)
  const [width, setWidth] = useState(5)
  const [cycle, setCycle] = useState(25)
  const sweep = useMemo(() => floquetSweep(drive, width), [drive, width])
  const current = sweep[cycle - 1]
  const ceiling = Math.max(0.02, Math.ceil(100 * Math.max(...sweep.map(r => r.worstError))) / 100)
  const x = (i: number) => 8 + i * 584 / (sweep.length - 1)
  const y = (v: number) => 152 - 144 * v / ceiling
  const trace = (key: "meanError" | "worstError") =>
    sweep.map((r, i) => x(i).toFixed(3) + "," + y(r[key]).toFixed(3)).join(" ")
  const verdict = current.within === 12
    ? "All sites meet the tolerance."
    : current.meanError <= SITE_TOLERANCE
      ? "The mean passes, but individual sites miss the tolerance."
      : "The mean and at least one site miss the tolerance."

  return (
    <section aria-label="Floquet simulation" className="min-w-0 rounded-2xl border border-slate-700/80 bg-[#091320] p-4 text-slate-100 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="font-mono text-xs uppercase tracking-widest text-cyan-300">Floquet lab · Local simulation</p>
        <button type="button" onClick={() => { setDrive(2); setWidth(5); setCycle(25) }}
          className="min-h-10 rounded-lg border border-slate-700 px-3 text-sm text-slate-200 hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-cyan-300">
          Reset example
        </button>
      </div>
      <h2 className="mt-3 text-xl font-semibold tracking-tight text-white sm:text-2xl">When the average hides an error</h2>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-300">
        Compare a 12-qubit ring with a smaller neighborhood around each site. Opposite errors can cancel in the mean.
        Check how well the patch predicts each site’s magnetization.
      </p>
      <div className="mt-5 grid gap-4 text-sm text-slate-300 sm:grid-cols-2 lg:grid-cols-3">
        <label className="min-w-0">Drive
          <select value={drive} onChange={e => setDrive(Number(e.target.value))} className={control}>
            {FLOQUET_DRIVES.map((d, i) => <option key={d.label} value={i}>{d.label}</option>)}
          </select>
        </label>
        <label className="min-w-0">Patch width
          <select value={width} onChange={e => setWidth(Number(e.target.value))} className={control}>
            {PATCH_WIDTHS.map(w => <option key={w} value={w}>{w === 12 ? "12 · Full ring" : w + " sites"}</option>)}
          </select>
        </label>
        <label className="min-w-0 sm:col-span-2 lg:col-span-1">
          <span className="flex justify-between"><span>Cycle</span><span className="font-mono text-white">{cycle} / 30</span></span>
          <input type="range" min="1" max="30" step="1" value={cycle} onChange={e => setCycle(Number(e.target.value))}
            className="mt-1 block h-11 w-full cursor-pointer accent-cyan-300 focus-visible:outline-2 focus-visible:outline-cyan-300" />
        </label>
      </div>

      <div aria-live="polite" aria-atomic="true" className="mt-4">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <div className="rounded-lg bg-slate-800/60 p-3">
            <dt className="text-xs text-slate-300">Mean error</dt>
            <dd className="mt-1 font-mono text-lg text-cyan-300 sm:text-2xl">{fmt(current.meanError)}</dd>
          </div>
          <div className="rounded-lg bg-slate-800/60 p-3">
            <dt className="text-xs text-slate-300">Worst site error</dt>
            <dd className="mt-1 font-mono text-lg text-amber-300 sm:text-2xl">{fmt(current.worstError)}</dd>
          </div>
          <div className="col-span-2 rounded-lg bg-slate-800/60 p-3 sm:col-span-1">
            <dt className="text-xs text-slate-300">Sites within ±{SITE_TOLERANCE}</dt>
            <dd className="mt-1 font-mono text-lg text-white sm:text-2xl">{current.within} / 12</dd>
          </div>
        </dl>
        <p className="mt-3 text-sm text-slate-200">{verdict}</p>
      </div>

      <figure className="mt-5">
        <figcaption className="flex flex-wrap gap-x-5 gap-y-2 text-xs">
          <span className="flex items-center gap-2 text-cyan-300"><span className="w-5 border-t-2" />Mean error</span>
          <span className="flex items-center gap-2 text-amber-300"><span className="w-5 border-t-2 border-dashed" />Worst site error</span>
          <span className="text-slate-300">Cycle {cycle}</span>
        </figcaption>
        <div className="mt-3 flex gap-2">
          <div className="flex flex-col justify-between py-1 text-right font-mono text-xs text-slate-400">
            <span>{ceiling.toFixed(2)}</span><span>0</span>
          </div>
          <div className="min-w-0 flex-1">
            <svg className="block h-40 w-full" viewBox="0 0 600 160" preserveAspectRatio="none" role="img"
              aria-label="Mean and worst site errors across 30 cycles. Move the cycle slider to inspect exact values.">
              {[8, 44, 80, 116, 152].map(v => <line key={v} x1="8" x2="592" y1={v} y2={v} stroke="#253449" />)}
              <line x1={x(cycle - 1)} x2={x(cycle - 1)} y1="4" y2="156" stroke="#cbd5e1" vectorEffect="non-scaling-stroke" />
              <polyline points={trace("worstError")} fill="none" stroke="#fcd34d" strokeDasharray="6 4" strokeWidth="2" vectorEffect="non-scaling-stroke" />
              <polyline points={trace("meanError")} fill="none" stroke="#67e8f9" strokeWidth="2" vectorEffect="non-scaling-stroke" />
            </svg>
          </div>
        </div>
        <div className="ml-9 flex justify-between font-mono text-xs text-slate-400"><span>1</span><span>Cycle</span><span>30</span></div>
      </figure>

      <table className="mt-4 w-full text-left font-mono text-xs text-slate-200 sm:text-sm">
        <caption className="pb-2 text-left font-sans text-sm text-slate-300">Local ⟨Z⟩ · Sites repeat in groups of three</caption>
        <thead className="text-slate-400">
          <tr><th scope="col" className="py-2 font-normal">Sites</th>
            {["Ring", "Patch", "Δ"].map(s => <th scope="col" key={s} className="text-right font-normal">{s}</th>)}</tr>
        </thead>
        <tbody>
          {[0, 1, 2].map(i => (
            <tr key={i} className="border-t border-slate-700/70">
              <th scope="row" className="py-3 font-normal">{[i, i + 3, i + 6, i + 9].join(", ")}</th>
              <td className="text-right">{fmt(current.full[i])}</td>
              <td className="text-right">{fmt(current.patch[i])}</td>
              <td className={Math.abs(current.delta[i]) > SITE_TOLERANCE ? "text-right text-amber-300" : "text-right text-cyan-300"}>
                {fmt(current.delta[i])}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <details className="mt-3 border-t border-slate-700 pt-3 text-sm leading-6 text-slate-300">
        <summary className="cursor-pointer text-cyan-300">Model and limits</summary>
        <p className="mt-2">The ring begins in the all-zero state. The angles (a, b, c) in radians are ({FLOQUET_DRIVES[drive].angles.map(fmt).join(", ")}).
          Each cycle has three layers. Each applies RX(a/3) then RZ(b/3) at every site and RZZ(c) on one of three alternating sets of edges.
          Open patches omit edges beyond their ends. Width 12 uses the full ring for both traces.</p>
        <p className="mt-2">Δ is patch minus ring. Mean error is the absolute mean of Δ. Worst site error is the largest absolute Δ.
          The 0.01 tolerance is illustrative. These are ideal statevector calculations with no sampled shots, noise model or hardware execution.</p>
      </details>
    </section>
  )
}
