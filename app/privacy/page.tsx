import type { Metadata } from "next"
import Link from "next/link"
import { ShieldCheck } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { COMPANY } from "@/content/company"

export const metadata: Metadata = {
  title: "Privacy & Credential Handling Policy",
  description:
    "How Quantum Agent Lab handles account data, OAuth tokens, AES-256-GCM encrypted BYOK QPU keys, audit logs, and data deletion.",
}

export default function PrivacyPage() {
  return (
    <div className="min-h-screen bg-[#07090e] text-slate-100 py-10 px-4 sm:px-6">
      <div className="mx-auto max-w-3xl space-y-6">
        <header className="space-y-2 border-b border-border pb-5">
          <Badge variant="outline" className="border-cyan-500/40 text-cyan-300 font-mono text-xs">
            <ShieldCheck className="h-3.5 w-3.5 mr-1.5" />
            Effective December 15, 2026
          </Badge>
          <h1 className="text-3xl font-bold tracking-tight">Privacy &amp; Credential Handling Policy</h1>
          <p className="text-sm text-slate-400">
            {COMPANY.legalName} is the data controller for{" "}
            <code className="font-mono text-cyan-300">quantumagentlab.com</code> and its hosted API routes.
          </p>
        </header>

        <section className="space-y-2 text-sm text-slate-300 leading-relaxed">
          <h2 className="text-lg font-semibold text-slate-100">1. Account &amp; Workspace Data</h2>
          <p>
            You may use Tier 1 circuit editing, compilation, and browser statevector simulation without creating an
            account. When you sign in through Neon Auth, we store your email address, user UUID, organization memberships, workspaces,
            projects, and execution metadata under Postgres Row-Level Security (RLS).
          </p>
        </section>

        <section className="space-y-2 text-sm text-slate-300 leading-relaxed">
          <h2 className="text-lg font-semibold text-slate-100">2. BYOK Provider Keys &amp; OAuth Tokens</h2>
          <p>
            Organization Bring-Your-Own-Key (BYOK) credentials (IBM Quantum, IonQ, AWS Braket, Google Gemini, Anthropic,
            OpenAI, Mistral AI) and OAuth tokens (GitHub, Zenodo) are encrypted server-side with{" "}
            <strong>AES-256-GCM</strong> before storage in{" "}
            <code className="font-mono">tenant_provider_secrets</code>. Only a non-reversible key fingerprint is returned
            to the UI.
          </p>
          <p>
            Stored organization secrets are decrypted ephemerally in isolated server memory, solely for the duration of an authorized
            outbound API request or a credential check you start. Plaintext keys are never cached, logged, written to
            database columns, or exposed to client bundles or API responses.
          </p>
          <p>
            Only organization <code className="font-mono">owner</code> and <code className="font-mono">admin</code> roles
            can add, rotate, or revoke organization credentials, with optional SAML SSO session enforcement. Requests from other
            members of your organization may use its stored credentials through our server, but members are never shown
            the plaintext key.
          </p>
          <p>
            An administrator can manage organization credentials from{" "}
            <Link href="/ide-platform/integrations" className="text-cyan-400 hover:underline">
              /ide-platform/integrations
            </Link>
            . Legacy organization BlueQubit keys can be revoked there.
          </p>
          <p>
            <strong>Personal BlueQubit CPU accounts.</strong> When enabled, your key is encrypted separately for your
            user and workspace. The service decrypts it for an authorized worker over HTTPS. Testing the key checks
            account access and discards search results. A cost preview stores the editor snapshot and sends the compiled
            circuit to BlueQubit. You approve each run separately. The provider receives a random job identifier.
          </p>
          <p>
            Disconnecting prevents new runs under this key. It cannot recall data already sent, cancel a submission
            in progress or erase job history, which can include source code, counts and provider identifiers.
            Revoke the token at BlueQubit to invalidate it there. Downloaded receipts include source code.
          </p>
        </section>

        <section className="space-y-2 text-sm text-slate-300 leading-relaxed">
          <h2 className="text-lg font-semibold text-slate-100">3. Third-Party Processors &amp; QPU Providers</h2>
          <p>
            The service runs on <strong>Vercel</strong> serverless hosting. Account and workspace data is stored in{" "}
            <strong>Neon</strong>, an encrypted <strong>PostgreSQL</strong> database with Row-Level Security.
            Earlier records remain on Supabase for migration verification and recovery. New workspace activity uses Neon.
          </p>
          <p>
            When you submit a job to a third-party QPU or model provider using your own credentials, your circuit source
            or prompt is sent to that provider under your agreement with them.
          </p>
          <p>
            If your organization has not connected a model key, Copilot and Council prompts, including any circuit source
            attached to them, may be sent to OpenAI, Google Gemini, or Mistral AI under an account held by{" "}
            {COMPANY.legalName}. Connect your own key to use your own provider agreement instead.
          </p>
          <p>We do not sell your circuits, credentials, or account data.</p>
        </section>

        <section className="space-y-2 text-sm text-slate-300 leading-relaxed">
          <h2 className="text-lg font-semibold text-slate-100">4. Retention, Audit Export &amp; Deletion</h2>
          <p>
            Organization administrators can configure audit retention windows and export signed CSV/JSON logs in{" "}
            <Link href="/ide-platform/settings" className="text-cyan-400 hover:underline">
              Settings
            </Link>
            . To request full account or organization deletion, contact{" "}
            <a href="mailto:engineering@quantumosiris.com" className="text-cyan-400 hover:underline font-mono">
              engineering@quantumosiris.com
            </a>
            .
          </p>
        </section>

        <footer className="border-t border-border pt-4 flex flex-wrap gap-4 text-xs text-slate-400">
          <Link href="/terms" className="text-cyan-400 hover:underline">
            Terms of Service
          </Link>
          <Link href="/about" className="hover:text-slate-200 hover:underline">
            About
          </Link>
          <Link href="/verify" className="hover:text-slate-200 hover:underline">
            Verify &amp; Evidence Ledger
          </Link>
        </footer>
      </div>
    </div>
  )
}
