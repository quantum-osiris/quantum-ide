"use client"

import { useOsirisCliHistory } from "@/hooks/use-osiris-cli-history"
import type { CliRunRecord } from "@/hooks/use-osiris-cli-stream"
import { ResultKindBadge } from "./result-kind"

export function OsirisRunHistory({
  orgId,
  projectId,
  selectedRunId,
  onSelectRun,
}: {
  orgId: string | null
  projectId?: string | null
  selectedRunId?: string | null
  onSelectRun?: (run: CliRunRecord) => void
}) {
  const { runs, loading, error, refresh } = useOsirisCliHistory(orgId, projectId)

  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-950/80 p-3 text-xs font-mono">
      <div className="mb-2 flex items-center justify-between">
        <span className="font-semibold text-zinc-200">Quantum Agent Lab CLI Run History</span>
        <button
          type="button"
          onClick={() => {
            void refresh()
          }}
          disabled={!orgId || loading}
          className="rounded border border-zinc-700 px-2 py-0.5 text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40"
        >
          {loading ? "Loading..." : "Refresh"}
        </button>
      </div>

      {!orgId && (
        <p className="text-zinc-500">
          Enter an organization UUID and sign in to view tenant-isolated CLI runs.
        </p>
      )}
      {error && <p className="text-red-400">{error}</p>}
      {orgId && !loading && !error && runs.length === 0 && (
        <p className="text-zinc-500">No CLI runs recorded for this workspace yet.</p>
      )}

      <div className="space-y-2">
        {runs.map((run) => {
          const isSelected = selectedRunId === run.id
          return (
            <button
              key={run.id}
              type="button"
              onClick={() => onSelectRun?.(run)}
              className={`w-full rounded border p-2 text-left transition ${
                isSelected
                  ? "border-cyan-500/70 bg-cyan-950/20"
                  : "border-zinc-800/80 bg-zinc-900/50 hover:border-zinc-700"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                      run.exit_code === 0
                        ? "bg-emerald-950 text-emerald-300"
                        : "bg-red-950 text-red-300"
                    }`}
                  >
                    {run.exit_code === 0 ? "OK" : `EXIT ${run.exit_code ?? "?"}`}
                  </span>
                  <span className="text-cyan-300">osiris {run.command}</span>
                  <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                    Tier {run.governance_tier}
                  </span>
                  {run.hardware || run.evidence_class === "SIMULATED" ? (
                    <ResultKindBadge kind={run.hardware ? "hardware" : "simulator"}>
                      {run.hardware ? "HARDWARE" : run.evidence_class}
                    </ResultKindBadge>
                  ) : (
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">{run.evidence_class}</span>
                  )}
                </div>
                <span className="text-zinc-500">
                  {run.duration_ms !== null ? `${run.duration_ms}ms` : "—"} ·{" "}
                  {run.artifact_sha256 ? `${run.artifact_sha256.slice(0, 10)}…` : "no-digest"}
                </span>
              </div>
              {run.stdout_excerpt && (
                <pre className="mt-1.5 max-h-24 overflow-auto whitespace-pre-wrap text-[11px] text-zinc-300">
                  {run.stdout_excerpt}
                </pre>
              )}
              {run.stderr_excerpt && (
                <pre className="mt-1 max-h-20 overflow-auto whitespace-pre-wrap text-[11px] text-red-400">
                  {run.stderr_excerpt}
                </pre>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}
