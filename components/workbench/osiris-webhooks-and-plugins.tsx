"use client"

import { useCallback, useState } from "react"
import { Bell, Cpu, Play, Plus, Trash2, Webhook } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { GlassCard } from "@/components/ui/glass-card"
import { Input } from "@/components/ui/input"
import { PLUGIN_KINDS, PLUGIN_RUNTIMES } from "@/lib/osiris/plugins"
import { WEBHOOK_EVENT_TYPES, type WebhookEventType } from "@/lib/osiris/tenant-webhooks"

interface WebhookRow {
  id: string
  label: string
  target_url: string
  secret_fingerprint: string
  events: string[]
  active: boolean
}

interface DeliveryRow {
  id: string
  webhook_id: string
  event_type: string
  http_status: number | null
  status: string
  payload_sha256: string
  created_at: string
}

interface PluginRow {
  id: string
  slug: string
  name: string
  version: string
  kind: string
  runtime: string
  sha256_digest: string
  cpu_limit_ms: number
  memory_limit_mb: number
  enabled: boolean
}

export function OsirisWebhooksAndPlugins({ orgId }: { orgId: string }) {
  const [webhooks, setWebhooks] = useState<WebhookRow[]>([])
  const [deliveries, setDeliveries] = useState<DeliveryRow[]>([])
  const [plugins, setPlugins] = useState<PluginRow[]>([])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [oneTimeSecret, setOneTimeSecret] = useState<string | null>(null)

  // Webhook form state
  const [whLabel, setWhLabel] = useState("")
  const [whUrl, setWhUrl] = useState("")
  const [whEvents, setWhEvents] = useState<WebhookEventType[]>(["cli_run.completed", "disposition.verified"])

  // Plugin form state
  const [plSlug, setPlSlug] = useState("")
  const [plName, setPlName] = useState("")
  const [plVersion, setPlVersion] = useState("1.0.0")
  const [plKind, setPlKind] = useState<(typeof PLUGIN_KINDS)[number]>("qec_decoder")
  const [plRuntime, setPlRuntime] = useState<(typeof PLUGIN_RUNTIMES)[number]>("wasm")
  const [plUrl, setPlUrl] = useState("")
  const [plDigest, setPlDigest] = useState("")

  const trimmedOrg = orgId.trim()

  const loadAll = useCallback(async () => {
    if (!trimmedOrg) {
      setMsg("Enter your Organization UUID above to load webhooks and plugins.")
      return
    }
    setBusy(true)
    setMsg(null)
    try {
      const [whRes, plRes] = await Promise.all([
        fetch(`/api/osiris/webhooks?orgId=${encodeURIComponent(trimmedOrg)}`, { cache: "no-store" }),
        fetch(`/api/osiris/plugins?orgId=${encodeURIComponent(trimmedOrg)}`, { cache: "no-store" }),
      ])
      const whData = (await whRes.json().catch(() => null)) as {
        ok?: boolean
        webhooks?: WebhookRow[]
        deliveries?: DeliveryRow[]
        error?: string
      } | null
      const plData = (await plRes.json().catch(() => null)) as {
        ok?: boolean
        plugins?: PluginRow[]
        error?: string
      } | null

      if (whRes.ok && whData?.ok) {
        setWebhooks(whData.webhooks ?? [])
        setDeliveries(whData.deliveries ?? [])
      } else if (whData?.error) {
        setMsg(whData.error)
      }
      if (plRes.ok && plData?.ok) {
        setPlugins(plData.plugins ?? [])
      }
    } finally {
      setBusy(false)
    }
  }, [trimmedOrg])

  const createWebhook = async () => {
    if (!trimmedOrg) return
    setBusy(true)
    setMsg(null)
    setOneTimeSecret(null)
    try {
      const res = await fetch("/api/osiris/webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          orgId: trimmedOrg,
          label: whLabel.trim(),
          targetUrl: whUrl.trim(),
          events: whEvents,
        }),
      })
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean
        error?: string
        signingSecretOnce?: string
      } | null
      if (!res.ok || !data?.ok) {
        setMsg(data?.error ?? `Webhook creation failed (${res.status})`)
        return
      }
      setWhLabel("")
      setWhUrl("")
      setOneTimeSecret(data.signingSecretOnce ?? null)
      setMsg("Created HMAC-SHA256 webhook.")
      void loadAll()
    } finally {
      setBusy(false)
    }
  }

  const testWebhook = async (webhookId: string) => {
    if (!trimmedOrg) return
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch("/api/osiris/webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ action: "test", orgId: trimmedOrg, webhookId }),
      })
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean
        error?: string
        delivery?: DeliveryRow
      } | null
      if (!res.ok || !data?.ok) {
        setMsg(data?.error ?? `Test delivery failed (${res.status})`)
        return
      }
      setMsg(`Test delivery: ${data.delivery?.status ?? "recorded"} (HTTP ${data.delivery?.http_status ?? "n/a"})`)
      void loadAll()
    } finally {
      setBusy(false)
    }
  }

  const deleteWebhook = async (id: string) => {
    if (!trimmedOrg) return
    await fetch(`/api/osiris/webhooks?orgId=${encodeURIComponent(trimmedOrg)}&id=${encodeURIComponent(id)}`, {
      method: "DELETE",
      cache: "no-store",
    })
    void loadAll()
  }

  const registerPlugin = async () => {
    if (!trimmedOrg) return
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch("/api/osiris/plugins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          orgId: trimmedOrg,
          slug: plSlug.trim().toLowerCase(),
          name: plName.trim(),
          version: plVersion.trim(),
          kind: plKind,
          runtime: plRuntime,
          manifestUrl: plUrl.trim(),
          sha256Digest: plDigest.trim().toLowerCase(),
          allowNetwork: false,
        }),
      })
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null
      if (!res.ok || !data?.ok) {
        setMsg(data?.error ?? `Plugin registration failed (${res.status})`)
        return
      }
      setPlSlug("")
      setPlName("")
      setPlUrl("")
      setPlDigest("")
      setMsg("Registered zero-network sandboxed plugin.")
      void loadAll()
    } finally {
      setBusy(false)
    }
  }

  const deletePlugin = async (id: string) => {
    if (!trimmedOrg) return
    await fetch(`/api/osiris/plugins?orgId=${encodeURIComponent(trimmedOrg)}&id=${encodeURIComponent(id)}`, {
      method: "DELETE",
      cache: "no-store",
    })
    void loadAll()
  }

  return (
    <div className="space-y-6">
      <GlassCard depth={2} className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Webhook className="h-4 w-4 text-cyan-400" />
            <h3 className="font-semibold">HMAC-Signed Tenant Webhooks &amp; Event Bus</h3>
          </div>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void loadAll()}>
            Load Webhooks &amp; Plugins
          </Button>
        </div>

        <p className="text-xs text-muted-foreground">
          Subscribe external CI/CD pipelines to signed <code>X-OSIRIS-Signature</code> events (public HTTPS endpoints
          only; SSRF &amp; loopback blocked).
        </p>

        {msg && <p className="text-xs font-mono text-cyan-300">{msg}</p>}
        {oneTimeSecret && (
          <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs font-mono text-amber-200 break-all">
            One-time HMAC signing secret (copy now): {oneTimeSecret}
          </div>
        )}

        <div className="grid sm:grid-cols-2 gap-3">
          <Input placeholder="Webhook Label (e.g. GitHub Actions)" value={whLabel} onChange={(e) => setWhLabel(e.target.value)} />
          <Input
            placeholder="https://hooks.example.com/osiris"
            value={whUrl}
            onChange={(e) => setWhUrl(e.target.value)}
            className="font-mono text-xs"
          />
        </div>

        <div className="flex flex-wrap gap-1.5">
          {WEBHOOK_EVENT_TYPES.map((ev) => {
            const checked = whEvents.includes(ev)
            return (
              <button
                key={ev}
                type="button"
                onClick={() =>
                  setWhEvents((prev) =>
                    prev.includes(ev) ? (prev.length > 1 ? prev.filter((x) => x !== ev) : prev) : [...prev, ev],
                  )
                }
                className={`rounded border px-2 py-0.5 font-mono text-[11px] ${
                  checked
                    ? "border-cyan-500/60 bg-cyan-500/20 text-cyan-200"
                    : "border-border text-muted-foreground"
                }`}
              >
                <Bell className="inline h-3 w-3 mr-1" />
                {ev}
              </button>
            )
          })}
        </div>

        <Button size="sm" disabled={busy || !trimmedOrg || !whLabel.trim() || !whUrl.trim()} onClick={() => void createWebhook()}>
          <Plus className="h-3.5 w-3.5 mr-1" /> Add Signed Webhook
        </Button>

        {webhooks.length > 0 && (
          <ul className="space-y-2 border-t border-border pt-3">
            {webhooks.map((hook) => (
              <li
                key={hook.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-muted/20 p-2.5 text-xs"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="font-medium">{hook.label}</div>
                  <div className="font-mono text-[11px] text-muted-foreground break-all">
                    {hook.target_url} · key:{hook.secret_fingerprint}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button size="sm" variant="outline" className="h-7 text-xs gap-1" onClick={() => void testWebhook(hook.id)}>
                    <Play className="h-3 w-3" /> Test
                  </Button>
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-destructive" onClick={() => void deleteWebhook(hook.id)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {deliveries.length > 0 && (
          <div className="border-t border-border pt-3 space-y-1.5">
            <div className="text-[11px] font-mono uppercase text-muted-foreground">Recent Deliveries</div>
            <div className="space-y-1 max-h-40 overflow-auto">
              {deliveries.slice(0, 10).map((d) => (
                <div key={d.id} className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
                  <Badge variant="outline" className="text-[10px]">
                    {d.status} ({d.http_status ?? "err"})
                  </Badge>
                  <span>{d.event_type}</span>
                  <span>sha256:{d.payload_sha256.slice(0, 10)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </GlassCard>

      <GlassCard depth={2} className="space-y-4">
        <div className="flex items-center gap-2">
          <Cpu className="h-4 w-4 text-emerald-400" />
          <h3 className="font-semibold">Custom Decoder &amp; Transpiler Plugin Registry</h3>
          <Badge variant="outline" className="font-mono text-[10px]">
            Zero-Network Sandbox (`allow_network=false`)
          </Badge>
        </div>

        <div className="grid sm:grid-cols-3 gap-3">
          <Input placeholder="slug (e.g. bp-osd-decoder)" value={plSlug} onChange={(e) => setPlSlug(e.target.value)} className="font-mono text-xs" />
          <Input placeholder="Display Name" value={plName} onChange={(e) => setPlName(e.target.value)} />
          <Input placeholder="1.0.0" value={plVersion} onChange={(e) => setPlVersion(e.target.value)} className="font-mono text-xs" />
        </div>

        <div className="grid sm:grid-cols-3 gap-3">
          <select
            value={plKind}
            onChange={(e) => setPlKind(e.target.value as (typeof PLUGIN_KINDS)[number])}
            className="rounded-md border border-border bg-background px-3 py-2 text-xs"
          >
            {PLUGIN_KINDS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
          <select
            value={plRuntime}
            onChange={(e) => setPlRuntime(e.target.value as (typeof PLUGIN_RUNTIMES)[number])}
            className="rounded-md border border-border bg-background px-3 py-2 text-xs"
          >
            {PLUGIN_RUNTIMES.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
          <Input
            placeholder="HTTPS manifest URL"
            value={plUrl}
            onChange={(e) => setPlUrl(e.target.value)}
            className="font-mono text-xs"
          />
        </div>

        <Input
          placeholder="64-hex SHA-256 artifact digest"
          value={plDigest}
          onChange={(e) => setPlDigest(e.target.value)}
          className="font-mono text-xs"
        />

        <Button
          size="sm"
          disabled={busy || !trimmedOrg || !plSlug.trim() || !plName.trim() || !plUrl.trim() || plDigest.trim().length !== 64}
          onClick={() => void registerPlugin()}
        >
          <Plus className="h-3.5 w-3.5 mr-1" /> Register Sandboxed Plugin
        </Button>

        {plugins.length > 0 && (
          <ul className="space-y-2 border-t border-border pt-3">
            {plugins.map((pl) => (
              <li
                key={pl.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-muted/20 p-2.5 text-xs font-mono"
              >
                <div>
                  <span className="font-semibold text-foreground">
                    {pl.slug}@{pl.version}
                  </span>{" "}
                  · {pl.kind} ({pl.runtime}) · sha256:{pl.sha256_digest.slice(0, 12)} · {pl.cpu_limit_ms}ms/{pl.memory_limit_mb}MB
                </div>
                <Button size="sm" variant="ghost" className="h-7 px-2 text-destructive" onClick={() => void deletePlugin(pl.id)}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </GlassCard>
    </div>
  )
}
