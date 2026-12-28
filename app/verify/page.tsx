"use client"

import { BlueQubitReceiptCheck } from "@/components/workbench/bluequbit-receipt-check"
import { ResultKindBadge } from "@/components/workbench/result-kind"
import { canonicalFromLedger } from "@/lib/quantum/evidence-taxonomy"
import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { ArrowRight, CheckCircle2, ExternalLink, FileSearch, Loader2, QrCode, ShieldAlert, ShieldCheck } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import { DEMO_H2_QEC_PROOF_ID } from "@/lib/osiris/public-proof-ids"
import {
  decodeCompactReceiptHash,
  decodeFullReceiptBundleHash,
  deriveCanonicalExecutionClass,
  type CompactMobileReceiptCard,
} from "@/lib/osiris/qr-svg"
import { EXAMPLE_BUNDLE, VERIFY_ROUTE, parseVerifyReply, readBundle, type VerifyView } from "@/lib/osiris/verify-view"
import {
  verifyEvidenceReceiptBundle,
  type EvidenceReceiptBundleV2,
  type ReceiptVerificationReport,
} from "@/lib/quantum/evidence-receipt"
import {
  QEC001_PER_CYCLE_SCALING_ROWS,
  QEC001_R7_DECODER_ROWS,
  VERIFIED_EVIDENCE_LEDGER,
  findLedgerRecord,
  formatHypothesisBadges,
  ledgerVerdictLabel,
  qec001R7HeadlineMetrics,
  requireLedgerRecord,
} from "@/lib/quantum/workspace-data"

// Single source of truth: every QEC-001 disposition on this page comes from the ledger record.
const QEC001_RECORD = requireLedgerRecord("QEC-001")
const QEC001_DOI = QEC001_RECORD.doi ?? "10.5281/zenodo.24293756"
const QEC001_HEADLINE = qec001R7HeadlineMetrics()

/** Paste a PQA verification bundle; `POST /api/pqa/verify` decides. This page decides nothing. */
export default function VerifyPage() {
  const router = useRouter()
  const [text, setText] = useState("")
  const [busy, setBusy] = useState(false)
  const [view, setView] = useState<VerifyView | null>(null)
  const [error, setError] = useState("")
  const [proofLookupId, setProofLookupId] = useState("")
  const [lookupError, setLookupError] = useState("")
  const [hashMobileCard, setHashMobileCard] = useState<CompactMobileReceiptCard | null>(null)
  const [hashFullVerify, setHashFullVerify] = useState<{
    report: ReceiptVerificationReport
    bundle: EvidenceReceiptBundleV2 | null
  } | null>(null)
  const [doiQuery, setDoiQuery] = useState("")
  const [doiBusy, setDoiBusy] = useState(false)
  const [doiError, setDoiError] = useState("")
  const [doiResult, setDoiResult] = useState<{
    ok: boolean
    doi: string
    environment: "production" | "sandbox"
    recordId: number
    recordUrl: string
    metadata: {
      title: string
      publicationDate: string | null
      creators: Array<{ name: string; affiliation: string | null }>
      uploadType: string | null
      license: string | null
    }
    files: Array<{ key: string; size: number; checksum: string | null }>
    capsuleVerification: {
      kind: "OSIRIS_RECEIPT_V2" | "OSIRIS_PROVENANCE_V1" | "ARCHIVAL_RECORD_NO_EMBEDDED_RECEIPT"
      integrityVerified: boolean | null
      receiptSha256: string | null
      payloadIntegrity: string | null
      hardwareProvenance: string | null
      manifestSha256: string | null
    }
    ledgerCrossRef: {
      curatedLedgerId: string | null
      curatedTitle: string | null
      curatedVerdict: string | null
      curatedEvidenceClass: string | null
      publicProofDispositionId: string | null
    }
    disclaimer: string
  } | null>(null)

  async function resolveZenodoDoi(targetDoi?: string) {
    const query = (targetDoi ?? doiQuery).trim()
    if (!query) {
      setDoiError("Enter a Zenodo DOI (e.g. 10.5281/zenodo.24293756).")
      return
    }
    if (targetDoi) setDoiQuery(targetDoi)
    setDoiError("")
    setDoiResult(null)
    setDoiBusy(true)
    try {
      const res = await fetch(`/api/verify/zenodo?doi=${encodeURIComponent(query)}`, {
        cache: "no-store",
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || !data?.ok) {
        setDoiError(data?.error ?? `Could not resolve Zenodo DOI (${res.status}).`)
        return
      }
      setDoiResult(data)
    } catch {
      setDoiError("Zenodo resolver endpoint could not be reached.")
    } finally {
      setDoiBusy(false)
    }
  }

  useEffect(() => {
    const parseHash = () => {
      if (typeof window === "undefined") return
      const hash = window.location.hash.replace(/^#/, "")
      if (!hash) return
      const params = new URLSearchParams(hash)
      const fullB64 = params.get("bundle")
      if (fullB64) {
        const jsonStr = decodeFullReceiptBundleHash(fullB64)
        if (jsonStr) {
          const report = verifyEvidenceReceiptBundle(jsonStr)
          let parsedBundle: EvidenceReceiptBundleV2 | null = null
          try {
            parsedBundle = JSON.parse(jsonStr) as EvidenceReceiptBundleV2
          } catch {
            parsedBundle = null
          }
          setHashFullVerify({ report, bundle: parsedBundle })
          setHashMobileCard(null)
          return
        }
      }
      const compactB64 = params.get("r")
      if (compactB64) {
        const card = decodeCompactReceiptHash(compactB64)
        if (card) {
          setHashMobileCard(card)
          setHashFullVerify(null)
        }
      }
    }
    parseHash()
    window.addEventListener("hashchange", parseHash)
    return () => window.removeEventListener("hashchange", parseHash)
  }, [])

  async function verify() {
    setView(null)
    setError("")
    const b = readBundle(text)
    if (!b.ok) {
      setError(b.error)
      return
    }
    const candidate = b.body as Record<string, unknown>
    if (
      (candidate.bundle_version === "osiris.evidence-bundle.v2" || candidate.bundle_version === "osiris.evidence-bundle.v3") ||
      candidate.schema_version === "osiris.evidence-receipt.v2" || candidate.schema_version === "osiris.evidence-receipt.v3"
    ) {
      const report = verifyEvidenceReceiptBundle(text)
      const parsedBundle =
        (candidate.bundle_version === "osiris.evidence-bundle.v2" || candidate.bundle_version === "osiris.evidence-bundle.v3")
          ? (candidate as unknown as EvidenceReceiptBundleV2)
          : null
      setHashFullVerify({ report, bundle: parsedBundle })
      const ok = report.ok && report.dimensions.payload_integrity === "INTEGRITY_VERIFIED"
      setView({
        verified: ok,
        status: report.dimensions.payload_integrity,
        statusText: ok
          ? "RFC 8785 (JCS) canonical preimage and SHA-256 digests verified independently."
          : report.errors.join(" ") || "RFC 8785 digest verification failed.",
        checks: report.checks.map((chk) => ({
          name: chk.field,
          label: `${chk.field} (${chk.computed.slice(0, 16)}…)`,
          state: chk.match ? "MATCH" : "MISMATCH",
        })),
        error: ok ? "" : report.errors.join("; "),
        disclaimer: report.disclaimer,
        experimentId: report.computed_receipt_sha256,
      })
      return
    }
    setBusy(true)
    try {
      const res = await fetch(VERIFY_ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(b.body),
        cache: "no-store",
      })
      const v = parseVerifyReply(await res.json())
      if (v) setView(v)
      else setError("The verifier answered in an unexpected shape; treated as not verified.")
    } catch {
      setError("The verifier could not be reached; nothing was verified.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-8" data-verify={view ? (view.verified ? "verified" : "not-verified") : "idle"}>
      <h1 className="text-2xl font-bold">Verify a receipt</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Checks that a manifest and its results match their SHA-256 digests, and that an Quantum Agent Lab receipt in the connected
        ledger records both. It is an integrity check only: it does not show that hardware ran anything or that a
        result is scientifically valid.
      </p>

      <BlueQubitReceiptCheck />

      {/* Mobile & Permalink Client-Side RFC 8785 Receipt Card (QR / #bundle= / #r=) */}
      {hashFullVerify && (
        <section
          aria-label="Client-side RFC 8785 receipt verification"
          data-testid="client-hash-receipt-card"
          className="mt-5 space-y-3 rounded-xl border border-cyan-500/40 bg-[#080e1a] p-4 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-mono font-semibold text-cyan-200">
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              <span>Client-Side RFC 8785 (JCS) Receipt Recomputed</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
              {hashFullVerify.bundle && (
                <span className="rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-emerald-300">
                  {deriveCanonicalExecutionClass(hashFullVerify.bundle)}
                </span>
              )}
              <span
                className={`rounded border px-1.5 py-0.5 font-semibold ${
                  hashFullVerify.report.dimensions.payload_integrity === "INTEGRITY_VERIFIED"
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                    : "border-rose-500/40 bg-rose-500/15 text-rose-300"
                }`}
              >
                {hashFullVerify.report.dimensions.payload_integrity}
              </span>
            </div>
          </div>
          {hashFullVerify.bundle && (
            <div className="space-y-1 font-mono text-[11px] text-slate-300">
              <div>
                Receipt ID: <code className="text-cyan-200">{hashFullVerify.bundle.receipt.receipt_id}</code>
              </div>
              <div className="break-all">
                receipt_sha256: <code className="text-emerald-300">{hashFullVerify.bundle.receipt.receipt_sha256}</code>
              </div>
              <div>
                Shots: {hashFullVerify.bundle.receipt.execution_parameters.shots.toLocaleString()} · Seed:{" "}
                {hashFullVerify.bundle.receipt.execution_parameters.seed} · PRNG:{" "}
                {hashFullVerify.bundle.receipt.executor.prng}
              </div>
            </div>
          )}
        </section>
      )}

      {hashMobileCard && (
        <section
          aria-label="Mobile QR receipt summary card"
          data-testid="mobile-qr-receipt-card"
          className="mt-5 space-y-3 rounded-xl border border-cyan-500/40 bg-[#080e1a] p-4 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-mono font-semibold text-cyan-200">
              <QrCode className="h-4 w-4 text-cyan-400" />
              <span>QR Receipt Snapshot · {hashMobileCard.id}</span>
            </div>
            <span className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
              {hashMobileCard.cls}
            </span>
          </div>
          <div className="space-y-1 font-mono text-[11px] text-slate-300">
            <div className="break-all">
              RFC 8785 SHA-256: <code className="text-cyan-200">{hashMobileCard.sha}</code>
            </div>
            <div>
              source: <code>{hashMobileCard.src}…</code> · qasm: <code>{hashMobileCard.qasm}…</code>
            </div>
            <div>
              {hashMobileCard.shots.toLocaleString()} shots · seed {hashMobileCard.seed} · {hashMobileCard.prng}
            </div>
          </div>
          {hashMobileCard.top.length > 0 && (
            <div className="space-y-1.5 border-t border-[#1a2436] pt-2.5 font-mono">
              {hashMobileCard.top.map(([bits, cnt]) => {
                const pct = hashMobileCard.shots > 0 ? (cnt / hashMobileCard.shots) * 100 : 0
                return (
                  <div key={bits} className="flex items-center gap-2 text-[11px]">
                    <span className="w-16 shrink-0 text-cyan-300">|{bits}⟩</span>
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-800">
                      <div className="h-full bg-cyan-400" style={{ width: `${Math.max(2, Math.round(pct))}%` }} />
                    </div>
                    <span className="w-24 shrink-0 text-right text-slate-300">
                      {cnt} ({pct.toFixed(1)}%)
                    </span>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      )}
      <Textarea
        className="mt-4 min-h-[220px] font-mono text-xs"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={EXAMPLE_BUNDLE}
        aria-label="Verification bundle (JSON)"
        spellCheck={false}
      />
      <Button className="mt-3" onClick={() => void verify()} disabled={busy || !text.trim()}>
        {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Verify
      </Button>
      {error && (
        <p role="alert" className="mt-4 rounded border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
          {error}
        </p>
      )}
      {view && (
        <section aria-label="Verification result" className="mt-4 rounded-lg border border-border bg-card/50 p-4 text-sm">
          <p className={`flex items-center gap-2 font-semibold ${view.verified ? "text-emerald-300" : "text-amber-300"}`}>
            {view.verified ? <ShieldCheck className="h-4 w-4" /> : <ShieldAlert className="h-4 w-4" />}
            {view.verified ? "INTEGRITY VERIFIED" : "NOT VERIFIED"}{" "}
            <span className="font-mono text-xs text-muted-foreground">{view.status}</span>
          </p>
          <p className="mt-1">{view.statusText}</p>
          {view.error && <p className="mt-1 text-amber-200">{view.error}</p>}
          <ul className="mt-3 space-y-1 font-mono text-xs">
            {view.checks.map((c) => (
              <li key={c.name}>
                <span className={c.state === "MATCH" ? "text-emerald-300" : "text-amber-300"}>{c.state}</span> {c.label}
              </li>
            ))}
          </ul>
          {view.disclaimer && <p className="mt-3 text-xs text-muted-foreground">{view.disclaimer}</p>}
        </section>
      )}

      <section className="mt-8 rounded-lg border border-border bg-card/40 p-4 space-y-3">
        <h2 className="text-base font-semibold">Look up a public integrity record</h2>
        <p className="text-xs text-muted-foreground">
          Enter an opt-in published disposition UUID to inspect its canonical SHA-256 hashes, Zenodo DOI link, and
          embeddable SVG badge.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const trimmed = proofLookupId.trim()
            if (!UUID_RE.test(trimmed)) {
              setLookupError("Enter a valid disposition UUID (e.g. 00000000-0000-4000-8000-000000000000).")
              return
            }
            setLookupError("")
            router.push(`/verify/${encodeURIComponent(trimmed)}`)
          }}
          className="flex flex-col sm:flex-row gap-2"
        >
          <Input
            value={proofLookupId}
            onChange={(e) => setProofLookupId(e.target.value)}
            placeholder="Disposition UUID..."
            aria-label="Published disposition UUID"
            className="font-mono text-xs"
          />
          <Button type="submit" variant="outline" className="gap-1.5 bg-transparent shrink-0">
            Open Record <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </form>
        {lookupError && <p className="text-xs text-amber-300">{lookupError}</p>}
        <div className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 text-xs text-muted-foreground">
          <span>
            Preview the sample unsigned SHA-256 integrity record and SVG badge (5Q repetition-syndrome static fixture,
            simulated, hardware=false):
          </span>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => router.push(`/verify/${DEMO_H2_QEC_PROOF_ID}`)}
            className="gap-1.5 text-xs"
          >
            Inspect QEC reference proof (SIMULATED) <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>
            Compare with a reported hardware record from the archive, {QEC001_RECORD.shortCode} on {QEC001_RECORD.backend} ·{" "}
            {QEC001_RECORD.shots.toLocaleString()} shots · {ledgerVerdictLabel(QEC001_RECORD)} (Zenodo archive with job
            ID and SHA-256 manifest):
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="inspect-hardware-attested-record"
            onClick={() => void resolveZenodoDoi(QEC001_DOI)}
            className="gap-1.5 text-xs bg-transparent border-emerald-500/40 text-emerald-300"
          >
            Inspect reported hardware record ({QEC001_RECORD.shortCode}) <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </section>

      {/* Zenodo DOI & Evidence Capsule Resolver */}
      <section
        aria-label="Zenodo DOI and Evidence Capsule Resolver"
        data-testid="zenodo-doi-resolver-card"
        className="mt-6 rounded-lg border border-border bg-card/40 p-4 space-y-3"
      >
        <div className="space-y-1">
          <h2 className="text-base font-semibold">Resolve a Zenodo DOI &amp; Evidence Capsule</h2>
          <p className="text-xs text-muted-foreground">
            Inspect live Zenodo archival metadata, attached artifact checksums, and recomputed RFC 8785 / provenance
            digests for <code className="font-mono">10.5281/zenodo.*</code> or sandbox{" "}
            <code className="font-mono">10.5072/zenodo.*</code> records without fabricating unrecorded receipts.
          </p>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void resolveZenodoDoi()
          }}
          className="flex flex-col sm:flex-row gap-2"
        >
          <Input
            value={doiQuery}
            onChange={(e) => setDoiQuery(e.target.value)}
            placeholder="10.5281/zenodo.24293756"
            aria-label="Zenodo DOI or record URL"
            data-testid="zenodo-doi-input"
            className="font-mono text-xs"
          />
          <Button
            type="submit"
            variant="outline"
            disabled={doiBusy || !doiQuery.trim()}
            data-testid="zenodo-doi-resolve-btn"
            className="gap-1.5 bg-transparent shrink-0"
          >
            {doiBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileSearch className="h-3.5 w-3.5" />}
            Resolve DOI
          </Button>
        </form>
        {doiError && (
          <p role="alert" className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            {doiError}
          </p>
        )}
        {doiResult && (
          <div
            data-testid="zenodo-doi-result-panel"
            className="space-y-3 rounded-lg border border-cyan-500/30 bg-[#080e1a] p-3.5 text-xs"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-0.5">
                <div className="font-semibold text-slate-100">{doiResult.metadata.title}</div>
                <div className="font-mono text-[11px] text-slate-400">
                  DOI: <code className="text-cyan-300">{doiResult.doi}</code> · Env:{" "}
                  <span className="uppercase">{doiResult.environment}</span>
                  {doiResult.metadata.publicationDate ? ` · Published ${doiResult.metadata.publicationDate}` : ""}
                  {doiResult.metadata.license ? ` · License ${doiResult.metadata.license}` : ""}
                </div>
              </div>
              <a
                href={doiResult.recordUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-1 font-mono text-[10px] text-cyan-200 hover:bg-cyan-500/20"
              >
                Open on Zenodo <ExternalLink className="h-3 w-3" />
              </a>
            </div>

            <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
              <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-slate-300">
                Capsule Type: {doiResult.capsuleVerification.kind}
              </span>
              {doiResult.capsuleVerification.integrityVerified === true && (
                <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 font-semibold text-emerald-300">
                  CAPSULE DIGEST VERIFIED
                </span>
              )}
              {doiResult.capsuleVerification.integrityVerified === false && (
                <span className="rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 font-semibold text-rose-300">
                  CAPSULE DIGEST MISMATCH
                </span>
              )}
              {doiResult.ledgerCrossRef.curatedLedgerId && (
                <span className="rounded border border-cyan-500/40 bg-cyan-500/10 px-1.5 py-0.5 text-cyan-200">
                  Quantum Agent Lab Ledger: {doiResult.ledgerCrossRef.curatedVerdict} ({doiResult.ledgerCrossRef.curatedEvidenceClass})
                  {(() => {
                    const rec = findLedgerRecord(doiResult.ledgerCrossRef.curatedLedgerId ?? "")
                    const badges = rec ? formatHypothesisBadges(rec) : ""
                    return badges ? ` · ${badges}` : ""
                  })()}
                </span>
              )}
            </div>

            {doiResult.files.length > 0 && (
              <div className="space-y-1 border-t border-[#1a2436] pt-2 font-mono text-[11px]">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">
                  Archived Record Artifacts ({doiResult.files.length})
                </div>
                <ul className="space-y-1">
                  {doiResult.files.slice(0, 8).map((f) => (
                    <li key={f.key} className="flex flex-wrap items-center justify-between gap-2 text-slate-300">
                      <span className="text-cyan-200">{f.key}</span>
                      <span className="text-slate-400">
                        {(f.size / 1024).toFixed(1)} KiB{f.checksum ? ` · ${f.checksum}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="text-[11px] text-slate-400">{doiResult.disclaimer}</p>
          </div>
        )}
      </section>

      {/* Published Evidence Ledger (open by default so reviewers can audit DOIs and QEC-001 immediately) */}
      <section className="mt-8 rounded-lg border border-border bg-card/40 p-5 space-y-6">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">Published evidence ledger ({VERIFIED_EVIDENCE_LEDGER.length} records)</h2>
          <p className="text-xs text-muted-foreground">
            Includes hardware executions, pre-registered simulation records, null results / errata withdrawals, and
            refuted claims quarantined by the claims register.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-border text-muted-foreground font-mono">
                <th className="py-2 pr-3">Class</th>
                <th className="py-2 pr-3">Record Title &amp; Summary</th>
                <th className="py-2 pr-3">Verdict</th>
                <th className="py-2 pr-3">Backend / Shots</th>
                <th className="py-2">Zenodo DOI</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {VERIFIED_EVIDENCE_LEDGER.map((rec) => {
                const tag =
                  rec.evidenceTag ??
                  (rec.evidenceClass === "HARDWARE_REPORTED"
                    ? "HARDWARE"
                    : rec.evidenceClass === "SIMULATED_BENCHMARK"
                      ? "SIMULATED"
                      : "REGISTER")
                return (
                  <tr key={rec.id} className="align-top">
                    <td className="py-2.5 pr-3 font-mono">
                      {tag === "REGISTER" ? (
                        <Badge
                          title={canonicalFromLedger(rec).basis}
                          variant="outline"
                          className="border-rose-500/40 text-rose-300 text-[10px]"
                        >
                          {canonicalFromLedger(rec).evidenceClass ?? tag}
                        </Badge>
                      ) : (
                        <ResultKindBadge kind={tag === "HARDWARE" ? "hardware" : "simulator"} title={canonicalFromLedger(rec).basis}>
                          {canonicalFromLedger(rec).evidenceClass ?? tag}
                        </ResultKindBadge>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 space-y-1">
                      <div className="font-semibold text-foreground">{rec.title}</div>
                      {rec.zenodoTitle && rec.zenodoTitle !== rec.title && (
                        <div className="text-[11px] text-slate-400">
                          Zenodo title{rec.zenodoVersion ? ` (v${rec.zenodoVersion})` : ""}: <em>{rec.zenodoTitle}</em>
                        </div>
                      )}
                      {rec.zenodoTitle && rec.zenodoTitle === rec.title && rec.zenodoVersion && (
                        <div className="text-[11px] text-slate-400">Matches Zenodo record title (v{rec.zenodoVersion})</div>
                      )}
                      <p className="text-[11px] text-muted-foreground leading-relaxed">{rec.summary}</p>
                    </td>
                    <td className="py-2.5 pr-3 font-mono">
                      <span
                        data-testid={`ledger-verdict-${rec.id}`}
                        className={`whitespace-nowrap ${
                          rec.verdict === "SUPPORTED"
                            ? "text-emerald-300"
                            : rec.verdict === "PARTIAL"
                              ? "text-amber-300"
                              : rec.verdict === "NULL"
                                ? "text-slate-300"
                                : "text-rose-300"
                        }`}
                      >
                        {ledgerVerdictLabel(rec)}
                      </span>
                      {rec.hypotheses && rec.hypotheses.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1" aria-label={`Hypothesis outcomes: ${formatHypothesisBadges(rec)}`}>
                          {rec.hypotheses.map((h) => (
                            <span
                              key={h.id}
                              title={h.scope ? `${h.id} (${h.scope}): ${h.outcome}` : `${h.id}: ${h.outcome}`}
                              className={`rounded border px-1 py-0.5 text-[10px] ${
                                h.outcome === "PASS"
                                  ? "border-emerald-500/40 text-emerald-300"
                                  : "border-rose-500/40 text-rose-300"
                              }`}
                            >
                              {h.id} {h.outcome === "PASS" ? "✓" : "✗"}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-[11px] text-muted-foreground">
                      <div>{rec.backend}</div>
                      {rec.shots > 0 && (
                        <div>
                          {rec.shots.toLocaleString()} shots{rec.shotsBreakdown ? ` (${rec.shotsBreakdown})` : ""}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 font-mono text-[11px] whitespace-nowrap">
                      {rec.doi ? (
                        <div className="space-y-1">
                          <a
                            href={`https://doi.org/${encodeURIComponent(rec.doi)}`}
                            target="_blank"
                            rel="noreferrer"
                            className="block text-cyan-400 hover:underline"
                          >
                            {rec.doi}
                          </a>
                          {rec.supersededDois?.length ? (
                            <span className="block text-[10px] text-slate-500">
                              supersedes {rec.supersededDois.join(", ")}
                            </span>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => void resolveZenodoDoi(rec.doi!)}
                            className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] text-cyan-200 hover:bg-cyan-500/20"
                          >
                            Inspect Capsule
                          </button>
                        </div>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        {/* QEC-001 Per-Cycle ε_L and Distance Scaling Λ */}
        <div className="space-y-3 border-t border-border pt-5">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold">
              QEC-001 (`ibm_fez`) — Logical Error per Cycle ε_L(d, R) &amp; Distance Suppression Λ
            </h3>
            <p className="text-xs text-muted-foreground">
              Job <code className="font-mono">dbtl2vb2kf8s73c9a0d0</code> · 393,216 total shots (16,384 pooled shots
              per cell, zero postselection, pre-submission calibration priors) ·{" "}
              <a
                href={`https://doi.org/${QEC001_DOI}`}
                target="_blank"
                rel="noreferrer"
                className="text-cyan-400 hover:underline font-mono"
              >
                {QEC001_DOI}
              </a>
              . <strong>Status:</strong>{" "}
              <span className="font-mono text-amber-300" data-testid="qec001-verdict-label">
                {ledgerVerdictLabel(QEC001_RECORD)}
              </span>{" "}
              ({formatHypothesisBadges(QEC001_RECORD)}) — QEC-H3 defect ceiling not met on{" "}
              <code className="font-mono">phase_flip_x</code> (0.1265–0.1284 &gt; 0.1200; localized{" "}
              <code className="font-mono">q107</code> T2 = 18.17 µs hotspot).
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-[11px] border-collapse">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="py-1.5 pr-3">Basis</th>
                  <th className="py-1.5 pr-3">Cycles R</th>
                  <th className="py-1.5 pr-3">ε_L(d=3) ± SE</th>
                  <th className="py-1.5 pr-3">ε_L(d=5) ± SE</th>
                  <th className="py-1.5 pr-3">ε_L(d=7) ± SE</th>
                  <th className="py-1.5 pr-3">Λ(3→5)</th>
                  <th className="py-1.5 pr-3">Λ(5→7)</th>
                  <th className="py-1.5">Λ(3→7)</th>
                </tr>
              </thead>
              <tbody>
                {QEC001_PER_CYCLE_SCALING_ROWS.map((row) => (
                  <tr key={`${row.sector}-R${row.rounds}`} className="border-b border-border/50">
                    <td className="py-1.5 pr-3 text-foreground">{row.sector}</td>
                    <td className="py-1.5 pr-3">R={row.rounds}</td>
                    <td className="py-1.5 pr-3">{row.epsD3}</td>
                    <td className="py-1.5 pr-3">{row.epsD5}</td>
                    <td className="py-1.5 pr-3 text-emerald-300">{row.epsD7}</td>
                    <td className="py-1.5 pr-3">{row.lambda3to5.toFixed(2)}×</td>
                    <td className="py-1.5 pr-3">{row.lambda5to7.toFixed(2)}×</td>
                    <td className="py-1.5 font-semibold text-cyan-300">{row.lambda3to7.toFixed(2)}×</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* QEC-001 R=7 Decoder Comparison (MWPM vs Majority) & Mean Detector Defect */}
        <div className="space-y-2 border-t border-border pt-4">
          <h3 className="text-sm font-semibold">
            QEC-001 (R = 7) — Decoder Comparison (MWPM vs majority) &amp; Mean Detector Defect
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-[11px] border-collapse">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="py-1.5 pr-3">Basis (R=7)</th>
                  <th className="py-1.5 pr-3">Distance d</th>
                  <th className="py-1.5 pr-3">MWPM P_L (Errors)</th>
                  <th className="py-1.5 pr-3">Majority P_L (Errors)</th>
                  <th className="py-1.5 pr-3" title="Majority P_L ÷ MWPM P_L at the same (d, R): a decoder comparison, not code-distance scaling">
                    Decoder gain (MWPM vs majority)
                  </th>
                  <th className="py-1.5">Mean Defect p̄_det (&lt;0.12 H3)</th>
                </tr>
              </thead>
              <tbody>
                {QEC001_R7_DECODER_ROWS.map((row) => (
                  <tr key={`${row.sector}-d${row.distance}`} className="border-b border-border/50">
                    <td className="py-1.5 pr-3 text-foreground">{row.sector}</td>
                    <td className="py-1.5 pr-3">d={row.distance}</td>
                    <td className="py-1.5 pr-3">{row.mwpmPl}</td>
                    <td className="py-1.5 pr-3">{row.majorityPl}</td>
                    <td className="py-1.5 pr-3 text-cyan-300">{row.mwpmVsMajority.toFixed(2)}×</td>
                    <td className={`py-1.5 ${row.meetsH3Ceiling ? "text-emerald-300" : "text-amber-300"}`}>
                      {row.meanDefect} {row.meetsH3Ceiling ? "(< 0.12)" : "(> 0.12 · H3 not met)"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-muted-foreground leading-relaxed" data-testid="decoder-vs-distance-note">
            <strong>Two different suppression numbers.</strong> <em>Decoder gain</em> compares space-time MWPM with
            final-round majority vote at a fixed (d, R) — e.g. {QEC001_HEADLINE.decoderGainZ.toFixed(2)}× for{" "}
            <code className="font-mono">bit_flip_z</code> and {QEC001_HEADLINE.decoderGainX.toFixed(2)}× for{" "}
            <code className="font-mono">phase_flip_x</code> at d = 7, R = 7. <em>Distance scaling</em> Λ(3→7) compares
            MWPM per-cycle ε_L at d = 3 against d = 7 (table above): at R = 7, Λ(3→7) ={" "}
            {QEC001_HEADLINE.lambda3to7Z.toFixed(2)}× in Z and {QEC001_HEADLINE.lambda3to7X.toFixed(2)}× in X — the
            figures quoted on /consulting and /about.
          </p>
        </div>
      </section>
    </div>
  )
}
