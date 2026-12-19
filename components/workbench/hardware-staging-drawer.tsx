"use client"

import { useCallback, useMemo, useRef, useState } from "react"
import { Check, Clipboard, Download, ExternalLink, LoaderCircle, ShieldAlert, ShieldCheck, X } from "lucide-react"
import { useFocusTrap } from "@/hooks/use-focus-trap"
import { DEFAULT_OSIRIS_LOOPBACK } from "@/lib/osiris/loopback"
import { buildPcidV2StagingPackage, type PcidBackend, type PcidDdArm } from "@/lib/osiris/pcid-staging"
import type { CompileResult } from "@/lib/quantum/engine"

const TARGETS = [
  { provider: "IBM Quantum", backend: "ibm_fez", detail: "156Q Heron r2 · Heavy-Hex" },
  { provider: "IBM Quantum", backend: "ibm_marrakesh", detail: "156Q Heron r2 · Heavy-Hex" },
  { provider: "IBM Quantum", backend: "ibm_kingston", detail: "156Q Heron r2 · Heavy-Hex" },
  { provider: "Quantinuum Nexus", backend: "Helios-1", detail: "QCCD · trapped-ion" },
  { provider: "Quantinuum Nexus", backend: "H2-1", detail: "56Q · trapped-ion MCMR" },
  { provider: "IonQ", backend: "Forte Enterprise", detail: "36 algorithmic qubits" },
  { provider: "BlueQubit", backend: "BlueQubit GPU MPS / Pauli-Path", detail: "Simulator target · not physical QPU" },
  { provider: "BlueQubit", backend: "BlueQubit QPU", detail: "Provider availability must be confirmed at dispatch" },
] as const

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}

export function HardwareStagingDrawer({
  open,
  onClose,
  compiled,
  initialBackend,
  onStageStatus,
}: {
  open: boolean
  onClose: () => void
  compiled: CompileResult
  initialBackend?: string
  onStageStatus?: (status: "none" | "HARDWARE_STAGED") => void
}) {
  const panelRef = useRef<HTMLDivElement>(null)
  const [backend, setBackend] = useState<string>(initialBackend ?? "ibm_fez")
  const [ddArm, setDdArm] = useState<PcidDdArm>("staggered_xy4")
  const [hybridOutlierVeto, setHybridOutlierVeto] = useState(true)
  const [workerState, setWorkerState] = useState<"unchecked" | "checking" | "offline" | "connected">("unchecked")
  const [stageApproved, setStageApproved] = useState(false)
  const [stageState, setStageState] = useState<"idle" | "staging" | "bundle-ready" | "staged" | "rejected">("idle")
  const [message, setMessage] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const close = useCallback(() => onClose(), [onClose])
  useFocusTrap(panelRef, open, close)

  const selectedTarget = TARGETS.find((target) => target.backend === backend) ?? TARGETS[0]
  const stagingPackage = useMemo(() => {
    if (!compiled.ok) return null
    try {
      return buildPcidV2StagingPackage({
        backend: selectedTarget.backend as PcidBackend,
        sourceSha256: compiled.sourceSha256,
        qasmSha256: compiled.qasmSha256,
        numQubits: compiled.numQubits,
        isaDepth: compiled.metrics.depth,
        twoQubitGates: compiled.metrics.twoQubitGates,
        ddArm,
        hybridOutlierVeto,
      })
    } catch {
      return null
    }
  }, [compiled, selectedTarget.backend, ddArm, hybridOutlierVeto])
  const manifest = stagingPackage?.manifest ?? null
  const manifestHash = stagingPackage?.manifestSha256 ?? null
  const canonicalManifest = stagingPackage?.canonicalManifest ?? null
  const cliCommand = stagingPackage?.cliCommand ?? "osiris qpu deploy --manifest pcid.v2.json"

  const checkLocalWorker = async () => {
    setWorkerState("checking")
    setMessage(null)
    try {
      const response = await fetch(`${DEFAULT_OSIRIS_LOOPBACK}/v1/health`, {
        method: "GET",
        cache: "no-store",
        signal: AbortSignal.timeout(1800),
      })
      const health = (await response.json().catch(() => null)) as { ok?: unknown; status?: unknown } | null
      if (!response.ok || !(health?.ok === true || health?.status === "ok" || health?.status === "healthy")) throw new Error("health check not verified")
      setWorkerState("connected")
      setMessage("Loopback health endpoint responded. Staging still requires explicit confirmation.")
    } catch {
      setWorkerState("offline")
      setMessage("No local worker responded on 127.0.0.1:8788. Browser simulation remains separate; export a preregistered bundle instead.")
    }
  }

  const exportBundle = () => {
    if (!compiled.ok || !manifest || !manifestHash || !canonicalManifest) return
    downloadJson("pcid.v2.json", {
      manifest,
      canonical_manifest: canonicalManifest,
      openqasm3_isa: compiled.openqasm3,
      cli_command: cliCommand,
      disclaimer: "HARDWARE_STAGED describes a preregistered bundle only. No provider submission or QPU execution is claimed.",
    })
    setStageState("bundle-ready")
    onStageStatus?.("none")
    setMessage("Preregistered bundle downloaded. It has not been dispatched and does not claim hardware execution.")
  }

  const stageWithLocalWorker = async () => {
    if (workerState !== "connected" || !stageApproved || !manifest || !compiled.ok) return
    setStageState("staging")
    setMessage(null)
    try {
      const response = await fetch(`${DEFAULT_OSIRIS_LOOPBACK}/v1/qpu/stage`, {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ manifest, openqasm3_isa: compiled.openqasm3 }),
        signal: AbortSignal.timeout(12_000),
      })
      const result = (await response.json().catch(() => null)) as { outcome?: unknown; manifest_sha256?: unknown } | null
      const acknowledged = response.ok && result?.outcome === "HARDWARE_STAGED" && result.manifest_sha256 === manifest.manifest_sha256
      if (!acknowledged) {
      setStageState("rejected")
      onStageStatus?.("none")
      setMessage("Worker did not return an exact HARDWARE_STAGED acknowledgement for this manifest. No success status was recorded.")
        return
      }
      setStageState("staged")
      onStageStatus?.("HARDWARE_STAGED")
      setMessage("Local worker acknowledged this manifest as HARDWARE_STAGED. This is not QPU execution or QPU_VERIFIED evidence.")
    } catch {
      setWorkerState("offline")
      setStageState("rejected")
      onStageStatus?.("none")
      setMessage("Loopback staging failed or was unavailable. No hardware outcome is claimed; export the preregistered bundle instead.")
    }
  }

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(cliCommand)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      setMessage("Clipboard permission is unavailable. Select and copy the command text below.")
    }
  }

  if (!open) return null

  return (
    <div className="fixed inset-0 z-[80] flex justify-end bg-black/50 backdrop-blur-[2px]" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section ref={panelRef} role="dialog" aria-modal="true" aria-labelledby="qpu-staging-title" className="flex h-full w-full max-w-2xl flex-col overflow-y-auto border-l border-zinc-800 bg-zinc-950 text-zinc-100 shadow-2xl">
        <header className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-zinc-800 bg-zinc-950/95 px-5 py-4 backdrop-blur sm:px-7">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-zinc-400">Physical target staging · pcid.v2</p>
            <h2 id="qpu-staging-title" className="mt-1.5 text-xl font-semibold tracking-tight">Hardware staging &amp; dispatch</h2>
            <p className="mt-1 text-xs leading-5 text-zinc-400">The exported manifest is preregistered only. Hardware execution is never inferred from simulation or a successful download.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close hardware staging drawer" className="rounded-md border border-zinc-700 p-2 text-zinc-300 hover:bg-zinc-900"><X className="size-4" /></button>
        </header>

        <div className="flex flex-col gap-5 p-5 sm:p-7">
          <section className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4">
            <div className="flex items-start justify-between gap-3">
              <div><h3 className="text-sm font-semibold">Provider &amp; backend</h3><p className="mt-1 text-xs text-zinc-400">Target catalog only; live provider connectivity is not asserted.</p></div>
              <span className="rounded border border-zinc-700 px-2 py-1 font-mono text-[9px] text-zinc-300">NO LIVE SESSION</span>
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {TARGETS.map((target) => (
                <button key={target.backend} type="button" disabled={target.backend === "BlueQubit GPU MPS / Pauli-Path"} aria-pressed={backend === target.backend} onClick={() => setBackend(target.backend)} title={target.backend === "BlueQubit GPU MPS / Pauli-Path" ? "Simulation target only; physical PCID staging is disabled." : undefined} className={`min-w-0 rounded-md border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-45 ${backend === target.backend ? "border-zinc-400 bg-zinc-800" : "border-zinc-800 bg-zinc-950 hover:border-zinc-600"}`}>
                  <span className="block truncate text-xs font-semibold">{target.provider}</span>
                  <span className="mt-1 block truncate font-mono text-xs text-zinc-200">{target.backend}</span>
                  <span className="mt-1 block truncate text-[10px] text-zinc-500">{target.detail}</span>
                </button>
              ))}
            </div>
          </section>

          <section className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1.5 text-xs text-zinc-300">Dynamical decoupling arm
              <select value={ddArm} onChange={(e) => setDdArm(e.target.value as PcidDdArm)} className="h-10 rounded-md border border-zinc-700 bg-zinc-900 px-3 font-mono text-xs text-zinc-100">
                <option value="none">none</option><option value="xy4">xy4</option><option value="staggered_xy4">staggered_xy4</option>
              </select>
            </label>
            <fieldset className="rounded-md border border-zinc-800 bg-zinc-900/50 p-3">
              <legend className="px-1 text-xs font-medium text-zinc-300">PUB shot groups</legend>
              <p className="font-mono text-[11px] text-zinc-200">40 data PUBs · 4,096 shots each</p>
              <p className="mt-1 font-mono text-[11px] text-zinc-400">2 ECHO sentinels · 512 shots each</p>
              <p className="mt-1 text-[10px] text-zinc-500">Budget: {stagingPackage?.totalShots.toLocaleString() ?? "164,864"} total shots</p>
            </fieldset>
          </section>

          <label className="flex items-start gap-3 rounded-md border border-zinc-800 bg-zinc-900/50 p-3 text-xs leading-5 text-zinc-300">
            <input type="checkbox" checked={hybridOutlierVeto} onChange={(e) => setHybridOutlierVeto(e.target.checked)} className="mt-0.5 accent-zinc-200" />
            <span><strong className="font-semibold text-zinc-100">hybrid_outlier_veto</strong><span className="block text-zinc-400">Reject stale macro calibration on &gt;3σ or &gt;5% readout excursions; prefer ECHO sentinel evidence.</span></span>
          </label>

          <section className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div><h3 className="text-sm font-semibold">Loopback worker</h3><p className="mt-1 font-mono text-xs text-zinc-400">{DEFAULT_OSIRIS_LOOPBACK}</p></div>
              <button type="button" onClick={() => void checkLocalWorker()} disabled={workerState === "checking"} className="inline-flex min-h-9 items-center gap-2 rounded-md border border-zinc-700 px-3 text-xs font-medium hover:bg-zinc-800 disabled:opacity-50">
                {workerState === "checking" ? <LoaderCircle className="size-3.5 animate-spin" /> : <ShieldCheck className="size-3.5" />} Check /v1/health
              </button>
            </div>
            <p role="status" className="mt-3 flex items-center gap-2 text-xs text-zinc-400">
              <span className={`size-1.5 rounded-full ${workerState === "connected" ? "bg-emerald-500" : workerState === "checking" ? "bg-amber-500" : "bg-zinc-500"}`} />
              {workerState === "connected" ? "CONNECTED · local stage requires operator confirmation" : workerState === "checking" ? "Checking loopback health…" : "OFFLINE · TIER 1 FALLBACK · preregistered export available"}
            </p>
          </section>

          <section className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-4">
            <div className="flex items-center justify-between gap-3"><h3 className="text-sm font-semibold">Compilation &amp; estimate</h3><span className="font-mono text-[10px] text-zinc-400">static · no provider pricing</span></div>
            {compiled.ok ? (
              <div className="mt-3 grid grid-cols-3 gap-2 font-mono text-xs">
                <div className="rounded border border-zinc-800 bg-zinc-950 p-2"><span className="text-zinc-500">Qubits</span><strong className="mt-1 block tabular-nums">{compiled.numQubits}</strong></div>
                <div className="rounded border border-zinc-800 bg-zinc-950 p-2"><span className="text-zinc-500">ISA depth</span><strong className="mt-1 block tabular-nums">{compiled.metrics.depth}</strong></div>
                <div className="rounded border border-zinc-800 bg-zinc-950 p-2"><span className="text-zinc-500">2Q gates</span><strong className="mt-1 block tabular-nums">{compiled.metrics.twoQubitGates}</strong></div>
              </div>
            ) : <p className="mt-2 text-xs text-amber-300">Fix compilation errors before preparing a PCID bundle.</p>}
            {manifestHash && <p className="mt-3 break-all font-mono text-[10px] text-zinc-500">RFC 8785 manifest SHA-256 · {manifestHash}</p>}
          </section>

          <section className="rounded-lg border border-amber-500/30 bg-amber-950/10 p-4">
            <div className="flex items-start gap-2"><ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-400" /><div><h3 className="text-sm font-semibold">Fail-closed dispatch boundary</h3><p className="mt-1 text-xs leading-5 text-zinc-400">A local stage acknowledgement only confirms a staged manifest. It does not mean QPU submission or QPU_VERIFIED. Provider keys are never placed in request bodies, URLs, receipts, or exports.</p></div></div>
            <label className="mt-3 flex items-start gap-2 text-xs text-zinc-300">
              <input type="checkbox" checked={stageApproved} onChange={(e) => setStageApproved(e.target.checked)} className="mt-0.5 accent-zinc-200" />
              <span>I authorize sending this staging manifest to the local loopback worker. This does not authorize a provider run.</span>
            </label>
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" onClick={() => void stageWithLocalWorker()} disabled={!compiled.ok || workerState !== "connected" || !stageApproved || stageState === "staging"} className="inline-flex min-h-10 items-center gap-2 rounded-md bg-zinc-100 px-4 text-xs font-semibold text-zinc-950 disabled:cursor-not-allowed disabled:opacity-40">
                {stageState === "staging" ? <LoaderCircle className="size-3.5 animate-spin" /> : <ShieldCheck className="size-3.5" />} Stage via local worker
              </button>
              <button type="button" onClick={exportBundle} disabled={!compiled.ok} className="inline-flex min-h-10 items-center gap-2 rounded-md border border-zinc-700 px-4 text-xs font-semibold hover:bg-zinc-900 disabled:opacity-40"><Download className="size-3.5" /> Export preregistered bundle</button>
              <button type="button" onClick={() => void copyCommand()} disabled={!compiled.ok} className="inline-flex min-h-10 items-center gap-2 rounded-md border border-zinc-700 px-3 text-xs font-medium hover:bg-zinc-900 disabled:opacity-40"><Clipboard className="size-3.5" /> {copied ? "Copied" : "Copy CLI"}</button>
            </div>
            <code className="mt-3 block break-all rounded bg-zinc-950 p-2 font-mono text-[10px] leading-5 text-zinc-300">{cliCommand}</code>
            {stageState === "staged" && <p className="mt-3 inline-flex items-center gap-1.5 font-mono text-xs text-amber-300"><Check className="size-3.5" /> HARDWARE_STAGED · NOT QPU_VERIFIED</p>}
            {stageState === "bundle-ready" && <p className="mt-3 inline-flex items-center gap-1.5 font-mono text-xs text-zinc-300"><Check className="size-3.5" /> PREREGISTERED BUNDLE READY · NOT DISPATCHED</p>}
            {message && <p role="status" className="mt-3 text-xs leading-5 text-zinc-300">{message}</p>}
          </section>

          <a href="https://docs.quantinuum.com/" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 self-start text-xs text-zinc-400 hover:text-zinc-100">Provider setup documentation <ExternalLink className="size-3" /></a>
        </div>
      </section>
    </div>
  )
}
