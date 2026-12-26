-- Publication and research services. The verifier ledger is read-only to the app.
begin;
set local lock_timeout='5s';
create unique index if not exists workspaces_tenant_id on qal.workspaces(org_id,id);
create unique index if not exists cli_runs_tenant_id on qal.cli_runs(org_id,id);

create table qal.verified_dispositions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations(id),
  cli_run_id uuid,
  disposition_id uuid,
  source_status text not null default 'PREVIEW_COMPLETE',
  verified_status text not null check (verified_status in ('VERIFIED', 'FAILED_PARITY')),
  input_sha256 text not null check (input_sha256 ~ '^[0-9a-f]{64}$'),
  output_sha256 text not null check (output_sha256 ~ '^[0-9a-f]{64}$'),
  verifier_signature text not null check (verifier_signature ~ '^[0-9a-f]{64}$'),
  verifier_id text not null,
  verified_at timestamptz not null default now(),
  unique (cli_run_id),
  unique(org_id, id),
  hardware boolean not null default false,
  evidence_class text not null default 'SIMULATED',
  provider_name text,
  provider_job_id text,
  shots_executed integer,
  hqc_cost numeric(12,4),
  calibration_metadata jsonb not null default '{}'::jsonb,
  check ((hardware=false and evidence_class='SIMULATED')
         or (hardware=true and evidence_class='HARDWARE_ATTESTED' and provider_job_id is not null)),
  foreign key(org_id, cli_run_id) references qal.cli_runs(org_id, id),
  foreign key(org_id, disposition_id) references qal.osiris_dispositions(org_id, id)
);

create table qal.zenodo_depositions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations(id),
  project_id uuid not null,
  disposition_id uuid,
  verified_disposition_id uuid,
  deposition_id text not null,
  doi text,
  environment text not null check (environment in ('sandbox', 'production')),
  status text not null check (status in ('draft', 'published')),
  record_url text not null,
  manifest_sha256 text not null check (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_files jsonb not null default '[]'::jsonb,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  foreign key(org_id, project_id) references qal.projects(org_id, id),
  foreign key(org_id, disposition_id) references qal.osiris_dispositions(org_id, id),
  foreign key(org_id, verified_disposition_id) references qal.verified_dispositions(org_id, id)
);

create table qal.workspace_embeddings (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations(id),
  workspace_id uuid,
  project_id uuid,
  source_kind text not null check (source_kind in ('file', 'disposition', 'zenodo', 'run')),
  source_ref text not null check (char_length(source_ref) between 1 and 260),
  content_excerpt text not null check (char_length(content_excerpt) between 1 and 8000),
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  embedding real[] not null check (array_ndims(embedding)=1 and cardinality(embedding)=1536 and array_position(embedding,null) is null),
  metadata jsonb not null default '{}'::jsonb,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, source_kind, source_ref),
  foreign key(org_id, workspace_id) references qal.workspaces(org_id, id),
  foreign key(org_id, project_id) references qal.projects(org_id, id)
);

create table qal.marketplace_packages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references qal.organizations(id),
  project_id uuid,
  slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'),
  name text not null check (char_length(name) between 2 and 120),
  description text not null default '' check (char_length(description) <= 2000),
  category text not null default 'algorithms' check (
    category in ('fundamentals', 'algorithms', 'qec', 'chemistry', 'optimization', 'visualization')
  ),
  language text not null default 'dnalang' check (language in ('dnalang', 'openqasm3', 'python')),
  difficulty text not null default 'intermediate' check (
    difficulty in ('beginner', 'intermediate', 'advanced', 'expert')
  ),
  source_code text not null check (octet_length(source_code) <= 65536),
  tags jsonb not null default '[]'::jsonb,
  visibility text not null default 'org' check (visibility in ('org', 'public')),
  zenodo_doi text,
  verified_disposition_id uuid,
  is_verified boolean not null default false,
  fork_count integer not null default 0 check (fork_count >= 0),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, slug),
  foreign key(org_id, project_id) references qal.projects(org_id, id),
  foreign key(org_id, verified_disposition_id) references qal.verified_dispositions(org_id, id)
);

create table qal.public_verification_proofs (
  disposition_id uuid primary key,
  org_id uuid not null references qal.organizations(id),
  project_id uuid,
  title text not null check (char_length(title) between 2 and 240),
  compiler_version text not null default 'dnalang-0.4',
  evidence_class text not null default 'SIMULATED' check (evidence_class in ('SIMULATED', 'HARDWARE_ATTESTED')),
  hardware boolean not null default false,
  verified_status text not null check (verified_status in ('VERIFIED', 'PREVIEW_COMPLETE', 'FAILED_PARITY')),
  input_sha256 text not null check (input_sha256 ~ '^[0-9a-f]{64}$'),
  output_sha256 text not null check (output_sha256 ~ '^[0-9a-f]{64}$'),
  verifier_signature text check (verifier_signature is null or verifier_signature ~ '^[0-9a-f]{64}$'),
  verifier_id text,
  zenodo_doi text,
  published_by uuid not null,
  published_at timestamptz not null default now(),
  foreign key(org_id, project_id) references qal.projects(org_id, id),
  foreign key(org_id, disposition_id) references qal.verified_dispositions(org_id, id)
);


create index on qal.workspace_embeddings(org_id,updated_at desc);
create index on qal.marketplace_packages(updated_at desc) where visibility='public';
create index on qal.verified_dispositions(org_id,disposition_id);
create index on qal.zenodo_depositions(org_id,created_at desc);

-- Recheck membership and SSO even when a cached principal still holds a role.
create function qal.publication_access(tenant uuid, writing boolean) returns boolean
language sql stable set search_path=pg_catalog as $$
  select qal.allowed(tenant,writing) and exists (
    select 1 from qal.organizations o
      join qal.organization_members m on m.org_id=o.id and m.user_id=qal.actor()
    where o.id=tenant and not o.sso_enforced and m.role=qal.role_in(o.id))
$$;
revoke all on function qal.publication_access(uuid,boolean) from public;
grant execute on function qal.publication_access(uuid,boolean) to qal_app;

do $$
declare t regclass;
begin
  foreach t in array array['qal.verified_dispositions','qal.zenodo_depositions',
    'qal.public_verification_proofs','qal.marketplace_packages','qal.workspace_embeddings']::regclass[] loop
    execute format('alter table %s enable row level security', t);
    execute format('alter table %s force row level security', t);
    execute format('revoke all on %s from public, qal_app, qal_import, qal_worker', t);
    execute format('grant select,insert on %s to qal_import', t);
    execute format('create policy import_read on %s for select to qal_import
      using (org_id=nullif(current_setting(''qal.import_org'',true),'''')::uuid)', t);
    execute format('create policy import_insert on %s for insert to qal_import
      with check (org_id=nullif(current_setting(''qal.import_org'',true),'''')::uuid)', t);
    execute format('create policy member_read on %s for select to qal_app
      using (qal.publication_access(org_id,false))', t);
  end loop;
end $$;

grant select on qal.verified_dispositions to qal_app;
grant select,insert on qal.zenodo_depositions, qal.workspace_embeddings to qal_app;
grant update (workspace_id,project_id,content_excerpt,content_sha256,embedding,metadata,updated_at)
  on qal.workspace_embeddings to qal_app;
create policy self_insert on qal.workspace_embeddings for insert to qal_app with check (
  created_by=qal.actor() and qal.publication_access(org_id,true));
create policy writer_update on qal.workspace_embeddings for update to qal_app
  using (qal.publication_access(org_id,true)) with check (qal.publication_access(org_id,true));
create policy self_insert on qal.zenodo_depositions for insert to qal_app with check (
  created_by=qal.actor() and qal.publication_access(org_id,true) and
  (environment='sandbox' or exists (
    select 1 from qal.verified_dispositions v where v.id=verified_disposition_id
    and v.org_id=zenodo_depositions.org_id and v.verified_status='VERIFIED' and not v.hardware)));

-- Only the opt-in public projection may be read. Match every attestation field
-- to a ledger row and reject unverified hardware claims, including linked runs.
grant insert, select (disposition_id,title,compiler_version,evidence_class,hardware,verified_status,
  input_sha256,output_sha256,verifier_signature,verifier_id,zenodo_doi,published_at)
  on qal.public_verification_proofs to qal_app;
create policy published on qal.public_verification_proofs for select to qal_app using (true);
create policy opt_in on qal.public_verification_proofs for insert to qal_app with check (
  published_by=qal.actor() and qal.publication_access(org_id,true)
  and qal.has_role(org_id,array['owner','admin','operator'])
  and not hardware and evidence_class='SIMULATED' and exists (
    select 1 from qal.verified_dispositions v
      left join qal.cli_runs r on (r.org_id,r.id)=(v.org_id,v.cli_run_id)
    where v.id=public_verification_proofs.disposition_id and v.org_id=public_verification_proofs.org_id
      and not v.hardware and (v.cli_run_id is null or (not r.hardware and r.evidence_class='SIMULATED'))
      and (v.verified_status,v.input_sha256,v.output_sha256,v.verifier_signature,v.verifier_id)
        =(public_verification_proofs.verified_status,public_verification_proofs.input_sha256,
          public_verification_proofs.output_sha256,public_verification_proofs.verifier_signature,
          public_verification_proofs.verifier_id)));

grant insert,select,update(fork_count) on qal.marketplace_packages to qal_app;
create policy published on qal.marketplace_packages for select to qal_app using (visibility='public');
create policy self_insert on qal.marketplace_packages for insert to qal_app with check (
  created_by=qal.actor() and qal.publication_access(org_id,true) and fork_count=0
  and ((not is_verified and verified_disposition_id is null) or (is_verified and exists (
    select 1 from qal.verified_dispositions v where v.id=verified_disposition_id
      and v.org_id=marketplace_packages.org_id and v.verified_status='VERIFIED' and not v.hardware
      and v.input_sha256=encode(sha256(convert_to(marketplace_packages.source_code,'UTF8')),'hex')))));
create policy count_fork on qal.marketplace_packages for update to qal_app using (
  (visibility='public' or qal.publication_access(org_id,true))
  and exists (select 1 from qal.organization_members m where m.user_id=qal.actor()
    and qal.publication_access(m.org_id,true)));
-- Provision a dedicated unprivileged login separately. No app or queue worker
-- may issue attestations. Hardware and refused jobs are outside this worker.
do $$
begin
  if not exists(select from pg_roles where rolname='qal_verifier') then
    create role qal_verifier nologin nosuperuser nobypassrls;
  elsif exists(select from pg_roles where rolname='qal_verifier' and
    (rolcanlogin or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication)) then
    raise exception 'unsafe existing qal_verifier';
  end if;
end $$;
grant usage on schema qal to qal_verifier;
grant select (id,org_id,command,args,exit_code,stdout_excerpt,stderr_excerpt,
  artifact_sha256,hardware,evidence_class,created_at) on qal.cli_runs to qal_verifier;
create policy pending_runs on qal.cli_runs for select to qal_verifier
  using (not hardware and evidence_class='SIMULATED' and exit_code is not null);
grant select(cli_run_id),insert(org_id,cli_run_id,verified_status,input_sha256,output_sha256,
  verifier_signature,verifier_id) on qal.verified_dispositions to qal_verifier;
create policy verified_ids on qal.verified_dispositions for select to qal_verifier using (true);
create policy simulated_run on qal.verified_dispositions for insert to qal_verifier with check (
  not hardware and evidence_class='SIMULATED' and cli_run_id is not null
  and exists (select 1 from qal.cli_runs r where r.id=cli_run_id and r.org_id=verified_dispositions.org_id
    and (verified_status='FAILED_PARITY' or (r.exit_code=0 and r.artifact_sha256=output_sha256))));
commit;
