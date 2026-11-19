-- Cupel 2.9.3 database checks: every live task, assessment and brief is global; the six tasks with a local setting are retired and
-- linked to their global replacements; work on a replaced task still counts toward a starter passport, once per task family;
-- finance-reasoning is at 2.1 (yen).
\set ON_ERROR_STOP 1
\set QUIET 1
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', json_build_object('sub', u)::text, false); execute 'set role authenticated'; end $$;
create or replace function pg_temp.task(code text) returns uuid language sql security definer as $$ select id from app.paid_tasks where code = $1 $$;
create or replace function pg_temp.zip() returns text language sql as $$ select encode(decode('504b0506' || repeat('00', 18), 'hex'), 'base64') $$;
create or replace function pg_temp.pre(c text) returns void language sql security definer as $$
  select app.store_task_precheck(c::uuid, encode(sha256(decode(pg_temp.zip(), 'base64')), 'hex'), '{"ok": true}', 'off', null) $$;
-- accept one piece of starter work; retired_too: the work was started before the task retired (the task is opened for the claim, then
-- retired again exactly as before, keeping its link to the replacement)
create or replace function pg_temp.accept(u text, code text, score int, retired_too boolean default false) returns void language plpgsql as $$
declare c uuid; s uuid; t uuid := pg_temp.task(code); was timestamptz;
begin
  if retired_too then reset role; select retired_at into was from app.paid_tasks where id = t; update app.paid_tasks set retired_at = null, status = 'open' where id = t; end if;
  perform pg_temp.as_user(u);
  perform app.accept_task_terms('tasks-2026-11e');
  c := app.claim_paid_task(t);
  perform pg_temp.pre(c::text);
  s := app.submit_task_work(c, 'work.zip', pg_temp.zip(), '[]', '{"ok": true}', 'Work.', '{}');
  if retired_too then reset role; update app.paid_tasks set retired_at = was, status = 'closed' where id = t; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2931');
  perform app.review_task_submission(s, 'accepted', score, 'Accepted.', true);
end $$;
reset role;
insert into app.profiles(id, full_name, email) values
  ('00000000-0000-0000-0000-0000000a2931', 'Admin 2.9.3', 'admin293@cupel.test'), ('00000000-0000-0000-0000-0000000f2931', 'Learner A 2.9.3', 'la293@cupel.test'),
  ('00000000-0000-0000-0000-0000000f2932', 'Learner B 2.9.3', 'lb293@cupel.test')
on conflict do nothing;
insert into app.platform_roles(user_id, role) values ('00000000-0000-0000-0000-0000000a2931', 'admin') on conflict do nothing;

-- ===== everything live is global =====
do $$ declare re text := 'kenya|kenyan|nairobi|m-?pesa|\mKES\M|shilling|sacco|safaricom|\+254|chama|mombasa|kisumu|nakuru|eldoret|KSh|boda|matatu|jamhuri|madaraka|wanjiku|otieno|kamau|njeri|wambui|achieng|mwangi|chebet|paybill';
begin
  if exists (select 1 from app.paid_tasks where retired_at is null and project_id is null
             and (title || summary || instructions || context || requirements::text || coalesce(examples, '') || coalesce(constraints, '') || coalesce(reviewer_notes, '')) ~* re) then
    raise exception 'FAIL: a live task is not global: %', (select string_agg(code, ',') from app.paid_tasks where retired_at is null and project_id is null
      and (title || summary || instructions || context || requirements::text || coalesce(examples, '') || coalesce(constraints, '')) ~* re);
  end if;
  if exists (select 1 from app.task_solutions s join app.paid_tasks t on t.id = s.task_id where t.retired_at is null and t.project_id is null and s.solution ~* re) then
    raise exception 'FAIL: a live hidden solution is not global'; end if;
  if exists (select 1 from app.assessment_templates t left join app.assessment_keys k on k.template_id = t.id where t.active and (t.brief::text || coalesce(k.key::text, '')) ~* re) then
    raise exception 'FAIL: an assessment is not global: %', (select string_agg(t.code, ',') from app.assessment_templates t left join app.assessment_keys k on k.template_id = t.id where t.active and (t.brief::text || coalesce(k.key::text, '')) ~* re); end if;
  if exists (select 1 from app.frontier_briefs where (title || problem || shape || answer || why_hard || limits) ~* re) then raise exception 'FAIL: a frontier brief is not global'; end if;
  raise notice 'PASS: every live task, hidden solution, assessment and frontier brief is global';
end $$;

-- ===== the six replacements =====
do $$ begin
  if (select count(*) from app.paid_tasks o join app.paid_tasks n on n.id = o.replaced_by
      where (o.code, n.code) in (('S-0010', 'S-0022'), ('S-0013', 'S-0023'), ('S-0016', 'S-0024'), ('S-0017', 'S-0025'), ('C-0002', 'C-0005'), ('C-0003', 'C-0006'))
        and o.retired_at is not null and o.status = 'closed' and n.retired_at is null and n.domain_id = o.domain_id and n.kind = o.kind) <> 6 then
    raise exception 'FAIL: the six originals are not retired and linked to replacements in the same field'; end if;
  if (select count(*) from app.paid_tasks where code in ('S-0022', 'S-0023', 'S-0024', 'S-0025') and kind = 'starter' and status = 'open' and pay_cents = 0 and level = 'advanced') <> 4 then
    raise exception 'FAIL: the four global starter tasks are not open'; end if;
  if (select count(*) from app.paid_tasks where code in ('C-0005', 'C-0006') and kind = 'practice' and status = 'draft' and rate_cents = app.default_rate_cents(level)
      and pay_cents = app.pay_for(rate_cents, est_minutes)) <> 2 then raise exception 'FAIL: the two calibration drafts are not priced like the others'; end if;
  -- S-0022's solution is read (with its 12 key values) and then removed on purpose by the 2.5 tests, which run first on this database
  if (select count(*) from app.task_solutions s join app.paid_tasks t on t.id = s.task_id where t.code in ('S-0023', 'S-0024', 'S-0025', 'C-0005', 'C-0006')
      and s.solution like 'HIDDEN SOLUTION, ' || t.code || '%' and cardinality(s.key_values) > 0) <> 5 then raise exception 'FAIL: hidden solutions'; end if;
  if (select count(*) from app.paid_tasks where kind = 'starter' and status = 'open') <> 12 then raise exception 'FAIL: still twelve open starter tasks'; end if;
  if (select count(*) from app.audit_log where action = 'task.replaced_by_global') <> 6 then raise exception 'FAIL: the retirements are not in the audit log'; end if;
  raise notice 'PASS: six global replacements, open or drafted as before, priced like the rest, with hidden solutions; the originals retired, linked and logged';
end $$;

-- ===== work on a replaced task still counts, once per family =====
do $$ declare u text := '00000000-0000-0000-0000-0000000f2931'; begin
  perform pg_temp.accept(u, 'S-0010', 5, true);     -- started before S-0010 retired
  perform pg_temp.accept(u, 'S-0011', 4);
  reset role;
  if (select (x ->> 'accepted')::int from jsonb_array_elements(app.starter_progress(u::uuid)) x where x ->> 'domain_id' = 'software-engineering') <> 2 then
    raise exception 'FAIL: progress does not count the replaced task'; end if;
  perform pg_temp.accept(u, 'S-0012', 4);
  reset role;
  if not exists (select 1 from app.passports where expert_id = u::uuid and domain_id = 'software-engineering' and basis = 'starter_tasks' and status = 'active'
                 and basis_detail -> 'tasks' = '["S-0010", "S-0011", "S-0012"]'::jsonb) then
    raise exception 'FAIL: accepted work on a replaced task did not count toward the passport: %', (select basis_detail from app.passports where expert_id = u::uuid); end if;
  raise notice 'PASS: accepted work on a task that was replaced still counts toward a starter passport';
end $$;
do $$ declare u text := '00000000-0000-0000-0000-0000000f2932'; p jsonb; begin
  perform pg_temp.accept(u, 'S-0010', 3, true);
  perform pg_temp.accept(u, 'S-0022', 5);           -- the global version of the same task
  perform pg_temp.accept(u, 'S-0011', 4);
  reset role;
  if exists (select 1 from app.passports where expert_id = u::uuid) then raise exception 'FAIL: a task and its replacement counted twice'; end if;
  p := app.starter_progress(u::uuid);
  if (select (x ->> 'accepted')::int || '|' || (x ->> 'avg_score') from jsonb_array_elements(p) x where x ->> 'domain_id' = 'software-engineering') <> '2|4.50' then
    raise exception 'FAIL: progress should count one family with its better score: %', p; end if;
  perform pg_temp.accept(u, 'S-0012', 4);
  reset role;
  if not exists (select 1 from app.passports where expert_id = u::uuid and domain_id = 'software-engineering' and status = 'active' and (basis_detail ->> 'count')::int = 3) then
    raise exception 'FAIL: three families should give the passport'; end if;
  raise notice 'PASS: a task and its global replacement are one family: counted once, with the better score';
end $$;

-- ===== finance-reasoning 2.1 =====
do $$ begin
  if (select version from app.assessment_templates where code = 'finance-reasoning') <> '2.1' then raise exception 'FAIL: finance-reasoning is not at 2.1'; end if;
  if (select k.key::text from app.assessment_keys k join app.assessment_templates t on t.id = k.template_id where t.code = 'finance-reasoning') not like '%161.46 JPY%' then
    raise exception 'FAIL: case 10 key'; end if;
  if (select brief -> 'parts' -> 0 ->> 'material' from app.assessment_templates where code = 'finance-reasoning') not like '%1 USD = 149.50 JPY%' then raise exception 'FAIL: case 10 text'; end if;
  if (select jsonb_array_length(k.key -> 'defects') from app.assessment_keys k join app.assessment_templates t on t.id = k.template_id where t.code = 'finance-reasoning') <> 11 then
    raise exception 'FAIL: finance-reasoning should keep 11 defects'; end if;
  raise notice 'PASS: finance-reasoning 2.1 converts euros to yen, with the key updated and 11 defects';
end $$;
reset role;
do $$ begin raise notice 'ALL 2.9.3 DATABASE TESTS PASSED'; end $$;
