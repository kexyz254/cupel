-- Cupel 2.9.10: Task intake pays $80 per accepted task with a $20 bonus for every 3 accepted tasks, takes a probe by Claude Opus 5.6
-- as well as GPT-6.3 Astra (both at xhigh effort), and takes tasks that the probe model passes at most 4 times in 8.
-- 1. The probe models become a list (task_settings.intake_models, each {model, effort, label}). intake_model and intake_effort stay, as the
--    first entry, for anything that still reads them. A probe must use one listed model at that model's effort; Cupel's own trials count
--    toward a task's verdict when they use the model of the task's own probe.
-- 2. The bonus: when a contributor's accepted tasks reach a multiple of intake_bonus_every (3), an earning of intake_bonus_cents ($20)
--    follows the task's own earning, once per such task (a trigger on task_earnings). 0 turns the bonus off. The count is of accepted tasks,
--    which only grows (acceptance is final), so a set earns its bonus once even if an earning in it is cancelled by hand later.
-- 3. The new pay and band apply to tasks submitted from now on: a task already submitted keeps the offer it was made, as before.

alter table app.task_settings add column if not exists intake_models jsonb not null default
  '[{"model": "gpt-6.3-astra", "effort": "xhigh", "label": "GPT-6.3 Astra"}, {"model": "claude-opus-5-6", "effort": "xhigh", "label": "Claude Opus 5.6"}]'::jsonb;
alter table app.task_settings drop constraint if exists task_settings_intake_models;
alter table app.task_settings add constraint task_settings_intake_models check (jsonb_typeof(intake_models) = 'array' and jsonb_array_length(intake_models) between 1 and 6);
alter table app.task_settings add column if not exists intake_bonus_cents int not null default 2000 check (intake_bonus_cents between 0 and 100000);
alter table app.task_settings add column if not exists intake_bonus_every int not null default 3 check (intake_bonus_every between 0 and 50);
-- the new terms, unless Cupel already set others
update app.task_settings set intake_pay_cents = 8000 where id and intake_pay_cents = 7500;
update app.task_settings set intake_max_passes = 4 where id and intake_max_passes = 3 and intake_trials = 8;
update app.task_settings set intake_model = intake_models -> 0 ->> 'model', intake_effort = intake_models -> 0 ->> 'effort' where id;

-- a bonus earning names the accepted task that completed the set
alter table app.task_earnings add column if not exists intake_bonus_task_id uuid unique references app.intake_tasks(id);
alter table app.task_earnings drop constraint if exists task_earnings_source;
alter table app.task_earnings add constraint task_earnings_source check (claim_id is not null or frontier_item_id is not null or intake_task_id is not null or intake_bonus_task_id is not null);

create or replace function app.intake_bonus_trg() returns trigger language plpgsql security definer set search_path = app as $$
declare s app.task_settings; n int; code text;
begin
  select * into s from app.task_settings where id;
  if s.intake_bonus_every < 1 or s.intake_bonus_cents < 1 then return new; end if;
  select count(*) into n from app.intake_tasks t where t.contributor_id = new.worker_id and t.status = 'accepted';
  if n > 0 and n % s.intake_bonus_every = 0 then
    insert into app.task_earnings(worker_id, amount_cents, intake_bonus_task_id) values (new.worker_id, s.intake_bonus_cents, new.intake_task_id)
    on conflict (intake_bonus_task_id) do nothing;
    select t.code into code from app.intake_tasks t where t.id = new.intake_task_id;
    perform app.log('intake.bonus', 'intake_task', new.intake_task_id::text, jsonb_build_object('code', code, 'accepted', n, 'every', s.intake_bonus_every, 'bonus_cents', s.intake_bonus_cents));
  end if;
  return new;
end $$;
drop trigger if exists intake_bonus on app.task_earnings;
create trigger intake_bonus after insert on app.task_earnings for each row when (new.intake_task_id is not null) execute function app.intake_bonus_trg();

-- the probe rule: the models, the pay and the bonus
create or replace function app.intake_rule() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('on', intake_on, 'pay_cents', intake_pay_cents, 'model', intake_models -> 0 ->> 'model', 'effort', intake_models -> 0 ->> 'effort',
    'models', intake_models, 'trials', intake_trials, 'max_passes', intake_max_passes, 'budget_minutes', intake_budget_minutes, 'waiting_max', intake_waiting_max,
    'domains', to_jsonb(intake_domains), 'ai_review', intake_ai_on, 'bonus_cents', intake_bonus_cents, 'bonus_every', intake_bonus_every)
  from app.task_settings where id
$$;

create or replace function app.intake_model_ok(p_model text, p_effort text) returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.task_settings s, jsonb_array_elements(s.intake_models) m where s.id and m ->> 'model' = p_model and m ->> 'effort' = p_effort)
$$;

create or replace function app.intake_probe_ok(p jsonb) returns boolean language sql stable security definer set search_path = app as $$
  select coalesce(app.intake_model_ok(p ->> 'model', p ->> 'effort')
    and coalesce(p ->> 'budget_minutes', '') ~ '^\d{1,5}(\.\d+)?$' and (p ->> 'budget_minutes')::numeric >= s.intake_budget_minutes
    and coalesce(p ->> 'trials', '') ~ '^\d{1,4}$' and (p ->> 'trials')::int >= s.intake_trials
    and coalesce(p ->> 'passes', '') ~ '^\d{1,4}$' and (p ->> 'passes')::int <= s.intake_max_passes, false)
  from app.task_settings s where s.id
$$;

-- Cupel's probe on the current version: trials by the model of the task's own probe (or, if that model is no longer listed, the first
-- listed one), at that model's effort, with at least the budget; refusals and errors say nothing about difficulty.
create or replace function app.intake_verdict(p_task uuid) returns jsonb language sql stable security definer set search_path = app as $$
  with s as (select * from app.task_settings where id),
       t as (select * from app.intake_tasks where id = p_task),
       m as (select coalesce((select x from s, jsonb_array_elements(s.intake_models) x, t where x ->> 'model' = t.probe ->> 'model' limit 1), (select s.intake_models -> 0 from s)) as e),
       r as (select count(*) filter (where x.outcome = 'pass')::int as passes, count(*) filter (where x.outcome = 'fail')::int as fails
               from app.intake_trials x, s, t, m
              where x.task_id = t.id and x.version = t.version and x.model = m.e ->> 'model' and x.effort = m.e ->> 'effort' and x.budget_minutes >= s.intake_budget_minutes)
  select jsonb_build_object('model', m.e ->> 'model', 'effort', m.e ->> 'effort', 'label', m.e ->> 'label', 'budget_minutes', s.intake_budget_minutes, 'trials', s.intake_trials,
    'max_passes', s.intake_max_passes, 'passes', r.passes, 'fails', r.fails, 'fails_needed', s.intake_trials - s.intake_max_passes,
    'result', case when r.passes > s.intake_max_passes then 'too_easy' when r.fails >= s.intake_trials - s.intake_max_passes then 'in_band' else 'open' end)
  from s, r, m
$$;

-- a contributor's own view: their tasks, what they earned here (bonuses included) and how far they are from the next bonus
create or replace function app.my_intake() returns jsonb language sql stable security definer set search_path = app as $$
  with s as (select * from app.task_settings where id),
       e as (select coalesce(sum(amount_cents) filter (where intake_task_id is not null), 0)::int as task_cents,
                    coalesce(sum(amount_cents) filter (where intake_bonus_task_id is not null), 0)::int as bonus_cents,
                    (select count(*) from app.intake_tasks t where t.contributor_id = app.uid() and t.status = 'accepted')::int as accepted
               from app.task_earnings where worker_id = app.uid() and (intake_task_id is not null or intake_bonus_task_id is not null) and status <> 'cancelled')
  select jsonb_build_object('rule', app.intake_rule(),
    'tasks', coalesce((select jsonb_agg(app.intake_task_json(t, false) order by t.created_at desc) from app.intake_tasks t where t.contributor_id = app.uid() and t.status <> 'withdrawn'), '[]'),
    'earned_cents', e.task_cents + e.bonus_cents,
    'bonus', jsonb_build_object('cents', s.intake_bonus_cents, 'every', s.intake_bonus_every, 'accepted', e.accepted, 'earned_cents', e.bonus_cents,
      'to_next', case when s.intake_bonus_every > 0 and s.intake_bonus_cents > 0 then s.intake_bonus_every - (e.accepted % s.intake_bonus_every) end))
  from s, e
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
               'payout_status', po.status, 'payout_requested_at', po.requested_at, 'paid_at', case when po.status = 'paid' then po.decided_at end,
               'bonus_cents', (select b.amount_cents from app.task_earnings b where b.intake_bonus_task_id = t.id and b.status <> 'cancelled'))
             from app.task_earnings e left join app.task_payouts po on po.id = e.payout_id where e.intake_task_id = t.id),
    'ai', app.intake_ai_json(t, p_admin))
  || case when p_admin then jsonb_build_object(
       'contributor', (select jsonb_build_object('id', p.id, 'name', p.full_name, 'email', p.email) from app.profiles p where p.id = t.contributor_id),
       'manifest', (select x.manifest from app.intake_bundles x where x.task_id = t.id and x.version = t.version),
       'versions', (select coalesce(jsonb_agg(jsonb_build_object('version', x.version, 'size', x.size, 'sha256', x.sha256, 'at', x.created_at) order by x.version), '[]')
                    from app.intake_bundles x where x.task_id = t.id)) else '{}'::jsonb end
$$;

-- the inbox: what Task intake paid counts the bonuses too
create or replace function app.admin_intake() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see this'; end if;
  return jsonb_build_object('rule', app.intake_rule(),
    'counts', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from app.intake_tasks group by status) x),
    'paid_month_cents', (select coalesce(sum(e.amount_cents), 0) from app.task_earnings e where (e.intake_task_id is not null or e.intake_bonus_task_id is not null) and e.status <> 'cancelled' and e.earned_at >= date_trunc('month', now())),
    'paid_total_cents', (select coalesce(sum(e.amount_cents), 0) from app.task_earnings e where (e.intake_task_id is not null or e.intake_bonus_task_id is not null) and e.status <> 'cancelled'),
    'bonus_total_cents', (select coalesce(sum(e.amount_cents), 0) from app.task_earnings e where e.intake_bonus_task_id is not null and e.status <> 'cancelled'),
    'ai', jsonb_build_object('on', (select intake_ai_on from app.task_settings where id), 'cap_cents', (select intake_ai_cap_cents from app.task_settings where id),
      'spent_month_cents', app.intake_ai_spent_cents(), 'waiting', (select count(*) from app.intake_tasks where ai_status in ('queued', 'running') and status = 'submitted')),
    'tasks', coalesce((select jsonb_agg(case when t.status in ('accepted', 'rejected') then app.intake_task_light(app.intake_task_json(t, true)) else app.intake_task_json(t, true) end order by
               case t.status when 'verified' then 0 when 'in_review' then 1 when 'submitted' then 2 when 'too_easy' then 3 when 'returned' then 4 when 'accepted' then 5 else 6 end, t.submitted_at)
             from app.intake_tasks t where t.status <> 'withdrawn'), '[]'::jsonb));
end $$;

-- the settings take the list of probe models and the bonus
create or replace function app.set_intake_settings(p jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
declare s app.task_settings; tr int; mp int; t uuid; doms text[]; models jsonb; m jsonb;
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
  if p ? 'models' then
    if jsonb_typeof(p -> 'models') <> 'array' or jsonb_array_length(p -> 'models') not between 1 and 6 then raise exception 'list 1 to 6 probe models'; end if;
    models := '[]'::jsonb;
    for m in select * from jsonb_array_elements(p -> 'models') loop
      if coalesce(m ->> 'model', '') !~ '^[a-z0-9][a-z0-9.-]{2,59}$' then raise exception 'name each probe model by its API id, for example gpt-6.3-astra'; end if;
      if coalesce(m ->> 'effort', '') not in ('high', 'xhigh', 'max') then raise exception 'the effort of a probe model is high, xhigh or max'; end if;
      if exists (select 1 from jsonb_array_elements(models) x where x ->> 'model' = m ->> 'model') then raise exception 'each probe model once'; end if;
      models := models || jsonb_build_array(jsonb_build_object('model', m ->> 'model', 'effort', m ->> 'effort', 'label', left(coalesce(nullif(btrim(m ->> 'label'), ''), m ->> 'model'), 40)));
    end loop;
  elsif p ? 'model' or p ? 'effort' then
    -- the 2.9.6 fields change the first probe model and keep the others
    m := s.intake_models -> 0;
    if p ? 'model' and coalesce(p ->> 'model', '') !~ '^[a-z0-9][a-z0-9.-]{2,59}$' then raise exception 'name the model as its API id, for example gpt-6.3-astra'; end if;
    if p ? 'effort' and coalesce(p ->> 'effort', '') not in ('high', 'xhigh', 'max') then raise exception 'the effort is high, xhigh or max'; end if;
    m := jsonb_build_object('model', coalesce(p ->> 'model', m ->> 'model'), 'effort', coalesce(p ->> 'effort', m ->> 'effort'),
      'label', case when p ? 'model' and p ->> 'model' <> m ->> 'model' then p ->> 'model' else m ->> 'label' end);
    if exists (select 1 from jsonb_array_elements(s.intake_models) with ordinality x(e, i) where i > 1 and e ->> 'model' = m ->> 'model') then
      raise exception 'each probe model once: % is already listed', m ->> 'model';
    end if;
    models := jsonb_set(s.intake_models, '{0}', m);
  end if;
  update app.task_settings set
    intake_on = coalesce((p ->> 'on')::boolean, intake_on),
    intake_pay_cents = coalesce((p ->> 'pay_cents')::int, intake_pay_cents),
    intake_models = coalesce(models, intake_models),
    intake_trials = tr, intake_max_passes = mp,
    intake_budget_minutes = coalesce((p ->> 'budget_minutes')::int, intake_budget_minutes),
    intake_waiting_max = coalesce((p ->> 'waiting_max')::int, intake_waiting_max),
    intake_domains = coalesce(doms, intake_domains),
    intake_ai_on = coalesce((p ->> 'ai_on')::boolean, intake_ai_on),
    intake_ai_cap_cents = coalesce((p ->> 'ai_cap_cents')::int, intake_ai_cap_cents),
    intake_bonus_cents = coalesce((p ->> 'bonus_cents')::int, intake_bonus_cents),
    intake_bonus_every = coalesce((p ->> 'bonus_every')::int, intake_bonus_every),
    updated_at = now()
  where id;
  update app.task_settings set intake_model = intake_models -> 0 ->> 'model', intake_effort = intake_models -> 0 ->> 'effort' where id;
  perform app.log('intake.settings', 'task_settings', 'intake', p);
  for t in select id from app.intake_tasks where status in ('submitted', 'in_review', 'verified', 'too_easy') loop perform app.intake_recompute(t); end loop;
  return app.intake_rule();
end $$;

-- a task sent from now on is under the 2.9.10 terms (intake-2026-12b: the pay it was offered, the bonus, any listed probe model);
-- the database's own refusal names every probe model
create or replace function app.submit_intake_task(p_id uuid, p_domain text, p_b64 text, p_sha text, p_manifest jsonb, p_summary jsonb, p_probe jsonb, p_checks jsonb, p_decl jsonb)
returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); s app.task_settings; t app.intake_tasks; d jsonb := coalesce(p_decl, '{}'::jsonb); data bytea; waiting int;
begin
  if me is null then raise exception 'sign in first'; end if;
  select * into s from app.task_settings where id;
  if not s.intake_on then raise exception 'Task intake is closed for now'; end if;
  if not (coalesce((d ->> 'original')::boolean, false) and coalesce((d ->> 'unpublished')::boolean, false) and coalesce((d ->> 'no_confidential')::boolean, false)
          and coalesce((d ->> 'sale')::boolean, false) and coalesce((d ->> 'no_author')::boolean, false) and coalesce((d ->> 'safe')::boolean, false)) then
    raise exception 'tick every declaration before you send the task';
  end if;
  if (d ->> 'ai_used') is null then raise exception 'say whether you used AI tools to build the task'; end if;
  if p_domain is null or not (p_domain = any(s.intake_domains)) then
    raise exception 'Cupel takes tasks in these domains for now: %', array_to_string(s.intake_domains, ', ');
  end if;
  if not app.intake_probe_ok(p_probe) then
    raise exception 'the difficulty probe must show % at least % minutes per trial, at least % trials and at most % passes',
      (select string_agg((m ->> 'model') || ' at ' || (m ->> 'effort') || ' effort', ' or ') || ',' from jsonb_array_elements(s.intake_models) m),
      s.intake_budget_minutes, s.intake_trials, s.intake_max_passes;
  end if;
  if coalesce(p_sha, '') !~ '^[0-9a-f]{64}$' then raise exception 'the bundle''s checksum is missing'; end if;
  data := decode(p_b64, 'base64');
  if length(data) > 4194304 then raise exception 'the task is larger than 4 MB'; end if;
  if p_id is not null then
    select * into t from app.intake_tasks where id = p_id for update;
    if t.id is null or t.contributor_id <> me then raise exception 'task not found'; end if;
    if t.status not in ('returned', 'too_easy') then raise exception 'a new version can be sent only when the task was returned or found too easy (it is %)', replace(t.status, '_', ' '); end if;
  end if;
  select count(*) into waiting from app.intake_tasks where contributor_id = me and status in ('submitted', 'in_review', 'verified', 'too_easy') and id is distinct from p_id;
  if waiting >= s.intake_waiting_max then raise exception 'you already have % task(s) waiting for Cupel; send this one when a result is in', waiting; end if;
  if exists (select 1 from app.intake_bundles b join app.intake_tasks x on x.id = b.task_id where b.sha256 = p_sha and x.status <> 'withdrawn') then
    raise exception 'this exact zip was sent before: change the task, then send it';
  end if;
  d := d || jsonb_build_object('terms', 'intake-2026-12b', 'pay_cents', s.intake_pay_cents, 'at', now());
  if t.id is null then
    insert into app.intake_tasks(contributor_id, domain, summary, probe, checks, declarations)
    values (me, p_domain, coalesce(p_summary, '{}'::jsonb), p_probe, coalesce(p_checks, '[]'::jsonb), d) returning * into t;
  else
    update app.intake_tasks set version = version + 1, domain = p_domain, summary = coalesce(p_summary, '{}'::jsonb), probe = p_probe, checks = coalesce(p_checks, '[]'::jsonb), declarations = d,
      status = 'submitted', reviewing = false, verified_at = null, submitted_at = now(), updated_at = now()
    where id = t.id returning * into t;
  end if;
  insert into app.intake_bundles(task_id, version, sha256, size, data, manifest) values (t.id, t.version, p_sha, length(data), data, coalesce(p_manifest, '[]'::jsonb));
  perform app.log('intake.submit', 'intake_task', t.id::text, jsonb_build_object('code', t.code, 'version', t.version, 'domain', p_domain, 'sha256', p_sha, 'probe', p_probe));
  return app.intake_task_json(t, false);
end $$;

revoke execute on function app.intake_bonus_trg(), app.intake_model_ok(text, text) from public;

