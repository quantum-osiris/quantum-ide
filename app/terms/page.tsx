import type { Metadata } from "next"
import Link from "next/link"
import { Scale } from "lucide-react"
import { Badge } from "@/components/ui/badge"

export const metadata: Metadata = {
  title: "Terms of Service",
  description:
    "Terms of Service for Quantum Agent Lab including simulated vs. hardware disclaimers, BYOK billing responsibility, and trademark notices.",
}

export default function TermsPage() {
  return (
    <div className="min-h-screen bg-[#07090e] text-slate-100 py-10 px-4 sm:px-6">
      <div className="mx-auto max-w-3xl space-y-6">
        <header className="space-y-2 border-b border-border pb-5">
          <Badge variant="outline" className="border-cyan-500/40 text-cyan-300 font-mono text-xs">
            <Scale className="h-3.5 w-3.5 mr-1.5" />
            Effective November 21, 2026
          </Badge>
          <h1 className="text-3xl font-bold tracking-tight">Terms of Service</h1>
          <p className="text-sm text-slate-400">
            Governs use of <code className="font-mono text-cyan-300">quantumagentlab.com</code> and associated open-source
            reference tooling.
          </p>
        </header>

        <section className="space-y-2 text-sm text-slate-300 leading-relaxed">
          <h2 className="text-lg font-semibold text-slate-100">1. As-Is Software &amp; No Hardware Guarantees</h2>
          <p>
            Quantum Agent Lab is provided &ldquo;as is&rdquo; without warranties of merchantability, fitness for a
            particular purpose, quantum gate fidelity, queue latency, or hardware uptime. Classical simulator outputs
            and cost/HQC projections are estimates only and never constitute physical hardware results.
          </p>
        </section>

        <section className="space-y-2 text-sm text-slate-300 leading-relaxed">
          <h2 className="text-lg font-semibold text-slate-100">2. User-Owned QPU &amp; Model Credentials</h2>
          <p>
            Quantum Agent Lab does not resell third-party quantum hardware access. When you connect Bring-Your-Own-Key
            (BYOK) credentials for Quantinuum Nexus, IBM Quantum, IonQ, Amazon Braket, OpenAI, or Anthropic, all usage
            charges, quotas, and acceptable-use obligations remain directly between you and your chosen provider.
          </p>
        </section>

        <section className="space-y-2 text-sm text-slate-300 leading-relaxed">
          <h2 className="text-lg font-semibold text-slate-100">3. Integrity Receipts &amp; Scientific Scope</h2>
          <p>
            SHA-256 receipts and verification badges on <code className="font-mono">/verify</code> attest only to
            cryptographic digest matching of recorded artifacts. They do not certify scientific validity, medical
            efficacy, or regulatory compliance.
          </p>
        </section>

        <section className="space-y-2 text-sm text-slate-300 leading-relaxed">
          <h2 className="text-lg font-semibold text-slate-100">4. Trademarks &amp; Non-Affiliation</h2>
          <p>
            Quantum Agent Lab is an independent project by Devin Phillip Davis and is not affiliated with, sponsored by,
            or endorsed by Quantinuum, IBM, IonQ, Amazon Web Services, Google, Anthropic, or OpenAI. All third-party
            names and trademarks belong to their respective owners.
          </p>
        </section>

        <footer className="border-t border-border pt-4 flex flex-wrap gap-4 text-xs text-slate-400">
          <Link href="/privacy" className="text-cyan-400 hover:underline">
            Privacy &amp; Credential Policy
          </Link>
          <Link href="/consulting" className="hover:text-slate-200 hover:underline">
            Contact
          </Link>
        </footer>
      </div>
    </div>
  )
}
