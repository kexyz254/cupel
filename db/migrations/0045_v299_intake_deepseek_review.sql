-- Cupel 2.9.9: DeepSeek reviews every Task intake submission as soon as it arrives.
-- A new task, or a new version of one, is queued for review (when the review is on). The background worker sends DeepSeek only what the
-- agent sees (instruction.md, task.toml, README.md, environment/), never tests/, solution/ or authoring/, and records its review here:
--   ready  -> the task goes to Cupel's review (In review), as if Cupel had marked it;
--   unsafe -> rejected, with DeepSeek's reason;
--   anything else -> returned to the contributor with DeepSeek's notes (a new version can follow).
-- The final decision, and the pay, stay with Cupel: it can put a task DeepSeek returned or rejected back in review, or run the review again.
-- Reviews count against their own monthly spending cap. A failed call is retried by the 5-minute sweep, three times at most; then the
-- task simply waits for Cupel, as before.

alter table app.task_settings add column if not exists intake_ai_on boolean not null default true;
alter table app.task_settings add column if not exists intake_ai_cap_cents int not null default 5000 check (intake_ai_cap_cents between 0 and 1000000);
alter table app.intake_tasks add column if not exists ai_status text not null default 'none';
alter table app.intake_tasks drop constraint if exists intake_tasks_ai_status;
alter table app.intake_tasks add constraint intake_tasks_ai_status check (ai_status in ('none', 'queued', 'running', 'done', 'failed', 'off'));
alter table app.intake_tasks add column if not exists ai_review jsonb;
alter table app.intake_tasks add column if not exists ai_version int;
alter table app.intake_tasks add column if not exists ai_attempts int not null default 0;
alter table app.intake_tasks add column if not exists ai_claimed_at timestamptz;
alter table app.intake_tasks add column if not exists ai_done_at timestamptz;
alter table app.intake_tasks add column if not exists ai_error text;
alter table app.intake_tasks add column if not exists ai_applied text;
alter table app.intake_tasks drop constraint if exists intake_tasks_ai_applied;
alter table app.intake_tasks add constraint intake_tasks_ai_applied check (ai_applied is null or ai_applied in ('in_review', 'returned', 'rejected'));
create index if not exists intake_tasks_ai_queue on app.intake_tasks(submitted_at) where ai_status in ('queued', 'running');

create table if not exists app.intake_ai_runs (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references app.intake_tasks(id) on delete cascade,
  version int not null,
  model text not null default '',
  error text,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cost_cents int not null default 0 check (cost_cents >= 0),
  ms int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists intake_ai_runs_month on app.intake_ai_runs(created_at);
alter table app.intake_ai_runs enable row level security;
revoke all on app.intake_ai_runs from public, anon, authenticated;

-- a new task or a new version: queue the review (or mark it off), and forget the review of the previous version
create or replace function app.intake_ai_queue_trg() returns trigger language plpgsql set search_path = app as $$
begin
  if tg_op = 'INSERT' or new.version is distinct from old.version then
    new.ai_status := case when (select intake_ai_on from app.task_settings where id) then 'queued' else 'off' end;
    new.ai_review := null; new.ai_version := null; new.ai_attempts := 0; new.ai_claimed_at := null; new.ai_done_at := null; new.ai_error := null; new.ai_applied := null;
  end if;
  return new;
end $$;
drop trigger if exists intake_ai_queue on app.intake_tasks;
create trigger intake_ai_queue before insert or update of version on app.intake_tasks for each row execute function app.intake_ai_queue_trg();

create or replace function app.intake_ai_spent_cents() returns int language sql stable security definer set search_path = app as $$
  select coalesce(sum(cost_cents), 0)::int from app.intake_ai_runs where created_at >= date_trunc('month', now())
$$;

create or replace function app.intake_ai_store_run(p_task uuid, p_version int, r jsonb) returns void language sql security definer set search_path = app as $$
  insert into app.intake_ai_runs(task_id, version, model, error, input_tokens, output_tokens, cost_cents, ms)
  values (p_task, p_version, left(coalesce(r ->> 'model', ''), 80), left(r ->> 'error', 400), coalesce((r ->> 'input_tokens')::int, 0), coalesce((r ->> 'output_tokens')::int, 0),
          greatest(coalesce((r ->> 'cost_cents')::int, 0), 0), coalesce((r ->> 'ms')::int, 0))
$$;

-- the worker's next job: the oldest task waiting for its review (or one whose worker stopped 20 minutes ago), with its bundle
create or replace function app.next_intake_ai_job() returns jsonb language plpgsql security definer set search_path = app as $$
declare s app.task_settings; t app.intake_tasks; x app.intake_bundles;
begin
  select * into s from app.task_settings where id;
  if not s.intake_ai_on then return jsonb_build_object('wait', 'off'); end if;
  if app.intake_ai_spent_cents() >= s.intake_ai_cap_cents then return jsonb_build_object('wait', 'budget'); end if;
  -- a worker that stopped three times: give the task to Cupel
  update app.intake_tasks set ai_status = 'failed', ai_error = coalesce(ai_error, 'the review did not finish')
   where ai_status = 'running' and ai_claimed_at < now() - interval '20 minutes' and ai_attempts >= 3;
  select * into t from app.intake_tasks
   where status = 'submitted' and ((ai_status = 'queued' and (ai_error is null or ai_claimed_at < now() - interval '4 minutes'))
                                   or (ai_status = 'running' and ai_claimed_at < now() - interval '20 minutes'))
   order by submitted_at limit 1 for update skip locked;
  if t.id is null then return null; end if;
  select * into x from app.intake_bundles where task_id = t.id and version = t.version;
  update app.intake_tasks set ai_status = 'running', ai_claimed_at = now(), ai_attempts = ai_attempts + 1 where id = t.id;
  return jsonb_build_object('task', jsonb_build_object('id', t.id, 'code', t.code, 'version', t.version, 'domain', t.domain, 'summary', coalesce(t.summary, '{}'::jsonb) - 'instruction',
      'probe', coalesce(t.probe, '{}'::jsonb) - 'attempts', 'checks', t.checks, 'declarations', coalesce(t.declarations, '{}'::jsonb) - 'at', 'rule', app.intake_rule()),
    'bundle_b64', encode(x.data, 'base64'));
end $$;

-- the review: stored, then applied while the task still waits (a contributor may have withdrawn it meanwhile)
create or replace function app.record_intake_ai_review(p_task uuid, p_version int, p_review jsonb, p_run jsonb) returns text
language plpgsql security definer set search_path = app as $$
declare t app.intake_tasks; v text := p_review ->> 'verdict'; applied text; note text;
begin
  perform app.intake_ai_store_run(p_task, p_version, p_run);
  select * into t from app.intake_tasks where id = p_task for update;
  if t.id is null or t.version <> p_version then return 'stale'; end if;
  update app.intake_tasks set ai_status = 'done', ai_review = p_review, ai_version = p_version, ai_done_at = now(), ai_error = null where id = p_task;
  if t.status = 'submitted' then
    note := left('DeepSeek''s review: ' || coalesce(nullif(btrim(p_review ->> 'feedback'), ''), 'see the notes on the task.'), 2000);
    if v = 'ready' then
      update app.intake_tasks set reviewing = true, updated_at = now(), ai_applied = 'in_review' where id = p_task;
      perform app.intake_recompute(p_task);
      applied := 'in_review';
    elsif v = 'reject' and p_review ->> 'safety' = 'unsafe' then
      update app.intake_tasks set status = 'rejected', admin_note = note, decided_at = now(), updated_at = now(), ai_applied = 'rejected' where id = p_task;
      applied := 'rejected';
    else
      update app.intake_tasks set status = 'returned', admin_note = note, decided_at = now(), updated_at = now(), ai_applied = 'returned' where id = p_task;
      applied := 'returned';
    end if;
  end if;
  perform app.log('intake.ai_review', 'intake_task', p_task::text, jsonb_build_object('code', t.code, 'version', p_version, 'verdict', v, 'applied', applied,
    'model', p_run ->> 'model', 'cost_cents', p_run ->> 'cost_cents'));
  return coalesce(applied, 'recorded');
end $$;

-- a failed call: its cost is kept; the next sweep (some minutes later, not the same run) tries again, three times in all, and then the
-- task waits for Cupel
create or replace function app.intake_ai_job_failed(p_task uuid, p_version int, p_run jsonb) returns text language plpgsql security definer set search_path = app as $$
declare t app.intake_tasks;
begin
  perform app.intake_ai_store_run(p_task, p_version, p_run);
  select * into t from app.intake_tasks where id = p_task for update;
  if t.id is null or t.version <> p_version then return 'stale'; end if;
  update app.intake_tasks set ai_status = case when ai_attempts >= 3 then 'failed' else 'queued' end, ai_error = left(coalesce(p_run ->> 'error', 'failed'), 400) where id = p_task;
  return case when t.ai_attempts >= 3 then 'failed' else 'queued' end;
end $$;

-- Cupel: review the current version again (undoing what DeepSeek's last review did to the status)
create or replace function app.rerun_intake_ai(p_id uuid) returns jsonb language plpgsql security definer set search_path = app as $$
declare t app.intake_tasks;
begin
  if not app.is_admin() then raise exception 'only an administrator can do this'; end if;
  select * into t from app.intake_tasks where id = p_id for update;
  if t.id is null then raise exception 'task not found'; end if;
  if t.status in ('accepted', 'withdrawn') then raise exception 'this task is %; its review stays as it is', t.status; end if;
  if t.ai_applied is not null and t.status = t.ai_applied and t.status in ('returned', 'rejected') then
    update app.intake_tasks set status = 'submitted', reviewing = false, admin_note = '', decided_at = null where id = p_id;
  elsif t.ai_applied = 'in_review' and t.status in ('in_review', 'verified', 'too_easy') then
    update app.intake_tasks set reviewing = false where id = p_id;
    perform app.intake_recompute(p_id);
  end if;
  select * into t from app.intake_tasks where id = p_id;
  if t.status <> 'submitted' then raise exception 'only a task waiting for review can be reviewed again (this task is %)', replace(t.status, '_', ' '); end if;
  update app.intake_tasks set ai_status = 'queued', ai_attempts = 0, ai_error = null, ai_claimed_at = null, ai_applied = null, updated_at = now() where id = p_id;
  perform app.log('intake.ai_rerun', 'intake_task', p_id::text, jsonb_build_object('code', t.code, 'version', t.version));
  select * into t from app.intake_tasks where id = p_id;
  return app.intake_task_json(t, true);
end $$;

-- Cupel overrules DeepSeek: a task DeepSeek returned or rejected goes to Cupel's review
create or replace function app.reopen_intake_task(p_id uuid) returns jsonb language plpgsql security definer set search_path = app as $$
declare t app.intake_tasks;
begin
  if not app.is_admin() then raise exception 'only an administrator can do this'; end if;
  select * into t from app.intake_tasks where id = p_id for update;
  if t.id is null then raise exception 'task not found'; end if;
  if not (t.status in ('returned', 'rejected') and t.ai_applied = t.status) then raise exception 'only a task DeepSeek returned or rejected can be put back in review'; end if;
  update app.intake_tasks set status = 'submitted', reviewing = true, admin_note = '', decided_at = null, ai_applied = null, updated_at = now() where id = p_id;
  perform app.intake_recompute(p_id);
  perform app.log('intake.reopen', 'intake_task', p_id::text, jsonb_build_object('code', t.code, 'version', t.version, 'was', t.status));
  select * into t from app.intake_tasks where id = p_id;
  return app.intake_task_json(t, true);
end $$;

-- the rule says whether DeepSeek reviews submissions
create or replace function app.intake_rule() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('on', intake_on, 'pay_cents', intake_pay_cents, 'model', intake_model, 'effort', intake_effort, 'trials', intake_trials,
    'max_passes', intake_max_passes, 'budget_minutes', intake_budget_minutes, 'waiting_max', intake_waiting_max, 'domains', to_jsonb(intake_domains),
    'ai_review', intake_ai_on)
  from app.task_settings where id
$$;

-- a task with its review: the contributor sees the verdict, DeepSeek's notes to the author and what it did; Cupel sees the whole review
create or replace function app.intake_ai_json(t app.intake_tasks, p_admin boolean) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('status', t.ai_status, 'version', t.ai_version, 'applied', t.ai_applied, 'at', t.ai_done_at)
    || case when t.ai_review is null then '{}'::jsonb else jsonb_build_object('verdict', t.ai_review -> 'verdict', 'feedback', t.ai_review -> 'feedback',
         'issues', coalesce(t.ai_review -> 'issues', '[]'::jsonb), 'model', t.ai_review -> 'model', 'checks', t.ai_review -> 'checks') end
    || case when p_admin then jsonb_build_object('review', t.ai_review, 'error', t.ai_error, 'attempts', t.ai_attempts,
         'cost_cents', (select coalesce(sum(r.cost_cents), 0) from app.intake_ai_runs r where r.task_id = t.id)) else '{}'::jsonb end
$$;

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
             from app.task_earnings e left join app.task_payouts po on po.id = e.payout_id where e.intake_task_id = t.id),
    'ai', app.intake_ai_json(t, p_admin))
  || case when p_admin then jsonb_build_object(
       'contributor', (select jsonb_build_object('id', p.id, 'name', p.full_name, 'email', p.email) from app.profiles p where p.id = t.contributor_id),
       'manifest', (select x.manifest from app.intake_bundles x where x.task_id = t.id and x.version = t.version),
       'versions', (select coalesce(jsonb_agg(jsonb_build_object('version', x.version, 'size', x.size, 'sha256', x.sha256, 'at', x.created_at) order by x.version), '[]')
                    from app.intake_bundles x where x.task_id = t.id)) else '{}'::jsonb end
$$;

-- the inbox carries the review's settings and this month's spending
create or replace function app.admin_intake() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see this'; end if;
  return jsonb_build_object('rule', app.intake_rule(),
    'counts', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from app.intake_tasks group by status) x),
    'paid_month_cents', (select coalesce(sum(e.amount_cents), 0) from app.task_earnings e where e.intake_task_id is not null and e.earned_at >= date_trunc('month', now())),
    'paid_total_cents', (select coalesce(sum(e.amount_cents), 0) from app.task_earnings e where e.intake_task_id is not null),
    'ai', jsonb_build_object('on', (select intake_ai_on from app.task_settings where id), 'cap_cents', (select intake_ai_cap_cents from app.task_settings where id),
      'spent_month_cents', app.intake_ai_spent_cents(), 'waiting', (select count(*) from app.intake_tasks where ai_status in ('queued', 'running') and status = 'submitted')),
    'tasks', coalesce((select jsonb_agg(case when t.status in ('accepted', 'rejected') then app.intake_task_light(app.intake_task_json(t, true)) else app.intake_task_json(t, true) end order by
               case t.status when 'verified' then 0 when 'in_review' then 1 when 'submitted' then 2 when 'too_easy' then 3 when 'returned' then 4 when 'accepted' then 5 else 6 end, t.submitted_at)
             from app.intake_tasks t where t.status <> 'withdrawn'), '[]'::jsonb));
end $$;

-- the settings take the review switch and its monthly cap
create or replace function app.set_intake_settings(p jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
declare s app.task_settings; tr int; mp int; t uuid; doms text[];
begin
  if not app.is_admin() then raise exception 'only an administrator can change this'; end if;
  select * into s from app.task_settings where id;
  tr := coalesce((p ->> 'trials')::int, s.intake_trials); mp := coalesce((p ->> 'max_passes')::int, s.intake_max_passes);
  if mp >= tr then raise exception 'the most passes allowed must be fewer than the trials in a probe'; end if;
  if p ? 'domains' then
    if jsonb_typeof(p -> 'domains') <> 'array' then raise exception 'give the domains as a list'; end if;
    select coalesce(array_agg(distinct btrim(x) order by btrim(x)), '{}') into doms from jsonb_array_elements_text(p -> 'domains') x where btrim(x) <> '';
    if cardinality(doms) not between 1 and 20 then raise exception 'name 1 to 20 domains'; end if;
    if exists (select 1 from unnest(doms) d where length(d) not between 2 and 60) then raise exception 'a domain is 2 to 60 characters'; end if;
  end if;
  update app.task_settings set
    intake_on = coalesce((p ->> 'on')::boolean, intake_on),
    intake_pay_cents = coalesce((p ->> 'pay_cents')::int, intake_pay_cents),
    intake_model = coalesce(nullif(p ->> 'model', ''), intake_model),
    intake_effort = coalesce(nullif(p ->> 'effort', ''), intake_effort),
    intake_trials = tr, intake_max_passes = mp,
    intake_budget_minutes = coalesce((p ->> 'budget_minutes')::int, intake_budget_minutes),
    intake_waiting_max = coalesce((p ->> 'waiting_max')::int, intake_waiting_max),
    intake_domains = coalesce(doms, intake_domains),
    intake_ai_on = coalesce((p ->> 'ai_on')::boolean, intake_ai_on),
    intake_ai_cap_cents = coalesce((p ->> 'ai_cap_cents')::int, intake_ai_cap_cents),
    updated_at = now()
  where id;
  perform app.log('intake.settings', 'task_settings', 'intake', p);
  for t in select id from app.intake_tasks where status in ('submitted', 'in_review', 'verified', 'too_easy') loop perform app.intake_recompute(t); end loop;
  return app.intake_rule();
end $$;

revoke execute on function app.intake_ai_queue_trg(), app.intake_ai_spent_cents(), app.intake_ai_store_run(uuid, int, jsonb), app.next_intake_ai_job(),
  app.record_intake_ai_review(uuid, int, jsonb, jsonb), app.intake_ai_job_failed(uuid, int, jsonb), app.rerun_intake_ai(uuid), app.reopen_intake_task(uuid),
  app.intake_ai_json(app.intake_tasks, boolean) from public;
grant execute on function app.rerun_intake_ai(uuid), app.reopen_intake_task(uuid) to authenticated;
-- the background worker runs as the service role
grant execute on function app.next_intake_ai_job(), app.record_intake_ai_review(uuid, int, jsonb, jsonb), app.intake_ai_job_failed(uuid, int, jsonb), app.intake_ai_spent_cents() to service_role;
