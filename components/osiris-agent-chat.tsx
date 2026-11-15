"use client"

import { useEffect, useRef, useState } from "react"
import { Loader2, Send, ShieldCheck, Sparkles } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"

const ROUTE = "/api/osiris/agents/chat"

type Agent = "aura" | "aiden"
interface Line { id: number; role: "user" | "assistant"; agent: Agent; text: string; via?: string }

const NAMES: Record<Agent, { name: string; role: string }> = {
  aura: { name: "AURA", role: "proposes" },
  aiden: { name: "AIDEN", role: "reviews" },
}

/**
 * AURA (proposes) and AIDEN (reviews), answered by hosted models through this machine's server.
 * `project` is a plain-text description of the open project and is sent with each message.
 */
export function OsirisAgentChat({ project, className = "" }: { project: string | null; className?: string }) {
  const [agent, setAgent] = useState<Agent>("aura")
  const [lines, setLines] = useState<Line[]>([])
  const [draft, setDraft] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [providers, setProviders] = useState<Record<Agent, string | null> | null>(null)
  const [label, setLabel] = useState("")
  const nextId = useRef(1)
  const end = useRef<HTMLDivElement>(null)

  useEffect(() => {
    fetch(ROUTE, { cache: "no-store" })
      .then((r) => r.json())
      .then((body: { ok?: boolean; label?: string; agents?: { agent: Agent; provider: string | null }[] }) => {
        if (body.ok !== true || !Array.isArray(body.agents)) return
        setProviders(Object.fromEntries(body.agents.map((a) => [a.agent, a.provider])) as Record<Agent, string | null>)
        setLabel(body.label ?? "")
      })
      .catch(() => setProviders(null))
  }, [])

  useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }) }, [lines, busy])

  async function ask(target: Agent, text: string, history: Line[]) {
    setBusy(true)
    setError(null)
    const turns = [...history.slice(-18).map((l) => ({ role: l.role, text: l.role === "assistant" ? `[${NAMES[l.agent].name}] ${l.text}` : l.text })), { role: "user" as const, text }]
    try {
      const response = await fetch(ROUTE, { method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", body: JSON.stringify({ agent: target, turns, project }) })
      const body = (await response.json().catch(() => null)) as { ok?: boolean; reply?: string; provider?: string; model?: string; error?: string; fallbackFrom?: string | null } | null
      if (!response.ok || body?.ok !== true || typeof body.reply !== "string") {
        setError(body?.error ?? "The agent route did not answer.")
      } else {
        setLines((current) => [...current, { id: nextId.current++, role: "assistant", agent: target, text: body.reply as string, via: `${body.provider} · ${body.model}${body.fallbackFrom ? ` (${body.fallbackFrom} unavailable)` : ""}` }])
      }
    } catch {
      setError("Cannot reach the local Next.js server.")
    }
    setBusy(false)
  }

  function send() {
    const text = draft.trim()
    if (!text || busy) return
    const mine: Line = { id: nextId.current++, role: "user", agent, text }
    const history = lines
    setLines((current) => [...current, mine])
    setDraft("")
    void ask(agent, text, history)
  }

  /** Hands the last AURA reply to AIDEN for review. */
  function review() {
    const last = [...lines].reverse().find((l) => l.role === "assistant" && l.agent === "aura")
    if (!last || busy) return
    const text = "Review AURA's last proposal above."
    const history = lines
    setLines((current) => [...current, { id: nextId.current++, role: "user", agent: "aiden", text }])
    void ask("aiden", text, history)
  }

  const ready = providers !== null && providers[agent] !== null
  const hasProposal = lines.some((l) => l.role === "assistant" && l.agent === "aura")

  return (
    <div className={`rounded-lg border border-border bg-card/50 p-4 flex flex-col ${className}`} data-osiris-agents={providers === null ? "unavailable" : "ready"}>
      <div className="flex items-center gap-2 mb-1">
        {(["aura", "aiden"] as Agent[]).map((a) => (
          <button
            key={a}
            type="button"
            onClick={() => setAgent(a)}
            aria-pressed={agent === a}
            className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold transition-colors ${agent === a ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground hover:text-foreground"}`}
          >
            {a === "aura" ? <Sparkles className="h-3.5 w-3.5" /> : <ShieldCheck className="h-3.5 w-3.5" />}
            {NAMES[a].name}
            <span className="font-normal opacity-70">{NAMES[a].role}</span>
          </button>
        ))}
        <span className="ml-auto text-[10px] font-mono text-muted-foreground">
          {providers === null ? "not available" : providers[agent] ? `via ${providers[agent]}` : "no provider key"}
        </span>
      </div>
      <p className="text-[10px] font-mono uppercase tracking-wider text-amber-500/90 mb-3">{label || "Model replies are not approvals or evidence"}</p>

      <div className="flex-1 min-h-[180px] max-h-[420px] overflow-y-auto space-y-3 pr-1" aria-live="polite">
        {lines.length === 0 && (
          <p className="text-xs text-muted-foreground">
            Ask AURA for a plan, next tasks or an experiment design. Then press “Ask AIDEN to review” to have the proposal checked against the claims register.
          </p>
        )}
        {lines.map((line) => (
          <div key={line.id} className={line.role === "user" ? "text-right" : ""}>
            <p className="text-[10px] font-mono text-muted-foreground mb-0.5">
              {line.role === "user" ? `You → ${NAMES[line.agent].name}` : `${NAMES[line.agent].name}${line.via ? ` · ${line.via}` : ""}`}
            </p>
            <div className={`inline-block max-w-full rounded-md px-3 py-2 text-left text-sm whitespace-pre-wrap break-words ${line.role === "user" ? "bg-primary/10" : line.agent === "aura" ? "bg-muted/60" : "bg-muted/60 border-l-2 border-amber-500/70"}`}>
              {line.text}
            </div>
          </div>
        ))}
        {busy && <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Waiting for the model…</p>}
        {error && <p className="text-xs text-red-400" role="alert">{error}</p>}
        <div ref={end} />
      </div>

      <div className="mt-3 flex gap-2">
        <Textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send() } }}
          placeholder={ready ? `Message ${NAMES[agent].name}…` : "No model provider is configured on this machine."}
          disabled={!ready || busy}
          rows={2}
          className="text-sm resize-none"
          aria-label={`Message ${NAMES[agent].name}`}
        />
        <div className="flex flex-col gap-2">
          <Button size="sm" onClick={send} disabled={!ready || busy || !draft.trim()} aria-label="Send"><Send className="h-4 w-4" /></Button>
        </div>
      </div>
      <Button variant="outline" size="sm" className="mt-2 bg-transparent" onClick={review} disabled={busy || !hasProposal || providers === null || providers.aiden === null}>
        <ShieldCheck className="h-4 w-4 mr-2" /> Ask AIDEN to review
      </Button>
    </div>
  )
}
