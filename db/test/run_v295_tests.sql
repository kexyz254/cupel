-- Cupel 2.9.5 database checks: the plan is a ladder with caps; the budget keeps aside all an attempt in flight may still spend; attempts
-- start one at a time in the plan's order; a new round must fit in full; a new paid draft of Cupel's own is marked for the test, client work
-- and starters are not.
\set ON_ERROR_STOP 1
\set QUIET 1
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', json_build_object('sub', u)::text, false); execute 'set role authenticated'; end $$;
create or replace function pg_temp.task(code text) returns uuid language sql security definer as $$ select id from app.paid_tasks where code = $1 $$;
reset role;
update app.task_settings set difficulty_gate = true where id;
delete from app.difficulty_spend;
update app.difficulty_tests set status = 'done' where status = 'running';
insert into app.profiles(id, full_name, email) values ('00000000-0000-0000-0000-0000000a2951', 'Admin 2.9.5', 'admin295@cupel.test') on conflict do nothing;
insert into app.platform_roles(user_id, role) values ('00000000-0000-0000-0000-0000000a2951', 'admin') on conflict do nothing;

-- ===== the default plan is the ladder =====
do $$ declare m jsonb;
begin
  -- the 2.9.4 suite before this one sets its own models: check the column's default (what a fresh database and the migration give)
  execute 'select ' || (select column_default from information_schema.columns where table_schema = 'app' and table_name = 'task_settings' and column_name = 'difficulty_models') into m;
  if m -> 0 ->> 'model' <> 'claude-opus-5-5' or (m -> 0 ->> 'cap_cents')::int <> 300 or m -> 0 ->> 'effort' <> 'high' then raise exception 'FAIL: the ladder should start with the $3 Opus screen: %', m; end if;
  if m -> 1 ->> 'model' <> 'claude-fable-5-2' then raise exception 'FAIL: Fable should come second: %', m; end if;
  raise notice 'PASS: the default plan is a ladder: the cheap screen first, then Fable and GPT';
end $$;

-- ===== settings: caps and order are kept, bad values refused =====
do $$ declare s jsonb;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2951');
  perform app.set_difficulty_settings('{"attempts": 2, "attempt_cap_cents": 1200, "parallel": 1, "models": [{"provider": "anthropic", "model": "claude-opus-5-5", "effort": "high", "cap_cents": 300}, {"provider": "anthropic", "model": "claude-fable-5-2"}]}');
  s := app.difficulty_settings();
  if (s ->> 'attempt_cap_cents')::int <> 1200 or (s ->> 'round_cents')::int <> 1500 then raise exception 'FAIL: one round should be $3 + the $12 default cap = 1500: %', s; end if;
  if s -> 'plan' -> 1 ->> 'effort' <> 'max' or (s -> 'plan' -> 1 ->> 'cap_cents')::int <> 1200 then raise exception 'FAIL: a model without effort or cap takes the defaults: %', s -> 'plan'; end if;
  begin perform app.set_difficulty_settings('{"models": [{"provider": "anthropic", "model": "claude-fable-5-2", "cap_cents": 50}]}'); raise exception 'FAIL: a 50-cent cap was accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform app.set_difficulty_settings('{"models": [{"provider": "anthropic", "model": "claude-fable-5-2", "effort": "turbo"}]}'); raise exception 'FAIL: an unknown effort was accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  reset role;
  raise notice 'PASS: the settings keep each model''s effort and cap, fill in the defaults, and refuse a cap under $1 or an unknown effort';
end $$;

-- ===== start, order, one at a time, the reserve =====
do $$ declare tid uuid; tid2 uuid; r jsonb; left0 int; left1 int; n int;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2951');
  perform app.set_difficulty_settings('{"cap_cents": 10000}');
  tid := app.start_difficulty_test(pg_temp.task('S-0020'), array['anthropic']);
  tid2 := app.start_difficulty_test(pg_temp.task('S-0021'), array['anthropic']);
  reset role;
  if (select string_agg(model || ':' || seq || ':' || cap_cents || ':' || effort, ',' order by seq) from app.difficulty_runs where test_id = tid) <> 'claude-opus-5-5:1:300:high,claude-fable-5-2:2:1200:max' then
    raise exception 'FAIL: the runs should keep the plan''s order, caps and efforts: %', (select string_agg(model || ':' || seq || ':' || cap_cents || ':' || effort, ',' order by seq) from app.difficulty_runs where test_id = tid);
  end if;
  left0 := app.difficulty_left_cents();
  set role service_role;
  r := app.claim_difficulty_run(600);
  if r ->> 'model' <> 'claude-opus-5-5' or r ->> 'test_id' <> tid::text or (r ->> 'cap_cents')::int <> 300 then raise exception 'FAIL: the first claim should be the screen of the oldest test: %', left(r::text, 200); end if;
  if app.claim_difficulty_run(600) is not null then raise exception 'FAIL: a second attempt started while one is in flight (parallel 1)'; end if;
  left1 := app.difficulty_left_cents();
  if left0 - left1 <> 300 then raise exception 'FAIL: the reserve for the started screen should be its whole cap (300), was %', left0 - left1; end if;
  perform app.save_difficulty_step((r ->> 'id')::uuid, '{"phase": "poll"}', 0, 120, '{"turns": 1}', null);
  if app.difficulty_left_cents() <> left0 - 300 then raise exception 'FAIL: spending 120 of a 300 cap should leave the same total aside (120 spent + 180 reserved): % vs %', app.difficulty_left_cents(), left0 - 300; end if;
  perform app.finish_difficulty_run((r ->> 'id')::uuid, 'failed', '{"files": []}', '{"suggested_score": 1}', null, '{}', 10, null, null);
  r := app.claim_difficulty_run(600);
  if r ->> 'model' <> 'claude-fable-5-2' or r ->> 'test_id' <> tid::text then raise exception 'FAIL: after the screen failed, Fable of the same test should start: %', left(r::text, 200); end if;
  perform app.finish_difficulty_run((r ->> 'id')::uuid, 'solved', '{"files": []}', '{"suggested_score": 5}', null, '{}', 0, null, null);
  reset role;
  if (select verdict from app.difficulty_tests where id = tid) <> 'solved' then raise exception 'FAIL: a solve ends the test'; end if;
  update app.difficulty_tests set status = 'stopped' where id = tid2;
  update app.difficulty_runs set status = 'skipped', outcome = 'skipped' where test_id = tid2 and status in ('waiting', 'working');
  raise notice 'PASS: attempts start one at a time, oldest test first, in the plan''s order; the budget keeps aside each attempt''s whole cap';
end $$;

-- ===== a test that cannot pay for one round does not start; a round that cannot be paid for stops the test =====
do $$ declare tid uuid; r jsonb;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2951');
  perform app.set_difficulty_settings('{"cap_cents": 1000}');
  begin perform app.start_difficulty_test(pg_temp.task('S-0019'), array['anthropic']); raise exception 'FAIL: a test started without the budget for one round';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; if sqlerrm not like '%needed%' then raise exception 'FAIL: the message should say what is needed: %', sqlerrm; end if; end;
  reset role;
  delete from app.difficulty_spend;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2951');
  perform app.set_difficulty_settings('{"cap_cents": 2000}');
  tid := app.start_difficulty_test(pg_temp.task('S-0019'), array['anthropic']);
  reset role;
  insert into app.difficulty_spend(month, cents) values (app.difficulty_month(), 0) on conflict (month) do nothing;
  set role service_role;
  r := app.claim_difficulty_run(600); perform app.finish_difficulty_run((r ->> 'id')::uuid, 'failed', null, null, null, '{}', 300, null, null);
  r := app.claim_difficulty_run(600); perform app.finish_difficulty_run((r ->> 'id')::uuid, 'no_answer', null, null, null, '{no_answer,attempt_budget}', 1200, null, null);
  reset role;
  if (select status || '|' || verdict from app.difficulty_tests where id = tid) <> 'stopped|inconclusive' or (select note from app.difficulty_tests where id = tid) not like '%cannot pay for round 2%' then
    raise exception 'FAIL: with $5 left a $15 round should not start: %', (select status || '|' || verdict || '|' || note from app.difficulty_tests where id = tid);
  end if;
  if (select count(*) from app.difficulty_runs where test_id = tid and round = 2) <> 0 then raise exception 'FAIL: no attempt of round 2 should exist'; end if;
  raise notice 'PASS: a test needs the budget for a whole round to start, and stops before a round it cannot pay for';
end $$;

-- ===== paid work is marked for the test =====
do $$ declare d text; nid uuid;
begin
  select domain_id into d from app.paid_tasks where code = 'S-0019';
  insert into app.paid_tasks(code, domain_id, title, summary, instructions, deliverable, kind, pay_cents, level) values ('T-9951', d, 'A paid draft', 'A paid draft for the test.', 'Instructions long enough for the check.', 'One file with the answer.', 'practice', 5000, 'advanced') returning id into nid;
  if not (select difficulty_required from app.paid_tasks where id = nid) then raise exception 'FAIL: a new paid draft of Cupel''s own should be marked for the test'; end if;
  begin update app.paid_tasks set status = 'open' where id = nid; raise exception 'FAIL: an untested paid draft opened'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  insert into app.paid_tasks(code, domain_id, title, summary, instructions, deliverable, kind, pay_cents, level) values ('S-9951', d, 'A starter', 'A starter for the test.', 'Instructions long enough for the check.', 'One file with the answer.', 'starter', 0, 'standard') returning id into nid;
  if (select difficulty_required from app.paid_tasks where id = nid) then raise exception 'FAIL: a starter should not be marked by default'; end if;
  delete from app.paid_tasks where code in ('T-9951', 'S-9951');
  raise notice 'PASS: a new paid draft of Cupel''s own is marked for the test; a starter is not; an untested paid draft cannot open';
end $$;
reset role;
delete from app.difficulty_spend;
update app.task_settings set difficulty_cap_cents = 10000, difficulty_attempts = 3, difficulty_attempt_cap_cents = 1500 where id;
do $$ begin raise notice 'ALL 2.9.5 DATABASE TESTS PASSED'; end $$;
