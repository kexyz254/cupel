-- Cupel 2.5: hidden solutions, AI difficulty tests, retired prototype tasks and calibration pay at about $10 an hour.
--
-- * Every task can carry a full worked solution that only administrators can read. Workers never receive it: it lives in
--   its own table with row-level security on and no policy, and is read only through checked functions. The automatic
--   reading grades the work against it (the server passes it to the model and keeps it out of what the worker sees).
-- * An administrator can test a task against AI: a strong model attempts it and the attempt is graded against the hidden
--   solution exactly as a person's work would be, so Cupel knows which tasks AI fails.
-- * The prototype starter and calibration tasks are retired: no one new can take them, work already started can finish,
--   and from now on only accepted work on current starter tasks counts toward a starter passport.
-- * Calibration tasks may pay up to $60 (about six hours at $10 an hour), and tasks may carry longer data.

-- ---------- pay, time and length limits ----------
do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'app.paid_tasks'::regclass and contype = 'c'
             and pg_get_constraintdef(oid) like '%hours_allowed <= 168%' loop
    execute format('alter table app.paid_tasks drop constraint %I', c);
  end loop;
end $$;
alter table app.paid_tasks add constraint paid_tasks_practice_limits
  check (kind = 'project' or (pay_cents <= 6000 and hours_allowed <= 168 and project_id is null and not confidential));
alter table app.paid_tasks drop constraint if exists paid_tasks_context_check;
alter table app.paid_tasks add constraint paid_tasks_context_check check (length(context) <= 20000);
alter table app.paid_tasks drop constraint if exists paid_tasks_examples_check;
alter table app.paid_tasks add constraint paid_tasks_examples_check check (length(examples) <= 20000);

-- the owner's task form: the same checks as 2.4, with the new calibration limit
create or replace function app.save_paid_task(p_id uuid, p jsonb) returns uuid language plpgsql security definer set search_path = app as $$
declare t app.paid_tasks; id_out uuid; rub jsonb := coalesce(p -> 'rubric', '[]'::jsonb); req jsonb := coalesce(p -> 'requirements', '[]'::jsonb); files text[]; also text[]; x jsonb; i int := 0;
begin
  if not app.is_admin() then raise exception 'only an administrator can edit tasks'; end if;
  if jsonb_typeof(p) <> 'object' then raise exception 'task fields must be an object'; end if;
  if jsonb_typeof(rub) <> 'array' or jsonb_array_length(rub) < 1 or jsonb_array_length(rub) > 12 then raise exception 'give 1 to 12 rubric criteria'; end if;
  for x in select * from jsonb_array_elements(rub) loop
    i := i + 1;
    if jsonb_typeof(x) <> 'object' or coalesce(length(trim(x ->> 'criterion')), 0) < 5 then raise exception 'rubric criterion % needs a description', i; end if;
    if x ? 'weight' and (jsonb_typeof(x -> 'weight') <> 'number' or (x ->> 'weight')::numeric not between 1 and 100) then raise exception 'rubric criterion % needs a weight from 1 to 100', i; end if;
  end loop;
  rub := (select jsonb_agg(jsonb_build_object('id', 'c' || n, 'criterion', left(trim(e ->> 'criterion'), 500), 'weight', coalesce((e ->> 'weight')::int, 10)) order by n) from jsonb_array_elements(rub) with ordinality as a(e, n));
  if jsonb_typeof(req) <> 'array' or jsonb_array_length(req) < 1 or jsonb_array_length(req) > 15 then raise exception 'give 1 to 15 requirements'; end if;
  i := 0;
  for x in select * from jsonb_array_elements(req) loop
    i := i + 1;
    if jsonb_typeof(x) <> 'string' or length(trim(x #>> '{}')) < 5 or length(x #>> '{}') > 600 then raise exception 'requirement % needs 5 to 600 characters', i; end if;
  end loop;
  req := (select jsonb_agg(jsonb_build_object('id', 'R' || n, 'text', trim(e #>> '{}')) order by n) from jsonb_array_elements(req) with ordinality as a(e, n));
  files := coalesce((select array_agg(left(trim(f), 200)) from jsonb_array_elements_text(coalesce(p -> 'required_files', '[]')) f where trim(f) <> ''), '{}');
  if array_length(files, 1) > 20 then raise exception 'list at most 20 required files'; end if;
  if exists (select 1 from unnest(files) f where f ~ '(^/|\.\.|\\)') then raise exception 'required file paths must be relative, without .. or backslashes'; end if;
  also := coalesce((select array_agg(trim(f)) from jsonb_array_elements_text(coalesce(p -> 'also_open_to', '[]')) f where trim(f) <> ''), '{}');
  if exists (select 1 from unnest(also) f where not exists (select 1 from app.domains d where d.id = f)) then raise exception 'unknown domain in also_open_to'; end if;
  if coalesce(p ->> 'kind', 'practice') not in ('practice', 'project', 'starter') then raise exception 'a task is calibration, client or starter work'; end if;
  if coalesce(p ->> 'kind', 'practice') = 'starter' and coalesce((p ->> 'hours_allowed')::int, 48) > 168 then raise exception 'starter tasks allow up to 7 days'; end if;
  if coalesce(p ->> 'kind', 'practice') = 'practice' and ((p ->> 'pay_cents')::int > 6000 or coalesce((p ->> 'hours_allowed')::int, 48) > 168) then
    raise exception 'calibration tasks pay up to $60 (about $10 an hour of work) and allow up to 7 days; use client work for larger work';
  end if;
  if nullif(p ->> 'project_id', '') is not null and not exists (select 1 from app.projects where id = (p ->> 'project_id')::uuid) then raise exception 'unknown client project'; end if;
  if p_id is null then
    insert into app.paid_tasks(code, domain_id, also_open_to, title, summary, instructions, context, requirements, examples, constraints, reviewer_notes, deliverable, required_files, rubric,
                               kind, project_id, confidential, pay_cents, level, hours_allowed, est_minutes, created_by)
    values ('T-' || lpad(nextval('app.paid_task_code_seq')::text, 4, '0'), p ->> 'domain_id', also, trim(p ->> 'title'), trim(p ->> 'summary'), trim(p ->> 'instructions'),
            trim(coalesce(p ->> 'context', '')), req, trim(coalesce(p ->> 'examples', '')), trim(coalesce(p ->> 'constraints', '')), trim(coalesce(p ->> 'reviewer_notes', '')),
            trim(p ->> 'deliverable'), files, rub, coalesce(p ->> 'kind', 'practice'), case when p ->> 'kind' = 'project' then nullif(p ->> 'project_id', '')::uuid end,
            p ->> 'kind' = 'project' and coalesce((p ->> 'confidential')::boolean, false),
            case when p ->> 'kind' = 'starter' then 0 else (p ->> 'pay_cents')::int end, p ->> 'level', coalesce((p ->> 'hours_allowed')::int, 48), coalesce((p ->> 'est_minutes')::int, 60), app.uid())
    returning id into id_out;
    perform app.log('task.created', 'paid_task', id_out::text, jsonb_build_object('title', p ->> 'title', 'pay_cents', (p ->> 'pay_cents')::int));
    return id_out;
  end if;
  select * into t from app.paid_tasks where id = p_id for update;
  if t.id is null then raise exception 'task not found'; end if;
  if t.status not in ('draft', 'open', 'closed') then raise exception 'a task cannot be edited while someone holds it or after it is done'; end if;
  update app.paid_tasks set domain_id = p ->> 'domain_id', also_open_to = also, title = trim(p ->> 'title'), summary = trim(p ->> 'summary'), instructions = trim(p ->> 'instructions'),
    context = trim(coalesce(p ->> 'context', '')), requirements = req, examples = trim(coalesce(p ->> 'examples', '')), constraints = trim(coalesce(p ->> 'constraints', '')),
    reviewer_notes = trim(coalesce(p ->> 'reviewer_notes', '')), kind = coalesce(p ->> 'kind', 'practice'),
    project_id = case when p ->> 'kind' = 'project' then nullif(p ->> 'project_id', '')::uuid end,
    confidential = p ->> 'kind' = 'project' and coalesce((p ->> 'confidential')::boolean, false),
    deliverable = trim(p ->> 'deliverable'), required_files = files, rubric = rub, pay_cents = case when p ->> 'kind' = 'starter' then 0 else (p ->> 'pay_cents')::int end, level = p ->> 'level',
    hours_allowed = coalesce((p ->> 'hours_allowed')::int, 48), est_minutes = coalesce((p ->> 'est_minutes')::int, 60), updated_at = now()
  where id = p_id;
  perform app.log('task.edited', 'paid_task', p_id::text, jsonb_build_object('pay_cents', (p ->> 'pay_cents')::int));
  return p_id;
end $$;

-- ---------- retiring tasks ----------
alter table app.paid_tasks add column if not exists retired_at timestamptz;
-- a retired task never opens again (releasing or expiring a claim would otherwise put it back in the pool)
create or replace function app.keep_retired_closed() returns trigger language plpgsql as $$
begin
  if new.retired_at is not null and new.status = 'open' then new.status := 'closed'; end if;
  return new;
end $$;
drop trigger if exists retired_stays_closed on app.paid_tasks;
create trigger retired_stays_closed before insert or update on app.paid_tasks for each row execute function app.keep_retired_closed();

update app.paid_tasks set retired_at = now(), status = case when status in ('open', 'draft') then 'closed' else status end, updated_at = now()
where retired_at is null and project_id is null
  and ((kind = 'starter' and code in ('S-0001', 'S-0002', 'S-0003', 'S-0004', 'S-0005', 'S-0006', 'S-0007', 'S-0008', 'S-0009'))
    or (kind = 'practice' and code in ('T-0001', 'T-0002', 'T-0003', 'T-0004', 'T-0005', 'T-0006', 'T-0007', 'T-0008', 'T-0009', 'T-0010')));

-- only current starter tasks count toward a new starter passport (passports already issued stay)
create or replace function app.starter_progress(p_user uuid) returns jsonb language sql stable security definer set search_path = app as $$
  with s as (select * from app.task_settings where id),
       acc as (select t.domain_id, r.score from app.task_claims c join app.paid_tasks t on t.id = c.task_id and t.kind = 'starter' and t.retired_at is null
               join lateral (select rv.score from app.task_reviews rv join app.task_submissions sb on sb.id = rv.submission_id
                             where sb.claim_id = c.id and rv.decision = 'accepted' order by rv.decided_at desc limit 1) r on true
               where c.worker_id = p_user and c.status = 'accepted'),
       doms as (select distinct domain_id from app.paid_tasks where kind = 'starter' and status = 'open' union select domain_id from acc)
  select coalesce(jsonb_agg(jsonb_build_object('domain_id', d.domain_id, 'domain', (select name from app.domains where id = d.domain_id),
      'accepted', (select count(*) from acc where acc.domain_id = d.domain_id),
      'qualifying', (select count(*) from acc, s where acc.domain_id = d.domain_id and acc.score >= s.starter_min_score),
      'avg_score', (select round(avg(score), 2) from acc where acc.domain_id = d.domain_id),
      'needed', (select starter_needed from s), 'min_avg', (select starter_min_avg from s), 'min_score', (select starter_min_score from s),
      'open_tasks', (select count(*) from app.paid_tasks t where t.kind = 'starter' and t.status = 'open' and t.domain_id = d.domain_id),
      'passport', (select public_code from app.passports p where p.expert_id = p_user and p.domain_id = d.domain_id and p.status = 'active' and p.expires_at > now() order by p.issued_at desc limit 1))
    order by d.domain_id), '[]')
  from doms d
$$;

create or replace function app.on_starter_accepted() returns trigger language plpgsql security definer set search_path = app as $$
declare t app.paid_tasks; s app.task_settings; n int; av numeric; mn int; code text; ids text[];
begin
  if new.status <> 'accepted' or old.status = 'accepted' then return new; end if;
  select * into t from app.paid_tasks where id = new.task_id;
  if t.kind <> 'starter' or t.retired_at is not null then return new; end if;
  if exists (select 1 from app.passports where expert_id = new.worker_id and domain_id = t.domain_id and status = 'active' and expires_at > now()) then return new; end if;
  select * into s from app.task_settings where id;
  select count(*), avg(r.score), min(r.score), array_agg(x.code order by x.code) into n, av, mn, ids
  from app.task_claims c join app.paid_tasks x on x.id = c.task_id and x.kind = 'starter' and x.domain_id = t.domain_id and x.retired_at is null
  join lateral (select rv.score from app.task_reviews rv join app.task_submissions sb on sb.id = rv.submission_id where sb.claim_id = c.id and rv.decision = 'accepted' order by rv.decided_at desc limit 1) r on true
  where c.worker_id = new.worker_id and c.status = 'accepted' and r.score >= s.starter_min_score;
  if n < s.starter_needed or av < s.starter_min_avg then return new; end if;
  insert into app.expert_profiles(user_id, headline, status) values (new.worker_id, 'Verified through reviewed starter work', 'verified')
  on conflict (user_id) do update set status = case when app.expert_profiles.status in ('suspended') then app.expert_profiles.status else 'verified' end;
  loop
    code := 'CP-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 10));
    exit when not exists (select 1 from app.passports where public_code = code);
  end loop;
  insert into app.passports(public_code, expert_id, domain_id, assignment_id, weighted_score, level, expires_at, basis, basis_detail)
  values (code, new.worker_id, t.domain_id, null, round(av - 1, 3), 'verified', now() + interval '1 year', 'starter_tasks',
          jsonb_build_object('tasks', ids, 'count', n, 'avg_score', round(av, 2)));
  perform app.log('passport.issued_by_starter_tasks', 'passport', code, jsonb_build_object('expert', new.worker_id, 'domain', t.domain_id, 'tasks', ids, 'avg_score', round(av, 2)));
  return new;
end $$;

-- ---------- hidden solutions ----------
create table if not exists app.task_solutions (
  task_id uuid primary key references app.paid_tasks(id) on delete cascade,
  solution text not null check (length(solution) between 20 and 120000),   -- the full worked solution: administrators only
  key_values text[] not null default '{}' check (cardinality(key_values) <= 80),  -- exact answers kept out of anything a worker reads
  updated_at timestamptz not null default now(),
  updated_by uuid references app.profiles(id)
);
alter table app.task_solutions enable row level security;   -- no policy: nobody reads the table directly
revoke all on app.task_solutions from anon, authenticated;

create or replace function app.save_task_solution(p_task uuid, p_solution text, p_key_values text[]) returns void
language plpgsql security definer set search_path = app as $$
declare kv text[];
begin
  if not app.is_admin() then raise exception 'only an administrator can see or change task solutions'; end if;
  if not exists (select 1 from app.paid_tasks where id = p_task) then raise exception 'task not found'; end if;
  kv := array(select left(trim(x), 200) from unnest(coalesce(p_key_values, '{}'::text[])) x where length(trim(x)) >= 2 limit 80);
  if coalesce(trim(p_solution), '') = '' then
    delete from app.task_solutions where task_id = p_task;
    perform app.log('task.solution_removed', 'paid_task', p_task::text, '{}'::jsonb);
    return;
  end if;
  if length(p_solution) < 20 then raise exception 'a solution needs at least 20 characters'; end if;
  insert into app.task_solutions(task_id, solution, key_values, updated_at, updated_by) values (p_task, p_solution, kv, now(), app.uid())
  on conflict (task_id) do update set solution = excluded.solution, key_values = excluded.key_values, updated_at = now(), updated_by = app.uid();
  perform app.log('task.solution_saved', 'paid_task', p_task::text, jsonb_build_object('chars', length(p_solution), 'key_values', cardinality(kv)));
end $$;

-- service role only: what the automatic reading grades against
create or replace function app.task_solution_for_review(p_task uuid) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('solution', s.solution, 'key_values', s.key_values) from app.task_solutions s where s.task_id = p_task
$$;
create or replace function app.task_solution_for_submission(p_submission uuid) returns jsonb language sql stable security definer set search_path = app as $$
  select app.task_solution_for_review(c.task_id) from app.task_submissions s join app.task_claims c on c.id = s.claim_id where s.id = p_submission
$$;

-- ---------- AI difficulty tests ----------
create table if not exists app.task_ai_tests (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references app.paid_tasks(id) on delete cascade,
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  solver_model text,
  grader_model text,
  attempt jsonb,                 -- the files the model handed in
  reading jsonb,                 -- the automatic reading of that attempt, against the hidden solution
  decision text check (decision in ('accepted', 'changes', 'cupel')),
  score int check (score between 1 and 5),
  error text,
  created_by uuid references app.profiles(id),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index if not exists task_ai_tests_task on app.task_ai_tests(task_id, created_at desc);
alter table app.task_ai_tests enable row level security;
revoke all on app.task_ai_tests from anon, authenticated;

create or replace function app.start_ai_test(p_task uuid) returns uuid language plpgsql security definer set search_path = app as $$
declare id uuid; t app.paid_tasks;
begin
  if not app.is_admin() then raise exception 'only an administrator can test tasks against AI'; end if;
  select * into t from app.paid_tasks where paid_tasks.id = p_task;
  if t.id is null then raise exception 'task not found'; end if;
  if not exists (select 1 from app.task_solutions where task_id = p_task) then raise exception 'add the hidden solution first: the AI''s attempt is graded against it'; end if;
  if exists (select 1 from app.task_ai_tests where task_id = p_task and status in ('queued', 'running') and created_at > now() - interval '20 minutes') then
    raise exception 'a test of this task is already running: wait for it to finish';
  end if;
  if (select count(*) from app.task_ai_tests where created_at > now() - interval '1 day') >= 30 then raise exception 'the limit of 30 AI tests a day is reached: try again tomorrow'; end if;
  insert into app.task_ai_tests(task_id, created_by) values (p_task, app.uid()) returning task_ai_tests.id into id;
  perform app.log('task.ai_test_started', 'paid_task', p_task::text, jsonb_build_object('test', id, 'code', t.code));
  return id;
end $$;

-- service role only: claims a queued test once (a repeated invocation finds it taken) and returns what the run needs
create or replace function app.begin_ai_test(p_test uuid) returns jsonb language plpgsql security definer set search_path = app as $$
declare tid uuid; t app.paid_tasks;
begin
  update app.task_ai_tests set status = 'running', started_at = now() where id = p_test and status = 'queued' and created_at > now() - interval '20 minutes' returning task_id into tid;
  if tid is null then return null; end if;
  select * into t from app.paid_tasks where id = tid;
  return jsonb_build_object('test_id', p_test, 'kind', t.kind,
    'task', jsonb_build_object('id', t.id, 'code', t.code, 'title', t.title, 'instructions', t.instructions, 'context', t.context, 'requirements', t.requirements,
      'examples', t.examples, 'constraints', t.constraints, 'deliverable', t.deliverable, 'rubric', t.rubric, 'required_files', t.required_files,
      'level', t.level, 'kind', t.kind, 'domain', (select name from app.domains where id = t.domain_id)),
    'solution', app.task_solution_for_review(tid));
end $$;

create or replace function app.finish_ai_test(p_test uuid, p_status text, p_solver text, p_grader text, p_attempt jsonb, p_reading jsonb, p_decision text, p_score int, p_error text)
returns void language plpgsql security definer set search_path = app as $$
begin
  if p_status not in ('done', 'failed') then raise exception 'unknown test status'; end if;
  update app.task_ai_tests set status = p_status, solver_model = left(p_solver, 80), grader_model = left(p_grader, 80), attempt = p_attempt, reading = p_reading,
    decision = p_decision, score = p_score, error = left(p_error, 400), finished_at = now()
  where id = p_test and status = 'running';
end $$;

-- the owner: hidden solution and test results for one task, and a summary for every task
create or replace function app.admin_task_solution(p_task uuid) returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see task solutions'; end if;
  return jsonb_build_object(
    'solution', (select solution from app.task_solutions where task_id = p_task),
    'key_values', coalesce((select to_jsonb(key_values) from app.task_solutions where task_id = p_task), '[]'::jsonb),
    'updated_at', (select updated_at from app.task_solutions where task_id = p_task),
    'tests', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'status', x.status, 'solver_model', x.solver_model, 'grader_model', x.grader_model,
                'attempt', x.attempt, 'reading', x.reading, 'decision', x.decision, 'score', x.score, 'error', x.error,
                'created_at', x.created_at, 'started_at', x.started_at, 'finished_at', x.finished_at) order by x.created_at desc), '[]'::jsonb)
              from (select * from app.task_ai_tests where task_id = p_task order by created_at desc limit 10) x));
end $$;

create or replace function app.admin_task_extras() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see task solutions'; end if;
  return (select coalesce(jsonb_object_agg(t.id, jsonb_build_object(
      'has_solution', s.task_id is not null, 'solution_chars', length(s.solution), 'retired', t.retired_at is not null,
      'tests', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'status', x.status, 'decision', x.decision, 'score', x.score, 'solver_model', x.solver_model,
                  'created_at', x.created_at, 'finished_at', x.finished_at, 'error', x.error) order by x.created_at desc), '[]'::jsonb)
                from (select * from app.task_ai_tests where task_id = t.id order by created_at desc limit 5) x))), '{}'::jsonb)
    from app.paid_tasks t left join app.task_solutions s on s.task_id = t.id);
end $$;

revoke execute on function app.save_task_solution(uuid, text, text[]), app.task_solution_for_review(uuid), app.task_solution_for_submission(uuid),
  app.start_ai_test(uuid), app.begin_ai_test(uuid), app.finish_ai_test(uuid, text, text, text, jsonb, jsonb, text, int, text),
  app.admin_task_solution(uuid), app.admin_task_extras(), app.keep_retired_closed() from public;
grant execute on function app.save_task_solution(uuid, text, text[]), app.start_ai_test(uuid), app.admin_task_solution(uuid), app.admin_task_extras() to authenticated;
grant execute on function app.task_solution_for_review(uuid), app.task_solution_for_submission(uuid), app.begin_ai_test(uuid),
  app.finish_ai_test(uuid, text, text, text, jsonb, jsonb, text, int, text) to service_role;
