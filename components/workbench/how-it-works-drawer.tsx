"use client"

import { useRef, type ReactNode } from "react"
import { ChevronDown, ChevronUp, HelpCircle, X } from "lucide-react"

/**
 * Non-modal disclosure drawer (WAI-ARIA disclosure pattern): a toggle button with aria-expanded and
 * aria-controls, and a region that can be closed with its close button or Escape. Focus is not trapped,
 * because the page behind it stays usable; Escape returns focus to the toggle.
 */
export function HowItWorksDrawer({
  open,
  onToggle,
  onClose,
  children,
}: {
  open: boolean
  onToggle: () => void
  onClose: () => void
  children?: ReactNode
}) {
  const toggleRef = useRef<HTMLButtonElement>(null)

  const closeAndRefocus = () => {
    onClose()
    toggleRef.current?.focus()
  }

  return (
    <section aria-label="Workbench help and status" className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#1d2b42] bg-[#0b111c] px-2.5 py-1.5 text-xs text-slate-300">
        <button
          ref={toggleRef}
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls="how-it-works-panel"
          data-testid="how-it-works-toggle"
          className="inline-flex items-center gap-1.5 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-medium text-cyan-200 hover:bg-cyan-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
        >
          <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
          How it works
          {open ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
        </button>
        {children}
      </div>

      {open && (
        <div
          id="how-it-works-panel"
          role="region"
          aria-label="How it works"
          data-testid="how-it-works-panel"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation()
              closeAndRefocus()
            }
          }}
          className="rounded-xl border border-cyan-500/25 bg-gradient-to-r from-[#0b1322] via-[#0b101b] to-[#0b1420] p-3"
        >
          <div className="flex items-start justify-between gap-3">
            <h2 className="text-sm sm:text-base font-semibold tracking-tight text-slate-100">
              Build, simulate, and verify quantum programs with OSIRIS AI.
            </h2>
            <button
              type="button"
              aria-label="Collapse How it works"
              onClick={closeAndRefocus}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <ol className="mt-2 grid gap-2 sm:grid-cols-3 text-xs">
            {[
              ["Prompt", "Write DNA-Lang or OpenQASM 3.0, pick a starter, or ask OSIRIS Copilot (signed in) to draft or refactor a circuit."],
              [
                "Run",
                "Run in browser executes the TypeScript engine in a Web Worker: no login, no API key, no network. Saved projects can also run on the osiris-cli worker when signed in.",
              ],
              [
                "Verify",
                "Every browser run gets a SHA-256 receipt labelled SIMULATED (hardware=false). Check integrity on Verify & Ledger; publishing to GitHub or Zenodo needs explicit approval.",
              ],
            ].map(([title, body], i) => (
              <li key={title} className="flex items-start gap-2.5 rounded-lg border border-[#1d2b42] bg-[#090e18]/80 p-2.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-cyan-500/20 font-mono text-[11px] font-bold text-cyan-300">
                  {i + 1}
                </span>
                <div>
                  <div className="font-semibold text-slate-100">{title}</div>
                  <p className="text-slate-400">{body}</p>
                </div>
              </li>
            ))}
          </ol>
          <p className="mt-2 text-[11px] text-slate-500">
            This panel collapses after your first edit or run. Reopen it any time with “How it works”.
          </p>
        </div>
      )}
    </section>
  )
}
