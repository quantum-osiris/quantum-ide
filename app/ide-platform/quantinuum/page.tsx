"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { GlassCard } from "@/components/ui/glass-card"
import { Input } from "@/components/ui/input"
import { QuantumButton } from "@/components/ui/quantum-button"
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  ExternalLink,
  KeyRound,
  Lock,
  LogIn,
  Play,
  RefreshCw,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"
import { DEMO_H2_QEC_PROOF_ID } from "@/lib/osiris/public-proof"
import {
  QUANTINUUM_DASHBOARD_TARGETS,
  QUANTINUUM_STARTER_CIRCUITS,
  classifyAttestationBadge,
  estimateDashboardHqc,
  getTargetCardInfo,
  runLocalQccdPreflight,
  type AttestationBadgeKind,
  type QuantinuumDashboardTarget,
} from "@/lib/osiris/quantinuum-dashboard"

interface DashboardJobRow {
  id: string
  providerJobId: string
  target: string
  tier: number
  shots: number
  hqcCost: number
  status: string
  attestation: AttestationBadgeKind
  dispositionId: string | null
  artifactSha256: string | null
  createdAt: string
}

interface DashboardState {
  orgId: string | null
  workspaceId: string | null
  role: string | null
  configured: boolean
  keyFingerprint: string | null
  governance: {
    defaultTarget: QuantinuumDashboardTarget
    maxShots: number
    maxHqc: number
    requireSyntaxPreflight: boolean
    tier3ApprovalRequired: boolean
  }
  jobs: DashboardJobRow[]
}

const PREVIEW_JOBS: DashboardJobRow[] = [
  {
    id: DEMO_H2_QEC_PROOF_ID,
    providerJobId: "h2-1e-qec-ref-01",
    target: "H2-1E",
    tier: 2,
    shots: 2048,
    hqcCost: 0,
    status: "PREVIEW_COMPLETE",
    attestation: "SIMULATED",
    dispositionId: DEMO_H2_QEC_PROOF_ID,
    artifactSha256: "7eb74da06432a9c7fa0b2e78945cc5fc54ec0d8e23e25fa087fac1af88961f62",
    createdAt: "2026-11-21T00:00:00Z",
  },
]

const TARGET_CARDS = [
  {
    id: "H2-1SC" as QuantinuumDashboardTarget,
    title: "H2-1SC / H2-2SC",
    subtitle: "Tier 1 · Free Syntax Checker · 56Q",
    tier: 1 as const,
    detail:
      "Zero-HQC pre-flight syntax & pytket compilation check, OpenQASM 3.0 / QIR mid-circuit measurement, reset, and classical feed-forward validation.",
    accent: "border-cyan-500/40 text-cyan-300",
  },
  {
    id: "H2-1E" as QuantinuumDashboardTarget,
    title: "H2-1E",
    subtitle: "Tier 2 · QCCD Noise Emulator · 56Q (default campaign target)",
    tier: 2 as const,
    detail: "Physics-calibrated trapped-ion emulator gated by org shot and HQC budget caps.",
    accent: "border-amber-500/40 text-amber-300",
  },
  {
    id: "H2-1" as QuantinuumDashboardTarget,
    title: "H2-1",
    subtitle: "Tier 3 · 56Q All-to-All QCCD",
    tier: 3 as const,
    detail: "Live 56-qubit QCCD hardware. Mandatory H2-1SC pre-flight + signed HMAC approval.",
    accent: "border-emerald-500/40 text-emerald-300",
  },
  {
    id: "Helios" as QuantinuumDashboardTarget,
    title: "Helios",
    subtitle: "Tier 3 · 98Q QCCD + Real-Time QEC (optional)",
    tier: 3 as const,
    detail: "Live 98-qubit QCCD QPU with real-time syndrome decoding and active feedforward.",
    accent: "border-violet-500/40 text-violet-300",
  },
]

async function sha256HexClient(text: string): Promise<string> {
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")
  } catch {
    return ""
  }
}

export default function QuantinuumDashboardPage() {
  const [authState, setAuthState] = useState<"checking" | "guest" | "authenticated">("checking")
  const [userEmail, setUserEmail] = useState<string | null>(null)
  const [dashboard, setDashboard] = useState<DashboardState>({
    orgId: null,
    workspaceId: null,
    role: null,
    configured: false,
    keyFingerprint: null,
    governance: {
      defaultTarget: "H2-1SC",
      maxShots: 10_000,
      maxHqc: 50,
      requireSyntaxPreflight: true,
      tier3ApprovalRequired: true,
    },
    jobs: [],
  })

  // Connection health state
  const [testingConn, setTestingConn] = useState(false)
  const [liveTargets, setLiveTargets] = useState<string[]>([])
  const [connMessage, setConnMessage] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  // Governance form state
  const [maxShotsInput, setMaxShotsInput] = useState(10_000)
  const [maxHqcInput, setMaxHqcInput] = useState(50)
  const [preflightToggle, setPreflightToggle] = useState(true)
  const [savingGov, setSavingGov] = useState(false)
  const [govMessage, setGovMessage] = useState<string | null>(null)

  // Interactive pre-flight & dispatcher state
  const [starterId, setStarterId] = useState(QUANTINUUM_STARTER_CIRCUITS[0].id)
  const [source, setSource] = useState(QUANTINUUM_STARTER_CIRCUITS[0].source)
  const [selectedTarget, setSelectedTarget] = useState<QuantinuumDashboardTarget>("H2-1SC")
  const [shots, setShots] = useState(1000)
  const [tketOptLevel, setTketOptLevel] = useState<0 | 1 | 2>(2)
  const [noOpt, setNoOpt] = useState(false)
  const [noReduce, setNoReduce] = useState(false)
  const [sourceSha256, setSourceSha256] = useState("")
  const [approvalToken, setApprovalToken] = useState("")
  const [requestingApproval, setRequestingApproval] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [dispatchOutput, setDispatchOutput] = useState<string | null>(null)

  const canWriteGov = dashboard.role === "owner" || dashboard.role === "admin"
  const canApproveTier3 =
    dashboard.role === "owner" || dashboard.role === "admin" || dashboard.role === "operator"

  const loadDashboard = useCallback(async () => {
    const res = await fetch("/api/osiris/providers/quantinuum/dashboard", { cache: "no-store" })
    if (!res.ok) return
    const data = (await res.json().catch(() => null)) as (DashboardState & { ok?: boolean }) | null
    if (!data?.ok) return
    setDashboard({
      orgId: data.orgId,
      workspaceId: data.workspaceId,
      role: data.role,
      configured: Boolean(data.configured),
      keyFingerprint: data.keyFingerprint ?? null,
      governance: data.governance,
      jobs: Array.isArray(data.jobs) ? data.jobs : [],
    })
    setMaxShotsInput(data.governance.maxShots)
    setMaxHqcInput(data.governance.maxHqc)
    setPreflightToggle(data.governance.requireSyntaxPreflight)
  }, [])

  // Check Supabase browser session FIRST so unauthenticated visitors never trigger 401 console errors
  useEffect(() => {
    let active = true
    const client = getOsirisRealtimeClient()
    if (!client) {
      queueMicrotask(() => {
        if (active) setAuthState("guest")
      })
      return () => {
        active = false
      }
    }

    void client.auth
      .getUser()
      .then(({ data }) => {
        if (!active) return
        if (data.user) {
          setAuthState("authenticated")
          setUserEmail(data.user.email ?? null)
          void loadDashboard()
        } else {
          setAuthState("guest")
          setUserEmail(null)
        }
      })
      .catch(() => {
        if (active) setAuthState("guest")
      })

    return () => {
      active = false
    }
  }, [loadDashboard])

  useEffect(() => {
    let live = true
    void sha256HexClient(source).then((digest) => {
      if (live) setSourceSha256(digest)
    })
    return () => {
      live = false
    }
  }, [source])

  const targetInfo = useMemo(() => getTargetCardInfo(selectedTarget), [selectedTarget])
  const estimatedHqc = useMemo(
    () => estimateDashboardHqc(selectedTarget, source, shots),
    [selectedTarget, source, shots],
  )
  const overShotCap = shots > maxShotsInput
  const overHqcCap = targetInfo.kind !== "syntax_checker" && estimatedHqc > maxHqcInput

  const testConnection = async () => {
    if (!dashboard.orgId) {
      setErrorMsg("No organization found. Sign in and configure Quantinuum Nexus in Integrations first.")
      return
    }
    setTestingConn(true)
    setErrorMsg(null)
    setConnMessage(null)
    try {
      const res = await fetch("/api/osiris/providers/quantinuum/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ orgId: dashboard.orgId }),
      })
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean
        targets?: string[]
        keyFingerprint?: string
        error?: string
      } | null
      if (!res.ok || !data?.ok) {
        setErrorMsg(data?.error ?? `Quantinuum Nexus connection test failed (HTTP ${res.status}).`)
        return
      }
      setLiveTargets(data.targets ?? [])
      setConnMessage(
        `Nexus authenticated (fingerprint ${data.keyFingerprint ?? "sealed"}) · ${(data.targets ?? []).length} targets reported.`,
      )
    } finally {
      setTestingConn(false)
    }
  }

  const saveGovernance = async () => {
    if (!dashboard.orgId || !canWriteGov) return
    setSavingGov(true)
    setErrorMsg(null)
    setGovMessage(null)
    try {
      const res = await fetch("/api/osiris/providers/quantinuum/dashboard", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          orgId: dashboard.orgId,
          maxShots: Math.min(10_000, Math.max(1, maxShotsInput)),
          maxHqc: Math.min(500, Math.max(0, maxHqcInput)),
          requireSyntaxPreflight: targetInfo.tier === 3 ? true : preflightToggle,
        }),
      })
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null
      if (!res.ok || !data?.ok) {
        setErrorMsg(data?.error ?? `Could not update governance caps (HTTP ${res.status}).`)
        return
      }
      setGovMessage("Saved org-level Quantinuum shot & HQC budget caps.")
      await loadDashboard()
    } finally {
      setSavingGov(false)
    }
  }

  const requestTier3Approval = async () => {
    if (!dashboard.orgId || !sourceSha256) return
    setRequestingApproval(true)
    setErrorMsg(null)
    try {
      const res = await fetch("/api/osiris/approvals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          orgId: dashboard.orgId,
          quantinuumSubmit: {
            target: selectedTarget,
            sourceSha256,
            shots,
            maxHqc: maxHqcInput,
          },
        }),
      })
      const data = (await res.json().catch(() => null)) as {
        approvalToken?: string
        expiresAt?: string
        error?: string
      } | null
      if (!res.ok || !data?.approvalToken) {
        setErrorMsg(data?.error ?? `Tier 3 approval request denied (HTTP ${res.status}).`)
        return
      }
      setApprovalToken(data.approvalToken)
      setDispatchOutput(
        `Signed single-use Tier 3 HMAC approval issued (expires ${data.expiresAt ?? "soon"}) for SHA-256 ${sourceSha256.slice(0, 16)}….`,
      )
    } finally {
      setRequestingApproval(false)
    }
  }

  const dispatchJob = async (overrideTarget?: QuantinuumDashboardTarget) => {
    const runTarget = overrideTarget ?? selectedTarget
    const runInfo = getTargetCardInfo(runTarget)
    const runHqc = estimateDashboardHqc(runTarget, source, shots)

    setErrorMsg(null)
    setDispatchOutput(null)

    if (authState !== "authenticated" || !dashboard.orgId || !dashboard.workspaceId) {
      setDispatchOutput(
        `Read-only preview (${runTarget}, Tier ${runInfo.tier}): estimated ${runHqc} HQC, circuit SHA-256 ${sourceSha256.slice(0, 16)}…, badge=SIMULATED. Sign in to dispatch against Quantinuum Nexus.`,
      )
      return
    }

    if (runInfo.tier === 3 && !approvalToken.trim()) {
      setErrorMsg(
        `Tier 3 hardware target ${runTarget} requires a signed approvalToken bound to circuit SHA-256 ${sourceSha256.slice(0, 16)}….`,
      )
      return
    }

    setSubmitting(true)
    try {
      const res = await fetch("/api/osiris/providers/quantinuum/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          orgId: dashboard.orgId,
          workspaceId: dashboard.workspaceId,
          target: runTarget,
          source,
          language: "auto",
          shots: runInfo.kind === "syntax_checker" ? 1 : shots,
          maxHqc: maxHqcInput,
          compilerOptions: {
            "tket-opt-level": tketOptLevel,
            "no-opt": noOpt,
            "no-reduce": noReduce,
          },
          ...(runInfo.tier === 3 ? { approvalToken: approvalToken.trim() } : {}),
        }),
      })
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean
        providerJobId?: string
        evidenceClass?: string
        hardware?: boolean
        estimatedHqc?: number
        error?: string
      } | null
      if (!res.ok || !data?.ok) {
        setErrorMsg(data?.error ?? `Quantinuum dispatch rejected (HTTP ${res.status}).`)
        return
      }
      const badge = classifyAttestationBadge({
        target: runTarget,
        hardware: Boolean(data.hardware),
        evidenceClass: String(data.evidenceClass ?? "SIMULATED"),
        providerJobId: data.providerJobId ?? null,
      })
      setDispatchOutput(
        `${runTarget} accepted (job=${data.providerJobId ?? "n/a"}, hqc=${data.estimatedHqc ?? runHqc}, attestation=${badge}).`,
      )
      if (runInfo.tier === 3) setApprovalToken("")
      await loadDashboard()
    } finally {
      setSubmitting(false)
    }
  }

  // Runs entirely in the browser: no Nexus call, no credentials, no job record.
  const runLocalPreflight = () => {
    const check = runLocalQccdPreflight(source, selectedTarget)
    setErrorMsg(null)
    setDispatchOutput(null)
    if (!check.ok) {
      const shown = check.diagnostics.slice(0, 3).map((d) => `line ${d.line}: ${d.message}`)
      const more = check.diagnostics.length - shown.length
      setErrorMsg(`Local QCCD pre-flight failed. ${shown.join(" ")}${more > 0 ? ` (+${more} more)` : ""}`)
      return
    }
    setDispatchOutput(
      `Local QCCD pre-flight passed for ${selectedTarget}: ${check.numQubits} of ${check.maxQubits} qubits, ${check.twoQubitGates} two-qubit gates, 0 HQC. Checked in your browser; nothing was sent to Quantinuum Nexus, so this is not an H2-1SC result.`,
    )
  }

  const displayedJobs = authState === "authenticated" ? dashboard.jobs : PREVIEW_JOBS

  return (
    <div className="min-h-screen bg-background py-8 px-4 sm:px-6">
      <div className="max-w-[1360px] mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <Badge className="bg-cyan-500/15 text-cyan-300 border-cyan-500/30">
              <Cpu className="h-3 w-3 mr-1" />
              QCCD Target Governance (BYOK)
            </Badge>
            <h1 className="text-3xl font-bold tracking-tight">
              QCCD Governance &amp; Pre-Flight Console (for Quantinuum Nexus)
            </h1>
            <p className="text-sm text-muted-foreground max-w-2xl">
              Manage AES-256-GCM Nexus credentials, monitor H2-1 / H2-2 / Helios target availability,
              run zero-HQC <code className="font-mono text-cyan-300">H2-1SC</code> pre-flight checks,
              enforce org HQC caps, and audit cryptographic receipts.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={
                authState === "authenticated"
                  ? "/ide-platform/integrations"
                  : "/auth?next=%2Fide-platform%2Fintegrations"
              }
            >
              <Button variant="outline" size="sm" className="gap-1.5">
                <KeyRound className="h-3.5 w-3.5" />
                Manage QPU Vault
              </Button>
            </Link>
            {authState === "authenticated" && dashboard.orgId ? (
              <a
                href={`/api/osiris/audit/export?orgId=${encodeURIComponent(dashboard.orgId)}&format=csv`}
                download
              >
                <Button variant="outline" size="sm" className="gap-1.5">
                  <Download className="h-3.5 w-3.5" />
                  Download Signed Audit CSV
                </Button>
              </a>
            ) : (
              <Link href="/auth?next=%2Fide-platform%2Fquantinuum">
                <QuantumButton size="sm" variant="compliance">
                  <LogIn className="h-3.5 w-3.5 mr-1.5" />
                  Sign In to Connect Quantinuum Nexus
                </QuantumButton>
              </Link>
            )}
          </div>
        </div>

        <p data-testid="quantinuum-byok-disclosure" className="text-xs text-muted-foreground">
          <strong className="text-foreground">BYOK Pass-Through Only:</strong> Organizations connect their own authorized
          Quantinuum Nexus credentials; Quantum Agent Lab never pools or resells QPU allocations across tenants.
        </p>

        {/* Read-only Guest Preview Banner */}
        {authState === "guest" && (
          <div
            data-testid="quantinuum-guest-banner"
            className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-sm"
          >
            <div className="flex items-center gap-2.5 text-cyan-100">
              <Shield className="h-4 w-4 text-cyan-400 shrink-0" />
              <span>
                Viewing read-only QCCD Governance Console snapshot. Sign in to connect BYOK keys or dispatch cloud jobs,
                save organization HQC budget policies, and export signed audit CSVs.
              </span>
            </div>
            <Link href="/auth?next=%2Fide-platform%2Fquantinuum">
              <Button size="sm" variant="secondary" className="gap-1.5">
                <LogIn className="h-3.5 w-3.5" />
                Sign In to Connect Quantinuum Nexus
              </Button>
            </Link>
          </div>
        )}

        {errorMsg && (
          <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Panel 1: Nexus Connection & Target Health Bar */}
        <GlassCard depth={2} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-lg font-semibold flex items-center gap-2">
                <Activity className="h-4 w-4 text-cyan-400" />
                Nexus Connection &amp; Target Health
              </h2>
              {dashboard.configured ? (
                <Badge className="bg-emerald-500/15 text-emerald-300 border-emerald-500/40">
                  <CheckCircle2 className="h-3 w-3 mr-1" />
                  Configured{dashboard.keyFingerprint ? ` (${dashboard.keyFingerprint})` : ""}
                </Badge>
              ) : (
                <Badge variant="outline" className="text-muted-foreground">
                  Not Configured
                </Badge>
              )}
              {userEmail && (
                <span className="text-xs font-mono text-muted-foreground">
                  {userEmail} · role: {dashboard.role ?? "guest"}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={testingConn || authState !== "authenticated" || !dashboard.configured}
                onClick={() => void testConnection()}
              >
                <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${testingConn ? "animate-spin" : ""}`} />
                Test Connection
              </Button>
            </div>
          </div>

          {connMessage && (
            <p className="text-xs font-mono text-emerald-400">{connMessage}</p>
          )}

          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {TARGET_CARDS.map((card) => {
              const online = liveTargets.some((t) => t.toLowerCase().includes(card.id.toLowerCase()))
              return (
                <div
                  key={card.id}
                  className={`rounded-lg border bg-background/60 p-3.5 space-y-1.5 ${card.accent.split(" ")[0]}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-sm text-foreground">
                      {card.title}
                    </span>
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {online ? "LIVE" : `Tier ${card.tier}`}
                    </Badge>
                  </div>
                  <div className={`text-xs font-medium ${card.accent.split(" ")[1]}`}>
                    {card.subtitle}
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">{card.detail}</p>
                </div>
              )
            })}
          </div>
        </GlassCard>

        {/* Panels 2 & 3: Governance Budget Controls + Interactive Pre-Flight & Dispatcher */}
        <div className="grid lg:grid-cols-12 gap-6">
          {/* Panel 2: Governance & HQC Budget Controls */}
          <GlassCard depth={2} className="lg:col-span-4 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold flex items-center gap-2">
                <SlidersHorizontal className="h-4 w-4 text-amber-400" />
                Governance &amp; HQC Caps
              </h2>
              <Badge variant="outline" className="text-[10px] font-mono">
                {canWriteGov ? "Admin Write" : "Read-Only"}
              </Badge>
            </div>

            <div className="space-y-3 text-xs">
              <label className="block space-y-1">
                <span className="text-muted-foreground">Max Shots per Job (hard ceiling 10,000)</span>
                <Input
                  type="number"
                  min={1}
                  max={10000}
                  disabled={!canWriteGov}
                  value={maxShotsInput}
                  onChange={(e) =>
                    setMaxShotsInput(Math.min(10_000, Math.max(1, Number(e.target.value) || 1)))
                  }
                  className="h-8 font-mono text-xs"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-muted-foreground">Max HQC per Job (0–500 HQC)</span>
                <Input
                  type="number"
                  min={0}
                  max={500}
                  step="0.5"
                  disabled={!canWriteGov}
                  value={maxHqcInput}
                  onChange={(e) =>
                    setMaxHqcInput(Math.min(500, Math.max(0, Number(e.target.value) || 0)))
                  }
                  className="h-8 font-mono text-xs"
                />
              </label>

              <div className="rounded-md border border-border bg-muted/30 p-3 space-y-2">
                <label className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">Mandatory H2-1SC Pre-Flight</span>
                  <input
                    type="checkbox"
                    checked={targetInfo.tier === 3 ? true : preflightToggle}
                    disabled={!canWriteGov || targetInfo.tier === 3}
                    onChange={(e) => setPreflightToggle(e.target.checked)}
                    aria-label="Mandatory H2-1SC Pre-Flight"
                  />
                </label>
                <p className="text-[11px] text-muted-foreground">
                  Locked ON for all Tier 3 hardware targets (H2-1, H2-2, Helios).
                </p>
              </div>

              <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 p-3 flex items-start gap-2">
                <Lock className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-medium text-emerald-200">Tier 3 Signed Approval: Enforced</div>
                  <p className="text-[11px] text-emerald-200/80 mt-0.5">
                    Every live QPU submission verifies a single-use HMAC-SHA256 token bound to
                    orgId, target, shots, maxHqc, and circuit SHA-256.
                  </p>
                </div>
              </div>

              {canWriteGov ? (
                <Button
                  size="sm"
                  className="w-full"
                  disabled={savingGov || !dashboard.configured}
                  onClick={() => void saveGovernance()}
                >
                  {savingGov ? "Saving Caps…" : "Save Org Budget Caps"}
                </Button>
              ) : (
                authState !== "authenticated" && (
                  <p className="text-[11px] text-muted-foreground">
                    Read-only policy snapshot.{" "}
                    <Link href="/auth?next=%2Fide-platform%2Fquantinuum" className="text-cyan-400 hover:underline">
                      Sign in
                    </Link>{" "}
                    as an organization admin to save org policy caps.
                  </p>
                )
              )}
              {govMessage && <p className="text-xs text-emerald-400">{govMessage}</p>}
            </div>
          </GlassCard>

          {/* Panel 3: Interactive Pre-Flight & Job Dispatcher */}
          <GlassCard depth={2} className="lg:col-span-8 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold flex items-center gap-2">
                <Play className="h-4 w-4 text-cyan-400" />
                Interactive Pre-Flight &amp; Job Dispatcher
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Quantinuum starter circuit"
                  value={starterId}
                  onChange={(e) => {
                    const next = QUANTINUUM_STARTER_CIRCUITS.find((s) => s.id === e.target.value)
                    if (next) {
                      setStarterId(next.id)
                      setSource(next.source)
                    }
                  }}
                  className="h-8 rounded border border-border bg-background px-2 text-xs"
                >
                  {QUANTINUUM_STARTER_CIRCUITS.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}
                    </option>
                  ))}
                </select>
                <Badge variant="outline" className="font-mono text-[10px]">
                  Est. {estimatedHqc} HQC
                </Badge>
              </div>
            </div>

            <textarea
              aria-label="Quantum circuit source"
              value={source}
              onChange={(e) => setSource(e.target.value)}
              rows={8}
              spellCheck={false}
              className="w-full rounded-md border border-border bg-zinc-950 p-3 font-mono text-xs text-zinc-100 focus:outline-none focus:ring-1 focus:ring-cyan-500"
            />

            {/* Target, Shots, and TKET Compiler Options */}
            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <label className="space-y-1">
                <span className="text-muted-foreground">Target</span>
                <select
                  aria-label="Quantinuum target"
                  value={selectedTarget}
                  onChange={(e) => setSelectedTarget(e.target.value as QuantinuumDashboardTarget)}
                  className="h-8 w-full rounded border border-border bg-background px-2 font-mono text-xs"
                >
                  {QUANTINUUM_DASHBOARD_TARGETS.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.id} (Tier {t.tier} · {t.qubits}Q)
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-muted-foreground">Shots</span>
                <Input
                  type="number"
                  min={1}
                  max={10000}
                  value={shots}
                  onChange={(e) =>
                    setShots(Math.min(10_000, Math.max(1, Number(e.target.value) || 1)))
                  }
                  className="h-8 font-mono text-xs"
                />
              </label>

              <label className="space-y-1">
                <span className="text-muted-foreground">tket-opt-level</span>
                <select
                  aria-label="TKET optimization level"
                  value={tketOptLevel}
                  onChange={(e) => setTketOptLevel(Number(e.target.value) as 0 | 1 | 2)}
                  className="h-8 w-full rounded border border-border bg-background px-2 font-mono text-xs"
                >
                  <option value={0}>0 (None)</option>
                  <option value={1}>1 (Basic)</option>
                  <option value={2}>2 (Full Peephole)</option>
                </select>
              </label>

              <div className="flex flex-col justify-end gap-1.5 pb-1">
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={noOpt}
                    onChange={(e) => setNoOpt(e.target.checked)}
                  />
                  <span className="font-mono">no-opt</span>
                </label>
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={noReduce}
                    onChange={(e) => setNoReduce(e.target.checked)}
                  />
                  <span className="font-mono">no-reduce</span>
                </label>
              </div>
            </div>

            {/* Live Pre-Dispatch Summary */}
            <div className="rounded-md border border-border bg-muted/30 p-3 font-mono text-xs flex flex-wrap items-center justify-between gap-2">
              <span>
                Circuit SHA-256:{" "}
                <strong className="text-cyan-300">
                  {sourceSha256 ? `${sourceSha256.slice(0, 20)}…` : "computing…"}
                </strong>
              </span>
              <span>
                Estimated HQC:{" "}
                <strong className={overHqcCap ? "text-destructive" : "text-emerald-300"}>
                  {estimatedHqc} HQC
                </strong>{" "}
                / cap {maxHqcInput} HQC
              </span>
              {overShotCap && (
                <span className="text-destructive">Shots exceed org cap ({maxShotsInput})</span>
              )}
            </div>

            {/* Tier 3 Approval Drawer */}
            {targetInfo.tier === 3 && authState === "authenticated" && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-amber-200">
                    Tier 3 Hardware Dispatch Confirmation ({selectedTarget})
                  </span>
                  {canApproveTier3 && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs"
                      disabled={requestingApproval || !sourceSha256}
                      onClick={() => void requestTier3Approval()}
                    >
                      {requestingApproval ? "Signing…" : "Mint Signed Approval Token"}
                    </Button>
                  )}
                </div>
                <p className="text-amber-100/80">
                  Est. cost: <strong>{estimatedHqc} HQC</strong> · SHA-256:{" "}
                  <code className="font-mono">{sourceSha256.slice(0, 24)}…</code>
                </p>
                <Input
                  type="password"
                  autoComplete="off"
                  placeholder="Paste or mint single-use Tier 3 HMAC approvalToken"
                  value={approvalToken}
                  onChange={(e) => setApprovalToken(e.target.value)}
                  className="h-8 font-mono text-xs bg-background"
                />
              </div>
            )}

            {/* Action Buttons: authenticated dispatch vs read-only guest gate */}
            {authState === "authenticated" ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={submitting}
                  onClick={() => (dashboard.configured ? void dispatchJob("H2-1SC") : runLocalPreflight())}
                >
                  <ShieldCheck className="h-3.5 w-3.5 mr-1.5 text-cyan-400" />
                  {dashboard.configured ? "Dispatch H2-1SC Syntax Check" : "Run Local QCCD Pre-Flight Check (0 HQC)"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={submitting || overShotCap}
                  onClick={() =>
                    void dispatchJob(selectedTarget === "Helios" || selectedTarget === "Helios-E" ? "Helios-E" : "H2-1E")
                  }
                >
                  <Cpu className="h-3.5 w-3.5 mr-1.5 text-amber-400" />
                  Run QCCD Emulation
                </Button>
                <QuantumButton
                  size="sm"
                  variant="compliance"
                  disabled={submitting || targetInfo.tier !== 3 || overShotCap || overHqcCap}
                  onClick={() => void dispatchJob(selectedTarget)}
                >
                  <Lock className="h-3.5 w-3.5 mr-1.5" />
                  Request Tier 3 Hardware Dispatch
                </QuantumButton>
              </div>
            ) : (
              <div
                data-testid="quantinuum-dispatch-guest-gate"
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-cyan-500/30 bg-cyan-500/10 p-3 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={runLocalPreflight}
                  >
                    <ShieldCheck className="h-3.5 w-3.5 mr-1.5 text-cyan-400" />
                    Run Local QCCD Pre-Flight Check (0 HQC)
                  </Button>
                  <span className="text-cyan-100">
                    Sign in to connect BYOK keys or dispatch cloud jobs (QCCD emulation &amp; Tier 3 hardware).
                  </span>
                </div>
                <Link href="/auth?next=%2Fide-platform%2Fquantinuum">
                  <Button size="sm" className="gap-1.5">
                    <LogIn className="h-3.5 w-3.5" />
                    Sign In
                  </Button>
                </Link>
              </div>
            )}

            {dispatchOutput && (
              <div className="rounded-md border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 font-mono text-xs text-cyan-200">
                {dispatchOutput}
              </div>
            )}
          </GlassCard>
        </div>

        {/* Panel 4: Recent QCCD Target Jobs & Cryptographic Receipts Table */}
        <GlassCard depth={2} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-semibold flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-400" />
                Recent QCCD Target Jobs &amp; Cryptographic Receipts
              </h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                Syntax checker and emulator jobs always carry <code className="font-mono">SIMULATED</code>;
                only attested live hardware jobs with a Nexus job ID display{" "}
                <code className="font-mono">HARDWARE_ATTESTED</code>.
              </p>
            </div>
            {authState === "authenticated" && dashboard.orgId && (
              <a
                href={`/api/osiris/audit/export?orgId=${encodeURIComponent(dashboard.orgId)}&format=csv`}
                download
              >
                <Button variant="outline" size="sm" className="gap-1.5 text-xs">
                  <Download className="h-3.5 w-3.5" />
                  Download Signed Audit CSV
                </Button>
              </a>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground font-mono uppercase text-[11px]">
                  <th className="py-2 pr-3">Job ID</th>
                  <th className="py-2 pr-3">Target</th>
                  <th className="py-2 pr-3">Tier</th>
                  <th className="py-2 pr-3">Shots</th>
                  <th className="py-2 pr-3">HQC Cost</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Attestation Badge</th>
                  <th className="py-2 text-right">Proof</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60 font-mono">
                {displayedJobs.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-6 text-center text-muted-foreground font-sans">
                      No QCCD target jobs recorded for this organization yet. Connect Nexus, then dispatch an H2-1SC
                      syntax check above. Local pre-flight checks are not recorded.
                    </td>
                  </tr>
                ) : (
                  displayedJobs.map((job) => (
                    <tr key={job.id} className="hover:bg-muted/30">
                      <td className="py-2.5 pr-3 text-foreground">{job.providerJobId}</td>
                      <td className="py-2.5 pr-3 text-cyan-300">{job.target}</td>
                      <td className="py-2.5 pr-3">Tier {job.tier}</td>
                      <td className="py-2.5 pr-3">{job.shots.toLocaleString()}</td>
                      <td className="py-2.5 pr-3">{job.hqcCost.toFixed(2)} HQC</td>
                      <td className="py-2.5 pr-3">{job.status}</td>
                      <td className="py-2.5 pr-3">
                        {job.attestation === "HARDWARE_ATTESTED" ? (
                          <Badge className="bg-emerald-500/20 text-emerald-300 border-emerald-500/40 text-[10px]">
                            HARDWARE_ATTESTED
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="border-cyan-500/40 text-cyan-300 text-[10px]">
                            SIMULATED
                          </Badge>
                        )}
                      </td>
                      <td className="py-2.5 text-right">
                        {job.dispositionId ? (
                          <Link
                            href={`/verify/${job.dispositionId}`}
                            className="inline-flex items-center gap-1 text-cyan-400 hover:underline"
                          >
                            View Proof
                            <ExternalLink className="h-3 w-3" />
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </GlassCard>
      </div>
    </div>
  )
}
