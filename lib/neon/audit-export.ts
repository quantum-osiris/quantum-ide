import { StorageError, transact, type Principal } from "./database.ts"

type Rows = Record<string, unknown>[]
type AuditRows = { runs: Rows; events: Rows; vault: Rows; dispositions: Rows; verified: Rows; deposits: Rows }
type Window = { from: string | null; to: string | null }

/** One snapshot for the current administrator grant, SSO policy and exported rows.
 * The older endpoint never exports vault metadata. Neither endpoint reads credential
 * envelopes, CLI arguments, log payloads or previous-account tables. */
export async function neonAuditRows(
  actor: Principal, orgId: string, window: Window | null, exec = transact,
) {
  const org = orgId.toLowerCase()
  const role = actor.memberships[org]
  if (role !== "owner" && role !== "admin") throw new StorageError("FORBIDDEN", 403)
  if (window?.from && window?.to && Date.parse(window.from) > Date.parse(window.to)) {
    throw new StorageError("INVALID_WINDOW", 400)
  }
  return exec(actor, async tx => {
    const { rows } = await tx.query<AuditRows>(`
      select array(
        select to_jsonb(r) from (
          select id, command, governance_tier, exit_code, evidence_class, hardware, shots_used, artifact_sha256, created_at
          from qal.cli_runs where org_id = o.id
            and ($2::timestamptz is null or created_at >= $2)
            and ($3::timestamptz is null or created_at <= $3)
          order by created_at desc, id limit $4
        ) r
      ) as runs, array(
        select to_jsonb(a) from (
          select id, event_type, resource_type, resource_id, governance_tier, summary, created_at
          from qal.org_audit_logs where org_id = o.id
            and ($2::timestamptz is null or created_at >= $2)
            and ($3::timestamptz is null or created_at <= $3)
          order by created_at desc, id limit $4
        ) a
      ) as events, array(
        select to_jsonb(v) from (
          select id, provider, label, key_fingerprint, updated_at, revoked_at, null::timestamptz as created_at,
            case when revoked_at is not null then 'revoked'
                 when expires_at <= now() then 'expired' else 'active' end as status
          from qal.tenant_provider_secrets where org_id = o.id
            and ($2::timestamptz is null or updated_at >= $2)
            and ($3::timestamptz is null or updated_at <= $3)
          order by updated_at desc, id limit $5
        ) v
      ) as vault, array(
        select to_jsonb(e) from (
          select id,project_id,council_task_id,decision,aiden_verdict,receipt_hash,created_at from qal.osiris_dispositions where org_id = o.id
            and ($2::timestamptz is null or created_at >= $2)
            and ($3::timestamptz is null or created_at <= $3)
          order by created_at desc,id limit $4
        ) e
      ) as dispositions, array(
        select to_jsonb(e) from (
          select id,cli_run_id,verified_status,input_sha256,output_sha256,verifier_id,verified_at from qal.verified_dispositions where org_id = o.id
            and ($2::timestamptz is null or verified_at >= $2)
            and ($3::timestamptz is null or verified_at <= $3)
          order by verified_at desc,id limit $4
        ) e
      ) as verified, array(
        select to_jsonb(e) from (
          select id,project_id,deposition_id,doi,environment,status,manifest_sha256,created_at from qal.zenodo_depositions where org_id = o.id
            and ($2::timestamptz is null or created_at >= $2)
            and ($3::timestamptz is null or created_at <= $3)
          order by created_at desc,id limit 200
        ) e
      ) as deposits
      from qal.organizations o join qal.organization_members m on m.org_id = o.id
      where o.id = $1 and m.user_id = qal.actor() and m.role in ('owner', 'admin')
        and o.sso_enforced = false and qal.horus_eligible()`,
    [org, window?.from ?? null, window?.to ?? null, window ? 500 : 200, window ? 100 : 0])
    if (rows.length !== 1) throw new StorageError("FORBIDDEN", 403)
    const { runs, events, vault, dispositions, verified, deposits } = rows[0]
    return {
      runsRes: { data: runs }, auditRes: { data: events }, vaultRes: { data: vault },
      dispRes: { data: dispositions }, zenRes: { data: deposits }, verRes: { data: verified },
    }
  })
}
