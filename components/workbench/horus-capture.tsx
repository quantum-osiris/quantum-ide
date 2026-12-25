"use client"

import { useEffect, useRef, useState } from "react"
import { CAPTURE_EXAMPLE, type CaptureMode } from "@/lib/horus/capture-draft"
import { convertPassage, type StudioProject } from "@/lib/horus/studio-project"
import { studioIntent } from "@/lib/horus/studio-draft"

type CaptureProps = {
  source?: string
  selection: [number, number] | null
  parent?: StudioProject | null
  onDraft: (draft: StudioProject) => void
}

export function HorusCapture({ source, selection, parent, onDraft }: CaptureProps) {
  const input = useRef<HTMLTextAreaElement>(null)
  const output = useRef<HTMLElement>(null)
  const [passage, setPassage] = useState(source ?? "")
  const [preview, setPreview] = useState<StudioProject | null>(null)
  const [error, setError] = useState("")
  const [range, setRange] = useState(selection)
  const converting = source !== undefined

  useEffect(() => {
    if (selection) input.current?.setSelectionRange(...selection)
  }, [selection])

  useEffect(() => {
    if (preview && output.current) {
      output.current.focus({ preventScroll: true })
      output.current.scrollIntoView({ block: "nearest" })
    }
  }, [preview])

  function replace(text: string) {
    setPassage(text)
    setPreview(null)
    setRange(null)
    setError("")
  }

  const excerpt = range ? passage.slice(...range) : passage
  let suggestion
  if (excerpt.trim()) {
    try { suggestion = studioIntent(excerpt) }
    catch { /* Preview reports validation details. */ }
  }

  function make(mode: CaptureMode) {
    setError("")
    try {
      const [start, end] = range ?? [0, passage.length]
      setPreview(convertPassage(passage, mode, start, end, parent ?? undefined))
    } catch (e) {
      setPreview(null)
      setError(e instanceof Error ? e.message : "Unable to draft this passage.")
    }
  }

  const action = "min-h-10 rounded-md border border-input px-3 py-1.5 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
  return (
    <div className="grid min-w-0 gap-3">
      <p className="text-sm leading-5 text-muted-foreground">
        {converting ? "Select a passage or convert the whole file." : "Paste text or a circuit, then select any excerpt."}
        {" "}Drafts stay local and preserve the original.
      </p>
      <label className="grid min-w-0 gap-1.5 text-sm font-medium">
        {converting ? "Current file" : "Source passage"}
        <textarea ref={input} value={passage} rows={6} autoComplete="off" spellCheck={false} readOnly={converting}
          className="max-h-[35dvh] min-w-0 rounded-lg border border-input bg-background p-3 text-base font-normal focus-visible:outline-2 focus-visible:outline-ring sm:text-sm"
          placeholder={CAPTURE_EXAMPLE} onChange={e => replace(e.currentTarget.value)}
          onSelect={e => {
            const { selectionStart: lo, selectionEnd: hi } = e.currentTarget
            const next = lo === hi ? null : [lo, hi] as [number, number]
            if (next?.[0] !== range?.[0] || next?.[1] !== range?.[1]) {
              setRange(next)
              setPreview(null)
            }
          }} />
      </label>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {range ? "Selection" : "Full text"} · {new TextEncoder().encode(excerpt).length.toLocaleString()} bytes
        </span>
        {!converting && <div className="flex flex-wrap gap-x-3 text-sm font-medium text-primary">
          <button type="button" className="min-h-9 hover:underline"
            onClick={() => replace(passage ? "" : CAPTURE_EXAMPLE)}>{passage ? "Clear" : "Use Bell example"}</button>
          {!passage && <button type="button" className="min-h-9 hover:underline"
            onClick={() => replace("Prepare a 4-qubit GHZ state using a binary tree and measure in Z.")}>Use GHZ example</button>}
        </div>}
      </div>
      {suggestion && <p className="text-sm text-primary">{suggestion.label} · Suggested {suggestion.target} draft</p>}
      <div role="group" aria-label="Choose a draft" className="flex flex-wrap gap-2">
        {(["circuit", "research", "code"] as const).map(mode => (
          <button key={mode} type="button" disabled={!excerpt.trim()} onClick={() => make(mode)}
            className={action + " flex-1 capitalize"}>{mode}</button>
        ))}
      </div>
      {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
      {preview && (
        <section ref={output} tabIndex={-1} aria-label="Draft preview" className="grid min-w-0 gap-3 border-t border-border pt-3 outline-none">
          <h3 className="break-all font-mono text-sm font-semibold">{preview.active}</h3>
          <p role="status" className="text-sm leading-5 text-muted-foreground">{preview.messages.at(-1)?.text}</p>
          <pre tabIndex={0} className="max-h-48 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs leading-5">{preview.files[preview.active]}</pre>
          <button type="button" className="min-h-11 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground"
            onClick={() => {
              try { onDraft(preview) } catch (e) { setError(e instanceof Error ? e.message : "Could not open the draft.") }
            }}>{parent ? "Add file to project" : "Open in editor"}</button>
        </section>
      )}
    </div>
  )
}
