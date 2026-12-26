import type { CaptureStore } from "../horus/captures.ts"
import type { SqlClient } from "./database.ts"

/** Each request runs one statement under the verified principal's RLS context.
 * Revision conflicts return zero rows, including concurrent first saves. */
export function captureStore(owner: string, run: <T>(fn: (tx: SqlClient) => Promise<T>) => Promise<T>): CaptureStore {
  return {
    owner,
    get(id) {
      return run(async tx => {
        const { rows } = await tx.query(
          "select owner_id,project,revision from qal.horus_studio_projects where owner_id=qal.actor() and id=$1", [id],
        )
        return { data: rows[0] ?? null }
      })
    },
    list(offset, limit) {
      return run(async tx => {
        const { rows } = await tx.query(
          `select owner_id,id,title,revision,updated_at from qal.horus_studio_projects
           where owner_id=qal.actor() order by updated_at desc,id offset $1 limit $2`, [offset, limit],
        )
        return { data: rows.map(row => ({ ...row, updated_at: row.updated_at.toISOString() })) }
      })
    },
    remove(id, revision) {
      return run(async tx => {
        const { rows } = await tx.query(
          `delete from qal.horus_studio_projects where owner_id=qal.actor() and id=$1 and revision=$2
           returning owner_id,id`, [id, revision],
        )
        return { data: rows[0] ?? null }
      })
    },
    save(project, revision) {
      return run(async tx => {
        const { rows } = revision === 0
          ? await tx.query(
            `insert into qal.horus_studio_projects(id,project) values ($1,$2::jsonb)
             on conflict do nothing returning owner_id,id,revision`, [project.id, JSON.stringify(project)],
          )
          : await tx.query(
            `update qal.horus_studio_projects set project=$2::jsonb
             where owner_id=qal.actor() and id=$1 and revision=$3 returning owner_id,id,revision`,
            [project.id, JSON.stringify(project), revision],
          )
        return { data: rows[0] ?? null }
      })
    },
  }
}
