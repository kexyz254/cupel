-- Cupel 2.8.1 database checks: an administrator removes an assessment nobody has handed in; handed-in work stays.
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
insert into app.profiles(id, email, full_name) values
  ('00000000-0000-0000-0000-0000000a2811', 'v281admin@cupel.test', 'Remove Admin'), ('00000000-0000-0000-0000-0000000c2811', 'v281c@cupel.test', 'Removed Candidate')
on conflict do nothing;
insert into app.platform_roles(user_id, role) values ('00000000-0000-0000-0000-0000000a2811', 'admin') on conflict do nothing;
insert into app.expert_profiles(user_id) values ('00000000-0000-0000-0000-0000000c2811') on conflict do nothing;
insert into app.assessment_assignments(id, template_id, expert_id, assigned_by, status) values
  ('00000000-0000-0000-0000-00000000a281', (select id from app.assessment_templates order by code limit 1), '00000000-0000-0000-0000-0000000c2811', '00000000-0000-0000-0000-0000000a2811', 'assigned'),
  ('00000000-0000-0000-0000-00000000b281', (select id from app.assessment_templates order by code limit 1), '00000000-0000-0000-0000-0000000c2811', '00000000-0000-0000-0000-0000000a2811', 'submitted');
insert into app.assessment_drafts(assignment_id, answers) values ('00000000-0000-0000-0000-00000000a281', '{"q1": "a draft"}');
insert into app.submissions(assignment_id, answers) values ('00000000-0000-0000-0000-00000000b281', '{"q1": "handed in"}');

select pg_temp.as_user('00000000-0000-0000-0000-0000000c2811');
do $$ begin
  perform pg_temp.fails($q$select app.remove_assessment('00000000-0000-0000-0000-00000000a281')$q$, 'administrator');
  raise notice 'PASS: only an administrator removes an assessment';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000a2811');
do $$ declare r jsonb; begin
  perform pg_temp.fails($q$select app.remove_assessment('00000000-0000-0000-0000-00000000b281')$q$, 'not been handed in');
  perform pg_temp.fails($q$select app.remove_assessment(gen_random_uuid())$q$, 'not found');
  r := app.remove_assessment('00000000-0000-0000-0000-00000000a281');
  if (r ->> 'removed')::boolean is not true then raise exception 'FAIL: removal should report removed: %', r; end if;
  raise notice 'PASS: an assessment not handed in is removed; handed-in work and unknown ids are refused';
end $$;
reset role;
do $$ begin
  if exists (select 1 from app.assessment_assignments where id = '00000000-0000-0000-0000-00000000a281') then raise exception 'FAIL: the assessment is still there'; end if;
  if exists (select 1 from app.assessment_drafts where assignment_id = '00000000-0000-0000-0000-00000000a281') then raise exception 'FAIL: its draft answers were left behind'; end if;
  if not exists (select 1 from app.assessment_assignments where id = '00000000-0000-0000-0000-00000000b281') then raise exception 'FAIL: handed-in work was removed'; end if;
  if not exists (select 1 from app.audit_log where action = 'assessment.remove' and entity_id = '00000000-0000-0000-0000-00000000a281'
                   and actor = '00000000-0000-0000-0000-0000000a2811' and detail ->> 'expert' = 'Removed Candidate') then
    raise exception 'FAIL: the audit log does not record who removed what'; end if;
  raise notice 'PASS: the removal takes the draft with it, leaves handed-in work alone, and the audit log keeps who removed what';
end $$;
\echo ALL 2.8.1 DATABASE TESTS PASSED
