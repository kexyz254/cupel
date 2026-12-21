-- Cupel 2.9.6: Task intake. A panel of its own, apart from Frontier tasks, where Cupel's contributors send finished agent tasks in the
-- Harbor layout: the task only. No author details and no metadata: Cupel owns an accepted task, adds those itself and submits it under
-- its own name. Each task carries the contributor's difficulty probe (authoring/difficulty_probe.json): by default GPT-6.3 Astra at xhigh
-- effort, at least 4 hours per trial, solved it in at most 3 of 8 trials. The API checks the bundle and the probe on upload and refuses
-- anything outside the rule; this file checks the probe's figures again. Cupel marks a task in review, can record its own probe trials
-- (too many passes make the task too easy; enough failures verify it), and accepts or rejects it. Acceptance pays a flat fee ($75 by
-- default) as an ordinary earning, paid through the same payout requests as other expert work: the fee offered when the task was sent.
-- 2.9.6 also repairs the evidence-link check of frontier trials: PostgreSQL allows at most 255 repeats in a pattern, so \S{4,490} failed.
-- Bundles are read only by their contributor and by Cupel. The bundle's own file name is not kept (it may carry a name): downloads are
-- named by the task's code.

-- ---------- settings ----------
alter table app.task_settings add column if not exists intake_on boolean not null default true;
alter table app.task_settings add column if not exists intake_pay_cents int not null default 7500 check (intake_pay_cents between 0 and 1000000);
alter table app.task_settings add column if not exists intake_model text not null default 'gpt-6.3-astra' check (intake_model ~ '^[a-z0-9][a-z0-9.-]{2,59}$');
alter table app.task_settings add column if not exists intake_effort text not null default 'xhigh' check (intake_effort in ('high', 'xhigh', 'max'));
alter table app.task_settings add column if not exists intake_trials int not null default 8 check (intake_trials between 1 and 20);
alter table app.task_settings add column if not exists intake_max_passes int not null default 3 check (intake_max_passes between 0 and 19);
alter table app.task_settings add column if not exists intake_budget_minutes int not null default 240 check (intake_budget_minutes between 10 and 1440);
alter table app.task_settings add column if not exists intake_waiting_max int not null default 3 check (intake_waiting_max between 1 and 20);
alter table app.task_settings drop constraint if exists task_settings_intake_band;
alter table app.task_settings add constraint task_settings_intake_band check (intake_max_passes < intake_trials);

-- ---------- the tasks contributors send ----------
create sequence if not exists app.intake_task_seq start 1;
create table if not exists app.intake_tasks (
  id uuid primary key default gen_random_uuid(),
  code text not null unique default ('TI-' || lpad(nextval('app.intake_task_seq')::text, 4, '0')),
  contributor_id uuid not null references app.profiles(id),
  status text not null default 'submitted' check (status in ('submitted', 'in_review', 'verified', 'too_easy', 'returned', 'rejected', 'accepted', 'withdrawn')),
  version int not null default 1,
  summary jsonb not null default '{}',     -- what the check read from the bundle: the task's name, the start of instruction.md, timeouts, size
  probe jsonb not null default '{}',       -- the contributor's difficulty probe, as checked on upload: counts, and each attempt with its log's excerpt
  checks jsonb not null default '[]',      -- the check's notes on the current version
  declarations jsonb not null default '{}',
  reviewing boolean not null default false,  -- Cupel marked it in review
  verified_at timestamptz,                    -- when Cupel's own probe put it in the band
  admin_note text not null default '' check (length(admin_note) <= 2000),
  pay_cents int check (pay_cents is null or pay_cents >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  submitted_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references app.profiles(id),
  accepted_at timestamptz
);
create index if not exists intake_tasks_contributor on app.intake_tasks(contributor_id);
create index if not exists intake_tasks_open on app.intake_tasks(submitted_at) where status in ('submitted', 'in_review', 'verified', 'too_easy');

-- every version a contributor sends is kept: what was verified is what Cupel submits
create table if not exists app.intake_bundles (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references app.intake_tasks(id) on delete cascade,
  version int not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size int not null check (size between 22 and 4194304),
  data bytea not null,
  manifest jsonb not null default '[]',
  created_at timestamptz not null default now(),
  unique (task_id, version)
);
create index if not exists intake_bundles_sha on app.intake_bundles(sha256);

-- Cupel's own probe trials: one row per attempt on one version
create table if not exists app.intake_trials (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references app.intake_tasks(id) on delete cascade,
  version int not null,
  model text not null check (model ~ '^[a-z0-9][a-z0-9.-]{2,59}$'),
  effort text not null check (effort in ('high', 'xhigh', 'max')),
  budget_minutes int not null check (budget_minutes between 1 and 1440),
  agent text not null default '' check (length(agent) <= 80),
  outcome text not null check (outcome in ('pass', 'fail', 'refused', 'error')),
  cost_cents int not null default 0 check (cost_cents between 0 and 1000000),
  minutes numeric(7, 1) check (minutes is null or minutes between 0 and 100000),
  note text not null default '' check (length(note) <= 1000),
  evidence_url text not null default '' check (evidence_url = '' or (evidence_url ~ '^https://\S+$' and length(evidence_url) between 12 and 500)),
  created_by uuid references app.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists intake_trials_task on app.intake_trials(task_id, version);

-- the frontier trials' evidence link: the same check without the over-long repeat count
alter table app.frontier_trials drop constraint if exists frontier_trials_evidence_url_check;
alter table app.frontier_trials add constraint frontier_trials_evidence_url_check check (evidence_url = '' or (evidence_url ~ '^https://\S+$' and length(evidence_url) between 12 and 500));

-- the flat fee is an ordinary earning, paid through the same payout requests as other expert work
alter table app.task_earnings add column if not exists intake_task_id uuid unique references app.intake_tasks(id);
alter table app.task_earnings drop constraint if exists task_earnings_source;
alter table app.task_earnings add constraint task_earnings_source check (claim_id is not null or frontier_item_id is not null or intake_task_id is not null);

alter table app.intake_tasks enable row level security;
alter table app.intake_bundles enable row level security;
alter table app.intake_trials enable row level security;
revoke all on app.intake_tasks, app.intake_bundles, app.intake_trials from public, anon, authenticated;
grant all on app.intake_tasks, app.intake_bundles, app.intake_trials to service_role;
revoke all on sequence app.intake_task_seq from public, anon, authenticated;

-- ---------- the rule (public: it is the offer) ----------
create or replace function app.intake_rule() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('on', intake_on, 'pay_cents', intake_pay_cents, 'model', intake_model, 'effort', intake_effort, 'trials', intake_trials,
    'max_passes', intake_max_passes, 'budget_minutes', intake_budget_minutes, 'waiting_max', intake_waiting_max)
  from app.task_settings where id
$$;

-- whether a probe, as the API read it from the bundle, meets the rule
create or replace function app.intake_probe_ok(p jsonb) returns boolean language sql stable security definer set search_path = app as $$
  select coalesce(p ->> 'model' = s.intake_model and p ->> 'effort' = s.intake_effort
    and coalesce(p ->> 'budget_minutes', '') ~ '^\d{1,5}(\.\d+)?$' and (p ->> 'budget_minutes')::numeric >= s.intake_budget_minutes
    and coalesce(p ->> 'trials', '') ~ '^\d{1,4}$' and (p ->> 'trials')::int >= s.intake_trials
    and coalesce(p ->> 'passes', '') ~ '^\d{1,4}$' and (p ->> 'passes')::int <= s.intake_max_passes, false)
  from app.task_settings s where s.id
$$;

-- Cupel's probe on the current version. Only trials by the rule's model, at its effort, with at least its budget count; refusals and
-- errors say nothing about difficulty. Too easy: more passes than allowed. In the band: enough failures that the rule holds whatever
-- the remaining trials do (with 8 trials and at most 3 passes, 5 failures).
create or replace function app.intake_verdict(p_task uuid) returns jsonb language sql stable security definer set search_path = app as $$
  with s as (select * from app.task_settings where id),
       t as (select * from app.intake_tasks where id = p_task),
       r as (select count(*) filter (where x.outcome = 'pass')::int as passes, count(*) filter (where x.outcome = 'fail')::int as fails
               from app.intake_trials x, s, t
              where x.task_id = t.id and x.version = t.version and x.model = s.intake_model and x.effort = s.intake_effort and x.budget_minutes >= s.intake_budget_minutes)
  select jsonb_build_object('model', s.intake_model, 'effort', s.intake_effort, 'budget_minutes', s.intake_budget_minutes, 'trials', s.intake_trials,
    'max_passes', s.intake_max_passes, 'passes', r.passes, 'fails', r.fails, 'fails_needed', s.intake_trials - s.intake_max_passes,
    'result', case when r.passes > s.intake_max_passes then 'too_easy' when r.fails >= s.intake_trials - s.intake_max_passes then 'in_band' else 'open' end)
  from s, r
$$;

create or replace function app.intake_task_json(t app.intake_tasks, p_admin boolean) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('id', t.id, 'code', t.code, 'status', t.status, 'version', t.version, 'summary', t.summary, 'probe', t.probe, 'checks', t.checks,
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
    'paid', (select jsonb_build_object('amount_cents', e.amount_cents, 'status', e.status, 'in_payout', e.payout_id is not null) from app.task_earnings e where e.intake_task_id = t.id))
  || case when p_admin then jsonb_build_object(
       'contributor', (select jsonb_build_object('id', p.id, 'name', p.full_name, 'email', p.email) from app.profiles p where p.id = t.contributor_id),
       'manifest', (select x.manifest from app.intake_bundles x where x.task_id = t.id and x.version = t.version),
       'versions', (select coalesce(jsonb_agg(jsonb_build_object('version', x.version, 'size', x.size, 'sha256', x.sha256, 'at', x.created_at) order by x.version), '[]')
                    from app.intake_bundles x where x.task_id = t.id)) else '{}'::jsonb end
$$;

-- a decided task in the inbox, without the long texts (the instructions and the logs' excerpts): the panel loads them on demand,
-- so the inbox stays small however many tasks it holds
create or replace function app.intake_task_light(j jsonb) returns jsonb language sql immutable as $$
  select j || jsonb_build_object('summary', coalesce(j -> 'summary', '{}'::jsonb) - 'instruction',
    'probe', coalesce(j -> 'probe', '{}'::jsonb) || jsonb_build_object('attempts',
      (select coalesce(jsonb_agg(a - 'excerpt' order by n), '[]'::jsonb) from jsonb_array_elements(coalesce(j #> '{probe,attempts}', '[]'::jsonb)) with ordinality x(a, n))))
$$;

-- a task waiting for Cupel follows Cupel's probe: too easy, verified (in the band), or still open: in review if Cupel marked it so
create or replace function app.intake_recompute(p_task uuid) returns text language plpgsql security definer set search_path = app as $$
declare t app.intake_tasks; v jsonb; nxt text;
begin
  select * into t from app.intake_tasks where id = p_task for update;
  if t.id is null or t.status not in ('submitted', 'in_review', 'verified', 'too_easy') then return coalesce(t.status, 'missing'); end if;
  v := app.intake_verdict(p_task);
  nxt := case v ->> 'result' when 'too_easy' then 'too_easy' when 'in_band' then 'verified' else case when t.reviewing then 'in_review' else 'submitted' end end;
  if nxt is distinct from t.status then
    update app.intake_tasks set status = nxt, updated_at = now(), verified_at = case when nxt = 'verified' then coalesce(verified_at, now()) else null end where id = p_task;
  end if;
  return nxt;
end $$;

-- ---------- the contributor's side ----------
create or replace function app.my_intake() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('rule', app.intake_rule(),
    'tasks', coalesce((select jsonb_agg(app.intake_task_json(t, false) order by t.created_at desc) from app.intake_tasks t where t.contributor_id = app.uid() and t.status <> 'withdrawn'), '[]'),
    'earned_cents', (select coalesce(sum(e.amount_cents), 0) from app.task_earnings e join app.intake_tasks t on t.id = e.intake_task_id where t.contributor_id = app.uid()))
$$;

-- send a task: a new one, or a new version of one that was returned or found too easy. The API checked the bundle and read the probe.
create or replace function app.submit_intake_task(p_id uuid, p_b64 text, p_sha text, p_manifest jsonb, p_summary jsonb, p_probe jsonb, p_checks jsonb, p_decl jsonb)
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
  if not app.intake_probe_ok(p_probe) then
    raise exception 'the difficulty probe must show % at % effort, at least % minutes per trial, at least % trials and at most % passes',
      s.intake_model, s.intake_effort, s.intake_budget_minutes, s.intake_trials, s.intake_max_passes;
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
  d := d || jsonb_build_object('terms', 'intake-2026-12a', 'pay_cents', s.intake_pay_cents, 'at', now());
  if t.id is null then
    insert into app.intake_tasks(contributor_id, summary, probe, checks, declarations)
    values (me, coalesce(p_summary, '{}'::jsonb), p_probe, coalesce(p_checks, '[]'::jsonb), d) returning * into t;
  else
    update app.intake_tasks set version = version + 1, summary = coalesce(p_summary, '{}'::jsonb), probe = p_probe, checks = coalesce(p_checks, '[]'::jsonb), declarations = d,
      status = 'submitted', reviewing = false, verified_at = null, submitted_at = now(), updated_at = now()
    where id = t.id returning * into t;
  end if;
  insert into app.intake_bundles(task_id, version, sha256, size, data, manifest) values (t.id, t.version, p_sha, length(data), data, coalesce(p_manifest, '[]'::jsonb));
  perform app.log('intake.submit', 'intake_task', t.id::text, jsonb_build_object('code', t.code, 'version', t.version, 'sha256', p_sha, 'probe', p_probe));
  return app.intake_task_json(t, false);
end $$;

-- a bundle for download: its contributor, or Cupel. Named by the task's code.
create or replace function app.intake_bundle(p_id uuid, p_version int) returns jsonb language plpgsql stable security definer set search_path = app as $$
declare t app.intake_tasks; x app.intake_bundles;
begin
  select * into t from app.intake_tasks where id = p_id;
  if t.id is null or (t.contributor_id is distinct from app.uid() and not app.is_admin()) then raise exception 'task not found'; end if;
  select * into x from app.intake_bundles where task_id = p_id and version = coalesce(p_version, t.version);
  if x.id is null then raise exception 'that version was not found'; end if;
  return jsonb_build_object('file_name', t.code || '-v' || x.version || '.zip', 'version', x.version, 'sha256', x.sha256, 'data_b64', encode(x.data, 'base64'));
end $$;

create or replace function app.withdraw_intake_task(p_id uuid) returns void language plpgsql security definer set search_path = app as $$
declare t app.intake_tasks;
begin
  select * into t from app.intake_tasks where id = p_id for update;
  if t.id is null or t.contributor_id is distinct from app.uid() then raise exception 'task not found'; end if;
  if t.status not in ('submitted', 'in_review', 'verified', 'too_easy', 'returned') then raise exception 'this task cannot be withdrawn now (it is %)', replace(t.status, '_', ' '); end if;
  update app.intake_tasks set status = 'withdrawn', updated_at = now() where id = p_id;
  perform app.log('intake.withdraw', 'intake_task', p_id::text, jsonb_build_object('code', t.code));
end $$;

-- ---------- Cupel's side ----------
create or replace function app.admin_intake() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see this'; end if;
  return jsonb_build_object('rule', app.intake_rule(),
    'counts', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from app.intake_tasks group by status) x),
    'paid_month_cents', (select coalesce(sum(e.amount_cents), 0) from app.task_earnings e where e.intake_task_id is not null and e.earned_at >= date_trunc('month', now())),
    'paid_total_cents', (select coalesce(sum(e.amount_cents), 0) from app.task_earnings e where e.intake_task_id is not null),
    'tasks', coalesce((select jsonb_agg(case when t.status in ('accepted', 'rejected') then app.intake_task_light(app.intake_task_json(t, true)) else app.intake_task_json(t, true) end order by
               case t.status when 'verified' then 0 when 'in_review' then 1 when 'submitted' then 2 when 'too_easy' then 3 when 'returned' then 4 when 'accepted' then 5 else 6 end, t.submitted_at)
             from app.intake_tasks t where t.status <> 'withdrawn'), '[]'::jsonb));
end $$;

-- record Cupel's probe trials on the current version (counts by outcome); the status follows the probe
create or replace function app.record_intake_trials(p_task uuid, p jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
declare t app.intake_tasks; n int; k text; total int := 0; cost int; per int;
begin
  if not app.is_admin() then raise exception 'only an administrator can record trials'; end if;
  select * into t from app.intake_tasks where id = p_task for update;
  if t.id is null then raise exception 'task not found'; end if;
  if t.status not in ('submitted', 'in_review', 'verified', 'too_easy') then raise exception 'trials are recorded while a task waits for Cupel (this task is %)', replace(t.status, '_', ' '); end if;
  if coalesce(p ->> 'model', '') !~ '^[a-z0-9][a-z0-9.-]{2,59}$' then raise exception 'name the model as its API id, for example gpt-6.3-astra'; end if;
  if coalesce(p ->> 'effort', '') not in ('high', 'xhigh', 'max') then raise exception 'the effort is high, xhigh or max'; end if;
  if coalesce(p ->> 'budget_minutes', '') !~ '^\d{1,4}$' or (p ->> 'budget_minutes')::int not between 1 and 1440 then raise exception 'give the time budget per trial in minutes (1 to 1440)'; end if;
  foreach k in array array['pass', 'fail', 'refused', 'error'] loop
    n := coalesce((p ->> k)::int, 0);
    if n < 0 then raise exception 'counts cannot be negative'; end if;
    total := total + n;
  end loop;
  if total < 1 or total > 50 then raise exception 'record 1 to 50 trials at a time'; end if;
  cost := greatest(coalesce((p ->> 'cost_cents')::int, 0), 0); per := cost / total;
  foreach k in array array['pass', 'fail', 'refused', 'error'] loop
    n := coalesce((p ->> k)::int, 0);
    insert into app.intake_trials(task_id, version, model, effort, budget_minutes, agent, outcome, cost_cents, minutes, note, evidence_url, created_by)
    select p_task, t.version, p ->> 'model', p ->> 'effort', (p ->> 'budget_minutes')::int, left(coalesce(p ->> 'agent', ''), 80), k, per,
           nullif(p ->> 'minutes', '')::numeric, left(coalesce(p ->> 'note', ''), 1000), coalesce(nullif(p ->> 'evidence_url', ''), ''), app.uid()
    from generate_series(1, n);
  end loop;
  perform app.log('intake.trials', 'intake_task', p_task::text, jsonb_build_object('code', t.code, 'version', t.version, 'model', p ->> 'model', 'effort', p ->> 'effort',
    'budget_minutes', p ->> 'budget_minutes', 'pass', p ->> 'pass', 'fail', p ->> 'fail', 'refused', p ->> 'refused', 'error', p ->> 'error'));
  perform app.intake_recompute(p_task);
  select * into t from app.intake_tasks where id = p_task;
  return app.intake_task_json(t, true);
end $$;

create or replace function app.remove_intake_trial(p_trial uuid) returns jsonb language plpgsql security definer set search_path = app as $$
declare r app.intake_trials; t app.intake_tasks;
begin
  if not app.is_admin() then raise exception 'only an administrator can remove a trial'; end if;
  select * into r from app.intake_trials where id = p_trial;
  if r.id is null then raise exception 'trial not found'; end if;
  select * into t from app.intake_tasks where id = r.task_id;
  if t.status = 'accepted' then raise exception 'the task is accepted; its trials stay as they are'; end if;
  delete from app.intake_trials where id = p_trial;
  perform app.log('intake.trial_removed', 'intake_task', r.task_id::text, jsonb_build_object('code', t.code, 'model', r.model, 'outcome', r.outcome, 'version', r.version));
  perform app.intake_recompute(r.task_id);
  select * into t from app.intake_tasks where id = r.task_id;
  return app.intake_task_json(t, true);
end $$;

-- mark in review: the contributor sees that Cupel is looking at the task
create or replace function app.review_intake_task(p_id uuid) returns jsonb language plpgsql security definer set search_path = app as $$
declare t app.intake_tasks;
begin
  if not app.is_admin() then raise exception 'only an administrator can review a task'; end if;
  select * into t from app.intake_tasks where id = p_id for update;
  if t.id is null then raise exception 'task not found'; end if;
  if t.status <> 'submitted' then raise exception 'only a new task can be marked in review (this task is %)', replace(t.status, '_', ' '); end if;
  update app.intake_tasks set reviewing = true, updated_at = now() where id = p_id;
  perform app.log('intake.in_review', 'intake_task', p_id::text, jsonb_build_object('code', t.code, 'version', t.version));
  perform app.intake_recompute(p_id);
  select * into t from app.intake_tasks where id = p_id;
  return app.intake_task_json(t, true);
end $$;

-- accept (Cupel verified it; the fee becomes the contributor's earning at once), return with a note (a new version may follow), or reject with a note.
-- A task Cupel's own probe found too easy cannot be accepted: remove a mistaken trial first.
create or replace function app.decide_intake_task(p_id uuid, p_decision text, p_note text) returns jsonb language plpgsql security definer set search_path = app as $$
declare t app.intake_tasks; s app.task_settings; pay int; nxt text;
begin
  if not app.is_admin() then raise exception 'only an administrator can decide'; end if;
  select * into s from app.task_settings where id;
  select * into t from app.intake_tasks where id = p_id for update;
  if t.id is null then raise exception 'task not found'; end if;
  if p_decision = 'accept' then
    if t.status = 'too_easy' then raise exception 'Cupel''s probe found this task too easy, so it cannot be accepted'; end if;
    if t.status not in ('submitted', 'in_review', 'verified') then raise exception 'this task cannot be accepted now (it is %)', replace(t.status, '_', ' '); end if;
    pay := coalesce((t.declarations ->> 'pay_cents')::int, s.intake_pay_cents);
    nxt := 'accepted';
  elsif p_decision in ('return', 'reject') then
    if t.status not in ('submitted', 'in_review', 'verified', 'too_easy') and not (p_decision = 'reject' and t.status = 'returned') then
      raise exception 'this task cannot be % now (it is %)', case p_decision when 'return' then 'returned' else 'rejected' end, replace(t.status, '_', ' ');
    end if;
    if length(btrim(coalesce(p_note, ''))) < 10 then raise exception 'tell the contributor why (at least 10 characters)'; end if;
    nxt := case p_decision when 'return' then 'returned' else 'rejected' end;
  else raise exception 'unknown decision';
  end if;
  update app.intake_tasks set status = nxt, admin_note = coalesce(nullif(left(btrim(coalesce(p_note, '')), 2000), ''), admin_note),
    pay_cents = case when nxt = 'accepted' then pay else pay_cents end, accepted_at = case when nxt = 'accepted' then now() else accepted_at end,
    decided_at = now(), decided_by = app.uid(), updated_at = now()
  where id = p_id returning * into t;
  if nxt = 'accepted' and pay > 0 then
    insert into app.task_earnings(worker_id, amount_cents, intake_task_id) values (t.contributor_id, pay, t.id);
  end if;
  perform app.log('intake.' || p_decision, 'intake_task', p_id::text, jsonb_build_object('code', t.code, 'version', t.version, 'pay_cents', case when nxt = 'accepted' then pay end,
    'note', left(coalesce(p_note, ''), 300)));
  return app.intake_task_json(t, true);
end $$;

create or replace function app.set_intake_settings(p jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
declare s app.task_settings; tr int; mp int; t uuid;
begin
  if not app.is_admin() then raise exception 'only an administrator can change this'; end if;
  select * into s from app.task_settings where id;
  tr := coalesce((p ->> 'trials')::int, s.intake_trials); mp := coalesce((p ->> 'max_passes')::int, s.intake_max_passes);
  if mp >= tr then raise exception 'the most passes allowed must be fewer than the trials in a probe'; end if;
  update app.task_settings set
    intake_on = coalesce((p ->> 'on')::boolean, intake_on),
    intake_pay_cents = coalesce((p ->> 'pay_cents')::int, intake_pay_cents),
    intake_model = coalesce(nullif(p ->> 'model', ''), intake_model),
    intake_effort = coalesce(nullif(p ->> 'effort', ''), intake_effort),
    intake_trials = tr, intake_max_passes = mp,
    intake_budget_minutes = coalesce((p ->> 'budget_minutes')::int, intake_budget_minutes),
    intake_waiting_max = coalesce((p ->> 'waiting_max')::int, intake_waiting_max),
    updated_at = now()
  where id;
  perform app.log('intake.settings', 'task_settings', 'intake', p);
  -- a changed rule can change where waiting tasks stand
  for t in select id from app.intake_tasks where status in ('submitted', 'in_review', 'verified', 'too_easy') loop perform app.intake_recompute(t); end loop;
  return app.intake_rule();
end $$;

revoke execute on function app.intake_rule(), app.intake_probe_ok(jsonb), app.intake_verdict(uuid), app.intake_task_json(app.intake_tasks, boolean), app.intake_task_light(jsonb), app.intake_recompute(uuid),
  app.my_intake(), app.submit_intake_task(uuid, text, text, jsonb, jsonb, jsonb, jsonb, jsonb), app.intake_bundle(uuid, int), app.withdraw_intake_task(uuid),
  app.admin_intake(), app.record_intake_trials(uuid, jsonb), app.remove_intake_trial(uuid), app.review_intake_task(uuid),
  app.decide_intake_task(uuid, text, text), app.set_intake_settings(jsonb) from public;
grant execute on function app.intake_rule() to anon, authenticated, service_role;
grant execute on function app.my_intake(), app.submit_intake_task(uuid, text, text, jsonb, jsonb, jsonb, jsonb, jsonb), app.intake_bundle(uuid, int),
  app.withdraw_intake_task(uuid), app.admin_intake(), app.record_intake_trials(uuid, jsonb), app.remove_intake_trial(uuid), app.review_intake_task(uuid),
  app.decide_intake_task(uuid, text, text), app.set_intake_settings(jsonb) to authenticated;
