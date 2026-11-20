"use client"

import { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Progress } from "@/components/ui/progress"
import { Activity, AlertTriangle, ArrowLeft, Atom, BarChart3, Clock, Cpu, HardDrive, RefreshCw, Server, Wifi } from "lucide-react"

interface HostPerformance {
  cpu: { cores: number; model: string | null; speed_mhz: number | null }
  memory: {
    total_bytes: number
    rss_bytes: number
    heap_used_bytes: number
    heap_total_bytes: number
    external_bytes: number
  }
  uptime_seconds: number
}

interface MetricHistory {
  timestamp: number
  value: number
}

interface Refusal {
  error_code: string
  message: string
}

const UNMEASURED = [
  "CPU utilization",
  "Network latency",
  "Bandwidth",
  "Packet loss",
  "Requests per second",
  "Inference latency",
  "Tokens per second",
  "Active qubits",
  "Gate fidelity",
  "Coherence",
  "Entanglement",
  "Service health",
]

function isHostPerformance(data: unknown): data is HostPerformance {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false
  const rec = data as Record<string, unknown>
  for (const key of ["quantum", "gate_fidelity", "coherence_time", "entanglement_pairs", "inference", "network"]) {
    if (key in rec) return false
  }
  const cpu = rec.cpu
  const memory = rec.memory
  if (!cpu || typeof cpu !== "object" || !memory || typeof memory !== "object") return false
  const c = cpu as Record<string, unknown>
  const m = memory as Record<string, unknown>
  return (
    typeof c.cores === "number" &&
    typeof m.total_bytes === "number" &&
    typeof m.rss_bytes === "number" &&
    typeof m.heap_used_bytes === "number" &&
    typeof m.heap_total_bytes === "number" &&
    typeof m.external_bytes === "number" &&
    typeof rec.uptime_seconds === "number"
  )
}

function refusalFrom(status: number, data: unknown): Refusal {
  const rec = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : null
  return {
    error_code: rec && typeof rec.error_code === "string" && rec.error_code ? rec.error_code : "BACKEND_REQUIRED",
    message:
      rec && typeof rec.message === "string" && rec.message
        ? rec.message
        : `Performance route returned HTTP ${status}.`,
  }
}

function formatBytes(bytes: number): string {
  const gib = bytes / (1024 * 1024 * 1024)
  if (gib >= 1) return `${gib.toFixed(2)} GiB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

function formatUptime(seconds: number): string {
  const whole = Math.floor(seconds)
  const days = Math.floor(whole / 86400)
  const hours = Math.floor((whole % 86400) / 3600)
  const mins = Math.floor((whole % 3600) / 60)
  return `${days}d ${hours}h ${mins}m`
}

export default function PerformanceDashboard() {
  const [host, setHost] = useState<HostPerformance | null>(null)
  const [refusal, setRefusal] = useState<Refusal | null>(null)
  const [memoryHistory, setMemoryHistory] = useState<MetricHistory[]>([])
  const [receivedAt, setReceivedAt] = useState<number | null>(null)
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [loading, setLoading] = useState(true)

  const fetchData = useCallback(async () => {
    try {
      const response = await fetch("/api/performance", { cache: "no-store" })
      let data: unknown = null
      try {
        data = await response.json()
      } catch {
        data = null
      }
      if (!response.ok) {
        setRefusal(refusalFrom(response.status, data))
        return
      }
      if (!isHostPerformance(data)) {
        setRefusal({
          error_code: "BACKEND_REQUIRED",
          message: "Performance response did not contain host measurements.",
        })
        return
      }
      setRefusal(null)
      setHost(data)
      setReceivedAt(Date.now())
      const total = data.memory.heap_total_bytes
      const pct = total > 0 ? (data.memory.heap_used_bytes / total) * 100 : 0
      const now = Date.now()
      setMemoryHistory((prev) => [...prev.slice(-29), { timestamp: now, value: pct }])
    } catch {
      setRefusal({ error_code: "BACKEND_REQUIRED", message: "Performance data could not be read." })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void fetchData()
    if (!autoRefresh) return
    const interval = setInterval(() => {
      void fetchData()
    }, 2000)
    return () => clearInterval(interval)
  }, [autoRefresh, fetchData])

  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center space-y-4">
          <RefreshCw className="h-8 w-8 animate-spin mx-auto text-primary" />
          <p className="text-muted-foreground">Loading performance data...</p>
        </div>
      </div>
    )
  }

  const heapPct =
    host && host.memory.heap_total_bytes > 0
      ? (host.memory.heap_used_bytes / host.memory.heap_total_bytes) * 100
      : null

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border bg-card/50 backdrop-blur sticky top-0 z-50">
        <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4">
              <Link href="/">
                <Button variant="ghost" size="sm" className="gap-2">
                  <ArrowLeft className="h-4 w-4" />
                  Back
                </Button>
              </Link>
              <div className="flex items-center gap-2">
                <BarChart3 className="h-5 w-5 text-primary" />
                <h1 className="text-lg font-semibold">Performance Monitor</h1>
              </div>
            </div>
            <div className="flex items-center gap-4">
              <Badge variant="outline">Host process</Badge>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setAutoRefresh(!autoRefresh)}
                className={autoRefresh ? "border-secondary text-secondary" : ""}
              >
                <RefreshCw className={`h-4 w-4 mr-2 ${autoRefresh ? "animate-spin" : ""}`} />
                {autoRefresh ? "Live" : "Paused"}
              </Button>
            </div>
          </div>
        </div>
      </header>

      <main className="max-w-[1400px] mx-auto px-4 sm:px-6 py-8">
        {refusal && (
          <Card className="p-4 mb-8 border-destructive/40">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-destructive mt-0.5" />
              <div>
                <p className="font-mono text-sm font-semibold">{refusal.error_code}</p>
                <p className="text-sm text-muted-foreground">{refusal.message}</p>
              </div>
            </div>
          </Card>
        )}

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
          <Card className="p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm text-muted-foreground">Process uptime</span>
              <Clock className="h-4 w-4 text-secondary" />
            </div>
            <div className="text-2xl font-bold font-mono">
              {host ? formatUptime(host.uptime_seconds) : "BACKEND_REQUIRED"}
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm text-muted-foreground">CPU cores</span>
              <Cpu className="h-4 w-4 text-primary" />
            </div>
            <div className="text-2xl font-bold font-mono">{host ? host.cpu.cores : "BACKEND_REQUIRED"}</div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm text-muted-foreground">CPU speed</span>
              <Activity className="h-4 w-4 text-accent" />
            </div>
            <div className="text-2xl font-bold font-mono">
              {host && host.cpu.speed_mhz !== null ? `${host.cpu.speed_mhz} MHz` : "BACKEND_REQUIRED"}
            </div>
          </Card>
          <Card className="p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm text-muted-foreground">Resident set</span>
              <HardDrive className="h-4 w-4 text-secondary" />
            </div>
            <div className="text-2xl font-bold font-mono">
              {host ? formatBytes(host.memory.rss_bytes) : "BACKEND_REQUIRED"}
            </div>
          </Card>
        </div>

        <div className="grid lg:grid-cols-3 gap-6 mb-8">
          <Card className="p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 rounded-lg bg-primary/10 text-primary">
                <Cpu className="h-5 w-5" />
              </div>
              <div>
                <h3 className="font-semibold">CPU</h3>
                <p className="text-xs text-muted-foreground">{host?.cpu.model ?? "BACKEND_REQUIRED"}</p>
              </div>
            </div>
            <p className="text-sm text-muted-foreground">
              Core count and clock come from <span className="font-mono">os.cpus</span>. Utilization is{" "}
              <span className="font-mono">BACKEND_REQUIRED</span>.
            </p>
          </Card>

          <Card className="p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 rounded-lg bg-secondary/10 text-secondary">
                <HardDrive className="h-5 w-5" />
              </div>
              <div>
                <h3 className="font-semibold">Memory</h3>
                <p className="text-xs text-muted-foreground">
                  {host
                    ? `${formatBytes(host.memory.heap_used_bytes)} heap / ${formatBytes(host.memory.total_bytes)} machine`
                    : "BACKEND_REQUIRED"}
                </p>
              </div>
              <span className="ml-auto text-2xl font-bold font-mono">
                {heapPct === null ? "—" : `${heapPct.toFixed(1)}%`}
              </span>
            </div>
            <Progress value={heapPct ?? 0} className="h-2 mb-4" />
            <div className="flex items-end gap-0.5 h-12">
              {memoryHistory.map((h, i) => (
                <div
                  key={`${h.timestamp}-${i}`}
                  className="flex-1 bg-secondary/30 rounded-t transition-all"
                  style={{ height: `${Math.max(2, Math.min(100, h.value))}%` }}
                />
              ))}
            </div>
            {host && (
              <p className="text-xs text-muted-foreground mt-3 font-mono">
                rss {formatBytes(host.memory.rss_bytes)} · external {formatBytes(host.memory.external_bytes)}
              </p>
            )}
          </Card>

          <Card className="p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 rounded-lg bg-accent/10 text-accent">
                <Wifi className="h-5 w-5" />
              </div>
              <div>
                <h3 className="font-semibold">Network</h3>
                <p className="text-xs text-muted-foreground">Not measured on this process</p>
              </div>
            </div>
            <Badge variant="outline" className="font-mono">
              BACKEND_REQUIRED
            </Badge>
          </Card>
        </div>

        <Card className="p-6 mb-8">
          <div className="flex items-center gap-3 mb-6">
            <div className="p-2 rounded-lg bg-primary/10 text-primary">
              <Atom className="h-5 w-5" />
            </div>
            <h3 className="font-semibold">Not measured on this host</h3>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {UNMEASURED.map((label) => (
              <div key={label} className="text-center p-4 bg-muted/50 rounded-lg">
                <div className="text-sm font-mono font-semibold">BACKEND_REQUIRED</div>
                <div className="text-sm text-muted-foreground mt-1">{label}</div>
              </div>
            ))}
          </div>
        </Card>

        <Card className="p-6">
          <div className="flex items-center gap-3 mb-4">
            <div className="p-2 rounded-lg bg-secondary/10 text-secondary">
              <Server className="h-5 w-5" />
            </div>
            <h3 className="font-semibold">Service health</h3>
          </div>
          <Badge variant="outline" className="font-mono">
            BACKEND_REQUIRED
          </Badge>
          <p className="text-sm text-muted-foreground mt-3">This process does not probe other services.</p>
        </Card>

        <div className="flex items-center justify-between mt-8 text-sm text-muted-foreground">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4" />
            Last host sample: {receivedAt ? new Date(receivedAt).toLocaleTimeString() : "none"}
          </div>
          <div className="flex items-center gap-4">
            <Link href="/archive/telemetry" className="hover:text-foreground transition-colors">
              CCCE Telemetry
            </Link>
            <Link href="/archive/ai-assistant" className="hover:text-foreground transition-colors">
              NC-LM Chat
            </Link>
          </div>
        </div>
      </main>
    </div>
  )
}
