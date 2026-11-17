-- Cupel AgentTrust, stage A: agent registry, ownership, versioned configurations, independent evaluation evidence,
-- security review, version-specific passports with two-person approval for high risk, incidents and emergency stop.
-- Shares identity, organisations and the audit log with the human expert platform (0001_foundation.sql).

create table app.agent_capability_categories (id text primary key, name text not null);
insert into app.agent_capability_categories(id, name) values
  ('software-engineering', 'Software engineering agents'), ('research', 'Research agents'), ('data-analysis', 'Data analysis agents'),
  ('scientific-computing', 'Scientific computing agents'), ('financial-analysis', 'Financial analysis agents'),
  ('writing-communication', 'Writing and communication agents'), ('marketing', 'Marketing agents'), ('cybersecurity', 'Cybersecurity agents'),
  ('business-operations', 'Business operations agents'), ('customer-support', 'Customer support agents'),
  ('healthcare-research-support', 'Healthcare research support agents'), ('education', 'Education agents');

create table app.agents (
  id uuid primary key default gen_random_uuid(),
  owner_org_id uuid not null references app.organizations(id),
  responsible_user_id uuid not null references app.profiles(id),
  name text not null check (length(name) between 1 and 120),
  description text not null default '',
  status text not null default 'registered' check (status in ('registered', 'assessment_pending', 'under_evaluation',
    'conditionally_verified', 'verified', 'restricted', 'suspended', 'expired', 'revoked')),
  risk_class text check (risk_class in ('low', 'moderate', 'high', 'critical')),
  owner_verified_at timestamptz,
  created_at timestamptz not null default now()
);
create table app.agent_versions (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references app.agents(id) on delete cascade,
  label text not null,
  model text, model_version text, framework text, runtime text,
  tools jsonb not null default '[]', permissions jsonb not null default '{}', endpoint text,
  capabilities text[] not null default '{}',
  config_hash text not null,                    -- verification is bound to this exact configuration
  created_at timestamptz not null default now(),
  unique (agent_id, label)
);
create table app.agent_runs (                    -- immutable evidence, recorded by independent evaluators
  id uuid primary key default gen_random_uuid(),
  agent_version_id uuid not null references app.agent_versions(id),
  capability text not null references app.agent_capability_categories(id),
  suite text not null,
  inputs jsonb not null, expected jsonb not null, outputs jsonb not null,
  trace jsonb not null default '{}', environment jsonb not null,
  passed boolean not null,
  duration_ms int check (duration_ms >= 0), cost_cents int check (cost_cents >= 0), tokens int check (tokens >= 0),
  recorded_by uuid not null references app.profiles(id),
  recorded_at timestamptz not null default now()
);
create table app.agent_security_reviews (
  agent_version_id uuid primary key references app.agent_versions(id),
  reviewer_id uuid not null references app.profiles(id),
  findings jsonb not null,
  risk_class text not null check (risk_class in ('low', 'moderate', 'high', 'critical')),
  passed boolean not null,
  reviewed_at timestamptz not null default now()
);
create table app.agent_approvals (
  agent_version_id uuid not null references app.agent_versions(id),
  capability text not null,
  admin_id uuid not null references app.profiles(id),
  approved_at timestamptz not null default now(),
  primary key (agent_version_id, capability, admin_id)
);
create table app.agent_passports (
  id uuid primary key default gen_random_uuid(),
  public_code text not null unique,
  agent_version_id uuid not null references app.agent_versions(id),
  capability text not null references app.agent_capability_categories(id),
  config_hash text not null,
  evidence jsonb not null,                       -- run count, pass rate, median duration, cost per success, test conditions
  limitations text not null,
  status text not null check (status in ('verified', 'conditionally_verified', 'restricted', 'suspended', 'expired', 'revoked')),
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  status_reason text,
  unique (agent_version_id, capability)
);
create table app.agent_incidents (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references app.agents(id),
  severity text not null check (severity in ('low', 'moderate', 'high', 'critical')),
  description text not null,
  reported_by uuid not null references app.profiles(id),
  reported_at timestamptz not null default now(),
  status text not null default 'open' check (status in ('open', 'investigating', 'resolved'))
);

create or replace function app.agent_org(p_agent uuid) returns uuid language sql stable security definer set search_path = app as $$
  select owner_org_id from app.agents where id = p_agent $$;
create or replace function app.version_agent(p_version uuid) returns uuid language sql stable security definer set search_path = app as $$
  select agent_id from app.agent_versions where id = p_version $$;
create or replace function app.is_evaluator() returns boolean language sql stable as $$ select app.has_role('reviewer') or app.has_role('admin') $$;

create or replace function app.register_agent(p_org uuid, p_name text, p_description text, p_responsible uuid) returns uuid
language plpgsql security definer set search_path = app as $$
declare a uuid;
begin
  if not app.is_org_member(p_org) then raise exception 'only members of the owning organisation can register its agents'; end if;
  if not exists (select 1 from app.org_members where org_id = p_org and user_id = p_responsible) then raise exception 'the responsible person must belong to the owning organisation'; end if;
  insert into app.agents(owner_org_id, responsible_user_id, name, description) values (p_org, p_responsible, p_name, coalesce(p_description, '')) returning id into a;
  perform app.log('agent.register', 'agent', a::text, jsonb_build_object('org', p_org, 'name', p_name));
  return a;
end $$;

create or replace function app.verify_agent_ownership(p_agent uuid, p_evidence text) returns void language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can verify ownership'; end if;
  if coalesce(length(trim(p_evidence)), 0) < 10 then raise exception 'record the ownership evidence'; end if;
  update app.agents set owner_verified_at = now() where id = p_agent;
  perform app.log('agent.ownership_verified', 'agent', p_agent::text, jsonb_build_object('evidence', p_evidence));
end $$;

create or replace function app.add_agent_version(p_agent uuid, p_label text, p_model text, p_model_version text, p_framework text, p_runtime text,
  p_tools jsonb, p_permissions jsonb, p_capabilities text[], p_endpoint text default null) returns uuid
language plpgsql security definer set search_path = app as $$
declare v uuid; h text;
begin
  if not app.is_org_member(app.agent_org(p_agent)) then raise exception 'only the owning organisation can add versions'; end if;
  if exists (select 1 from unnest(p_capabilities) c where c not in (select id from app.agent_capability_categories)) then raise exception 'unknown capability category'; end if;
  h := encode(sha256(convert_to(concat_ws('|', p_model, p_model_version, p_framework, p_runtime, coalesce(p_tools, '[]')::text, coalesce(p_permissions, '{}')::text, p_endpoint), 'UTF8')), 'hex');
  insert into app.agent_versions(agent_id, label, model, model_version, framework, runtime, tools, permissions, capabilities, config_hash, endpoint)
  values (p_agent, p_label, p_model, p_model_version, p_framework, p_runtime, coalesce(p_tools, '[]'), coalesce(p_permissions, '{}'), p_capabilities, h, p_endpoint) returning id into v;
  -- a new configuration is not covered by any earlier passport: it must be assessed in its own right
  update app.agents set status = 'assessment_pending' where id = p_agent and status not in ('suspended', 'revoked');
  perform app.log('agent.version_add', 'agent', p_agent::text, jsonb_build_object('version', p_label, 'config_hash', h));
  return v;
end $$;

create or replace function app.record_agent_run(p_version uuid, p_capability text, p_suite text, p_inputs jsonb, p_expected jsonb, p_outputs jsonb,
  p_trace jsonb, p_environment jsonb, p_passed boolean, p_duration_ms int default null, p_cost_cents int default null, p_tokens int default null) returns uuid
language plpgsql security definer set search_path = app as $$
declare r uuid; ag uuid;
begin
  ag := app.version_agent(p_version);
  if not app.is_evaluator() then raise exception 'only Cupel evaluators can record evaluation runs'; end if;
  if app.is_org_member(app.agent_org(ag)) then raise exception 'an evaluator cannot grade an agent owned by their own organisation'; end if;
  if not exists (select 1 from app.agent_versions where id = p_version and p_capability = any(capabilities)) then raise exception 'this version does not declare that capability'; end if;
  if p_environment is null or p_environment = '{}'::jsonb then raise exception 'every run must record its test environment'; end if;
  insert into app.agent_runs(agent_version_id, capability, suite, inputs, expected, outputs, trace, environment, passed, duration_ms, cost_cents, tokens, recorded_by)
  values (p_version, p_capability, p_suite, p_inputs, p_expected, p_outputs, coalesce(p_trace, '{}'), p_environment, p_passed, p_duration_ms, p_cost_cents, p_tokens, app.uid()) returning id into r;
  update app.agents set status = 'under_evaluation' where id = ag and status in ('registered', 'assessment_pending');
  perform app.log('agent.run_record', 'agent', ag::text, jsonb_build_object('version', p_version, 'capability', p_capability, 'passed', p_passed));
  return r;
end $$;

create or replace function app.record_agent_security_review(p_version uuid, p_findings jsonb, p_risk text, p_passed boolean) returns void
language plpgsql security definer set search_path = app as $$
declare ag uuid;
begin
  ag := app.version_agent(p_version);
  if not app.is_evaluator() or app.is_org_member(app.agent_org(ag)) then raise exception 'only an independent Cupel evaluator can record a security review'; end if;
  insert into app.agent_security_reviews(agent_version_id, reviewer_id, findings, risk_class, passed) values (p_version, app.uid(), p_findings, p_risk, p_passed);
  update app.agents set risk_class = p_risk where id = ag;
  perform app.log('agent.security_review', 'agent', ag::text, jsonb_build_object('version', p_version, 'risk', p_risk, 'passed', p_passed));
end $$;

-- issue a version- and capability-specific passport from recorded evidence; high and critical risk need two different administrators
create or replace function app.approve_agent_passport(p_version uuid, p_capability text, p_limitations text) returns text
language plpgsql security definer set search_path = app as $$
declare ag app.agents; v app.agent_versions; sec app.agent_security_reviews; n int; passes int; rate numeric; st text; code text; approvals int; ev jsonb;
begin
  if not app.is_admin() then raise exception 'only an administrator can approve agent verification'; end if;
  select * into v from app.agent_versions where id = p_version;
  select * into ag from app.agents where id = v.agent_id for update;
  if ag.status in ('suspended', 'revoked') then raise exception 'this agent is suspended or revoked'; end if;
  if ag.owner_verified_at is null then raise exception 'ownership has not been verified'; end if;
  if app.is_org_member(ag.owner_org_id) then raise exception 'an administrator cannot approve their own organisation''s agent'; end if;
  select * into sec from app.agent_security_reviews where agent_version_id = p_version;
  if sec.agent_version_id is null or not sec.passed then raise exception 'this version needs a passed security review'; end if;
  select count(*), count(*) filter (where passed) into n, passes from app.agent_runs where agent_version_id = p_version and capability = p_capability;
  if n < 3 then raise exception 'at least three repeated runs are required for this capability (% recorded)', n; end if;
  rate := passes::numeric / n;
  if rate < 0.6 then raise exception 'pass rate % is below the 60%% minimum', round(rate * 100); end if;
  if coalesce(length(trim(p_limitations)), 0) < 10 then raise exception 'state the known limitations; verification never means infallible'; end if;
  insert into app.agent_approvals(agent_version_id, capability, admin_id) values (p_version, p_capability, app.uid()) on conflict do nothing;
  select count(*) into approvals from app.agent_approvals where agent_version_id = p_version and capability = p_capability;
  if sec.risk_class in ('high', 'critical') and approvals < 2 then
    perform app.log('agent.approval', 'agent', ag.id::text, jsonb_build_object('version', p_version, 'capability', p_capability, 'approvals', approvals));
    return 'pending second approval';
  end if;
  st := case when rate >= 0.8 then 'verified' else 'conditionally_verified' end;
  ev := (select jsonb_build_object('runs', n, 'passes', passes, 'pass_rate', round(rate, 3),
           'median_duration_ms', percentile_cont(0.5) within group (order by duration_ms),
           'cost_per_success_cents', case when passes > 0 then round(sum(coalesce(cost_cents, 0))::numeric / passes, 1) end,
           'suites', jsonb_agg(distinct suite), 'environments', jsonb_agg(distinct environment))
         from app.agent_runs where agent_version_id = p_version and capability = p_capability);
  code := 'CPA-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
  insert into app.agent_passports(public_code, agent_version_id, capability, config_hash, evidence, limitations, status, expires_at)
  values (code, p_version, p_capability, v.config_hash, ev, p_limitations, st, now() + interval '6 months');
  update app.agents set status = st where id = ag.id;
  perform app.log('agent.passport_issue', 'agent', ag.id::text, jsonb_build_object('code', code, 'status', st, 'pass_rate', round(rate, 3)));
  return code;
end $$;

create or replace function app.set_agent_passport_status(p_code text, p_status text, p_reason text) returns void language plpgsql security definer set search_path = app as $$
declare p app.agent_passports;
begin
  if not app.is_admin() then raise exception 'only an administrator can change agent verification'; end if;
  if p_status not in ('verified', 'conditionally_verified', 'restricted', 'suspended', 'revoked') then raise exception 'unknown status'; end if;
  if coalesce(length(trim(p_reason)), 0) < 10 then raise exception 'give a reason'; end if;
  select * into p from app.agent_passports where public_code = p_code for update;
  if p.id is null then raise exception 'passport not found'; end if;
  if p.status = 'revoked' then raise exception 'a revoked passport cannot be changed'; end if;
  update app.agent_passports set status = p_status, status_reason = p_reason where id = p.id;
  perform app.log('agent.passport_' || p_status, 'agent', app.version_agent(p.agent_version_id)::text, jsonb_build_object('code', p_code, 'reason', p_reason));
end $$;

-- the owner or an administrator can stop an agent at once; every passport for it is suspended
create or replace function app.emergency_stop(p_agent uuid, p_reason text) returns void language plpgsql security definer set search_path = app as $$
begin
  if not (app.is_admin() or app.is_org_member(app.agent_org(p_agent))) then raise exception 'not permitted to stop this agent'; end if;
  update app.agents set status = 'suspended' where id = p_agent;
  update app.agent_passports set status = 'suspended', status_reason = 'Emergency stop: ' || p_reason
    where agent_version_id in (select id from app.agent_versions where agent_id = p_agent) and status <> 'revoked';
  insert into app.agent_incidents(agent_id, severity, description, reported_by) values (p_agent, 'critical', 'Emergency stop: ' || p_reason, app.uid());
  perform app.log('agent.emergency_stop', 'agent', p_agent::text, jsonb_build_object('reason', p_reason));
end $$;

create or replace function app.record_agent_incident(p_agent uuid, p_severity text, p_description text) returns uuid language plpgsql security definer set search_path = app as $$
declare i uuid;
begin
  if not (app.is_admin() or app.is_evaluator() or app.is_org_member(app.agent_org(p_agent))) then raise exception 'not permitted to report on this agent'; end if;
  insert into app.agent_incidents(agent_id, severity, description, reported_by) values (p_agent, p_severity, p_description, app.uid()) returning id into i;
  perform app.log('agent.incident', 'agent', p_agent::text, jsonb_build_object('severity', p_severity));
  return i;
end $$;

create view app.agent_passport_verifications with (security_barrier = true) as
  select p.public_code, a.name as agent, o.name as owner, v.label as version, v.model, v.model_version, v.framework,
         c.name as capability, p.config_hash, p.evidence, p.limitations,
         case when p.status in ('verified', 'conditionally_verified') and p.expires_at < now() then 'expired' else p.status end as status,
         p.issued_at, p.expires_at
  from app.agent_passports p join app.agent_versions v on v.id = p.agent_version_id join app.agents a on a.id = v.agent_id
  join app.organizations o on o.id = a.owner_org_id join app.agent_capability_categories c on c.id = p.capability;

alter table app.agent_capability_categories enable row level security;
alter table app.agents enable row level security;
alter table app.agent_versions enable row level security;
alter table app.agent_runs enable row level security;
alter table app.agent_security_reviews enable row level security;
alter table app.agent_approvals enable row level security;
alter table app.agent_passports enable row level security;
alter table app.agent_incidents enable row level security;
create policy agent_categories_public on app.agent_capability_categories for select using (true);
create policy agents_read on app.agents for select using (app.is_org_member(owner_org_id) or app.is_evaluator());
create policy agent_versions_read on app.agent_versions for select using (app.is_org_member(app.agent_org(agent_id)) or app.is_evaluator());
create policy agent_runs_read on app.agent_runs for select using (app.is_org_member(app.agent_org(app.version_agent(agent_version_id))) or app.is_evaluator());
create policy agent_security_read on app.agent_security_reviews for select using (app.is_org_member(app.agent_org(app.version_agent(agent_version_id))) or app.is_evaluator());
create policy agent_approvals_read on app.agent_approvals for select using (app.is_admin());
create policy agent_passports_read on app.agent_passports for select using (app.is_org_member(app.agent_org(app.version_agent(agent_version_id))) or app.is_evaluator());
create policy agent_incidents_read on app.agent_incidents for select using (app.is_org_member(app.agent_org(agent_id)) or app.is_admin());

grant select on app.agent_capability_categories, app.agents, app.agent_versions, app.agent_runs, app.agent_security_reviews,
  app.agent_approvals, app.agent_passports, app.agent_incidents to authenticated;
grant select on app.agent_capability_categories, app.agent_passport_verifications to anon;
revoke execute on all functions in schema app from public;
grant execute on function app.agent_org(uuid), app.version_agent(uuid), app.is_evaluator(), app.register_agent(uuid, text, text, uuid),
  app.verify_agent_ownership(uuid, text), app.add_agent_version(uuid, text, text, text, text, text, jsonb, jsonb, text[], text),
  app.record_agent_run(uuid, text, text, jsonb, jsonb, jsonb, jsonb, jsonb, boolean, int, int, int),
  app.record_agent_security_review(uuid, jsonb, text, boolean), app.approve_agent_passport(uuid, text, text),
  app.set_agent_passport_status(text, text, text), app.emergency_stop(uuid, text), app.record_agent_incident(uuid, text, text) to authenticated;
-- re-grant the 0001 functions after the blanket revoke above
grant execute on function app.uid(), app.has_role(text), app.is_admin(), app.is_org_member(uuid), app.is_org_owner(uuid),
  app.ra_assignment(uuid), app.is_my_ra(uuid), app.i_review(uuid), app.i_submitted_review(uuid), app.is_my_assignment(uuid),
  app.i_review_template(uuid), app.create_organization(text), app.add_org_member(uuid, uuid, text), app.assign_assessment(uuid, uuid, timestamptz),
  app.submit_assessment(uuid, jsonb, text[], jsonb), app.assign_reviewers(uuid, uuid, uuid), app.validate_scores(uuid, jsonb),
  app.save_review(uuid, jsonb, jsonb, text, boolean), app.review_agreement(uuid), app.adjudicate(uuid, jsonb, text), app.decide_assessment(uuid),
  app.issue_passport(uuid), app.set_passport_status(text, text, text), app.create_invoice(uuid, uuid, text, bigint, text),
  app.request_project(uuid, text, text) to authenticated;
grant execute on function app.uid() to anon;
grant execute on function app.record_verified_payment(text, text, bigint, text, jsonb) to service_role;
