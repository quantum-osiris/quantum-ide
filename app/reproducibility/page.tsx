import type { Metadata } from "next"
import Link from "next/link"
import { ArrowUpRight, ShieldCheck } from "lucide-react"
import { ReproducibilityWorkbench } from "@/components/research/reproducibility-workbench"

export const metadata: Metadata = {
  title: "Reproducibility & Peaked Circuits",
  description:
    "Inspect manifests, verify execution tier receipts, run local <=12-qubit peaked circuits, and review dry-run BlueQubit staging and Neon job state.",
}

export default function ReproducibilityPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-6 text-slate-100 sm:px-6 sm:py-9">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="mb-1 flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-cyan-300">
            <ShieldCheck size={14} aria-hidden /> Honest Provenance &amp; Dry-Run Staging
          </div>
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
            Reproducibility &amp; Peaked-Circuit Workbench
          </h1>
        </div>
        <div className="flex flex-wrap gap-4 text-sm text-slate-300">
          <Link className="inline-flex min-h-10 items-center gap-1 hover:text-cyan-300" href="/research">
            Research lab <ArrowUpRight size={16} aria-hidden />
          </Link>
          <Link className="inline-flex min-h-10 items-center gap-1 hover:text-cyan-300" href="/verify">
            Evidence ledger <ArrowUpRight size={16} aria-hidden />
          </Link>
          <Link className="inline-flex min-h-10 items-center gap-1 hover:text-cyan-300" href="/workbench">
            Workbench <ArrowUpRight size={16} aria-hidden />
          </Link>
        </div>
      </header>
      <ReproducibilityWorkbench />
    </div>
  )
}
