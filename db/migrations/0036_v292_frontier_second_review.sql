-- Cupel 2.9.2: a second review of every frontier bundle by DeepSeek, next to Claude's.
-- DeepSeek reads only what the agent sees: instruction.md, task.toml, README.md and environment/. It never receives tests/ (the hidden
-- case bank and the verifier), solution/ or authoring/ (where certified answers live), because DeepSeek's API terms do not rule out
-- training on what it receives, and a bundle's value to AI companies depends on its answers staying unseen.
-- A bundle goes to agent trials only when both reviews pass it; an objection from either sends it back to the author with both sets of
-- notes, and either finding it unsafe rejects it. The switch is in Admin -> Frontier tasks; with it off, or without a DeepSeek key,
-- Claude reviews alone and the review says so. DeepSeek's cost counts toward the same monthly cap.

alter table app.task_settings add column if not exists frontier_second_review boolean not null default true;

create or replace function app.frontier_second_review_on() returns boolean language sql stable security definer set search_path = app as $$
  select coalesce((select frontier_second_review from app.task_settings where id), true)
$$;

create or replace function app.set_frontier_second_review(p_on boolean) returns boolean language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can change this'; end if;
  if p_on is null then raise exception 'say on or off'; end if;
  update app.task_settings set frontier_second_review = p_on, updated_at = now() where id;
  perform app.log('frontier.settings', 'task_settings', 'frontier', jsonb_build_object('second_review', p_on));
  return p_on;
end $$;

-- authors never see either reviewer's notes for Cupel
create or replace function app.frontier_task_json(t app.frontier_tasks, p_admin boolean) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('id', t.id, 'code', t.code, 'domain', t.domain, 'title', t.title, 'status', t.status, 'version', t.version,
    'meta', t.meta, 'checks', t.checks, 'declarations', t.declarations, 'admin_note', t.admin_note,
    'brief', (select jsonb_build_object('id', b.id, 'code', b.code, 'title', b.title) from app.frontier_briefs b where b.id = t.brief_id),
    'review', case when p_admin then t.review else (t.review - 'reviewer_notes') #- '{second,reviewer_notes}' #- '{second,notes}' end,
    'verdict', t.verdict, 'created_at', t.created_at, 'updated_at', t.updated_at, 'submitted_at', t.submitted_at, 'decided_at', t.decided_at, 'accepted_at', t.accepted_at,
    'bundle', (select jsonb_build_object('version', x.version, 'file_name', x.file_name, 'size', x.size, 'sha256', x.sha256, 'files', jsonb_array_length(x.manifest), 'at', x.created_at)
               from app.frontier_bundles x where x.task_id = t.id and x.version = t.version),
    'trials', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'version', r.version, 'model', r.model, 'agent', r.agent, 'outcome', r.outcome, 'source', r.source,
               'minutes', r.minutes, 'note', r.note, 'at', r.created_at)
               || case when p_admin then jsonb_build_object('cost_cents', r.cost_cents, 'evidence_url', r.evidence_url) else '{}'::jsonb end order by r.created_at)
               from app.frontier_trials r where r.task_id = t.id), '[]'),
    'sales', (select count(*) from app.frontier_sale_items i where i.task_id = t.id),
    'earned_cents', (select coalesce(sum(i.author_cents), 0) from app.frontier_sale_items i where i.task_id = t.id))
  || case when p_admin then jsonb_build_object('author', (select jsonb_build_object('id', p.id, 'name', p.full_name, 'email', p.email) from app.profiles p where p.id = t.author_id),
       'errors', t.errors, 'review_cost_cents', (select coalesce(sum(cost_cents), 0) from app.frontier_runs r where r.task_id = t.id),
       'manifest', (select x.manifest from app.frontier_bundles x where x.task_id = t.id and x.version = t.version),
       'versions', (select coalesce(jsonb_agg(jsonb_build_object('version', x.version, 'file_name', x.file_name, 'size', x.size, 'sha256', x.sha256, 'at', x.created_at) order by x.version), '[]') from app.frontier_bundles x where x.task_id = t.id),
       'exclusive_sold', exists (select 1 from app.frontier_sale_items i where i.task_id = t.id and i.exclusive)) else '{}'::jsonb end
$$;

revoke execute on function app.frontier_second_review_on(), app.set_frontier_second_review(boolean) from public;
grant execute on function app.frontier_second_review_on() to authenticated, service_role;
grant execute on function app.set_frontier_second_review(boolean) to authenticated;
-- the queue now records DeepSeek's call on its own, before Claude's review is recorded
grant execute on function app.frontier_store_run(uuid, int, jsonb) to service_role;
