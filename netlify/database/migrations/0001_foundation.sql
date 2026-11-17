-- Cupel platform foundation: identity, organisations, audit, domains, assessment and review engine,
-- passports and payment records. Written for PostgreSQL 15+ and Supabase (auth.uid()-compatible claims).
-- Every authorization rule lives here, in row-level security and checked functions, never in the browser.
create schema if not exists app;

-- ---------- identity helpers ----------
create or replace function app.uid() returns uuid language sql stable as $$
  select nullif(coalesce(current_setting('request.jwt.claim.sub', true),
                         (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')), '')::uuid
$$;

create table app.profiles (
  id uuid primary key,                       -- equals the auth user id
  full_name text not null check (length(full_name) between 1 and 200),
  created_at timestamptz not null default now()
);
create table app.platform_roles (
  user_id uuid not null references app.profiles(id) on delete cascade,
  role text not null check (role in ('admin', 'reviewer')),
  granted_at timestamptz not null default now(),
  primary key (user_id, role)
);
create or replace function app.has_role(r text) returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.platform_roles where user_id = app.uid() and role = r)
$$;
create or replace function app.is_admin() returns boolean language sql stable as $$ select app.has_role('admin') $$;

-- ---------- audit log (insert-only, written by checked functions) ----------
create table app.audit_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor uuid,                                 -- null = system (for example a verified payment webhook)
  action text not null,
  entity text not null,
  entity_id text,
  detail jsonb not null default '{}'
);
create or replace function app.log(p_action text, p_entity text, p_entity_id text, p_detail jsonb default '{}')
returns void language sql security definer set search_path = app as $$
  insert into app.audit_log(actor, action, entity, entity_id, detail) values (app.uid(), p_action, p_entity, p_entity_id, coalesce(p_detail, '{}'))
$$;
revoke execute on function app.log(text, text, text, jsonb) from public;

-- ---------- organisations ----------
create table app.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 200),
  created_by uuid not null references app.profiles(id),
  created_at timestamptz not null default now()
);
create table app.org_members (
  org_id uuid not null references app.organizations(id) on delete cascade,
  user_id uuid not null references app.profiles(id) on delete cascade,
  role text not null check (role in ('owner', 'member')),
  primary key (org_id, user_id)
);
create or replace function app.is_org_member(o uuid) returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.org_members where org_id = o and user_id = app.uid())
$$;
create or replace function app.is_org_owner(o uuid) returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.org_members where org_id = o and user_id = app.uid() and role = 'owner')
$$;
create or replace function app.create_organization(p_name text) returns uuid language plpgsql security definer set search_path = app as $$
declare o uuid;
begin
  if app.uid() is null then raise exception 'sign in required'; end if;
  insert into app.organizations(name, created_by) values (p_name, app.uid()) returning id into o;
  insert into app.org_members(org_id, user_id, role) values (o, app.uid(), 'owner');
  perform app.log('org.create', 'organization', o::text, jsonb_build_object('name', p_name));
  return o;
end $$;
create or replace function app.add_org_member(p_org uuid, p_user uuid, p_role text default 'member') returns void language plpgsql security definer set search_path = app as $$
begin
  if not app.is_org_owner(p_org) then raise exception 'only an organisation owner can add members'; end if;
  insert into app.org_members(org_id, user_id, role) values (p_org, p_user, p_role) on conflict (org_id, user_id) do update set role = excluded.role;
  perform app.log('org.member_add', 'organization', p_org::text, jsonb_build_object('user', p_user, 'role', p_role));
end $$;

-- ---------- domains: configuration, not code ----------
create table app.domains (
  id text primary key check (id ~ '^[a-z0-9-]{2,60}$'),
  name text not null,
  description text not null,
  readiness text not null default 'configured' check (readiness in
    ('configured', 'assessment_designed', 'reviewer_network', 'verification_operational', 'client_ready', 'commercially_validated')),
  regulated boolean not null default false,  -- regulated professions need licence evidence; Cupel verifies skills, not licences
  restrictions text not null default '',
  reassess_months int not null default 12 check (reassess_months between 1 and 60),
  active boolean not null default true
);
create table app.specialisations (
  id text primary key check (id ~ '^[a-z0-9-]{2,80}$'),
  domain_id text not null references app.domains(id),
  name text not null,
  competencies jsonb not null default '[]'
);
create table app.assessment_templates (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  domain_id text not null references app.domains(id),
  specialisation_id text references app.specialisations(id),
  title text not null,
  version text not null,
  brief jsonb not null,                      -- public: parts, prompts, materials
  rubric jsonb not null,                     -- public: [{id, name, weight, objective, anchors}]
  pass_rules jsonb not null default '{"verified_min": 2.6, "senior_min": 3.2, "objective_min": 2}',
  active boolean not null default true,
  check (jsonb_typeof(rubric) = 'array' and jsonb_array_length(rubric) > 0)
);
create table app.assessment_keys (            -- private answer keys, readable by admins and assigned reviewers only
  template_id uuid primary key references app.assessment_templates(id) on delete cascade,
  key jsonb not null
);

-- ---------- experts and the assessment engine ----------
create table app.expert_profiles (
  user_id uuid primary key references app.profiles(id) on delete cascade,
  headline text not null default '',
  links text[] not null default '{}',
  hours_per_week int check (hours_per_week between 0 and 80),
  status text not null default 'applicant' check (status in
    ('applicant', 'assessment_pending', 'under_review', 'verified', 'suspended', 'expired', 'rejected')),
  updated_at timestamptz not null default now()
);
create or replace function app.guard_expert_status() returns trigger language plpgsql as $$
begin
  if new.status is distinct from old.status and current_user in ('authenticated', 'anon') then
    raise exception 'expert status changes only through assessment decisions';
  end if;
  new.updated_at := now(); return new;
end $$;
create trigger expert_status_guard before update on app.expert_profiles for each row execute function app.guard_expert_status();

create table app.assessment_assignments (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references app.assessment_templates(id),
  expert_id uuid not null references app.expert_profiles(user_id),
  assigned_by uuid not null references app.profiles(id),
  assigned_at timestamptz not null default now(),
  due_at timestamptz,
  status text not null default 'assigned' check (status in ('assigned', 'submitted', 'under_review', 'decided'))
);
create table app.submissions (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null unique references app.assessment_assignments(id),
  answers jsonb not null,
  links text[] not null default '{}',
  declarations jsonb not null default '{}',
  submitted_at timestamptz not null default now()
);
create table app.review_assignments (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references app.assessment_assignments(id),
  reviewer_id uuid not null references app.profiles(id),
  assigned_by uuid not null references app.profiles(id),
  assigned_at timestamptz not null default now(),
  unique (assignment_id, reviewer_id)
);
create table app.reviews (
  id uuid primary key default gen_random_uuid(),
  review_assignment_id uuid not null unique references app.review_assignments(id),
  scores jsonb not null,
  evidence jsonb not null default '{}',
  recommendation text check (recommendation in ('pass', 'hold', 'fail')),
  submitted_at timestamptz,                   -- null = draft; once set the review is immutable
  updated_at timestamptz not null default now()
);
create table app.adjudications (
  assignment_id uuid primary key references app.assessment_assignments(id),
  adjudicator_id uuid not null references app.profiles(id),
  scores jsonb not null,
  notes text not null,
  decided_at timestamptz not null default now()
);
create table app.decisions (
  assignment_id uuid primary key references app.assessment_assignments(id),
  decided_by uuid not null references app.profiles(id),
  outcome text not null check (outcome in ('pass', 'fail')),
  weighted_score numeric(4, 3) not null,
  agreement jsonb not null,
  decided_at timestamptz not null default now()
);
create table app.passports (
  id uuid primary key default gen_random_uuid(),
  public_code text not null unique,
  expert_id uuid not null references app.expert_profiles(user_id),
  domain_id text not null references app.domains(id),
  specialisation_id text references app.specialisations(id),
  assignment_id uuid not null unique references app.assessment_assignments(id),
  weighted_score numeric(4, 3) not null,
  level text not null check (level in ('verified', 'senior')),
  status text not null default 'active' check (status in ('active', 'suspended', 'revoked', 'expired')),
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  status_reason text
);

-- review helpers (security definer: they read past row-level security without recursion)
create or replace function app.ra_assignment(p_ra uuid) returns uuid language sql stable security definer set search_path = app as $$
  select assignment_id from app.review_assignments where id = p_ra
$$;
create or replace function app.is_my_ra(p_ra uuid) returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.review_assignments where id = p_ra and reviewer_id = app.uid())
$$;
create or replace function app.i_review(p_assignment uuid) returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.review_assignments where assignment_id = p_assignment and reviewer_id = app.uid())
$$;
create or replace function app.i_submitted_review(p_assignment uuid) returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.review_assignments ra join app.reviews r on r.review_assignment_id = ra.id
                 where ra.assignment_id = p_assignment and ra.reviewer_id = app.uid() and r.submitted_at is not null)
$$;
create or replace function app.is_my_assignment(p_assignment uuid) returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.assessment_assignments where id = p_assignment and expert_id = app.uid())
$$;
create or replace function app.i_review_template(p_template uuid) returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.review_assignments ra join app.assessment_assignments a on a.id = ra.assignment_id
                 where a.template_id = p_template and ra.reviewer_id = app.uid())
$$;

-- workflow functions: each checks the caller, the state and the data, then writes an audit entry
create or replace function app.assign_assessment(p_expert uuid, p_template uuid, p_due timestamptz default null) returns uuid
language plpgsql security definer set search_path = app as $$
declare a uuid;
begin
  if not app.is_admin() then raise exception 'only an administrator can assign assessments'; end if;
  insert into app.assessment_assignments(template_id, expert_id, assigned_by, due_at) values (p_template, p_expert, app.uid(), p_due) returning id into a;
  update app.expert_profiles set status = 'assessment_pending' where user_id = p_expert and status in ('applicant', 'rejected', 'expired');
  perform app.log('assessment.assign', 'assignment', a::text, jsonb_build_object('expert', p_expert, 'template', p_template));
  return a;
end $$;

create or replace function app.submit_assessment(p_assignment uuid, p_answers jsonb, p_links text[] default '{}', p_declarations jsonb default '{}') returns uuid
language plpgsql security definer set search_path = app as $$
declare s uuid; a app.assessment_assignments;
begin
  select * into a from app.assessment_assignments where id = p_assignment for update;
  if a.id is null or a.expert_id <> app.uid() then raise exception 'assignment not found'; end if;
  if a.status <> 'assigned' then raise exception 'this assessment has already been submitted'; end if;
  if jsonb_typeof(p_answers) <> 'object' then raise exception 'answers must be an object keyed by part'; end if;
  insert into app.submissions(assignment_id, answers, links, declarations) values (p_assignment, p_answers, coalesce(p_links, '{}'), coalesce(p_declarations, '{}')) returning id into s;
  update app.assessment_assignments set status = 'submitted' where id = p_assignment;
  update app.expert_profiles set status = 'under_review' where user_id = a.expert_id;
  perform app.log('assessment.submit', 'assignment', p_assignment::text, '{}');
  return s;
end $$;

create or replace function app.assign_reviewers(p_assignment uuid, p_r1 uuid, p_r2 uuid) returns void
language plpgsql security definer set search_path = app as $$
declare a app.assessment_assignments;
begin
  if not app.is_admin() then raise exception 'only an administrator can assign reviewers'; end if;
  select * into a from app.assessment_assignments where id = p_assignment for update;
  if a.id is null or a.status <> 'submitted' then raise exception 'reviewers can only be assigned to a submitted assessment'; end if;
  if p_r1 = p_r2 then raise exception 'two different reviewers are required'; end if;
  if p_r1 = a.expert_id or p_r2 = a.expert_id then raise exception 'an expert cannot review their own submission'; end if;
  if (select count(*) from app.platform_roles where role = 'reviewer' and user_id in (p_r1, p_r2)) <> 2 then raise exception 'both people must hold the reviewer role'; end if;
  insert into app.review_assignments(assignment_id, reviewer_id, assigned_by) values (p_assignment, p_r1, app.uid()), (p_assignment, p_r2, app.uid());
  update app.assessment_assignments set status = 'under_review' where id = p_assignment;
  perform app.log('review.assign', 'assignment', p_assignment::text, jsonb_build_object('reviewers', jsonb_build_array(p_r1, p_r2)));
end $$;

create or replace function app.validate_scores(p_template uuid, p_scores jsonb) returns void language plpgsql stable security definer set search_path = app as $$
begin
  if jsonb_typeof(p_scores) <> 'object' or exists (
    select 1 from app.assessment_templates t, jsonb_array_elements(t.rubric) c
    where t.id = p_template and (not (p_scores ? (c ->> 'id')) or jsonb_typeof(p_scores -> (c ->> 'id')) <> 'number'
                                 or (p_scores ->> (c ->> 'id'))::numeric not in (0, 1, 2, 3, 4)))
  then raise exception 'scores must give every rubric criterion a whole number from 0 to 4'; end if;
end $$;

create or replace function app.save_review(p_ra uuid, p_scores jsonb, p_evidence jsonb default '{}', p_recommendation text default null, p_submit boolean default false) returns uuid
language plpgsql security definer set search_path = app as $$
declare ra app.review_assignments; tpl uuid; r app.reviews;
begin
  select * into ra from app.review_assignments where id = p_ra;
  if ra.id is null or ra.reviewer_id <> app.uid() then raise exception 'review assignment not found'; end if;
  select template_id into tpl from app.assessment_assignments where id = ra.assignment_id;
  perform app.validate_scores(tpl, p_scores);
  select * into r from app.reviews where review_assignment_id = p_ra for update;
  if r.id is not null and r.submitted_at is not null then raise exception 'a submitted review cannot be changed'; end if;
  if r.id is null then
    insert into app.reviews(review_assignment_id, scores, evidence, recommendation, submitted_at)
    values (p_ra, p_scores, coalesce(p_evidence, '{}'), p_recommendation, case when p_submit then now() end) returning * into r;
  else
    update app.reviews set scores = p_scores, evidence = coalesce(p_evidence, '{}'), recommendation = p_recommendation,
      submitted_at = case when p_submit then now() end, updated_at = now() where id = r.id returning * into r;
  end if;
  if p_submit then perform app.log('review.submit', 'assignment', ra.assignment_id::text, jsonb_build_object('review', r.id)); end if;
  return r.id;
end $$;

-- agreement: per-criterion splits, weighted scores and whether adjudication is required (2+ points on any criterion, or 0.75 weighted)
create or replace function app.review_agreement(p_assignment uuid) returns jsonb language plpgsql stable security definer set search_path = app as $$
declare tpl app.assessment_templates; s1 jsonb; s2 jsonb; n int; max_split numeric := 0; w1 numeric := 0; w2 numeric := 0; wsum numeric := 0; c jsonb;
begin
  if not (app.is_admin() or app.i_submitted_review(p_assignment)) then raise exception 'not permitted'; end if;
  select t.* into tpl from app.assessment_templates t join app.assessment_assignments a on a.template_id = t.id where a.id = p_assignment;
  select count(*) into n from app.reviews r join app.review_assignments ra on ra.id = r.review_assignment_id where ra.assignment_id = p_assignment and r.submitted_at is not null;
  if n < 2 then return jsonb_build_object('submitted_reviews', n, 'complete', false); end if;
  select r.scores into s1 from app.reviews r join app.review_assignments ra on ra.id = r.review_assignment_id where ra.assignment_id = p_assignment and r.submitted_at is not null order by r.submitted_at, r.id limit 1;
  select r.scores into s2 from app.reviews r join app.review_assignments ra on ra.id = r.review_assignment_id where ra.assignment_id = p_assignment and r.submitted_at is not null order by r.submitted_at, r.id offset 1 limit 1;
  for c in select * from jsonb_array_elements(tpl.rubric) loop
    max_split := greatest(max_split, abs((s1 ->> (c ->> 'id'))::numeric - (s2 ->> (c ->> 'id'))::numeric));
    w1 := w1 + (c ->> 'weight')::numeric * (s1 ->> (c ->> 'id'))::numeric;
    w2 := w2 + (c ->> 'weight')::numeric * (s2 ->> (c ->> 'id'))::numeric;
    wsum := wsum + (c ->> 'weight')::numeric;
  end loop;
  return jsonb_build_object('submitted_reviews', n, 'complete', true, 'max_split', max_split,
    'weighted', jsonb_build_array(round(w1 / wsum, 3), round(w2 / wsum, 3)),
    'needs_adjudication', max_split >= 2 or abs(w1 - w2) / wsum >= 0.75);
end $$;

create or replace function app.adjudicate(p_assignment uuid, p_scores jsonb, p_notes text) returns void language plpgsql security definer set search_path = app as $$
declare ag jsonb; tpl uuid;
begin
  if not app.is_admin() then raise exception 'only an administrator can adjudicate'; end if;
  if app.i_review(p_assignment) then raise exception 'a reviewer of this submission cannot adjudicate it'; end if;
  ag := app.review_agreement(p_assignment);
  if not (ag ->> 'complete')::boolean then raise exception 'adjudication needs two submitted reviews'; end if;
  select template_id into tpl from app.assessment_assignments where id = p_assignment;
  perform app.validate_scores(tpl, p_scores);
  if coalesce(length(trim(p_notes)), 0) < 20 then raise exception 'adjudication notes must explain the decision'; end if;
  insert into app.adjudications(assignment_id, adjudicator_id, scores, notes) values (p_assignment, app.uid(), p_scores, p_notes);
  perform app.log('review.adjudicate', 'assignment', p_assignment::text, jsonb_build_object('agreement', ag));
end $$;

create or replace function app.decide_assessment(p_assignment uuid) returns text language plpgsql security definer set search_path = app as $$
declare a app.assessment_assignments; tpl app.assessment_templates; ag jsonb; adj jsonb; c jsonb; score numeric := 0; wsum numeric := 0; crit numeric;
        obj_min numeric := 4; outcome text; s1 jsonb; s2 jsonb;
begin
  if not app.is_admin() then raise exception 'only an administrator can record a decision'; end if;
  select * into a from app.assessment_assignments where id = p_assignment for update;
  if a.id is null or a.status <> 'under_review' then raise exception 'this assessment is not awaiting a decision'; end if;
  select * into tpl from app.assessment_templates where id = a.template_id;
  ag := app.review_agreement(p_assignment);
  if not (ag ->> 'complete')::boolean then raise exception 'a decision needs two submitted, independent reviews'; end if;
  select scores into adj from app.adjudications where assignment_id = p_assignment;
  if (ag ->> 'needs_adjudication')::boolean and adj is null then raise exception 'the reviewers disagree: adjudicate before deciding'; end if;
  select r.scores into s1 from app.reviews r join app.review_assignments ra on ra.id = r.review_assignment_id where ra.assignment_id = p_assignment and r.submitted_at is not null order by r.submitted_at, r.id limit 1;
  select r.scores into s2 from app.reviews r join app.review_assignments ra on ra.id = r.review_assignment_id where ra.assignment_id = p_assignment and r.submitted_at is not null order by r.submitted_at, r.id offset 1 limit 1;
  for c in select * from jsonb_array_elements(tpl.rubric) loop
    crit := case when adj is not null then (adj ->> (c ->> 'id'))::numeric
                 else ((s1 ->> (c ->> 'id'))::numeric + (s2 ->> (c ->> 'id'))::numeric) / 2 end;
    score := score + (c ->> 'weight')::numeric * crit; wsum := wsum + (c ->> 'weight')::numeric;
    if coalesce((c ->> 'objective')::boolean, false) then obj_min := least(obj_min, crit); end if;
  end loop;
  score := round(score / wsum, 3);
  outcome := case when score >= (tpl.pass_rules ->> 'verified_min')::numeric and obj_min >= (tpl.pass_rules ->> 'objective_min')::numeric then 'pass' else 'fail' end;
  insert into app.decisions(assignment_id, decided_by, outcome, weighted_score, agreement) values (p_assignment, app.uid(), outcome, score, ag);
  update app.assessment_assignments set status = 'decided' where id = p_assignment;
  if outcome = 'fail' then update app.expert_profiles set status = 'rejected' where user_id = a.expert_id and status = 'under_review'; end if;
  perform app.log('assessment.decide', 'assignment', p_assignment::text, jsonb_build_object('outcome', outcome, 'score', score));
  return outcome;
end $$;

create or replace function app.issue_passport(p_assignment uuid) returns text language plpgsql security definer set search_path = app as $$
declare d app.decisions; a app.assessment_assignments; tpl app.assessment_templates; dom app.domains; code text; lvl text;
begin
  if not app.is_admin() then raise exception 'only an administrator can issue a passport'; end if;
  select * into d from app.decisions where assignment_id = p_assignment;
  if d.assignment_id is null or d.outcome <> 'pass' then raise exception 'a passport needs a recorded pass decision based on two independent reviews'; end if;
  select * into a from app.assessment_assignments where id = p_assignment;
  select * into tpl from app.assessment_templates where id = a.template_id;
  select * into dom from app.domains where id = tpl.domain_id;
  lvl := case when d.weighted_score >= (tpl.pass_rules ->> 'senior_min')::numeric then 'senior' else 'verified' end;
  code := 'CP-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
  insert into app.passports(public_code, expert_id, domain_id, specialisation_id, assignment_id, weighted_score, level, expires_at)
  values (code, a.expert_id, tpl.domain_id, tpl.specialisation_id, p_assignment, d.weighted_score, lvl, now() + make_interval(months => dom.reassess_months));
  update app.expert_profiles set status = 'verified' where user_id = a.expert_id;
  perform app.log('passport.issue', 'passport', code, jsonb_build_object('assignment', p_assignment, 'level', lvl));
  return code;
end $$;

create or replace function app.set_passport_status(p_code text, p_status text, p_reason text) returns void language plpgsql security definer set search_path = app as $$
declare p app.passports;
begin
  if not app.is_admin() then raise exception 'only an administrator can change a passport'; end if;
  if p_status not in ('active', 'suspended', 'revoked') then raise exception 'unknown passport status'; end if;
  if coalesce(length(trim(p_reason)), 0) < 10 then raise exception 'give a reason for the change'; end if;
  select * into p from app.passports where public_code = p_code for update;
  if p.id is null then raise exception 'passport not found'; end if;
  if p.status = 'revoked' then raise exception 'a revoked passport cannot be changed'; end if;
  update app.passports set status = p_status, status_reason = p_reason where id = p.id;
  update app.expert_profiles set status = case
      when exists (select 1 from app.passports where expert_id = p.expert_id and status = 'active') then 'verified' else 'suspended' end
    where user_id = p.expert_id;
  perform app.log('passport.' || p_status, 'passport', p_code, jsonb_build_object('reason', p_reason));
end $$;

-- public verification: what a buyer may check about a passport code, nothing private
create view app.passport_verifications with (security_barrier = true) as
  select p.public_code, d.name as domain, s.name as specialisation, p.level,
         case when p.status = 'active' and p.expires_at < now() then 'expired' else p.status end as status,
         p.issued_at, p.expires_at
  from app.passports p join app.domains d on d.id = p.domain_id left join app.specialisations s on s.id = p.specialisation_id;

-- ---------- client work and money (organisation-isolated) ----------
create table app.projects (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations(id) on delete cascade,
  title text not null,
  kind text not null check (kind in ('audit', 'pilot')),
  status text not null default 'requested' check (status in ('requested', 'quoted', 'active', 'delivered', 'accepted', 'closed')),
  created_at timestamptz not null default now()
);
create table app.invoices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations(id),
  project_id uuid references app.projects(id),
  number text not null unique,
  amount_cents bigint not null check (amount_cents > 0),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  status text not null default 'issued' check (status in ('draft', 'issued', 'paid', 'refunded', 'void')),
  created_at timestamptz not null default now()
);
create table app.payments (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references app.invoices(id),
  provider text not null check (provider in ('paypal')),
  provider_ref text not null unique,          -- the capture id confirmed with the provider's API
  amount_cents bigint not null,
  currency text not null,
  status text not null check (status in ('verified', 'refunded')),
  verified_at timestamptz not null default now(),
  raw jsonb not null default '{}'
);
create or replace function app.create_invoice(p_org uuid, p_project uuid, p_number text, p_amount_cents bigint, p_currency text default 'USD') returns uuid
language plpgsql security definer set search_path = app as $$
declare i uuid;
begin
  if not app.is_admin() then raise exception 'only an administrator can issue invoices'; end if;
  insert into app.invoices(org_id, project_id, number, amount_cents, currency) values (p_org, p_project, p_number, p_amount_cents, p_currency) returning id into i;
  perform app.log('invoice.issue', 'invoice', p_number, jsonb_build_object('org', p_org, 'amount_cents', p_amount_cents));
  return i;
end $$;
-- called only by the server-side webhook handler (service role) after it has verified the event with PayPal
create or replace function app.record_verified_payment(p_invoice_number text, p_provider_ref text, p_amount_cents bigint, p_currency text, p_raw jsonb) returns uuid
language plpgsql security definer set search_path = app as $$
declare inv app.invoices; pay uuid;
begin
  select * into inv from app.invoices where number = p_invoice_number for update;
  if inv.id is null then raise exception 'unknown invoice %', p_invoice_number; end if;
  if inv.status <> 'issued' then raise exception 'invoice % is not awaiting payment', p_invoice_number; end if;
  if p_amount_cents <> inv.amount_cents or p_currency <> inv.currency then raise exception 'payment amount does not match invoice %', p_invoice_number; end if;
  insert into app.payments(invoice_id, provider, provider_ref, amount_cents, currency, status, raw) values (inv.id, 'paypal', p_provider_ref, p_amount_cents, p_currency, 'verified', coalesce(p_raw, '{}')) returning id into pay;
  update app.invoices set status = 'paid' where id = inv.id;
  perform app.log('payment.verified', 'invoice', p_invoice_number, jsonb_build_object('provider_ref', p_provider_ref));
  return pay;
end $$;

-- ---------- row-level security ----------
alter table app.profiles enable row level security;
alter table app.platform_roles enable row level security;
alter table app.audit_log enable row level security;
alter table app.organizations enable row level security;
alter table app.org_members enable row level security;
alter table app.domains enable row level security;
alter table app.specialisations enable row level security;
alter table app.assessment_templates enable row level security;
alter table app.assessment_keys enable row level security;
alter table app.expert_profiles enable row level security;
alter table app.assessment_assignments enable row level security;
alter table app.submissions enable row level security;
alter table app.review_assignments enable row level security;
alter table app.reviews enable row level security;
alter table app.adjudications enable row level security;
alter table app.decisions enable row level security;
alter table app.passports enable row level security;
alter table app.projects enable row level security;
alter table app.invoices enable row level security;
alter table app.payments enable row level security;

create policy profiles_self on app.profiles for select using (id = app.uid() or app.is_admin());
create policy profiles_update_self on app.profiles for update using (id = app.uid()) with check (id = app.uid());
create policy roles_read on app.platform_roles for select using (user_id = app.uid() or app.is_admin());
create policy audit_admin on app.audit_log for select using (app.is_admin());
create policy orgs_members on app.organizations for select using (app.is_org_member(id) or app.is_admin());
create policy org_members_read on app.org_members for select using (app.is_org_member(org_id) or app.is_admin());
create policy domains_public on app.domains for select using (active or app.is_admin());
create policy specs_public on app.specialisations for select using (true);
create policy templates_public on app.assessment_templates for select using (active or app.is_admin());
create policy keys_reviewers on app.assessment_keys for select using (app.is_admin() or app.i_review_template(template_id));
create policy experts_read on app.expert_profiles for select using (user_id = app.uid() or app.is_admin());
create policy experts_insert_self on app.expert_profiles for insert with check (user_id = app.uid() and status = 'applicant');
create policy experts_update_self on app.expert_profiles for update using (user_id = app.uid()) with check (user_id = app.uid());
create policy assignments_read on app.assessment_assignments for select using (expert_id = app.uid() or app.is_admin() or app.i_review(id));
create policy submissions_read on app.submissions for select using (app.is_my_assignment(assignment_id) or app.is_admin() or app.i_review(assignment_id));
create policy ra_read on app.review_assignments for select using (reviewer_id = app.uid() or app.is_admin());
-- independence: a reviewer sees another reviewer's scores only after submitting their own, and only once those are submitted too
create policy reviews_read on app.reviews for select using (
  app.is_admin() or app.is_my_ra(review_assignment_id)
  or (submitted_at is not null and app.i_submitted_review(app.ra_assignment(review_assignment_id))));
create policy adjudications_read on app.adjudications for select using (app.is_admin());
create policy decisions_read on app.decisions for select using (app.is_admin() or app.is_my_assignment(assignment_id));
create policy passports_read on app.passports for select using (expert_id = app.uid() or app.is_admin());
create policy projects_org on app.projects for select using (app.is_org_member(org_id) or app.is_admin());
create policy invoices_org on app.invoices for select using (app.is_org_member(org_id) or app.is_admin());
create policy payments_org on app.payments for select using (app.is_admin() or exists (select 1 from app.invoices i where i.id = invoice_id and app.is_org_member(i.org_id)));
create or replace function app.request_project(p_org uuid, p_title text, p_kind text) returns uuid language plpgsql security definer set search_path = app as $$
declare pr uuid;
begin
  if not app.is_org_member(p_org) then raise exception 'not a member of this organisation'; end if;
  insert into app.projects(org_id, title, kind) values (p_org, p_title, p_kind) returning id into pr;
  perform app.log('project.request', 'project', pr::text, jsonb_build_object('org', p_org, 'kind', p_kind));
  return pr;
end $$;

-- ---------- privileges ----------
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end $$;
grant usage on schema app to anon, authenticated, service_role;
grant select on all tables in schema app to authenticated;
grant select on app.domains, app.specialisations, app.assessment_templates, app.passport_verifications to anon;
grant update (full_name) on app.profiles to authenticated;
grant insert (user_id, headline, links, hours_per_week, status), update (headline, links, hours_per_week, status) on app.expert_profiles to authenticated;
revoke execute on all functions in schema app from public;
grant execute on function app.uid(), app.has_role(text), app.is_admin(), app.is_org_member(uuid), app.is_org_owner(uuid),
  app.ra_assignment(uuid), app.is_my_ra(uuid), app.i_review(uuid), app.i_submitted_review(uuid), app.is_my_assignment(uuid),
  app.i_review_template(uuid), app.create_organization(text), app.add_org_member(uuid, uuid, text), app.assign_assessment(uuid, uuid, timestamptz),
  app.submit_assessment(uuid, jsonb, text[], jsonb), app.assign_reviewers(uuid, uuid, uuid), app.validate_scores(uuid, jsonb),
  app.save_review(uuid, jsonb, jsonb, text, boolean), app.review_agreement(uuid), app.adjudicate(uuid, jsonb, text), app.decide_assessment(uuid),
  app.issue_passport(uuid), app.set_passport_status(text, text, text), app.create_invoice(uuid, uuid, text, bigint, text),
  app.request_project(uuid, text, text) to authenticated;
grant execute on function app.uid() to anon;
grant execute on function app.record_verified_payment(text, text, bigint, text, jsonb) to service_role;
grant usage on all sequences in schema app to service_role;
