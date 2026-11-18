-- Cupel 2.6 database tests: assessments graded and decided by Claude. A submission is queued once and taken once; the server records
-- the grading, the decision is automatic and a pass issues the passport at once; only the server records gradings; the candidate reads
-- their own result and feedback; the owner sees every grading and can overturn within 14 days (a pass to a fail revokes the passport,
-- a fail to a pass issues it); work decided by hand leaves the queue; the switch turns it off. Runs after the other suites (see run.sh).
\set ON_ERROR_STOP 1
\set QUIET 1
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', json_build_object('sub', u)::text, false); execute 'set role authenticated'; end $$;
create or replace function pg_temp.as_service() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', false); execute 'set role service_role'; end $$;
create or replace function pg_temp.v(q text) returns text language plpgsql security definer as $$ declare r text; begin execute q into r; return r; end $$;
create or replace function pg_temp.x(q text) returns void language plpgsql security definer as $$ begin execute q; end $$;
create or replace function pg_temp.fails(q text, expect text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then
    if expect <> '' and sqlerrm not ilike '%' || expect || '%' then raise exception 'FAIL: % gave "%" (wanted "%")', q, sqlerrm, expect; end if;
    return;
  end;
  raise exception 'FAIL: this should have been refused: %', q;
end $$;
create or replace function pg_temp.pf() returns jsonb language sql as $$
  select '{"rules_read": true, "own_work": true, "no_confidential": true, "live_call": true, "time_ok": true}'::jsonb $$;
-- start and submit an assessment as u; returns the assignment
create or replace function pg_temp.take(u text, code text) returns uuid language plpgsql as $$
declare a uuid;
begin
  perform pg_temp.as_user(u);
  a := app.start_assessment(code, pg_temp.pf(), 'Careful analyst', array['https://example.com/me'], 10);
  perform app.submit_assessment_checked(a, '{"p1": "1. Row 4 double counts the refunds.", "p2": "My own task, with tests."}'::jsonb, array['https://example.com/me'],
    '{"own_work": true, "no_confidential": true}'::jsonb, '{"ok": true}'::jsonb);
  return a;
end $$;
-- every criterion of a's template at score n
create or replace function pg_temp.scores(a uuid, n numeric) returns jsonb language sql security definer as $$
  select jsonb_object_agg(c ->> 'id', n) from app.assessment_assignments x join app.assessment_templates t on t.id = x.template_id, jsonb_array_elements(t.rubric) c where x.id = a $$;
create or replace function pg_temp.grade(a uuid, n numeric) returns jsonb language plpgsql as $$
begin
  perform pg_temp.as_service();
  return app.record_assessment_grading(a, pg_temp.scores(a, n), array['d1', 'd2'], '[]'::jsonb, '{}'::jsonb, 'Solid work.', 'You found real problems and explained them.', 'high', 1, 'claude-test', '[]'::jsonb);
end $$;

reset role;
insert into app.profiles(id, full_name, email) values
  ('00000000-0000-0000-0000-0000000a2601', 'Grading Admin', 'gadmin@cupel.test'), ('00000000-0000-0000-0000-0000000c2601', 'Pass Candidate', 'pc@cupel.test'),
  ('00000000-0000-0000-0000-0000000c2602', 'Fail Candidate', 'fc@cupel.test'), ('00000000-0000-0000-0000-0000000c2603', 'Hand Candidate', 'hc@cupel.test');
insert into app.platform_roles(user_id, role) values ('00000000-0000-0000-0000-0000000a2601', 'admin');
create temp table v26(k text primary key, a uuid);
grant all on v26 to authenticated, service_role;
insert into v26 values ('pass', pg_temp.take('00000000-0000-0000-0000-0000000c2601', 'data-analysis'));
insert into v26 values ('fail', pg_temp.take('00000000-0000-0000-0000-0000000c2602', 'finance-reasoning'));
insert into v26 values ('hand', pg_temp.take('00000000-0000-0000-0000-0000000c2603', 'edu-items'));
reset role;
update app.submissions set auto_state = 'skipped' where auto_state in ('queued', 'running', 'failed') and assignment_id not in (select a from v26);   -- earlier suites' leftovers

do $$ declare j jsonb; j2 jsonb; r jsonb; pa uuid := (select a from v26 where k = 'pass'); fa uuid := (select a from v26 where k = 'fail'); begin
  if not app.assessment_auto_on() then raise exception 'FAIL: automatic grading is on by default'; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000c2601');
  perform pg_temp.fails(format('select app.queue_assessment_grading(%L)', pa), 'permission');
  perform pg_temp.fails(format('select app.record_assessment_grading(%L, %L::jsonb, %L::text[], %L::jsonb, %L::jsonb, %L, %L, %L, 1, %L, %L::jsonb)',
    pa, '{}', '{}', '[]', '{}', 'x', 'x', 'high', 'm', '[]'), 'permission');
  perform pg_temp.as_service();
  if not app.queue_assessment_grading(pa) or not app.queue_assessment_grading(fa) then raise exception 'FAIL: submissions are queued'; end if;
  perform app.queue_assessment_grading(pa);
  j := app.next_assessment_grading(); j2 := app.next_assessment_grading();
  if (j ->> 'assignment_id')::uuid <> pa or (j2 ->> 'assignment_id')::uuid <> fa then raise exception 'FAIL: oldest first, each once: % %', j, j2; end if;
  if app.next_assessment_grading() is not null then raise exception 'FAIL: nothing else while both are being graded'; end if;
  perform pg_temp.fails(format('select app.record_assessment_grading(%L, %L::jsonb, %L::text[], %L::jsonb, %L::jsonb, %L, %L, %L, 1, %L, %L::jsonb)',
    pa, '{"c1": 3}', '{}', '[]', '{}', 'x', 'x', 'high', 'm', '[]'), 'missing');
  perform pg_temp.fails(format('select app.record_assessment_grading(%L, %L::jsonb, %L::text[], %L::jsonb, %L::jsonb, %L, %L, %L, 1, %L, %L::jsonb)',
    pa, pg_temp.scores(pa, 2.3), '{}', '[]', '{}', 'x', 'x', 'high', 'm', '[]'), 'halves');
  r := pg_temp.grade(pa, 3);
  if r ->> 'outcome' <> 'pass' or (r ->> 'score')::numeric <> 3 or r ->> 'passport' not like 'CP-%' then raise exception 'FAIL: a pass is decided and the passport issued at once: %', r; end if;
  perform app.finish_assessment_grading(pa, 'done');
  if pg_temp.v(format('select status from app.assessment_assignments where id = %L', pa)) <> 'decided'
     or pg_temp.v(format('select automatic::text || coalesce(decided_by::text, %L) from app.decisions where assignment_id = %L', 'none', pa)) <> 'truenone'
     or pg_temp.v(format('select status || level from app.passports where assignment_id = %L', pa)) <> 'activeverified' then raise exception 'FAIL: decided automatically, passport active'; end if;
  r := pg_temp.grade(fa, 2.5);
  if r ->> 'outcome' <> 'fail' or r ->> 'passport' is not null then raise exception 'FAIL: below the line fails, no passport: %', r; end if;
  if pg_temp.grade(fa, 4) ->> 'skipped' <> 'true' then raise exception 'FAIL: a decided assessment is not graded twice'; end if;
  raise notice 'PASS: submissions are queued and taken once; only the server records a grading; a pass decides and issues the passport at once, a fail does not';
end $$;

-- the candidate reads their own result and feedback; nobody else does
do $$ declare r jsonb; pa uuid := (select a from v26 where k = 'pass'); begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000c2601');
  r := app.my_assessment_result(pa);
  if r ->> 'outcome' <> 'pass' or r ->> 'feedback' not like 'You found real problems%' or r ->> 'passport' not like 'CP-%' or not (r ->> 'automatic')::boolean then raise exception 'FAIL: own result: %', r; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000c2602');
  if app.my_assessment_result(pa) is not null then raise exception 'FAIL: someone else cannot read it'; end if;
  perform pg_temp.fails('select app.admin_assessment_gradings()', 'administrator');
  perform pg_temp.fails(format('select app.overturn_assessment_grading(%L, %L, %L)', pa, 'fail', 'Not my decision to make here.'), 'administrator');
  raise notice 'PASS: the candidate reads their own result with feedback; others and non-admins cannot';
end $$;

-- the owner sees every grading and overturns within 14 days
do $$ declare g jsonb; r jsonb; pa uuid := (select a from v26 where k = 'pass'); fa uuid := (select a from v26 where k = 'fail'); begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2601');
  g := app.admin_assessment_gradings();
  if not (g ->> 'on')::boolean or g -> 'gradings' -> pa::text ->> 'outcome' <> 'pass' or not (g -> 'gradings' -> pa::text ->> 'can_overturn')::boolean then raise exception 'FAIL: the owner sees the grading: %', left(g::text, 300); end if;
  perform pg_temp.fails(format('select app.overturn_assessment_grading(%L, %L, %L)', pa, 'fail', 'short'), '15 characters');
  perform pg_temp.fails(format('select app.overturn_assessment_grading(%L, %L, %L)', pa, 'pass', 'It is already a pass, nothing to change.'), 'already');
  r := app.overturn_assessment_grading(pa, 'fail', 'Part 2 tests depend on the implementation, which the grading missed.');
  if pg_temp.v(format('select status from app.passports where assignment_id = %L', pa)) <> 'revoked'
     or pg_temp.v(format('select outcome from app.decisions where assignment_id = %L', pa)) <> 'fail' then raise exception 'FAIL: pass to fail revokes the passport'; end if;
  r := app.overturn_assessment_grading(pa, 'pass', 'On a second look the tests are behavioural after all.');
  if pg_temp.v(format('select status from app.passports where assignment_id = %L', pa)) <> 'active' then raise exception 'FAIL: back to a pass reactivates the passport'; end if;
  r := app.overturn_assessment_grading(fa, 'pass', 'The defect list is stronger than the grading credited.');
  if r ->> 'passport' not like 'CP-%' or pg_temp.v(format('select status from app.passports where assignment_id = %L', fa)) <> 'active' then raise exception 'FAIL: fail to pass issues a passport: %', r; end if;
  perform pg_temp.x(format('update app.assessment_gradings set graded_at = now() - interval ''15 days'' where assignment_id = %L', fa));
  perform pg_temp.fails(format('select app.overturn_assessment_grading(%L, %L, %L)', fa, 'fail', 'Too late to change this decision now.'), '14 days');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000c2601');
  if app.my_assessment_result(pa) ->> 'feedback' not like '%Cupel reviewed this decision%' then raise exception 'FAIL: the candidate is told why'; end if;
  raise notice 'PASS: the owner sees every grading and overturns within 14 days, with the passport following and the candidate told why';
end $$;

-- decided by hand meanwhile: it leaves the queue; the switch turns grading off
do $$ declare ha uuid := (select a from v26 where k = 'hand'); begin
  perform pg_temp.as_service();
  perform app.queue_assessment_grading(ha);
  perform pg_temp.x(format('insert into app.decisions(assignment_id, decided_by, outcome, weighted_score, agreement) values (%L, %L, %L, 2, %L)',
    ha, '00000000-0000-0000-0000-0000000a2601', 'fail', '{}'));
  perform pg_temp.as_service();
  if app.next_assessment_grading() is not null then raise exception 'FAIL: work decided by hand is not taken'; end if;
  if pg_temp.v(format('select auto_state from app.submissions where assignment_id = %L', ha)) <> 'skipped' then raise exception 'FAIL: it is marked skipped'; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000c2601');
  perform pg_temp.fails('select app.set_assessment_auto(false)', 'administrator');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2601');
  perform app.set_assessment_auto(false);
  if app.assessment_auto_on() then raise exception 'FAIL: the switch'; end if;
  perform app.set_assessment_auto(true);
  raise notice 'PASS: work decided by hand leaves the queue; only the owner switches automatic grading off and on';
end $$;

reset role;
do $$ begin raise notice 'ALL 2.6 TESTS PASSED'; end $$;
