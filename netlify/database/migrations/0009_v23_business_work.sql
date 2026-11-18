-- Cupel 2.3: business accounts and the managed work lifecycle (docs/v23-lifecycle.md).
-- A business opens an account (an organisation with a business profile), writes a task or a project brief, sends it to
-- Cupel for the standards review, gets a fixed quote (expert pay plus Cupel's fee), pays Cupel first, and then follows
-- every item through the pool, the expert's work, Cupel's QA, delivery, and its own acceptance or revision request.
-- Expert pay on client work is held from Cupel's acceptance until the business accepts (or 7 days pass).
-- Every new table is closed to direct reads; everything goes through the checked functions below.
-- Additive: the 2.1 audit and pilot flow and the 2.2 calibration tasks keep working as before.

-- ---------- settings ----------
alter table app.task_settings add column if not exists client_fee_pct int not null default 20 check (client_fee_pct between 0 and 100);
alter table app.task_settings add column if not exists terms_version text not null default 'tasks-2026-11';
update app.task_settings set terms_version = 'tasks-2026-11b' where id;

-- ---------- business profiles ----------
create table if not exists app.business_profiles (
  org_id uuid primary key references app.organizations(id) on delete cascade,
  website text check (website is null or website ~* '^https?://[^\s]+$'),
  country text not null check (length(country) between 2 and 60),
  billing_email text not null check (billing_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  about text not null default '' check (length(about) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- work orders: the 2.1 projects table, with two new kinds and the full lifecycle ----------
alter table app.projects drop constraint if exists projects_kind_check;
alter table app.projects add constraint projects_kind_check check (kind in ('audit', 'pilot', 'task', 'project'));
alter table app.projects drop constraint if exists projects_status_check;
alter table app.projects add constraint projects_status_check check (status in ('draft', 'requested', 'returned', 'quoted', 'awaiting_payment', 'active', 'delivered', 'accepted', 'closed'));
alter table app.projects add column if not exists domain_id text references app.domains(id);
alter table app.projects add column if not exists spec jsonb not null default '{}';
alter table app.projects add column if not exists confidential boolean not null default true;
alter table app.projects add column if not exists wanted_by date;
alter table app.projects add column if not exists budget_cents int check (budget_cents is null or budget_cents between 100 and 10000000);
alter table app.projects add column if not exists cupel_note text;
alter table app.projects add column if not exists closed_reason text;
alter table app.projects add column if not exists attachment_name text;
alter table app.projects add column if not exists attachment_size int;
alter table app.projects add column if not exists created_by uuid references app.profiles(id);
alter table app.projects add column if not exists updated_at timestamptz not null default now();
alter table app.projects add column if not exists submitted_at timestamptz;
alter table app.projects add column if not exists activated_at timestamptz;
alter table app.projects add column if not exists completed_at timestamptz;

alter table app.quotes add column if not exists lines jsonb;            -- [{"task_id", "code", "title", "pay_cents", "fee_cents"}] for work orders
alter table app.quotes add column if not exists fee_pct int;
alter table app.quotes add column if not exists expert_cents bigint;
alter table app.quotes add column if not exists fee_cents bigint;
alter table app.quotes add column if not exists decline_reason text;

alter table app.paid_tasks add column if not exists in_order_at timestamptz;   -- when the task became a paid item of a work order
alter table app.paid_tasks add column if not exists cancelled_at timestamptz;
alter table app.paid_tasks add column if not exists cancel_reason text;

alter table app.task_claims add column if not exists revision_round int not null default 0 check (revision_round between 0 and 2);
alter table app.task_claims add column if not exists revision_note text;

alter table app.task_earnings add column if not exists status text not null default 'available' check (status in ('held', 'available', 'cancelled'));
alter table app.task_earnings add column if not exists released_at timestamptz;

alter table app.task_blobs drop constraint if exists task_blobs_kind_check;
alter table app.task_blobs add constraint task_blobs_kind_check check (kind in ('submission', 'starter', 'brief'));

create sequence if not exists app.work_invoice_seq start 1;

-- one row per time Cupel hands an accepted piece of work to the business
create table if not exists app.work_deliveries (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references app.projects(id),
  task_id uuid not null references app.paid_tasks(id),
  claim_id uuid not null references app.task_claims(id),
  submission_id uuid not null references app.task_submissions(id),
  round int not null default 0 check (round between 0 and 2),           -- revisions before this delivery
  qa_note text not null check (length(qa_note) between 20 and 4000),     -- Cupel's note to the business
  delivered_at timestamptz not null default now(),
  respond_by timestamptz not null,
  status text not null default 'delivered' check (status in ('delivered', 'accepted', 'revision_requested', 'revision_sent', 'superseded')),
  auto boolean not null default false,
  decided_by uuid references app.profiles(id),
  decided_at timestamptz,
  revision_reason text,
  revision_requirements text[],
  revision_at timestamptz,
  ruling text,                                                             -- Cupel's ruling on a revision request
  ruled_at timestamptz
);
create unique index if not exists work_deliveries_one_open on app.work_deliveries(task_id) where status in ('delivered', 'revision_requested');

-- what happened to an order, in order: the business sees all of it
create table if not exists app.work_events (
  id bigserial primary key,
  order_id uuid not null references app.projects(id) on delete cascade,
  task_id uuid references app.paid_tasks(id),
  at timestamptz not null default now(),
  actor text not null check (actor in ('business', 'cupel', 'expert', 'system')),
  kind text not null,
  note text not null default ''
);
create index if not exists work_events_order on app.work_events(order_id, id);

create table if not exists app.work_refunds (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references app.projects(id),
  amount_cents int not null check (amount_cents > 0),
  reference text not null check (length(reference) between 4 and 80),
  note text not null default '',
  recorded_by uuid not null references app.profiles(id),
  recorded_at timestamptz not null default now()
);

alter table app.business_profiles enable row level security;
alter table app.work_deliveries enable row level security;
alter table app.work_events enable row level security;
alter table app.work_refunds enable row level security;

-- ---------- helpers ----------
create or replace function app.is_work_order(p_order uuid) returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.projects where id = p_order and kind in ('task', 'project'))
$$;
create or replace function app.work_event(p_order uuid, p_task uuid, p_actor text, p_kind text, p_note text default '') returns void
language sql security definer set search_path = app as $$
  insert into app.work_events(order_id, task_id, actor, kind, note) values (p_order, p_task, p_actor, p_kind, left(coalesce(p_note, ''), 2000))
$$;
-- the expert's best public passport code for a task's field (the business sees this, never the name)
create or replace function app.work_passport_code(p_user uuid, p_task uuid) returns text language sql stable security definer set search_path = app as $$
  select p.public_code from app.passports p join app.paid_tasks t on t.id = p_task
  where p.expert_id = p_user and p.status = 'active' and (p.domain_id = t.domain_id or p.domain_id = any(t.also_open_to))
  order by (p.domain_id = t.domain_id) desc, p.weighted_score desc nulls last limit 1
$$;
create or replace function app.work_order_of_task(p_task uuid) returns uuid language sql stable security definer set search_path = app as $$
  select pj.id from app.paid_tasks t join app.projects pj on pj.id = t.project_id where t.id = p_task and pj.kind in ('task', 'project')
$$;
create or replace function app.work_line_cents(p_pay int, p_pct int) returns int language sql immutable as $$
  select p_pay + round(p_pay * p_pct / 100.0)::int
$$;

-- ---------- business accounts ----------
create or replace function app.check_business_profile(p jsonb) returns jsonb language plpgsql immutable as $$
declare w text := nullif(trim(coalesce(p ->> 'website', '')), ''); c text := trim(coalesce(p ->> 'country', '')); e text := lower(trim(coalesce(p ->> 'billing_email', '')));
begin
  if w is not null and w !~* '^https?://' then w := 'https://' || w; end if;
  if w is not null and w !~* '^https?://[a-z0-9.-]+\.[a-z]{2,}(/[^\s]*)?$' then raise exception 'give the website as an address such as example.com'; end if;
  if length(c) < 2 or length(c) > 60 then raise exception 'say which country the business is in'; end if;
  if e !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'give an email address for invoices'; end if;
  return jsonb_build_object('website', w, 'country', c, 'billing_email', e, 'about', left(trim(coalesce(p ->> 'about', '')), 1000));
end $$;

create or replace function app.create_business(p_name text, p_profile jsonb) returns uuid language plpgsql security definer set search_path = app as $$
declare o uuid; pr jsonb;
begin
  if app.uid() is null then raise exception 'sign in required'; end if;
  if coalesce(length(trim(p_name)), 0) < 2 then raise exception 'give the business name'; end if;
  pr := app.check_business_profile(coalesce(p_profile, '{}'));
  if (select count(*) from app.org_members where user_id = app.uid() and role = 'owner') >= 5 then raise exception 'you already own five business accounts'; end if;
  o := app.create_organization(left(trim(p_name), 200));
  insert into app.business_profiles(org_id, website, country, billing_email, about) values (o, pr ->> 'website', pr ->> 'country', pr ->> 'billing_email', pr ->> 'about');
  perform app.log('business.create', 'organization', o::text, jsonb_build_object('name', trim(p_name), 'country', pr ->> 'country'));
  return o;
end $$;

create or replace function app.update_business_profile(p_org uuid, p_profile jsonb) returns void language plpgsql security definer set search_path = app as $$
declare pr jsonb;
begin
  if not app.is_org_owner(p_org) then raise exception 'only an owner of this business can change its details'; end if;
  pr := app.check_business_profile(coalesce(p_profile, '{}'));
  insert into app.business_profiles(org_id, website, country, billing_email, about) values (p_org, pr ->> 'website', pr ->> 'country', pr ->> 'billing_email', pr ->> 'about')
  on conflict (org_id) do update set website = excluded.website, country = excluded.country, billing_email = excluded.billing_email, about = excluded.about, updated_at = now();
  perform app.log('business.profile', 'organization', p_org::text, '{}');
end $$;

-- ---------- the business writes ----------
-- a task in the benchmark structure, or a project brief; checked and normalised here
create or replace function app.check_work_spec(p_kind text, s jsonb) returns jsonb language plpgsql immutable as $$
declare req jsonb; crit jsonb; files jsonb; x jsonb; i int := 0;
  t text := trim(coalesce(s ->> 'summary', ''));
begin
  if length(t) < 10 or length(t) > 400 then raise exception 'write a one-line summary (10 to 400 characters)'; end if;
  if p_kind = 'task' then
    if length(trim(coalesce(s ->> 'instructions', ''))) < 20 then raise exception 'write the problem statement: what to build or solve'; end if;
    if length(s ->> 'instructions') > 20000 or length(coalesce(s ->> 'context', '')) > 8000 or length(coalesce(s ->> 'examples', '')) > 12000 or length(coalesce(s ->> 'constraints', '')) > 4000 then
      raise exception 'one of the sections is too long';
    end if;
    req := coalesce(s -> 'requirements', '[]');
    if jsonb_typeof(req) <> 'array' or jsonb_array_length(req) < 1 or jsonb_array_length(req) > 15 then raise exception 'list 1 to 15 requirements, one per line'; end if;
    -- a saved spec holds {"id", "text"} objects: read them as their text, so a saved spec checks again unchanged
    req := (select jsonb_agg(case when jsonb_typeof(e) = 'object' then coalesce(e -> 'text', 'null'::jsonb) else e end order by n) from jsonb_array_elements(req) with ordinality a(e, n));
    for x in select * from jsonb_array_elements(req) loop
      i := i + 1;
      if jsonb_typeof(x) <> 'string' or length(trim(x #>> '{}')) < 5 or length(x #>> '{}') > 600 then raise exception 'requirement % needs 5 to 600 characters', i; end if;
    end loop;
    if length(trim(coalesce(s ->> 'deliverable', ''))) < 10 or length(s ->> 'deliverable') > 4000 then raise exception 'say what should be handed in'; end if;
    files := coalesce(s -> 'required_files', '[]');
    if jsonb_typeof(files) <> 'array' or jsonb_array_length(files) > 20 then raise exception 'list at most 20 files'; end if;
    if exists (select 1 from jsonb_array_elements_text(files) f where f ~ '(^/|\.\.|\\)' or length(f) > 200) then raise exception 'file names must be relative paths without .. or backslashes'; end if;
    crit := coalesce(s -> 'criteria', '[]');
    if jsonb_typeof(crit) <> 'array' or jsonb_array_length(crit) < 1 or jsonb_array_length(crit) > 12 then raise exception 'list 1 to 12 acceptance criteria'; end if;
    i := 0;
    for x in select * from jsonb_array_elements(crit) loop
      i := i + 1;
      if jsonb_typeof(x) <> 'object' or length(trim(coalesce(x ->> 'criterion', ''))) < 5 or length(x ->> 'criterion') > 500 then raise exception 'acceptance criterion % needs a description', i; end if;
      if x ? 'weight' and (jsonb_typeof(x -> 'weight') <> 'number' or (x ->> 'weight')::numeric not between 1 and 100) then raise exception 'acceptance criterion % needs a weight from 1 to 100', i; end if;
    end loop;
    return jsonb_build_object('summary', t, 'instructions', trim(s ->> 'instructions'), 'context', trim(coalesce(s ->> 'context', '')),
      'requirements', (select jsonb_agg(jsonb_build_object('id', 'R' || n, 'text', trim(e #>> '{}')) order by n) from jsonb_array_elements(req) with ordinality a(e, n)),
      'examples', trim(coalesce(s ->> 'examples', '')), 'constraints', trim(coalesce(s ->> 'constraints', '')), 'deliverable', trim(s ->> 'deliverable'),
      'required_files', coalesce((select jsonb_agg(trim(f)) from jsonb_array_elements_text(files) f where trim(f) <> ''), '[]'),
      'criteria', (select jsonb_agg(jsonb_build_object('id', 'c' || n, 'criterion', trim(e ->> 'criterion'), 'weight', coalesce((e ->> 'weight')::int, 10)) order by n) from jsonb_array_elements(crit) with ordinality a(e, n)));
  elsif p_kind = 'project' then
    if length(trim(coalesce(s ->> 'outcome', ''))) < 30 or length(s ->> 'outcome') > 8000 then raise exception 'describe the outcome you need in a few sentences'; end if;
    if length(trim(coalesce(s ->> 'scope', ''))) < 20 or length(s ->> 'scope') > 8000 then raise exception 'describe the scope and volume of the work'; end if;
    if length(trim(coalesce(s ->> 'acceptance', ''))) < 20 or length(s ->> 'acceptance') > 4000 then raise exception 'say how you will judge that the work is done'; end if;
    if length(coalesce(s ->> 'milestones', '')) > 4000 or length(coalesce(s ->> 'context', '')) > 8000 then raise exception 'one of the sections is too long'; end if;
    return jsonb_build_object('summary', t, 'outcome', trim(s ->> 'outcome'), 'scope', trim(s ->> 'scope'), 'acceptance', trim(s ->> 'acceptance'),
      'milestones', trim(coalesce(s ->> 'milestones', '')), 'context', trim(coalesce(s ->> 'context', '')));
  end if;
  raise exception 'work is a task or a project';
end $$;

create or replace function app.save_work_order(p_id uuid, p_org uuid, p jsonb) returns uuid language plpgsql security definer set search_path = app as $$
declare o app.projects; k text; sp jsonb; d text := p ->> 'domain_id'; wb date; bud int; idn uuid;
begin
  if app.uid() is null then raise exception 'sign in required'; end if;
  if jsonb_typeof(p) <> 'object' then raise exception 'work details must be an object'; end if;
  if p_id is not null then
    select * into o from app.projects where id = p_id for update;
    if o.id is null or not app.is_org_member(o.org_id) or o.kind not in ('task', 'project') then raise exception 'work order not found'; end if;
    if o.status not in ('draft', 'returned') then raise exception 'this work is with Cupel: withdraw it first, or ask Cupel to return it'; end if;
    k := o.kind;
  else
    if p_org is null or not app.is_org_member(p_org) then raise exception 'not a member of this business'; end if;
    if not exists (select 1 from app.business_profiles where org_id = p_org) then raise exception 'add the business details first'; end if;
    k := p ->> 'kind';
    if k not in ('task', 'project') then raise exception 'choose a task or a project'; end if;
  end if;
  if coalesce(length(trim(p ->> 'title')), 0) not between 5 and 160 then raise exception 'give the work a title (5 to 160 characters)'; end if;
  if d is null or not exists (select 1 from app.domains where id = d and active) then raise exception 'choose the field of the work'; end if;
  wb := nullif(p ->> 'wanted_by', '')::date;
  if wb is not null and wb < current_date + 2 then raise exception 'a wanted-by date must be at least two days away'; end if;
  bud := nullif(p ->> 'budget_cents', '')::int;
  if bud is not null and (bud < 100 or bud > 10000000) then raise exception 'a budget must be between $1 and $100,000'; end if;
  sp := app.check_work_spec(k, coalesce(p -> 'spec', '{}'));
  if p_id is null then
    insert into app.projects(org_id, title, kind, status, brief, domain_id, spec, confidential, wanted_by, budget_cents, created_by)
    values (p_org, trim(p ->> 'title'), k, 'draft', sp ->> 'summary', d, sp, coalesce((p ->> 'confidential')::boolean, true), wb, bud, app.uid()) returning id into idn;
    perform app.work_event(idn, null, 'business', 'created', 'Draft started');
    perform app.log('work.create', 'project', idn::text, jsonb_build_object('kind', k));
    return idn;
  end if;
  update app.projects set title = trim(p ->> 'title'), brief = sp ->> 'summary', domain_id = d, spec = sp, confidential = coalesce((p ->> 'confidential')::boolean, true),
    wanted_by = wb, budget_cents = bud, updated_at = now() where id = p_id;
  perform app.log('work.edit', 'project', p_id::text, '{}');
  return p_id;
end $$;

create or replace function app.set_work_attachment(p_order uuid, p_name text, p_b64 text) returns void language plpgsql security definer set search_path = app as $$
declare o app.projects; b bytea;
begin
  select * into o from app.projects where id = p_order for update;
  if o.id is null or not app.is_org_member(o.org_id) or o.kind not in ('task', 'project') then raise exception 'work order not found'; end if;
  if o.status not in ('draft', 'returned') then raise exception 'files can be changed only while the work is a draft or returned to you'; end if;
  if p_b64 is null then
    delete from app.task_blobs where kind = 'brief' and ref_id = p_order;
    update app.projects set attachment_name = null, attachment_size = null, updated_at = now() where id = p_order;
    return;
  end if;
  if coalesce(length(trim(p_name)), 0) < 3 or p_name ~ '[/\\]' or length(p_name) > 200 then raise exception 'give the file a plain name'; end if;
  b := decode(p_b64, 'base64');
  if octet_length(b) < 1 or octet_length(b) > 4194304 then raise exception 'the file can be up to 4 MB'; end if;
  insert into app.task_blobs(kind, ref_id, bytes, size_bytes) values ('brief', p_order, b, octet_length(b))
  on conflict (kind, ref_id) do update set bytes = excluded.bytes, size_bytes = excluded.size_bytes, created_at = now(), purged_at = null;
  update app.projects set attachment_name = trim(p_name), attachment_size = octet_length(b), updated_at = now() where id = p_order;
end $$;

create or replace function app.submit_work_order(p_order uuid) returns void language plpgsql security definer set search_path = app as $$
declare o app.projects;
begin
  select * into o from app.projects where id = p_order for update;
  if o.id is null or not app.is_org_member(o.org_id) or o.kind not in ('task', 'project') then raise exception 'work order not found'; end if;
  if o.status not in ('draft', 'returned') then raise exception 'this work has already been sent to Cupel'; end if;
  perform app.check_work_spec(o.kind, o.spec);
  update app.projects set status = 'requested', submitted_at = now(), updated_at = now() where id = p_order;
  perform app.work_event(p_order, null, 'business', 'submitted', case when o.status = 'returned' then 'Sent back to Cupel with the changes' else 'Sent to Cupel for the standards review' end);
  perform app.log('work.submit', 'project', p_order::text, '{}');
end $$;

create or replace function app.withdraw_work_order(p_order uuid) returns void language plpgsql security definer set search_path = app as $$
declare o app.projects;
begin
  select * into o from app.projects where id = p_order for update;
  if o.id is null or not app.is_org_member(o.org_id) or o.kind not in ('task', 'project') then raise exception 'work order not found'; end if;
  if o.status <> 'requested' then raise exception 'only work waiting for Cupel''s review can be withdrawn'; end if;
  if exists (select 1 from app.paid_tasks where project_id = p_order and status <> 'closed') then raise exception 'Cupel has started turning this into tasks: ask Cupel to return it instead'; end if;
  update app.projects set status = 'draft', updated_at = now() where id = p_order;
  perform app.work_event(p_order, null, 'business', 'withdrawn', 'Taken back to edit');
end $$;

-- the business owner cancels before paying; the open invoice is voided
create or replace function app.cancel_work_order(p_order uuid, p_reason text) returns void language plpgsql security definer set search_path = app as $$
declare o app.projects;
begin
  select * into o from app.projects where id = p_order for update;
  if o.id is null or not app.is_org_member(o.org_id) or o.kind not in ('task', 'project') then raise exception 'work order not found'; end if;
  if not app.is_org_owner(o.org_id) then raise exception 'only an owner of this business can cancel work'; end if;
  if o.status not in ('draft', 'requested', 'returned', 'quoted', 'awaiting_payment') then raise exception 'paid work cannot be cancelled here: contact Cupel'; end if;
  if coalesce(length(trim(p_reason)), 0) < 5 then raise exception 'say why, in a few words'; end if;
  if exists (select 1 from app.payment_claims c join app.invoices i on i.id = c.invoice_id where i.project_id = p_order and c.status = 'open') then
    raise exception 'a payment you reported is being checked: contact Cupel to cancel';
  end if;
  update app.projects set status = 'closed', closed_reason = 'Cancelled by the business: ' || left(trim(p_reason), 300), updated_at = now() where id = p_order;
  update app.quotes set status = 'withdrawn' where project_id = p_order and status = 'proposed';
  update app.invoices set status = 'void' where project_id = p_order and status = 'issued';
  update app.paid_tasks set status = 'closed', updated_at = now() where project_id = p_order and status = 'draft';
  perform app.work_event(p_order, null, 'business', 'cancelled', left(trim(p_reason), 300));
  perform app.log('work.cancel', 'project', p_order::text, jsonb_build_object('reason', left(trim(p_reason), 300)));
end $$;

-- ---------- Cupel: the standards review and the quote ----------
create or replace function app.return_work_order(p_order uuid, p_note text) returns void language plpgsql security definer set search_path = app as $$
declare o app.projects;
begin
  if not app.is_admin() then raise exception 'only Cupel can return work'; end if;
  select * into o from app.projects where id = p_order for update;
  if o.id is null or o.kind not in ('task', 'project') then raise exception 'work order not found'; end if;
  if o.status <> 'requested' then raise exception 'only work waiting for review can be returned'; end if;
  if coalesce(length(trim(p_note)), 0) < 10 then raise exception 'say what the business should change'; end if;
  update app.projects set status = 'returned', cupel_note = left(trim(p_note), 4000), updated_at = now() where id = p_order;
  perform app.work_event(p_order, null, 'cupel', 'returned', left(trim(p_note), 4000));
  perform app.log('work.return', 'project', p_order::text, '{}');
end $$;

create or replace function app.decline_work_order(p_order uuid, p_reason text) returns void language plpgsql security definer set search_path = app as $$
declare o app.projects;
begin
  if not app.is_admin() then raise exception 'only Cupel can decline work'; end if;
  select * into o from app.projects where id = p_order for update;
  if o.id is null or o.kind not in ('task', 'project') then raise exception 'work order not found'; end if;
  if o.status not in ('requested', 'returned') then raise exception 'only work that has not been quoted can be declined'; end if;
  if coalesce(length(trim(p_reason)), 0) < 10 then raise exception 'give the business a reason'; end if;
  update app.projects set status = 'closed', closed_reason = 'Declined by Cupel: ' || left(trim(p_reason), 1000), cupel_note = left(trim(p_reason), 4000), updated_at = now() where id = p_order;
  update app.paid_tasks set status = 'closed', updated_at = now() where project_id = p_order and status = 'draft';
  perform app.work_event(p_order, null, 'cupel', 'declined', left(trim(p_reason), 1000));
  perform app.log('work.decline', 'project', p_order::text, '{}');
end $$;

-- Cupel turns the business's spec into a draft task it can then edit in the task editor
create or replace function app.task_from_work_order(p_order uuid) returns uuid language plpgsql security definer set search_path = app as $$
declare o app.projects; s jsonb; t uuid; pay int; hrs int;
begin
  if not app.is_admin() then raise exception 'only Cupel can create tasks'; end if;
  select * into o from app.projects where id = p_order;
  if o.id is null or o.kind not in ('task', 'project') then raise exception 'work order not found'; end if;
  if o.status <> 'requested' then raise exception 'tasks are added while the work is with Cupel for review'; end if;
  s := o.spec;
  pay := least(50000, greatest(500, coalesce((o.budget_cents / (1 + (select client_fee_pct from app.task_settings where id) / 100.0))::int / 100 * 100, 5000)));
  hrs := least(720, greatest(24, coalesce(((o.wanted_by - current_date) * 24 * 2 / 3)::int, 72)));
  t := app.save_paid_task(null, jsonb_build_object(
    'kind', 'project', 'project_id', o.id, 'confidential', o.confidential, 'domain_id', o.domain_id, 'title', left(o.title, 160), 'summary', s ->> 'summary',
    'instructions', case when o.kind = 'task' then s ->> 'instructions' else (s ->> 'outcome') || E'\n\nScope: ' || (s ->> 'scope') end,
    'context', case when o.kind = 'task' then s ->> 'context' else s ->> 'context' end,
    'requirements', case when o.kind = 'task' then (select jsonb_agg(r ->> 'text') from jsonb_array_elements(s -> 'requirements') r)
                         else (select coalesce(jsonb_agg(x), '["Meets the acceptance criteria in the brief"]'::jsonb) from (select left(trim(l), 600) x from regexp_split_to_table(s ->> 'acceptance', E'\n+') l where length(trim(l)) >= 5 limit 15) a) end,
    'examples', case when o.kind = 'task' then s ->> 'examples' else '' end,
    'constraints', case when o.kind = 'task' then s ->> 'constraints' else s ->> 'milestones' end,
    'deliverable', case when o.kind = 'task' then s ->> 'deliverable' else 'Everything the acceptance criteria name, in one zip, with a README.md explaining it' end,
    'required_files', case when o.kind = 'task' then s -> 'required_files' else '["README.md"]'::jsonb end,
    'rubric', case when o.kind = 'task' then (select jsonb_agg(jsonb_build_object('criterion', c ->> 'criterion', 'weight', (c ->> 'weight')::int)) from jsonb_array_elements(s -> 'criteria') c)
                   else '[{"criterion": "Meets every acceptance criterion in the brief", "weight": 70}, {"criterion": "Clear, documented and easy to check", "weight": 30}]'::jsonb end,
    'pay_cents', pay, 'level', 'standard', 'hours_allowed', hrs, 'est_minutes', 240,
    'reviewer_notes', 'From work order ' || left(o.id::text, 8) || ' (' || o.title || '). Check the business''s spec before quoting.'));
  if o.attachment_name is not null then
    insert into app.task_blobs(kind, ref_id, bytes, size_bytes) select 'starter', t, bytes, size_bytes from app.task_blobs where kind = 'brief' and ref_id = p_order and bytes is not null
    on conflict (kind, ref_id) do update set bytes = excluded.bytes, size_bytes = excluded.size_bytes;
    update app.paid_tasks set starter_name = o.attachment_name, starter_size = o.attachment_size where id = t and exists (select 1 from app.task_blobs where kind = 'starter' and ref_id = t);
  end if;
  return t;
end $$;

create or replace function app.quote_work_order(p_order uuid, p_message text, p_valid_days int default 14) returns uuid language plpgsql security definer set search_path = app as $$
declare o app.projects; pct int; ls jsonb; ex bigint; fee bigint; q uuid;
begin
  if not app.is_admin() then raise exception 'only Cupel can quote'; end if;
  select * into o from app.projects where id = p_order for update;
  if o.id is null or o.kind not in ('task', 'project') then raise exception 'work order not found'; end if;
  if o.status <> 'requested' then raise exception 'only work waiting for review can be quoted'; end if;
  if coalesce(length(trim(p_message)), 0) < 20 then raise exception 'write the quote message for the business (scope, timing, what is included)'; end if;
  if coalesce(p_valid_days, 14) not between 1 and 60 then raise exception 'a quote is valid for 1 to 60 days'; end if;
  select client_fee_pct into pct from app.task_settings where id;
  select jsonb_agg(jsonb_build_object('task_id', t.id, 'code', t.code, 'title', t.title, 'pay_cents', t.pay_cents, 'fee_cents', app.work_line_cents(t.pay_cents, pct) - t.pay_cents,
           'hours_allowed', t.hours_allowed) order by t.code), sum(t.pay_cents), sum(app.work_line_cents(t.pay_cents, pct) - t.pay_cents)
    into ls, ex, fee from app.paid_tasks t where t.project_id = p_order and t.status = 'draft' and t.kind = 'project';
  if ls is null then raise exception 'create at least one task for this work first'; end if;
  update app.quotes set status = 'withdrawn' where project_id = p_order and status = 'proposed';
  insert into app.quotes(project_id, scope, amount_cents, currency, valid_until, created_by, lines, fee_pct, expert_cents, fee_cents)
  values (p_order, left(trim(p_message), 4000), ex + fee, 'USD', current_date + coalesce(p_valid_days, 14), app.uid(), ls, pct, ex, fee) returning id into q;
  update app.projects set status = 'quoted', cupel_note = null, updated_at = now() where id = p_order;
  perform app.work_event(p_order, null, 'cupel', 'quoted', 'Fixed price ' || to_char((ex + fee) / 100.0, 'FM$999,990.00') || ' for ' || jsonb_array_length(ls) || ' item(s), valid ' || coalesce(p_valid_days, 14) || ' days');
  perform app.log('work.quote', 'project', p_order::text, jsonb_build_object('quote', q, 'amount_cents', ex + fee));
  return q;
end $$;

create or replace function app.withdraw_work_quote(p_order uuid) returns void language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only Cupel can withdraw a quote'; end if;
  if not exists (select 1 from app.projects where id = p_order and kind in ('task', 'project') and status = 'quoted') then raise exception 'there is no open quote on this work'; end if;
  update app.quotes set status = 'withdrawn' where project_id = p_order and status = 'proposed';
  update app.projects set status = 'requested', updated_at = now() where id = p_order;
  perform app.work_event(p_order, null, 'cupel', 'quote_withdrawn', 'Cupel withdrew the quote to change it');
end $$;

create or replace function app.decide_work_quote(p_quote uuid, p_accept boolean, p_reason text default '') returns text language plpgsql security definer set search_path = app as $$
declare qt app.quotes; o app.projects; l jsonb; num text;
begin
  select * into qt from app.quotes where id = p_quote for update;
  if qt.id is null or not app.is_org_member(app.project_org(qt.project_id)) then raise exception 'quote not found'; end if;
  select * into o from app.projects where id = qt.project_id for update;
  if o.kind not in ('task', 'project') then raise exception 'quote not found'; end if;
  if not app.is_org_owner(o.org_id) then raise exception 'only an owner of this business can accept or decline a quote'; end if;
  if qt.status <> 'proposed' or o.status <> 'quoted' then raise exception 'this quote has already been decided'; end if;
  if not p_accept then
    if coalesce(length(trim(p_reason)), 0) < 5 then raise exception 'tell Cupel why, so it can send a better quote'; end if;
    update app.quotes set status = 'declined', decided_by = app.uid(), decided_at = now(), decline_reason = left(trim(p_reason), 1000) where id = p_quote;
    update app.projects set status = 'requested', updated_at = now() where id = o.id;
    perform app.work_event(o.id, null, 'business', 'quote_declined', left(trim(p_reason), 1000));
    return null;
  end if;
  if qt.lines is null or jsonb_array_length(qt.lines) = 0 then raise exception 'this quote has no items: ask Cupel for an updated one'; end if;
  if qt.valid_until < current_date then raise exception 'this quote expired on %: ask Cupel for a new one', to_char(qt.valid_until, 'DD Mon YYYY'); end if;
  for l in select * from jsonb_array_elements(qt.lines) loop
    if not exists (select 1 from app.paid_tasks t where t.id = (l ->> 'task_id')::uuid and t.status = 'draft' and t.pay_cents = (l ->> 'pay_cents')::int and t.project_id = o.id) then
      raise exception 'Cupel has changed this work since the quote: ask for an updated quote';
    end if;
  end loop;
  num := 'CW-' || to_char(now() at time zone 'Africa/Nairobi', 'YYMM') || '-' || lpad(nextval('app.work_invoice_seq')::text, 4, '0');
  update app.quotes set status = 'accepted', decided_by = app.uid(), decided_at = now() where id = p_quote;
  insert into app.invoices(org_id, project_id, number, amount_cents, currency, status) values (o.org_id, o.id, num, qt.amount_cents, qt.currency, 'issued');
  update app.projects set status = 'awaiting_payment', updated_at = now() where id = o.id;
  perform app.work_event(o.id, null, 'business', 'quote_accepted', 'Quote accepted');
  perform app.work_event(o.id, null, 'system', 'invoice_issued', 'Invoice ' || num || ' for ' || to_char(qt.amount_cents / 100.0, 'FM$999,990.00') || ': work starts when it is paid');
  perform app.log('work.quote_accept', 'project', o.id::text, jsonb_build_object('invoice', num));
  return num;
end $$;

-- payment confirmed (by PayPal, or by Cupel after checking PayPal) starts the work; a voided invoice closes it
create or replace function app.on_work_invoice() returns trigger language plpgsql security definer set search_path = app as $$
declare o app.projects; n int; l jsonb; qt app.quotes;
begin
  if new.project_id is null or new.status = old.status then return new; end if;
  select * into o from app.projects where id = new.project_id for update;
  if o.id is null or o.kind not in ('task', 'project') or o.status <> 'awaiting_payment' then return new; end if;
  if new.status = 'paid' then
    select * into qt from app.quotes where project_id = o.id and status = 'accepted' order by decided_at desc limit 1;
    n := 0;
    for l in select * from jsonb_array_elements(coalesce(qt.lines, '[]')) loop
      update app.paid_tasks set status = 'open', in_order_at = now(), published_at = coalesce(published_at, now()), updated_at = now()
      where id = (l ->> 'task_id')::uuid and status = 'draft';
      if found then n := n + 1; end if;
    end loop;
    update app.projects set status = 'active', activated_at = now(), updated_at = now() where id = o.id;
    perform app.work_event(o.id, null, 'system', 'paid', 'Payment for invoice ' || new.number || ' confirmed');
    perform app.work_event(o.id, null, 'system', 'published', n || ' item(s) published to verified experts in ' || coalesce((select name from app.domains where id = o.domain_id), 'the field'));
  elsif new.status = 'void' then
    update app.projects set status = 'closed', closed_reason = 'Cancelled by Cupel: the invoice was voided', updated_at = now() where id = o.id;
    update app.paid_tasks set status = 'closed', updated_at = now() where project_id = o.id and status = 'draft';
    perform app.work_event(o.id, null, 'cupel', 'cancelled', 'Invoice ' || new.number || ' voided; the work was not started');
  end if;
  return new;
end $$;
drop trigger if exists work_invoice_status on app.invoices;
create trigger work_invoice_status after update of status on app.invoices for each row execute function app.on_work_invoice();

-- ---------- expert work on order items: the business follows it in the event log ----------
create or replace function app.on_work_claim() returns trigger language plpgsql security definer set search_path = app as $$
declare o uuid := app.work_order_of_task(new.task_id); code text;
begin
  if o is null then return new; end if;
  if tg_op = 'INSERT' then
    code := app.work_passport_code(new.worker_id, new.task_id);
    perform app.work_event(o, new.task_id, 'expert', 'claimed', 'A verified expert' || coalesce(' (passport ' || code || ')', '') || ' took the task; due ' || to_char(new.due_at at time zone 'Africa/Nairobi', 'DD Mon HH24:MI') || ' Nairobi time');
    return new;
  end if;
  if new.status = old.status then return new; end if;
  if new.status = 'submitted' then
    perform app.work_event(o, new.task_id, 'expert', 'submitted', case when new.revision_round > 0 then 'Revision ' || new.revision_round || ' handed in; Cupel QA is reviewing it' else 'Work handed in; Cupel QA is reviewing it' end);
  elsif new.status in ('released', 'expired', 'rejected') then
    -- a revision that was not delivered: the held pay is cancelled and the task goes back to the pool
    if exists (select 1 from app.task_earnings where claim_id = new.id and status = 'held') then
      update app.task_earnings set status = 'cancelled', released_at = now() where claim_id = new.id and status = 'held';
      update app.work_deliveries set status = 'superseded' where claim_id = new.id and status = 'revision_sent';
    end if;
    perform app.work_event(o, new.task_id, case when new.status = 'released' and coalesce(new.end_note, '') like 'Taken back%' then 'cupel' when new.status = 'rejected' then 'cupel' when new.status = 'expired' then 'system' else 'expert' end,
      new.status, case new.status when 'released' then case when coalesce(new.end_note, '') like 'Taken back%' then 'Cupel took the task back; it is open for another verified expert' else 'The expert released the task; it is open for another verified expert' end
                                 when 'expired' then 'The time allowed ran out; the task is open for another verified expert'
                                 else 'Cupel QA did not accept the work; the task is open for another verified expert' end);
  end if;
  return new;
end $$;
drop trigger if exists work_claim_events on app.task_claims;
create trigger work_claim_events after insert or update of status on app.task_claims for each row execute function app.on_work_claim();

-- pay for client work in a work order is held until the business accepts the delivery
create or replace function app.on_work_earning() returns trigger language plpgsql security definer set search_path = app as $$
begin
  if app.work_order_of_task((select task_id from app.task_claims where id = new.claim_id)) is not null then new.status := 'held'; end if;
  return new;
end $$;
drop trigger if exists work_earning_hold on app.task_earnings;
create trigger work_earning_hold before insert on app.task_earnings for each row execute function app.on_work_earning();

-- ---------- Cupel's QA review (replaces 2.2's: client work in a work order needs a note to the business and becomes a delivery) ----------
drop function if exists app.review_task_submission(uuid, text, int, text, boolean);
create or replace function app.review_task_submission(p_submission uuid, p_decision text, p_score int, p_feedback text, p_reopen boolean default true, p_client_note text default null) returns void
language plpgsql security definer set search_path = app as $$
declare s app.task_submissions; c app.task_claims; latest int; o uuid; rnd int;
begin
  if not app.is_admin() then raise exception 'only an administrator can review paid tasks'; end if;
  select * into s from app.task_submissions where id = p_submission;
  if s.id is null then raise exception 'submission not found'; end if;
  select * into c from app.task_claims where id = s.claim_id for update;
  if c.worker_id = app.uid() then raise exception 'you cannot review your own work'; end if;
  if c.status <> 'submitted' then raise exception 'this submission is not waiting for review'; end if;
  select max(version) into latest from app.task_submissions where claim_id = c.id;
  if s.version <> latest then raise exception 'review the latest version of this work'; end if;
  if p_decision not in ('accepted', 'changes', 'rejected') then raise exception 'decide accepted, changes or rejected'; end if;
  if p_decision = 'accepted' and (p_score is null or p_score not between 1 and 5) then raise exception 'give a score from 1 to 5 when accepting'; end if;
  if coalesce(length(trim(p_feedback)), 0) < 5 then raise exception 'write feedback the worker can learn from'; end if;
  o := app.work_order_of_task(c.task_id);
  if o is not null and p_decision = 'accepted' and coalesce(length(trim(p_client_note)), 0) < 20 then raise exception 'write the QA note the business will read with the delivery (at least 20 characters)'; end if;
  if o is not null and p_decision = 'rejected' and not coalesce(p_reopen, true) then raise exception 'paid client work goes back to the pool; to stop it, cancel the item in Business work'; end if;
  insert into app.task_reviews(submission_id, reviewer_id, decision, score, feedback) values (p_submission, app.uid(), p_decision, p_score, left(trim(p_feedback), 4000));
  if p_decision = 'accepted' then
    update app.task_claims set status = 'accepted', ended_at = now() where id = c.id;
    update app.paid_tasks set status = 'done', updated_at = now() where id = c.task_id;
    insert into app.task_earnings(claim_id, worker_id, amount_cents) values (c.id, c.worker_id, c.pay_cents) on conflict (claim_id) do nothing;
    if o is not null then
      select count(*) into rnd from app.work_deliveries where task_id = c.task_id and status in ('revision_sent', 'superseded');
      update app.work_deliveries set status = 'superseded' where task_id = c.task_id and status = 'revision_sent';
      insert into app.work_deliveries(order_id, task_id, claim_id, submission_id, round, qa_note, respond_by)
      values (o, c.task_id, c.id, p_submission, least(rnd, 2), left(trim(p_client_note), 4000), now() + interval '7 days');
      perform app.work_event(o, c.task_id, 'cupel', 'delivered', 'Passed Cupel QA and delivered' || case when rnd > 0 then ' (after revision ' || rnd || ')' else '' end || '. Review it by ' || to_char((now() + interval '7 days') at time zone 'Africa/Nairobi', 'DD Mon') || '; after that it is accepted automatically');
    end if;
  elsif p_decision = 'changes' then
    update app.task_claims set status = 'changes', due_at = greatest(due_at, now() + interval '72 hours') where id = c.id;
    update app.paid_tasks set status = 'claimed', updated_at = now() where id = c.task_id;
    if o is not null then perform app.work_event(o, c.task_id, 'cupel', 'qa_changes', 'Cupel QA sent the work back to the expert for changes (72 hours)'); end if;
  else
    update app.task_claims set status = 'rejected', ended_at = now() where id = c.id;
    update app.paid_tasks set status = case when coalesce(p_reopen, true) then 'open' else 'closed' end, updated_at = now() where id = c.task_id;
  end if;
  perform app.log('task.reviewed', 'task_submission', p_submission::text, jsonb_build_object('decision', p_decision, 'score', p_score));
end $$;

-- ---------- the business: deliveries ----------
create or replace function app.release_work_earning(p_claim uuid) returns void language sql security definer set search_path = app as $$
  update app.task_earnings set status = 'available', released_at = now() where claim_id = p_claim and status = 'held'
$$;

-- deliveries past their review window are accepted; orders whose items are all settled are completed
create or replace function app.settle_work() returns int language plpgsql security definer set search_path = app as $$
declare d record; o record; n int := 0; acc int; can int; tot int;
begin
  for d in select * from app.work_deliveries where status = 'delivered' and respond_by < now() for update skip locked loop
    update app.work_deliveries set status = 'accepted', auto = true, decided_at = now() where id = d.id;
    perform app.release_work_earning(d.claim_id);
    perform app.work_event(d.order_id, d.task_id, 'system', 'accepted', 'Accepted automatically: the 7-day review window ended');
    n := n + 1;
  end loop;
  for o in select id from app.projects where kind in ('task', 'project') and status = 'active' for update skip locked loop
    select count(*), count(*) filter (where t.cancelled_at is not null),
           count(*) filter (where exists (select 1 from app.work_deliveries w where w.task_id = t.id and w.status = 'accepted'))
      into tot, can, acc from app.paid_tasks t where t.project_id = o.id and t.in_order_at is not null;
    if tot > 0 and acc + can = tot then
      if acc > 0 then
        update app.projects set status = 'accepted', completed_at = now(), updated_at = now() where id = o.id;
        perform app.work_event(o.id, null, 'system', 'completed', 'Every item is accepted' || case when can > 0 then ' or cancelled' else '' end || '. The work is complete');
      else
        update app.projects set status = 'closed', closed_reason = 'Every item was cancelled', completed_at = now(), updated_at = now() where id = o.id;
        perform app.work_event(o.id, null, 'system', 'closed', 'Every item was cancelled');
      end if;
    end if;
  end loop;
  return n;
end $$;

create or replace function app.decide_work_delivery(p_delivery uuid, p_accept boolean, p_reason text default '', p_requirements text[] default '{}') returns void
language plpgsql security definer set search_path = app as $$
declare d app.work_deliveries; ids text[];
begin
  perform app.settle_work();
  select * into d from app.work_deliveries where id = p_delivery for update;
  if d.id is null or not app.is_org_member(app.project_org(d.order_id)) then raise exception 'delivery not found'; end if;
  if d.status = 'accepted' and d.auto then raise exception 'this delivery was accepted automatically when the 7-day review window ended'; end if;
  if d.status <> 'delivered' then raise exception 'this delivery has already been decided'; end if;
  if p_accept then
    update app.work_deliveries set status = 'accepted', decided_by = app.uid(), decided_at = now() where id = p_delivery;
    perform app.release_work_earning(d.claim_id);
    perform app.work_event(d.order_id, d.task_id, 'business', 'accepted', 'Delivery accepted');
    perform app.settle_work();
    return;
  end if;
  if d.round >= 2 then raise exception 'both revision rounds for this item are used: accept it, or write to Cupel'; end if;
  if coalesce(length(trim(p_reason)), 0) < 30 then raise exception 'say what is missing against the requirements (at least 30 characters)'; end if;
  select array_agg(r ->> 'id') into ids from app.paid_tasks t, jsonb_array_elements(t.requirements) r where t.id = d.task_id;
  if coalesce(array_length(p_requirements, 1), 0) < 1 or not (p_requirements <@ ids) then raise exception 'choose the requirement(s) the work does not meet'; end if;
  update app.work_deliveries set status = 'revision_requested', revision_reason = left(trim(p_reason), 4000), revision_requirements = p_requirements, revision_at = now(),
    decided_by = app.uid(), decided_at = now() where id = p_delivery;
  perform app.work_event(d.order_id, d.task_id, 'business', 'revision_requested', 'Revision ' || (d.round + 1) || ' of 2 requested on ' || array_to_string(p_requirements, ', ') || ': ' || left(trim(p_reason), 1000));
end $$;

-- Cupel handles a revision request: back to the same expert, or a ruling that it asks for more than the written requirements
create or replace function app.handle_work_revision(p_delivery uuid, p_action text, p_note text default '') returns void language plpgsql security definer set search_path = app as $$
declare d app.work_deliveries; c app.task_claims;
begin
  if not app.is_admin() then raise exception 'only Cupel can handle revision requests'; end if;
  select * into d from app.work_deliveries where id = p_delivery for update;
  if d.id is null then raise exception 'delivery not found'; end if;
  if d.status <> 'revision_requested' then raise exception 'there is no open revision request on this delivery'; end if;
  if p_action = 'send_back' then
    select * into c from app.task_claims where id = d.claim_id for update;
    if c.status <> 'accepted' then raise exception 'the expert''s claim is no longer open for a revision: take the task back to the pool instead'; end if;
    if exists (select 1 from app.task_claims where task_id = d.task_id and status in ('active', 'submitted', 'changes')) then raise exception 'someone else holds this task'; end if;
    update app.task_claims set status = 'changes', ended_at = null, due_at = now() + interval '72 hours', revision_round = d.round + 1,
      revision_note = 'The client asked for a revision on ' || array_to_string(d.revision_requirements, ', ') || ': ' || d.revision_reason || case when coalesce(length(trim(p_note)), 0) > 0 then E'\n\nCupel: ' || trim(p_note) else '' end
    where id = c.id;
    update app.paid_tasks set status = 'claimed', updated_at = now() where id = d.task_id;
    update app.work_deliveries set status = 'revision_sent' where id = p_delivery;
    perform app.work_event(d.order_id, d.task_id, 'cupel', 'revision_sent', 'Cupel agreed and sent the revision to the expert: 72 hours');
  elsif p_action = 'rule' then
    if coalesce(length(trim(p_note)), 0) < 20 then raise exception 'explain to the business why the request goes beyond the written requirements'; end if;
    update app.work_deliveries set status = 'accepted', ruling = left(trim(p_note), 4000), ruled_at = now() where id = p_delivery;
    perform app.release_work_earning(d.claim_id);
    perform app.work_event(d.order_id, d.task_id, 'cupel', 'ruled', 'Cupel''s ruling: the request asks for more than the written requirements, so the delivery stands as accepted. ' || left(trim(p_note), 1500));
    perform app.settle_work();
  else
    raise exception 'send it back to the expert, or rule on it';
  end if;
  perform app.log('work.revision_' || p_action, 'work_delivery', p_delivery::text, '{}');
end $$;

-- ---------- Cupel: items and refunds after payment ----------
create or replace function app.cancel_work_item(p_task uuid, p_reason text) returns void language plpgsql security definer set search_path = app as $$
declare t app.paid_tasks; o app.projects; pct int;
begin
  if not app.is_admin() then raise exception 'only Cupel can cancel an item'; end if;
  select * into t from app.paid_tasks where id = p_task for update;
  if t.id is null or t.in_order_at is null then raise exception 'that task is not a paid item of a work order'; end if;
  select * into o from app.projects where id = t.project_id;
  if o.status <> 'active' then raise exception 'only items of work in progress can be cancelled'; end if;
  if t.cancelled_at is not null then raise exception 'this item is already cancelled'; end if;
  if t.status not in ('open', 'closed', 'draft') then raise exception 'someone holds this item or it has been delivered: take it back first'; end if;
  if coalesce(length(trim(p_reason)), 0) < 10 then raise exception 'give the business a reason'; end if;
  select fee_pct into pct from app.quotes where project_id = o.id and status = 'accepted' order by decided_at desc limit 1;
  update app.paid_tasks set status = 'closed', cancelled_at = now(), cancel_reason = left(trim(p_reason), 1000), updated_at = now() where id = p_task;
  perform app.work_event(o.id, p_task, 'cupel', 'item_cancelled', 'Item ' || t.code || ' cancelled: ' || left(trim(p_reason), 1000) || '. ' || to_char(app.work_line_cents(t.pay_cents, coalesce(pct, 0)) / 100.0, 'FM$999,990.00') || ' will be refunded');
  perform app.settle_work();
end $$;

create or replace function app.work_refund_owed(p_order uuid) returns int language sql stable security definer set search_path = app as $$
  select greatest(0, coalesce((select sum(app.work_line_cents(t.pay_cents, coalesce(q.fee_pct, 0))) from app.paid_tasks t
           left join lateral (select fee_pct from app.quotes where project_id = p_order and status = 'accepted' order by decided_at desc limit 1) q on true
           where t.project_id = p_order and t.in_order_at is not null and t.cancelled_at is not null), 0)
         - coalesce((select sum(amount_cents) from app.work_refunds where order_id = p_order), 0))::int
$$;

create or replace function app.record_work_refund(p_order uuid, p_amount_cents int, p_reference text, p_note text default '') returns void language plpgsql security definer set search_path = app as $$
declare owed int;
begin
  if not app.is_admin() then raise exception 'only Cupel can record refunds'; end if;
  if not app.is_work_order(p_order) then raise exception 'work order not found'; end if;
  owed := app.work_refund_owed(p_order);
  if p_amount_cents is null or p_amount_cents < 1 then raise exception 'give the amount refunded'; end if;
  if p_amount_cents > owed then raise exception 'that is more than the % owed on this work', to_char(owed / 100.0, 'FM$999,990.00'); end if;
  if coalesce(length(trim(p_reference)), 0) < 4 then raise exception 'give the PayPal refund transaction id'; end if;
  insert into app.work_refunds(order_id, amount_cents, reference, note, recorded_by) values (p_order, p_amount_cents, upper(trim(p_reference)), left(coalesce(p_note, ''), 500), app.uid());
  perform app.work_event(p_order, null, 'cupel', 'refunded', to_char(p_amount_cents / 100.0, 'FM$999,990.00') || ' refunded by PayPal (' || upper(trim(p_reference)) || ')');
end $$;

create or replace function app.set_work_fee(p_pct int) returns void language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can change the fee'; end if;
  if p_pct is null or p_pct not between 0 and 100 then raise exception 'the fee is 0 to 100 percent of expert pay'; end if;
  update app.task_settings set client_fee_pct = p_pct, updated_at = now() where id;
  perform app.log('work.fee', 'task_settings', 'fee', jsonb_build_object('pct', p_pct));
end $$;

-- ---------- files ----------
create or replace function app.work_file(p_kind text, p_ref uuid) returns jsonb language plpgsql stable security definer set search_path = app as $$
declare nm text; org uuid; b app.task_blobs; bk text; ref uuid;
begin
  if p_kind = 'brief' then
    select attachment_name, org_id into nm, org from app.projects where id = p_ref and kind in ('task', 'project');
    bk := 'brief'; ref := p_ref;
  elsif p_kind = 'delivery' then
    select s.file_name, app.project_org(d.order_id), d.submission_id into nm, org, ref from app.work_deliveries d join app.task_submissions s on s.id = d.submission_id where d.id = p_ref;
    bk := 'submission';
  end if;
  if org is null or not (app.is_org_member(org) or app.is_admin()) then raise exception 'file not found'; end if;
  select * into b from app.task_blobs where kind = bk and ref_id = ref;
  if b.ref_id is null then raise exception 'file not found'; end if;
  if b.bytes is null then raise exception 'this file was deleted 90 days after the work was decided'; end if;
  return jsonb_build_object('file_name', coalesce(nm, 'file'), 'size', b.size_bytes, 'b64', encode(b.bytes, 'base64'));
end $$;

-- ---------- reads ----------
-- one item as the business sees it: the state, the dates, the expert's passport code, never the name
create or replace function app.work_item_json(t app.paid_tasks, pct int, for_admin boolean) returns jsonb language sql stable security definer set search_path = app as $$
  with lc as (select * from app.task_claims c where c.task_id = t.id order by c.claimed_at desc limit 1),
       ld as (select * from app.work_deliveries d where d.task_id = t.id order by d.delivered_at desc limit 1)
  select jsonb_build_object('task_id', t.id, 'code', t.code, 'title', t.title, 'pay_cents', t.pay_cents, 'line_cents', app.work_line_cents(t.pay_cents, coalesce(pct, 0)),
    'hours_allowed', t.hours_allowed, 'requirements', t.requirements, 'cancel_reason', t.cancel_reason, 'cancelled_at', t.cancelled_at, 'published_at', t.published_at,
    'state', case when t.cancelled_at is not null then 'cancelled'
                  when (select status from ld) = 'accepted' then 'accepted'
                  when (select status from ld) = 'revision_requested' then 'revision'
                  when (select status from ld) = 'delivered' then 'delivered'
                  when (select status from lc) = 'submitted' then 'in_qa'
                  when (select status from lc) in ('active', 'changes') then 'in_progress'
                  when t.status = 'open' then 'open'
                  else 'priced' end,
    'revising', coalesce((select status from ld) = 'revision_sent', false) or (coalesce((select revision_round from lc), 0) > 0 and coalesce((select status from lc) in ('active', 'changes', 'submitted'), false)),
    'due_at', (select due_at from lc where status in ('active', 'changes')),
    'passport', (select app.work_passport_code(worker_id, t.id) from lc where status in ('active', 'changes', 'submitted', 'accepted')),
    'holder', case when for_admin then (select jsonb_build_object('claim_id', c.id, 'name', p.full_name, 'status', c.status) from lc c join app.profiles p on p.id = c.worker_id) end,
    'rounds_used', (select count(*) from app.work_deliveries w where w.task_id = t.id and w.status in ('revision_sent', 'superseded')) + case when (select status from ld) = 'revision_requested' then 1 else 0 end,
    'deliveries', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'round', d.round, 'qa_note', d.qa_note, 'delivered_at', d.delivered_at, 'respond_by', d.respond_by, 'status', d.status,
        'auto', d.auto, 'decided_at', d.decided_at, 'revision_reason', d.revision_reason, 'revision_requirements', d.revision_requirements, 'revision_at', d.revision_at,
        'ruling', d.ruling, 'file_name', s.file_name, 'size_bytes', s.size_bytes,
        'file_available', exists (select 1 from app.task_blobs b where b.kind = 'submission' and b.ref_id = d.submission_id and b.bytes is not null)) order by d.delivered_at desc)
      from app.work_deliveries d join app.task_submissions s on s.id = d.submission_id where d.task_id = t.id), '[]'))
$$;

create or replace function app.work_order_json(o app.projects, for_admin boolean) returns jsonb language sql stable security definer set search_path = app as $$
  with q as (select * from app.quotes where project_id = o.id and status in ('proposed', 'accepted') order by created_at desc limit 1)
  select jsonb_build_object('id', o.id, 'org_id', o.org_id, 'kind', o.kind, 'title', o.title, 'status', o.status, 'domain_id', o.domain_id, 'domain', (select name from app.domains where id = o.domain_id),
    'confidential', o.confidential, 'wanted_by', o.wanted_by, 'budget_cents', o.budget_cents, 'spec', o.spec, 'cupel_note', o.cupel_note, 'closed_reason', o.closed_reason,
    'attachment', case when o.attachment_name is null then null else jsonb_build_object('name', o.attachment_name, 'size', o.attachment_size) end,
    'created_at', o.created_at, 'updated_at', o.updated_at, 'submitted_at', o.submitted_at, 'activated_at', o.activated_at, 'completed_at', o.completed_at,
    'quote', (select jsonb_build_object('id', q.id, 'message', q.scope, 'amount_cents', q.amount_cents, 'currency', q.currency, 'valid_until', q.valid_until, 'status', q.status,
                'expired', q.valid_until < current_date, 'lines', q.lines, 'fee_pct', q.fee_pct, 'expert_cents', q.expert_cents, 'fee_cents', q.fee_cents, 'created_at', q.created_at) from q),
    'last_decline', (select jsonb_build_object('reason', decline_reason, 'at', decided_at) from app.quotes where project_id = o.id and status = 'declined' order by decided_at desc limit 1),
    'invoice', (select jsonb_build_object('number', i.number, 'amount_cents', i.amount_cents, 'currency', i.currency, 'status', i.status, 'created_at', i.created_at,
                  'overdue', i.status = 'issued' and i.created_at < now() - interval '30 days',
                  'claims', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'reference', c.reference, 'note', c.note, 'status', c.status, 'created_at', c.created_at) order by c.created_at desc), '[]')
                             from app.payment_claims c where c.invoice_id = i.id),
                  'paid_ref', (select provider_ref from app.payments p where p.invoice_id = i.id and p.status = 'verified' limit 1))
                from app.invoices i where i.project_id = o.id order by i.created_at desc limit 1),
    'items', coalesce((select jsonb_agg(app.work_item_json(t, (select fee_pct from q), for_admin) order by t.code) from app.paid_tasks t
                       where t.project_id = o.id and (t.in_order_at is not null or (for_admin and t.status = 'draft') or (t.status = 'draft' and o.status in ('quoted', 'awaiting_payment')))), '[]'),
    'refund_owed_cents', app.work_refund_owed(o.id),
    'refunds', coalesce((select jsonb_agg(jsonb_build_object('amount_cents', amount_cents, 'reference', reference, 'note', note, 'recorded_at', recorded_at) order by recorded_at) from app.work_refunds where order_id = o.id), '[]'),
    'events', coalesce((select jsonb_agg(jsonb_build_object('at', e.at, 'actor', e.actor, 'kind', e.kind, 'note', e.note, 'task', (select code from app.paid_tasks where id = e.task_id)) order by e.id desc)
                        from (select * from app.work_events where order_id = o.id order by id desc limit 200) e), '[]'))
$$;

create or replace function app.business_view(p_org uuid) returns jsonb language plpgsql security definer set search_path = app as $$
begin
  if not (app.is_org_member(p_org) or app.is_admin()) then raise exception 'business not found'; end if;
  perform app.settle_work();
  return jsonb_build_object(
    'profile', (select jsonb_build_object('website', website, 'country', country, 'billing_email', billing_email, 'about', about) from app.business_profiles where org_id = p_org),
    'fee_pct', (select client_fee_pct from app.task_settings where id),
    'orders', coalesce((select jsonb_agg(app.work_order_json(o, false) order by o.created_at desc) from app.projects o where o.org_id = p_org and o.kind in ('task', 'project')), '[]'));
end $$;

create or replace function app.admin_work_board() returns jsonb language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see business work'; end if;
  perform app.expire_task_claims();
  perform app.settle_work();
  return jsonb_build_object(
    'fee_pct', (select client_fee_pct from app.task_settings where id),
    'orders', coalesce((select jsonb_agg(app.work_order_json(o, true) || jsonb_build_object('org', (select name from app.organizations where id = o.org_id),
        'business', (select jsonb_build_object('website', website, 'country', country, 'billing_email', billing_email) from app.business_profiles where org_id = o.org_id))
        order by case o.status when 'requested' then 0 when 'awaiting_payment' then 1 when 'active' then 2 when 'quoted' then 3 when 'returned' then 4 when 'draft' then 6 else 5 end, o.updated_at desc)
      from app.projects o where o.kind in ('task', 'project') and o.status <> 'draft'), '[]'),
    'counts', app.work_queue_counts());
end $$;

create or replace function app.work_queue_counts() returns jsonb language sql stable security definer set search_path = app as $$
  select case when app.is_admin() then jsonb_build_object(
    'to_review', (select count(*) from app.projects where kind in ('task', 'project') and status = 'requested'),
    'awaiting_payment', (select count(*) from app.projects where kind in ('task', 'project') and status = 'awaiting_payment'),
    'payments_reported', (select count(*) from app.payment_claims c join app.invoices i on i.id = c.invoice_id join app.projects p on p.id = i.project_id where c.status = 'open' and p.kind in ('task', 'project')),
    'unclaimed_7d', (select count(*) from app.paid_tasks t where t.in_order_at is not null and t.status = 'open' and t.cancelled_at is null and t.in_order_at < now() - interval '7 days'),
    'revisions', (select count(*) from app.work_deliveries where status = 'revision_requested'),
    'refunds_owed', (select count(*) from app.projects o where o.kind in ('task', 'project') and app.work_refund_owed(o.id) > 0)) else '{}'::jsonb end
$$;

-- ---------- expert side: terms, conflicts of interest, held pay ----------
create or replace function app.accept_task_terms(p_version text) returns void language plpgsql security definer set search_path = app as $$
begin
  if app.uid() is null then raise exception 'sign in required'; end if;
  if trim(coalesce(p_version, '')) <> (select terms_version from app.task_settings where id) then raise exception 'the terms have been updated: reload the page and read them again'; end if;
  insert into app.task_terms(user_id, version, accepted_at) values (app.uid(), trim(p_version), now())
  on conflict (user_id) do update set version = excluded.version, accepted_at = excluded.accepted_at;
  perform app.log('task.terms_accepted', 'profile', app.uid()::text, jsonb_build_object('version', trim(p_version)));
end $$;

create or replace function app.claim_paid_task(p_task uuid, p_confidential_ack boolean default false) returns uuid language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); t app.paid_tasks; s app.task_settings; b jsonb; c uuid; live int;
begin
  if me is null then raise exception 'sign in required'; end if;
  perform app.expire_task_claims();
  select * into s from app.task_settings where id for update;   -- one claim at a time across the platform, so the budget holds
  select * into t from app.paid_tasks where id = p_task for update;
  if t.id is null or t.status = 'draft' then raise exception 'task not found'; end if;
  if t.status <> 'open' then raise exception 'someone else has taken this task, or it is closed'; end if;
  if not app.task_eligible(me, p_task) then raise exception 'expert work is for passport holders: pass an assessment in this field first'; end if;
  if not exists (select 1 from app.task_terms where user_id = me and version = s.terms_version) then raise exception 'accept the expert work terms first (they were updated)'; end if;
  if t.project_id is not null and exists (select 1 from app.org_members m join app.projects pj on pj.org_id = m.org_id where pj.id = t.project_id and m.user_id = me) then
    raise exception 'this task is for a business you belong to, so another expert must do it';
  end if;
  select count(*) into live from app.task_claims where worker_id = me and status in ('active', 'changes');
  if live >= s.max_live_claims then raise exception 'finish, submit or release the task you hold before claiming another'; end if;
  if t.confidential and not coalesce(p_confidential_ack, false) then raise exception 'this is confidential client work: confirm you will keep it confidential'; end if;
  if t.kind = 'practice' then
    b := app.task_budget();
    if (b ->> 'used_cents')::int + t.pay_cents > s.monthly_budget_cents then raise exception 'this month''s calibration tasks are fully booked: new ones open on the 1st'; end if;
  end if;
  insert into app.task_claims(task_id, worker_id, pay_cents, due_at, from_budget, confidential_ack_at)
  values (p_task, me, t.pay_cents, now() + make_interval(hours => t.hours_allowed), t.kind = 'practice', case when t.confidential then now() end) returning id into c;
  update app.paid_tasks set status = 'claimed', updated_at = now() where id = p_task;
  perform app.log('task.claimed', 'task_claim', c::text, jsonb_build_object('task', t.code, 'pay_cents', t.pay_cents));
  return c;
end $$;

create or replace function app.request_task_payout(p_method text, p_destination text) returns uuid language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); avail int; minp int; dest text := trim(coalesce(p_destination, '')); p uuid;
begin
  if me is null then raise exception 'sign in required'; end if;
  perform app.settle_work();
  if p_method = 'paypal' then
    if dest !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'give the email address of your PayPal account'; end if;
    dest := lower(dest);
  elsif p_method = 'mpesa' then
    dest := regexp_replace(dest, '[\s-]', '', 'g');
    if dest !~ '^(\+?254|0)(7|1)[0-9]{8}$' then raise exception 'give a Kenyan M-PESA number such as 0712 345 678'; end if;
  else raise exception 'choose PayPal or M-PESA'; end if;
  if exists (select 1 from app.task_payouts where worker_id = me and status = 'requested') then raise exception 'you already have a payout waiting'; end if;
  select coalesce(sum(amount_cents), 0) into avail from app.task_earnings where worker_id = me and payout_id is null and status = 'available';
  select min_payout_cents into minp from app.task_settings where id;
  if avail < minp then raise exception 'you can ask for a payout once you have earned at least $%', to_char(minp / 100.0, 'FM999990.00'); end if;
  insert into app.task_payouts(worker_id, amount_cents, method, destination) values (me, avail, p_method, dest) returning id into p;
  update app.task_earnings set payout_id = p where worker_id = me and payout_id is null and status = 'available';
  perform app.log('task.payout_requested', 'task_payout', p::text, jsonb_build_object('amount_cents', avail, 'method', p_method));
  return p;
end $$;

create or replace function app.my_task_summary() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object(
    'accepted', (select count(*) from app.task_claims where worker_id = app.uid() and status = 'accepted'),
    'avg_score', (select round(avg(r.score), 1) from app.task_reviews r join app.task_submissions s on s.id = r.submission_id join app.task_claims c on c.id = s.claim_id where c.worker_id = app.uid() and r.decision = 'accepted'),
    'live', (select count(*) from app.task_claims where worker_id = app.uid() and status in ('active', 'changes', 'submitted')),
    'available_cents', (select coalesce(sum(amount_cents), 0) from app.task_earnings where worker_id = app.uid() and payout_id is null and status = 'available'),
    'held_cents', (select coalesce(sum(amount_cents), 0) from app.task_earnings where worker_id = app.uid() and status = 'held'),
    'earned_cents', (select coalesce(sum(amount_cents), 0) from app.task_earnings where worker_id = app.uid() and status = 'available'))
$$;

create or replace function app.my_task_work() returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid();
begin
  if me is null then raise exception 'sign in required'; end if;
  perform app.expire_task_claims();
  perform app.settle_work();
  return jsonb_build_object(
    'summary', app.my_task_summary(),
    'claims', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'status', c.status, 'pay_cents', c.pay_cents, 'claimed_at', c.claimed_at, 'due_at', c.due_at,
        'submitted_at', c.submitted_at, 'ended_at', c.ended_at, 'end_note', c.end_note, 'checks_used', app.task_precheck_count(c.id),
        'revision_round', c.revision_round, 'revision_note', c.revision_note,
        'task', app.task_json(t, true),
        'submissions', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'version', s.version, 'file_name', s.file_name, 'size_bytes', s.size_bytes, 'sha256', s.sha256,
             'manifest', s.manifest, 'checks', s.checks, 'note', s.note, 'overrides', s.overrides, 'ai_status', s.ai_status, 'ai', app.ai_for_worker(s.ai_result), 'ai_checked_at', s.ai_checked_at,
             'submitted_at', s.submitted_at,
             'review', (select jsonb_build_object('decision', r.decision, 'score', r.score, 'feedback', r.feedback, 'decided_at', r.decided_at) from app.task_reviews r where r.submission_id = s.id))
             order by s.version desc), '[]') from app.task_submissions s where s.claim_id = c.id),
        'earning', (select jsonb_build_object('amount_cents', e.amount_cents, 'earned_at', e.earned_at, 'status', e.status, 'released_at', e.released_at, 'payout_status', p.status, 'paid_at', p.decided_at,
                      'held_until', (select max(d.respond_by) from app.work_deliveries d where d.claim_id = c.id and d.status = 'delivered'))
                    from app.task_earnings e left join app.task_payouts p on p.id = e.payout_id where e.claim_id = c.id))
        order by c.claimed_at desc), '[]')
      from app.task_claims c join app.paid_tasks t on t.id = c.task_id where c.worker_id = me),
    'payouts', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'amount_cents', p.amount_cents, 'method', p.method, 'destination', p.destination, 'status', p.status,
        'requested_at', p.requested_at, 'decided_at', p.decided_at, 'reference', p.reference, 'note', p.note) order by p.requested_at desc), '[]')
      from app.task_payouts p where p.worker_id = me),
    'min_payout_cents', (select min_payout_cents from app.task_settings where id),
    'terms_version', (select terms_version from app.task_settings where id),
    'terms_accepted', (select jsonb_build_object('version', version, 'accepted_at', accepted_at) from app.task_terms where user_id = me and version = (select terms_version from app.task_settings where id)));
end $$;

-- the pool says the terms are accepted only for the current version
create or replace function app.task_pool() returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); b jsonb;
begin
  if me is null then raise exception 'sign in required'; end if;
  perform app.expire_task_claims();
  b := app.task_budget();
  return jsonb_build_object(
    'terms_version', (select terms_version from app.task_settings where id),
    'terms_accepted', (select jsonb_build_object('version', version, 'accepted_at', accepted_at) from app.task_terms where user_id = me and version = (select terms_version from app.task_settings where id)),
    'passport_domains', (select coalesce(jsonb_agg(distinct p.domain_id), '[]') from app.passports p where p.expert_id = me and p.status = 'active' and p.expires_at > now()),
    'fully_booked', (b ->> 'left_cents')::int < 100,
    'min_payout_cents', (b ->> 'min_payout_cents')::int,
    'tasks', (select coalesce(jsonb_agg(app.task_json(t, app.task_eligible(me, t.id)) || jsonb_build_object('eligible', app.task_eligible(me, t.id),
                'bookable', t.kind = 'project' or (b ->> 'left_cents')::int >= t.pay_cents) order by t.kind = 'project' desc, t.pay_cents desc, t.published_at), '[]')
              from app.paid_tasks t where t.status = 'open'
                and not exists (select 1 from app.org_members m join app.projects pj on pj.org_id = m.org_id where pj.id = t.project_id and m.user_id = me)),
    'in_progress', (select count(*) from app.paid_tasks where status in ('claimed', 'in_review')),
    'done', (select count(*) from app.paid_tasks where status = 'done'));
end $$;

-- the owner's board: held pay is shown apart from pay that can be paid out
create or replace function app.admin_task_board() returns jsonb language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see the task board'; end if;
  perform app.expire_task_claims();
  perform app.settle_work();
  return jsonb_build_object(
    'budget', app.task_budget(),
    'fee_pct', (select client_fee_pct from app.task_settings where id),
    'tasks', (select coalesce(jsonb_agg(app.task_json(t, true) || jsonb_build_object('created_at', t.created_at, 'published_at', t.published_at, 'reviewer_notes', t.reviewer_notes,
        'in_order', t.in_order_at is not null, 'cancelled_at', t.cancelled_at,
        'project', (select jsonb_build_object('id', pj.id, 'title', pj.title, 'org', o.name, 'kind', pj.kind, 'status', pj.status) from app.projects pj join app.organizations o on o.id = pj.org_id where pj.id = t.project_id),
        'holder', (select jsonb_build_object('claim_id', c.id, 'name', pr.full_name, 'email', pr.email, 'status', c.status, 'due_at', c.due_at, 'claimed_at', c.claimed_at)
                   from app.task_claims c join app.profiles pr on pr.id = c.worker_id where c.task_id = t.id and c.status in ('active', 'changes', 'submitted')),
        'history', (select count(*) from app.task_claims c where c.task_id = t.id))
        order by case t.status when 'in_review' then 0 when 'claimed' then 1 when 'open' then 2 when 'draft' then 3 when 'done' then 4 else 5 end, t.code), '[]')
      from app.paid_tasks t),
    'reviews', (select coalesce(jsonb_agg(jsonb_build_object('submission_id', s.id, 'claim_id', c.id, 'version', s.version, 'file_name', s.file_name, 'size_bytes', s.size_bytes,
        'sha256', s.sha256, 'manifest', s.manifest, 'checks', s.checks, 'note', s.note, 'overrides', s.overrides, 'ai_status', s.ai_status, 'ai', s.ai_result, 'submitted_at', s.submitted_at,
        'revision_round', c.revision_round, 'revision_note', c.revision_note, 'client_work', app.work_order_of_task(t.id) is not null,
        'worker', jsonb_build_object('id', pr.id, 'name', pr.full_name, 'email', pr.email,
          'passports', (select coalesce(jsonb_agg(p.public_code), '[]') from app.passports p where p.expert_id = pr.id and p.status = 'active'),
          'accepted_before', (select count(*) from app.task_claims x where x.worker_id = pr.id and x.status = 'accepted')),
        'task', app.task_json(t, true) || jsonb_build_object('reviewer_notes', t.reviewer_notes,
          'project', (select jsonb_build_object('title', pj.title, 'org', o.name) from app.projects pj join app.organizations o on o.id = pj.org_id where pj.id = t.project_id)),
        'earlier', (select coalesce(jsonb_agg(jsonb_build_object('version', s2.version, 'decision', r.decision, 'feedback', r.feedback, 'decided_at', r.decided_at) order by s2.version), '[]')
                    from app.task_submissions s2 join app.task_reviews r on r.submission_id = s2.id where s2.claim_id = c.id))
        order by s.submitted_at), '[]')
      from app.task_claims c join app.task_submissions s on s.claim_id = c.id and s.version = (select max(version) from app.task_submissions where claim_id = c.id)
      join app.paid_tasks t on t.id = c.task_id join app.profiles pr on pr.id = c.worker_id where c.status = 'submitted'),
    'payouts', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'worker', pr.full_name, 'email', pr.email, 'amount_cents', p.amount_cents, 'method', p.method,
        'destination', p.destination, 'status', p.status, 'requested_at', p.requested_at, 'decided_at', p.decided_at, 'reference', p.reference, 'note', p.note,
        'tasks', (select coalesce(jsonb_agg(t.code order by t.code), '[]') from app.task_earnings e join app.task_claims c on c.id = e.claim_id join app.paid_tasks t on t.id = c.task_id where e.payout_id = p.id))
        order by (p.status = 'requested') desc, p.requested_at desc), '[]')
      from app.task_payouts p join app.profiles pr on pr.id = p.worker_id where p.status = 'requested' or p.requested_at > now() - interval '60 days'),
    'owed_cents', (select coalesce(sum(e.amount_cents), 0) from app.task_earnings e left join app.task_payouts p on p.id = e.payout_id where e.status = 'available' and (p.id is null or p.status = 'requested')),
    'held_cents', (select coalesce(sum(amount_cents), 0) from app.task_earnings where status = 'held'),
    'paid_cents', (select coalesce(sum(amount_cents), 0) from app.task_payouts where status = 'paid'));
end $$;


-- ---------- the 2.1 project functions must not move a work order around its lifecycle ----------
create or replace function app.propose_quote(p_project uuid, p_scope text, p_amount_cents bigint, p_currency text, p_valid_until date) returns uuid
language plpgsql security definer set search_path = app as $$
declare pr app.projects; q uuid;
begin
  if not app.is_admin() then raise exception 'only an administrator can quote'; end if;
  select * into pr from app.projects where id = p_project for update;
  if pr.id is null then raise exception 'project not found'; end if;
  if pr.kind in ('task', 'project') then raise exception 'quote business work from Business work, so the quote is built from its tasks'; end if;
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
  if app.is_work_order(qt.project_id) then raise exception 'decide this quote on the work page'; end if;
  if qt.status <> 'proposed' then raise exception 'this quote has already been decided'; end if;
  if p_accept and qt.valid_until < current_date then raise exception 'this quote has expired: ask for a new one'; end if;
  update app.quotes set status = case when p_accept then 'accepted' else 'declined' end, decided_by = app.uid(), decided_at = now() where id = p_quote;
  update app.projects set status = case when p_accept then 'active' else 'requested' end where id = qt.project_id;
  perform app.log(case when p_accept then 'quote.accept' else 'quote.decline' end, 'project', qt.project_id::text, jsonb_build_object('quote', p_quote));
end $$;

create or replace function app.set_project_status(p_project uuid, p_status text) returns void language plpgsql security definer set search_path = app as $$
declare pr app.projects;
begin
  select * into pr from app.projects where id = p_project for update;
  if pr.id is null then raise exception 'project not found'; end if;
  if pr.kind in ('task', 'project') then raise exception 'business work moves through its own steps: use Business work'; end if;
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

-- a paid item of a work order is cancelled through cancel_work_item, so the refund is tracked
create or replace function app.set_paid_task_status(p_id uuid, p_status text) returns void language plpgsql security definer set search_path = app as $$
declare t app.paid_tasks;
begin
  if not app.is_admin() then raise exception 'only an administrator can publish or close tasks'; end if;
  select * into t from app.paid_tasks where id = p_id for update;
  if t.id is null then raise exception 'task not found'; end if;
  if p_status not in ('draft', 'open', 'closed') then raise exception 'a task can be set to draft, open or closed'; end if;
  if t.status not in ('draft', 'open', 'closed') then raise exception 'someone holds this task, or it is done: it cannot be changed now'; end if;
  if t.in_order_at is not null and p_status <> 'open' then raise exception 'this task is a paid item of business work: cancel it in Business work so the refund is tracked'; end if;
  if t.in_order_at is not null and t.cancelled_at is not null then raise exception 'this item was cancelled'; end if;
  if t.in_order_at is null and p_status = 'open' and app.is_work_order(t.project_id) then raise exception 'tasks of business work are published when the business pays'; end if;
  update app.paid_tasks set status = p_status, updated_at = now(), published_at = case when p_status = 'open' then coalesce(published_at, now()) else published_at end where id = p_id;
  perform app.log('task.' || case p_status when 'open' then 'published' when 'closed' then 'closed' else 'unpublished' end, 'paid_task', p_id::text, '{}');
end $$;

-- ---------- privileges ----------
revoke all on app.business_profiles, app.work_deliveries, app.work_events, app.work_refunds from anon, authenticated;
revoke execute on function app.is_work_order(uuid), app.work_event(uuid, uuid, text, text, text), app.work_passport_code(uuid, uuid), app.work_order_of_task(uuid), app.work_line_cents(int, int),
  app.check_business_profile(jsonb), app.create_business(text, jsonb), app.update_business_profile(uuid, jsonb), app.check_work_spec(text, jsonb), app.save_work_order(uuid, uuid, jsonb),
  app.set_work_attachment(uuid, text, text), app.submit_work_order(uuid), app.withdraw_work_order(uuid), app.cancel_work_order(uuid, text), app.return_work_order(uuid, text),
  app.decline_work_order(uuid, text), app.task_from_work_order(uuid), app.quote_work_order(uuid, text, int), app.withdraw_work_quote(uuid), app.decide_work_quote(uuid, boolean, text),
  app.on_work_invoice(), app.on_work_claim(), app.on_work_earning(), app.review_task_submission(uuid, text, int, text, boolean, text), app.release_work_earning(uuid), app.settle_work(),
  app.decide_work_delivery(uuid, boolean, text, text[]), app.handle_work_revision(uuid, text, text), app.cancel_work_item(uuid, text), app.work_refund_owed(uuid),
  app.record_work_refund(uuid, int, text, text), app.set_work_fee(int), app.work_file(text, uuid), app.work_item_json(app.paid_tasks, int, boolean), app.work_order_json(app.projects, boolean),
  app.business_view(uuid), app.admin_work_board(), app.work_queue_counts(), app.accept_task_terms(text), app.claim_paid_task(uuid, boolean), app.request_task_payout(text, text),
  app.my_task_summary(), app.my_task_work(), app.task_pool(), app.admin_task_board() from public;
grant execute on function app.create_business(text, jsonb), app.update_business_profile(uuid, jsonb), app.save_work_order(uuid, uuid, jsonb), app.set_work_attachment(uuid, text, text),
  app.submit_work_order(uuid), app.withdraw_work_order(uuid), app.cancel_work_order(uuid, text), app.return_work_order(uuid, text), app.decline_work_order(uuid, text),
  app.task_from_work_order(uuid), app.quote_work_order(uuid, text, int), app.withdraw_work_quote(uuid), app.decide_work_quote(uuid, boolean, text),
  app.review_task_submission(uuid, text, int, text, boolean, text), app.decide_work_delivery(uuid, boolean, text, text[]), app.handle_work_revision(uuid, text, text),
  app.cancel_work_item(uuid, text), app.record_work_refund(uuid, int, text, text), app.set_work_fee(int), app.work_file(text, uuid), app.business_view(uuid), app.admin_work_board(),
  app.work_queue_counts(), app.accept_task_terms(text), app.claim_paid_task(uuid, boolean), app.request_task_payout(text, text), app.my_task_summary(), app.my_task_work(),
  app.task_pool(), app.admin_task_board(), app.work_line_cents(int, int) to authenticated;

-- what is waiting for this person in their businesses (the badge on the Business tab)
create or replace function app.my_business_actions() returns int language sql stable security definer set search_path = app as $$
  select ((select count(*) from app.projects p join app.org_members m on m.org_id = p.org_id and m.user_id = app.uid()
           where p.kind in ('task', 'project') and (p.status = 'returned' or (m.role = 'owner' and p.status = 'quoted')
             or (m.role = 'owner' and p.status = 'awaiting_payment' and not exists (select 1 from app.invoices i join app.payment_claims c on c.invoice_id = i.id where i.project_id = p.id and c.status = 'open'))))
        + (select count(*) from app.work_deliveries d join app.projects p on p.id = d.order_id join app.org_members m on m.org_id = p.org_id and m.user_id = app.uid() where d.status = 'delivered'))::int
$$;
revoke execute on function app.my_business_actions() from public;
grant execute on function app.my_business_actions() to authenticated;
