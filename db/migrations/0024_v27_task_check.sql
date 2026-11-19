-- Cupel 2.7: Task Check, a free public quality check at getcupel.com/check.
-- Anyone pastes one coding or RL task, evaluation question, rubric or review item; Claude checks it against Cupel's audit dimensions
-- in the background and the page shows the report. Nobody signs in. What is pasted is kept only until the check finishes (then the
-- input is deleted) and the report is deleted after 24 hours, except the built-in examples, whose reports are kept and reused.
-- Spending is capped: a visitor (a salted hash of the network address, never the address) gets a few checks a day and the whole site a
-- daily total, both set by the owner. Only the server's service role touches the table; administrators see counts, never content.

alter table app.task_settings add column if not exists check_daily_cap int not null default 60 check (check_daily_cap between 0 and 2000);
alter table app.task_settings add column if not exists check_visitor_cap int not null default 3 check (check_visitor_cap between 0 and 50);

create table if not exists app.task_checks (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  visitor text not null check (length(visitor) between 16 and 128),
  kind text not null check (kind in ('coding', 'eval', 'rubric', 'review', 'other')),
  example text check (example is null or example ~ '^[a-z0-9-]{2,40}$'),
  version text not null,
  input jsonb,
  input_chars int not null default 0,
  state text not null default 'queued' check (state in ('queued', 'running', 'done', 'failed')),
  attempts int not null default 0,
  claimed_at timestamptz,
  finished_at timestamptz,
  result jsonb,
  error text,
  model text,
  usage jsonb
);
create index if not exists task_checks_created on app.task_checks (created_at);
create index if not exists task_checks_queue on app.task_checks (state, created_at) where state in ('queued', 'running');
create index if not exists task_checks_example on app.task_checks (example, version) where example is not null and state = 'done';
alter table app.task_checks enable row level security;
revoke all on app.task_checks from public, anon, authenticated;

-- start a check, or hand back the stored report of a built-in example; refuses past the visitor's or the site's daily limit
create or replace function app.create_task_check(p_visitor text, p_kind text, p_input jsonb, p_example text, p_version text) returns jsonb
language plpgsql security definer set search_path = app as $$
declare s app.task_settings; mine int; everyone int; ex uuid; id_out uuid; chars int;
begin
  if p_example is not null then
    select id into ex from app.task_checks where example = p_example and version = p_version and state = 'done' order by finished_at desc limit 1;
    if ex is not null then return jsonb_build_object('id', ex, 'cached', true); end if;
    select id into ex from app.task_checks where example = p_example and version = p_version and state in ('queued', 'running') and created_at > now() - interval '15 minutes' order by created_at desc limit 1;
    if ex is not null then return jsonb_build_object('id', ex, 'cached', true); end if;
  end if;
  select * into s from app.task_settings where id;
  select count(*) filter (where visitor = p_visitor), count(*) into mine, everyone from app.task_checks where created_at > now() - interval '24 hours' and example is null;
  if p_example is null and mine >= s.check_visitor_cap then raise exception 'check limit: you have used today''s free checks; try again tomorrow'; end if;
  if everyone >= s.check_daily_cap then raise exception 'check limit: today''s free checks are used up; try again tomorrow'; end if;
  chars := coalesce((select sum(length(value)) from jsonb_each_text(coalesce(p_input, '{}'::jsonb))), 0);
  insert into app.task_checks(visitor, kind, example, version, input, input_chars) values (p_visitor, p_kind, p_example, p_version, p_input, chars) returning id into id_out;
  return jsonb_build_object('id', id_out, 'cached', false, 'left', greatest(0, s.check_visitor_cap - mine - case when p_example is null then 1 else 0 end));
end $$;

-- the background worker takes the oldest waiting check (or one whose run died 10 minutes ago), up to 3 tries
create or replace function app.next_task_check() returns jsonb language plpgsql security definer set search_path = app as $$
declare c app.task_checks;
begin
  select * into c from app.task_checks
   where ((state = 'queued') or (state = 'running' and claimed_at < now() - interval '10 minutes')) and attempts < 3 and input is not null
   order by created_at limit 1 for update skip locked;
  if c.id is null then return null; end if;
  update app.task_checks set state = 'running', claimed_at = now(), attempts = attempts + 1 where id = c.id;
  return jsonb_build_object('id', c.id, 'kind', c.kind, 'input', c.input, 'attempt', c.attempts + 1);
end $$;

-- record the report (the input is deleted at once) or a failure (tried again, up to 3 times; then the input is deleted too)
create or replace function app.finish_task_check(p_id uuid, p_result jsonb, p_error text, p_model text, p_usage jsonb) returns void
language plpgsql security definer set search_path = app as $$
declare c app.task_checks;
begin
  select * into c from app.task_checks where id = p_id for update;
  if c.id is null then return; end if;
  if p_result is not null then
    update app.task_checks set state = 'done', result = p_result, error = null, model = p_model, usage = p_usage, input = null, finished_at = now() where id = p_id;
  elsif c.attempts >= 3 then
    update app.task_checks set state = 'failed', error = left(p_error, 300), input = null, finished_at = now() where id = p_id;
  else
    update app.task_checks set state = 'queued', error = left(p_error, 300) where id = p_id;
  end if;
end $$;

create or replace function app.get_task_check(p_id uuid) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('id', id, 'state', state, 'kind', kind, 'example', example, 'created_at', created_at, 'finished_at', finished_at,
    'result', result, 'failed', state = 'failed',
    'ahead', case when state = 'queued' then (select count(*) from app.task_checks q where q.state in ('queued', 'running') and q.created_at < c.created_at) end)
  from app.task_checks c where id = p_id and (example is not null or created_at > now() - interval '24 hours')
$$;

-- housekeeping, run by the 5-minute sweep: reports go after 24 hours (examples stay), and nothing pasted outlives 2 hours
create or replace function app.purge_task_checks() returns int language plpgsql security definer set search_path = app as $$
declare n int;
begin
  update app.task_checks set input = null, state = case when state in ('queued', 'running') then 'failed' else state end,
         error = case when state in ('queued', 'running') then 'not checked in time' else error end
   where input is not null and created_at < now() - interval '2 hours';
  delete from app.task_checks where example is null and created_at < now() - interval '24 hours';
  get diagnostics n = row_count;
  return n;
end $$;

-- the owner: counts only (never what was pasted), and the two limits
create or replace function app.task_check_stats() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see this'; end if;
  return (select jsonb_build_object(
    'today', count(*) filter (where created_at > now() - interval '24 hours' and example is null),
    'examples_today', count(*) filter (where created_at > now() - interval '24 hours' and example is not null),
    'done_today', count(*) filter (where created_at > now() - interval '24 hours' and state = 'done'),
    'failed_today', count(*) filter (where created_at > now() - interval '24 hours' and state = 'failed'),
    'waiting', count(*) filter (where state in ('queued', 'running')),
    'by_kind', coalesce((select jsonb_object_agg(kind, n) from (select kind, count(*) n from app.task_checks where created_at > now() - interval '24 hours' and example is null group by kind) k), '{}'),
    'verdicts', coalesce((select jsonb_object_agg(v, n) from (select result ->> 'verdict' v, count(*) n from app.task_checks where state = 'done' and example is null and created_at > now() - interval '24 hours' group by 1) k), '{}'),
    'tokens_today', coalesce(sum(coalesce((usage ->> 'input_tokens')::bigint, 0) + coalesce((usage ->> 'output_tokens')::bigint, 0)) filter (where created_at > now() - interval '24 hours'), 0),
    'daily_cap', (select check_daily_cap from app.task_settings where id), 'visitor_cap', (select check_visitor_cap from app.task_settings where id))
  from app.task_checks);
end $$;

create or replace function app.set_check_caps(p_daily int, p_visitor int) returns void language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can change this'; end if;
  update app.task_settings set check_daily_cap = p_daily, check_visitor_cap = p_visitor, updated_at = now() where id;
  perform app.log('check.caps', 'task_settings', 'check', jsonb_build_object('daily', p_daily, 'visitor', p_visitor));
end $$;

revoke execute on function app.create_task_check(text, text, jsonb, text, text), app.next_task_check(), app.finish_task_check(uuid, jsonb, text, text, jsonb),
  app.get_task_check(uuid), app.purge_task_checks(), app.task_check_stats(), app.set_check_caps(int, int) from public;
grant execute on function app.create_task_check(text, text, jsonb, text, text), app.next_task_check(), app.finish_task_check(uuid, jsonb, text, text, jsonb),
  app.get_task_check(uuid), app.purge_task_checks() to service_role;
grant execute on function app.task_check_stats(), app.set_check_caps(int, int) to authenticated;
