-- Cupel 2.2 database tests: paid tasks for passport holders (claim lock, budget, submission, review, earnings, payouts,
-- passport counts) and the closed tables. Runs on a fresh database after every migration (see db/test/run.sh).
\set ON_ERROR_STOP 1
\set QUIET 1
create or replace function pg_temp.act(u text) returns void language plpgsql as $$
begin perform set_config('request.jwt.claims', json_build_object('sub', u)::text, false); end $$;
create or replace function pg_temp.v(q text) returns text language plpgsql security definer as $$ declare r text; begin execute q into r; return r; end $$;
-- a tiny valid zip (an empty archive is 22 bytes), base64
create or replace function pg_temp.zip() returns text language sql as $$ select encode(decode('504b0506' || repeat('00', 18), 'hex'), 'base64') $$;
-- the full check the server stores before a submission (run as the test owner, standing in for the server)
create or replace function pg_temp.pre(c text, st text default 'off', res jsonb default null) returns void language sql security definer as $$
  select app.store_task_precheck(c::uuid, encode(sha256(decode(pg_temp.zip(), 'base64')), 'hex'), '{"ok": true}', st, res) $$;
create or replace function pg_temp.task(t text, pay int, dom text default 'software-engineering') returns jsonb language sql as $$
  select jsonb_build_object('domain_id', dom, 'title', t, 'summary', 'A short practice task for the tests.', 'instructions', 'Write a function and tests that prove it works.',
    'deliverable', 'A zip with solution.py and README.md', 'required_files', jsonb_build_array('solution.py', 'README.md'),
    'rubric', jsonb_build_array(jsonb_build_object('criterion', 'Correct on the given cases', 'weight', 60), jsonb_build_object('criterion', 'Clear README', 'weight', 40)),
    'requirements', jsonb_build_array('solution.py defines total(rows)', 'README.md says how to run it'), 'context', 'Payments come from a CSV export.',
    'examples', 'total([]) == 0', 'constraints', 'Standard library only.', 'reviewer_notes', 'Check the empty case by hand.',
    'pay_cents', pay, 'level', 'standard', 'hours_allowed', 24, 'est_minutes', 60) $$;

insert into app.profiles(id, full_name, email) values
  ('00000000-0000-0000-0000-0000000a2201', 'Task Admin', 'tadmin@cupel.test'), ('00000000-0000-0000-0000-0000000e2201', 'Worker One', 'w1@cupel.test'),
  ('00000000-0000-0000-0000-0000000e2202', 'Worker Two', 'w2@cupel.test'), ('00000000-0000-0000-0000-0000000e2203', 'No Passport', 'w3@cupel.test');
insert into app.platform_roles(user_id, role) values ('00000000-0000-0000-0000-0000000a2201', 'admin');
insert into app.expert_profiles(user_id, headline) values ('00000000-0000-0000-0000-0000000e2201', 'Python developer'), ('00000000-0000-0000-0000-0000000e2202', 'Data analyst'),
  ('00000000-0000-0000-0000-0000000e2203', 'Hopeful');
-- passports for workers one (software engineering) and two (software engineering and data science), written as the owner
do $$ declare tpl uuid; a uuid; w text; dom text; begin
  select id into tpl from app.assessment_templates where code = 'code-tasks';
  for w, dom in values ('00000000-0000-0000-0000-0000000e2201', 'software-engineering'), ('00000000-0000-0000-0000-0000000e2202', 'software-engineering'), ('00000000-0000-0000-0000-0000000e2202', 'data-science') loop
    insert into app.assessment_assignments(template_id, expert_id, assigned_by, status) values (tpl, w::uuid, '00000000-0000-0000-0000-0000000a2201', 'decided') returning id into a;
    insert into app.passports(public_code, expert_id, domain_id, assignment_id, weighted_score, level, expires_at)
    values ('CP-' || upper(substr(md5(a::text), 1, 10)), w::uuid, dom, a, 3.0, 'verified', now() + interval '1 year');
  end loop;
end $$;

-- ===== the owner writes and publishes tasks =====
select pg_temp.act('00000000-0000-0000-0000-0000000e2201'); set role authenticated;
do $$ begin perform app.save_paid_task(null, pg_temp.task('Not allowed task', 500)); raise exception 'FAIL: a worker created a task';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'PASS: only an administrator creates tasks'; end $$;
do $$ begin perform 1 from app.paid_tasks; raise exception 'FAIL: a worker read the tasks table directly';
exception when insufficient_privilege then raise notice 'PASS: the task tables are closed to direct reads'; end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2201'); set role authenticated;
do $$ declare a uuid; b uuid; c uuid; d uuid; begin
  begin perform app.save_paid_task(null, (pg_temp.task('Too expensive task', 6500) - 'pay_cents') || '{"rate_cents": 9000}'); raise exception 'FAIL: an hourly rate above $70 accepted';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform app.save_paid_task(null, pg_temp.task('No rubric task', 500) || '{"rubric": []}'); raise exception 'FAIL: a task without a rubric accepted';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform app.save_paid_task(null, pg_temp.task('Bad path task', 500) || '{"required_files": ["../etc/passwd"]}'); raise exception 'FAIL: a path with .. accepted';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  a := app.save_paid_task(null, pg_temp.task('Parse a CSV of payments', 1000));
  b := app.save_paid_task(null, pg_temp.task('Clean a messy dataset', 800, 'data-science'));
  c := app.save_paid_task(null, pg_temp.task('Write unit tests for a parser', 300));
  d := app.save_paid_task(null, pg_temp.task('Find the bug in a date function', 200));
  perform set_config('t.a', a::text, false); perform set_config('t.b', b::text, false); perform set_config('t.c', c::text, false); perform set_config('t.d', d::text, false);
  if pg_temp.v($q$select code from app.paid_tasks where id = current_setting('t.a')::uuid$q$) !~ '^T-\d{4}$' then raise exception 'FAIL: task code'; end if;
  if pg_temp.v($q$select rubric -> 1 ->> 'id' from app.paid_tasks where id = current_setting('t.a')::uuid$q$) <> 'c2' then raise exception 'FAIL: rubric ids not assigned'; end if;
  if pg_temp.v($q$select requirements -> 1 ->> 'id' || (rubric -> 0 ->> 'weight') from app.paid_tasks where id = current_setting('t.a')::uuid$q$) <> 'R260' then raise exception 'FAIL: requirement ids or weights'; end if;
  begin perform app.save_paid_task(null, pg_temp.task('No requirements task', 500) || '{"requirements": []}'); raise exception 'FAIL: a task without requirements accepted';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform app.set_paid_task_status(a, 'open'); perform app.set_paid_task_status(b, 'open'); perform app.set_paid_task_status(c, 'open');
  if pg_temp.v($q$select count(*) from app.paid_tasks where status = 'open' and kind <> 'starter'$q$)::int <> 3 then raise exception 'FAIL: tasks not published'; end if;
  perform app.set_task_settings(1500, 1000);
  raise notice 'PASS: the owner creates tasks (pay $1 to $20, a rubric, safe paths), publishes three and sets a $15 budget';
end $$;

-- ===== claiming =====
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2203'); set role authenticated;
do $$ begin
  if (select count(*) from jsonb_array_elements(app.task_pool() -> 'tasks') x where x ->> 'kind' <> 'starter') <> 3 then raise exception 'FAIL: the pool does not list the open tasks'; end if;
  if (app.task_pool() -> 'tasks' -> 0 ->> 'eligible')::boolean then raise exception 'FAIL: someone without a passport is eligible'; end if;
  if (app.task_pool() -> 'tasks' -> 0) ? 'instructions' then raise exception 'FAIL: instructions shown to someone who cannot claim'; end if;
  if (app.task_pool()::text) like '%Check the empty case by hand%' then raise exception 'FAIL: the owner''s notes leak into the pool'; end if;
  perform app.accept_task_terms('tasks-2026-11e');
  begin perform app.claim_paid_task(current_setting('t.a')::uuid); raise exception 'FAIL: claimed without a passport';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; if sqlerrm not like '%passport%' then raise exception 'FAIL: wrong error: %', sqlerrm; end if; end;
  raise notice 'PASS: without a passport the pool is visible but nothing can be claimed, and instructions stay hidden';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2201'); set role authenticated;
do $$ declare c uuid; begin
  begin perform app.claim_paid_task(current_setting('t.a')::uuid); raise exception 'FAIL: claimed before accepting the terms';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; if sqlerrm not like '%terms%' then raise exception 'FAIL: wrong error: %', sqlerrm; end if; end;
  perform app.accept_task_terms('tasks-2026-11e');
  begin perform app.claim_paid_task(current_setting('t.b')::uuid); raise exception 'FAIL: claimed a data task with a software passport';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  c := app.claim_paid_task(current_setting('t.a')::uuid); perform set_config('t.c1', c::text, false);
  if pg_temp.v($q$select status from app.paid_tasks where id = current_setting('t.a')::uuid$q$) <> 'claimed' then raise exception 'FAIL: task not marked claimed'; end if;
  if (app.task_pool() -> 'tasks' -> 0 ->> 'id') = current_setting('t.a') then raise exception 'FAIL: a claimed task is still in the pool'; end if;
  begin perform app.claim_paid_task(current_setting('t.c')::uuid); raise exception 'FAIL: held two tasks at once';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; if sqlerrm not like '%release%' then raise exception 'FAIL: wrong error: %', sqlerrm; end if; end;
  raise notice 'PASS: terms first; a passport in the task''s field; one task held at a time; a claimed task leaves the pool';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2202'); set role authenticated;
do $$ begin
  perform app.accept_task_terms('tasks-2026-11e');
  begin perform app.claim_paid_task(current_setting('t.a')::uuid); raise exception 'FAIL: two people hold the same task';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  -- $10 is booked of $15: the $8 data task would go over the budget
  begin perform app.claim_paid_task(current_setting('t.b')::uuid); raise exception 'FAIL: claimed past the monthly budget';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; if sqlerrm not like '%fully booked%' then raise exception 'FAIL: wrong error: %', sqlerrm; end if; end;
  if (app.task_pool() -> 'tasks' -> 0 ->> 'bookable')::boolean then raise exception 'FAIL: an $8 task shown as bookable with $5 left'; end if;
  begin perform app.task_file('submission', gen_random_uuid()); raise exception 'FAIL: read a missing file';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  raise notice 'PASS: nobody else can take a held task, and claims stop when the month''s budget is booked';
end $$;

-- ===== submitting =====
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2201'); set role authenticated;
do $$ declare s uuid; r jsonb; begin
  begin perform app.submit_task_work(current_setting('t.c1')::uuid, 'work.zip', pg_temp.zip(), '[]', '{"ok": false}', ''); raise exception 'FAIL: submitted with failing checks';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform app.submit_task_work(current_setting('t.c1')::uuid, 'work.rar', pg_temp.zip(), '[]', '{"ok": true}', ''); raise exception 'FAIL: submitted a file that is not a zip';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform app.submit_task_work(current_setting('t.c1')::uuid, 'work.zip', pg_temp.zip(), '[]', '{"ok": true}', ''); raise exception 'FAIL: submitted without the full check';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; if sqlerrm not like '%full check%' then raise exception 'FAIL: wrong error: %', sqlerrm; end if; end;
  perform pg_temp.pre(current_setting('t.c1'), 'done', '{"summary": "R2 missing", "requirements": [{"id": "R1", "verdict": "met"}, {"id": "R2", "verdict": "not_met", "note": "No README"}], "criteria": [], "issues": [], "suggested_score": 4, "reviewer_notes": "owner only"}');
  begin perform app.submit_task_work(current_setting('t.c1')::uuid, 'work.zip', pg_temp.zip(), '[]', '{"ok": true}', ''); raise exception 'FAIL: submitted with a requirement read as not met and no explanation';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; if sqlerrm not like '%R2%' then raise exception 'FAIL: wrong error: %', sqlerrm; end if; end;
  s := app.submit_task_work(current_setting('t.c1')::uuid, 'work.zip', pg_temp.zip(), '[{"path": "solution.py", "size": 10}]', '{"ok": true, "hard": [], "flags": [], "info": []}', 'First try',
                            '{"R2": "The README is inside docs/README.md, as the task allows."}');
  if pg_temp.v($q$select overrides ->> 'R2' from app.task_submissions where claim_id = current_setting('t.c1')::uuid$q$) not like 'The README is inside%' then raise exception 'FAIL: explanation not stored'; end if;
  if pg_temp.v($q$select ai_status from app.task_submissions where claim_id = current_setting('t.c1')::uuid$q$) <> 'done' then raise exception 'FAIL: the full check did not travel with the submission'; end if;
  perform set_config('t.s1', s::text, false);
  r := app.my_task_work();
  if r -> 'claims' -> 0 ->> 'status' <> 'submitted' or r -> 'claims' -> 0 -> 'submissions' -> 0 ->> 'sha256' !~ '^[0-9a-f]{64}$' then raise exception 'FAIL: submission not recorded: %', r; end if;
  if pg_temp.v($q$select status from app.paid_tasks where id = current_setting('t.a')::uuid$q$) <> 'in_review' then raise exception 'FAIL: task not in review'; end if;
  if (app.task_file('submission', s) ->> 'size')::int <> 22 then raise exception 'FAIL: the worker cannot read back their file'; end if;
  if not app.can_run_task_ai(s) then raise exception 'FAIL: the worker cannot ask for the first look'; end if;
  begin perform app.store_task_ai(s, 'done', '{}'); raise exception 'FAIL: a worker wrote the first look';
  exception when insufficient_privilege then null; end;
  raise notice 'PASS: a zip is submitted only after the full check on that exact file; a requirement read as not met needs the worker''s explanation; the check travels with the submission';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2202'); set role authenticated;
do $$ begin
  begin perform app.task_file('submission', current_setting('t.s1')::uuid); raise exception 'FAIL: another worker downloaded the work';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  if app.can_run_task_ai(current_setting('t.s1')::uuid) then raise exception 'FAIL: another worker can trigger the first look'; end if;
  if jsonb_array_length(app.my_task_work() -> 'claims') <> 0 then raise exception 'FAIL: another worker sees the claim'; end if;
  raise notice 'PASS: another worker cannot see or download someone else''s work';
end $$;
-- the server stores the first look (service role)
reset role; set role service_role;
select app.store_task_ai(current_setting('t.s1')::uuid, 'done', '{"summary": "Looks complete", "criteria": [], "issues": [], "suggested_score": 4, "reviewer_notes": "owner only"}');
reset role; set role anon;
do $$ begin
  if (app.task_public_stats() ->> 'open')::int <> 2 or (app.task_public_stats() ->> 'max_pay_cents')::int <> 800 then raise exception 'FAIL: public stats: %', app.task_public_stats(); end if;
  raise notice 'PASS: the public site can show open tasks and the pay range, nothing else';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2201'); set role authenticated;
do $$ declare ai jsonb; begin
  if (app.my_task_work()::text) like '%Check the empty case by hand%' then raise exception 'FAIL: the owner''s notes leak to the worker'; end if;
  ai := app.my_task_work() -> 'claims' -> 0 -> 'submissions' -> 0 -> 'ai';
  if ai ->> 'summary' <> 'Looks complete' or ai ? 'suggested_score' or ai ? 'reviewer_notes' then raise exception 'FAIL: worker view of the first look: %', ai; end if;
  raise notice 'PASS: the worker sees the first look without the owner-only score suggestion';
end $$;

-- ===== review =====
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2201'); set role authenticated;
do $$ declare b jsonb; begin
  b := app.admin_task_board();
  if jsonb_array_length(b -> 'reviews') <> 1 or b -> 'reviews' -> 0 -> 'ai' ->> 'suggested_score' <> '4' then raise exception 'FAIL: review queue: %', b -> 'reviews'; end if;
  if (b -> 'budget' ->> 'reserved_cents')::int <> 1000 then raise exception 'FAIL: budget does not count the held task'; end if;
  if (app.task_file('submission', current_setting('t.s1')::uuid) ->> 'file_name') <> 'work.zip' then raise exception 'FAIL: the owner cannot download the work'; end if;
  begin perform app.review_task_submission(current_setting('t.s1')::uuid, 'accepted', null, 'Good work overall'); raise exception 'FAIL: accepted without a score';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform app.review_task_submission(current_setting('t.s1')::uuid, 'changes', null, 'ok'); raise exception 'FAIL: feedback too short accepted';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform app.review_task_submission(current_setting('t.s1')::uuid, 'changes', null, 'Add a README that explains how to run it.');
  if pg_temp.v($q$select status from app.task_claims where id = current_setting('t.c1')::uuid$q$) <> 'changes' then raise exception 'FAIL: changes not recorded'; end if;
  if pg_temp.v($q$select due_at from app.task_claims where id = current_setting('t.c1')::uuid$q$)::timestamptz < now() + interval '71 hours' then raise exception 'FAIL: no extra time after a change request'; end if;
  raise notice 'PASS: the owner sees the queue with the full first look, downloads the work, and asks for changes with feedback and 72 more hours';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2201'); set role authenticated;
do $$ declare s uuid; begin
  perform pg_temp.pre(current_setting('t.c1'), 'off');
  s := app.submit_task_work(current_setting('t.c1')::uuid, 'work-v2.zip', pg_temp.zip(), '[]', '{"ok": true}', 'Added the README');
  perform set_config('t.s2', s::text, false);
  if pg_temp.v($q$select version from app.task_submissions where id = current_setting('t.s2')::uuid$q$)::int <> 2 then raise exception 'FAIL: second version not numbered 2'; end if;
  if app.my_task_work() -> 'claims' -> 0 -> 'submissions' -> 1 -> 'review' ->> 'decision' <> 'changes' then raise exception 'FAIL: the worker does not see the earlier feedback'; end if;
  raise notice 'PASS: the worker resubmits as version 2 and keeps the earlier feedback';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2201'); set role authenticated;
do $$ begin
  begin perform app.review_task_submission(current_setting('t.s1')::uuid, 'accepted', 4, 'Older version'); raise exception 'FAIL: reviewed an old version';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform app.review_task_submission(current_setting('t.s2')::uuid, 'accepted', 4, 'Correct and clearly explained.');
  if pg_temp.v($q$select status from app.paid_tasks where id = current_setting('t.a')::uuid$q$) <> 'done' then raise exception 'FAIL: task not done'; end if;
  if pg_temp.v($q$select amount_cents from app.task_earnings where claim_id = current_setting('t.c1')::uuid$q$)::int <> 1000 then raise exception 'FAIL: earning not recorded'; end if;
  if (app.admin_task_board() -> 'budget' ->> 'earned_cents')::int <> 1000 or (app.admin_task_board() -> 'budget' ->> 'reserved_cents')::int <> 0 then raise exception 'FAIL: budget after acceptance: %', app.admin_task_board() -> 'budget'; end if;
  raise notice 'PASS: accepting the latest version with a score earns the task''s pay and moves it from booked to earned';
end $$;
reset role; set role anon;
do $$ declare v record; begin
  select * into v from app.passport_verifications where tasks_accepted > 0;
  if v.tasks_accepted <> 1 or v.task_avg_score <> 4.0 or v.domain <> 'Software Engineering and Programming' then raise exception 'FAIL: passport does not show the accepted task: %', row_to_json(v); end if;
  if (select count(*) from app.passport_verifications where tasks_accepted > 0) <> 1 then raise exception 'FAIL: the task counts on the wrong passport'; end if;
  raise notice 'PASS: the public passport check shows accepted paid tasks and their average score, in the matching field only';
end $$;

-- ===== payouts =====
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2201'); set role authenticated;
do $$ declare p uuid; begin
  begin perform app.request_task_payout('paypal', 'not-an-email'); raise exception 'FAIL: bad PayPal email accepted';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform app.request_task_payout('mpesa', '12345'); raise exception 'FAIL: bad M-PESA number accepted';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  p := app.request_task_payout('mpesa', '0712 345 678'); perform set_config('t.p1', p::text, false);
  if pg_temp.v($q$select destination from app.task_payouts where id = current_setting('t.p1')::uuid$q$) <> '0712345678' then raise exception 'FAIL: number not normalised'; end if;
  begin perform app.request_task_payout('paypal', 'w1@example.com'); raise exception 'FAIL: two payouts at once';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  if (app.my_task_summary() ->> 'available_cents')::int <> 0 then raise exception 'FAIL: requested money still shown as available'; end if;
  raise notice 'PASS: payout requests check the PayPal email or M-PESA number, one at a time, for everything earned';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2202'); set role authenticated;
do $$ begin
  begin perform app.request_task_payout('paypal', 'w2@example.com'); raise exception 'FAIL: payout with nothing earned';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform app.mark_task_payout_paid(current_setting('t.p1')::uuid, 'QWE123RTY'); raise exception 'FAIL: a worker marked a payout paid';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  raise notice 'PASS: nothing to pay out below the minimum, and only the owner records payments';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2201'); set role authenticated;
do $$ begin
  perform app.reject_task_payout(current_setting('t.p1')::uuid, 'That number is not registered for M-PESA.');
  if pg_temp.v($q$select count(*) from app.task_earnings where payout_id is null$q$)::int <> 1 then raise exception 'FAIL: rejected payout did not return the earnings'; end if;
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2201'); set role authenticated;
select set_config('t.p2', app.request_task_payout('paypal', 'W1@Example.com')::text, false);
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2201'); set role authenticated;
do $$ begin
  begin perform app.mark_task_payout_paid(current_setting('t.p2')::uuid, 'x'); raise exception 'FAIL: paid without a transaction code';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform app.mark_task_payout_paid(current_setting('t.p2')::uuid, '9ab12345cd', 'Sent from PayPal');
  if pg_temp.v($q$select status || reference from app.task_payouts where id = current_setting('t.p2')::uuid$q$) <> 'paid9AB12345CD' then raise exception 'FAIL: payout not recorded as paid'; end if;
  if (app.admin_task_board() ->> 'paid_cents')::int <> 1000 or (app.admin_task_board() ->> 'owed_cents')::int <> 0 then raise exception 'FAIL: board totals'; end if;
  raise notice 'PASS: a rejected payout returns the money to the worker''s balance; a paid one records the transaction code';
end $$;

-- ===== releasing, expiry, rejection =====
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2201'); set role authenticated;
select app.set_task_settings(10000, 1000);
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2202'); set role authenticated;
do $$ declare c uuid; begin
  c := app.claim_paid_task(current_setting('t.b')::uuid);
  perform app.release_task_claim(c);
  if pg_temp.v($q$select status from app.paid_tasks where id = current_setting('t.b')::uuid$q$) <> 'open' then raise exception 'FAIL: released task not back in the pool'; end if;
  c := app.claim_paid_task(current_setting('t.c')::uuid); perform set_config('t.c2', c::text, false);
  raise notice 'PASS: a released task goes straight back to the pool';
end $$;
reset role;
update app.task_claims set due_at = now() - interval '1 minute' where id = current_setting('t.c2')::uuid;
select pg_temp.act('00000000-0000-0000-0000-0000000e2202'); set role authenticated;
do $$ declare c uuid; begin
  perform pg_temp.pre(current_setting('t.c2'));
  begin perform app.submit_task_work(current_setting('t.c2')::uuid, 'late.zip', pg_temp.zip(), '[]', '{"ok": true}', ''); raise exception 'FAIL: submitted after the deadline';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; if sqlerrm not like '%ran out%' then raise exception 'FAIL: wrong error: %', sqlerrm; end if; end;
  perform app.my_task_work();   -- any read returns overdue tasks to the pool
  if pg_temp.v($q$select status from app.task_claims where id = current_setting('t.c2')::uuid$q$) <> 'expired' then raise exception 'FAIL: claim not expired'; end if;
  if pg_temp.v($q$select status from app.paid_tasks where id = current_setting('t.c')::uuid$q$) <> 'open' then raise exception 'FAIL: expired task not back in the pool'; end if;
  c := app.claim_paid_task(current_setting('t.c')::uuid); perform set_config('t.c3', c::text, false);
  perform pg_temp.pre(c::text);
  perform set_config('t.s3', app.submit_task_work(c, 'tests.zip', pg_temp.zip(), '[]', '{"ok": true}', '')::text, false);
  raise notice 'PASS: when the time allowed runs out the task returns to the pool and late work is refused';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000a2201'); set role authenticated;
do $$ begin
  perform app.review_task_submission(current_setting('t.s3')::uuid, 'rejected', null, 'The tests do not exercise the parser at all.', false);
  if pg_temp.v($q$select status from app.paid_tasks where id = current_setting('t.c')::uuid$q$) <> 'closed' then raise exception 'FAIL: rejected task not closed when asked'; end if;
  if pg_temp.v($q$select exists (select 1 from app.task_earnings where claim_id = current_setting('t.c3')::uuid)$q$)::boolean then raise exception 'FAIL: rejected work earned pay'; end if;
  begin perform app.save_paid_task(current_setting('t.a')::uuid, pg_temp.task('Edit a done task', 500)); raise exception 'FAIL: edited a done task';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform app.save_paid_task(current_setting('t.d')::uuid, pg_temp.task('Find the bug in a date function (v2)', 250));
  if pg_temp.v($q$select pay_cents from app.paid_tasks where id = current_setting('t.d')::uuid$q$)::int <> 250 then raise exception 'FAIL: draft not edited'; end if;
  raise notice 'PASS: rejected work earns nothing and the task can be closed; drafts can be edited, done tasks cannot';
end $$;

-- ===== client project tasks (outsourcing) =====
reset role;
insert into app.organizations(id, name, created_by) values ('00000000-0000-0000-0000-00000000c221', 'Acme Labs Secret', '00000000-0000-0000-0000-0000000a2201');
insert into app.projects(id, org_id, title, kind) values ('00000000-0000-0000-0000-00000000c222', '00000000-0000-0000-0000-00000000c221', 'Audit of 20 coding tasks', 'audit');
select pg_temp.act('00000000-0000-0000-0000-0000000a2201'); set role authenticated;
do $$ declare pj uuid; begin
  perform app.set_task_settings(0, 1000);   -- a zero practice budget: project work must still be claimable
  begin perform app.save_paid_task(null, pg_temp.task('Practice task held too long', 6500) || '{"hours_allowed": 200}'); raise exception 'FAIL: a practice task allowed more than 7 days';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; if sqlerrm not like '%client work%' then raise exception 'FAIL: wrong error: %', sqlerrm; end if; end;
  pj := app.save_paid_task(null, pg_temp.task('Review 5 client coding tasks', 15000) || '{"kind": "project", "project_id": "00000000-0000-0000-0000-00000000c222", "confidential": true, "hours_allowed": 336}');
  perform set_config('t.pj', pj::text, false);
  perform app.set_paid_task_status(pj, 'open');
  if (app.task_project_choices() -> 0 ->> 'org') <> 'Acme Labs Secret' then raise exception 'FAIL: the owner cannot pick the client project'; end if;
  if (select x -> 'project' ->> 'org' from jsonb_array_elements(app.admin_task_board() -> 'tasks') x where x ->> 'id' = pj::text) <> 'Acme Labs Secret' then raise exception 'FAIL: the board does not show the project'; end if;
  raise notice 'PASS: practice tasks allow up to 7 days; a client project task allows up to 30 days and is linked to its project for the owner';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000e2201'); set role authenticated;
do $$ declare c uuid; begin
  if app.task_pool()::text like '%Acme%' or app.task_pool()::text like '%Audit of 20%' then raise exception 'FAIL: the client''s name or project reaches workers'; end if;
  if (select x ->> 'kind' || (x ->> 'confidential') from jsonb_array_elements(app.task_pool() -> 'tasks') x where x ->> 'id' = current_setting('t.pj')) <> 'projecttrue' then raise exception 'FAIL: the pool does not mark confidential project work'; end if;
  begin perform app.claim_paid_task(current_setting('t.pj')::uuid); raise exception 'FAIL: claimed confidential work without confirming confidentiality';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; if sqlerrm not like '%confidential%' then raise exception 'FAIL: wrong error: %', sqlerrm; end if; end;
  c := app.claim_paid_task(current_setting('t.pj')::uuid, true);
  if pg_temp.v($q$select (from_budget::text || (confidential_ack_at is not null)::text) from app.task_claims where task_id = current_setting('t.pj')::uuid$q$) <> 'falsetrue' then raise exception 'FAIL: project claim recorded wrongly'; end if;
  raise notice 'PASS: workers see "confidential client project" but never the client; claiming needs a confidentiality confirmation and ignores the practice budget';
end $$;
do $$ begin raise notice 'ALL 2.2 TESTS PASSED'; end $$;
