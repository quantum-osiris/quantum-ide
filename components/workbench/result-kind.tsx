import { Atom, ClipboardList, Laptop } from "lucide-react"
import { RESULT_KIND_TEXT, type ProvenanceFact, type ResultKind } from "@/lib/workbench/result-provenance"
import "./result-kind.css"

const ICON = { simulator: Laptop, dry_run: ClipboardList, hardware: Atom } as const

/** `children` replaces the default word when a surface already has its own evidence label for the same kind. */
export function ResultKindBadge({ kind, title, children }: { kind: ResultKind; title?: string; children?: string }) {
  const Icon = ICON[kind]
  return (
    <span className="result-kind" data-kind={kind} title={title ?? RESULT_KIND_TEXT[kind].meaning}>
      <Icon size={11} aria-hidden /> {children ?? RESULT_KIND_TEXT[kind].label}
    </span>
  )
}

export function FactList({ facts, label }: { facts: readonly ProvenanceFact[]; label: string }) {
  return (
    <dl className="fact-list" aria-label={label}>
      {facts.map((fact) => (
        <div key={fact.key} data-state={fact.state} title={fact.note}>
          <dt>{fact.label}</dt>
          <dd>
            {fact.value}
            {fact.state === "missing" && <span className="sr-only"> (missing)</span>}
          </dd>
        </div>
      ))}
    </dl>
  )
}
