-- Cupel 2.7.1 database tests: what a person knows best is kept on their own profile (one of eleven areas, or nothing); nobody sets it on
-- someone else's profile; administrators see who has not started anything, and nobody else can ask. Runs after 2.7 (its Lead is the
-- administrator here).
\set ON_ERROR_STOP 1
\set QUIET 1
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', json_build_object('sub', u)::text, false); execute 'set role authenticated'; end $$;
create or replace function pg_temp.fails(q text, expect text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then
    if expect <> '' and sqlerrm not ilike '%' || expect || '%' then raise exception 'FAIL: % gave "%" (wanted "%")', q, sqlerrm, expect; end if;
    return;
  end;
  raise exception 'FAIL: this should have been refused: %', q;
end $$;

reset role;
insert into app.profiles (id, full_name, email) values
  ('00000000-0000-0000-0000-0000000e2711', 'Wanjiku New', 'wanjiku271@cupel.test'),
  ('00000000-0000-0000-0000-0000000e2712', 'Otieno Other', 'otieno271@cupel.test') on conflict (id) do nothing;

do $$ declare n int; lead uuid; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000e2711');
  update app.profiles set background = 'law' where id = app.uid();
  if (select background from app.profiles where id = app.uid()) <> 'law' then raise exception 'FAIL: a person sets what they know best'; end if;
  perform pg_temp.fails('update app.profiles set background = ''astrology'' where id = app.uid()', 'profiles_background_check');
  update app.profiles set background = null where id = app.uid();
  update app.profiles set background = 'software' where id = app.uid();
  update app.profiles set background = 'law' where id = '00000000-0000-0000-0000-0000000e2712';
  reset role;
  if (select background from app.profiles where id = '00000000-0000-0000-0000-0000000e2712') is not null then raise exception 'FAIL: nobody sets it on someone else''s profile'; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000e2711');
  perform pg_temp.fails('select app.not_started(''00000000-0000-0000-0000-0000000e2712'')', 'administrator');
  reset role;
  select user_id into lead from app.platform_roles where role = 'lead' limit 1;
  perform pg_temp.as_user(lead::text);
  if not app.not_started('00000000-0000-0000-0000-0000000e2711') then raise exception 'FAIL: a new sign-up has not started'; end if;
  if app.not_started(lead) then raise exception 'FAIL: the Lead is not counted as a new sign-up'; end if;
  reset role;
  insert into app.expert_profiles (user_id, headline, status) values ('00000000-0000-0000-0000-0000000e2712', 'Lawyer', 'applicant') on conflict do nothing;
  perform pg_temp.as_user(lead::text);
  if app.not_started('00000000-0000-0000-0000-0000000e2712') then raise exception 'FAIL: someone who applied has started'; end if;
  reset role;
  raise notice 'PASS: 2.7.1 background on the own profile only, one of eleven areas; not_started for administrators only';
  -- the email desk's records: administrators only
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000e2711');
  perform pg_temp.fails('select app.log_emails(array[''00000000-0000-0000-0000-0000000e2712''::uuid], ''Hi'', ''custom'')', 'administrator');
  if (select count(*) from app.email_log) <> 0 then raise exception 'FAIL: people do not read the email records'; end if;
  reset role;
  perform pg_temp.as_user(lead::text);
  n := app.log_emails(array['00000000-0000-0000-0000-0000000e2711'::uuid, '00000000-0000-0000-0000-0000000e2711'::uuid, '00000000-0000-0000-0000-0000000e2712'::uuid], 'Your next step on Cupel', 'next_step');
  if n <> 2 then raise exception 'FAIL: two people recorded once each, got %', n; end if;
  if (select count(*) from app.email_log where sent_by = lead and template = 'next_step') <> 2 then raise exception 'FAIL: the Lead reads the records'; end if;
  perform pg_temp.fails('select app.log_emails(array[]::uuid[], ''Hi'', ''custom'')', 'between 1 and 500');
  perform pg_temp.fails('select app.log_emails(array[''00000000-0000-0000-0000-0000000e2711''::uuid], ''Hi'', ''spam'')', 'template');
  if not exists (select 1 from app.audit_log where action = 'email.recorded') then raise exception 'FAIL: recording emails is in the audit log'; end if;
  reset role;
  raise notice 'PASS: 2.7.1 email records: administrators record and read them, once per person, in the audit log';
  raise notice 'ALL 2.7.1 DATABASE TESTS PASSED';
end $$;
reset role;
