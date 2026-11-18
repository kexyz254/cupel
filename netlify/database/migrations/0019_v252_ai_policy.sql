-- Cupel 2.5.2: the AI-use policy (getcupel.com/ai-policy).
-- 1. Client work is read by an AI service only when an owner of the business allows AI checks on that order (off by default,
--    for orders already open too). Cupel's own starter and calibration tasks are unchanged.
-- 2. The expert confirms at hand-in that they followed the policy; the time is recorded on the submission.
-- 3. New versions of the expert work terms (the AI rule, the $60 calibration pay line) and of the business terms (the AI line):
--    experts accept the new version before their next claim, an owner before the next quote.

alter table app.projects add column if not exists ai_checks_ok boolean not null default false;
alter table app.projects add column if not exists ai_checks_set_by uuid references app.profiles(id);
alter table app.projects add column if not exists ai_checks_set_at timestamptz;
alter table app.task_submissions add column if not exists tools_declared_at timestamptz;

update app.task_settings set terms_version = 'tasks-2026-11c', business_terms_version = 'business-2026-11b' where id;

-- may an AI service read work on this task? Cupel's own tasks: yes. Client work: only when the business allowed it on the order.
create or replace function app.ai_allowed_for_task(p_task uuid) returns boolean language sql stable security definer set search_path = app as $$
  select coalesce((select t.kind <> 'project' or coalesce(o.ai_checks_ok, false)
                   from app.paid_tasks t left join app.projects o on o.id = t.project_id where t.id = p_task), false)
$$;
create or replace function app.ai_allowed_for_claim(p_claim uuid) returns boolean language sql stable security definer set search_path = app as $$
  select app.ai_allowed_for_task((select task_id from app.task_claims where id = p_claim))
$$;
create or replace function app.ai_allowed_for_submission(p_submission uuid) returns boolean language sql stable security definer set search_path = app as $$
  select app.ai_allowed_for_task((select c.task_id from app.task_submissions s join app.task_claims c on c.id = s.claim_id where s.id = p_submission))
$$;

-- the expert confirmed the AI-use policy when handing this work in
create or replace function app.record_tools_declared(p_submission uuid) returns void language sql security definer set search_path = app as $$
  update app.task_submissions set tools_declared_at = now() where id = p_submission and tools_declared_at is null
$$;

-- an owner of the business allows AI checks on one order, or switches them off; the change is written to the order's log
create or replace function app.set_work_ai_checks(p_order uuid, p_ok boolean) returns void language plpgsql security definer set search_path = app as $$
declare o app.projects;
begin
  if p_ok is null then raise exception 'say whether AI checks are allowed'; end if;
  select * into o from app.projects where id = p_order for update;
  if o.id is null or o.kind not in ('task', 'project') or not app.is_org_member(o.org_id) then raise exception 'work order not found'; end if;
  if not app.is_org_owner(o.org_id) then raise exception 'only an owner of this business can change AI checks'; end if;
  if o.status = 'closed' then raise exception 'this work order is closed'; end if;
  if o.ai_checks_ok = p_ok then return; end if;
  update app.projects set ai_checks_ok = p_ok, ai_checks_set_by = app.uid(), ai_checks_set_at = now(), updated_at = now() where id = o.id;
  perform app.work_event(o.id, null, 'business', case when p_ok then 'ai_checks_on' else 'ai_checks_off' end,
    case when p_ok then 'AI checks allowed: Cupel may use Anthropic''s Claude to check work on this order. Cupel still reviews every item by hand.'
         else 'AI checks switched off: Cupel checks the work on this order by hand.' end);
end $$;

-- the order as the business and Cupel see it, now with the AI-checks setting (otherwise unchanged from 2.3)
create or replace function app.work_order_json(o app.projects, for_admin boolean) returns jsonb language sql stable security definer set search_path = app as $$
  with q as (select * from app.quotes where project_id = o.id and status in ('proposed', 'accepted') order by created_at desc limit 1)
  select jsonb_build_object('id', o.id, 'org_id', o.org_id, 'kind', o.kind, 'title', o.title, 'status', o.status, 'domain_id', o.domain_id, 'domain', (select name from app.domains where id = o.domain_id),
    'confidential', o.confidential, 'ai_checks_ok', o.ai_checks_ok, 'ai_checks_set_at', o.ai_checks_set_at, 'wanted_by', o.wanted_by, 'budget_cents', o.budget_cents, 'spec', o.spec, 'cupel_note', o.cupel_note, 'closed_reason', o.closed_reason,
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

revoke execute on function app.ai_allowed_for_task(uuid), app.ai_allowed_for_claim(uuid), app.ai_allowed_for_submission(uuid),
  app.record_tools_declared(uuid), app.set_work_ai_checks(uuid, boolean), app.work_order_json(app.projects, boolean) from public;
grant execute on function app.ai_allowed_for_task(uuid), app.ai_allowed_for_claim(uuid), app.ai_allowed_for_submission(uuid),
  app.record_tools_declared(uuid) to service_role;
grant execute on function app.set_work_ai_checks(uuid, boolean) to authenticated;
