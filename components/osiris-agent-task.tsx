"use client"

import { useState } from "react"
import { Loader2, Play, Workflow } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { DECISION_TEXT, ROLE_PURPOSE, runAgentTask, type AgentTask, type Decision } from "@/lib/osiris/agent-task"

const DECISION_STYLE: Record<Decision, string> = {
  PENDING_HUMAN_APPROVAL: "border-sky-500/60 text-sky-300 bg-sky-500/10",
  REVISION_REQUESTED: "border-amber-500/60 text-amber-300 bg-amber-500/10",
  HELD_BY_REVIEW: "border-amber-500/60 text-amber-300 bg-amber-500/10",
  QUARANTINED: "border-red-500/60 text-red-300 bg-red-500/10",
  REJECTED: "border-red-500/60 text-red-300 bg-red-500/10",
  FAILED: "border-red-500/60 text-red-300 bg-red-500/10",
}

/**
 * Hands an objective to the local OSIRIS service. OSIRIS runs AURA (proposes), AIDEN (reviews)
 * and IRIS (briefs the operator), checks each output and records the decision with a receipt.
 * This panel shows what OSIRIS returns; it runs and decides nothing itself.
 *
 * `context` is plain text about the open project, sent along with the objective.
 */
/** The backend still reports its orchestrator role as "OSIRIS"; the product shows the current name. */
const roleLabel = (role: string) => (role === "OSIRIS" ? "Quantum Agent Lab" : role)

export function OsirisAgentTask({
  context = null,
  projectId = null,
  queueProposal,
  tasks = [],
  selectedTaskId: controlledTaskId,
  onSelectTask,
  className = "",
  onTask,
}: {
  context?: string | null
  queueProposal?: (taskId: string, objective: string) => Promise<string | null>
  projectId?: string | null
  tasks?: { id: string; title: string }[]
  selectedTaskId?: string | null
  onSelectTask?: (taskId: string | null) => void
  className?: string
  onTask?: (task: AgentTask, taskId: string | null) => void
}) {
  const [objective, setObjective] = useState("")
  const [queued, setQueued] = useState(false)
  const [internalTaskId, setInternalTaskId] = useState<string>("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [task, setTask] = useState<AgentTask | null>(null)
  const [open, setOpen] = useState<string>("IRIS")
  const [allowCloud, setAllowCloud] = useState(false)

  const activeTaskId = controlledTaskId !== undefined ? (controlledTaskId ?? "") : internalTaskId
  const validTaskId = tasks.some((t) => t.id === activeTaskId) ? activeTaskId : ""

  function changeTask(next: string) {
    if (onSelectTask) onSelectTask(next || null)
    else setInternalTaskId(next)
  }

  async function run() {
    const text = objective.trim()
    if (!text || busy) return
    setBusy(true)
    setError(null)
    if (queueProposal) {
      setQueued(false)
      const message = validTaskId ? await queueProposal(validTaskId, text) : "Select a saved task."
      if (message) setError(message)
      else { setQueued(true); setObjective("") }
      setBusy(false)
      return
    }
    const linkedTask = validTaskId || null
    const scope = projectId ? { projectId, taskId: linkedTask } : undefined
    const reply = await runAgentTask(text, context, undefined, allowCloud, scope)
    if (reply.ok) {
      setTask(reply.task)
      setOpen(reply.task.agents.some((a) => a.role === "IRIS") ? "IRIS" : reply.task.agents[0]?.role ?? "AURA")
      onTask?.(reply.task, linkedTask)
    } else setError(reply.error)
    setBusy(false)
  }

  return (
    <div className={`rounded-lg border border-border bg-card/50 p-4 ${className}`} data-osiris-task={busy ? "running" : task ? "done" : "idle"}>
      <h3 className="text-sm font-semibold flex items-center gap-2"><Workflow className="h-4 w-4 text-primary" /> Quantum Agent Lab task</h3>
      <p className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground mt-1 mb-3">Quantum Agent Lab orchestrates AURA · AIDEN · IRIS</p>

      <form onSubmit={(e) => { e.preventDefault(); void run() }} className="space-y-2">
        {tasks.length > 0 && (
          <div>
            <label className="block text-[10px] font-mono uppercase tracking-wider text-muted-foreground mb-1" htmlFor="osiris-linked-task">
              Target project task {queueProposal ? "(required)" : "(optional)"}
            </label>
            <select
              id="osiris-linked-task"
              value={validTaskId}
              disabled={busy}
              onChange={(e) => changeTask(e.target.value)}
              className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
            >
              <option value="">{queueProposal ? "Choose a task" : "Project-level proposal (no specific task)"}</option>
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>{t.title}</option>
              ))}
            </select>
          </div>
        )}
        <Textarea
          value={objective}
          onChange={(e) => setObjective(e.target.value)}
          placeholder="State an objective. AURA proposes, AIDEN reviews, IRIS briefs you, and Quantum Agent Lab decides what may go to you for approval."
          rows={3}
          maxLength={4000}
          disabled={busy}
          className="text-sm"
          aria-label="Objective"
        />
        {queueProposal ? (
          <p className="text-xs text-muted-foreground">{tasks.length ? "Choose a task to queue a proposal for a local worker. No cloud calls or execution." : "Create a project and task to queue a proposal."}</p>
        ) : <label className="flex items-start gap-2 text-[11px] text-muted-foreground">
          <input type="checkbox" className="mt-0.5" checked={allowCloud} disabled={busy} onChange={(e) => setAllowCloud(e.target.checked)} />
          <span>Allow Google Gemini if a local model is unavailable. Off: restricts execution to local self-hosted models when a local Quantum Agent Lab service is connected.</span>
        </label>}
        <Button type="submit" size="sm" className="w-full" disabled={busy || !objective.trim() || Boolean(queueProposal && !validTaskId)}>
          {queueProposal ? (busy ? "Queuing…" : "Queue local proposal") : busy ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Quantum Agent Lab is running the task…</> : <><Play className="h-4 w-4 mr-2" /> Run through Quantum Agent Lab</>}
        </Button>
      </form>
      {queued && <p role="status" className="mt-2 text-xs">Proposal queued for a local worker.</p>}
      {busy && !queueProposal && <p className="mt-2 text-[11px] text-muted-foreground">Three model calls in sequence on local models; the first run loads them and can take a few minutes.</p>}
      {error && <p className="mt-3 text-xs text-red-400" role="alert">Not run. {error}</p>}

      {task && (
        <div className="mt-4 space-y-3" data-decision={task.decision}>
          <div className={`rounded-md border px-3 py-2 ${DECISION_STYLE[task.decision]}`}>
            <p className="text-xs font-mono font-semibold">{task.decision.replace(/_/g, " ")}</p>
            <p className="text-xs mt-0.5">{DECISION_TEXT[task.decision]}</p>
            <p className="text-[11px] opacity-80 mt-0.5">Quantum Agent Lab: {task.reason}</p>
          </div>

          <div>
            <div className="flex gap-1" role="tablist">
              {task.agents.map((a) => (
                <button key={a.role} type="button" role="tab" aria-selected={open === a.role} onClick={() => setOpen(a.role)}
                  className={`rounded-t-md border-b-2 px-2.5 py-1 text-xs font-semibold ${open === a.role ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
                  {roleLabel(a.role)}
                  {a.firewall !== "ACCEPT" && <span className="ml-1 text-red-400">!</span>}
                </button>
              ))}
            </div>
            {task.agents.filter((a) => a.role === open).map((a) => (
              <div key={a.role} className="rounded-b-md rounded-tr-md bg-muted/40 p-3">
                <p className="text-[10px] font-mono text-muted-foreground mb-2">
                  {roleLabel(a.role)} {ROLE_PURPOSE[a.role]} · {a.provider} · firewall {a.firewall} · model output, not evidence
                </p>
                {a.route && (
                  <p className={`text-[10px] font-mono mb-2 ${a.route.leftDevice ? "text-amber-300" : "text-muted-foreground"}`} data-left-device={a.route.leftDevice}>
                    {a.route.leftDevice ? "Sent to the cloud" : "Ran on this machine"} · {a.route.runtime} · {a.route.resolvedModel}
                    {a.route.digest ? ` · ${a.route.digest.slice(0, 12)}` : ""}{a.route.fallbackUsed ? " · fallback from the first choice" : ""} · execution authority: none
                  </p>
                )}
                <div className="max-h-[320px] overflow-y-auto text-sm whitespace-pre-wrap break-words">{a.text}</div>
                {a.findings.length > 0 && (
                  <ul className="mt-2 space-y-1 border-t border-border pt-2">
                    {a.findings.map((f, i) => (
                      <li key={i} className="text-[11px] text-red-300"><span className="font-mono">{f.verdict}</span> · {f.reason}: “{f.sentence}”</li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>

          <details className="rounded-md border border-border">
            <summary className="cursor-pointer px-3 py-2 text-xs font-mono text-muted-foreground">Task events ({task.events.length}) · {task.taskId}</summary>
            <ol className="px-3 pb-2 space-y-0.5">
              {task.events.map((e) => (
                <li key={e.seq} className="text-[11px] font-mono break-words">
                  <span className="text-muted-foreground">{String(e.seq).padStart(2, "0")}</span>{" "}
                  <span className={e.actor === "OSIRIS" ? "text-primary" : "text-foreground"}>{roleLabel(e.actor)}</span>{" "}
                  {e.event} <span className="text-muted-foreground">— {e.detail}</span>
                </li>
              ))}
            </ol>
          </details>

          <p className="text-[11px] font-mono text-muted-foreground break-all">
            receipt {task.receipt.kind} {task.receipt.hash} · {task.receipt.chainValid ? "chain valid" : "CHAIN NOT VALID"}
          </p>
          {task.savedDisposition && (
            <p className="text-[11px] font-mono text-emerald-400 break-all" data-saved-disposition={task.savedDisposition.id}>
              Saved to the workspace disposition ledger ({task.savedDisposition.id.slice(0, 8)}…) · executed: false
            </p>
          )}
        </div>
      )}
    </div>
  )
}
