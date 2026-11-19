-- Cupel 2.8 database checks: who may change the AI switches and automatic nudges, what an expert sees of a reading, payout details
-- are private, and the server-only functions stay server-only. Runs after the other suites.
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
insert into app.profiles(id, email, full_name) values ('00000000-0000-0000-0000-0000000c2801', 'v28a@cupel.test', 'Plain Person'), ('00000000-0000-0000-0000-0000000c2802', 'v28b@cupel.test', 'Other Person')
on conflict do nothing;
select pg_temp.as_user('00000000-0000-0000-0000-0000000c2801');
do $$ begin
  perform pg_temp.fails($q$select app.set_ai_settings('{"backup": false}')$q$, 'administrator');
  perform pg_temp.fails($q$select app.set_auto_nudge(true)$q$, 'administrator');
  perform pg_temp.fails($q$select app.ai_usage()$q$, 'administrator');
  perform pg_temp.fails($q$select app.admin_email_status()$q$, 'administrator');
  perform pg_temp.fails($q$select app.nudges_due(5)$q$, 'permission denied');
  perform pg_temp.fails($q$select app.record_email(app.uid(), null, 's', 'custom', false, 'sent', null, null)$q$, 'permission denied');
  perform pg_temp.fails($q$select app.email_opt_out(app.uid())$q$, 'permission denied');
  perform pg_temp.fails($q$select app.hold_assessment_grading(gen_random_uuid(), '{}')$q$, 'permission denied');
  raise notice 'PASS: only administrators change the AI switches and nudges; the server-only email and grading functions are not open to people';
end $$;
do $$ begin
  if app.ai_for_worker('{"summary": "s", "second_opinion": {"a": 1}, "first_reading": {}, "backup_reason": "x", "reviewer_notes": "n", "provider": "deepseek"}')::jsonb ?| array['second_opinion', 'first_reading', 'backup_reason', 'reviewer_notes'] then
    raise exception 'FAIL: the worker view keeps owner-only fields'; end if;
  if app.ai_for_worker('{"provider": "deepseek"}') ->> 'provider' <> 'deepseek' then raise exception 'FAIL: the worker should see which service read the work'; end if;
  raise notice 'PASS: an expert sees which service read the work, never the second opinion, the first reading or why a backup stepped in';
end $$;
do $$ declare d jsonb; begin
  perform pg_temp.fails($q$select app.set_payout_details('nope', null, 'paypal')$q$, 'PayPal');
  perform pg_temp.fails($q$select app.set_payout_details(null, '0812345678', 'mpesa')$q$, 'M-PESA');
  perform pg_temp.fails($q$select app.set_payout_details('me@x.test', null, 'mpesa')$q$, 'default');
  d := app.set_payout_details('PayPal.me/plain.person', '0712 000 111', 'paypal');
  if d ->> 'paypal' <> 'https://paypal.me/plain.person' or d ->> 'mpesa' <> '0712000111' then raise exception 'FAIL: details not tidied: %', d; end if;
  raise notice 'PASS: payout details are checked and tidied (paypal.me links, emails, Kenyan M-PESA numbers)';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000c2802');
do $$ begin
  if (select count(*) from app.payout_details) <> 0 then raise exception 'FAIL: another person can read payout details'; end if;
  if app.my_payout_details() is not null then raise exception 'FAIL: someone else''s details came back'; end if;
  perform pg_temp.fails($q$update app.payout_details set mpesa = '0700000000'$q$, 'permission denied');
  raise notice 'PASS: payout details are private to the person (and administrators), and changed only through the checked function';
end $$;
reset role;
\echo ALL 2.8 DATABASE TESTS PASSED
