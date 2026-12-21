"use client"

import { useState } from "react"
import { EXERCISES, checkExercise, exerciseSource, type Exercise } from "@/lib/quantum/acceptance"

const button = "min-h-11 rounded-lg border border-slate-700 px-3 text-sm text-slate-200 hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-cyan-300"

export function AcceptancePanel() {
  const [task, setTask] = useState<Exercise>("idle_10ns")
  const [source, setSource] = useState(() => exerciseSource("idle_10ns", true))
  const [checked, setChecked] = useState(true)
  const result = checked ? checkExercise(task, source) : null

  function load(id: Exercise, altered: boolean) {
    setTask(id)
    setSource(exerciseSource(id, altered))
    setChecked(true)
  }

  return (
    <section aria-label="Circuit acceptance exercises" className="min-w-0 rounded-xl border border-slate-800 bg-[#0d141f] p-4 text-slate-100 sm:p-5">
      <p className="font-mono text-xs uppercase tracking-widest text-cyan-300">Public exercises · Ideal simulation</p>
      <h2 className="mt-2 text-xl font-semibold tracking-tight sm:text-2xl">Can the circuit pass both checks?</h2>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-300">
        Check the ordered instructions and the ideal output locally. Each exercise expects equal chances of 00 and 11.
        A timing error can leave those probabilities unchanged.
      </p>
      <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Select an exercise">
        {EXERCISES.map(({ id, title }) => (
          <button key={id} type="button" aria-pressed={id === task} onClick={() => load(id, true)}
            className={button + " aria-pressed:border-cyan-400/70 aria-pressed:bg-cyan-400/10 aria-pressed:text-cyan-200"}>
            {title}
          </button>
        ))}
      </div>
      <p className="my-4 text-sm leading-6 text-slate-300">{EXERCISES.find(row => row.id === task)?.goal}</p>
      <div className="grid min-w-0 gap-4 lg:grid-cols-[1.25fr_1fr]">
        <div className="min-w-0">
          <label className="block text-sm text-slate-200">
            Candidate · {"dna::}{::lang"} 0.5
            <textarea value={source} rows={14} autoCapitalize="none" autoCorrect="off" spellCheck={false} wrap="off"
              onChange={e => { setSource(e.target.value); setChecked(false) }}
              className="mt-2 block w-full resize-y overflow-auto rounded-lg border border-slate-700 bg-[#070d16] p-3 font-mono text-sm leading-5 text-slate-100 focus-visible:outline-2 focus-visible:outline-cyan-300" />
          </label>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="min-h-11 rounded-lg bg-cyan-300 px-4 text-sm font-semibold text-slate-950 hover:bg-cyan-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300"
              onClick={() => setChecked(true)}>Check circuit</button>
            <button type="button" className={button} onClick={() => load(task, true)}>Try altered</button>
            <button type="button" className={button} onClick={() => load(task, false)}>Load valid</button>
          </div>
        </div>
        <div className="min-w-0 rounded-lg border border-slate-800 bg-slate-950/50 p-4">
          <div role="status" aria-atomic="true">
            <h3 className={"text-lg font-semibold " + (!result ? "text-slate-300" : result.accepted ? "text-emerald-300" : "text-amber-300")}>
              {!result ? "Edited · check again" : result.accepted ? "Pass" : "Fail"}
            </h3>
            <p className="mt-1 text-sm leading-6 text-slate-200">{result?.reason ?? "Run the checks on your changes."}</p>
            {result?.wait != null && <p className="mt-2 break-all font-mono text-sm text-slate-300">Wait per wire · {result.wait} ns</p>}
          </div>
          {result?.probabilities && (
            <div className="mt-5">
              <p className="mb-2 text-xs uppercase tracking-wider text-slate-400">Ideal output · c1c0</p>
              {result.probabilities.map((p, i) => (
                <div key={i} className="grid grid-cols-[2rem_1fr_4rem] items-center gap-2 py-1.5 font-mono text-xs">
                  <span>{i.toString(2).padStart(2, "0")}</span>
                  <div className="h-2 overflow-hidden rounded bg-slate-800" aria-hidden="true">
                    <div className="h-full rounded bg-cyan-300" style={{ width: Math.min(p * 100, 100) + "%" }} />
                  </div>
                  <span className="text-right">{(p * 100).toFixed(1)}%</span>
                </div>
              ))}
              <p className="mt-3 text-sm text-slate-300">Total variation distance · {result.tv?.toExponential(2)}</p>
            </div>
          )}
          <p className="mt-5 border-t border-slate-800 pt-3 text-xs leading-5 text-slate-400">
            This two-wire checker accepts the example syntax only. The tolerance is 10⁻¹² for angles in radians and for total variation. Durations must match exactly.
            These public examples do not certify an agent or device.
          </p>
        </div>
      </div>
    </section>
  )
}
