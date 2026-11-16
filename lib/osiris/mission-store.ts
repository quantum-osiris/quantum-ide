/**
 * Mission Control data model: projects, tasks, milestones, research records and an activity log.
 *
 * Every change is a pure function `apply(state, action, context) -> state`. The server route
 * loads the state from disk, applies one action and writes it back (see mission-file.ts).
 *
 * Governance states on a research record:
 *   proposed    written down, nobody has approved it
 *   approved    the operator pressed Approve on this machine (recorded with the time)
 *   verified    a receipt from the local OSIRIS service is attached; the route only allows
 *               this when the receipt hash is in the service's receipt chain at that moment
 *   unverified  work was done but there is no receipt for it
 * Nothing here marks itself verified: `context.receiptKnown` is supplied by the server.
 *
 * No imports and only erasable TypeScript, so `node --test` can load it.
 */
export const TASK_COLUMNS = ["todo", "doing", "done"] as const
export type TaskColumn = (typeof TASK_COLUMNS)[number]

export const RESEARCH_KINDS = ["program", "hypothesis", "experiment"] as const
export type ResearchKind = (typeof RESEARCH_KINDS)[number]

export const GOVERNANCE_STATES = ["proposed", "approved", "verified", "unverified"] as const
export type GovernanceState = (typeof GOVERNANCE_STATES)[number]

export const COUNCIL_DECISIONS = [
  "PENDING_HUMAN_APPROVAL",
  "REVISION_REQUESTED",
  "HELD_BY_REVIEW",
  "QUARANTINED",
  "REJECTED",
  "FAILED",
] as const
export type CouncilDecision = (typeof COUNCIL_DECISIONS)[number]

export interface Task { id: string; title: string; column: TaskColumn; createdAt: string; updatedAt: string }
export interface Milestone { id: string; title: string; due: string | null; done: boolean; createdAt: string }
export interface ResearchRecord {
  id: string
  kind: ResearchKind
  title: string
  statement: string
  state: GovernanceState
  /** Hash of a receipt in the OSIRIS service's chain; set only together with state "verified". */
  receiptHash: string | null
  createdAt: string
  updatedAt: string
}
export interface SavedDisposition {
  id: string
  taskId: string | null
  councilTaskId: string
  objectiveExcerpt: string
  decision: CouncilDecision
  reason: string
  aidenVerdict: "PROCEED" | "REVISE" | "STOP" | null
  receiptHash: string
  createdAt: string
}
export interface Activity { ts: string; text: string }
export interface Project {
  id: string
  name: string
  description: string
  archived: boolean
  createdAt: string
  updatedAt: string
  tasks: Task[]
  milestones: Milestone[]
  research: ResearchRecord[]
  dispositions?: SavedDisposition[]
  activity: Activity[]
}
export interface MissionState { schema: "osiris-mission-control/v1"; projects: Project[] }

export const EMPTY_STATE: MissionState = { schema: "osiris-mission-control/v1", projects: [] }

export interface ApplyContext {
  /** ISO time of the change. */
  now: string
  /** A new unique id. */
  newId: () => string
  /** True only if the server found `action.receiptHash` in the OSIRIS service's receipt chain. */
  receiptKnown?: boolean
}

export class MissionError extends Error {}

const MAX = { name: 120, description: 2000, title: 200, statement: 4000, projects: 200, items: 500, activity: 200 }

function text(value: unknown, label: string, max: number, required = true): string {
  if (typeof value !== "string") { if (required) throw new MissionError(`${label} is required.`); return "" }
  const trimmed = value.trim()
  if (required && !trimmed) throw new MissionError(`${label} is required.`)
  if (trimmed.length > max) throw new MissionError(`${label} is longer than ${max} characters.`)
  return trimmed
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) throw new MissionError(`${label} must be one of: ${allowed.join(", ")}.`)
  return value as T
}

/** Checks the shape of a state read from disk. Anything else is refused, never repaired silently. */
export function isMissionState(value: unknown): value is MissionState {
  const state = value as MissionState | null
  if (!state || typeof state !== "object" || state.schema !== "osiris-mission-control/v1" || !Array.isArray(state.projects)) return false
  return state.projects.every((p) =>
    p && typeof p.id === "string" && typeof p.name === "string" && typeof p.archived === "boolean" &&
    Array.isArray(p.tasks) && Array.isArray(p.milestones) && Array.isArray(p.research) &&
    (p.dispositions === undefined || Array.isArray(p.dispositions)) && Array.isArray(p.activity))
}

type Action = Record<string, unknown>

function editProject(state: MissionState, action: Action, ctx: ApplyContext, note: string | null, change: (p: Project) => Project): MissionState {
  const id = action.projectId
  const project = state.projects.find((p) => p.id === id)
  if (!project) throw new MissionError("No such project.")
  const changed = change(project)
  const activity = note ? [{ ts: ctx.now, text: note }, ...changed.activity].slice(0, MAX.activity) : changed.activity
  const next = { ...changed, updatedAt: ctx.now, activity }
  return { ...state, projects: state.projects.map((p) => (p.id === id ? next : p)) }
}

function find<T extends { id: string }>(items: T[], id: unknown, label: string): T {
  const item = items.find((i) => i.id === id)
  if (!item) throw new MissionError(`No such ${label}.`)
  return item
}

export const ACTIONS = [
  "project.create", "project.update", "project.archive", "project.restore",
  "task.add", "task.move", "task.remove",
  "milestone.add", "milestone.toggle", "milestone.remove",
  "research.add", "research.approve", "research.verify", "research.unverify", "research.remove",
  "disposition.record",
] as const

export function apply(state: MissionState, action: Action, ctx: ApplyContext): MissionState {
  switch (action.type) {
    case "project.create": {
      if (state.projects.length >= MAX.projects) throw new MissionError("Too many projects.")
      const name = text(action.name, "Project name", MAX.name)
      const project: Project = {
        id: ctx.newId(), name, description: text(action.description, "Description", MAX.description, false),
        archived: false, createdAt: ctx.now, updatedAt: ctx.now,
        tasks: [], milestones: [], research: [], dispositions: [], activity: [{ ts: ctx.now, text: `Project created: ${name}` }],
      }
      return { ...state, projects: [project, ...state.projects] }
    }
    case "project.update": {
      const name = text(action.name, "Project name", MAX.name)
      const description = text(action.description, "Description", MAX.description, false)
      return editProject(state, action, ctx, "Project details updated", (p) => ({ ...p, name, description }))
    }
    case "project.archive":
      return editProject(state, action, ctx, "Project archived", (p) => ({ ...p, archived: true }))
    case "project.restore":
      return editProject(state, action, ctx, "Project restored", (p) => ({ ...p, archived: false }))

    case "task.add": {
      const title = text(action.title, "Task title", MAX.title)
      const column = action.column === undefined ? "todo" : oneOf(action.column, TASK_COLUMNS, "Column")
      return editProject(state, action, ctx, `Task added: ${title}`, (p) => {
        if (p.tasks.length >= MAX.items) throw new MissionError("Too many tasks.")
        return { ...p, tasks: [...p.tasks, { id: ctx.newId(), title, column, createdAt: ctx.now, updatedAt: ctx.now }] }
      })
    }
    case "task.move": {
      const column = oneOf(action.column, TASK_COLUMNS, "Column")
      const project = find(state.projects, action.projectId, "project")
      const task = find(project.tasks, action.taskId, "task")
      return editProject(state, action, ctx, `Task moved to ${column}: ${task.title}`, (p) => ({
        ...p, tasks: p.tasks.map((t) => (t.id === task.id ? { ...t, column, updatedAt: ctx.now } : t)),
      }))
    }
    case "task.remove": {
      const project = find(state.projects, action.projectId, "project")
      const task = find(project.tasks, action.taskId, "task")
      return editProject(state, action, ctx, `Task removed: ${task.title}`, (p) => ({ ...p, tasks: p.tasks.filter((t) => t.id !== task.id) }))
    }

    case "milestone.add": {
      const title = text(action.title, "Milestone title", MAX.title)
      const due = action.due === undefined || action.due === null || action.due === "" ? null : text(action.due, "Due date", 10)
      if (due !== null && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new MissionError("Due date must be YYYY-MM-DD.")
      return editProject(state, action, ctx, `Milestone added: ${title}`, (p) => {
        if (p.milestones.length >= MAX.items) throw new MissionError("Too many milestones.")
        return { ...p, milestones: [...p.milestones, { id: ctx.newId(), title, due, done: false, createdAt: ctx.now }] }
      })
    }
    case "milestone.toggle": {
      const project = find(state.projects, action.projectId, "project")
      const milestone = find(project.milestones, action.milestoneId, "milestone")
      return editProject(state, action, ctx, `Milestone ${milestone.done ? "reopened" : "reached"}: ${milestone.title}`, (p) => ({
        ...p, milestones: p.milestones.map((m) => (m.id === milestone.id ? { ...m, done: !m.done } : m)),
      }))
    }
    case "milestone.remove": {
      const project = find(state.projects, action.projectId, "project")
      const milestone = find(project.milestones, action.milestoneId, "milestone")
      return editProject(state, action, ctx, `Milestone removed: ${milestone.title}`, (p) => ({ ...p, milestones: p.milestones.filter((m) => m.id !== milestone.id) }))
    }

    case "research.add": {
      const kind = oneOf(action.kind, RESEARCH_KINDS, "Kind")
      const title = text(action.title, "Title", MAX.title)
      const statement = text(action.statement, "Statement", MAX.statement, false)
      return editProject(state, action, ctx, `Research ${kind} proposed: ${title}`, (p) => {
        if (p.research.length >= MAX.items) throw new MissionError("Too many research records.")
        const record: ResearchRecord = { id: ctx.newId(), kind, title, statement, state: "proposed", receiptHash: null, createdAt: ctx.now, updatedAt: ctx.now }
        return { ...p, research: [...p.research, record] }
      })
    }
    case "research.approve": {
      const project = find(state.projects, action.projectId, "project")
      const record = find(project.research, action.recordId, "research record")
      if (record.state !== "proposed") throw new MissionError("Only a proposed record can be approved.")
      return editProject(state, action, ctx, `Approved by the operator: ${record.title}`, (p) => ({
        ...p, research: p.research.map((r) => (r.id === record.id ? { ...r, state: "approved" as const, updatedAt: ctx.now } : r)),
      }))
    }
    case "research.verify": {
      const project = find(state.projects, action.projectId, "project")
      const record = find(project.research, action.recordId, "research record")
      const hash = typeof action.receiptHash === "string" ? action.receiptHash.trim().toLowerCase() : ""
      if (!/^[0-9a-f]{64}$/.test(hash)) throw new MissionError("A receipt hash is 64 hexadecimal characters.")
      if (record.state !== "approved" && record.state !== "unverified") throw new MissionError("Approve the record before attaching evidence.")
      if (ctx.receiptKnown !== true) throw new MissionError("That receipt is not in the OSIRIS service's receipt chain. Nothing was marked verified.")
      return editProject(state, action, ctx, `Evidence attached (receipt ${hash.slice(0, 16)}...): ${record.title}`, (p) => ({
        ...p, research: p.research.map((r) => (r.id === record.id ? { ...r, state: "verified" as const, receiptHash: hash, updatedAt: ctx.now } : r)),
      }))
    }
    case "research.unverify": {
      const project = find(state.projects, action.projectId, "project")
      const record = find(project.research, action.recordId, "research record")
      if (record.state !== "approved" && record.state !== "verified") throw new MissionError("Only an approved or verified record can be marked unverified.")
      return editProject(state, action, ctx, `Marked unverified (no receipt): ${record.title}`, (p) => ({
        ...p, research: p.research.map((r) => (r.id === record.id ? { ...r, state: "unverified" as const, receiptHash: null, updatedAt: ctx.now } : r)),
      }))
    }
    case "research.remove": {
      const project = find(state.projects, action.projectId, "project")
      const record = find(project.research, action.recordId, "research record")
      return editProject(state, action, ctx, `Research record removed: ${record.title}`, (p) => ({ ...p, research: p.research.filter((r) => r.id !== record.id) }))
    }
    case "disposition.record": {
      const project = find(state.projects, action.projectId, "project")
      const taskIdRaw = action.taskId === null || action.taskId === undefined || action.taskId === "" ? null : text(action.taskId, "Task id", 120)
      if (taskIdRaw !== null) find(project.tasks, taskIdRaw, "task")
      const councilTaskId = text(action.councilTaskId, "Council task id", 120)
      const objectiveExcerpt = text(action.objectiveExcerpt, "Objective", 280)
      const decision = oneOf(action.decision, COUNCIL_DECISIONS, "Decision")
      const reason = text(action.reason, "Reason", 2000, false)
      const verdictRaw = action.aidenVerdict ?? null
      if (verdictRaw !== null && verdictRaw !== "PROCEED" && verdictRaw !== "REVISE" && verdictRaw !== "STOP") {
        throw new MissionError("Invalid AIDEN verdict.")
      }
      const hash = typeof action.receiptHash === "string" ? action.receiptHash.trim().toLowerCase() : ""
      if (!/^[0-9a-f]{64}$/.test(hash)) throw new MissionError("A receipt hash is 64 hexadecimal characters.")
      if (ctx.receiptKnown !== true) throw new MissionError("That receipt is not in the OSIRIS service's receipt chain. Disposition was not saved.")
      const existing = project.dispositions ?? []
      if (existing.length >= MAX.items) throw new MissionError("Too many dispositions.")
      const entry: SavedDisposition = {
        id: ctx.newId(),
        taskId: taskIdRaw,
        councilTaskId,
        objectiveExcerpt,
        decision,
        reason,
        aidenVerdict: verdictRaw,
        receiptHash: hash,
        createdAt: ctx.now,
      }
      return editProject(
        state,
        action,
        ctx,
        `OSIRIS disposition saved (${decision}, receipt ${hash.slice(0, 12)}…): ${objectiveExcerpt.slice(0, 80)}`,
        (p) => ({ ...p, dispositions: [entry, ...(p.dispositions ?? []).filter((d) => d.councilTaskId !== councilTaskId)] }),
      )
    }
    default:
      throw new MissionError("Unknown action.")
  }
}

/** Counts for the dashboard header. */
export function summarise(project: Project) {
  const count = (column: TaskColumn) => project.tasks.filter((t) => t.column === column).length
  const states = Object.fromEntries(GOVERNANCE_STATES.map((s) => [s, project.research.filter((r) => r.state === s).length])) as Record<GovernanceState, number>
  return {
    tasks: { todo: count("todo"), doing: count("doing"), done: count("done"), total: project.tasks.length },
    milestones: { done: project.milestones.filter((m) => m.done).length, total: project.milestones.length },
    research: states,
    dispositions: (project.dispositions ?? []).length,
  }
}

/** The receipt hashes in a `receipts` answer of the OSIRIS service (both chains), or null for another shape. */
export function receiptHashes(result: unknown): Set<string> | null {
  const payload = result as Record<string, { rows?: unknown }> | null
  if (!payload || typeof payload !== "object") return null
  const hashes = new Set<string>()
  for (const chain of ["slice", "github"]) {
    const rows = payload[chain]?.rows
    if (!Array.isArray(rows)) return null
    for (const row of rows) {
      const hash = (row as { hash?: unknown } | null)?.hash
      if (typeof hash !== "string") return null
      hashes.add(hash.toLowerCase())
    }
  }
  return hashes
}

/** The receipt hashes in an `agentTasks` answer (`GET /api/v1/agents/tasks`), or null if invalid/broken chain. */
export function agentTaskReceiptHashes(result: unknown): Set<string> | null {
  const payload = result as { chain_valid?: unknown; rows?: unknown } | null
  if (!payload || typeof payload !== "object" || payload.chain_valid !== true || !Array.isArray(payload.rows)) return null
  const hashes = new Set<string>()
  for (const row of payload.rows) {
    const hash = (row as { hash?: unknown } | null)?.hash
    if (typeof hash !== "string") return null
    hashes.add(hash.toLowerCase())
  }
  return hashes
}
