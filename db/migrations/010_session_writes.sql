-- After 008. Keep its restrictive eligibility, current org role and SSO
-- policies. Only a workspace writer may start or extend their own session.
begin;
set local lock_timeout = '5s';

grant insert (org_id, workspace_id, project_id, title, created_by), update (updated_at)
  on qal.copilot_sessions to qal_app;
grant insert (org_id, session_id, role, content, created_by)
  on qal.copilot_messages to qal_app;

create policy start_session on qal.copilot_sessions for insert to qal_app with check (
  created_by=qal.actor() and qal.allowed(org_id,true)
  and exists (
    select from qal.horus_memberships m join qal.workspaces w on (w.org_id,w.id)=(m.org_id,m.workspace_id)
    where m.user_id=qal.actor()
      and (m.org_id,m.workspace_id)=(copilot_sessions.org_id,copilot_sessions.workspace_id)
      and m.role in ('owner','admin','operator','member'))
  and (project_id is null or exists (
    select from qal.projects p where not p.archived
      and (p.org_id,p.workspace_id,p.id)=(copilot_sessions.org_id,copilot_sessions.workspace_id,copilot_sessions.project_id)))
);

-- Only updated_at is writable. Row eligibility is checked on both versions.
create policy touch_session on qal.copilot_sessions for update to qal_app using (
  created_by=qal.actor() and qal.allowed(org_id,true)
  and exists (
    select from qal.horus_memberships m join qal.workspaces w on (w.org_id,w.id)=(m.org_id,m.workspace_id)
    where m.user_id=qal.actor()
      and (m.org_id,m.workspace_id)=(copilot_sessions.org_id,copilot_sessions.workspace_id)
      and m.role in ('owner','admin','operator','member'))
);

-- No grants for tool_calls, timestamps, supplied IDs or edits of existing turns.
create policy append_user_message on qal.copilot_messages for insert to qal_app with check (
  role='user' and created_by=qal.actor() and qal.allowed(org_id,true)
  and exists (
    select from qal.copilot_sessions s join qal.horus_memberships m
      on (m.org_id,m.workspace_id,m.user_id)=(s.org_id,s.workspace_id,s.created_by)
    where s.created_by=qal.actor() and m.role in ('owner','admin','operator','member')
      and (s.org_id,s.id)=(copilot_messages.org_id,copilot_messages.session_id))
);
commit;
