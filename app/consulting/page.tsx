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
  ExternalLink,
  Github,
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
import { COMPANY } from "@/content/company"
import {
  formatHypothesisBadges,
  ledgerErrataRecords,
  ledgerVerdictLabel,
  requireLedgerRecord,
} from "@/lib/quantum/workspace-data"

// Contact details come from content/company.ts (single source; owner confirmation pending there).
const CONTACT_EMAIL = COMPANY.contactEmail
const CONTACT_PHONE_DISPLAY = COMPANY.contactPhoneDisplay
const CONTACT_PHONE_E164 = COMPANY.contactPhoneE164

const HP004_RECORD = requireLedgerRecord("10.5281/zenodo.24287505")
const QEC001_RECORD = requireLedgerRecord("10.5281/zenodo.24293756")
const HERON_R2_AB_RECORD = requireLedgerRecord("10.5281/zenodo.25181946")
const ECHO_FEZ_RECORD = requireLedgerRecord("10.5281/zenodo.24988612")
const REP5_BT2T_RECORD = requireLedgerRecord("10.5281/zenodo.24531362")
const BT2T003_RECORD = requireLedgerRecord("10.5281/zenodo.24525501")
const PUBLISHED_HARDWARE_RECORDS = [
  HERON_R2_AB_RECORD,
  ECHO_FEZ_RECORD,
  REP5_BT2T_RECORD,
  BT2T003_RECORD,
  HP004_RECORD,
  QEC001_RECORD,
] as const
const ERRATA_RECORDS = ledgerErrataRecords()

const GENERAL_INQUIRY_SCOPE = "General Inquiry / Custom Scope"

const ENGAGEMENT_OPTIONS = [
  {
    id: "nexus-governance",
    code: "Option A",
    duration: "4–6 Weeks",
    title: "Nexus Enterprise Governance Reference App",
    summary:
      "Deliver an open-source or white-labeled multi-tenant QPU governance starter with Supabase RLS, SAML/SSO enforcement, AES-256-GCM credential vault, HQC/shot caps, and HMAC-signed audit exports.",
    deliverables: [
      "Multi-tenant RBAC + org-isolated BYOK QPU vault architecture",
      "Automated free syntax pre-flight & per-job HQC/shot guardrails",
      "Single-use Tier 3 HMAC approval tokens & signed CSV/JSON audit logs",
    ],
  },
  {
    id: "helios-copilot",
    code: "Option B",
    duration: "4–8 Weeks",
    title: "H-Series (H2 / Helios) & Guppy AI Copilot & Benchmark Suite",
    summary:
      "Build an AI-assisted OpenQASM / DNA-Lang-to-QCCD workflow and interactive simulator comparison toolkit for DevRel and Solutions Architects.",
    deliverables: [
      "Mid-circuit measurement & QEC starter library for all-to-all QCCD architectures",
      "Side-by-side QCCD vs heavy-hex simulator & cost-model comparison matrix",
      "CI GitHub PR Quantum Verification bot & reproducible workflow templates",
    ],
  },
  {
    id: "regulated-poc",
    code: "Option C",
    duration: "6–8 Weeks",
    title: "Regulated Vertical Proof-of-Concept (Defense / Pharma / Finance)",
    summary:
      "Package end-to-end /verify/[dispositionId] SHA-256 integrity ledgers, embeddable attestation badges, and Zenodo DOI archival pipelines for compliance-sensitive quantum workloads.",
    deliverables: [
      "DB-enforced SIMULATED vs HARDWARE_ATTESTED separation with provider job_id",
      "Public & internal /verify/[dispositionId] integrity records + SVG badges",
      "Reproducible Zenodo sandbox-to-production DOI pipeline with SHA-256 manifests",
    ],
  },
] as const

export default function ConsultingPage() {
  const [selectedScope, setSelectedScope] = useState<string>(ENGAGEMENT_OPTIONS[0].title)
  const [senderName, setSenderName] = useState("")
  const [organization, setOrganization] = useState("")
  const [notes, setNotes] = useState("")
  const [customBriefOverride, setCustomBriefOverride] = useState<string | null>(null)
  const [copiedField, setCopiedField] = useState<"email" | "phone" | "brief" | null>(null)

  const selectScope = (nextScope: string) => {
    setSelectedScope(nextScope)
    setCustomBriefOverride(null)
  }

  const copyValue = (field: "email" | "phone" | "brief", value: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(value).catch(() => {})
    }
    setCopiedField(field)
    window.setTimeout(() => setCopiedField((prev) => (prev === field ? null : prev)), 1800)
  }

  const matchedOption = ENGAGEMENT_OPTIONS.find((opt) => opt.title === selectedScope)
  const boundScopeBadgeLabel = matchedOption
    ? `${matchedOption.code} · ${matchedOption.title}`
    : selectedScope === GENERAL_INQUIRY_SCOPE
      ? GENERAL_INQUIRY_SCOPE
      : `Custom Scope · ${selectedScope || GENERAL_INQUIRY_SCOPE}`

  const autoComposedBrief = [
    `Hi Devin — reaching out regarding: ${selectedScope || GENERAL_INQUIRY_SCOPE}`,
    senderName.trim() ? `Name: ${senderName.trim()}` : null,
    organization.trim() ? `Organization: ${organization.trim()}` : null,
    notes.trim() ? `Context: ${notes.trim()}` : null,
    `Platform reference: https://www.quantumagentlab.com`,
  ]
    .filter(Boolean)
    .join("\n")

  const composedBrief = customBriefOverride ?? autoComposedBrief

  const mailtoHref = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(
    `Quantum Consulting Inquiry — ${selectedScope || GENERAL_INQUIRY_SCOPE}`,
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
              Quantum Software Engineering &amp; Governance Consulting
            </Badge>
            <Badge variant="outline" className="border-emerald-500/40 text-emerald-300 font-mono text-xs">
              QCCD &amp; Multi-QPU Governance Architecture
            </Badge>
          </div>

          <div className="grid gap-6 lg:grid-cols-12 items-start">
            <div className="lg:col-span-7 space-y-3">
              <h1 className="text-2xl sm:text-4xl font-bold tracking-tight text-slate-50">
                Devin Phillip Davis — Quantum Software &amp; Governed Execution Architect
              </h1>
              <p className="text-sm sm:text-base text-slate-300 leading-relaxed">
                Creator of <strong>Quantum Agent Lab (OSIRIS)</strong> — an open-source reference workbench, compiler
                toolchain, and execution-governance architecture at{" "}
                <code className="text-cyan-300">quantumagentlab.com</code>. I help quantum teams and R&amp;D
                organizations design pre-flight circuit validation, HQC/shot budget guardrails, QEC benchmark
                pipelines, and SHA-256 provenance ledgers.
              </p>

              {/* Profile & Published Links */}
              <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                <a
                  href="https://github.com/quantum-osiris"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#25344f] bg-[#0b1220] px-2.5 py-1.5 font-mono text-slate-200 hover:border-cyan-500/50 hover:text-cyan-300"
                >
                  <Github className="h-3.5 w-3.5" />
                  github.com/quantum-osiris
                  <ExternalLink className="h-3 w-3 opacity-70" />
                </a>
                {PUBLISHED_HARDWARE_RECORDS.map((rec) =>
                  rec.doi ? (
                    <a
                      key={rec.id}
                      href={`https://doi.org/${encodeURIComponent(rec.doi)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-md border border-[#25344f] bg-[#0b1220] px-2.5 py-1.5 font-mono text-emerald-300 hover:border-emerald-500/50"
                    >
                      Zenodo {rec.shortCode ?? rec.id} (DOI {rec.doi.split(".").pop()})
                      <ExternalLink className="h-3 w-3 opacity-70" />
                    </a>
                  ) : null,
                )}
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                <Link href="/">
                  <Button size="sm" className="gap-1.5 bg-cyan-500 text-slate-950 hover:bg-cyan-400">
                    <Sparkles className="h-3.5 w-3.5" />
                    Try 3-Pane Workbench
                  </Button>
                </Link>
                <Link href="/ide-platform/terminal">
                  <Button size="sm" variant="outline" className="gap-1.5 bg-transparent border-[#25344f]">
                    <BarChart3 className="h-3.5 w-3.5 text-cyan-400" />
                    Backend Comparison Matrix
                  </Button>
                </Link>
                <Link href="/verify">
                  <Button size="sm" variant="outline" className="gap-1.5 bg-transparent border-[#25344f]">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                    Published Evidence Ledger
                  </Button>
                </Link>
              </div>
            </div>

            {/* Direct Contact Card */}
            <div className="lg:col-span-5 rounded-xl border border-[#22324d] bg-[#080d17] p-5 space-y-4">
              <div>
                <div className="text-xs font-mono uppercase tracking-wider text-cyan-300">Direct Contact</div>
                <p className="mt-1 text-xs text-slate-400">
                  Fastest response via text message or direct email for consulting scopes, pilots, and engineering roles.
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
                      onClick={() => copyValue("phone", CONTACT_PHONE_E164.replace(/^\+1/, ""))}
                      className="rounded-md border border-[#243450] p-1.5 text-slate-300 hover:text-white"
                    >
                      {copiedField === "phone" ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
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
                      href={`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent("Quantum Engineering Consulting Inquiry")}`}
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
                      {copiedField === "email" ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <p className="text-[11px] text-slate-400 border-t border-[#1d2a42] pt-3">
            Independent engineering profile. Not affiliated with or endorsed by Quantinuum, IBM, IonQ, or AWS; all
            trademarks belong to their respective owners.
          </p>
        </section>

        {/* Published Hardware Records */}
        <section className="space-y-3">
          <div>
            <h2 className="text-xl font-bold">Published Hardware Experimental Records (IBM Heron r2)</h2>
            <p className="text-xs sm:text-sm text-slate-400">
              Pre-registered datasets with raw measurement bitstrings, calibration snapshots, job IDs, and SHA-256
              checksums archived on Zenodo.
            </p>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {PUBLISHED_HARDWARE_RECORDS.map((rec) => {
              const verdict = ledgerVerdictLabel(rec)
              const hypothesisBadges = formatHypothesisBadges(rec)
              const verdictTone = rec.verdict === "SUPPORTED" ? "text-emerald-300" : "text-amber-300"
              return (
                <GlassCard key={rec.id} depth={2} className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Badge variant="outline" className="font-mono text-xs border-emerald-500/40 text-emerald-300">
                      {rec.shortCode ?? rec.id} · {rec.evidenceTag ?? "HARDWARE"}
                    </Badge>
                    <span
                      className={`font-mono text-[11px] ${verdictTone}`}
                      data-testid={`consulting-verdict-${rec.id}`}
                    >
                      {verdict}
                    </span>
                  </div>
                  {hypothesisBadges && (
                    <div
                      className="flex flex-wrap items-center gap-1 font-mono"
                      aria-label={`Hypothesis outcomes: ${hypothesisBadges}`}
                    >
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
                  <h3 className="text-sm font-semibold text-slate-100">{rec.title}</h3>
                  <div className="font-mono text-[11px] text-slate-400">
                    {rec.shots.toLocaleString()} shots{rec.shotsBreakdown ? ` (${rec.shotsBreakdown})` : ""} ·{" "}
                    {rec.backend}
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">{rec.summary}</p>
                  <p className="font-mono text-[11px] text-slate-300">{rec.metrics}</p>
                  {rec.doi && (
                    <a
                      href={`https://doi.org/${encodeURIComponent(rec.doi)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-xs text-cyan-400 hover:underline pt-1"
                    >
                      DOI: {rec.doi}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </GlassCard>
              )
            })}
          </div>
          {ERRATA_RECORDS.length > 0 && (
            <p className="text-xs text-slate-400">
              Null results and formal errata withdrawals (
              {ERRATA_RECORDS.map((errata, idx) => (
                <span key={errata.id}>
                  {idx > 0 ? "; " : ""}
                  <code className="font-mono">{errata.doi ?? errata.id}</code> · {ledgerVerdictLabel(errata)} ·{" "}
                  {errata.shots.toLocaleString()} shots
                </span>
              ))}
              ) are preserved transparently on the{" "}
              <Link href="/verify" className="text-cyan-400 hover:underline">
                Published Evidence Ledger
              </Link>
              .
            </p>
          )}
        </section>

        {/* Designed Architecture Pillars */}
        <section className="grid gap-4 md:grid-cols-3">
          <GlassCard depth={2} className="space-y-2">
            <div className="flex items-center gap-2 text-cyan-300 font-semibold text-sm">
              <Cpu className="h-4 w-4" />
              Pre-Flight Lowering &amp; Budget Guardrails
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Designed to compile and validate DNA-Lang and OpenQASM 3.0 via pytket / QIR for Quantinuum QCCD
              targets (preserving mid-circuit measurement, reset, and classical feed-forward), run free{" "}
              <code>H2-1SC</code> syntax checks and local QCCD simulation first, and enforce org shot &amp; HQC
              caps prior to hardware dispatch.
            </p>
          </GlassCard>

          <GlassCard depth={2} className="space-y-2">
            <div className="flex items-center gap-2 text-emerald-300 font-semibold text-sm">
              <ShieldCheck className="h-4 w-4" />
              Receipt &amp; Attestation Architecture
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Designed so authenticated hardware runs record a SHA-256 integrity receipt binding provider{" "}
              <code>job_id</code>, shots, and calibration metadata—strictly separated at the database constraint layer
              from <code>SIMULATED</code> runs. (The public preview record on <code>/verify</code> is currently{" "}
              <code>SIMULATED</code>.)
            </p>
          </GlassCard>

          <GlassCard depth={2} className="space-y-2">
            <div className="flex items-center gap-2 text-sky-300 font-semibold text-sm">
              <Terminal className="h-4 w-4" />
              AI-Assisted QEC &amp; CI Workflows
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Combines an authenticated AI Copilot, bounded multi-agent verification workflows, GitHub PR quantum check
              bots, and Supabase Row-Level Security so R&amp;D teams can standardize circuit review and provenance.
            </p>
          </GlassCard>
        </section>

        {/* Engagement Scopes */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="text-xl font-bold">Focused 4–8 Week Consulting &amp; Pilot Scopes</h2>
              <p className="text-xs sm:text-sm text-slate-400">
                Fixed-scope engineering sprints built on open-source reference patterns from Quantum Agent Lab and{" "}
                <code className="font-mono">osiris-cli</code>.
              </p>
            </div>
            <Link
              href="/ide-platform/quantinuum"
              className="text-xs font-mono text-cyan-300 hover:underline inline-flex items-center gap-1"
            >
              <Plug className="h-3.5 w-3.5" /> Inspect QCCD Governance Console <ArrowRight className="h-3 w-3" />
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
                    onClick={() => selectScope(opt.title)}
                    className={selected ? "bg-cyan-500 text-slate-950 hover:bg-cyan-400" : "bg-transparent"}
                  >
                    {selected ? "Selected for Inquiry" : "Select This Scope"}
                  </Button>
                </GlassCard>
              )
            })}
          </div>

          {/* General Inquiry / Custom Scope Toggle Option alongside Options A, B, C */}
          <div
            className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 transition ${
              selectedScope === GENERAL_INQUIRY_SCOPE
                ? "border-cyan-400/70 bg-cyan-500/10"
                : "border-[#1d2a42] bg-[#0b101b]"
            }`}
          >
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="font-mono text-xs border-cyan-500/40 text-cyan-300">
                  Custom / Advisory
                </Badge>
                <span className="text-sm font-semibold text-slate-100">{GENERAL_INQUIRY_SCOPE}</span>
              </div>
              <p className="text-xs text-slate-400">
                Exploring a custom QEC/compiler sprint, architecture review, research partnership, or full-time
                engineering role instead of a pre-packaged sprint? Select this option to start an open-scoped brief.
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              data-testid="select-general-inquiry-scope"
              variant={selectedScope === GENERAL_INQUIRY_SCOPE ? "default" : "outline"}
              onClick={() => selectScope(GENERAL_INQUIRY_SCOPE)}
              className={
                selectedScope === GENERAL_INQUIRY_SCOPE
                  ? "bg-cyan-500 text-slate-950 hover:bg-cyan-400"
                  : "bg-transparent"
              }
            >
              {selectedScope === GENERAL_INQUIRY_SCOPE ? "Selected for Inquiry" : GENERAL_INQUIRY_SCOPE}
            </Button>
          </div>
        </section>

        {/* Quick Inquiry Composer (Direct SMS / Email — Zero Form Friction) */}
        <section className="rounded-xl border border-[#1d2a42] bg-[#0b101b] p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">Start a Conversation (Text or Email)</h2>
              <p className="text-xs text-slate-400">
                Compose a quick brief below to open a pre-filled SMS to{" "}
                <strong className="text-slate-200">{CONTACT_PHONE_DISPLAY}</strong> or email to{" "}
                <strong className="text-slate-200">{CONTACT_EMAIL}</strong>.
              </p>
            </div>
            <div
              className="flex flex-wrap items-center gap-1.5"
              role="group"
              aria-label="Quick scope selector"
            >
              {ENGAGEMENT_OPTIONS.map((opt) => {
                const active = selectedScope === opt.title
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => selectScope(opt.title)}
                    className={`rounded-md border px-2 py-1 font-mono text-[11px] transition ${
                      active
                        ? "border-cyan-400/70 bg-cyan-500/20 text-cyan-200"
                        : "border-[#223049] bg-[#070a10] text-slate-300 hover:border-cyan-500/40"
                    }`}
                  >
                    {opt.code}
                  </button>
                )
              })}
              <button
                type="button"
                aria-pressed={selectedScope === GENERAL_INQUIRY_SCOPE}
                onClick={() => selectScope(GENERAL_INQUIRY_SCOPE)}
                className={`rounded-md border px-2 py-1 font-mono text-[11px] transition ${
                  selectedScope === GENERAL_INQUIRY_SCOPE
                    ? "border-cyan-400/70 bg-cyan-500/20 text-cyan-200"
                    : "border-[#223049] bg-[#070a10] text-slate-300 hover:border-cyan-500/40"
                }`}
              >
                {GENERAL_INQUIRY_SCOPE}
              </button>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <Input
              placeholder="Your Name"
              aria-label="Your Name"
              value={senderName}
              onChange={(e) => setSenderName(e.target.value)}
              className="bg-[#070a10] border-[#223049] text-xs"
            />
            <Input
              placeholder="Company / Lab"
              aria-label="Company or Lab"
              value={organization}
              onChange={(e) => setOrganization(e.target.value)}
              className="bg-[#070a10] border-[#223049] text-xs"
            />
            <Input
              value={selectedScope}
              onChange={(e) => selectScope(e.target.value)}
              aria-label="Selected consulting scope"
              className="bg-[#070a10] border-[#223049] text-xs font-mono"
            />
          </div>

          <Textarea
            rows={2}
            placeholder="Optional context (target QPU backend, timeline, QEC or governance requirements)..."
            aria-label="Additional context"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="bg-[#070a10] border-[#223049] text-xs"
          />

          {/* Editable Preview Box of Generated Inquiry Brief */}
          <div className="rounded-lg border border-cyan-500/30 bg-[#070a10] p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[11px] uppercase tracking-wider text-slate-400">
                  Inquiry Brief Preview (Editable)
                </span>
                <Badge
                  variant="outline"
                  data-testid="bound-scope-indicator"
                  className="border-cyan-500/40 bg-cyan-500/10 font-mono text-[11px] text-cyan-200"
                >
                  Bound Scope: {boundScopeBadgeLabel}
                </Badge>
              </div>
              {customBriefOverride !== null && (
                <button
                  type="button"
                  onClick={() => setCustomBriefOverride(null)}
                  className="font-mono text-[11px] text-cyan-400 hover:underline"
                >
                  Reset to generated brief
                </button>
              )}
            </div>
            <Textarea
              rows={4}
              data-testid="inquiry-brief-preview"
              aria-label="Editable inquiry brief preview"
              value={composedBrief}
              onChange={(e) => setCustomBriefOverride(e.target.value)}
              className="bg-[#0b101b] border-[#223049] font-mono text-xs leading-relaxed text-slate-200"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a href={smsHref}>
              <Button size="sm" className="gap-1.5 bg-emerald-500 text-slate-950 hover:bg-emerald-400">
                <MessageSquare className="h-3.5 w-3.5" />
                Open Pre-Filled Text ({CONTACT_PHONE_DISPLAY})
              </Button>
            </a>
            <a href={mailtoHref}>
              <Button size="sm" variant="outline" className="gap-1.5 bg-transparent border-cyan-500/40 text-cyan-200">
                <Mail className="h-3.5 w-3.5" />
                Open Pre-Filled Email ({CONTACT_EMAIL})
              </Button>
            </a>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => copyValue("brief", composedBrief)}
              className="gap-1.5 text-xs text-slate-300"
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
