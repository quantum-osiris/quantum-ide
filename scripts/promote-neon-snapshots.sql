-- Operator only, inside the same transaction as 005–008. Run with ON_ERROR_STOP.
-- Requires an independently checked, current 004 snapshot and a verified backup.
-- Never moves passwords, authentication sessions or unrelated application tables.
-- Preserves the historical IDs inside 002 immutable project revision snapshots.
do $promote$
declare
  spec record;
  payload jsonb;
  incoming jsonb;
  converted jsonb;
  key_name text;
  subject uuid;
  expected integer;
  inserted integer;
  mismatch boolean;
begin
  if not exists(select 1 from pg_roles where rolname=current_user and rolbypassrls)
      or not pg_try_advisory_xact_lock(80456902331) then
    raise exception 'A single authorized migration owner is required';
  end if;
  if exists (select 1 from qal_transition.subjects s
    left join neon_auth."user" u on u.id=s.neon_id
    where s.revoked_at is null and (u.id is null or coalesce(u.banned,false)
      or s.email_digest<>encode(sha256(convert_to(lower(u.email),'UTF8')),'hex'))) then
    raise exception 'Identity binding mismatch';
  end if;
  if exists (select 1 from qal_transition.snapshots sn cross join lateral jsonb_array_elements(sn.source_json::jsonb) j
    where sn.table_name='cli_job_queue' and j->>'status' not in ('completed','failed','cancelled','dead_letter')) then
    raise exception 'Live queue cannot be promoted';
  end if;
  if exists (select 1 from qal_transition.snapshots sn cross join lateral jsonb_array_elements(sn.source_json::jsonb) j
    left join qal.projects p on p.id=(j->>'id')::uuid where sn.table_name='projects'
      and (p.id is null or (to_jsonb(p)-'revision'-'updated_at'-'created_at')
        is distinct from (to_jsonb(jsonb_populate_record(null::qal.projects,j))-'revision'-'updated_at'-'created_at')
        or not exists(select from qal_transition.subjects where original_id=p.created_by and revoked_at is null))) then
    raise exception 'Project mismatch';
  end if;
  for spec in select * from (values
    ('organizations',array['created_by']), ('organization_members',array['user_id']),
    ('workspaces',array['created_by']), ('org_audit_logs',array['actor_id']),
    ('tenant_provider_secrets',array['connected_by']), ('cli_runs',array['actor_id','approved_by']),
    ('approval_tokens_used',array['user_id']), ('org_usage_ledger',array[]::text[]),
    ('cli_job_queue',array['requested_by']), ('benchmark_runs',array['created_by']),
    ('substrate_nodes',array['registered_by']), ('osiris_projects',array['owner_id']),
    ('workspace_sync_blobs',array['updated_by']), ('copilot_sessions',array['created_by']),
    ('copilot_messages',array['created_by'])
  ) v(rel,actors) loop
    select source_json::jsonb,row_count into strict payload,expected
      from qal_transition.snapshots where table_name=spec.rel
        and source_sha256=encode(sha256(convert_to(source_json,'UTF8')),'hex');
    converted:='[]'::jsonb;
    for incoming in select jsonb_array_elements(payload) loop
      if exists(select from jsonb_object_keys(incoming) k where not exists (
        select from information_schema.columns c where c.table_schema='qal'
          and c.table_name=spec.rel and c.column_name=k)) then
        raise exception 'Source schema drift in %',spec.rel;
      end if;
      foreach key_name in array spec.actors loop
        if incoming->>key_name is not null then
          select neon_id into strict subject from qal_transition.subjects
            where original_id=(incoming->>key_name)::uuid and revoked_at is null;
          incoming:=jsonb_set(incoming,array[key_name],to_jsonb(subject));
        end if;
      end loop;
      converted:=converted||jsonb_build_array(incoming);
    end loop;
    execute format('insert into qal.%I select * from jsonb_populate_recordset(null::qal.%I,$1)',spec.rel,spec.rel)
      using converted;
    get diagnostics inserted=row_count;
    execute format('select (select count(*) from qal.%1$I) <> $2 or exists(
      select * from jsonb_populate_recordset(null::qal.%1$I,$1) except all select * from qal.%1$I)',spec.rel)
      into mismatch using converted,expected;
    if mismatch or inserted<>expected then raise exception 'Parity failure in %',spec.rel; end if;
  end loop;
  if exists (select from qal.horus_memberships h
    left join qal.organization_members m on (m.user_id,m.org_id)=(h.user_id,h.org_id)
    left join qal.workspaces w on (w.org_id,w.id)=(h.org_id,h.workspace_id)
    where m.user_id is null or w.id is null
      or (h.role in ('admin','owner') and m.role not in ('admin','owner'))) then
    raise exception 'Unmatched or elevated membership';
  end if;
end $promote$;
