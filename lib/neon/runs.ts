// Provider vault, CLI runs, approval tokens, usage and the job queue on Neon
// (migration 006). Every call runs as qal_app inside transact(), so RLS limits
// it to the principal; the role checks here fail fast before any query.
import { StorageError, transact, type Principal, type SqlClient } from "./database.ts"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const WRITERS = ["owner", "admin", "operator", "member"]
const ADMINS = ["owner", "admin"]

type Run = <T>(actor: Principal, operation: (tx: SqlClient) => Promise<T>) => Promise<T>
const run: Run = (actor, operation) => transact(actor, operation)

function org(actor: Principal, orgId: string, roles?: string[]) {
  if (typeof orgId !== "string" || !UUID.test(orgId)) throw new StorageError("INVALID_ID", 400)
  const id = orgId.toLowerCase()
  const role = actor.memberships[id]
  if (!role || (roles && !roles.includes(role))) throw new StorageError("FORBIDDEN", 403)
  return id
}

// ---------------------------------------------------------------- vault

const META = "id, provider, auth_kind, label, key_fingerprint, scopes, config, expires_at, updated_at, revoked_at"

/** Non-secret metadata of the organization's active credentials. Never ciphertext. */
export async function vaultList(actor: Principal, orgId: string, exec: Run = run) {
  const id = org(actor, orgId)
  return exec(actor, async tx => (await tx.query(
    `select ${META} from qal.tenant_provider_secrets where org_id = $1 and revoked_at is null order by provider`, [id],
  )).rows)
}

/** Which of these providers have an active credential. */
export async function vaultProviders(actor: Principal, orgId: string, providers: string[], exec: Run = run) {
  const id = org(actor, orgId)
  const rows = await exec(actor, async tx => (await tx.query(
    `select provider from qal.tenant_provider_secrets
      where org_id = $1 and revoked_at is null and provider = any($2::text[])`, [id, providers],
  )).rows)
  return new Set(rows.map(r => String(r.provider)))
}

export interface SealedCredential {
  encrypted_access_token: string
  encrypted_refresh_token: string | null
  key_fingerprint: string
  expires_at: string | null
  auth_kind: string
}

/** The sealed credential for server-side use. Callers decrypt; never serialize it. */
export async function vaultSecret(actor: Principal, orgId: string, provider: string, exec: Run = run) {
  const id = org(actor, orgId)
  const rows = await exec(actor, async tx => (await tx.query(
    `select encrypted_access_token, encrypted_refresh_token, key_fingerprint, expires_at, auth_kind
      from qal.tenant_provider_secrets where org_id = $1 and provider = $2 and revoked_at is null`, [id, provider],
  )).rows)
  return (rows[0] as SealedCredential | undefined) ?? null
}

export interface CredentialInput {
  provider: string
  auth_kind: "oauth" | "api_key"
  label: string
  encrypted_access_token: string
  encrypted_refresh_token?: string | null
  key_fingerprint: string
  scopes?: string | null
  config?: Record<string, unknown>
  expires_at?: string | null
}

/** Owners and admins: store or replace a sealed credential, with an audit entry. */
export async function vaultUpsert(actor: Principal, orgId: string, input: CredentialInput, exec: Run = run) {
  const id = org(actor, orgId, ADMINS)
  // Sealed output is an opaque token without whitespace; anything else is plaintext by mistake.
  if (typeof input.encrypted_access_token !== "string" || !/^\S{24,16384}$/.test(input.encrypted_access_token)) {
    throw new StorageError("CREDENTIAL_NOT_SEALED", 400)
  }
  return exec(actor, async tx => {
    const { rows } = await tx.query(
      `insert into qal.tenant_provider_secrets (org_id, provider, auth_kind, label, encrypted_access_token,
          encrypted_refresh_token, key_fingerprint, scopes, config, expires_at, connected_by, updated_at, revoked_at)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, qal.actor(), now(), null)
        on conflict (org_id, provider) do update set auth_kind = excluded.auth_kind, label = excluded.label,
          encrypted_access_token = excluded.encrypted_access_token,
          encrypted_refresh_token = excluded.encrypted_refresh_token, key_fingerprint = excluded.key_fingerprint,
          scopes = excluded.scopes, config = excluded.config, expires_at = excluded.expires_at,
          connected_by = qal.actor(), updated_at = now(), revoked_at = null
        returning ${META}`,
      [id, input.provider, input.auth_kind, input.label, input.encrypted_access_token,
        input.encrypted_refresh_token ?? null, input.key_fingerprint, input.scopes ?? null,
        JSON.stringify(input.config ?? {}), input.expires_at ?? null],
    )
    await tx.query(
      `insert into qal.org_audit_logs (org_id, actor_id, event_type, resource_type, resource_id, governance_tier, summary)
        values ($1, qal.actor(), 'provider.connected', 'provider_secret', $2, 2, $3)`,
      [id, input.provider, `Connected ${input.provider} (${input.auth_kind})`],
    )
    return rows[0]
  })
}

/** Owners and admins: remove a credential, with an audit entry. */
export async function vaultDelete(actor: Principal, orgId: string, provider: string, exec: Run = run) {
  const id = org(actor, orgId, ADMINS)
  return exec(actor, async tx => {
    const { rowCount } = await tx.query(
      "delete from qal.tenant_provider_secrets where org_id = $1 and provider = $2", [id, provider])
    if (rowCount) {
      await tx.query(
        `insert into qal.org_audit_logs (org_id, actor_id, event_type, resource_type, resource_id, governance_tier, summary)
          values ($1, qal.actor(), 'provider.revoked', 'provider_secret', $2, 2, $3)`,
        [id, provider, `Removed ${provider} credential`],
      )
    }
    return (rowCount ?? 0) > 0
  })
}

// ---------------------------------------------------------------- usage

export async function consumeQuota(
  actor: Principal, orgId: string, delta: { shots?: number, cpuMs?: number, tokens?: number }, exec: Run = run,
) {
  const id = org(actor, orgId)
  const values = [delta.shots ?? 0, delta.cpuMs ?? 0, delta.tokens ?? 0]
  if (values.some(v => !Number.isInteger(v) || v < 0 || v > 2_000_000_000)) throw new StorageError("INVALID_QUOTA_DELTA", 400)
  const rows = await exec(actor, async tx => (await tx.query(
    "select * from qal.consume_org_quota($1, $2, $3, $4)", [id, ...values],
  )).rows)
  const r = rows[0]
  if (!r) throw new StorageError("QUOTA_UNAVAILABLE")
  return {
    allowed: Boolean(r.allowed), shots_used: Number(r.shots_used), monthly_shot_quota: Number(r.monthly_shot_quota),
    tokens_used: Number(r.tokens_used), monthly_token_quota: Number(r.monthly_token_quota), cpu_ms_used: Number(r.cpu_ms_used),
  }
}

export async function usageThisMonth(actor: Principal, orgId: string, exec: Run = run) {
  const id = org(actor, orgId)
  return exec(actor, async tx => {
    const { rows: orgs } = await tx.query(
      "select id, name, plan_tier, monthly_shot_quota, monthly_token_quota from qal.organizations where id = $1", [id])
    if (!orgs[0]) throw new StorageError("FORBIDDEN", 403)
    const { rows } = await tx.query(
      `select shots_used, cpu_ms_used, tokens_used, requests_count, updated_at from qal.org_usage_ledger
        where org_id = $1 and period_month = date_trunc('month', now() at time zone 'utc')::date`, [id])
    return { org: orgs[0], usage: rows[0] ?? null }
  })
}

// ---------------------------------------------------------------- approvals and runs

/** Spends a single-use approval token. False when it was already spent. */
export async function spendApprovalToken(
  actor: Principal, orgId: string, token: { jti: string, command: string, argsHash: string, expiresAt: string },
  exec: Run = run,
) {
  const id = org(actor, orgId)
  if (!UUID.test(token.jti) || !/^[0-9a-f]{64}$/.test(token.argsHash)) throw new StorageError("INVALID_APPROVAL", 400)
  const rows = await exec(actor, async tx => (await tx.query(
    `insert into qal.approval_tokens_used (jti, org_id, user_id, command, args_hash, expires_at)
      values ($1, $2, qal.actor(), $3, $4, $5) on conflict (jti) do nothing returning jti`,
    [token.jti, id, token.command, token.argsHash, token.expiresAt],
  )).rows)
  return rows.length === 1
}

export interface RunRecord {
  workspace_id: string
  project_id?: string | null
  command: string
  args: unknown[]
  governance_tier: 1 | 2 | 3
  approved_by?: string | null
  exit_code?: number | null
  stdout_excerpt?: string
  stderr_excerpt?: string
  artifact_sha256?: string | null
  evidence_class?: "SIMULATED" | "HARDWARE_SUBMITTED" | "REFUSED"
  hardware?: boolean
  shots_used?: number
  duration_ms?: number | null
}

/** Records a run as the signed-in user. Returns its id. */
export async function recordRun(actor: Principal, orgId: string, r: RunRecord, exec: Run = run) {
  const id = org(actor, orgId, WRITERS)
  const rows = await exec(actor, async tx => (await tx.query(
    `insert into qal.cli_runs (org_id, workspace_id, project_id, actor_id, command, args, governance_tier,
        approved_by, exit_code, stdout_excerpt, stderr_excerpt, artifact_sha256, evidence_class, hardware,
        shots_used, duration_ms)
      values ($1, $2, $3, qal.actor(), $4, $5::jsonb, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) returning id`,
    [id, r.workspace_id, r.project_id ?? null, r.command, JSON.stringify(r.args ?? []), r.governance_tier,
      r.approved_by ?? null, r.exit_code ?? null, (r.stdout_excerpt ?? "").slice(0, 65536),
      (r.stderr_excerpt ?? "").slice(0, 65536), r.artifact_sha256 ?? null, r.evidence_class ?? "SIMULATED",
      r.hardware ?? false, r.shots_used ?? 0, r.duration_ms ?? null],
  )).rows)
  return String(rows[0].id)
}

export async function recentRuns(actor: Principal, orgId: string, limit = 50, exec: Run = run) {
  const id = org(actor, orgId)
  const n = Math.max(1, Math.min(200, Math.trunc(limit) || 50))
  return exec(actor, async tx => (await tx.query(
    `select id, workspace_id, project_id, actor_id, command, args, governance_tier, exit_code, stdout_excerpt,
        stderr_excerpt, artifact_sha256, evidence_class, hardware, shots_used, duration_ms, created_at
      from qal.cli_runs where org_id = $1 order by created_at desc, id limit $2`, [id, n],
  )).rows)
}

// ---------------------------------------------------------------- queue

export interface JobInput {
  workspace_id: string
  project_id?: string | null
  command: string
  args: unknown[]
  governance_tier: 1 | 2 | 3
  plugin_slug?: string | null
  max_attempts?: number
  capsule_sha256?: string | null
  target_node_id?: string | null
}

export async function enqueueJob(actor: Principal, orgId: string, job: JobInput, exec: Run = run) {
  const id = org(actor, orgId, WRITERS)
  const rows = await exec(actor, async tx => (await tx.query(
    `insert into qal.cli_job_queue (org_id, workspace_id, project_id, command, args, governance_tier,
        plugin_slug, max_attempts, capsule_sha256, target_node_id, requested_by)
      values ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, qal.actor())
      returning id, status, created_at`,
    [id, job.workspace_id, job.project_id ?? null, job.command, JSON.stringify(job.args ?? []), job.governance_tier,
      job.plugin_slug ?? null, job.max_attempts ?? 3, job.capsule_sha256 ?? null, job.target_node_id ?? null],
  )).rows)
  return rows[0]
}

export async function listJobs(actor: Principal, orgId: string, limit = 50, exec: Run = run) {
  const id = org(actor, orgId)
  const n = Math.max(1, Math.min(200, Math.trunc(limit) || 50))
  return exec(actor, async tx => (await tx.query(
    `select id, workspace_id, project_id, command, args, governance_tier, plugin_slug, status, attempt_count,
        max_attempts, exit_code, stdout_excerpt, stderr_excerpt, artifact_sha256, error_message, requested_by,
        created_at, started_at, completed_at
      from qal.cli_job_queue where org_id = $1 order by created_at desc, id limit $2`, [id, n],
  )).rows)
}

/** Cancels a job that has not started. False if it is running, finished or unknown. */
export async function cancelJob(actor: Principal, orgId: string, jobId: string, exec: Run = run) {
  const id = org(actor, orgId, WRITERS)
  if (!UUID.test(jobId)) throw new StorageError("INVALID_ID", 400)
  const rows = await exec(actor, async tx => (await tx.query(
    `update qal.cli_job_queue set status = 'cancelled', completed_at = now()
      where id = $1 and org_id = $2 and status = 'queued' returning id`, [jobId, id],
  )).rows)
  return rows.length === 1
}

/** Owners and admins: change a credential's label or config, never its secret. */
export async function vaultPatch(
  actor: Principal, orgId: string, provider: string, change: { label?: string, config?: Record<string, unknown> },
  exec: Run = run,
) {
  const id = org(actor, orgId, ADMINS)
  const rows = await exec(actor, async tx => (await tx.query(
    `update qal.tenant_provider_secrets set label = coalesce($3, label), config = coalesce($4::jsonb, config),
        connected_by = connected_by, updated_at = now()
      where org_id = $1 and provider = $2 and revoked_at is null
      returning id, provider, auth_kind, label, key_fingerprint, config, updated_at`,
    [id, provider, change.label ?? null, change.config === undefined ? null : JSON.stringify(change.config)],
  )).rows)
  return rows[0] ?? null
}
