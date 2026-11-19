-- Cupel 2.3 database tests: business accounts and the managed work lifecycle (docs/v23-lifecycle.md).
-- Runs on a fresh database after every migration (see db/test/run.sh).
\set ON_ERROR_STOP 1
\set QUIET 1
create or replace function pg_temp.act(u text) returns void language plpgsql as $$
begin perform set_config('request.jwt.claims', json_build_object('sub', u)::text, false); end $$;
create or replace function pg_temp.v(q text) returns text language plpgsql security definer as $$ declare r text; begin execute q into r; return r; end $$;
create or replace function pg_temp.zip() returns text language sql as $$ select encode(decode('504b0506' || repeat('00', 18), 'hex'), 'base64') $$;
create or replace function pg_temp.pre(c text) returns void language sql security definer as $$
  select app.store_task_precheck(c::uuid, encode(sha256(decode(pg_temp.zip(), 'base64')), 'hex'), '{"ok": true}', 'off', null) $$;
create or replace function pg_temp.hand_in(c text) returns uuid language plpgsql as $$
begin perform pg_temp.pre(c); return app.submit_task_work(c::uuid, 'work.zip', pg_temp.zip(), '[]', '{"ok": true}', 'Done as asked.', '{}'); end $$;
create or replace function pg_temp.wtask(t text) returns jsonb language sql as $$
  select jsonb_build_object('kind', 'task', 'title', t, 'domain_id', 'software-engineering', 'confidential', true,
    'spec', jsonb_build_object('summary', 'Fix the date parsing in our ingest script.', 'instructions', 'Our ingest script mis-parses ISO dates with offsets. Fix it and add tests.',
      'requirements', jsonb_build_array('parse() returns aware datetimes for offsets', 'tests cover at least five formats'), 'deliverable', 'A zip with ingest.py and test_ingest.py',
      'required_files', jsonb_build_array('ingest.py', 'test_ingest.py'), 'criteria', jsonb_build_array(jsonb_build_object('criterion', 'All formats parse correctly', 'weight', 70), jsonb_build_object('criterion', 'Readable tests', 'weight', 30)))) $$;
create or replace function pg_temp.fails(q text, expect text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then
    if expect <> '' and sqlerrm not ilike '%' || expect || '%' then raise exception 'FAIL: % gave "%" (wanted "%")', q, sqlerrm, expect; end if;
    return;
  end;
  raise exception 'FAIL: this should have been refused: %', q;
end $$;

insert into app.profiles(id, full_name, email) values
  ('00000000-0000-0000-0000-0000000a2301', 'Work Admin', 'wadmin@cupel.test'),
  ('00000000-0000-0000-0000-0000000b2301', 'Biz Owner', 'owner@acme.test'), ('00000000-0000-0000-0000-0000000b2302', 'Biz Member', 'member@acme.test'),
  ('00000000-0000-0000-0000-0000000b2303', 'Other Owner', 'owner@other.test'),
  ('00000000-0000-0000-0000-0000000e2301', 'Expert One', 'e1@cupel.test'), ('00000000-0000-0000-0000-0000000e2302', 'Expert Two', 'e2@cupel.test');
insert into app.platform_roles(user_id, role) values ('00000000-0000-0000-0000-0000000a2301', 'admin');
insert into app.expert_profiles(user_id, headline) values ('00000000-0000-0000-0000-0000000e2301', 'Python'), ('00000000-0000-0000-0000-0000000e2302', 'Python'), ('00000000-0000-0000-0000-0000000b2302', 'Python');
do $$ declare tpl uuid; a uuid; w text; begin
  select id into tpl from app.assessment_templates where code = 'code-tasks';
  foreach w in array array['00000000-0000-0000-0000-0000000e2301', '00000000-0000-0000-0000-0000000e2302', '00000000-0000-0000-0000-0000000b2302'] loop
    insert into app.assessment_assignments(template_id, expert_id, assigned_by, status) values (tpl, w::uuid, '00000000-0000-0000-0000-0000000a2301', 'decided') returning id into a;
    insert into app.passports(public_code, expert_id, domain_id, assignment_id, weighted_score, level, expires_at)
    values ('CP-' || upper(substr(md5(a::text), 1, 10)), w::uuid, 'software-engineering', a, 3.2, 'verified', now() + interval '1 year');
  end loop;
end $$;

-- ===== business accounts =====
select pg_temp.act('00000000-0000-0000-0000-0000000b2301'); set role authenticated;
do $$ declare o uuid; begin
  perform pg_temp.fails($q$select app.create_business('Acme Data', '{"terms_version": "business-2026-11c", "country": "Kenya", "billing_email": "not-an-email"}')$q$, 'email');
  perform pg_temp.fails($q$select app.create_business('Acme Data', '{"terms_version": "business-2026-11c", "billing_email": "ap@acme.test"}')$q$, 'country');
  o := app.create_business('Acme Data', '{"terms_version": "business-2026-11c", "country": "Kenya", "billing_email": "AP@acme.test", "website": "acme.test", "about": "We build evals."}');
  perform set_config('t.org', o::text, false);
  if app.business_view(o) -> 'profile' ->> 'website' <> 'https://acme.test' or app.business_view(o) -> 'profile' ->> 'billing_email' <> 'ap@acme.test' then raise exception 'FAIL: profile not normalised'; end if;
  perform app.add_org_member_by_email(o, 'member@acme.test', 'member');
  perform pg_temp.fails('select 1 from app.business_profiles', 'permission');
  perform pg_temp.fails('select 1 from app.work_events', 'permission');
  raise notice 'PASS: a business account checks its details, adds a member, and its tables are closed to direct reads';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2303'); set role authenticated;
do $$ begin
  perform app.create_business('Other Co', '{"terms_version": "business-2026-11c", "country": "Kenya", "billing_email": "ap@other.test"}');
  perform pg_temp.fails(format('select app.business_view(%L)', current_setting('t.org')), 'not found');
  perform pg_temp.fails(format('select app.save_work_order(null, %L, pg_temp.wtask(%L))', current_setting('t.org'), 'Sneaky work order'), 'not a member');
  raise notice 'PASS: another business cannot see or post into this one';
end $$;

-- ===== the business writes and sends work =====
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2302'); set role authenticated;
do $$ declare w uuid; p uuid; begin
  perform pg_temp.fails(format('select app.save_work_order(null, %L, pg_temp.wtask(%L) || %L)', current_setting('t.org'), 'Fix the ingest dates', '{"spec": {"summary": "Short summary here", "instructions": "Do the thing properly please", "requirements": [], "deliverable": "a zip file", "criteria": [{"criterion": "works well"}]}}'), 'requirements');
  perform pg_temp.fails(format('select app.save_work_order(null, %L, jsonb_set(pg_temp.wtask(%L), ''{spec,required_files}'', ''["../x"]''))', current_setting('t.org'), 'Fix the ingest dates'), 'relative');
  w := app.save_work_order(null, current_setting('t.org')::uuid, pg_temp.wtask('Fix the ingest dates'));
  perform set_config('t.w', w::text, false);
  if (app.business_view(current_setting('t.org')::uuid) -> 'orders' -> 0 -> 'spec' -> 'requirements' -> 1 ->> 'id') <> 'R2' then raise exception 'FAIL: requirements not numbered'; end if;
  perform app.set_work_attachment(w, 'dates.csv', encode(convert_to('when,2026-01-01T10:00:00+03:00', 'UTF8'), 'base64'));
  p := app.save_work_order(null, current_setting('t.org')::uuid, jsonb_build_object('kind', 'project', 'title', 'Build an eval set for SQL agents', 'domain_id', 'software-engineering',
    'spec', jsonb_build_object('summary', 'Fifty SQL tasks with verified answers.', 'outcome', 'A set of fifty SQL tasks, each with a schema, a question and a verified answer query.',
      'scope', 'Fifty tasks across joins, windows and dates.', 'acceptance', 'Every answer query runs on the schema\nNo two tasks test the same idea')));
  perform set_config('t.p', p::text, false);
  perform app.submit_work_order(w);
  perform pg_temp.fails(format('select app.save_work_order(%L, null, pg_temp.wtask(%L))', w, 'Edited while with Cupel'), 'withdraw');
  perform app.withdraw_work_order(w);
  perform app.save_work_order(w, null, pg_temp.wtask('Fix the ingest date parsing'));
  perform app.submit_work_order(w); perform app.submit_work_order(p);
  if (select string_agg(e ->> 'kind', ',') from jsonb_array_elements(app.business_view(current_setting('t.org')::uuid) -> 'orders') o, jsonb_array_elements(o -> 'events') e where o ->> 'id' = w::text) <> 'submitted,withdrawn,submitted,created' then
    raise exception 'FAIL: events %', (app.business_view(current_setting('t.org')::uuid) -> 'orders');
  end if;
  raise notice 'PASS: a member writes a task to the standard (checked and numbered), attaches a file, sends it, withdraws, edits and resends; every step is logged';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2303'); set role authenticated;
do $$ begin
  perform pg_temp.fails(format('select app.work_file(''brief'', %L)', current_setting('t.w')), 'not found');
  raise notice 'PASS: another business cannot download the attachment';
end $$;

-- ===== Cupel: standards review, tasks, quote =====
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2301'); set role authenticated;
do $$ declare t uuid; q uuid; begin
  if (app.work_file('brief', current_setting('t.w')::uuid) ->> 'file_name') <> 'dates.csv' then raise exception 'FAIL: the admin cannot read the attachment'; end if;
  perform app.return_work_order(current_setting('t.w')::uuid, 'Say which Python version and which date formats you see in practice.');
  perform app.decline_work_order(current_setting('t.p')::uuid, 'Fifty tasks need a pilot first: start with ten as a task order.');
  perform pg_temp.fails(format('select app.quote_work_order(%L, %L)', current_setting('t.w'), 'A quote for the returned work order'), 'waiting for review');
  if (app.admin_work_board() -> 'counts' ->> 'to_review')::int <> 0 then raise exception 'FAIL: counts'; end if;
  raise notice 'PASS: Cupel returns work with notes and declines work with a reason';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2302'); set role authenticated;
do $$ declare v jsonb; begin
  v := app.business_view(current_setting('t.org')::uuid);
  if (select o ->> 'cupel_note' from jsonb_array_elements(v -> 'orders') o where o ->> 'id' = current_setting('t.w')) not like 'Say which Python%' then raise exception 'FAIL: the note does not reach the business'; end if;
  if (select o ->> 'closed_reason' from jsonb_array_elements(v -> 'orders') o where o ->> 'id' = current_setting('t.p')) not like 'Declined by Cupel: Fifty tasks%' then raise exception 'FAIL: decline reason'; end if;
  perform app.save_work_order(current_setting('t.w')::uuid, null, jsonb_set(pg_temp.wtask('Fix the ingest date parsing'), '{spec,constraints}', '"Python 3.11, standard library only"'));
  perform app.submit_work_order(current_setting('t.w')::uuid);
  raise notice 'PASS: the business reads the notes, edits and resends';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2301'); set role authenticated;
do $$ declare t uuid; q uuid; begin
  perform pg_temp.fails(format('select app.quote_work_order(%L, %L)', current_setting('t.w'), 'A quote without any tasks yet'), 'at least one task');
  t := app.task_from_work_order(current_setting('t.w')::uuid);
  perform set_config('t.t', t::text, false);
  if pg_temp.v(format('select kind || confidential::text || (project_id = %L)::text || starter_name || jsonb_array_length(requirements) || (constraints like %L)::text from app.paid_tasks where id = %L', current_setting('t.w'), 'Python 3.11%', t))
     <> 'projecttruetruedates.csv2true' then raise exception 'FAIL: task from spec: %', pg_temp.v(format('select row_to_json(t)::text from app.paid_tasks t where id = %L', t)); end if;
  perform app.save_paid_task(t, (select jsonb_build_object('kind', 'project', 'project_id', current_setting('t.w'), 'confidential', true, 'domain_id', 'software-engineering',
    'title', 'Fix the ingest date parsing', 'summary', 'Fix ISO date parsing with offsets in an ingest script.', 'instructions', 'Make parse() return aware datetimes for every ISO 8601 offset form.',
    'requirements', jsonb_build_array('parse() returns aware datetimes for offsets', 'tests cover at least five formats'), 'deliverable', 'A zip with ingest.py and test_ingest.py',
    'required_files', jsonb_build_array('ingest.py', 'test_ingest.py'), 'rubric', jsonb_build_array(jsonb_build_object('criterion', 'All formats parse correctly', 'weight', 70)),
    'pay_cents', 5000, 'level', 'standard', 'hours_allowed', 48, 'est_minutes', 180)));
  perform pg_temp.fails(format('select app.set_paid_task_status(%L, ''open'')', t), 'published when the business pays');
  perform pg_temp.fails(format('select app.propose_quote(%L, %L, 1000, ''USD'', current_date + 5)', current_setting('t.w'), 'An old-style quote for business work'), 'Business work');
  perform pg_temp.fails(format('select app.set_work_fee(101)'), '0 to 100');
  q := app.quote_work_order(current_setting('t.w')::uuid, 'One task, one verified expert, 48 hours once paid. Includes Cupel QA and up to two revisions.');
  if pg_temp.v(format('select amount_cents::text || ''/'' || expert_cents::text || ''/'' || fee_cents::text from app.quotes where id = %L', q)) <> '6000/5000/1000' then raise exception 'FAIL: quote is not expert pay + 20%%'; end if;
  perform set_config('t.q', q::text, false);
  raise notice 'PASS: Cupel turns the spec into a task (attachment as starter), cannot publish it before payment, and quotes expert pay plus the 20%% fee';
end $$;

-- ===== quote decision and payment =====
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2302'); set role authenticated;
do $$ begin
  perform pg_temp.fails(format('select app.decide_work_quote(%L, true)', current_setting('t.q')), 'owner');
  raise notice 'PASS: a member cannot accept a quote';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2301'); set role authenticated;
do $$ begin
  perform pg_temp.fails(format('select app.decide_quote(%L, true)', current_setting('t.q')), 'work page');
  perform pg_temp.fails(format('select app.decide_work_quote(%L, false, %L)', current_setting('t.q'), ''), 'why');
  perform app.decide_work_quote(current_setting('t.q')::uuid, false, 'Can it be done in 24 hours?');
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2301'); set role authenticated;
select set_config('t.q', app.quote_work_order(current_setting('t.w')::uuid, 'Same work; 48 hours is the minimum for a careful job with tests.', 7)::text, false);
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2301'); set role authenticated;
do $$ declare q uuid := current_setting('t.q')::uuid; n text; v jsonb; begin
  perform pg_temp.v(format('update app.quotes set valid_until = current_date - 1 where id = %L returning 1', q));
  perform pg_temp.fails(format('select app.decide_work_quote(%L, true)', q), 'expired');
  perform pg_temp.v(format('update app.quotes set valid_until = current_date + 7 where id = %L returning 1', q));
  n := app.decide_work_quote(q, true);
  if n !~ '^CW-\d{4}-\d{4}$' then raise exception 'FAIL: invoice number %', n; end if;
  perform set_config('t.inv', n, false);
  v := app.business_view(current_setting('t.org')::uuid);
  if (select o ->> 'status' || (o -> 'invoice' ->> 'amount_cents') from jsonb_array_elements(v -> 'orders') o where o ->> 'id' = current_setting('t.w')) <> 'awaiting_payment6000' then raise exception 'FAIL: not awaiting payment'; end if;
  perform app.claim_invoice_payment(n, '8AB12345CD678', 'Paid by PayPal');
  raise notice 'PASS: the owner declines with a reason, cannot accept an expired quote, accepts the new one: invoice % issued, payment reported', n;
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2301'); set role authenticated;
do $$ begin
  if exists (select 1 from jsonb_array_elements(app.task_pool() -> 'tasks') x where x ->> 'id' = current_setting('t.t')) then raise exception 'FAIL: unpaid work is in the pool'; end if;
  raise notice 'PASS: nothing reaches experts before the business pays';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2301'); set role authenticated;
do $$ begin
  perform app.confirm_manual_payment(current_setting('t.inv'), '8AB12345CD678', 6000, 'USD', 'Checked in PayPal');
  if pg_temp.v(format('select status || (in_order_at is not null)::text from app.paid_tasks where id = %L', current_setting('t.t'))) <> 'opentrue' then raise exception 'FAIL: task not published on payment'; end if;
  if (select string_agg(e ->> 'kind', ',') from jsonb_array_elements(app.admin_work_board() -> 'orders') o, jsonb_array_elements(o -> 'events') e where o ->> 'id' = current_setting('t.w') and e ->> 'actor' = 'system') <> 'published,paid,invoice_issued' then
    raise exception 'FAIL: system events';
  end if;
  raise notice 'PASS: payment confirmed by Cupel starts the work: the item is published and the business sees why';
end $$;

-- ===== experts =====
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2302'); set role authenticated;
do $$ begin
  perform app.accept_task_terms('tasks-2026-11e');
  if not exists (select 1 from jsonb_array_elements(app.task_pool() -> 'tasks')) then raise exception 'FAIL: the pool is empty, so this proves nothing'; end if;
  if exists (select 1 from jsonb_array_elements(app.task_pool() -> 'tasks') x where x ->> 'id' = current_setting('t.t')) then raise exception 'FAIL: a member of the business sees its own task'; end if;
  perform pg_temp.fails(format('select app.claim_paid_task(%L, true)', current_setting('t.t')), 'business you belong to');
  raise notice 'PASS: a passport holder who belongs to the business can neither see nor claim its work';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2301'); set role authenticated;
do $$ declare c uuid; begin
  perform pg_temp.fails($q$select app.accept_task_terms('tasks-2026-11')$q$, 'updated');
  perform app.accept_task_terms('tasks-2026-11e');
  perform pg_temp.fails(format('select app.claim_paid_task(%L)', current_setting('t.t')), 'confidential');
  c := app.claim_paid_task(current_setting('t.t')::uuid, true);
  perform set_config('t.c', c::text, false);
  if (app.task_pool()::text) like '%Acme%' then raise exception 'FAIL: the business name reaches the expert'; end if;
  perform pg_temp.hand_in(c::text);
  raise notice 'PASS: old terms are refused; the expert claims with a confidentiality confirmation and hands in';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2301'); set role authenticated;
do $$ declare v text; it jsonb; begin
  v := app.business_view(current_setting('t.org')::uuid)::text;
  if v like '%Expert One%' or v like '%e1@cupel%' then raise exception 'FAIL: the expert''s name reaches the business'; end if;
  select i into it from jsonb_array_elements(app.business_view(current_setting('t.org')::uuid) -> 'orders') o, jsonb_array_elements(o -> 'items') i where o ->> 'id' = current_setting('t.w');
  if it ->> 'state' <> 'in_qa' or it ->> 'passport' !~ '^CP-' then raise exception 'FAIL: item %', it; end if;
  raise notice 'PASS: the business sees the item in Cupel QA with the expert''s passport code, never the name';
end $$;

-- ===== QA, delivery, held pay, revision =====
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2301'); set role authenticated;
do $$ declare s uuid; begin
  s := pg_temp.v(format('select id from app.task_submissions where claim_id = %L', current_setting('t.c')))::uuid;
  perform pg_temp.fails(format('select app.review_task_submission(%L, ''accepted'', 4, ''Clean work.'')', s), 'QA note');
  perform pg_temp.fails(format('select app.review_task_submission(%L, ''rejected'', null, ''Not what was asked.'', false)', s), 'cancel the item');
  perform app.review_task_submission(s, 'accepted', 4, 'Clean work, good tests.', true, 'All five offset formats parse; tests cover seven cases and pass on Python 3.11.');
  if pg_temp.v(format('select status from app.task_earnings where claim_id = %L', current_setting('t.c'))) <> 'held' then raise exception 'FAIL: pay not held'; end if;
  raise notice 'PASS: Cupel QA accepts with a note for the business; the expert''s pay is held';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2301'); set role authenticated;
do $$ begin
  if (app.my_task_summary() ->> 'available_cents')::int <> 0 or (app.my_task_summary() ->> 'held_cents')::int <> 5000 then raise exception 'FAIL: summary %', app.my_task_summary(); end if;
  perform pg_temp.fails($q$select app.request_task_payout('paypal', 'e1@cupel.test')$q$, 'at least');
  raise notice 'PASS: the expert sees the pay as held and cannot draw it yet';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2302'); set role authenticated;
do $$ declare d uuid; f jsonb; begin
  select (i -> 'deliveries' -> 0 ->> 'id')::uuid into d from jsonb_array_elements(app.business_view(current_setting('t.org')::uuid) -> 'orders') o, jsonb_array_elements(o -> 'items') i where o ->> 'id' = current_setting('t.w');
  perform set_config('t.d', d::text, false);
  f := app.work_file('delivery', d);
  if f ->> 'file_name' <> 'work.zip' then raise exception 'FAIL: delivery download'; end if;
  perform pg_temp.fails(format('select app.decide_work_delivery(%L, false, %L, %L)', d, 'too short', '{R1}'), '30 characters');
  perform pg_temp.fails(format('select app.decide_work_delivery(%L, false, %L, %L)', d, 'Offsets like +0530 without a colon still fail in our data.', '{R9}'), 'requirement');
  perform app.decide_work_delivery(d, false, 'Offsets like +0530 without a colon still fail in our data.', '{R1}');
  raise notice 'PASS: the business downloads the delivery and asks for a revision against a named requirement';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2301'); set role authenticated;
do $$ begin
  if (app.work_queue_counts() ->> 'revisions')::int <> 1 then raise exception 'FAIL: revision not counted'; end if;
  perform app.handle_work_revision(current_setting('t.d')::uuid, 'send_back', 'Please also handle the basic format without a colon.');
  raise notice 'PASS: Cupel sends the revision back to the same expert';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2301'); set role authenticated;
do $$ declare c jsonb; begin
  select x into c from jsonb_array_elements(app.my_task_work() -> 'claims') x where x ->> 'id' = current_setting('t.c');
  if c ->> 'status' <> 'changes' or (c ->> 'revision_round')::int <> 1 or c ->> 'revision_note' not like '%+0530%' or c ->> 'revision_note' like '%Biz%' then raise exception 'FAIL: revision for the expert %', c; end if;
  perform pg_temp.hand_in(current_setting('t.c'));
  raise notice 'PASS: the expert gets the client''s reason (anonymised), 72 hours, and hands in the revision';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2301'); set role authenticated;
do $$ declare s uuid; begin
  s := pg_temp.v(format('select id from app.task_submissions where claim_id = %L order by version desc limit 1', current_setting('t.c')))::uuid;
  perform app.review_task_submission(s, 'accepted', 5, 'The revision handles every case.', true, 'Revision 1: +0530 and +05 now parse; two more tests added. All nine pass.');
  if pg_temp.v(format('select count(*)::text || max(round)::text from app.work_deliveries where task_id = %L', current_setting('t.t'))) <> '21' then raise exception 'FAIL: delivery rounds'; end if;
  if pg_temp.v(format('select count(*) from app.task_earnings where claim_id = %L', current_setting('t.c'))) <> '1' then raise exception 'FAIL: pay counted twice'; end if;
  raise notice 'PASS: the revision passes QA and is delivered as round 1; the pay is not counted twice';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2301'); set role authenticated;
do $$ declare d uuid; o jsonb; begin
  select (i -> 'deliveries' -> 0 ->> 'id')::uuid into d from jsonb_array_elements(app.business_view(current_setting('t.org')::uuid) -> 'orders') x, jsonb_array_elements(x -> 'items') i where x ->> 'id' = current_setting('t.w');
  perform app.decide_work_delivery(d, true);
  select x into o from jsonb_array_elements(app.business_view(current_setting('t.org')::uuid) -> 'orders') x where x ->> 'id' = current_setting('t.w');
  if o ->> 'status' <> 'accepted' or o -> 'items' -> 0 ->> 'state' <> 'accepted' or o -> 'events' -> 0 ->> 'kind' <> 'completed' then raise exception 'FAIL: completion %', o ->> 'status'; end if;
  raise notice 'PASS: the business accepts; the work order completes';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2301'); set role authenticated;
do $$ begin
  if (app.my_task_summary() ->> 'available_cents')::int <> 5000 then raise exception 'FAIL: pay not released'; end if;
  perform app.request_task_payout('paypal', 'e1@cupel.test');
  raise notice 'PASS: the pay becomes payable once the business accepts';
end $$;

-- ===== two items: automatic acceptance, a ruling, a missed revision, a cancelled item and its refund =====
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2301'); set role authenticated;
do $$ declare w uuid; begin
  w := app.save_work_order(null, current_setting('t.org')::uuid, pg_temp.wtask('Three more ingest fixes'));
  perform app.submit_work_order(w); perform set_config('t.w2', w::text, false);
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2301'); set role authenticated;
do $$ declare a uuid; b uuid; c uuid; q uuid; begin
  perform app.set_work_fee(25);
  a := app.task_from_work_order(current_setting('t.w2')::uuid); b := app.task_from_work_order(current_setting('t.w2')::uuid); c := app.task_from_work_order(current_setting('t.w2')::uuid);
  perform set_config('t.a', a::text, false); perform set_config('t.b', b::text, false); perform set_config('t.x', c::text, false);
  q := app.quote_work_order(current_setting('t.w2')::uuid, 'Three tasks, one verified expert each. Quote includes QA and revisions.');
  if pg_temp.v(format('select amount_cents::text || jsonb_array_length(lines)::text from app.quotes where id = %L', q)) <> '525003' then raise exception 'FAIL: three lines at 25%%: %', pg_temp.v(format('select amount_cents from app.quotes where id = %L', q)); end if;
  perform set_config('t.q2', q::text, false);
  raise notice 'PASS: a changed fee (25%%) applies to the next quote';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2301'); set role authenticated;
select set_config('t.inv2', app.decide_work_quote(current_setting('t.q2')::uuid, true), false);
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2301'); set role authenticated;
do $$ begin
  perform app.confirm_manual_payment(current_setting('t.inv2'), '9ZZ12345CD678', 52500, 'USD', '');
  perform pg_temp.fails(format('select app.set_paid_task_status(%L, ''closed'')', current_setting('t.x')), 'cancel it in Business work');
  perform pg_temp.fails(format('select app.set_project_status(%L, ''closed'')', current_setting('t.w2')), 'Business work');
  perform app.cancel_work_item(current_setting('t.x')::uuid, 'No expert available for this one this week.');
  if pg_temp.v(format('select app.work_refund_owed(%L)', current_setting('t.w2'))) <> '17500' then raise exception 'FAIL: refund owed'; end if;
  perform pg_temp.fails(format('select app.record_work_refund(%L, 20000, ''RF12345678'')', current_setting('t.w2')), 'more than');
  perform app.record_work_refund(current_setting('t.w2')::uuid, 17500, 'RF12345678', 'Refunded in PayPal');
  if pg_temp.v(format('select app.work_refund_owed(%L)', current_setting('t.w2'))) <> '0' then raise exception 'FAIL: refund not recorded'; end if;
  raise notice 'PASS: Cupel cancels an unstarted item (not by closing it), and the refund owed (pay + fee) is tracked to zero';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2302'); set role authenticated;
do $$ declare c uuid; begin
  perform app.accept_task_terms('tasks-2026-11e');
  c := app.claim_paid_task(current_setting('t.a')::uuid, true); perform set_config('t.ca', c::text, false); perform pg_temp.hand_in(c::text);
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2301'); set role authenticated;
do $$ begin
  perform app.review_task_submission(pg_temp.v(format('select id from app.task_submissions where claim_id = %L', current_setting('t.ca')))::uuid, 'accepted', 3, 'Acceptable.', true, 'Meets both requirements; tests are thin but cover the cases asked for.');
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2301'); set role authenticated;
do $$ begin
  perform pg_temp.v(format('update app.work_deliveries set respond_by = now() - interval ''1 minute'' where task_id = %L returning 1', current_setting('t.a')));
  if (select i ->> 'state' from jsonb_array_elements(app.business_view(current_setting('t.org')::uuid) -> 'orders') o, jsonb_array_elements(o -> 'items') i where i ->> 'task_id' = current_setting('t.a')) <> 'accepted' then raise exception 'FAIL: not auto-accepted'; end if;
  if pg_temp.v(format('select status from app.task_earnings where claim_id = %L', current_setting('t.ca'))) <> 'available' then raise exception 'FAIL: pay not released on auto-accept'; end if;
  perform pg_temp.fails(format('select app.decide_work_delivery(%L, false, %L, ''{R1}'')', pg_temp.v(format('select id from app.work_deliveries where task_id = %L', current_setting('t.a'))), 'Too late to ask for a revision now really.'), 'automatically');
  raise notice 'PASS: after 7 days without an answer the delivery is accepted automatically and the pay released';
end $$;
-- the second expert takes item b, delivers; the business asks for more than the requirements; Cupel rules
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2302'); set role authenticated;
do $$ declare c uuid; begin c := app.claim_paid_task(current_setting('t.b')::uuid, true); perform set_config('t.cb', c::text, false); perform pg_temp.hand_in(c::text); end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2301'); set role authenticated;
do $$ begin perform app.review_task_submission(pg_temp.v(format('select id from app.task_submissions where claim_id = %L', current_setting('t.cb')))::uuid, 'accepted', 4, 'Good.', true, 'Both requirements met; seven formats tested.'); end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2301'); set role authenticated;
do $$ declare d uuid; begin
  d := pg_temp.v(format('select id from app.work_deliveries where task_id = %L and status = ''delivered''', current_setting('t.b')))::uuid; perform set_config('t.db', d::text, false);
  perform app.decide_work_delivery(d, false, 'Please also add timezone names like Africa/Nairobi to the parser.', '{R1}');
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2301'); set role authenticated;
do $$ begin
  perform pg_temp.fails(format('select app.handle_work_revision(%L, ''rule'', ''no'')', current_setting('t.db')), 'explain');
  perform app.handle_work_revision(current_setting('t.db')::uuid, 'rule', 'Timezone names were not in the requirements (offsets were). Post a new task for names.');
  if pg_temp.v(format('select status from app.task_earnings where claim_id = %L', current_setting('t.cb'))) <> 'available' then raise exception 'FAIL: pay not released after ruling'; end if;
  if pg_temp.v(format('select status from app.projects where id = %L', current_setting('t.w2'))) <> 'accepted' then raise exception 'FAIL: order not completed (two accepted, one cancelled)'; end if;
  raise notice 'PASS: Cupel rules a request outside the written requirements: the delivery stands, the pay is released, the order completes';
end $$;

-- ===== a revision the expert misses =====
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2301'); set role authenticated;
do $$ declare w uuid; begin w := app.save_work_order(null, current_setting('t.org')::uuid, pg_temp.wtask('One more ingest fix')); perform app.submit_work_order(w); perform set_config('t.w3', w::text, false); end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2301'); set role authenticated;
do $$ declare t uuid; begin t := app.task_from_work_order(current_setting('t.w3')::uuid); perform set_config('t.t3', t::text, false);
  perform set_config('t.q3', app.quote_work_order(current_setting('t.w3')::uuid, 'One task, verified expert, QA and revisions included.')::text, false); end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2301'); set role authenticated;
select set_config('t.inv3', app.decide_work_quote(current_setting('t.q3')::uuid, true), false);
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2301'); set role authenticated;
do $$ begin perform app.confirm_manual_payment(current_setting('t.inv3'), '7YY12345CD678', (select (pg_temp.v(format('select amount_cents from app.invoices where number = %L', current_setting('t.inv3'))))::bigint), 'USD', ''); end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2301'); set role authenticated;
do $$ declare c uuid; begin c := app.claim_paid_task(current_setting('t.t3')::uuid, true); perform set_config('t.c3', c::text, false); perform pg_temp.hand_in(c::text); end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2301'); set role authenticated;
do $$ begin perform app.review_task_submission(pg_temp.v(format('select id from app.task_submissions where claim_id = %L', current_setting('t.c3')))::uuid, 'accepted', 4, 'Good.', true, 'Both requirements met; tests pass on 3.11.'); end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2302'); set role authenticated;
do $$ declare d uuid; begin
  select (i -> 'deliveries' -> 0 ->> 'id')::uuid into d from jsonb_array_elements(app.business_view(current_setting('t.org')::uuid) -> 'orders') o, jsonb_array_elements(o -> 'items') i where i ->> 'task_id' = current_setting('t.t3');
  perform pg_temp.v(format('update app.work_deliveries set round = 2 where id = %L returning 1', d));
  perform pg_temp.fails(format('select app.decide_work_delivery(%L, false, %L, ''{R2}'')', d, 'Only four formats are covered by the tests, not five.'), 'both revision rounds');
  perform pg_temp.v(format('update app.work_deliveries set round = 0 where id = %L returning 1', d));
  perform app.decide_work_delivery(d, false, 'Only four formats are covered by the tests, not five.', '{R2}');
  perform set_config('t.d3', d::text, false);
  raise notice 'PASS: two revision rounds per item at most';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2301'); set role authenticated;
do $$ begin
  perform app.handle_work_revision(current_setting('t.d3')::uuid, 'send_back', '');
  perform pg_temp.v(format('update app.task_claims set due_at = now() - interval ''1 minute'' where id = %L returning 1', current_setting('t.c3')));
  perform app.admin_task_board();   -- reads run the expiry
  if pg_temp.v(format('select (select status from app.task_claims where id = %L) || (select status from app.task_earnings where claim_id = %L) || (select status from app.paid_tasks where id = %L) || (select status from app.work_deliveries where id = %L)',
       current_setting('t.c3'), current_setting('t.c3'), current_setting('t.t3'), current_setting('t.d3'))) <> 'expiredcancelledopensuperseded' then raise exception 'FAIL: missed revision handling'; end if;
  raise notice 'PASS: a revision the expert misses cancels their held pay and puts the item back in the pool';
end $$;

-- ===== cancelling before payment =====
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2301'); set role authenticated;
do $$ declare w uuid; begin w := app.save_work_order(null, current_setting('t.org')::uuid, pg_temp.wtask('A task we will cancel')); perform app.submit_work_order(w); perform set_config('t.w4', w::text, false); end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2301'); set role authenticated;
do $$ begin perform app.task_from_work_order(current_setting('t.w4')::uuid); perform set_config('t.q4', app.quote_work_order(current_setting('t.w4')::uuid, 'One task, quoted so it can be cancelled.')::text, false); end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2301'); set role authenticated;
select set_config('t.inv4', app.decide_work_quote(current_setting('t.q4')::uuid, true), false);
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2302'); set role authenticated;
do $$ begin perform pg_temp.fails(format('select app.cancel_work_order(%L, %L)', current_setting('t.w4'), 'Changed our minds'), 'owner'); end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2301'); set role authenticated;
do $$ begin
  perform app.cancel_work_order(current_setting('t.w4')::uuid, 'Changed our minds');
  if pg_temp.v(format('select (select status from app.invoices where number = %L) || (select status from app.projects where id = %L)', current_setting('t.inv4'), current_setting('t.w4'))) <> 'voidclosed' then raise exception 'FAIL: cancel'; end if;
  perform pg_temp.fails(format('select app.cancel_work_order(%L, %L)', current_setting('t.w2'), 'Too late to cancel now'), 'contact Cupel');
  raise notice 'PASS: only an owner cancels, only before paying; the invoice is voided';
end $$;

-- ===== Cupel voids an unpaid invoice after 30 days =====
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2301'); set role authenticated;
do $$ declare w uuid; begin w := app.save_work_order(null, current_setting('t.org')::uuid, pg_temp.wtask('A task left unpaid')); perform app.submit_work_order(w); perform set_config('t.w5', w::text, false); end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2301'); set role authenticated;
do $$ begin perform app.task_from_work_order(current_setting('t.w5')::uuid); perform set_config('t.q5', app.quote_work_order(current_setting('t.w5')::uuid, 'One task, quoted and then left unpaid.')::text, false); end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2301'); set role authenticated;
select set_config('t.inv5', app.decide_work_quote(current_setting('t.q5')::uuid, true), false);
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2301'); set role authenticated;
do $$ begin
  perform app.void_invoice(current_setting('t.inv5'), 'Unpaid for 30 days; closing it.');
  if pg_temp.v(format('select status || closed_reason from app.projects where id = %L', current_setting('t.w5'))) not like 'closedCancelled by Cupel%' then raise exception 'FAIL: voiding the invoice did not close the work'; end if;
  if pg_temp.v(format('select count(*) from app.paid_tasks where project_id = %L and status <> ''closed''', current_setting('t.w5'))) <> '0' then raise exception 'FAIL: its draft task stayed open'; end if;
  raise notice 'PASS: Cupel voids an unpaid invoice and the work closes with the reason recorded';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000b2303'); set role authenticated;
do $$ begin
  perform pg_temp.fails('select app.admin_work_board()', 'administrator');
  perform pg_temp.fails(format('select app.work_file(''delivery'', %L)', current_setting('t.d')), 'not found');
  raise notice 'PASS: outsiders get neither the board nor deliveries';
end $$;
reset role;
do $$ begin raise notice 'ALL 2.3 TESTS PASSED'; end $$;
