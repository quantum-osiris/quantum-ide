import type { Metadata } from "next"
import Link from "next/link"
import { ArrowRight, ExternalLink, Github, ShieldCheck } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"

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
            Quantum Agent Lab · OSIRIS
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
            Our primary empirical artifacts are two pre-registered IBM Heron r2 hardware records archived on Zenodo with
            raw bitstring counts, calibration snapshots, job IDs, and SHA-256 checksums:
          </p>
          <ul className="space-y-2 text-xs font-mono">
            <li className="rounded-lg border border-border bg-card/50 p-3 space-y-1">
              <div className="text-emerald-300 font-semibold">
                HP-004 / 004B — Joint-Stabilizer High-Dimensional Entanglement Certification (SUPPORTED)
              </div>
              <div className="text-slate-300">
                585,728 shots across ibm_marrakesh &amp; ibm_fez · Nine-basis stabilizer tomography &amp; F_joint &gt;
                0.5 witness ·{" "}
                <a
                  href="https://doi.org/10.5281/zenodo.24287505"
                  target="_blank"
                  rel="noreferrer"
                  className="text-cyan-400 hover:underline inline-flex items-center gap-1"
                >
                  10.5281/zenodo.24287505 <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </li>
            <li className="rounded-lg border border-border bg-card/50 p-3 space-y-1">
              <div className="text-amber-300 font-semibold">
                QEC-001 — Multi-Round Repetition Syndrome Scaling on ibm_fez (SUPPORTED H1, H2; H3 not met)
              </div>
              <div className="text-slate-300">
                393,216 shots (d ∈ {"{3,5,7}"}, R ∈ {"{1,3,5,7}"}) · R=7 Λ(3→7) = 3.75× (Z) / 8.69× (X) ·{" "}
                <a
                  href="https://doi.org/10.5281/zenodo.24293756"
                  target="_blank"
                  rel="noreferrer"
                  className="text-cyan-400 hover:underline inline-flex items-center gap-1"
                >
                  10.5281/zenodo.24293756 <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </li>
          </ul>
          <p className="text-xs text-slate-400">
            Null results, errata withdrawals (including <code className="font-mono">10.5281/zenodo.22870279</code>),
            and refuted legacy claims are preserved transparently on the{" "}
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
