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
} from "@/lib/osiris/oauth-display"
import type { RetiredVaultProvider, VaultProvider } from "@/lib/osiris/oauth-providers"
import { useNativeNeon } from "@/components/neon-mode"
import { verifiedNeonScope } from "@/components/workbench/verified-neon-scope"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"
import { BlueQubitPanel } from "@/components/workbench/bluequbit-panel"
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
    description: "Optional tenant BYOK key for Quantum Agent Lab Copilot reasoning turns.",
    category: "AI Models",
    authKind: "api_key",
    icon: Sparkles,
    color: "text-amber-400",
    placeholder: "sk-ant-...",
  },
  {
    id: "mistral",
    name: "Mistral AI (Codestral)",
    description: "Tenant BYOK key for Quantum Agent Lab Copilot tool-calling and OpenQASM 3.0 / DNA-Lang synthesis (codestral-latest).",
    category: "AI Models",
    authKind: "api_key",
    icon: Sparkles,
    color: "text-orange-400",
    placeholder: "Mistral API key",
  },
  {
    id: "google",
    name: "Google Gemini",
    description: "Tenant BYOK key for Gemini 2.5 Pro / Flash quantum reasoning and literature synthesis via Auto-Router.",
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
  const native = useNativeNeon()
  const searchParams = useSearchParams()
  const connectedBanner = normalizeOAuthConnected(searchParams.get("connected"))
  const errorCode = normalizeOAuthErrorCode(searchParams.get("error"))

  const [authStatus, setAuthStatus] = useState<"checking" | "guest" | "authenticated">("checking")
  const [personal, setPersonal] = useState<{ ownerId: string; orgId: string; workspaceId: string } | null>(null)
  const [orgId, setOrgId] = useState("")
  const [selectedCategory, setSelectedCategory] = useState<(typeof CATEGORIES)[number]>("All")
  const [records, setRecords] = useState<StoredIntegration[]>([])
  const [retiredKey, setRetiredKey] = useState<{ orgId: string; provider: RetiredVaultProvider } | null>(null)
  const [vaultConfigured, setVaultConfigured] = useState<boolean | null>(null)
  const [loading, setLoading] = useState(false)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({})
  const [busyProvider, setBusyProvider] = useState<string | null>(null)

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
        retiredProvider?: RetiredVaultProvider | null
        vaultConfigured?: boolean
        error?: string
      } | null
      if (!res.ok) {
        setErrorMsg(data?.error ?? `Could not load tenant vault (${res.status})`)
        return
      }
      setRecords(Array.isArray(data?.integrations) ? data.integrations : [])
      setRetiredKey(data?.retiredProvider ? { orgId: trimmed, provider: data.retiredProvider } : null)
      setVaultConfigured(typeof data?.vaultConfigured === "boolean" ? data.vaultConfigured : null)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Network error contacting vault API")
    } finally {
      setLoading(false)
    }
  }, [orgId])

  useEffect(() => {
    let cancelled = false
    if (native) {
      const controller = new AbortController()
      void verifiedNeonScope(undefined, "", "", controller.signal).then(scope => {
        if (cancelled) return
        if (!scope) {
          setAuthStatus("guest")
          return
        }
        setOrgId(scope.orgId)
        setAuthStatus("authenticated")
      }).catch(() => {
        if (!cancelled) setAuthStatus("guest")
      })
      return () => {
        cancelled = true
        controller.abort()
      }
    }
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
          const payload = (await res.json().catch(() => null)) as { orgId?: string; workspaceId?: string } | null
          if (!cancelled && res.ok && typeof payload?.orgId === "string" && payload.orgId.length === 36) {
            setOrgId((prev) => (prev.trim() ? prev : payload.orgId!))
            if (typeof payload.workspaceId === "string" && payload.workspaceId.length === 36) {
              setPersonal({ ownerId: data.user.id, orgId: payload.orgId, workspaceId: payload.workspaceId })
            }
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
  }, [native])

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
    setKeyDrafts((prev) => ({ ...prev, [provider]: "" }))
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
        }),
      })
      if (!res.ok) {
        setErrorMsg(`Failed to save ${name} key (${res.status})`)
        return
      }
      setStatusMsg(`Encrypted ${name} secret saved (AES-256-GCM). Plaintext is never stored or returned.`)
      await refreshIntegrations()
    } catch {
      setErrorMsg("Network error saving secret")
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

  const revokeSecret = async (provider: VaultProvider | RetiredVaultProvider, name: string) => {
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
  const legacyBlueQubit = recordByProvider.get("bluequbit")

  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-border bg-card">
        <div className="flex flex-wrap items-center gap-2">
          <Link href={native ? "/" : "/ide-platform"} aria-label="Back to workspace">
            <Button variant="ghost" size="sm">
              <ChevronRight className="h-4 w-4 rotate-180" />
            </Button>
          </Link>
          <Plug className="h-5 w-5 text-primary" />
          <span className="font-semibold">Encrypted BYOK &amp; OAuth Vault</span>
          <Badge variant="outline" className="ml-2">
            <Shield className="h-3 w-3 mr-1 text-secondary" />
            AES-256-GCM · {records.length} stored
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
              <Link href={native ? "/?account=neon" : "/auth?next=/ide-platform/integrations"}>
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
                  readOnly={native}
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

        {authStatus === "authenticated" && (
          <section className="rounded-xl border border-cyan-600/40 bg-[#0b1420] p-4 text-slate-200" aria-label="Personal cloud simulator">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="max-w-xl space-y-1">
                <h2 className="font-semibold text-cyan-200">BlueQubit · Cloud CPU simulator</h2>
                <p className="text-sm text-slate-300">{native
                  ? "Personal simulator keys are managed separately through your previous account."
                  : "Manage your private CPU simulator key here. Hardware pricing uses a separate one-time key."}
                  {" "}<Link href="/horus/studies#cost" className="text-cyan-300 underline">Review HORUS studies and QPU costs</Link></p>
              </div>
              {native ? <Link href="/auth?next=/" prefetch={false} className="text-sm text-cyan-300 underline">Previous account</Link>
                : personal && personal.orgId === orgId.trim() ? <BlueQubitPanel {...personal} />
                : <Link href="/" className="text-sm text-cyan-300 underline">Open your personal workspace</Link>}
            </div>
            {legacyBlueQubit && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-700 pt-3">
                <p className="text-xs text-amber-200">Legacy organization key · Stored only · Excluded from personal runs</p>
                <Button variant="outline" disabled={busyProvider === "bluequbit"} onClick={() => {
                  if (window.confirm("Revoke the legacy organization key? Personal keys stay unchanged.")) void revokeSecret("bluequbit", "legacy BlueQubit")
                }}>Revoke organization key</Button>
              </div>
            )}
          </section>
        )}

        {authStatus === "authenticated" && retiredKey?.orgId === orgId.trim() && (
          <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-4">
            <p className="text-sm">
              Legacy key · <code>{retiredKey.provider}</code> · Disabled in this workspace. Removal only.
            </p>
            <Button variant="outline" disabled={busyProvider === retiredKey.provider} onClick={() => {
              if (window.confirm("Remove this retired credential from the organization vault?")) {
                void revokeSecret(retiredKey.provider, retiredKey.provider)
              }
            }}>Remove stored key</Button>
          </section>
        )}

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
