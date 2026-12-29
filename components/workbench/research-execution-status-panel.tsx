"use client"

import { useCallback, useEffect, useState } from "react"
import type { QuantumAgentLabExecutionSummary } from "@/lib/osiris/research-execution-status"

// Borders and hues follow result-kind.css: filled for hardware, dashed for a simulator, dotted for a model.
const PROVENANCE_BADGE_STYLES: Record<string, string> = {
  HARDWARE_VERIFIED: "border-chart-5 bg-chart-5 text-primary-foreground",
  SIMULATED: "border-dashed border-primary bg-card text-primary",
  MODELED: "border-dotted border-chart-4 bg-card text-chart-4",
  ESTIMATED: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  MIXED_ESTIMATE: "border-amber-500/40 bg-amber-500/10 text-amber-300",
}

export function ResearchExecutionStatusPanel({ orgId }: { orgId?: string | null }) {
  const [summary, setSummary] = useState<QuantumAgentLabExecutionSummary | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    if (!orgId) return
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/osiris/execution-receipts?orgId=${encodeURIComponent(orgId)}`, {
        cache: "no-store",
      })
      const payload = await res.json()
      if (!res.ok || !payload?.ok) {
        setError(payload?.error ?? `HTTP ${res.status}`)
        return
      }
      setSummary(payload.summary as QuantumAgentLabExecutionSummary)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load execution status")
    } finally {
      setLoading(false)
    }
  }, [orgId])

  useEffect(() => {
    void refresh()
  }, [refresh])

  if (!orgId) {
    return (
      <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-4 text-xs text-slate-400">
        Select an active organization workspace to inspect governed <code className="font-mono">execution_receipts_v2</code> and{" "}
        <code className="font-mono">benchmark_runs</code>.
      </div>
    )
  }

  return (
    <section className="space-y-3 rounded-lg border border-slate-800 bg-slate-950/80 p-4 text-slate-200">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Quantum Agent Lab · Governed Research Execution Status
          </h3>
          <p className="text-[11px] text-slate-400">
            RFC 8785 JCS receipt ledger (<code className="font-mono">execution_receipts_v2</code>) &amp; multi-backend benchmarks (
            <code className="font-mono">benchmark_runs</code>)
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-[11px] text-slate-200 hover:border-slate-600 disabled:opacity-50"
        >
          {loading ? "Syncing..." : "Refresh"}
        </button>
      </div>

      {error && (
        <div className="rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {summary && (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {(
              [
                ["HARDWARE_VERIFIED", summary.countsByEvidenceClass.HARDWARE_VERIFIED],
                ["SIMULATED", summary.countsByEvidenceClass.SIMULATED],
                ["MODELED", summary.countsByEvidenceClass.MODELED],
                ["MIXED_ESTIMATE", summary.countsByEvidenceClass.MIXED_ESTIMATE],
                ["ACTIVE_NODES", summary.activeNodes],
              ] as const
            ).map(([label, count]) => (
              <div key={label} className="rounded border border-slate-800 bg-slate-900/60 p-2">
                <div className="font-mono text-[10px] text-slate-400">{label}</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-slate-100">{count}</div>
              </div>
            ))}
          </div>

          <div
            className={`rounded border px-3 py-1.5 font-mono text-[11px] ${
              summary.chainIntegrity.ok
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                : "border-rose-500/40 bg-rose-500/10 text-rose-300"
            }`}
          >
            {summary.chainIntegrity.ok
              ? `RFC 8785 JCS Chain Integrity: OK (${summary.chainIntegrity.verifiedCount} verified receipt(s))`
              : `Chain Integrity Alert (seq ${summary.chainIntegrity.brokenAtSequence}): ${summary.chainIntegrity.reason}`}
          </div>

          {summary.emptyStateReason === "NO_RECORDED_EXECUTIONS" ? (
            <div className="rounded border border-slate-800 bg-slate-900/40 p-3 text-xs text-slate-400">
              No <code className="font-mono">execution_receipts_v2</code> or <code className="font-mono">benchmark_runs</code> records are stored for
              this organization yet. Simulator, BlueQubit Tier-2, and hardware runs appear here only after authenticated receipt ingestion.
            </div>
          ) : (
            <div className="space-y-2">
              {summary.recentReceipts.map((rec) => (
                <div
                  key={rec.receipt_id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800 bg-slate-900/50 px-3 py-2 text-xs"
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 font-mono">
                      <span className="text-slate-200">{rec.receipt_id}</span>
                      <span className="text-[10px] text-slate-500">seq #{rec.ledger_sequence}</span>
                      <span className="text-[10px] text-slate-400">node:{rec.node_id}</span>
                    </div>
                    <div className="font-mono text-[10px] text-slate-500">
                      jcs:{rec.receipt_sha256.slice(0, 16)}… · qasm:{rec.qasm_sha256.slice(0, 12)}…
                    </div>
                  </div>
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                      PROVENANCE_BADGE_STYLES[rec.evidence_class] ?? "border-slate-700 text-slate-300"
                    }`}
                  >
                    {rec.evidence_class} · {rec.signature_status}
                  </span>
                </div>
              ))}

              {summary.recentBenchmarks.map((b) => (
                <div
                  key={b.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800/80 bg-slate-900/30 px-3 py-2 text-xs"
                >
                  <div>
                    <div className="font-medium text-slate-200">{b.title}</div>
                    <div className="font-mono text-[10px] text-slate-500">
                      {b.shots} shots · backends: {b.backends.join(", ")} · src:{b.source_sha256.slice(0, 12)}…
                    </div>
                  </div>
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                      PROVENANCE_BADGE_STYLES[b.evidence_class] ?? "border-slate-700 text-slate-300"
                    }`}
                  >
                    {b.evidence_class}
                  </span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}
