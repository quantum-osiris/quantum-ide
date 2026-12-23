import { jcsCanonicalize, jcsSha256Hex } from "../osiris/jcs.ts"
import { NeonLakebaseResearchProjectStore, type ProjectRunRecord } from "../projects/research-projects.ts"
import type { Principal, SqlClient } from "./database.ts"

export async function appendRun(tx: SqlClient, actor: Principal, run: ProjectRunRecord) {
  const { orgId, projectId, runId } = run
  await tx.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [orgId + "/" + projectId])
  const head = (
    await tx.query(
      `select seq,receipt_sha256 from qal.audit_receipts where org_id=$1
    and project_id=$2 order by seq desc limit 1`,
      [orgId, projectId],
    )
  ).rows[0]
  const record = {
    actor_id: actor.userId,
    org_id: orgId,
    prev_receipt_sha256: head?.receipt_sha256 ?? null,
    project_id: projectId,
    run_id: runId,
    seq: Number(head?.seq ?? 0) + 1,
    source_receipt_sha256: run.receiptJcsSha256,
    version: 1,
  }
  await tx.query(
    `insert into qal.audit_receipts
    (org_id,project_id,run_id,seq,prev_receipt_sha256,rfc8785_jcs,receipt_sha256)
    values($1,$2,$3,$4,$5,$6,$7)`,
    [
      orgId,
      projectId,
      runId,
      record.seq,
      record.prev_receipt_sha256,
      jcsCanonicalize(record),
      jcsSha256Hex(record),
    ],
  )
}

export function researchStore(tx: SqlClient, actor: Principal) {
  class RecordingStore extends NeonLakebaseResearchProjectStore {
    override async recordProjectRun(
      input: Parameters<NeonLakebaseResearchProjectStore["recordProjectRun"]>[0],
    ) {
      const saved = await super.recordProjectRun(input)
      await appendRun(tx, actor, saved.run)
      return saved
    }
  }
  return new RecordingStore(
    async (sql, params) => {
      const { rows } = await tx.query(sql, params)
      // The existing HTTP store expects timestamptz as ISO strings.
      for (const row of rows) {
        for (const key of ["created_at", "updated_at"])
          if (row[key] instanceof Date) row[key] = row[key].toISOString()
      }
      return rows
    },
    {
      backend: "neon_lakebase",
      configured: true,
      envSource: "NEON_DATABASE_URL",
      connectionFingerprint: null,
    },
  )
}
