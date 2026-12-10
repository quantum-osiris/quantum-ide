"use client"

import { useState } from "react"
import { Cloud, Loader2, ShieldAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { ADAPTIVE_QEC_SOURCE, ADAPTIVE_QEC_TITLE } from "@/lib/quantum/adaptive-qec"
import { QUANTUM_TEMPLATES } from "@/lib/quantum/engine"
import {
  BENCHMARK_BACKENDS,
  type BackendBenchmarkEntry,
  type BenchmarkBackend,
} from "@/lib/osiris/benchmarks"
import { DecisionMatrixPanel } from "./decision-matrix"

interface BenchmarkMatrixProps {
  orgId?: string
  workspaceId?: string
  initialSource?: string
  controlledShots?: number
  controlledSeed?: number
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

const STANDALONE_TEMPLATES = [
  { id: "adaptive-qec", title: `${ADAPTIVE_QEC_TITLE} (5q)`, source: ADAPTIVE_QEC_SOURCE },
  ...QUANTUM_TEMPLATES.map((tpl) => ({ id: tpl.id, title: `${tpl.title} (${tpl.qubits}q)`, source: tpl.source })),
]

/**
 * Primary view: client-side, offline Decision Matrix (Statevector, IBM Heron r2 heavy-hex, QCCD all-to-all)
 * computed in the browser Web Worker with parameters from `lib/config/backend-assumptions.ts`.
 *
 * When signed in (`orgId` present), an optional persistence panel can save a multi-backend run to the
 * organization ledger via `POST /api/osiris/benchmarks`.
 */
export function BenchmarkMatrix({
  orgId,
  workspaceId,
  initialSource,
  controlledShots,
  controlledSeed,
}: BenchmarkMatrixProps) {
  const [standaloneSource, setStandaloneSource] = useState(initialSource ?? ADAPTIVE_QEC_SOURCE)
  const effectiveSource = initialSource ?? standaloneSource

  const [title, setTitle] = useState("Multi-Backend Circuit Benchmark")
  const [shots, setShots] = useState(1024)
  const [seed, setSeed] = useState(42)
  const [selectedBackends] = useState<BenchmarkBackend[]>([
    "statevector",
    "heron_r2",
    "qccd",
  ])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [response, setResponse] = useState<BenchmarkResponse | null>(null)

  const persistToOrgLedger = async () => {
    if (!orgId) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch("/api/osiris/benchmarks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          orgId,
          workspaceId: workspaceId || undefined,
          title: title.trim() || "Multi-Backend Circuit Benchmark",
          source: effectiveSource,
          shots,
          seed,
          backends: selectedBackends,
          persist: true,
        }),
      })
      const data = (await res.json().catch(() => null)) as BenchmarkResponse | null
      if (!res.ok || !data?.ok) {
        setError(data?.error ?? `Benchmark persistence failed (${res.status})`)
        return
      }
      setResponse(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error persisting benchmark")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      {initialSource === undefined && (
        <div className="rounded-lg border border-border bg-card/60 p-3 space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-slate-200">Circuit Source (Offline Decision Matrix)</span>
            <select
              aria-label="Load circuit template"
              onChange={(e) => {
                const tpl = STANDALONE_TEMPLATES.find((t) => t.id === e.target.value)
                if (tpl) {
                  setStandaloneSource(tpl.source)
                  setTitle(`${tpl.title} Benchmark`)
                }
              }}
              className="rounded border border-border bg-background px-2 py-1 text-xs"
              defaultValue={STANDALONE_TEMPLATES[0].id}
            >
              {STANDALONE_TEMPLATES.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.title}
                </option>
              ))}
            </select>
          </div>
          <textarea
            value={standaloneSource}
            onChange={(e) => setStandaloneSource(e.target.value)}
            rows={5}
            spellCheck={false}
            aria-label="Circuit source code for benchmark"
            className="w-full rounded border border-border bg-background p-2 font-mono text-xs"
          />
        </div>
      )}

      <DecisionMatrixPanel
        source={effectiveSource}
        controlledShots={controlledShots}
        controlledSeed={controlledSeed}
      />

      {orgId && (
        <details className="rounded-lg border border-border bg-card/40 p-3 text-xs">
          <summary className="cursor-pointer font-medium text-slate-200 flex items-center gap-2">
            <Cloud className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
            <span>Optional: Persist benchmark snapshot to organization ledger (`public.benchmark_runs`)</span>
            <Badge variant="outline" className="font-mono text-[10px] ml-auto">
              SIGNED-IN CLOUD LEDGER
            </Badge>
          </summary>
          <div className="mt-3 space-y-2">
            <div className="grid gap-2 sm:grid-cols-3">
              <label className="flex flex-col gap-1">
                <span className="text-muted-foreground">Run Title</span>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="rounded border border-border bg-background px-2 py-1 text-xs"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-muted-foreground">Shots ({BENCHMARK_BACKENDS.length} profiles available)</span>
                <input
                  type="number"
                  min={64}
                  max={50000}
                  value={shots}
                  onChange={(e) => setShots(Math.max(64, Number(e.target.value) || 1024))}
                  className="rounded border border-border bg-background px-2 py-1 font-mono text-xs"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-muted-foreground">Seed</span>
                <input
                  type="number"
                  min={0}
                  value={seed}
                  onChange={(e) => setSeed(Math.max(0, Number(e.target.value) || 0))}
                  className="rounded border border-border bg-background px-2 py-1 font-mono text-xs"
                />
              </label>
            </div>
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={() => void persistToOrgLedger()} disabled={busy} className="gap-1.5">
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Cloud className="h-3.5 w-3.5" />}
                Save to Organization Ledger
              </Button>
              {response?.savedRunId && (
                <span className="font-mono text-[11px] text-emerald-300">
                  Saved run ID: {response.savedRunId}
                </span>
              )}
            </div>
            {error && (
              <p role="alert" className="flex items-center gap-1.5 text-xs text-destructive">
                <ShieldAlert className="h-3.5 w-3.5" />
                {error}
              </p>
            )}
          </div>
        </details>
      )}
    </div>
  )
}
