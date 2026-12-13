"use client"

import { useCallback, useEffect, useState, Suspense } from "react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { GlassCard } from "@/components/ui/glass-card"
import { Input } from "@/components/ui/input"
import { QuantumButton } from "@/components/ui/quantum-button"
import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronRight,
  Cloud,
  Cpu,
  GitBranch,
  KeyRound,
  Plug,
  RefreshCw,
  Settings,
  Shield,
  Sparkles,
  Trash2,
} from "lucide-react"
import {
  OAUTH_ERROR_MESSAGES,
  normalizeOAuthConnected,
  normalizeOAuthErrorCode,
  type VaultProvider,
} from "@/lib/osiris/oauth-providers"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"
import { GoogleReadonlyKnowledgeCard } from "@/components/osiris/google-readonly-knowledge-card"

interface StoredIntegration {
  id: string
  provider: VaultProvider
  auth_kind: "oauth" | "api_key"
  label: string
  key_fingerprint: string
  scopes: string | null
  config?: {
    defaultTarget?: string
    maxShots?: number
    maxHqc?: number
  } | null
  expires_at: string | null
  updated_at: string
}

interface ProviderCardSpec {
  id: VaultProvider
  name: string
  description: string
  category: "Quantum Hardware" | "Research & Git" | "AI Models"
  authKind: "oauth" | "api_key"
  icon: typeof Cloud
  color: string
  placeholder?: string
}

const PROVIDER_CATALOG: ProviderCardSpec[] = [
  {
    id: "github",
    name: "GitHub",
    description: "Connect org repositories, code search, branching, and Copilot PR context via OAuth 2.0.",
    category: "Research & Git",
    authKind: "oauth",
    icon: GitBranch,
    color: "text-foreground",
  },
  {
    id: "zenodo",
    name: "Zenodo",
    description: "Search prior art, mint sandbox/production DOIs, and archive verified quantum evidence bundles.",
    category: "Research & Git",
    authKind: "oauth",
    icon: BookOpen,
    color: "text-cyan-400",
  },
  {
    id: "quantinuum_nexus",
    name: "Quantinuum Nexus",
    description:
      "QCCD trapped-ion targets: Syntax Checkers (H2-1SC/H2-2SC), Emulators (H2-1E/Helios-E), and Tier 3 Hardware (H2-1 56Q, Helios 98Q).",
    category: "Quantum Hardware",
    authKind: "api_key",
    icon: Cpu,
    color: "text-cyan-400",
    placeholder: "Quantinuum Nexus API token (encrypted at rest)",
  },
  {
    id: "ibm_quantum",
    name: "IBM Quantum",
    description: "BYOK API token for active IBM Quantum backends (ibm_fez, ibm_marrakesh, ibm_torino).",
    category: "Quantum Hardware",
    authKind: "api_key",
    icon: Cloud,
    color: "text-blue-400",
    placeholder: "IBM Quantum API key (encrypted at rest)",
  },
  {
    id: "ionq",
    name: "IonQ Cloud",
    description: "BYOK API key for IonQ trapped-ion QPUs (ionq_aria) and noise-calibrated simulators.",
    category: "Quantum Hardware",
    authKind: "api_key",
    icon: Cpu,
    color: "text-purple-400",
    placeholder: "IonQ API key",
  },
  {
    id: "aws_braket",
    name: "AWS Braket",
    description:
      "BYOK IAM credentials (Access Key ID + Secret Access Key) for Amazon Braket SV1 and managed quantum hardware profiles.",
    category: "Quantum Hardware",
    authKind: "api_key",
    icon: Cloud,
    color: "text-orange-400",
    placeholder: "AKIA...:secretAccessKey (Access Key ID : Secret Access Key)",
  },
  {
    id: "anthropic",
    name: "Anthropic (Claude)",
    description: "Optional tenant BYOK key for OSIRIS Quantum Copilot reasoning turns.",
    category: "AI Models",
    authKind: "api_key",
    icon: Sparkles,
    color: "text-amber-400",
    placeholder: "sk-ant-...",
  },
  {
    id: "mistral",
    name: "Mistral AI (Codestral)",
    description: "Tenant BYOK key for OSIRIS Quantum Copilot tool-calling and OpenQASM 3.0 / DNA-Lang synthesis (codestral-latest).",
    category: "AI Models",
    authKind: "api_key",
    icon: Sparkles,
    color: "text-orange-400",
    placeholder: "Mistral API key",
  },
  {
    id: "bluequbit",
    name: "BlueQubit",
    description: "BYOK API token for GPU-accelerated statevector/MPS tensor-network simulation and quantum cloud execution.",
    category: "Quantum Hardware",
    authKind: "api_key",
    icon: Cpu,
    color: "text-indigo-400",
    placeholder: "BlueQubit API token (encrypted at rest)",
  },
  {
    id: "google",
    name: "Google Gemini",
    description: "Tenant BYOK key for Gemini 2.5 Pro / Flash quantum reasoning and literature synthesis via OSIRIS Auto-Router.",
    category: "AI Models",
    authKind: "api_key",
    icon: Sparkles,
    color: "text-sky-400",
    placeholder: "AIza... (Gemini API key)",
  },
  {
    id: "openai",
    name: "OpenAI",
    description: "Optional tenant BYOK key for Copilot tool orchestration and synthesis.",
    category: "AI Models",
    authKind: "api_key",
    icon: Sparkles,
    color: "text-emerald-400",
    placeholder: "sk-...",
  },
]

const CATEGORIES = ["All", "Research & Git", "Quantum Hardware", "AI Models"] as const

function IntegrationsContent() {
  const searchParams = useSearchParams()
  const connectedBanner = normalizeOAuthConnected(searchParams.get("connected"))
  const errorCode = normalizeOAuthErrorCode(searchParams.get("error"))

  const [authStatus, setAuthStatus] = useState<"checking" | "guest" | "authenticated">("checking")
  const [orgId, setOrgId] = useState("")
  const [selectedCategory, setSelectedCategory] = useState<(typeof CATEGORIES)[number]>("All")
  const [records, setRecords] = useState<StoredIntegration[]>([])
  const [vaultConfigured, setVaultConfigured] = useState<boolean | null>(null)
  const [loading, setLoading] = useState(false)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({})
  const [busyProvider, setBusyProvider] = useState<string | null>(null)
  const [qntTarget, setQntTarget] = useState<"H2-1SC" | "H2-1E" | "H2-1" | "Helios">("H2-1SC")
  const [qntMaxShots, setQntMaxShots] = useState<number>(1000)
  const [qntMaxHqc, setQntMaxHqc] = useState<number>(25)

  const refreshIntegrations = useCallback(async () => {
    const trimmed = orgId.trim()
    if (!trimmed) return
    setLoading(true)
    setErrorMsg(null)
    try {
      const res = await fetch(`/api/osiris/integrations?orgId=${encodeURIComponent(trimmed)}`, {
        cache: "no-store",
      })
      const data = (await res.json().catch(() => null)) as {
        integrations?: StoredIntegration[]
        vaultConfigured?: boolean
        error?: string
      } | null
      if (!res.ok) {
        setErrorMsg(data?.error ?? `Could not load tenant vault (${res.status})`)
        return
      }
      setRecords(Array.isArray(data?.integrations) ? data.integrations : [])
      setVaultConfigured(typeof data?.vaultConfigured === "boolean" ? data.vaultConfigured : null)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Network error contacting vault API")
    } finally {
      setLoading(false)
    }
  }, [orgId])

  useEffect(() => {
    let cancelled = false
    const client = getOsirisRealtimeClient()
    if (!client) {
      queueMicrotask(() => {
        if (!cancelled) setAuthStatus("guest")
      })
      return () => {
        cancelled = true
      }
    }

    void client.auth
      .getUser()
      .then(async ({ data }) => {
        if (cancelled) return
        if (!data?.user) {
          setAuthStatus("guest")
          return
        }
        setAuthStatus("authenticated")
        try {
          const res = await fetch("/api/osiris/onboarding", { cache: "no-store" })
          const payload = (await res.json().catch(() => null)) as { orgId?: string } | null
          if (!cancelled && res.ok && typeof payload?.orgId === "string" && payload.orgId.length === 36) {
            setOrgId((prev) => (prev.trim() ? prev : payload.orgId!))
          }
        } catch {
          // Non-fatal: user can enter or refresh their workspace UUID manually.
        }
      })
      .catch(() => {
        if (!cancelled) setAuthStatus("guest")
      })

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (authStatus !== "authenticated" || orgId.trim().length !== 36) return
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) void refreshIntegrations()
    })
    return () => {
      cancelled = true
    }
  }, [authStatus, orgId, refreshIntegrations])

  const recordByProvider = new Map(records.map((r) => [r.provider, r]))

  const saveByokKey = async (provider: VaultProvider, name: string) => {
    const apiKey = (keyDrafts[provider] ?? "").trim()
    if (!orgId.trim() || apiKey.length < 8) {
      setErrorMsg("Enter a valid Organization UUID and a key of at least 8 characters.")
      return
    }
    setBusyProvider(provider)
    setErrorMsg(null)
    setStatusMsg(null)
    try {
      const res = await fetch("/api/osiris/integrations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          action: "upsert",
          orgId: orgId.trim(),
          provider,
          label: `${name} BYOK`,
          apiKey,
          ...(provider === "quantinuum_nexus"
            ? {
                config: {
                  defaultTarget: qntTarget,
                  maxShots: Math.min(10_000, Math.max(1, qntMaxShots)),
                  maxHqc: Math.min(500, Math.max(0, qntMaxHqc)),
                },
              }
            : {}),
        }),
      })
      const data = (await res.json().catch(() => null)) as { error?: string } | null
      if (!res.ok) {
        setErrorMsg(data?.error ?? `Failed to save ${name} key (${res.status})`)
        return
      }
      // Immediately clear plaintext input after encryption & storage
      setKeyDrafts((prev) => ({ ...prev, [provider]: "" }))
      setStatusMsg(`Encrypted ${name} secret saved (AES-256-GCM). Plaintext is never stored or returned.`)
      await refreshIntegrations()
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Network error saving secret")
    } finally {
      setBusyProvider(null)
    }
  }

  const testSecret = async (provider: VaultProvider, name: string) => {
    if (!orgId.trim()) return
    setBusyProvider(provider)
    setErrorMsg(null)
    setStatusMsg(null)
    try {
      if (provider === "quantinuum_nexus") {
        const res = await fetch("/api/osiris/providers/quantinuum/test", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({ orgId: orgId.trim() }),
        })
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean
          targets?: string[]
          keyFingerprint?: string
          error?: string
        } | null
        if (!res.ok || !data?.ok) {
          setErrorMsg(data?.error ?? `Quantinuum Nexus live test failed (${res.status}).`)
          return
        }
        setStatusMsg(
          `Quantinuum Nexus connected (fingerprint ${data.keyFingerprint ?? "ok"}) · targets: ${(data.targets ?? []).slice(0, 5).join(", ")}`,
        )
        return
      }

      if (provider === "ibm_quantum" || provider === "ionq") {
        const res = await fetch("/api/osiris/providers/test", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({ orgId: orgId.trim(), provider }),
        })
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean
          backends?: string[]
          keyFingerprint?: string
          error?: string
        } | null
        if (!res.ok || !data?.ok) {
          setErrorMsg(data?.error ?? `${name} live connection test failed (${res.status}).`)
          return
        }
        setStatusMsg(
          `${name} live connection verified (fingerprint ${data.keyFingerprint ?? "ok"}) · backends: ${(data.backends ?? []).join(", ")}`,
        )
        return
      }

      const res = await fetch("/api/osiris/integrations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ action: "test", live: true, orgId: orgId.trim(), provider }),
      })
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean
        keyFingerprint?: string
        expired?: boolean
        liveVerified?: boolean
        accountLabel?: string | null
        environment?: string | null
        scopesHeader?: string | null
        error?: string
      } | null
      if (!res.ok || !data?.ok) {
        setErrorMsg(data?.error ?? `${name} credential check failed${data?.expired ? " (token expired)" : ""}.`)
        return
      }
      if (data.liveVerified) {
        const extra = [
          data.accountLabel ? `account ${data.accountLabel}` : null,
          data.environment ? `env ${data.environment}` : null,
          data.scopesHeader ? `scopes [${data.scopesHeader}]` : null,
        ]
          .filter(Boolean)
          .join(" · ")
        setStatusMsg(
          `${name} live upstream API verified (fingerprint ${data.keyFingerprint ?? "ok"}${extra ? ` · ${extra}` : ""}).`,
        )
      } else {
        setStatusMsg(`${name} vault secret verified (fingerprint ${data.keyFingerprint ?? "ok"}).`)
      }
    } finally {
      setBusyProvider(null)
    }
  }

  const revokeSecret = async (provider: VaultProvider, name: string) => {
    if (!orgId.trim()) return
    setBusyProvider(provider)
    setErrorMsg(null)
    setStatusMsg(null)
    try {
      const res = await fetch("/api/osiris/integrations", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ orgId: orgId.trim(), provider }),
      })
      const data = (await res.json().catch(() => null)) as { error?: string } | null
      if (!res.ok) {
        setErrorMsg(data?.error ?? `Could not revoke ${name} (${res.status})`)
        return
      }
      setStatusMsg(`Revoked ${name} credential from tenant vault.`)
      await refreshIntegrations()
    } finally {
      setBusyProvider(null)
    }
  }

  const filtered = PROVIDER_CATALOG.filter(
    (p) => selectedCategory === "All" || p.category === selectedCategory,
  )
  const connectedCount = records.length

  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-card">
        <div className="flex items-center gap-2">
          <Link href="/ide-platform">
            <Button variant="ghost" size="sm">
              <ChevronRight className="h-4 w-4 rotate-180" />
            </Button>
          </Link>
          <Plug className="h-5 w-5 text-primary" />
          <span className="font-semibold">Encrypted BYOK &amp; OAuth Vault</span>
          <Badge variant="outline" className="ml-2">
            <Shield className="h-3 w-3 mr-1 text-secondary" />
            AES-256-GCM · {connectedCount} connected
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/ide-platform/settings">
            <Button variant="outline" size="sm" className="gap-2 bg-transparent">
              <Settings className="h-4 w-4" />
              Settings &amp; Quotas
            </Button>
          </Link>
        </div>
      </div>

      <div className="max-w-[1400px] mx-auto p-6 space-y-6">
        {/* Safe whitelisted OAuth callback banners (never reflects raw query params) */}
        {connectedBanner && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-4 py-3 text-sm text-emerald-300"
          >
            <Check className="h-4 w-4 shrink-0" />
            <span>
              Successfully connected <strong className="capitalize">{connectedBanner}</strong> OAuth credentials into your encrypted tenant vault.
            </span>
          </div>
        )}

        {errorCode && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-lg border border-red-500/40 bg-red-950/30 px-4 py-3 text-sm text-red-300"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{OAUTH_ERROR_MESSAGES[errorCode]}</span>
          </div>
        )}

        {/* Tenant Organization Context & Credential Handling Policy */}
        <GlassCard depth={2} className="space-y-3">
          {authStatus !== "authenticated" ? (
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <div className="space-y-1">
                <div className="font-semibold text-foreground">Sign in to connect GitHub, Zenodo, or QPU credentials</div>
                <p className="text-xs text-muted-foreground">
                  Tenant secrets are encrypted server-side with AES-256-GCM under organization Row-Level Security.
                  Review our{" "}
                  <Link href="/privacy" className="text-cyan-400 hover:underline">
                    Privacy &amp; Credential Policy
                  </Link>{" "}
                  and{" "}
                  <Link href="/terms" className="text-cyan-400 hover:underline">
                    Terms of Service
                  </Link>{" "}
                  before storing provider keys.
                </p>
              </div>
              <Link href="/auth?next=/ide-platform/integrations">
                <Button size="sm" variant="secondary">
                  Sign In / Get Started
                </Button>
              </Link>
            </div>
          ) : (
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="space-y-1 flex-1 min-w-[260px]">
                <label className="text-xs font-mono text-muted-foreground" htmlFor="vault-org-id">
                  Organization Workspace ID (owner/admin role required to bind OAuth or rotate BYOK secrets)
                </label>
                <Input
                  id="vault-org-id"
                  value={orgId}
                  onChange={(e) => setOrgId(e.target.value)}
                  placeholder="00000000-0000-4000-8000-000000000000"
                  className="font-mono text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!orgId.trim() || loading}
                  onClick={() => {
                    void refreshIntegrations()
                  }}
                >
                  <RefreshCw className={`h-3.5 w-3.5 mr-1 ${loading ? "animate-spin" : ""}`} />
                  Refresh Vault
                </Button>
                <Link href="/privacy" className="text-xs text-cyan-400 hover:underline px-1">
                  Privacy Policy
                </Link>
                <Link href="/terms" className="text-xs text-cyan-400 hover:underline px-1">
                  Terms
                </Link>
              </div>
            </div>
          )}
          {vaultConfigured === false && (
            <p className="text-xs text-amber-400">
              Server notice: encrypted credential vault is not yet initialized on this deployment.
            </p>
          )}
          {statusMsg && <p className="text-xs text-emerald-400">{statusMsg}</p>}
          {errorMsg && <p className="text-xs text-destructive">{errorMsg}</p>}
        </GlassCard>

        {/* Category Filter */}
        <div className="flex flex-wrap gap-2">
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`px-3 py-1.5 rounded-full text-sm transition-colors ${
                selectedCategory === cat ? "bg-primary text-primary-foreground" : "bg-muted hover:bg-muted/80"
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        {/* Provider Vault Grid */}
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((item) => {
            const stored = recordByProvider.get(item.id)
            const isConnected = Boolean(stored)
            const isBusy = busyProvider === item.id

            return (
              <GlassCard
                key={item.id}
                depth={2}
                className={isConnected ? "border-secondary/40" : ""}
              >
                <div className="flex items-start justify-between mb-3">
                  <div className="flex items-center gap-3">
                    <div className={`p-2 rounded-lg bg-muted ${item.color}`}>
                      <item.icon className="h-5 w-5" />
                    </div>
                    <div>
                      <h3 className="font-semibold">{item.name}</h3>
                      <Badge variant="outline" className="text-xs">
                        {item.category}
                      </Badge>
                    </div>
                  </div>
                  {isConnected ? (
                    <Badge className="bg-secondary/20 text-secondary border-secondary/30">
                      <Check className="h-3 w-3 mr-1" />
                      Connected
                    </Badge>
                  ) : (
                    <Badge variant="outline">Not Connected</Badge>
                  )}
                </div>

                <p className="text-sm text-muted-foreground mb-4">{item.description}</p>

                {stored && (
                  <div className="bg-muted/30 rounded-lg p-3 mb-4 space-y-1 text-xs font-mono">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Mode</span>
                      <span>{stored.auth_kind.toUpperCase()}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Fingerprint</span>
                      <span>{stored.key_fingerprint || "sealed"}</span>
                    </div>
                    {stored.scopes && (
                      <div className="flex justify-between gap-2">
                        <span className="text-muted-foreground">Scopes</span>
                        <span className="truncate">{stored.scopes}</span>
                      </div>
                    )}
                  </div>
                )}

                {item.authKind === "oauth" ? (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={
                          orgId.trim()
                            ? `/api/osiris/oauth/${item.id}/start?orgId=${encodeURIComponent(orgId.trim())}`
                            : "#vault-org-id"
                        }
                        aria-disabled={!orgId.trim()}
                        className={`flex-1 ${!orgId.trim() ? "pointer-events-none opacity-50" : ""}`}
                      >
                        <QuantumButton variant="compliance" size="sm" className="w-full">
                          <Plug className="h-3 w-3 mr-1" />
                          {isConnected ? `Reconnect ${item.name}` : `Connect ${item.name}`}
                        </QuantumButton>
                      </a>
                      {isConnected && (
                        <>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => {
                              void testSecret(item.id, item.name)
                            }}
                          >
                            Test
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={isBusy}
                            aria-label={`Revoke ${item.name}`}
                            onClick={() => {
                              void revokeSecret(item.id, item.name)
                            }}
                          >
                            <Trash2 className="h-3 w-3 text-destructive" />
                          </Button>
                        </>
                      )}
                    </div>
                    <form
                      className="space-y-1.5 pt-1 border-t border-border/50"
                      onSubmit={(e) => {
                        e.preventDefault()
                        void saveByokKey(item.id, item.name)
                      }}
                    >
                      <input
                        type="text"
                        name="username"
                        autoComplete="username"
                        defaultValue={item.id}
                        className="sr-only"
                        readOnly
                        tabIndex={-1}
                        aria-hidden="true"
                      />
                      <label htmlFor={`vault-key-${item.id}`} className="block space-y-1">
                        <span className="text-[11px] font-mono text-muted-foreground">
                          Or paste {item.name} Personal Access Token
                        </span>
                        <Input
                          id={`vault-key-${item.id}`}
                          aria-label={`${item.name} API key`}
                          type="password"
                          autoComplete="new-password"
                          value={keyDrafts[item.id] ?? ""}
                          onChange={(e) => setKeyDrafts((p) => ({ ...p, [item.id]: e.target.value }))}
                          placeholder={item.id === "zenodo" ? "Zenodo personal access token" : "ghp_..."}
                          className="h-8 text-xs font-mono"
                        />
                      </label>
                      <Button
                        type="submit"
                        variant="secondary"
                        size="sm"
                        className="w-full gap-1"
                        disabled={isBusy || !orgId.trim()}
                      >
                        <KeyRound className="h-3 w-3" />
                        {isConnected ? "Rotate Token" : "Save Token"}
                      </Button>
                    </form>
                  </div>
                ) : (
                  <form
                    className="space-y-2"
                    onSubmit={(e) => {
                      e.preventDefault()
                      void saveByokKey(item.id, item.name)
                    }}
                  >
                    <input
                      type="text"
                      name="username"
                      autoComplete="username"
                      defaultValue={item.id}
                      className="sr-only"
                      readOnly
                      tabIndex={-1}
                      aria-hidden="true"
                    />
                    {item.id === "quantinuum_nexus" && (
                      <div className="grid grid-cols-3 gap-1.5 text-[11px] font-mono">
                        <label className="flex flex-col gap-0.5">
                          <span className="text-muted-foreground">Target</span>
                          <select
                            value={qntTarget}
                            onChange={(e) => setQntTarget(e.target.value as "H2-1SC" | "H2-1E" | "H2-1" | "Helios")}
                            className="h-7 rounded border border-border bg-background px-1 text-[11px]"
                          >
                            <option value="H2-1SC">H2-1SC (Free)</option>
                            <option value="H2-1E">H2-1E (Emu)</option>
                            <option value="H2-1">H2-1 (56Q)</option>
                            <option value="Helios">Helios (98Q)</option>
                          </select>
                        </label>
                        <label className="flex flex-col gap-0.5">
                          <span className="text-muted-foreground">Shot Cap</span>
                          <input
                            type="number"
                            min={1}
                            max={10000}
                            value={qntMaxShots}
                            onChange={(e) => setQntMaxShots(Math.min(10000, Math.max(1, Number(e.target.value) || 1000)))}
                            className="h-7 rounded border border-border bg-background px-1.5 text-[11px]"
                          />
                        </label>
                        <label className="flex flex-col gap-0.5">
                          <span className="text-muted-foreground">HQC Cap</span>
                          <input
                            type="number"
                            min={0}
                            max={500}
                            value={qntMaxHqc}
                            onChange={(e) => setQntMaxHqc(Math.min(500, Math.max(0, Number(e.target.value) || 25)))}
                            className="h-7 rounded border border-border bg-background px-1.5 text-[11px]"
                          />
                        </label>
                      </div>
                    )}
                    <label htmlFor={`vault-key-${item.id}`} className="block space-y-1">
                      <span className="text-[11px] font-mono text-muted-foreground">
                        {item.id === "aws_braket"
                          ? "AWS Access Key ID & Secret Access Key"
                          : `${item.name} API Credential`}
                      </span>
                      <Input
                        id={`vault-key-${item.id}`}
                        aria-label={
                          item.id === "aws_braket"
                            ? "AWS Braket Access Key ID and Secret Access Key"
                            : `${item.name} API key`
                        }
                        type="password"
                        autoComplete="new-password"
                        value={keyDrafts[item.id] ?? ""}
                        onChange={(e) => setKeyDrafts((p) => ({ ...p, [item.id]: e.target.value }))}
                        placeholder={item.placeholder ?? "Paste API key"}
                        className="h-8 text-xs font-mono"
                      />
                    </label>
                    <div className="flex items-center gap-2">
                      <Button
                        type="submit"
                        size="sm"
                        className="flex-1 gap-1"
                        disabled={isBusy || !orgId.trim()}
                      >
                        <KeyRound className="h-3 w-3" />
                        {isConnected ? "Rotate Key" : "Save Key"}
                      </Button>
                      {isConnected && (
                        <>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => {
                              void testSecret(item.id, item.name)
                            }}
                          >
                            Test
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={isBusy}
                            aria-label={`Revoke ${item.name}`}
                            onClick={() => {
                              void revokeSecret(item.id, item.name)
                            }}
                          >
                            <Trash2 className="h-3 w-3 text-destructive" />
                          </Button>
                        </>
                      )}
                    </div>
                    {item.id === "quantinuum_nexus" && (
                      <Link href="/ide-platform/quantinuum" className="block pt-1">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="w-full text-xs border-cyan-500/40 text-cyan-300"
                        >
                          Open Nexus Dashboard
                        </Button>
                      </Link>
                    )}
                  </form>
                )}
              </GlassCard>
            )
          })}
        </div>

        {(selectedCategory === "All" || selectedCategory === "Research & Git") && (
          <GoogleReadonlyKnowledgeCard />
        )}
      </div>
    </div>
  )
}

export default function IntegrationsPage() {
  return (
    <Suspense fallback={null}>
      <IntegrationsContent />
    </Suspense>
  )
}
