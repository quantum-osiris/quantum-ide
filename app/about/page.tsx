import type { Metadata } from "next"
import Link from "next/link"
import { ArrowRight, ExternalLink, Github, ShieldCheck } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  formatHypothesisBadges,
  ledgerErrataRecords,
  ledgerVerdictLabel,
  requireLedgerRecord,
} from "@/lib/quantum/workspace-data"

const FEATURED_HARDWARE_RECORDS = [
  requireLedgerRecord("10.5281/zenodo.24486953"),
  requireLedgerRecord("10.5281/zenodo.24293756"),
]

const ERRATA_RECORDS = ledgerErrataRecords()

export const metadata: Metadata = {
  title: "About",
  description:
    "About Quantum Agent Lab, Devin Phillip Davis, published IBM Heron r2 hardware datasets (HP-004 & QEC-001), and reproducible claims governance.",
}

export default function AboutPage() {
  return (
    <div className="min-h-screen bg-[#07090e] text-slate-100 py-10 px-4 sm:px-6">
      <div className="mx-auto max-w-3xl space-y-6">
        <header className="space-y-2 border-b border-border pb-5">
          <Badge variant="outline" className="border-cyan-500/40 text-cyan-300 font-mono text-xs">
            Quantum Agent Lab · Quantum Agent Lab
          </Badge>
          <h1 className="text-3xl font-bold tracking-tight">About Quantum Agent Lab</h1>
          <p className="text-sm text-slate-300 leading-relaxed">
            Built by <strong>Devin Phillip Davis</strong> around one engineering rule:{" "}
            <em>models propose; deterministic code decides, measures, and records</em>.
          </p>
        </header>

        <section className="space-y-3 text-sm text-slate-300 leading-relaxed">
          <h2 className="text-lg font-semibold text-slate-100">Published Hardware Datasets</h2>
          <p>
            Our primary empirical artifacts are pre-registered IBM Heron r2 hardware records archived on Zenodo with raw
            bitstring counts, calibration snapshots, job IDs, and SHA-256 checksums:
          </p>
          <ul className="space-y-2 text-xs font-mono">
            {FEATURED_HARDWARE_RECORDS.map((rec) => {
              const verdict = ledgerVerdictLabel(rec)
              const hypothesisBadges = formatHypothesisBadges(rec)
              const tone = rec.verdict === "SUPPORTED" ? "text-emerald-300" : "text-amber-300"
              return (
                <li key={rec.id} className="rounded-lg border border-border bg-card/50 p-3 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className={`${tone} font-semibold`}>
                      {rec.shortCode ?? rec.id} — {rec.title}
                    </span>
                    <span className={`${tone} text-[11px]`} data-testid={`about-verdict-${rec.id}`}>
                      {verdict}
                    </span>
                  </div>
                  {hypothesisBadges && (
                    <div className="flex flex-wrap items-center gap-1" aria-label={`Hypothesis outcomes: ${hypothesisBadges}`}>
                      {(rec.hypotheses ?? []).map((h) => (
                        <span
                          key={h.id}
                          className={`rounded border px-1.5 py-0.5 text-[10px] ${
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
                  <div className="text-slate-300">
                    {rec.shots.toLocaleString()} shots{rec.shotsBreakdown ? ` (${rec.shotsBreakdown})` : ""} ·{" "}
                    {rec.backend} · {rec.metrics}
                    {rec.doi && (
                      <>
                        {" "}
                        ·{" "}
                        <a
                          href={`https://doi.org/${encodeURIComponent(rec.doi)}`}
                          target="_blank"
                          rel="noreferrer"
                          className="text-cyan-400 hover:underline inline-flex items-center gap-1"
                        >
                          {rec.doi} <ExternalLink className="h-3 w-3" />
                        </a>
                      </>
                    )}
                    {rec.supersededDois?.length ? ` (supersedes ${rec.supersededDois.join(", ")})` : null}
                  </div>
                </li>
              )
            })}
          </ul>
          <p className="text-xs text-slate-400">
            Null results, errata withdrawals (including{" "}
            {ERRATA_RECORDS.map((errata, idx) => (
              <span key={errata.id}>
                {idx > 0 ? "; " : ""}
                <code className="font-mono">{errata.doi ?? errata.id}</code> — {ledgerVerdictLabel(errata)},{" "}
                {errata.shots.toLocaleString()} shots{errata.shotsBreakdown ? ` (${errata.shotsBreakdown})` : ""} on{" "}
                {errata.backend}
              </span>
            ))}
            ), and refuted legacy claims are preserved transparently on the{" "}
            <Link href="/verify" className="text-cyan-400 hover:underline">
              Published Evidence Ledger
            </Link>
            .
          </p>
        </section>

        <section className="flex flex-wrap gap-3 pt-2">
          <a href="https://github.com/quantum-osiris" target="_blank" rel="noreferrer">
            <Button variant="outline" size="sm" className="gap-1.5 bg-transparent">
              <Github className="h-4 w-4" />
              GitHub Organization
            </Button>
          </a>
          <Link href="/verify">
            <Button variant="outline" size="sm" className="gap-1.5 bg-transparent">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              Evidence Ledger
            </Button>
          </Link>
          <Link href="/consulting">
            <Button size="sm" className="gap-1.5 bg-cyan-500 text-slate-950 hover:bg-cyan-400">
              Consulting &amp; Contact
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </Link>
        </section>
      </div>
    </div>
  )
}
