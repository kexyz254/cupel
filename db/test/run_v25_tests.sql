-- Cupel 2.5 database tests: retired prototype tasks, hidden solutions that only administrators read, the Test with AI
-- lifecycle, starter passports from current tasks only, and calibration pay up to $60. Runs after the other suites.
\set ON_ERROR_STOP 1
\set QUIET 1
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', json_build_object('sub', u)::text, false); execute 'set role authenticated'; end $$;
create or replace function pg_temp.as_service() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', false); execute 'set role service_role'; end $$;
create or replace function pg_temp.fails(q text, expect text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then
    if expect <> '' and sqlerrm not ilike '%' || expect || '%' then raise exception 'FAIL: % gave "%" (wanted "%")', q, sqlerrm, expect; end if;
    return;
  end;
  raise exception 'FAIL: this should have been refused: %', q;
end $$;
create or replace function pg_temp.task(code text) returns uuid language sql security definer as $$ select id from app.paid_tasks where code = $1 $$;
create or replace function pg_temp.zip() returns text language sql as $$ select encode(decode('504b0506' || repeat('00', 18), 'hex'), 'base64') $$;
create or replace function pg_temp.pre(c text) returns void language sql security definer as $$
  select app.store_task_precheck(c::uuid, encode(sha256(decode(pg_temp.zip(), 'base64')), 'hex'), '{"ok": true}', 'off', null) $$;
reset role;
insert into app.profiles(id, full_name, email) values
  ('00000000-0000-0000-0000-0000000a2501', 'Admin 2.5', 'admin25@cupel.test'), ('00000000-0000-0000-0000-0000000f2501', 'Learner 2.5', 'l25@cupel.test'),
  ('00000000-0000-0000-0000-0000000f2502', 'Learner Two 2.5', 'l25b@cupel.test');
insert into app.platform_roles(user_id, role) values ('00000000-0000-0000-0000-0000000a2501', 'admin');

-- ===== retired prototypes =====
do $$ begin
  if (select count(*) from app.paid_tasks where retired_at is not null and status = 'closed' and code in ('S-0001','S-0002','S-0003','S-0004','S-0005','S-0006','S-0007','S-0008','S-0009',
      'T-0001','T-0002','T-0003','T-0004','T-0005','T-0006','T-0007','T-0008','T-0009','T-0010')) <> 19 then raise exception 'FAIL: prototypes not retired'; end if;
  if (select count(*) from app.paid_tasks where kind = 'starter' and status = 'open' and retired_at is null) <> 12 then raise exception 'FAIL: twelve current starter tasks (nine from 2.5, three frontier from 2.9.1)'; end if;
  if (select count(*) from app.paid_tasks where kind = 'starter' and status = 'open' and code in ('S-0011', 'S-0012', 'S-0014', 'S-0015', 'S-0018', 'S-0022', 'S-0023', 'S-0024', 'S-0025') and level in ('advanced', 'expert')) <> 9 then raise exception 'FAIL: the new starter tasks are advanced or expert'; end if;
  update app.paid_tasks set status = 'open' where code = 'T-0001';
  if (select status from app.paid_tasks where code = 'T-0001') <> 'closed' then raise exception 'FAIL: a retired task opened again'; end if;
  raise notice 'PASS: the 19 prototype tasks are retired and stay closed; nine hard starter tasks are open';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000f2501');
select app.accept_task_terms('tasks-2026-11e');
select pg_temp.fails($q$select app.claim_paid_task(pg_temp.task('S-0001'))$q$, 'closed');
do $$ begin raise notice 'PASS: no one can start a retired starter task'; end $$;

-- ===== pay: since 2.6.2, $25 to $70 an hour by level, times the estimated hours =====
reset role;
do $$ begin
  if exists (select 1 from app.paid_tasks where code like 'C-%' and retired_at is null and (status <> 'draft' or kind <> 'practice' or rate_cents <> app.default_rate_cents(level) or pay_cents <> app.pay_for(rate_cents, est_minutes))) then raise exception 'FAIL: calibration pay'; end if;
  if (select count(*) from app.paid_tasks where code like 'C-%' and retired_at is null) <> 4 then raise exception 'FAIL: four current calibration drafts'; end if;
  begin
    insert into app.paid_tasks(code, domain_id, title, summary, instructions, deliverable, kind, pay_cents, level) values ('X-0001', 'data-science', 'Too much pay', 'More than the most a task pays', 'Do a calibration task worth too much.', 'A zip file', 'practice', 150100, 'expert');
    raise exception 'FAIL: a $1,501 task accepted';
  exception when check_violation then null; end;
  insert into app.paid_tasks(code, domain_id, title, summary, instructions, deliverable, kind, pay_cents, level, est_minutes, rate_cents) values ('X-0002', 'data-science', 'Six hours of work', 'Four hundred and twenty dollars', 'Do a long calibration task.', 'A zip file', 'practice', 42000, 'expert', 360, 7000);
  raise notice 'PASS: calibration drafts are priced by level and hours; up to $1,500 a task is allowed and more is refused';
end $$;

-- ===== hidden solutions: administrators only =====
do $$ begin
  if (select count(*) from app.task_solutions s join app.paid_tasks t on t.id = s.task_id where t.code ~ '^(S-001[0-8]|C-000[1-4])$' and length(s.solution) > 500) <> 13 then raise exception 'FAIL: every new task has a hidden solution'; end if;
  raise notice 'PASS: all thirteen new tasks carry a hidden solution';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000f2501');
select pg_temp.fails('select count(*) from app.task_solutions', 'permission denied');
select pg_temp.fails($q$select app.admin_task_solution(pg_temp.task('S-0022'))$q$, 'administrator');
select pg_temp.fails($q$select app.admin_task_extras()$q$, 'administrator');
select pg_temp.fails($q$select app.save_task_solution(pg_temp.task('S-0022'), 'my own answer, accepted?', '{}')$q$, 'administrator');
select pg_temp.fails($q$select app.task_solution_for_review(pg_temp.task('S-0022'))$q$, 'permission denied');
select pg_temp.fails($q$select app.start_ai_test(pg_temp.task('S-0022'))$q$, 'administrator');
do $$ declare pool text := app.task_pool()::text; mine text; begin
  if pool like '%HIDDEN SOLUTION%' or pool like '%2026-12-14T08:30:00+03:00%' or pool like '%Common wrong answers%' then raise exception 'FAIL: the pool shows a solution'; end if;
  perform app.claim_paid_task(pg_temp.task('S-0022'));
  mine := app.my_task_work()::text;
  if mine like '%HIDDEN SOLUTION%' or mine like '%2026-12-14T08:30:00+03:00%' then raise exception 'FAIL: the worker''s own task shows the solution'; end if;
  raise notice 'PASS: a learner cannot read, list or change hidden solutions, and the pool and their own task never contain one';
end $$;

select pg_temp.as_user('00000000-0000-0000-0000-0000000a2501');
do $$ declare t uuid := pg_temp.task('S-0022'); s jsonb; x jsonb; begin
  s := app.admin_task_solution(t);
  if s ->> 'solution' not like 'HIDDEN SOLUTION, S-0022%' or jsonb_array_length(s -> 'key_values') <> 12 then raise exception 'FAIL: admin reads the solution: %', left(s::text, 200); end if;
  perform app.save_task_solution(t, 'A replacement solution with enough words in it.', array['  2026-12-14T08:30:00+03:00 ', 'x', '']);
  s := app.admin_task_solution(t);
  if s ->> 'solution' <> 'A replacement solution with enough words in it.' or s -> 'key_values' <> '["2026-12-14T08:30:00+03:00"]'::jsonb then raise exception 'FAIL: save trims key values and drops short ones: %', s; end if;
  x := app.admin_task_extras();
  if not (x -> t::text ->> 'has_solution')::boolean or (x -> pg_temp.task('T-0001')::text ->> 'retired')::boolean is not true then raise exception 'FAIL: extras %', x -> t::text; end if;
  perform app.save_task_solution(t, '', '{}');
  if app.admin_task_solution(t) ->> 'solution' is not null then raise exception 'FAIL: an empty solution removes it'; end if;
  raise notice 'PASS: an administrator reads, replaces and removes a hidden solution; key values are trimmed and short ones dropped';
end $$;

-- ===== Test with AI =====
do $$ declare t uuid := pg_temp.task('S-0022'); begin
  perform pg_temp.fails(format('select app.start_ai_test(%L::uuid)', t), 'add the hidden solution first');
  raise notice 'PASS: a task needs a hidden solution before it can be tested against AI';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000a2501');
create temp table t25(id uuid);
grant all on t25 to authenticated, service_role;
insert into t25 select app.start_ai_test(pg_temp.task('S-0011'));
select pg_temp.fails($q$select app.start_ai_test(pg_temp.task('S-0011'))$q$, 'already running');
select pg_temp.as_service();
do $$ declare id uuid := (select id from t25); a jsonb; b jsonb; begin
  a := app.begin_ai_test(id);
  if a ->> 'kind' <> 'starter' or a -> 'task' ->> 'code' <> 'S-0011' or a -> 'solution' ->> 'solution' not like 'HIDDEN SOLUTION, S-0011%' then raise exception 'FAIL: begin %', left(a::text, 200); end if;
  b := app.begin_ai_test(id);
  if b is not null then raise exception 'FAIL: a test ran twice'; end if;
  perform app.finish_ai_test(id, 'done', 'claude-opus-5-5', 'claude-haiku-5-5', '{"files": [{"path": "resolver.py", "content": "pass"}]}', '{"summary": "x"}', 'changes', null, null);
  perform app.finish_ai_test(id, 'failed', 'x', 'x', null, null, null, null, 'late');   -- a second finish changes nothing
  raise notice 'PASS: a queued test is claimed once (a repeated call finds it taken) and finished once';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000a2501');
do $$ declare s jsonb := app.admin_task_solution(pg_temp.task('S-0011')); x jsonb := app.admin_task_extras(); begin
  if s -> 'tests' -> 0 ->> 'status' <> 'done' or s -> 'tests' -> 0 ->> 'decision' <> 'changes' or s -> 'tests' -> 0 -> 'attempt' -> 'files' -> 0 ->> 'path' <> 'resolver.py' then raise exception 'FAIL: test result %', s -> 'tests'; end if;
  if x -> pg_temp.task('S-0011')::text -> 'tests' -> 0 ->> 'decision' <> 'changes' then raise exception 'FAIL: extras list the test'; end if;
  perform app.start_ai_test(pg_temp.task('S-0011'));   -- the earlier one finished, so another can start
  raise notice 'PASS: the administrator sees the AI''s attempt and the decision, and can run the task again';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000f2501');
select pg_temp.fails($q$select app.begin_ai_test((select id from t25))$q$, 'permission denied');
select pg_temp.fails($q$select app.finish_ai_test((select id from t25), 'done', 'm', 'm', null, null, 'accepted', 5, null)$q$, 'permission denied');
select pg_temp.fails('select count(*) from app.task_ai_tests', 'permission denied');
do $$ begin raise notice 'PASS: learners cannot run, finish or read AI tests'; end $$;

-- ===== starter passports count only current tasks =====
reset role;
create or replace function pg_temp.accept(u text, code text, score int, retired_too boolean default false) returns void language plpgsql as $$
declare c uuid; s uuid; t uuid := pg_temp.task(code);
begin
  if retired_too then reset role; update app.paid_tasks set retired_at = null, status = 'open' where id = t; end if;
  perform pg_temp.as_user(u);
  perform app.accept_task_terms('tasks-2026-11e');
  c := app.claim_paid_task(t);
  perform pg_temp.pre(c::text);
  s := app.submit_task_work(c, 'work.zip', pg_temp.zip(), '[]', '{"ok": true}', 'Work.', '{}');
  if retired_too then reset role; update app.paid_tasks set retired_at = now(), status = 'closed' where id = t; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2501');
  perform app.review_task_submission(s, 'accepted', score, 'Accepted.', true);
end $$;
do $$ declare u text := '00000000-0000-0000-0000-0000000f2502'; p jsonb; begin
  perform pg_temp.accept(u, 'S-0001', 5, true);     -- work on a prototype that was started before it retired
  perform pg_temp.accept(u, 'S-0002', 5, true);
  perform pg_temp.accept(u, 'S-0022', 4);
  reset role;
  if exists (select 1 from app.passports where expert_id = u::uuid) then raise exception 'FAIL: prototype work counted toward a passport'; end if;
  p := app.starter_progress(u::uuid);
  if (select (x ->> 'accepted')::int from jsonb_array_elements(p) x where x ->> 'domain_id' = 'software-engineering') <> 1 then raise exception 'FAIL: progress counts prototypes: %', p; end if;
  perform pg_temp.accept(u, 'S-0011', 4);
  perform pg_temp.accept(u, 'S-0012', 5);
  reset role;
  if not exists (select 1 from app.passports where expert_id = u::uuid and domain_id = 'software-engineering' and basis = 'starter_tasks' and basis_detail -> 'tasks' = '["S-0011", "S-0012", "S-0022"]'::jsonb) then raise exception 'FAIL: three current tasks give a passport'; end if;
  raise notice 'PASS: accepted work on retired prototypes does not count; three accepted hard starter tasks give the passport';
end $$;

reset role;
do $$ begin raise notice 'ALL 2.5 TESTS PASSED'; end $$;
