-- Cupel 2.8: DeepSeek next to Claude, and the AI-use policy for paid work.
--
-- 1. Four switches (Admin -> AI), all for expert work only (starter tasks, paid calibration tasks and assessments):
--    backup         when Claude fails or cannot be reached, DeepSeek takes the job (and the other way round);
--    cheap_first    the quick first readings (the full check before hand-in, the first reading in the queue) go to DeepSeek first;
--    second_opinion paid calibration decisions and assessment outcomes are read again by the other provider; when the two disagree
--                   the item is held for Cupel instead of being decided automatically;
--    check_deepseek the public Task Check sends pasted items to DeepSeek (off by default; the page says so when it is on).
--    Client (business) work never goes to DeepSeek, whatever the switches say.
-- 2. Assessments can now be held for Cupel (auto_state 'cupel') with the reason, like task submissions.
-- 3. The AI-use policy: AI tools are allowed, and declared, on paid calibration tasks and on client work whose business allows AI help
--    on its order. Assessments and starter tasks stay AI-free. The declaration (AI used or not, which tools) is stored with each hand-in
--    and shown to the business on each delivery. New versions of the expert work terms and the business terms.

alter table app.task_settings add column if not exists ai_backup boolean not null default true;
alter table app.task_settings add column if not exists ai_cheap_first boolean not null default true;
alter table app.task_settings add column if not exists ai_second_opinion boolean not null default true;
alter table app.task_settings add column if not exists ai_check_deepseek boolean not null default false;

create or replace function app.ai_settings() returns jsonb language sql stable security definer set search_path = app as $$
  select coalesce((select jsonb_build_object('backup', ai_backup, 'cheap_first', ai_cheap_first, 'second_opinion', ai_second_opinion, 'check_deepseek', ai_check_deepseek)
                   from app.task_settings where id), jsonb_build_object('backup', true, 'cheap_first', true, 'second_opinion', true, 'check_deepseek', false))
$$;

create or replace function app.set_ai_settings(p jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
declare k text;
begin
  if not app.is_admin() then raise exception 'only an administrator can change the AI settings'; end if;
  if p is null or jsonb_typeof(p) <> 'object' or p = '{}'::jsonb then raise exception 'send the settings to change'; end if;
  for k in select jsonb_object_keys(p) loop
    if k not in ('backup', 'cheap_first', 'second_opinion', 'check_deepseek') then raise exception 'unknown AI setting: %', k; end if;
    if jsonb_typeof(p -> k) <> 'boolean' then raise exception 'the AI setting % is on or off', k; end if;
  end loop;
  update app.task_settings set
    ai_backup = coalesce((p ->> 'backup')::boolean, ai_backup),
    ai_cheap_first = coalesce((p ->> 'cheap_first')::boolean, ai_cheap_first),
    ai_second_opinion = coalesce((p ->> 'second_opinion')::boolean, ai_second_opinion),
    ai_check_deepseek = coalesce((p ->> 'check_deepseek')::boolean, ai_check_deepseek)
  where id;
  perform app.log('ai.settings', 'task_settings', 'ai', p);
  return app.ai_settings();
end $$;

-- expert work: Cupel's own starter and paid calibration tasks (never a business's). Only expert work may be read by DeepSeek.
create or replace function app.expert_work_task(p_task uuid) returns boolean language sql stable security definer set search_path = app as $$
  select coalesce((select t.kind in ('starter', 'practice') and t.project_id is null and app.work_order_of_task(t.id) is null from app.paid_tasks t where t.id = p_task), false)
$$;
create or replace function app.expert_work_claim(p_claim uuid) returns boolean language sql stable security definer set search_path = app as $$
  select app.expert_work_task((select task_id from app.task_claims where id = p_claim))
$$;
create or replace function app.expert_work_submission(p_submission uuid) returns boolean language sql stable security definer set search_path = app as $$
  select app.expert_work_task((select c.task_id from app.task_submissions s join app.task_claims c on c.id = s.claim_id where s.id = p_submission))
$$;

-- assessments held for Cupel: the two providers disagreed on the outcome. The reason and both readings are kept for the owner.
alter table app.submissions drop constraint if exists submissions_auto_state_check;
alter table app.submissions add constraint submissions_auto_state_check check (auto_state in ('queued', 'running', 'done', 'cupel', 'failed', 'skipped'));
alter table app.submissions add column if not exists auto_detail jsonb;
alter table app.assessment_gradings drop constraint if exists assessment_gradings_readings_check;
alter table app.assessment_gradings add constraint assessment_gradings_readings_check check (readings between 1 and 3);

create or replace function app.hold_assessment_grading(p_assignment uuid, p_detail jsonb) returns boolean language plpgsql security definer set search_path = app as $$
begin
  if not app.assessment_auto_candidate(p_assignment) then return false; end if;
  update app.submissions set auto_state = 'cupel', auto_detail = p_detail, auto_error = null where assignment_id = p_assignment;
  perform app.log('assessment.held', 'assignment', p_assignment::text, jsonb_build_object('reason', p_detail ->> 'reason'));
  return true;
end $$;

-- "Grade now" also takes an assessment that was held (it is graded afresh)
create or replace function app.queue_assessment_grading(p_assignment uuid) returns boolean language plpgsql security definer set search_path = app as $$
begin
  if not app.assessment_auto_candidate(p_assignment) then return false; end if;
  update app.submissions set auto_state = 'queued', auto_error = null, auto_detail = null,
    auto_attempts = case when auto_state in ('failed', 'skipped', 'cupel') then 0 else auto_attempts end
  where assignment_id = p_assignment and coalesce(auto_state, '') not in ('queued', 'running', 'done');
  return true;
end $$;

-- the owner: every automatic grading, the queue, and what is held (with the reason)
create or replace function app.admin_assessment_gradings() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see gradings'; end if;
  return jsonb_build_object(
    'on', app.assessment_auto_on(),
    'gradings', coalesce((select jsonb_object_agg(g.assignment_id, to_jsonb(g) - 'detail' || jsonb_build_object('can_overturn', g.graded_at > now() - interval '14 days',
        'passport', (select jsonb_build_object('code', p.public_code, 'status', p.status) from app.passports p where p.assignment_id = g.assignment_id))) from app.assessment_gradings g), '{}'::jsonb),
    'queue', coalesce((select jsonb_object_agg(s.assignment_id, jsonb_build_object('state', s.auto_state, 'attempts', s.auto_attempts, 'error', s.auto_error,
        'held', case when s.auto_state = 'cupel' then s.auto_detail end))
        from app.submissions s where s.auto_state in ('queued', 'running', 'failed', 'cupel')), '{}'::jsonb));
end $$;

-- the Task Check queue tells the worker whether an item is one of the built-in examples (examples may use the backup provider)
create or replace function app.next_task_check() returns jsonb language plpgsql security definer set search_path = app as $$
declare c app.task_checks;
begin
  select * into c from app.task_checks
   where ((state = 'queued') or (state = 'running' and claimed_at < now() - interval '10 minutes')) and attempts < 3 and input is not null
   order by created_at limit 1 for update skip locked;
  if c.id is null then return null; end if;
  update app.task_checks set state = 'running', claimed_at = now(), attempts = attempts + 1 where id = c.id;
  return jsonb_build_object('id', c.id, 'kind', c.kind, 'input', c.input, 'attempt', c.attempts + 1, 'example', c.example);
end $$;

-- the owner's view of the last 7 days: which provider read what, how often the backup stepped in, and what is held for Cupel
create or replace function app.ai_usage() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see this'; end if;
  return jsonb_build_object(
    'readings', (select jsonb_build_object('claude', count(*) filter (where coalesce(ai_result ->> 'provider', 'claude') = 'claude'),
                                           'deepseek', count(*) filter (where ai_result ->> 'provider' = 'deepseek'),
                                           'backup', count(*) filter (where ai_result ? 'backup_for'),
                                           'second_opinions', count(*) filter (where ai_result ? 'second_opinion'))
                 from app.task_submissions where ai_status = 'done' and ai_result is not null and submitted_at > now() - interval '7 days'),
    'gradings', (select jsonb_build_object('total', count(*),
                                           'deepseek', count(*) filter (where exists (select 1 from jsonb_array_elements(coalesce(detail, '[]'::jsonb)) x where x ->> 'provider' = 'deepseek')),
                                           'backup', count(*) filter (where exists (select 1 from jsonb_array_elements(coalesce(detail, '[]'::jsonb)) x where x ? 'backup_for')))
                 from app.assessment_gradings where graded_at > now() - interval '7 days'),
    'checks', (select jsonb_build_object('claude', count(*) filter (where coalesce(result ->> 'provider', 'claude') = 'claude'), 'deepseek', count(*) filter (where result ->> 'provider' = 'deepseek'),
                                         'backup', count(*) filter (where result ? 'backup_for'))
               from app.task_checks where state = 'done' and example is null and created_at > now() - interval '7 days'),
    'held_tasks', (select count(*) from app.task_submissions where auto_state = 'cupel'),
    'held_assessments', (select count(*) from app.submissions where auto_state = 'cupel'));
end $$;

-- the worker-facing reading: the owner-only fields are removed, now also the second opinion, the first reading and why a backup stepped in
create or replace function app.ai_for_worker(r jsonb) returns jsonb language sql immutable as $$
  select case when r is null then null else r - 'suggested_score' - 'reviewer_notes' - 'model' - 'usage' - 'second_opinion' - 'first_reading' - 'backup_reason' end
$$;

-- ---------- the AI-use policy for paid work ----------
-- a business allows AI help on one order (experts may then use AI tools on its tasks, and declare them); off by default
alter table app.projects add column if not exists ai_help_ok boolean not null default false;
alter table app.projects add column if not exists ai_help_set_by uuid references app.profiles(id);
alter table app.projects add column if not exists ai_help_set_at timestamptz;

create or replace function app.set_work_ai_help(p_order uuid, p_ok boolean) returns void language plpgsql security definer set search_path = app as $$
declare o app.projects;
begin
  if p_ok is null then raise exception 'say whether experts may use AI tools'; end if;
  select * into o from app.projects where id = p_order for update;
  if o.id is null or o.kind not in ('task', 'project') or not app.is_org_member(o.org_id) then raise exception 'work order not found'; end if;
  if not app.is_org_owner(o.org_id) then raise exception 'only an owner of this business can change AI help'; end if;
  if o.status = 'closed' then raise exception 'this work order is closed'; end if;
  if o.ai_help_ok = p_ok then return; end if;
  update app.projects set ai_help_ok = p_ok, ai_help_set_by = app.uid(), ai_help_set_at = now(), updated_at = now() where id = o.id;
  perform app.work_event(o.id, null, 'business', case when p_ok then 'ai_help_on' else 'ai_help_off' end,
    case when p_ok then 'AI help allowed: experts may use AI tools on this order. They check and rewrite the work themselves, and each delivery says which tools were used.'
         else 'AI help switched off: experts do the work on this order without AI tools.' end);
end $$;

-- may the expert use AI tools on this task? Paid calibration: yes. Client work: only when the business allowed AI help. Starter: never.
create or replace function app.ai_help_allowed_for_task(p_task uuid) returns boolean language sql stable security definer set search_path = app as $$
  select coalesce((select case when t.kind = 'practice' and t.project_id is null then true
                               when t.kind = 'project' then coalesce(o.ai_help_ok, false)
                               else false end
                   from app.paid_tasks t left join app.projects o on o.id = t.project_id where t.id = p_task), false)
$$;
create or replace function app.ai_help_map(p_tasks uuid[]) returns jsonb language sql stable security definer set search_path = app as $$
  select coalesce(jsonb_object_agg(x, app.ai_help_allowed_for_task(x)), '{}'::jsonb) from (select distinct unnest(p_tasks) x) u where x is not null
$$;

-- the declaration at hand-in: whether AI tools were used, and which
alter table app.task_submissions add column if not exists ai_used boolean;
alter table app.task_submissions add column if not exists tools_used text;
create or replace function app.record_tools_declared(p_submission uuid, p_ai_used boolean, p_tools text) returns void language sql security definer set search_path = app as $$
  update app.task_submissions set tools_declared_at = coalesce(tools_declared_at, now()), ai_used = coalesce(p_ai_used, false),
    tools_used = nullif(left(trim(coalesce(p_tools, '')), 500), '') where id = p_submission
$$;
create or replace function app.submission_tools(p_ids uuid[]) returns jsonb language sql stable security definer set search_path = app as $$
  select coalesce(jsonb_object_agg(s.id, jsonb_build_object('ai_used', s.ai_used, 'tools', s.tools_used, 'declared_at', s.tools_declared_at)), '{}'::jsonb)
  from app.task_submissions s where s.id = any(p_ids)
$$;

-- the order as the business and Cupel see it: now with AI help (otherwise unchanged from 2.5.2)
create or replace function app.work_order_json(o app.projects, for_admin boolean) returns jsonb language sql stable security definer set search_path = app as $$
  with q as (select * from app.quotes where project_id = o.id and status in ('proposed', 'accepted') order by created_at desc limit 1)
  select jsonb_build_object('id', o.id, 'org_id', o.org_id, 'kind', o.kind, 'title', o.title, 'status', o.status, 'domain_id', o.domain_id, 'domain', (select name from app.domains where id = o.domain_id),
    'confidential', o.confidential, 'ai_checks_ok', o.ai_checks_ok, 'ai_checks_set_at', o.ai_checks_set_at, 'ai_help_ok', o.ai_help_ok, 'ai_help_set_at', o.ai_help_set_at,
    'wanted_by', o.wanted_by, 'budget_cents', o.budget_cents, 'spec', o.spec, 'cupel_note', o.cupel_note, 'closed_reason', o.closed_reason,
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

-- each delivery now carries the expert's declaration: whether AI tools were used, and which (otherwise unchanged from 2.3.1)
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
        'ai_used', s.ai_used, 'tools', s.tools_used,
        'appealable', app.work_appealable(d) and not exists (select 1 from app.work_appeals x where x.delivery_id = d.id),
        'appeal_until', case when d.status = 'accepted' and d.ruling is not null then d.ruled_at + interval '7 days' when d.status = 'delivered' and d.round >= 2 then d.respond_by end,
        'appeal', (select jsonb_build_object('id', a.id, 'status', a.status, 'reason', a.reason, 'requirements', a.requirements, 'filed_at', a.filed_at, 'decision', a.decision,
                     'refund_cents', a.refund_cents, 'decided_at', a.decided_at) from app.work_appeals a where a.delivery_id = d.id),
        'file_available', exists (select 1 from app.task_blobs b where b.kind = 'submission' and b.ref_id = d.submission_id and b.bytes is not null)) order by d.delivered_at desc)
      from app.work_deliveries d join app.task_submissions s on s.id = d.submission_id where d.task_id = t.id), '[]'))
$$;

-- new versions of the expert work terms (AI tools on paid work, declared) and the business terms (AI help per order; DeepSeek named)
update app.task_settings set terms_version = 'tasks-2026-11e', business_terms_version = 'business-2026-11c' where id;

revoke execute on function app.ai_settings(), app.set_ai_settings(jsonb), app.expert_work_task(uuid), app.expert_work_claim(uuid), app.expert_work_submission(uuid),
  app.hold_assessment_grading(uuid, jsonb), app.queue_assessment_grading(uuid), app.admin_assessment_gradings(), app.next_task_check(),
  app.set_work_ai_help(uuid, boolean), app.ai_help_allowed_for_task(uuid), app.ai_help_map(uuid[]), app.record_tools_declared(uuid, boolean, text),
  app.submission_tools(uuid[]), app.work_order_json(app.projects, boolean), app.work_item_json(app.paid_tasks, int, boolean), app.ai_usage() from public;
grant execute on function app.ai_settings(), app.expert_work_task(uuid), app.expert_work_claim(uuid), app.expert_work_submission(uuid),
  app.hold_assessment_grading(uuid, jsonb), app.queue_assessment_grading(uuid), app.next_task_check(), app.ai_help_allowed_for_task(uuid), app.ai_help_map(uuid[]),
  app.record_tools_declared(uuid, boolean, text), app.submission_tools(uuid[]) to service_role;
grant execute on function app.ai_settings(), app.set_ai_settings(jsonb), app.admin_assessment_gradings(), app.set_work_ai_help(uuid, boolean), app.ai_usage() to authenticated;
