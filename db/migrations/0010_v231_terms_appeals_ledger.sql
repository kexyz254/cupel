-- Cupel 2.3.1: business terms with recorded acceptance, day-5 and day-6 reminders before automatic acceptance, appeals,
-- notes between a business and Cupel on an order, and a money ledger Cupel reconciles against PayPal every week.
-- Additive: new columns and tables; functions from 0009 are replaced with the same signatures.

alter table app.task_settings add column if not exists business_terms_version text not null default 'business-2026-11';

alter table app.business_profiles add column if not exists terms_version text;
alter table app.business_profiles add column if not exists terms_accepted_at timestamptz;
alter table app.business_profiles add column if not exists terms_accepted_by uuid references app.profiles(id);

alter table app.work_deliveries add column if not exists reminded_day5_at timestamptz;
alter table app.work_deliveries add column if not exists reminded_day6_at timestamptz;

create table if not exists app.work_appeals (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null unique references app.work_deliveries(id),
  order_id uuid not null references app.projects(id),
  task_id uuid not null references app.paid_tasks(id),
  filed_by uuid not null references app.profiles(id),
  filed_at timestamptz not null default now(),
  reason text not null check (length(reason) between 50 and 4000),
  requirements text[] not null,
  status text not null default 'open' check (status in ('open', 'upheld', 'dismissed')),
  decision text,
  refund_cents int not null default 0 check (refund_cents >= 0),
  decided_by uuid references app.profiles(id),
  decided_at timestamptz
);
alter table app.work_appeals enable row level security;
revoke all on app.work_appeals from anon, authenticated;

-- ---------- business terms ----------
create or replace function app.accept_business_terms(p_org uuid, p_version text) returns void language plpgsql security definer set search_path = app as $$
begin
  if not app.is_org_owner(p_org) then raise exception 'only an owner of this business can accept its terms'; end if;
  if trim(coalesce(p_version, '')) <> (select business_terms_version from app.task_settings where id) then raise exception 'the business terms have been updated: reload the page and read them again'; end if;
  update app.business_profiles set terms_version = trim(p_version), terms_accepted_at = now(), terms_accepted_by = app.uid(), updated_at = now() where org_id = p_org;
  if not found then raise exception 'add the business details first'; end if;
  perform app.log('business.terms_accepted', 'organization', p_org::text, jsonb_build_object('version', trim(p_version)));
end $$;

create or replace function app.create_business(p_name text, p_profile jsonb) returns uuid language plpgsql security definer set search_path = app as $$
declare o uuid; pr jsonb; ver text := (select business_terms_version from app.task_settings where id);
begin
  if app.uid() is null then raise exception 'sign in required'; end if;
  if coalesce(length(trim(p_name)), 0) < 2 then raise exception 'give the business name'; end if;
  if coalesce(p_profile ->> 'terms_version', '') <> ver then raise exception 'accept the Cupel business terms to open the account'; end if;
  pr := app.check_business_profile(coalesce(p_profile, '{}'));
  if (select count(*) from app.org_members where user_id = app.uid() and role = 'owner') >= 5 then raise exception 'you already own five business accounts'; end if;
  o := app.create_organization(left(trim(p_name), 200));
  insert into app.business_profiles(org_id, website, country, billing_email, about, terms_version, terms_accepted_at, terms_accepted_by)
  values (o, pr ->> 'website', pr ->> 'country', pr ->> 'billing_email', pr ->> 'about', ver, now(), app.uid());
  perform app.log('business.create', 'organization', o::text, jsonb_build_object('name', trim(p_name), 'country', pr ->> 'country', 'terms', ver));
  return o;
end $$;

-- the quote decision, as in 0009, plus: accepting needs the current business terms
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
  if coalesce((select terms_version from app.business_profiles where org_id = o.org_id), '') <> (select business_terms_version from app.task_settings where id) then
    raise exception 'accept the current Cupel business terms first (they were updated)';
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
  perform app.work_event(o.id, null, 'business', 'quote_accepted', 'Quote accepted under the business terms ' || (select terms_version from app.business_profiles where org_id = o.org_id));
  perform app.work_event(o.id, null, 'system', 'invoice_issued', 'Invoice ' || num || ' for ' || to_char(qt.amount_cents / 100.0, 'FM$999,990.00') || ': work starts when it is paid');
  perform app.log('work.quote_accept', 'project', o.id::text, jsonb_build_object('invoice', num));
  return num;
end $$;

-- ---------- notes between the business and Cupel on an order ----------
create or replace function app.add_work_note(p_order uuid, p_text text) returns void language plpgsql security definer set search_path = app as $$
declare o app.projects; who text;
begin
  select * into o from app.projects where id = p_order;
  if o.id is null or o.kind not in ('task', 'project') then raise exception 'work order not found'; end if;
  if app.is_admin() then who := 'cupel'; elsif app.is_org_member(o.org_id) then who := 'business'; else raise exception 'work order not found'; end if;
  if coalesce(length(trim(p_text)), 0) < 5 then raise exception 'write a few words'; end if;
  perform app.work_event(p_order, null, who, 'note', left(trim(p_text), 2000));
end $$;

-- ---------- reminders before automatic acceptance (day 5 and day 6 of the 7) ----------
create or replace function app.work_reminders_due() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only Cupel sees reminders'; end if;
  return coalesce((select jsonb_agg(x order by x ->> 'respond_by') from (
    select jsonb_build_object('delivery_id', d.id, 'order_id', d.order_id, 'order_title', p.title, 'task_code', t.code, 'task_title', t.title,
      'business', o.name, 'delivered_at', d.delivered_at, 'respond_by', d.respond_by,
      'day', case when now() >= d.delivered_at + interval '6 days' then 6 else 5 end,
      'to', (select array_agg(distinct e) from (select bp.billing_email e from app.business_profiles bp where bp.org_id = p.org_id
                                                 union select pr.email from app.org_members m join app.profiles pr on pr.id = m.user_id where m.org_id = p.org_id) z where e is not null)) x
    from app.work_deliveries d join app.projects p on p.id = d.order_id join app.organizations o on o.id = p.org_id join app.paid_tasks t on t.id = d.task_id
    where d.status = 'delivered' and d.respond_by > now()
      and not exists (select 1 from app.work_appeals a where a.delivery_id = d.id and a.status = 'open')
      and ((now() >= d.delivered_at + interval '6 days' and d.reminded_day6_at is null)
        or (now() >= d.delivered_at + interval '5 days' and now() < d.delivered_at + interval '6 days' and d.reminded_day5_at is null))) q), '[]');
end $$;

create or replace function app.mark_work_reminder(p_delivery uuid, p_day int) returns void language plpgsql security definer set search_path = app as $$
declare d app.work_deliveries;
begin
  if not app.is_admin() then raise exception 'only Cupel records reminders'; end if;
  select * into d from app.work_deliveries where id = p_delivery for update;
  if d.id is null then raise exception 'delivery not found'; end if;
  if p_day not in (5, 6) then raise exception 'reminders are on day 5 and day 6'; end if;
  if p_day = 5 then update app.work_deliveries set reminded_day5_at = coalesce(reminded_day5_at, now()) where id = p_delivery;
  else update app.work_deliveries set reminded_day6_at = coalesce(reminded_day6_at, now()), reminded_day5_at = coalesce(reminded_day5_at, now()) where id = p_delivery; end if;
  perform app.work_event(d.order_id, d.task_id, 'cupel', 'reminder', 'Day ' || p_day || ' reminder sent: accepted automatically on ' || to_char(d.respond_by at time zone 'Africa/Nairobi', 'DD Mon HH24:MI') || ' Nairobi time unless you act');
end $$;

-- ---------- appeals ----------
create or replace function app.work_line_price(p_task uuid) returns int language sql stable security definer set search_path = app as $$
  select app.work_line_cents(t.pay_cents, coalesce((select fee_pct from app.quotes q where q.project_id = t.project_id and q.status = 'accepted' order by q.decided_at desc limit 1), 0))
  from app.paid_tasks t where t.id = p_task
$$;
create or replace function app.work_appealable(d app.work_deliveries) returns boolean language sql stable as $$
  select (d.status = 'accepted' and d.ruling is not null and d.ruled_at > now() - interval '7 days')
      or (d.status = 'delivered' and d.round >= 2)
$$;

create or replace function app.file_work_appeal(p_delivery uuid, p_reason text, p_requirements text[]) returns uuid language plpgsql security definer set search_path = app as $$
declare d app.work_deliveries; ids text[]; a uuid;
begin
  perform app.settle_work();
  select * into d from app.work_deliveries where id = p_delivery for update;
  if d.id is null or not app.is_org_member(app.project_org(d.order_id)) then raise exception 'delivery not found'; end if;
  if not app.is_org_owner(app.project_org(d.order_id)) then raise exception 'only an owner of this business can appeal'; end if;
  if exists (select 1 from app.work_appeals where delivery_id = p_delivery) then raise exception 'this delivery has already been appealed'; end if;
  if not app.work_appealable(d) then raise exception 'an appeal is for Cupel''s ruling on a revision request, or for a final delivery after both revisions, within 7 days'; end if;
  if coalesce(length(trim(p_reason)), 0) < 50 then raise exception 'explain the appeal in at least 50 characters: which requirement is not met and how you checked'; end if;
  select array_agg(r ->> 'id') into ids from app.paid_tasks t, jsonb_array_elements(t.requirements) r where t.id = d.task_id;
  if coalesce(array_length(p_requirements, 1), 0) < 1 or not (p_requirements <@ ids) then raise exception 'choose the requirement(s) the work does not meet'; end if;
  insert into app.work_appeals(delivery_id, order_id, task_id, filed_by, reason, requirements) values (p_delivery, d.order_id, d.task_id, app.uid(), left(trim(p_reason), 4000), p_requirements) returning id into a;
  perform app.work_event(d.order_id, d.task_id, 'business', 'appeal_filed', 'Appeal on ' || array_to_string(p_requirements, ', ') || ': ' || left(trim(p_reason), 1000) || '. Cupel decides within 5 working days' || case when d.status = 'delivered' then '; the item is not accepted automatically meanwhile' else '' end);
  perform app.log('work.appeal', 'work_delivery', p_delivery::text, '{}');
  return a;
end $$;

create or replace function app.decide_work_appeal(p_appeal uuid, p_upheld boolean, p_decision text, p_refund_cents int default 0) returns void language plpgsql security definer set search_path = app as $$
declare a app.work_appeals; d app.work_deliveries; maxc int;
begin
  if not app.is_admin() then raise exception 'only Cupel decides appeals'; end if;
  select * into a from app.work_appeals where id = p_appeal for update;
  if a.id is null then raise exception 'appeal not found'; end if;
  if a.status <> 'open' then raise exception 'this appeal has already been decided'; end if;
  if coalesce(length(trim(p_decision)), 0) < 30 then raise exception 'write the decision and the reasons (at least 30 characters)'; end if;
  maxc := app.work_line_price(a.task_id);
  if coalesce(p_refund_cents, 0) < 0 or coalesce(p_refund_cents, 0) > maxc then raise exception 'a refund can be up to the item''s price, %', to_char(maxc / 100.0, 'FM$999,990.00'); end if;
  if not p_upheld and coalesce(p_refund_cents, 0) > 0 then raise exception 'a refund goes with an upheld appeal'; end if;
  update app.work_appeals set status = case when p_upheld then 'upheld' else 'dismissed' end, decision = left(trim(p_decision), 4000),
    refund_cents = coalesce(p_refund_cents, 0), decided_by = app.uid(), decided_at = now() where id = p_appeal;
  select * into d from app.work_deliveries where id = a.delivery_id for update;
  if d.status = 'delivered' then
    update app.work_deliveries set status = 'accepted', ruling = 'Appeal decided: ' || left(trim(p_decision), 3900), ruled_at = now(), decided_at = now() where id = d.id;
    perform app.release_work_earning(d.claim_id);
  end if;
  perform app.work_event(a.order_id, a.task_id, 'cupel', case when p_upheld then 'appeal_upheld' else 'appeal_dismissed' end,
    case when p_upheld then 'Appeal upheld' || case when coalesce(p_refund_cents, 0) > 0 then '; ' || to_char(p_refund_cents / 100.0, 'FM$999,990.00') || ' will be refunded' else '' end else 'Appeal not upheld' end || '. ' || left(trim(p_decision), 1500));
  perform app.settle_work();
end $$;

-- ---------- 0009 functions, extended ----------
-- automatic acceptance waits while an appeal is open
create or replace function app.settle_work() returns int language plpgsql security definer set search_path = app as $$
declare d record; o record; n int := 0; acc int; can int; tot int;
begin
  for d in select * from app.work_deliveries w where w.status = 'delivered' and w.respond_by < now()
             and not exists (select 1 from app.work_appeals a where a.delivery_id = w.id and a.status = 'open') for update skip locked loop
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

-- refunds owed: cancelled items plus upheld appeals, less what has been refunded
create or replace function app.work_refund_owed(p_order uuid) returns int language sql stable security definer set search_path = app as $$
  select greatest(0, coalesce((select sum(app.work_line_cents(t.pay_cents, coalesce(q.fee_pct, 0))) from app.paid_tasks t
           left join lateral (select fee_pct from app.quotes where project_id = p_order and status = 'accepted' order by decided_at desc limit 1) q on true
           where t.project_id = p_order and t.in_order_at is not null and t.cancelled_at is not null), 0)
         + coalesce((select sum(refund_cents) from app.work_appeals where order_id = p_order and status = 'upheld'), 0)
         - coalesce((select sum(amount_cents) from app.work_refunds where order_id = p_order), 0))::int
$$;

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
        'ruling', d.ruling, 'ruled_at', d.ruled_at, 'file_name', s.file_name, 'size_bytes', s.size_bytes, 'reminded_day5_at', d.reminded_day5_at, 'reminded_day6_at', d.reminded_day6_at,
        'appealable', app.work_appealable(d) and not exists (select 1 from app.work_appeals x where x.delivery_id = d.id),
        'appeal_until', case when d.status = 'accepted' and d.ruling is not null then d.ruled_at + interval '7 days' when d.status = 'delivered' and d.round >= 2 then d.respond_by end,
        'appeal', (select jsonb_build_object('id', a.id, 'status', a.status, 'reason', a.reason, 'requirements', a.requirements, 'filed_at', a.filed_at, 'decision', a.decision,
                     'refund_cents', a.refund_cents, 'decided_at', a.decided_at) from app.work_appeals a where a.delivery_id = d.id),
        'file_available', exists (select 1 from app.task_blobs b where b.kind = 'submission' and b.ref_id = d.submission_id and b.bytes is not null)) order by d.delivered_at desc)
      from app.work_deliveries d join app.task_submissions s on s.id = d.submission_id where d.task_id = t.id), '[]'))
$$;

create or replace function app.work_queue_counts() returns jsonb language sql stable security definer set search_path = app as $$
  select case when app.is_admin() then jsonb_build_object(
    'to_review', (select count(*) from app.projects where kind in ('task', 'project') and status = 'requested'),
    'awaiting_payment', (select count(*) from app.projects where kind in ('task', 'project') and status = 'awaiting_payment'),
    'payments_reported', (select count(*) from app.payment_claims c join app.invoices i on i.id = c.invoice_id join app.projects p on p.id = i.project_id where c.status = 'open' and p.kind in ('task', 'project')),
    'unclaimed_7d', (select count(*) from app.paid_tasks t where t.in_order_at is not null and t.status = 'open' and t.cancelled_at is null and t.in_order_at < now() - interval '7 days'),
    'revisions', (select count(*) from app.work_deliveries where status = 'revision_requested'),
    'appeals', (select count(*) from app.work_appeals where status = 'open'),
    'reminders', jsonb_array_length(app.work_reminders_due()),
    'refunds_owed', (select count(*) from app.projects o where o.kind in ('task', 'project') and app.work_refund_owed(o.id) > 0)) else '{}'::jsonb end
$$;

create or replace function app.business_view(p_org uuid) returns jsonb language plpgsql security definer set search_path = app as $$
begin
  if not (app.is_org_member(p_org) or app.is_admin()) then raise exception 'business not found'; end if;
  perform app.settle_work();
  return jsonb_build_object(
    'profile', (select jsonb_build_object('website', website, 'country', country, 'billing_email', billing_email, 'about', about, 'terms_version', terms_version, 'terms_accepted_at', terms_accepted_at)
                from app.business_profiles where org_id = p_org),
    'terms_version', (select business_terms_version from app.task_settings where id),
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
        'business', (select jsonb_build_object('website', website, 'country', country, 'billing_email', billing_email, 'terms_version', terms_version) from app.business_profiles where org_id = o.org_id))
        order by case o.status when 'requested' then 0 when 'awaiting_payment' then 1 when 'active' then 2 when 'quoted' then 3 when 'returned' then 4 when 'draft' then 6 else 5 end, o.updated_at desc)
      from app.projects o where o.kind in ('task', 'project') and o.status <> 'draft'), '[]'),
    'reminders', app.work_reminders_due(),
    'appeals', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'order_id', a.order_id, 'order_title', p.title, 'business', og.name, 'task_code', t.code, 'task_title', t.title,
        'requirements', a.requirements, 'reason', a.reason, 'filed_at', a.filed_at, 'max_refund_cents', app.work_line_price(a.task_id), 'delivery_status', d.status, 'ruling', d.ruling,
        'holder', (select pr.full_name from app.task_claims c join app.profiles pr on pr.id = c.worker_id where c.id = d.claim_id)) order by a.filed_at)
      from app.work_appeals a join app.projects p on p.id = a.order_id join app.organizations og on og.id = p.org_id join app.paid_tasks t on t.id = a.task_id
      join app.work_deliveries d on d.id = a.delivery_id where a.status = 'open'), '[]'),
    'counts', app.work_queue_counts());
end $$;

-- ---------- the money ledger (Cupel reconciles it with PayPal every week) ----------
create or replace function app.work_money_ledger() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only Cupel sees the ledger'; end if;
  return jsonb_build_object(
    'as_of', now(),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('provider_ref', pay.provider_ref, 'amount_cents', pay.amount_cents, 'currency', pay.currency, 'status', pay.status,
        'verified_at', pay.verified_at, 'invoice', i.number, 'business', o.name, 'order', p.title) order by pay.verified_at desc)
      from app.payments pay join app.invoices i on i.id = pay.invoice_id join app.organizations o on o.id = i.org_id left join app.projects p on p.id = i.project_id), '[]'),
    'refunds', coalesce((select jsonb_agg(jsonb_build_object('reference', r.reference, 'amount_cents', r.amount_cents, 'recorded_at', r.recorded_at, 'note', r.note,
        'order', p.title, 'business', o.name, 'invoice', (select number from app.invoices where project_id = p.id order by created_at desc limit 1)) order by r.recorded_at desc)
      from app.work_refunds r join app.projects p on p.id = r.order_id join app.organizations o on o.id = p.org_id), '[]'),
    'owed', coalesce((select jsonb_agg(jsonb_build_object('order_id', p.id, 'order', p.title, 'business', o.name, 'owed_cents', app.work_refund_owed(p.id),
        'invoice', (select number from app.invoices where project_id = p.id order by created_at desc limit 1),
        'since', greatest((select max(cancelled_at) from app.paid_tasks where project_id = p.id), (select max(decided_at) from app.work_appeals where order_id = p.id and status = 'upheld'))))
      from app.projects p join app.organizations o on o.id = p.org_id where p.kind in ('task', 'project') and app.work_refund_owed(p.id) > 0), '[]'),
    'totals', jsonb_build_object(
      'paid_in_cents', (select coalesce(sum(amount_cents), 0) from app.payments where status = 'verified'),
      'refunded_cents', (select coalesce(sum(amount_cents), 0) from app.work_refunds),
      'refund_owed_cents', (select coalesce(sum(app.work_refund_owed(id)), 0) from app.projects where kind in ('task', 'project')),
      'expert_payable_cents', (select coalesce(sum(e.amount_cents), 0) from app.task_earnings e left join app.task_payouts x on x.id = e.payout_id where e.status = 'available' and (x.id is null or x.status = 'requested')),
      'expert_held_cents', (select coalesce(sum(amount_cents), 0) from app.task_earnings where status = 'held'),
      'expert_paid_cents', (select coalesce(sum(amount_cents), 0) from app.task_payouts where status = 'paid')));
end $$;

-- what is waiting for this person, and the soonest automatic acceptance (the Business tab badge and the banner)
create or replace function app.my_business_due() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('deliveries', count(*), 'soonest', min(d.respond_by))
  from app.work_deliveries d join app.projects p on p.id = d.order_id join app.org_members m on m.org_id = p.org_id and m.user_id = app.uid()
  where d.status = 'delivered' and not exists (select 1 from app.work_appeals a where a.delivery_id = d.id and a.status = 'open')
$$;

revoke execute on function app.accept_business_terms(uuid, text), app.add_work_note(uuid, text), app.work_reminders_due(), app.mark_work_reminder(uuid, int),
  app.work_line_price(uuid), app.work_appealable(app.work_deliveries), app.file_work_appeal(uuid, text, text[]), app.decide_work_appeal(uuid, boolean, text, int),
  app.work_money_ledger(), app.my_business_due() from public;
grant execute on function app.accept_business_terms(uuid, text), app.add_work_note(uuid, text), app.work_reminders_due(), app.mark_work_reminder(uuid, int),
  app.file_work_appeal(uuid, text, text[]), app.decide_work_appeal(uuid, boolean, text, int), app.work_money_ledger(), app.my_business_due() to authenticated;
