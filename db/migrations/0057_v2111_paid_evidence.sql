-- Cupel 2.11.1: a Secure systems task's last step is Paid, and it shows the proof of the payment: how the payout was sent and its reference (the
-- M-PESA code or the PayPal transaction ID), once Cupel has recorded it as paid. The same function as in 0049, with those two values added.
create or replace function app.secure_task_json(t app.secure_tasks, p_admin boolean) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('id', t.id, 'code', t.code, 'status', t.status, 'version', t.version, 'summary', t.summary, 'checks', t.checks,
    'declarations', t.declarations, 'admin_note', t.admin_note, 'in_range_at', t.in_range_at, 'pay_cents', t.pay_cents, 'validation', t.validation,
    'offer_cents', coalesce((t.declarations ->> 'pay_cents')::int, (select secure_pay_cents from app.task_settings where id)),
    'created_at', t.created_at, 'updated_at', t.updated_at, 'submitted_at', t.submitted_at, 'decided_at', t.decided_at, 'accepted_at', t.accepted_at,
    'bundle', (select jsonb_build_object('version', x.version, 'size', x.size, 'sha256', x.sha256, 'files', jsonb_array_length(x.manifest), 'at', x.created_at)
               from app.secure_bundles x where x.task_id = t.id and x.version = t.version),
    'attempts', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'version', a.version, 'model', a.model, 'effort', a.effort, 'budget_minutes', a.budget_minutes,
               'agent', a.agent, 'outcome', a.outcome, 'minutes', a.minutes, 'at', a.created_at)
               || case when p_admin then jsonb_build_object('cost_cents', a.cost_cents, 'evidence_url', a.evidence_url, 'note', a.note) else '{}'::jsonb end order by a.created_at)
               from app.secure_attempts a where a.task_id = t.id and a.version = t.version), '[]'),
    'verdict', app.secure_verdict(t.id),
    'paid', (select jsonb_build_object('amount_cents', e.amount_cents, 'status', e.status, 'in_payout', e.payout_id is not null,
               'payout_status', po.status, 'payout_requested_at', po.requested_at, 'paid_at', case when po.status = 'paid' then po.decided_at end,
               'method', po.method, 'reference', case when po.status = 'paid' then po.reference end)
             from app.task_earnings e left join app.task_payouts po on po.id = e.payout_id where e.secure_task_id = t.id),
    'ai', app.secure_ai_json(t, p_admin))
  || case when p_admin then jsonb_build_object(
       'contributor', (select jsonb_build_object('id', p.id, 'name', p.full_name, 'email', p.email) from app.profiles p where p.id = t.contributor_id),
       'manifest', (select x.manifest from app.secure_bundles x where x.task_id = t.id and x.version = t.version),
       'versions', (select coalesce(jsonb_agg(jsonb_build_object('version', x.version, 'size', x.size, 'sha256', x.sha256, 'at', x.created_at) order by x.version), '[]')
                    from app.secure_bundles x where x.task_id = t.id)) else '{}'::jsonb end
$$;
