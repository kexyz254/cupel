-- Cupel 2.8.1: an administrator can remove an assessment that nobody has handed in
-- (one set by mistake, or one set to the Lead, who takes no assessments). Handed-in work is never removed:
-- a submission, a review, a grading, a decision or a passport stops this. The audit log keeps who, what and when.

create or replace function app.remove_assessment(p_assignment uuid) returns jsonb
language plpgsql security definer set search_path = app as $$
declare a app.assessment_assignments; t text; who text;
begin
  if not app.is_admin() then raise exception 'only an administrator can remove an assessment'; end if;
  select * into a from app.assessment_assignments where id = p_assignment for update;
  if a.id is null then raise exception 'assessment not found'; end if;
  if a.status <> 'assigned'
     or exists (select 1 from app.submissions where assignment_id = a.id)
     or exists (select 1 from app.review_assignments where assignment_id = a.id)
     or exists (select 1 from app.assessment_gradings where assignment_id = a.id)
     or exists (select 1 from app.decisions where assignment_id = a.id)
     or exists (select 1 from app.passports where assignment_id = a.id) then
    raise exception 'only an assessment that has not been handed in can be removed';
  end if;
  select title into t from app.assessment_templates where id = a.template_id;
  select full_name into who from app.profiles where id = a.expert_id;
  delete from app.assessment_assignments where id = a.id;   -- its draft answers and key hints go with it (on delete cascade)
  perform app.log('assessment.remove', 'assessment_assignment', a.id::text,
    jsonb_build_object('expert_id', a.expert_id, 'expert', who, 'template_id', a.template_id, 'title', t, 'origin', a.origin,
                       'assigned_at', a.assigned_at, 'started', a.started_at is not null));
  return jsonb_build_object('removed', true, 'id', a.id);
end $$;

revoke execute on function app.remove_assessment(uuid) from public;
grant execute on function app.remove_assessment(uuid) to authenticated;
