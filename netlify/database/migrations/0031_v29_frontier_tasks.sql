-- Cupel 2.9: frontier tasks. Experts build hard, real-world agent tasks in twelve domains, from Cupel's candidate briefs or their own idea,
-- and upload each one as a zip bundle in the agent-task (Harbor) layout: instruction.md, task.toml, environment/, tests/ (a separate verifier
-- that writes a 1 or 0 reward), solution/, README.md and authoring/ evidence. Cupel checks the layout on upload; Claude (the strong model)
-- reviews the whole bundle for safety, a complete specification, a sound verifier, a credible solution and expert level; then Cupel runs
-- agent trials. A task is frontier-hard only when the solver model (Claude Fable by default) fails at least three trials and no trial passes.
-- Cupel accepts it into the catalog it licenses to AI companies; the author earns a share of every sale (60% by default), nothing up front.
-- Automatic reviews stop for the month when the testing cap is spent (USD 100 by default; agent trials Cupel runs count toward it too).
-- Bundles are read only through the checked functions below: by their author and by Cupel, never by other experts, never in public.

-- ---------- settings ----------
alter table app.task_settings add column if not exists frontier_on boolean not null default true;
alter table app.task_settings add column if not exists frontier_test_cap_cents int not null default 10000 check (frontier_test_cap_cents between 0 and 1000000);
alter table app.task_settings add column if not exists frontier_author_pct int not null default 60 check (frontier_author_pct between 0 and 100);
alter table app.task_settings add column if not exists frontier_attempts int not null default 3 check (frontier_attempts between 1 and 10);
alter table app.task_settings add column if not exists frontier_solver text not null default 'claude-fable-5-2' check (frontier_solver ~ '^[a-z0-9][a-z0-9.-]{2,59}$');
alter table app.task_settings add column if not exists frontier_waiting_max int not null default 2 check (frontier_waiting_max between 1 and 20);

create or replace function app.frontier_domain_ok(d text) returns boolean language sql immutable as $$
  select d in ('ml', 'media', 'science', 'scicomp', 'astronomy', 'astrophysics', 'materials', 'physics', 'chemistry', 'hardware', 'software', 'security')
$$;

-- ---------- candidate briefs (what Cupel asks experts to build) ----------
create table if not exists app.frontier_briefs (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^FB-[A-Z]{2,4}-[0-9]{2}$'),
  domain text not null check (app.frontier_domain_ok(domain)),
  title text not null check (length(title) between 5 and 160),
  problem text not null check (length(problem) between 40 and 3000),      -- the practitioner and the real problem
  shape text not null check (length(shape) between 40 and 4000),          -- the agent's deliverable and what its environment holds
  answer text not null check (length(answer) between 10 and 3000),        -- what the hidden bank and the verifier decide
  why_hard text not null check (length(why_hard) between 40 and 3000),    -- where strong agents fail
  limits text not null default '' check (length(limits) <= 2000),         -- scope and safety limits
  open boolean not null default true,
  created_at timestamptz not null default now()
);

-- ---------- the tasks experts build ----------
create sequence if not exists app.frontier_task_seq start 1;
create table if not exists app.frontier_tasks (
  id uuid primary key default gen_random_uuid(),
  code text not null unique default ('FT-' || lpad(nextval('app.frontier_task_seq')::text, 4, '0')),
  author_id uuid not null references app.profiles(id),
  brief_id uuid references app.frontier_briefs(id),
  domain text not null check (app.frontier_domain_ok(domain)),
  title text not null check (length(title) between 3 and 200),
  declarations jsonb not null default '{}',
  status text not null default 'queued' check (status in ('queued', 'needs_changes', 'rejected', 'trials', 'too_easy', 'hard', 'accepted', 'withdrawn', 'stuck')),
  version int not null default 1,
  meta jsonb not null default '{}',        -- from task.toml and instruction.md of the current version
  checks jsonb not null default '[]',      -- the layout check's notes on the current version
  review jsonb,                            -- the latest review by the strong model
  verdict jsonb,                           -- the latest result of the agent trials
  admin_note text not null default '' check (length(admin_note) <= 2000),
  errors int not null default 0,
  claimed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  submitted_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references app.profiles(id),
  accepted_at timestamptz
);
create index if not exists frontier_tasks_author on app.frontier_tasks(author_id);
create index if not exists frontier_tasks_queue on app.frontier_tasks(submitted_at) where status = 'queued';

-- every uploaded version of a bundle is kept: what was reviewed and trialled is what is sold
create table if not exists app.frontier_bundles (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references app.frontier_tasks(id) on delete cascade,
  version int not null,
  file_name text not null check (length(file_name) between 1 and 200),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size int not null check (size between 22 and 4194304),
  data bytea not null,
  manifest jsonb not null default '[]',
  created_at timestamptz not null default now(),
  unique (task_id, version)
);

-- each review by the strong model, with its tokens and cost (an automatic review stops for the month at the cap)
create table if not exists app.frontier_runs (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references app.frontier_tasks(id) on delete cascade,
  version int not null,
  kind text not null default 'review' check (kind in ('review')),
  model text not null default '' check (length(model) <= 80),
  error text check (error is null or length(error) <= 400),
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cost_cents int not null default 0 check (cost_cents >= 0),
  ms int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists frontier_runs_task on app.frontier_runs(task_id, version);
create index if not exists frontier_runs_month on app.frontier_runs(created_at);

-- agent trials: one row per attempt by an agent on one version of the bundle, recorded by Cupel (or reported in the author's evidence)
create table if not exists app.frontier_trials (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references app.frontier_tasks(id) on delete cascade,
  version int not null,
  model text not null check (model ~ '^[a-z0-9][a-z0-9.-]{2,59}$'),
  agent text not null default '' check (length(agent) <= 80),
  outcome text not null check (outcome in ('pass', 'fail', 'refused', 'error')),
  source text not null default 'cupel' check (source in ('cupel', 'author')),
  cost_cents int not null default 0 check (cost_cents between 0 and 1000000),
  minutes numeric(7, 1) check (minutes is null or minutes between 0 and 100000),
  note text not null default '' check (length(note) <= 1000),
  evidence_url text not null default '' check (evidence_url = '' or evidence_url ~ '^https://\S{4,490}$'),
  created_by uuid references app.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists frontier_trials_task on app.frontier_trials(task_id, version);

-- ---------- sales: the author earns a share of each one ----------
create table if not exists app.frontier_sales (
  id uuid primary key default gen_random_uuid(),
  buyer text not null check (length(buyer) between 2 and 200),
  reference text not null default '' check (length(reference) <= 200),
  note text not null default '' check (length(note) <= 2000),
  total_cents int not null check (total_cents > 0),
  created_by uuid references app.profiles(id),
  created_at timestamptz not null default now()
);
create table if not exists app.frontier_sale_items (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references app.frontier_sales(id) on delete cascade,
  task_id uuid not null references app.frontier_tasks(id),
  price_cents int not null check (price_cents > 0),
  author_pct int not null check (author_pct between 0 and 100),
  author_cents int not null check (author_cents >= 0),
  exclusive boolean not null default false,
  unique (sale_id, task_id)
);
-- an author's share is an ordinary earning, paid through the same payout requests and payout details as task pay
alter table app.task_earnings alter column claim_id drop not null;
alter table app.task_earnings add column if not exists frontier_item_id uuid unique references app.frontier_sale_items(id);
alter table app.task_earnings drop constraint if exists task_earnings_source;
alter table app.task_earnings add constraint task_earnings_source check (claim_id is not null or frontier_item_id is not null);

alter table app.frontier_briefs enable row level security;
alter table app.frontier_tasks enable row level security;
alter table app.frontier_bundles enable row level security;
alter table app.frontier_runs enable row level security;
alter table app.frontier_trials enable row level security;
alter table app.frontier_sales enable row level security;
alter table app.frontier_sale_items enable row level security;
revoke all on app.frontier_briefs, app.frontier_tasks, app.frontier_bundles, app.frontier_runs, app.frontier_trials, app.frontier_sales, app.frontier_sale_items from public, anon, authenticated;
grant all on app.frontier_briefs, app.frontier_tasks, app.frontier_bundles, app.frontier_runs, app.frontier_trials, app.frontier_sales, app.frontier_sale_items to service_role;

-- ---------- helpers ----------
create or replace function app.frontier_spent_cents() returns int language sql stable security definer set search_path = app as $$
  select ((select coalesce(sum(cost_cents), 0) from app.frontier_runs where created_at >= date_trunc('month', now()))
        + (select coalesce(sum(cost_cents), 0) from app.frontier_trials where source = 'cupel' and created_at >= date_trunc('month', now())))::int
$$;
create or replace function app.frontier_task_json(t app.frontier_tasks, p_admin boolean) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('id', t.id, 'code', t.code, 'domain', t.domain, 'title', t.title, 'status', t.status, 'version', t.version,
    'meta', t.meta, 'checks', t.checks, 'declarations', t.declarations, 'admin_note', t.admin_note,
    'brief', (select jsonb_build_object('id', b.id, 'code', b.code, 'title', b.title) from app.frontier_briefs b where b.id = t.brief_id),
    'review', case when p_admin then t.review else t.review - 'reviewer_notes' end,
    'verdict', t.verdict, 'created_at', t.created_at, 'updated_at', t.updated_at, 'submitted_at', t.submitted_at, 'decided_at', t.decided_at, 'accepted_at', t.accepted_at,
    'bundle', (select jsonb_build_object('version', x.version, 'file_name', x.file_name, 'size', x.size, 'sha256', x.sha256, 'files', jsonb_array_length(x.manifest), 'at', x.created_at)
               from app.frontier_bundles x where x.task_id = t.id and x.version = t.version),
    'trials', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'version', r.version, 'model', r.model, 'agent', r.agent, 'outcome', r.outcome, 'source', r.source,
               'minutes', r.minutes, 'note', r.note, 'at', r.created_at)
               || case when p_admin then jsonb_build_object('cost_cents', r.cost_cents, 'evidence_url', r.evidence_url) else '{}'::jsonb end order by r.created_at)
               from app.frontier_trials r where r.task_id = t.id), '[]'),
    'sales', (select count(*) from app.frontier_sale_items i where i.task_id = t.id),
    'earned_cents', (select coalesce(sum(i.author_cents), 0) from app.frontier_sale_items i where i.task_id = t.id))
  || case when p_admin then jsonb_build_object('author', (select jsonb_build_object('id', p.id, 'name', p.full_name, 'email', p.email) from app.profiles p where p.id = t.author_id),
       'errors', t.errors, 'review_cost_cents', (select coalesce(sum(cost_cents), 0) from app.frontier_runs r where r.task_id = t.id),
       'manifest', (select x.manifest from app.frontier_bundles x where x.task_id = t.id and x.version = t.version),
       'versions', (select coalesce(jsonb_agg(jsonb_build_object('version', x.version, 'file_name', x.file_name, 'size', x.size, 'sha256', x.sha256, 'at', x.created_at) order by x.version), '[]') from app.frontier_bundles x where x.task_id = t.id),
       'exclusive_sold', exists (select 1 from app.frontier_sale_items i where i.task_id = t.id and i.exclusive)) else '{}'::jsonb end
$$;
-- the trial rule: any passing trial on the current version means too easy; otherwise at least N failed trials by the solver model
-- (refusals and errors say nothing about difficulty) means frontier-hard. Only trials Cupel ran decide; the author's own are shown.
create or replace function app.frontier_recompute(p_task uuid) returns text language plpgsql security definer set search_path = app as $$
declare t app.frontier_tasks; s app.task_settings; passes int; fails int; refusals int; nxt text; who text;
begin
  select * into s from app.task_settings where id;
  select * into t from app.frontier_tasks where id = p_task for update;
  if t.id is null or t.status not in ('trials', 'too_easy', 'hard') then return coalesce(t.status, 'missing'); end if;
  select count(*) filter (where outcome = 'pass'), count(*) filter (where outcome = 'fail' and model = s.frontier_solver), count(*) filter (where outcome = 'refused')
    into passes, fails, refusals from app.frontier_trials where task_id = p_task and version = t.version and source = 'cupel';
  select string_agg(distinct model, ', ') into who from app.frontier_trials where task_id = p_task and version = t.version and source = 'cupel' and outcome = 'pass';
  nxt := case when passes > 0 then 'too_easy' when fails >= s.frontier_attempts then 'hard' else 'trials' end;
  update app.frontier_tasks set status = nxt, updated_at = now(),
    verdict = jsonb_build_object('result', nxt, 'solver', s.frontier_solver, 'needed', s.frontier_attempts, 'passes', passes, 'solver_fails', fails, 'refused', refusals, 'passed_by', who, 'at', now())
  where id = p_task;
  return nxt;
end $$;

-- ---------- briefs: anyone may read the open ones (they are prompts for experts, not tasks) ----------
create or replace function app.frontier_briefs_list() returns jsonb language sql stable security definer set search_path = app as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'code', code, 'domain', domain, 'title', title, 'problem', problem, 'shape', shape,
           'answer', answer, 'why_hard', why_hard, 'limits', limits,
           'accepted', (select count(*) from app.frontier_tasks t where t.brief_id = b.id and t.status = 'accepted')) order by code), '[]')
  from app.frontier_briefs b where open
$$;

-- ---------- the author's side ----------
create or replace function app.my_frontier_tasks() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object(
    'tasks', coalesce((select jsonb_agg(app.frontier_task_json(t, false) order by t.created_at desc) from app.frontier_tasks t where t.author_id = app.uid() and t.status <> 'withdrawn'), '[]'),
    'settings', (select jsonb_build_object('on', frontier_on, 'author_pct', frontier_author_pct, 'attempts', frontier_attempts, 'solver', frontier_solver,
                  'waiting_max', frontier_waiting_max, 'reviews_paused', app.frontier_spent_cents() >= frontier_test_cap_cents)
                 from app.task_settings where id))
$$;

-- upload a bundle: a new task, or a new version of one that was sent back or found too easy. The layout was checked by the API.
create or replace function app.submit_frontier_bundle(p_id uuid, p jsonb, p_file_name text, p_b64 text, p_sha text, p_manifest jsonb, p_meta jsonb, p_checks jsonb)
returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); t app.frontier_tasks; b uuid; d jsonb; waiting int; s app.task_settings; data bytea; ttl text;
begin
  if me is null then raise exception 'sign in first'; end if;
  select * into s from app.task_settings where id;
  if not app.frontier_domain_ok(p ->> 'domain') then raise exception 'choose one of the twelve domains'; end if;
  if nullif(p ->> 'brief_id', '') is not null then
    select id into b from app.frontier_briefs where id = (p ->> 'brief_id')::uuid and domain = p ->> 'domain';
    if b is null then raise exception 'that brief is not in this domain'; end if;
  end if;
  d := coalesce(p -> 'declarations', '{}'::jsonb);
  if not (coalesce((d ->> 'original')::boolean, false) and coalesce((d ->> 'unpublished')::boolean, false) and coalesce((d ->> 'no_confidential')::boolean, false)
          and coalesce((d ->> 'rights')::boolean, false) and coalesce((d ->> 'safe')::boolean, false)) then
    raise exception 'tick every declaration before you send the bundle';
  end if;
  if (d ->> 'ai_used') is null then raise exception 'say whether you used AI tools to build the bundle'; end if;
  data := decode(p_b64, 'base64');
  if length(data) > 4194304 then raise exception 'the bundle is larger than 4 MB'; end if;
  ttl := left(coalesce(nullif(btrim(p ->> 'title'), ''), nullif(btrim(p_meta ->> 'name'), ''), 'Untitled task'), 200);
  if length(ttl) < 3 then ttl := 'Untitled task'; end if;
  if p_id is not null then
    select * into t from app.frontier_tasks where id = p_id for update;
    if t.id is null or t.author_id <> me then raise exception 'task not found'; end if;
    if t.status not in ('needs_changes', 'too_easy') then raise exception 'a new version can be sent only when the task was sent back or found too easy (it is %)', replace(t.status, '_', ' '); end if;
  end if;
  select count(*) into waiting from app.frontier_tasks where author_id = me and status = 'queued' and id is distinct from p_id;
  if waiting >= s.frontier_waiting_max then raise exception 'you already have % bundle(s) waiting for review; send this one when a result is in', waiting; end if;
  d := d || jsonb_build_object('terms', 'frontier-2026-11a', 'at', now());
  if t.id is null then
    insert into app.frontier_tasks(author_id, brief_id, domain, title, declarations, meta, checks)
    values (me, b, p ->> 'domain', ttl, d, coalesce(p_meta, '{}'), coalesce(p_checks, '[]')) returning * into t;
  else
    update app.frontier_tasks set version = version + 1, brief_id = b, domain = p ->> 'domain', title = ttl, declarations = d, meta = coalesce(p_meta, '{}'),
      checks = coalesce(p_checks, '[]'), status = 'queued', review = null, verdict = null, errors = 0, claimed_at = null, submitted_at = now(), updated_at = now()
    where id = t.id returning * into t;
  end if;
  insert into app.frontier_bundles(task_id, version, file_name, sha256, size, data, manifest) values (t.id, t.version, left(p_file_name, 200), p_sha, length(data), data, coalesce(p_manifest, '[]'));
  perform app.log('frontier.submit', 'frontier_task', t.id::text, jsonb_build_object('code', t.code, 'version', t.version, 'domain', t.domain, 'sha256', p_sha));
  return app.frontier_task_json(t, false);
end $$;

-- a bundle for download: its author, or Cupel
create or replace function app.frontier_bundle(p_id uuid, p_version int) returns jsonb language plpgsql stable security definer set search_path = app as $$
declare t app.frontier_tasks; x app.frontier_bundles;
begin
  select * into t from app.frontier_tasks where id = p_id;
  if t.id is null or (t.author_id is distinct from app.uid() and not app.is_admin()) then raise exception 'task not found'; end if;
  select * into x from app.frontier_bundles where task_id = p_id and version = coalesce(p_version, t.version);
  if x.id is null then raise exception 'that version was not found'; end if;
  return jsonb_build_object('file_name', x.file_name, 'version', x.version, 'sha256', x.sha256, 'data_b64', encode(x.data, 'base64'));
end $$;

create or replace function app.withdraw_frontier_task(p_id uuid) returns void language plpgsql security definer set search_path = app as $$
declare t app.frontier_tasks;
begin
  select * into t from app.frontier_tasks where id = p_id for update;
  if t.id is null or t.author_id <> app.uid() then raise exception 'task not found'; end if;
  if t.status in ('accepted', 'withdrawn') then raise exception 'an accepted task stays in the catalog; write to Cupel to discuss it'; end if;
  update app.frontier_tasks set status = 'withdrawn', claimed_at = null, updated_at = now() where id = p_id;
  perform app.log('frontier.withdraw', 'frontier_task', p_id::text, jsonb_build_object('code', t.code));
end $$;

-- ---------- the review queue (service only) ----------
-- the next bundle to review; nothing while reviews are switched off or this month's testing cap is spent. A claim older than 20 minutes
-- (a function that stopped) is taken again.
create or replace function app.next_frontier_job() returns jsonb language plpgsql security definer set search_path = app as $$
declare s app.task_settings; t app.frontier_tasks; x app.frontier_bundles;
begin
  select * into s from app.task_settings where id;
  if not s.frontier_on then return jsonb_build_object('wait', 'off'); end if;
  if app.frontier_spent_cents() >= s.frontier_test_cap_cents then return jsonb_build_object('wait', 'budget'); end if;
  select * into t from app.frontier_tasks
   where status = 'queued' and (claimed_at is null or claimed_at < now() - interval '20 minutes')
   order by submitted_at limit 1 for update skip locked;
  if t.id is null then return null; end if;
  select * into x from app.frontier_bundles where task_id = t.id and version = t.version;
  update app.frontier_tasks set claimed_at = now() where id = t.id;
  return jsonb_build_object('job', 'review', 'task', jsonb_build_object('id', t.id, 'code', t.code, 'version', t.version, 'domain', t.domain, 'title', t.title,
      'meta', t.meta, 'checks', t.checks, 'declarations', t.declarations,
      'brief', (select jsonb_build_object('code', b.code, 'title', b.title, 'shape', b.shape, 'limits', b.limits) from app.frontier_briefs b where b.id = t.brief_id)),
    'bundle_b64', encode(x.data, 'base64'));
end $$;

create or replace function app.frontier_store_run(p_task uuid, p_version int, r jsonb) returns void language sql security definer set search_path = app as $$
  insert into app.frontier_runs(task_id, version, model, error, input_tokens, output_tokens, cost_cents, ms)
  values (p_task, p_version, left(coalesce(r ->> 'model', ''), 80), left(r ->> 'error', 400), coalesce((r ->> 'input_tokens')::int, 0), coalesce((r ->> 'output_tokens')::int, 0),
          greatest(coalesce((r ->> 'cost_cents')::int, 0), 0), coalesce((r ->> 'ms')::int, 0))
$$;

-- the review: 'ready' sends the task to agent trials; 'changes' and 'reject' go back to the author with the feedback
create or replace function app.record_frontier_review(p_task uuid, p_version int, p_review jsonb, p_run jsonb) returns text
language plpgsql security definer set search_path = app as $$
declare t app.frontier_tasks; v text := p_review ->> 'verdict'; nxt text;
begin
  perform app.frontier_store_run(p_task, p_version, p_run);
  select * into t from app.frontier_tasks where id = p_task for update;
  if t.id is null or t.version <> p_version or t.status <> 'queued' then return 'stale'; end if;
  nxt := case v when 'ready' then 'trials' when 'reject' then 'rejected' else 'needs_changes' end;
  update app.frontier_tasks set status = nxt, review = p_review, claimed_at = null, errors = 0, updated_at = now(),
    decided_at = case when nxt = 'rejected' then now() else decided_at end where id = p_task;
  perform app.log('frontier.review', 'frontier_task', p_task::text, jsonb_build_object('code', t.code, 'version', p_version, 'verdict', v, 'safety', p_review ->> 'safety'));
  return nxt;
end $$;

-- a failed review (the API was down, a timeout): tried again after 20 minutes (the claim is left in place until then);
-- after 3 failures in a row the task waits for Cupel
create or replace function app.frontier_job_failed(p_task uuid, p_version int, p_run jsonb) returns text
language plpgsql security definer set search_path = app as $$
declare t app.frontier_tasks;
begin
  perform app.frontier_store_run(p_task, p_version, p_run);
  update app.frontier_tasks set errors = errors + 1, claimed_at = now(), updated_at = now(), status = case when errors + 1 >= 3 then 'stuck' else status end
  where id = p_task and version = p_version and status = 'queued' returning * into t;
  return coalesce(t.status, 'stale');
end $$;

-- ---------- Cupel's side ----------
create or replace function app.admin_frontier() returns jsonb language plpgsql stable security definer set search_path = app as $$
declare s app.task_settings;
begin
  if not app.is_admin() then raise exception 'only an administrator can see this'; end if;
  select * into s from app.task_settings where id;
  return jsonb_build_object(
    'settings', jsonb_build_object('on', s.frontier_on, 'test_cap_cents', s.frontier_test_cap_cents, 'author_pct', s.frontier_author_pct,
      'attempts', s.frontier_attempts, 'solver', s.frontier_solver, 'waiting_max', s.frontier_waiting_max),
    'spent_cents', app.frontier_spent_cents(),
    'counts', (select coalesce(jsonb_object_agg(status, n), '{}') from (select status, count(*) n from app.frontier_tasks group by status) x),
    'tasks', coalesce((select jsonb_agg(app.frontier_task_json(t, true) order by
               case t.status when 'hard' then 0 when 'trials' then 1 when 'stuck' then 2 when 'queued' then 3 else 4 end, t.updated_at desc)
             from app.frontier_tasks t where t.status <> 'withdrawn'), '[]'),
    'sales', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'buyer', x.buyer, 'reference', x.reference, 'total_cents', x.total_cents, 'at', x.created_at,
               'items', (select jsonb_agg(jsonb_build_object('code', t.code, 'price_cents', i.price_cents, 'author_cents', i.author_cents, 'exclusive', i.exclusive))
                         from app.frontier_sale_items i join app.frontier_tasks t on t.id = i.task_id where i.sale_id = x.id)) order by x.created_at desc)
             from app.frontier_sales x), '[]'),
    'briefs', (select count(*) from app.frontier_briefs where open));
end $$;

-- record agent trials on the current version (counts by outcome); the task's status follows the trial rule
create or replace function app.record_frontier_trials(p_task uuid, p jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
declare t app.frontier_tasks; n int; k text; total int := 0; cost int; per int; src text := coalesce(p ->> 'source', 'cupel');
begin
  if not app.is_admin() then raise exception 'only an administrator can record trials'; end if;
  select * into t from app.frontier_tasks where id = p_task for update;
  if t.id is null then raise exception 'task not found'; end if;
  if t.status not in ('trials', 'too_easy', 'hard') then raise exception 'trials are recorded after the review passes (this task is %)', replace(t.status, '_', ' '); end if;
  if (p ->> 'model') !~ '^[a-z0-9][a-z0-9.-]{2,59}$' then raise exception 'name the model, for example claude-fable-5-2'; end if;
  foreach k in array array['pass', 'fail', 'refused', 'error'] loop total := total + coalesce((p ->> k)::int, 0); end loop;
  if total < 1 or total > 50 then raise exception 'record 1 to 50 attempts at a time'; end if;
  cost := greatest(coalesce((p ->> 'cost_cents')::int, 0), 0); per := cost / total;
  foreach k in array array['pass', 'fail', 'refused', 'error'] loop
    n := coalesce((p ->> k)::int, 0);
    if n < 0 then raise exception 'counts cannot be negative'; end if;
    insert into app.frontier_trials(task_id, version, model, agent, outcome, source, cost_cents, minutes, note, evidence_url, created_by)
    select p_task, t.version, p ->> 'model', left(coalesce(p ->> 'agent', ''), 80), k, src, per, nullif(p ->> 'minutes', '')::numeric, left(coalesce(p ->> 'note', ''), 1000),
           coalesce(nullif(p ->> 'evidence_url', ''), ''), app.uid()
    from generate_series(1, n);
  end loop;
  perform app.log('frontier.trials', 'frontier_task', p_task::text, jsonb_build_object('code', t.code, 'version', t.version, 'model', p ->> 'model', 'agent', p ->> 'agent',
    'pass', p ->> 'pass', 'fail', p ->> 'fail', 'refused', p ->> 'refused', 'error', p ->> 'error', 'source', src));
  perform app.frontier_recompute(p_task);
  select * into t from app.frontier_tasks where id = p_task;
  return app.frontier_task_json(t, true);
end $$;

create or replace function app.remove_frontier_trial(p_trial uuid) returns jsonb language plpgsql security definer set search_path = app as $$
declare r app.frontier_trials; t app.frontier_tasks;
begin
  if not app.is_admin() then raise exception 'only an administrator can remove a trial'; end if;
  select * into r from app.frontier_trials where id = p_trial;
  if r.id is null then raise exception 'trial not found'; end if;
  select * into t from app.frontier_tasks where id = r.task_id;
  if t.status = 'accepted' then raise exception 'the task is in the catalog; its trials stay as they are'; end if;
  delete from app.frontier_trials where id = p_trial;
  perform app.log('frontier.trial_removed', 'frontier_task', r.task_id::text, jsonb_build_object('code', t.code, 'model', r.model, 'outcome', r.outcome, 'version', r.version));
  perform app.frontier_recompute(r.task_id);
  select * into t from app.frontier_tasks where id = r.task_id;
  return app.frontier_task_json(t, true);
end $$;

-- accept (into the catalog), return to the author with a note, reject, or review again (a stuck or mistaken review)
create or replace function app.decide_frontier_task(p_id uuid, p_decision text, p_note text) returns jsonb
language plpgsql security definer set search_path = app as $$
declare t app.frontier_tasks; nxt text;
begin
  if not app.is_admin() then raise exception 'only an administrator can decide'; end if;
  select * into t from app.frontier_tasks where id = p_id for update;
  if t.id is null then raise exception 'task not found'; end if;
  if p_decision = 'accept' then
    if t.status <> 'hard' then raise exception 'only a task that passed the agent trials (frontier-hard) can be accepted'; end if;
    nxt := 'accepted';
  elsif p_decision in ('return', 'reject') then
    if t.status in ('accepted', 'withdrawn', 'rejected') then raise exception 'this task cannot be % now', case p_decision when 'return' then 'returned' else 'rejected' end; end if;
    if length(btrim(coalesce(p_note, ''))) < 10 then raise exception 'tell the author why (at least 10 characters)'; end if;
    nxt := case p_decision when 'return' then 'needs_changes' else 'rejected' end;
  elsif p_decision = 'review' then
    if t.status not in ('stuck', 'needs_changes', 'rejected', 'trials') then raise exception 'this task cannot be reviewed again now'; end if;
    nxt := 'queued';
  else raise exception 'unknown decision';
  end if;
  update app.frontier_tasks set status = nxt, admin_note = coalesce(nullif(btrim(coalesce(p_note, '')), ''), admin_note), errors = 0, claimed_at = null,
    decided_at = now(), decided_by = app.uid(), accepted_at = case when nxt = 'accepted' then now() else accepted_at end, updated_at = now(),
    review = case when nxt = 'queued' then null else review end, submitted_at = case when nxt = 'queued' then now() else submitted_at end
  where id = p_id returning * into t;
  perform app.log('frontier.' || p_decision, 'frontier_task', p_id::text, jsonb_build_object('code', t.code, 'note', left(coalesce(p_note, ''), 300)));
  return app.frontier_task_json(t, true);
end $$;

create or replace function app.set_frontier_settings(p jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can change this'; end if;
  update app.task_settings set
    frontier_on = coalesce((p ->> 'on')::boolean, frontier_on),
    frontier_test_cap_cents = coalesce((p ->> 'test_cap_cents')::int, frontier_test_cap_cents),
    frontier_author_pct = coalesce((p ->> 'author_pct')::int, frontier_author_pct),
    frontier_attempts = coalesce((p ->> 'attempts')::int, frontier_attempts),
    frontier_solver = coalesce(nullif(p ->> 'solver', ''), frontier_solver),
    frontier_waiting_max = coalesce((p ->> 'waiting_max')::int, frontier_waiting_max),
    updated_at = now()
  where id;
  perform app.log('frontier.settings', 'task_settings', 'frontier', p);
  return app.admin_frontier() -> 'settings';
end $$;

-- record a sale after the buyer has paid: each author's share becomes an available earning at once
create or replace function app.record_frontier_sale(p_buyer text, p_reference text, p_note text, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = app as $$
declare s app.task_settings; sale uuid; it jsonb; t app.frontier_tasks; price int; ex boolean; item uuid; share int; total int := 0; n int := 0; seen uuid[] := '{}';
begin
  if not app.is_admin() then raise exception 'only an administrator can record a sale'; end if;
  if length(btrim(coalesce(p_buyer, ''))) < 2 then raise exception 'name the buyer'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 500 then raise exception 'list the tasks sold'; end if;
  select * into s from app.task_settings where id;
  insert into app.frontier_sales(buyer, reference, note, total_cents, created_by) values (btrim(p_buyer), coalesce(btrim(p_reference), ''), coalesce(btrim(p_note), ''), 1, app.uid())
  returning id into sale;
  for it in select * from jsonb_array_elements(p_items) loop
    select * into t from app.frontier_tasks where (id::text = lower(it ->> 'task') or code = upper(it ->> 'task')) for update;
    if t.id is null then raise exception 'task % not found', it ->> 'task'; end if;
    if t.id = any(seen) then raise exception 'task % is listed twice', t.code; end if;
    seen := seen || t.id;
    if t.status <> 'accepted' then raise exception 'task % is not in the catalog', t.code; end if;
    price := (it ->> 'price_cents')::int; ex := coalesce((it ->> 'exclusive')::boolean, false);
    if price is null or price < 100 or price > 100000000 then raise exception 'give each task a price of at least 1.00'; end if;
    if exists (select 1 from app.frontier_sale_items where task_id = t.id and exclusive) then raise exception 'task % was sold exclusively', t.code; end if;
    if ex and exists (select 1 from app.frontier_sale_items where task_id = t.id) then raise exception 'task % was already sold, so it cannot be sold exclusively', t.code; end if;
    share := floor(price * s.frontier_author_pct / 100.0)::int;
    insert into app.frontier_sale_items(sale_id, task_id, price_cents, author_pct, author_cents, exclusive) values (sale, t.id, price, s.frontier_author_pct, share, ex) returning id into item;
    insert into app.task_earnings(worker_id, amount_cents, frontier_item_id) values (t.author_id, share, item);
    total := total + price; n := n + 1;
  end loop;
  update app.frontier_sales set total_cents = total where id = sale;
  perform app.log('frontier.sale', 'frontier_sale', sale::text, jsonb_build_object('buyer', btrim(p_buyer), 'tasks', n, 'total_cents', total, 'author_pct', s.frontier_author_pct));
  return jsonb_build_object('id', sale, 'tasks', n, 'total_cents', total);
end $$;

-- ---------- public: what AI companies see (counts only; never a task) ----------
create or replace function app.frontier_public_stats() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object(
    'accepted', (select count(*) from app.frontier_tasks where status = 'accepted'),
    'in_trials', (select count(*) from app.frontier_tasks where status in ('trials', 'hard')),
    'trials_run', (select count(*) from app.frontier_trials where source = 'cupel' and outcome in ('pass', 'fail')),
    'too_easy', (select count(*) from app.frontier_tasks where status = 'too_easy'),
    'briefs', (select count(*) from app.frontier_briefs where open),
    'solver', (select frontier_solver from app.task_settings where id),
    'attempts', (select frontier_attempts from app.task_settings where id),
    'by_domain', coalesce((select jsonb_object_agg(domain, n) from (select domain, count(*) n from app.frontier_tasks where status = 'accepted' group by domain) x), '{}'),
    'briefs_by_domain', coalesce((select jsonb_object_agg(domain, n) from (select domain, count(*) n from app.frontier_briefs where open group by domain) x), '{}'))
$$;

revoke execute on function app.frontier_spent_cents(), app.frontier_task_json(app.frontier_tasks, boolean), app.frontier_recompute(uuid),
  app.frontier_briefs_list(), app.my_frontier_tasks(), app.submit_frontier_bundle(uuid, jsonb, text, text, text, jsonb, jsonb, jsonb), app.frontier_bundle(uuid, int),
  app.withdraw_frontier_task(uuid), app.next_frontier_job(), app.frontier_store_run(uuid, int, jsonb), app.record_frontier_review(uuid, int, jsonb, jsonb),
  app.frontier_job_failed(uuid, int, jsonb), app.admin_frontier(), app.record_frontier_trials(uuid, jsonb), app.remove_frontier_trial(uuid),
  app.decide_frontier_task(uuid, text, text), app.set_frontier_settings(jsonb), app.record_frontier_sale(text, text, text, jsonb), app.frontier_public_stats() from public;
grant execute on function app.frontier_briefs_list(), app.frontier_public_stats() to anon, authenticated, service_role;
grant execute on function app.my_frontier_tasks(), app.submit_frontier_bundle(uuid, jsonb, text, text, text, jsonb, jsonb, jsonb), app.frontier_bundle(uuid, int),
  app.withdraw_frontier_task(uuid), app.admin_frontier(), app.record_frontier_trials(uuid, jsonb), app.remove_frontier_trial(uuid),
  app.decide_frontier_task(uuid, text, text), app.set_frontier_settings(jsonb), app.record_frontier_sale(text, text, text, jsonb) to authenticated;
grant execute on function app.next_frontier_job(), app.record_frontier_review(uuid, int, jsonb, jsonb), app.frontier_job_failed(uuid, int, jsonb), app.frontier_spent_cents() to service_role;
