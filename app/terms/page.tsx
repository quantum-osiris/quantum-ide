import type { Metadata } from "next"
import Link from "next/link"
import { Scale } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { COMPANY } from "@/content/company"

export const metadata: Metadata = {
  title: "Terms of Service",
  description:
    "Terms of Service for Quantum Agent Lab, operated by Agile Defense Systems LLC: BYOK credentials, circuit ownership, export control, receipt scope, liability cap, and trademark notices.",
}

export default function TermsPage() {
  return (
    <div className="min-h-screen bg-[#07090e] text-slate-100 py-10 px-4 sm:px-6">
      <div className="mx-auto max-w-3xl space-y-6">
        <header className="space-y-2 border-b border-border pb-5">
          <Badge variant="outline" className="border-cyan-500/40 text-cyan-300 font-mono text-xs">
            <Scale className="h-3.5 w-3.5 mr-1.5" />
            Effective December 15, 2026
          </Badge>
          <h1 className="text-3xl font-bold tracking-tight">Terms of Service</h1>
          <p className="text-sm text-slate-400">
            Governs use of <code className="font-mono text-cyan-300">quantumagentlab.com</code> and associated open-source
            reference tooling.
          </p>
        </header>

        <section className="space-y-2 text-sm text-slate-300 leading-relaxed">
          <h2 className="text-lg font-semibold text-slate-100">1. Contracting Entity &amp; Scope</h2>
          <p>
            Quantum Agent Lab at <code className="font-mono">quantumagentlab.com</code> is operated solely by{" "}
            <strong>{COMPANY.legalName}</strong> (the &ldquo;LLC&rdquo;), a Kentucky limited liability company, CAGE{" "}
            <code className="font-mono">{COMPANY.cageCode}</code>, {COMPANY.street}, {COMPANY.locality}.
            These terms are an agreement between you and the LLC.
          </p>
          <p>
            The open-source CLI and compiler repositories published on GitHub are governed by their own repository
            licenses, not by these terms.
          </p>
        </section>

        <section className="space-y-2 text-sm text-slate-300 leading-relaxed">
          <h2 className="text-lg font-semibold text-slate-100">2. User-Owned BYOK Credentials &amp; Non-Pooling</h2>
          <p>
            Third-party quantum hardware and emulator access is strictly Bring-Your-Own-Key (BYOK) pass-through. The LLC
            never pools, resells, or sublicenses third-party QPU access across tenants.
          </p>
          <p>
            You may connect your own credentials for Quantinuum Nexus, IBM Quantum, IonQ, Amazon Braket, BlueQubit, Google
            Gemini, OpenAI, Anthropic, and Mistral AI. All third-party compute bills, HQC consumption, quotas, and provider
            terms for those credentials remain strictly between you and your provider. Credentials you connect are used only
            for your organization and are never shared with another tenant.
          </p>
          <p>
            If your organization has not connected a model key, Copilot and Council features may run on a model account
            held and paid for by the LLC, subject to usage limits. That built-in access is part of the service. It is not
            resold or sublicensed as standalone model access.
          </p>
        </section>

        <section className="space-y-2 text-sm text-slate-300 leading-relaxed">
          <h2 className="text-lg font-semibold text-slate-100">3. Customer Circuit IP &amp; Opt-In Public Verification</h2>
          <p>
            You retain 100% ownership of the circuits you submit (<code className="font-mono">.dna</code>, OpenQASM, QIR),
            your manifests, and your outputs. The LLC does not sell customer circuits and does not use private workspace
            circuits to train AI models.
          </p>
          <p>
            Workspace receipts stay private to your organization under Row-Level Security unless an authorized user
            explicitly publishes an opt-in disposition to <code className="font-mono">/verify</code>.
          </p>
        </section>

        <section className="space-y-2 text-sm text-slate-300 leading-relaxed">
          <h2 className="text-lg font-semibold text-slate-100">4. Export Control &amp; Regulated Data</h2>
          <p>
            You represent that you are not barred from using the service under U.S. export laws. You agree not to upload
            ITAR-controlled technical data, classified information, or Protected Health Information (PHI) to the public
            multi-tenant service without a separate written agreement with the LLC.
          </p>
        </section>

        <section className="space-y-2 text-sm text-slate-300 leading-relaxed">
          <h2 className="text-lg font-semibold text-slate-100">5. As-Is Software &amp; Integrity Receipt Scope</h2>
          <p>
            Quantum Agent Lab is provided &ldquo;as is&rdquo; without warranties of merchantability, fitness for a
            particular purpose, quantum gate fidelity, queue latency, or hardware uptime. Classical simulator outputs and
            cost/HQC projections are estimates only and never constitute physical hardware results.
          </p>
          <p>
            SHA-256 receipts and verification badges on <code className="font-mono">/verify</code> attest only to
            cryptographic digest matching of recorded artifacts. They do not certify scientific validity, medical efficacy,
            or regulatory compliance.
          </p>
        </section>

        <section className="space-y-2 text-sm text-slate-300 leading-relaxed">
          <h2 className="text-lg font-semibold text-slate-100">6. Limitation of Liability</h2>
          <p>
            To the maximum extent permitted by law, the LLC is not liable for indirect, incidental, consequential, or
            punitive damages, or for third-party QPU or cloud usage charges, including unintended HQC or GPU spend.
          </p>
          <p>
            The LLC&rsquo;s aggregate liability will not exceed the greater of <strong>$100 USD</strong> or the fees you paid
            to the LLC in the twelve (12) months preceding the claim.
          </p>
        </section>

        <section className="space-y-2 text-sm text-slate-300 leading-relaxed">
          <h2 className="text-lg font-semibold text-slate-100">7. Trademarks, Non-Affiliation &amp; Governing Law</h2>
          <p>
            Quantum Agent Lab is operated independently by the LLC and is not affiliated with, sponsored by, or endorsed by
            Quantinuum, IBM, IonQ, BlueQubit, Amazon Web Services, Google, Anthropic, OpenAI, or Mistral AI.
          </p>
          <p>
            Quantinuum, Nexus, TKET, Guppy, Helios, and System Model H2 are trademarks or service marks of Quantinuum. All
            other trademarks belong to their respective owners.
          </p>
          <p>
            These terms are governed by the laws of the Commonwealth of Kentucky. The exclusive venue for any dispute is the
            state and federal courts located in Fayette County, Kentucky.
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
