"use client"

import { useMemo, useState } from "react"
import type { BlueQubitDevice } from "@/lib/bluequbit/router"
import {
  COMPATIBILITY_DISCLOSURE,
  evaluateNeonJobHistoryState,
  stageBlueQubitJob,
} from "@/lib/bluequbit/staging-contract"
import { SAMPLE_PEAKED_QASM, analyzePeakedQasmLocal } from "@/lib/quantum/peaked-circuit"

export function ReproducibilityWorkbench() {
  const [qasm, setQasm] = useState(SAMPLE_PEAKED_QASM)
  const [shots, setShots] = useState(1024)
  const [seed, setSeed] = useState(420)
  const [device, setDevice] = useState<BlueQubitDevice>("cpu")
  const [dryRun, setDryRun] = useState(true)
  const [question, setQuestion] = useState("Verify local IDEAL SIM peak recovery before cloud staging.")
  const [approvalToken, setApprovalToken] = useState("")
  const [estimateCents, setEstimateCents] = useState(0)

  const peaked = useMemo(() => analyzePeakedQasmLocal(qasm, { shots, seed }), [qasm, shots, seed])

  const staged = useMemo(
    () =>
      stageBlueQubitJob({
        experimentId: `qide_stage_${peaked.sourceSha256.slice(0, 8)}`,
        question,
        device,
        qubits: Math.max(1, peaked.nQubits || 4),
        shots,
        dryRun,
        signedInUser: null,
        approvalToken,
        estimateCents,
        remainingCents: 4488,
        initialPoolCents: 4488,
        cumulativeSpentCents: 0,
      }),
    [peaked.sourceSha256, peaked.nQubits, question, device, shots, dryRun, approvalToken, estimateCents],
  )

  const neonHistory = useMemo(() => evaluateNeonJobHistoryState([], false), [])

  const downloadEvidence = () => {
    const blob = new Blob([peaked.evidenceExport.canonicalJson], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = `peaked-evidence-${peaked.sourceSha256.slice(0, 12)}.json`
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-4 text-xs text-slate-300">
        <span className="font-mono uppercase tracking-wider text-cyan-300">Compatibility &amp; Honesty Notice:</span>{" "}
        {COMPATIBILITY_DISCLOSURE} Local browser runs execute deterministically with{" "}
        <code className="text-slate-100">hardware = false</code> (`IDEAL SIM`).
      </div>

      <section className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-slate-100">1. Peaked Circuit (.qasm) Workflow</h2>
            <span className="rounded bg-cyan-950/70 px-2 py-0.5 font-mono text-xs text-cyan-300">
              {peaked.tier}
            </span>
          </div>
          <label className="mb-2 block text-xs text-slate-400" htmlFor="qasm-input">
            Paste OpenQASM 3.0 source or import a `.qasm` file:
          </label>
          <input
            type="file"
            accept=".qasm,.txt"
            aria-label="Import OpenQASM file"
            className="mb-2 block text-xs text-slate-300"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) {
                file.text().then((txt) => setQasm(txt))
              }
            }}
          />
          <textarea
            id="qasm-input"
            rows={10}
            value={qasm}
            onChange={(e) => setQasm(e.target.value)}
            className="w-full rounded-md border border-slate-700 bg-slate-900 p-3 font-mono text-xs text-slate-100"
          />
          <div className="mt-3 flex flex-wrap gap-3 text-xs">
            <label className="flex items-center gap-1.5 text-slate-300">
              Shots
              <input
                type="number"
                value={shots}
                min={1}
                max={65536}
                onChange={(e) => setShots(Number(e.target.value) || 1024)}
                className="w-24 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono"
              />
            </label>
            <label className="flex items-center gap-1.5 text-slate-300">
              Seed
              <input
                type="number"
                value={seed}
                onChange={(e) => setSeed(Number(e.target.value) || 0)}
                className="w-24 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono"
              />
            </label>
            <button
              type="button"
              onClick={downloadEvidence}
              className="rounded border border-cyan-500/40 bg-cyan-950/50 px-3 py-1 font-mono text-cyan-200 hover:bg-cyan-900/60"
            >
              Export Evidence JSON
            </button>
          </div>
          <div className="mt-4 rounded-lg border border-slate-800 bg-slate-900/80 p-3 text-xs">
            <p className="font-mono text-slate-200">
              Status: <span className="text-cyan-300">{peaked.status}</span> · Qubits: {peaked.nQubits} · Peak:{" "}
              <span className="text-emerald-300">{peaked.peakBitstring ?? "N/A"}</span> (
              {peaked.peakProbability !== null ? (peaked.peakProbability * 100).toFixed(2) + "%" : "—"})
            </p>
            {peaked.fallbackHint && <p className="mt-1 text-amber-300">{peaked.fallbackHint}</p>}
            {peaked.diagnostics.length > 0 && (
              <p className="mt-1 text-rose-300">{peaked.diagnostics.join(" | ")}</p>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-slate-100">2. BlueQubit Job Staging (Dry-Run Default)</h2>
            <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-slate-200">
              {staged.tier}
            </span>
          </div>
          <div className="space-y-3 text-xs">
            <label className="block text-slate-300">
              Device
              <select
                value={device}
                onChange={(e) => setDevice(e.target.value as BlueQubitDevice)}
                className="mt-1 block w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono"
              >
                <option value="cpu">cpu (free tier)</option>
                <option value="mps.cpu">mps.cpu (free tier)</option>
                <option value="pauli-path">pauli-path (free tier)</option>
                <option value="mps.gpu">mps.gpu (paid)</option>
                <option value="gpu">gpu (paid)</option>
                <option value="quantum">quantum (requires physical ID + auth)</option>
              </select>
            </label>
            <label className="block text-slate-300">
              Research Question
              <input
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                className="mt-1 block w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5"
              />
            </label>
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 text-slate-200">
                <input
                  type="checkbox"
                  checked={dryRun}
                  onChange={(e) => setDryRun(e.target.checked)}
                />
                Dry-run default ($0.00 spend)
              </label>
              <label className="flex items-center gap-2 text-slate-300">
                Est. cost (cents)
                <input
                  type="number"
                  min={0}
                  value={estimateCents}
                  onChange={(e) => setEstimateCents(Number(e.target.value) || 0)}
                  className="w-24 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono"
                />
              </label>
            </div>
            {!dryRun && (
              <label className="block text-slate-300">
                Operator Approval Token (required for non-dry-run)
                <input
                  type="password"
                  value={approvalToken}
                  onChange={(e) => setApprovalToken(e.target.value)}
                  className="mt-1 block w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono"
                />
              </label>
            )}
            <div className="rounded-lg border border-slate-800 bg-slate-900/80 p-3">
              <p className="font-mono text-slate-200">
                Staging Decision: <span className={staged.ok ? "text-emerald-300" : "text-rose-300"}>{staged.status}</span>
                {staged.errorCode ? ` (${staged.errorCode})` : ""}
              </p>
              <p className="mt-1 text-slate-300">{staged.reason}</p>
            </div>
          </div>
        </div>
      </section>

      <section className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-5 text-xs">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-lg font-semibold text-slate-100">3. Reproducibility &amp; Receipt Viewer</h2>
            <span className="rounded bg-cyan-950/70 px-2 py-0.5 font-mono text-cyan-300">{peaked.tier}</span>
          </div>
          <p className="mb-2 text-amber-200">{staged.integrityNotice}</p>
          <dl className="space-y-1 font-mono text-slate-300">
            <div>
              <dt className="inline text-slate-400">Source SHA-256: </dt>
              <dd className="inline break-all">{peaked.sourceSha256}</dd>
            </div>
            <div>
              <dt className="inline text-slate-400">Evidence SHA-256: </dt>
              <dd className="inline break-all">{peaked.evidenceExport.evidenceSha256}</dd>
            </div>
            <div>
              <dt className="inline text-slate-400">Verify Command: </dt>
              <dd className="inline break-all text-cyan-300">{staged.verifyCommand}</dd>
            </div>
          </dl>
          <pre className="mt-3 max-h-40 overflow-auto rounded border border-slate-800 bg-slate-900 p-2 font-mono text-[11px] text-slate-200">
            {JSON.stringify(peaked.counts, null, 2)}
          </pre>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-5 text-xs">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-lg font-semibold text-slate-100">4. Neon Job History</h2>
            <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-slate-300">
              {neonHistory.status}
            </span>
          </div>
          <p className="text-slate-300">{neonHistory.message}</p>
          <p className="mt-2 font-mono text-slate-400">
            Schema: <code>db/migrations/001_neon_research_projects.sql</code> &amp;{" "}
            <code>horus/integrations/sql/001_horus_experiments.sql</code>
          </p>
        </div>
      </section>
    </div>
  )
}
