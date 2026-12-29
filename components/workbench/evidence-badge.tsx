import type { EvidenceLabel } from "@/lib/quantum/decision-matrix"

// Same borders as result-kind.css: dashed for a simulator run, dotted for a model. The filled style and its hue are
// reserved for hardware, so this badge never uses them. Green stays with integrity and signature checks.
const STYLES: Record<EvidenceLabel, string> = {
  MEASURED: "border-dashed border-primary bg-card text-primary",
  MODELED: "border-dotted border-chart-4 bg-card text-chart-4",
  ESTIMATED: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  UNAVAILABLE: "border-rose-500/40 bg-rose-500/10 text-rose-300",
  NOT_APPLICABLE: "border-slate-600 bg-slate-800/40 text-slate-400",
}

// "MEASURED" here always means measured by running the in-browser simulator, never a hardware measurement.
// The badge says so, because it also appears in the IBM Heron r2 and QCCD model columns (audit QAL-UX-001).
// The text uses the shared result labels in lib/quantum/evidence-taxonomy.ts (resultLabelFor); a test keeps them equal.
const TEXT: Record<EvidenceLabel, string> = {
  MEASURED: "SIMULATOR_MEASURED",
  MODELED: "ANALYTIC_MODEL",
  ESTIMATED: "HEURISTIC_ESTIMATE",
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
