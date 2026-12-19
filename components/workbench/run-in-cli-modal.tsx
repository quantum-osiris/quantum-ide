"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Lock,
  Radio,
  Terminal,
  Upload,
  X,
} from "lucide-react"
import {
  type ExecutionCapsuleV1,
  buildExecutionCapsule,
  formatCapsuleCliCommand,
  verifyExecutionCapsule,
} from "@/lib/osiris/capsule"
import {
  type ReceiptVerificationReport,
  verifyEvidenceReceiptBundle,
} from "@/lib/quantum/evidence-receipt"
import {
  buildHashLockedCliCommand,
  HARDWARE_TARGET_BACKENDS,
  type HardwareTargetBackendId,
} from "@/lib/workbench/preflight-readiness"
import { useEscapeKey } from "@/hooks/use-escape-key"

export interface RunInCliModalProps {
  open: boolean
  onClose: () => void
  filename?: string
  source: string
  qasm?: string
  templateId?: string | null
  shots: number
  seed: number
  noise: {
    depolarizing: number
    dephasing: number
    readout: number
  }
  hardwareRequested: boolean
  deepQecRequested: boolean
  defaultBackend?: HardwareTargetBackendId
  defaultMatchedControl?: boolean
}

export function RunInCliModal({
  open,
  onClose,
  filename = "circuit.qasm",
  source,
  qasm,
  templateId,
  shots,
  seed,
  noise,
  hardwareRequested,
  deepQecRequested,
  defaultBackend = "ibm_fez",
  defaultMatchedControl = true,
}: RunInCliModalProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [pairingCode, setPairingCode] = useState("")
  const [bridgeStatus, setBridgeStatus] = useState<string | null>(null)
  const [loopbackProbe, setLoopbackProbe] = useState<"checking" | "online" | "offline">("checking")
  const [importedResultJson, setImportedResultJson] = useState("")
  const [importedReceiptReport, setImportedReceiptReport] = useState<ReceiptVerificationReport | null>(null)
  const [selectedBackend, setSelectedBackend] = useState<HardwareTargetBackendId>(defaultBackend)
  const [includeMatchedControl, setIncludeMatchedControl] = useState<boolean>(defaultMatchedControl)

  useEffect(() => {
    setSelectedBackend(defaultBackend)
  }, [defaultBackend])

  useEffect(() => {
    setIncludeMatchedControl(defaultMatchedControl)
  }, [defaultMatchedControl])

  useEffect(() => {
    if (!open) return
    let active = true
    setLoopbackProbe("checking")
    const ctrl = new AbortController()
    const timer = window.setTimeout(() => ctrl.abort(), 1400)
    fetch("http://127.0.0.1:8788/healthz", { cache: "no-store", signal: ctrl.signal })
      .then((res) => {
        if (!active) return
        setLoopbackProbe(res.ok ? "online" : "offline")
      })
      .catch(() => {
        if (active) setLoopbackProbe("offline")
      })
      .finally(() => window.clearTimeout(timer))
    return () => {
      active = false
      ctrl.abort()
      window.clearTimeout(timer)
    }
  }, [open])

  const capsule: ExecutionCapsuleV1 = useMemo(
    () =>
      buildExecutionCapsule({
        source,
        qasm,
        templateId,
        shots,
        seed,
        noise,
        hardware: hardwareRequested,
        deepQec: deepQecRequested,
        issuedAt: "2026-11-30T00:00:00.000Z",
        ttlSeconds: 86400 * 365 * 5,
      }),
    [source, qasm, templateId, shots, seed, noise, hardwareRequested, deepQecRequested],
  )

  const cliCommands = useMemo(() => formatCapsuleCliCommand(capsule), [capsule])
  const hashLockedNpxCommand = useMemo(
    () =>
      buildHashLockedCliCommand({
        filename,
        backend: selectedBackend,
        shots,
        sourceSha256: capsule.request.source_sha256,
        includeMatchedControl,
      }),
    [filename, selectedBackend, shots, capsule.request.source_sha256, includeMatchedControl],
  )
  const policyVerify = useMemo(
    () => verifyExecutionCapsule(capsule, { nowIso: "2026-11-30T00:05:00.000Z" }),
    [capsule],
  )

  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const verdictRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  useEscapeKey(open, onClose)

  useEffect(() => {
    if (open) closeButtonRef.current?.focus()
  }, [open])

  // Scroll only the dialog's own scroll container so the verdict below the fold becomes visible.
  useEffect(() => {
    const container = scrollContainerRef.current
    const verdict = verdictRef.current
    if (!importedReceiptReport || !container || !verdict) return
    const overflow = verdict.getBoundingClientRect().bottom - container.getBoundingClientRect().bottom
    if (overflow <= 0) return
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    container.scrollBy({ top: overflow + 16, behavior: reduceMotion ? "auto" : "smooth" })
  }, [importedReceiptReport])

  if (!open) return null

  const copyText = (key: string, text: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(text)
    }
    setCopiedKey(key)
    setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800)
  }

  const handleDownloadCapsule = () => {
    const json = JSON.stringify(capsule, null, 2)
    const blob = new Blob([json], { type: "application/json;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = cliCommands.capsuleFilename
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleConnectLoopbackBridge = async () => {
    if (!pairingCode.trim()) {
      setBridgeStatus("Enter the local pairing code printed by `osiris_capsule_handler.py serve`.")
      return
    }
    setBridgeStatus("Pairing with http://127.0.0.1:8788/v1/pair …")
    try {
      const pairRes = await fetch("http://127.0.0.1:8788/v1/pair", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-OSIRIS-Pairing-Code": pairingCode.trim(),
        },
        body: JSON.stringify({ pairing_code: pairingCode.trim() }),
      })
      const pairData = (await pairRes.json().catch(() => null)) as {
        ok?: boolean
        token?: string
        error?: string
      } | null
      if (!pairRes.ok || !pairData?.ok || !pairData.token) {
        setBridgeStatus(`Pairing refused: ${pairData?.error ?? pairRes.statusText}`)
        return
      }

      setBridgeStatus("Paired. Dispatching capsule to local bridge …")
      const runRes = await fetch("http://127.0.0.1:8788/v1/capsules/run", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${pairData.token}`,
        },
        body: JSON.stringify(capsule),
      })
      const runData = (await runRes.json().catch(() => null)) as {
        ok?: boolean
        receipt_bundle?: unknown
        verification?: { error_code?: string }
      } | null
      if (!runRes.ok || !runData?.ok || !runData.receipt_bundle) {
        setBridgeStatus(
          `Execution refused by bridge: ${runData?.verification?.error_code ?? runRes.statusText}`,
        )
        return
      }
      const bundleStr = JSON.stringify(runData.receipt_bundle, null, 2)
      setImportedResultJson(bundleStr)
      setImportedReceiptReport(verifyEvidenceReceiptBundle(bundleStr))
      setBridgeStatus("Completed via loopback bridge and verified RFC 8785 Evidence Receipt.")
    } catch {
      setBridgeStatus(
        "Loopback bridge at 127.0.0.1:8788 is offline. Use the offline Capsule JSON download + CLI command above.",
      )
    }
  }

  const handleVerifyImportedResult = () => {
    if (!importedResultJson.trim()) return
    setImportedReceiptReport(verifyEvidenceReceiptBundle(importedResultJson))
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="osiris-cli-modal-title"
      data-testid="run-in-cli-modal"
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/80 backdrop-blur-sm sm:items-center sm:p-4"
    >
      <div
        ref={scrollContainerRef}
        className="max-h-[92dvh] w-full max-w-2xl overflow-y-auto overscroll-contain rounded-t-2xl border border-cyan-500/40 bg-slate-950 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-xs text-slate-200 shadow-2xl sm:max-h-[90vh] sm:rounded-xl sm:p-5"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Terminal className="h-4 w-4 text-cyan-400" />
              <h2 id="osiris-cli-modal-title" className="font-mono text-sm font-bold text-slate-100">
                Run in osiris-cli · Execution Capsule Bridge
              </h2>
              <span
                data-testid="capsule-handoff-reason"
                className="rounded border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-[10px] text-cyan-200"
              >
                {capsule.handoff_reason}
              </span>
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              Browser simulations cap at 12 qubits (`hardware=false`). Deeper QEC decoding, 13+ qubit circuits, or
              hardware-bound workflows execute via a content-addressed RFC 8785 capsule.
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Close osiris-cli modal"
            data-testid="close-cli-modal-btn"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 sm:h-8 sm:w-8"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-4">
          {/* Security & Signature Provenance Banner */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/70 p-3">
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                <span className="text-slate-400">Capsule Signature:</span>
                <span
                  data-testid="capsule-signature-status"
                  className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300"
                >
                  {capsule.signature.status} (Browser Default — Zero Client Secrets)
                </span>
                <span
                  data-testid="loopback-daemon-probe-badge"
                  className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                    loopbackProbe === "online"
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                      : "border-slate-700 bg-slate-800/80 text-slate-300"
                  }`}
                >
                  <Radio className="h-2.5 w-2.5" />
                  {loopbackProbe === "online"
                    ? "Local Bridge 127.0.0.1:8788 ONLINE"
                    : loopbackProbe === "checking"
                      ? "Probing 127.0.0.1:8788…"
                      : "Local Bridge Offline · Copy CLI Capsule"}
                </span>
              </div>
              <div className="font-mono text-[10px] text-slate-400">
                Scope: <code className="text-cyan-300">{capsule.scope}</code> · Nonce:{" "}
                <code>{capsule.nonce}</code>
              </div>
            </div>

            {!policyVerify.allowed_to_execute && (
              <div
                data-testid="capsule-policy-gate-warning"
                className="flex items-center gap-1.5 rounded border border-rose-500/40 bg-rose-950/30 px-2.5 py-1 font-mono text-[10px] text-rose-200"
              >
                <Lock className="h-3.5 w-3.5 text-rose-400" />
                <span>{policyVerify.error_code}</span>
              </div>
            )}
          </div>

          {hardwareRequested && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-950/30 p-2.5 text-[11px] text-amber-200"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <span>
                <strong>Fail-Closed Hardware Gate:</strong> Browser-generated capsules are{" "}
                <code>UNSIGNED</code>. The CLI reference handler refuses <code>hardware=true</code> unless you
                countersign the capsule locally with a trusted Ed25519 private key.
              </span>
            </div>
          )}

          {/* Capsule Content-Addressed Digests */}
          <div className="space-y-1.5 rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400">capsule_sha256:</span>
              <code data-testid="modal-capsule-sha256" className="break-all text-cyan-200">
                {capsule.capsule_sha256}
              </code>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400">source_sha256:</span>
              <code className="break-all text-slate-300">{capsule.request.source_sha256}</code>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400">qasm_sha256:</span>
              <code className="break-all text-slate-300">{capsule.request.qasm_sha256}</code>
            </div>
          </div>

          {/* Zero-Trust Hash-Locked Hardware / CLI Dispatch & BYOK Cloud Vault Connection */}
          <div
            data-testid="hardware-dispatch-paths-card"
            className="space-y-2.5 rounded-lg border border-amber-500/35 bg-slate-900/70 p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold text-amber-200">
                <KeyRound className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                <span>Governed Hardware &amp; CLI Dispatch (Zero Auto-Charge)</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Link
                  href="/ide-platform/settings"
                  data-testid="byok-vault-settings-link"
                  className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/15 px-2 py-1 font-mono text-[10px] font-semibold text-cyan-100 hover:bg-cyan-500/25"
                >
                  Connect BYOK QPU Keys in Vault
                  <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                </Link>
                <Link
                  href="/ide-platform/quantinuum"
                  className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[10px] text-slate-300 hover:border-cyan-500/40"
                >
                  QCCD / Nexus Console
                  <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                </Link>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-300">
              <label className="flex items-center gap-1.5">
                <span className="text-slate-400">Target QPU:</span>
                <select
                  value={selectedBackend}
                  aria-label="Target hardware QPU backend"
                  data-testid="cli-target-backend-select"
                  onChange={(e) => setSelectedBackend(e.target.value as HardwareTargetBackendId)}
                  className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-100"
                >
                  {HARDWARE_TARGET_BACKENDS.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex items-center gap-1.5 text-[10px] text-slate-300">
                <input
                  type="checkbox"
                  checked={includeMatchedControl}
                  onChange={(e) => setIncludeMatchedControl(e.target.checked)}
                />
                <span>Include matched zero-noise / no-fault reference control</span>
              </label>
            </div>

            <div className="space-y-1">
              <div className="text-[10px] text-slate-400">
                Hash-locked local CLI handoff (verifies active buffer SHA-256 before submitting to your own QPU credentials):
              </div>
              <div className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950 px-2.5 py-2 font-mono text-[11px]">
                <code data-testid="hash-locked-npx-cli-command" className="break-all text-amber-200">
                  {hashLockedNpxCommand}
                </code>
                <button
                  type="button"
                  data-testid="copy-npx-cli-command-btn"
                  onClick={() => copyText("npx", hashLockedNpxCommand)}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 hover:border-slate-500"
                >
                  {copiedKey === "npx" ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      Copy
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* 1. Canonical CLI Command + Reference Handler Command */}
          <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-900/50 p-3">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[11px] font-semibold text-slate-200">
                1. Copy CLI Capsule Command
              </span>
              <button
                type="button"
                data-testid="download-capsule-json-btn"
                onClick={handleDownloadCapsule}
                className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 font-mono text-[11px] font-semibold text-cyan-100 hover:bg-cyan-500/25"
              >
                <Download className="h-3.5 w-3.5" />
                Download {cliCommands.capsuleFilename}
              </button>
            </div>

            <div className="space-y-1.5">
              <div className="text-[10px] text-slate-400">
                Quantum Agent Lab CLI (download the capsule above, then run from that folder):
              </div>
              <div className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950 px-2.5 py-2 font-mono text-[11px]">
                <code data-testid="capsule-spec-command" className="break-all text-emerald-300">
                  {cliCommands.specCommand}
                </code>
                <button
                  type="button"
                  data-testid="copy-spec-command-btn"
                  onClick={() => copyText("spec", cliCommands.specCommand)}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 hover:border-slate-500"
                >
                  {copiedKey === "spec" ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      Copy
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="space-y-1.5 pt-1">
              <div className="text-[10px] text-slate-400">
                Local Reference Handler (included in this repository under <code>worker/</code>):
              </div>
              <div className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950 px-2.5 py-2 font-mono text-[11px]">
                <code data-testid="capsule-reference-command" className="break-all text-cyan-200">
                  {cliCommands.referenceCommand}
                </code>
                <button
                  type="button"
                  onClick={() => copyText("ref", cliCommands.referenceCommand)}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 hover:border-slate-500"
                >
                  {copiedKey === "ref" ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      Copy
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* 2. Optional Local Loopback Bridge Pairing */}
          <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-900/50 p-3">
            <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold text-slate-200">
              <Radio className="h-3.5 w-3.5 text-cyan-400" />
              <span>2. Optional: Pair with Local Loopback Bridge (127.0.0.1:8788)</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={pairingCode}
                onChange={(e) => setPairingCode(e.target.value)}
                placeholder="Enter local pairing code from terminal…"
                aria-label="Local loopback pairing code"
                className="flex-1 rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-[11px] text-slate-100 focus:border-cyan-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void handleConnectLoopbackBridge()}
                className="rounded border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 font-mono text-[11px] font-semibold text-cyan-100 hover:bg-cyan-500/25"
              >
                Pair &amp; Stream Run
              </button>
            </div>
            {bridgeStatus && <div className="font-mono text-[11px] text-slate-300">{bridgeStatus}</div>}
          </div>

          {/* 3. Offline Result Bundle Import */}
          <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-900/50 p-3">
            <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold text-slate-200">
              <Upload className="h-3.5 w-3.5 text-emerald-400" />
              <span>3. Offline Fallback: Import &amp; Verify CLI Receipt Bundle JSON</span>
            </div>
            <textarea
              value={importedResultJson}
              onChange={(e) => setImportedResultJson(e.target.value)}
              rows={3}
              placeholder="Paste the receipt bundle JSON emitted by `osiris_capsule_handler.py run --out bundle.json`…"
              aria-label="Imported CLI receipt bundle JSON"
              className="w-full rounded border border-slate-800 bg-slate-950 p-2 font-mono text-[11px] text-slate-100"
            />
            <button
              type="button"
              onClick={handleVerifyImportedResult}
              className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-2.5 py-1 font-mono text-[11px] font-semibold text-white hover:bg-emerald-500"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              Verify CLI Receipt Bundle
            </button>
            {importedReceiptReport && (
              <div
                ref={verdictRef}
                role="status"
                data-testid="cli-receipt-verdict"
                className={`rounded border p-2 font-mono text-[11px] ${
                  importedReceiptReport.ok
                    ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-200"
                    : "border-rose-500/40 bg-rose-950/30 text-rose-200"
                }`}
              >
                CLI Receipt Verdict: {importedReceiptReport.ok ? "INTEGRITY_VERIFIED" : "FAILED"} (
                {importedReceiptReport.computed_receipt_sha256?.slice(0, 16) ?? "n/a"}…)
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
