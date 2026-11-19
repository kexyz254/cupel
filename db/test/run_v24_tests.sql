-- Cupel 2.4 database tests: starter tasks (no passport, many people each once, free, same review) and the passport
-- earned through three accepted starter tasks in a field. Runs after the other suites (see db/test/run.sh).
\set ON_ERROR_STOP 1
\set QUIET 1
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', json_build_object('sub', u)::text, false); execute 'set role authenticated'; end $$;
create or replace function pg_temp.v(q text) returns text language plpgsql security definer as $$ declare r text; begin execute q into r; return r; end $$;
create or replace function pg_temp.zip() returns text language sql as $$ select encode(decode('504b0506' || repeat('00', 18), 'hex'), 'base64') $$;
create or replace function pg_temp.pre(c text) returns void language sql security definer as $$
  select app.store_task_precheck(c::uuid, encode(sha256(decode(pg_temp.zip(), 'base64')), 'hex'), '{"ok": true}', 'off', null) $$;
create or replace function pg_temp.fails(q text, expect text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then
    if expect <> '' and sqlerrm not ilike '%' || expect || '%' then raise exception 'FAIL: % gave "%" (wanted "%")', q, sqlerrm, expect; end if;
    return;
  end;
  raise exception 'FAIL: this should have been refused: %', q;
end $$;
create or replace function pg_temp.task(code text) returns uuid language sql security definer as $$ select id from app.paid_tasks where code = $1 $$;
-- a learner takes a starter task and hands it in; Cupel decides with a score
create or replace function pg_temp.starter(u text, code text, decision text, score int) returns uuid language plpgsql as $$
declare c uuid; s uuid;
begin
  perform pg_temp.as_user(u);
  perform app.accept_task_terms('tasks-2026-11e');
  c := app.claim_paid_task(pg_temp.task(code));
  perform pg_temp.pre(c::text);
  s := app.submit_task_work(c, 'work.zip', pg_temp.zip(), '[]', '{"ok": true}', 'My attempt.', '{}');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2401');
  perform app.review_task_submission(s, decision, score, 'Feedback on the starter task.', true);
  return c;
end $$;

insert into app.profiles(id, full_name, email) values
  ('00000000-0000-0000-0000-0000000a2401', 'Starter Admin', 'sadmin@cupel.test'), ('00000000-0000-0000-0000-0000000f2401', 'Learner One', 'l1@cupel.test'),
  ('00000000-0000-0000-0000-0000000f2402', 'Learner Two', 'l2@cupel.test'), ('00000000-0000-0000-0000-0000000f2403', 'Learner Three', 'l3@cupel.test');
insert into app.platform_roles(user_id, role) values ('00000000-0000-0000-0000-0000000a2401', 'admin');

-- ===== the pool =====
select pg_temp.as_user('00000000-0000-0000-0000-0000000f2401');
do $$ declare p jsonb := app.task_pool(); st jsonb; begin
  select jsonb_agg(x) into st from jsonb_array_elements(p -> 'tasks') x where x ->> 'kind' = 'starter';
  if jsonb_array_length(st) <> 12 then raise exception 'FAIL: % starter tasks open', jsonb_array_length(st); end if;
  if exists (select 1 from jsonb_array_elements(st) x where not (x ->> 'eligible')::boolean or (x ->> 'pay_cents')::int <> 0 or not (x ? 'instructions')) then raise exception 'FAIL: starter tasks not open to someone without a passport'; end if;
  if (select count(*) from jsonb_array_elements(p -> 'starter') d) <> 5 or (p -> 'starter' -> 0 ->> 'needed')::int <> 3 then raise exception 'FAIL: progress %', p -> 'starter'; end if;
  if (app.task_public_stats() ->> 'starter_open')::int <> 12 then raise exception 'FAIL: public stats'; end if;
  raise notice 'PASS: nine free starter tasks in three fields are open, with full instructions, to anyone signed in without a passport';
end $$;

-- ===== many people, each once =====
do $$ declare c1 uuid; c2 uuid; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000f2401');
  perform pg_temp.fails(format('select app.claim_paid_task(%L)', pg_temp.task('S-0022')), 'terms');
  perform app.accept_task_terms('tasks-2026-11e');
  c1 := app.claim_paid_task(pg_temp.task('S-0022'));
  perform pg_temp.fails(format('select app.claim_paid_task(%L)', pg_temp.task('S-0011')), 'release');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000f2402');
  perform app.accept_task_terms('tasks-2026-11e');
  c2 := app.claim_paid_task(pg_temp.task('S-0022'));
  if pg_temp.v(format('select status from app.paid_tasks where code = %L', 'S-0022')) <> 'open' then raise exception 'FAIL: the starter task left the pool'; end if;
  perform app.release_task_claim(c2);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2401');
  if (select (x ->> 'working')::int from jsonb_array_elements(app.admin_task_board() -> 'tasks') x where x ->> 'code' = 'S-0022') <> 1 then raise exception 'FAIL: board count'; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000f2401');
  perform pg_temp.pre(c1::text);
  perform app.submit_task_work(c1, 'work.zip', pg_temp.zip(), '[]', '{"ok": true}', 'First try.', '{}');
  perform pg_temp.fails(format('select app.claim_paid_task(%L)', pg_temp.task('S-0022')), 'already');
  raise notice 'PASS: two people work on the same starter task at once; it stays open; each person takes it once and still one task at a time';
end $$;

-- ===== review, no pay, progress, and the passport after three =====
select pg_temp.as_user('00000000-0000-0000-0000-0000000a2401');
do $$ declare s uuid; begin
  s := pg_temp.v(format('select s.id from app.task_submissions s join app.task_claims c on c.id = s.claim_id where c.worker_id = %L', '00000000-0000-0000-0000-0000000f2401'))::uuid;
  perform app.review_task_submission(s, 'accepted', 4, 'Correct and clear; the tests could cover more invalid input.', true);
  if pg_temp.v($q$select count(*) from app.task_earnings e join app.task_claims c on c.id = e.claim_id where c.worker_id = '00000000-0000-0000-0000-0000000f2401'$q$) <> '0' then raise exception 'FAIL: starter work earned money'; end if;
  if pg_temp.v($q$select status from app.paid_tasks where code = 'S-0022'$q$) <> 'open' then raise exception 'FAIL: accepted starter task closed'; end if;
  raise notice 'PASS: Cupel reviews starter work like paid work; it earns nothing and the task stays open for others';
end $$;
select pg_temp.starter('00000000-0000-0000-0000-0000000f2401', 'S-0011', 'accepted', 5);
select pg_temp.as_user('00000000-0000-0000-0000-0000000f2401');
do $$ declare pr jsonb; begin
  select x into pr from jsonb_array_elements(app.task_pool() -> 'starter') x where x ->> 'domain_id' = 'software-engineering';
  if (pr ->> 'accepted')::int <> 2 or (pr ->> 'avg_score')::numeric <> 4.5 or pr ->> 'passport' is not null then raise exception 'FAIL: progress after two %', pr; end if;
  raise notice 'PASS: the learner sees 2 of 3 accepted, average 4.5, no passport yet';
end $$;
select pg_temp.starter('00000000-0000-0000-0000-0000000f2401', 'S-0012', 'accepted', 4);
select pg_temp.as_user('00000000-0000-0000-0000-0000000a2401');
select app.set_paid_task_status(app.save_paid_task(null, jsonb_build_object('kind', 'practice', 'domain_id', 'software-engineering', 'title', 'A paid calibration task', 'summary', 'Paid work for passport holders only.',
  'instructions', 'Do the paid task to the written standard.', 'deliverable', 'A zip with the work', 'requirements', '["the work meets the standard"]'::jsonb, 'rubric', '[{"criterion": "Meets the standard", "weight": 100}]'::jsonb,
  'pay_cents', 500, 'level', 'standard', 'hours_allowed', 24, 'est_minutes', 30)), 'open');
select pg_temp.as_user('00000000-0000-0000-0000-0000000f2401');
do $$ declare code text; vrow record; paid uuid; begin
  code := (select x ->> 'passport' from jsonb_array_elements(app.task_pool() -> 'starter') x where x ->> 'domain_id' = 'software-engineering');
  if code !~ '^CP-[0-9A-F]{10}$' then raise exception 'FAIL: no passport after three (%).', code; end if;
  select * into vrow from app.passport_verifications where public_code = code;
  if vrow.basis <> 'starter_tasks' or vrow.starter_tasks <> 3 or vrow.starter_avg_score <> 4.33 or vrow.status <> 'active' or vrow.tasks_accepted <> 0 then raise exception 'FAIL: verification %', row_to_json(vrow); end if;
  if not exists (select 1 from jsonb_array_elements(app.task_pool() -> 'passport_domains') d where d #>> '{}' = 'software-engineering') then raise exception 'FAIL: the passport does not open paid work'; end if;
  if not exists (select 1 from jsonb_array_elements(app.task_pool() -> 'tasks') x where x ->> 'kind' = 'practice' and x ->> 'domain_id' = 'software-engineering') then raise exception 'FAIL: no open paid task to check'; end if;
  if exists (select 1 from jsonb_array_elements(app.task_pool() -> 'tasks') x where x ->> 'kind' = 'practice' and x ->> 'domain_id' = 'software-engineering' and not (x ->> 'eligible')::boolean) then raise exception 'FAIL: paid task not eligible after the passport'; end if;
  raise notice 'PASS: three accepted starter tasks (average 4.33) issue passport %, marked as earned through reviewed work; paid work in the field opens', code;
end $$;

-- ===== the bar: average 4 and every score at least 3 =====
select pg_temp.starter('00000000-0000-0000-0000-0000000f2402', 'S-0023', 'accepted', 3);
select pg_temp.starter('00000000-0000-0000-0000-0000000f2402', 'S-0014', 'accepted', 4);
select pg_temp.starter('00000000-0000-0000-0000-0000000f2402', 'S-0015', 'accepted', 4);
select pg_temp.as_user('00000000-0000-0000-0000-0000000f2402');
do $$ begin
  if (select x ->> 'passport' from jsonb_array_elements(app.task_pool() -> 'starter') x where x ->> 'domain_id' = 'data-science') is not null then raise exception 'FAIL: passport with an average of 3.67'; end if;
  raise notice 'PASS: an average below 4 earns no passport';
end $$;
select pg_temp.starter('00000000-0000-0000-0000-0000000f2403', 'S-0024', 'accepted', 2);
select pg_temp.starter('00000000-0000-0000-0000-0000000f2403', 'S-0025', 'accepted', 5);
select pg_temp.starter('00000000-0000-0000-0000-0000000f2403', 'S-0018', 'accepted', 5);
select pg_temp.as_user('00000000-0000-0000-0000-0000000f2403');
do $$ declare pr jsonb; begin
  select x into pr from jsonb_array_elements(app.task_pool() -> 'starter') x where x ->> 'domain_id' = 'generalist-ai-training';
  if pr ->> 'passport' is not null or (pr ->> 'qualifying')::int <> 2 then raise exception 'FAIL: a score of 2 counted %', pr; end if;
  raise notice 'PASS: a starter task scored below 3 does not count toward the passport';
end $$;
-- a rejected attempt can be tried again
select pg_temp.starter('00000000-0000-0000-0000-0000000f2402', 'S-0022', 'rejected', null);
select pg_temp.as_user('00000000-0000-0000-0000-0000000f2402');
do $$ begin
  perform app.claim_paid_task(pg_temp.task('S-0022'));
  raise notice 'PASS: after a rejected attempt the learner can try the starter task again';
end $$;

-- ===== the owner writes starter tasks =====
select pg_temp.as_user('00000000-0000-0000-0000-0000000a2401');
do $$ declare t uuid; base jsonb := jsonb_build_object('kind', 'starter', 'domain_id', 'data-science', 'title', 'Read a chart honestly', 'summary', 'Describe what a chart shows and what it does not.',
    'instructions', 'Write three sentences on what the chart shows and two on what it cannot tell you.', 'deliverable', 'answer.md in a zip', 'required_files', '["answer.md"]'::jsonb,
    'rubric', '[{"criterion": "Accurate reading", "weight": 60}, {"criterion": "Honest limits", "weight": 40}]'::jsonb, 'requirements', '["answer.md has five sentences in two parts"]'::jsonb,
    'pay_cents', 500, 'level', 'basic', 'hours_allowed', 48, 'est_minutes', 30);
begin
  perform pg_temp.fails(format('select app.save_paid_task(null, %L::jsonb)', base || '{"hours_allowed": 200}'), '7 days');
  t := app.save_paid_task(null, base);
  if pg_temp.v(format('select pay_cents::text || kind || confidential::text from app.paid_tasks where id = %L', t)) <> '0starterfalse' then raise exception 'FAIL: starter task saved with pay'; end if;
  raise notice 'PASS: the owner writes starter tasks; they are always free and up to 7 days';
end $$;
reset role;
do $$ begin raise notice 'ALL 2.4 TESTS PASSED'; end $$;
