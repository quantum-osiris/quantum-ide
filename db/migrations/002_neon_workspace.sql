-- PostgreSQL 15+. Apply once as a migrator after 001. No application logins are created.
-- GRANT qal_app to a dedicated unprivileged login. Never use the owner as the runtime.
begin;
set local lock_timeout = '5s';
do $$
begin
  if not exists (select from pg_roles where rolname = 'qal_app') then
    create role qal_app nologin nosuperuser nobypassrls;
  elsif exists (select from pg_roles where rolname='qal_app' and
                (rolsuper or rolbypassrls or rolcanlogin or rolcreaterole or rolcreatedb)) then
    raise exception 'unsafe existing qal_app';
  end if;
  if not exists (select from pg_roles where rolname='qal_import') then
    create role qal_import nologin nosuperuser nobypassrls;
  elsif exists (select from pg_roles where rolname='qal_import' and
                (rolsuper or rolbypassrls or rolcanlogin or rolcreaterole or rolcreatedb)) then
    raise exception 'unsafe existing qal_import';
  end if;
end $$;
create schema qal;
revoke all on schema qal from public;
grant usage on schema public, qal to qal_app;

-- The server obtains memberships from authenticated Supabase RLS on every request.
-- Only server SQL can set this transaction-local context. No browser SQL endpoint.
create function qal.actor() returns uuid language sql stable set search_path=pg_catalog as $$
  select nullif(current_setting('qal.actor',true),'')::uuid
$$;
create function qal.allowed(tenant uuid, writing boolean) returns boolean
language sql stable set search_path=pg_catalog as $$
  select qal.actor() is not null and coalesce(
    (nullif(current_setting('qal.memberships',true),'')::jsonb ->> tenant::text)
    = any(case when writing then array['owner','admin','operator','member']
               else array['owner','admin','operator','member','viewer'] end), false)
$$;

create table qal.projects (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null, workspace_id uuid not null, created_by uuid not null,
  name text not null check (char_length(name) between 1 and 160),
  description text not null default '', language text not null check (language in ('dnalang','openqasm3','python')),
  source_code text not null check (octet_length(source_code)<=65536),
  compiled_qasm text, zenodo_doi text, archived boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  revision bigint not null default 1 check(revision>0),
  unique(org_id,id)
);
create index on qal.projects (org_id, updated_at desc, id) where not archived;
-- Immutable snapshots double as a replayable compatibility outbox.
create table qal.project_revisions (
  org_id uuid, project_id uuid, revision bigint, actor_id uuid not null, snapshot jsonb not null,
  source_sha256 text not null, recorded_at timestamptz not null default now(),
  primary key(org_id,project_id,revision), foreign key(org_id,project_id) references qal.projects(org_id,id),
  check(source_sha256=encode(sha256(convert_to(snapshot->>'source_code','UTF8')),'hex'))
);
create table qal.project_sync (
  org_id uuid, project_id uuid, revision bigint not null, synced_at timestamptz not null default now(),
  primary key(org_id,project_id),
  foreign key(org_id,project_id,revision) references qal.project_revisions
);
create table qal.requests (
  org_id uuid, actor_id uuid, request_key uuid, request_sha256 text not null check(request_sha256 ~ '^[a-f0-9]{64}$'),
  project_id uuid not null, revision bigint not null,
  primary key(org_id,actor_id,request_key),
  foreign key(org_id,project_id,revision) references qal.project_revisions
);
create function qal.revise() returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op='UPDATE' then
    new.revision:=old.revision+1;
    new.updated_at:=clock_timestamp();
  end if;
  return new;
end $$;
create trigger revise before update on qal.projects for each row execute function qal.revise();

create function qal.snapshot() returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  insert into qal.project_revisions(org_id,project_id,revision,actor_id,snapshot,source_sha256)
    values (new.org_id,new.id,new.revision,coalesce(qal.actor(),new.created_by),to_jsonb(new),
            encode(sha256(convert_to(new.source_code,'UTF8')),'hex'));
  return new;
end $$;
create trigger snapshot after insert or update on qal.projects for each row execute function qal.snapshot();

-- Preserve the separate execution-receipt stream. Raw JCS retains the original submitted bytes.
create table qal.execution_receipts (
  org_id uuid, receipt_id text, created_by uuid not null, ledger_sequence bigint not null check(ledger_sequence between 0 and 9007199254740991),
  receipt_sha256 text not null check(receipt_sha256 ~ '^[a-f0-9]{64}$'),
  payload_jcs text not null check(octet_length(payload_jcs)<=262144),
  receipt_preimage text not null,
  created_at timestamptz not null default now(),
  primary key(org_id,receipt_id), unique(org_id,ledger_sequence), unique(org_id,receipt_sha256),
  check(receipt_sha256=encode(sha256(convert_to(receipt_preimage,'UTF8')),'hex')),
  check(payload_jcs::jsonb ?& array['orgId','receiptId','receiptSha256','ledgerSequence','receiptJson','entrySha256','previousEntrySha256']),
  check((payload_jcs::jsonb->>'orgId')::uuid=org_id and payload_jcs::jsonb->>'receiptId'=receipt_id
    and payload_jcs::jsonb->>'receiptSha256'=receipt_sha256
    and (payload_jcs::jsonb->>'ledgerSequence')::bigint=ledger_sequence
    and (payload_jcs::jsonb->'receiptJson'=receipt_preimage::jsonb
      or (payload_jcs::jsonb->'receiptJson')-'receipt_sha256'=receipt_preimage::jsonb))
);
create index on qal.execution_receipts(org_id, ledger_sequence desc);

-- Guard non-HTTP inserts as well. Entry hashes are caller references, never signed attestations.
create function qal.execution_head() returns trigger language plpgsql set search_path=pg_catalog as $$
declare n bigint; parent text; payload jsonb:=new.payload_jcs::jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(new.org_id::text,3));
  select ledger_sequence,payload_jcs::jsonb->>'entrySha256' into n,parent
    from qal.execution_receipts where org_id=new.org_id order by ledger_sequence desc limit 1;
  if (case when n is null then new.ledger_sequence not in (0,1) else new.ledger_sequence<>n+1 end) or
     payload->>'previousEntrySha256' is distinct from coalesce(parent,repeat('0',64)) or
     coalesce(payload->>'entrySha256','') !~ '^[a-f0-9]{64}$' or
     payload->>'signatureStatus' is distinct from 'UNSIGNED' or
     coalesce(payload->>'evidenceClass','HARDWARE_VERIFIED')='HARDWARE_VERIFIED' then
    raise exception 'invalid execution receipt' using errcode='23514';
  end if;
  return new;
end $$;
create trigger execution_head before insert on qal.execution_receipts
  for each row execute function qal.execution_head();

-- Strengthen the tenant and lineage keys of the existing research store.
alter table public.research_projects add unique(org_id,project_id);
alter table public.project_runs add unique(org_id,project_id,run_id),
  add foreign key(org_id,project_id) references public.research_projects(org_id,project_id);
alter table public.project_artifacts add unique(org_id,project_id,artifact_id),
  add foreign key(org_id,project_id) references public.research_projects(org_id,project_id),
  add foreign key(org_id,project_id,run_id) references public.project_runs(org_id,project_id,run_id),
  add foreign key(org_id,project_id,parent_artifact_id) references public.project_artifacts(org_id,project_id,artifact_id);
alter table public.project_paper_drafts add foreign key(org_id,project_id)
  references public.research_projects(org_id,project_id);

create table qal.audit_receipts (
  org_id uuid, project_id uuid, run_id uuid not null, seq bigint check(seq between 1 and 9007199254740991),
  prev_receipt_sha256 text, rfc8785_jcs text not null, receipt_sha256 text not null,
  primary key(org_id,project_id,seq),
  unique(org_id,project_id,run_id), unique(org_id,project_id,receipt_sha256),
  unique nulls not distinct(org_id,project_id,prev_receipt_sha256),
  foreign key(org_id,project_id,run_id) references public.project_runs(org_id,project_id,run_id),
  foreign key(org_id,project_id,prev_receipt_sha256) references qal.audit_receipts(org_id,project_id,receipt_sha256),
  check(receipt_sha256=encode(sha256(convert_to(rfc8785_jcs,'UTF8')),'hex'))
);

-- A fixed, sorted, ASCII-only JCS envelope. Original run hashes remain unchanged.
create function qal.check_head() returns trigger language plpgsql set search_path=pg_catalog as $$
declare head qal.audit_receipts; r public.project_runs; canonical text;
begin
  perform pg_advisory_xact_lock(hashtextextended(new.org_id::text||'/'||new.project_id::text,0));
  select * into head from qal.audit_receipts
    where org_id=new.org_id and project_id=new.project_id order by seq desc limit 1;
  select * into strict r from public.project_runs
    where org_id=new.org_id and project_id=new.project_id and run_id=new.run_id;
  if r.recorded_by is distinct from qal.actor()::text then
    raise exception 'wrong principal' using errcode='42501';
  end if;
  if new.seq is distinct from coalesce(head.seq,0)+1 or
       new.prev_receipt_sha256 is distinct from head.receipt_sha256 then
    raise exception 'stale receipt head' using errcode='23514';
  end if;
  canonical := format('{"actor_id":"%s","org_id":"%s","prev_receipt_sha256":%s,"project_id":"%s","run_id":"%s","seq":%s,"source_receipt_sha256":"%s","version":1}',
    qal.actor(),new.org_id,coalesce(to_json(new.prev_receipt_sha256)::text,'null'),new.project_id,
    new.run_id,new.seq,r.receipt_jcs_sha256);
  if convert_to(new.rfc8785_jcs,'UTF8') is distinct from convert_to(canonical,'UTF8') then
    raise exception 'noncanonical audit envelope' using errcode='23514';
  end if;
  return new;
end $$;
create trigger check_head before insert on qal.audit_receipts for each row execute function qal.check_head();

create function qal.immutable() returns trigger language plpgsql as $$
begin raise exception 'append only' using errcode='55000'; end $$;
do $$
declare t regclass;
begin
  foreach t in array array['qal.projects','qal.project_revisions','qal.project_sync','qal.requests',
    'qal.audit_receipts','qal.execution_receipts','public.research_projects','public.project_runs',
    'public.project_artifacts','public.project_paper_drafts']::regclass[] loop
    execute format('alter table %s enable row level security',t);
    execute format('alter table %s force row level security',t);
    execute format('revoke all on %s from public, qal_app',t);
    execute format('grant select, insert on %s to qal_app',t);
    execute format('create policy tenant_read on %s for select to qal_app using (qal.allowed(org_id,false))',t);
    execute format('create policy tenant_write on %s for insert to qal_app with check (qal.allowed(org_id,true))',t);
    if t in ('qal.projects'::regclass,'qal.project_sync'::regclass,'public.research_projects'::regclass) then
      execute format('create policy tenant_update on %s for update to qal_app using (qal.allowed(org_id,true)) with check (qal.allowed(org_id,true))',t);
    else
      execute format('create trigger immutable before update or delete or truncate on %s for each statement execute function qal.immutable()',t);
    end if;
  end loop;
end $$;
create policy self_insert on qal.projects as restrictive for insert with check(created_by=qal.actor());
create policy self_insert on qal.requests as restrictive for insert with check(actor_id=qal.actor());
create policy self_read on qal.requests as restrictive for select using(actor_id=qal.actor());
create policy self_insert on qal.project_revisions as restrictive for insert with check(actor_id=qal.actor());
create policy self_insert on qal.execution_receipts as restrictive for insert with check(created_by=qal.actor());
create policy self_insert on public.research_projects as restrictive for insert with check(created_by=qal.actor()::text);
create policy self_insert on public.project_paper_drafts as restrictive for insert with check(created_by=qal.actor()::text);
create policy simulated_only on public.project_runs as restrictive for insert
  with check(recorded_by=qal.actor()::text and not hardware and evidence_class<>'HARDWARE_VERIFIED' and execution_class<>'PHYSICAL_QPU');
grant update(name,description,source_code,compiled_qasm,language,archived,zenodo_doi) on qal.projects to qal_app;
grant update(revision,synced_at) on qal.project_sync to qal_app;
grant update(github_repo,github_branch,pinned_git_revision,byok_model_config,updated_at) on public.research_projects to qal_app;
revoke all on all functions in schema qal from public;
grant execute on function qal.actor(),qal.allowed(uuid,boolean) to qal_app;
-- A short-lived, separate migration login may add missing initial project snapshots.
-- No updates or deletes. Never grant this role to the pooled application login.
grant usage on schema qal to qal_import;
grant execute on function qal.actor() to qal_import;
grant select, insert on qal.projects,qal.project_revisions,qal.project_sync to qal_import;
do $$
declare t regclass;
begin
  foreach t in array array['qal.projects','qal.project_revisions','qal.project_sync']::regclass[] loop
    execute format('create policy import_read on %s for select to qal_import
      using (org_id=nullif(current_setting(''qal.import_org'',true),'''')::uuid)',t);
    execute format('create policy import_insert on %s for insert to qal_import
      with check (org_id=nullif(current_setting(''qal.import_org'',true),'''')::uuid)',t);
  end loop;
end $$;
commit;
