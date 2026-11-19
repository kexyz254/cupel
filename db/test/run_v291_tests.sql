-- Cupel 2.9.1 database checks: administrators and project leads post frontier briefs; a project lead changes only their own; an administrator
-- corrects a task's title, domain or brief; the three frontier assessments and the three frontier starter tasks are in place and global.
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
create or replace function pg_temp.brief(d text, t text) returns jsonb language sql as $$
  select jsonb_build_object('domain', d, 'title', t,
    'problem', 'Release engineers at a hardware vendor check timing reports by hand before every tape-out; a missed false path costs a respin of the chip.',
    'shape', repeat('The agent writes /app/work/sta.py, which reads a netlist, constraints and a library from standard input and prints the worst slack per clock domain. ', 2),
    'answer', 'The verifier compares every slack exactly in picoseconds and the critical path endpoints; the hidden bank covers multicycle and false paths.',
    'why_hard', 'Agents ignore generated clocks and treat false paths as ordinary, so the worst path they report is not the real one.', 'limits', '')
$$;
reset role;
insert into app.profiles(id, email, full_name) values
  ('00000000-0000-0000-0000-0000000a2911', 'v291admin@cupel.test', 'Brief Admin'), ('00000000-0000-0000-0000-0000000b2911', 'v291lead@cupel.test', 'Pod Lead'),
  ('00000000-0000-0000-0000-0000000c2911', 'v291exp@cupel.test', 'Plain Expert'), ('00000000-0000-0000-0000-0000000d2911', 'v291old@cupel.test', 'Closed Lead'),
  ('00000000-0000-0000-0000-0000000e2911', 'v291client@cupel.test', 'Client Owner')
on conflict do nothing;
insert into app.platform_roles(user_id, role) values ('00000000-0000-0000-0000-0000000a2911', 'admin') on conflict do nothing;
insert into app.expert_profiles(user_id) values ('00000000-0000-0000-0000-0000000b2911'), ('00000000-0000-0000-0000-0000000c2911'), ('00000000-0000-0000-0000-0000000d2911') on conflict do nothing;
insert into app.organizations(id, name, created_by) values ('00000000-0000-0000-0000-00000000f291', 'Brief Test Org', '00000000-0000-0000-0000-0000000e2911') on conflict do nothing;
insert into app.projects(id, org_id, title, kind, status) values
  ('00000000-0000-0000-0000-00000001f291', '00000000-0000-0000-0000-00000000f291', 'Running pod', 'project', 'active'),
  ('00000000-0000-0000-0000-00000002f291', '00000000-0000-0000-0000-00000000f291', 'Closed pod', 'project', 'closed') on conflict do nothing;
insert into app.project_members(project_id, expert_id, role, assigned_by) values
  ('00000000-0000-0000-0000-00000001f291', '00000000-0000-0000-0000-0000000b2911', 'lead', '00000000-0000-0000-0000-0000000a2911'),
  ('00000000-0000-0000-0000-00000001f291', '00000000-0000-0000-0000-0000000c2911', 'expert', '00000000-0000-0000-0000-0000000a2911'),
  ('00000000-0000-0000-0000-00000002f291', '00000000-0000-0000-0000-0000000d2911', 'lead', '00000000-0000-0000-0000-0000000a2911') on conflict do nothing;

select set_config('t.sw01', (select id::text from app.frontier_briefs where code = 'FB-SW-01'), false);
-- ===== who may post =====
select pg_temp.as_user('00000000-0000-0000-0000-0000000c2911');
do $$ begin
  if app.is_project_lead() then raise exception 'FAIL: a pod member counted as a lead'; end if;
  perform pg_temp.fails($q$select app.save_frontier_brief(null, pg_temp.brief('hardware', 'Static timing with generated clocks'))$q$, 'project lead');
  perform pg_temp.fails($q$select app.admin_frontier_briefs()$q$, 'project lead');
  raise notice 'PASS: an expert who is not a lead cannot post or list briefs';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000d2911');
do $$ begin
  if app.is_project_lead() then raise exception 'FAIL: the lead of a closed project counted as a lead'; end if;
  perform pg_temp.fails($q$select app.save_frontier_brief(null, pg_temp.brief('hardware', 'Static timing with generated clocks'))$q$, 'project lead');
  raise notice 'PASS: leading only a closed project does not allow posting';
end $$;

-- ===== an administrator posts; codes continue the domain's numbering; the minimum lengths hold =====
select pg_temp.as_user('00000000-0000-0000-0000-0000000a2911');
do $$ declare r jsonb; begin
  r := app.save_frontier_brief(null, pg_temp.brief('hardware', 'Static timing with generated clocks'));
  if r ->> 'code' <> 'FB-HW-04' or not (r ->> 'open')::boolean then raise exception 'FAIL: admin post %', r; end if;
  perform set_config('t.admin_brief', r ->> 'id', false);
  perform pg_temp.fails($q$select app.save_frontier_brief(null, pg_temp.brief('hardware', 'Short') || '{"problem": "too short"}')$q$, 'the problem must be');
  perform pg_temp.fails($q$select app.save_frontier_brief(null, pg_temp.brief('hardware', 'Thin shape') || '{"shape": "The agent writes a script."}')$q$, 'what the agent builds must be');
  perform pg_temp.fails($q$select app.save_frontier_brief(null, pg_temp.brief('biology', 'Not a domain here'))$q$, 'twelve domains');
  raise notice 'PASS: an administrator posts FB-HW-04; thin briefs and unknown domains are refused';
end $$;
reset role;
do $$ begin
  if (select posted_by from app.frontier_briefs where code = 'FB-HW-04') <> '00000000-0000-0000-0000-0000000a2911' then raise exception 'FAIL: posted_by not recorded'; end if;
  raise notice 'PASS: the brief records who posted it';
end $$;

-- ===== a project lead posts, edits and closes their own, and nothing else =====
select pg_temp.as_user('00000000-0000-0000-0000-0000000b2911');
do $$ declare r jsonb; l jsonb; begin
  if not app.is_project_lead() then raise exception 'FAIL: the lead of an active project is not a lead'; end if;
  r := app.save_frontier_brief(null, pg_temp.brief('hardware', 'Clock-domain crossing checks on real designs'));
  if r ->> 'code' <> 'FB-HW-05' then raise exception 'FAIL: lead post %', r; end if;
  perform set_config('t.lead_brief', r ->> 'id', false);
  r := app.save_frontier_brief((r ->> 'id')::uuid, pg_temp.brief('hardware', 'Clock-domain crossing checks on real netlists'));
  if r ->> 'title' <> 'Clock-domain crossing checks on real netlists' then raise exception 'FAIL: lead edit %', r; end if;
  perform pg_temp.fails(format('select app.save_frontier_brief(%L, pg_temp.brief(%L, %L))', current_setting('t.admin_brief'), 'hardware', 'Taken over'), 'only the briefs they posted');
  perform pg_temp.fails(format('select app.set_frontier_brief_open(%L, false)', current_setting('t.admin_brief')), 'only the briefs they posted');
  perform pg_temp.fails(format('select app.save_frontier_brief(%L, pg_temp.brief(%L, %L))', current_setting('t.sw01'), 'software', 'Rewritten'), 'only the briefs they posted');
  r := app.set_frontier_brief_open(current_setting('t.lead_brief')::uuid, false);
  if (r ->> 'open')::boolean then raise exception 'FAIL: lead close'; end if;
  l := app.admin_frontier_briefs();
  if not exists (select 1 from jsonb_array_elements(l) x where x ->> 'code' = 'FB-HW-05' and (x ->> 'can_edit')::boolean and (x ->> 'mine')::boolean) then raise exception 'FAIL: the lead does not see their closed brief'; end if;
  if exists (select 1 from jsonb_array_elements(l) x where x ->> 'code' <> 'FB-HW-05' and (x ->> 'can_edit')::boolean) then raise exception 'FAIL: the lead may edit a brief they did not post'; end if;
  perform app.set_frontier_brief_open(current_setting('t.lead_brief')::uuid, true);
  raise notice 'PASS: a project lead posts FB-HW-05, edits, closes and reopens it, and cannot change other briefs';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000c2911');
do $$ begin
  if not exists (select 1 from jsonb_array_elements(app.frontier_briefs_list()) x where x ->> 'code' = 'FB-HW-05') then raise exception 'FAIL: the lead''s brief is not public'; end if;
  raise notice 'PASS: a brief a project lead posts is on the public list at once';
end $$;

-- ===== an administrator closes any brief; a closed brief leaves the public list; the audit log has every step =====
select pg_temp.as_user('00000000-0000-0000-0000-0000000a2911');
do $$ declare l jsonb; begin
  perform app.set_frontier_brief_open(current_setting('t.lead_brief')::uuid, false);
  if exists (select 1 from jsonb_array_elements(app.frontier_briefs_list()) x where x ->> 'code' = 'FB-HW-05') then raise exception 'FAIL: a closed brief is public'; end if;
  l := app.admin_frontier_briefs();
  if (select x ->> 'posted_by' from jsonb_array_elements(l) x where x ->> 'code' = 'FB-HW-05') <> 'Pod Lead' then raise exception 'FAIL: admin does not see who posted'; end if;
  if exists (select 1 from jsonb_array_elements(l) x where not (x ->> 'can_edit')::boolean) then raise exception 'FAIL: an administrator cannot edit every brief'; end if;
  raise notice 'PASS: an administrator closes a lead''s brief and sees who posted it';
end $$;
reset role;
do $$ begin
  if (select count(*) from app.audit_log where action like 'frontier.brief_%' and entity_id in (current_setting('t.lead_brief'), current_setting('t.admin_brief'))) < 5 then raise exception 'FAIL: audit log'; end if;
  if (select detail ->> 'as' from app.audit_log where action = 'frontier.brief_post' and entity_id = current_setting('t.lead_brief')) <> 'project_lead' then raise exception 'FAIL: the log does not say a project lead posted'; end if;
  raise notice 'PASS: every brief step is in the audit log, and a project lead''s post says so';
end $$;

-- ===== the domain of a brief with tasks stays; an administrator corrects a task's title, domain and brief =====
reset role;
insert into app.frontier_tasks(id, author_id, brief_id, domain, title) values
  ('00000000-0000-0000-0000-00000003f291', '00000000-0000-0000-0000-0000000c2911', current_setting('t.admin_brief')::uuid, 'hardware', 'Timing task');
select pg_temp.as_user('00000000-0000-0000-0000-0000000a2911');
do $$ declare r jsonb; begin
  perform pg_temp.fails(format('select app.save_frontier_brief(%L, pg_temp.brief(%L, %L))', current_setting('t.admin_brief'), 'software', 'Moved'), 'its domain stays');
  r := app.admin_edit_frontier_task('00000000-0000-0000-0000-00000003f291', '{"title": "Static timing with generated clocks, v1"}');
  if r ->> 'title' <> 'Static timing with generated clocks, v1' then raise exception 'FAIL: title edit %', r; end if;
  perform pg_temp.fails($q$select app.admin_edit_frontier_task('00000000-0000-0000-0000-00000003f291', jsonb_build_object('brief_id', current_setting('t.sw01')))$q$, 'not in this domain');
  r := app.admin_edit_frontier_task('00000000-0000-0000-0000-00000003f291', '{"domain": "software"}');
  if r ->> 'domain' <> 'software' or r -> 'brief' is not null and jsonb_typeof(r -> 'brief') <> 'null' then raise exception 'FAIL: a domain change kept a brief from another domain: %', r -> 'brief'; end if;
  r := app.admin_edit_frontier_task('00000000-0000-0000-0000-00000003f291', jsonb_build_object('brief_id', current_setting('t.sw01')));
  if r -> 'brief' ->> 'code' <> 'FB-SW-01' then raise exception 'FAIL: brief link %', r -> 'brief'; end if;
  perform pg_temp.fails($q$select app.admin_edit_frontier_task('00000000-0000-0000-0000-00000003f291', '{"title": "x"}')$q$, '3 to 200');
  raise notice 'PASS: a brief with tasks keeps its domain; an administrator corrects a task''s title, domain and brief';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000b2911');
do $$ begin
  perform pg_temp.fails($q$select app.admin_edit_frontier_task('00000000-0000-0000-0000-00000003f291', '{"title": "Lead rename"}')$q$, 'only an administrator');
  raise notice 'PASS: a project lead cannot edit an uploaded task';
end $$;

-- ===== the three frontier assessments and the three frontier starter tasks =====
reset role;
do $$ declare c text; begin
  foreach c in array array['frontier-sw', 'frontier-sci', 'frontier-ml'] loop
    if not exists (select 1 from app.assessment_templates where code = c) then raise exception 'FAIL: template % missing', c; end if;
    if (select jsonb_array_length(k.key -> 'defects') from app.assessment_keys k join app.assessment_templates t on t.id = k.template_id where t.code = c) <> 11 then raise exception 'FAIL: % should plant 11 defects', c; end if;
    if (select brief::text from app.assessment_templates where code = c) ~* 'kenya|nairobi|m-?pesa|\mKES\M|shilling|sacco|safaricom' then raise exception 'FAIL: % is not global', c; end if;
  end loop;
  if (select count(*) from app.paid_tasks where code in ('S-0019', 'S-0020', 'S-0021') and kind = 'starter' and status = 'open' and pay_cents = 0 and level = 'expert') <> 3 then raise exception 'FAIL: the frontier starter tasks are not open'; end if;
  if (select count(*) from app.task_blobs b join app.paid_tasks t on t.id = b.ref_id where b.kind = 'starter' and t.code in ('S-0019', 'S-0020', 'S-0021') and b.size_bytes > 3000 and t.starter_name like '%-bundle.zip') <> 3 then raise exception 'FAIL: the flawed bundles are not attached'; end if;
  if (select count(*) from app.task_solutions s join app.paid_tasks t on t.id = s.task_id where t.code in ('S-0019', 'S-0020', 'S-0021') and s.solution like 'HIDDEN SOLUTION, S-00%') <> 3 then raise exception 'FAIL: hidden solutions'; end if;
  if exists (select 1 from app.paid_tasks where code in ('S-0019', 'S-0020', 'S-0021') and (title || summary || instructions || context || requirements::text || examples) ~* 'kenya|nairobi|m-?pesa|\mKES\M|shilling|sacco|safaricom') then raise exception 'FAIL: a frontier starter task is not global'; end if;
  raise notice 'PASS: three global frontier assessments (11 defects each) and three global frontier starter tasks with their flawed bundles and hidden solutions';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000c2911');
do $$ begin
  perform pg_temp.fails($q$select count(*) from app.task_solutions$q$, 'permission denied');
  if (select count(*) from app.assessment_keys k join app.assessment_templates t on t.id = k.template_id where t.code like 'frontier-%') <> 0 then raise exception 'FAIL: an expert reads a frontier answer key'; end if;
  if (select count(*) from app.assessment_templates where code like 'frontier-%') <> 3 then raise exception 'FAIL: an expert cannot see the frontier assessments'; end if;
  raise notice 'PASS: experts see the three frontier assessments but not their keys, and cannot read hidden solutions';
end $$;
reset role;
do $$ begin raise notice 'ALL 2.9.1 DATABASE TESTS PASSED'; end $$;
