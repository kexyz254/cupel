-- Cupel 2.6: assessments graded and decided by Claude (the owner's choice, 18 Nov 2026: "Claude decides everything").
-- A submitted assessment is queued. The background review run grades it with the strong model against the answer key (planted
-- defects, decoys, model answers) and the rubric anchors; near the pass line, or with low confidence, a second independent grading is
-- made and the two are averaged, as two reviewers' scores were. The decision is recorded at once (decided_by is empty, automatic is
-- true) and a pass issues the passport. The owner audits: within 14 days of the grading he can overturn a pass (the passport is
-- revoked) or a fail (the passport is issued), with a reason. The human review path stays available when automatic grading is off.

alter table app.decisions alter column decided_by drop not null;
alter table app.decisions add column if not exists automatic boolean not null default false;
alter table app.task_settings add column if not exists assessment_auto boolean not null default true;

alter table app.submissions add column if not exists auto_state text check (auto_state in ('queued', 'running', 'done', 'failed', 'skipped'));
alter table app.submissions add column if not exists auto_attempts int not null default 0;
alter table app.submissions add column if not exists auto_claimed_at timestamptz;
alter table app.submissions add column if not exists auto_error text;

create table if not exists app.assessment_gradings (
  assignment_id uuid primary key references app.assessment_assignments(id),
  scores jsonb not null,                              -- criterion id -> 0 to 4 (halves when two gradings are averaged)
  found text[] not null default '{}',                 -- planted defects the candidate found
  false_claims jsonb not null default '[]',           -- sound items or invented problems claimed as defects
  notes jsonb not null default '{}',                  -- criterion id -> one or two sentences of evidence
  summary text not null default '',                   -- for Cupel
  feedback text not null default '',                  -- for the candidate (checked for answer-key leaks)
  confidence text,
  readings int not null default 1 check (readings between 1 and 2),
  model text,
  weighted_score numeric(4, 3) not null,
  outcome text not null check (outcome in ('pass', 'fail')),
  detail jsonb,                                       -- each reading as recorded
  graded_at timestamptz not null default now(),
  overturned_at timestamptz,
  overturned_by uuid references app.profiles(id),
  overturn_reason text
);
alter table app.assessment_gradings enable row level security;
revoke all on app.assessment_gradings from anon, authenticated;

create or replace function app.assessment_auto_on() returns boolean language sql stable security definer set search_path = app as $$
  select coalesce((select assessment_auto from app.task_settings limit 1), false)
$$;
create or replace function app.set_assessment_auto(p_on boolean) returns void language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can change automatic grading'; end if;
  update app.task_settings set assessment_auto = coalesce(p_on, true);
  perform app.log('assessment.auto', 'settings', 'assessment_auto', jsonb_build_object('on', coalesce(p_on, true)));
end $$;

-- may this assessment be graded automatically? submitted (or waiting for reviewers), not decided
create or replace function app.assessment_auto_candidate(p_assignment uuid) returns boolean language sql stable security definer set search_path = app as $$
  select coalesce((select a.status in ('submitted', 'under_review') and not exists (select 1 from app.decisions d where d.assignment_id = a.id)
    and exists (select 1 from app.submissions s where s.assignment_id = a.id) from app.assessment_assignments a where a.id = p_assignment), false)
$$;

create or replace function app.queue_assessment_grading(p_assignment uuid) returns boolean language plpgsql security definer set search_path = app as $$
begin
  if not app.assessment_auto_candidate(p_assignment) then return false; end if;
  update app.submissions set auto_state = 'queued', auto_error = null, auto_attempts = case when auto_state in ('failed', 'skipped') then 0 else auto_attempts end
  where assignment_id = p_assignment and coalesce(auto_state, '') not in ('queued', 'running', 'done');
  return true;
end $$;

create or replace function app.next_assessment_grading() returns jsonb language plpgsql security definer set search_path = app as $$
declare aid uuid;
begin
  loop
    select s.assignment_id into aid from app.submissions s
    where (s.auto_state = 'queued' or (s.auto_state = 'running' and s.auto_claimed_at < now() - interval '15 minutes')
           or (s.auto_state = 'failed' and s.auto_attempts < 4 and s.auto_claimed_at < now() - interval '4 minutes'))
    order by s.submitted_at for update skip locked limit 1;
    if aid is null then return null; end if;
    if app.assessment_auto_candidate(aid) then exit; end if;
    update app.submissions set auto_state = 'skipped' where assignment_id = aid;   -- decided by hand meanwhile
    aid := null;
  end loop;
  update app.submissions set auto_state = 'running', auto_attempts = auto_attempts + 1, auto_claimed_at = now() where assignment_id = aid;
  return jsonb_build_object('assignment_id', aid, 'attempt', (select auto_attempts from app.submissions where assignment_id = aid));
end $$;

create or replace function app.finish_assessment_grading(p_assignment uuid, p_state text, p_error text default null) returns void language sql security definer set search_path = app as $$
  update app.submissions set auto_state = p_state, auto_error = left(p_error, 300) where assignment_id = p_assignment
$$;

-- what the grader needs: the brief, rubric and pass rules of the version taken, the private key, and the answers
create or replace function app.assessment_grading_inputs(p_assignment uuid) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('template', jsonb_build_object('id', t.id, 'code', t.code, 'title', t.title, 'version', t.version, 'brief', t.brief, 'rubric', t.rubric, 'pass_rules', t.pass_rules),
    'key', (select k.key from app.assessment_keys k where k.template_id = t.id), 'answers', s.answers, 'links', to_jsonb(s.links))
  from app.assessment_assignments a join app.assessment_templates t on t.id = a.template_id join app.submissions s on s.assignment_id = a.id
  where a.id = p_assignment
$$;

-- issuing a passport after a pass the server recorded (no administrator in the loop); same rules as app.issue_passport
create or replace function app.issue_passport_auto(p_assignment uuid) returns text language plpgsql security definer set search_path = app as $$
declare d app.decisions; a app.assessment_assignments; tpl app.assessment_templates; dom app.domains; code text; lvl text;
begin
  select * into d from app.decisions where assignment_id = p_assignment;
  if d.assignment_id is null or d.outcome <> 'pass' then raise exception 'a passport needs a recorded pass decision'; end if;
  if exists (select 1 from app.passports where assignment_id = p_assignment) then
    update app.passports set status = 'active', status_reason = null where assignment_id = p_assignment and status <> 'active' returning public_code into code;
    if code is null then select public_code into code from app.passports where assignment_id = p_assignment; end if;
    update app.expert_profiles set status = 'verified' where user_id = (select expert_id from app.assessment_assignments where id = p_assignment);
    return code;
  end if;
  select * into a from app.assessment_assignments where id = p_assignment;
  select * into tpl from app.assessment_templates where id = a.template_id;
  select * into dom from app.domains where id = tpl.domain_id;
  lvl := case when d.weighted_score >= (tpl.pass_rules ->> 'senior_min')::numeric then 'senior' else 'verified' end;
  code := 'CP-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
  insert into app.passports(public_code, expert_id, domain_id, specialisation_id, assignment_id, weighted_score, level, expires_at)
  values (code, a.expert_id, tpl.domain_id, tpl.specialisation_id, p_assignment, d.weighted_score, lvl, now() + make_interval(months => dom.reassess_months));
  update app.expert_profiles set status = 'verified' where user_id = a.expert_id;
  perform app.log('passport.issue', 'passport', code, jsonb_build_object('assignment', p_assignment, 'level', lvl, 'automatic', true));
  return code;
end $$;

-- the server records Claude's grading: the weighted score and the outcome follow the same rules as a decision on two reviews
create or replace function app.record_assessment_grading(p_assignment uuid, p_scores jsonb, p_found text[], p_false_claims jsonb, p_notes jsonb,
  p_summary text, p_feedback text, p_confidence text, p_readings int, p_model text, p_detail jsonb) returns jsonb
language plpgsql security definer set search_path = app as $$
declare a app.assessment_assignments; tpl app.assessment_templates; c jsonb; v numeric; score numeric := 0; wsum numeric := 0; obj_min numeric := 4; outcome text; code text;
begin
  select * into a from app.assessment_assignments where id = p_assignment for update;
  if a.id is null then raise exception 'assignment not found'; end if;
  if not app.assessment_auto_candidate(p_assignment) then return jsonb_build_object('outcome', null, 'skipped', true); end if;
  select * into tpl from app.assessment_templates where id = a.template_id;
  if jsonb_typeof(p_scores) <> 'object' then raise exception 'scores must be an object'; end if;
  for c in select * from jsonb_array_elements(tpl.rubric) loop
    if coalesce(jsonb_typeof(p_scores -> (c ->> 'id')), '') <> 'number' then raise exception 'a score is missing for %', c ->> 'id'; end if;
    v := (p_scores ->> (c ->> 'id'))::numeric;
    if v < 0 or v > 4 or v * 2 <> round(v * 2) then raise exception 'scores run from 0 to 4 in halves'; end if;
    score := score + (c ->> 'weight')::numeric * v; wsum := wsum + (c ->> 'weight')::numeric;
    if coalesce((c ->> 'objective')::boolean, false) then obj_min := least(obj_min, v); end if;
  end loop;
  score := round(score / wsum, 3);
  outcome := case when score >= (tpl.pass_rules ->> 'verified_min')::numeric and obj_min >= (tpl.pass_rules ->> 'objective_min')::numeric then 'pass' else 'fail' end;
  insert into app.assessment_gradings(assignment_id, scores, found, false_claims, notes, summary, feedback, confidence, readings, model, weighted_score, outcome, detail)
  values (p_assignment, p_scores, coalesce(p_found, '{}'), coalesce(p_false_claims, '[]'), coalesce(p_notes, '{}'), left(coalesce(p_summary, ''), 2000),
          left(coalesce(p_feedback, ''), 4000), p_confidence, coalesce(p_readings, 1), p_model, score, outcome, p_detail);
  insert into app.decisions(assignment_id, decided_by, outcome, weighted_score, agreement, automatic)
  values (p_assignment, null, outcome, score, jsonb_build_object('automatic', true, 'readings', coalesce(p_readings, 1), 'model', p_model), true);
  update app.assessment_assignments set status = 'decided' where id = p_assignment;
  if outcome = 'fail' then update app.expert_profiles set status = 'rejected' where user_id = a.expert_id and status = 'under_review';
  else code := app.issue_passport_auto(p_assignment); end if;
  perform app.log('assessment.decide', 'assignment', p_assignment::text, jsonb_build_object('outcome', outcome, 'score', score, 'automatic', true, 'readings', p_readings));
  return jsonb_build_object('outcome', outcome, 'score', score, 'passport', code);
end $$;

-- the candidate's own result, with the grader's feedback
create or replace function app.my_assessment_result(p_assignment uuid) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('outcome', d.outcome, 'weighted_score', d.weighted_score, 'automatic', d.automatic, 'decided_at', d.decided_at,
    'feedback', g.feedback, 'scores', g.scores, 'rubric', (select jsonb_agg(jsonb_build_object('id', c ->> 'id', 'name', c ->> 'name', 'weight', (c ->> 'weight')::int)) from jsonb_array_elements(t.rubric) c),
    'pass_rules', t.pass_rules, 'passport', (select public_code from app.passports p where p.assignment_id = a.id and p.status = 'active'))
  from app.assessment_assignments a join app.decisions d on d.assignment_id = a.id join app.assessment_templates t on t.id = a.template_id
  left join app.assessment_gradings g on g.assignment_id = a.id
  where a.id = p_assignment and a.expert_id = app.uid()
$$;

-- the candidate follows their own assessment in the queue
create or replace function app.my_assessment_grading_state(p_assignment uuid) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('state', s.auto_state, 'attempts', s.auto_attempts, 'decided', a.status = 'decided')
  from app.submissions s join app.assessment_assignments a on a.id = s.assignment_id where s.assignment_id = p_assignment and a.expert_id = app.uid()
$$;

-- the owner: every automatic grading, and the queue
create or replace function app.admin_assessment_gradings() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see gradings'; end if;
  return jsonb_build_object(
    'on', app.assessment_auto_on(),
    'gradings', coalesce((select jsonb_object_agg(g.assignment_id, to_jsonb(g) - 'detail' || jsonb_build_object('can_overturn', g.graded_at > now() - interval '14 days',
        'passport', (select jsonb_build_object('code', p.public_code, 'status', p.status) from app.passports p where p.assignment_id = g.assignment_id))) from app.assessment_gradings g), '{}'::jsonb),
    'queue', coalesce((select jsonb_object_agg(s.assignment_id, jsonb_build_object('state', s.auto_state, 'attempts', s.auto_attempts, 'error', s.auto_error))
        from app.submissions s where s.auto_state in ('queued', 'running', 'failed')), '{}'::jsonb));
end $$;

-- the owner overturns an automatic decision within 14 days: a pass becomes a fail (the passport is revoked), or a fail a pass (issued)
create or replace function app.overturn_assessment_grading(p_assignment uuid, p_outcome text, p_reason text) returns jsonb language plpgsql security definer set search_path = app as $$
declare g app.assessment_gradings; d app.decisions; a app.assessment_assignments; code text;
begin
  if not app.is_admin() then raise exception 'only an administrator can overturn a grading'; end if;
  if p_outcome not in ('pass', 'fail') then raise exception 'choose pass or fail'; end if;
  if coalesce(length(trim(p_reason)), 0) < 15 then raise exception 'give the reason the candidate will be told (at least 15 characters)'; end if;
  select * into g from app.assessment_gradings where assignment_id = p_assignment for update;
  if g.assignment_id is null then raise exception 'no automatic grading for this assessment'; end if;
  if g.graded_at < now() - interval '14 days' then raise exception 'automatic decisions can be overturned within 14 days'; end if;
  select * into d from app.decisions where assignment_id = p_assignment for update;
  if d.outcome = p_outcome then raise exception 'the decision is already %', p_outcome; end if;
  select * into a from app.assessment_assignments where id = p_assignment;
  update app.decisions set outcome = p_outcome, decided_by = app.uid() where assignment_id = p_assignment;
  update app.assessment_gradings set overturned_at = now(), overturned_by = app.uid(), overturn_reason = left(trim(p_reason), 1000),
    feedback = feedback || E'\n\nCupel reviewed this decision and changed it to ' || case when p_outcome = 'pass' then 'a pass' else 'not passed' end || ': ' || left(trim(p_reason), 1000)
  where assignment_id = p_assignment;
  if p_outcome = 'fail' then
    update app.passports set status = 'revoked', status_reason = 'Overturned on review by Cupel: ' || left(trim(p_reason), 900) where assignment_id = p_assignment and status <> 'revoked';
    update app.expert_profiles set status = case when exists (select 1 from app.passports where expert_id = a.expert_id and status = 'active') then 'verified' else 'rejected' end
    where user_id = a.expert_id;
  else
    code := app.issue_passport_auto(p_assignment);
  end if;
  perform app.log('assessment.overturn', 'assignment', p_assignment::text, jsonb_build_object('outcome', p_outcome, 'reason', p_reason));
  return jsonb_build_object('outcome', p_outcome, 'passport', code);
end $$;

-- assessments waiting for reviewers today are graded by the queue
update app.submissions s set auto_state = 'queued' where app.assessment_auto_candidate(s.assignment_id) and s.auto_state is null;

revoke execute on function app.assessment_auto_on(), app.set_assessment_auto(boolean), app.assessment_auto_candidate(uuid), app.queue_assessment_grading(uuid),
  app.next_assessment_grading(), app.finish_assessment_grading(uuid, text, text), app.assessment_grading_inputs(uuid), app.issue_passport_auto(uuid),
  app.record_assessment_grading(uuid, jsonb, text[], jsonb, jsonb, text, text, text, int, text, jsonb), app.my_assessment_result(uuid),
  app.admin_assessment_gradings(), app.overturn_assessment_grading(uuid, text, text), app.my_assessment_grading_state(uuid) from public;
grant execute on function app.assessment_auto_on(), app.assessment_auto_candidate(uuid), app.queue_assessment_grading(uuid), app.next_assessment_grading(),
  app.finish_assessment_grading(uuid, text, text), app.assessment_grading_inputs(uuid), app.record_assessment_grading(uuid, jsonb, text[], jsonb, jsonb, text, text, text, int, text, jsonb)
  to service_role;
grant execute on function app.set_assessment_auto(boolean), app.my_assessment_result(uuid), app.admin_assessment_gradings(), app.overturn_assessment_grading(uuid, text, text),
  app.assessment_auto_on(), app.my_assessment_grading_state(uuid) to authenticated;
