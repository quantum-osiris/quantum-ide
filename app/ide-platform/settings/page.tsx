"use client"

import { useEffect, useState, Suspense } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useTheme } from "next-themes"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { GlassCard } from "@/components/ui/glass-card"
import { QuantumButton } from "@/components/ui/quantum-button"
import { Switch } from "@/components/ui/switch"
import { Slider } from "@/components/ui/slider"
import { Input } from "@/components/ui/input"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { OsirisWebhooksAndPlugins } from "@/components/workbench/osiris-webhooks-and-plugins"
import { useNativeNeon } from "@/components/neon-mode"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"
import {
  ChevronRight,
  Settings,
  User,
  Bell,
  Shield,
  Cpu,
  Download,
  Trash2,
  Save,
  Key,
  Globe,
  HardDrive,
  GitBranch,
  BookOpen,
  Check,
  LogIn,
  LogOut,
  Plug,
  BarChart3,
} from "lucide-react"

interface UsageSummary {
  orgName: string
  planTier: string
  periodMonth: string
  quotas: { monthlyShotQuota: number; monthlyTokenQuota: number }
  usage: { shotsUsed: number; cpuMsUsed: number; tokensUsed: number; requestsCount: number }
}

function SettingsContent() {
  const native = useNativeNeon()
  const { theme, setTheme } = useTheme()
  const router = useRouter()
  const [authStatus, setAuthStatus] = useState<"checking" | "guest" | "authenticated">("checking")
  const [displayName, setDisplayName] = useState("")
  const [userEmail, setUserEmail] = useState("")
  const [orgName, setOrgName] = useState("")
  const [savedNotice, setSavedNotice] = useState<string | null>(null)

  const [notifications, setNotifications] = useState({
    evolutionComplete: true,
    errorAlerts: true,
    updates: false,
    newsletter: false,
  })

  const [execution, setExecution] = useState({
    defaultShots: [1024],
    autoOptimize: true,
    parallelJobs: [4],
    cacheResults: true,
  })

  const [orgId, setOrgId] = useState("")
  const [usage, setUsage] = useState<UsageSummary | null>(null)
  const [usageError, setUsageError] = useState<string | null>(null)
  const [loadingUsage, setLoadingUsage] = useState(false)
  const [billingMsg, setBillingMsg] = useState<string | null>(null)
  const [billingBusy, setBillingBusy] = useState(false)

  // S4-05: Enterprise SSO/SAML & retention governance + signed audit export window
  const [ssoEnforced, setSsoEnforced] = useState(false)
  const [ssoDomain, setSsoDomain] = useState("")
  const [ssoMetadataUrl, setSsoMetadataUrl] = useState("")
  const [retentionDays, setRetentionDays] = useState(365)
  const [govBusy, setGovBusy] = useState(false)
  const [govMsg, setGovMsg] = useState<string | null>(null)
  const [auditFrom, setAuditFrom] = useState("")
  const [auditTo, setAuditTo] = useState("")

  const loadGovernance = async () => {
    const trimmed = orgId.trim()
    if (!trimmed) {
      setGovMsg("Enter your Organization UUID to load SSO & retention settings.")
      return
    }
    setGovBusy(true)
    setGovMsg(null)
    try {
      const res = await fetch(`/api/osiris/org/governance?orgId=${encodeURIComponent(trimmed)}`, {
        cache: "no-store",
      })
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean
        error?: string
        governance?: {
          ssoEnforced: boolean
          ssoProviderDomain: string | null
          ssoIdpMetadataUrl: string | null
          retentionDays: number
        }
      } | null
      if (!res.ok || !data?.ok || !data.governance) {
        setGovMsg(data?.error ?? `Unable to load governance policy (${res.status})`)
        return
      }
      setSsoEnforced(data.governance.ssoEnforced)
      setSsoDomain(data.governance.ssoProviderDomain ?? "")
      setSsoMetadataUrl(data.governance.ssoIdpMetadataUrl ?? "")
      setRetentionDays(data.governance.retentionDays)
      setGovMsg("Loaded live organization governance settings.")
    } catch (err) {
      setGovMsg(err instanceof Error ? err.message : "Network error loading governance settings")
    } finally {
      setGovBusy(false)
    }
  }

  const saveGovernance = async () => {
    const trimmed = orgId.trim()
    if (!trimmed) {
      setGovMsg("Enter your Organization UUID before saving governance settings.")
      return
    }
    setGovBusy(true)
    setGovMsg(null)
    try {
      const res = await fetch("/api/osiris/org/governance", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          orgId: trimmed,
          ssoEnforced,
          ssoProviderDomain: ssoDomain.trim() || null,
          ssoIdpMetadataUrl: ssoMetadataUrl.trim() || null,
          retentionDays: Math.min(3650, Math.max(30, Number(retentionDays) || 365)),
        }),
      })
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null
      if (!res.ok || !data?.ok) {
        setGovMsg(data?.error ?? `Failed to save governance policy (${res.status})`)
        return
      }
      setGovMsg("Saved SSO & retention policy (audit event recorded).")
    } catch (err) {
      setGovMsg(err instanceof Error ? err.message : "Network error saving governance settings")
    } finally {
      setGovBusy(false)
    }
  }

  const signedAuditUrl = (format: "csv" | "json") => {
    const trimmed = orgId.trim()
    if (!trimmed) return "#settings-org-id"
    const params = new URLSearchParams({ orgId: trimmed, format })
    if (auditFrom.trim()) params.set("from", auditFrom.trim())
    if (auditTo.trim()) params.set("to", auditTo.trim())
    return `/api/osiris/audit/export?${params.toString()}`
  }

  const startUpgradeCheckout = async (planTier: "pro" | "enterprise") => {
    const trimmed = orgId.trim()
    if (!trimmed) {
      setBillingMsg("Enter your Organization UUID before starting plan checkout.")
      return
    }
    setBillingBusy(true)
    setBillingMsg(null)
    try {
      const res = await fetch("/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ orgId: trimmed, planTier }),
      })
      const data = (await res.json().catch(() => null)) as { url?: string; error?: string } | null
      if (!res.ok || !data?.url) {
        setBillingMsg(data?.error ?? `Checkout unavailable (${res.status})`)
        return
      }
      window.location.assign(data.url)
    } catch (err) {
      setBillingMsg(err instanceof Error ? err.message : "Network error starting Stripe checkout")
    } finally {
      setBillingBusy(false)
    }
  }

  const loadUsage = async () => {
    const trimmed = orgId.trim()
    if (!trimmed) {
      setUsageError("Enter your Organization UUID to query live monthly quotas.")
      return
    }
    setLoadingUsage(true)
    setUsageError(null)
    try {
      const res = await fetch(`/api/osiris/usage?orgId=${encodeURIComponent(trimmed)}`, {
        cache: "no-store",
      })
      const data = (await res.json().catch(() => null)) as (UsageSummary & { error?: string }) | null
      if (!res.ok || !data) {
        setUsageError(data?.error ?? `Failed to load quota ledger (${res.status})`)
        return
      }
      setUsage(data)
    } catch (err) {
      setUsageError(err instanceof Error ? err.message : "Network error loading usage")
    } finally {
      setLoadingUsage(false)
    }
  }

  useEffect(() => {
    let active = true
    try {
      const storedPrefs = window.localStorage.getItem("qal.settings.v1")
      if (storedPrefs) {
        const parsed = JSON.parse(storedPrefs) as {
          displayName?: string
          defaultShots?: number
          autoOptimize?: boolean
          cacheResults?: boolean
        }
        queueMicrotask(() => {
          if (!active) return
          if (parsed.displayName) setDisplayName(parsed.displayName)
          if (typeof parsed.defaultShots === "number") {
            setExecution((prev) => ({
              ...prev,
              defaultShots: [parsed.defaultShots!],
              autoOptimize: parsed.autoOptimize ?? prev.autoOptimize,
              cacheResults: parsed.cacheResults ?? prev.cacheResults,
            }))
          }
        })
      }
    } catch {
      /* ignore */
    }

    const controller = new AbortController()
    async function loadAccount() {
      if (!native) {
        const client = getOsirisRealtimeClient()
        const user = (await client?.auth.getUser())?.data.user
        if (!active) return
        if (!user) {
          setAuthStatus("guest")
          return
        }
        const email = user.email ?? ""
        setAuthStatus("authenticated")
        setUserEmail(email)
        setDisplayName((prev) => prev || email.split("@")[0] || "Researcher")
      }

      const options = { cache: "no-store", redirect: "error", signal: controller.signal } as const
      const res = await fetch("/api/osiris/onboarding", options)
      const ob = res.ok ? await res.json() : null
      if (!active) return
      if (native) {
        if (!ob?.ok || !ob.owner || !ob.orgId || !ob.workspaceId) {
          setAuthStatus("guest")
          return
        }
        setAuthStatus("authenticated")
        setUserEmail(ob.email ?? "")
      }
      const resolvedOrg = ob?.orgId
      if (!resolvedOrg) return
      setOrgId(resolvedOrg)

      const [usageRes, govRes] = await Promise.all([
        fetch(`/api/osiris/usage?orgId=${encodeURIComponent(resolvedOrg)}`, options),
        fetch(`/api/osiris/org/governance?orgId=${encodeURIComponent(resolvedOrg)}`, options),
      ])
      const usageData = (await usageRes.json().catch(() => null)) as UsageSummary | null
      if (active && usageRes.ok && usageData?.orgName) {
        setUsage(usageData)
        setOrgName(usageData.orgName)
      }
      const govData = (await govRes.json().catch(() => null)) as {
        ok?: boolean
        governance?: {
          ssoEnforced: boolean
          ssoProviderDomain: string | null
          ssoIdpMetadataUrl: string | null
          retentionDays: number
        }
      } | null
      if (active && govRes.ok && govData?.ok && govData.governance) {
        setSsoEnforced(govData.governance.ssoEnforced)
        setSsoDomain(govData.governance.ssoProviderDomain ?? "")
        setSsoMetadataUrl(govData.governance.ssoIdpMetadataUrl ?? "")
        setRetentionDays(govData.governance.retentionDays)
      }
    }
    void loadAccount().catch(() => {
      if (!active) return
      setAuthStatus(status => status === "checking" ? "guest" : status)
      setUsageError("Unable to load organization settings. Please refresh and try again.")
    })
    return () => {
      active = false
      controller.abort()
    }
  }, [native])

  const handleSaveAll = () => {
    try {
      window.localStorage.setItem(
        "qal.settings.v1",
        JSON.stringify({
          displayName: displayName.trim(),
          defaultShots: execution.defaultShots[0] ?? 1024,
          autoOptimize: execution.autoOptimize,
          cacheResults: execution.cacheResults,
          notifications,
        }),
      )
    } catch {
      /* ignore */
    }
    if (!native && authStatus === "authenticated" && orgId.trim()) {
      void saveGovernance()
    }
    setSavedNotice(native ? "Preferences saved" : "Settings saved")
    window.setTimeout(() => setSavedNotice(null), 2200)
  }

  const handleSignOut = async () => {
    const client = getOsirisRealtimeClient()
    if (client) {
      await client.auth.signOut().catch(() => {})
    }
    setAuthStatus("guest")
    router.push("/auth")
    router.refresh()
  }

  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-card">
        <div className="flex items-center gap-2">
          <Link href={native ? "/" : "/ide-platform"} aria-label="Back to workspace">
            <Button variant="ghost" size="sm">
              <ChevronRight className="h-4 w-4 rotate-180" />
            </Button>
          </Link>
          <Settings className="h-5 w-5 text-primary" />
          <span className="font-semibold">Settings</span>
        </div>
        <div className="flex items-center gap-2">
          {native ? (
            <Link href="/?account=neon" className="text-sm font-medium underline">Workspace account</Link>
          ) : authStatus === "authenticated" && (
            <Button variant="outline" size="sm" onClick={() => void handleSignOut()} className="gap-1.5 bg-transparent">
              <LogOut className="h-3.5 w-3.5" />
              Sign out
            </Button>
          )}
          <QuantumButton variant="compliance" size="sm" onClick={handleSaveAll}>
            {savedNotice ? <Check className="h-4 w-4 mr-1" /> : <Save className="h-4 w-4 mr-1" />}
            {savedNotice ?? (native ? "Save preferences" : "Save All Changes")}
          </QuantumButton>
        </div>
      </div>

      <div className="max-w-4xl mx-auto p-6">
        <Tabs defaultValue="general" className="space-y-6">
          <TabsList className="bg-muted/50">
            <TabsTrigger value="general">
              <User className="h-4 w-4 mr-2" />
              General
            </TabsTrigger>
            <TabsTrigger value="execution">
              <Cpu className="h-4 w-4 mr-2" />
              Execution
            </TabsTrigger>
            <TabsTrigger value="notifications">
              <Bell className="h-4 w-4 mr-2" />
              Notifications
            </TabsTrigger>
            <TabsTrigger value="security">
              <Shield className="h-4 w-4 mr-2" />
              Security
            </TabsTrigger>
            <TabsTrigger value="accounts">
              <Plug className="h-4 w-4 mr-2" />
              Accounts &amp; Quotas
            </TabsTrigger>
            <TabsTrigger value="data">
              <HardDrive className="h-4 w-4 mr-2" />
              Data
            </TabsTrigger>
          </TabsList>

          {/* General Settings */}
          <TabsContent value="general" className="space-y-6">
            {authStatus === "guest" && (
              <GlassCard depth={2} className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="font-semibold text-sm">Sign in to manage your Quantum Workspace</div>
                  <p className="text-xs text-muted-foreground">
                    View live monthly shot &amp; Copilot token quotas, configure SAML SSO, and connect BYOK credentials.
                  </p>
                </div>
                <Link href={native ? "/?account=neon" : "/auth?next=%2Fide-platform%2Fsettings"}>
                  <Button size="sm" className="gap-1.5">
                    <LogIn className="h-3.5 w-3.5" />
                    Sign In
                  </Button>
                </Link>
              </GlassCard>
            )}
            <GlassCard depth={2}>
              <h3 className="font-semibold mb-4">Profile &amp; Workspace</h3>
              <div className="space-y-4">
                <div>
                  <label htmlFor="settings-display-name" className="text-sm text-muted-foreground">Display Name</label>
                  <Input
                    id="settings-display-name"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Your name or handle"
                    className="mt-1"
                  />
                </div>
                <div>
                  <label htmlFor="settings-email" className="text-sm text-muted-foreground">Account Email</label>
                  <Input
                    id="settings-email"
                    value={userEmail || (authStatus === "authenticated" ? "Workspace account" : "Not signed in")}
                    readOnly
                    className="mt-1 opacity-80"
                  />
                </div>
                <div>
                  <label htmlFor="settings-org-name" className="text-sm text-muted-foreground">Organization</label>
                  <Input
                    id="settings-org-name"
                    value={orgName || (authStatus === "authenticated" ? "Organization name unavailable" : "Not signed in")}
                    readOnly
                    className="mt-1 opacity-80"
                  />
                </div>
              </div>
            </GlassCard>

            <GlassCard depth={2}>
              <h3 className="font-semibold mb-4">Appearance</h3>
              <div className="space-y-4">
                <div>
                  <label htmlFor="settings-theme" className="text-sm text-muted-foreground mb-2 block">Theme</label>
                  <select id="settings-theme" className="w-full px-3 py-2 rounded-md border border-border bg-background"
                    value={theme === "dark" ? "dark" : "light"} onChange={event => setTheme(event.target.value)}>
                    <option value="light">Light</option>
                    <option value="dark">Dark</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="settings-language" className="text-sm text-muted-foreground mb-2 block">Language</label>
                  <select id="settings-language" className="w-full px-3 py-2 rounded-md border border-border bg-background">
                    <option>English</option>
                  </select>
                </div>
              </div>
            </GlassCard>
          </TabsContent>

          {/* Execution Settings */}
          <TabsContent value="execution" className="space-y-6">
            <GlassCard depth={2}>
              <h3 className="font-semibold mb-4">Default Execution Parameters</h3>
              <div className="space-y-6">
                <div>
                  <div className="flex justify-between mb-2">
                    <label className="text-sm">Default Shots</label>
                    <span className="text-sm text-muted-foreground">{execution.defaultShots}</span>
                  </div>
                  <Slider
                    value={execution.defaultShots}
                    onValueChange={(v) => setExecution({ ...execution, defaultShots: v })}
                    min={1024}
                    max={32768}
                    step={1024}
                  />
                </div>
                <div>
                  <div className="flex justify-between mb-2">
                    <label className="text-sm">Parallel Jobs</label>
                    <span className="text-sm text-muted-foreground">{execution.parallelJobs}</span>
                  </div>
                  <Slider
                    value={execution.parallelJobs}
                    onValueChange={(v) => setExecution({ ...execution, parallelJobs: v })}
                    min={1}
                    max={16}
                    step={1}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm">Auto-Optimize Circuits</div>
                    <div className="text-xs text-muted-foreground">Automatically reduce circuit depth</div>
                  </div>
                  <Switch
                    checked={execution.autoOptimize}
                    onCheckedChange={(v) => setExecution({ ...execution, autoOptimize: v })}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm">Cache Results</div>
                    <div className="text-xs text-muted-foreground">Store execution results locally</div>
                  </div>
                  <Switch
                    checked={execution.cacheResults}
                    onCheckedChange={(v) => setExecution({ ...execution, cacheResults: v })}
                  />
                </div>
              </div>
            </GlassCard>

            <GlassCard depth={2}>
              <h3 className="font-semibold mb-4">Evolution Defaults</h3>
              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-sm text-muted-foreground">Default Generations</label>
                  <Input type="number" defaultValue="100" className="mt-1" />
                </div>
                <div>
                  <label className="text-sm text-muted-foreground">Mutation Rate</label>
                  <Input type="number" defaultValue="0.05" step="0.01" className="mt-1" />
                </div>
                <div>
                  <label className="text-sm text-muted-foreground">Crossover Rate</label>
                  <Input type="number" defaultValue="0.7" step="0.1" className="mt-1" />
                </div>
                <div>
                  <label className="text-sm text-muted-foreground">Population Size</label>
                  <Input type="number" defaultValue="50" className="mt-1" />
                </div>
              </div>
            </GlassCard>
          </TabsContent>

          {/* Notifications */}
          <TabsContent value="notifications" className="space-y-6">
            <GlassCard depth={2}>
              <h3 className="font-semibold mb-4">Email Notifications</h3>
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm">Evolution Complete</div>
                    <div className="text-xs text-muted-foreground">Get notified when evolution finishes</div>
                  </div>
                  <Switch
                    checked={notifications.evolutionComplete}
                    onCheckedChange={(v) => setNotifications({ ...notifications, evolutionComplete: v })}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm">Error Alerts</div>
                    <div className="text-xs text-muted-foreground">Receive alerts for execution errors</div>
                  </div>
                  <Switch
                    checked={notifications.errorAlerts}
                    onCheckedChange={(v) => setNotifications({ ...notifications, errorAlerts: v })}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm">Product Updates</div>
                    <div className="text-xs text-muted-foreground">New features and improvements</div>
                  </div>
                  <Switch
                    checked={notifications.updates}
                    onCheckedChange={(v) => setNotifications({ ...notifications, updates: v })}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm">Newsletter</div>
                    <div className="text-xs text-muted-foreground">Monthly DNA-Lang community updates</div>
                  </div>
                  <Switch
                    checked={notifications.newsletter}
                    onCheckedChange={(v) => setNotifications({ ...notifications, newsletter: v })}
                  />
                </div>
              </div>
            </GlassCard>
          </TabsContent>

          {/* Security */}
          <TabsContent value="security" className="space-y-6">
            {!native && <>
            <GlassCard depth={2}>
              <h3 className="font-semibold mb-4">API Keys</h3>
              <div className="space-y-4">
                <div className="flex items-center justify-between p-3 bg-muted/30 rounded-lg">
                  <div className="flex items-center gap-3">
                    <Key className="h-4 w-4 text-primary" />
                    <div>
                      <div className="text-sm font-medium">Personal Access Token</div>
                      <div className="text-xs text-muted-foreground">Created 30 days ago</div>
                    </div>
                  </div>
                  <Button variant="outline" size="sm">
                    Regenerate
                  </Button>
                </div>
                <Button variant="outline" className="gap-2 bg-transparent">
                  <Key className="h-4 w-4" />
                  Create New API Key
                </Button>
              </div>
            </GlassCard>

            <GlassCard depth={2}>
              <h3 className="font-semibold mb-4">Two-Factor Authentication</h3>
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-sm">Enable 2FA</div>
                  <div className="text-xs text-muted-foreground">Add an extra layer of security</div>
                </div>
                <Switch />
              </div>
            </GlassCard>

            </>}
            <GlassCard depth={2}>
              <h3 className="font-semibold mb-4">Sessions</h3>
              <div className="space-y-2">
                <div className="flex items-center justify-between p-3 bg-muted/30 rounded-lg">
                  <div className="flex items-center gap-3">
                    <Globe className="h-4 w-4 text-secondary" />
                    <div>
                      <div className="text-sm">Current Session</div>
                      <div className="text-xs text-muted-foreground">{native ? "Neon Auth" : "Previous account"}</div>
                    </div>
                  </div>
                  <Badge className="bg-secondary/20 text-secondary">{authStatus === "authenticated" ? "Active" : authStatus === "checking" ? "Checking" : "Signed out"}</Badge>
                </div>
              </div>
            </GlassCard>
          </TabsContent>

          {/* Connected Accounts & Organization Quotas */}
          <TabsContent value="accounts" className="space-y-6">
            <GlassCard depth={2}>
              <h3 className="font-semibold mb-2">Connected OAuth Accounts (GitHub &amp; Zenodo)</h3>
              <p className="text-xs text-muted-foreground mb-4">
                Bind your organization&apos;s GitHub and Zenodo OAuth tokens into the AES-256-GCM tenant vault so Research Radar and Quantum Agent Lab Copilot use authenticated API quotas.
              </p>
              <div className="space-y-4">
                <div>
                  <label className="text-xs font-mono text-muted-foreground" htmlFor="settings-org-id">
                    Organization UUID
                  </label>
                  <Input
                    id="settings-org-id"
                    readOnly={native}
                    value={orgId}
                    onChange={(e) => setOrgId(e.target.value)}
                    placeholder="00000000-0000-4000-8000-000000000000"
                    className="mt-1 font-mono text-xs"
                  />
                </div>
                <div className="flex flex-wrap gap-3">
                  <a
                    href={
                      orgId.trim()
                        ? `/api/osiris/oauth/github/start?orgId=${encodeURIComponent(orgId.trim())}`
                        : "/ide-platform/integrations"
                    }
                  >
                    <Button variant="outline" className="gap-2 bg-transparent">
                      <GitBranch className="h-4 w-4" />
                      Connect GitHub Account
                    </Button>
                  </a>
                  <a
                    href={
                      orgId.trim()
                        ? `/api/osiris/oauth/zenodo/start?orgId=${encodeURIComponent(orgId.trim())}`
                        : "/ide-platform/integrations"
                    }
                  >
                    <Button variant="outline" className="gap-2 bg-transparent">
                      <BookOpen className="h-4 w-4 text-cyan-400" />
                      Connect Zenodo Account
                    </Button>
                  </a>
                  <Link href="/ide-platform/integrations">
                    <Button variant="ghost" className="gap-2">
                      <Plug className="h-4 w-4" />
                      Open Full BYOK Vault
                    </Button>
                  </Link>
                </div>
              </div>
            </GlassCard>

            <GlassCard depth={2}>
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <BarChart3 className="h-4 w-4 text-primary" />
                  <h3 className="font-semibold">Monthly Organization Quotas</h3>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={loadingUsage}
                  onClick={() => {
                    void loadUsage()
                  }}
                >
                  {loadingUsage ? "Loading..." : "Load Live Usage"}
                </Button>
              </div>
              {usageError && <p className="text-xs text-destructive mb-3">{usageError}</p>}
              {usage ? (
                <div className="space-y-4 text-sm">
                  <div className="flex items-center justify-between text-xs text-muted-foreground font-mono">
                    <span>{usage.orgName} ({usage.planTier})</span>
                    <span>Period: {usage.periodMonth}</span>
                  </div>
                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <span>Quantum Shots Used</span>
                      <span className="font-mono">
                        {usage.usage.shotsUsed.toLocaleString()} / {usage.quotas.monthlyShotQuota.toLocaleString()}
                      </span>
                    </div>
                    <div className="h-2 bg-muted rounded-full overflow-hidden">
                      <div
                        className="h-full bg-primary"
                        style={{
                          width: `${Math.min(100, Math.round((usage.usage.shotsUsed / Math.max(1, usage.quotas.monthlyShotQuota)) * 100))}%`,
                        }}
                      />
                    </div>
                  </div>
                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <span>Copilot Tokens Used</span>
                      <span className="font-mono">
                        {usage.usage.tokensUsed.toLocaleString()} / {usage.quotas.monthlyTokenQuota.toLocaleString()}
                      </span>
                    </div>
                    <div className="h-2 bg-muted rounded-full overflow-hidden">
                      <div
                        className="h-full bg-secondary"
                        style={{
                          width: `${Math.min(100, Math.round((usage.usage.tokensUsed / Math.max(1, usage.quotas.monthlyTokenQuota)) * 100))}%`,
                        }}
                      />
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Enter your Organization UUID and click Load Live Usage to inspect monthly shot and Copilot token consumption from the atomic quota ledger.
                </p>
              )}

              {native ? (
                <p className="mt-4 text-xs text-muted-foreground">Plan changes are unavailable for Neon workspaces.</p>
              ) : <div className="mt-4 border-t border-border pt-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-medium">Plan Upgrades (Stripe Billing)</div>
                    <div className="text-xs text-muted-foreground">
                      Pro: 500k shots / 5M tokens · Enterprise: 5M shots / 50M tokens
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={billingBusy}
                      onClick={() => {
                        void startUpgradeCheckout("pro")
                      }}
                    >
                      Upgrade Pro ($49/mo)
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={billingBusy}
                      onClick={() => {
                        void startUpgradeCheckout("enterprise")
                      }}
                    >
                      Upgrade Enterprise ($299/mo)
                    </Button>
                  </div>
                </div>
                {billingMsg && <p className="text-xs text-amber-400">{billingMsg}</p>}
              </div>}
            </GlassCard>

            <GlassCard depth={2}>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div>
                  <h3 className="font-semibold">Enterprise SSO / SAML &amp; Data Retention</h3>
                  <p className="text-xs text-muted-foreground">
                    Configure organization SAML 2.0 / OIDC IdP metadata and compliance retention windows (owner/admin
                    role required).
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={govBusy}
                  onClick={() => {
                    void loadGovernance()
                  }}
                >
                  Load Policy
                </Button>
              </div>
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm">Enforce SSO for Organization Members</div>
                    <div className="text-xs text-muted-foreground">
                      Require corporate IdP authentication before accessing workspace sessions.
                      {native && " Enabling SSO blocks email-code access. Verify your identity provider before saving."}
                    </div>
                  </div>
                  <Switch checked={ssoEnforced} onCheckedChange={setSsoEnforced} />
                </div>
                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs text-muted-foreground" htmlFor="sso-domain">
                      Corporate SSO Domain
                    </label>
                    <Input
                      id="sso-domain"
                      value={ssoDomain}
                      onChange={(e) => setSsoDomain(e.target.value)}
                      placeholder="corp.example.com"
                      className="mt-1 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground" htmlFor="retention-days">
                      Audit &amp; Run Retention (30–3650 days)
                    </label>
                    <Input
                      id="retention-days"
                      type="number"
                      min={30}
                      max={3650}
                      value={retentionDays}
                      onChange={(e) => setRetentionDays(Number(e.target.value) || 365)}
                      className="mt-1 font-mono text-xs"
                    />
                  </div>
                </div>
                <div>
                  <label className="text-xs text-muted-foreground" htmlFor="sso-metadata-url">
                    SAML / OIDC IdP Metadata URL (HTTPS only)
                  </label>
                  <Input
                    id="sso-metadata-url"
                    value={ssoMetadataUrl}
                    onChange={(e) => setSsoMetadataUrl(e.target.value)}
                    placeholder="https://idp.example.com/app/saml/metadata"
                    className="mt-1 font-mono text-xs"
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <Button
                    size="sm"
                    disabled={govBusy}
                    onClick={() => {
                      void saveGovernance()
                    }}
                  >
                    {govBusy ? "Saving..." : "Save Governance Policy"}
                  </Button>
                  {govMsg && <span className="text-xs text-cyan-300 font-mono">{govMsg}</span>}
                </div>
              </div>
            </GlassCard>

            <GlassCard depth={2}>
              <h3 className="font-semibold mb-2">Organization Audit Log Export (CSV / JSON)</h3>
              {native ? <p className="text-xs text-muted-foreground mb-3">
                Export CLI runs, vault metadata and audit events with a SHA-256 digest and an HMAC signature when configured.
                Legacy dispositions, verification records and Zenodo deposits are excluded.
              </p> : <p className="text-xs text-muted-foreground mb-3">
                Export tamper-evident RLS-scoped CLI runs, governance dispositions, independent verifier records, Zenodo
                depositions, and vault metadata (never secret ciphertexts) signed with{" "}
                <code>X-OSIRIS-Export-SHA256</code> and <code>X-OSIRIS-Export-Signature</code>.
              </p>}
              <div className="grid sm:grid-cols-2 gap-3 mb-3">
                <div>
                  <label className="text-xs text-muted-foreground" htmlFor="audit-from">
                    From Date (ISO-8601, optional)
                  </label>
                  <Input
                    id="audit-from"
                    value={auditFrom}
                    onChange={(e) => setAuditFrom(e.target.value)}
                    placeholder="2026-11-01T00:00:00Z"
                    className="mt-1 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="text-xs text-muted-foreground" htmlFor="audit-to">
                    To Date (ISO-8601, optional)
                  </label>
                  <Input
                    id="audit-to"
                    value={auditTo}
                    onChange={(e) => setAuditTo(e.target.value)}
                    placeholder="2026-11-30T23:59:59Z"
                    className="mt-1 font-mono text-xs"
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <a
                  href={signedAuditUrl("csv")}
                  className={!orgId.trim() ? "pointer-events-none opacity-50" : ""}
                >
                  <Button variant="outline" size="sm" className="gap-1.5 bg-transparent">
                    <Download className="h-3.5 w-3.5" />
                    Export CSV
                  </Button>
                </a>
                <a
                  href={signedAuditUrl("json")}
                  className={!orgId.trim() ? "pointer-events-none opacity-50" : ""}
                >
                  <Button variant="outline" size="sm" className="gap-1.5 bg-transparent">
                    <Download className="h-3.5 w-3.5" />
                    Export JSON
                  </Button>
                </a>
              </div>
            </GlassCard>

            {native ? (
              <details className="space-y-4">
                <summary className="cursor-pointer">Previous account webhooks and plugins</summary>
                <p className="text-sm text-muted-foreground">
                  These tools use your previous account and its organization permissions.{" "}
                  <Link href="/auth?next=%2Fide-platform%2Fsettings" prefetch={false} className="underline">
                    Sign in to your previous account
                  </Link>
                </p>
                <OsirisWebhooksAndPlugins orgId={orgId} />
              </details>
            ) : <OsirisWebhooksAndPlugins orgId={orgId} />}
          </TabsContent>

          {/* Data */}
          <TabsContent value="data" className="space-y-6">
            {native ? <GlassCard depth={2} className="space-y-3">
              <h3 className="font-semibold">Workspace data</h3>
              <p className="text-sm text-muted-foreground">
                Open a saved circuit in the Workbench and use View / Export to download a replication capsule.
                Organization administrators can export audit records from Accounts &amp; Quotas.
              </p>
              <Link href="/" className="inline-block text-sm font-medium text-primary underline">Open Workbench</Link>
            </GlassCard> : <>
            <GlassCard depth={2}>
              <h3 className="font-semibold mb-4">Storage Usage</h3>
              <div className="space-y-4">
                <div>
                  <div className="flex justify-between text-sm mb-2">
                    <span>Used</span>
                    <span>2.4 GB / 10 GB</span>
                  </div>
                  <div className="h-2 bg-muted rounded-full overflow-hidden">
                    <div className="h-full w-[24%] bg-primary" />
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-4 text-center">
                  <div className="p-3 bg-muted/30 rounded-lg">
                    <div className="text-lg font-bold">1.2 GB</div>
                    <div className="text-xs text-muted-foreground">Organisms</div>
                  </div>
                  <div className="p-3 bg-muted/30 rounded-lg">
                    <div className="text-lg font-bold">0.8 GB</div>
                    <div className="text-xs text-muted-foreground">Results</div>
                  </div>
                  <div className="p-3 bg-muted/30 rounded-lg">
                    <div className="text-lg font-bold">0.4 GB</div>
                    <div className="text-xs text-muted-foreground">Cache</div>
                  </div>
                </div>
              </div>
            </GlassCard>

            <GlassCard depth={2}>
              <h3 className="font-semibold mb-4">Export Data</h3>
              <p className="text-sm text-muted-foreground mb-4">
                Download all your organisms, results, and configurations.
              </p>
              <Button variant="outline" className="gap-2 bg-transparent">
                <Download className="h-4 w-4" />
                Export All Data
              </Button>
            </GlassCard>

            <GlassCard depth={2} className="border-destructive/30">
              <h3 className="font-semibold mb-4 text-destructive">Danger Zone</h3>
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm">Clear Cache</div>
                    <div className="text-xs text-muted-foreground">Remove all cached execution results</div>
                  </div>
                  <Button variant="outline" size="sm">
                    Clear
                  </Button>
                </div>
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm">Delete Account</div>
                    <div className="text-xs text-muted-foreground">Permanently delete your account and data</div>
                  </div>
                  <Button variant="destructive" size="sm" className="gap-1">
                    <Trash2 className="h-3 w-3" />
                    Delete
                  </Button>
                </div>
              </div>
            </GlassCard>
            </>}
          </TabsContent>
        </Tabs>
      </div>
    </div>
  )
}

export default function SettingsPage() {
  return (
    <Suspense fallback={null}>
      <SettingsContent />
    </Suspense>
  )
}
