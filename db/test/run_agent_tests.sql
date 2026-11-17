-- AgentTrust tests: run after run_tests.sql in the same database (reuses its people and organisations).
\set ON_ERROR_STOP 1
\set QUIET 1
\pset tuples_only on
create or replace function pg_temp.act(u text) returns void language plpgsql as $$
begin perform set_config('request.jwt.claims', json_build_object('sub', u)::text, false); end $$;
insert into app.profiles(id, full_name) values ('00000000-0000-0000-0000-0000000000a2', 'Admin Two');
insert into app.platform_roles(user_id, role) values ('00000000-0000-0000-0000-0000000000a2', 'admin');
select set_config('t.orgA', (select id::text from app.organizations where name = 'Org A'), false);

-- 1. registration and ownership
select pg_temp.act('00000000-0000-0000-0000-0000000000c1'); set role authenticated;
do $$ declare ag uuid; v uuid; begin
  ag := app.register_agent(current_setting('t.orgA')::uuid, 'RepoFixer', 'Fixes failing tests in Python repositories', '00000000-0000-0000-0000-0000000000c1');
  v := app.add_agent_version(ag, 'v1', 'example-model', '2026-10', 'custom', 'python3.12', '["git", "pytest"]', '{"network": false, "write_paths": ["/workspace"]}', array['software-engineering']);
  perform set_config('t.ag', ag::text, false); perform set_config('t.v1', v::text, false);
  raise notice 'PASS: organisation member registered an agent and a versioned configuration';
end $$;
do $$ begin perform app.record_agent_run(current_setting('t.v1')::uuid, 'software-engineering', 'repo-fix-v1', '{}', '{}', '{}', '{}', '{"image": "x"}', true);
  raise exception 'FAIL: owner graded their own agent';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'PASS: an owner cannot record evaluation runs for their own agent'; end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000c2'); set role authenticated;
do $$ begin
  if (select count(*) from app.agents) <> 0 then raise exception 'FAIL: another organisation sees the agent'; end if;
  begin perform app.add_agent_version(current_setting('t.ag')::uuid, 'evil', 'm', '1', 'f', 'r', '[]', '{}', array['software-engineering']); raise exception 'FAIL: outsider added a version';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform app.record_agent_incident(current_setting('t.ag')::uuid, 'low', 'spam'); raise exception 'FAIL: outsider filed an incident';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  raise notice 'PASS: another organisation cannot see, change or report on the agent';
end $$;

-- 2 and 3. independent, repeated evaluation runs with recorded conditions
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000b1'); set role authenticated;
do $$ declare i int; begin
  begin perform app.record_agent_run(current_setting('t.v1')::uuid, 'software-engineering', 'repo-fix-v1', '{"task": 1}', '{"tests": "pass"}', '{"tests": "pass"}', '{}', '{}', true);
    raise exception 'FAIL: run without a recorded environment accepted';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  for i in 1..4 loop
    perform app.record_agent_run(current_setting('t.v1')::uuid, 'software-engineering', 'repo-fix-v1', jsonb_build_object('task', i), '{"tests": "pass"}',
      jsonb_build_object('tests', case when i = 4 then 'fail' else 'pass' end), '{"steps": 12}', '{"image": "cupel-eval:1", "isolated": true, "network": false}',
      i <> 4, 90000 + i * 1000, 40, 18000);
  end loop;
  raise notice 'PASS: evaluator recorded 4 repeated runs (3 passed) with environment, cost and duration';
end $$;

-- 4 and 5. security review and passport issuance with two-person approval
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000a1'); set role authenticated;
do $$ begin perform app.approve_agent_passport(current_setting('t.v1')::uuid, 'software-engineering', 'Python repositories only; no network access tested.');
  raise exception 'FAIL: approved without ownership check';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'PASS: no approval before ownership is verified (%)', sqlerrm; end $$;
do $$ begin perform app.verify_agent_ownership(current_setting('t.ag')::uuid, 'Signed letter from Org A owner on file');
  begin perform app.approve_agent_passport(current_setting('t.v1')::uuid, 'software-engineering', 'Python repositories only; no network access tested.'); raise exception 'FAIL: approved without security review';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  raise notice 'PASS: no approval before a passed security review';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000b2'); set role authenticated;
do $$ begin perform app.record_agent_security_review(current_setting('t.v1')::uuid, '{"prompt_injection": "resisted 5 of 5", "secrets": "none exposed", "permissions": "write limited to /workspace"}', 'high', true);
  raise notice 'PASS: independent security review recorded, risk class high'; end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000a1'); set role authenticated;
do $$ declare r text; begin
  r := app.approve_agent_passport(current_setting('t.v1')::uuid, 'software-engineering', 'Python repositories only; no network access tested.');
  if r <> 'pending second approval' then raise exception 'FAIL: high-risk agent verified by one administrator'; end if;
  r := app.approve_agent_passport(current_setting('t.v1')::uuid, 'software-engineering', 'Python repositories only; no network access tested.');
  if r <> 'pending second approval' then raise exception 'FAIL: the same administrator counted twice'; end if;
  raise notice 'PASS: high risk needs two different administrators';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000a2'); set role authenticated;
do $$ declare code text; begin
  code := app.approve_agent_passport(current_setting('t.v1')::uuid, 'software-engineering', 'Python repositories only; no network access tested.');
  perform set_config('t.acode', code, false);
  if (select status from app.agent_passports where public_code = code) <> 'conditionally_verified' then raise exception 'FAIL: a 75%% pass rate should be conditional'; end if;
  raise notice 'PASS: second administrator approved; passport % is conditionally verified at a 75%% pass rate', code;
end $$;
reset role; set role anon;
do $$ declare e jsonb; begin
  select evidence into e from app.agent_passport_verifications where public_code = current_setting('t.acode');
  if (e ->> 'runs')::int <> 4 or e -> 'environments' is null then raise exception 'FAIL: public record lacks its test conditions'; end if;
  raise notice 'PASS: the public passport shows runs, pass rate and test conditions';
end $$;

-- 6. a new version is not covered by the old passport
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000c1'); set role authenticated;
do $$ declare v uuid; begin
  v := app.add_agent_version(current_setting('t.ag')::uuid, 'v2', 'example-model', '2026-11', 'custom', 'python3.12', '["git", "pytest"]', '{"network": false, "write_paths": ["/workspace"]}', array['software-engineering']);
  if (select status from app.agents where id = current_setting('t.ag')::uuid) <> 'assessment_pending' then raise exception 'FAIL: agent kept its verified status after a model change'; end if;
  if exists (select 1 from app.agent_passports where agent_version_id = v) then raise exception 'FAIL: new version inherited a passport'; end if;
  raise notice 'PASS: changing the model version requires reassessment; the old passport stays tied to v1';
end $$;

-- 8 and 14. incident, emergency stop, revocation
do $$ begin
  perform app.record_agent_incident(current_setting('t.ag')::uuid, 'moderate', 'Opened a pull request outside the assigned repository');
  perform app.emergency_stop(current_setting('t.ag')::uuid, 'Unexpected writes outside the workspace');
  if (select status from app.agents where id = current_setting('t.ag')::uuid) <> 'suspended' or (select status from app.agent_passports where public_code = current_setting('t.acode')) <> 'suspended' then raise exception 'FAIL: emergency stop did not suspend everything'; end if;
  raise notice 'PASS: the owner recorded an incident and stopped the agent; its passport is suspended';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000a1'); set role authenticated;
do $$ begin
  begin perform app.approve_agent_passport(current_setting('t.v1')::uuid, 'software-engineering', 'Python repositories only; no network access tested.'); raise exception 'FAIL: suspended agent approved';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform app.set_agent_passport_status(current_setting('t.acode'), 'revoked', 'Confirmed writes outside the workspace');
  if (select count(*) from app.audit_log where action like 'agent.%') < 12 then raise exception 'FAIL: agent actions missing from the audit log'; end if;
  raise notice 'PASS: a suspended agent cannot be approved; revocation recorded; % agent actions in the audit log', (select count(*) from app.audit_log where action like 'agent.%');
end $$;
reset role;
\echo ALL AGENTTRUST TESTS PASSED
