"use client"

import { useEffect } from "react"
import { Command } from "cmdk"
import {
  Activity,
  ArrowLeftRight,
  BarChart3,
  Briefcase,
  Columns3,
  Copy,
  Dna,
  FileCheck2,
  FileCode2,
  Maximize2,
  Play,
  Puzzle,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
} from "lucide-react"

export type WorkbenchLayoutPreset = "full_3pane" | "code_focus" | "matrix_compare"

export interface CommandPaletteStarterItem {
  id: string
  title: string
  filename: string
  qubits: number
}

export interface WorkbenchCommandPaletteProps {
  horusCommands?: import("@/lib/horus/tools").HorusCommand[]
  circuitMode?: boolean
  /** Run settings: target, shots and noise. Changing one never starts a run. */
  settings?: Array<{ label: string; active: boolean; action: () => void }>
  open: boolean
  onOpenChange: (next: boolean) => void
  starters: readonly CommandPaletteStarterItem[]
  onSelectStarter: (id: string) => void
  onRunInBrowser: () => void
  onOpenDecisionMatrix: () => void
  onOpenEvidenceReceipt: () => void
  onOpenFrontierDiscovery?: () => void
  onToggleThreeWayLens: () => void
  onOpenCliCapsule: () => void
  onCopyQasm: () => void
  onSetLayoutPreset: (preset: WorkbenchLayoutPreset) => void
  onToggleStarterRail: () => void
  onAskCopilotOptimize: () => void
  onNavigate: (href: string) => void
}

export function WorkbenchCommandPalette({
  horusCommands = [],
  circuitMode = true,
  settings = [],
  open,
  onOpenChange,
  starters,
  onSelectStarter,
  onRunInBrowser,
  onOpenDecisionMatrix,
  onOpenEvidenceReceipt,
  onOpenFrontierDiscovery,
  onToggleThreeWayLens,
  onOpenCliCapsule,
  onCopyQasm,
  onSetLayoutPreset,
  onToggleStarterRail,
  onAskCopilotOptimize,
  onNavigate,
}: WorkbenchCommandPaletteProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault()
        if (!document.querySelector("dialog[open]")) onOpenChange(!open)
      } else if (e.key === "Escape" && open) {
        onOpenChange(false)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [open, onOpenChange])

  if (!open) return null

  const runAndClose = (fn: () => void) => {
    fn()
    onOpenChange(false)
  }

  const itemClass =
    "flex cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-2 text-xs text-slate-200 aria-selected:bg-cyan-500/20 aria-selected:text-cyan-100 hover:bg-slate-800/70"

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Quantum Agent Lab Workbench Command Palette"
      data-testid="workbench-command-palette"
      onClick={() => onOpenChange(false)}
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/75 px-4 pt-[12vh] backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl overflow-hidden rounded-xl border border-cyan-500/40 bg-[#0a0f1a] shadow-2xl"
      >
        <Command label="Quantum Agent Lab Command Palette" className="w-full">
          <div className="flex items-center gap-2 border-b border-[#1a2436] px-3 py-2.5">
            <Search className="h-4 w-4 shrink-0 text-cyan-400" aria-hidden="true" />
            <Command.Input
              autoFocus
              placeholder="Type a command, starter circuit, layout preset, or route…"
              className="w-full bg-transparent font-mono text-base sm:text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              aria-label="Close command palette"
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <Command.List className="max-h-[min(380px,calc(100dvh-8rem))] overflow-y-auto p-2 space-y-2">
            <Command.Empty className="px-3 py-6 text-center font-mono text-xs text-slate-400">
              No matching Quantum Agent Lab command or circuit.
            </Command.Empty>

            {circuitMode && <Command.Group
              heading="Execution & Compiler Lenses"
              className="text-[10px] font-mono uppercase tracking-wider text-slate-400 px-1"
            >
              <Command.Item onSelect={() => runAndClose(onRunInBrowser)} className={itemClass}>
                <span className="inline-flex items-center gap-2">
                  <Play className="h-3.5 w-3.5 text-cyan-400" />
                  <span>Run circuit in browser simulator (CLASSICAL_SIMULATOR)</span>
                </span>
                <kbd className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                  Ctrl+Enter
                </kbd>
              </Command.Item>
              <Command.Item onSelect={() => runAndClose(onToggleThreeWayLens)} className={itemClass}>
                <span className="inline-flex items-center gap-2">
                  <ArrowLeftRight className="h-3.5 w-3.5 text-cyan-400" />
                  <span>Toggle 3-Way Lens (.dna ↔ OpenQASM 3.0 ↔ SVG Circuit)</span>
                </span>
              </Command.Item>
              <Command.Item onSelect={() => runAndClose(onAskCopilotOptimize)} className={itemClass}>
                <span className="inline-flex items-center gap-2">
                  <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Optimize circuit depth &amp; verify unitary equivalence</span>
                </span>
              </Command.Item>
              <Command.Item onSelect={() => runAndClose(onOpenDecisionMatrix)} className={itemClass}>
                <span className="inline-flex items-center gap-2">
                  <BarChart3 className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Open Decision Matrix &amp; p2 Threshold Scrubber</span>
                </span>
              </Command.Item>
              <Command.Item onSelect={() => runAndClose(onOpenEvidenceReceipt)} className={itemClass}>
                <span className="inline-flex items-center gap-2">
                  <FileCheck2 className="h-3.5 w-3.5 text-cyan-400" />
                  <span>Inspect RFC 8785 Evidence Receipt &amp; Mobile QR</span>
                </span>
              </Command.Item>
              {onOpenFrontierDiscovery && (
                <Command.Item onSelect={() => runAndClose(onOpenFrontierDiscovery)} className={itemClass}>
                  <span className="inline-flex items-center gap-2">
                    <Dna className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Open Frontier Discovery · Evolutionary NSGA-II &amp; QEC Curves</span>
                  </span>
                </Command.Item>
              )}
              <Command.Item onSelect={() => runAndClose(onOpenCliCapsule)} className={itemClass}>
                <span className="inline-flex items-center gap-2">
                  <Terminal className="h-3.5 w-3.5 text-cyan-400" />
                  <span>Open Run in osiris-cli · Execution Capsule Bridge</span>
                </span>
              </Command.Item>
              <Command.Item onSelect={() => runAndClose(onCopyQasm)} className={itemClass}>
                <span className="inline-flex items-center gap-2">
                  <Copy className="h-3.5 w-3.5 text-slate-300" />
                  <span>Copy lowered OpenQASM 3.0 to clipboard</span>
                </span>
              </Command.Item>
            </Command.Group>}

            {circuitMode && settings.length > 0 && <Command.Group heading="Run settings" className="px-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
              {settings.map(({ label, active, action }) => (
                <Command.Item key={label} value={"Set " + label} className={itemClass} onSelect={() => runAndClose(action)}>
                  <span>{label}</span>{active && <span className="text-primary">Current</span>}
                </Command.Item>
              ))}
            </Command.Group>}

            <Command.Group heading="HORUS tools" className="px-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
              {horusCommands.map(c => (
                <Command.Item key={c.name} value={c.name + " " + c.label} className={itemClass}
                  onSelect={() => runAndClose(c.action)}>
                  <span>{c.label}</span><code className="text-primary">{c.name}</code>
                </Command.Item>
              ))}
            </Command.Group>

            <Command.Group
              heading="Workbench Layout Presets"
              className="text-[10px] font-mono uppercase tracking-wider text-slate-400 px-1 pt-1"
            >
              <Command.Item onSelect={() => runAndClose(() => onSetLayoutPreset("full_3pane"))} className={itemClass}>
                <span className="inline-flex items-center gap-2">
                  <Columns3 className="h-3.5 w-3.5 text-cyan-400" />
                  <span>Full 3-Pane IDE Layout (Circuits + Editor + Copilot)</span>
                </span>
              </Command.Item>
              <Command.Item onSelect={() => runAndClose(() => onSetLayoutPreset("code_focus"))} className={itemClass}>
                <span className="inline-flex items-center gap-2">
                  <Maximize2 className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Code &amp; Circuit Focus (Collapse Left Rail &amp; Copilot)</span>
                </span>
              </Command.Item>
              <Command.Item onSelect={() => runAndClose(() => onSetLayoutPreset("matrix_compare"))} className={itemClass}>
                <span className="inline-flex items-center gap-2">
                  <Activity className="h-3.5 w-3.5 text-amber-300" />
                  <span>Matrix Compare Mode (Wide Decision Matrix + Copilot)</span>
                </span>
              </Command.Item>
              <Command.Item onSelect={() => runAndClose(onToggleStarterRail)} className={itemClass}>
                <span className="inline-flex items-center gap-2">
                  <Columns3 className="h-3.5 w-3.5 text-slate-300" />
                  <span>Toggle Left Starter Circuits Rail</span>
                </span>
                <kbd className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                  ⌘B
                </kbd>
              </Command.Item>
            </Command.Group>

            <Command.Group
              heading="Starter Circuits"
              className="text-[10px] font-mono uppercase tracking-wider text-slate-400 px-1 pt-1"
            >
              {starters.map((s) => (
                <Command.Item
                  key={s.id}
                  value={`${s.title} ${s.filename} ${s.qubits}Q`}
                  onSelect={() => runAndClose(() => onSelectStarter(s.id))}
                  className={itemClass}
                >
                  <span className="inline-flex items-center gap-2">
                    <FileCode2 className="h-3.5 w-3.5 text-cyan-400" />
                    <span>{s.title}</span>
                    <span className="font-mono text-[10px] text-slate-400">({s.filename})</span>
                  </span>
                  <span className="font-mono text-[10px] text-cyan-300">{s.qubits}Q</span>
                </Command.Item>
              ))}
            </Command.Group>

            <Command.Group
              heading="Platform Navigation"
              className="text-[10px] font-mono uppercase tracking-wider text-slate-400 px-1 pt-1"
            >
              <Command.Item onSelect={() => runAndClose(() => onNavigate("/ide-platform/terminal"))} className={itemClass}>
                <span className="inline-flex items-center gap-2">
                  <BarChart3 className="h-3.5 w-3.5 text-cyan-400" />
                  <span>Multi-QPU Benchmarks</span>
                </span>
              </Command.Item>
              <Command.Item onSelect={() => runAndClose(() => onNavigate("/verify"))} className={itemClass}>
                <span className="inline-flex items-center gap-2">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Verify &amp; Evidence Ledger</span>
                </span>
              </Command.Item>
              <Command.Item onSelect={() => runAndClose(() => onNavigate("/horus"))} className={itemClass}>
                <span className="inline-flex items-center gap-2">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                  <span>HORUS Component Evidence Review</span>
                </span>
              </Command.Item>
              <Command.Item onSelect={() => runAndClose(() => onNavigate("/mission-control"))} className={itemClass}>
                <span className="inline-flex items-center gap-2">
                  <Sparkles className="h-3.5 w-3.5 text-sky-400" />
                  <span>Council &amp; Tasks</span>
                </span>
              </Command.Item>
              <Command.Item onSelect={() => runAndClose(() => onNavigate("/ide-platform/marketplace"))} className={itemClass}>
                <span className="inline-flex items-center gap-2">
                  <Puzzle className="h-3.5 w-3.5 text-cyan-400" />
                  <span>Templates &amp; Marketplace</span>
                </span>
              </Command.Item>
              <Command.Item onSelect={() => runAndClose(() => onNavigate("/ide-platform/integrations"))} className={itemClass}>
                <span className="inline-flex items-center gap-2">
                  <Settings className="h-3.5 w-3.5 text-slate-300" />
                  <span>BYOK Models, GitHub &amp; Zenodo Integrations</span>
                </span>
              </Command.Item>
              <Command.Item onSelect={() => runAndClose(() => onNavigate("/consulting"))} className={itemClass}>
                <span className="inline-flex items-center gap-2">
                  <Briefcase className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Consulting &amp; Pilots</span>
                </span>
              </Command.Item>
            </Command.Group>
          </Command.List>
        </Command>
      </div>
    </div>
  )
}
