-- Cupel 2.5.1: assessments 2.0 (harder Part 1, stricter Part 2, keys with decoys and full model answers).
-- A new version replaces an assessment in place (same code, so links and retake rules keep working). Work begun on the
-- old version keeps it: before the update, the old version is copied as "<code>@<version>" (inactive, never offered) with
-- its key, and every assignment not yet decided moves onto the copy, so the candidate, and later the reviewers, see the
-- brief and key the candidate actually answered (no copy is made when no work is open). Decided assignments stay on the
-- code (their passports and the 90-day retake wait still apply to the new version).

-- a candidate and the reviewers of their work can read the template of that work, active or not
create or replace function app.i_hold_template(p_template uuid) returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.assessment_assignments a where a.template_id = p_template and a.expert_id = app.uid())
$$;
drop policy if exists templates_mine on app.assessment_templates;
create policy templates_mine on app.assessment_templates for select using (app.i_hold_template(id) or app.i_review_template(id));

create or replace function app.archive_template_version(p_code text) returns uuid language plpgsql security definer set search_path = app as $$
declare t app.assessment_templates; acode text; aid uuid; moved int;
begin
  select * into t from app.assessment_templates where code = p_code;
  if t.id is null then return null; end if;
  -- only when someone's work is still open on this version: otherwise there is nothing to keep
  if not exists (select 1 from app.assessment_assignments where template_id = t.id and status in ('assigned', 'submitted', 'under_review')) then return null; end if;
  acode := p_code || '@' || t.version;
  insert into app.assessment_templates(code, domain_id, specialisation_id, title, version, brief, rubric, pass_rules, active)
  values (acode, t.domain_id, t.specialisation_id, t.title, t.version, t.brief, t.rubric, t.pass_rules, false)
  on conflict (code) do nothing;
  select id into aid from app.assessment_templates where code = acode;
  insert into app.assessment_keys(template_id, key) select aid, key from app.assessment_keys where template_id = t.id on conflict (template_id) do nothing;
  update app.assessment_assignments set template_id = aid where template_id = t.id and status in ('assigned', 'submitted', 'under_review');
  get diagnostics moved = row_count;
  perform app.log('assessment.version_archived', 'assessment_template', acode, jsonb_build_object('code', p_code, 'version', t.version, 'assignments_moved', moved));
  return aid;
end $$;

revoke execute on function app.i_hold_template(uuid), app.archive_template_version(text) from public;
-- a policy runs as whoever reads the table, so every API role needs both checks
grant execute on function app.i_hold_template(uuid), app.i_review_template(uuid) to anon, authenticated, service_role;
