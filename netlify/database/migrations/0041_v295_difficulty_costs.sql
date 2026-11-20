-- Cupel 2.9.5: the difficulty test, affordable and gated by default.
-- 2.9.4's first tests cost about $46 an attempt: nothing was cached, so every step of the agent re-read its whole history at full price,
-- and the budget kept only $5 aside per attempt while one turn could cost far more. Now:
--  * every attempt has a hard cap (its own, or the default per-attempt cap); an attempt that reaches it without handing in work counts as
--    "no work handed in", which is a failure for the verdict (it did not solve the task within its budget);
--  * the monthly budget keeps aside, for every attempt in flight, all that attempt may still spend (its cap less what it spent);
--  * attempts run one at a time by default, in the plan's order, oldest test first: a cheap screen (Claude Opus at high effort, $3) goes
--    first, so an easy task is caught for a few dollars and the expensive attempts never start (one solve ends the test);
--  * the solver's history is cached (server/difficulty.mjs), and cache reads are priced as they are billed.
-- Paid work: a new paid task of Cupel's own (practice, no client project) is marked for the test when it is created, so it cannot open until
-- the strongest agents fail on it, unless the owner records why. Paid drafts that exist now are marked too. Open tasks are left as they are.

alter table app.task_settings add column if not exists difficulty_attempt_cap_cents int not null default 1500 check (difficulty_attempt_cap_cents between 100 and 100000);
alter table app.task_settings add column if not exists difficulty_parallel int not null default 1 check (difficulty_parallel between 1 and 4);
alter table app.difficulty_runs add column if not exists seq int not null default 0;
alter table app.difficulty_runs add column if not exists cap_cents int not null default 1500 check (cap_cents between 0 and 1000000);

-- the plan becomes a ladder: the cheap screen first. Only the untouched 2.9.4 default is replaced.
alter table app.task_settings alter column difficulty_models set default
  '[{"provider": "anthropic", "model": "claude-opus-5-5", "effort": "high", "cap_cents": 300}, {"provider": "anthropic", "model": "claude-fable-5-2"}, {"provider": "openai", "model": "gpt-6.2-astra"}]'::jsonb;
update app.task_settings
   set difficulty_models = '[{"provider": "anthropic", "model": "claude-opus-5-5", "effort": "high", "cap_cents": 300}, {"provider": "anthropic", "model": "claude-fable-5-2"}, {"provider": "openai", "model": "gpt-6.2-astra"}]'::jsonb
 where difficulty_models = '[{"provider": "anthropic", "model": "claude-fable-5-2"}, {"provider": "openai", "model": "gpt-6.2-astra"}]'::jsonb;

-- one plan entry with its effort and cap filled in from the settings
create or replace function app.difficulty_plan(p_models jsonb, p_providers text[]) returns jsonb language sql stable security definer set search_path = app as $$
  select coalesce(jsonb_agg(jsonb_build_object('provider', x ->> 'provider', 'model', x ->> 'model',
           'effort', coalesce(nullif(x ->> 'effort', ''), s.difficulty_effort),
           'cap_cents', coalesce((x ->> 'cap_cents')::int, s.difficulty_attempt_cap_cents)) order by o), '[]'::jsonb)
    from jsonb_array_elements(p_models) with ordinality as m(x, o), app.task_settings s
   where s.id and (p_providers is null or x ->> 'provider' = any(p_providers))
$$;
-- what one round of a plan may cost at most
create or replace function app.difficulty_round_cents(p_plan jsonb) returns int language sql immutable as $$
  select coalesce(sum(coalesce((e ->> 'cap_cents')::int, 1500)), 0)::int from jsonb_array_elements(coalesce(p_plan, '[]'::jsonb)) e
$$;

-- what is left this month, less all that every attempt in flight may still spend (its cap less what it spent). An attempt being started
-- (waiting, leased) counts as in flight.
create or replace function app.difficulty_left_cents() returns int language sql stable security definer set search_path = app as $$
  select (select difficulty_cap_cents from app.task_settings where id) - app.difficulty_spent_cents()
    - coalesce((select sum(greatest(r.cap_cents - r.cost_cents, 0)) from app.difficulty_runs r
                 where r.status = 'working' or (r.status = 'waiting' and r.lease_until > now())), 0)::int
$$;

create or replace function app.difficulty_settings() returns jsonb language plpgsql stable security definer set search_path = app as $$
declare s app.task_settings;
begin
  if not app.is_admin() then raise exception 'only an administrator can see the difficulty test'; end if;
  select * into s from app.task_settings where id;
  return jsonb_build_object('cap_cents', s.difficulty_cap_cents, 'attempts', s.difficulty_attempts, 'models', s.difficulty_models, 'effort', s.difficulty_effort,
    'gate', s.difficulty_gate, 'attempt_cap_cents', s.difficulty_attempt_cap_cents, 'parallel', s.difficulty_parallel,
    'plan', app.difficulty_plan(s.difficulty_models, null), 'round_cents', app.difficulty_round_cents(app.difficulty_plan(s.difficulty_models, null)),
    'spent_cents', app.difficulty_spent_cents(), 'month', to_char(app.difficulty_month(), 'YYYY-MM'));
end $$;

create or replace function app.set_difficulty_settings(p jsonb) returns void language plpgsql security definer set search_path = app as $$
declare m jsonb; x jsonb;
begin
  if not app.is_admin() then raise exception 'only an administrator can change the difficulty test'; end if;
  if p ? 'cap_cents' then update app.task_settings set difficulty_cap_cents = (p ->> 'cap_cents')::int where id; end if;
  if p ? 'attempts' then update app.task_settings set difficulty_attempts = (p ->> 'attempts')::int where id; end if;
  if p ? 'effort' then update app.task_settings set difficulty_effort = p ->> 'effort' where id; end if;
  if p ? 'gate' then update app.task_settings set difficulty_gate = (p ->> 'gate')::boolean where id; end if;
  if p ? 'attempt_cap_cents' then update app.task_settings set difficulty_attempt_cap_cents = (p ->> 'attempt_cap_cents')::int where id; end if;
  if p ? 'parallel' then update app.task_settings set difficulty_parallel = (p ->> 'parallel')::int where id; end if;
  if p ? 'models' then
    m := p -> 'models';
    if jsonb_typeof(m) <> 'array' or jsonb_array_length(m) not between 1 and 4 then raise exception 'name one to four models'; end if;
    for x in select * from jsonb_array_elements(m) loop
      if coalesce(x ->> 'provider', '') not in ('anthropic', 'openai') then raise exception 'a model''s provider is anthropic or openai'; end if;
      if coalesce(x ->> 'model', '') !~ '^[a-z0-9][a-z0-9.-]{2,59}$' then raise exception 'name each model as its API id, for example claude-fable-5-2'; end if;
      if nullif(x ->> 'effort', '') is not null and x ->> 'effort' not in ('high', 'xhigh', 'max') then raise exception 'a model''s effort is high, xhigh or max'; end if;
      if x ? 'cap_cents' and x -> 'cap_cents' <> 'null'::jsonb and ((x ->> 'cap_cents') !~ '^[0-9]+$' or (x ->> 'cap_cents')::int not between 100 and 100000) then
        raise exception 'a model''s cap per attempt is $1 to $1,000';
      end if;
    end loop;
    update app.task_settings set difficulty_models = (
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('provider', e ->> 'provider', 'model', e ->> 'model', 'effort', nullif(e ->> 'effort', ''),
        'cap_cents', case when e ? 'cap_cents' and e -> 'cap_cents' <> 'null'::jsonb then (e ->> 'cap_cents')::int end)) order by o)
      from jsonb_array_elements(m) with ordinality as q(e, o)) where id;
  end if;
  update app.task_settings set updated_at = now() where id;
  perform app.log('settings.difficulty_test', 'settings', 'task_settings', p);
end $$;

create or replace function app.start_difficulty_test(p_task uuid, p_providers text[]) returns uuid language plpgsql security definer set search_path = app as $$
declare t app.paid_tasks; s app.task_settings; plan jsonb; tid uuid; e jsonb; i int; need int;
begin
  if not app.is_admin() then raise exception 'only an administrator can run the difficulty test'; end if;
  select * into t from app.paid_tasks where id = p_task;
  if t.id is null then raise exception 'task not found'; end if;
  if t.kind not in ('starter', 'practice') or t.project_id is not null or t.confidential then raise exception 'only Cupel''s own starter and calibration tasks are tested: client work never goes to other AI companies'; end if;
  if t.retired_at is not null then raise exception 'this task is retired'; end if;
  if not exists (select 1 from app.task_solutions where task_id = p_task) then raise exception 'add the hidden solution first: every attempt is graded against it'; end if;
  if exists (select 1 from app.difficulty_tests where task_id = p_task and status = 'running') then raise exception 'a difficulty test of this task is already running'; end if;
  select * into s from app.task_settings where id;
  plan := app.difficulty_plan(s.difficulty_models, coalesce(p_providers, '{}'::text[]));
  if jsonb_array_length(plan) = 0 then raise exception 'no model of the test can be reached: add ANTHROPIC_API_KEY (and OPENAI_API_KEY for GPT) in Netlify'; end if;
  need := app.difficulty_round_cents(plan);
  if app.difficulty_left_cents() < need then
    raise exception 'not enough of this month''s difficulty budget is left for one round ($% needed, $% left of $%): raise the cap or wait for next month',
      to_char(need / 100.0, 'FM999990.00'), to_char(greatest(app.difficulty_left_cents(), 0) / 100.0, 'FM999990.00'), to_char(s.difficulty_cap_cents / 100.0, 'FM999990.00');
  end if;
  insert into app.difficulty_tests(task_id, plan, rounds, effort, created_by) values (p_task, plan, s.difficulty_attempts, s.difficulty_effort, app.uid()) returning id into tid;
  i := 0;
  for e in select * from jsonb_array_elements(plan) loop
    i := i + 1;
    insert into app.difficulty_runs(test_id, round, provider, model, effort, seq, cap_cents)
    values (tid, 1, e ->> 'provider', e ->> 'model', e ->> 'effort', i, (e ->> 'cap_cents')::int);
  end loop;
  perform app.log('task.difficulty_started', 'paid_task', p_task::text, jsonb_build_object('test', tid, 'code', t.code, 'plan', plan, 'rounds', s.difficulty_attempts));
  return tid;
end $$;

-- service role: take the next step that is due. Attempts already working come first (to collect what is paid for); a new attempt starts only
-- while fewer than the setting's number are in flight, in order: a test already under way first, then the oldest test; its round; the plan's order. Leased: never stepped twice at once.
create or replace function app.claim_difficulty_run(p_lease_seconds int) returns jsonb language plpgsql security definer set search_path = app as $$
declare r app.difficulty_runs; t app.paid_tasks; x app.difficulty_tests; b bytea; par int; busy int;
begin
  perform pg_advisory_xact_lock(hashtext('cupel.difficulty.claim'));
  select dr.* into r from app.difficulty_runs dr
   where dr.status = 'working' and dr.next_at <= now() and (dr.lease_until is null or dr.lease_until < now())
   order by dr.next_at limit 1 for update skip locked;
  if r.id is null then
    select difficulty_parallel into par from app.task_settings where id;
    select count(*) into busy from app.difficulty_runs where status = 'working' or (status = 'waiting' and lease_until > now());
    if busy < coalesce(par, 1) then
      select dr.* into r from app.difficulty_runs dr join app.difficulty_tests dt on dt.id = dr.test_id
       where dr.status = 'waiting' and dt.status = 'running' and dr.next_at <= now() and (dr.lease_until is null or dr.lease_until < now())
       order by exists (select 1 from app.difficulty_runs r2 where r2.test_id = dr.test_id and r2.status <> 'waiting') desc,   -- finish a ladder already begun
                dt.created_at, dr.round, dr.seq, dr.created_at limit 1 for update of dr skip locked;
    end if;
  end if;
  if r.id is null then return null; end if;
  update app.difficulty_runs set lease_until = now() + make_interval(secs => greatest(p_lease_seconds, 60)), updated_at = now() where id = r.id;
  select * into x from app.difficulty_tests where id = r.test_id;
  select * into t from app.paid_tasks where id = x.task_id;
  if r.status = 'waiting' then select bytes into b from app.task_blobs where kind = 'starter' and ref_id = t.id; end if;
  return jsonb_build_object('id', r.id, 'test_id', r.test_id, 'round', r.round, 'provider', r.provider, 'model', r.model, 'effort', r.effort, 'status', r.status,
    'state', r.state, 'steps', r.steps, 'errors', r.errors, 'usage', r.usage, 'cost_cents', r.cost_cents, 'cap_cents', r.cap_cents, 'test_running', x.status = 'running', 'kind', t.kind,
    'task', jsonb_build_object('id', t.id, 'code', t.code, 'title', t.title, 'instructions', t.instructions, 'context', t.context, 'requirements', t.requirements,
      'examples', t.examples, 'constraints', t.constraints, 'deliverable', t.deliverable, 'rubric', t.rubric, 'required_files', t.required_files,
      'level', t.level, 'kind', t.kind, 'domain', (select name from app.domains where id = t.domain_id)),
    'starter', case when b is null then null else jsonb_build_object('name', t.starter_name, 'b64', encode(b, 'base64')) end);
end $$;

-- as in 2.9.4, but a new round must fit in the budget in full (every cap of the plan), and its attempts keep the plan's order, effort and caps
create or replace function app.advance_difficulty_test(p_test uuid) returns void language plpgsql security definer set search_path = app as $$
declare x app.difficulty_tests; w record; e jsonb; open_runs int; i int; need int; s app.task_settings;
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
    select * into s from app.task_settings where id;
    need := (select coalesce(sum(coalesce((p ->> 'cap_cents')::int, s.difficulty_attempt_cap_cents)), 0) from jsonb_array_elements(x.plan) p);
    if app.difficulty_left_cents() < need then
      update app.difficulty_tests set status = 'stopped', verdict = 'inconclusive', finished_at = now(),
        note = 'This month''s difficulty budget cannot pay for round ' || (x.round + 1) || ' of ' || x.rounds || '. Every attempt so far failed.' where id = p_test;
      return;
    end if;
    update app.difficulty_tests set round = round + 1 where id = p_test;
    i := 0;
    for e in select * from jsonb_array_elements(x.plan) loop
      i := i + 1;
      insert into app.difficulty_runs(test_id, round, provider, model, effort, seq, cap_cents)
      values (p_test, x.round + 1, e ->> 'provider', e ->> 'model', coalesce(e ->> 'effort', x.effort), i, coalesce((e ->> 'cap_cents')::int, s.difficulty_attempt_cap_cents));
    end loop;
    return;
  end if;
  perform app.settle_difficulty_verdict(p_test);
end $$;

create or replace function app.difficulty_run_json(r app.difficulty_runs, p_full boolean) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('id', r.id, 'round', r.round, 'seq', r.seq, 'provider', r.provider, 'model', r.model, 'effort', r.effort, 'status', r.status, 'outcome', r.outcome,
    'solved', r.solved, 'flags', to_jsonb(r.flags), 'key_hits', r.key_hits, 'usage', r.usage, 'cost_cents', r.cost_cents, 'cap_cents', r.cap_cents, 'error', r.error, 'steps', r.steps,
    'phase', r.state ->> 'phase', 'turns', r.state -> 'turns', 'resolved', r.resolved_by is not null, 'resolved_note', r.resolved_note,
    'created_at', r.created_at, 'finished_at', r.finished_at)
  || case when p_full then jsonb_build_object('attempt', r.attempt, 'reading', r.reading) else '{}'::jsonb end
$$;
create or replace function app.difficulty_test_json(x app.difficulty_tests, p_full boolean) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('id', x.id, 'task_id', x.task_id, 'status', x.status, 'verdict', x.verdict, 'plan', x.plan, 'rounds', x.rounds, 'round', x.round,
    'effort', x.effort, 'cost_cents', x.cost_cents, 'note', x.note, 'created_at', x.created_at, 'finished_at', x.finished_at,
    'code', (select code from app.paid_tasks where id = x.task_id), 'title', (select title from app.paid_tasks where id = x.task_id),
    'runs', (select coalesce(jsonb_agg(app.difficulty_run_json(r, p_full) order by r.round, r.seq, r.created_at), '[]'::jsonb) from app.difficulty_runs r where r.test_id = x.id))
$$;

-- ---------- paid work must be frontier-hard ----------
-- a new paid task of Cupel's own is marked for the test when it is created as a draft (the owner can unmark it, or record why it opens anyway)
create or replace function app.default_difficulty_required() returns trigger language plpgsql security definer set search_path = app as $$
begin
  if new.kind = 'practice' and new.project_id is null and not coalesce(new.confidential, false) and new.status = 'draft' then new.difficulty_required := true; end if;
  return new;
end $$;
drop trigger if exists paid_tasks_difficulty_default on app.paid_tasks;
create trigger paid_tasks_difficulty_default before insert on app.paid_tasks for each row execute function app.default_difficulty_required();

do $$ declare n int;
begin
  update app.paid_tasks set difficulty_required = true, updated_at = now()
   where kind = 'practice' and project_id is null and not coalesce(confidential, false) and status = 'draft' and retired_at is null and not difficulty_required;
  get diagnostics n = row_count;
  if n > 0 then perform app.log('task.difficulty_required_all', 'settings', 'paid_tasks', jsonb_build_object('drafts', n)); end if;
end $$;

revoke execute on function app.difficulty_plan(jsonb, text[]), app.difficulty_round_cents(jsonb), app.default_difficulty_required() from public;
grant execute on function app.difficulty_left_cents(), app.difficulty_spent_cents() to service_role;
