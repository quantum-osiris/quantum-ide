import type { Metadata } from "next"
import Link from "next/link"
import { ShieldCheck } from "lucide-react"
import { Badge } from "@/components/ui/badge"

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
            Effective November 21, 2026
          </Badge>
          <h1 className="text-3xl font-bold tracking-tight">Privacy &amp; Credential Handling Policy</h1>
          <p className="text-sm text-slate-400">
            Applies to <code className="font-mono text-cyan-300">quantumagentlab.com</code> and hosted API routes.
          </p>
        </header>

        <section className="space-y-2 text-sm text-slate-300 leading-relaxed">
          <h2 className="text-lg font-semibold text-slate-100">1. Account &amp; Workspace Data</h2>
          <p>
            You may use Tier 1 circuit editing, compilation, and browser statevector simulation without creating an
            account. When you sign in via GitHub OAuth, Google OAuth, Email OTP/Magic Link, or Enterprise SAML 2.0 SSO
            (powered by Supabase Auth), we store your email address, user UUID, organization memberships, workspaces,
            projects, and execution metadata under Postgres Row-Level Security (RLS).
          </p>
        </section>

        <section className="space-y-2 text-sm text-slate-300 leading-relaxed">
          <h2 className="text-lg font-semibold text-slate-100">2. BYOK Provider Keys &amp; OAuth Tokens</h2>
          <p>
            Bring-Your-Own-Key (BYOK) credentials (Quantinuum Nexus, IBM Quantum, IonQ, AWS Braket, Anthropic, OpenAI)
            and OAuth tokens (GitHub, Zenodo) are encrypted server-side with <strong>AES-256-GCM</strong> before
            storage in <code className="font-mono">tenant_provider_secrets</code>. Plaintext keys are never written to
            database columns, logs, or API responses; only a non-reversible key fingerprint is returned to the UI. Access
            is restricted to organization <code className="font-mono">owner</code> and{" "}
            <code className="font-mono">admin</code> roles, with optional SAML SSO session enforcement.
          </p>
          <p>
            You may rotate or revoke any stored credential at any time from{" "}
            <Link href="/ide-platform/integrations" className="text-cyan-400 hover:underline">
              /ide-platform/integrations
            </Link>
            . Revoked credentials are immediately excluded from decryption and dispatch.
          </p>
        </section>

        <section className="space-y-2 text-sm text-slate-300 leading-relaxed">
          <h2 className="text-lg font-semibold text-slate-100">3. Third-Party Processors &amp; QPU Providers</h2>
          <p>
            When you explicitly submit a job to a third-party QPU or model provider using your own credentials, your
            circuit source or prompt is transmitted directly to that provider under your agreement with them. We do not
            sell your circuits, credentials, or account data.
          </p>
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
