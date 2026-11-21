"use client"

import { useState } from "react"
import Link from "next/link"
import {
  ArrowRight,
  BarChart3,
  Briefcase,
  Check,
  Copy,
  Cpu,
  Mail,
  MessageSquare,
  Plug,
  ShieldCheck,
  Sparkles,
  Terminal,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { GlassCard } from "@/components/ui/glass-card"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

const CONTACT_EMAIL = "devin@quantumosiris.com"
const CONTACT_PHONE_DISPLAY = "(859) 513-2080"
const CONTACT_PHONE_E164 = "+18595132080"

const ENGAGEMENT_OPTIONS = [
  {
    id: "nexus-governance",
    code: "Option A",
    duration: "4–6 Weeks",
    title: "Nexus Enterprise Governance Reference App",
    summary:
      "Deliver an open-source or white-labeled multi-tenant Quantinuum Nexus starter with Supabase RLS, SAML/SSO hooks, AES-256-GCM credential vault, HQC/shot caps, and HMAC-signed audit exports.",
    deliverables: [
      "Multi-tenant RBAC + org-isolated Quantinuum Nexus vault",
      "Automated H2-1SC free syntax pre-flight & per-job HQC guardrails",
      "Single-use Tier 3 HMAC approval tokens & signed CSV/JSON audit logs",
    ],
  },
  {
    id: "helios-copilot",
    code: "Option B",
    duration: "4–8 Weeks",
    title: "Helios / Guppy AI Copilot & Benchmark Suite",
    summary:
      "Build an AI-assisted OpenQASM / DNA-Lang-to-Helios workflow and interactive QCCD-vs-superconducting benchmark toolkit for DevRel and Solutions Architects.",
    deliverables: [
      "Mid-circuit measurement & QEC starter library tuned for all-to-all QCCD",
      "Side-by-side quantinuum_h2_1 / quantinuum_helios vs ibm_fez benchmark matrix",
      "90-second live sales-enablement demo & CI GitHub PR Quantum Verification bot",
    ],
  },
  {
    id: "regulated-poc",
    code: "Option C",
    duration: "6–8 Weeks",
    title: "Regulated Vertical Proof-of-Concept (Defense / Pharma / Finance)",
    summary:
      "Package end-to-end /verify/[dispositionId] cryptographic proof ledgers, SVG attestation badges, and Zenodo DOI archival for compliance-sensitive quantum workloads.",
    deliverables: [
      "DB-enforced SIMULATED vs HARDWARE_ATTESTED separation with Nexus job_id",
      "Public & internal /verify/[dispositionId] proof pages + embeddable SVG badges",
      "Reproducible Zenodo sandbox-to-production DOI pipeline with SHA-256 manifests",
    ],
  },
] as const

export default function ConsultingPage() {
  const [selectedScope, setSelectedScope] = useState<string>(ENGAGEMENT_OPTIONS[0].title)
  const [senderName, setSenderName] = useState("")
  const [organization, setOrganization] = useState("")
  const [notes, setNotes] = useState("")
  const [copiedField, setCopiedField] = useState<"email" | "phone" | "brief" | null>(null)

  const copyValue = (field: "email" | "phone" | "brief", value: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(value).catch(() => {})
    }
    setCopiedField(field)
    window.setTimeout(() => setCopiedField((prev) => (prev === field ? null : prev)), 1800)
  }

  const composedBrief = [
    `Hi Devin — reaching out regarding: ${selectedScope}`,
    senderName.trim() ? `Name: ${senderName.trim()}` : null,
    organization.trim() ? `Organization: ${organization.trim()}` : null,
    notes.trim() ? `Context: ${notes.trim()}` : null,
    `Platform reference: https://www.quantumagentlab.com`,
  ]
    .filter(Boolean)
    .join("\n")

  const mailtoHref = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(
    `Quantum Consulting Inquiry — ${selectedScope}`,
  )}&body=${encodeURIComponent(composedBrief)}`

  const smsHref = `sms:${CONTACT_PHONE_E164}?body=${encodeURIComponent(composedBrief)}`

  return (
    <div className="min-h-screen bg-[#07090e] text-slate-100">
      <div className="mx-auto max-w-[1200px] px-4 py-8 sm:px-6 space-y-8">
        {/* Hero Profile & Direct Contact */}
        <section className="rounded-2xl border border-cyan-500/30 bg-gradient-to-br from-[#0c1526] via-[#0a101c] to-[#090d16] p-6 sm:p-8 space-y-6">
          <div className="flex flex-wrap items-center gap-2">
            <Badge className="border-cyan-500/40 bg-cyan-500/15 text-cyan-200 font-mono text-xs">
              <Briefcase className="mr-1.5 h-3.5 w-3.5" />
              Quantum Engineering &amp; AI Governance Consulting
            </Badge>
            <Badge variant="outline" className="border-emerald-500/40 text-emerald-300 font-mono text-xs">
              Quantinuum Nexus Ready · H2-1 &amp; Helios
            </Badge>
          </div>

          <div className="grid gap-6 lg:grid-cols-12 items-start">
            <div className="lg:col-span-7 space-y-3">
              <h1 className="text-2xl sm:text-4xl font-bold tracking-tight text-slate-50">
                Devin — Principal Quantum Software &amp; Governed AI Copilot Architect
              </h1>
              <p className="text-sm sm:text-base text-slate-300 leading-relaxed">
                Creator of <strong>Quantum Agent Lab (OSIRIS)</strong> — a production multi-tenant Quantum Copilot,
                compiler, and cryptographic verification platform deployed live at{" "}
                <code className="text-cyan-300">quantumagentlab.com</code>. I help quantum hardware providers,
                enterprise R&amp;D teams, and regulated organizations ship zero-waste QPU onboarding, HQC budget
                governance, QEC tooling, and hardware-attested audit trails.
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                <Link href="/">
                  <Button size="sm" className="gap-1.5 bg-cyan-500 text-slate-950 hover:bg-cyan-400">
                    <Sparkles className="h-3.5 w-3.5" />
                    Try Live 3-Pane IDE
                  </Button>
                </Link>
                <Link href="/ide-platform/terminal">
                  <Button size="sm" variant="outline" className="gap-1.5 bg-transparent border-[#25344f]">
                    <BarChart3 className="h-3.5 w-3.5 text-cyan-400" />
                    H2-1 / Helios Benchmark Matrix
                  </Button>
                </Link>
                <Link href="/verify">
                  <Button size="sm" variant="outline" className="gap-1.5 bg-transparent border-[#25344f]">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                    Cryptographic Proof Verifier
                  </Button>
                </Link>
              </div>
            </div>

            {/* Direct Contact Card */}
            <div className="lg:col-span-5 rounded-xl border border-[#22324d] bg-[#080d17] p-5 space-y-4">
              <div>
                <div className="text-xs font-mono uppercase tracking-wider text-cyan-300">Direct Contact</div>
                <p className="mt-1 text-xs text-slate-400">
                  Fastest response via text message or direct email for consulting scopes, pilots, and technical demos.
                </p>
              </div>

              <div className="space-y-2.5 text-sm">
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[#1d2a42] bg-[#0c1322] p-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <MessageSquare className="h-4 w-4 shrink-0 text-emerald-400" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-semibold text-slate-100">{CONTACT_PHONE_DISPLAY}</span>
                        <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                          TEXT PREFERRED
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400">Direct mobile SMS</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <a
                      href={`sms:${CONTACT_PHONE_E164}`}
                      className="rounded-md bg-emerald-500/20 px-2.5 py-1 text-xs font-medium text-emerald-200 hover:bg-emerald-500/30"
                    >
                      Text
                    </a>
                    <button
                      type="button"
                      aria-label="Copy mobile number"
                      onClick={() => copyValue("phone", "8595132080")}
                      className="rounded-md border border-[#243450] p-1.5 text-slate-300 hover:text-white"
                    >
                      {copiedField === "phone" ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 rounded-lg border border-[#1d2a42] bg-[#0c1322] p-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Mail className="h-4 w-4 shrink-0 text-cyan-400" />
                    <div className="min-w-0">
                      <div className="font-mono text-xs sm:text-sm font-semibold text-slate-100 truncate">
                        {CONTACT_EMAIL}
                      </div>
                      <div className="text-[11px] text-slate-400">Consulting &amp; technical partnerships</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <a
                      href={`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent("Quantum Consulting & Nexus Governance Inquiry")}`}
                      className="rounded-md bg-cyan-500/20 px-2.5 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-500/30"
                    >
                      Email
                    </a>
                    <button
                      type="button"
                      aria-label="Copy email address"
                      onClick={() => copyValue("email", CONTACT_EMAIL)}
                      className="rounded-md border border-[#243450] p-1.5 text-slate-300 hover:text-white"
                    >
                      {copiedField === "email" ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Core Value Pillars */}
        <section className="grid gap-4 md:grid-cols-3">
          <GlassCard depth={2} className="space-y-2">
            <div className="flex items-center gap-2 text-cyan-300 font-semibold text-sm">
              <Cpu className="h-4 w-4" />
              Zero-Waste Pre-Flight Governance
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Automatically lowers DNA-Lang and OpenQASM 3.0 to Quantinuum OpenQASM 2.0 (preserving mid-circuit
              measurement, reset, and classical control), runs free <code>H2-1SC</code> syntax checks and local QCCD
              noise simulation first, and enforces hard shot &amp; HQC caps before live QPU credits are spent.
            </p>
          </GlassCard>

          <GlassCard depth={2} className="space-y-2">
            <div className="flex items-center gap-2 text-emerald-300 font-semibold text-sm">
              <ShieldCheck className="h-4 w-4" />
              Hardware-Attested Proof Badges
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Every live H2 or Helios run produces a tamper-evident SHA-256 receipt binding Nexus <code>job_id</code>,
              exact shots, HQC cost, and calibration metadata—strictly separated at the database constraint layer from
              <code>SIMULATED</code> runs and verifiable publicly at <code>/verify/[dispositionId]</code>.
            </p>
          </GlassCard>

          <GlassCard depth={2} className="space-y-2">
            <div className="flex items-center gap-2 text-sky-300 font-semibold text-sm">
              <Terminal className="h-4 w-4" />
              AI-Assisted QEC &amp; CI Pipelines
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Combines a streaming AI Copilot, bounded multi-agent verification councils (AURA/AIDEN/IRIS), GitHub PR
              Quantum CI checks, and multi-tenant Supabase RLS so enterprise teams move from prototype circuits to
              auditable QPU execution safely.
            </p>
          </GlassCard>
        </section>

        {/* Engagement Scopes */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="text-xl font-bold">Focused 4–8 Week Consulting &amp; Pilot Scopes</h2>
              <p className="text-xs sm:text-sm text-slate-400">
                Fixed-scope engineering sprints built directly on production-tested patterns live in Quantum Agent Lab.
              </p>
            </div>
            <Link href="/ide-platform/integrations" className="text-xs font-mono text-cyan-300 hover:underline inline-flex items-center gap-1">
              <Plug className="h-3.5 w-3.5" /> Inspect Live Quantinuum Nexus Vault <ArrowRight className="h-3 w-3" />
            </Link>
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            {ENGAGEMENT_OPTIONS.map((opt) => {
              const selected = selectedScope === opt.title
              return (
                <GlassCard
                  key={opt.id}
                  depth={2}
                  className={`flex flex-col justify-between gap-4 transition ${
                    selected ? "border-cyan-400/70" : "border-border"
                  }`}
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <Badge variant="outline" className="font-mono text-xs border-cyan-500/40 text-cyan-300">
                        {opt.code}
                      </Badge>
                      <span className="font-mono text-xs text-slate-400">{opt.duration}</span>
                    </div>
                    <h3 className="text-base font-semibold text-slate-100">{opt.title}</h3>
                    <p className="text-xs text-slate-300 leading-relaxed">{opt.summary}</p>
                    <ul className="space-y-1.5 text-xs text-slate-400 pt-1">
                      {opt.deliverables.map((item) => (
                        <li key={item} className="flex items-start gap-1.5">
                          <Check className="h-3.5 w-3.5 mt-0.5 shrink-0 text-emerald-400" />
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <Button
                    size="sm"
                    variant={selected ? "default" : "outline"}
                    onClick={() => setSelectedScope(opt.title)}
                    className={selected ? "bg-cyan-500 text-slate-950 hover:bg-cyan-400" : "bg-transparent"}
                  >
                    {selected ? "Selected for Inquiry" : "Select This Scope"}
                  </Button>
                </GlassCard>
              )
            })}
          </div>
        </section>

        {/* Quick Inquiry Composer (Direct SMS / Email — Zero Form Friction) */}
        <section className="rounded-xl border border-[#1d2a42] bg-[#0b101b] p-5 sm:p-6 space-y-4">
          <div>
            <h2 className="text-lg font-semibold">Start a Conversation (Text or Email)</h2>
            <p className="text-xs text-slate-400">
              Compose a quick brief below to open a pre-filled SMS to{" "}
              <strong className="text-slate-200">{CONTACT_PHONE_DISPLAY}</strong> or email to{" "}
              <strong className="text-slate-200">{CONTACT_EMAIL}</strong>.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <Input
              placeholder="Your Name"
              value={senderName}
              onChange={(e) => setSenderName(e.target.value)}
              className="bg-[#070a10] border-[#223049] text-xs"
            />
            <Input
              placeholder="Company / Lab (e.g. Quantinuum)"
              value={organization}
              onChange={(e) => setOrganization(e.target.value)}
              className="bg-[#070a10] border-[#223049] text-xs"
            />
            <Input
              value={selectedScope}
              onChange={(e) => setSelectedScope(e.target.value)}
              aria-label="Selected consulting scope"
              className="bg-[#070a10] border-[#223049] text-xs font-mono"
            />
          </div>

          <Textarea
            rows={3}
            placeholder="Share your target hardware (H2-1, Helios, IBM Heron), governance requirements, or timeline..."
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="bg-[#070a10] border-[#223049] text-xs"
          />

          <div className="flex flex-wrap items-center gap-2.5">
            <a href={smsHref}>
              <Button size="sm" className="gap-1.5 bg-emerald-500 text-slate-950 hover:bg-emerald-400">
                <MessageSquare className="h-3.5 w-3.5" />
                Text {CONTACT_PHONE_DISPLAY}
              </Button>
            </a>
            <a href={mailtoHref}>
              <Button size="sm" className="gap-1.5 bg-cyan-500 text-slate-950 hover:bg-cyan-400">
                <Mail className="h-3.5 w-3.5" />
                Email {CONTACT_EMAIL}
              </Button>
            </a>
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5 bg-transparent border-[#243450]"
              onClick={() => copyValue("brief", composedBrief)}
            >
              {copiedField === "brief" ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedField === "brief" ? "Brief Copied" : "Copy Brief"}
            </Button>
          </div>
        </section>
      </div>
    </div>
  )
}
