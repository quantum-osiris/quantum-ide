"use client"

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react"
import { X } from "lucide-react"
import type { QubitExpectation } from "@/lib/quantum/engine"
import { qubitSummary, resolveInspection, selectionAt, type InspectionModel, type Selection } from "@/lib/workbench/inspection"

const noop = () => {}
const empty = {
  lines: new Set<number>(), gateIndices: [] as number[], qubits: [] as number[],
  active: null as Selection | null, pinned: null as Selection | null,
  label: "", qubitLabel: (q: number) => "q[" + q + "]",
  hoverQubit: noop as (index: number | null) => void, selectQubit: noop as (index: number) => void,
  hoverGate: noop as (index: number | null) => void, selectGate: noop as (index: number) => void,
  hoverGene: noop as (name: string | null) => void, selectGene: noop as (name: string | null) => void,
  inspectLine: noop as (line: number | null, column?: number, pin?: boolean) => void, clear: noop,
}
const Inspection = createContext(empty)
export const useInspection = () => useContext(Inspection)

export function InspectionProvider({model, expectations, clearLens, children}: {
  model: InspectionModel, expectations: QubitExpectation[], clearLens: () => void, children: ReactNode
}) {
  const [source, setSource] = useState(model)
  const [pinned, setPinned] = useState<Selection | null>(null)
  const [hover, setHover] = useState<Selection | null>(null)
  if (source !== model) {
    setSource(model)
    setHover(null)
    setPinned(null)
  }
  const active = hover ?? pinned
  const matches = useMemo(() => resolveInspection(model, active), [model, active])
  const qubitLabel = useCallback((q: number) => qubitSummary(model.compiled, q, expectations), [model, expectations])
  const controls = useMemo(() => {
    function preview(next: Selection | null) {
      setHover(prev => same(prev, next) ? prev : next)
    }
    function select(next: Selection | null) {
      if (next?.kind !== "gene") clearLens()
      setHover(null)
      setPinned(prev => same(prev, next) ? null : next)
    }
    return {
      hoverQubit: (index: number | null) => preview(index === null ? null : { kind: "qubit", index }),
      selectQubit: (index: number) => select({kind:"qubit", index}),
      hoverGate: (index: number | null) => preview(index === null ? null : {kind:"gate", index}),
      selectGate: (index: number) => select({kind:"gate", index}),
      hoverGene: (name: string | null) => preview(name ? {kind:"gene", name} : null),
      selectGene: (name: string | null) => select(name ? {kind:"gene", name} : null),
      inspectLine: (line: number | null, column?: number, pin?: boolean) => {
        const next = line === null ? null : selectionAt(model, line, column)
        if (pin) select(next)
        else preview(next)
      },
      clear: () => select(null),
    }
  }, [model, clearLens])
  const name = active?.kind === "gene" ? active.name : active?.kind === "call" ? model.calls[active.index]?.text
    : active?.kind === "gate" ? model.compiled.gates[active.index]?.op.toUpperCase() : "Source"
  const label = !active ? "" : active.kind === "qubit" ? qubitLabel(active.index)
    : `${name} · ${matches.gateIndices.length} ops · q[${matches.qubits.join(", ")}]`
  return <Inspection.Provider value={{...matches, ...controls, label, active, pinned, qubitLabel}}>
    {children}
  </Inspection.Provider>
}

function same(a: Selection | null, b: Selection | null) {
  if (!a || !b) return a === b
  return a.kind === "gene" ? b.kind === "gene" && a.name === b.name : a.kind === b.kind && a.index === b.index
}

export function InspectionReadout({compact = false}: {compact?: boolean}) {
  const {label, pinned, clear} = useInspection()
  if (!label) return null
  return <div role="status" data-testid={compact ? "editor-highlight-label" : "inspection-highlight-label"}
    className="flex min-w-0 items-center gap-1 rounded bg-primary/10 px-2 font-mono text-[11px] font-medium leading-5 text-primary">
    <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
    {!compact && pinned && <button type="button" className="ml-auto rounded p-1 hover:bg-muted" aria-label="Clear highlight" onClick={clear}>
      <X size={14} aria-hidden />
    </button>}
  </div>
}
