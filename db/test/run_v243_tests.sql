-- Cupel 2.4.3 database tests: paid calibration work reviewed automatically (accept records the pay; changes twice, then
-- Cupel decides), only by the server and never for client work; overturning cancels the pay (not once it is in a payout)
-- and reopens the task; the budget leaves cancelled pay out; the switches. Runs after the 2.4.1 suite (see db/test/run.sh).
\set ON_ERROR_STOP 1
\set QUIET 1
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', json_build_object('sub', u)::text, false); execute 'set role authenticated'; end $$;
create or replace function pg_temp.as_service() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', false); execute 'set role service_role'; end $$;
create or replace function pg_temp.v(q text) returns text language plpgsql security definer as $$ declare r text; begin execute q into r; return r; end $$;
create or replace function pg_temp.zip(n int default 0) returns text language sql as $$ select encode(decode('504b0506' || repeat('00', 18) || lpad(to_hex(n), 2, '0'), 'hex'), 'base64') $$;
create or replace function pg_temp.fails(q text, expect text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then
    if expect <> '' and sqlerrm not ilike '%' || expect || '%' then raise exception 'FAIL: % gave "%" (wanted "%")', q, sqlerrm, expect; end if;
    return;
  end;
  raise exception 'FAIL: this should have been refused: %', q;
end $$;
create or replace function pg_temp.hand_in(u text, c uuid, n int) returns uuid language plpgsql as $$
declare s uuid;
begin
  perform pg_temp.as_service();
  perform app.store_task_precheck(c, encode(sha256(decode(pg_temp.zip(n), 'base64')), 'hex'), '{"ok": true}', 'off', null);
  perform pg_temp.as_user(u);
  s := app.submit_task_work(c, 'answer.zip', pg_temp.zip(n), '[]', '{"ok": true}', 'Attempt ' || n, '{}');
  return s;
end $$;
create or replace function pg_temp.task(code text) returns uuid language sql security definer as $$ select id from app.paid_tasks where code = $1 $$;
create or replace function pg_temp.auto(s uuid, d text, sc int) returns text language plpgsql as $$
declare r text; begin perform pg_temp.as_service(); r := app.auto_review_paid(s, d, sc, 'Reviewed automatically by Cupel''s checker. Feedback for the expert.'); return r; end $$;

insert into app.profiles(id, full_name, email) values
  ('00000000-0000-0000-0000-0000000a2431', 'Paid Admin', 'padmin@cupel.test'), ('00000000-0000-0000-0000-0000000e2431', 'Paid Expert', 'pexp@cupel.test');
insert into app.platform_roles(user_id, role) values ('00000000-0000-0000-0000-0000000a2431', 'admin');
update app.task_settings set monthly_budget_cents = 1000000;   -- earlier suites used this month's test budget
insert into app.expert_profiles(user_id, status) values ('00000000-0000-0000-0000-0000000e2431', 'verified');
insert into app.passports(public_code, expert_id, domain_id, weighted_score, level, expires_at) values ('CP-PAID24301', '00000000-0000-0000-0000-0000000e2431', 'data-science', 3.5, 'verified', now() + interval '1 year');
insert into app.paid_tasks(code, domain_id, title, summary, instructions, requirements, deliverable, required_files, rubric, kind, pay_cents, level, hours_allowed, est_minutes, status, published_at)
values ('T-2431', 'data-science', 'Count rows by month', 'Count rows per month in a CSV.', 'Write count_by_month(path) and test it.', '[{"id": "R1", "text": "count.py defines count_by_month"}]',
        'count.py in a zip', '{count.py}', '[{"id": "C1", "criterion": "Correct", "weight": 100}]', 'practice', 400, 'basic', 24, 30, 'open', now());

-- ===== accepted automatically, pay recorded =====
do $$ declare c uuid; s uuid; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000e2431');
  perform app.accept_task_terms('tasks-2026-11c');
  c := app.claim_paid_task(pg_temp.task('T-2431'));
  s := pg_temp.hand_in('00000000-0000-0000-0000-0000000e2431', c, 31);
  perform pg_temp.fails(format('select app.auto_review_paid(%L, %L, 5, %L)', s, 'accepted', 'I approve my own paid work, thanks.'), 'permission');
  if pg_temp.auto(s, 'accepted', 4) <> 'accepted' then raise exception 'FAIL: not accepted'; end if;
  if pg_temp.v(format('select status || amount_cents from app.task_earnings where claim_id = %L', c)) <> 'available400' then raise exception 'FAIL: pay not recorded'; end if;
  if pg_temp.v($q$select status from app.paid_tasks where code = 'T-2431'$q$) <> 'done' then raise exception 'FAIL: task not done'; end if;
  raise notice 'PASS: only the server records it; paid calibration work accepted automatically records its pay at once';
end $$;

-- ===== the owner overturns it before payout: pay cancelled, task open again, budget leaves it out =====
do $$ declare rid uuid; out jsonb; b0 int; b1 int; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2431');
  b0 := pg_temp.v($q$select app.task_budget() ->> 'earned_cents'$q$)::int;
  rid := (select x ->> 'review_id' from jsonb_array_elements(app.admin_auto_reviews(50)) x where x -> 'task' ->> 'code' = 'T-2431' limit 1)::uuid;
  if (select x ->> 'kind' || (x ->> 'pay_cents') || (x -> 'pay' ->> 'status') from jsonb_array_elements(app.admin_auto_reviews(50)) x where (x ->> 'review_id')::uuid = rid) <> 'practice400available' then raise exception 'FAIL: list row'; end if;
  out := app.overturn_auto_review(rid, 'The function ignores the header row, which R1 needs.');
  if (out ->> 'pay_cancelled_cents')::int <> 400 then raise exception 'FAIL: %', out; end if;
  b1 := pg_temp.v($q$select app.task_budget() ->> 'earned_cents'$q$)::int;
  if b1 <> b0 - 400 then raise exception 'FAIL: budget % -> %', b0, b1; end if;
  if pg_temp.v($q$select status from app.paid_tasks where code = 'T-2431'$q$) <> 'open' then raise exception 'FAIL: task not reopened'; end if;
  if pg_temp.v($q$select e.status from app.task_earnings e join app.task_claims c on c.id = e.claim_id join app.paid_tasks t on t.id = c.task_id where t.code = 'T-2431'$q$) <> 'cancelled' then raise exception 'FAIL: pay not cancelled'; end if;
  raise notice 'PASS: overturning a paid acceptance before payout cancels the pay, reopens the task and frees the budget';
end $$;

-- ===== not once the pay is in a payout request =====
do $$ declare c uuid; s uuid; rid uuid; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000e2431');
  c := app.claim_paid_task(pg_temp.task('T-2431'));
  s := pg_temp.hand_in('00000000-0000-0000-0000-0000000e2431', c, 32);
  perform pg_temp.auto(s, 'accepted', 5);
  execute 'reset role';
  insert into app.task_payouts(worker_id, amount_cents, method, destination) values ('00000000-0000-0000-0000-0000000e2431', 400, 'mpesa', '0700000000');
  update app.task_earnings set payout_id = (select id from app.task_payouts where worker_id = '00000000-0000-0000-0000-0000000e2431' order by requested_at desc limit 1) where claim_id = c;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2431');
  rid := pg_temp.v(format('select id from app.task_reviews where submission_id = %L', s))::uuid;
  perform pg_temp.fails(format('select app.overturn_auto_review(%L, %L)', rid, 'Too late to be overturned now.'), 'payout request');
  raise notice 'PASS: an automatic acceptance whose pay is in a payout request cannot be overturned';
end $$;

-- ===== changes twice, then Cupel decides; client work and the switch =====
do $$ declare c uuid; s uuid; begin
  execute 'reset role'; update app.paid_tasks set status = 'open' where code = 'T-2431';
  delete from app.task_earnings where claim_id in (select c2.id from app.task_claims c2 join app.paid_tasks t on t.id = c2.task_id where t.code = 'T-2431' and c2.status = 'accepted') and payout_id is not null;
  update app.task_claims set status = 'rejected' where task_id = (select id from app.paid_tasks where code = 'T-2431') and status = 'accepted';
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000e2431');
  c := app.claim_paid_task(pg_temp.task('T-2431'));
  s := pg_temp.hand_in('00000000-0000-0000-0000-0000000e2431', c, 33);
  if pg_temp.auto(s, 'changes', null) <> 'changes' then raise exception 'FAIL: first changes'; end if;
  s := pg_temp.hand_in('00000000-0000-0000-0000-0000000e2431', c, 34);
  if pg_temp.auto(s, 'changes', null) <> 'changes' then raise exception 'FAIL: second changes'; end if;
  s := pg_temp.hand_in('00000000-0000-0000-0000-0000000e2431', c, 35);
  if pg_temp.auto(s, 'changes', null) <> 'rejected' then raise exception 'FAIL: a third miss on paid work ends the claim automatically (2.5.3)'; end if;
  if pg_temp.v(format('select status from app.task_claims where id = %L', c)) <> 'rejected' then raise exception 'FAIL: the claim has ended'; end if;
  if pg_temp.v(format('select t.status from app.paid_tasks t join app.task_claims c on c.task_id = t.id where c.id = %L', c)) <> 'open' then raise exception 'FAIL: the task is open again'; end if;
  perform pg_temp.as_service();
  perform pg_temp.fails($q$select app.auto_review_paid((select s.id from app.task_submissions s join app.task_claims c on c.id = s.claim_id join app.paid_tasks t on t.id = c.task_id where t.kind <> 'practice' limit 1), 'accepted', 4, 'Reviewed automatically: should be refused.')$q$, '');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000e2431');
  perform pg_temp.fails($q$select app.set_auto_review('practice', false)$q$, 'administrator');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2431');
  perform app.set_auto_review('practice', false);
  if app.auto_review_on('practice') or not app.auto_review_on('starter') then raise exception 'FAIL: switches'; end if;
  perform pg_temp.as_service();
  if app.auto_review_paid(s, 'accepted', 4, 'Reviewed automatically: switched off now.') <> 'off' then raise exception 'FAIL: switch ignored'; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2431');
  perform app.set_auto_review('practice', true);
  raise notice 'PASS: paid work is sent back at most twice automatically, then the claim ends and the task reopens; client work is never automatic; each kind has its own switch';
end $$;

reset role;
do $$ begin raise notice 'ALL 2.4.3 TESTS PASSED'; end $$;
