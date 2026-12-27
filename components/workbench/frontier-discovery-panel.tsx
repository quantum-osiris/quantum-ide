"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Dna,
  Download,
  FileCheck2,
  FlaskConical,
  GitBranch,
  Play,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from "lucide-react"
import {
  buildFrontierCampaignBundleJson,
  computeFrontierLogicalErrorCurves,
  computeGenomeId,
  DEFAULT_FRONTIER_SEED,
  evaluateObjectivesOnManifest,
  FRONTIER_CAMPAIGNS,
  getHardwareEnvironmentManifest,
  HARDWARE_ENVIRONMENT_IDS,
  HARDWARE_ENVIRONMENT_MANIFESTS,
  lowerFrontierGenome,
  mintFrontierCandidateReceiptBundle,
  runFrontierCampaign,
  runFrontierEvolution,
  verifyFrontierCandidate,
  type FrontierCampaignId,
  type FrontierCampaignRunResult,
  type FrontierEvaluatedCandidate,
  type FrontierGenome,
  type FrontierGenomeAlleles,
  type FrontierQecCodeId,
  type FrontierVerificationStatus,
  type HardwareEnvironmentId,
  type SpanningTreeMode,
  type Xy4DecouplingMode,
} from "@/lib/quantum/frontier-discovery"
import { PASS_NAMES, type PassName } from "@/lib/quantum/optimizer"
import { EvidenceBadge } from "./evidence-badge"

export type FrontierSubTab = "pareto" | "genome" | "hardware-qec" | "campaigns"

export interface MintedCandidateReceiptSummary {
  receiptId: string
  receiptSha256: string
  genomeId: string
  ledgerIncluded: boolean
}

export interface FrontierDiscoveryPanelProps {
  source: string
  defaultSeed?: number
  onApplyCandidateSource: (dnaSource: string, summary: string) => void
  /** The mint function is passed in so the Workbench does not load the discovery engine up front. */
  onMintCandidateReceipt: (candidate: FrontierEvaluatedCandidate, mint: typeof mintFrontierCandidateReceiptBundle) => MintedCandidateReceiptSummary | null
  onOpenReceiptTab?: () => void
}

// Only change the presentation. Raw IDs and labels are part of hashed research manifests.
function modelName(id: HardwareEnvironmentId) {
  return HARDWARE_ENVIRONMENT_MANIFESTS[id].architecture === "qccd" ? "QCCD all-to-all (offline model)" : id
}

function displayResearchText(text: string) {
  return HARDWARE_ENVIRONMENT_IDS.reduce((result, id) => result.replaceAll(id, modelName(id)), text)
}

function verificationBadgeStyle(status: FrontierVerificationStatus): string {
  if (status === "VERIFIED") {
    return "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
  }
  if (status === "REJECTED") {
    return "border-rose-500/40 bg-rose-500/15 text-rose-300"
  }
  return "border-amber-500/40 bg-amber-500/15 text-amber-200"
}

const LER_CURVE_COLORS: Record<FrontierQecCodeId, { stroke: string; dash?: string }> = {
  unencoded_1q: { stroke: "#fbbf24", dash: "5 4" },
  repetition_3q: { stroke: "#38bdf8" },
  laflamme_513: { stroke: "#a78bfa" },
  steane_713: { stroke: "#34d399" },
  steane_713_unflagged_hook: { stroke: "#fb7185", dash: "3 3" },
  surface_d3: { stroke: "#22d3ee" },
  surface_d5: { stroke: "#60a5fa" },
  surface_d7: { stroke: "#10b981" },
}

export function FrontierDiscoveryPanel({
  source,
  defaultSeed = DEFAULT_FRONTIER_SEED,
  onApplyCandidateSource,
  onMintCandidateReceipt,
  onOpenReceiptTab,
}: FrontierDiscoveryPanelProps) {
  const [subTab, setSubTab] = useState<FrontierSubTab>("pareto")
  const [environmentId, setEnvironmentId] = useState<HardwareEnvironmentId>("ibm_kingston_heron_r2")
  const [searchSeed, setSearchSeed] = useState<number>(defaultSeed)
  const [populationSize, setPopulationSize] = useState<number>(10)
  const [generations, setGenerations] = useState<number>(4)
  const [searchRunNonce, setSearchRunNonce] = useState<number>(0)

  const evolution = useMemo(
    () =>
      runFrontierEvolution(source, {
        environmentId,
        seed: (searchSeed + searchRunNonce * 0) >>> 0,
        populationSize,
        generations,
      }),
    [source, environmentId, searchSeed, populationSize, generations, searchRunNonce],
  )

  const [selectedGenomeId, setSelectedGenomeId] = useState<string | null>(null)
  const [customCandidates, setCustomCandidates] = useState<FrontierEvaluatedCandidate[]>([])
  const [appliedBanner, setAppliedBanner] = useState<string | null>(null)
  const [mintedSummary, setMintedSummary] = useState<MintedCandidateReceiptSummary | null>(null)

  const allCandidates = useMemo(() => {
    const map = new Map<string, FrontierEvaluatedCandidate>()
    for (const c of customCandidates) map.set(c.genome.genomeId, c)
    for (const c of evolution.paretoFront) {
      if (!map.has(c.genome.genomeId)) map.set(c.genome.genomeId, c)
    }
    for (const c of evolution.rejectedOrDominated) {
      if (!map.has(c.genome.genomeId)) map.set(c.genome.genomeId, c)
    }
    return [...map.values()]
  }, [customCandidates, evolution.paretoFront, evolution.rejectedOrDominated])

  const selectedCandidate = useMemo(() => {
    if (selectedGenomeId) {
      const found = allCandidates.find((c) => c.genome.genomeId === selectedGenomeId)
      if (found) return found
    }
    return evolution.paretoFront[0] ?? allCandidates[0] ?? null
  }, [selectedGenomeId, allCandidates, evolution.paretoFront])

  // Interactive Genome Editor alleles & editable DNA buffer
  const [editPasses, setEditPasses] = useState<PassName[]>(["cancel-inverses", "fuse-rotations", "commute-schedule"])
  const [editTreeMode, setEditTreeMode] = useState<SpanningTreeMode>("hub_centered")
  const [editTreeRoot, setEditTreeRoot] = useState<number>(0)
  const [editXy4Mode, setEditXy4Mode] = useState<Xy4DecouplingMode>("threshold_adaptive")
  const [editXy4Threshold, setEditXy4Threshold] = useState<number>(10000)
  const [editSyndromeIdx, setEditSyndromeIdx] = useState<number>(0)
  const [editClusterSize, setEditClusterSize] = useState<number>(2)
  const [dnaPreviewBuffer, setDnaPreviewBuffer] = useState<string>("")

  useEffect(() => {
    if (!selectedCandidate) return
    setEditPasses(selectedCandidate.genome.alleles.passSequence)
    setEditTreeMode(selectedCandidate.genome.alleles.spanningTreeMode)
    setEditTreeRoot(selectedCandidate.genome.alleles.spanningTreeRoot)
    setEditXy4Mode(selectedCandidate.genome.alleles.xy4DecouplingMode)
    setEditXy4Threshold(selectedCandidate.genome.alleles.xy4ZzThresholdHz)
    setEditSyndromeIdx(selectedCandidate.genome.alleles.syndromeOrderIndex)
    setEditClusterSize(selectedCandidate.genome.alleles.sensingClusterSize)
    setDnaPreviewBuffer(selectedCandidate.dnaSource)
  }, [selectedCandidate])

  const liveBufferVerification = useMemo(() => {
    if (!dnaPreviewBuffer.trim()) return null
    if (selectedCandidate && dnaPreviewBuffer === selectedCandidate.dnaSource) {
      return selectedCandidate.verification
    }
    return verifyFrontierCandidate(source, dnaPreviewBuffer)
  }, [source, dnaPreviewBuffer, selectedCandidate])

  const handleEvaluateCustomAlleles = useCallback(() => {
    const env = getHardwareEnvironmentManifest(environmentId)
    const alleles: FrontierGenomeAlleles = {
      passSequence: [...editPasses],
      spanningTreeMode: editTreeMode,
      spanningTreeRoot: editTreeRoot,
      xy4DecouplingMode: editXy4Mode,
      xy4ZzThresholdHz: editXy4Threshold,
      syndromeOrderIndex: editSyndromeIdx,
      sensingClusterSize: editClusterSize,
    }
    const genome: FrontierGenome = {
      genomeId: computeGenomeId(alleles),
      parentGenomeId: selectedCandidate?.genome.genomeId ?? null,
      generation: (selectedCandidate?.genome.generation ?? 0) + 1,
      lastMutation: "reroot-spanning-tree",
      mutationHistory: [...(selectedCandidate?.genome.mutationHistory.slice(-5) ?? []), "reroot-spanning-tree"],
      alleles,
    }
    const lowered = lowerFrontierGenome(source, genome, env)
    if (!lowered.ok) return
    const verification = verifyFrontierCandidate(source, lowered.dnaSource)
    const { objectives, breakdown } = evaluateObjectivesOnManifest(lowered, genome, env, searchSeed)
    const cand: FrontierEvaluatedCandidate = {
      candidateId: `${genome.genomeId}-${env.id}`,
      genome,
      environmentId: env.id,
      dnaSource: lowered.dnaSource,
      openqasm3: lowered.openqasm3,
      numQubits: lowered.numQubits,
      depth: lowered.compiled.metrics.depth,
      xy4Applied: lowered.xy4Applied,
      objectives,
      hardwareBreakdown: breakdown,
      verification,
      paretoRank: verification.status === "VERIFIED" ? 0 : 99,
      crowdingDistance: 1,
      isBoundaryPoint: false,
      disposition:
        verification.status === "VERIFIED"
          ? "PARETO_FRONT_WINNER"
          : verification.status === "REJECTED"
            ? "SEMANTIC_REJECTED"
            : "VERIFICATION_UNKNOWN",
      executionClass: "CLASSICAL_SIMULATOR",
      evidenceClass: "MODELED",
      hardware: false,
    }
    setCustomCandidates((prev) => [cand, ...prev.filter((p) => p.genome.genomeId !== cand.genome.genomeId)])
    setSelectedGenomeId(cand.genome.genomeId)
    setDnaPreviewBuffer(cand.dnaSource)
  }, [
    environmentId,
    editPasses,
    editTreeMode,
    editTreeRoot,
    editXy4Mode,
    editXy4Threshold,
    editSyndromeIdx,
    editClusterSize,
    selectedCandidate,
    source,
    searchSeed,
  ])

  const handleApplyCandidate = () => {
    const codeToApply = dnaPreviewBuffer.trim() || selectedCandidate?.dnaSource || ""
    if (!codeToApply) return
    const gid = selectedCandidate?.genome.genomeId ?? "custom"
    const summary = `Applied Frontier candidate ${gid} (${modelName(environmentId)})`
    onApplyCandidateSource(codeToApply, summary)
    setAppliedBanner(`Applied ${gid} to Workbench editor`)
    setTimeout(() => setAppliedBanner(null), 2600)
  }

  const handleMintReceipt = () => {
    if (!selectedCandidate) return
    const candidateForMint: FrontierEvaluatedCandidate =
      dnaPreviewBuffer.trim() && dnaPreviewBuffer !== selectedCandidate.dnaSource && liveBufferVerification
        ? {
            ...selectedCandidate,
            dnaSource: dnaPreviewBuffer,
            verification: liveBufferVerification,
          }
        : selectedCandidate
    const minted = onMintCandidateReceipt(candidateForMint, mintFrontierCandidateReceiptBundle)
    if (minted) {
      setMintedSummary(minted)
    }
  }

  // Sub-tab 3: Multi-Code Logical-Error Curves
  const [hiddenCurves, setHiddenCurves] = useState<Set<FrontierQecCodeId>>(new Set())
  const lerReport = useMemo(
    () =>
      computeFrontierLogicalErrorCurves(environmentId, {
        maxRounds: 5,
        shots: 96,
        seed: searchSeed,
      }),
    [environmentId, searchSeed],
  )

  const toggleCurveVisibility = (codeId: FrontierQecCodeId) => {
    setHiddenCurves((prev) => {
      const next = new Set(prev)
      if (next.has(codeId)) next.delete(codeId)
      else next.add(codeId)
      return next
    })
  }

  // Sub-tab 4: Preregistered Research Campaigns
  const [activeCampaignId, setActiveCampaignId] = useState<FrontierCampaignId>("DNA-FRONTIER-001")
  const [campaignResult, setCampaignResult] = useState<FrontierCampaignRunResult>(() =>
    runFrontierCampaign("DNA-FRONTIER-001"),
  )
  const [campaignCopied, setCampaignCopied] = useState(false)

  const handleRunCampaign = (targetId: FrontierCampaignId = activeCampaignId) => {
    const res = runFrontierCampaign(targetId)
    setCampaignResult(res)
  }

  const handleExportCampaignJson = () => {
    const jcsJson = buildFrontierCampaignBundleJson(campaignResult)
    const blob = new Blob([jcsJson], { type: "application/json;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `${campaignResult.campaignId.toLowerCase()}-rfc8785-manifest.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleCopyCampaignJson = () => {
    const jcsJson = buildFrontierCampaignBundleJson(campaignResult)
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(jcsJson).catch(() => {})
    }
    setCampaignCopied(true)
    setTimeout(() => setCampaignCopied(false), 1800)
  }

  const activeManifest = HARDWARE_ENVIRONMENT_MANIFESTS[environmentId]

  // ── SVG Pareto Scatter Plot Coordinates ──
  const paretoSvgModel = useMemo(() => {
    const W = 620
    const H = 230
    const padL = 56
    const padR = 20
    const padT = 18
    const padB = 34
    const plotW = W - padL - padR
    const plotH = H - padT - padB

    const validPts = allCandidates.filter((c) => c.objectives.native2QGates < 9000)
    const durs = validPts.map((c) => c.objectives.scheduledDurationNs)
    const infids = validPts.map((c) => c.objectives.estimatedInfidelity)
    const minDur = durs.length ? Math.min(...durs) : 0
    const maxDur = durs.length ? Math.max(...durs) : 1000
    const minInf = infids.length ? Math.min(...infids) : 0
    const maxInf = infids.length ? Math.max(...infids) : 0.2

    const spanDur = Math.max(1, (maxDur - minDur) * 1.12)
    const spanInf = Math.max(1e-4, (maxInf - minInf) * 1.15)
    const x0 = Math.max(0, minDur - spanDur * 0.06)
    const y0 = Math.max(0, minInf - spanInf * 0.06)

    const toX = (dur: number) => padL + Math.min(1, Math.max(0, (dur - x0) / spanDur)) * plotW
    const toY = (inf: number) => padT + plotH - Math.min(1, Math.max(0, (inf - y0) / spanInf)) * plotH

    const sortedFront = [...evolution.paretoFront].sort(
      (a, b) => a.objectives.scheduledDurationNs - b.objectives.scheduledDurationNs,
    )
    const frontPolyline = sortedFront
      .map((c) => `${toX(c.objectives.scheduledDurationNs).toFixed(1)},${toY(c.objectives.estimatedInfidelity).toFixed(1)}`)
      .join(" ")

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      x0,
      xMax: x0 + spanDur,
      y0,
      yMax: y0 + spanInf,
      toX,
      toY,
      validPts,
      frontPolyline,
    }
  }, [allCandidates, evolution.paretoFront])

  // ── SVG Logical Error Rate Curve Coordinates ──
  const lerSvgModel = useMemo(() => {
    const W = 620
    const H = 235
    const padL = 58
    const padR = 20
    const padT = 18
    const padB = 34
    const plotW = W - padL - padR
    const plotH = H - padT - padB

    // Log10 Y scale from 10^-6 (-6) up to 10^0 (0)
    const logMin = -6
    const logMax = 0
    const toX = (round: number) =>
      padL + ((round - 1) / Math.max(1, lerReport.maxRounds - 1)) * plotW
    const toY = (ler: number) => {
      const clamped = Math.max(1e-6, Math.min(1, ler))
      const lg = Math.log10(clamped)
      const frac = (lg - logMin) / (logMax - logMin)
      return padT + plotH - frac * plotH
    }

    return { W, H, padL, padR, padT, padB, plotW, plotH, logMin, logMax, toX, toY }
  }, [lerReport])

  return (
    <div className="p-3 space-y-3 text-xs text-slate-200" data-testid="frontier-discovery-panel">
      {/* Header & Provenance Banner */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#1a2436] bg-[#0e1422] px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <Dna className="h-4 w-4 text-cyan-400" aria-hidden="true" />
          <span className="font-semibold text-slate-100">
            Frontier Discovery Workbench · Verifiable Quantum Evolution
          </span>
          <span className="rounded border border-cyan-500/35 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cyan-200">
            CLASSICAL_SIMULATOR
          </span>
          <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
            SIMULATED / MODELED · hardware=false
          </span>
          <EvidenceBadge label="MODELED" />
        </div>
        <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-slate-400">
          <span>
            Model <strong className="text-cyan-300 ml-1">{modelName(activeManifest.id)}</strong>
          </span>
          <span>jcs:{activeManifest.manifestSha256.slice(0, 12)}…</span>
          <span>
            pareto:<strong className="text-emerald-300 ml-0.5">{evolution.paretoFront.length}</strong>
          </span>
          <span>
            neg/null:<strong className="text-amber-300 ml-0.5">{evolution.rejectedOrDominated.length}</strong>
          </span>
        </div>
      </div>

      {appliedBanner && (
        <div
          role="status"
          data-testid="frontier-applied-banner"
          className="flex items-center justify-between rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 font-mono text-[11px] text-emerald-200"
        >
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
            {appliedBanner}
          </span>
        </div>
      )}

      {mintedSummary && (
        <div
          role="status"
          data-testid="frontier-minted-receipt-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 font-mono text-[11px] text-cyan-100"
        >
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <FileCheck2 className="h-3.5 w-3.5 text-cyan-300" />
            <span>
              Minted RFC 8785 Receipt <strong>{mintedSummary.receiptId}</strong> for{" "}
              <strong>{mintedSummary.genomeId}</strong> · sha256:{mintedSummary.receiptSha256.slice(0, 16)}… ·{" "}
              {mintedSummary.ledgerIncluded ? "LOCAL_LEDGER_INCLUDED" : "INTEGRITY_VERIFIED"}
            </span>
          </span>
          {onOpenReceiptTab && (
            <button
              type="button"
              data-testid="frontier-open-receipt-tab"
              onClick={onOpenReceiptTab}
              className="rounded border border-cyan-400/50 bg-cyan-500/20 px-2 py-0.5 text-[10px] font-semibold text-cyan-100 hover:bg-cyan-500/30"
            >
              Inspect Evidence Receipt →
            </button>
          )}
        </div>
      )}

      {/* 4 Sub-Tabs Navigation */}
      <div
        role="tablist"
        aria-label="Frontier discovery sections"
        className="flex flex-wrap items-center gap-1.5 border-b border-[#1a2436] pb-2"
      >
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "pareto"}
          data-testid="frontier-tab-pareto"
          onClick={() => setSubTab("pareto")}
          className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
            subTab === "pareto"
              ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
              : "border border-[#1a2436] bg-[#0e1422] text-slate-400 hover:text-slate-100"
          }`}
        >
          <Sparkles className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
          Evolutionary Search &amp; Pareto Front
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={subTab === "genome"}
          data-testid="frontier-tab-genome"
          onClick={() => setSubTab("genome")}
          className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
            subTab === "genome"
              ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
              : "border border-[#1a2436] bg-[#0e1422] text-slate-400 hover:text-slate-100"
          }`}
        >
          <GitBranch className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
          Genome Editor &amp; Candidate Population
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={subTab === "hardware-qec"}
          data-testid="frontier-tab-hardware-qec"
          onClick={() => setSubTab("hardware-qec")}
          className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
            subTab === "hardware-qec"
              ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
              : "border border-[#1a2436] bg-[#0e1422] text-slate-400 hover:text-slate-100"
          }`}
        >
          <Cpu className="h-3.5 w-3.5 text-violet-400" aria-hidden="true" />
          Offline Models &amp; Logical-Error Curves
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={subTab === "campaigns"}
          data-testid="frontier-tab-campaigns"
          onClick={() => setSubTab("campaigns")}
          className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
            subTab === "campaigns"
              ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
              : "border border-[#1a2436] bg-[#0e1422] text-slate-400 hover:text-slate-100"
          }`}
        >
          <FlaskConical className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
          Research Campaigns &amp; Verification Certificates
        </button>
      </div>

      {/* ── SUB-TAB 1: EVOLUTIONARY SEARCH & SVG PARETO FRONT ── */}
      {subTab === "pareto" && (
        <div className="space-y-3" data-testid="frontier-section-pareto">
          {/* Controls Bar */}
          <div className="flex flex-wrap items-center gap-2.5 rounded-lg border border-[#1a2436] bg-[#090d16] p-2.5 font-mono text-[11px]">
            <label className="flex items-center gap-1.5">
              <span className="text-slate-400">Offline model</span>
              <select
                value={environmentId}
                data-testid="frontier-search-env-select"
                onChange={(e) => setEnvironmentId(e.target.value as HardwareEnvironmentId)}
                className="rounded border border-[#223049] bg-[#070a10] px-2 py-1 text-[11px] text-slate-100"
              >
                {HARDWARE_ENVIRONMENT_IDS.map((id) => (
                  <option key={id} value={id}>
                    {modelName(id)}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-1.5">
              <span className="text-slate-400">Seed:</span>
              <input
                type="number"
                min={0}
                max={4294967295}
                value={searchSeed}
                data-testid="frontier-seed-input"
                onChange={(e) => {
                  const v = Number(e.target.value)
                  setSearchSeed(Number.isFinite(v) && v >= 0 ? Math.floor(v) : DEFAULT_FRONTIER_SEED)
                }}
                className="w-24 rounded border border-[#223049] bg-[#070a10] px-2 py-1 text-[11px] text-slate-100"
              />
            </label>

            <label className="flex items-center gap-1.5">
              <span className="text-slate-400">Pop:</span>
              <select
                value={populationSize}
                data-testid="frontier-pop-select"
                onChange={(e) => setPopulationSize(Number(e.target.value))}
                className="rounded border border-[#223049] bg-[#070a10] px-2 py-1 text-[11px] text-slate-100"
              >
                <option value={6}>6</option>
                <option value={10}>10</option>
                <option value={14}>14</option>
                <option value={18}>18</option>
              </select>
            </label>

            <label className="flex items-center gap-1.5">
              <span className="text-slate-400">Generations:</span>
              <select
                value={generations}
                data-testid="frontier-gen-select"
                onChange={(e) => setGenerations(Number(e.target.value))}
                className="rounded border border-[#223049] bg-[#070a10] px-2 py-1 text-[11px] text-slate-100"
              >
                <option value={3}>3</option>
                <option value={4}>4</option>
                <option value={6}>6</option>
                <option value={8}>8</option>
              </select>
            </label>

            <button
              type="button"
              data-testid="frontier-run-search"
              onClick={() => setSearchRunNonce((n) => n + 1)}
              className="ml-auto inline-flex items-center gap-1.5 rounded-md bg-cyan-500 px-3 py-1 font-sans text-xs font-semibold text-slate-950 hover:bg-cyan-400"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              Run Evolutionary Search
            </button>
          </div>

          {!evolution.ok ? (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/20 p-3 font-mono text-xs text-rose-300">
              Evolutionary search aborted: {evolution.error}
            </div>
          ) : (
            <>
              {/* Interactive SVG Pareto Scatter Plot */}
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
                <div className="lg:col-span-8 rounded-lg border border-[#1a2436] bg-[#070b12] p-2.5">
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-semibold text-slate-200">
                      NSGA-II Non-Dominated Pareto Frontier (Duration vs Modeled Infidelity)
                    </span>
                    <span className="font-mono text-[10px] text-slate-400">
                      budget={evolution.evaluationBudget} evals · JCS:{evolution.resultSha256.slice(0, 12)}…
                    </span>
                  </div>

                  <svg
                    viewBox={`0 0 ${paretoSvgModel.W} ${paretoSvgModel.H}`}
                    data-testid="frontier-pareto-svg"
                    role="img"
                    aria-label="Pareto front scatter plot of scheduled duration versus modeled infidelity"
                    className="w-full h-auto rounded border border-[#141d2e] bg-[#05080e]"
                  >
                    {/* Gridlines */}
                    {[0, 0.25, 0.5, 0.75, 1].map((f) => {
                      const y = paretoSvgModel.padT + paretoSvgModel.plotH * (1 - f)
                      const val = paretoSvgModel.y0 + (paretoSvgModel.yMax - paretoSvgModel.y0) * f
                      return (
                        <g key={`gy-${f}`}>
                          <line
                            x1={paretoSvgModel.padL}
                            y1={y}
                            x2={paretoSvgModel.W - paretoSvgModel.padR}
                            y2={y}
                            stroke="#162136"
                            strokeDasharray="2 3"
                          />
                          <text
                            x={paretoSvgModel.padL - 6}
                            y={y + 3}
                            textAnchor="end"
                            fill="#94a3b8"
                            fontSize="9"
                            fontFamily="monospace"
                          >
                            {(val * 100).toFixed(1)}%
                          </text>
                        </g>
                      )
                    })}

                    {[0, 0.5, 1].map((f) => {
                      const x = paretoSvgModel.padL + paretoSvgModel.plotW * f
                      const val = paretoSvgModel.x0 + (paretoSvgModel.xMax - paretoSvgModel.x0) * f
                      return (
                        <g key={`gx-${f}`}>
                          <line
                            x1={x}
                            y1={paretoSvgModel.padT}
                            x2={x}
                            y2={paretoSvgModel.padT + paretoSvgModel.plotH}
                            stroke="#162136"
                            strokeDasharray="2 3"
                          />
                          <text
                            x={x}
                            y={paretoSvgModel.H - 16}
                            textAnchor="middle"
                            fill="#94a3b8"
                            fontSize="9"
                            fontFamily="monospace"
                          >
                            {val >= 100_000 ? `${(val / 1000).toFixed(0)}us` : `${Math.round(val)}ns`}
                          </text>
                        </g>
                      )
                    })}

                    <text
                      x={paretoSvgModel.padL + paretoSvgModel.plotW / 2}
                      y={paretoSvgModel.H - 3}
                      textAnchor="middle"
                      fill="#cbd5e1"
                      fontSize="9.5"
                      fontFamily="monospace"
                    >
                      Scheduled Duration (lower is better →)
                    </text>

                    {/* Pareto Frontier Polyline */}
                    {paretoSvgModel.frontPolyline && (
                      <polyline
                        points={paretoSvgModel.frontPolyline}
                        fill="none"
                        stroke="#22d3ee"
                        strokeWidth="1.8"
                      />
                    )}

                    {/* Candidate Points */}
                    {paretoSvgModel.validPts.map((cand) => {
                      const cx = paretoSvgModel.toX(cand.objectives.scheduledDurationNs)
                      const cy = paretoSvgModel.toY(cand.objectives.estimatedInfidelity)
                      const isSelected = selectedCandidate?.genome.genomeId === cand.genome.genomeId
                      const isPareto = cand.disposition === "PARETO_FRONT_WINNER"
                      const isRejected = cand.verification.status === "REJECTED"

                      if (isRejected) {
                        return (
                          <g
                            key={cand.genome.genomeId}
                            onClick={() => setSelectedGenomeId(cand.genome.genomeId)}
                            className="cursor-pointer"
                          >
                            <title>
                              {`${cand.genome.genomeId} [REJECTED] 2Q=${cand.objectives.native2QGates}, dur=${cand.objectives.scheduledDurationNs}ns`}
                            </title>
                            <line x1={cx - 4} y1={cy - 4} x2={cx + 4} y2={cy + 4} stroke="#fb7185" strokeWidth="1.8" />
                            <line x1={cx - 4} y1={cy + 4} x2={cx + 4} y2={cy - 4} stroke="#fb7185" strokeWidth="1.8" />
                          </g>
                        )
                      }

                      return (
                        <g
                          key={cand.genome.genomeId}
                          onClick={() => setSelectedGenomeId(cand.genome.genomeId)}
                          className="cursor-pointer"
                        >
                          <title>
                            {`${cand.genome.genomeId} [${cand.disposition}] 2Q=${cand.objectives.native2QGates}, dur=${cand.objectives.scheduledDurationNs}ns, infid=${(cand.objectives.estimatedInfidelity * 100).toFixed(2)}%`}
                          </title>
                          {isSelected && (
                            <circle cx={cx} cy={cy} r={8} fill="none" stroke="#34d399" strokeWidth="1.6" />
                          )}
                          <circle
                            cx={cx}
                            cy={cy}
                            r={isPareto ? 5 : 3.4}
                            fill={isPareto ? "#22d3ee" : "#64748b"}
                            stroke={isPareto ? "#ecfeff" : "#1e293b"}
                            strokeWidth={isPareto ? "1.2" : "0.8"}
                          />
                        </g>
                      )
                    })}
                  </svg>

                  <div className="mt-1.5 flex flex-wrap items-center gap-3 font-mono text-[10px] text-slate-400">
                    <span className="inline-flex items-center gap-1">
                      <span className="inline-block h-2.5 w-2.5 rounded-full bg-cyan-400" /> Verified Pareto Front (F0)
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="inline-block h-2.5 w-2.5 rounded-full bg-slate-500" /> Dominated Verified
                    </span>
                    <span className="inline-flex items-center gap-1 text-rose-300">
                      × Semantically REJECTED (Excluded from F0, Preserved in Log)
                    </span>
                  </div>
                </div>

                {/* Selected Candidate Summary Card */}
                <div className="lg:col-span-4 rounded-lg border border-[#1a2436] bg-[#090d16] p-3 flex flex-col justify-between space-y-2.5">
                  {selectedCandidate ? (
                    <>
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-mono text-xs font-bold text-cyan-300">
                            {selectedCandidate.genome.genomeId}
                          </span>
                          <span
                            className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${verificationBadgeStyle(
                              selectedCandidate.verification.status,
                            )}`}
                          >
                            {selectedCandidate.verification.status}
                          </span>
                        </div>
                        <div className="font-mono text-[10px] text-slate-400">
                          gen {selectedCandidate.genome.generation} · op: {selectedCandidate.genome.lastMutation} ·
                          tree: {selectedCandidate.genome.alleles.spanningTreeMode} · xy4:{" "}
                          {selectedCandidate.xy4Applied ? "ACTIVE" : "OFF"}
                        </div>
                        <div className="grid grid-cols-3 gap-1.5 pt-1 font-mono">
                          <div className="rounded border border-[#1a2436] bg-[#0e1422] p-1.5">
                            <div className="text-[9px] text-slate-400">Native 2Q</div>
                            <div className="text-xs font-semibold text-slate-100">
                              {selectedCandidate.objectives.native2QGates}
                            </div>
                          </div>
                          <div className="rounded border border-[#1a2436] bg-[#0e1422] p-1.5">
                            <div className="text-[9px] text-slate-400">Duration</div>
                            <div className="text-xs font-semibold text-slate-100">
                              {selectedCandidate.objectives.scheduledDurationNs >= 100_000
                                ? `${(selectedCandidate.objectives.scheduledDurationNs / 1000).toFixed(0)}us`
                                : `${selectedCandidate.objectives.scheduledDurationNs}ns`}
                            </div>
                          </div>
                          <div className="rounded border border-[#1a2436] bg-[#0e1422] p-1.5">
                            <div className="text-[9px] text-slate-400">Infidelity</div>
                            <div className="text-xs font-semibold text-emerald-300">
                              {(selectedCandidate.objectives.estimatedInfidelity * 100).toFixed(2)}%
                            </div>
                          </div>
                        </div>
                        <div className="rounded border border-[#1a2436] bg-[#070a10] p-2 font-mono text-[10px] text-slate-300">
                          <div>method: {selectedCandidate.verification.method}</div>
                          <div>cert: {selectedCandidate.verification.certificateSha256.slice(0, 20)}…</div>
                          <div>
                            crowding:{" "}
                            {selectedCandidate.isBoundaryPoint
                              ? "BOUNDARY"
                              : selectedCandidate.crowdingDistance.toFixed(3)}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-1.5 pt-1">
                        <button
                          type="button"
                          onClick={handleApplyCandidate}
                          className="flex-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25"
                        >
                          Apply to Editor
                        </button>
                        <button
                          type="button"
                          onClick={handleMintReceipt}
                          className="flex-1 rounded-md border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/25"
                        >
                          Mint Receipt
                        </button>
                      </div>
                    </>
                  ) : null}
                </div>
              </div>

              {/* Matched-Budget Compiler Comparison Table */}
              <div className="rounded-lg border border-[#1a2436] bg-[#090d16] p-2.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-slate-200">
                    Matched-Budget Compiler &amp; Search Baseline Comparison ({evolution.evaluationBudget}-Eval Cap)
                  </span>
                  <span className="font-mono text-[10px] text-cyan-300">
                    Claim Guard: {evolution.claimDecision.effectiveClaim ?? "NULL_RESULT_PRESERVED"}
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table
                    className="w-full font-mono text-[11px] text-slate-200"
                    data-testid="frontier-compiler-comparison-table"
                  >
                    <thead>
                      <tr className="border-b border-[#1a2436] text-left text-slate-400">
                        <th className="py-1 pr-3 font-normal">Method</th>
                        <th className="py-1 pr-3 text-right font-normal">Evals</th>
                        <th className="py-1 pr-3 text-right font-normal">Pareto |F0|</th>
                        <th className="py-1 pr-3 text-right font-normal">Native 2Q</th>
                        <th className="py-1 pr-3 text-right font-normal">Duration (ns)</th>
                        <th className="py-1 pr-3 text-right font-normal">Modeled Infidelity</th>
                        <th className="py-1 pr-3 text-right font-normal">3D Hypervolume</th>
                        <th className="py-1 text-right font-normal">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {evolution.compilerComparisons.map((row) => (
                        <tr
                          key={row.methodId}
                          className={`border-b border-[#182234]/60 ${
                            row.methodId === "dnalang_nsga2_pareto" ? "bg-cyan-500/10 text-cyan-100" : ""
                          }`}
                        >
                          <td className="py-1.5 pr-3 font-medium">{row.label}</td>
                          <td className="py-1.5 pr-3 text-right">{row.evaluationsUsed}</td>
                          <td className="py-1.5 pr-3 text-right">{row.verifiedParetoCount}</td>
                          <td className="py-1.5 pr-3 text-right">{row.objectives.native2QGates}</td>
                          <td className="py-1.5 pr-3 text-right">
                            {row.objectives.scheduledDurationNs.toLocaleString("en-US")}
                          </td>
                          <td className="py-1.5 pr-3 text-right">
                            {(row.objectives.estimatedInfidelity * 100).toFixed(3)}%
                          </td>
                          <td className="py-1.5 pr-3 text-right text-emerald-300">
                            {row.hypervolumeScore.toFixed(4)}
                          </td>
                          <td className="py-1.5 text-right">
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10px] ${verificationBadgeStyle(
                                row.verificationStatus,
                              )}`}
                            >
                              {row.verificationStatus}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Rejected & Dominated Negative Results Ledger */}
              <div
                className="rounded-lg border border-[#1a2436] bg-[#090d16] p-2.5 space-y-1.5"
                data-testid="frontier-rejected-log"
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-200">
                    Negative &amp; Dominated Candidate Ledger (Null-Result Preservation)
                  </span>
                  <span className="font-mono text-[10px] text-amber-300">
                    {evolution.rejectedOrDominated.length} non-Pareto / rejected proposals recorded
                  </span>
                </div>
                <div className="max-h-36 overflow-y-auto space-y-1 font-mono text-[10px]">
                  {evolution.rejectedOrDominated.slice(0, 10).map((neg) => (
                    <div
                      key={neg.genome.genomeId}
                      onClick={() => setSelectedGenomeId(neg.genome.genomeId)}
                      className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#182234] bg-[#070a10] px-2 py-1 cursor-pointer hover:border-cyan-500/40"
                    >
                      <span className="text-slate-300">
                        <strong>{neg.genome.genomeId}</strong> (parent {neg.genome.parentGenomeId ?? "root"} ·{" "}
                        {neg.genome.lastMutation})
                      </span>
                      <span className="text-slate-400">
                        2Q={neg.objectives.native2QGates} · dur={neg.objectives.scheduledDurationNs}ns · infid=
                        {(neg.objectives.estimatedInfidelity * 100).toFixed(2)}%
                      </span>
                      <span
                        className={
                          neg.disposition === "SEMANTIC_REJECTED"
                            ? "text-rose-300 font-semibold"
                            : "text-amber-200"
                        }
                      >
                        {neg.disposition} ({neg.verification.status})
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ── SUB-TAB 2: GENOME EDITOR & CANDIDATE POPULATION ── */}
      {subTab === "genome" && (
        <div className="space-y-3" data-testid="frontier-section-genome">
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
            {/* Interactive Allele Controls */}
            <div className="lg:col-span-5 rounded-lg border border-[#1a2436] bg-[#090d16] p-3 space-y-2.5">
              <div className="font-semibold text-slate-100">Typed FrontierGenome Allele Controls</div>

              <div className="space-y-1">
                <div className="font-mono text-[10px] text-slate-400">
                  Pass Pipeline: {editPasses.length > 0 ? editPasses.join(" → ") : "(empty)"}
                </div>
                <div className="flex flex-wrap gap-1">
                  {PASS_NAMES.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setEditPasses((prev) => [...prev, p].slice(0, 6))}
                      className="rounded border border-cyan-500/35 bg-cyan-500/10 px-2 py-0.5 font-mono text-[10px] text-cyan-200 hover:bg-cyan-500/20"
                    >
                      + {p}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setEditPasses([])}
                    className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-300 hover:bg-slate-800"
                  >
                    Clear
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
                <label className="space-y-0.5">
                  <span className="text-[10px] text-slate-400">Spanning-Tree Allele</span>
                  <select
                    value={editTreeMode}
                    onChange={(e) => setEditTreeMode(e.target.value as SpanningTreeMode)}
                    className="w-full rounded border border-[#223049] bg-[#070a10] px-2 py-1 text-[11px] text-slate-100"
                  >
                    <option value="snake_default">snake_default</option>
                    <option value="hub_centered">hub_centered</option>
                    <option value="bridge_tree">bridge_tree</option>
                    <option value="aggressive_shortcut">aggressive_shortcut (speculative)</option>
                  </select>
                </label>

                <label className="space-y-0.5">
                  <span className="text-[10px] text-slate-400">Root Wire</span>
                  <input
                    type="number"
                    min={0}
                    max={15}
                    value={editTreeRoot}
                    onChange={(e) => setEditTreeRoot(Math.max(0, Number(e.target.value) || 0))}
                    className="w-full rounded border border-[#223049] bg-[#070a10] px-2 py-1 text-[11px] text-slate-100"
                  />
                </label>

                <label className="space-y-0.5">
                  <span className="text-[10px] text-slate-400">XY4 Decoupling</span>
                  <select
                    value={editXy4Mode}
                    onChange={(e) => setEditXy4Mode(e.target.value as Xy4DecouplingMode)}
                    className="w-full rounded border border-[#223049] bg-[#070a10] px-2 py-1 text-[11px] text-slate-100"
                  >
                    <option value="off">off</option>
                    <option value="threshold_adaptive">threshold_adaptive</option>
                    <option value="always_xy4">always_xy4</option>
                  </select>
                </label>

                <label className="space-y-0.5">
                  <span className="text-[10px] text-slate-400">ZZ Threshold (Hz)</span>
                  <select
                    value={editXy4Threshold}
                    onChange={(e) => setEditXy4Threshold(Number(e.target.value))}
                    className="w-full rounded border border-[#223049] bg-[#070a10] px-2 py-1 text-[11px] text-slate-100"
                  >
                    <option value={6000}>6,000 Hz</option>
                    <option value={10000}>10,000 Hz</option>
                    <option value={15000}>15,000 Hz</option>
                  </select>
                </label>

                <label className="space-y-0.5">
                  <span className="text-[10px] text-slate-400">Syndrome Order Perm</span>
                  <input
                    type="number"
                    min={0}
                    max={5}
                    value={editSyndromeIdx}
                    onChange={(e) => setEditSyndromeIdx(Math.max(0, Math.min(5, Number(e.target.value) || 0)))}
                    className="w-full rounded border border-[#223049] bg-[#070a10] px-2 py-1 text-[11px] text-slate-100"
                  />
                </label>

                <label className="space-y-0.5">
                  <span className="text-[10px] text-slate-400">Sensing Cluster k</span>
                  <input
                    type="number"
                    min={1}
                    max={6}
                    value={editClusterSize}
                    onChange={(e) => setEditClusterSize(Math.max(1, Math.min(6, Number(e.target.value) || 1)))}
                    className="w-full rounded border border-[#223049] bg-[#070a10] px-2 py-1 text-[11px] text-slate-100"
                  />
                </label>
              </div>

              <button
                type="button"
                data-testid="frontier-eval-custom-genome"
                onClick={handleEvaluateCustomAlleles}
                className="w-full rounded-md border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
              >
                Synthesize &amp; Verify Allele Lowering
              </button>
            </div>

            {/* Editable Lowered DNA-Lang Preview & Apply/Mint Actions */}
            <div className="lg:col-span-7 rounded-lg border border-[#1a2436] bg-[#090d16] p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-100">
                  Lowered DNA-Lang Organism Preview ({selectedCandidate?.genome.genomeId ?? "custom"})
                </span>
                {liveBufferVerification && (
                  <span
                    className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${verificationBadgeStyle(
                      liveBufferVerification.status,
                    )}`}
                  >
                    {liveBufferVerification.status} · {liveBufferVerification.method}
                  </span>
                )}
              </div>

              <textarea
                value={dnaPreviewBuffer}
                data-testid="frontier-genome-dna-preview"
                aria-label="Editable candidate DNA-Lang preview"
                onChange={(e) => setDnaPreviewBuffer(e.target.value)}
                rows={9}
                className="w-full rounded border border-[#1e2b42] bg-[#06090f] p-2 font-mono text-[11px] text-cyan-100 focus:border-cyan-500/50 focus:outline-none"
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[10px] text-slate-400">
                  cert JCS: {liveBufferVerification?.certificateSha256.slice(0, 24) ?? "n/a"}…
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="frontier-apply-candidate"
                    onClick={handleApplyCandidate}
                    className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    Apply Candidate to Editor
                  </button>
                  <button
                    type="button"
                    data-testid="frontier-mint-receipt"
                    onClick={handleMintReceipt}
                    className="inline-flex items-center gap-1.5 rounded-md border border-cyan-500/50 bg-cyan-500/20 px-3 py-1.5 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/30"
                  >
                    <FileCheck2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Mint Candidate Evidence Receipt
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Candidate Population Table */}
          <div className="rounded-lg border border-[#1a2436] bg-[#090d16] p-2.5 space-y-1.5">
            <div className="font-semibold text-slate-200">
              Evaluated Candidate Population (Lineage, Mutations, Pareto Objectives &amp; Verification)
            </div>
            <div className="overflow-x-auto max-h-60">
              <table className="w-full font-mono text-[11px] text-slate-200" data-testid="frontier-population-table">
                <thead>
                  <tr className="border-b border-[#1a2436] text-left text-slate-400">
                    <th className="py-1 pr-2 font-normal">Genome ID</th>
                    <th className="py-1 pr-2 font-normal">Lineage</th>
                    <th className="py-1 pr-2 font-normal">Mutation Operator</th>
                    <th className="py-1 pr-2 text-right font-normal">Native 2Q</th>
                    <th className="py-1 pr-2 text-right font-normal">Duration</th>
                    <th className="py-1 pr-2 text-right font-normal">Infidelity</th>
                    <th className="py-1 pr-2 font-normal">Disposition</th>
                    <th className="py-1 text-right font-normal">Verification</th>
                  </tr>
                </thead>
                <tbody>
                  {allCandidates.slice(0, 18).map((cand) => {
                    const isSelected = selectedCandidate?.genome.genomeId === cand.genome.genomeId
                    return (
                      <tr
                        key={cand.genome.genomeId}
                        onClick={() => setSelectedGenomeId(cand.genome.genomeId)}
                        className={`cursor-pointer border-b border-[#182234]/60 transition ${
                          isSelected ? "bg-cyan-500/15 text-cyan-100" : "hover:bg-slate-800/40"
                        }`}
                      >
                        <td className="py-1.5 pr-2 font-semibold text-cyan-300">{cand.genome.genomeId}</td>
                        <td className="py-1.5 pr-2 text-slate-400">
                          g{cand.genome.generation} ← {cand.genome.parentGenomeId ?? "seed"}
                        </td>
                        <td className="py-1.5 pr-2">{cand.genome.lastMutation}</td>
                        <td className="py-1.5 pr-2 text-right">{cand.objectives.native2QGates}</td>
                        <td className="py-1.5 pr-2 text-right">{cand.objectives.scheduledDurationNs}ns</td>
                        <td className="py-1.5 pr-2 text-right">
                          {(cand.objectives.estimatedInfidelity * 100).toFixed(2)}%
                        </td>
                        <td className="py-1.5 pr-2 text-[10px] text-slate-300">{cand.disposition}</td>
                        <td className="py-1.5 text-right">
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] ${verificationBadgeStyle(
                              cand.verification.status,
                            )}`}
                          >
                            {cand.verification.status}
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ── SUB-TAB 3: HARDWARE ENVIRONMENTS & LOGICAL-ERROR CURVES ── */}
      {subTab === "hardware-qec" && (
        <div className="space-y-3" data-testid="frontier-section-hardware-qec">
          {/* Environment Selector Pills */}
          <div
            role="group"
            aria-label="Offline research models"
            data-testid="frontier-env-selector"
            className="flex flex-wrap gap-1.5"
          >
            {HARDWARE_ENVIRONMENT_IDS.map((id) => {
              const m = HARDWARE_ENVIRONMENT_MANIFESTS[id]
              const active = environmentId === id
              return (
                <button
                  key={id}
                  type="button"
                  data-testid={`frontier-env-${id}`}
                  aria-pressed={active}
                  onClick={() => setEnvironmentId(id)}
                  className={`rounded-lg border px-2.5 py-1.5 text-left font-mono text-[11px] transition ${
                    active
                      ? "border-cyan-500/50 bg-cyan-500/15 text-cyan-100"
                      : "border-[#1a2436] bg-[#090d16] text-slate-300 hover:border-cyan-500/30"
                  }`}
                >
                  <div className="font-semibold">{modelName(id)}</div>
                  <div className="text-[10px] text-slate-400">
                    p2={m.errorRates.p2q} · T2={m.coherence.t2Us}us · ZZ={m.residualZzHz}Hz
                  </div>
                </button>
              )
            })}
          </div>

          {/* Manifest Digest & Calibration Spec Grid */}
          <div className="rounded-lg border border-[#1a2436] bg-[#090d16] p-3 space-y-2 font-mono text-[11px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-sans text-xs font-semibold text-slate-100">{activeManifest.architecture === "qccd" ? "Independent trapped-ion simulation · no device connection" : activeManifest.label}</span>
              <span className="text-[10px] text-cyan-300">
                RFC 8785 JCS SHA-256: {activeManifest.manifestSha256}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-[10px]">
              <div className="rounded border border-[#1a2436] bg-[#0e1422] p-2">
                <div className="text-slate-400">1Q / 2Q Gate Error</div>
                <div className="text-slate-100 font-semibold">
                  p1={activeManifest.errorRates.p1q} · p2={activeManifest.errorRates.p2q}
                </div>
              </div>
              <div className="rounded border border-[#1a2436] bg-[#0e1422] p-2">
                <div className="text-slate-400">Readout / Reset Error</div>
                <div className="text-slate-100 font-semibold">
                  eM={activeManifest.errorRates.readoutError} · pR={activeManifest.errorRates.resetError}
                </div>
              </div>
              <div className="rounded border border-[#1a2436] bg-[#0e1422] p-2">
                <div className="text-slate-400">T1 / T2 &amp; Residual ZZ</div>
                <div className="text-slate-100 font-semibold">
                  {activeManifest.coherence.t1Us} / {activeManifest.coherence.t2Us} us · {activeManifest.residualZzHz} Hz
                </div>
              </div>
              <div className="rounded border border-[#1a2436] bg-[#0e1422] p-2">
                <div className="text-slate-400">Native Basis &amp; Dynamic</div>
                <div className="text-slate-100 font-semibold">
                  [{activeManifest.nativeGates.join(",")}] · FF={String(activeManifest.dynamicCapabilities.classicalFeedforward)}
                </div>
              </div>
            </div>
          </div>

          {/* Interactive SVG Multi-Code Logical Error Rate Curves */}
          <div className="rounded-lg border border-[#1a2436] bg-[#070b12] p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-100">
                Multi-Code Logical-Error-Rate Curves (R = 1..{lerReport.maxRounds} Syndrome Rounds · Log10 Scale)
              </span>
              <span className="font-mono text-[10px] text-slate-400">
                full-QEC break-even:{" "}
                <strong className={lerReport.anyFullQecBreakEven ? "text-emerald-300" : "text-amber-300"}>
                  {lerReport.anyFullQecBreakEven ? "ACHIEVED (MODELED)" : "NULL RESULT PRESERVED"}
                </strong>
              </span>
            </div>

            <svg
              viewBox={`0 0 ${lerSvgModel.W} ${lerSvgModel.H}`}
              data-testid="frontier-ler-svg"
              role="img"
              aria-label="Multi-code logical error rate curves across syndrome rounds"
              className="w-full h-auto rounded border border-[#141d2e] bg-[#05080e]"
            >
              {[-6, -5, -4, -3, -2, -1, 0].map((exp) => {
                const val = Math.pow(10, exp)
                const y = lerSvgModel.toY(val)
                return (
                  <g key={`ler-y-${exp}`}>
                    <line
                      x1={lerSvgModel.padL}
                      y1={y}
                      x2={lerSvgModel.W - lerSvgModel.padR}
                      y2={y}
                      stroke="#162136"
                      strokeDasharray="2 3"
                    />
                    <text
                      x={lerSvgModel.padL - 6}
                      y={y + 3}
                      textAnchor="end"
                      fill="#94a3b8"
                      fontSize="9"
                      fontFamily="monospace"
                    >
                      1e{exp}
                    </text>
                  </g>
                )
              })}

              {[1, 2, 3, 4, 5].map((r) => {
                const x = lerSvgModel.toX(r)
                return (
                  <g key={`ler-x-${r}`}>
                    <line
                      x1={x}
                      y1={lerSvgModel.padT}
                      x2={x}
                      y2={lerSvgModel.padT + lerSvgModel.plotH}
                      stroke="#162136"
                      strokeDasharray="2 3"
                    />
                    <text
                      x={x}
                      y={lerSvgModel.H - 15}
                      textAnchor="middle"
                      fill="#94a3b8"
                      fontSize="9"
                      fontFamily="monospace"
                    >
                      R={r}
                    </text>
                  </g>
                )
              })}

              {lerReport.curves
                .filter((c) => !hiddenCurves.has(c.codeId))
                .map((curve) => {
                  const style = LER_CURVE_COLORS[curve.codeId]
                  const pts = curve.points
                    .map((p) => `${lerSvgModel.toX(p.rounds).toFixed(1)},${lerSvgModel.toY(p.ler).toFixed(1)}`)
                    .join(" ")
                  return (
                    <g key={curve.codeId} data-code-id={curve.codeId}>
                      <polyline
                        points={pts}
                        fill="none"
                        stroke={style.stroke}
                        strokeWidth={curve.codeId === "unencoded_1q" ? "2" : "1.7"}
                        strokeDasharray={style.dash}
                      />
                      {curve.points.map((p) => (
                        <circle
                          key={`${curve.codeId}-${p.rounds}`}
                          cx={lerSvgModel.toX(p.rounds)}
                          cy={lerSvgModel.toY(p.ler)}
                          r={3}
                          fill={style.stroke}
                        >
                          <title>{`${curve.label} R=${p.rounds}: LER=${p.ler.toExponential(2)} (breakEven=${p.breakEvenAchieved})`}</title>
                        </circle>
                      ))}
                    </g>
                  )
                })}
            </svg>

            {/* Interactive Legend & R=5 Summary */}
            <div className="flex flex-wrap gap-1.5 pt-1">
              {lerReport.curves.map((curve) => {
                const hidden = hiddenCurves.has(curve.codeId)
                const style = LER_CURVE_COLORS[curve.codeId]
                const rLast = curve.points[curve.points.length - 1]
                return (
                  <button
                    key={curve.codeId}
                    type="button"
                    onClick={() => toggleCurveVisibility(curve.codeId)}
                    className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 font-mono text-[10px] transition ${
                      hidden
                        ? "border-slate-800 bg-slate-950 text-slate-500"
                        : "border-[#1e2b42] bg-[#0b101b] text-slate-200"
                    }`}
                  >
                    <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: style.stroke }} />
                    <span>{curve.codeId}</span>
                    <span className="text-slate-400">R5:{rLast?.ler.toExponential(1)}</span>
                    {curve.anyBreakEven ? (
                      <span className="text-emerald-300">WIN</span>
                    ) : (
                      <span className="text-amber-300">NULL</span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      )}

      {/* ── SUB-TAB 4: RESEARCH CAMPAIGNS & VERIFICATION CERTIFICATES ── */}
      {subTab === "campaigns" && (
        <div className="space-y-3" data-testid="frontier-section-campaigns">
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#1a2436] bg-[#090d16] p-2.5">
            <label className="flex items-center gap-1.5 font-mono text-[11px]">
              <span className="text-slate-400">Campaign:</span>
              <select
                value={activeCampaignId}
                data-testid="frontier-campaign-select"
                onChange={(e) => {
                  const id = e.target.value as FrontierCampaignId
                  setActiveCampaignId(id)
                  handleRunCampaign(id)
                }}
                className="rounded border border-[#223049] bg-[#070a10] px-2 py-1 text-[11px] text-slate-100"
              >
                {FRONTIER_CAMPAIGNS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.id} · {c.preregistration.domain}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              data-testid="frontier-run-campaign"
              onClick={() => handleRunCampaign(activeCampaignId)}
              className="inline-flex items-center gap-1.5 rounded-md bg-cyan-500 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              Run Preregistered Campaign
            </button>

            <button
              type="button"
              data-testid="frontier-copy-campaign-json"
              onClick={handleCopyCampaignJson}
              className="inline-flex items-center gap-1 rounded-md border border-[#24324c] bg-[#101828] px-2.5 py-1 text-xs text-slate-200 hover:border-cyan-500/40"
            >
              {campaignCopied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              Copy RFC 8785 JSON
            </button>

            <button
              type="button"
              data-testid="frontier-export-campaign-json"
              onClick={handleExportCampaignJson}
              className="inline-flex items-center gap-1 rounded-md border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Export Manifest JSON
            </button>
          </div>

          {/* Preregistration & Outcome Card */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
            <div className="lg:col-span-7 rounded-lg border border-[#1a2436] bg-[#090d16] p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-100">
                  {campaignResult.campaignId}: {campaignResult.preregistration.title}
                </span>
                <span
                  data-testid="frontier-claim-badge"
                  className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                    campaignResult.claimDecision.allowed
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                      : "border-amber-500/40 bg-amber-500/15 text-amber-200"
                  }`}
                >
                  {campaignResult.claimDecision.effectiveClaim ?? "CLAIM_DENIED_NULL_RESULT"}
                </span>
              </div>

              <p className="text-slate-300 leading-relaxed">{displayResearchText(campaignResult.preregistration.hypothesis)}</p>

              <div className="rounded border border-[#182234] bg-[#06090f] p-2 font-mono text-[10px] space-y-1 text-slate-300">
                <div>preregistration_sha256: {campaignResult.preregistrationSha256}</div>
                <div>campaign_result_sha256: {campaignResult.campaignResultSha256}</div>
                <div>
                  frozen_seed: {campaignResult.seedUsed} · hypothesis_passed:{" "}
                  <strong className={campaignResult.hypothesisPassed ? "text-emerald-300" : "text-amber-300"}>
                    {String(campaignResult.hypothesisPassed)}
                  </strong>{" "}
                  · negative_findings_preserved: <strong>{campaignResult.negativeFindingsCount}</strong>
                </div>
              </div>

              <div className="rounded border border-cyan-500/25 bg-cyan-950/20 p-2 text-[11px] text-cyan-100">
                <strong>Outcome:</strong> {displayResearchText(campaignResult.summary)}
              </div>
              <div className="text-[11px] text-slate-400">
                <strong>Claim Guard Rationale:</strong> {campaignResult.claimDecision.rationale}
              </div>
            </div>

            {/* Verification Certificate Inspector */}
            <div
              className="lg:col-span-5 rounded-lg border border-[#1a2436] bg-[#090d16] p-3 space-y-2"
              data-testid="frontier-certificate-inspector"
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-100 inline-flex items-center gap-1.5">
                  <ShieldCheck className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                  Verification Certificate Inspector
                </span>
                {campaignResult.verificationCertificate && (
                  <span
                    className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${verificationBadgeStyle(
                      campaignResult.verificationCertificate.status,
                    )}`}
                  >
                    {campaignResult.verificationCertificate.status}
                  </span>
                )}
              </div>

              {campaignResult.verificationCertificate ? (
                <div className="space-y-1.5 font-mono text-[10px] text-slate-300">
                  <div>method: {campaignResult.verificationCertificate.method}</div>
                  <div>qubits: {campaignResult.verificationCertificate.numQubits}Q</div>
                  <div>max_deviation: {String(campaignResult.verificationCertificate.maxDeviation ?? 0)}</div>
                  <div className="break-all">
                    cert_jcs_sha256: {campaignResult.verificationCertificate.certificateSha256}
                  </div>
                  {campaignResult.verificationCertificate.localWindowMerkleRoot && (
                    <div className="break-all">
                      merkle_root: {campaignResult.verificationCertificate.localWindowMerkleRoot}
                    </div>
                  )}
                  <div className="rounded border border-[#1a2436] bg-[#0e1422] p-2 space-y-0.5">
                    <div className="text-cyan-300 font-semibold">Stabilizer &amp; Hook-Fault Audit</div>
                    <div>
                      gadgets={campaignResult.verificationCertificate.stabilizerFaultAudit.syndromeGadgetCount} ·
                      max_weight={campaignResult.verificationCertificate.stabilizerFaultAudit.maxGadgetWeight} ·
                      hook_susceptible=
                      {String(campaignResult.verificationCertificate.stabilizerFaultAudit.hookErrorSusceptible)}
                    </div>
                    <div className="text-slate-400">
                      {campaignResult.verificationCertificate.stabilizerFaultAudit.note}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="text-slate-400">No candidate certificate attached.</div>
              )}
            </div>
          </div>

          {/* Domain-specific tables for DNA-FRONTIER-003 (Generalization) & DNA-FRONTIER-005 (Quantum Sensing QFI) */}
          {campaignResult.generalizationRows.length > 0 && (
            <div className="rounded-lg border border-[#1a2436] bg-[#090d16] p-2.5 space-y-1.5">
              <div className="font-semibold text-slate-200">
                Cross-Backend Generalization &amp; Adaptive XY4 Activation Matrix
              </div>
              <table className="w-full font-mono text-[11px] text-slate-200">
                <thead>
                  <tr className="border-b border-[#1a2436] text-left text-slate-400">
                    <th className="py-1 pr-3 font-normal">Environment</th>
                    <th className="py-1 pr-3 font-normal">XY4 Triggered</th>
                    <th className="py-1 pr-3 text-right font-normal">Baseline Infidelity</th>
                    <th className="py-1 pr-3 text-right font-normal">Adaptive Infidelity</th>
                    <th className="py-1 pr-3 text-right font-normal">Net Reduction</th>
                    <th className="py-1 text-right font-normal">Certificate</th>
                  </tr>
                </thead>
                <tbody>
                  {campaignResult.generalizationRows.map((row) => (
                    <tr key={row.environmentId} className="border-b border-[#182234]/60">
                      <td className="py-1 pr-3 text-cyan-300">{modelName(row.environmentId)}</td>
                      <td className="py-1 pr-3">{row.xy4Triggered ? "ACTIVE (High ZZ)" : "OFF (Low ZZ)"}</td>
                      <td className="py-1 pr-3 text-right">{(row.baselineInfidelity * 100).toFixed(2)}%</td>
                      <td className="py-1 pr-3 text-right">{(row.adaptiveInfidelity * 100).toFixed(2)}%</td>
                      <td className="py-1 pr-3 text-right text-emerald-300">
                        {(row.netInfidelityReduction * 100).toFixed(2)}%
                      </td>
                      <td className="py-1 text-right">{row.verificationStatus}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {campaignResult.sensingPartitions.length > 0 && (
            <div className="rounded-lg border border-[#1a2436] bg-[#090d16] p-2.5 space-y-1.5">
              <div className="font-semibold text-slate-200">
                Quantum Sensing Probe Cluster Partitioning · Quantum Fisher Information (F_Q vs Noisy SQL)
              </div>
              <table className="w-full font-mono text-[11px] text-slate-200">
                <thead>
                  <tr className="border-b border-[#1a2436] text-left text-slate-400">
                    <th className="py-1 pr-3 font-normal">Cluster Size k</th>
                    <th className="py-1 pr-3 text-right font-normal">Clusters</th>
                    <th className="py-1 pr-3 text-right font-normal">Modeled F_Q</th>
                    <th className="py-1 pr-3 text-right font-normal">F_Q / F_SQL Ratio</th>
                    <th className="py-1 text-right font-normal">Metrology Verdict</th>
                  </tr>
                </thead>
                <tbody>
                  {campaignResult.sensingPartitions.map((p) => (
                    <tr key={p.clusterSize} className="border-b border-[#182234]/60">
                      <td className="py-1 pr-3">k = {p.clusterSize}</td>
                      <td className="py-1 pr-3 text-right">{p.numClusters}</td>
                      <td className="py-1 pr-3 text-right">{p.quantumFisherInfo.toFixed(3)}</td>
                      <td className="py-1 pr-3 text-right">{p.qfiPerQubitRatioVsSql.toFixed(3)}x</td>
                      <td className="py-1 text-right">
                        {p.beatsSeparableSql ? (
                          <span className="text-emerald-300">BEATS_SQL</span>
                        ) : (
                          <span className="text-amber-300">SUB_SQL_PRESERVED</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
