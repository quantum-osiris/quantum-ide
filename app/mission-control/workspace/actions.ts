"use server"

import { identityBackend } from "@/lib/neon/identity"
import { transact } from "@/lib/neon/database"
import { missionSession } from "@/lib/neon/mission-session"
import { missionCommand } from "@/lib/neon/mission"

import { redirect } from "next/navigation"
import { isInvalidApiKeyError } from "@/lib/osiris-hosted-workspace/auth-errors"
import { signInPath, workspacePath } from "@/lib/osiris-hosted-workspace/config"
import { isTaskStatus, isUuid } from "@/lib/osiris-hosted-workspace/forms"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"

function textField(form: FormData, key: string) {
  const value = form.get(key)
  return typeof value === "string" ? value.trim() : ""
}

function showWorkspace(project?: string, error?: string): never {
  const query = new URLSearchParams()
  if (project) query.set("project", project)
  if (error) query.set("error", error)
  redirect(query.size ? `${workspacePath}?${query}` : workspacePath)
}

async function saveMission(input: Record<string, unknown>, project: string): Promise<never> {
  const { actor } = await missionSession(true).catch(() => redirect("/?account=neon"))
  try {
    await transact(actor, tx => missionCommand(tx, input))
  } catch (error) {
    const active = input.action === "proposal.request" && (error as { code?: string })?.code === "23505"
    showWorkspace(project, active ? "active" : "save")
  }
  showWorkspace(project)
}

async function signedInClient() {
  const client = await workspaceClient({ writable: true })
  if (!client) redirect(`${signInPath}?error=unavailable`)
  const { data, error } = await client.auth.getUser()
  if (error || !data.user) redirect(signInPath)
  return client
}

export async function signIn(form: FormData) {
  if (identityBackend() === "neon") redirect("/?account=neon")
  const client = await workspaceClient({ writable: true })
  if (!client) redirect(`${signInPath}?error=unavailable`)
  const email = textField(form, "email")
  const password = form.get("password")
  if (!email || email.length > 254 || typeof password !== "string" || !password || password.length > 1024) {
    redirect(`${signInPath}?error=credentials`)
  }
  const { error } = await client.auth.signInWithPassword({ email, password })
  if (error) redirect(`${signInPath}?error=${isInvalidApiKeyError(error) ? "misconfigured" : "credentials"}`)
  redirect(workspacePath)
}

export async function signOut() {
  if (identityBackend() === "neon") redirect("/?account=neon")
  const client = await workspaceClient({ writable: true })
  if (client) {
    const { error } = await client.auth.signOut({ scope: "local" })
    if (error) showWorkspace(undefined, "signOut")
  }
  redirect(signInPath)
}

export async function createProject(form: FormData) {
  const id = form.get("id")
  const name = textField(form, "name")
  const description = textField(form, "description")
  if (!isUuid(id) || !name || name.length > 200 || description.length > 4000) showWorkspace(undefined, "project")

  if (identityBackend() === "neon") return saveMission({ action: "project.create", id, name, description }, id)
  const client = await signedInClient()
  const { error } = await client.from("osiris_projects").upsert({ id, name, description }, { ignoreDuplicates: true })
  if (error) showWorkspace(undefined, "save")
  showWorkspace(id)
}

export async function createTask(form: FormData) {
  const id = form.get("id")
  const project = form.get("project")
  const title = textField(form, "title")
  if (!isUuid(project)) showWorkspace(undefined, "task")
  if (!isUuid(id) || !title || title.length > 400) showWorkspace(project, "task")

  if (identityBackend() === "neon") return saveMission({ action: "task.create", id, project_id: project, title }, project)
  const client = await signedInClient()
  const { error } = await client.from("osiris_tasks")
    .upsert({ id, project_id: project, title }, { ignoreDuplicates: true })
  if (error) showWorkspace(project, "save")
  showWorkspace(project)
}

export async function updateTaskStatus(form: FormData) {
  const project = form.get("project")
  const task = form.get("task")
  const status = form.get("status")
  if (!isUuid(project) || !isUuid(task) || !isTaskStatus(status)) showWorkspace(undefined, "task")

  if (identityBackend() === "neon") return saveMission({ action: "task.update", project_id: project, task_id: task, status }, project)
  const client = await signedInClient()
  const { data, error } = await client.from("osiris_tasks")
    .update({ status }).eq("id", task).eq("project_id", project).select("id").maybeSingle()
  if (error || !data) showWorkspace(project, "save")
  showWorkspace(project)
}

export async function requestProposal(form: FormData) {
  const id = form.get("id")
  const project = form.get("project")
  const task = form.get("task")
  const objective = textField(form, "objective")
  if (!isUuid(project)) showWorkspace(undefined, "proposal")
  if (!isUuid(id) || !isUuid(task) || !objective || objective.length > 4000) showWorkspace(project, "proposal")

  if (identityBackend() === "neon") return saveMission({ action: "proposal.request", id, project_id: project, task_id: task, objective }, project)
  const client = await signedInClient()
  const { error } = await client.from("osiris_proposal_requests")
    .upsert({ id, project_id: project, task_id: task, objective }, { ignoreDuplicates: true })
  if (error) showWorkspace(project, error.code === "23505" ? "active" : "save")
  showWorkspace(project)
}
