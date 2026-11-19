-- Cupel 2.5.2 database tests: the AI-use policy. Client work is read by an AI service only when an owner of the business
-- allows AI checks on the order (off by default); the expert's hand-in confirmation is recorded; new terms versions.
-- Runs after the other suites (see db/test/run.sh) and uses the businesses the 2.3 tests created.
\set ON_ERROR_STOP 1
\set QUIET 1
create or replace function pg_temp.act(u text) returns void language plpgsql as $$
begin perform set_config('request.jwt.claims', json_build_object('sub', u)::text, false); end $$;
create or replace function pg_temp.fails(q text, expect text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then
    if expect <> '' and sqlerrm not ilike '%' || expect || '%' then raise exception 'FAIL: % gave "%" (wanted "%")', q, sqlerrm, expect; end if;
    return;
  end;
  raise exception 'FAIL: this should have been refused: %', q;
end $$;
reset role;

do $$ begin
  if (select terms_version from app.task_settings where id) <> 'tasks-2026-11e' then raise exception 'FAIL: expert terms at tasks-2026-11e'; end if;
  if (select business_terms_version from app.task_settings where id) <> 'business-2026-11c' then raise exception 'FAIL: business terms at business-2026-11c'; end if;
  raise notice 'PASS: the expert and business terms moved to new versions';
end $$;

-- the order and client task used below: open work of the 2.3 test business (owner b2301, member b2302)
create temp table v252(o uuid, t uuid);
grant all on v252 to authenticated;
insert into v252 select o.id, t.id from app.paid_tasks t join app.projects o on o.id = t.project_id
  where t.kind = 'project' and o.org_id = (select org_id from app.org_members where user_id = '00000000-0000-0000-0000-0000000b2301' limit 1) and o.status <> 'closed'
  order by o.created_at limit 1;

do $$ begin
  if (select count(*) from v252) <> 1 then raise exception 'FAIL: test fixture (an open client task)'; end if;
  if exists (select 1 from app.projects where kind in ('task', 'project') and ai_checks_ok) then raise exception 'FAIL: AI checks are off on every order by default'; end if;
  if exists (select 1 from app.paid_tasks where kind = 'project' and app.ai_allowed_for_task(id)) then raise exception 'FAIL: no client task may be read by AI by default'; end if;
  if exists (select 1 from app.paid_tasks where kind in ('starter', 'practice') and not app.ai_allowed_for_task(id)) then raise exception 'FAIL: Cupel''s own tasks keep their AI checks'; end if;
  if app.ai_allowed_for_task(gen_random_uuid()) then raise exception 'FAIL: an unknown task is not allowed'; end if;
  if exists (select 1 from app.task_submissions s join app.task_claims c on c.id = s.claim_id join app.paid_tasks t on t.id = c.task_id
             where t.kind = 'project' and app.ai_allowed_for_submission(s.id)) then raise exception 'FAIL: client submissions follow their task'; end if;
  raise notice 'PASS: AI checks are off for client work by default and on for Cupel''s own starter and calibration tasks';
end $$;

-- who may change it: an owner of that business only
select pg_temp.act('00000000-0000-0000-0000-0000000b2302'); set role authenticated;
select pg_temp.fails(format('select app.set_work_ai_checks(%L, true)', (select o from v252)), 'owner');
select pg_temp.act('00000000-0000-0000-0000-0000000b2303');
select pg_temp.fails(format('select app.set_work_ai_checks(%L, true)', (select o from v252)), 'not found');
select pg_temp.fails('select app.ai_allowed_for_task(gen_random_uuid())', 'permission');
select pg_temp.fails('select app.record_tools_declared(gen_random_uuid())', 'permission');
select pg_temp.act('00000000-0000-0000-0000-0000000b2301');
select app.set_work_ai_checks((select o from v252), true);
select app.set_work_ai_checks((select o from v252), true);   -- no change, no second log line
reset role;
do $$ declare b jsonb; begin
  if not app.ai_allowed_for_task((select t from v252)) then raise exception 'FAIL: allowed after the owner said yes'; end if;
  if (select count(*) from app.work_events where order_id = (select o from v252) and kind = 'ai_checks_on') <> 1 then raise exception 'FAIL: one log line for the change'; end if;
  if (select ai_checks_set_by from app.projects where id = (select o from v252)) <> '00000000-0000-0000-0000-0000000b2301' then raise exception 'FAIL: who allowed it is recorded'; end if;
  if not (app.work_order_json((select p from app.projects p where id = (select o from v252)), false) ->> 'ai_checks_ok')::boolean then raise exception 'FAIL: the order shows the setting'; end if;
  raise notice 'PASS: only an owner of the business can allow AI checks; the change is logged and shown on the order';
end $$;

select pg_temp.act('00000000-0000-0000-0000-0000000b2301'); set role authenticated;
select app.set_work_ai_checks((select o from v252), false);
reset role;
do $$ begin
  if app.ai_allowed_for_task((select t from v252)) then raise exception 'FAIL: off again'; end if;
  if (select count(*) from app.work_events where order_id = (select o from v252) and kind = 'ai_checks_off') <> 1 then raise exception 'FAIL: switching off is logged'; end if;
  raise notice 'PASS: an owner can switch AI checks off again';
end $$;

-- a closed order cannot change
do $$ declare c uuid; begin
  select id into c from app.projects where kind in ('task', 'project') and status = 'closed'
    and org_id = (select org_id from app.org_members where user_id = '00000000-0000-0000-0000-0000000b2301' limit 1) limit 1;
  if c is null then raise notice 'PASS: (no closed order to try)'; return; end if;
  perform set_config('t.closed', c::text, false);
end $$;
select pg_temp.act('00000000-0000-0000-0000-0000000b2301'); set role authenticated;
select case when current_setting('t.closed', true) is null or current_setting('t.closed', true) = '' then null
  else pg_temp.fails(format('select app.set_work_ai_checks(%L, true)', current_setting('t.closed')), 'closed') end;
reset role;

-- the hand-in confirmation is recorded once
do $$ declare s uuid; t1 timestamptz; begin
  select id into s from app.task_submissions order by submitted_at desc limit 1;
  perform app.record_tools_declared(s); select tools_declared_at into t1 from app.task_submissions where id = s;
  if t1 is null then raise exception 'FAIL: the confirmation is recorded'; end if;
  perform pg_sleep(0.01); perform app.record_tools_declared(s);
  if (select tools_declared_at from app.task_submissions where id = s) <> t1 then raise exception 'FAIL: recorded once'; end if;
  raise notice 'PASS: the expert''s AI-use policy confirmation is recorded on the submission';
end $$;

do $$ begin raise notice 'ALL 2.5.2 TESTS PASSED'; end $$;
