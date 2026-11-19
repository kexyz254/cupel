-- Cupel 2.5.1 database tests: the twelve assessments at version 2.0 with keys holding decoys and model answers; a
-- candidate whose work is open when a new version arrives keeps the old version (and can still read it); new starts get
-- the new version; the archived copy is never offered. Runs after the other suites (see db/test/run.sh).
\set ON_ERROR_STOP 1
\set QUIET 1
create or replace function pg_temp.act(u text) returns void language plpgsql as $$
begin perform set_config('request.jwt.claims', json_build_object('sub', u)::text, false); end $$;
create or replace function pg_temp.pf() returns jsonb language sql as $$
  select '{"rules_read": true, "own_work": true, "no_confidential": true, "live_call": true, "time_ok": true}'::jsonb $$;
reset role;
insert into app.profiles(id, full_name) values ('00000000-0000-0000-0000-0000000e2511', 'Version Candidate'), ('00000000-0000-0000-0000-0000000e2512', 'Later Candidate');

do $$ begin
  if (select count(*) from app.assessment_templates where active and version in ('2.0', '2.1')) <> 12 then raise exception 'FAIL: twelve assessments at 2.0 or later (finance-reasoning 2.1 since 2.9.3)'; end if;
  if (select count(*) from app.assessment_keys k join app.assessment_templates t on t.id = k.template_id
      where t.version in ('2.0', '2.1') and t.active and k.key ? 'decoys' and length(k.key -> 'model_answers' ->> 'p1') > 100 and length(k.key -> 'model_answers' ->> 'p2') > 100
        and jsonb_array_length(k.key -> 'defects') >= 11) <> 12 then raise exception 'FAIL: every key has at least 11 defects, decoys and model answers for both parts'; end if;
  if exists (select 1 from app.assessment_templates t where t.version in ('2.0', '2.1') and t.active and (t.brief -> 'parts' -> 0 ->> 'prompt') not similar to '%(false claim|counts against you|Calling a sound item|do not invent|do not mark correct)%') then
    raise exception 'FAIL: every Part 1 warns that false claims count'; end if;
  if (select (r -> 'bands') from app.assessment_templates t, jsonb_array_elements(t.rubric) r where t.code = 'code-tasks' and (r ->> 'objective')::boolean) <> '[3, 6, 9, 12]'::jsonb then raise exception 'FAIL: harder bands'; end if;
  if (select brief -> 'parts' -> 0 ->> 'material' from app.assessment_templates where code = 'eval-items') not like '%Q12. Estimate the number of piano tuners%' then raise exception 'FAIL: the new material'; end if;
  raise notice 'PASS: all twelve assessments are at 2.0, with harder bands and keys holding decoys and model answers for both parts';
end $$;

-- a candidate starts version 2.0, then a later version arrives: their open work stays on 2.0
select pg_temp.act('00000000-0000-0000-0000-0000000e2511'); set role authenticated;
create temp table v251(a uuid);
grant all on v251 to authenticated;
insert into v251 select app.start_assessment('fact-check', pg_temp.pf(), 'Careful checker', array['https://example.com/me'], 10);
reset role;
do $$ declare a uuid := (select a from v251); arch uuid; begin
  arch := app.archive_template_version('fact-check');
  update app.assessment_templates set version = '2.1', brief = jsonb_set(brief, '{parts,0,prompt}', '"A NEWER PART 1"') where code = 'fact-check';
  if (select t.code from app.assessment_assignments x join app.assessment_templates t on t.id = x.template_id where x.id = a) <> 'fact-check@2.0' then raise exception 'FAIL: open work moved to the archived version'; end if;
  if (select active from app.assessment_templates where code = 'fact-check@2.0') then raise exception 'FAIL: the archive is never offered'; end if;
  if not exists (select 1 from app.assessment_keys where template_id = arch and key ? 'model_answers') then raise exception 'FAIL: the archive keeps its key'; end if;
  if app.archive_template_version((select t.code from app.assessment_templates t where t.active and t.code not like '%@%'
        and not exists (select 1 from app.assessment_assignments x where x.template_id = t.id and x.status in ('assigned', 'submitted', 'under_review')) order by t.code limit 1)) is not null then
    raise exception 'FAIL: no copy when no work is open'; end if;
  raise notice 'PASS: open work keeps the version it was started on, as an inactive copy with its key; no copy is made when no work is open';
end $$;
select pg_temp.act('00000000-0000-0000-0000-0000000e2511'); set role authenticated;
do $$ declare b jsonb; begin
  select t.brief into b from app.assessment_assignments x join app.assessment_templates t on t.id = x.template_id where x.id = (select a from v251);
  if b is null or b -> 'parts' -> 0 ->> 'prompt' like 'A NEWER%' then raise exception 'FAIL: the candidate can read the version they started: %', left(b::text, 120); end if;
  if exists (select 1 from app.assessment_templates where code like '%@%') and (select count(*) from app.assessment_templates where code like '%@%') <> 1 then raise exception 'FAIL: the candidate sees only their own archived version'; end if;
  raise notice 'PASS: the candidate still reads the brief of the version they started, though it is no longer offered';
end $$;
select pg_temp.act('00000000-0000-0000-0000-0000000e2512'); set role authenticated;
do $$ declare a uuid; b jsonb; begin
  if exists (select 1 from app.assessment_templates where code like '%@%') then raise exception 'FAIL: another person sees the archived version'; end if;
  a := app.start_assessment('fact-check', pg_temp.pf(), 'Later checker', array['https://example.com/later'], 10);
  select t.brief into b from app.assessment_assignments x join app.assessment_templates t on t.id = x.template_id where x.id = a;
  if b -> 'parts' -> 0 ->> 'prompt' <> 'A NEWER PART 1' then raise exception 'FAIL: a new start gets the new version'; end if;
  raise notice 'PASS: someone else never sees the archived version, and a new start gets the newest version';
end $$;
reset role;
do $$ begin raise notice 'ALL 2.5.1 TESTS PASSED'; end $$;
