import { ArrowRight, BookOpen, ChartNoAxesColumn, CircuitBoard, Code2, Play, ScanLine, ShieldCheck } from "lucide-react"
import type { CopilotPromptChip } from "@/lib/osiris/workbench-context"

function actionStyle(chip: CopilotPromptChip) {
  switch (chip.id) {
    case "fix-ast-diagnostic":
      return { Icon: Code2, title: "Repair syntax", color: "bg-rose-500/10 text-rose-300" }
    case "refresh-stale-simulation":
      return { Icon: Play, title: "Refresh run", color: "bg-amber-500/10 text-amber-300" }
    case "research-radar-prior-art":
      return { Icon: BookOpen, title: "Find prior art", color: "bg-sky-500/10 text-sky-300" }
    case "audit-pass-schedule":
    case "explain-optimize-default":
      return { Icon: ScanLine, title: "Optimize & verify", color: "bg-cyan-500/10 text-cyan-300" }
    case "stress-test-heron-qccd":
    case "diagnose-noisy-leakage":
      return { Icon: ChartNoAxesColumn, title: "Compare noise models", color: "bg-emerald-500/10 text-emerald-300" }
    case "lower-toffoli-to-dynamic-feedforward":
      return { Icon: CircuitBoard, title: "Review Toffoli gates", color: "bg-violet-500/10 text-violet-300" }
    default:
      return { Icon: ShieldCheck, title: "Explore error correction", color: "bg-violet-500/10 text-violet-300" }
  }
}

export function CopilotActions({
  chips, localOnly, disabled, onRefresh, onLocal, onDraft,
}: {
  chips: CopilotPromptChip[]
  localOnly: boolean
  disabled: boolean
  onRefresh?: () => void
  onLocal: (prompt: string) => void
  onDraft: (prompt: string) => void
}) {
  return (
    <div className="space-y-2" data-testid="copilot-suggestions">
      {chips.map((chip) => {
        const { Icon, title, color } = actionStyle(chip)
        const refresh = chip.id === "refresh-stale-simulation"
        const local = localOnly || chip.preferLocalEngine
        const ledger = localOnly && chip.id === "research-radar-prior-art"
        const label = ledger ? chip.label.replace("Search Zenodo & GitHub for ", "Search the local ledger for ") : chip.label
        if (refresh && !onRefresh) return null
        return (
          <button
            key={chip.id}
            type="button"
            data-testid={chip.testId || chip.id}
            disabled={disabled}
            onClick={() => {
              if (refresh) onRefresh?.()
              else if (local) onLocal(chip.prompt)
              else onDraft(chip.prompt)
            }}
            className="group flex w-full items-start gap-2.5 rounded-lg border border-border bg-card p-2.5 text-left transition-colors hover:border-primary/45 hover:bg-primary/5 disabled:cursor-wait disabled:opacity-60"
          >
            <span className={`grid size-8 shrink-0 place-items-center rounded-lg ${color}`}>
              <Icon className="size-4" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                <span className="text-[13px] font-semibold text-foreground">{title}</span>
                <span className="text-[10px] font-medium text-muted-foreground">
                  {ledger ? "Offline" : refresh ? "Workbench" : local ? "Local" : "Draft"}
                </span>
              </span>
              <span className="mt-1 block break-words text-xs leading-[1.45] text-muted-foreground">
                {label.replaceAll("_", " ")}
              </span>
            </span>
            <ArrowRight className="mt-1 size-3.5 shrink-0 text-muted-foreground group-hover:text-primary" aria-hidden="true" />
          </button>
        )
      })}
    </div>
  )
}
