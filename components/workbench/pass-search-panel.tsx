"use client"

import { useMemo, useState } from "react"
import { CheckCircle2, Cpu, FlaskConical, ShieldAlert, ShieldCheck } from "lucide-react"
import {
  PASS_DESCRIPTIONS,
  searchPassOrderings,
  type PassCandidate,
  type PassSearchTopology,
} from "@/lib/quantum/optimizer"
import { runAdaptiveQecDemo } from "@/lib/quantum/adaptive-qec"
import { EvidenceBadge } from "./evidence-badge"

const TOPOLOGY_OPTIONS: ReadonlyArray<{ id: PassSearchTopology; label: string }> = [
  { id: "logical", label: "Logical IR" },
  { id: "heavy_hex", label: "Heron r2 (Heavy-Hex)" },
  { id: "qccd", label: "QCCD Trapped-Ion" },
]

function MetricsRow({
  label,
  cand,
  topology,
}: {
  label: string
  cand: PassCandidate | null
  topology: PassSearchTopology
}) {
  if (!cand) return null
  const hw = cand.hardwareBreakdown?.post_routing_metrics
  return (
    <tr className="border-b border-[#182234]/70">
      <td className="py-1 pr-3 text-slate-300">{label}</td>
      <td className="py-1 pr-3 text-slate-400">{cand.passes.length ? cand.passes.join(" → ") : "—"}</td>
      <td className="py-1 pr-3 text-right">{cand.metrics.depth}</td>
      <td className="py-1 pr-3 text-right">{hw ? hw.native_2q_count : cand.metrics.twoQubitGates}</td>
      <td className="py-1 pr-3 text-right">
        {topology === "heavy_hex" && hw
          ? hw.inserted_swaps
          : topology === "qccd" && hw
            ? hw.shuttle_ops
            : cand.metrics.threeQubitGates}
      </td>
      <td className="py-1 pr-3 text-right">
        {hw ? `${(hw.estimated_process_fidelity * 100).toFixed(1)}%` : cand.metrics.totalOps}
      </td>
      <td className="py-1 text-right text-slate-300">{cand.fitness}</td>
    </tr>
  )
}

/**
 * Seeded search over orderings of three deterministic, unitary-preserving passes. Preview only: the editor
 * is never changed from here. Supports logical gate-count scoring as well as Heavy-Hex & QCCD hardware topologies,
 * compositional local-window certificates (Merkle root), and CPTP Choi-matrix equivalence for dynamic circuits.
 */
export function PassSearchPanel({ source }: { source: string }) {
  const [topology, setTopology] = useState<PassSearchTopology>("logical")
  const result = useMemo(() => searchPassOrderings(source, { topology }), [source, topology])
  if (!result.ok) {
    return (
      <div className="border-t border-[#182234] p-3 text-xs text-slate-400" data-testid="pass-search-panel">
        Pass search not run: {result.error ?? "the circuit did not compile."}
      </div>
    )
  }
  const eq = result.equivalence
  const cptp = result.cptpEquivalence
  const lw = result.localWindowVerification
  const base = result.baseline
  const best = result.best
  const effectiveEquivalent = eq?.status === "EQUIVALENT" || cptp?.status === "EQUIVALENT"

  return (
    <div className="border-t border-[#182234] p-3 space-y-2 text-xs" data-testid="pass-search-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 font-semibold text-slate-100">
          <FlaskConical className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
          Seeded pass-ordering search (deterministic)
          <EvidenceBadge label={topology === "logical" ? "MEASURED" : "MODELED"} />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <div
            role="group"
            aria-label="Pass search fitness topology"
            data-testid="pass-search-topology-selector"
            className="inline-flex items-center rounded-md border border-[#223049] bg-[#070a10] p-0.5 font-mono text-[10px]"
          >
            {TOPOLOGY_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={topology === opt.id}
                onClick={() => setTopology(opt.id)}
                className={`rounded px-2 py-0.5 transition ${
                  topology === opt.id
                    ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <span className="font-mono text-[10px] text-slate-400">
            seed {result.seed} · pop {result.population} · {result.generations} gen · {result.evaluations} evals
          </span>
        </div>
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
                  <th className="py-1 pr-3 text-right font-normal">{topology === "logical" ? "2Q" : "Native 2Q"}</th>
                  <th className="py-1 pr-3 text-right font-normal">
                    {topology === "heavy_hex" ? "SWAPs" : topology === "qccd" ? "Shuttles" : "3Q"}
                  </th>
                  <th className="py-1 pr-3 text-right font-normal">{topology === "logical" ? "Ops" : "Est. Fid"}</th>
                  <th className="py-1 text-right font-normal">{topology === "logical" ? "Fitness" : "C_hw"}</th>
                </tr>
              </thead>
              <tbody>
                <MetricsRow label="Baseline (as lowered)" cand={base} topology={topology} />
                <MetricsRow label="Fixed pipeline" cand={result.fixedPipeline} topology={topology} />
                <MetricsRow label={`Search best (gen ${result.bestFoundInGeneration})`} cand={best} topology={topology} />
              </tbody>
            </table>
          </div>
          {base && best && (
            <p className="text-slate-300" data-testid="pass-search-summary">
              Depth {base.metrics.depth} → {best.metrics.depth} · 2Q {base.metrics.twoQubitGates} →{" "}
              {best.metrics.twoQubitGates} · ops {base.metrics.totalOps} → {best.metrics.totalOps}
              {best.hardwareBreakdown && (
                <span className="ml-2 font-mono text-[11px] text-cyan-300">
                  ({best.hardwareBreakdown.architecture}: native 2Q{" "}
                  {base.hardwareBreakdown?.post_routing_metrics.native_2q_count} →{" "}
                  {best.hardwareBreakdown.post_routing_metrics.native_2q_count}, est. process fidelity{" "}
                  {(best.hardwareBreakdown.post_routing_metrics.estimated_process_fidelity * 100).toFixed(2)}%)
                </span>
              )}
            </p>
          )}
          <div
            className={`flex items-start gap-1.5 rounded-md border px-2 py-1.5 ${
              effectiveEquivalent
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                : eq?.status === "NOT_EQUIVALENT" || cptp?.status === "NOT_EQUIVALENT"
                  ? "border-red-500/40 bg-red-950/30 text-red-200"
                  : "border-amber-500/30 bg-amber-500/10 text-amber-200"
            }`}
            data-testid="pass-search-equivalence"
          >
            {effectiveEquivalent ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : (
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <span>
              {cptp
                ? `${cptp.classification} · ${cptp.mode} · ${cptp.reason}`
                : `${eq?.status === "UNVERIFIED" ? "UNVERIFIED-EQUIVALENCE" : (eq?.status ?? "UNVERIFIED-EQUIVALENCE")} · ${eq?.method ?? "none"} · ${eq?.reason}`}
            </span>
          </div>

          {lw && (
            <div
              data-testid="pass-search-local-window-proof"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-cyan-500/25 bg-[#070b14] px-2.5 py-1.5 font-mono text-[10.5px] text-slate-300"
            >
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-cyan-400" />
                <span>
                  Local-Window Proof: <strong>{lw.rewrite_count}</strong> certified rewrites (k ≤{" "}
                  {Math.max(1, lw.max_window_qubits)}Q) · Σ|ΔU_i| ≤ {lw.cumulative_delta_u_upper_bound.toExponential(2)}
                </span>
              </span>
              <span className="text-cyan-300">
                merkle:{lw.certificates_merkle_root.slice(0, 16)}…
              </span>
            </div>
          )}

          {best?.hardwareBreakdown && (
            <div className="flex flex-wrap items-center gap-3 rounded-md border border-[#1d2b42] bg-[#080d17] px-2.5 py-1.5 font-mono text-[10.5px] text-slate-300">
              <span className="inline-flex items-center gap-1 text-cyan-200">
                <Cpu className="h-3.5 w-3.5 text-cyan-400" />
                {best.hardwareBreakdown.device_id}
              </span>
              <span>map sha256:{best.hardwareBreakdown.coupling_map_sha256.slice(0, 12)}…</span>
              <span>t_crit: {(best.hardwareBreakdown.post_routing_metrics.critical_path_ns / 1000).toFixed(1)} μs</span>
              {topology === "qccd" && (
                <span>splits/merges: {best.hardwareBreakdown.post_routing_metrics.split_merge_ops}</span>
              )}
            </div>
          )}

          <p className="text-[11px] text-slate-500">
            {result.fitnessFormula}. Passes:{" "}
            {Object.entries(PASS_DESCRIPTIONS)
              .map(([k, v]) => `${k} (${v.toLowerCase()})`)
              .join("; ")}
            . The search is a seeded genetic search over pass orderings; its initial population includes the fixed pipeline.
          </p>
          {best && (
            <details className="rounded-md border border-[#182234] bg-[#070a10]">
              <summary className="cursor-pointer px-2 py-1 text-[11px] text-slate-300">
                Optimized OpenQASM 3.0 (preview only; the editor is not changed)
              </summary>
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
