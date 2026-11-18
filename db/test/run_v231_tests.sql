-- Cupel 2.3.1 database tests: business terms acceptance, notes, day-5 and day-6 reminders, appeals, the money ledger.
-- Runs after run_v23_tests.sql on the same database (see db/test/run.sh).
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
-- people: an admin, a business owner and member, an outsider, an expert with a passport
insert into app.profiles(id, full_name, email) values
  ('00000000-0000-0000-0000-0000000a2311', 'Ledger Admin', 'ladmin@cupel.test'), ('00000000-0000-0000-0000-0000000b2311', 'Zed Owner', 'owner@zed.test'),
  ('00000000-0000-0000-0000-0000000b2312', 'Zed Member', 'member@zed.test'), ('00000000-0000-0000-0000-0000000b2313', 'Outside Person', 'x@outside.test'),
  ('00000000-0000-0000-0000-0000000e2311', 'Expert Three', 'e3@cupel.test');
insert into app.platform_roles(user_id, role) values ('00000000-0000-0000-0000-0000000a2311', 'admin');
insert into app.expert_profiles(user_id, headline) values ('00000000-0000-0000-0000-0000000e2311', 'Python');
do $$ declare tpl uuid; a uuid; begin
  select id into tpl from app.assessment_templates where code = 'code-tasks';
  insert into app.assessment_assignments(template_id, expert_id, assigned_by, status) values (tpl, '00000000-0000-0000-0000-0000000e2311', '00000000-0000-0000-0000-0000000a2311', 'decided') returning id into a;
  insert into app.passports(public_code, expert_id, domain_id, assignment_id, weighted_score, level, expires_at) values ('CP-LEDGER0001', '00000000-0000-0000-0000-0000000e2311', 'software-engineering', a, 3.0, 'verified', now() + interval '1 year');
end $$;
-- one paid task order, worked and delivered; returns the delivery id. The round is set so an appeal can follow at once.
create or replace function pg_temp.delivered(title text) returns uuid language plpgsql as $$
declare w uuid; t uuid; q uuid; n text; c uuid; s uuid; d uuid; amt bigint;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000b2311');
  w := app.save_work_order(null, current_setting('t.org')::uuid, jsonb_build_object('kind', 'task', 'title', title, 'domain_id', 'software-engineering',
    'spec', jsonb_build_object('summary', 'A small fix with tests for the ledger tests.', 'instructions', 'Fix the function and add tests that prove it works.',
      'requirements', jsonb_build_array('the function returns the right totals', 'tests cover the empty case'), 'deliverable', 'A zip with fix.py and test_fix.py',
      'criteria', jsonb_build_array(jsonb_build_object('criterion', 'Correct totals', 'weight', 70), jsonb_build_object('criterion', 'Tests', 'weight', 30)))));
  perform app.submit_work_order(w);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2311');
  t := app.task_from_work_order(w); q := app.quote_work_order(w, 'One task, QA and revisions included, 72 hours once paid.');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000b2311');
  n := app.decide_work_quote(q, true);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2311');
  amt := pg_temp.v(format('select amount_cents from app.invoices where number = %L', n))::bigint;
  perform app.confirm_manual_payment(n, 'PP' || upper(substr(md5(n), 1, 12)), amt, 'USD', '');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000e2311');
  perform app.accept_task_terms('tasks-2026-11c');
  c := app.claim_paid_task(t, true); perform pg_temp.pre(c::text);
  s := app.submit_task_work(c, 'work.zip', pg_temp.zip(), '[]', '{"ok": true}', 'Done.', '{}');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2311');
  perform app.review_task_submission(s, 'accepted', 4, 'Good work.', true, 'Both requirements met; tests pass on Python 3.11.');
  d := pg_temp.v(format('select id from app.work_deliveries where task_id = %L', t))::uuid;
  perform set_config('t.ord', w::text, false); perform set_config('t.claim', c::text, false); perform set_config('t.inv', n, false);
  return d;
end $$;

-- ===== terms =====
select pg_temp.as_user('00000000-0000-0000-0000-0000000b2311');
do $$ declare o uuid; begin
  perform pg_temp.fails($q$select app.create_business('Zed Labs', '{"country": "Kenya", "billing_email": "ap@zed.test"}')$q$, 'business terms');
  perform pg_temp.fails($q$select app.create_business('Zed Labs', '{"terms_version": "business-2020-01", "country": "Kenya", "billing_email": "ap@zed.test"}')$q$, 'business terms');
  o := app.create_business('Zed Labs', '{"terms_version": "business-2026-11b", "country": "Kenya", "billing_email": "ap@zed.test"}');
  perform set_config('t.org', o::text, false);
  if app.business_view(o) -> 'profile' ->> 'terms_version' <> 'business-2026-11b' or (app.business_view(o) -> 'profile' ->> 'terms_accepted_at') is null then raise exception 'FAIL: acceptance not recorded'; end if;
  perform app.add_org_member_by_email(o, 'member@zed.test', 'member');
  raise notice 'PASS: a business account opens only with the current business terms, and the acceptance is recorded';
end $$;
select set_config('t.d1', pg_temp.delivered('Ledger task one')::text, false);
reset role;
update app.task_settings set business_terms_version = 'business-2026-12' where id;
select pg_temp.as_user('00000000-0000-0000-0000-0000000b2311');
do $$ declare w uuid; t uuid; q uuid; begin
  w := app.save_work_order(null, current_setting('t.org')::uuid, (select jsonb_build_object('kind', 'task', 'title', 'Terms check order', 'domain_id', 'software-engineering', 'spec', spec) from app.business_view(current_setting('t.org')::uuid) bv, jsonb_array_elements(bv -> 'orders') x, lateral (select x -> 'spec' as spec) z limit 1));
  perform app.submit_work_order(w); perform set_config('t.w2', w::text, false);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2311');
  t := app.task_from_work_order(w); q := app.quote_work_order(w, 'One task under the updated terms, as before.'); perform set_config('t.q2', q::text, false);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000b2311');
  perform pg_temp.fails(format('select app.decide_work_quote(%L, true)', q), 'business terms');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000b2312');
  perform pg_temp.fails(format('select app.accept_business_terms(%L, ''business-2026-12'')', current_setting('t.org')), 'owner');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000b2311');
  perform pg_temp.fails(format('select app.accept_business_terms(%L, ''business-2026-11b'')', current_setting('t.org')), 'updated');
  perform app.accept_business_terms(current_setting('t.org')::uuid, 'business-2026-12');
  perform app.decide_work_quote(q, true);
  raise notice 'PASS: when the terms change, an owner (not a member) accepts the new version before the next quote';
end $$;
reset role;
update app.task_settings set business_terms_version = 'business-2026-11b' where id;
update app.business_profiles set terms_version = 'business-2026-11b' where org_id = current_setting('t.org')::uuid;

-- ===== notes =====
select pg_temp.as_user('00000000-0000-0000-0000-0000000b2312');
do $$ begin
  perform app.add_work_note(current_setting('t.ord')::uuid, 'Can the tests also run on Python 3.10?');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2311');
  perform app.add_work_note(current_setting('t.ord')::uuid, 'Yes: the expert ran them on 3.10 and 3.11.');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000b2313');
  perform pg_temp.fails(format('select app.add_work_note(%L, ''let me in please'')', current_setting('t.ord')), 'not found');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000b2312');
  if (select string_agg(e ->> 'actor', ',') from jsonb_array_elements(app.business_view(current_setting('t.org')::uuid) -> 'orders') o, jsonb_array_elements(o -> 'events') e
      where o ->> 'id' = current_setting('t.ord') and e ->> 'kind' = 'note') <> 'cupel,business' then raise exception 'FAIL: notes'; end if;
  raise notice 'PASS: the business and Cupel exchange notes on the order; outsiders cannot';
end $$;

-- ===== reminders on day 5 and day 6 =====
reset role;
update app.work_deliveries set delivered_at = now() - interval '5 days 1 hour', respond_by = now() + interval '1 day 23 hours' where id = current_setting('t.d1')::uuid;
select pg_temp.as_user('00000000-0000-0000-0000-0000000b2312');
do $$ begin perform pg_temp.fails('select app.work_reminders_due()', 'only Cupel'); end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000a2311');
do $$ declare r jsonb; begin
  select x into r from jsonb_array_elements(app.work_reminders_due()) x where x ->> 'delivery_id' = current_setting('t.d1');
  if (r ->> 'day')::int <> 5 or not (r -> 'to') ? 'ap@zed.test' or not (r -> 'to') ? 'member@zed.test' or not (r -> 'to') ? 'owner@zed.test' then raise exception 'FAIL: day 5 reminder %', r; end if;
  perform app.mark_work_reminder(current_setting('t.d1')::uuid, 5);
  if exists (select 1 from jsonb_array_elements(app.work_reminders_due()) x where x ->> 'delivery_id' = current_setting('t.d1')) then raise exception 'FAIL: still due after sending'; end if;
  reset role;
  update app.work_deliveries set delivered_at = now() - interval '6 days 1 hour', respond_by = now() + interval '23 hours' where id = current_setting('t.d1')::uuid;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2311');
  select x into r from jsonb_array_elements(app.work_reminders_due()) x where x ->> 'delivery_id' = current_setting('t.d1');
  if (r ->> 'day')::int <> 6 then raise exception 'FAIL: day 6 reminder'; end if;
  perform app.mark_work_reminder(current_setting('t.d1')::uuid, 6);
  if (app.work_queue_counts() ->> 'reminders')::int <> 0 then raise exception 'FAIL: reminder counts'; end if;
  raise notice 'PASS: reminders fall due on day 5 and day 6, list every address of the business, and stop once sent';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000b2312');
do $$ declare due jsonb := app.my_business_due(); begin
  if (due ->> 'deliveries')::int < 1 or (due ->> 'soonest') is null then raise exception 'FAIL: business due %', due; end if;
  if (select count(*) from jsonb_array_elements(app.business_view(current_setting('t.org')::uuid) -> 'orders') o, jsonb_array_elements(o -> 'events') e where e ->> 'kind' = 'reminder') <> 2 then raise exception 'FAIL: reminders not logged'; end if;
  raise notice 'PASS: the business sees what is due and when, and both reminders in its log';
end $$;

-- ===== appeals =====
-- a final delivery (both revisions used) can be appealed by an owner; meanwhile it is not accepted automatically
reset role;
update app.work_deliveries set round = 2 where id = current_setting('t.d1')::uuid;
select pg_temp.as_user('00000000-0000-0000-0000-0000000b2312');
do $$ begin perform pg_temp.fails(format('select app.file_work_appeal(%L, %L, ''{R1}'')', current_setting('t.d1'), repeat('The totals are wrong for refunds in our data. ', 2)), 'owner'); end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000b2311');
do $$ declare a uuid; begin
  perform pg_temp.fails(format('select app.file_work_appeal(%L, %L, ''{R1}'')', current_setting('t.d1'), 'too short'), '50 characters');
  perform pg_temp.fails(format('select app.file_work_appeal(%L, %L, ''{R7}'')', current_setting('t.d1'), repeat('The totals are wrong for refunds in our data. ', 2)), 'requirement');
  a := app.file_work_appeal(current_setting('t.d1')::uuid, repeat('The totals are wrong for refunds in our data. ', 2), '{R1}');
  perform set_config('t.a1', a::text, false);
  perform pg_temp.fails(format('select app.file_work_appeal(%L, %L, ''{R1}'')', current_setting('t.d1'), repeat('The totals are wrong for refunds in our data. ', 2)), 'already');
  raise notice 'PASS: only an owner appeals, with a reason of 50 characters on named requirements, once per delivery';
end $$;
reset role;
update app.work_deliveries set respond_by = now() - interval '1 hour' where id = current_setting('t.d1')::uuid;
select pg_temp.as_user('00000000-0000-0000-0000-0000000b2311');
do $$ begin
  perform app.business_view(current_setting('t.org')::uuid);
  if pg_temp.v(format('select status from app.work_deliveries where id = %L', current_setting('t.d1'))) <> 'delivered' then raise exception 'FAIL: accepted automatically during an appeal'; end if;
  raise notice 'PASS: an open appeal stops automatic acceptance';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000a2311');
do $$ declare b jsonb := app.admin_work_board(); price int; begin
  if jsonb_array_length(b -> 'appeals') <> 1 or (b -> 'counts' ->> 'appeals')::int <> 1 then raise exception 'FAIL: appeal not on the board'; end if;
  price := (b -> 'appeals' -> 0 ->> 'max_refund_cents')::int;
  perform pg_temp.fails(format('select app.decide_work_appeal(%L, true, %L, %s)', current_setting('t.a1'), 'Upheld: the refund rows are summed with the wrong sign.', price + 1), 'up to the item');
  perform pg_temp.fails(format('select app.decide_work_appeal(%L, false, %L, 100)', current_setting('t.a1'), 'Not upheld, but here is some money anyway for you.'), 'upheld appeal');
  perform app.decide_work_appeal(current_setting('t.a1')::uuid, true, 'Upheld: the refund rows are summed with the wrong sign, against R1.', price);
  if pg_temp.v(format('select status || coalesce(ruling, '''') from app.work_deliveries where id = %L', current_setting('t.d1'))) not like 'acceptedAppeal decided%' then raise exception 'FAIL: delivery after appeal'; end if;
  if pg_temp.v(format('select app.work_refund_owed(%L)', current_setting('t.ord')))::int <> price then raise exception 'FAIL: appeal refund not owed'; end if;
  if (app.work_money_ledger() -> 'owed' -> 0 ->> 'owed_cents')::int <> price then raise exception 'FAIL: ledger owed'; end if;
  perform app.record_work_refund(current_setting('t.ord')::uuid, price, 'RFZ12345678', 'Appeal upheld');
  if (select count(*) from jsonb_array_elements(app.work_money_ledger() -> 'refunds') r where r ->> 'reference' = 'RFZ12345678') <> 1 then raise exception 'FAIL: ledger refund'; end if;
  if pg_temp.v(format('select app.work_refund_owed(%L)', current_setting('t.ord')))::int <> 0 then raise exception 'FAIL: still owed'; end if;
  raise notice 'PASS: Cupel upholds the appeal with a refund up to the item price; the delivery closes, the refund is owed, recorded and leaves the ledger balanced';
end $$;
-- a ruling can be appealed for 7 days, not after
select set_config('t.d2', pg_temp.delivered('Ledger task two')::text, false);
select pg_temp.as_user('00000000-0000-0000-0000-0000000b2311');
do $$ begin perform app.decide_work_delivery(current_setting('t.d2')::uuid, false, 'The totals ignore currency conversion entirely in our data.', '{R1}'); end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000a2311');
do $$ begin perform app.handle_work_revision(current_setting('t.d2')::uuid, 'rule', 'Currency conversion is not in the written requirements; post it as a new task.'); end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000b2311');
do $$ declare it jsonb; a uuid; begin
  select i -> 'deliveries' -> 0 into it from jsonb_array_elements(app.business_view(current_setting('t.org')::uuid) -> 'orders') o, jsonb_array_elements(o -> 'items') i where i -> 'deliveries' -> 0 ->> 'id' = current_setting('t.d2');
  if not (it ->> 'appealable')::boolean or (it ->> 'appeal_until') is null then raise exception 'FAIL: ruling not appealable %', it; end if;
  reset role;
  update app.work_deliveries set ruled_at = now() - interval '8 days' where id = current_setting('t.d2')::uuid;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000b2311');
  perform pg_temp.fails(format('select app.file_work_appeal(%L, %L, ''{R1}'')', current_setting('t.d2'), repeat('Currency is part of correct totals for us. ', 2)), 'within 7 days');
  reset role;
  update app.work_deliveries set ruled_at = now() - interval '1 day' where id = current_setting('t.d2')::uuid;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000b2311');
  a := app.file_work_appeal(current_setting('t.d2')::uuid, repeat('Currency is part of correct totals for us. ', 2), '{R1}');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2311');
  perform app.decide_work_appeal(a, false, 'Not upheld: R1 says totals per customer; currency was never in the written requirements.', 0);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000b2311');
  if (select count(*) from jsonb_array_elements(app.business_view(current_setting('t.org')::uuid) -> 'orders') o, jsonb_array_elements(o -> 'events') e where e ->> 'kind' = 'appeal_dismissed') <> 1 then raise exception 'FAIL: decision not logged'; end if;
  raise notice 'PASS: Cupel''s ruling can be appealed within 7 days, not after; a dismissed appeal is explained in the log';
end $$;

-- ===== the ledger =====
select pg_temp.as_user('00000000-0000-0000-0000-0000000b2311');
do $$ begin perform pg_temp.fails('select app.work_money_ledger()', 'only Cupel'); end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000a2311');
do $$ declare l jsonb := app.work_money_ledger(); begin
  if (select count(*) from jsonb_array_elements(l -> 'payments') p where p ->> 'invoice' = current_setting('t.inv')) <> 1 then raise exception 'FAIL: payment missing from the ledger'; end if;
  if (l -> 'totals' ->> 'refunded_cents')::int < 1 or (l -> 'totals' ->> 'paid_in_cents')::int < 1 then raise exception 'FAIL: totals %', l -> 'totals'; end if;
  raise notice 'PASS: the ledger lists every PayPal payment and refund with its reference, and totals; Cupel only';
end $$;
reset role;
do $$ begin raise notice 'ALL 2.3.1 TESTS PASSED'; end $$;
