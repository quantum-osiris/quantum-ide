import { randomUUID } from "node:crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import { jcsSha256Hex } from "../osiris/jcs.ts"
import { StorageError, transact, type Principal, type SqlClient } from "./database.ts"

export type Fields = {
  name?: string
  description?: string
  language?: string
  source_code?: string
  compiled_qasm?: string | null
  archived?: boolean
}
export type Project = Required<Fields> & {
  id: string
  org_id: string
  workspace_id: string
  created_by: string
  created_at: string
  updated_at: string
  zenodo_doi: string | null
  revision: number
}

export async function listProjects(tx: SqlClient, org: string): Promise<Project[]> {
  const result = await tx.query(
    `select to_jsonb(p) as project from qal.projects p where org_id=$1 and not archived
      order by updated_at desc,id limit 50`,
    [org],
  )
  return result.rows.map((r) => r.project)
}

export async function compareShadow(actor: Principal, org: string, primary: Record<string, unknown>[]) {
  // Avoid mutating GETs, identifiers, source text or digests in telemetry.
  const projection = (rows: Record<string, unknown>[]) =>
    rows
      .map((p) => [
        p.id,
        p.org_id,
        p.workspace_id,
        p.name,
        p.description,
        p.language,
        p.source_code,
        p.compiled_qasm,
        p.zenodo_doi,
        Date.parse(String(p.updated_at)),
      ])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
  const shadow = await transact(actor, (tx) => listProjects(tx, org))
  const match = jcsSha256Hex(projection(primary)) === jcsSha256Hex(projection(shadow))
  console.info("NEON_PROJECT_PARITY", { match, sourceCount: primary.length, targetCount: shadow.length })
}

type Change =
  | { action: "create"; orgId: string; workspaceId: string; fields: Fields }
  | { action: "update"; id: string; expectedRevision?: number; fields: Fields }

export async function saveProject(
  tx: SqlClient,
  actor: Principal,
  change: Change,
  key?: string | null,
): Promise<Project> {
  const current =
    change.action === "update"
      ? (await tx.query("select org_id from qal.projects where id=$1 for update", [change.id])).rows[0]
      : null
  if (change.action === "update" && !current) throw new StorageError("PROJECT_NOT_FOUND", 404)
  const org = change.action === "create" ? change.orgId : current.org_id
  const digest = jcsSha256Hex(change)
  if (key) {
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(key))
      throw new StorageError("INVALID_IDEMPOTENCY_KEY", 400)
    await tx.query("select pg_advisory_xact_lock(hashtextextended($1,1))", [
      org.toLowerCase() + actor.userId + key.toLowerCase(),
    ])
    const existing = (
      await tx.query(
        `select r.request_sha256,s.snapshot from qal.requests r
        join qal.project_revisions s using(org_id,project_id,revision)
        where r.org_id=$1 and r.actor_id=$2 and r.request_key=$3`,
        [org, actor.userId, key],
      )
    ).rows[0]
    if (existing) {
      if (existing.request_sha256 !== digest) throw new StorageError("IDEMPOTENCY_CONFLICT", 409)
      return existing.snapshot
    }
  }
  const f = change.fields
  let project: Project
  if (change.action === "create") {
    const result = await tx.query(
      `insert into qal.projects as p
      (id,org_id,workspace_id,name,description,language,source_code,compiled_qasm,created_by)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning to_jsonb(p) as project`,
      [
        randomUUID(),
        org,
        change.workspaceId,
        f.name,
        f.description,
        f.language,
        f.source_code,
        f.compiled_qasm,
        actor.userId,
      ],
    )
    project = result.rows[0].project
  } else {
    const result = await tx.query(
      `update qal.projects as p set
      name=coalesce($2,name),description=coalesce($3,description),language=coalesce($4,language),
      source_code=coalesce($5,source_code),compiled_qasm=case when $5::text is null then compiled_qasm else $6 end,
      archived=coalesce($7,archived) where id=$1 and ($8::bigint is null or revision=$8)
      returning to_jsonb(p) as project`,
      [
        change.id,
        f.name,
        f.description,
        f.language,
        f.source_code,
        f.compiled_qasm,
        f.archived,
        change.expectedRevision,
      ],
    )
    if (!result.rowCount) throw new StorageError("REVISION_CONFLICT", 409)
    project = result.rows[0].project
  }
  if (key)
    await tx.query("insert into qal.requests values($1,$2,$3,$4,$5,$6)", [
      org,
      actor.userId,
      key,
      digest,
      project.id,
      project.revision,
    ])
  return project
}

// Reconcile the latest committed state for Supabase FK consumers (CLI, queue,
// marketplace). A failed projection leaves project_revisions ahead of project_sync.
export async function syncProject(actor: Principal, db: SupabaseClient, id: string) {
  return transact(actor, async (tx) => {
    await tx.query("select pg_advisory_xact_lock(hashtextextended($1,2))", [id])
    const row = (
      await tx.query(
        `select to_jsonb(p) as project, s.revision as synced
      from qal.projects p left join qal.project_sync s on p.id=s.project_id and p.org_id=s.org_id
      where p.id=$1`,
        [id],
      )
    ).rows[0]
    if (!row) throw new StorageError("PROJECT_NOT_FOUND", 404)
    const p: Project = row.project
    if (Number(row.synced) >= p.revision) return
    const fields = {
      name: p.name,
      description: p.description,
      language: p.language,
      source_code: p.source_code,
      compiled_qasm: p.compiled_qasm,
      archived: p.archived,
      updated_at: p.updated_at,
    }
    const q = db.from("projects")
    // Scope any retry by the original organization and workspace. Never overwrite external DOI metadata.
    const updated = await q
      .update(fields)
      .eq("id", id)
      .eq("org_id", p.org_id)
      .eq("workspace_id", p.workspace_id)
      .select("id")
      .maybeSingle()
    if (updated.error) throw new StorageError("COMPATIBILITY_WRITE_FAILED")
    if (!updated.data) {
      const insert = await db
        .from("projects")
        .insert({
          ...fields,
          id: p.id,
          org_id: p.org_id,
          workspace_id: p.workspace_id,
          created_by: p.created_by,
          created_at: p.created_at,
        })
      if (insert.error) throw new StorageError("COMPATIBILITY_INSERT_FAILED")
    }
    await markSynced(tx, p)
  })
}

async function markSynced(tx: SqlClient, p: Project) {
  await tx.query(
    `insert into qal.project_sync(org_id,project_id,revision) values($1,$2,$3)
    on conflict(org_id,project_id) do update set revision=excluded.revision,synced_at=now()
    where qal.project_sync.revision<excluded.revision`,
    [p.org_id, p.id, p.revision],
  )
}

// Onboarding creates the starter in Supabase. Import once without replacing any newer revision.
export async function importStarter(actor: Principal, db: SupabaseClient, org: string, id: string) {
  const { data, error } = await db
    .from("projects")
    .select(
      "id,org_id,workspace_id,name,description,language,source_code,compiled_qasm,zenodo_doi,created_by,created_at,updated_at,archived",
    )
    .eq("org_id", org)
    .eq("id", id)
    .maybeSingle()
  if (error || !data) throw new StorageError("STARTER_UNAVAILABLE")
  if (data.created_by !== actor.userId || actor.memberships[org] === "viewer") return
  await transact(actor, async (tx) => {
    const result = await tx.query(
      `insert into qal.projects as p(id,org_id,workspace_id,name,description,language,
      source_code,compiled_qasm,zenodo_doi,created_by,created_at,updated_at,archived)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) on conflict(id) do nothing returning to_jsonb(p) as project`,
      [
        id,
        org,
        data.workspace_id,
        data.name,
        data.description,
        data.language,
        data.source_code,
        data.compiled_qasm,
        data.zenodo_doi,
        actor.userId,
        data.created_at,
        data.updated_at,
        data.archived,
      ],
    )
    if (result.rowCount) await markSynced(tx, result.rows[0].project)
  })
}
