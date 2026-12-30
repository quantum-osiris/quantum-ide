"use client"

import type { ReactNode } from "react"
import { History } from "lucide-react"
import type { ProvenanceFact, ResultKind } from "@/lib/workbench/result-provenance"
import { HashValue } from "./hash-value"
import { ResultKindBadge } from "./result-kind"

/**
 * One line that always answers: which kind of result is this, and under which conditions was it made?
 * It describes the selected target tier, so a simulator label is never shown beside a dry run or a staged job.
 */
export function RunStatus({ kind, kindText, facts, stale, outputSha256, receiptSha256, runCount, onOpenReceipt, onOpenRuns, children }: {
  kind: ResultKind
  kindText?: string
  facts: readonly ProvenanceFact[]
  stale: boolean
  outputSha256?: string | null
  receiptSha256?: string | null
  runCount: number
  onOpenReceipt: () => void
  onOpenRuns: () => void
  /** The live status text. The workbench owns it. */
  children: ReactNode
}) {
  // The status text already names the backend, and the engine is in the results panel.
  const shown = facts.filter((fact) => fact.key !== "backend" && fact.key !== "engine")
  return (
    <div className="wb-run-status" data-testid="run-status" role="group" aria-label="Current result and its conditions">
      <ResultKindBadge kind={kind}>{kindText}</ResultKindBadge>
      <div className="wb-run-facts">
        <div className="wb-run-text">{children}</div>
        {stale && <div className="wb-run-stale"><strong data-testid="sim-stale-badge" className="text-accent">Stale · Run to refresh</strong></div>}
        {shown.map((fact) => (
          <div key={fact.key} data-fact={fact.key} data-state={fact.state} title={fact.note}>
            <span className="text-muted-foreground">{fact.label}</span> <strong>{fact.value}</strong>
          </div>
        ))}
        {outputSha256 && <div data-fact="result">
          <HashValue label="Result" value={outputSha256}
            title="Covers counts, shots, seed, noise and OpenQASM. An identical rerun gives the same value." />
        </div>}
        {receiptSha256 && <div data-fact="receipt">
          <button type="button" data-testid="telemetry-receipt-link" onClick={onOpenReceipt} className="hash-value"
            title={"RFC 8785 receipt, new for every run\n" + receiptSha256 + "\nClick to open"}
            aria-label={"Open RFC 8785 receipt, SHA-256 " + receiptSha256}>
            Receipt <code>{receiptSha256.slice(0, 8)}…</code>
          </button>
        </div>}
      </div>
      <button type="button" className="wb-run-history" data-testid="open-session-runs" onClick={onOpenRuns}>
        <History size={12} aria-hidden /> Runs{runCount > 0 && ` (${runCount})`}
      </button>
    </div>
  )
}
