-- Cupel 0003: what the Netlify API and the portals need on top of 0001 and 0002.
--   identity:   profiles created from verified Netlify Identity users, admin bootstrap, role management
--   experts:    self-service application
--   clients:    members by email, project briefs, quotes, pods of verified experts, deliverables and acceptance
--   money:      idempotent verified payments, unmatched provider payments for reconciliation, refunds
--   quality:    metrics computed only from recorded data
-- Same rules as before: every check lives in the database, every sensitive action writes the audit log.

alter table app.profiles add column if not exists email text;
create index if not exists profiles_email_idx on app.profiles (lower(email));

-- ---------- identity ----------
-- Called by the API in the service role, only after Netlify has verified the user's Identity token.
-- p_bootstrap_admin is decided server-side from the CUPEL_ADMIN_EMAILS environment variable, never by the browser.
create or replace function app.ensure_profile(p_id uuid, p_name text, p_email text, p_bootstrap_admin boolean) returns void
language plpgsql security definer set search_path = app as $$
begin
  if p_id is null or coalesce(p_email, '') !~ '^[^@\s]+@[^@\s]+$' then raise exception 'a verified identity with an email is required'; end if;
  insert into app.profiles(id, full_name, email)
  values (p_id, left(coalesce(nullif(trim(p_name), ''), split_part(p_email, '@', 1)), 200), lower(p_email))
  on conflict (id) do update set email = excluded.email where profiles.email is distinct from excluded.email;
  if p_bootstrap_admin and not exists (select 1 from app.platform_roles where user_id = p_id and role = 'admin') then
    insert into app.platform_roles(user_id, role) values (p_id, 'admin');
    insert into app.audit_log(actor, action, entity, entity_id, detail)
    values (p_id, 'role.bootstrap_admin', 'profile', p_id::text, jsonb_build_object('email', lower(p_email)));
  end if;
end $$;

create or replace function app.grant_role(p_user uuid, p_role text) returns void language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can change roles'; end if;
  if p_role not in ('admin', 'reviewer') then raise exception 'unknown role'; end if;
  if not exists (select 1 from app.profiles where id = p_user) then raise exception 'person not found'; end if;
  insert into app.platform_roles(user_id, role) values (p_user, p_role) on conflict do nothing;
  perform app.log('role.grant', 'profile', p_user::text, jsonb_build_object('role', p_role));
end $$;

create or replace function app.revoke_role(p_user uuid, p_role text) returns void language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can change roles'; end if;
  if p_user = app.uid() and p_role = 'admin' then raise exception 'an administrator cannot remove their own admin role'; end if;
  delete from app.platform_roles where user_id = p_user and role = p_role;
  perform app.log('role.revoke', 'profile', p_user::text, jsonb_build_object('role', p_role));
end $$;

create or replace function app.apply_as_expert(p_headline text, p_links text[], p_hours int) returns void language plpgsql security definer set search_path = app as $$
begin
  if app.uid() is null then raise exception 'sign in required'; end if;
  if coalesce(length(trim(p_headline)), 0) < 3 then raise exception 'describe your field in a few words'; end if;
  if exists (select 1 from unnest(coalesce(p_links, '{}')) l where l !~ '^https://') then raise exception 'links must start with https://'; end if;
  insert into app.expert_profiles(user_id, headline, links, hours_per_week) values (app.uid(), left(trim(p_headline), 300), coalesce(p_links, '{}'), p_hours)
  on conflict (user_id) do update set headline = excluded.headline, links = excluded.links, hours_per_week = excluded.hours_per_week, updated_at = now();
  perform app.log('expert.apply', 'profile', app.uid()::text, jsonb_build_object('headline', left(trim(p_headline), 300)));
end $$;

-- ---------- organisations ----------
create or replace function app.add_org_member_by_email(p_org uuid, p_email text, p_role text) returns uuid
language plpgsql security definer set search_path = app as $$
declare u uuid;
begin
  if not app.is_org_owner(p_org) then raise exception 'only an organisation owner can add members'; end if;
  if p_role not in ('owner', 'member') then raise exception 'unknown organisation role'; end if;
  select id into u from app.profiles where lower(email) = lower(trim(p_email)) order by created_at desc limit 1;
  if u is null then raise exception 'no Cupel account uses that email yet: ask them to sign up first'; end if;
  perform app.add_org_member(p_org, u, p_role);
  return u;
end $$;

create or replace function app.org_member_list(p_org uuid) returns table(user_id uuid, full_name text, email text, role text)
language plpgsql stable security definer set search_path = app as $$
begin
  if not (app.is_org_member(p_org) or app.is_admin()) then raise exception 'not a member of this organisation'; end if;
  return query select m.user_id, p.full_name, p.email, m.role from app.org_members m join app.profiles p on p.id = m.user_id
    where m.org_id = p_org order by m.role desc, p.full_name;
end $$;

-- ---------- client work: briefs, quotes, pods, deliverables ----------
alter table app.projects add column if not exists brief text not null default '';

create table app.quotes (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references app.projects(id) on delete cascade,
  scope text not null check (length(scope) between 20 and 4000),
  amount_cents bigint not null check (amount_cents > 0),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  valid_until date not null,
  status text not null default 'proposed' check (status in ('proposed', 'accepted', 'declined', 'withdrawn')),
  created_by uuid not null references app.profiles(id),
  created_at timestamptz not null default now(),
  decided_by uuid references app.profiles(id),
  decided_at timestamptz
);
create table app.project_members (               -- the pod: verified experts staffed on a client project
  project_id uuid not null references app.projects(id) on delete cascade,
  expert_id uuid not null references app.expert_profiles(user_id),
  role text not null default 'expert' check (role in ('lead', 'expert')),
  assigned_by uuid not null references app.profiles(id),
  assigned_at timestamptz not null default now(),
  primary key (project_id, expert_id)
);
create table app.deliverables (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references app.projects(id) on delete cascade,
  title text not null check (length(title) between 3 and 200),
  summary text not null check (length(summary) between 20 and 8000),
  link text check (link ~ '^https://'),
  submitted_by uuid not null references app.profiles(id),
  submitted_at timestamptz not null default now(),
  status text not null default 'submitted' check (status in ('submitted', 'accepted', 'changes_requested')),
  client_note text,
  decided_by uuid references app.profiles(id),
  decided_at timestamptz
);

create or replace function app.project_org(p_project uuid) returns uuid language sql stable security definer set search_path = app as $$
  select org_id from app.projects where id = p_project $$;
create or replace function app.in_pod(p_project uuid) returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.project_members where project_id = p_project and expert_id = app.uid()) $$;

create or replace function app.request_project_with_brief(p_org uuid, p_title text, p_kind text, p_brief text) returns uuid
language plpgsql security definer set search_path = app as $$
declare pr uuid;
begin
  if coalesce(length(trim(p_title)), 0) < 3 then raise exception 'give the project a title'; end if;
  if coalesce(length(trim(p_brief)), 0) < 30 then raise exception 'describe the work in at least a few sentences'; end if;
  pr := app.request_project(p_org, trim(p_title), p_kind);
  update app.projects set brief = left(trim(p_brief), 8000) where id = pr;
  return pr;
end $$;

create or replace function app.propose_quote(p_project uuid, p_scope text, p_amount_cents bigint, p_currency text, p_valid_until date) returns uuid
language plpgsql security definer set search_path = app as $$
declare pr app.projects; q uuid;
begin
  if not app.is_admin() then raise exception 'only an administrator can quote'; end if;
  select * into pr from app.projects where id = p_project for update;
  if pr.id is null then raise exception 'project not found'; end if;
  if pr.status not in ('requested', 'quoted') then raise exception 'this project is past the quoting stage'; end if;
  if p_valid_until < current_date then raise exception 'a quote must be valid on the day it is sent'; end if;
  update app.quotes set status = 'withdrawn' where project_id = p_project and status = 'proposed';
  insert into app.quotes(project_id, scope, amount_cents, currency, valid_until, created_by)
  values (p_project, trim(p_scope), p_amount_cents, coalesce(p_currency, 'USD'), p_valid_until, app.uid()) returning id into q;
  update app.projects set status = 'quoted' where id = p_project;
  perform app.log('quote.propose', 'project', p_project::text, jsonb_build_object('quote', q, 'amount_cents', p_amount_cents, 'currency', coalesce(p_currency, 'USD')));
  return q;
end $$;

create or replace function app.decide_quote(p_quote uuid, p_accept boolean) returns void language plpgsql security definer set search_path = app as $$
declare qt app.quotes;
begin
  select * into qt from app.quotes where id = p_quote for update;
  if qt.id is null or not app.is_org_owner(app.project_org(qt.project_id)) then raise exception 'quote not found'; end if;
  if qt.status <> 'proposed' then raise exception 'this quote has already been decided'; end if;
  if p_accept and qt.valid_until < current_date then raise exception 'this quote has expired: ask for a new one'; end if;
  update app.quotes set status = case when p_accept then 'accepted' else 'declined' end, decided_by = app.uid(), decided_at = now() where id = p_quote;
  update app.projects set status = case when p_accept then 'active' else 'requested' end where id = qt.project_id;
  perform app.log(case when p_accept then 'quote.accept' else 'quote.decline' end, 'project', qt.project_id::text, jsonb_build_object('quote', p_quote));
end $$;

create or replace function app.assign_to_project(p_project uuid, p_expert uuid, p_role text) returns void language plpgsql security definer set search_path = app as $$
declare pr app.projects;
begin
  if not app.is_admin() then raise exception 'only an administrator can staff a project'; end if;
  select * into pr from app.projects where id = p_project;
  if pr.id is null then raise exception 'project not found'; end if;
  if pr.status <> 'active' then raise exception 'experts are staffed only on active projects (accepted quote)'; end if;
  if not exists (select 1 from app.passports where expert_id = p_expert and status = 'active' and expires_at > now()) then
    raise exception 'only experts holding an active Cupel passport can be staffed';
  end if;
  if exists (select 1 from app.org_members where org_id = pr.org_id and user_id = p_expert) then
    raise exception 'an expert cannot be staffed on their own organisation''s project';
  end if;
  insert into app.project_members(project_id, expert_id, role, assigned_by) values (p_project, p_expert, coalesce(p_role, 'expert'), app.uid())
  on conflict (project_id, expert_id) do update set role = excluded.role;
  perform app.log('project.staff', 'project', p_project::text, jsonb_build_object('expert', p_expert, 'role', coalesce(p_role, 'expert')));
end $$;

create or replace function app.remove_from_project(p_project uuid, p_expert uuid) returns void language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can change a pod'; end if;
  delete from app.project_members where project_id = p_project and expert_id = p_expert;
  perform app.log('project.unstaff', 'project', p_project::text, jsonb_build_object('expert', p_expert));
end $$;

-- what a client sees of its pod: names, roles and the passports that back them, nothing else
create or replace function app.project_pod(p_project uuid) returns table(expert_id uuid, full_name text, role text, passport_code text, level text, domain text, expires_at timestamptz)
language plpgsql stable security definer set search_path = app as $$
begin
  if not (app.is_admin() or app.is_org_member(app.project_org(p_project)) or app.in_pod(p_project)) then raise exception 'project not found'; end if;
  return query
    select m.expert_id, p.full_name, m.role, pp.public_code, pp.level, d.name, pp.expires_at
    from app.project_members m join app.profiles p on p.id = m.expert_id
    left join lateral (select * from app.passports x where x.expert_id = m.expert_id and x.status = 'active' order by x.weighted_score desc limit 1) pp on true
    left join app.domains d on d.id = pp.domain_id
    where m.project_id = p_project order by m.role, p.full_name;
end $$;

create or replace function app.submit_deliverable(p_project uuid, p_title text, p_summary text, p_link text) returns uuid
language plpgsql security definer set search_path = app as $$
declare d uuid; st text;
begin
  if not (app.in_pod(p_project) or app.is_admin()) then raise exception 'only the project pod can submit deliverables'; end if;
  select status into st from app.projects where id = p_project;
  if st <> 'active' then raise exception 'deliverables are submitted on active projects'; end if;
  insert into app.deliverables(project_id, title, summary, link, submitted_by) values (p_project, trim(p_title), trim(p_summary), nullif(trim(coalesce(p_link, '')), ''), app.uid()) returning id into d;
  perform app.log('deliverable.submit', 'project', p_project::text, jsonb_build_object('deliverable', d));
  return d;
end $$;

create or replace function app.decide_deliverable(p_deliverable uuid, p_accept boolean, p_note text) returns void language plpgsql security definer set search_path = app as $$
declare dl app.deliverables;
begin
  select * into dl from app.deliverables where id = p_deliverable for update;
  if dl.id is null or not app.is_org_member(app.project_org(dl.project_id)) then raise exception 'deliverable not found'; end if;
  if dl.status <> 'submitted' then raise exception 'this deliverable has already been decided'; end if;
  if not p_accept and coalesce(length(trim(p_note)), 0) < 10 then raise exception 'say what needs to change'; end if;
  update app.deliverables set status = case when p_accept then 'accepted' else 'changes_requested' end,
    client_note = nullif(trim(coalesce(p_note, '')), ''), decided_by = app.uid(), decided_at = now() where id = p_deliverable;
  perform app.log(case when p_accept then 'deliverable.accept' else 'deliverable.changes_requested' end, 'project', dl.project_id::text,
    jsonb_build_object('deliverable', p_deliverable));
end $$;

-- admin moves a project to delivered or closed (or back to active); the client owner signs off a delivered project
create or replace function app.set_project_status(p_project uuid, p_status text) returns void language plpgsql security definer set search_path = app as $$
declare pr app.projects;
begin
  select * into pr from app.projects where id = p_project for update;
  if pr.id is null then raise exception 'project not found'; end if;
  if p_status = 'accepted' then
    if not app.is_org_owner(pr.org_id) then raise exception 'only the client organisation owner can sign off a project'; end if;
    if pr.status <> 'delivered' then raise exception 'only a delivered project can be signed off'; end if;
  elsif p_status in ('active', 'delivered', 'closed') then
    if not app.is_admin() then raise exception 'only an administrator can change project status'; end if;
    if p_status = 'delivered' and pr.status <> 'active' then raise exception 'only an active project can be marked delivered'; end if;
    if p_status = 'delivered' and not exists (select 1 from app.deliverables where project_id = p_project) then raise exception 'submit at least one deliverable first'; end if;
    if p_status = 'active' and pr.status not in ('delivered', 'accepted') then raise exception 'only a delivered project can be reopened'; end if;
  else
    raise exception 'unknown project status';
  end if;
  update app.projects set status = p_status where id = p_project;
  perform app.log('project.' || p_status, 'project', p_project::text, jsonb_build_object('from', pr.status));
end $$;

-- ---------- money ----------
create table app.unmatched_payments (            -- verified provider payments with no invoice reference (for example the public hosted button)
  provider_ref text primary key,
  amount_cents bigint not null,
  currency text not null,
  payer_email text,
  raw jsonb not null default '{}',
  received_at timestamptz not null default now(),
  matched_invoice text
);

-- idempotent: the capture endpoint and the webhook can both report the same capture
create or replace function app.record_verified_payment(p_invoice_number text, p_provider_ref text, p_amount_cents bigint, p_currency text, p_raw jsonb) returns uuid
language plpgsql security definer set search_path = app as $$
declare inv app.invoices; pay uuid; prev app.payments;
begin
  select * into prev from app.payments where provider_ref = p_provider_ref;
  if prev.id is not null then
    if prev.invoice_id <> (select id from app.invoices where number = p_invoice_number) then raise exception 'this provider payment is already recorded against another invoice'; end if;
    return prev.id;
  end if;
  select * into inv from app.invoices where number = p_invoice_number for update;
  if inv.id is null then raise exception 'unknown invoice %', p_invoice_number; end if;
  if inv.status <> 'issued' then raise exception 'invoice % is not awaiting payment', p_invoice_number; end if;
  if p_amount_cents <> inv.amount_cents or p_currency <> inv.currency then raise exception 'payment amount does not match invoice %', p_invoice_number; end if;
  insert into app.payments(invoice_id, provider, provider_ref, amount_cents, currency, status, raw)
  values (inv.id, 'paypal', p_provider_ref, p_amount_cents, p_currency, 'verified', coalesce(p_raw, '{}')) returning id into pay;
  update app.invoices set status = 'paid' where id = inv.id;
  update app.unmatched_payments set matched_invoice = p_invoice_number where provider_ref = p_provider_ref;
  insert into app.audit_log(actor, action, entity, entity_id, detail)
  values (app.uid(), 'payment.verified', 'invoice', p_invoice_number, jsonb_build_object('provider_ref', p_provider_ref));
  return pay;
end $$;

create or replace function app.record_unmatched_payment(p_provider_ref text, p_amount_cents bigint, p_currency text, p_payer_email text, p_raw jsonb) returns void
language plpgsql security definer set search_path = app as $$
begin
  if exists (select 1 from app.payments where provider_ref = p_provider_ref) then return; end if;
  insert into app.unmatched_payments(provider_ref, amount_cents, currency, payer_email, raw)
  values (p_provider_ref, p_amount_cents, p_currency, lower(p_payer_email), coalesce(p_raw, '{}')) on conflict (provider_ref) do nothing;
  insert into app.audit_log(actor, action, entity, entity_id, detail)
  values (null, 'payment.unmatched', 'payment', p_provider_ref, jsonb_build_object('amount_cents', p_amount_cents, 'currency', p_currency));
end $$;

-- a full refund marks the payment and invoice refunded; a partial refund is logged for the admin to handle
create or replace function app.record_verified_refund(p_capture_ref text, p_refund_ref text, p_amount_cents bigint, p_currency text) returns text
language plpgsql security definer set search_path = app as $$
declare pay app.payments; inv_no text;
begin
  select * into pay from app.payments where provider_ref = p_capture_ref for update;
  if pay.id is null then
    insert into app.audit_log(actor, action, entity, entity_id, detail) values (null, 'payment.refund_unknown', 'payment', p_capture_ref, jsonb_build_object('refund', p_refund_ref));
    return 'unknown capture';
  end if;
  select number into inv_no from app.invoices where id = pay.invoice_id;
  if p_amount_cents = pay.amount_cents and p_currency = pay.currency then
    update app.payments set status = 'refunded' where id = pay.id;
    update app.invoices set status = 'refunded' where id = pay.invoice_id;
    insert into app.audit_log(actor, action, entity, entity_id, detail) values (null, 'payment.refunded', 'invoice', inv_no, jsonb_build_object('refund', p_refund_ref));
    return 'refunded';
  end if;
  insert into app.audit_log(actor, action, entity, entity_id, detail)
  values (null, 'payment.partial_refund', 'invoice', inv_no, jsonb_build_object('refund', p_refund_ref, 'amount_cents', p_amount_cents, 'currency', p_currency));
  return 'partial refund logged';
end $$;

create or replace function app.void_invoice(p_number text, p_reason text) returns void language plpgsql security definer set search_path = app as $$
declare inv app.invoices;
begin
  if not app.is_admin() then raise exception 'only an administrator can void an invoice'; end if;
  if coalesce(length(trim(p_reason)), 0) < 10 then raise exception 'give a reason'; end if;
  select * into inv from app.invoices where number = p_number for update;
  if inv.id is null then raise exception 'invoice not found'; end if;
  if inv.status <> 'issued' then raise exception 'only an unpaid invoice can be voided'; end if;
  update app.invoices set status = 'void' where id = inv.id;
  perform app.log('invoice.void', 'invoice', p_number, jsonb_build_object('reason', p_reason));
end $$;

-- ---------- quality: computed from recorded data only; nulls when there is nothing to measure ----------
create or replace function app.quality_metrics() returns jsonb language plpgsql stable security definer set search_path = app as $$
declare r jsonb;
begin
  if not app.is_admin() then raise exception 'only an administrator can read quality metrics'; end if;
  select jsonb_build_object(
    'assessments_decided', (select count(*) from app.decisions),
    'pass_rate', (select round(avg((outcome = 'pass')::int), 3) from app.decisions),
    'adjudication_rate', (select round(avg((exists (select 1 from app.adjudications j where j.assignment_id = d.assignment_id))::int), 3) from app.decisions d),
    'median_hours_submission_to_decision', (select round((percentile_cont(0.5) within group (order by extract(epoch from d.decided_at - s.submitted_at) / 3600))::numeric, 1)
                                             from app.decisions d join app.submissions s on s.assignment_id = d.assignment_id),
    'reviews_submitted', (select count(*) from app.reviews where submitted_at is not null),
    'passports_active', (select count(*) from app.passports where status = 'active' and expires_at > now()),
    'passports_expiring_30d', (select count(*) from app.passports where status = 'active' and expires_at between now() and now() + interval '30 days'),
    'deliverables_decided', (select count(*) from app.deliverables where status <> 'submitted'),
    'deliverable_acceptance_rate', (select round(avg((status = 'accepted')::int), 3) from app.deliverables where status <> 'submitted'),
    'projects_by_status', (select coalesce(jsonb_object_agg(status, n), '{}') from (select status, count(*) n from app.projects group by status) x),
    'invoiced_cents', (select coalesce(sum(amount_cents), 0) from app.invoices where status in ('issued', 'paid')),
    'collected_cents', (select coalesce(sum(amount_cents), 0) from app.payments where status = 'verified'),
    'unmatched_payments', (select count(*) from app.unmatched_payments where matched_invoice is null),
    'agents_verified', (select count(*) from app.agents where status in ('verified', 'conditionally_verified')),
    'agent_incidents_open', (select count(*) from app.agent_incidents where status <> 'resolved')
  ) into r;
  return r;
end $$;

-- ---------- row-level security for the new tables ----------
alter table app.quotes enable row level security;
alter table app.project_members enable row level security;
alter table app.deliverables enable row level security;
alter table app.unmatched_payments enable row level security;
alter table app.payments enable row level security;
create policy projects_pod on app.projects for select using (app.in_pod(id));
create policy quotes_read on app.quotes for select using (app.is_admin() or app.is_org_member(app.project_org(project_id)));
create policy pod_read on app.project_members for select using (app.is_admin() or expert_id = app.uid() or app.is_org_member(app.project_org(project_id)));
create policy deliverables_read on app.deliverables for select using (app.is_admin() or app.in_pod(project_id) or app.is_org_member(app.project_org(project_id)));
create policy unmatched_admin on app.unmatched_payments for select using (app.is_admin());

-- ---------- privileges ----------
grant select on app.quotes, app.project_members, app.deliverables, app.unmatched_payments to authenticated;
revoke execute on all functions in schema app from public;
alter default privileges in schema app revoke execute on functions from public;
grant execute on function app.grant_role(uuid, text), app.revoke_role(uuid, text), app.apply_as_expert(text, text[], int),
  app.add_org_member_by_email(uuid, text, text), app.org_member_list(uuid), app.project_org(uuid), app.in_pod(uuid),
  app.request_project_with_brief(uuid, text, text, text), app.propose_quote(uuid, text, bigint, text, date), app.decide_quote(uuid, boolean),
  app.assign_to_project(uuid, uuid, text), app.remove_from_project(uuid, uuid), app.project_pod(uuid),
  app.submit_deliverable(uuid, text, text, text), app.decide_deliverable(uuid, boolean, text), app.set_project_status(uuid, text),
  app.void_invoice(text, text), app.quality_metrics() to authenticated;
-- the public read policies on domains and templates call is_admin(); without this, signed-out visitors could not read the catalog
grant execute on function app.is_admin(), app.has_role(text) to anon;
grant execute on function app.ensure_profile(uuid, text, text, boolean), app.record_verified_payment(text, text, bigint, text, jsonb),
  app.record_unmatched_payment(text, bigint, text, text, jsonb), app.record_verified_refund(text, text, bigint, text), app.uid() to service_role;
-- the database user the API connects as must be able to switch into the request roles (needed on Netlify Database; harmless locally)
do $$ begin
  begin execute format('grant anon, authenticated, service_role to %I with inherit false, set true', current_user);
  exception when syntax_error or feature_not_supported then execute format('grant anon, authenticated, service_role to %I', current_user); end;
end $$;
