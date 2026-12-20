"use client"

import { useCallback, useEffect, useState } from "react"
import { RefreshCw, Shield } from "lucide-react"
import { runGovernedCommand } from "@/lib/osiris/terminal-client"
import { chainLine, summariseReceipts, summariseStatus, type ReceiptsSummary, type ServiceSummary } from "@/lib/osiris/service-state"

const STATUS_ROUTE = "/api/osiris/workbench/status"

/**
 * What the local OSIRIS service reports: its identity, whether GitHub writes are possible
 * through it, and its two receipt chains. Every value comes from the service. When it is not
 * connected the panel says so and shows nothing else.
 */
export function OsirisServiceState({ className = "" }: { className?: string }) {
  const [service, setService] = useState<ServiceSummary | null>(null)
  const [receipts, setReceipts] = useState<ReceiptsSummary | null>(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    let summary: ServiceSummary
    try {
      const response = await fetch(STATUS_ROUTE, { cache: "no-store" })
      summary = summariseStatus(response.ok, await response.json().catch(() => null))
    } catch {
      summary = { connected: false, reason: "Cannot reach the local Next.js server." }
    }
    let chains: ReceiptsSummary | null = null
    if (summary.connected) {
      const reply = await runGovernedCommand("receipts")
      chains = reply.ok ? summariseReceipts(reply.result) : null
    }
    setService(summary)
    setReceipts(chains)
    setLoading(false)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <section className={`rounded-xl border border-border p-4 text-left ${className}`} aria-label="Quantum Agent Lab service state">
      <div className="flex items-center gap-2">
        <Shield className="h-4 w-4 shrink-0 text-primary" />
        <h3 className="text-sm font-semibold whitespace-nowrap">Quantum Agent Lab service</h3>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          aria-label="Refresh Quantum Agent Lab service state"
          className="ml-auto text-muted-foreground hover:text-foreground disabled:opacity-40"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>
      <p className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground mt-1 mb-3">As the service reports it</p>

      {service === null ? (
        <p className="text-xs text-muted-foreground" data-osiris-service="checking">
          Checking the local Quantum Agent Lab service...
        </p>
      ) : !service.connected ? (
        <p className="text-xs text-muted-foreground" data-osiris-service="disconnected">
          Not connected. {service.reason} Nothing is shown.
        </p>
      ) : (
        <div className="space-y-1 text-xs font-mono" data-osiris-service="connected">
          <p>
            <span className="text-emerald-400">CONNECTED</span>{" "}
            <span className="text-muted-foreground">
              {service.service} · API {service.apiVersion}
            </span>
          </p>
          <p className={service.githubWritesViaApi ? "text-destructive" : "text-muted-foreground"}>
            GitHub writes through this API: {service.githubWritesViaApi ? "ENABLED" : "disabled"}
          </p>
          {receipts === null ? (
            <p className="text-muted-foreground">Receipts: not available.</p>
          ) : (
            <>
              {receipts.chains.map((chain) => (
                <p key={chain.name} className={chain.chainValid === false ? "text-destructive" : "text-muted-foreground"}>
                  {chainLine(chain)}
                </p>
              ))}
              {receipts.latest.length > 0 && (
                <div className="pt-2">
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Latest receipts</p>
                  {receipts.latest.map((receipt) => (
                    <p key={receipt.hash} className="flex flex-wrap gap-x-2 text-[10px] text-muted-foreground">
                      <span>{receipt.ts}</span>
                      <span>{receipt.kind}</span>
                      <span>{receipt.hash.slice(0, 16)}...</span>
                    </p>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  )
}
