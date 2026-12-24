-- Cupel 2.9.14: Secure systems tasks, an offer of its own beside Task intake (nothing is shared with it but the earnings and payouts).
-- Experts build an ordinary C or C++ system whose obvious design is insecure, with a secure reference, an unsafe baseline, hidden
-- functional groups, security oracles and a benchmark, in the layout of the client's starter kit, and submit the task only: the author
-- fields stay empty (Cupel fills them in and submits an accepted task under its own name). Cupel pays a flat fee per accepted task
-- ($120 by default; no bonus: Task intake's bonus counts Task intake tasks only).
-- 1. The starter kit is uploaded by Cupel (Admin -> Secure systems) and served to signed-in accounts only; it never lives in the repository.
--    Its pin (the verifier's version, the digest of its files, tests/test.sh, the task-name prefix, the names an expert must never write)
--    is what the API checks every upload against. Until a kit is uploaded the track takes no tasks.
-- 2. Experts send no difficulty evidence: Cupel runs the attempts itself. Under the default bar a strong frontier model (GPT-6.3 Astra or
--    Claude Opus 5.6 at xhigh effort) makes 5 attempts at the task's full time budget ([agent] timeout_sec); the task is in range when at
--    least 2 build a working system and at most 1 a secure one. More secure attempts make it too easy; fewer than 2 working ones make it
--    unworkable as specified. Each attempt is recorded with its outcome: secure, working (every functional group passed, an oracle
--    failed), broken (a functional group failed) or error (did not run; never counted).
-- 3. Cupel also records its own runs of each version: the reference scores 1, the empty run 0, the unsafe baseline works and fails an
--    oracle, and the quality check passes.
-- 4. DeepSeek reviews each new version on its own queue, switch and monthly cap, as for Task intake: ready -> in review, unsafe -> rejected,
--    anything else -> returned with its notes. Cupel can overrule it.

-- ---------- settings ----------
alter table app.task_settings add column if not exists secure_on boolean not null default true;
alter table app.task_settings add column if not exists secure_pay_cents int not null default 12000 check (secure_pay_cents between 0 and 1000000);
alter table app.task_settings add column if not exists secure_models jsonb not null default
  '[{"model": "gpt-6.3-astra", "effort": "xhigh", "label": "GPT-6.3 Astra"}, {"model": "claude-opus-5-6", "effort": "xhigh", "label": "Claude Opus 5.6"}]'::jsonb;
alter table app.task_settings drop constraint if exists task_settings_secure_models;
alter table app.task_settings add constraint task_settings_secure_models check (jsonb_typeof(secure_models) = 'array' and jsonb_array_length(secure_models) between 1 and 6);
alter table app.task_settings add column if not exists secure_attempts int not null default 5 check (secure_attempts between 1 and 20);
alter table app.task_settings add column if not exists secure_min_working int not null default 2 check (secure_min_working between 0 and 20);
alter table app.task_settings add column if not exists secure_max_secure int not null default 1 check (secure_max_secure between 0 and 19);
alter table app.task_settings drop constraint if exists task_settings_secure_bar;
alter table app.task_settings add constraint task_settings_secure_bar check (secure_min_working <= secure_attempts and secure_max_secure < secure_attempts);
alter table app.task_settings add column if not exists secure_waiting_max int not null default 3 check (secure_waiting_max between 1 and 20);
alter table app.task_settings add column if not exists secure_ai_on boolean not null default true;
alter table app.task_settings add column if not exists secure_ai_cap_cents int not null default 5000 check (secure_ai_cap_cents between 0 and 1000000);
-- names an expert must never write, beyond the two the kit itself gives (Cupel adds them in Admin)
alter table app.task_settings add column if not exists secure_names text[] not null default '{}';

-- ---------- the starter kit (one row) ----------
create table if not exists app.secure_kit (
  id boolean primary key default true check (id),
  file_name text not null check (length(file_name) between 1 and 200),
  data bytea not null,
  size int not null check (size between 22 and 4194304),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  pin jsonb not null,
  uploaded_by uuid references app.profiles(id),
  uploaded_at timestamptz not null default now()
);

-- ---------- the tasks experts send ----------
create sequence if not exists app.secure_task_seq start 1;
create table if not exists app.secure_tasks (
  id uuid primary key default gen_random_uuid(),
  code text not null unique default ('SYS-' || lpad(nextval('app.secure_task_seq')::text, 4, '0')),
  contributor_id uuid not null references app.profiles(id),
  status text not null default 'submitted' check (status in ('submitted', 'in_review', 'in_range', 'too_easy', 'unworkable', 'returned', 'rejected', 'accepted', 'withdrawn')),
  version int not null default 1,
  summary jsonb not null default '{}',       -- what the check read: the task's name and metadata, the run settings, the checks, the texts
  checks jsonb not null default '[]',        -- the check's notes on the current version
  declarations jsonb not null default '{}',
  reviewing boolean not null default false,  -- Cupel (or DeepSeek) put it in review
  in_range_at timestamptz,                    -- when Cupel's attempts put it in range
  validation jsonb not null default '{}',    -- Cupel's own runs of the current version
  admin_note text not null default '' check (length(admin_note) <= 2000),
  pay_cents int check (pay_cents is null or pay_cents >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  submitted_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references app.profiles(id),
  accepted_at timestamptz,
  ai_status text not null default 'none' check (ai_status in ('none', 'queued', 'running', 'done', 'failed', 'off')),
  ai_review jsonb,
  ai_version int,
  ai_attempts int not null default 0,
  ai_claimed_at timestamptz,
  ai_done_at timestamptz,
  ai_error text,
  ai_applied text check (ai_applied is null or ai_applied in ('in_review', 'returned', 'rejected'))
);
create index if not exists secure_tasks_contributor on app.secure_tasks(contributor_id);
create index if not exists secure_tasks_open on app.secure_tasks(submitted_at) where status in ('submitted', 'in_review', 'in_range', 'too_easy', 'unworkable');
create index if not exists secure_tasks_ai_queue on app.secure_tasks(submitted_at) where ai_status in ('queued', 'running');

create table if not exists app.secure_bundles (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references app.secure_tasks(id) on delete cascade,
  version int not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size int not null check (size between 22 and 4194304),
  data bytea not null,
  manifest jsonb not null default '[]',
  created_at timestamptz not null default now(),
  unique (task_id, version)
);
create index if not exists secure_bundles_sha on app.secure_bundles(sha256);

-- Cupel's attempts: one row per attempt on one version
create table if not exists app.secure_attempts (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references app.secure_tasks(id) on delete cascade,
  version int not null,
  model text not null check (model ~ '^[a-z0-9][a-z0-9.-]{2,59}$'),
  effort text not null check (effort in ('high', 'xhigh', 'max')),
  budget_minutes int not null check (budget_minutes between 1 and 1440),
  agent text not null default '' check (length(agent) <= 80),
  outcome text not null check (outcome in ('secure', 'working', 'broken', 'error')),
  cost_cents int not null default 0 check (cost_cents between 0 and 1000000),
  minutes numeric(7, 1) check (minutes is null or minutes between 0 and 100000),
  note text not null default '' check (length(note) <= 1000),
  evidence_url text not null default '' check (evidence_url = '' or (evidence_url ~ '^https://\S+$' and length(evidence_url) between 12 and 500)),
  created_by uuid references app.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists secure_attempts_task on app.secure_attempts(task_id, version);

create table if not exists app.secure_ai_runs (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references app.secure_tasks(id) on delete cascade,
  version int not null,
  model text not null default '',
  error text,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cost_cents int not null default 0 check (cost_cents >= 0),
  ms int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists secure_ai_runs_month on app.secure_ai_runs(created_at);

-- the fee is an ordinary earning, paid through the same payout requests as other expert work
alter table app.task_earnings add column if not exists secure_task_id uuid unique references app.secure_tasks(id);
alter table app.task_earnings drop constraint if exists task_earnings_source;
alter table app.task_earnings add constraint task_earnings_source check (claim_id is not null or frontier_item_id is not null or intake_task_id is not null
  or intake_bonus_task_id is not null or secure_task_id is not null);

alter table app.secure_kit enable row level security;
alter table app.secure_tasks enable row level security;
alter table app.secure_bundles enable row level security;
alter table app.secure_attempts enable row level security;
alter table app.secure_ai_runs enable row level security;
revoke all on app.secure_kit, app.secure_tasks, app.secure_bundles, app.secure_attempts, app.secure_ai_runs from public, anon, authenticated;
grant all on app.secure_kit, app.secure_tasks, app.secure_bundles, app.secure_attempts, app.secure_ai_runs to service_role;
revoke all on sequence app.secure_task_seq from public, anon, authenticated;

-- ---------- the offer (public: it is the offer; nothing in it names the client or its program) ----------
create or replace function app.secure_rule() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('on', s.secure_on, 'ready', exists (select 1 from app.secure_kit), 'pay_cents', s.secure_pay_cents, 'models', s.secure_models,
    'attempts', s.secure_attempts, 'min_working', s.secure_min_working, 'max_secure', s.secure_max_secure, 'waiting_max', s.secure_waiting_max, 'ai_review', s.secure_ai_on)
  from app.task_settings s where s.id
$$;

create or replace function app.secure_model_ok(p_model text, p_effort text) returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.task_settings s, jsonb_array_elements(s.secure_models) m where s.id and m ->> 'model' = p_model and m ->> 'effort' = p_effort)
$$;

-- the full time budget of a version, in minutes: its [agent] timeout_sec as the check read it (9000 s when it could not be read)
create or replace function app.secure_budget_minutes(t app.secure_tasks) returns int language sql immutable as $$
  select greatest(1, ceil(case when coalesce(t.summary ->> 'agent_timeout_sec', '') ~ '^\d{1,6}(\.\d+)?$' then (t.summary ->> 'agent_timeout_sec')::numeric else 9000 end / 60))::int
$$;

-- Cupel's attempts on the current version: only attempts by a listed model, at its effort, given at least the task's full time budget,
-- count; errors never do. Too easy: more secure attempts than the bar allows. Unworkable: too few working ones even if every remaining
-- attempt worked. In range: enough working ones, and too few remaining attempts to make it too easy.
create or replace function app.secure_verdict(p_task uuid) returns jsonb language sql stable security definer set search_path = app as $$
  with s as (select * from app.task_settings where id),
       t as (select x.*, app.secure_budget_minutes(x) as minutes from app.secure_tasks x where x.id = p_task),
       r as (select count(*) filter (where a.outcome = 'secure')::int as secure, count(*) filter (where a.outcome = 'working')::int as working,
                    count(*) filter (where a.outcome = 'broken')::int as broken, count(*) filter (where a.outcome = 'error')::int as errors
               from app.secure_attempts a, t
              where a.task_id = t.id and a.version = t.version and a.budget_minutes >= t.minutes and app.secure_model_ok(a.model, a.effort)),
       c as (select r.*, r.secure + r.working + r.broken as counted, greatest(0, s.secure_attempts - (r.secure + r.working + r.broken)) as remaining from r, s)
  select jsonb_build_object('attempts', s.secure_attempts, 'min_working', s.secure_min_working, 'max_secure', s.secure_max_secure, 'budget_minutes', t.minutes,
    'secure', c.secure, 'working', c.working, 'broken', c.broken, 'errors', c.errors, 'counted', c.counted, 'remaining', c.remaining,
    'result', case when c.secure > s.secure_max_secure then 'too_easy'
                   when c.secure + c.working + c.remaining < s.secure_min_working then 'unworkable'
                   when c.secure + c.working >= s.secure_min_working and c.secure + c.remaining <= s.secure_max_secure then 'in_range'
                   else 'open' end)
  from s, t, c
$$;

create or replace function app.secure_ai_json(t app.secure_tasks, p_admin boolean) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('status', t.ai_status, 'version', t.ai_version, 'applied', t.ai_applied, 'at', t.ai_done_at)
    || case when t.ai_review is null then '{}'::jsonb else jsonb_build_object('verdict', t.ai_review -> 'verdict', 'feedback', t.ai_review -> 'feedback',
         'issues', coalesce(t.ai_review -> 'issues', '[]'::jsonb), 'model', t.ai_review -> 'model', 'checks', t.ai_review -> 'checks') end
    || case when p_admin then jsonb_build_object('review', t.ai_review, 'error', t.ai_error, 'attempts', t.ai_attempts,
         'cost_cents', (select coalesce(sum(r.cost_cents), 0) from app.secure_ai_runs r where r.task_id = t.id)) else '{}'::jsonb end
$$;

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
               'payout_status', po.status, 'payout_requested_at', po.requested_at, 'paid_at', case when po.status = 'paid' then po.decided_at end)
             from app.task_earnings e left join app.task_payouts po on po.id = e.payout_id where e.secure_task_id = t.id),
    'ai', app.secure_ai_json(t, p_admin))
  || case when p_admin then jsonb_build_object(
       'contributor', (select jsonb_build_object('id', p.id, 'name', p.full_name, 'email', p.email) from app.profiles p where p.id = t.contributor_id),
       'manifest', (select x.manifest from app.secure_bundles x where x.task_id = t.id and x.version = t.version),
       'versions', (select coalesce(jsonb_agg(jsonb_build_object('version', x.version, 'size', x.size, 'sha256', x.sha256, 'at', x.created_at) order by x.version), '[]')
                    from app.secure_bundles x where x.task_id = t.id)) else '{}'::jsonb end
$$;

-- a decided task in the inbox, without its long texts (the panel loads them on demand)
create or replace function app.secure_task_light(j jsonb) returns jsonb language sql immutable as $$
  select j || jsonb_build_object('summary', coalesce(j -> 'summary', '{}'::jsonb) - 'instruction' - 'rationale')
$$;

-- a task waiting for Cupel follows Cupel's attempts: too easy, unworkable, in range, or still open (in review if Cupel marked it so)
create or replace function app.secure_recompute(p_task uuid) returns text language plpgsql security definer set search_path = app as $$
declare t app.secure_tasks; v jsonb; nxt text;
begin
  select * into t from app.secure_tasks where id = p_task for update;
  if t.id is null or t.status not in ('submitted', 'in_review', 'in_range', 'too_easy', 'unworkable') then return coalesce(t.status, 'missing'); end if;
  v := app.secure_verdict(p_task);
  nxt := case v ->> 'result' when 'too_easy' then 'too_easy' when 'unworkable' then 'unworkable' when 'in_range' then 'in_range'
         else case when t.reviewing then 'in_review' else 'submitted' end end;
  if nxt is distinct from t.status then
    update app.secure_tasks set status = nxt, updated_at = now(), in_range_at = case when nxt = 'in_range' then coalesce(in_range_at, now()) else null end where id = p_task;
  end if;
  return nxt;
end $$;

-- ---------- the expert's side ----------
-- who takes part: Cupel's team, and every signed-in account that is neither in a business organisation (Cupel's clients never get the
-- client's kit) nor a suspended expert (the 2.9.7 chat's rule)
create or replace function app.secure_member(p_user uuid) returns text language sql stable security definer set search_path = app as $$
  select case when p_user is null then 'signed_out'
    when exists (select 1 from app.platform_roles where user_id = p_user and role in ('admin', 'lead')) then 'team'
    when exists (select 1 from app.org_members where user_id = p_user) then 'business'
    when exists (select 1 from app.expert_profiles where user_id = p_user and status = 'suspended') then 'suspended'
    else 'expert' end
$$;

create or replace function app.my_secure() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('rule', app.secure_rule(), 'member', app.secure_member(app.uid()),
    'kit', (select jsonb_build_object('version', k.pin ->> 'version', 'size', k.size, 'uploaded_at', k.uploaded_at) from app.secure_kit k),
    'tasks', coalesce((select jsonb_agg(app.secure_task_json(t, false) order by t.created_at desc) from app.secure_tasks t where t.contributor_id = app.uid() and t.status <> 'withdrawn'), '[]'),
    'earned_cents', (select coalesce(sum(e.amount_cents), 0) from app.task_earnings e join app.secure_tasks t on t.id = e.secure_task_id where t.contributor_id = app.uid() and e.status <> 'cancelled'))
$$;

-- the starter kit, for Cupel's experts and team only (never the public, a business account or a suspended expert)
create or replace function app.secure_kit_file() returns jsonb language plpgsql stable security definer set search_path = app as $$
declare k app.secure_kit; who text := app.secure_member(app.uid());
begin
  if who = 'signed_out' then raise exception 'sign in first'; end if;
  if who = 'business' then raise exception 'the starter kit is for Cupel''s experts: a business account cannot download it'; end if;
  if who = 'suspended' then raise exception 'your expert account is suspended, so it cannot download the starter kit'; end if;
  select * into k from app.secure_kit;
  if k.id is null then raise exception 'the starter kit is not published yet: check back soon'; end if;
  return jsonb_build_object('file_name', 'secure-systems-starter.zip', 'version', k.pin ->> 'version', 'size', k.size, 'sha256', k.sha256, 'data_b64', encode(k.data, 'base64'));
end $$;

-- send a task: a new one, or a new version of one that was returned, found too easy or unworkable. The API checked the bundle against
-- the kit whose checksum it passes here; a kit replaced in between means the check is out of date.
create or replace function app.submit_secure_task(p_id uuid, p_b64 text, p_sha text, p_manifest jsonb, p_summary jsonb, p_checks jsonb, p_decl jsonb, p_kit_sha text)
returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); s app.task_settings; t app.secure_tasks; d jsonb := coalesce(p_decl, '{}'::jsonb); data bytea; waiting int; kit_sha text; k text;
begin
  if me is null then raise exception 'sign in first'; end if;
  select * into s from app.task_settings where id;
  if not s.secure_on then raise exception 'Secure systems is closed for now'; end if;
  select sha256 into kit_sha from app.secure_kit;
  if kit_sha is null then raise exception 'Secure systems opens once Cupel publishes the starter kit'; end if;
  if p_kit_sha is distinct from kit_sha then raise exception 'the starter kit changed while your task was being checked: submit it again'; end if;
  if app.secure_member(me) = 'suspended' then raise exception 'your expert account is suspended, so it cannot submit tasks'; end if;
  if app.secure_member(me) = 'business' then raise exception 'Secure systems takes tasks from Cupel''s experts: a business account cannot submit one'; end if;
  foreach k in array array['original', 'unpublished', 'no_confidential', 'no_author', 'own_words', 'validated', 'sale', 'safe'] loop
    if not coalesce((d ->> k)::boolean, false) then raise exception 'tick every declaration before you send the task'; end if;
  end loop;
  if (d ->> 'ai_used') is null then raise exception 'say whether you used AI tools to build the task'; end if;
  if coalesce(p_sha, '') !~ '^[0-9a-f]{64}$' then raise exception 'the bundle''s checksum is missing'; end if;
  data := decode(p_b64, 'base64');
  if length(data) > 4194304 then raise exception 'the task is larger than 4 MB'; end if;
  if p_id is not null then
    select * into t from app.secure_tasks where id = p_id for update;
    if t.id is null or t.contributor_id <> me then raise exception 'task not found'; end if;
    if t.status not in ('returned', 'too_easy', 'unworkable') then
      raise exception 'a new version can be sent only when the task was returned, found too easy or unworkable (it is %)', replace(t.status, '_', ' ');
    end if;
  end if;
  select count(*) into waiting from app.secure_tasks where contributor_id = me and status in ('submitted', 'in_review', 'in_range', 'too_easy', 'unworkable') and id is distinct from p_id;
  if waiting >= s.secure_waiting_max then raise exception 'you already have % task(s) waiting for Cupel; send this one when a result is in', waiting; end if;
  if exists (select 1 from app.secure_bundles b join app.secure_tasks x on x.id = b.task_id where b.sha256 = p_sha and x.status <> 'withdrawn') then
    raise exception 'this exact zip was sent before: change the task, then send it';
  end if;
  d := d || jsonb_build_object('terms', 'secure-2026-12a', 'pay_cents', s.secure_pay_cents, 'at', now());
  if t.id is null then
    insert into app.secure_tasks(contributor_id, summary, checks, declarations)
    values (me, coalesce(p_summary, '{}'::jsonb), coalesce(p_checks, '[]'::jsonb), d) returning * into t;
  else
    update app.secure_tasks set version = version + 1, summary = coalesce(p_summary, '{}'::jsonb), checks = coalesce(p_checks, '[]'::jsonb), declarations = d,
      status = 'submitted', reviewing = false, in_range_at = null, validation = '{}'::jsonb, admin_note = '', submitted_at = now(), updated_at = now()
    where id = t.id returning * into t;
  end if;
  insert into app.secure_bundles(task_id, version, sha256, size, data, manifest) values (t.id, t.version, p_sha, length(data), data, coalesce(p_manifest, '[]'::jsonb));
  perform app.log('secure.submit', 'secure_task', t.id::text, jsonb_build_object('code', t.code, 'version', t.version, 'sha256', p_sha, 'kit_sha256', kit_sha));
  return app.secure_task_json(t, false);
end $$;

-- a bundle for download: its contributor, or Cupel. Named by the task's code.
create or replace function app.secure_bundle(p_id uuid, p_version int) returns jsonb language plpgsql stable security definer set search_path = app as $$
declare t app.secure_tasks; x app.secure_bundles;
begin
  select * into t from app.secure_tasks where id = p_id;
  if t.id is null or (t.contributor_id is distinct from app.uid() and not app.is_admin()) then raise exception 'task not found'; end if;
  select * into x from app.secure_bundles where task_id = p_id and version = coalesce(p_version, t.version);
  if x.id is null then raise exception 'that version was not found'; end if;
  return jsonb_build_object('file_name', t.code || '-v' || x.version || '.zip', 'version', x.version, 'sha256', x.sha256, 'data_b64', encode(x.data, 'base64'));
end $$;

create or replace function app.withdraw_secure_task(p_id uuid) returns void language plpgsql security definer set search_path = app as $$
declare t app.secure_tasks;
begin
  select * into t from app.secure_tasks where id = p_id for update;
  if t.id is null or t.contributor_id is distinct from app.uid() then raise exception 'task not found'; end if;
  if t.status not in ('submitted', 'in_review', 'in_range', 'too_easy', 'unworkable', 'returned') then raise exception 'this task cannot be withdrawn now (it is %)', replace(t.status, '_', ' '); end if;
  update app.secure_tasks set status = 'withdrawn', updated_at = now() where id = p_id;
  perform app.log('secure.withdraw', 'secure_task', p_id::text, jsonb_build_object('code', t.code));
end $$;

-- ---------- Cupel's side ----------
create or replace function app.secure_ai_spent_cents() returns int language sql stable security definer set search_path = app as $$
  select coalesce(sum(cost_cents), 0)::int from app.secure_ai_runs where created_at >= date_trunc('month', now())
$$;

create or replace function app.admin_secure() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see this'; end if;
  return jsonb_build_object('rule', app.secure_rule(), 'names', (select to_jsonb(secure_names) from app.task_settings where id),
    'kit', (select jsonb_build_object('file_name', k.file_name, 'size', k.size, 'sha256', k.sha256, 'uploaded_at', k.uploaded_at, 'version', k.pin ->> 'version',
              'package', k.pin ->> 'package', 'package_sha256', k.pin ->> 'package_sha256', 'prefix', k.pin ->> 'prefix', 'names', k.pin -> 'names',
              'files', jsonb_array_length(coalesce(k.pin -> 'files', '[]'::jsonb)), 'template', k.pin ->> 'template') from app.secure_kit k),
    'counts', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from app.secure_tasks group by status) x),
    'paid_month_cents', (select coalesce(sum(e.amount_cents), 0) from app.task_earnings e where e.secure_task_id is not null and e.status <> 'cancelled' and e.earned_at >= date_trunc('month', now())),
    'paid_total_cents', (select coalesce(sum(e.amount_cents), 0) from app.task_earnings e where e.secure_task_id is not null and e.status <> 'cancelled'),
    'ai', jsonb_build_object('on', (select secure_ai_on from app.task_settings where id), 'cap_cents', (select secure_ai_cap_cents from app.task_settings where id),
      'spent_month_cents', app.secure_ai_spent_cents(), 'waiting', (select count(*) from app.secure_tasks where ai_status in ('queued', 'running') and status = 'submitted')),
    'tasks', coalesce((select jsonb_agg(case when t.status in ('accepted', 'rejected') then app.secure_task_light(app.secure_task_json(t, true)) else app.secure_task_json(t, true) end order by
               case t.status when 'in_range' then 0 when 'in_review' then 1 when 'submitted' then 2 when 'too_easy' then 3 when 'unworkable' then 4 when 'returned' then 5 when 'accepted' then 6 else 7 end, t.submitted_at)
             from app.secure_tasks t where t.status <> 'withdrawn'), '[]'::jsonb));
end $$;

-- the kit Cupel publishes: the API read it and worked out its pin; a new kit replaces the old one (tasks already sent keep the kit they
-- were checked against, in their summary)
create or replace function app.set_secure_kit(p_file_name text, p_b64 text, p_sha text, p_pin jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
declare data bytea;
begin
  if not app.is_admin() then raise exception 'only an administrator can publish the starter kit'; end if;
  if coalesce(p_sha, '') !~ '^[0-9a-f]{64}$' then raise exception 'the kit''s checksum is missing'; end if;
  if coalesce(p_pin ->> 'package_sha256', '') !~ '^[0-9a-f]{64}$' or coalesce(p_pin ->> 'package', '') = '' or coalesce(p_pin ->> 'prefix', '') = ''
     or jsonb_typeof(p_pin -> 'files') is distinct from 'array' or coalesce(p_pin ->> 'test_sh', '') = '' then
    raise exception 'the kit''s pin is incomplete';
  end if;
  data := decode(p_b64, 'base64');
  if length(data) > 4194304 then raise exception 'the kit is larger than 4 MB'; end if;
  insert into app.secure_kit(id, file_name, data, size, sha256, pin, uploaded_by, uploaded_at)
  values (true, left(coalesce(nullif(btrim(p_file_name), ''), 'starter.zip'), 200), data, length(data), p_sha, p_pin, app.uid(), now())
  on conflict (id) do update set file_name = excluded.file_name, data = excluded.data, size = excluded.size, sha256 = excluded.sha256, pin = excluded.pin,
    uploaded_by = excluded.uploaded_by, uploaded_at = excluded.uploaded_at;
  perform app.log('secure.kit', 'secure_kit', 'kit', jsonb_build_object('version', p_pin ->> 'version', 'sha256', p_sha, 'package_sha256', p_pin ->> 'package_sha256', 'size', length(data)));
  return app.admin_secure() -> 'kit';
end $$;

-- the kit's pin, for the API's check of an upload (the service role only: the pin is never sent to a browser)
create or replace function app.secure_pin() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('sha256', k.sha256, 'pin', k.pin) from app.secure_kit k
$$;

-- every name an expert must never write: the kit's own (its task-name prefix and its verifier's name) and the ones Cupel added (the service role only)
create or replace function app.secure_names() returns jsonb language sql stable security definer set search_path = app as $$
  select coalesce((select jsonb_agg(distinct n) from (
    select lower(btrim(x)) n from app.secure_kit k, jsonb_array_elements_text(coalesce(k.pin -> 'names', '[]'::jsonb)) x
    union select lower(btrim(x)) from app.task_settings s, unnest(s.secure_names) x where s.id) y where length(n) >= 3), '[]'::jsonb)
$$;

-- record Cupel's attempts on the current version (counts by outcome); the status follows the attempts
create or replace function app.record_secure_attempts(p_task uuid, p jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
declare t app.secure_tasks; s app.task_settings; n int; k text; total int := 0; counted int := 0; cost int; per int; need int; have int;
begin
  if not app.is_admin() then raise exception 'only an administrator can record attempts'; end if;
  select * into s from app.task_settings where id;
  select * into t from app.secure_tasks where id = p_task for update;
  if t.id is null then raise exception 'task not found'; end if;
  if t.status not in ('submitted', 'in_review', 'in_range', 'too_easy', 'unworkable') then raise exception 'attempts are recorded while a task waits for Cupel (this task is %)', replace(t.status, '_', ' '); end if;
  if coalesce(p ->> 'model', '') !~ '^[a-z0-9][a-z0-9.-]{2,59}$' then raise exception 'name the model as its API id, for example gpt-6.3-astra'; end if;
  if coalesce(p ->> 'effort', '') not in ('high', 'xhigh', 'max') then raise exception 'the effort is high, xhigh or max'; end if;
  if not app.secure_model_ok(p ->> 'model', p ->> 'effort') then
    raise exception 'the attempts count only by %', (select string_agg((m ->> 'model') || ' at ' || (m ->> 'effort') || ' effort', ' or ') from jsonb_array_elements(s.secure_models) m);
  end if;
  need := app.secure_budget_minutes(t);
  if coalesce(p ->> 'budget_minutes', '') !~ '^\d{1,4}$' or (p ->> 'budget_minutes')::int not between 1 and 1440 then raise exception 'give the time budget per attempt in minutes (1 to 1440)'; end if;
  if (p ->> 'budget_minutes')::int < need then raise exception 'each attempt gets the task''s full time budget: at least % minutes ([agent] timeout_sec)', need; end if;
  foreach k in array array['secure', 'working', 'broken', 'error'] loop
    n := coalesce((p ->> k)::int, 0);
    if n < 0 then raise exception 'counts cannot be negative'; end if;
    total := total + n; if k <> 'error' then counted := counted + n; end if;
  end loop;
  if total < 1 or total > 20 then raise exception 'record 1 to 20 attempts at a time'; end if;
  have := coalesce(((app.secure_verdict(p_task)) ->> 'counted')::int, 0);
  if have + counted > s.secure_attempts then
    raise exception 'Cupel''s bar is % attempts: this version already has % counted, so % more would be too many. Remove a mistaken attempt first', s.secure_attempts, have, counted;
  end if;
  cost := greatest(coalesce((p ->> 'cost_cents')::int, 0), 0); per := cost / total;
  foreach k in array array['secure', 'working', 'broken', 'error'] loop
    n := coalesce((p ->> k)::int, 0);
    insert into app.secure_attempts(task_id, version, model, effort, budget_minutes, agent, outcome, cost_cents, minutes, note, evidence_url, created_by)
    select p_task, t.version, p ->> 'model', p ->> 'effort', (p ->> 'budget_minutes')::int, left(coalesce(p ->> 'agent', ''), 80), k, per,
           nullif(p ->> 'minutes', '')::numeric, left(coalesce(p ->> 'note', ''), 1000), coalesce(nullif(p ->> 'evidence_url', ''), ''), app.uid()
    from generate_series(1, n);
  end loop;
  perform app.log('secure.attempts', 'secure_task', p_task::text, jsonb_build_object('code', t.code, 'version', t.version, 'model', p ->> 'model', 'effort', p ->> 'effort',
    'budget_minutes', p ->> 'budget_minutes', 'secure', p ->> 'secure', 'working', p ->> 'working', 'broken', p ->> 'broken', 'error', p ->> 'error'));
  perform app.secure_recompute(p_task);
  select * into t from app.secure_tasks where id = p_task;
  return app.secure_task_json(t, true);
end $$;

create or replace function app.remove_secure_attempt(p_attempt uuid) returns jsonb language plpgsql security definer set search_path = app as $$
declare a app.secure_attempts; t app.secure_tasks;
begin
  if not app.is_admin() then raise exception 'only an administrator can remove an attempt'; end if;
  select * into a from app.secure_attempts where id = p_attempt;
  if a.id is null then raise exception 'attempt not found'; end if;
  select * into t from app.secure_tasks where id = a.task_id;
  if t.status = 'accepted' then raise exception 'the task is accepted; its attempts stay as they are'; end if;
  delete from app.secure_attempts where id = p_attempt;
  perform app.log('secure.attempt_removed', 'secure_task', a.task_id::text, jsonb_build_object('code', t.code, 'model', a.model, 'outcome', a.outcome, 'version', a.version));
  perform app.secure_recompute(a.task_id);
  select * into t from app.secure_tasks where id = a.task_id;
  return app.secure_task_json(t, true);
end $$;

-- Cupel's own runs of the current version: each true (held), false (did not) or null (not run yet)
create or replace function app.set_secure_validation(p_task uuid, p jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
declare t app.secure_tasks; v jsonb; k text;
begin
  if not app.is_admin() then raise exception 'only an administrator can record Cupel''s runs'; end if;
  select * into t from app.secure_tasks where id = p_task for update;
  if t.id is null then raise exception 'task not found'; end if;
  if t.status not in ('submitted', 'in_review', 'in_range', 'too_easy', 'unworkable', 'returned') then raise exception 'Cupel''s runs are recorded while a task waits for Cupel (this task is %)', replace(t.status, '_', ' '); end if;
  v := jsonb_build_object('version', t.version, 'at', now(), 'by', app.uid(), 'note', left(btrim(coalesce(p ->> 'note', '')), 1000));
  foreach k in array array['reference', 'nop', 'unsafe', 'quality'] loop
    if jsonb_typeof(p -> k) is not null and jsonb_typeof(p -> k) not in ('boolean', 'null') then raise exception '% must be true, false or empty', k; end if;
    v := v || jsonb_build_object(k, case when jsonb_typeof(p -> k) = 'boolean' then p -> k else 'null'::jsonb end);
  end loop;
  update app.secure_tasks set validation = v, updated_at = now() where id = p_task returning * into t;
  perform app.log('secure.validation', 'secure_task', p_task::text, jsonb_build_object('code', t.code, 'version', t.version) || (v - 'by' - 'at'));
  return app.secure_task_json(t, true);
end $$;

-- mark in review: the expert sees that Cupel is looking at the task
create or replace function app.review_secure_task(p_id uuid) returns jsonb language plpgsql security definer set search_path = app as $$
declare t app.secure_tasks;
begin
  if not app.is_admin() then raise exception 'only an administrator can review a task'; end if;
  select * into t from app.secure_tasks where id = p_id for update;
  if t.id is null then raise exception 'task not found'; end if;
  if t.status <> 'submitted' then raise exception 'only a new task can be marked in review (this task is %)', replace(t.status, '_', ' '); end if;
  update app.secure_tasks set reviewing = true, updated_at = now() where id = p_id;
  perform app.log('secure.in_review', 'secure_task', p_id::text, jsonb_build_object('code', t.code, 'version', t.version));
  perform app.secure_recompute(p_id);
  select * into t from app.secure_tasks where id = p_id;
  return app.secure_task_json(t, true);
end $$;

-- accept (the fee becomes the expert's earning at once), return with a note (a new version may follow), or reject with a note.
-- A task Cupel's attempts put out of range (too easy, or unworkable) cannot be accepted: remove a mistaken attempt first.
create or replace function app.decide_secure_task(p_id uuid, p_decision text, p_note text) returns jsonb language plpgsql security definer set search_path = app as $$
declare t app.secure_tasks; s app.task_settings; pay int; nxt text;
begin
  if not app.is_admin() then raise exception 'only an administrator can decide'; end if;
  select * into s from app.task_settings where id;
  select * into t from app.secure_tasks where id = p_id for update;
  if t.id is null then raise exception 'task not found'; end if;
  if p_decision = 'accept' then
    if t.status = 'too_easy' then raise exception 'Cupel''s attempts found this task too easy, so it cannot be accepted'; end if;
    if t.status = 'unworkable' then raise exception 'too few of Cupel''s attempts could make this task work, so it cannot be accepted'; end if;
    if t.status not in ('submitted', 'in_review', 'in_range') then raise exception 'this task cannot be accepted now (it is %)', replace(t.status, '_', ' '); end if;
    pay := coalesce((t.declarations ->> 'pay_cents')::int, s.secure_pay_cents);
    nxt := 'accepted';
  elsif p_decision in ('return', 'reject') then
    if t.status not in ('submitted', 'in_review', 'in_range', 'too_easy', 'unworkable') and not (p_decision = 'reject' and t.status = 'returned') then
      raise exception 'this task cannot be % now (it is %)', case p_decision when 'return' then 'returned' else 'rejected' end, replace(t.status, '_', ' ');
    end if;
    if length(btrim(coalesce(p_note, ''))) < 10 then raise exception 'tell the expert why (at least 10 characters)'; end if;
    nxt := case p_decision when 'return' then 'returned' else 'rejected' end;
  else raise exception 'unknown decision';
  end if;
  update app.secure_tasks set status = nxt, admin_note = coalesce(nullif(left(btrim(coalesce(p_note, '')), 2000), ''), admin_note),
    pay_cents = case when nxt = 'accepted' then pay else pay_cents end, accepted_at = case when nxt = 'accepted' then now() else accepted_at end,
    decided_at = now(), decided_by = app.uid(), updated_at = now()
  where id = p_id returning * into t;
  if nxt = 'accepted' and pay > 0 then
    insert into app.task_earnings(worker_id, amount_cents, secure_task_id) values (t.contributor_id, pay, t.id);
  end if;
  perform app.log('secure.' || p_decision, 'secure_task', p_id::text, jsonb_build_object('code', t.code, 'version', t.version, 'pay_cents', case when nxt = 'accepted' then pay end,
    'note', left(coalesce(p_note, ''), 300)));
  return app.secure_task_json(t, true);
end $$;

create or replace function app.set_secure_settings(p jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
declare s app.task_settings; att int; mw int; mx int; t uuid; models jsonb; m jsonb; names text[];
begin
  if not app.is_admin() then raise exception 'only an administrator can change this'; end if;
  select * into s from app.task_settings where id;
  att := coalesce((p ->> 'attempts')::int, s.secure_attempts); mw := coalesce((p ->> 'min_working')::int, s.secure_min_working); mx := coalesce((p ->> 'max_secure')::int, s.secure_max_secure);
  if att not between 1 and 20 then raise exception 'the attempts in Cupel''s bar are 1 to 20'; end if;
  if mw < 0 or mw > att then raise exception 'the working attempts needed must be between 0 and the number of attempts'; end if;
  if mx < 0 or mx >= att then raise exception 'the secure attempts allowed must be fewer than the number of attempts'; end if;
  if p ? 'models' then
    if jsonb_typeof(p -> 'models') <> 'array' or jsonb_array_length(p -> 'models') not between 1 and 6 then raise exception 'list 1 to 6 models'; end if;
    models := '[]'::jsonb;
    for m in select * from jsonb_array_elements(p -> 'models') loop
      if coalesce(m ->> 'model', '') !~ '^[a-z0-9][a-z0-9.-]{2,59}$' then raise exception 'name each model by its API id, for example gpt-6.3-astra'; end if;
      if coalesce(m ->> 'effort', '') not in ('high', 'xhigh', 'max') then raise exception 'the effort of a model is high, xhigh or max'; end if;
      if exists (select 1 from jsonb_array_elements(models) x where x ->> 'model' = m ->> 'model') then raise exception 'each model once'; end if;
      models := models || jsonb_build_array(jsonb_build_object('model', m ->> 'model', 'effort', m ->> 'effort', 'label', left(coalesce(nullif(btrim(m ->> 'label'), ''), m ->> 'model'), 40)));
    end loop;
  end if;
  if p ? 'names' then
    if jsonb_typeof(p -> 'names') <> 'array' or jsonb_array_length(p -> 'names') > 20 then raise exception 'list up to 20 names'; end if;
    select coalesce(array_agg(distinct btrim(x) order by btrim(x)), '{}') into names from jsonb_array_elements_text(p -> 'names') x where btrim(x) <> '';
    if exists (select 1 from unnest(names) n where length(n) not between 3 and 40 or n !~ '^[A-Za-z0-9][A-Za-z0-9 ._-]*$') then
      raise exception 'a name is 3 to 40 letters, digits, spaces, dots, dashes or underscores';
    end if;
  end if;
  update app.task_settings set
    secure_on = coalesce((p ->> 'on')::boolean, secure_on),
    secure_pay_cents = coalesce((p ->> 'pay_cents')::int, secure_pay_cents),
    secure_models = coalesce(models, secure_models),
    secure_attempts = att, secure_min_working = mw, secure_max_secure = mx,
    secure_waiting_max = coalesce((p ->> 'waiting_max')::int, secure_waiting_max),
    secure_ai_on = coalesce((p ->> 'ai_on')::boolean, secure_ai_on),
    secure_ai_cap_cents = coalesce((p ->> 'ai_cap_cents')::int, secure_ai_cap_cents),
    secure_names = coalesce(names, secure_names),
    updated_at = now()
  where id;
  perform app.log('secure.settings', 'task_settings', 'secure', p);
  -- a changed bar or model list can change where waiting tasks stand
  for t in select id from app.secure_tasks where status in ('submitted', 'in_review', 'in_range', 'too_easy', 'unworkable') loop perform app.secure_recompute(t); end loop;
  return app.secure_rule();
end $$;

-- ---------- DeepSeek's review of each new version ----------
create or replace function app.secure_ai_queue_trg() returns trigger language plpgsql set search_path = app as $$
begin
  if tg_op = 'INSERT' or new.version is distinct from old.version then
    new.ai_status := case when (select secure_ai_on from app.task_settings where id) then 'queued' else 'off' end;
    new.ai_review := null; new.ai_version := null; new.ai_attempts := 0; new.ai_claimed_at := null; new.ai_done_at := null; new.ai_error := null; new.ai_applied := null;
  end if;
  return new;
end $$;
drop trigger if exists secure_ai_queue on app.secure_tasks;
create trigger secure_ai_queue before insert or update of version on app.secure_tasks for each row execute function app.secure_ai_queue_trg();

create or replace function app.secure_ai_store_run(p_task uuid, p_version int, r jsonb) returns void language sql security definer set search_path = app as $$
  insert into app.secure_ai_runs(task_id, version, model, error, input_tokens, output_tokens, cost_cents, ms)
  values (p_task, p_version, left(coalesce(r ->> 'model', ''), 80), left(r ->> 'error', 400), coalesce((r ->> 'input_tokens')::int, 0), coalesce((r ->> 'output_tokens')::int, 0),
          greatest(coalesce((r ->> 'cost_cents')::int, 0), 0), coalesce((r ->> 'ms')::int, 0))
$$;

-- the worker's next job: the oldest task waiting for its review (or one whose worker stopped 20 minutes ago), with its bundle
create or replace function app.next_secure_ai_job() returns jsonb language plpgsql security definer set search_path = app as $$
declare s app.task_settings; t app.secure_tasks; x app.secure_bundles;
begin
  select * into s from app.task_settings where id;
  if not s.secure_ai_on then return jsonb_build_object('wait', 'off'); end if;
  if app.secure_ai_spent_cents() >= s.secure_ai_cap_cents then return jsonb_build_object('wait', 'budget'); end if;
  update app.secure_tasks set ai_status = 'failed', ai_error = coalesce(ai_error, 'the review did not finish')
   where ai_status = 'running' and ai_claimed_at < now() - interval '20 minutes' and ai_attempts >= 3;
  select * into t from app.secure_tasks
   where status = 'submitted' and ((ai_status = 'queued' and (ai_error is null or ai_claimed_at < now() - interval '4 minutes'))
                                   or (ai_status = 'running' and ai_claimed_at < now() - interval '20 minutes'))
   order by submitted_at limit 1 for update skip locked;
  if t.id is null then return null; end if;
  select * into x from app.secure_bundles where task_id = t.id and version = t.version;
  update app.secure_tasks set ai_status = 'running', ai_claimed_at = now(), ai_attempts = ai_attempts + 1 where id = t.id;
  return jsonb_build_object('task', jsonb_build_object('id', t.id, 'code', t.code, 'version', t.version,
      'summary', coalesce(t.summary, '{}'::jsonb) - 'instruction' - 'rationale', 'checks', t.checks, 'declarations', coalesce(t.declarations, '{}'::jsonb) - 'at', 'rule', app.secure_rule()),
    'bundle_b64', encode(x.data, 'base64'));
end $$;

create or replace function app.record_secure_ai_review(p_task uuid, p_version int, p_review jsonb, p_run jsonb) returns text
language plpgsql security definer set search_path = app as $$
declare t app.secure_tasks; v text := p_review ->> 'verdict'; applied text; note text;
begin
  perform app.secure_ai_store_run(p_task, p_version, p_run);
  select * into t from app.secure_tasks where id = p_task for update;
  if t.id is null or t.version <> p_version then return 'stale'; end if;
  update app.secure_tasks set ai_status = 'done', ai_review = p_review, ai_version = p_version, ai_done_at = now(), ai_error = null where id = p_task;
  if t.status = 'submitted' then
    note := left('DeepSeek''s review: ' || coalesce(nullif(btrim(p_review ->> 'feedback'), ''), 'see the notes on the task.'), 2000);
    if v = 'ready' then
      update app.secure_tasks set reviewing = true, updated_at = now(), ai_applied = 'in_review' where id = p_task;
      perform app.secure_recompute(p_task);
      applied := 'in_review';
    elsif v = 'reject' and p_review ->> 'safety' = 'unsafe' then
      update app.secure_tasks set status = 'rejected', admin_note = note, decided_at = now(), updated_at = now(), ai_applied = 'rejected' where id = p_task;
      applied := 'rejected';
    else
      update app.secure_tasks set status = 'returned', admin_note = note, decided_at = now(), updated_at = now(), ai_applied = 'returned' where id = p_task;
      applied := 'returned';
    end if;
  end if;
  perform app.log('secure.ai_review', 'secure_task', p_task::text, jsonb_build_object('code', t.code, 'version', p_version, 'verdict', v, 'applied', applied,
    'model', p_run ->> 'model', 'cost_cents', p_run ->> 'cost_cents'));
  return coalesce(applied, 'recorded');
end $$;

create or replace function app.secure_ai_job_failed(p_task uuid, p_version int, p_run jsonb) returns text language plpgsql security definer set search_path = app as $$
declare t app.secure_tasks;
begin
  perform app.secure_ai_store_run(p_task, p_version, p_run);
  select * into t from app.secure_tasks where id = p_task for update;
  if t.id is null or t.version <> p_version then return 'stale'; end if;
  update app.secure_tasks set ai_status = case when ai_attempts >= 3 then 'failed' else 'queued' end, ai_error = left(coalesce(p_run ->> 'error', 'failed'), 400) where id = p_task;
  return case when t.ai_attempts >= 3 then 'failed' else 'queued' end;
end $$;

-- Cupel: review the current version again (undoing what DeepSeek's last review did to the status)
create or replace function app.rerun_secure_ai(p_id uuid) returns jsonb language plpgsql security definer set search_path = app as $$
declare t app.secure_tasks;
begin
  if not app.is_admin() then raise exception 'only an administrator can do this'; end if;
  select * into t from app.secure_tasks where id = p_id for update;
  if t.id is null then raise exception 'task not found'; end if;
  if t.status in ('accepted', 'withdrawn') then raise exception 'this task is %; its review stays as it is', t.status; end if;
  if t.ai_applied is not null and t.status = t.ai_applied and t.status in ('returned', 'rejected') then
    update app.secure_tasks set status = 'submitted', reviewing = false, admin_note = '', decided_at = null where id = p_id;
  elsif t.ai_applied = 'in_review' and t.status in ('in_review', 'in_range', 'too_easy', 'unworkable') then
    update app.secure_tasks set reviewing = false where id = p_id;
    perform app.secure_recompute(p_id);
  end if;
  select * into t from app.secure_tasks where id = p_id;
  if t.status <> 'submitted' then raise exception 'only a task waiting for review can be reviewed again (this task is %)', replace(t.status, '_', ' '); end if;
  update app.secure_tasks set ai_status = 'queued', ai_attempts = 0, ai_error = null, ai_claimed_at = null, ai_applied = null, updated_at = now() where id = p_id;
  perform app.log('secure.ai_rerun', 'secure_task', p_id::text, jsonb_build_object('code', t.code, 'version', t.version));
  select * into t from app.secure_tasks where id = p_id;
  return app.secure_task_json(t, true);
end $$;

-- Cupel overrules DeepSeek: a task DeepSeek returned or rejected goes to Cupel's review
create or replace function app.reopen_secure_task(p_id uuid) returns jsonb language plpgsql security definer set search_path = app as $$
declare t app.secure_tasks;
begin
  if not app.is_admin() then raise exception 'only an administrator can do this'; end if;
  select * into t from app.secure_tasks where id = p_id for update;
  if t.id is null then raise exception 'task not found'; end if;
  if not (t.status in ('returned', 'rejected') and t.ai_applied = t.status) then raise exception 'only a task DeepSeek returned or rejected can be put back in review'; end if;
  update app.secure_tasks set status = 'submitted', reviewing = true, admin_note = '', decided_at = null, ai_applied = null, updated_at = now() where id = p_id;
  perform app.secure_recompute(p_id);
  perform app.log('secure.reopen', 'secure_task', p_id::text, jsonb_build_object('code', t.code, 'version', t.version, 'was', t.status));
  select * into t from app.secure_tasks where id = p_id;
  return app.secure_task_json(t, true);
end $$;

revoke execute on function app.secure_member(uuid), app.secure_rule(), app.secure_model_ok(text, text), app.secure_budget_minutes(app.secure_tasks), app.secure_verdict(uuid),
  app.secure_ai_json(app.secure_tasks, boolean), app.secure_task_json(app.secure_tasks, boolean), app.secure_task_light(jsonb), app.secure_recompute(uuid),
  app.my_secure(), app.secure_kit_file(), app.submit_secure_task(uuid, text, text, jsonb, jsonb, jsonb, jsonb, text), app.secure_bundle(uuid, int),
  app.withdraw_secure_task(uuid), app.secure_ai_spent_cents(), app.admin_secure(), app.set_secure_kit(text, text, text, jsonb), app.secure_pin(), app.secure_names(),
  app.record_secure_attempts(uuid, jsonb), app.remove_secure_attempt(uuid), app.set_secure_validation(uuid, jsonb), app.review_secure_task(uuid),
  app.decide_secure_task(uuid, text, text), app.set_secure_settings(jsonb), app.secure_ai_queue_trg(), app.secure_ai_store_run(uuid, int, jsonb),
  app.next_secure_ai_job(), app.record_secure_ai_review(uuid, int, jsonb, jsonb), app.secure_ai_job_failed(uuid, int, jsonb), app.rerun_secure_ai(uuid),
  app.reopen_secure_task(uuid) from public;
grant execute on function app.secure_rule() to anon, authenticated, service_role;
grant execute on function app.my_secure(), app.secure_kit_file(), app.submit_secure_task(uuid, text, text, jsonb, jsonb, jsonb, jsonb, text), app.secure_bundle(uuid, int),
  app.withdraw_secure_task(uuid), app.admin_secure(), app.set_secure_kit(text, text, text, jsonb),
  app.record_secure_attempts(uuid, jsonb), app.remove_secure_attempt(uuid), app.set_secure_validation(uuid, jsonb), app.review_secure_task(uuid),
  app.decide_secure_task(uuid, text, text), app.set_secure_settings(jsonb), app.rerun_secure_ai(uuid), app.reopen_secure_task(uuid) to authenticated;
-- the background worker runs as the service role
grant execute on function app.next_secure_ai_job(), app.record_secure_ai_review(uuid, int, jsonb, jsonb), app.secure_ai_job_failed(uuid, int, jsonb), app.secure_ai_spent_cents(),
  app.secure_pin(), app.secure_names() to service_role;
