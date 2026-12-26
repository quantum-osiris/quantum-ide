"use client"

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Cpu,
  Download,
  Loader2,
  Play,
  RotateCcw,
  Scale,
  SlidersHorizontal,
} from "lucide-react"
import { BACKEND_ASSUMPTIONS } from "@/lib/config/backend-assumptions"
import { compileSource } from "@/lib/quantum/engine"
import {
  decisionMatrixToCsv,
  projectSurfaceCodeLogicalError,
  type CalibrationOverrides,
  type DecisionMatrixResult,
} from "@/lib/quantum/decision-matrix"
import type { RoutingPlacementMode } from "@/lib/quantum/routing"
import { runSimulationJob } from "@/lib/quantum/sim-client"
import { formatComputeMs } from "@/lib/workbench/format-duration"
import { EvidenceBadge } from "./evidence-badge"
import { NativeGateCounts } from "./native-gate-counts"
import { HeavyHexMiniMap } from "./heavy-hex-minimap"

/**
 * Client-side, offline Decision Matrix (Statevector · IBM Heron r2 heavy-hex · QCCD all-to-all).
 * Runs in the shared simulation Web Worker; no network request is made. CSV export is built in the browser.
 */
export function DecisionMatrixPanel({
  source,
  controlledShots,
  controlledSeed,
}: {
  source: string
  controlledShots?: number
  controlledSeed?: number
}) {
  const [localShots, setLocalShots] = useState(controlledShots ?? 1024)
  const [localSeed, setLocalSeed] = useState(controlledSeed ?? 42)
  const shots = controlledShots ?? localShots
  const seed = controlledSeed ?? localSeed
  const isControlled = controlledShots !== undefined && controlledSeed !== undefined

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<DecisionMatrixResult | null>(null)
  const [runInfo, setRunInfo] = useState<{ executor: string; computeMs: number; fallbackReason?: string } | null>(null)
  const [openRows, setOpenRows] = useState<Record<string, boolean>>({})
  const [showCalibration, setShowCalibration] = useState(false)
  const [showHeavyHexMap, setShowHeavyHexMap] = useState(false)

  // Interactive calibration overrides & live surface-code p2 threshold scrubber
  const [heronP1, setHeronP1] = useState<number>(BACKEND_ASSUMPTIONS.heron_r2_heavy_hex.p1.value)
  const [heronP2, setHeronP2] = useState<number>(BACKEND_ASSUMPTIONS.heron_r2_heavy_hex.p2.value)
  const [heronPm, setHeronPm] = useState<number>(BACKEND_ASSUMPTIONS.heron_r2_heavy_hex.pm.value)
  const [heronUsd1k, setHeronUsd1k] = useState<number>(BACKEND_ASSUMPTIONS.heron_r2_heavy_hex.usdPer1kShots.value)
  const [qccdP2, setQccdP2] = useState<number>(BACKEND_ASSUMPTIONS.qccd_all_to_all.p2.value)
  const [qccdUsdHqc, setQccdUsdHqc] = useState<number>(BACKEND_ASSUMPTIONS.qccd_all_to_all.usdPerHqc.value)
  const [scDistance, setScDistance] = useState<3 | 5 | 7>(3)
  const [routingMode, setRoutingMode] = useState<RoutingPlacementMode>("greedy_snake")

  const isCustomCalibration =
    heronP1 !== BACKEND_ASSUMPTIONS.heron_r2_heavy_hex.p1.value ||
    heronP2 !== BACKEND_ASSUMPTIONS.heron_r2_heavy_hex.p2.value ||
    heronPm !== BACKEND_ASSUMPTIONS.heron_r2_heavy_hex.pm.value ||
    heronUsd1k !== BACKEND_ASSUMPTIONS.heron_r2_heavy_hex.usdPer1kShots.value ||
    qccdP2 !== BACKEND_ASSUMPTIONS.qccd_all_to_all.p2.value ||
    qccdUsdHqc !== BACKEND_ASSUMPTIONS.qccd_all_to_all.usdPerHqc.value ||
    scDistance !== 3 ||
    routingMode !== "greedy_snake"

  const activeOverrides: CalibrationOverrides | undefined = useMemo(
    () =>
      isCustomCalibration
        ? {
            heronP1,
            heronP2,
            heronPm,
            heronUsdPer1k: heronUsd1k,
            qccdP2,
            qccdUsdPerHqc: qccdUsdHqc,
            surfaceCodeDistance: scDistance,
            routingMode,
          }
        : undefined,
    [isCustomCalibration, heronP1, heronP2, heronPm, heronUsd1k, qccdP2, qccdUsdHqc, scDistance, routingMode],
  )

  const active = useMemo(() => compileSource(source), [source])
  const currentCompiledSha = active.ok ? active.sourceSha256 : null

  const [lastComputedSig, setLastComputedSig] = useState("")
  const currentSig = `${currentCompiledSha ?? source}::${shots}::${seed}::${JSON.stringify(activeOverrides ?? null)}`
  const isMatrixStale = Boolean(result && lastComputedSig && lastComputedSig !== currentSig)

  const requestId = useRef(0)

  const compute = useCallback(
    async (src: string, nShots: number, nSeed: number, ov?: CalibrationOverrides) => {
      const id = ++requestId.current
      setBusy(true)
      setError(null)
      const c = compileSource(src)
      const sigAtStart = `${c.ok ? c.sourceSha256 : src}::${nShots}::${nSeed}::${JSON.stringify(ov ?? null)}`
      const run = await runSimulationJob({ kind: "matrix", source: src, shots: nShots, seed: nSeed, overrides: ov })
      if (id !== requestId.current) return
      setBusy(false)
      setRunInfo({ executor: run.executor, computeMs: run.computeMs, fallbackReason: run.fallbackReason })
      if (!run.result.ok) {
        setResult(null)
        setError(run.result.error)
        return
      }
      setLastComputedSig(sigAtStart)
      setResult(run.result)
    },
    [],
  )

  // Initial compute on mount
  const initial = useRef({ source, shots, seed, activeOverrides })
  useEffect(() => {
    const { source: s, shots: sh, seed: sd, activeOverrides: ov } = initial.current
    void compute(s, sh, sd, ov)
  }, [compute])

  const resetCalibration = () => {
    setHeronP1(BACKEND_ASSUMPTIONS.heron_r2_heavy_hex.p1.value)
    setHeronP2(BACKEND_ASSUMPTIONS.heron_r2_heavy_hex.p2.value)
    setHeronPm(BACKEND_ASSUMPTIONS.heron_r2_heavy_hex.pm.value)
    setHeronUsd1k(BACKEND_ASSUMPTIONS.heron_r2_heavy_hex.usdPer1kShots.value)
    setQccdP2(BACKEND_ASSUMPTIONS.qccd_all_to_all.p2.value)
    setQccdUsdHqc(BACKEND_ASSUMPTIONS.qccd_all_to_all.usdPerHqc.value)
    setScDistance(3)
    setRoutingMode("greedy_snake")
    void compute(source, shots, seed, undefined)
  }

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

  // Real-time 60fps surface-code logical error projections across d=3,5,7 for the scrubber
  const heronSurfaceScaling = useMemo(
    () => ([3, 5, 7] as const).map((d) => ({ d, ...projectSurfaceCodeLogicalError(heronP2, d) })),
    [heronP2],
  )

  return (
    <div className="space-y-3 text-xs" data-testid="decision-matrix">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Scale className="h-4 w-4 text-cyan-400" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-slate-100">
            Decision Matrix: Statevector · IBM Heron r2 · QCCD trapped-ion
          </h3>
          <span
            data-testid="matrix-preset-badge"
            className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
              isCustomCalibration
                ? "border-cyan-500/40 bg-cyan-500/15 text-cyan-200"
                : "border-amber-500/35 bg-amber-500/10 text-amber-200"
            }`}
          >
            {isCustomCalibration ? "CUSTOM CALIBRATION · OVERRIDE" : `ILLUSTRATIVE PRESET · ${BACKEND_ASSUMPTIONS.asOf}`}
          </span>
          <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
            CLASSICAL_SIMULATOR
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isControlled ? (
            <span className="rounded border border-[#223049] bg-[#0a101d] px-2 py-1 font-mono text-[10px] text-slate-300">
              Synced: <strong>{shots.toLocaleString()}</strong> shots · seed <strong>{seed}</strong>
            </span>
          ) : (
            <>
              <label className="flex items-center gap-1 text-[10px] text-slate-400">
                <span>Shots</span>
                <input
                  type="number"
                  min={1}
                  max={50000}
                  value={localShots}
                  onChange={(e) => setLocalShots(Math.max(1, Math.min(50000, Number(e.target.value) || 1024)))}
                  className="w-20 rounded border border-[#223049] bg-[#070a10] px-1.5 py-1 font-mono text-[11px] text-slate-200"
                />
              </label>
              <label className="flex items-center gap-1 text-[10px] text-slate-400">
                <span>Seed</span>
                <input
                  type="number"
                  min={0}
                  value={localSeed}
                  onChange={(e) => setLocalSeed(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
                  className="w-16 rounded border border-[#223049] bg-[#070a10] px-1.5 py-1 font-mono text-[11px] text-slate-200"
                />
              </label>
            </>
          )}

          {isMatrixStale && (
            <span
              data-testid="matrix-stale-badge"
              className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2 py-1 font-mono text-[10px] font-semibold text-amber-200"
            >
              <AlertTriangle className="h-3 w-3 text-amber-400" />
              Source Modified · Recompute
            </span>
          )}

          <button
            type="button"
            aria-expanded={showCalibration}
            data-testid="toggle-calibration-drawer"
            onClick={() => setShowCalibration((p) => !p)}
            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium transition ${
              showCalibration
                ? "border-cyan-500/50 bg-cyan-500/20 text-cyan-100"
                : "border-[#24324c] bg-[#101828] text-slate-200 hover:border-cyan-500/40"
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-cyan-400" />
            Calibration &amp; p2 Scrubber
          </button>

          <button
            type="button"
            onClick={() => void compute(source, shots, seed, activeOverrides)}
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

      {/* Interactive Calibration Override & Surface-Code p2 Threshold Scrubber */}
      {active.ok && <NativeGateCounts gates={active.gates} numQubits={active.numQubits} mode={routingMode} />}
      {showCalibration && (
        <div
          data-testid="calibration-scrubber-panel"
          className="space-y-3 rounded-lg border border-cyan-500/35 bg-[#080e1a] p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-semibold text-cyan-200">
                Calibration Override &amp; Surface-Code Threshold Scrubber (p_th = 0.0057)
              </div>
              <div className="text-[11px] text-slate-400">
                Scrub Heron r2 two-qubit error <code>p2</code> from 0.0005 to 0.0100 to cross the circuit-level surface
                code threshold across distances <code>d = 3, 5, 7</code>, then click <strong>Apply &amp; Recompute</strong>.
              </div>
            </div>
            {isCustomCalibration && (
              <button
                type="button"
                onClick={resetCalibration}
                className="inline-flex items-center gap-1 rounded border border-[#24324c] bg-[#101828] px-2 py-1 text-[11px] text-slate-300 hover:text-slate-100"
              >
                <RotateCcw className="h-3 w-3" />
                Reset Preset
              </button>
            )}
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-2 rounded border border-[#1a2436] bg-[#0b1220] p-2.5">
              <div className="flex items-center justify-between font-mono text-[11px]">
                <span className="text-slate-200">IBM Heron r2 · p2 (2Q gate error)</span>
                <span className={heronP2 < 0.0057 ? "text-emerald-300 font-semibold" : "text-amber-300 font-semibold"}>
                  {heronP2.toFixed(4)} {heronP2 < 0.0057 ? "(BELOW p_th ✓)" : "(≥ p_th = 0.0057)"}
                </span>
              </div>
              <input
                type="range"
                min={0.0005}
                max={0.01}
                step={0.0001}
                value={heronP2}
                aria-label="Heron r2 two-qubit gate error p2"
                onChange={(e) => setHeronP2(Number(e.target.value))}
                className="w-full accent-cyan-400"
              />
              <div className="grid grid-cols-3 gap-1.5 pt-0.5 font-mono text-[10px]">
                {heronSurfaceScaling.map((item) => (
                  <button
                    key={item.d}
                    type="button"
                    onClick={() => setScDistance(item.d)}
                    className={`rounded border px-2 py-1 text-left transition ${
                      scDistance === item.d
                        ? "border-cyan-400/60 bg-cyan-500/15 text-cyan-100"
                        : "border-[#1d2a40] bg-[#070a10] text-slate-300 hover:border-cyan-500/30"
                    }`}
                  >
                    <div className="font-semibold">d = {item.d}</div>
                    <div className={item.belowThreshold ? "text-emerald-300" : "text-amber-300/90"}>
                      {item.belowThreshold ? item.display : "unavailable"}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 rounded border border-[#1a2436] bg-[#0b1220] p-2.5 font-mono text-[10px]">
              <label className="flex flex-col gap-0.5 text-slate-400">
                <span>Heron p1 (1Q)</span>
                <input
                  type="number"
                  step={0.0001}
                  min={0}
                  max={0.1}
                  value={heronP1}
                  onChange={(e) => setHeronP1(Math.max(0, Number(e.target.value) || 0))}
                  className="rounded border border-[#223049] bg-[#070a10] px-1.5 py-1 text-[11px] text-slate-200"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-slate-400">
                <span>Heron pm (readout)</span>
                <input
                  type="number"
                  step={0.0005}
                  min={0}
                  max={0.2}
                  value={heronPm}
                  onChange={(e) => setHeronPm(Math.max(0, Number(e.target.value) || 0))}
                  className="rounded border border-[#223049] bg-[#070a10] px-1.5 py-1 text-[11px] text-slate-200"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-slate-400">
                <span>Heron USD / 1k shots</span>
                <input
                  type="number"
                  step={0.05}
                  min={0}
                  value={heronUsd1k}
                  onChange={(e) => setHeronUsd1k(Math.max(0, Number(e.target.value) || 0))}
                  className="rounded border border-[#223049] bg-[#070a10] px-1.5 py-1 text-[11px] text-slate-200"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-slate-400">
                <span>QCCD p2 / USD·HQC</span>
                <div className="flex gap-1">
                  <input
                    type="number"
                    step={0.0001}
                    min={0}
                    max={0.1}
                    value={qccdP2}
                    aria-label="QCCD p2 gate error"
                    onChange={(e) => setQccdP2(Math.max(0, Number(e.target.value) || 0))}
                    className="w-1/2 rounded border border-[#223049] bg-[#070a10] px-1 py-1 text-[11px] text-slate-200"
                  />
                  <input
                    type="number"
                    step={1}
                    min={0}
                    value={qccdUsdHqc}
                    aria-label="QCCD USD per HQC"
                    onChange={(e) => setQccdUsdHqc(Math.max(0, Number(e.target.value) || 0))}
                    className="w-1/2 rounded border border-[#223049] bg-[#070a10] px-1 py-1 text-[11px] text-slate-200"
                  />
                </div>
              </label>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void compute(source, shots, seed, activeOverrides)}
              disabled={busy}
              className="inline-flex items-center gap-1 rounded bg-cyan-500 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
            >
              <Play className="h-3 w-3" />
              Apply &amp; Recompute Matrix
            </button>
          </div>
        </div>
      )}

      <p className="text-[11px] text-slate-400">
        Same source and shots in every column. Labels: <EvidenceBadge label="MEASURED" /> from running the engine on
        this source · <EvidenceBadge label="MODELED" /> from a stated formula · <EvidenceBadge label="ESTIMATED" />{" "}
        heuristic or preset · <EvidenceBadge label="UNAVAILABLE" /> not supported by the model. Click any metric row
        for formulas &amp; citations.
      </p>

      {error && (
        <p role="alert" className="rounded border border-red-500/40 bg-red-950/20 px-2 py-1.5 font-mono text-red-300">
          {error}
        </p>
      )}

      {busy && !result && <p className="text-slate-400">Computing in the browser…</p>}

      {showHeavyHexMap && (
        <HeavyHexMiniMap
          source={source}
          placementMode={routingMode}
          onPlacementModeChange={(nextMode) => {
            setRoutingMode(nextMode)
            const nextOv: CalibrationOverrides = {
              ...(activeOverrides ?? {}),
              routingMode: nextMode,
            }
            void compute(source, shots, seed, nextOv)
          }}
        />
      )}

      {/* Mobile (< 640px) Swipeable Stacked Backend Comparison Cards (D7) */}
      {result && (
        <div className="space-y-2.5 sm:hidden" data-testid="decision-matrix-mobile-cards">
          {result.columns.map((col) => (
            <div key={col.id} className="rounded-lg border border-[#1a2436] bg-[#0c121e] p-3 space-y-2">
              <div>
                <div className="font-semibold text-slate-100">{col.displayName}</div>
                <div className="text-[10px] text-slate-400">{col.noiseModel}</div>
              </div>
              <dl className="divide-y divide-[#1a2436]/70">
                {result.rows.map((row) => {
                  const cell = row.cells[col.id]
                  return (
                    <div key={row.id} className="flex items-center justify-between gap-2 py-1.5">
                      <dt className="text-[11px] text-slate-300">{row.metric}</dt>
                      <dd className="flex items-center gap-1.5 font-mono text-[11px] text-slate-100 shrink-0">
                        <span>{cell.display}</span>
                        <EvidenceBadge label={cell.label} />
                      </dd>
                    </div>
                  )
                })}
              </dl>
            </div>
          ))}
        </div>
      )}

      {/* Tablet & Desktop Sticky-Column Horizontally Scrollable Table (D3) */}
      {result && (
        <div className="hidden sm:block overflow-x-auto rounded-lg border border-[#1a2436] bg-[#090d16]">
          <table className="w-full min-w-[680px] border-collapse text-left">
            <thead>
              <tr className="border-b border-[#1a2436] bg-[#0e1422] align-top">
                <th
                  scope="col"
                  className="sticky left-0 z-10 w-[27%] min-w-[185px] bg-[#0e1422] px-2.5 py-2 font-medium text-slate-300 shadow-[2px_0_8px_rgba(0,0,0,0.45)]"
                >
                  Metric
                </th>
                {result.columns.map((c) => (
                  <th key={c.id} scope="col" className="min-w-[165px] px-2.5 py-2">
                    <div className="font-semibold text-slate-100">{c.displayName}</div>
                    <div className="mt-0.5 text-[10px] font-normal leading-snug text-slate-400 line-clamp-1" title={c.topology}>
                      {c.topology}
                    </div>
                    <div className="mt-0.5 text-[10px] font-normal leading-snug text-slate-500">{c.noiseModel}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rows.map((row) => {
                const open = Boolean(openRows[row.id])
                return (
                  <Fragment key={row.id}>
                    <tr className="border-b border-[#1a2436]/70 align-top hover:bg-[#0e1525]/60" data-row-id={row.id}>
                      <th
                        scope="row"
                        className="sticky left-0 z-10 bg-[#0b101b] px-2.5 py-1.5 font-normal shadow-[2px_0_8px_rgba(0,0,0,0.45)]"
                      >
                        <div className="flex flex-col gap-1">
                          <button
                            type="button"
                            aria-expanded={open}
                            aria-controls={`assumptions-${row.id}`}
                            onClick={() => setOpenRows((p) => ({ ...p, [row.id]: !p[row.id] }))}
                            className="flex items-start gap-1 text-left text-slate-200 hover:text-cyan-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cyan-400"
                          >
                            {open ? (
                              <ChevronDown className="mt-0.5 h-3 w-3 shrink-0 text-cyan-400" />
                            ) : (
                              <ChevronRight className="mt-0.5 h-3 w-3 shrink-0 text-slate-400" />
                            )}
                            <span>
                              {row.metric}
                              <span className="block text-[10px] text-slate-500">{row.unit} · formula</span>
                            </span>
                          </button>
                          {row.id === "routing_swaps" && (
                            <button
                              type="button"
                              onClick={() => setShowHeavyHexMap((p) => !p)}
                              data-testid="toggle-heavy-hex-map"
                              className="ml-4 inline-flex w-fit items-center gap-1 rounded border border-cyan-500/35 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[9.5px] text-cyan-200 hover:bg-cyan-500/20"
                            >
                              <Cpu className="h-2.5 w-2.5" />
                              {showHeavyHexMap ? "Hide 32Q Map" : "32Q Heavy-Hex Map"}
                            </button>
                          )}
                        </div>
                      </th>
                      {result.columns.map((c) => {
                        const cell = row.cells[c.id]
                        return (
                          <td key={c.id} className="px-2.5 py-1.5" title={cell.note}>
                            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-slate-100">
                              <span>{cell.display}</span>
                              <EvidenceBadge label={cell.label} />
                            </div>
                            {open && cell.note && (
                              <div className="mt-0.5 text-[10px] leading-snug text-slate-400">{cell.note}</div>
                            )}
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
            source sha256 {result.sourceSha256.slice(0, 16)}… · qasm sha256 {result.qasmSha256.slice(0, 16)}… ·{" "}
            {result.numQubits} qubits · {result.shots} shots · seed {result.seed} · preset baseline{" "}
            {result.assumptionsAsOf}
          </div>
          {runInfo && (
            <div data-testid="decision-matrix-executor">
              Executor: {runInfo.executor} · {formatComputeMs(runInfo.computeMs)}
              {runInfo.fallbackReason ? ` · fallback: ${runInfo.fallbackReason}` : ""}
            </div>
          )}
          <div className="text-slate-400">{result.ownerReview}</div>
        </div>
      )}
    </div>
  )
}
