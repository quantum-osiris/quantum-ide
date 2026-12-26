/** Neon Auth execution history. Call only inside transact() with the signed-in actor. */
import type { BenchmarkRequest, BackendBenchmarkEntry } from "../osiris/benchmarks.ts"
import {
  buildQuantumAgentLabExecutionSummary, type BenchmarkRunSummaryRow, type ExecutionReceiptV2Submission,
  type SubstrateNodeSummaryRow,
} from "../osiris/research-execution-status.ts"
import { StorageError, type SqlClient } from "./database.ts"
import { readReceipts, recordReceipt } from "./receipts.ts"

// Recheck the verified principal in the actual storage transaction. A Neon
// email session alone carries no proof of enterprise SSO. A stale role, an
// unverified account or a missing policy must never grant access.
async function authorize(tx: SqlClient, org: string, write: boolean) {
  const { rows } = await tx.query(
    `select o.sso_enforced from qal.organizations o
     join qal.organization_members m on m.org_id=o.id and m.user_id=qal.actor()
     where o.id=$1 and m.role=qal.role_in(o.id) and qal.allowed(o.id,$2)`,
    [org, write],
  )
  if (rows.length !== 1) throw new StorageError("FORBIDDEN", 403)
  if (rows[0].sso_enforced !== false) throw new StorageError("SSO_REQUIRED", 403)
}

// History is organization-wide. A new link to a workspace or project must
// also be writable by this actor and belong to this same organization.
async function writableTarget(tx: SqlClient, org: string, workspace?: string | null, project?: string) {
  await authorize(tx, org, true)
  if (!workspace && !project) return null
  const { rows } = await tx.query(
    `select w.id from qal.workspaces w
     join qal.horus_memberships h on h.org_id=w.org_id and h.workspace_id=w.id
     where w.org_id=$1 and ($2::uuid is null or w.id=$2) and h.user_id=qal.actor()
       and h.role in ('owner','admin','operator','member')
       and ($3::uuid is null or exists (
         select 1 from qal.projects p where p.org_id=w.org_id and p.workspace_id=w.id
           and p.id=$3 and not p.archived
       ))`,
    [org, workspace ?? null, project ?? null],
  )
  if (rows.length !== 1) throw new StorageError("TARGET_NOT_FOUND", 404)
  return rows[0].id as string
}

export async function readExecutionSummary(tx: SqlClient, orgId: string) {
  await authorize(tx, orgId, false)
  const receipts = await readReceipts(tx, orgId)
  const benchmarks = await tx.query<BenchmarkRunSummaryRow>(
    `select id, title, source_sha256, shots, backends, evidence_class, created_at
     from qal.benchmark_runs where org_id=$1 order by created_at desc,id limit 25`, [orgId],
  )
  const nodes = await tx.query<SubstrateNodeSummaryRow>(
    `select node_id, substrate_role, display_name, status, last_heartbeat_at
     from qal.substrate_nodes where org_id=$1 order by last_heartbeat_at desc,node_id limit 10`, [orgId],
  )
  return buildQuantumAgentLabExecutionSummary({ orgId, receipts, benchmarks: benchmarks.rows, nodes: nodes.rows })
}

export async function saveExecutionReceipt(tx: SqlClient, receipt: ExecutionReceiptV2Submission) {
  await writableTarget(tx, receipt.orgId, receipt.workspaceId)
  return recordReceipt(tx, receipt)
}

export async function readBenchmarkRuns(tx: SqlClient, org: string) {
  await authorize(tx, org, false)
  return (await tx.query(
    `select id, title, source_sha256, shots, backends, results, evidence_class, created_at
     from qal.benchmark_runs where org_id=$1 order by created_at desc,id limit 30`, [org],
  )).rows
}

// The API passes only local compiler/simulator output, never client-supplied results.
export async function saveBenchmarkRun(
  tx: SqlClient, input: BenchmarkRequest, run: { sourceSha256: string; results: BackendBenchmarkEntry[] },
) {
  if (!input.orgId) throw new StorageError("INVALID_SCOPE", 400)
  const workspace = await writableTarget(tx, input.orgId, input.workspaceId, input.projectId)
  const backends = [...new Set(input.backends)]
  if (run.results.length !== backends.length || !run.results.length ||
      run.results.some((r, i) => r.hardware !== false || r.backend !== backends[i] ||
        !["SIMULATED", "STATIC_ESTIMATE"].includes(r.evidenceClass))) {
    throw new StorageError("INVALID_BENCHMARK", 422)
  }
  const mixed = run.results.some(r => r.evidenceClass === "STATIC_ESTIMATE")
  const { rows } = await tx.query(
    `insert into qal.benchmark_runs
       (org_id, workspace_id, project_id, title, source_sha256, shots, backends, results, evidence_class, created_by)
     values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,qal.actor()) returning id`,
    [input.orgId, workspace, input.projectId ?? null, input.title, run.sourceSha256, input.shots,
      JSON.stringify(backends), JSON.stringify(run.results), mixed ? "MIXED_ESTIMATE" : "SIMULATED"],
  )
  if (!rows[0]?.id) throw new StorageError("BENCHMARK_NOT_SAVED")
  return rows[0].id as string
}
