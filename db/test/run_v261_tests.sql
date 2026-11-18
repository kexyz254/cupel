-- Cupel 2.6.1 database tests: the Lead of Cupel. The server locks the Lead on the first sign-in from the lead address and the Lead then
-- holds every role; a later sign-in from another "lead" address changes nothing; nobody, the Lead included, removes a role from the
-- Lead, even by deleting rows; only the Lead makes or removes administrators; the lead role is never granted; every task is open to
-- the Lead with no passport. Runs last (see run.sh): the earlier suites run without a Lead.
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
create or replace function pg_temp.roles(u text) returns text language sql security definer as $$
  select coalesce(string_agg(role, ',' order by role), '') from app.platform_roles where user_id = u::uuid $$;

-- the lock
do $$ begin
  reset role;
  if app.lead_id() is not null then raise exception 'FAIL: the earlier suites ran without a Lead'; end if;
  perform pg_temp.as_service();
  perform app.ensure_profile('00000000-0000-0000-0000-00000000e261', 'Lead Person', 'lead@cupel.test', true, true);
  if pg_temp.roles('00000000-0000-0000-0000-00000000e261') <> 'admin,lead,reviewer' then raise exception 'FAIL: the Lead holds every role: %', pg_temp.roles('00000000-0000-0000-0000-00000000e261'); end if;
  perform app.ensure_profile('00000000-0000-0000-0000-00000000e262', 'Second Lead', 'other@cupel.test', false, true);
  if pg_temp.roles('00000000-0000-0000-0000-00000000e262') <> '' then raise exception 'FAIL: a second lead address gets nothing once the Lead is locked'; end if;
  if pg_temp.v('select count(*) from app.audit_log where action = ''role.lead_locked''') <> '1' then raise exception 'FAIL: the lock is logged once'; end if;
  perform app.ensure_profile('00000000-0000-0000-0000-00000000e263', 'Other Admin', 'admin2@cupel.test', true, false);
  perform pg_temp.fails('insert into app.platform_roles(user_id, role) values (''00000000-0000-0000-0000-00000000e263'', ''lead'')', '');
  reset role;
  perform pg_temp.fails('insert into app.platform_roles(user_id, role) values (''00000000-0000-0000-0000-00000000e263'', ''lead'')', 'platform_roles_one_lead');
  raise notice 'PASS: the Lead is locked on the first sign-in from the lead address, holds every role, and there is only ever one';
end $$;

-- nobody takes a role from the Lead; only the Lead makes or removes administrators
do $$ begin
  perform pg_temp.as_user('00000000-0000-0000-0000-00000000e263');
  if not app.is_admin() or app.is_lead() then raise exception 'FAIL: the other administrator is an administrator, not the Lead'; end if;
  perform pg_temp.fails('select app.revoke_role(''00000000-0000-0000-0000-00000000e261'', ''admin'')', 'keeps every role');
  perform pg_temp.fails('select app.revoke_role(''00000000-0000-0000-0000-00000000e261'', ''reviewer'')', 'keeps every role');
  perform pg_temp.fails('select app.grant_role(''00000000-0000-0000-0000-00000000e262'', ''admin'')', 'only the Lead');
  perform pg_temp.fails('select app.grant_role(''00000000-0000-0000-0000-00000000e263'', ''lead'')', 'unknown role');
  perform app.grant_role('00000000-0000-0000-0000-00000000e262', 'reviewer');
  perform pg_temp.as_user('00000000-0000-0000-0000-00000000e261');
  if not app.is_lead() then raise exception 'FAIL: is_lead'; end if;
  perform pg_temp.fails('select app.revoke_role(''00000000-0000-0000-0000-00000000e261'', ''reviewer'')', 'keeps every role');
  perform app.grant_role('00000000-0000-0000-0000-00000000e262', 'admin');
  perform app.revoke_role('00000000-0000-0000-0000-00000000e262', 'admin');
  perform app.revoke_role('00000000-0000-0000-0000-00000000e263', 'admin');
  if pg_temp.roles('00000000-0000-0000-0000-00000000e263') <> '' then raise exception 'FAIL: the Lead removed an administrator'; end if;
  reset role;
  perform pg_temp.fails('delete from app.platform_roles where user_id = ''00000000-0000-0000-0000-00000000e261'' and role = ''admin''', 'keeps every role');
  perform pg_temp.fails('delete from app.profiles where id = ''00000000-0000-0000-0000-00000000e261''', 'keeps every role');
  perform pg_temp.fails('update app.platform_roles set role = ''reviewer'' where role = ''lead''', 'keeps every role');
  perform pg_temp.as_service();
  perform app.ensure_profile('00000000-0000-0000-0000-00000000e261', 'Lead Person', 'lead@cupel.test', false, false);
  if pg_temp.roles('00000000-0000-0000-0000-00000000e261') <> 'admin,lead,reviewer' then raise exception 'FAIL: the Lead keeps every role on later sign-ins'; end if;
  raise notice 'PASS: nobody removes a role from the Lead, even directly; only the Lead makes or removes administrators; the lead role is never granted';
end $$;

-- every task is open to the Lead with no passport
do $$ declare t uuid; begin
  reset role;
  select id into t from app.paid_tasks where kind <> 'starter' order by created_at limit 1;
  if t is null then raise exception 'FAIL: no paid task to test with'; end if;
  if pg_temp.v('select count(*) from app.passports where expert_id = ''00000000-0000-0000-0000-00000000e261''') <> '0' then raise exception 'FAIL: the Lead holds no passport'; end if;
  if not app.task_eligible('00000000-0000-0000-0000-00000000e261', t) then raise exception 'FAIL: a paid task is open to the Lead'; end if;
  if app.task_eligible('00000000-0000-0000-0000-00000000e262', t) then raise exception 'FAIL: but not to someone without a passport'; end if;
  raise notice 'PASS: every task is open to the Lead with no passport, and still closed to people without one';
end $$;

reset role;
do $$ begin raise notice 'ALL 2.6.1 TESTS PASSED'; end $$;
