-- Cupel 2.10: the idea check, for Science tasks and Secure systems tasks. Before building, an expert may send the idea in a few short answers.
-- DeepSeek reads it within minutes and says what looks strong and what looks weak; Cupel answers go, change or no. It is offered, never
-- required: a task can be submitted without it. DeepSeek also compares the idea with Cupel's other tasks and ideas; only Cupel sees what it
-- finds, so no expert learns about another's work. Idea checks have their own queue, switch and monthly cap.

create sequence if not exists app.task_idea_seq;
create table if not exists app.task_ideas (
  id uuid primary key default gen_random_uuid(),
  code text not null unique default ('IDEA-' || lpad(nextval('app.task_idea_seq')::text, 4, '0')),
  user_id uuid not null references app.profiles(id),
  lane text not null check (lane in ('science', 'secure')),
  title text not null check (length(title) between 5 and 160),
  fields jsonb not null default '{}',
  version int not null default 1,
  history jsonb not null default '[]',         -- earlier versions with the answer each got
  status text not null default 'new' check (status in ('new', 'go', 'change', 'no', 'withdrawn')),
  admin_note text not null default '' check (length(admin_note) <= 2000),
  created_at timestamptz not null default now(),
  submitted_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references app.profiles(id),
  seen_at timestamptz,                         -- the expert saw the answer
  ai_status text not null default 'off' check (ai_status in ('off', 'queued', 'running', 'done', 'failed')),
  ai_review jsonb,
  ai_attempts int not null default 0,
  ai_error text,
  ai_claimed_at timestamptz,
  ai_done_at timestamptz
);
create index if not exists task_ideas_user on app.task_ideas(user_id, submitted_at desc);
create index if not exists task_ideas_new on app.task_ideas(submitted_at) where status = 'new';
create table if not exists app.task_idea_ai_runs (
  id bigserial primary key,
  idea_id uuid not null references app.task_ideas(id) on delete cascade,
  version int not null,
  model text, input_tokens int not null default 0, output_tokens int not null default 0, cost_cents numeric not null default 0, ms int, error text,
  created_at timestamptz not null default now()
);
alter table app.task_ideas enable row level security;
alter table app.task_idea_ai_runs enable row level security;
revoke all on app.task_ideas, app.task_idea_ai_runs from public, anon, authenticated;
grant all on app.task_ideas, app.task_idea_ai_runs to service_role;
grant usage on sequence app.task_idea_seq, app.task_idea_ai_runs_id_seq to service_role;

alter table app.task_settings add column if not exists idea_on boolean not null default true;
alter table app.task_settings add column if not exists idea_ai_on boolean not null default true;
alter table app.task_settings add column if not exists idea_ai_cap_cents int not null default 1000 check (idea_ai_cap_cents >= 0);
alter table app.task_settings add column if not exists idea_waiting_max int not null default 3 check (idea_waiting_max between 1 and 20);

create or replace function app.idea_json(i app.task_ideas, p_admin boolean) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('id', i.id, 'code', i.code, 'lane', i.lane, 'title', i.title, 'fields', i.fields, 'version', i.version, 'status', i.status, 'admin_note', i.admin_note,
    'submitted_at', i.submitted_at, 'decided_at', i.decided_at, 'seen', i.seen_at is not null, 'history', i.history,
    'ai', jsonb_build_object('status', i.ai_status, 'at', i.ai_done_at) || case when i.ai_review is null then '{}'::jsonb else jsonb_build_object('verdict', i.ai_review -> 'verdict',
      'feedback', i.ai_review -> 'feedback', 'strengths', coalesce(i.ai_review -> 'strengths', '[]'::jsonb), 'problems', coalesce(i.ai_review -> 'problems', '[]'::jsonb), 'questions', coalesce(i.ai_review -> 'questions', '[]'::jsonb)) end)
  || case when p_admin then jsonb_build_object('person', (select jsonb_build_object('id', p.id, 'name', p.full_name, 'email', p.email) from app.profiles p where p.id = i.user_id), 'ai_review', i.ai_review, 'ai_error', i.ai_error,
      'ai_cost_cents', (select coalesce(sum(cost_cents), 0) from app.task_idea_ai_runs r where r.idea_id = i.id)) else '{}'::jsonb end
$$;

create or replace function app.idea_rule() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('on', idea_on, 'ai', idea_ai_on, 'waiting_max', idea_waiting_max) from app.task_settings where id
$$;
create or replace function app.my_ideas() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('rule', app.idea_rule(), 'ideas', (select coalesce(jsonb_agg(app.idea_json(i, false) order by i.submitted_at desc), '[]'::jsonb) from app.task_ideas i where i.user_id = app.uid() and i.status <> 'withdrawn'))
$$;

create or replace function app.submit_idea(p_id uuid, p_lane text, p_title text, p_fields jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); s app.task_settings; i app.task_ideas; t text := btrim(coalesce(p_title, '')); waiting int;
begin
  if me is null then raise exception 'sign in required'; end if;
  select * into s from app.task_settings where id;
  if not s.idea_on then raise exception 'idea checks are closed for now: you can submit a finished task without one'; end if;
  if p_lane not in ('science', 'secure') or p_lane is null then raise exception 'choose the kind of task'; end if;
  if length(t) not between 5 and 160 then raise exception 'name the idea in 5 to 160 characters'; end if;
  if jsonb_typeof(p_fields) is distinct from 'object' or length(p_fields::text) > 12000 then raise exception 'the idea is too long'; end if;
  if p_lane = 'secure' and app.secure_member(me) = 'suspended' then raise exception 'your expert account is suspended'; end if;
  perform pg_advisory_xact_lock(hashtext('idea:' || me::text));
  select count(*) into waiting from app.task_ideas where user_id = me and lane = p_lane and status = 'new';
  if waiting >= s.idea_waiting_max and not app.is_admin() then raise exception 'you already have % ideas waiting for Cupel: send the next one when an answer is in', waiting; end if;
  if (select count(*) from app.task_ideas where user_id = me and submitted_at > now() - interval '1 day') >= 10 and not app.is_admin() then raise exception 'you sent 10 ideas in a day: try again tomorrow'; end if;
  if p_id is null then
    insert into app.task_ideas(user_id, lane, title, fields, ai_status) values (me, p_lane, t, p_fields, case when s.idea_ai_on then 'queued' else 'off' end) returning * into i;
  else
    select * into i from app.task_ideas where id = p_id for update;
    if i.id is null or i.user_id <> me then raise exception 'idea not found'; end if;
    if i.status <> 'change' then raise exception 'only an idea Cupel asked you to change can be sent again'; end if;
    update app.task_ideas set history = history || jsonb_build_object('version', i.version, 'title', i.title, 'fields', i.fields, 'note', i.admin_note, 'at', i.decided_at),
      version = version + 1, title = t, fields = p_fields, status = 'new', admin_note = '', submitted_at = now(), decided_at = null, decided_by = null, seen_at = null,
      ai_status = case when s.idea_ai_on then 'queued' else 'off' end, ai_review = null, ai_attempts = 0, ai_error = null, ai_claimed_at = null, ai_done_at = null where id = p_id returning * into i;
  end if;
  perform app.log('idea.submit', 'task_idea', i.id::text, jsonb_build_object('code', i.code, 'version', i.version, 'kind', i.lane, 'title', i.title));
  return app.idea_json(i, false);
end $$;

create or replace function app.withdraw_idea(p_id uuid) returns void language plpgsql security definer set search_path = app as $$
declare i app.task_ideas;
begin
  select * into i from app.task_ideas where id = p_id for update;
  if i.id is null or i.user_id is distinct from app.uid() then raise exception 'idea not found'; end if;
  if i.status not in ('new', 'change') then raise exception 'this idea was already answered'; end if;
  update app.task_ideas set status = 'withdrawn' where id = p_id;
  perform app.log('idea.withdraw', 'task_idea', p_id::text, jsonb_build_object('code', i.code));
end $$;

create or replace function app.ideas_seen(p_lane text) returns void language sql security definer set search_path = app as $$
  update app.task_ideas set seen_at = now() where user_id = app.uid() and lane = p_lane and status in ('go', 'change', 'no') and seen_at is null
$$;

-- ---------- Cupel's side ----------
create or replace function app.idea_ai_spent_cents() returns numeric language sql stable security definer set search_path = app as $$
  select coalesce(sum(cost_cents), 0) from app.task_idea_ai_runs where created_at >= date_trunc('month', now())
$$;
create or replace function app.admin_ideas() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see this'; end if;
  return jsonb_build_object('rule', app.idea_rule(), 'counts', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from app.task_ideas group by status) x),
    'ai', (select jsonb_build_object('on', idea_ai_on, 'cap_cents', idea_ai_cap_cents, 'spent_month_cents', round(app.idea_ai_spent_cents(), 2)) from app.task_settings where id),
    'ideas', (select coalesce(jsonb_agg(app.idea_json(i, true) order by i.status <> 'new', case when i.status = 'new' then extract(epoch from i.submitted_at) else -extract(epoch from i.submitted_at) end), '[]'::jsonb)
              from (select * from app.task_ideas where status <> 'withdrawn' order by status <> 'new', submitted_at desc limit 300) i));
end $$;

create or replace function app.decide_idea(p_id uuid, p_decision text, p_note text) returns jsonb language plpgsql security definer set search_path = app as $$
declare i app.task_ideas; n text := btrim(coalesce(p_note, ''));
begin
  if not app.is_admin() then raise exception 'only an administrator can answer an idea'; end if;
  if p_decision not in ('go', 'change', 'no') or p_decision is null then raise exception 'answer go, change or no'; end if;
  select * into i from app.task_ideas where id = p_id for update;
  if i.id is null then raise exception 'idea not found'; end if;
  if i.status = 'withdrawn' then raise exception 'this idea was withdrawn'; end if;
  if p_decision in ('change', 'no') and length(n) < 10 then raise exception 'tell the expert why (at least 10 characters)'; end if;
  if length(n) > 2000 then raise exception 'keep the note under 2,000 characters'; end if;
  update app.task_ideas set status = p_decision, admin_note = n, decided_at = now(), decided_by = app.uid(), seen_at = null where id = p_id returning * into i;
  perform app.log('idea.' || p_decision, 'task_idea', p_id::text, jsonb_strip_nulls(jsonb_build_object('code', i.code, 'version', i.version, 'title', i.title, 'user', i.user_id, 'note', nullif(left(n, 300), ''))));
  return app.idea_json(i, true);
end $$;

create or replace function app.set_idea_settings(p jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can change this'; end if;
  update app.task_settings set idea_on = coalesce((p ->> 'on')::boolean, idea_on), idea_ai_on = coalesce((p ->> 'ai_on')::boolean, idea_ai_on),
    idea_ai_cap_cents = coalesce((p ->> 'ai_cap_cents')::int, idea_ai_cap_cents), idea_waiting_max = coalesce((p ->> 'waiting_max')::int, idea_waiting_max) where id;
  perform app.log('idea.settings', 'task_settings', 'ideas', p);
  return app.admin_ideas();
end $$;

create or replace function app.rerun_idea_ai(p_id uuid) returns jsonb language plpgsql security definer set search_path = app as $$
declare i app.task_ideas;
begin
  if not app.is_admin() then raise exception 'only an administrator can do this'; end if;
  update app.task_ideas set ai_status = 'queued', ai_attempts = 0, ai_error = null, ai_claimed_at = null where id = p_id and status <> 'withdrawn' returning * into i;
  if i.id is null then raise exception 'idea not found'; end if;
  return app.idea_json(i, true);
end $$;

-- the queue (the server's own worker): one idea at a time, three tries, under the monthly cap. What DeepSeek gets besides the idea: the code,
-- name and one line of Cupel's other ideas and tasks, never who sent them.
create or replace function app.next_idea_ai_job() returns jsonb language plpgsql security definer set search_path = app as $$
declare s app.task_settings; i app.task_ideas;
begin
  select * into s from app.task_settings where id;
  if not s.idea_ai_on then return jsonb_build_object('wait', 'off'); end if;
  if app.idea_ai_spent_cents() >= s.idea_ai_cap_cents then return jsonb_build_object('wait', 'budget'); end if;
  update app.task_ideas set ai_status = 'failed', ai_error = coalesce(ai_error, 'the reading did not finish') where ai_status = 'running' and ai_claimed_at < now() - interval '15 minutes' and ai_attempts >= 3;
  select * into i from app.task_ideas where status <> 'withdrawn' and ((ai_status = 'queued' and (ai_error is null or ai_claimed_at < now() - interval '4 minutes')) or (ai_status = 'running' and ai_claimed_at < now() - interval '15 minutes'))
    order by submitted_at limit 1 for update skip locked;
  if i.id is null then return null; end if;
  update app.task_ideas set ai_status = 'running', ai_claimed_at = now(), ai_attempts = ai_attempts + 1 where id = i.id;
  return jsonb_build_object('idea', jsonb_build_object('id', i.id, 'code', i.code, 'lane', i.lane, 'title', i.title, 'fields', i.fields, 'version', i.version, 'history', i.history),
    'domains', (select to_jsonb(intake_domains) from app.task_settings where id),
    'others', (select coalesce(jsonb_agg(jsonb_build_object('code', o.code, 'title', o.title, 'gist', left(o.gist, 240))), '[]'::jsonb) from (
      select * from (select code, title, coalesce(fields ->> 'what', '') as gist, submitted_at from app.task_ideas where id <> i.id and lane = i.lane and status <> 'withdrawn'
        union all select code, coalesce(summary ->> 'name', ''), coalesce(summary ->> 'obvious_design', ''), submitted_at from app.secure_tasks where i.lane = 'secure' and status <> 'withdrawn'
        union all select code, coalesce(summary ->> 'name', ''), coalesce(summary ->> 'research_question', ''), submitted_at from app.intake_tasks where i.lane = 'science' and status <> 'withdrawn') u
      order by submitted_at desc limit 80) o));
end $$;

create or replace function app.idea_ai_store_run(p_id uuid, p_version int, p_run jsonb) returns void language sql security definer set search_path = app as $$
  insert into app.task_idea_ai_runs(idea_id, version, model, input_tokens, output_tokens, cost_cents, ms, error)
  values (p_id, p_version, left(p_run ->> 'model', 80), coalesce((p_run ->> 'input_tokens')::int, 0), coalesce((p_run ->> 'output_tokens')::int, 0), coalesce((p_run ->> 'cost_cents')::numeric, 0), (p_run ->> 'ms')::int, left(p_run ->> 'error', 400))
$$;
create or replace function app.record_idea_ai(p_id uuid, p_version int, p_review jsonb, p_run jsonb) returns text language plpgsql security definer set search_path = app as $$
begin
  if not exists (select 1 from app.task_ideas where id = p_id) then return 'stale'; end if;
  perform app.idea_ai_store_run(p_id, p_version, p_run);
  update app.task_ideas set ai_status = 'done', ai_review = p_review, ai_done_at = now(), ai_error = null where id = p_id and version = p_version;
  return case when found then 'recorded' else 'stale' end;
end $$;
create or replace function app.idea_ai_failed(p_id uuid, p_version int, p_run jsonb) returns text language plpgsql security definer set search_path = app as $$
begin
  if not exists (select 1 from app.task_ideas where id = p_id) then return 'stale'; end if;
  perform app.idea_ai_store_run(p_id, p_version, p_run);
  update app.task_ideas set ai_status = case when ai_attempts >= 3 then 'failed' else 'queued' end, ai_error = left(coalesce(p_run ->> 'error', 'failed'), 400) where id = p_id and version = p_version;
  return 'recorded';
end $$;

revoke all on function app.idea_json(app.task_ideas, boolean), app.idea_rule(), app.my_ideas(), app.submit_idea(uuid, text, text, jsonb), app.withdraw_idea(uuid), app.ideas_seen(text), app.idea_ai_spent_cents(), app.admin_ideas(),
  app.decide_idea(uuid, text, text), app.set_idea_settings(jsonb), app.rerun_idea_ai(uuid), app.next_idea_ai_job(), app.idea_ai_store_run(uuid, int, jsonb), app.record_idea_ai(uuid, int, jsonb, jsonb), app.idea_ai_failed(uuid, int, jsonb) from public, anon, authenticated;
grant execute on function app.my_ideas(), app.submit_idea(uuid, text, text, jsonb), app.withdraw_idea(uuid), app.ideas_seen(text), app.admin_ideas(), app.decide_idea(uuid, text, text), app.set_idea_settings(jsonb), app.rerun_idea_ai(uuid) to authenticated;
grant execute on function app.next_idea_ai_job(), app.record_idea_ai(uuid, int, jsonb, jsonb), app.idea_ai_failed(uuid, int, jsonb) to service_role;
