-- Cupel 2.7 database tests: Task Check. A visitor gets a few checks a day and the site a daily total; a built-in example's report is
-- made once and reused; the worker takes one check at a time; a report deletes what was pasted; failures are tried 3 times and then the
-- input is deleted too; old reports go after 24 hours (examples stay); only the server's service role touches checks; administrators see
-- counts and set the limits. Runs after 2.6.2 (its Lead is the administrator here).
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

do $$ declare a jsonb; b jsonb; j jsonb; i int; begin
  perform pg_temp.as_service();
  for i in 1..3 loop
    a := app.create_task_check(repeat('a', 64), 'coding', '{"statement": "Write a function that returns the median of a list."}', null, 'check-1');
    if (a ->> 'cached')::boolean then raise exception 'FAIL: a pasted item is never cached'; end if;
  end loop;
  if (a ->> 'left') <> '0' then raise exception 'FAIL: three checks leave none: %', a; end if;
  perform pg_temp.fails('select app.create_task_check(repeat(''a'', 64), ''coding'', ''{"statement": "x"}'', null, ''check-1'')', 'check limit');
  b := app.create_task_check(repeat('b', 64), 'eval', '{"statement": "What is 2 + 2? Expected answer: 4"}', null, 'check-1');
  if (b ->> 'left') <> '2' then raise exception 'FAIL: another visitor has their own allowance'; end if;
  perform pg_temp.x(format('update app.task_checks set created_at = now() + interval ''1 second'' where id = %L', b ->> 'id'));   -- one transaction here: give it a later time
  -- the worker: oldest first, one at a time, and the report deletes the input
  j := app.next_task_check();
  if (j ->> 'attempt') <> '1' or (j -> 'input' ->> 'statement') not like 'Write a function%' then raise exception 'FAIL: next check %', j; end if;
  perform app.finish_task_check((j ->> 'id')::uuid, '{"verdict": "fix_first", "headline": "h"}', null, 'm', '{"input_tokens": 10, "output_tokens": 5}');
  if pg_temp.v(format('select state || ''/'' || coalesce(input::text, ''gone'') from app.task_checks where id = %L', j ->> 'id')) <> 'done/gone' then raise exception 'FAIL: the report deletes the input'; end if;
  if (app.get_task_check((j ->> 'id')::uuid) -> 'result' ->> 'verdict') <> 'fix_first' then raise exception 'FAIL: the report is readable'; end if;
  if (app.get_task_check((b ->> 'id')::uuid) ->> 'ahead') <> '2' then raise exception 'FAIL: two checks are ahead of the last one: %', app.get_task_check((b ->> 'id')::uuid); end if;
  raise notice 'PASS: three free checks a visitor a day; the worker takes the oldest; a report deletes what was pasted';
end $$;

do $$ declare j jsonb; k jsonb; i int; begin
  perform pg_temp.as_service();
  -- failures are tried three times, then the input is deleted
  for i in 1..3 loop
    j := app.next_task_check();
    perform app.finish_task_check((j ->> 'id')::uuid, null, 'the task check service answered 529', null, null);
    if i < 3 then perform pg_temp.x(format('update app.task_checks set created_at = created_at - interval ''1 second'' where id <> %L', j ->> 'id')); end if;
    k := j;
    -- keep working on the same check: push the others later
    perform pg_temp.x(format('update app.task_checks set created_at = now() + interval ''1 minute'' where id <> %L and state = ''queued''', j ->> 'id'));
  end loop;
  if pg_temp.v(format('select state || ''/'' || attempts || ''/'' || coalesce(input::text, ''gone'') from app.task_checks where id = %L', k ->> 'id')) <> 'failed/3/gone' then
    raise exception 'FAIL: three failures: %', pg_temp.v(format('select state || ''/'' || attempts from app.task_checks where id = %L', k ->> 'id')); end if;
  -- examples: made once, then reused
  j := app.create_task_check(repeat('c', 64), 'coding', '{"statement": "Implement median(nums)."}', 'median-tests', 'check-1');
  k := app.create_task_check(repeat('d', 64), 'coding', '{"statement": "Implement median(nums)."}', 'median-tests', 'check-1');
  if (k ->> 'id') <> (j ->> 'id') or not (k ->> 'cached')::boolean then raise exception 'FAIL: an example being checked is shared'; end if;
  perform pg_temp.x(format('update app.task_checks set state = ''done'', result = ''{"verdict": "rework"}'', input = null, finished_at = now() where id = %L', j ->> 'id'));
  k := app.create_task_check(repeat('e', 64), 'coding', '{"statement": "Implement median(nums)."}', 'median-tests', 'check-1');
  if (k ->> 'id') <> (j ->> 'id') then raise exception 'FAIL: an example report is reused'; end if;
  k := app.create_task_check(repeat('e', 64), 'coding', '{"statement": "Implement median(nums)."}', 'median-tests', 'check-2');
  if (k ->> 'id') = (j ->> 'id') then raise exception 'FAIL: a new checker version checks the example again'; end if;
  -- housekeeping: reports go after 24 hours, examples stay, and nothing pasted outlives 2 hours
  perform pg_temp.x('update app.task_checks set created_at = now() - interval ''25 hours''');
  perform app.purge_task_checks();
  if pg_temp.v('select count(*) from app.task_checks where example is null') <> '0' then raise exception 'FAIL: old reports are deleted'; end if;
  if pg_temp.v('select count(*) from app.task_checks where example is not null') <> '2' then raise exception 'FAIL: example reports stay'; end if;
  if pg_temp.v('select count(*) from app.task_checks where input is not null') <> '0' then raise exception 'FAIL: nothing pasted outlives 2 hours'; end if;
  raise notice 'PASS: failures are tried three times; example reports are made once per checker version; old reports and inputs are cleared';
end $$;

do $$ begin
  -- the site's daily total, set by the owner; counts only for administrators; nobody else reaches the table
  perform pg_temp.as_user('00000000-0000-0000-0000-00000000e262');
  perform pg_temp.fails('select app.task_check_stats()', 'administrator');
  perform pg_temp.fails('select app.set_check_caps(1, 1)', 'administrator');
  perform pg_temp.fails('select app.create_task_check(repeat(''f'', 64), ''coding'', ''{}'', null, ''check-1'')', 'permission');
  perform pg_temp.fails('select count(*) from app.task_checks', 'permission');
  perform pg_temp.as_user('00000000-0000-0000-0000-00000000e261');
  perform app.set_check_caps(1, 3);
  if (app.task_check_stats() ->> 'daily_cap') <> '1' then raise exception 'FAIL: the owner sets the daily total'; end if;
  perform pg_temp.as_service();
  perform app.create_task_check(repeat('g', 64), 'rubric', '{"statement": "Grade the reply out of 100."}', null, 'check-1');
  perform pg_temp.fails('select app.create_task_check(repeat(''h'', 64), ''rubric'', ''{"statement": "x"}'', null, ''check-1'')', 'used up');
  perform pg_temp.as_user('00000000-0000-0000-0000-00000000e261');
  perform app.set_check_caps(60, 3);
  if (app.task_check_stats() ->> 'today') <> '1' then raise exception 'FAIL: stats count today''s checks: %', app.task_check_stats(); end if;
  raise notice 'PASS: the owner sets the daily total and sees counts; nobody else reaches checks';
end $$;

reset role;
do $$ begin raise notice 'ALL 2.7 TESTS PASSED'; end $$;
