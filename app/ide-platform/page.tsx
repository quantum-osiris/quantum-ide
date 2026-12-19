"use client"

import { useState } from "react"
import Link from "next/link"
import { Badge } from "@/components/ui/badge"
import { QuantumButton } from "@/components/ui/quantum-button"
import { GlassCard } from "@/components/ui/glass-card"
import {
  ArrowRight,
  CheckCircle2,
  Code2,
  Cpu,
  KeyRound,
  Lock,
  Plug,
  Puzzle,
  Settings,
  Shield,
  ShieldCheck,
  Terminal,
} from "lucide-react"

interface PlatformCard {
  icon: typeof Cpu
  title: string
  description: string
  href: string
  iconClass: string
  tag: string
}

const PLATFORM_CARDS: PlatformCard[] = [
  {
    icon: Cpu,
    title: "Workbench & Quantum Agent Lab Copilot",
    description:
      "Edit DNA-Lang & OpenQASM 3.0, chat with Quantum Agent Lab Copilot, and inspect circuits with real-time presence.",
    href: "/",
    iconClass: "text-cyan-400",
    tag: "IDE & AI Copilot",
  },
  {
    icon: ShieldCheck,
    title: "HORUS Engineering Review",
    description: "Review matched baseline and candidate task evaluations, inspect reported task graphs, and identify evidence gaps before component admission.",
    href: "/horus",
    iconClass: "text-emerald-400",
    tag: "Evidence screening",
  },
  {
    icon: Terminal,
    title: "Live Terminal & Benchmarks",
    description:
      "Run sandboxed osiris-cli commands and compare statevector, depolarizing, QCCD, and hardware cost estimates across Quantinuum, IBM, IonQ, and Braket.",
    href: "/ide-platform/terminal",
    iconClass: "text-emerald-400",
    tag: "CLI & Multi-QPU",
  },
  {
    icon: Puzzle,
    title: "Templates & Marketplace",
    description:
      "Browse and one-click fork verified quantum circuits and QEC templates into your workspace.",
    href: "/ide-platform/marketplace",
    iconClass: "text-violet-400",
    tag: "Verified Circuits",
  },
  {
    icon: Plug,
    title: "Integrations & QPU Vault",
    description:
      "Connect GitHub repos, Zenodo DOI publishing, and encrypted tenant QPU credentials.",
    href: "/ide-platform/integrations",
    iconClass: "text-amber-400",
    tag: "AES-256-GCM Vault",
  },
  {
    icon: ShieldCheck,
    title: "Cryptographic Verification",
    description:
      "Inspect tamper-evident SHA-256 dispositions, SVG proof badges, and hardware vs. simulated attestations.",
    href: "/verify",
    iconClass: "text-sky-400",
    tag: "SHA-256 Proofs",
  },
  {
    icon: Settings,
    title: "Enterprise Settings & Audit",
    description:
      "Manage org RBAC, SAML SSO enforcement, retention policies, and signed CSV/JSON audit exports.",
    href: "/ide-platform/settings",
    iconClass: "text-slate-300",
    tag: "RBAC & SAML SSO",
  },
]

interface GovernanceTier {
  id: string
  tierLabel: string
  title: string
  summary: string
  targets: string[]
  gate: string
  evidenceClass: string
  costControl: string
  accentText: string
  accentBorder: string
  accentBg: string
  cliExample: string
}

const GOVERNANCE_TIERS: GovernanceTier[] = [
  {
    id: "tier-1",
    tierLabel: "Tier 1",
    title: "Tier 1: Free Pre-Flight & Simulation",
    summary:
      "Deterministic local compilation, statevector / depolarizing / QCCD noise emulation, and Quantinuum H2-1SC / H2-2SC syntax checking with zero cloud spend.",
    targets: ["statevector", "depolarizing", "qccd", "H2-1SC", "H2-2SC"],
    gate: "Automatic (no approval token required)",
    evidenceClass: "SIMULATED (hardware: false)",
    costControl: "$0 / 0 HQC — hard local qubit & shot ceilings enforced",
    accentText: "text-cyan-300",
    accentBorder: "border-cyan-500/50",
    accentBg: "bg-cyan-500/15",
    cliExample: `$ osiris compile circuits/bitflip_qec.dna --target H2-1SC
[ok] lowered OpenQASM 2.0 (3q, mid-circuit measure + reset preserved)
[ok] source_sha256: 7eb74da06432...

$ osiris sim circuits/bitflip_qec.dna --backend qccd --shots 2048
[ok] disposition: PREVIEW_COMPLETE · evidence: SIMULATED · hardware: false`,
  },
  {
    id: "tier-2",
    tierLabel: "Tier 2",
    title: "Tier 2: Cloud Emulation & Budget Caps",
    summary:
      "Managed cloud noise emulation (Quantinuum H2-1E / Helios-E, Braket SV1) with mandatory H2-1SC pre-flight validation and org-level shot and HQC budget caps.",
    targets: ["H2-1E", "H2-2E", "Helios-E", "braket_sv1"],
    gate: "Org membership + mandatory Tier 1 syntax pre-flight + org HQC/shot cap",
    evidenceClass: "SIMULATED (hardware: false)",
    costControl: "Org-configurable maxShots (<=10,000) & maxHqc fail-closed ceilings",
    accentText: "text-amber-300",
    accentBorder: "border-amber-500/50",
    accentBg: "bg-amber-500/15",
    cliExample: `$ osiris sim circuits/bitflip_qec.dna --backend H2-1E --shots 1000 --max-hqc 25
[preflight] H2-1SC syntax check passed (0 HQC)
[budget]    estimated 6.8 HQC <= org cap 25 HQC
[ok]        job submitted · evidence: SIMULATED · hardware: false`,
  },
  {
    id: "tier-3",
    tierLabel: "Tier 3",
    title: "Tier 3: Signed Hardware Dispatch & Attestation",
    summary:
      "Live QPU execution on Quantinuum H2-1 / Helios, IBM Quantum (ibm_fez, ibm_marrakesh, ibm_torino), and IonQ Aria gated by single-use HMAC-SHA256 approval tokens and SAML SSO policy.",
    targets: ["H2-1", "H2-2", "Helios", "ibm_fez", "ibm_marrakesh", "ibm_torino", "ionq_aria"],
    gate: "Owner/Admin/Operator role + SAML SSO (if enforced) + single-use HMAC approvalToken",
    evidenceClass: "HARDWARE_ATTESTED (hardware: true, provider jobId required)",
    costControl: "Pre-flight syntax check + HQC/shot cap + replay-protected jti ledger",
    accentText: "text-emerald-300",
    accentBorder: "border-emerald-500/50",
    accentBg: "bg-emerald-500/15",
    cliExample: `$ osiris submit circuits/bitflip_qec.dna --target Helios --shots 500 --approval-token <hmac>
[authz]   tier-3 approval verified (single-use jti recorded)
[nexus]   provider_job_id: nx_helios_019a... · hardware: true

$ osiris verify 11111111-1111-4111-8111-111111111111
[verified] SHA-256 receipt matches server ledger · badge: /api/verify/<id>?format=svg`,
  },
]

const CLI_WORKFLOW_SNIPPET = `# 1. Compile and syntax-check locally (Tier 1 · 0 HQC)
$ osiris compile circuits/bitflip_qec.dna --target H2-1SC
  -> lowered 3-qubit circuit (mid-circuit measure + reset preserved)
  -> source_sha256: 94f1c2e7...a803

# 2. Run deterministic QCCD noise simulation and benchmark against IBM Quantum
$ osiris sim circuits/bitflip_qec.dna --backend qccd --shots 2048
  -> fidelity: 0.9912 · evidence_class: SIMULATED · hardware: false
  -> receipt_sha256: 7eb74da0...1f62

# 3. Verify cryptographic proof receipt offline against the signed ledger
$ osiris verify 11111111-1111-4111-8111-111111111111
  -> PROOF INTEGRITY VERIFIED (local SHA-256 digest matches server)`

export default function IDEPlatformPage() {
  const [activeTierIndex, setActiveTierIndex] = useState(0)
  const activeTier = GOVERNANCE_TIERS[activeTierIndex] ?? GOVERNANCE_TIERS[0]

  return (
    <div className="min-h-screen bg-background">
      {/* Hero Section */}
      <section className="relative py-16 sm:py-20 px-4 sm:px-6">
        <div className="max-w-[1200px] mx-auto">
          <div className="text-center space-y-6 mb-14">
            <Badge className="bg-cyan-500/15 text-cyan-300 border-cyan-500/30">
              <Shield className="h-3 w-3 mr-1" />
              Quantum Agent Lab Engineering Platform
            </Badge>

            <h1 className="text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-balance">
              <span className="text-foreground">Models Propose.</span>
              <br />
              <span className="dnalang-gradient">Deterministic Code Verifies.</span>
            </h1>

            <p className="text-lg text-muted-foreground max-w-2xl mx-auto text-pretty">
              A governed, multi-tenant IDE for DNA-Lang and OpenQASM 3.0—combining Quantum Agent Lab AI
              Copilot, sandboxed <code className="font-mono text-sm text-cyan-300">osiris-cli</code>{" "}
              execution, multi-QPU benchmarking, and cryptographic proof badges.
            </p>

            <div className="flex flex-wrap justify-center gap-3">
              <Link href="/">
                <QuantumButton size="lg" variant="compliance">
                  <Cpu className="h-4 w-4 mr-2" />
                  Open Workbench &amp; Copilot
                  <ArrowRight className="h-4 w-4 ml-2" />
                </QuantumButton>
              </Link>
              <Link href="/ide-platform/terminal">
                <QuantumButton size="lg" variant="outline" showCharge={false}>
                  <Terminal className="h-4 w-4 mr-2" />
                  Live Terminal &amp; Benchmarks
                </QuantumButton>
              </Link>
              <Link href="/verify">
                <QuantumButton size="lg" variant="ghost" showCharge={false}>
                  <ShieldCheck className="h-4 w-4 mr-2" />
                  Verify a Proof
                </QuantumButton>
              </Link>
            </div>
          </div>

          {/* 6-Card Live Platform Grid */}
          <div className="mb-16">
            <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
              <div>
                <h2 className="text-2xl font-bold tracking-tight">Live Platform Modules</h2>
                <p className="text-sm text-muted-foreground mt-1">
                  Every surface is backed by deterministic server routes, tenant RLS, and
                  cryptographic provenance.
                </p>
              </div>
              <Link
                href="/ide-platform/editor"
                className="inline-flex items-center gap-1.5 text-sm font-medium text-cyan-400 hover:text-cyan-300"
              >
                <Code2 className="h-4 w-4" />
                Open Full-Screen Genome Editor
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {PLATFORM_CARDS.map((card) => {
                const Icon = card.icon
                return (
                  <Link key={card.href} href={card.href} className="block h-full">
                    <GlassCard
                      depth={1}
                      className="h-full flex flex-col justify-between group hover:border-cyan-500/40 transition-colors"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-4">
                          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-muted/50">
                            <Icon className={`h-5 w-5 ${card.iconClass}`} />
                          </div>
                          <Badge variant="outline" className="font-mono text-[10px]">
                            {card.tag}
                          </Badge>
                        </div>
                        <h3 className="font-semibold text-base mb-2 group-hover:text-cyan-300 transition-colors">
                          {card.title}
                        </h3>
                        <p className="text-sm text-muted-foreground leading-relaxed">
                          {card.description}
                        </p>
                      </div>
                      <div className="mt-4 pt-3 border-t border-border/50 flex items-center justify-between text-xs text-cyan-400">
                        <span className="font-mono text-muted-foreground">{card.href}</span>
                        <span className="inline-flex items-center font-medium group-hover:translate-x-0.5 transition-transform">
                          Open <ArrowRight className="h-3.5 w-3.5 ml-1" />
                        </span>
                      </div>
                    </GlassCard>
                  </Link>
                )
              })}
            </div>
          </div>

          {/* Interactive 3-Tier Governance Switcher */}
          <GlassCard depth={2} className="mb-16">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
              <div>
                <h2 className="text-xl font-semibold">Three-Tier Execution Governance</h2>
                <p className="text-sm text-muted-foreground mt-1">
                  Click a governance tier to inspect target routing, fail-closed gates, and
                  attestation guarantees.
                </p>
              </div>
              <Badge variant="outline" className="border-emerald-500/40 text-emerald-300">
                <Lock className="h-3 w-3 mr-1" />
                Fail-Closed Enforcement
              </Badge>
            </div>

            <div className="grid lg:grid-cols-12 gap-6 items-start">
              {/* Tier Buttons */}
              <div className="lg:col-span-5 space-y-3" role="tablist" aria-label="Governance tiers">
                {GOVERNANCE_TIERS.map((tier, index) => {
                  const selected = activeTierIndex === index
                  return (
                    <button
                      key={tier.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => setActiveTierIndex(index)}
                      className={`w-full text-left p-4 rounded-lg border transition-all ${
                        selected
                          ? `${tier.accentBg} ${tier.accentBorder}`
                          : "bg-muted/40 hover:bg-muted/70 border-border/60"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className={`font-mono text-xs font-semibold ${tier.accentText}`}>
                          {tier.tierLabel}
                        </span>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {tier.targets.length} targets
                        </span>
                      </div>
                      <div className="font-semibold text-sm text-foreground">{tier.title}</div>
                      <p className="text-xs text-muted-foreground mt-1 line-clamp-2">
                        {tier.summary}
                      </p>
                    </button>
                  )
                })}
              </div>

              {/* Active Tier Detail Panel */}
              <div
                role="tabpanel"
                aria-label={activeTier.title}
                className="lg:col-span-7 rounded-lg border border-border bg-muted/30 p-5 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className={`text-lg font-semibold ${activeTier.accentText}`}>
                    {activeTier.title}
                  </h3>
                  <Badge variant="outline" className="font-mono text-[11px]">
                    {activeTier.evidenceClass}
                  </Badge>
                </div>

                <p className="text-sm text-muted-foreground leading-relaxed">
                  {activeTier.summary}
                </p>

                <div className="grid sm:grid-cols-2 gap-3 text-xs">
                  <div className="rounded-md border border-border/70 bg-background/60 p-3">
                    <div className="font-mono uppercase text-[10px] text-muted-foreground mb-1">
                      Authorization Gate
                    </div>
                    <div className="text-foreground font-medium">{activeTier.gate}</div>
                  </div>
                  <div className="rounded-md border border-border/70 bg-background/60 p-3">
                    <div className="font-mono uppercase text-[10px] text-muted-foreground mb-1">
                      Cost &amp; Cap Controls
                    </div>
                    <div className="text-foreground font-medium">{activeTier.costControl}</div>
                  </div>
                </div>

                <div>
                  <div className="font-mono uppercase text-[10px] text-muted-foreground mb-2">
                    Supported Targets
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {activeTier.targets.map((target) => (
                      <Badge
                        key={target}
                        variant="outline"
                        className="font-mono text-xs bg-background/80"
                      >
                        {target}
                      </Badge>
                    ))}
                  </div>
                </div>

                <div className="rounded-md border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs overflow-x-auto">
                  <pre className="text-zinc-200 leading-relaxed">{activeTier.cliExample}</pre>
                </div>
              </div>
            </div>
          </GlassCard>

          {/* Real osiris-cli Workflow Section */}
          <div className="grid lg:grid-cols-2 gap-8 items-center">
            <div className="space-y-5">
              <Badge variant="outline" className="border-cyan-500/40 text-cyan-300">
                <Terminal className="h-3 w-3 mr-1" />
                Deterministic CLI Workflow
              </Badge>
              <h2 className="text-2xl sm:text-3xl font-bold text-balance">
                Compile, Simulate, and Verify from Browser or Terminal
              </h2>
              <p className="text-muted-foreground text-sm leading-relaxed">
                Every run executed through the hosted workbench or{" "}
                <code className="font-mono text-cyan-300">osiris-cli</code> lowers circuits
                deterministically, records SHA-256 input/output digests, and separates simulated
                runs from live hardware attestations.
              </p>
              <ul className="space-y-2.5 text-sm">
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400 mt-0.5 shrink-0" />
                  <span>
                    <strong className="text-foreground">Zero silent hardware spend:</strong>{" "}
                    Syntax checking and QCCD noise simulation run at Tier 1 before any QPU dispatch.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <KeyRound className="h-4 w-4 text-cyan-400 mt-0.5 shrink-0" />
                  <span>
                    <strong className="text-foreground">Tenant-isolated secret vault:</strong>{" "}
                    GitHub, Zenodo, Quantinuum Nexus, IBM Quantum, and IonQ keys are sealed with
                    AES-256-GCM under org RLS.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <ShieldCheck className="h-4 w-4 text-sky-400 mt-0.5 shrink-0" />
                  <span>
                    <strong className="text-foreground">Offline proof verification:</strong> Anyone
                    with a disposition ID can verify SHA-256 integrity via{" "}
                    <code className="font-mono text-xs">/verify</code> or{" "}
                    <code className="font-mono text-xs">osiris verify</code>.
                  </span>
                </li>
              </ul>
              <div className="flex flex-wrap gap-3 pt-1">
                <Link href="/ide-platform/terminal">
                  <QuantumButton variant="outline" showCharge={false}>
                    <Terminal className="h-4 w-4 mr-2" />
                    Open Live Terminal
                  </QuantumButton>
                </Link>
                <Link href="/ide-platform/integrations">
                  <QuantumButton variant="ghost" showCharge={false}>
                    <Plug className="h-4 w-4 mr-2" />
                    Configure QPU Vault
                  </QuantumButton>
                </Link>
              </div>
            </div>

            <GlassCard depth={3} className="bg-zinc-950 border-zinc-800 font-mono text-xs">
              <div className="flex items-center justify-between gap-2 mb-3 pb-2 border-b border-zinc-800 text-zinc-400">
                <span className="inline-flex items-center gap-2">
                  <Terminal className="h-4 w-4 text-cyan-400" />
                  <span>osiris-cli · deterministic verification pipeline</span>
                </span>
                <Badge variant="outline" className="border-zinc-700 text-[10px] text-zinc-300">
                  SHA-256
                </Badge>
              </div>
              <pre className="text-zinc-200 overflow-x-auto leading-relaxed">
                {CLI_WORKFLOW_SNIPPET}
              </pre>
            </GlassCard>
          </div>
        </div>
      </section>
    </div>
  )
}
