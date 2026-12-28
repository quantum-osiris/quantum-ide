"use client"

import { useMemo, useState } from "react"
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileCheck2,
  GitPullRequest,
  Lock,
  QrCode,
  ShieldCheck,
  Upload,
} from "lucide-react"
import { useEscapeKey } from "@/hooks/use-escape-key"
import { OsirisZenodoPublishModal } from "./osiris-zenodo-publish-modal"
import {
  buildQrMatrix,
  deriveCanonicalExecutionClass,
  encodeCompactReceiptHash,
  encodeFullReceiptBundleHash,
} from "@/lib/osiris/qr-svg"
import {
  type EvidenceReceiptBundleV2,
  type ReceiptVerificationReport,
  getReceiptV2CanonicalPreimageJson,
  verifyEvidenceReceiptBundle,
} from "@/lib/quantum/evidence-receipt"
import { EvidenceLedger, verifyLedgerChain } from "@/lib/osiris/evidence-ledger"

export interface EvidenceReceiptTabProps {
  bundle: EvidenceReceiptBundleV2
  isStale: boolean
  sessionLedger: EvidenceLedger
  onIncludeInLedger: () => void
  activeFile?: string
  activeSource?: string
  defaultOrgId?: string
  defaultProjectId?: string
}

function dimensionBadgeClass(value: string): string {
  if (
    value === "INTEGRITY_VERIFIED" ||
    value === "SIGNATURE_VALID" ||
    value === "SIGNER_TRUSTED" ||
    value === "INCLUDED_VERIFIED"
  ) {
    return "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
  }
  // Hardware has its own filled style (result-kind.css), never the green of an integrity check.
  if (value === "HARDWARE_ATTESTED") return "border-chart-5 bg-chart-5 text-primary-foreground"
  if (
    value === "DIGEST_MISMATCH" ||
    value === "MALFORMED_PAYLOAD" ||
    value === "SIGNATURE_INVALID" ||
    value === "INCLUSION_MISMATCH" ||
    value === "HARDWARE_UNVERIFIED"
  ) {
    return "border-rose-500/40 bg-rose-500/10 text-rose-300"
  }
  return "border-cyan-500/30 bg-cyan-500/10 text-cyan-200"
}

export function EvidenceReceiptTab({
  bundle,
  isStale,
  sessionLedger,
  onIncludeInLedger,
  activeFile = "circuit.qasm",
  activeSource,
  defaultOrgId = "",
  defaultProjectId = "",
}: EvidenceReceiptTabProps) {
  const [copiedField, setCopiedField] = useState<string | null>(null)
  const [importJsonText, setImportJsonText] = useState("")
  const [showImporter, setShowImporter] = useState(false)
  const [showQrShare, setShowQrShare] = useState(false)
  const [importedReport, setImportedReport] = useState<ReceiptVerificationReport | null>(null)
  const [zenodoModalOpen, setZenodoModalOpen] = useState(false)
  const [externalGateModal, setExternalGateModal] = useState<"zenodo" | "github" | null>(null)
  useEscapeKey(externalGateModal !== null, () => setExternalGateModal(null))

  const liveReport = useMemo(
    () =>
      verifyEvidenceReceiptBundle(bundle, {
        verifyLedgerProof: (proof, rcptSha) => sessionLedger.verifyReceiptInclusion(proof, rcptSha),
      }),
    [bundle, sessionLedger],
  )

  const canonicalPreimage = useMemo(
    () => getReceiptV2CanonicalPreimageJson(bundle.receipt),
    [bundle.receipt],
  )

  const ledgerCheck = useMemo(
    () => verifyLedgerChain(sessionLedger.getEntries()),
    [sessionLedger, bundle.receipt.ledger_proof],
  )

  const copyText = (key: string, text: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(text)
    }
    setCopiedField(key)
    setTimeout(() => setCopiedField((prev) => (prev === key ? null : prev)), 1800)
  }

  const handleDownloadBundle = () => {
    const json = JSON.stringify(bundle, null, 2)
    const blob = new Blob([json], { type: "application/json;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `${bundle.receipt.receipt_id}.bundle.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleVerifyImportedJson = () => {
    if (!importJsonText.trim()) return
    const report = verifyEvidenceReceiptBundle(importJsonText, {
      verifyLedgerProof: (proof, rcptSha) => sessionLedger.verifyReceiptInclusion(proof, rcptSha),
    })
    setImportedReport(report)
  }

  const rcpt = bundle.receipt
  const channels = rcpt.execution_parameters.noise
  const canonicalClass = useMemo(() => deriveCanonicalExecutionClass(bundle), [bundle])
  const sharePaths = useMemo(() => {
    const origin = typeof window !== "undefined" ? window.location.origin : "https://www.quantumagentlab.com"
    const qrUrl = `${origin}/verify#r=${encodeCompactReceiptHash(bundle)}`
    const fullUrl = `${origin}/verify#bundle=${encodeFullReceiptBundleHash(bundle)}`
    let qrModules: boolean[][] | null = null
    try {
      qrModules = buildQrMatrix(qrUrl)
    } catch {
      qrModules = null
    }
    return { qrUrl, fullUrl, qrModules }
  }, [bundle])

  return (
    <div className="space-y-3 text-xs" data-testid="evidence-receipt-tab-panel">
      {/* Stale warning if editor source or parameters changed since last run */}
      {isStale && (
        <div
          role="alert"
          data-testid="receipt-stale-warning"
          className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-[11px] text-amber-200"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
          <span>
            <strong>STALE RECEIPT:</strong> Editor code or simulation parameters changed after this receipt was
            minted. Click <strong>Run in browser</strong> to generate a fresh receipt for the current buffer.
          </span>
        </div>
      )}

      {/* Header & Primary Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/60 p-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs font-semibold text-slate-100">
              Evidence Receipt · RFC 8785 (JCS)
            </span>
            <span
              data-testid="receipt-schema-version"
              className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200"
            >
              {rcpt.schema_version}
            </span>
            <span
              data-testid="receipt-canonical-class-badge"
              className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300"
            >
              {canonicalClass}
            </span>
            <span
              data-testid="receipt-integrity-badge"
              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${dimensionBadgeClass(
                liveReport.dimensions.payload_integrity,
              )}`}
            >
              <CheckCircle2 className="h-3 w-3" />
              {liveReport.dimensions.payload_integrity}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-slate-400">
            Deterministic SHA-256 over RFC 8785 UTF-16 canonical preimage · PRNG{" "}
            <code className="text-slate-200">{rcpt.executor.prng}</code> · seed{" "}
            <code className="text-slate-200">{rcpt.execution_parameters.seed}</code> · shots{" "}
            <code className="text-slate-200">{rcpt.execution_parameters.shots}</code>
            <span data-testid="receipt-noise-channels" className="block text-slate-300">
              1Q depolarizing {"depolarizing1Q" in channels ? channels.depolarizing1Q : channels.depolarizing} ·{" "}
              2Q depolarizing {"depolarizing2Q" in channels ? channels.depolarizing2Q : channels.dephasing} ·{" "}
              Readout error {"readoutError" in channels ? channels.readoutError : channels.readout}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="download-receipt-bundle-btn"
            onClick={handleDownloadBundle}
            className="inline-flex items-center gap-1.5 rounded-md border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1.5 font-mono text-[11px] font-semibold text-cyan-100 hover:bg-cyan-500/25"
          >
            <Download className="h-3.5 w-3.5" />
            Download Receipt Bundle
          </button>

          {rcpt.ledger_proof.status === "NOT_IN_LEDGER" && (
            <button
              type="button"
              data-testid="include-in-ledger-btn"
              onClick={onIncludeInLedger}
              className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 font-mono text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              Append to Session Ledger
            </button>
          )}

          <button
            type="button"
            data-testid="archive-zenodo-sandbox-btn"
            onClick={() => setZenodoModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 font-mono text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25"
          >
            <BookOpen className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
            Archive Receipt → Zenodo Sandbox
          </button>

          <button
            type="button"
            data-testid="toggle-receipt-qr-btn"
            onClick={() => setShowQrShare((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-md border border-cyan-500/35 bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-cyan-200 hover:border-cyan-400"
          >
            <QrCode className="h-3.5 w-3.5 text-cyan-400" />
            {showQrShare ? "Hide Mobile QR" : "Mobile QR & Permalink"}
          </button>

          <button
            type="button"
            data-testid="toggle-receipt-importer-btn"
            onClick={() => setShowImporter((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-slate-200 hover:border-slate-500"
          >
            <Upload className="h-3.5 w-3.5" />
            {showImporter ? "Hide Verifier" : "Verify External Receipt"}
          </button>
        </div>
      </div>

      {showQrShare && (
        <div
          data-testid="receipt-qr-share-panel"
          className="flex flex-col gap-3 rounded-lg border border-cyan-500/35 bg-[#080d17] p-3 sm:flex-row sm:items-center"
        >
          {sharePaths.qrModules && (
            <div className="shrink-0 self-start rounded-lg bg-white p-2.5">
              <svg
                width={132}
                height={132}
                viewBox={`0 0 ${sharePaths.qrModules.length} ${sharePaths.qrModules.length}`}
                role="img"
                aria-label="Mobile QR code for cryptographic receipt verification"
                shapeRendering="crispEdges"
              >
                <rect width={sharePaths.qrModules.length} height={sharePaths.qrModules.length} fill="#ffffff" />
                {sharePaths.qrModules.map((row, r) =>
                  row.map((dark, c) =>
                    dark ? <rect key={`${r}-${c}`} x={c} y={r} width={1} height={1} fill="#07090e" /> : null,
                  ),
                )}
              </svg>
            </div>
          )}
          <div className="min-w-0 flex-1 space-y-2">
            <div className="font-mono text-xs font-semibold text-cyan-200">
              Mobile &amp; Foldable Cryptographic Receipt Permalink ({canonicalClass})
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              Scan on a phone or Galaxy Z Fold 8 to open the mobile Cryptographic Receipt &amp; Histogram Card, or copy
              the full RFC 8785 bundle permalink to recompute the client-side JCS SHA-256 preimage digest in any browser.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => copyText("full-permalink", sharePaths.fullUrl)}
                className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 font-mono text-[11px] text-cyan-100 hover:bg-cyan-500/25"
              >
                {copiedField === "full-permalink" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                {copiedField === "full-permalink" ? "Copied RFC 8785 Permalink" : "Copy Full RFC 8785 Permalink"}
              </button>
              <button
                type="button"
                onClick={() => copyText("qr-permalink", sharePaths.qrUrl)}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-[11px] text-slate-200 hover:border-slate-500"
              >
                {copiedField === "qr-permalink" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                {copiedField === "qr-permalink" ? "Copied Compact QR Link" : "Copy Compact QR Link"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 6 Independent Verification Dimensions */}
      <div
        className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6"
        data-testid="receipt-verification-dimensions"
      >
        {(
          [
            ["Payload Integrity", liveReport.dimensions.payload_integrity, "dim-payload-integrity"],
            ["Signature Validity", liveReport.dimensions.signature_validity, "dim-signature-validity"],
            ["Signer Trust", liveReport.dimensions.signer_trust, "dim-signer-trust"],
            ["Ledger Inclusion", liveReport.dimensions.ledger_inclusion, "dim-ledger-inclusion"],
            ["Execution Class", liveReport.dimensions.execution_provenance, "dim-execution-provenance"],
            ["Hardware Attestation", liveReport.dimensions.hardware_provenance, "dim-hardware-provenance"],
          ] as const
        ).map(([label, val, testId]) => (
          <div
            key={label}
            data-testid={testId}
            className="rounded-lg border border-slate-800 bg-slate-950/70 p-2"
          >
            <div className="text-[10px] uppercase tracking-wider text-slate-400">{label}</div>
            <div
              className={`mt-1 inline-block rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${dimensionBadgeClass(
                val,
              )}`}
            >
              {val}
            </div>
          </div>
        ))}
      </div>

      {/* Cryptographic Digests Table */}
      <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            Cryptographic SHA-256 Digest Chain
          </span>
          <span className="font-mono text-[10px] text-slate-400">Receipt ID: {rcpt.receipt_id}</span>
        </div>
        <div className="space-y-1.5 font-mono text-[11px]">
          {(
            [
              ["receipt_sha256 (RFC 8785 JCS)", rcpt.receipt_sha256, "digest-receipt-sha256"],
              ["source_sha256 (UTF-8)", rcpt.source_sha256, "digest-source-sha256"],
              ["qasm_sha256 (OpenQASM 3.0)", rcpt.qasm_sha256, "digest-qasm-sha256"],
              ["output_sha256 (RFC 8785 JCS)", rcpt.output_sha256, "digest-output-sha256"],
              ["legacy_v1_output_sha256", rcpt.legacy_v1_output_sha256, "digest-legacy-v1-output-sha256"],
              ["legacy_v1_receipt_sha256", rcpt.legacy_v1_receipt_sha256, "digest-legacy-v1-receipt-sha256"],
            ] as const
          ).map(([label, digest, testId]) => (
            <div
              key={label}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800/80 bg-slate-900/50 px-2.5 py-1.5"
            >
              <span className="text-slate-400">{label}</span>
              <div className="flex items-center gap-2">
                <code data-testid={testId} className="break-all text-cyan-200">
                  {digest}
                </code>
                <button
                  type="button"
                  onClick={() => copyText(label, digest)}
                  aria-label={`Copy ${label}`}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  {copiedField === label ? (
                    <Check className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Compiler Pass Lineage & Execution Parameters */}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
          <div className="mb-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            Compiler Pass Provenance ({rcpt.compiler_passes.length})
          </div>
          <div className="space-y-1.5 font-mono text-[11px]">
            {rcpt.compiler_passes.map((pass) => (
              <div
                key={`${pass.order}-${pass.name}`}
                className="rounded border border-slate-800 bg-slate-900/50 p-2"
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-200">
                    #{pass.order} · {pass.name}
                  </span>
                  <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300">
                    {pass.equivalence_status}
                  </span>
                </div>
                <div className="mt-1 text-[10px] text-slate-400">
                  in: <code>{pass.input_sha256.slice(0, 16)}…</code> → out:{" "}
                  <code>{pass.output_sha256.slice(0, 16)}…</code>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
          <div className="mb-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            Session Evidence Ledger Hash Chain
          </div>
          <div className="space-y-1 font-mono text-[11px] text-slate-300">
            <div>
              Ledger ID: <code className="text-cyan-200">{sessionLedger.ledgerId}</code>
            </div>
            <div>
              Chain Status:{" "}
              <span className={ledgerCheck.ok ? "text-emerald-400" : "text-rose-400"}>
                {ledgerCheck.ok ? `VERIFIED (${ledgerCheck.entry_count} entries)` : ledgerCheck.error}
              </span>
            </div>
            <div>
              Receipt Proof Status:{" "}
              <code className="text-cyan-200" data-testid="receipt-ledger-proof-status">
                {rcpt.ledger_proof.status}
              </code>
            </div>
            {rcpt.ledger_proof.entry_sha256 && (
              <div className="text-[10px] text-slate-400">
                Entry #{rcpt.ledger_proof.sequence}:{" "}
                <code>{rcpt.ledger_proof.entry_sha256.slice(0, 24)}…</code>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Compositional Local-Window Certificates, CPTP Choi Equivalence & Hardware Calibration Extension */}
      {bundle.verification_extension && (
        <div
          data-testid="receipt-verification-extension"
          className="rounded-lg border border-cyan-500/30 bg-slate-950/80 p-3 space-y-2 font-mono text-[11px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold uppercase tracking-wider text-cyan-200">
              Compositional &amp; Channel Verification Extension (RFC 8785 JCS)
            </span>
            {bundle.verification_extension_sha256 && (
              <span className="text-[10px] text-emerald-300">
                ext_sha256:{bundle.verification_extension_sha256.slice(0, 16)}…
              </span>
            )}
          </div>

          {bundle.verification_extension.local_window_verification && (
            <div className="rounded border border-slate-800 bg-slate-900/60 p-2 text-slate-300">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  Mode: <code className="text-cyan-300">compositional_local_window</code> ·{" "}
                  <strong>{bundle.verification_extension.local_window_verification.rewrite_count}</strong> rewrites (k ≤{" "}
                  {Math.max(1, bundle.verification_extension.local_window_verification.max_window_qubits)}Q)
                </span>
                <span className="text-emerald-300">
                  Σ|ΔU_i| ≤{" "}
                  {bundle.verification_extension.local_window_verification.cumulative_delta_u_upper_bound.toExponential(
                    2,
                  )}
                </span>
              </div>
              <div className="mt-1 text-[10px] text-slate-400">
                Merkle Root:{" "}
                <code className="text-cyan-200">
                  {bundle.verification_extension.local_window_verification.certificates_merkle_root}
                </code>
              </div>
            </div>
          )}

          {bundle.verification_extension.cptp_channel_verification && (
            <div className="rounded border border-slate-800 bg-slate-900/60 p-2 text-slate-300">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  CPTP Channel: <code className="text-cyan-300">choi_cptp_channel</code> (
                  {bundle.verification_extension.cptp_channel_verification.subspace} ·{" "}
                  {bundle.verification_extension.cptp_channel_verification.kraus_branches_compiled} Kraus branches)
                </span>
                <span className="text-emerald-300">
                  {bundle.verification_extension.cptp_channel_verification.classification} · F_pro ={" "}
                  {bundle.verification_extension.cptp_channel_verification.process_fidelity?.toFixed(6) ?? "n/a"}
                </span>
              </div>
              <div className="mt-1 text-[10px] text-slate-400">
                max |ΔJ| ={" "}
                {bundle.verification_extension.cptp_channel_verification.max_delta_choi?.toExponential(2) ?? "n/a"} ·
                completeness residual ={" "}
                {bundle.verification_extension.cptp_channel_verification.completeness_residual.toExponential(2)}
              </div>
            </div>
          )}

          {bundle.verification_extension.target_backend && (
            <div className="rounded border border-slate-800 bg-slate-900/60 p-2 text-slate-300">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  Target Profile:{" "}
                  <code className="text-cyan-300">{bundle.verification_extension.target_backend.device_id}</code> (
                  {bundle.verification_extension.target_backend.architecture})
                </span>
                <span className="text-cyan-200">
                  Native 2Q: {bundle.verification_extension.target_backend.post_routing_metrics.native_2q_count} · Est.
                  Fidelity:{" "}
                  {(
                    bundle.verification_extension.target_backend.post_routing_metrics.estimated_process_fidelity * 100
                  ).toFixed(2)}
                  %
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Canonical RFC 8785 (JCS) Preimage Payload */}
      <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            Canonical RFC 8785 (JCS) Preimage JSON ({canonicalPreimage.length} UTF-8 bytes)
          </span>
          <button
            type="button"
            onClick={() => copyText("jcs-preimage", canonicalPreimage)}
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[10px] text-slate-200 hover:border-slate-500"
          >
            {copiedField === "jcs-preimage" ? (
              <>
                <Check className="h-3 w-3 text-emerald-400" />
                Copied JCS
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                Copy Canonical JSON
              </>
            )}
          </button>
        </div>
        <pre
          data-testid="receipt-canonical-jcs-json"
          className="max-h-36 overflow-auto rounded border border-slate-900 bg-slate-950 p-2 font-mono text-[10px] leading-relaxed text-slate-300"
        >
          {canonicalPreimage}
        </pre>
      </div>

      {/* Interactive In-Browser Receipt Bundle Importer / Tamper Verifier */}
      {showImporter && (
        <div
          className="space-y-2 rounded-lg border border-cyan-500/30 bg-slate-950/90 p-3"
          data-testid="receipt-importer-panel"
        >
          <div className="flex items-center justify-between">
            <span className="font-mono text-[11px] font-semibold text-cyan-200">
              Independent In-Browser RFC 8785 Receipt Verifier
            </span>
            <button
              type="button"
              onClick={() => setImportJsonText(JSON.stringify(bundle, null, 2))}
              className="rounded border border-slate-700 px-2 py-0.5 font-mono text-[10px] text-slate-300 hover:border-slate-500"
            >
              Load Current Bundle
            </button>
          </div>
          <textarea
            value={importJsonText}
            onChange={(e) => setImportJsonText(e.target.value)}
            rows={6}
            placeholder="Paste a v2 or v3 evidence bundle here to verify RFC 8785 JCS integrity and test tamper detection..."
            aria-label="Receipt JSON to verify"
            data-testid="receipt-verify-textarea"
            className="w-full rounded border border-slate-800 bg-slate-900 p-2 font-mono text-[11px] text-slate-100 focus:border-cyan-500/50 focus:outline-none"
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="verify-imported-receipt-btn"
              onClick={handleVerifyImportedJson}
              className="inline-flex items-center gap-1.5 rounded bg-cyan-500 px-3 py-1.5 font-mono text-[11px] font-semibold text-slate-950 hover:bg-cyan-400"
            >
              <FileCheck2 className="h-3.5 w-3.5" />
              Verify Receipt JSON
            </button>
          </div>
          {importedReport && (
            <div
              data-testid="imported-receipt-report"
              className={`rounded border p-2.5 font-mono text-[11px] ${
                importedReport.ok
                  ? "border-emerald-500/40 bg-emerald-950/20 text-emerald-200"
                  : "border-rose-500/40 bg-rose-950/25 text-rose-200"
              }`}
            >
              <div className="font-semibold">
                Verdict: {importedReport.ok ? "VERIFIED (OK)" : "VERIFICATION FAILED"} ·{" "}
                {importedReport.dimensions.payload_integrity}
              </div>
              {importedReport.errors.length > 0 && (
                <ul className="mt-1 list-disc pl-4 text-rose-300">
                  {importedReport.errors.map((err, i) => (
                    <li key={i}>{err}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {/* Governed External Publishing Actions (Zenodo DOI & GitHub PR — Disabled / Confirmation-Gated by Default) */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/40 p-3">
        <div className="text-[11px] text-slate-400">
          <span className="font-semibold text-slate-200">External Archival &amp; PR Controls:</span> Gated by
          authenticated Tier 3 human approval. Offline verifier CLI:{" "}
          <code className="text-cyan-300">python3 worker/osiris_receipt_verifier.py &lt;bundle.json&gt;</code>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="mint-zenodo-doi-btn"
            onClick={() => setZenodoModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded border border-amber-500/40 bg-slate-900/80 px-2.5 py-1.5 font-mono text-[11px] text-amber-200 hover:border-amber-400"
          >
            <Lock className="h-3 w-3 text-amber-400" />
            Archive Receipt → Zenodo Sandbox
          </button>
          <button
            type="button"
            data-testid="open-github-pr-btn"
            onClick={() => setExternalGateModal("github")}
            className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-900/80 px-2.5 py-1.5 font-mono text-[11px] text-slate-300 hover:border-amber-500/50"
          >
            <GitPullRequest className="h-3 w-3 text-amber-400" />
            Open GitHub PR (Auth Gated)
          </button>
        </div>
      </div>

      {externalGateModal && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="external-publishing-gate-modal"
          className="rounded-lg border border-amber-500/40 bg-slate-950 p-3 text-xs text-slate-200"
        >
          <div className="flex items-center justify-between">
            <span className="font-mono font-semibold text-amber-300">
              {externalGateModal === "zenodo"
                ? "Tier 3 Gate: Zenodo Sandbox Deposit"
                : "Tier 3 Gate: Evidence-Backed GitHub Pull Request"}
            </span>
            <button
              type="button"
              onClick={() => setExternalGateModal(null)}
              className="rounded px-2 py-0.5 text-slate-400 hover:bg-slate-800"
            >
              Close
            </button>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-300">
            {externalGateModal === "zenodo"
              ? "External Zenodo archival is disabled in anonymous/offline workbench mode to prevent unapproved network side effects. When signed in with a connected Zenodo OAuth token, deposits target https://sandbox.zenodo.org by default and require an explicit Tier 3 approval token."
              : "Automated GitHub Pull Request creation is disabled in anonymous/offline workbench mode. Connect a scoped GitHub installation at /ide-platform/integrations or export the receipt bundle JSON above to attach to your commit manually."}
          </p>
          <div className="mt-2 flex items-center gap-2 font-mono text-[10px] text-slate-400">
            <ExternalLink className="h-3 w-3" />
            <span>Bound Receipt SHA-256: {rcpt.receipt_sha256}</span>
          </div>
        </div>
      )}

      <OsirisZenodoPublishModal
        open={zenodoModalOpen}
        onClose={() => setZenodoModalOpen(false)}
        activeFile={activeFile}
        activeSource={activeSource ?? canonicalPreimage}
        defaultOrgId={defaultOrgId}
        defaultProjectId={defaultProjectId}
        receiptSha256={rcpt.receipt_sha256}
      />
    </div>
  )
}
