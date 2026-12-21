-- ONLY a disposable database with local Supabase roles and the proposed schema.
-- The harness refuses any existing jobs or credentials. The operator sets
-- SET qal.test_scope = 'disposable'; only on the isolated disposable connection.
-- Run with psql ON_ERROR_STOP=1 as a disposable superuser. There is no COMMIT.
begin;
do $test$
begin
  if current_setting('qal.test_scope',true) is distinct from 'disposable' then
    raise exception 'Disposable database required';
  end if;
  if exists(select 1 from qal_bq.jobs) or exists(select 1 from qal_bq.credentials)
      or exists(select 1 from qal_bq.heartbeat) then raise exception 'Empty queue required'; end if;
end
$test$;

set local role anon;
do $test$
begin
  if has_schema_privilege(current_user, 'qal_bq', 'usage')
    or has_function_privilege(current_user, 'public.qal_bluequbit(text,jsonb)', 'execute') then
    raise exception 'anon must not have queue access';
  end if;
  begin
    perform public.qal_bluequbit('claim','{}');
    raise exception 'anon took lease';
  exception when insufficient_privilege then null; end;
end
$test$;
set local role authenticated;
do $test$
begin
  if has_schema_privilege(current_user,'qal_bq','usage')
    or has_function_privilege(current_user,'public.qal_bluequbit(text,jsonb)','execute') then
    raise exception 'authenticated must not have queue access';
  end if;
  begin
    perform 1 from qal_bq.credentials;
    raise exception 'authenticated read credentials';
  exception when insufficient_privilege then null; end;
  begin
    perform public.qal_bluequbit('claim','{}');
    raise exception 'authenticated took lease';
  exception when insufficient_privilege then null; end;
  if to_regclass('public.workspace_provider_quotas') is not null and
     has_table_privilege(current_user,to_regclass('public.workspace_provider_quotas'),'UPDATE') then
    raise exception 'Legacy quota writable by browser';
  end if;
end
$test$;

reset role;
insert into auth.users(id) values ('10000000-0000-4000-8000-000000000001'),
  ('10000000-0000-4000-8000-000000000002');
insert into public.organizations(id,slug,name,created_by,monthly_shot_quota)
 values ('20000000-0000-4000-8000-000000000001','qal-db-fixture-org','Isolated fixture',
   '10000000-0000-4000-8000-000000000001',50000);
insert into public.organization_members(org_id,user_id,role) values
 ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','owner'),
 ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','member')
 on conflict(org_id,user_id) do nothing;
insert into public.workspaces(id,org_id,name,created_by)
 values ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',
   'Private test','10000000-0000-4000-8000-000000000001');
insert into public.projects(id,workspace_id,org_id,name,created_by)
 values ('40000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',
   '20000000-0000-4000-8000-000000000001','Owner only','10000000-0000-4000-8000-000000000001');

set local role service_role;
do $test$
declare
 owner_data jsonb:='{"userId":"10000000-0000-4000-8000-000000000001","orgId":"20000000-0000-4000-8000-000000000001","workspaceId":"30000000-0000-4000-8000-000000000001"}';
 member_data jsonb:=owner_data||'{"userId":"10000000-0000-4000-8000-000000000002"}';
 ver uuid:=gen_random_uuid();
 body jsonb:=member_data||jsonb_build_object('credentialVersion',ver);
 frozen jsonb;
 msg jsonb;
 response jsonb;
 choice jsonb;
 task jsonb;
 lease jsonb;
 proof jsonb;
 id uuid;
 shot_use bigint;
 digest text:=encode(sha256(convert_to('fixture','UTF8')),'hex');
 i integer;
begin
 begin
   perform public.qal_bluequbit('status',member_data||jsonb_build_object('orgId',gen_random_uuid()));
   raise exception 'Cross-organization status accepted';
 exception when raise_exception then if sqlerrm<>'FORBIDDEN' then raise; end if; end;

 -- The placeholder is opaque synthetic test data. No live token or key is involved.
 response:=public.qal_bluequbit('save',member_data||jsonb_build_object('version',ver,'expectedVersion',null,
   'fingerprint','aabbccddeeff','label','Fixture','encrypted',repeat('x',88)));
 if response->'credential'->>'version' is distinct from ver::text or response::text like '%encrypted%'
     or response->'credential'->'verifiedAt' is distinct from 'null'::jsonb then
   raise exception 'Saved state failed'; end if;
 if public.qal_bluequbit('status',owner_data)->'credential' is distinct from 'null'::jsonb then
   raise exception 'Organization owner read member credential'; end if;

 begin
   perform public.qal_bluequbit('test',body||jsonb_build_object('jobId',gen_random_uuid()));
   raise exception 'Offline worker accepted';
 exception when raise_exception then if sqlerrm<>'WORKER_OFFLINE' then raise; end if; end;
 perform public.qal_bluequbit('claim','{}');
 perform public.qal_bluequbit('test',body||jsonb_build_object('jobId',gen_random_uuid()));
 task:=public.qal_bluequbit('claim','{}')->'task';
 if task->>'op' is distinct from 'test' or task ? 'encrypted' then raise exception 'Missing private check'; end if;
 lease:=jsonb_build_object('jobId',task->>'jobId','leaseId',task->>'leaseId');
 if public.qal_bluequbit('credential',lease)->>'userId' is distinct from member_data->>'userId' then
   raise exception 'Leased identity changed'; end if;
 perform public.qal_bluequbit('finish',lease||'{"outcome":"verified"}');
 begin
   perform public.qal_bluequbit('credential',lease);
   raise exception 'Lease replay returned credential';
 exception when raise_exception then if sqlerrm<>'LEASE_INVALID' then raise; end if; end;

 -- Frozen fixture tests SQL binding, never sent to a provider or represented as a real circuit.
 frozen:=jsonb_build_object('source','fixture','sourceSha256',digest,'qasm','fixture','qasmSha256',digest,
   'irSha256',digest,'ir','{"qubits":1,"ops":[{"op":"x","qubits":[0],"params":[]}],"measurements":[0]}'::jsonb);
 id:=gen_random_uuid();
 msg:=body||jsonb_build_object('jobId',id,'shots',4096,'tag',id,'projectId',null,'sourceSha256',digest,'frozen',frozen);
 begin
   perform public.qal_bluequbit('preview',msg||'{"projectId":"40000000-0000-4000-8000-000000000001"}');
   raise exception 'Member spent on another owner project';
 exception when raise_exception then if sqlerrm<>'FORBIDDEN' then raise; end if; end;
 begin
   perform public.qal_bluequbit('preview',jsonb_set(msg,'{frozen,ir,extra}','true'::jsonb));
   raise exception 'Unexpected IR field accepted';
 exception when raise_exception then if sqlerrm<>'INVALID_REQUEST' then raise; end if; end;
 perform public.qal_bluequbit('preview',msg);
 perform public.qal_bluequbit('preview',msg);
 begin
   perform public.qal_bluequbit('preview',msg||'{"shots":1}');
   raise exception 'Duplicate job changed shot count';
 exception when raise_exception then if sqlerrm<>'IDEMPOTENCY_CONFLICT' then raise; end if; end;
 task:=public.qal_bluequbit('claim','{}')->'task';
 if task->>'op' is distinct from 'estimate' then raise exception 'Estimate missing'; end if;
 lease:=jsonb_build_object('jobId',id,'leaseId',task->>'leaseId');
 perform public.qal_bluequbit('finish',lease||'{"outcome":"estimated","estimatedCostUsd":0}');
 choice:=body||jsonb_build_object('jobId',id,'approvalId',gen_random_uuid(),'shots',4096,'sourceSha256',digest);
 begin
   perform public.qal_bluequbit('approve',choice||'{"shots":1}');
   raise exception 'Stale approval accepted';
 exception when raise_exception then if sqlerrm<>'STALE_INPUT' then raise; end if; end;
 perform public.qal_bluequbit('approve',choice);
 perform public.qal_bluequbit('approve',choice);
 begin
   perform public.qal_bluequbit('approve',choice||jsonb_build_object('approvalId',gen_random_uuid()));
   raise exception 'Duplicate authorization accepted';
 exception when raise_exception then if sqlerrm<>'IDEMPOTENCY_CONFLICT' then raise; end if; end;
 select sum(shots_used) into shot_use from public.org_usage_ledger where org_id=(member_data->>'orgId')::uuid;
 if shot_use is distinct from 4096 then raise exception 'Reservation not exactly once'; end if;
 task:=public.qal_bluequbit('claim','{}')->'task';
 if task->>'op' is distinct from 'submit' then raise exception 'Leased submission missing'; end if;
 lease:=jsonb_build_object('jobId',id,'leaseId',task->>'leaseId');
 perform public.qal_bluequbit('mark',lease||jsonb_build_object('submittedSha256',digest));
 begin
   perform public.qal_bluequbit('mark',lease||jsonb_build_object('submittedSha256',digest));
   raise exception 'Duplicate marker accepted';
 exception when raise_exception then if sqlerrm<>'INVALID_STATE' then raise; end if; end;
 perform public.qal_bluequbit('finish',lease||'{"outcome":"submitted","providerJobId":"offline-id-1"}');
 update qal_bq.jobs set next_at=clock_timestamp()-interval '1 second' where jobs.id=(choice->>'jobId')::uuid;
 task:=public.qal_bluequbit('claim','{}')->'task';
 if task->>'op' is distinct from 'poll' or task->>'providerJobId' is distinct from 'offline-id-1' then
   raise exception 'Lost provider identity'; end if;
 lease:=jsonb_build_object('jobId',id,'leaseId',task->>'leaseId');
 proof:=jsonb_build_object('providerJobId','offline-id-1','device','cpu','shots',4096,'tag',id,
     'runtimeSeconds',0,'costUsd',0,'submittedSha256',digest,'counts','{"1":4096}'::jsonb);
 begin
   perform public.qal_bluequbit('finish',lease||jsonb_build_object('outcome','completed',
      'result',proof||'{"counts":{"1":4095}}'));
   raise exception 'Partial counts accepted';
 exception when raise_exception then if sqlerrm<>'INVALID_RESULT' then raise; end if; end;
 perform public.qal_bluequbit('finish',lease||jsonb_build_object('outcome','completed','result',proof));
 response:=public.qal_bluequbit('receipt',body||jsonb_build_object('jobId',id));
 if response->'job'->'result' is distinct from proof or response->'job'->'frozen' is distinct from frozen
     then raise exception 'Evidence lost'; end if;
 begin
   perform public.qal_bluequbit('receipt',owner_data||jsonb_build_object('jobId',id));
   raise exception 'Other member saw receipt';
 exception when raise_exception then if sqlerrm<>'JOB_NOT_FOUND' then raise; end if; end;

 -- Subtransactions isolate financial holds, including corrupted fixture data. Only
 -- the explicit ZX001 rollback signal is consumed. Real failures abort this suite.
 for i in 1..4 loop
   begin
     id:=gen_random_uuid();
     msg:=msg||jsonb_build_object('jobId',id,'tag',id);
     perform public.qal_bluequbit('preview',msg);
     task:=public.qal_bluequbit('claim','{}')->'task';
     lease:=jsonb_build_object('jobId',id,'leaseId',task->>'leaseId');
     perform public.qal_bluequbit('finish',lease||'{"outcome":"estimated","estimatedCostUsd":0}');
     choice:=choice||jsonb_build_object('jobId',id,'approvalId',gen_random_uuid());
     perform public.qal_bluequbit('approve',choice);
     task:=public.qal_bluequbit('claim','{}')->'task';
     if task->>'op' is distinct from 'submit' then raise exception 'Missing submit lease'; end if;
     lease:=jsonb_build_object('jobId',id,'leaseId',task->>'leaseId');
     if i=1 then
       -- Simulate a ledger shortfall before a pre-dispatch refund. A second job
       -- must still be claimable, with the disputed debit quarantined.
       update public.org_usage_ledger set shots_used=0 where org_id=(member_data->>'orgId')::uuid;
       update qal_bq.jobs set expires_at=clock_timestamp()-interval '1 second'
         where jobs.id=(choice->>'jobId')::uuid;
       perform public.qal_bluequbit('test',body||jsonb_build_object('jobId',gen_random_uuid()));
       task:=public.qal_bluequbit('claim','{}')->'task';
       if task->>'op' is distinct from 'test' then raise exception 'Ledger mismatch blocked unrelated work'; end if;
       if not exists(select 1 from qal_bq.jobs
           where jobs.id=(choice->>'jobId')::uuid and status='review' and error='LEDGER_MISMATCH'
             and budget_state='held' and charged_month is not null and lease_id is null)
         or (select sum(shots_used) from public.org_usage_ledger
             where org_id=(member_data->>'orgId')::uuid) is distinct from 0 then
         raise exception 'Incorrect ledger shortfall handling';
       end if;
     else
       perform public.qal_bluequbit('mark',lease||jsonb_build_object('submittedSha256',digest));
       perform public.qal_bluequbit('finish',lease||'{"outcome":"submitted","providerJobId":"offline-id-2"}');
       perform public.qal_bluequbit('cancel',body||jsonb_build_object('jobId',id));
       task:=public.qal_bluequbit('claim','{}')->'task';
       if task->>'op' is distinct from 'cancel' or exists (select 1 from qal_bq.jobs
               where jobs.id=(choice->>'jobId')::uuid and cancel_sent) then
         raise exception 'Cancellation sent before confirmation';
       end if;
       lease:=jsonb_build_object('jobId',id,'leaseId',task->>'leaseId');
       if i=2 then
         update qal_bq.jobs set lease_until=clock_timestamp()-interval '1 second'
           where jobs.id=(choice->>'jobId')::uuid;
       elsif i=3 then
         perform public.qal_bluequbit('finish',lease||'{"outcome":"retry"}');
       else
         perform public.qal_bluequbit('finish',lease||'{"outcome":"running"}');
         update qal_bq.jobs set next_at=clock_timestamp()-interval '1 second'
           where jobs.id=(choice->>'jobId')::uuid;
       end if;
       task:=public.qal_bluequbit('claim','{}')->'task';
       if i=4 then
         if task->>'op' is distinct from 'poll' or task->>'providerJobId' is distinct from 'offline-id-2' then
           raise exception 'Acknowledged cancellation did not poll'; end if;
       elsif task is distinct from 'null'::jsonb or not exists(select 1 from qal_bq.jobs
          where jobs.id=(choice->>'jobId')::uuid and status='review' and error='CANCEL_UNCONFIRMED'
           and budget_state='held' and charged_month is not null and lease_id is null and not cancel_sent) then
         raise exception 'Unconfirmed cancellation was not held';
       end if;
       if (select sum(shots_used) from public.org_usage_ledger
             where org_id=(member_data->>'orgId')::uuid) is distinct from 8192 then
         raise exception 'Post-dispatch cancellation incorrectly refunded';
       end if;
     end if;
     raise sqlstate 'ZX001' using message='Rollback isolated fixture';
   exception when sqlstate 'ZX001' then null; end;
 end loop;

 -- Cancellation before mark refunds the reservation once. A paid estimate fails.
 -- An ambiguous mark leaves held usage and no task for another submission.
 for i in 1..4 loop
   id:=gen_random_uuid();
   msg:=msg||jsonb_build_object('jobId',id,'tag',id);
   perform public.qal_bluequbit('preview',msg);
   task:=public.qal_bluequbit('claim','{}')->'task';
   lease:=jsonb_build_object('jobId',id,'leaseId',task->>'leaseId');
   perform public.qal_bluequbit('finish',lease||jsonb_build_object('outcome','estimated','estimatedCostUsd',
     case when i=2 then 1 else 0 end));
   choice:=choice||jsonb_build_object('jobId',id,'approvalId',gen_random_uuid());
   if i=2 then
     if (select status from qal_bq.jobs where jobs.id=(choice->>'jobId')::uuid) is distinct from 'failed' then
       raise exception 'Paid estimate allowed'; end if;
     continue;
   end if;
   if i=3 then
     update qal_bq.jobs set expires_at=clock_timestamp()-interval '1 second' where jobs.id=(choice->>'jobId')::uuid;
     begin
       perform public.qal_bluequbit('approve',choice);
       raise exception 'Expired preview accepted';
     exception when raise_exception then if sqlerrm<>'PREVIEW_EXPIRED' then raise; end if; end;
     continue;
   end if;
   perform public.qal_bluequbit('approve',choice);
   task:=public.qal_bluequbit('claim','{}')->'task';
   lease:=jsonb_build_object('jobId',id,'leaseId',task->>'leaseId');
   if i=1 then
     perform public.qal_bluequbit('cancel',body||jsonb_build_object('jobId',id));
     perform public.qal_bluequbit('cancel',body||jsonb_build_object('jobId',id));
     begin
       perform public.qal_bluequbit('mark',lease||jsonb_build_object('submittedSha256',digest));
       raise exception 'Cancelled lease still submitted';
     exception when raise_exception then if sqlerrm<>'LEASE_INVALID' then raise; end if; end;
     select sum(shots_used) into shot_use from public.org_usage_ledger where org_id=(member_data->>'orgId')::uuid;
     if shot_use is distinct from 4096 then raise exception 'Cancellation accounting incorrect'; end if;
   else
     perform public.qal_bluequbit('mark',lease||jsonb_build_object('submittedSha256',digest));
     update qal_bq.jobs set lease_until=clock_timestamp()-interval '1 second' where jobs.id=(choice->>'jobId')::uuid;
     if public.qal_bluequbit('claim','{}')->'task' is distinct from 'null'::jsonb then
       raise exception 'Resubmitted ambiguous job'; end if;
     if (select budget_state from qal_bq.jobs where jobs.id=(choice->>'jobId')::uuid) is distinct from 'held' then
       raise exception 'Uncertain job refunded'; end if;
   end if;
 end loop;
 response:=public.qal_bluequbit('save',member_data||jsonb_build_object('version',gen_random_uuid(),'expectedVersion',ver,
   'fingerprint','ffeeddccbbaa','label','Changed','encrypted',repeat('y',88)));
 if response->'credential'->'verifiedAt' is distinct from 'null'::jsonb then raise exception 'Rotation kept verified state'; end if;
 begin
   perform public.qal_bluequbit('disconnect',body);
   raise exception 'Revoked wrong key';
 exception when raise_exception then if sqlerrm<>'KEY_CHANGED' then raise; end if; end;
 response:=public.qal_bluequbit('disconnect',member_data||jsonb_build_object('credentialVersion',response->'credential'->>'version'));
 if response->'credential' is distinct from 'null'::jsonb or exists(select 1 from qal_bq.credentials where encrypted is not null) then
   raise exception 'Disconnect retained ciphertext'; end if;
 raise notice 'SIMULATED disposable database assertions complete';
end
$test$;
rollback;
