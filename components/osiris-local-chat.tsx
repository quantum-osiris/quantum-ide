"use client"

import { useRef, useState } from "react"
import { Bot, Loader2, Send, User } from "lucide-react"

interface Message { id: number; role: "user" | "assistant"; text: string }

function answerText(result: unknown): string {
  if (typeof result === "string") return result
  if (result && typeof result === "object") {
    const obj = result as Record<string, unknown>
    for (const key of ["reply", "response", "text", "message", "output"]) if (typeof obj[key] === "string") return obj[key]
  }
  return JSON.stringify(result, null, 2) ?? "Empty reply"
}

export function OsirisLocalChat() {
  const [messages, setMessages] = useState<Message[]>([])
  const [draft, setDraft] = useState("")
  const [busy, setBusy] = useState(false)
  const nextId = useRef(1)

  async function send() {
    const text = draft.trim()
    if (!text || busy) return
    setMessages(previous => [...previous, { id: nextId.current++, role: "user", text }])
    setDraft("")
    setBusy(true)
    let reply: string
    try {
      const response = await fetch("/api/osiris/workbench/chat", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: text }), cache: "no-store",
      })
      const data = await response.json() as { ok?: boolean; result?: unknown; error?: string }
      reply = data.ok ? answerText(data.result) : `Local model unavailable: ${data.error ?? response.status}`
    } catch { reply = "Cannot reach your local Quantum Agent Lab chat adapter." }
    setMessages(previous => [...previous, { id: nextId.current++, role: "assistant", text: reply }])
    setBusy(false)
  }

  return (
    <section className="flex flex-col h-full min-h-[300px]" aria-label="Local AURA assistant">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-border/40">
        <Bot className="w-4 h-4 text-primary" /> <span className="text-xs font-semibold">AURA / Local Quantum Agent Lab</span>
        <span className="text-[9px] text-muted-foreground ml-auto">BACKEND REQUIRED</span>
      </div>
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3" role="log" aria-live="polite">
        {messages.length === 0 && <p className="text-xs text-muted-foreground leading-relaxed">Chat with the model configured in your local Quantum Agent Lab console. Responses are only available when its authenticated chat API is connected. Model responses are suggestions, not governance approvals or verified scientific results.</p>}
        {messages.map(message => (
          <div key={message.id} className="flex gap-2 items-start">
            {message.role === "user" ? <User className="w-4 h-4 flex-shrink-0 text-primary" /> : <Bot className="w-4 h-4 flex-shrink-0 text-secondary" />}
            <pre className="text-xs text-foreground/90 whitespace-pre-wrap break-words font-sans">{message.text}</pre>
          </div>
        ))}
        {busy && <Loader2 className="w-4 h-4 text-primary animate-spin" />}
      </div>
      <form className="flex items-center gap-2 px-3 py-2 border-t border-border/40" onSubmit={event => { event.preventDefault(); void send() }}>
        <input className="flex-1 min-w-0 bg-muted/20 rounded-md px-2 py-2 text-xs" placeholder="Ask your local AURA model..." aria-label="Message local AURA" value={draft} maxLength={8192} onChange={event => setDraft(event.target.value)} disabled={busy} />
        <button type="submit" aria-label="Send message" disabled={busy || !draft.trim()} className="text-primary disabled:opacity-40"><Send className="w-4 h-4" /></button>
      </form>
    </section>
  )
}
