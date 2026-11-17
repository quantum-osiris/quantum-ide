import Link from "next/link"
import { redirect } from "next/navigation"
import { developerPath, signInPath, workspacePath } from "@/lib/osiris-hosted-workspace/config"
import { isUuid, statusLabels, taskStatuses, type TaskStatus } from "@/lib/osiris-hosted-workspace/forms"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { field, panel, primary, secondary, WorkspaceError, WorkspaceFrame } from "@/lib/osiris-hosted-workspace/ui"
import { createProject, createTask, requestProposal, signOut, updateTaskStatus } from "./actions"

export const dynamic = "force-dynamic"
export const metadata = { title: "Workspace | Mission Control" }

type Task = { id: string; title: string; status: TaskStatus }
type Proposal = { id: string; task_id: string; status: "queued" | "processing" | "saved" }
type Disposition = { id: string; decision: string; reason: string; receipt_hash: string }

const proposalStatus: Record<Proposal["status"], string> = {
  queued: "Waiting for a local worker",
  processing: "Processing on the local worker",
  saved: "Disposition recorded",
}

const actionErrors: Record<string, string> = {
  project: "Enter a project name and check the description length.",
  task: "Check the task fields and try again.",
  proposal: "Enter an objective of up to 4,000 characters.",
  active: "This task already has a proposal in progress.",
  save: "The workspace could not save this change.",
  signOut: "Sign-out failed. Try again.",
}

function TaskItem({ task, project, proposal, archived }: {
  task: Task
  project: string
  proposal: Proposal | undefined
  archived: boolean
}) {
  return (
    <li className="space-y-3 border-t border-slate-700/70 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h3 className="min-w-0 break-words font-medium">{task.title}</h3>
        {archived ? <p className="text-sm text-slate-300">{statusLabels[task.status]}</p> : (
          <form action={updateTaskStatus} className="flex flex-wrap gap-2">
            <input type="hidden" name="project" value={project} />
            <input type="hidden" name="task" value={task.id} />
            <select className={`${field} w-auto`} name="status" aria-label={`Status for ${task.title}`} defaultValue={task.status}>
              {taskStatuses.map((status) => <option key={status} value={status}>{statusLabels[status]}</option>)}
            </select>
            <button type="submit" className={secondary}>Update</button>
          </form>
        )}
      </div>
      {proposal && <p className="text-sm text-slate-300">{proposalStatus[proposal.status]}</p>}
      {!archived && (!proposal || proposal.status === "saved") && (
        <details className="space-y-3">
          <summary className="cursor-pointer text-sm text-cyan-300">New council proposal</summary>
          <form action={requestProposal} className="space-y-2">
            <input type="hidden" name="id" value={crypto.randomUUID()} />
            <input type="hidden" name="project" value={project} />
            <input type="hidden" name="task" value={task.id} />
            <label className="block space-y-1 text-sm">
              <span>Objective</span>
              <textarea className={field} name="objective" rows={2} maxLength={4000} required />
            </label>
            <button type="submit" className={secondary}>Queue proposal</button>
          </form>
        </details>
      )}
    </li>
  )
}

export default async function WorkspacePage({ searchParams }: {
  searchParams: Promise<{ project?: string | string[]; error?: string | string[] }>
}) {
  const client = await workspaceClient()
  if (!client) redirect(`${signInPath}?error=unavailable`)
  const { data: { user }, error: authError } = await client.auth.getUser()
  if (authError || !user) redirect(signInPath)

  const query = await searchParams
  const [projects, developer] = await Promise.all([
    client.from("osiris_projects").select("id, name, description, archived").order("created_at", { ascending: false }).limit(100),
    client.from("osiris_platform_developers").select("user_id").eq("user_id", user.id).maybeSingle(),
  ])
  const list = projects.data ?? []
  const projectId = isUuid(query.project) ? query.project : list[0]?.id
  const selected = list.find((project) => project.id === projectId) ?? (projectId
    ? (await client.from("osiris_projects").select("id, name, description, archived").eq("id", projectId).maybeSingle()).data
    : null)
  const errorMessage = typeof query.error === "string" && Object.hasOwn(actionErrors, query.error) ? actionErrors[query.error] : null
  const navigation = (
    <nav aria-label="Workspace account" className="flex flex-wrap items-center gap-3">
      {developer.data && <Link className={secondary} href={developerPath}>Developer console</Link>}
      <form action={signOut}><button className={secondary}>Sign out</button></form>
    </nav>
  )

  return (
    <WorkspaceFrame title="Workspace" subtitle={user.email} navigation={navigation}>
      {errorMessage && <WorkspaceError>{errorMessage}</WorkspaceError>}
      {projects.error ? <WorkspaceError>The workspace store is currently unavailable.</WorkspaceError> : (
        <div className="grid items-start gap-5 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <aside className={`${panel} space-y-5`}>
            <nav aria-label="Recent projects" className="space-y-2">
              <h2 className="font-semibold">Recent projects</h2>
              {list.length === 0 && <p className="text-sm text-slate-300">Create your first project.</p>}
              {list.map((project) => (
                <Link key={project.id} href={`${workspacePath}?project=${project.id}`}
                  aria-current={project.id === selected?.id ? "page" : undefined}
                  className={`block break-words rounded-md px-2 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-cyan-300 ${project.id === selected?.id ? "bg-slate-700 text-white" : "text-slate-300 hover:bg-slate-800"}`}>
                  {project.name}
                </Link>
              ))}
            </nav>
            <form action={createProject} className="space-y-3 border-t border-slate-700 pt-4">
              <input type="hidden" name="id" value={crypto.randomUUID()} />
              <label className="block space-y-1 text-sm">
                <span>Project name</span>
                <input name="name" className={field} maxLength={200} required />
              </label>
              <label className="block space-y-1 text-sm">
                <span>Description</span>
                <textarea name="description" className={field} rows={2} maxLength={4000} />
              </label>
              <button className={primary}>Create project</button>
            </form>
          </aside>
          {selected && <ProjectDetails client={client} project={selected} />}
          {!selected && projectId && <WorkspaceError>This project is unavailable.</WorkspaceError>}
        </div>
      )}
    </WorkspaceFrame>
  )
}

async function ProjectDetails({ client, project }: {
  client: NonNullable<Awaited<ReturnType<typeof workspaceClient>>>
  project: { id: string; name: string; description: string; archived: boolean }
}) {
  const [tasks, proposals, dispositions] = await Promise.all([
    client.from("osiris_tasks").select("id, title, status").eq("project_id", project.id).order("created_at", { ascending: false }).limit(100),
    client.from("osiris_proposal_requests").select("id, task_id, status").eq("project_id", project.id).order("created_at", { ascending: false }).limit(100),
    client.from("osiris_dispositions").select("id, decision, reason, receipt_hash").eq("project_id", project.id).order("created_at", { ascending: false }).limit(25),
  ])
  const latestByTask = new Map<string, Proposal>()
  for (const proposal of (proposals.data ?? []) as Proposal[]) {
    if (!latestByTask.has(proposal.task_id)) latestByTask.set(proposal.task_id, proposal)
  }

  return (
    <div className="min-w-0 space-y-5">
      <section className={`${panel} space-y-4`}>
        <h2 className="break-words text-xl font-semibold">{project.name}</h2>
        {project.description && <p className="whitespace-pre-wrap break-words text-sm text-slate-300">{project.description}</p>}
        {project.archived && <p className="text-sm text-slate-300">Archived project</p>}
        {!project.archived && (
          <form action={createTask} className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="id" value={crypto.randomUUID()} />
            <input type="hidden" name="project" value={project.id} />
            <label className="min-w-36 flex-1 space-y-1 text-sm">
              <span>Task title</span>
              <input name="title" className={field} maxLength={400} required />
            </label>
            <button className={primary}>Add task</button>
          </form>
        )}
        <h3 className="text-sm font-semibold">Recent tasks</h3>
        {tasks.error || proposals.error ? <WorkspaceError>Tasks or proposal statuses could not be loaded.</WorkspaceError> : (
          <ul>
            {(tasks.data as Task[]).map((task) => (
              <TaskItem key={task.id} task={task} project={project.id} proposal={latestByTask.get(task.id)} archived={project.archived} />
            ))}
            {tasks.data?.length === 0 && <li className="text-sm text-slate-300">No tasks yet.</li>}
          </ul>
        )}
      </section>
      <section className={`${panel} space-y-3`}>
        <h2 className="font-semibold">Recent council dispositions</h2>
        {dispositions.error ? <WorkspaceError>Dispositions could not be loaded.</WorkspaceError> : (
          <ul className="space-y-3">
            {(dispositions.data as Disposition[]).map((item) => (
              <li key={item.id} className="space-y-1 border-t border-slate-700/70 pt-3 text-sm">
                <p className="font-semibold capitalize">{item.decision.toLowerCase().replaceAll("_", " ")}</p>
                <p className="break-words text-slate-300">{item.reason}</p>
                <p className="text-slate-300">Receipt <code className="break-all text-xs text-cyan-200">{item.receipt_hash}</code></p>
              </li>
            ))}
            {dispositions.data?.length === 0 && <li className="text-sm text-slate-300">No saved dispositions yet.</li>}
          </ul>
        )}
      </section>
    </div>
  )
}
