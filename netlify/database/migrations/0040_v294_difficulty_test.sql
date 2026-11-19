-- Cupel 2.9.4: the frontier difficulty test. Before frontier content opens, the strongest models attack it as agents: Claude Fable 5.2 and
-- GPT-6.2 Astra at their highest effort, each with a Python sandbox, attempts per model set by the owner (3 by default). Every attempt is graded against
-- the hidden solution by Claude. A task "resisted" the test only when every attempt failed; one solve ends the test early ("solved").
-- The attempts run in rounds (one attempt per model per round), so an easy task costs one round. Each attempt is a short series of steps
-- (submit, wait, collect, grade) checkpointed here, so a 15-minute background function can pick it up where the last one stopped.
-- Spending is recorded per calendar month and capped (default $100). Only Cupel's own starter and calibration tasks are tested: never client
-- work. The task statement and its starter files go to the solvers; the hidden solution goes only to Claude, which grades.
-- A task marked difficulty_required cannot open until its latest test resisted, unless the owner records why it opens anyway.

alter table app.task_settings add column if not exists difficulty_cap_cents int not null default 10000 check (difficulty_cap_cents between 0 and 1000000);
alter table app.task_settings add column if not exists difficulty_attempts int not null default 3 check (difficulty_attempts between 1 and 5);
alter table app.task_settings add column if not exists difficulty_models jsonb not null
  default '[{"provider": "anthropic", "model": "claude-fable-5-2"}, {"provider": "openai", "model": "gpt-6.2-astra"}]'::jsonb;
alter table app.task_settings add column if not exists difficulty_effort text not null default 'max' check (difficulty_effort in ('high', 'xhigh', 'max'));
alter table app.task_settings add column if not exists difficulty_gate boolean not null default true;

alter table app.paid_tasks add column if not exists difficulty_required boolean not null default false;
alter table app.paid_tasks add column if not exists difficulty_override text check (difficulty_override is null or length(difficulty_override) between 10 and 1000);

create table if not exists app.difficulty_tests (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references app.paid_tasks(id) on delete cascade,
  status text not null default 'running' check (status in ('running', 'done', 'stopped')),
  verdict text check (verdict in ('solved', 'resisted', 'inconclusive')),
  plan jsonb not null,                          -- [{provider, model}]: one attempt each per round
  rounds int not null check (rounds between 1 and 5),
  round int not null default 1,
  effort text not null,
  cost_cents int not null default 0,
  note text,                                    -- what decided the verdict, or why the test stopped
  created_by uuid references app.profiles(id),
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists difficulty_tests_task on app.difficulty_tests(task_id, created_at desc);

create table if not exists app.difficulty_runs (
  id uuid primary key default gen_random_uuid(),
  test_id uuid not null references app.difficulty_tests(id) on delete cascade,
  round int not null,
  provider text not null check (provider in ('anthropic', 'openai')),
  model text not null,
  effort text not null,
  status text not null default 'waiting' check (status in ('waiting', 'working', 'done', 'error', 'skipped')),
  state jsonb not null default '{}'::jsonb,     -- the checkpoint between steps; never shown
  steps int not null default 0,
  errors int not null default 0,
  next_at timestamptz not null default now(),
  lease_until timestamptz,
  attempt jsonb,                                -- what the model handed in: {files, note, finish}
  reading jsonb,                                -- Claude's grading against the hidden solution
  outcome text check (outcome in ('solved', 'failed', 'no_answer', 'unclear', 'error', 'skipped')),
  solved boolean,                               -- true solved, false failed (or no answer in the budget), null unclear or not finished
  flags text[] not null default '{}',
  key_hits jsonb,                               -- {found, total}: the task's exact answers that appear in the work
  usage jsonb not null default '{}'::jsonb,     -- {input_tokens, output_tokens, turns}
  cost_cents int not null default 0,
  error text,
  resolved_by uuid references app.profiles(id), -- the owner settled an unclear grading by hand
  resolved_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists difficulty_runs_test on app.difficulty_runs(test_id, round, created_at);
create index if not exists difficulty_runs_due on app.difficulty_runs(next_at) where status in ('waiting', 'working');

create table if not exists app.difficulty_spend (
  month date primary key,                       -- the first day of the month (UTC)
  cents int not null default 0
);
alter table app.difficulty_tests enable row level security;
alter table app.difficulty_runs enable row level security;
alter table app.difficulty_spend enable row level security;
revoke all on app.difficulty_tests, app.difficulty_runs, app.difficulty_spend from anon, authenticated;

create or replace function app.difficulty_month() returns date language sql stable as $$ select date_trunc('month', now() at time zone 'utc')::date $$;
create or replace function app.difficulty_spent_cents() returns int language sql stable security definer set search_path = app as $$
  select coalesce((select cents from app.difficulty_spend where month = app.difficulty_month()), 0)
$$;
-- what is left this month, less a reserve for every attempt still in flight (one turn can cost up to about $5)
create or replace function app.difficulty_left_cents() returns int language sql stable security definer set search_path = app as $$
  select (select difficulty_cap_cents from app.task_settings where id) - app.difficulty_spent_cents()
    - 500 * (select count(*)::int from app.difficulty_runs where status = 'working')
$$;

create or replace function app.difficulty_settings() returns jsonb language plpgsql stable security definer set search_path = app as $$
declare s app.task_settings;
begin
  if not app.is_admin() then raise exception 'only an administrator can see the difficulty test'; end if;
  select * into s from app.task_settings where id;
  return jsonb_build_object('cap_cents', s.difficulty_cap_cents, 'attempts', s.difficulty_attempts, 'models', s.difficulty_models, 'effort', s.difficulty_effort,
    'gate', s.difficulty_gate, 'spent_cents', app.difficulty_spent_cents(), 'month', to_char(app.difficulty_month(), 'YYYY-MM'));
end $$;

create or replace function app.set_difficulty_settings(p jsonb) returns void language plpgsql security definer set search_path = app as $$
declare m jsonb; x jsonb;
begin
  if not app.is_admin() then raise exception 'only an administrator can change the difficulty test'; end if;
  if p ? 'cap_cents' then update app.task_settings set difficulty_cap_cents = (p ->> 'cap_cents')::int where id; end if;
  if p ? 'attempts' then update app.task_settings set difficulty_attempts = (p ->> 'attempts')::int where id; end if;
  if p ? 'effort' then update app.task_settings set difficulty_effort = p ->> 'effort' where id; end if;
  if p ? 'gate' then update app.task_settings set difficulty_gate = (p ->> 'gate')::boolean where id; end if;
  if p ? 'models' then
    m := p -> 'models';
    if jsonb_typeof(m) <> 'array' or jsonb_array_length(m) not between 1 and 4 then raise exception 'name one to four models'; end if;
    for x in select * from jsonb_array_elements(m) loop
      if coalesce(x ->> 'provider', '') not in ('anthropic', 'openai') then raise exception 'a model''s provider is anthropic or openai'; end if;
      if coalesce(x ->> 'model', '') !~ '^[a-z0-9][a-z0-9.-]{2,59}$' then raise exception 'name each model as its API id, for example claude-fable-5-2'; end if;
    end loop;
    update app.task_settings set difficulty_models = (select jsonb_agg(jsonb_build_object('provider', e ->> 'provider', 'model', e ->> 'model')) from jsonb_array_elements(m) e) where id;
  end if;
  update app.task_settings set updated_at = now() where id;
  perform app.log('settings.difficulty_test', 'settings', 'task_settings', p);
end $$;

-- the owner starts a test. p_providers: the providers whose keys are set (the server knows; the database does not)
create or replace function app.start_difficulty_test(p_task uuid, p_providers text[]) returns uuid language plpgsql security definer set search_path = app as $$
declare t app.paid_tasks; s app.task_settings; plan jsonb; tid uuid; e jsonb;
begin
  if not app.is_admin() then raise exception 'only an administrator can run the difficulty test'; end if;
  select * into t from app.paid_tasks where id = p_task;
  if t.id is null then raise exception 'task not found'; end if;
  if t.kind not in ('starter', 'practice') or t.project_id is not null or t.confidential then raise exception 'only Cupel''s own starter and calibration tasks are tested: client work never goes to other AI companies'; end if;
  if t.retired_at is not null then raise exception 'this task is retired'; end if;
  if not exists (select 1 from app.task_solutions where task_id = p_task) then raise exception 'add the hidden solution first: every attempt is graded against it'; end if;
  if exists (select 1 from app.difficulty_tests where task_id = p_task and status = 'running') then raise exception 'a difficulty test of this task is already running'; end if;
  select * into s from app.task_settings where id;
  select coalesce(jsonb_agg(x), '[]'::jsonb) into plan from jsonb_array_elements(s.difficulty_models) x where x ->> 'provider' = any(coalesce(p_providers, '{}'::text[]));
  if jsonb_array_length(plan) = 0 then raise exception 'no model of the test can be reached: add ANTHROPIC_API_KEY (and OPENAI_API_KEY for GPT) in Netlify'; end if;
  if app.difficulty_left_cents() < 500 * jsonb_array_length(plan) then
    raise exception 'not enough of this month''s difficulty budget is left ($% of $%): raise the cap or wait for next month',
      to_char(greatest(app.difficulty_left_cents(), 0) / 100.0, 'FM999990.00'), to_char(s.difficulty_cap_cents / 100.0, 'FM999990.00');
  end if;
  insert into app.difficulty_tests(task_id, plan, rounds, effort, created_by) values (p_task, plan, s.difficulty_attempts, s.difficulty_effort, app.uid()) returning id into tid;
  for e in select * from jsonb_array_elements(plan) loop
    insert into app.difficulty_runs(test_id, round, provider, model, effort) values (tid, 1, e ->> 'provider', e ->> 'model', s.difficulty_effort);
  end loop;
  perform app.log('task.difficulty_started', 'paid_task', p_task::text, jsonb_build_object('test', tid, 'code', t.code, 'plan', plan, 'rounds', s.difficulty_attempts));
  return tid;
end $$;

-- service role: take the next attempt that is due, for one step. It is leased, so two workers never step the same attempt.
-- It never carries the hidden solution (the grading step reads it on its own); the starter file comes only before the first submission.
create or replace function app.claim_difficulty_run(p_lease_seconds int) returns jsonb language plpgsql security definer set search_path = app as $$
declare r app.difficulty_runs; t app.paid_tasks; x app.difficulty_tests; b bytea;
begin
  select dr.* into r from app.difficulty_runs dr join app.difficulty_tests dt on dt.id = dr.test_id
   where dr.next_at <= now() and (dr.lease_until is null or dr.lease_until < now())
     and (dr.status = 'working' or (dr.status = 'waiting' and dt.status = 'running'))
   order by dr.next_at limit 1 for update of dr skip locked;
  if r.id is null then return null; end if;
  update app.difficulty_runs set lease_until = now() + make_interval(secs => greatest(p_lease_seconds, 60)), updated_at = now() where id = r.id;
  select * into x from app.difficulty_tests where id = r.test_id;
  select * into t from app.paid_tasks where id = x.task_id;
  if r.status = 'waiting' then select bytes into b from app.task_blobs where kind = 'starter' and ref_id = t.id; end if;
  return jsonb_build_object('id', r.id, 'test_id', r.test_id, 'round', r.round, 'provider', r.provider, 'model', r.model, 'effort', r.effort, 'status', r.status,
    'state', r.state, 'steps', r.steps, 'errors', r.errors, 'usage', r.usage, 'cost_cents', r.cost_cents, 'test_running', x.status = 'running', 'kind', t.kind,
    'task', jsonb_build_object('id', t.id, 'code', t.code, 'title', t.title, 'instructions', t.instructions, 'context', t.context, 'requirements', t.requirements,
      'examples', t.examples, 'constraints', t.constraints, 'deliverable', t.deliverable, 'rubric', t.rubric, 'required_files', t.required_files,
      'level', t.level, 'kind', t.kind, 'domain', (select name from app.domains where id = t.domain_id)),
    'starter', case when b is null then null else jsonb_build_object('name', t.starter_name, 'b64', encode(b, 'base64')) end);
end $$;

-- service role: record one step. p_cost_cents is what the step cost; it counts on the attempt, the test and the month.
-- An error is counted; the third error in a row ends the attempt (and the test, inconclusive).
create or replace function app.save_difficulty_step(p_run uuid, p_state jsonb, p_next_seconds int, p_cost_cents int, p_usage jsonb, p_error text)
returns text language plpgsql security definer set search_path = app as $$
declare r app.difficulty_runs; c int := greatest(coalesce(p_cost_cents, 0), 0);
begin
  select * into r from app.difficulty_runs where id = p_run for update;
  if r.id is null or r.status not in ('waiting', 'working') then return 'gone'; end if;
  if c > 0 then
    insert into app.difficulty_spend(month, cents) values (app.difficulty_month(), c) on conflict (month) do update set cents = difficulty_spend.cents + excluded.cents;
    update app.difficulty_tests set cost_cents = cost_cents + c where id = r.test_id;
  end if;
  update app.difficulty_runs set state = coalesce(p_state, state), steps = steps + 1, cost_cents = cost_cents + c, usage = coalesce(p_usage, usage),
    status = case when status = 'waiting' and p_error is null then 'working' else status end,
    errors = case when p_error is null then 0 else errors + 1 end, error = case when p_error is null then null else left(p_error, 400) end,
    next_at = now() + make_interval(secs => greatest(coalesce(p_next_seconds, 0), 0)), lease_until = null, updated_at = now()
  where id = p_run;
  if p_error is not null and r.errors + 1 >= 3 then
    perform app.finish_difficulty_run(p_run, 'error', null, null, null, '{}'::text[], 0, null, p_error);
    return 'ended';
  end if;
  return 'saved';
end $$;

-- service role: the attempt is over. outcome: solved, failed, no_answer (no work handed in within the budget), unclear (the grading was not sure), error,
-- skipped (the test ended while it was in flight: what it cost is recorded, nothing else)
create or replace function app.finish_difficulty_run(p_run uuid, p_outcome text, p_attempt jsonb, p_reading jsonb, p_key_hits jsonb, p_flags text[], p_cost_cents int, p_usage jsonb, p_error text)
returns void language plpgsql security definer set search_path = app as $$
declare r app.difficulty_runs; c int := greatest(coalesce(p_cost_cents, 0), 0);
begin
  if p_outcome not in ('solved', 'failed', 'no_answer', 'unclear', 'error', 'skipped') then raise exception 'unknown outcome'; end if;
  select * into r from app.difficulty_runs where id = p_run for update;
  if r.id is null or r.status not in ('waiting', 'working') then return; end if;
  if c > 0 then
    insert into app.difficulty_spend(month, cents) values (app.difficulty_month(), c) on conflict (month) do update set cents = difficulty_spend.cents + excluded.cents;
    update app.difficulty_tests set cost_cents = cost_cents + c where id = r.test_id;
  end if;
  update app.difficulty_runs set status = case p_outcome when 'error' then 'error' when 'skipped' then 'skipped' else 'done' end, outcome = p_outcome,
    solved = case p_outcome when 'solved' then true when 'failed' then false when 'no_answer' then false else null end,
    attempt = coalesce(p_attempt, attempt), reading = coalesce(p_reading, reading), key_hits = coalesce(p_key_hits, key_hits), flags = coalesce(p_flags, '{}'::text[]),
    cost_cents = cost_cents + c, usage = coalesce(p_usage, usage), error = case when p_error is null then error else left(p_error, 400) end,
    state = jsonb_build_object('phase', 'over'), lease_until = null, finished_at = now(), updated_at = now()
  where id = p_run;
  perform app.advance_difficulty_test(r.test_id);
end $$;

-- after an attempt ends: a solve ends the test at once; an error ends it inconclusive; a finished round starts the next one (budget
-- permitting); the last round decides. Attempts still in flight when the test ends are collected (they are paid for) but change nothing.
create or replace function app.advance_difficulty_test(p_test uuid) returns void language plpgsql security definer set search_path = app as $$
declare x app.difficulty_tests; w record; e jsonb; open_runs int;
begin
  select * into x from app.difficulty_tests where id = p_test for update;
  if x.id is null or x.status <> 'running' then return; end if;
  select model, round into w from app.difficulty_runs where test_id = p_test and outcome = 'solved' order by finished_at limit 1;
  if found then
    update app.difficulty_runs set status = 'skipped', outcome = 'skipped', lease_until = null, finished_at = now(), updated_at = now() where test_id = p_test and status = 'waiting';
    update app.difficulty_tests set status = 'done', verdict = 'solved', finished_at = now(), note = w.model || ' solved it in round ' || w.round || '.' where id = p_test;
    perform app.log('task.difficulty_done', 'paid_task', x.task_id::text, jsonb_build_object('test', p_test, 'verdict', 'solved', 'model', w.model));
    return;
  end if;
  select model, error into w from app.difficulty_runs where test_id = p_test and outcome = 'error' order by finished_at limit 1;
  if found then
    update app.difficulty_runs set status = 'skipped', outcome = 'skipped', lease_until = null, finished_at = now(), updated_at = now() where test_id = p_test and status = 'waiting';
    update app.difficulty_tests set status = 'done', verdict = 'inconclusive', finished_at = now(), note = 'The attempt by ' || w.model || ' ended with an error: ' || coalesce(w.error, 'unknown') where id = p_test;
    perform app.log('task.difficulty_done', 'paid_task', x.task_id::text, jsonb_build_object('test', p_test, 'verdict', 'inconclusive'));
    return;
  end if;
  select count(*) into open_runs from app.difficulty_runs where test_id = p_test and status in ('waiting', 'working');
  if open_runs > 0 then return; end if;
  if x.round < x.rounds then
    if app.difficulty_left_cents() < 500 * jsonb_array_length(x.plan) then
      update app.difficulty_tests set status = 'stopped', verdict = 'inconclusive', finished_at = now(),
        note = 'This month''s difficulty budget ran out after round ' || x.round || ' of ' || x.rounds || '. Every attempt so far failed.' where id = p_test;
      return;
    end if;
    update app.difficulty_tests set round = round + 1 where id = p_test;
    for e in select * from jsonb_array_elements(x.plan) loop
      insert into app.difficulty_runs(test_id, round, provider, model, effort) values (p_test, x.round + 1, e ->> 'provider', e ->> 'model', x.effort);
    end loop;
    return;
  end if;
  perform app.settle_difficulty_verdict(p_test);
end $$;

-- the verdict once every round is over (or after the owner settles an unclear grading)
create or replace function app.settle_difficulty_verdict(p_test uuid) returns void language plpgsql security definer set search_path = app as $$
declare x app.difficulty_tests; n_all int; n_failed int; n_unsure int; n_solved int; v text; msg text;
begin
  select * into x from app.difficulty_tests where id = p_test for update;
  if x.id is null then return; end if;
  select count(*), count(*) filter (where dr.solved is false), count(*) filter (where dr.outcome = 'unclear' and dr.solved is null), count(*) filter (where dr.solved is true)
    into n_all, n_failed, n_unsure, n_solved from app.difficulty_runs dr where dr.test_id = p_test and dr.outcome <> 'skipped';
  if n_solved > 0 then v := 'solved'; msg := 'Solved: the owner settled a grading as solved.';
  elsif x.status = 'stopped' then v := 'inconclusive'; msg := coalesce(x.note, 'Stopped before every round ran.');
  elsif n_unsure > 0 then v := 'inconclusive'; msg := n_unsure || ' grading' || case when n_unsure = 1 then ' was' else 's were' end || ' not sure: settle ' || case when n_unsure = 1 then 'it' else 'them' end || ' by hand.';
  elsif n_all > 0 and n_failed = n_all then v := 'resisted'; msg := 'Every attempt failed (' || n_all || ' of ' || n_all || ').';
  else v := 'inconclusive'; msg := 'Not every attempt finished.';
  end if;
  update app.difficulty_tests set status = case when status = 'stopped' then 'stopped' else 'done' end, verdict = v, note = msg, finished_at = coalesce(finished_at, now()) where id = p_test;
  perform app.log('task.difficulty_done', 'paid_task', x.task_id::text, jsonb_build_object('test', p_test, 'verdict', v));
end $$;

-- the owner settles an attempt whose grading was not sure (or corrects one): solved or failed, with the reason
create or replace function app.resolve_difficulty_run(p_run uuid, p_outcome text, p_note text) returns void language plpgsql security definer set search_path = app as $$
declare r app.difficulty_runs; x app.difficulty_tests;
begin
  if not app.is_admin() then raise exception 'only an administrator can settle a grading'; end if;
  if p_outcome not in ('solved', 'failed') then raise exception 'settle it as solved or failed'; end if;
  if coalesce(length(trim(p_note)), 0) < 10 then raise exception 'say in a sentence why (10 characters or more)'; end if;
  select * into r from app.difficulty_runs where id = p_run for update;
  if r.id is null or r.status <> 'done' then raise exception 'only a graded attempt can be settled'; end if;
  select * into x from app.difficulty_tests where id = r.test_id;
  update app.difficulty_runs set outcome = p_outcome, solved = (p_outcome = 'solved'), resolved_by = app.uid(), resolved_note = left(trim(p_note), 1000), updated_at = now() where id = p_run;
  perform app.log('task.difficulty_settled', 'paid_task', x.task_id::text, jsonb_build_object('test', x.id, 'run', p_run, 'outcome', p_outcome, 'was', r.outcome));
  if x.status = 'running' then
    if p_outcome = 'solved' then perform app.advance_difficulty_test(x.id); end if;
  else
    perform app.settle_difficulty_verdict(x.id);
  end if;
end $$;

-- the owner stops a test: attempts not yet sent are skipped; attempts in flight are dropped (what they already cost stays recorded)
create or replace function app.stop_difficulty_test(p_test uuid) returns void language plpgsql security definer set search_path = app as $$
declare x app.difficulty_tests;
begin
  if not app.is_admin() then raise exception 'only an administrator can stop a difficulty test'; end if;
  select * into x from app.difficulty_tests where id = p_test for update;
  if x.id is null then raise exception 'test not found'; end if;
  if x.status <> 'running' then raise exception 'this test is not running'; end if;
  update app.difficulty_runs set status = 'skipped', outcome = 'skipped', lease_until = null, finished_at = now(), updated_at = now() where test_id = p_test and status in ('waiting', 'working');
  update app.difficulty_tests set status = 'stopped', verdict = 'inconclusive', finished_at = now(), note = 'Stopped by the owner in round ' || x.round || '.' where id = p_test;
  perform app.log('task.difficulty_stopped', 'paid_task', x.task_id::text, jsonb_build_object('test', p_test));
end $$;

-- ---------- the gate ----------
create or replace function app.difficulty_cleared(p_task uuid) returns boolean language sql stable security definer set search_path = app as $$
  select coalesce((select verdict = 'resisted' from app.difficulty_tests where task_id = p_task and status <> 'running' order by created_at desc limit 1), false)
    or exists (select 1 from app.paid_tasks where id = p_task and difficulty_override is not null)
$$;
create or replace function app.guard_difficulty_gate() returns trigger language plpgsql security definer set search_path = app as $$
begin
  if new.status <> 'open' or not new.difficulty_required or new.difficulty_override is not null then return new; end if;
  if tg_op = 'UPDATE' then
    if old.status = 'open' then return new; end if;
  end if;
  if coalesce((select difficulty_gate from app.task_settings where id), true) and not app.difficulty_cleared(new.id) then
    raise exception 'this task must resist the frontier difficulty test before it opens: run the test, or record why it opens anyway';
  end if;
  return new;
end $$;
drop trigger if exists paid_tasks_difficulty_gate on app.paid_tasks;
create trigger paid_tasks_difficulty_gate before insert or update of status on app.paid_tasks for each row execute function app.guard_difficulty_gate();

create or replace function app.set_difficulty_required(p_task uuid, p_required boolean) returns void language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can change this'; end if;
  update app.paid_tasks set difficulty_required = coalesce(p_required, false), updated_at = now() where id = p_task;
  if not found then raise exception 'task not found'; end if;
  perform app.log('task.difficulty_required', 'paid_task', p_task::text, jsonb_build_object('required', coalesce(p_required, false)));
end $$;
create or replace function app.set_difficulty_override(p_task uuid, p_reason text) returns void language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can change this'; end if;
  if p_reason is not null and length(trim(p_reason)) < 10 then raise exception 'say in a sentence why it opens without passing (10 characters or more)'; end if;
  update app.paid_tasks set difficulty_override = nullif(left(trim(p_reason), 1000), ''), updated_at = now() where id = p_task;
  if not found then raise exception 'task not found'; end if;
  perform app.log('task.difficulty_override', 'paid_task', p_task::text, jsonb_build_object('reason', nullif(left(trim(p_reason), 1000), '')));
end $$;

-- ---------- what the owner sees ----------
create or replace function app.difficulty_run_json(r app.difficulty_runs, p_full boolean) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('id', r.id, 'round', r.round, 'provider', r.provider, 'model', r.model, 'effort', r.effort, 'status', r.status, 'outcome', r.outcome,
    'solved', r.solved, 'flags', to_jsonb(r.flags), 'key_hits', r.key_hits, 'usage', r.usage, 'cost_cents', r.cost_cents, 'error', r.error, 'steps', r.steps,
    'phase', r.state ->> 'phase', 'turns', r.state -> 'turns', 'resolved', r.resolved_by is not null, 'resolved_note', r.resolved_note,
    'created_at', r.created_at, 'finished_at', r.finished_at)
  || case when p_full then jsonb_build_object('attempt', r.attempt, 'reading', r.reading) else '{}'::jsonb end
$$;
create or replace function app.difficulty_test_json(x app.difficulty_tests, p_full boolean) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('id', x.id, 'task_id', x.task_id, 'status', x.status, 'verdict', x.verdict, 'plan', x.plan, 'rounds', x.rounds, 'round', x.round,
    'effort', x.effort, 'cost_cents', x.cost_cents, 'note', x.note, 'created_at', x.created_at, 'finished_at', x.finished_at,
    'code', (select code from app.paid_tasks where id = x.task_id), 'title', (select title from app.paid_tasks where id = x.task_id),
    'runs', (select coalesce(jsonb_agg(app.difficulty_run_json(r, p_full) order by r.round, r.created_at), '[]'::jsonb) from app.difficulty_runs r where r.test_id = x.id))
$$;
create or replace function app.admin_difficulty() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see the difficulty test'; end if;
  return app.difficulty_settings() || jsonb_build_object(
    'left_cents', greatest(app.difficulty_left_cents(), 0),
    'tests', (select coalesce(jsonb_agg(app.difficulty_test_json(x, false) order by x.created_at desc), '[]'::jsonb) from (select * from app.difficulty_tests order by created_at desc limit 30) x),
    'months', (select coalesce(jsonb_agg(jsonb_build_object('month', to_char(month, 'YYYY-MM'), 'cents', cents) order by month desc), '[]'::jsonb) from (select * from app.difficulty_spend order by month desc limit 6) m));
end $$;
create or replace function app.admin_difficulty_test(p_test uuid) returns jsonb language plpgsql stable security definer set search_path = app as $$
declare x app.difficulty_tests;
begin
  if not app.is_admin() then raise exception 'only an administrator can see the difficulty test'; end if;
  select * into x from app.difficulty_tests where id = p_test;
  if x.id is null then raise exception 'test not found'; end if;
  return app.difficulty_test_json(x, true);
end $$;
-- per task, for the Expert work page: whether the gate applies, the override, and the latest test
create or replace function app.admin_task_difficulty() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see the difficulty test'; end if;
  return (select coalesce(jsonb_object_agg(t.id, jsonb_build_object('required', t.difficulty_required, 'override', t.difficulty_override,
      'testable', t.kind in ('starter', 'practice') and t.project_id is null and not t.confidential,
      'latest', (select app.difficulty_test_json(x, false) from app.difficulty_tests x where x.task_id = t.id order by x.created_at desc limit 1))), '{}'::jsonb)
    from app.paid_tasks t);
end $$;

revoke execute on function app.difficulty_spent_cents(), app.difficulty_left_cents(), app.difficulty_settings(), app.set_difficulty_settings(jsonb),
  app.start_difficulty_test(uuid, text[]), app.claim_difficulty_run(int), app.save_difficulty_step(uuid, jsonb, int, int, jsonb, text),
  app.finish_difficulty_run(uuid, text, jsonb, jsonb, jsonb, text[], int, jsonb, text), app.advance_difficulty_test(uuid), app.settle_difficulty_verdict(uuid),
  app.resolve_difficulty_run(uuid, text, text), app.stop_difficulty_test(uuid), app.difficulty_cleared(uuid), app.set_difficulty_required(uuid, boolean),
  app.set_difficulty_override(uuid, text), app.difficulty_run_json(app.difficulty_runs, boolean), app.difficulty_test_json(app.difficulty_tests, boolean),
  app.admin_difficulty(), app.admin_difficulty_test(uuid), app.admin_task_difficulty() from public;
grant execute on function app.difficulty_settings(), app.set_difficulty_settings(jsonb), app.start_difficulty_test(uuid, text[]), app.resolve_difficulty_run(uuid, text, text),
  app.stop_difficulty_test(uuid), app.set_difficulty_required(uuid, boolean), app.set_difficulty_override(uuid, text),
  app.admin_difficulty(), app.admin_difficulty_test(uuid), app.admin_task_difficulty() to authenticated;
grant execute on function app.claim_difficulty_run(int), app.save_difficulty_step(uuid, jsonb, int, int, jsonb, text),
  app.finish_difficulty_run(uuid, text, jsonb, jsonb, jsonb, text[], int, jsonb, text), app.difficulty_left_cents(), app.difficulty_spent_cents() to service_role;
