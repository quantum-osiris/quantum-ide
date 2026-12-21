"use client"

import { useRef, useState } from "react"
import { CAPTURE_EXAMPLE, draftCapture, type CaptureMode } from "@/lib/horus/capture-draft"

type Draft = ReturnType<typeof draftCapture>
const button = "min-h-10 rounded-md border border-slate-700 px-3 py-1 text-sm text-slate-200 hover:border-cyan-400 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50"

function download(draft: Draft) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(draft)], { type: "application/json" }))
  const link = document.createElement("a")
  link.href = url
  link.download = "capture.horus.json"
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 5000)
}

export function HorusCapture({ onDraft }: { onDraft: (source: string) => void }) {
  const input = useRef<HTMLTextAreaElement>(null)
  const [source, setSource] = useState("")
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState("")

  function replace(text: string) {
    setSource(text)
    setDraft(null)
    setError("")
  }
  function make(mode: CaptureMode) {
    const field = input.current
    if (!field) return
    const { selectionStart: lo, selectionEnd: hi } = field
    setDraft(null)
    setError("")
    try {
      setDraft(lo === hi ? draftCapture(source, mode) : draftCapture(source, mode, lo, hi))
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to draft this passage.")
    }
  }
  return (
    <details className="min-w-0 rounded-lg border border-slate-700 bg-[#0b1420] text-sm text-slate-200">
      <summary className="cursor-pointer px-3 py-3 font-medium text-cyan-200">
        HORUS Capture <span className="ml-2 text-xs font-normal text-slate-400">Local drafts</span>
      </summary>
      <div className="grid min-w-0 gap-3 px-3 pb-3">
        <p className="text-xs leading-5 text-slate-300">
          Paste a passage and highlight the lines to use, or draft from the whole text. Fixed templates run in this tab. Leave out secrets.
        </p>
        <label className="grid min-w-0 gap-1">
          Source passage
          <textarea ref={input} value={source} rows={4} autoComplete="off" spellCheck={false}
            className="min-w-0 rounded-md border border-slate-700 bg-slate-950 p-2 text-base focus-visible:outline-2 focus-visible:outline-cyan-300"
            placeholder={CAPTURE_EXAMPLE} onChange={e => replace(e.currentTarget.value)} />
        </label>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button type="button" className={button} disabled={!!source} onClick={() => replace(CAPTURE_EXAMPLE)}>Use Bell example</button>
          <button type="button" className={button} onClick={() => replace("")}>Clear</button>
        </div>
        <p className="text-xs leading-5 text-slate-400">
          Circuit examples include Bell pair XX, YY or ZZ and “GHZ state on 4 qubits with Z readout”. The code option drafts an offline Python text inspector.
        </p>
        <div role="group" aria-label="Choose a draft" className="flex flex-wrap gap-2">
          {(["circuit", "research", "code"] as const).map(mode => (
            <button key={mode} type="button" disabled={!source.trim()} onClick={() => make(mode)}
              className={button + " flex-1 capitalize"}>{mode}</button>
          ))}
        </div>
        {error && <p role="alert" className="text-amber-200">{error}</p>}
        {draft && (
          <section aria-label="Draft preview" className="grid min-w-0 gap-2 border-t border-slate-700 pt-3">
            <p role="status" className="text-xs leading-5 text-slate-300">{draft.messages[0].text}</p>
            <h3 className="font-mono text-xs text-cyan-200">{draft.active}</h3>
            <pre tabIndex={0} className="max-h-56 overflow-auto rounded-md bg-slate-950 p-3 font-mono text-xs leading-5">{draft.files[draft.active]}</pre>
            <p className="text-xs leading-5 text-amber-100">The plain-text export includes your full passage, selection and draft. Only the circuit is sent to the editor.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={button} onClick={() => download(draft)}>Export .horus.json</button>
              {draft.active.endsWith(".dna") && (
                <button type="button" className="min-h-10 rounded-md bg-cyan-300 px-3 py-1 font-medium text-slate-950 hover:bg-cyan-200"
                  onClick={() => onDraft(draft.files[draft.active])}>Open in IDE</button>
              )}
            </div>
          </section>
        )}
      </div>
    </details>
  )
}
