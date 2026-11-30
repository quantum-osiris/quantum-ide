import type { EvidenceLabel } from "@/lib/quantum/decision-matrix"

const STYLES: Record<EvidenceLabel, string> = {
  MEASURED: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  MODELED: "border-sky-500/40 bg-sky-500/10 text-sky-300",
  ESTIMATED: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  UNAVAILABLE: "border-rose-500/40 bg-rose-500/10 text-rose-300",
  NOT_APPLICABLE: "border-slate-600 bg-slate-800/40 text-slate-400",
}

const TEXT: Record<EvidenceLabel, string> = {
  MEASURED: "MEASURED",
  MODELED: "MODELED",
  ESTIMATED: "ESTIMATED",
  UNAVAILABLE: "UNAVAILABLE",
  NOT_APPLICABLE: "N/A",
}

export function EvidenceBadge({ label }: { label: EvidenceLabel }) {
  return (
    <span className={`inline-flex items-center rounded border px-1 py-px font-mono text-[9px] font-semibold tracking-wider ${STYLES[label]}`}>
      {TEXT[label]}
    </span>
  )
}
