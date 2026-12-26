import { createHash } from "node:crypto"
import { StorageError, type SqlClient } from "./database.ts"

type Scope = { orgId: string; workspaceId: string }
type Push = {
  gitBranch: string
  commitSha?: string
  files: {
    filePath: string
    content?: string
    contentSha256?: string
    expectedSha256?: string
    storageObjectPath?: string
  }[]
}
type Conflict = { filePath: string; expectedSha256: string; currentSha256: string | null }

export class SyncConflict extends StorageError {
  readonly conflicts: Conflict[]
  constructor(conflicts: Conflict[]) {
    super("SYNC_CONFLICT", 409)
    this.conflicts = conflicts
  }
}

export async function readSync(tx: SqlClient, { orgId, workspaceId }: Scope, branch: string) {
  return (await tx.query(
    `select id,file_path,content_sha256,storage_object_path,git_branch,commit_sha,updated_by,updated_at
     from qal.workspace_sync_blobs where org_id=$1 and workspace_id=$2 and ($3::text='' or git_branch=$3)
     order by updated_at desc,id limit 500`, [orgId,workspaceId,branch],
  )).rows
}

function safeKey(path: string) {
  return /^[A-Za-z0-9._/-]+$/.test(path) && !path.includes("..") && !path.startsWith("-") &&
    path.split("/").every(s => s.length > 0 && s !== ".")
}

// All pushes use the same workspace lock. The table's key is the path, not the
// branch. Lock existing rows too, and check every precondition before writing.
// The lock, compare and batch upsert must run inside one transact() callback.
export async function writeSync(tx: SqlClient, { orgId, workspaceId }: Scope, push: Push) {
  const { gitBranch, commitSha, files } = push
  const root = `workspaces/${orgId}/${workspaceId}/`
  const paths = files.map(f => f.filePath)
  if (!safeKey(gitBranch) || paths.some(path => !safeKey(path)) || new Set(paths).size !== files.length) {
    throw new StorageError("INVALID_SYNC_PATH", 400)
  }
  const items = files.map(f => {
    const object = f.storageObjectPath ?? root + gitBranch + "/" + f.filePath
    if (!object.startsWith(root) || !safeKey(object)) throw new StorageError("INVALID_STORAGE_PATH", 400)
    const sha = f.content === undefined ? f.contentSha256 : createHash("sha256").update(f.content).digest("hex")
    if (!sha || (f.contentSha256 && f.contentSha256 !== sha)) throw new StorageError("CONTENT_HASH_MISMATCH", 422)
    return { path: f.filePath, sha, object }
  })

  await tx.query("select pg_advisory_xact_lock(hashtextextended($1,9))", [root])
  if (files.some(f => f.expectedSha256)) {
    const { rows } = await tx.query(
      `select file_path,content_sha256 from qal.workspace_sync_blobs
       where org_id=$1 and workspace_id=$2 and file_path=any($3::text[]) order by file_path for update`,
      [orgId, workspaceId, paths],
    )
    const current = new Map(rows.map(r => [r.file_path, r.content_sha256]))
    const conflicts: Conflict[] = []
    for (const { filePath, expectedSha256 } of files) {
      const currentSha256 = current.get(filePath) ?? null
      if (expectedSha256 && expectedSha256 !== currentSha256) conflicts.push({ filePath, expectedSha256, currentSha256 })
    }
    if (conflicts.length) throw new SyncConflict(conflicts)
  }

  // Only the digest and object reference are persisted. Never forward file text.
  const { rows } = await tx.query(
    `insert into qal.workspace_sync_blobs
       (org_id,workspace_id,file_path,content_sha256,storage_object_path,git_branch,commit_sha,updated_by)
     select $1,$2,f.path,f.sha,f.object,$3,$4,qal.actor()
     from jsonb_to_recordset($5::jsonb) as f(path text,sha text,object text)
     on conflict (org_id,workspace_id,file_path) do update set
       content_sha256=excluded.content_sha256,storage_object_path=excluded.storage_object_path,
       git_branch=excluded.git_branch,commit_sha=excluded.commit_sha,updated_by=qal.actor(),updated_at=clock_timestamp()
     returning id,file_path,content_sha256,storage_object_path,git_branch,commit_sha,updated_at`,
    [orgId,workspaceId,gitBranch,commitSha ?? null,JSON.stringify(items)],
  )
  if (rows.length !== files.length) throw new StorageError("INCOMPLETE_SYNC")
  return rows
}
