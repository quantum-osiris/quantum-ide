import { StorageError, type SqlClient } from "./database.ts"
import { isTaskStatus, isUuid } from "../osiris-hosted-workspace/forms.ts"

// Each transaction runs under a verified actor. These are personal projects,
// independent of the organization circuit library and its disposition ledger.
export async function missionProjects(tx: SqlClient, includeArchived = true) {
  return (await tx.query(
    `select p.id,p.name,p.description,p.archived,p.created_at,p.updated_at,
       json_build_array(json_build_object('count',(select count(*) from qal.osiris_tasks t where t.project_id=p.id))) as osiris_tasks
       from qal.osiris_projects p where p.owner_id=qal.actor() and ($1 or not p.archived)
       order by p.updated_at desc,p.id limit 100`, [includeArchived],
  )).rows
}

export async function missionDetail(tx: SqlClient, id: string) {
  const [project] = (await tx.query(
    "select id,name,description,archived,created_at,updated_at from qal.osiris_projects where id=$1 and owner_id=qal.actor()",
    [id],
  )).rows
  if (!project) return null
  const tasks = (await tx.query(
    "select id,project_id,title,status,created_at,updated_at from qal.osiris_tasks where project_id=$1 order by updated_at desc,id limit 200",
    [id],
  )).rows
  const dispositions = (await tx.query(
    `select id,project_id,task_id,council_task_id,decision,reason,aiden_verdict,allow_cloud,receipt_kind,
       receipt_hash,objective_sha256,objective_excerpt,executed,created_at from qal.osiris_dispositions
       where org_id is null and project_id=$1 order by created_at desc,id limit 100`, [id],
  )).rows
  return { project, tasks, dispositions }
}

function invalid(): never {
  throw new StorageError("INVALID_MISSION_REQUEST", 400)
}

function text(value: unknown, max: number, optional = false) {
  if (value === undefined && optional) return ""
  if (typeof value !== "string" || value.length > max || value.includes("\0") || (!optional && !value.trim())) invalid()
  return value.trim()
}

function one(rows: Record<string, unknown>[]) {
  if (rows.length !== 1) throw new StorageError("RECORD_UNAVAILABLE", 404)
  return rows[0]
}

export async function missionCommand(tx: SqlClient, input: Record<string, unknown>) {
  function fields(...keys: string[]) {
    for (const key of Object.keys(input)) if (key !== "action" && !keys.includes(key)) invalid()
  }
  const { action, project_id: project, task_id: task, id, status } = input
  if (id !== undefined && !isUuid(id)) invalid()
  if (action === "project.detail") {
    fields("project_id")
    if (!isUuid(project)) invalid()
    const detail = await missionDetail(tx, project)
    if (!detail) throw new StorageError("PROJECT_NOT_FOUND", 404)
    const requests = (await tx.query(
      `select id,task_id,status,created_at from qal.osiris_proposal_requests
         where project_id=$1 and status<>'saved' order by created_at desc`, [project],
    )).rows
    return { project: { ...detail.project, osiris_tasks: detail.tasks,
      osiris_dispositions: detail.dispositions, osiris_proposal_requests: requests } }
  }
  if (action === "project.create") {
    fields("id", "name", "description")
    const result = await tx.query(
      `insert into qal.osiris_projects(id,name,description) values (coalesce($1,gen_random_uuid()),$2,$3)
       returning id,name,description,archived,created_at`, [id, text(input.name, 200), text(input.description, 4000, true)],
    )
    return { project: one(result.rows) }
  }
  if (action === "task.create") {
    fields("id", "project_id", "title", "status")
    if (!isUuid(project) || (status !== undefined && !isTaskStatus(status))) invalid()
    const result = await tx.query(
      `insert into qal.osiris_tasks(id,project_id,title,status)
       select coalesce($1,gen_random_uuid()),p.id,$3,$4 from qal.osiris_projects p
       where p.id=$2 and p.owner_id=qal.actor() and not p.archived
       returning id,project_id,title,status,created_at,updated_at`, [id, project, text(input.title, 400), status ?? "todo"],
    )
    return { task: one(result.rows) }
  }
  if (action === "task.update") {
    fields("project_id", "task_id", "status", "title")
    if (!isUuid(task) || (project !== undefined && !isUuid(project))
        || (status !== undefined && !isTaskStatus(status)) || (status === undefined && input.title === undefined)) invalid()
    const result = await tx.query(
      `update qal.osiris_tasks t set status=coalesce($1,t.status),title=coalesce($2,t.title)
         from qal.osiris_projects p where t.id=$3 and t.project_id=p.id and p.owner_id=qal.actor()
         and not p.archived and ($4::uuid is null or p.id=$4) returning t.id,t.project_id,t.title,t.status,t.updated_at`,
      [status, input.title === undefined ? null : text(input.title, 400), task, project],
    )
    return { task: one(result.rows) }
  }
  if (action === "proposal.request") {
    fields("id", "project_id", "task_id", "objective")
    if (!isUuid(project) || !isUuid(task)) invalid()
    const result = await tx.query(
      `insert into qal.osiris_proposal_requests(id,project_id,task_id,objective)
       select coalesce($1,gen_random_uuid()),p.id,t.id,$4 from qal.osiris_projects p
       join qal.osiris_tasks t on p.id=t.project_id
       where p.id=$2 and t.id=$3 and p.owner_id=qal.actor() and not p.archived
       returning id,project_id,task_id,status`, [id, project, task, text(input.objective, 4000)],
    )
    return { request: one(result.rows) }
  }
  invalid()
}
