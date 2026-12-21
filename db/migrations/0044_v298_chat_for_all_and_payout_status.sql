-- Cupel 2.9.8: the chat for every account, and a task's payout in its status.
-- 1. Cupel chat is for every signed-in account (2.9.7 left out anyone with a business account, which hid it from experts who had also opened
--    one). Suspended experts are still out. Cupel's team is always in.
-- 2. A Task intake task says where its pay is: the payout it is in, that payout's status and when it was paid, for the task's status bar.

-- ---------- 1. the chat for every account ----------
create or replace function app.chat_member() returns boolean language sql stable security definer set search_path = app as $$
  select app.uid() is not null and exists (select 1 from app.profiles where id = app.uid()) and (app.chat_team(app.uid())
    or not exists (select 1 from app.expert_profiles where user_id = app.uid() and status = 'suspended'))
$$;
revoke execute on function app.chat_member() from public;

-- ---------- 2. a task's payout ----------
create or replace function app.intake_task_json(t app.intake_tasks, p_admin boolean) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('id', t.id, 'code', t.code, 'status', t.status, 'version', t.version, 'domain', t.domain, 'summary', t.summary, 'probe', t.probe, 'checks', t.checks,
    'declarations', t.declarations, 'admin_note', t.admin_note, 'verified_at', t.verified_at, 'pay_cents', t.pay_cents,
    'offer_cents', coalesce((t.declarations ->> 'pay_cents')::int, (select intake_pay_cents from app.task_settings where id)),
    'created_at', t.created_at, 'updated_at', t.updated_at, 'submitted_at', t.submitted_at, 'decided_at', t.decided_at, 'accepted_at', t.accepted_at,
    'bundle', (select jsonb_build_object('version', x.version, 'size', x.size, 'sha256', x.sha256, 'files', jsonb_array_length(x.manifest), 'at', x.created_at)
               from app.intake_bundles x where x.task_id = t.id and x.version = t.version),
    'trials', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'version', r.version, 'model', r.model, 'effort', r.effort, 'budget_minutes', r.budget_minutes,
               'agent', r.agent, 'outcome', r.outcome, 'minutes', r.minutes, 'at', r.created_at)
               || case when p_admin then jsonb_build_object('cost_cents', r.cost_cents, 'evidence_url', r.evidence_url, 'note', r.note) else '{}'::jsonb end order by r.created_at)
               from app.intake_trials r where r.task_id = t.id and r.version = t.version), '[]'),
    'verdict', app.intake_verdict(t.id),
    'paid', (select jsonb_build_object('amount_cents', e.amount_cents, 'status', e.status, 'in_payout', e.payout_id is not null,
               'payout_status', po.status, 'payout_requested_at', po.requested_at, 'paid_at', case when po.status = 'paid' then po.decided_at end)
             from app.task_earnings e left join app.task_payouts po on po.id = e.payout_id where e.intake_task_id = t.id))
  || case when p_admin then jsonb_build_object(
       'contributor', (select jsonb_build_object('id', p.id, 'name', p.full_name, 'email', p.email) from app.profiles p where p.id = t.contributor_id),
       'manifest', (select x.manifest from app.intake_bundles x where x.task_id = t.id and x.version = t.version),
       'versions', (select coalesce(jsonb_agg(jsonb_build_object('version', x.version, 'size', x.size, 'sha256', x.sha256, 'at', x.created_at) order by x.version), '[]')
                    from app.intake_bundles x where x.task_id = t.id)) else '{}'::jsonb end
$$;
revoke execute on function app.intake_task_json(app.intake_tasks, boolean) from public;
