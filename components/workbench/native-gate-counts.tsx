"use client"

import { useMemo } from "react"
import type { CompiledGate } from "@/lib/quantum/engine"
import { nativeSequence } from "@/lib/quantum/native-isa"
import type { RoutingPlacementMode } from "@/lib/quantum/routing"

export function NativeGateCounts({ gates, numQubits, mode = "greedy_snake" }: {
  gates: readonly CompiledGate[]
  numQubits: number
  mode?: RoutingPlacementMode
}) {
  const rows = useMemo(() => (["heron", "qccd"] as const).map(target => {
    const label = target === "heron" ? "Heron r2" : "QCCD"
    try {
      const { counts, depth, twoQ, swaps } = nativeSequence(gates, numQubits, target, mode)
      return { label, counts, depth, twoQ, swaps }
    } catch (error) {
      return { label, error: error instanceof Error ? error.message : "Unavailable" }
    }
  }), [gates, numQubits, mode])
  return <section className="min-w-0 rounded-lg border border-border bg-card p-2 text-xs text-foreground" data-testid="native-counts">
    <div className="mb-1 flex flex-wrap justify-between gap-1">
      <h4 className="font-semibold">Target-native gate counts</h4>
      <span className="text-muted-foreground">[SIM] Static schedule · {mode === "greedy_snake" ? "linear snake" : "degree-centered"}</span>
    </div>
    {rows.map(r => <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-border py-1" key={r.label}>
      <strong className="min-w-16">{r.label}</strong>
      {r.counts ? <>
        <span className="font-mono text-primary">{Object.entries(r.counts).map(([op, n]) => op + " ×" + n).join(" · ")}</span>
        <span className="text-muted-foreground">{r.twoQ} native 2Q · {r.swaps} routing SWAPs · depth {r.depth}</span>
      </> : <span>{r.error}</span>}
    </div>)}
    <p className="text-muted-foreground">All branches counted. Depth includes measurement and reset layers. QCCD uses direct ZZPhase gates.</p>
  </section>
}
