"use client"

import { useRef, useState } from "react"
import dynamic from "next/dynamic"
import { Terminal } from "lucide-react"

const TerminalLab = dynamic(() => import("./terminal-lab").then(m => m.TerminalLab), {
  ssr: false, loading: () => <p className="p-4">Loading terminal…</p>,
})

export function TerminalLauncher({ source, filename }: { source: string; filename: string }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" data-testid="open-terminal-lab" aria-haspopup="dialog" title="Linux terminal and HORUS Copilot"
      className="inline-flex min-h-7 shrink-0 items-center gap-1 rounded border border-primary px-2 text-xs font-semibold text-primary hover:bg-muted"
      onClick={() => { ref.current?.showModal(); setOpen(true) }}>
      <Terminal size={15} aria-hidden /><span className="max-sm:sr-only">Terminal</span>
    </button>
    <dialog ref={ref} aria-label="Linux terminal and HORUS Copilot" onCancel={event => { if (open) event.preventDefault() }}
      className="fixed inset-0 m-auto h-[94dvh] max-h-none w-[96vw] max-w-none overflow-hidden rounded-xl border border-border bg-background p-0 text-foreground backdrop:bg-black/50 max-sm:h-dvh max-sm:w-screen max-sm:rounded-none"
      onKeyDown={event => event.stopPropagation()} onClose={() => setOpen(false)}>
      {open && <TerminalLab filename={filename} source={source} onClose={() => ref.current?.close()} />}
    </dialog>
  </>
}
