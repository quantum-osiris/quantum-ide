-- PostgreSQL 15+ on Neon only. Apply once after 001 and 002 as the migrator.
-- An operator provisions the verified Neon Auth UUID, org, workspace and role.
-- No automatic user creation, email matching or import from other identity stores.
begin;
set local lock_timeout = '5s';

create table qal.horus_memberships (
  user_id uuid not null, org_id uuid not null, workspace_id uuid not null,
  role text not null check (role in ('owner','admin','operator','member','viewer')),
  created_at timestamptz not null default now(),
  primary key (user_id, org_id, workspace_id)
);
alter table qal.horus_memberships enable row level security;
alter table qal.horus_memberships force row level security;
revoke all on qal.horus_memberships from public, qal_app, qal_import;
grant select on qal.horus_memberships to qal_app;
create policy own_memberships on qal.horus_memberships for select to qal_app using (user_id=qal.actor());
create policy provision_memberships on qal.horus_memberships to current_user using (true) with check (true);

-- The immutable revision owns the exact canonical file map and the optional
-- execution observation. A trace cannot be attached or changed after a save.
create table qal.horus_workspace_revisions (
  owner_id uuid not null, org_id uuid not null, workspace_id uuid not null, project_id uuid not null,
  revision integer not null check (revision>0), request_key uuid not null,
  updated_at timestamptz not null check (updated_at=date_trunc('milliseconds',updated_at)),
  title text not null check (char_length(title) between 1 and 240),
  project_jcs text not null check (octet_length(project_jcs)<=2097152),
  project_sha256 text not null check (project_sha256=encode(sha256(convert_to(project_jcs,'UTF8')),'hex')),
  entry_sha256 text not null check (entry_sha256 ~ '^[a-f0-9]{64}$'),
  previous_entry_sha256 text not null check (previous_entry_sha256 ~ '^[a-f0-9]{64}$'),
  previous_revision integer generated always as (case when revision>1 then revision-1 end) stored,
  trace_jcs text check (octet_length(trace_jcs)<=262144),
  trace_sha256 text,
  trace_sequence integer check (trace_sequence between 1 and revision),
  trace_entry_sha256 text check (trace_entry_sha256 ~ '^[a-f0-9]{64}$'),
  previous_trace_entry_sha256 text check (previous_trace_entry_sha256 ~ '^[a-f0-9]{64}$'),
  previous_trace_sequence integer generated always as (case when trace_sequence>1 then trace_sequence-1 end) stored,
  primary key (owner_id,org_id,workspace_id,project_id,revision),
  unique (owner_id,org_id,workspace_id,request_key),
  -- The self references pin the digest AND exact predecessor index. At index 1
  -- the nullable generated predecessor skips the FK and the zero digest is mandatory.
  unique (owner_id,org_id,workspace_id,project_id,revision,entry_sha256),
  foreign key (owner_id,org_id,workspace_id,project_id,previous_revision,previous_entry_sha256)
    references qal.horus_workspace_revisions(owner_id,org_id,workspace_id,project_id,revision,entry_sha256),
  check (revision>1 or previous_entry_sha256=repeat('0',64)),
  unique (owner_id,org_id,workspace_id,project_id,trace_sequence),
  unique (owner_id,org_id,workspace_id,project_id,trace_sequence,trace_entry_sha256),
  foreign key (owner_id,org_id,workspace_id,project_id,previous_trace_sequence,previous_trace_entry_sha256)
    references qal.horus_workspace_revisions(owner_id,org_id,workspace_id,project_id,trace_sequence,trace_entry_sha256),
  check (trace_sequence>1 or previous_trace_entry_sha256=repeat('0',64)),
  check (num_nonnulls(trace_jcs,trace_sha256,trace_sequence,trace_entry_sha256,previous_trace_entry_sha256) in (0,5)),
  check (trace_sha256=encode(sha256(convert_to(trace_jcs,'UTF8')),'hex')),
  check ((project_jcs::jsonb->>'id'=project_id::text and project_jcs::jsonb->>'title'=title
    and project_jcs::jsonb->>'schema'='horus.studio/1' and jsonb_typeof(project_jcs::jsonb->'files')='object') is true)
);
create index on qal.horus_workspace_revisions (owner_id,org_id,workspace_id,project_id,revision desc);

-- SQL rebuilds the sorted ASCII-only envelopes independently. Raw user strings
-- appear only in the two JCS payloads, never in format() substitutions.
create function qal.check_horus_revision() returns trigger language plpgsql set search_path=pg_catalog as $$
declare envelope text; trace jsonb; document jsonb; source_text text; last_trace integer;
        bit_count integer; total bigint := 0; bucket record;
begin
  if new.trace_jcs is not null then
    trace := new.trace_jcs::jsonb;
    document := new.project_jcs::jsonb;
    source_text := document->'files'->>(trace->>'file');
    if (jsonb_typeof(trace)='object'
        and trace ?& array['evidence','file','sourceSha256','shots','counts','seed','noiseKey']
        and trace-array['evidence','file','sourceSha256','shots','counts','seed','noiseKey']='{}'::jsonb
        and trace->>'evidence' in ('[SIM]','[ASSERTED]','[FIXTURE]')
        and trace->>'noiseKey' in ('ideal','heron','qccd')
        and jsonb_typeof(trace->'seed')='number' and trace->>'seed' ~ '^[0-9]{1,10}$'
        and (trace->>'seed')::numeric between 0 and 4294967295
        and jsonb_typeof(trace->'shots')='number' and trace->>'shots' ~ '^[0-9]{1,7}$'
        and (trace->>'shots')::numeric between 1 and 1000000
        and jsonb_typeof(trace->'counts')='object'
        and trace->>'file'=document->>'active' and trace->>'file' ~ '\.(dna|qasm)$'
        and trace->>'sourceSha256'=encode(sha256(convert_to(source_text,'UTF8')),'hex')) is not true then
      raise exception 'invalid workspace observation' using errcode='23514';
    end if;
    for bucket in select * from jsonb_each(trace->'counts') loop
      bit_count := coalesce(bit_count,char_length(bucket.key));
      if bucket.key !~ '^[01]{1,128}$' or char_length(bucket.key)<>bit_count
          or jsonb_typeof(bucket.value)<>'number' or bucket.value::text !~ '^[0-9]{1,7}$' then
        raise exception 'invalid workspace counts' using errcode='23514';
      end if;
      total := total + bucket.value::text::integer;
    end loop;
    if total<>(trace->>'shots')::integer then
      raise exception 'inconsistent shot count' using errcode='23514';
    end if;
    select max(trace_sequence) into last_trace from qal.horus_workspace_revisions
      where owner_id=new.owner_id and org_id=new.org_id and workspace_id=new.workspace_id
        and project_id=new.project_id and revision<new.revision;
    if new.trace_sequence<>coalesce(last_trace,0)+1 then
      raise exception 'nonsequential trace' using errcode='23514';
    end if;
    envelope := format('{"id":"%s","orgId":"%s","owner":"%s","previousTraceEntrySha256":"%s","projectSha256":"%s","revision":%s,"schema":"horus.workspace-trace/1","sequence":%s,"traceSha256":"%s","workspaceId":"%s"}',
      new.project_id,new.org_id,new.owner_id,new.previous_trace_entry_sha256,new.project_sha256,
      new.revision,new.trace_sequence,new.trace_sha256,new.workspace_id);
    if new.trace_entry_sha256 is distinct from encode(sha256(convert_to(envelope,'UTF8')),'hex') then
      raise exception 'invalid trace link' using errcode='23514';
    end if;
  end if;
  envelope := format('{"id":"%s","orgId":"%s","owner":"%s","previousEntrySha256":"%s","projectSha256":"%s","revision":%s,"schema":"horus.workspace-revision/1","traceEntrySha256":%s,"updatedAt":"%s","workspaceId":"%s"}',
    new.project_id,new.org_id,new.owner_id,new.previous_entry_sha256,new.project_sha256,new.revision,
    coalesce(to_json(new.trace_entry_sha256)::text,'null'),
    to_char(new.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),new.workspace_id);
  if new.entry_sha256 is distinct from encode(sha256(convert_to(envelope,'UTF8')),'hex') then
    raise exception 'invalid revision link' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function qal.check_horus_revision() from public;
create trigger check_horus_revision before insert on qal.horus_workspace_revisions
  for each row execute function qal.check_horus_revision();
create trigger immutable before update or delete or truncate on qal.horus_workspace_revisions
  for each statement execute function qal.immutable();

alter table qal.horus_workspace_revisions enable row level security;
alter table qal.horus_workspace_revisions force row level security;
revoke all on qal.horus_workspace_revisions from public, qal_app, qal_import;
grant select, insert on qal.horus_workspace_revisions to qal_app;
-- Recheck membership at the actual statement. Revocation must take effect even
-- when the request resolved its principal moments before the change.
create policy horus_read on qal.horus_workspace_revisions for select to qal_app using (
  owner_id=qal.actor() and qal.allowed(org_id,false)
  and exists (select from qal.horus_memberships m where m.user_id=owner_id
    and m.org_id=horus_workspace_revisions.org_id and m.workspace_id=horus_workspace_revisions.workspace_id)
);
create policy horus_write on qal.horus_workspace_revisions for insert to qal_app with check (
  owner_id=qal.actor() and qal.allowed(org_id,true)
  and exists (select from qal.horus_memberships m where m.user_id=owner_id
    and m.org_id=horus_workspace_revisions.org_id and m.workspace_id=horus_workspace_revisions.workspace_id
    and m.role in ('owner','admin','operator','member'))
);

-- First-class circuit and trace reads without a second mutable source of truth.
create view qal.horus_circuits with (security_invoker=true) as
  select owner_id,org_id,workspace_id,project_id,revision,entry_sha256,
    f.key as filename,f.value as source_code,encode(sha256(convert_to(f.value,'UTF8')),'hex') as source_sha256
  from qal.horus_workspace_revisions r
  cross join lateral jsonb_each_text(r.project_jcs::jsonb->'files') f
  where f.key ~ '\.(dna|qasm)$';
create view qal.horus_execution_traces with (security_invoker=true) as
  select owner_id,org_id,workspace_id,project_id,revision,entry_sha256,project_sha256,updated_at,
    trace_sequence,previous_trace_entry_sha256,trace_entry_sha256,trace_sha256,trace_jcs,
    trace_jcs::jsonb->>'evidence' as evidence, false as hardware_verified
  from qal.horus_workspace_revisions where trace_sequence is not null;
revoke all on qal.horus_circuits, qal.horus_execution_traces from public, qal_app, qal_import;
grant select on qal.horus_circuits, qal.horus_execution_traces to qal_app;
commit;
