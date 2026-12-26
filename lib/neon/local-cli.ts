import { StorageError, type SqlClient, type Principal } from "./database.ts"
import { consumeQuota } from "./runs.ts"
import { buildCliArgv, COMMAND_TIERS, commandShots, type CliRequest, type CliRunResult, type WorkerInput } from "../osiris/cli-contracts.ts"
import { freezeProjectInput } from "../osiris/run-inputs.ts"
import { matchStoredRun, recordedInputHashes } from "../osiris/run-identity.ts"

type Execute = (input: Pick<CliRequest, "orgId" | "workspaceId" | "command"> & { inputs?: WorkerInput[] }) => Promise<CliRunResult>

const scope = `from qal.organizations o
  join qal.organization_members m on m.org_id=o.id and m.user_id=qal.actor()
  join qal.workspaces w on w.org_id=o.id
  join qal.horus_memberships h on h.user_id=qal.actor() and h.org_id=o.id and h.workspace_id=w.id
  where o.id=$1 and m.role=qal.role_in(o.id) and not o.sso_enforced`

export async function localRuns(tx:SqlClient, org:string, workspace:string | null, project:string | null, limit:number) {
  const allowed = await tx.query(`select w.id ${scope} and ($2::uuid is null or w.id=$2)`, [org, workspace])
  if (!allowed.rows.length) throw new StorageError("FORBIDDEN",403)
  return (await tx.query(
    `select id,org_id,workspace_id,project_id,task_id,command,args,governance_tier,exit_code,
       stdout_excerpt,stderr_excerpt,artifact_sha256,evidence_class,hardware,shots_used,duration_ms,created_at
     from qal.cli_runs where org_id=$1 and actor_id=qal.actor() and workspace_id=any($2::uuid[])
       and ($3::uuid is null or project_id=$3) order by created_at desc,id limit $4`,
    [org, allowed.rows.map(r => r.id), project, limit],
  )).rows
}

// Called inside one transaction. No queue, credentials, approval consumption or external dispatch.
export async function localRun(tx:SqlClient, actor:Principal, req:CliRequest, execute:Execute) {
  const { command, expectedInputSha256 } = req
  if (COMMAND_TIERS[command.cmd] !== 1 ||
      (command.cmd !== "compile" && command.cmd !== "sim" && command.cmd !== "inspect")) {
    throw new StorageError("LOCAL_TIER_1_ONLY",403)
  }
  if (req.taskId || (command.cmd === "compile" && command.target !== "openqasm3")) {
    throw new StorageError("UNSUPPORTED_CAPABILITY",422)
  }
  const orgId = req.orgId.toLowerCase(), workspaceId = req.workspaceId.toLowerCase()
  const projectId = req.projectId?.toLowerCase() ?? null
  if (!projectId && (expectedInputSha256 || !/^[\w.-]+\.(dna|qasm)$/.test(command.file))) {
    throw new StorageError("PROJECT_REQUIRED",422)
  }
  if (projectId && !expectedInputSha256) throw new StorageError("INPUT_HASH_REQUIRED",422)
  const allowed = await tx.query(
    `select w.id ${scope} and w.id=$2 and qal.allowed(o.id,true) and h.role<>'viewer'`, [orgId,workspaceId])
  if (allowed.rows.length !== 1) throw new StorageError("FORBIDDEN",403)

  const runId = req.runId?.toLowerCase() ?? crypto.randomUUID()
  const argv = buildCliArgv(command)
  await tx.query("select pg_advisory_xact_lock(hashtextextended($1,10))", [runId])
  const { rows } = await tx.query(
    `select id,org_id,workspace_id,project_id,command,args,stdout_excerpt,stderr_excerpt,
       duration_ms,created_at,artifact_sha256,hardware,evidence_class,exit_code
     from qal.cli_runs where id=$1 and org_id=$2 and workspace_id=$3 and actor_id=qal.actor()`,
    [runId,orgId,workspaceId],
  )
  const previous = rows[0]
  const metadata = {
    runId, projectId, evidenceClass:"SIMULATED", hardware:false, executionStatus:"completed",
    verificationStatus:"UNVERIFIED_CLI_OUTPUT",
  }
  if (previous) {
    if (previous.hardware !== false || previous.evidence_class !== "SIMULATED" || previous.exit_code !== 0 ||
        matchStoredRun(previous, {orgId,workspaceId,projectId,argv,command:command.cmd,
          inputSha256:expectedInputSha256 ?? null}) !== "same") throw new StorageError("RUN_ID_CONFLICT",409)
    return { ...metadata, replayed:true, ok:true, exitCode:0, createdAt:previous.created_at,
      stdout:previous.stdout_excerpt, stderr:previous.stderr_excerpt, artifactSha256:previous.artifact_sha256,
      durationMs:previous.duration_ms, inputSha256:recordedInputHashes(previous.stdout_excerpt)[0] }
  }

  let inputs: WorkerInput[] | undefined
  if (projectId) {
    const project = await tx.query(
      `select id,org_id,workspace_id,source_code,archived,language from qal.projects
       where org_id=$1 and workspace_id=$2 and id=$3 and not archived`,[orgId,workspaceId,projectId])
    const frozen = freezeProjectInput(project.rows[0], {orgId,workspaceId,file:command.file})
    if (!frozen.ok) throw new StorageError(frozen.errorCode,frozen.status)
    if (frozen.input.sha256 !== expectedInputSha256) throw new StorageError("INPUT_REVISION_MISMATCH",409)
    inputs = [frozen.input]
  }
  const shots = commandShots(command)
  if (shots) {
    const quota = await consumeQuota(actor, orgId, {shots}, (_, work) => work(tx))
    if (!quota.allowed) throw new StorageError("SHOT_QUOTA_EXCEEDED",429)
  }
  const result = await execute({orgId,workspaceId,command,inputs})
  if (!result.ok) return { ...metadata, ...result, replayed:false, evidenceClass:"REFUSED" }
  if (expectedInputSha256 && result.inputSha256 !== expectedInputSha256) throw new StorageError("INPUT_REVISION_MISMATCH",409)
  if (result.stdout.length > 65536 || result.stderr.length > 65536) throw new StorageError("OUTPUT_TOO_LARGE",422)
  // recordRun allocates a new id. Here the caller's run ID is the replay key.
  const inserted = await tx.query(
    `insert into qal.cli_runs(id,org_id,workspace_id,project_id,actor_id,command,args,governance_tier,
       exit_code,stdout_excerpt,stderr_excerpt,artifact_sha256,evidence_class,hardware,shots_used,duration_ms)
     values ($1,$2,$3,$4,qal.actor(),$5,$6::jsonb,1,0,$7,$8,$9,'SIMULATED',false,$10,$11)
     on conflict(id) do nothing returning created_at`,
    [runId,orgId,workspaceId,projectId,command.cmd,JSON.stringify(argv),result.stdout,result.stderr,
      result.artifactSha256,shots,result.durationMs],
  )
  if (!inserted.rows.length) throw new StorageError("RUN_ID_UNAVAILABLE",409)
  return { ...metadata, ...result, replayed:false, createdAt:inserted.rows[0].created_at }
}
