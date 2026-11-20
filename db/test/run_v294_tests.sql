-- Cupel 2.9.4 database checks: the difficulty test's tables are closed to signed-in users; the worker's functions are the service's only;
-- only an administrator starts, reads, settles or stops a test; a task marked for the test cannot open until it resists (or a reason is
-- recorded), on insert and on update; spending is counted per month.
\set ON_ERROR_STOP 1
\set QUIET 1
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', json_build_object('sub', u)::text, false); execute 'set role authenticated'; end $$;
create or replace function pg_temp.task(code text) returns uuid language sql security definer as $$ select id from app.paid_tasks where code = $1 $$;
reset role;
update app.task_settings set difficulty_gate = true where id;   -- 2.9.5: run.sh switches it off for the older suites
insert into app.profiles(id, full_name, email) values
  ('00000000-0000-0000-0000-0000000a2941', 'Admin 2.9.4', 'admin294@cupel.test'), ('00000000-0000-0000-0000-0000000f2941', 'Expert 2.9.4', 'ex294@cupel.test')
on conflict do nothing;
insert into app.platform_roles(user_id, role) values ('00000000-0000-0000-0000-0000000a2941', 'admin') on conflict do nothing;

-- ===== closed tables and service-only functions =====
do $$ begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2941');
  begin perform count(*) from app.difficulty_runs; raise exception 'FAIL: a signed-in user read difficulty_runs'; exception when insufficient_privilege then null; end;
  begin perform count(*) from app.difficulty_tests; raise exception 'FAIL: a signed-in user read difficulty_tests'; exception when insufficient_privilege then null; end;
  begin perform app.claim_difficulty_run(60); raise exception 'FAIL: a signed-in user claimed an attempt'; exception when insufficient_privilege then null; end;
  begin perform app.save_difficulty_step(gen_random_uuid(), '{}', 0, 0, null, null); raise exception 'FAIL: a signed-in user saved a step'; exception when insufficient_privilege then null; end;
  begin perform app.finish_difficulty_run(gen_random_uuid(), 'solved', null, null, null, '{}', 0, null, null); raise exception 'FAIL: a signed-in user finished an attempt'; exception when insufficient_privilege then null; end;
  reset role;
  raise notice 'PASS: the difficulty tables are closed and the worker''s functions are the service''s only, even for an administrator''s session';
end $$;

do $$ begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000f2941');
  begin perform app.start_difficulty_test(pg_temp.task('S-0020'), array['anthropic']); raise exception 'FAIL: an expert started a test'; exception when raise_exception then
    if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform app.admin_difficulty(); raise exception 'FAIL: an expert read the overview'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform app.set_difficulty_settings('{"cap_cents": 999999}'); raise exception 'FAIL: an expert changed the cap'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform app.set_difficulty_override(pg_temp.task('S-0020'), 'Because I say so, really.'); raise exception 'FAIL: an expert recorded an override'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  reset role;
  raise notice 'PASS: only an administrator starts a test, reads it or changes its settings and gate';
end $$;

-- ===== a test end to end in SQL: start, claim, steps, finish, verdict, spending =====
do $$ declare tid uuid; r jsonb; r2 jsonb; n int;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2941');
  perform app.set_difficulty_settings('{"attempts": 1, "models": [{"provider": "anthropic", "model": "claude-fable-5-2"}, {"provider": "openai", "model": "gpt-6.2-astra"}]}');
  tid := app.start_difficulty_test(pg_temp.task('S-0020'), array['anthropic']);
  reset role;
  if (select count(*) from app.difficulty_runs where test_id = tid) <> 1 then raise exception 'FAIL: without an OpenAI key only Claude should be planned'; end if;
  set role service_role;
  r := app.claim_difficulty_run(600);
  if r is null or r ->> 'test_id' <> tid::text or r -> 'starter' ->> 'b64' is null or r::text like '%"solution"%' then raise exception 'FAIL: the claim should carry the task and its starter file, never the solution: %', left(r::text, 200); end if;
  if app.claim_difficulty_run(600) is not null then raise exception 'FAIL: a leased attempt was claimed twice'; end if;
  perform app.save_difficulty_step((r ->> 'id')::uuid, '{"phase": "poll"}', 0, 37, '{"turns": 1}', null);
  r2 := app.claim_difficulty_run(600);
  if r2 ->> 'status' <> 'working' or jsonb_typeof(r2 -> 'starter') <> 'null' then raise exception 'FAIL: after the first step the attempt is working and the starter is not sent again'; end if;
  perform app.finish_difficulty_run((r ->> 'id')::uuid, 'failed', '{"files": []}', '{"suggested_score": 2}', '{"found": 0, "total": 8}', '{}', 12, null, null);
  reset role;
  if (select verdict || '|' || cost_cents from app.difficulty_tests where id = tid) <> 'resisted|49' then raise exception 'FAIL: one failed attempt of one planned should resist, costing 49: %', (select verdict || '|' || cost_cents from app.difficulty_tests where id = tid); end if;
  if app.difficulty_spent_cents() <> 49 then raise exception 'FAIL: the month should have 49 cents spent'; end if;
  raise notice 'PASS: a test runs through claim, steps and finish to a verdict; the claim never carries the solution; spending is counted per month';
end $$;

-- ===== the gate, on update and on insert =====
do $$ declare t uuid := pg_temp.task('C-0006');
begin
  update app.paid_tasks set difficulty_required = true, status = 'draft' where id = t;
  begin update app.paid_tasks set status = 'open' where id = t; raise exception 'FAIL: an untested task opened'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin
    insert into app.paid_tasks(code, domain_id, title, summary, instructions, deliverable, kind, pay_cents, level, status, difficulty_required)
    select 'C-9941', domain_id, title, summary, instructions, deliverable, kind, pay_cents, level, 'open', true from app.paid_tasks where id = t;
    raise exception 'FAIL: an untested task was inserted open';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  update app.paid_tasks set difficulty_override = 'Opened for a pilot before testing.' where id = t;
  update app.paid_tasks set status = 'open' where id = t;
  update app.paid_tasks set difficulty_override = null, status = 'closed' where id = t;
  update app.paid_tasks set difficulty_required = false, status = 'draft' where id = t;
  raise notice 'PASS: a task marked for the test cannot open untested, on update or insert, unless a reason is recorded';
end $$;
reset role;
delete from app.difficulty_spend;
do $$ begin raise notice 'ALL 2.9.4 DATABASE TESTS PASSED'; end $$;
