"use client"

import { Fragment, useCallback, useEffect, useRef, useState } from "react"
import { ChevronDown, ChevronRight, Download, Loader2, Play, Scale } from "lucide-react"
import { decisionMatrixToCsv, type DecisionMatrixResult } from "@/lib/quantum/decision-matrix"
import { runSimulationJob } from "@/lib/quantum/sim-client"
import { EvidenceBadge } from "./evidence-badge"

/**
 * Client-side, offline Decision Matrix (Statevector · IBM Heron r2 heavy-hex · QCCD all-to-all).
 * Runs in the shared simulation Web Worker; no network request is made. CSV export is built in the browser.
 */
export function DecisionMatrixPanel({ source }: { source: string }) {
  const [shots, setShots] = useState(1024)
  const [seed, setSeed] = useState(42)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<DecisionMatrixResult | null>(null)
  const [runInfo, setRunInfo] = useState<{ executor: string; computeMs: number; fallbackReason?: string } | null>(null)
  const [openRows, setOpenRows] = useState<Record<string, boolean>>({})
  const requestId = useRef(0)

  const compute = useCallback(
    async (src: string, nShots: number, nSeed: number) => {
      const id = ++requestId.current
      setBusy(true)
      setError(null)
      const run = await runSimulationJob({ kind: "matrix", source: src, shots: nShots, seed: nSeed })
      if (id !== requestId.current) return
      setBusy(false)
      setRunInfo({ executor: run.executor, computeMs: run.computeMs, fallbackReason: run.fallbackReason })
      if (!run.result.ok) {
        setResult(null)
        setError(run.result.error)
        return
      }
      setResult(run.result)
    },
    [],
  )

  // Compute once for the source this panel was opened with (the parent re-mounts it per circuit).
  const initial = useRef({ source, shots, seed })
  useEffect(() => {
    const { source: s, shots: sh, seed: sd } = initial.current
    void compute(s, sh, sd)
  }, [compute])

  const downloadCsv = () => {
    if (!result) return
    const blob = new Blob([decisionMatrixToCsv(result)], { type: "text/csv;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `decision-matrix-${result.sourceSha256.slice(0, 10)}-seed${result.seed}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="space-y-3 text-xs" data-testid="decision-matrix">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Scale className="h-4 w-4 text-cyan-400" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-slate-100">Decision Matrix: Statevector · IBM Heron r2 · QCCD trapped-ion</h3>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-0.5 text-[10px] text-slate-400">
            Shots
            <input
              type="number"
              min={1}
              max={50000}
              value={shots}
              onChange={(e) => setShots(Math.max(1, Math.min(50000, Number(e.target.value) || 1024)))}
              className="w-24 rounded border border-[#223049] bg-[#070a10] px-1.5 py-1 font-mono text-[11px] text-slate-200"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10px] text-slate-400">
            Seed
            <input
              type="number"
              min={0}
              value={seed}
              onChange={(e) => setSeed(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
              className="w-24 rounded border border-[#223049] bg-[#070a10] px-1.5 py-1 font-mono text-[11px] text-slate-200"
            />
          </label>
          <button
            type="button"
            onClick={() => void compute(source, shots, seed)}
            disabled={busy}
            className="inline-flex items-center gap-1 rounded-md bg-cyan-500 px-2.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-60"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            Compute (offline)
          </button>
          <button
            type="button"
            onClick={downloadCsv}
            disabled={!result || busy}
            data-testid="decision-matrix-csv"
            className="inline-flex items-center gap-1 rounded-md border border-[#24324c] bg-[#101828] px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-cyan-500/40 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" /> Export CSV
          </button>
        </div>
      </div>

      <p className="text-[11px] text-slate-400">
        Same source and shots in every column. Labels: <EvidenceBadge label="MEASURED" /> from running the engine on this source ·{" "}
        <EvidenceBadge label="MODELED" /> from a stated formula · <EvidenceBadge label="ESTIMATED" /> heuristic or illustrative preset ·{" "}
        <EvidenceBadge label="UNAVAILABLE" /> not supported by the model. Expand a row for its formula, parameters and sources.
      </p>

      {error && (
        <p role="alert" className="rounded border border-red-500/40 bg-red-950/20 px-2 py-1.5 font-mono text-red-300">
          {error}
        </p>
      )}

      {busy && !result && <p className="text-slate-400">Computing in the browser…</p>}

      {result && (
        <div className="overflow-x-auto rounded-lg border border-[#1a2436]">
          <table className="w-full min-w-[720px] border-collapse text-left">
            <thead>
              <tr className="border-b border-[#1a2436] bg-[#0e1422] align-top">
                <th scope="col" className="w-[26%] px-2 py-2 font-medium text-slate-400">
                  Metric
                </th>
                {result.columns.map((c) => (
                  <th key={c.id} scope="col" className="px-2 py-2">
                    <div className="font-semibold text-slate-100">{c.displayName}</div>
                    <div className="mt-0.5 text-[10px] font-normal leading-snug text-slate-400">{c.topology}</div>
                    <div className="mt-0.5 text-[10px] font-normal leading-snug text-slate-500">Compiler: {c.compiler}</div>
                    <div className="mt-0.5 text-[10px] font-normal leading-snug text-slate-500">Noise: {c.noiseModel}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rows.map((row) => {
                const open = Boolean(openRows[row.id])
                return (
                  <Fragment key={row.id}>
                    <tr className="border-b border-[#1a2436]/70 align-top" data-row-id={row.id}>
                      <th scope="row" className="px-2 py-1.5 font-normal">
                        <button
                          type="button"
                          aria-expanded={open}
                          aria-controls={`assumptions-${row.id}`}
                          onClick={() => setOpenRows((p) => ({ ...p, [row.id]: !p[row.id] }))}
                          className="flex items-start gap-1 text-left text-slate-200 hover:text-cyan-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cyan-400"
                        >
                          {open ? <ChevronDown className="mt-0.5 h-3 w-3 shrink-0" /> : <ChevronRight className="mt-0.5 h-3 w-3 shrink-0" />}
                          <span>
                            {row.metric}
                            <span className="block text-[10px] text-slate-500">{row.unit} · assumptions</span>
                          </span>
                        </button>
                      </th>
                      {result.columns.map((c) => {
                        const cell = row.cells[c.id]
                        return (
                          <td key={c.id} className="px-2 py-1.5" title={cell.note}>
                            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-slate-100">
                              <span>{cell.display}</span>
                              <EvidenceBadge label={cell.label} />
                            </div>
                            {cell.note && <div className="mt-0.5 text-[10px] leading-snug text-slate-500">{cell.note}</div>}
                          </td>
                        )
                      })}
                    </tr>
                    {open && (
                      <tr id={`assumptions-${row.id}`} className="border-b border-[#1a2436]/70 bg-[#0a0f1a]">
                        <td colSpan={result.columns.length + 1} className="px-3 py-2">
                          <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-slate-300">
                            {row.assumptions.map((a) => (
                              <li key={a}>{a}</li>
                            ))}
                          </ul>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {result && (
        <div className="space-y-0.5 font-mono text-[10px] text-slate-500">
          <div>
            source sha256 {result.sourceSha256.slice(0, 16)}… · qasm sha256 {result.qasmSha256.slice(0, 16)}… · {result.numQubits} qubits ·{" "}
            {result.shots} shots · seed {result.seed} · assumptions recorded {result.assumptionsAsOf}
          </div>
          {runInfo && (
            <div data-testid="decision-matrix-executor">
              Executor: {runInfo.executor} · {runInfo.computeMs.toFixed(0)} ms{runInfo.fallbackReason ? ` · fallback: ${runInfo.fallbackReason}` : ""}
            </div>
          )}
          <div className="text-amber-300/80">{result.ownerReview}</div>
        </div>
      )}
    </div>
  )
}
