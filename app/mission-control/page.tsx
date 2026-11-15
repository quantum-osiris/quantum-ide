"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import Link from "next/link"
import {
  Archive, ArchiveRestore, ArrowLeft, ArrowRight, BookOpen, CheckCircle2, Circle, Code2, FlaskConical,
  FolderPlus, Flag, ListTodo, Plus, Terminal, Trash2, Waypoints,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { OsirisServiceState } from "@/components/osiris-service-state"
import { OsirisAgentTask } from "@/components/osiris-agent-task"
import {
  GOVERNANCE_STATES, RESEARCH_KINDS, TASK_COLUMNS, summarise,
  type GovernanceState, type MissionState, type Project, type ResearchKind, type TaskColumn,
} from "@/lib/osiris/mission-store"

const ROUTE = "/api/mission"

const COLUMN_LABELS: Record<TaskColumn, string> = { todo: "To do", doing: "In progress", done: "Done" }

const STATE_STYLE: Record<GovernanceState, string> = {
  proposed: "border-border text-muted-foreground",
  approved: "border-sky-500/60 text-sky-400",
  verified: "border-emerald-500/60 text-emerald-400",
  unverified: "border-amber-500/60 text-amber-400",
}
const STATE_HELP: Record<GovernanceState, string> = {
  proposed: "Written down. Not approved.",
  approved: "Approved by the operator on this machine.",
  verified: "A receipt from the OSIRIS service is attached.",
  unverified: "Work without a receipt.",
}

const WORKSPACE_LINKS = [
  { href: "/ide-platform/editor", label: "Editor", icon: Code2 },
  { href: "/ide-platform/terminal", label: "Terminal", icon: Terminal },
  { href: "/dna-notebook", label: "Notebook", icon: BookOpen },
  { href: "/osiris-bridge", label: "Bridge", icon: Waypoints },
]

const when = (iso: string) => iso.replace("T", " ").slice(0, 16)

/** The open project as plain text, sent to AURA and AIDEN as context. */
function describe(project: Project): string {
  const lines = [`Project: ${project.name}`, project.description && `Description: ${project.description}`]
  for (const column of TASK_COLUMNS) {
    const tasks = project.tasks.filter((t) => t.column === column)
    if (tasks.length) lines.push(`Tasks, ${COLUMN_LABELS[column]}: ${tasks.map((t) => t.title).join("; ")}`)
  }
  if (project.milestones.length) lines.push(`Milestones: ${project.milestones.map((m) => `${m.title}${m.due ? ` (due ${m.due})` : ""}${m.done ? " [reached]" : ""}`).join("; ")}`)
  for (const record of project.research) lines.push(`Research ${record.kind} [${record.state}${record.receiptHash ? `, receipt ${record.receiptHash.slice(0, 16)}` : ""}]: ${record.title}${record.statement ? ` -- ${record.statement}` : ""}`)
  return lines.filter(Boolean).join("\n")
}

export default function MissionControlPage() {
  const [state, setState] = useState<MissionState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [showArchived, setShowArchived] = useState(false)
  const [tab, setTab] = useState<"board" | "milestones" | "research" | "activity">("board")

  const [newName, setNewName] = useState("")
  const [newDescription, setNewDescription] = useState("")
  const [taskTitle, setTaskTitle] = useState("")
  const [milestoneTitle, setMilestoneTitle] = useState("")
  const [milestoneDue, setMilestoneDue] = useState("")
  const [researchKind, setResearchKind] = useState<ResearchKind>("hypothesis")
  const [researchTitle, setResearchTitle] = useState("")
  const [researchStatement, setResearchStatement] = useState("")
  const [receiptDraft, setReceiptDraft] = useState<Record<string, string>>({})
  const [editing, setEditing] = useState(false)
  const [editName, setEditName] = useState("")
  const [editDescription, setEditDescription] = useState("")

  const accept = useCallback((body: { ok?: boolean; state?: MissionState; error?: string } | null, fallback: string) => {
    if (body?.ok === true && body.state) { setState(body.state); setError(null); return true }
    setError(body?.error ?? fallback)
    return false
  }, [])

  useEffect(() => {
    fetch(ROUTE, { cache: "no-store" })
      .then((r) => r.json())
      .then((body) => accept(body, "Could not load projects."))
      .catch(() => setError("Cannot reach the local Next.js server."))
  }, [accept])

  const send = useCallback(async (action: Record<string, unknown>) => {
    try {
      const response = await fetch(ROUTE, { method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", body: JSON.stringify(action) })
      return accept(await response.json().catch(() => null), "Could not save.")
    } catch {
      setError("Cannot reach the local Next.js server.")
      return false
    }
  }, [accept])

  const projects = useMemo(() => (state?.projects ?? []).filter((p) => showArchived || !p.archived), [state, showArchived])
  const project = useMemo(() => state?.projects.find((p) => p.id === selected) ?? null, [state, selected])
  const archivedCount = (state?.projects ?? []).filter((p) => p.archived).length

  useEffect(() => {
    if (state && !project) setSelected(projects[0]?.id ?? null)
  }, [state, project, projects])

  async function createProject() {
    if (!newName.trim()) return
    const before = new Set((state?.projects ?? []).map((p) => p.id))
    try {
      const response = await fetch(ROUTE, { method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", body: JSON.stringify({ type: "project.create", name: newName, description: newDescription }) })
      const body = (await response.json().catch(() => null)) as { ok?: boolean; state?: MissionState; error?: string } | null
      if (accept(body, "Could not save.") && body?.state) {
        const created = body.state.projects.find((p) => !before.has(p.id))
        if (created) setSelected(created.id)
        setNewName(""); setNewDescription(""); setTab("board")
      }
    } catch { setError("Cannot reach the local Next.js server.") }
  }

  const summary = project ? summarise(project) : null
  const act = (action: Record<string, unknown>) => send({ ...action, projectId: project?.id })

  return (
    <div className="min-h-screen bg-background" data-mission-control={state ? "loaded" : "loading"}>
      <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-6">
        <header className="flex flex-wrap items-end gap-4 mb-6">
          <div>
            <p className="text-[10px] font-mono uppercase tracking-widest text-primary mb-1">DNA-Lang Quantum IDE</p>
            <h1 className="text-2xl sm:text-3xl font-bold">Mission Control</h1>
            <p className="text-sm text-muted-foreground mt-1">Projects, tasks and research records, saved on this machine. Evidence comes from the OSIRIS service.</p>
          </div>
          <nav className="ml-auto flex flex-wrap gap-2" aria-label="Workspace">
            {WORKSPACE_LINKS.map((link) => (
              <Link key={link.href} href={link.href}>
                <Button variant="outline" size="sm" className="bg-transparent"><link.icon className="h-4 w-4 mr-2" />{link.label}</Button>
              </Link>
            ))}
          </nav>
        </header>

        {error && <p className="mb-4 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-300" role="alert">{error}</p>}

        <div className="grid gap-6 lg:grid-cols-[260px_minmax(0,1fr)_360px]">
          {/* Projects */}
          <aside className="space-y-4">
            <div className="rounded-lg border border-border bg-card/50 p-4">
              <h2 className="text-sm font-semibold flex items-center gap-2 mb-3"><FolderPlus className="h-4 w-4 text-primary" /> New project</h2>
              <form onSubmit={(e) => { e.preventDefault(); void createProject() }} className="space-y-2">
                <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Project name" maxLength={120} aria-label="Project name" />
                <Textarea value={newDescription} onChange={(e) => setNewDescription(e.target.value)} placeholder="What is it for? (optional)" rows={2} className="text-sm resize-none" aria-label="Project description" />
                <Button type="submit" size="sm" className="w-full" disabled={!newName.trim()}><Plus className="h-4 w-4 mr-1" /> Create project</Button>
              </form>
            </div>

            <div className="rounded-lg border border-border bg-card/50 p-2">
              <div className="flex items-center justify-between px-2 py-1">
                <h2 className="text-xs font-mono uppercase tracking-wider text-muted-foreground">Projects</h2>
                {archivedCount > 0 && (
                  <button type="button" className="text-[11px] text-muted-foreground hover:text-foreground" onClick={() => setShowArchived((v) => !v)}>
                    {showArchived ? "Hide archived" : `Show archived (${archivedCount})`}
                  </button>
                )}
              </div>
              {state === null && !error && <p className="px-2 py-3 text-xs text-muted-foreground">Loading…</p>}
              {state !== null && projects.length === 0 && <p className="px-2 py-3 text-xs text-muted-foreground">No projects yet. Create the first one above.</p>}
              <ul className="space-y-1">
                {projects.map((p) => {
                  const s = summarise(p)
                  return (
                    <li key={p.id}>
                      <button
                        type="button"
                        onClick={() => { setSelected(p.id); setEditing(false) }}
                        aria-current={p.id === selected ? "true" : undefined}
                        className={`w-full rounded-md px-2 py-2 text-left transition-colors ${p.id === selected ? "bg-primary/10 text-foreground" : "hover:bg-muted/60 text-muted-foreground"}`}
                      >
                        <span className="block text-sm font-medium truncate">{p.name}{p.archived && <span className="ml-2 text-[10px] font-mono uppercase">archived</span>}</span>
                        <span className="block text-[11px] font-mono opacity-80">{s.tasks.done}/{s.tasks.total} tasks · {s.research.verified} verified</span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>
          </aside>

          {/* Selected project */}
          <main className="min-w-0">
            {!project && state !== null && (
              <div className="rounded-lg border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
                Create a project to start tracking tasks, milestones and research.
              </div>
            )}
            {project && summary && (
              <div className="space-y-4" data-project={project.id}>
                <div className="rounded-lg border border-border bg-card/50 p-4">
                  {editing ? (
                    <form className="space-y-2" onSubmit={async (e) => { e.preventDefault(); if (await act({ type: "project.update", name: editName, description: editDescription })) setEditing(false) }}>
                      <Input value={editName} onChange={(e) => setEditName(e.target.value)} maxLength={120} aria-label="Project name" />
                      <Textarea value={editDescription} onChange={(e) => setEditDescription(e.target.value)} rows={3} className="text-sm" aria-label="Project description" />
                      <div className="flex gap-2">
                        <Button type="submit" size="sm" disabled={!editName.trim()}>Save</Button>
                        <Button type="button" size="sm" variant="outline" className="bg-transparent" onClick={() => setEditing(false)}>Cancel</Button>
                      </div>
                    </form>
                  ) : (
                    <div className="flex flex-wrap items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <h2 className="text-xl font-semibold break-words">{project.name}</h2>
                        {project.description && <p className="text-sm text-muted-foreground mt-1 whitespace-pre-wrap break-words">{project.description}</p>}
                        <p className="text-[11px] font-mono text-muted-foreground mt-2">created {when(project.createdAt)} · updated {when(project.updatedAt)} UTC</p>
                      </div>
                      <div className="flex gap-2">
                        <Button size="sm" variant="outline" className="bg-transparent" onClick={() => { setEditName(project.name); setEditDescription(project.description); setEditing(true) }}>Edit</Button>
                        {project.archived
                          ? <Button size="sm" variant="outline" className="bg-transparent" onClick={() => act({ type: "project.restore" })}><ArchiveRestore className="h-4 w-4 mr-1" /> Restore</Button>
                          : <Button size="sm" variant="outline" className="bg-transparent" onClick={() => act({ type: "project.archive" })}><Archive className="h-4 w-4 mr-1" /> Archive</Button>}
                      </div>
                    </div>
                  )}
                  <dl className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
                    <div className="rounded-md bg-muted/40 py-2"><dt className="text-[10px] font-mono uppercase text-muted-foreground">Tasks done</dt><dd className="text-lg font-mono">{summary.tasks.done}/{summary.tasks.total}</dd></div>
                    <div className="rounded-md bg-muted/40 py-2"><dt className="text-[10px] font-mono uppercase text-muted-foreground">Milestones</dt><dd className="text-lg font-mono">{summary.milestones.done}/{summary.milestones.total}</dd></div>
                    <div className="rounded-md bg-muted/40 py-2"><dt className="text-[10px] font-mono uppercase text-muted-foreground">Verified</dt><dd className="text-lg font-mono text-emerald-400">{summary.research.verified}</dd></div>
                    <div className="rounded-md bg-muted/40 py-2"><dt className="text-[10px] font-mono uppercase text-muted-foreground">Not verified</dt><dd className="text-lg font-mono text-amber-400">{summary.research.proposed + summary.research.approved + summary.research.unverified}</dd></div>
                  </dl>
                </div>

                <div className="flex flex-wrap gap-1 border-b border-border" role="tablist">
                  {([["board", "Task board", ListTodo], ["milestones", "Milestones", Flag], ["research", "Research", FlaskConical], ["activity", "Activity", Circle]] as const).map(([id, label, Icon]) => (
                    <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
                      className={`flex items-center gap-2 px-3 py-2 text-sm border-b-2 -mb-px transition-colors ${tab === id ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
                      <Icon className="h-4 w-4" />{label}
                    </button>
                  ))}
                </div>

                {tab === "board" && (
                  <section aria-label="Task board">
                    <form className="flex gap-2 mb-3" onSubmit={async (e) => { e.preventDefault(); if (taskTitle.trim() && await act({ type: "task.add", title: taskTitle })) setTaskTitle("") }}>
                      <Input value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} placeholder="Add a task" maxLength={200} aria-label="Task title" />
                      <Button type="submit" size="sm" disabled={!taskTitle.trim()}><Plus className="h-4 w-4 mr-1" /> Add</Button>
                    </form>
                    <div className="grid gap-3 md:grid-cols-3">
                      {TASK_COLUMNS.map((column, index) => (
                        <div key={column} className="rounded-lg border border-border bg-card/30 p-3" data-column={column}>
                          <h3 className="text-xs font-mono uppercase tracking-wider text-muted-foreground mb-2">{COLUMN_LABELS[column]} · {project.tasks.filter((t) => t.column === column).length}</h3>
                          <ul className="space-y-2 min-h-[60px]">
                            {project.tasks.filter((t) => t.column === column).map((task) => (
                              <li key={task.id} className="rounded-md border border-border bg-background/60 p-2">
                                <p className="text-sm break-words">{task.title}</p>
                                <div className="mt-2 flex items-center gap-1">
                                  <Button size="sm" variant="ghost" className="h-7 px-2" disabled={index === 0} aria-label="Move left" onClick={() => act({ type: "task.move", taskId: task.id, column: TASK_COLUMNS[index - 1] })}><ArrowLeft className="h-3.5 w-3.5" /></Button>
                                  <Button size="sm" variant="ghost" className="h-7 px-2" disabled={index === TASK_COLUMNS.length - 1} aria-label="Move right" onClick={() => act({ type: "task.move", taskId: task.id, column: TASK_COLUMNS[index + 1] })}><ArrowRight className="h-3.5 w-3.5" /></Button>
                                  <Button size="sm" variant="ghost" className="h-7 px-2 ml-auto text-muted-foreground" aria-label="Remove task" onClick={() => act({ type: "task.remove", taskId: task.id })}><Trash2 className="h-3.5 w-3.5" /></Button>
                                </div>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {tab === "milestones" && (
                  <section aria-label="Milestones" className="space-y-3">
                    <form className="flex flex-wrap gap-2" onSubmit={async (e) => { e.preventDefault(); if (milestoneTitle.trim() && await act({ type: "milestone.add", title: milestoneTitle, due: milestoneDue })) { setMilestoneTitle(""); setMilestoneDue("") } }}>
                      <Input value={milestoneTitle} onChange={(e) => setMilestoneTitle(e.target.value)} placeholder="Add a milestone" maxLength={200} className="flex-1 min-w-[200px]" aria-label="Milestone title" />
                      <Input type="date" value={milestoneDue} onChange={(e) => setMilestoneDue(e.target.value)} className="w-[170px]" aria-label="Due date" />
                      <Button type="submit" size="sm" disabled={!milestoneTitle.trim()}><Plus className="h-4 w-4 mr-1" /> Add</Button>
                    </form>
                    {project.milestones.length === 0 && <p className="text-sm text-muted-foreground">No milestones yet.</p>}
                    <ul className="space-y-2">
                      {project.milestones.map((m) => (
                        <li key={m.id} className="flex items-center gap-3 rounded-md border border-border bg-card/30 p-3">
                          <button type="button" onClick={() => act({ type: "milestone.toggle", milestoneId: m.id })} aria-label={m.done ? "Reopen milestone" : "Mark milestone reached"}>
                            {m.done ? <CheckCircle2 className="h-5 w-5 text-emerald-400" /> : <Circle className="h-5 w-5 text-muted-foreground" />}
                          </button>
                          <span className={`flex-1 text-sm break-words ${m.done ? "line-through text-muted-foreground" : ""}`}>{m.title}</span>
                          {m.due && <span className="text-xs font-mono text-muted-foreground">due {m.due}</span>}
                          <Button size="sm" variant="ghost" className="h-7 px-2 text-muted-foreground" aria-label="Remove milestone" onClick={() => act({ type: "milestone.remove", milestoneId: m.id })}><Trash2 className="h-3.5 w-3.5" /></Button>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}

                {tab === "research" && (
                  <section aria-label="Research" className="space-y-3">
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                      {GOVERNANCE_STATES.map((s) => <span key={s}><Badge variant="outline" className={`mr-1 ${STATE_STYLE[s]}`}>{s}</Badge>{STATE_HELP[s]}</span>)}
                    </div>
                    <form className="rounded-lg border border-border bg-card/30 p-3 space-y-2" onSubmit={async (e) => { e.preventDefault(); if (researchTitle.trim() && await act({ type: "research.add", kind: researchKind, title: researchTitle, statement: researchStatement })) { setResearchTitle(""); setResearchStatement("") } }}>
                      <div className="flex flex-wrap gap-2">
                        <select value={researchKind} onChange={(e) => setResearchKind(e.target.value as ResearchKind)} className="h-9 rounded-md border border-input bg-background px-2 text-sm" aria-label="Record kind">
                          {RESEARCH_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
                        </select>
                        <Input value={researchTitle} onChange={(e) => setResearchTitle(e.target.value)} placeholder="Title" maxLength={200} className="flex-1 min-w-[200px]" aria-label="Research title" />
                      </div>
                      <Textarea value={researchStatement} onChange={(e) => setResearchStatement(e.target.value)} placeholder="Statement: what is claimed or tested, and what would count as evidence" rows={2} className="text-sm" aria-label="Statement" />
                      <Button type="submit" size="sm" disabled={!researchTitle.trim()}><Plus className="h-4 w-4 mr-1" /> Propose</Button>
                    </form>
                    {project.research.length === 0 && <p className="text-sm text-muted-foreground">No research records yet. A new record starts as “proposed”.</p>}
                    <ul className="space-y-2">
                      {project.research.map((r) => (
                        <li key={r.id} className="rounded-md border border-border bg-card/30 p-3" data-research-state={r.state}>
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="outline" className="font-mono text-[10px] uppercase">{r.kind}</Badge>
                            <span className="text-sm font-medium break-words flex-1 min-w-[160px]">{r.title}</span>
                            <Badge variant="outline" className={STATE_STYLE[r.state]}>{r.state}</Badge>
                          </div>
                          {r.statement && <p className="mt-2 text-sm text-muted-foreground whitespace-pre-wrap break-words">{r.statement}</p>}
                          {r.receiptHash && <p className="mt-2 text-[11px] font-mono text-emerald-400 break-all">receipt {r.receiptHash}</p>}
                          <div className="mt-3 flex flex-wrap items-center gap-2">
                            {r.state === "proposed" && <Button size="sm" variant="outline" className="bg-transparent" onClick={() => act({ type: "research.approve", recordId: r.id })}>Approve</Button>}
                            {(r.state === "approved" || r.state === "unverified") && (
                              <form className="flex flex-1 min-w-[260px] gap-2" onSubmit={async (e) => { e.preventDefault(); if (await act({ type: "research.verify", recordId: r.id, receiptHash: receiptDraft[r.id] ?? "" })) setReceiptDraft((d) => ({ ...d, [r.id]: "" })) }}>
                                <Input value={receiptDraft[r.id] ?? ""} onChange={(e) => setReceiptDraft((d) => ({ ...d, [r.id]: e.target.value }))} placeholder="Receipt hash from the OSIRIS service (64 hex)" className="font-mono text-xs" aria-label="Receipt hash" />
                                <Button type="submit" size="sm" variant="outline" className="bg-transparent" disabled={!(receiptDraft[r.id] ?? "").trim()}>Attach evidence</Button>
                              </form>
                            )}
                            {(r.state === "approved" || r.state === "verified") && <Button size="sm" variant="ghost" onClick={() => act({ type: "research.unverify", recordId: r.id })}>Mark unverified</Button>}
                            <Button size="sm" variant="ghost" className="ml-auto h-7 px-2 text-muted-foreground" aria-label="Remove record" onClick={() => act({ type: "research.remove", recordId: r.id })}><Trash2 className="h-3.5 w-3.5" /></Button>
                          </div>
                        </li>
                      ))}
                    </ul>
                    <p className="text-[11px] text-muted-foreground">
                      “Verified” is only set when the receipt hash is in the OSIRIS service’s receipt chain. Run a cell in the <Link href="/dna-notebook" className="underline">Notebook</Link> or <code>express bell.dna</code> in the <Link href="/ide-platform/terminal" className="underline">Terminal</Link>, then copy the full hash from <code>osiris receipts</code>.
                    </p>
                  </section>
                )}

                {tab === "activity" && (
                  <section aria-label="Activity">
                    <ul className="space-y-1">
                      {project.activity.map((a, i) => (
                        <li key={`${a.ts}-${i}`} className="flex gap-3 text-sm"><span className="font-mono text-[11px] text-muted-foreground whitespace-nowrap pt-0.5">{when(a.ts)}</span><span className="break-words min-w-0">{a.text}</span></li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>
            )}
          </main>

          {/* Governance and agents */}
          <aside className="space-y-4">
            <OsirisServiceState className="bg-card/50" />
            <OsirisAgentTask context={project ? describe(project) : null} />
          </aside>
        </div>
      </div>
    </div>
  )
}
