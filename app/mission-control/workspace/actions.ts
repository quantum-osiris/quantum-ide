"use server"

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

async function signedInClient() {
  const client = await workspaceClient({ writable: true })
  if (!client) redirect(`${signInPath}?error=unavailable`)
  const { data, error } = await client.auth.getUser()
  if (error || !data.user) redirect(signInPath)
  return client
}

export async function signIn(form: FormData) {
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
  const client = await workspaceClient({ writable: true })
  if (client) {
    const { error } = await client.auth.signOut({ scope: "local" })
    if (error) showWorkspace(undefined, "signOut")
  }
  redirect(signInPath)
}

export async function createProject(form: FormData) {
  const client = await signedInClient()
  const id = form.get("id")
  const name = textField(form, "name")
  const description = textField(form, "description")
  if (!isUuid(id) || !name || name.length > 200 || description.length > 4000) showWorkspace(undefined, "project")

  const { error } = await client.from("osiris_projects").upsert({ id, name, description }, { ignoreDuplicates: true })
  if (error) showWorkspace(undefined, "save")
  showWorkspace(id)
}

export async function createTask(form: FormData) {
  const client = await signedInClient()
  const id = form.get("id")
  const project = form.get("project")
  const title = textField(form, "title")
  if (!isUuid(project)) showWorkspace(undefined, "task")
  if (!isUuid(id) || !title || title.length > 400) showWorkspace(project, "task")

  const { error } = await client.from("osiris_tasks")
    .upsert({ id, project_id: project, title }, { ignoreDuplicates: true })
  if (error) showWorkspace(project, "save")
  showWorkspace(project)
}

export async function updateTaskStatus(form: FormData) {
  const client = await signedInClient()
  const project = form.get("project")
  const task = form.get("task")
  const status = form.get("status")
  if (!isUuid(project) || !isUuid(task) || !isTaskStatus(status)) showWorkspace(undefined, "task")

  const { data, error } = await client.from("osiris_tasks")
    .update({ status }).eq("id", task).eq("project_id", project).select("id").maybeSingle()
  if (error || !data) showWorkspace(project, "save")
  showWorkspace(project)
}

export async function requestProposal(form: FormData) {
  const client = await signedInClient()
  const id = form.get("id")
  const project = form.get("project")
  const task = form.get("task")
  const objective = textField(form, "objective")
  if (!isUuid(project)) showWorkspace(undefined, "proposal")
  if (!isUuid(id) || !isUuid(task) || !objective || objective.length > 4000) showWorkspace(project, "proposal")

  const { error } = await client.from("osiris_proposal_requests")
    .upsert({ id, project_id: project, task_id: task, objective }, { ignoreDuplicates: true })
  if (error) showWorkspace(project, error.code === "23505" ? "active" : "save")
  showWorkspace(project)
}
