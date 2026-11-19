-- Cupel 2.9.1: an administrator (the Lead included), or an expert who leads a client project, posts frontier briefs at the same level of detail as the
-- first 36: the practitioner and the problem, the agent's deliverable and environment, what the hidden bank and the verifier decide,
-- why strong agents fail, and the limits. A project lead edits, closes and reopens the briefs they posted; an administrator any brief.
-- A closed brief leaves the public list but keeps the tasks built from it. An administrator also
-- corrects an uploaded task's title, domain or brief; the bundle itself changes only when its author uploads a new version.
-- Every change is in the audit log.

create or replace function app.frontier_brief_prefix(d text) returns text language sql immutable as $$
  select case d when 'ml' then 'ML' when 'media' then 'MED' when 'science' then 'SCI' when 'scicomp' then 'SCC' when 'astronomy' then 'AST'
    when 'astrophysics' then 'APH' when 'materials' then 'MAT' when 'physics' then 'PHY' when 'chemistry' then 'CHM' when 'hardware' then 'HW'
    when 'software' then 'SW' when 'security' then 'SEC' end
$$;

alter table app.frontier_briefs add column if not exists posted_by uuid references app.profiles(id);

-- an expert who leads the pod of a client project that has gone ahead (quoted, paid, running, delivered or accepted; not a draft and not closed)
create or replace function app.is_project_lead() returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.project_members m join app.projects p on p.id = m.project_id
                 where m.expert_id = app.uid() and m.role = 'lead' and p.status in ('quoted', 'awaiting_payment', 'active', 'delivered', 'accepted'))
$$;
create or replace function app.can_edit_frontier_brief(b app.frontier_briefs) returns boolean language sql stable security definer set search_path = app as $$
  select coalesce(app.is_admin(), false) or (b.posted_by is not null and b.posted_by = app.uid() and coalesce(app.is_project_lead(), false))
$$;

-- an administrator sees every brief, open or closed; a project lead sees the open ones and their own; can_edit marks what each may change
create or replace function app.admin_frontier_briefs() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not (app.is_admin() or app.is_project_lead()) then raise exception 'only an administrator or a project lead can manage briefs'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'code', b.code, 'domain', b.domain, 'title', b.title, 'problem', b.problem, 'shape', b.shape,
      'answer', b.answer, 'why_hard', b.why_hard, 'limits', b.limits, 'open', b.open, 'created_at', b.created_at,
      'posted_by', (select full_name from app.profiles where id = b.posted_by), 'mine', b.posted_by is not distinct from app.uid() and b.posted_by is not null,
      'can_edit', app.can_edit_frontier_brief(b),
      'tasks', (select count(*) from app.frontier_tasks t where t.brief_id = b.id and t.status <> 'withdrawn'),
      'accepted', (select count(*) from app.frontier_tasks t where t.brief_id = b.id and t.status = 'accepted')) order by b.open desc, b.code)
    from app.frontier_briefs b where app.is_admin() or b.open or b.posted_by = app.uid()), '[]');
end $$;

-- post a new brief (p_id null) or edit one; the code is given on posting (FB-<domain>-NN) and never changes
create or replace function app.save_frontier_brief(p_id uuid, p jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
declare b app.frontier_briefs; d text := p ->> 'domain'; pre text; n int;
  need text[] := array['title', 'problem', 'shape', 'answer', 'why_hard'];
  lo int[] := array[5, 80, 200, 100, 80]; hi int[] := array[160, 3000, 4000, 3000, 3000];
  names text[] := array['the title', 'the problem', 'what the agent builds', 'what the verifier decides', 'why agents fail']; i int;
begin
  if not (app.is_admin() or app.is_project_lead()) then raise exception 'only an administrator or a project lead can post or edit a brief'; end if;
  if not app.frontier_domain_ok(d) then raise exception 'choose one of the twelve domains'; end if;
  for i in 1 .. array_length(need, 1) loop
    if length(btrim(coalesce(p ->> need[i], ''))) < lo[i] or length(btrim(coalesce(p ->> need[i], ''))) > hi[i] then
      raise exception '% must be % to % characters: write it at the level of the published briefs', names[i], lo[i], hi[i];
    end if;
  end loop;
  if length(coalesce(p ->> 'limits', '')) > 2000 then raise exception 'the limits must be at most 2000 characters'; end if;
  if p_id is null then
    pre := app.frontier_brief_prefix(d);
    select coalesce(max(substring(code from '\d+$')::int), 0) + 1 into n from app.frontier_briefs where code like 'FB-' || pre || '-%';
    if n > 99 then raise exception 'this domain already has 99 briefs'; end if;
    insert into app.frontier_briefs(code, domain, title, problem, shape, answer, why_hard, limits, posted_by)
    values ('FB-' || pre || '-' || lpad(n::text, 2, '0'), d, btrim(p ->> 'title'), btrim(p ->> 'problem'), btrim(p ->> 'shape'), btrim(p ->> 'answer'),
            btrim(p ->> 'why_hard'), btrim(coalesce(p ->> 'limits', '')), app.uid()) returning * into b;
    perform app.log('frontier.brief_post', 'frontier_brief', b.id::text, jsonb_build_object('code', b.code, 'domain', b.domain, 'title', b.title,
      'as', case when app.is_admin() then 'admin' else 'project_lead' end));
  else
    select * into b from app.frontier_briefs where id = p_id for update;
    if b.id is null then raise exception 'brief not found'; end if;
    if not app.can_edit_frontier_brief(b) then raise exception 'a project lead can edit only the briefs they posted'; end if;
    if d <> b.domain and exists (select 1 from app.frontier_tasks where brief_id = b.id) then
      raise exception 'tasks were built from this brief, so its domain stays %; post a new brief instead', b.domain;
    end if;
    update app.frontier_briefs set domain = d, title = btrim(p ->> 'title'), problem = btrim(p ->> 'problem'), shape = btrim(p ->> 'shape'), answer = btrim(p ->> 'answer'),
      why_hard = btrim(p ->> 'why_hard'), limits = btrim(coalesce(p ->> 'limits', '')) where id = b.id returning * into b;
    perform app.log('frontier.brief_edit', 'frontier_brief', b.id::text, jsonb_build_object('code', b.code, 'domain', b.domain, 'title', b.title));
  end if;
  return jsonb_build_object('id', b.id, 'code', b.code, 'domain', b.domain, 'title', b.title, 'open', b.open);
end $$;

create or replace function app.set_frontier_brief_open(p_id uuid, p_open boolean) returns jsonb language plpgsql security definer set search_path = app as $$
declare b app.frontier_briefs;
begin
  if not (app.is_admin() or app.is_project_lead()) then raise exception 'only an administrator or a project lead can open or close a brief'; end if;
  select * into b from app.frontier_briefs where id = p_id for update;
  if b.id is null then raise exception 'brief not found'; end if;
  if not app.can_edit_frontier_brief(b) then raise exception 'a project lead can close or reopen only the briefs they posted'; end if;
  update app.frontier_briefs set open = p_open where id = p_id returning * into b;
  perform app.log(case when p_open then 'frontier.brief_open' else 'frontier.brief_close' end, 'frontier_brief', b.id::text, jsonb_build_object('code', b.code));
  return jsonb_build_object('id', b.id, 'code', b.code, 'open', b.open);
end $$;

-- correct an uploaded task's title, domain or brief (the bundle is untouched)
create or replace function app.admin_edit_frontier_task(p_id uuid, p jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
declare t app.frontier_tasks; d text; bid uuid; ttl text;
begin
  if not app.is_admin() then raise exception 'only an administrator can edit a task'; end if;
  select * into t from app.frontier_tasks where id = p_id for update;
  if t.id is null then raise exception 'task not found'; end if;
  d := coalesce(nullif(p ->> 'domain', ''), t.domain);
  if not app.frontier_domain_ok(d) then raise exception 'choose one of the twelve domains'; end if;
  ttl := btrim(coalesce(p ->> 'title', t.title));
  if length(ttl) < 3 or length(ttl) > 200 then raise exception 'the title must be 3 to 200 characters'; end if;
  if p ? 'brief_id' then
    bid := nullif(p ->> 'brief_id', '')::uuid;
    if bid is not null and not exists (select 1 from app.frontier_briefs where id = bid and domain = d) then raise exception 'that brief is not in this domain'; end if;
  else
    bid := t.brief_id;
    if bid is not null and not exists (select 1 from app.frontier_briefs where id = bid and domain = d) then bid := null; end if;
  end if;
  update app.frontier_tasks set title = ttl, domain = d, brief_id = bid, updated_at = now() where id = p_id returning * into t;
  perform app.log('frontier.task_edit', 'frontier_task', p_id::text, jsonb_build_object('code', t.code, 'title', ttl, 'domain', d, 'brief', bid));
  return app.frontier_task_json(t, true);
end $$;

revoke execute on function app.admin_frontier_briefs(), app.save_frontier_brief(uuid, jsonb), app.set_frontier_brief_open(uuid, boolean),
  app.admin_edit_frontier_task(uuid, jsonb) from public;
grant execute on function app.admin_frontier_briefs(), app.save_frontier_brief(uuid, jsonb), app.set_frontier_brief_open(uuid, boolean),
  app.admin_edit_frontier_task(uuid, jsonb) to authenticated;
revoke execute on function app.is_project_lead(), app.can_edit_frontier_brief(app.frontier_briefs) from public;
grant execute on function app.is_project_lead(), app.can_edit_frontier_brief(app.frontier_briefs) to authenticated, service_role;
