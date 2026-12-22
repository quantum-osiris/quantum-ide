import type { Metadata } from "next"
import Link from "next/link"
import { ArrowUpRight, Monitor } from "lucide-react"
import { ResearchLab } from "@/components/research/tau-panel"
import { ReferenceLibrary } from "@/components/research/reference-library"

export const metadata: Metadata = {
  title: "Research lab",
  description: "Explore τ-phase circuits, compare Floquet simulations and check circuit behavior locally in your browser.",
}

export default function ResearchPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-6 text-slate-100 sm:px-6 sm:py-9">
      <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="mb-1 flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-cyan-300">
            <Monitor size={14} aria-hidden /> Browser simulation
          </div>
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Research lab</h1>
        </div>
        <Link className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-cyan-500/40 px-3 py-2 text-sm text-cyan-200 hover:bg-cyan-400/5" href="/horus/studies">
          HORUS circuit studies and QPU costs <ArrowUpRight size={16} aria-hidden />
        </Link>
        <Link className="inline-flex min-h-10 items-center gap-1 text-sm text-slate-300 hover:text-cyan-300" href="/verify">
          Evidence ledger <ArrowUpRight size={16} aria-hidden />
        </Link>
      </header>
      <Link href="/research/dark-port" className="mb-6 flex items-center justify-between gap-4 rounded-xl border border-teal-300/30 bg-gradient-to-r from-teal-300/10 to-indigo-400/10 p-5 hover:border-teal-200">
        <div>
          <div className="font-mono text-xs uppercase tracking-widest text-teal-200">HORUS · Experiment 01</div>
          <h2 className="mt-2 text-2xl font-semibold">Dark Port</h2>
          <p className="mt-1 text-sm text-slate-300">Run a four-path interferometer and test a quantum strategy for the magic-square game.</p>
        </div>
        <ArrowUpRight size={24} className="shrink-0 text-teal-200" aria-hidden />
      </Link>
      <Link href="/research/calibration" className="mb-6 flex items-center justify-between gap-4 rounded-xl border border-sky-300/30 bg-gradient-to-r from-sky-300/10 to-indigo-400/10 p-5 hover:border-sky-200">
        <div>
          <div className="font-mono text-xs uppercase tracking-widest text-sky-200">HORUS · Experiment 02</div>
          <h2 className="mt-2 text-2xl font-semibold">Wire Check</h2>
          <p className="mt-1 text-sm text-slate-300">Trace four qubits to their readout positions and compare the two matched-depth Dark Port echoes.</p>
        </div>
        <ArrowUpRight size={24} className="shrink-0 text-sky-200" aria-hidden />
      </Link>
      <Link href="/research/echo" className="mb-6 flex items-center justify-between gap-4 rounded-xl border border-violet-300/30 bg-gradient-to-r from-violet-300/10 to-indigo-400/10 p-5 hover:border-violet-200">
        <div>
          <div className="font-mono text-xs uppercase tracking-widest text-violet-200">HORUS · Experiment 03</div>
          <h2 className="mt-2 text-2xl font-semibold">Echo Drift</h2>
          <p className="mt-1 text-sm text-slate-300">Compare four readout probes before and after a randomized pair of matched-depth echoes.</p>
        </div>
        <ArrowUpRight size={24} className="shrink-0 text-violet-200" aria-hidden />
      </Link>
      <Link href="/research/reversal" className="mb-6 flex items-center justify-between gap-4 rounded-xl border border-amber-300/30 bg-gradient-to-r from-amber-300/10 to-indigo-400/10 p-5 hover:border-amber-200">
        <div>
          <div className="font-mono text-xs uppercase tracking-widest text-amber-200">HORUS · Experiment 04</div>
          <h2 className="mt-2 text-2xl font-semibold">Bit Order</h2>
          <p className="mt-1 text-sm text-slate-300">Test the reversed bit order and compare two matched-depth echo blocks with opposite phase sequences.</p>
        </div>
        <ArrowUpRight size={24} className="shrink-0 text-amber-200" aria-hidden />
      </Link>
      <ResearchLab />
      <ReferenceLibrary />
    </div>
  )
}
