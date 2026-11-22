"use client"

import { useState } from "react"
import { BarChart3, Download, Loader2, Play, ShieldAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { QUANTUM_TEMPLATES } from "@/lib/quantum/engine"
import {
  BENCHMARK_BACKENDS,
  BENCHMARK_SIMULATOR_PROFILES,
  type BackendBenchmarkEntry,
  type BenchmarkBackend,
} from "@/lib/osiris/benchmarks"

interface BenchmarkMatrixProps {
  orgId?: string
  workspaceId?: string
  initialSource?: string
}

interface BenchmarkResponse {
  ok: boolean
  error?: string
  savedRunId?: string | null
  sourceSha256?: string
  qasmSha256?: string
  numQubits?: number
  results?: BackendBenchmarkEntry[]
}

export function BenchmarkMatrix({ orgId, workspaceId, initialSource }: BenchmarkMatrixProps) {
  const [title, setTitle] = useState("Multi-Backend Circuit Benchmark")
  const [source, setSource] = useState(initialSource ?? QUANTUM_TEMPLATES[0].source)
  const [shots, setShots] = useState(1024)
  const [seed, setSeed] = useState(42)
  const [selectedBackends, setSelectedBackends] = useState<BenchmarkBackend[]>([
    "statevector",
    "depolarizing",
    "heron_r2",
    "qccd",
    "ibm_fez",
    "quantinuum_h2_1",
  ])
  const [persist, setPersist] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [response, setResponse] = useState<BenchmarkResponse | null>(null)

  const toggleBackend = (backend: BenchmarkBackend) => {
    setSelectedBackends((prev) => {
      if (prev.includes(backend)) {
        return prev.length > 1 ? prev.filter((b) => b !== backend) : prev
      }
      if (prev.length >= 6) return prev
      return [...prev, backend]
    })
  }

  const runBenchmark = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch("/api/osiris/benchmarks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          orgId: orgId || undefined,
          workspaceId: workspaceId || undefined,
          title: title.trim() || "Multi-Backend Circuit Benchmark",
          source,
          shots,
          seed,
          backends: selectedBackends,
          persist: Boolean(persist && orgId),
        }),
      })
      const data = (await res.json().catch(() => null)) as BenchmarkResponse | null
      if (!res.ok || !data?.ok) {
        setError(data?.error ?? `Benchmark failed (${res.status})`)
        return
      }
      setResponse(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error executing benchmark")
    } finally {
      setBusy(false)
    }
  }

  const exportCsv = async () => {
    setError(null)
    try {
      const res = await fetch("/api/osiris/benchmarks?format=csv", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          title: title.trim() || "Multi-Backend Circuit Benchmark",
          source,
          shots,
          seed,
          backends: selectedBackends,
          persist: false,
          format: "csv",
        }),
      })
      if (!res.ok) {
        setError(`CSV export failed (${res.status})`)
        return
      }
      const csv = await res.text()
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement("a")
      anchor.href = url
      anchor.download = `benchmark-matrix-${response?.sourceSha256?.slice(0, 10) ?? "export"}.csv`
      anchor.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      setError(err instanceof Error ? err.message : "CSV export error")
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-card/60 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-cyan-400" />
            <h3 className="text-sm font-semibold">Backend Comparison (Simulated + Static Cost Estimates)</h3>
            <Badge variant="outline" className="font-mono text-[10px]">
              SIMULATED + ILLUSTRATIVE ESTIMATES
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Load circuit template"
              onChange={(e) => {
                const tpl = QUANTUM_TEMPLATES.find((t) => t.id === e.target.value)
                if (tpl) {
                  setSource(tpl.source)
                  setTitle(`${tpl.title} Benchmark`)
                }
              }}
              className="rounded border border-border bg-background px-2 py-1 text-xs"
              defaultValue={QUANTUM_TEMPLATES[0].id}
            >
              {QUANTUM_TEMPLATES.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.title} ({tpl.qubits}q)
                </option>
              ))}
            </select>
            <Button size="sm" onClick={() => void runBenchmark()} disabled={busy} className="gap-1.5">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              Run Matrix
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void exportCsv()}
              disabled={busy}
              className="gap-1.5 bg-transparent"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </Button>
          </div>
        </div>

        <div className="grid gap-3 md:grid-cols-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">Benchmark Title</span>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="rounded border border-border bg-background px-2 py-1.5 text-xs"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">Shots (64 – 50,000)</span>
            <input
              type="number"
              min={64}
              max={50000}
              step={64}
              value={shots}
              onChange={(e) => setShots(Math.max(64, Number(e.target.value) || 1024))}
              className="rounded border border-border bg-background px-2 py-1.5 font-mono text-xs"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">Deterministic Seed</span>
            <input
              type="number"
              min={0}
              value={seed}
              onChange={(e) => setSeed(Math.max(0, Number(e.target.value) || 0))}
              className="rounded border border-border bg-background px-2 py-1.5 font-mono text-xs"
            />
          </label>
        </div>

        <div className="space-y-1.5">
          <div className="text-xs text-muted-foreground">
            Select up to 6 backends (simulators execute deterministically; hardware targets return static cost/queue estimates without submitting QPU jobs):
          </div>
          <div className="flex flex-wrap gap-1.5">
            {BENCHMARK_BACKENDS.map((backend) => {
              const active = selectedBackends.includes(backend)
              const isSim = (BENCHMARK_SIMULATOR_PROFILES as readonly string[]).includes(backend)
              return (
                <button
                  key={backend}
                  type="button"
                  onClick={() => toggleBackend(backend)}
                  className={`rounded-md border px-2.5 py-1 font-mono text-[11px] transition ${
                    active
                      ? isSim
                        ? "border-cyan-500/60 bg-cyan-500/20 text-cyan-200"
                        : "border-amber-500/60 bg-amber-500/20 text-amber-200"
                      : "border-border bg-background text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {backend} {isSim ? "· sim" : "· est"}
                </button>
              )
            })}
          </div>
        </div>

        <textarea
          value={source}
          onChange={(e) => setSource(e.target.value)}
          rows={6}
          spellCheck={false}
          aria-label="Circuit source code for benchmark"
          className="w-full rounded border border-border bg-background p-2.5 font-mono text-xs"
        />

        {orgId && (
          <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={persist}
              onChange={(e) => setPersist(e.target.checked)}
              className="rounded border-border"
            />
            Persist benchmark run to organization ledger (`public.benchmark_runs`)
          </label>
        )}

        <div className="rounded-md border border-border/70 bg-background/60 p-2.5 text-[11px] font-mono text-muted-foreground space-y-1">
          <div>
            <strong className="text-foreground">Illustrative simulator noise presets (not hardware telemetry):</strong>{" "}
            statevector (p1q=0, p2q=0, p_ro=0) · depolarizing (0.002 / 0.010 / 0.015) · heron_r2 (0.001 / 0.006 / 0.012) ·
            qccd (0.0003 / 0.0015 / 0.003).
          </div>
          <div>
            <strong className="text-foreground">Overlap vs Ideal (classicalOverlap):</strong> Bhattacharyya coefficient
            Σ√(p_sim(x)·p_ideal(x)) between noisy and noiseless sampled bitstrings.
          </div>
          <div>
            <strong className="text-foreground">HQC &amp; cost model:</strong> Quantinuum H-Series formula HQC = 5 +
            shots·(N_1q + 10·N_2q + 5·N_m)/5000 (Helios shown with illustrative 1.5× headroom; illustrative $10/HQC &amp;
            static placeholder queue durations — no hardware job is submitted).
          </div>
        </div>

        {error && (
          <p role="alert" className="flex items-center gap-1.5 text-xs text-destructive">
            <ShieldAlert className="h-3.5 w-3.5" />
            {error}
          </p>
        )}
      </div>

      {response?.results && response.results.length > 0 && (
        <div className="rounded-lg border border-border bg-card/50 p-4 space-y-3 overflow-x-auto">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-muted-foreground">
            <span>source_sha256: {response.sourceSha256?.slice(0, 16)}...</span>
            <span>
              qubits: {response.numQubits} {response.savedRunId ? `· saved: ${response.savedRunId.slice(0, 8)}` : ""}
            </span>
          </div>

          <table className="w-full text-left text-xs font-mono border-collapse">
            <thead>
              <tr className="border-b border-border text-muted-foreground">
                <th className="py-2 pr-3">Backend</th>
                <th className="py-2 pr-3">Evidence</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Depth / 2Q</th>
                <th className="py-2 pr-3">Overlap vs Ideal</th>
                <th className="py-2 pr-3">Est. Cost</th>
                <th className="py-2 pr-3">Queue / Latency</th>
                <th className="py-2">Top Outcomes</th>
              </tr>
            </thead>
            <tbody>
              {response.results.map((row) => (
                <tr key={row.backend} className="border-b border-border/50 align-top">
                  <td className="py-2 pr-3 font-semibold text-foreground">{row.backend}</td>
                  <td className="py-2 pr-3">
                    <Badge
                      variant="outline"
                      className={
                        row.evidenceClass === "SIMULATED"
                          ? "border-cyan-500/40 text-cyan-300 text-[10px]"
                          : "border-amber-500/40 text-amber-300 text-[10px]"
                      }
                    >
                      {row.evidenceClass}
                    </Badge>
                  </td>
                  <td className="py-2 pr-3 text-[11px]">{row.status}</td>
                  <td className="py-2 pr-3">
                    d={row.depth} · 2Q={row.twoQubitGates}
                  </td>
                  <td className="py-2 pr-3">
                    {row.classicalOverlap !== null ? `${(row.classicalOverlap * 100).toFixed(2)}%` : "— (est only)"}
                  </td>
                  <td className="py-2 pr-3">
                    ${row.estimatedCostUsd.toFixed(2)}
                    {row.estimatedHqc !== null ? ` (${row.estimatedHqc} HQC)` : ""}
                  </td>
                  <td className="py-2 pr-3">
                    {row.estimatedQueueSec !== null ? `${row.estimatedQueueSec}s` : "—"} / {row.wallClockMs}ms
                  </td>
                  <td className="py-2 text-[11px] text-muted-foreground">
                    {row.topOutcomes.length > 0
                      ? row.topOutcomes
                          .slice(0, 3)
                          .map((o) => `${o.bitstring}:${(o.share * 100).toFixed(1)}%`)
                          .join(", ")
                      : row.note}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
