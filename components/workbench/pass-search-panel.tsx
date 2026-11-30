"use client"

import { useMemo } from "react"
import { CheckCircle2, FlaskConical, ShieldAlert } from "lucide-react"
import { PASS_DESCRIPTIONS, searchPassOrderings, type PassCandidate } from "@/lib/quantum/optimizer"
import { runAdaptiveQecDemo } from "@/lib/quantum/adaptive-qec"
import { EvidenceBadge } from "./evidence-badge"

function MetricsRow({ label, cand }: { label: string; cand: PassCandidate | null }) {
  if (!cand) return null
  return (
    <tr className="border-b border-[#182234]/70">
      <td className="py-1 pr-3 text-slate-300">{label}</td>
      <td className="py-1 pr-3 text-slate-400">{cand.passes.length ? cand.passes.join(" → ") : "—"}</td>
      <td className="py-1 pr-3 text-right">{cand.metrics.depth}</td>
      <td className="py-1 pr-3 text-right">{cand.metrics.twoQubitGates}</td>
      <td className="py-1 pr-3 text-right">{cand.metrics.threeQubitGates}</td>
      <td className="py-1 pr-3 text-right">{cand.metrics.totalOps}</td>
      <td className="py-1 text-right text-slate-300">{cand.fitness}</td>
    </tr>
  )
}

/**
 * Seeded search over orderings of three deterministic, unitary-preserving passes. Preview only: the editor
 * is never changed from here. Every number is measured by compileSource on the emitted OpenQASM 3.0.
 */
export function PassSearchPanel({ source }: { source: string }) {
  const result = useMemo(() => searchPassOrderings(source), [source])
  if (!result.ok) {
    return (
      <div className="border-t border-[#182234] p-3 text-xs text-slate-400" data-testid="pass-search-panel">
        Pass search not run: {result.error ?? "the circuit did not compile."}
      </div>
    )
  }
  const eq = result.equivalence
  const base = result.baseline
  const best = result.best
  return (
    <div className="border-t border-[#182234] p-3 space-y-2 text-xs" data-testid="pass-search-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-slate-100">
          <FlaskConical className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
          Seeded pass-ordering search (deterministic)
          <EvidenceBadge label="MEASURED" />
        </div>
        <span className="font-mono text-[10px] text-slate-400">
          seed {result.seed} · population {result.population} · {result.generations} generations · {result.evaluations} orderings evaluated
        </span>
      </div>
      {result.skippedReason ? (
        <p className="text-slate-400">Search skipped: {result.skippedReason}.</p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full font-mono text-[11px] text-slate-200">
              <thead>
                <tr className="border-b border-[#182234] text-left text-slate-400">
                  <th className="py-1 pr-3 font-normal">Circuit</th>
                  <th className="py-1 pr-3 font-normal">Passes</th>
                  <th className="py-1 pr-3 text-right font-normal">Depth</th>
                  <th className="py-1 pr-3 text-right font-normal">2Q</th>
                  <th className="py-1 pr-3 text-right font-normal">3Q</th>
                  <th className="py-1 pr-3 text-right font-normal">Ops</th>
                  <th className="py-1 text-right font-normal">Fitness</th>
                </tr>
              </thead>
              <tbody>
                <MetricsRow label="Baseline (as lowered)" cand={base} />
                <MetricsRow label="Fixed pipeline" cand={result.fixedPipeline} />
                <MetricsRow label={`Search best (gen ${result.bestFoundInGeneration})`} cand={best} />
              </tbody>
            </table>
          </div>
          {base && best && (
            <p className="text-slate-300" data-testid="pass-search-summary">
              Depth {base.metrics.depth} → {best.metrics.depth} · 2Q {base.metrics.twoQubitGates} → {best.metrics.twoQubitGates} · ops{" "}
              {base.metrics.totalOps} → {best.metrics.totalOps}
            </p>
          )}
          <div
            className={`flex items-start gap-1.5 rounded-md border px-2 py-1.5 ${
              eq?.status === "EQUIVALENT"
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                : eq?.status === "NOT_EQUIVALENT"
                  ? "border-red-500/40 bg-red-950/30 text-red-200"
                  : "border-amber-500/30 bg-amber-500/10 text-amber-200"
            }`}
            data-testid="pass-search-equivalence"
          >
            {eq?.status === "EQUIVALENT" ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
            <span>
              {eq?.status === "UNVERIFIED" ? "UNVERIFIED-EQUIVALENCE" : eq?.status ?? "UNVERIFIED-EQUIVALENCE"} · {eq?.method ?? "none"} · {eq?.reason}
            </span>
          </div>
          <p className="text-[11px] text-slate-500">
            {result.fitnessFormula}. Passes: {Object.entries(PASS_DESCRIPTIONS).map(([k, v]) => `${k} (${v.toLowerCase()})`).join("; ")}.
            The search is a seeded genetic search over pass orderings; its initial population includes the fixed pipeline.
          </p>
          {best && (
            <details className="rounded-md border border-[#182234] bg-[#070a10]">
              <summary className="cursor-pointer px-2 py-1 text-[11px] text-slate-300">Optimized OpenQASM 3.0 (preview only; the editor is not changed)</summary>
              <pre className="max-h-56 overflow-auto px-2 pb-2 font-mono text-[11px] text-slate-200">{best.qasm}</pre>
            </details>
          )}
        </>
      )}
    </div>
  )
}

/** Injected-error run and matched control, both ideal, same seed and shots. MEASURED by the engine. */
export function AdaptiveQecPanel() {
  const demo = useMemo(() => runAdaptiveQecDemo(1024, 42), [])
  return (
    <div className="border-t border-[#182234] p-3 space-y-2 text-xs" data-testid="adaptive-qec-panel">
      <div className="flex items-center gap-1.5 font-semibold text-slate-100">
        Syndrome-dependent correction: injected error vs matched control
        <EvidenceBadge label="MEASURED" />
      </div>
      {!demo.ok ? (
        <p className="text-red-300">Demo did not run: {demo.error}</p>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          {demo.arms.map((arm) => (
            <div key={arm.label} className="rounded-md border border-[#1d2b42] bg-[#090e18] p-2 font-mono text-[11px] text-slate-300">
              <div className="mb-1 font-sans text-xs font-semibold text-slate-100">{arm.label}</div>
              <div>syndrome (q4 q3): {arm.dominantSyndrome}</div>
              <div>data qubits recovered to |000⟩: {(arm.dataRecoveredShare * 100).toFixed(1)}% of {arm.shots} shots</div>
              <div className="truncate">
                counts:{" "}
                {Object.entries(arm.counts)
                  .sort((a, b) => b[1] - a[1])
                  .map(([k, v]) => `${k}:${v}`)
                  .join(", ")}
              </div>
            </div>
          ))}
        </div>
      )}
      <p className="text-[11px] text-slate-500">
        Ideal simulation, seed {demo.seed}, bitstrings q4…q0. Correction is coherent (Toffoli-controlled by the syndrome ancillas); the
        compiler has no classical feed-forward. The control is the same organism without the inject_error call.
      </p>
    </div>
  )
}
