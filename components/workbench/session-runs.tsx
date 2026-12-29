"use client"

import { useState } from "react"
import { compareRuns, reproducedRun, RESULT_KIND_TEXT, type SessionRun } from "@/lib/workbench/result-provenance"
import { HashValue } from "./hash-value"
import { FactList, ResultKindBadge } from "./result-kind"

const percent = (value: number) => (value * 100).toFixed(1) + "%"

function Comparison({ a, b }: { a: SessionRun; b: SessionRun }) {
  const result = compareRuns(a, b)
  const shown = result.outcomes.slice(0, 8)
  return (
    <section aria-label={`Run ${a.number} compared with run ${b.number}`} data-testid="run-comparison"
      className="space-y-2 rounded-lg border border-border bg-card p-3 text-xs">
      <h3 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
        Run {a.number} <ResultKindBadge kind={a.kind} /> and run {b.number} <ResultKindBadge kind={b.kind} />
      </h3>
      {result.cautions.map((text) => <p key={text} className="font-medium text-accent">{text}</p>)}
      {result.differences.length === 0
        ? <p>Same file, source and settings.</p>
        : (
          <table className="w-full text-left">
            <caption className="sr-only">Settings that differ</caption>
            <thead><tr><th scope="col">Differs</th><th scope="col">Run {a.number}</th><th scope="col">Run {b.number}</th></tr></thead>
            <tbody>
              {result.differences.map((d) => (
                <tr key={d.label} className="border-t border-border">
                  <th scope="row" className="py-1 font-medium">{d.label}</th><td>{d.a}</td><td>{d.b}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      {result.distance !== null && (
        <>
          <p title="Total variation distance: half the sum of the absolute differences between the two sampled distributions.">
            Distribution difference <strong className="font-mono">{percent(result.distance)}</strong>
            <span className="text-muted-foreground"> · 0% is identical, 100% shares no outcome. Includes sampling noise.</span>
          </p>
          <table className="w-full text-left font-mono">
            <caption className="sr-only">Outcome shares in each run</caption>
            <thead><tr><th scope="col">Outcome</th><th scope="col">Run {a.number}</th><th scope="col">Run {b.number}</th></tr></thead>
            <tbody>
              {shown.map((o) => (
                <tr key={o.bitstring} className="border-t border-border">
                  <th scope="row" className="max-w-40 overflow-x-auto py-1 font-medium">|{o.bitstring}⟩</th>
                  <td>{percent(o.a)}</td><td>{percent(o.b)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {result.outcomes.length > shown.length && <p className="text-muted-foreground">{result.outcomes.length - shown.length} smaller outcomes not shown.</p>}
        </>
      )}
    </section>
  )
}

/** This browser session's runs. Nothing is stored: a reload clears the list, and receipts stay the durable record. */
export function SessionRuns({ runs }: { runs: readonly SessionRun[] }) {
  const [picked, setPicked] = useState<number[]>([])
  const chosen = picked.map((n) => runs.find((r) => r.number === n)).filter((r): r is SessionRun => Boolean(r))
  // Selecting a third run replaces the older of the two.
  const toggle = (n: number) => setPicked((prev) => prev.includes(n) ? prev.filter((x) => x !== n) : [...prev.slice(-1), n])

  if (!runs.length) return <p className="p-3 text-sm text-muted-foreground">No runs yet. Run the circuit to start this session&apos;s history.</p>
  return (
    <div className="space-y-3 p-3" data-testid="session-runs">
      <p className="text-xs text-muted-foreground">
        Select two runs to compare them. This list clears when you reload the page. It holds browser simulations and dry runs;
        hardware jobs are not run from here.
      </p>
      {chosen.length === 2 && <Comparison a={chosen[0]} b={chosen[1]} />}
      <ol className="space-y-2">
        {runs.map((run) => {
          const repeat = reproducedRun(runs, run)
          return (
            <li key={run.number} data-kind={run.kind} className="space-y-1.5 rounded-lg border border-border bg-card p-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex min-h-6 items-center gap-1.5 font-semibold">
                  <input type="checkbox" checked={picked.includes(run.number)} onChange={() => toggle(run.number)}
                    aria-label={`Compare run ${run.number}, ${RESULT_KIND_TEXT[run.kind].label.toLowerCase()}, ${run.filename}`} />
                  Run {run.number}
                </label>
                <ResultKindBadge kind={run.kind} />
                <span className="font-mono">{run.filename}</span>
                <time dateTime={run.at} className="text-muted-foreground">{new Date(run.at).toLocaleTimeString()}</time>
                <strong className="ml-auto font-mono">{run.summary}</strong>
              </div>
              <FactList facts={run.facts} label={`Run ${run.number} conditions`} />
              <div className="flex flex-wrap items-center gap-1.5">
                {run.outputSha256 && <HashValue label="Result" value={run.outputSha256}
                  title="Covers counts, shots, seed, noise and OpenQASM. An identical rerun gives the same value." />}
                {run.receiptSha256 && <HashValue label="Receipt" value={run.receiptSha256}
                  title="Covers the whole receipt, including its creation time. Every run gets a new value." />}
                <HashValue label="Source" value={run.sourceSha256} />
                {repeat && <span className="font-medium text-secondary">Reproduces run {repeat.number}</span>}
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
