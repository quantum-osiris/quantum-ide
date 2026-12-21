import Link from "next/link"

export default function QuantumHardwarePage() {
  return (
    <section className="mx-auto max-w-3xl px-5 py-16 text-slate-100">
      <p className="font-mono text-xs uppercase tracking-wider text-cyan-300">Execution status</p>
      <h1 className="mt-3 text-3xl font-semibold">Hardware submission is disabled</h1>
      <p className="mt-4 leading-relaxed text-slate-300">
        Run a simulation in your browser or export your circuit for independent review.
        No provider key is needed. Historical hardware reports have their own evidence labels.
      </p>
      <div className="mt-7 flex flex-wrap gap-3">
        <Link href="/research" className="rounded-lg bg-cyan-300 px-5 py-3 font-medium text-slate-950">Open research lab</Link>
        <Link href="/" className="rounded-lg border border-slate-700 px-5 py-3">Workbench</Link>
        <Link href="/verify" className="rounded-lg border border-slate-700 px-5 py-3">Review evidence</Link>
      </div>
    </section>
  )
}
