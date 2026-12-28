"use client"

import { useEffect, useRef, useState } from "react"
import { SendHorizontal, ShieldCheck } from "lucide-react"
import { AssistError } from "@/lib/terminal-lab/browser-assist"
import { remoteAssist } from "@/lib/terminal-lab/remote-assist"

type Props = {
  prompt: string
  finish: (reply: { answer: string } | { error: string }) => void
}

/** A program in the VM can request a review, never send a prompt on its own.
 * This is a separate dialog so a request cannot replace a pending tool approval. */
export function TerminalHorusReview({ prompt, finish }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const pending = useRef<AbortController | null>(null)
  const [sending, setSending] = useState(false)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => {
      pending.current?.abort()
      el.close()
    }
  }, [])
  function cancel() {
    pending.current?.abort()
    finish({ error: pending.current ? "Stopped waiting for OSIRIS." : "Request declined in browser." })
  }
  async function send() {
    if (pending.current) return
    const job = pending.current = new AbortController()
    setSending(true)
    try {
      const { answer } = await remoteAssist({ request: prompt, file: null, terminalTail: "" }, job.signal)
      if (job.signal.aborted) return
      // No model-generated command, file or terminal escape can be dispatched as input.
      const text = "advice" in answer ? answer.advice
        : "command" in answer ? "Suggested command (not executed)\n" + answer.command
        : answer.files.map(f => "Suggested file (not written) · " + f.path + "\n" + f.content).join("\n")
      finish(new TextEncoder().encode(text).length <= 48000
        ? { answer: text } : { error: "The reply exceeded the console size limit." })
    } catch (error) {
      if (!job.signal.aborted) finish({ error: error instanceof AssistError ? error.message : "OSIRIS unavailable." })
    }
  }
  return (
    <dialog className="tl-cli-review" ref={dialog} aria-label="Review terminal prompt" data-testid="terminal-cli-review"
      onCancel={e => { e.preventDefault(); cancel() }}>
      <h3 className="tl-row"><ShieldCheck size={18} />Review terminal prompt</h3>
      <p>A program in the Linux session requested a reply from HORUS. Check the complete prompt before sending it to Qwen3 on the Quantum Agent Lab server.</p>
      <pre tabIndex={0}>{prompt}</pre>
      <p className="tl-hint">Only this text is shared. The reply goes back to the requesting program. Workspace quotas apply.</p>
      <div className="tl-row tl-wrap">
        <span className="tl-price">$0 inference</span>
        <button type="button" className="tl-btn tl-push" onClick={cancel}>{sending ? "Stop" : "Cancel"}</button>
        <button type="button" className="tl-btn tl-primary" disabled={sending} onClick={send}>
          <SendHorizontal size={15} />{sending ? "Generating…" : "Send to OSIRIS"}
        </button>
      </div>
    </dialog>
  )
}
