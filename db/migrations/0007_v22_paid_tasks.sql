-- Cupel 2.2: paid tasks for passport holders.
-- Tasks are written the way benchmark tasks are: a problem statement, context, numbered requirements, examples or test
-- cases, constraints, the files to hand in, weighted scoring criteria, and notes only the owner sees.
-- Two kinds: practice tasks (1 to 20 dollars, paid from the monthly budget) and client project tasks (parts of work a
-- client pays Cupel for, up to 500 dollars each, outside the monthly budget, optionally confidential: the worker confirms
-- confidentiality when claiming and never sees the client's name).
-- A passport holder claims one task at a time from the pool. Nobody else can take that task until the work is decided,
-- the holder releases it, or the time allowed runs out. Before submitting they run the full check on their zip: the
-- automatic file checks and an automatic reading of every requirement (Anthropic). A requirement read as not met must be
-- fixed, or the worker explains why it is met, before the zip can be submitted. The owner then reviews it himself. The owner reviews each submission, accepts it with
-- a score from 1 to 5, asks for changes or rejects it. Accepted work earns the task's pay (1 to 20 dollars) and counts on
-- the holder's passport. Pay is drawn from a monthly budget; once the month's budget is booked, no task can be claimed
-- until the next month. The owner pays out by PayPal or M-PESA and records the transaction: the database never moves money.
-- Every table is closed to direct reads: workers and the owner reach it only through the checked functions below.
-- Additive only: nothing existing is removed.

-- ---------- settings (one row) ----------
create table if not exists app.task_settings (
  id boolean primary key default true check (id),
  monthly_budget_cents int not null default 10000 check (monthly_budget_cents between 0 and 10000000),
  min_payout_cents int not null default 1000 check (min_payout_cents between 100 and 100000),
  max_live_claims int not null default 1 check (max_live_claims between 1 and 5),
  updated_at timestamptz not null default now()
);
insert into app.task_settings(id) values (true) on conflict (id) do nothing;

create sequence if not exists app.paid_task_code_seq start 1;

-- ---------- tasks ----------
create table if not exists app.paid_tasks (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  domain_id text not null references app.domains(id),
  also_open_to text[] not null default '{}',            -- other domains whose passport holders may claim it
  title text not null check (length(title) between 5 and 160),
  summary text not null check (length(summary) between 10 and 400),
  instructions text not null check (length(instructions) between 20 and 20000),   -- the problem statement
  context text not null default '' check (length(context) <= 8000),
  requirements jsonb not null default '[]',             -- [{"id": "R1", "text": "..."}]: each one checked before submission
  examples text not null default '' check (length(examples) <= 12000),   -- examples or test cases the worker can use
  constraints text not null default '' check (length(constraints) <= 4000),
  reviewer_notes text not null default '' check (length(reviewer_notes) <= 8000),  -- the owner's eyes only
  deliverable text not null check (length(deliverable) between 10 and 4000),
  required_files text[] not null default '{}',          -- paths that must be in the zip (a single top folder is ignored)
  rubric jsonb not null default '[]',                   -- [{"id": "c1", "criterion": "...", "weight": 40}]
  kind text not null default 'practice' check (kind in ('practice', 'project')),
  project_id uuid references app.projects(id),          -- the client project this task is part of (the owner's eyes only)
  confidential boolean not null default false,
  pay_cents int not null check (pay_cents between 100 and 50000),
  level text not null check (level in ('basic', 'standard', 'advanced', 'expert')),
  hours_allowed int not null default 48 check (hours_allowed between 2 and 720),
  est_minutes int not null default 60 check (est_minutes between 10 and 1200),
  starter_name text,
  starter_size int,
  status text not null default 'draft' check (status in ('draft', 'open', 'claimed', 'in_review', 'done', 'closed')),
  created_by uuid references app.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  published_at timestamptz,
  check (kind = 'project' or (pay_cents <= 2000 and hours_allowed <= 168 and project_id is null and not confidential))
);

-- ---------- claims: one live claim per task ----------
create table if not exists app.task_claims (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references app.paid_tasks(id),
  worker_id uuid not null references app.profiles(id),
  status text not null default 'active' check (status in ('active', 'submitted', 'changes', 'accepted', 'rejected', 'released', 'expired')),
  pay_cents int not null check (pay_cents between 100 and 50000),  -- the pay at the moment of claiming
  from_budget boolean not null default true,                       -- practice work, paid from the monthly budget
  confidential_ack_at timestamptz,                                 -- when the worker confirmed confidentiality (confidential tasks)
  claimed_at timestamptz not null default now(),
  due_at timestamptz not null,
  submitted_at timestamptz,
  ended_at timestamptz,
  end_note text
);
create unique index if not exists task_claims_one_live on app.task_claims(task_id) where status in ('active', 'submitted', 'changes');
create index if not exists task_claims_worker on app.task_claims(worker_id);

-- ---------- submissions (the zip itself lives in task_blobs) ----------
create table if not exists app.task_submissions (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null references app.task_claims(id),
  version int not null check (version between 1 and 20),
  file_name text not null check (length(file_name) between 5 and 200),
  size_bytes int not null check (size_bytes between 22 and 4194304),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  manifest jsonb not null default '[]',                 -- [{"path": "...", "size": n}]
  checks jsonb not null default '{}',                   -- automated checks, same shape as assessment checks
  note text not null default '',
  overrides jsonb not null default '{}',                -- {"R2": "why the worker says it is met"} for requirements the check read as not met
  ai_status text not null default 'pending' check (ai_status in ('pending', 'done', 'failed', 'off')),
  ai_result jsonb,
  ai_attempts int not null default 0,
  ai_checked_at timestamptz,
  submitted_at timestamptz not null default now(),
  unique (claim_id, version)
);
create table if not exists app.task_blobs (
  kind text not null check (kind in ('submission', 'starter')),
  ref_id uuid not null,                                  -- the submission id or the task id
  bytes bytea,                                           -- null once purged
  size_bytes int not null,
  created_at timestamptz not null default now(),
  purged_at timestamptz,
  primary key (kind, ref_id)
);
-- the full check a worker runs before submitting, kept per file fingerprint so the submission can carry it
create table if not exists app.task_prechecks (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null references app.task_claims(id),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  checks jsonb not null default '{}',
  ai_status text not null check (ai_status in ('done', 'failed', 'off', 'limit')),
  ai_result jsonb,
  created_at timestamptz not null default now(),
  unique (claim_id, sha256)
);
create table if not exists app.task_reviews (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null unique references app.task_submissions(id),
  reviewer_id uuid not null references app.profiles(id),
  decision text not null check (decision in ('accepted', 'changes', 'rejected')),
  score int check (score between 1 and 5),
  feedback text not null check (length(feedback) between 5 and 4000),
  decided_at timestamptz not null default now(),
  check (decision <> 'accepted' or score is not null)
);

-- ---------- money: earnings and payouts (recorded, never moved) ----------
create table if not exists app.task_payouts (
  id uuid primary key default gen_random_uuid(),
  worker_id uuid not null references app.profiles(id),
  amount_cents int not null check (amount_cents > 0),
  method text not null check (method in ('paypal', 'mpesa')),
  destination text not null check (length(destination) between 5 and 120),
  status text not null default 'requested' check (status in ('requested', 'paid', 'rejected')),
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references app.profiles(id),
  reference text,
  note text not null default ''
);
create unique index if not exists task_payouts_one_open on app.task_payouts(worker_id) where status = 'requested';
create table if not exists app.task_earnings (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null unique references app.task_claims(id),
  worker_id uuid not null references app.profiles(id),
  amount_cents int not null check (amount_cents > 0),
  earned_at timestamptz not null default now(),
  payout_id uuid references app.task_payouts(id)
);
create table if not exists app.task_terms (
  user_id uuid primary key references app.profiles(id),
  version text not null,
  accepted_at timestamptz not null default now()
);

alter table app.task_settings enable row level security;
alter table app.paid_tasks enable row level security;
alter table app.task_claims enable row level security;
alter table app.task_submissions enable row level security;
alter table app.task_blobs enable row level security;
alter table app.task_reviews enable row level security;
alter table app.task_prechecks enable row level security;
alter table app.task_payouts enable row level security;
alter table app.task_earnings enable row level security;
alter table app.task_terms enable row level security;

-- ---------- helpers ----------
create or replace function app.task_month_start() returns timestamptz language sql stable as $$
  select date_trunc('month', now() at time zone 'Africa/Nairobi') at time zone 'Africa/Nairobi'
$$;

create or replace function app.task_budget() returns jsonb language sql stable security definer set search_path = app as $$
  with s as (select * from app.task_settings where id),
       r as (select coalesce(sum(pay_cents), 0)::int as reserved from app.task_claims where status in ('active', 'submitted', 'changes') and from_budget),
       e as (select coalesce(sum(x.amount_cents), 0)::int as earned from app.task_earnings x join app.task_claims c on c.id = x.claim_id where x.earned_at >= app.task_month_start() and c.from_budget)
  select jsonb_build_object('limit_cents', s.monthly_budget_cents, 'reserved_cents', r.reserved, 'earned_cents', e.earned,
    'used_cents', r.reserved + e.earned, 'left_cents', greatest(0, s.monthly_budget_cents - r.reserved - e.earned),
    'month', to_char(app.task_month_start() at time zone 'Africa/Nairobi', 'YYYY-MM'), 'min_payout_cents', s.min_payout_cents,
    'max_live_claims', s.max_live_claims)
  from s, r, e
$$;

-- may this person claim this task? (an active, unexpired passport in the task's domain or one it is also open to)
create or replace function app.task_eligible(p_user uuid, p_task uuid) returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.passports p join app.paid_tasks t on t.id = p_task
                 where p.expert_id = p_user and p.status = 'active' and p.expires_at > now()
                   and (p.domain_id = t.domain_id or p.domain_id = any(t.also_open_to)))
$$;

-- claims past their deadline go back to the pool (run before every read and claim)
create or replace function app.expire_task_claims() returns int language plpgsql security definer set search_path = app as $$
declare n int := 0; c record;
begin
  for c in select id, task_id from app.task_claims where status in ('active', 'changes') and due_at < now() for update loop
    update app.task_claims set status = 'expired', ended_at = now(), end_note = 'Time allowed ran out' where id = c.id;
    update app.paid_tasks set status = 'open', updated_at = now() where id = c.task_id and status = 'claimed';
    perform app.log('task.claim_expired', 'task_claim', c.id::text, '{}');
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------- terms ----------
create or replace function app.accept_task_terms(p_version text) returns void language plpgsql security definer set search_path = app as $$
begin
  if app.uid() is null then raise exception 'sign in required'; end if;
  if coalesce(length(trim(p_version)), 0) < 3 then raise exception 'unknown terms version'; end if;
  insert into app.task_terms(user_id, version, accepted_at) values (app.uid(), trim(p_version), now())
  on conflict (user_id) do update set version = excluded.version, accepted_at = excluded.accepted_at;
  perform app.log('task.terms_accepted', 'profile', app.uid()::text, jsonb_build_object('version', trim(p_version)));
end $$;

-- ---------- the owner: tasks ----------
create or replace function app.save_paid_task(p_id uuid, p jsonb) returns uuid language plpgsql security definer set search_path = app as $$
declare t app.paid_tasks; id_out uuid; rub jsonb := coalesce(p -> 'rubric', '[]'::jsonb); req jsonb := coalesce(p -> 'requirements', '[]'::jsonb); files text[]; also text[]; x jsonb; i int := 0;
begin
  if not app.is_admin() then raise exception 'only an administrator can edit tasks'; end if;
  if jsonb_typeof(p) <> 'object' then raise exception 'task fields must be an object'; end if;
  if jsonb_typeof(rub) <> 'array' or jsonb_array_length(rub) < 1 or jsonb_array_length(rub) > 12 then raise exception 'give 1 to 12 rubric criteria'; end if;
  for x in select * from jsonb_array_elements(rub) loop
    i := i + 1;
    if jsonb_typeof(x) <> 'object' or coalesce(length(trim(x ->> 'criterion')), 0) < 5 then raise exception 'rubric criterion % needs a description', i; end if;
    if x ? 'weight' and (jsonb_typeof(x -> 'weight') <> 'number' or (x ->> 'weight')::numeric not between 1 and 100) then raise exception 'rubric criterion % needs a weight from 1 to 100', i; end if;
  end loop;
  rub := (select jsonb_agg(jsonb_build_object('id', 'c' || n, 'criterion', left(trim(e ->> 'criterion'), 500), 'weight', coalesce((e ->> 'weight')::int, 10)) order by n) from jsonb_array_elements(rub) with ordinality as a(e, n));
  if jsonb_typeof(req) <> 'array' or jsonb_array_length(req) < 1 or jsonb_array_length(req) > 15 then raise exception 'give 1 to 15 requirements'; end if;
  i := 0;
  for x in select * from jsonb_array_elements(req) loop
    i := i + 1;
    if jsonb_typeof(x) <> 'string' or length(trim(x #>> '{}')) < 5 or length(x #>> '{}') > 600 then raise exception 'requirement % needs 5 to 600 characters', i; end if;
  end loop;
  req := (select jsonb_agg(jsonb_build_object('id', 'R' || n, 'text', trim(e #>> '{}')) order by n) from jsonb_array_elements(req) with ordinality as a(e, n));
  files := coalesce((select array_agg(left(trim(f), 200)) from jsonb_array_elements_text(coalesce(p -> 'required_files', '[]')) f where trim(f) <> ''), '{}');
  if array_length(files, 1) > 20 then raise exception 'list at most 20 required files'; end if;
  if exists (select 1 from unnest(files) f where f ~ '(^/|\.\.|\\)') then raise exception 'required file paths must be relative, without .. or backslashes'; end if;
  also := coalesce((select array_agg(trim(f)) from jsonb_array_elements_text(coalesce(p -> 'also_open_to', '[]')) f where trim(f) <> ''), '{}');
  if exists (select 1 from unnest(also) f where not exists (select 1 from app.domains d where d.id = f)) then raise exception 'unknown domain in also_open_to'; end if;
  if coalesce(p ->> 'kind', 'practice') not in ('practice', 'project') then raise exception 'a task is practice or project work'; end if;
  if coalesce(p ->> 'kind', 'practice') = 'practice' and ((p ->> 'pay_cents')::int > 2000 or coalesce((p ->> 'hours_allowed')::int, 48) > 168) then
    raise exception 'calibration tasks pay up to $20 and allow up to 7 days; use client work for larger work';
  end if;
  if nullif(p ->> 'project_id', '') is not null and not exists (select 1 from app.projects where id = (p ->> 'project_id')::uuid) then raise exception 'unknown client project'; end if;
  if p_id is null then
    insert into app.paid_tasks(code, domain_id, also_open_to, title, summary, instructions, context, requirements, examples, constraints, reviewer_notes, deliverable, required_files, rubric,
                               kind, project_id, confidential, pay_cents, level, hours_allowed, est_minutes, created_by)
    values ('T-' || lpad(nextval('app.paid_task_code_seq')::text, 4, '0'), p ->> 'domain_id', also, trim(p ->> 'title'), trim(p ->> 'summary'), trim(p ->> 'instructions'),
            trim(coalesce(p ->> 'context', '')), req, trim(coalesce(p ->> 'examples', '')), trim(coalesce(p ->> 'constraints', '')), trim(coalesce(p ->> 'reviewer_notes', '')),
            trim(p ->> 'deliverable'), files, rub, coalesce(p ->> 'kind', 'practice'), case when p ->> 'kind' = 'project' then nullif(p ->> 'project_id', '')::uuid end,
            p ->> 'kind' = 'project' and coalesce((p ->> 'confidential')::boolean, false),
            (p ->> 'pay_cents')::int, p ->> 'level', coalesce((p ->> 'hours_allowed')::int, 48), coalesce((p ->> 'est_minutes')::int, 60), app.uid())
    returning id into id_out;
    perform app.log('task.created', 'paid_task', id_out::text, jsonb_build_object('title', p ->> 'title', 'pay_cents', (p ->> 'pay_cents')::int));
    return id_out;
  end if;
  select * into t from app.paid_tasks where id = p_id for update;
  if t.id is null then raise exception 'task not found'; end if;
  if t.status not in ('draft', 'open', 'closed') then raise exception 'a task cannot be edited while someone holds it or after it is done'; end if;
  update app.paid_tasks set domain_id = p ->> 'domain_id', also_open_to = also, title = trim(p ->> 'title'), summary = trim(p ->> 'summary'), instructions = trim(p ->> 'instructions'),
    context = trim(coalesce(p ->> 'context', '')), requirements = req, examples = trim(coalesce(p ->> 'examples', '')), constraints = trim(coalesce(p ->> 'constraints', '')),
    reviewer_notes = trim(coalesce(p ->> 'reviewer_notes', '')), kind = coalesce(p ->> 'kind', 'practice'),
    project_id = case when p ->> 'kind' = 'project' then nullif(p ->> 'project_id', '')::uuid end,
    confidential = p ->> 'kind' = 'project' and coalesce((p ->> 'confidential')::boolean, false),
    deliverable = trim(p ->> 'deliverable'), required_files = files, rubric = rub, pay_cents = (p ->> 'pay_cents')::int, level = p ->> 'level',
    hours_allowed = coalesce((p ->> 'hours_allowed')::int, 48), est_minutes = coalesce((p ->> 'est_minutes')::int, 60), updated_at = now()
  where id = p_id;
  perform app.log('task.edited', 'paid_task', p_id::text, jsonb_build_object('pay_cents', (p ->> 'pay_cents')::int));
  return p_id;
end $$;

create or replace function app.set_paid_task_status(p_id uuid, p_status text) returns void language plpgsql security definer set search_path = app as $$
declare t app.paid_tasks;
begin
  if not app.is_admin() then raise exception 'only an administrator can publish or close tasks'; end if;
  select * into t from app.paid_tasks where id = p_id for update;
  if t.id is null then raise exception 'task not found'; end if;
  if p_status not in ('draft', 'open', 'closed') then raise exception 'a task can be set to draft, open or closed'; end if;
  if t.status not in ('draft', 'open', 'closed') then raise exception 'someone holds this task, or it is done: it cannot be changed now'; end if;
  update app.paid_tasks set status = p_status, updated_at = now(), published_at = case when p_status = 'open' then coalesce(published_at, now()) else published_at end where id = p_id;
  perform app.log('task.' || case p_status when 'open' then 'published' when 'closed' then 'closed' else 'unpublished' end, 'paid_task', p_id::text, '{}');
end $$;

create or replace function app.set_task_starter(p_task uuid, p_name text, p_b64 text) returns void language plpgsql security definer set search_path = app as $$
declare b bytea;
begin
  if not app.is_admin() then raise exception 'only an administrator can attach files to tasks'; end if;
  if not exists (select 1 from app.paid_tasks where id = p_task) then raise exception 'task not found'; end if;
  if p_b64 is null then
    delete from app.task_blobs where kind = 'starter' and ref_id = p_task;
    update app.paid_tasks set starter_name = null, starter_size = null, updated_at = now() where id = p_task;
    return;
  end if;
  if coalesce(length(trim(p_name)), 0) < 3 or p_name ~ '[/\\]' then raise exception 'give the file a plain name'; end if;
  b := decode(p_b64, 'base64');
  if octet_length(b) < 1 or octet_length(b) > 4194304 then raise exception 'a starter file can be up to 4 MB'; end if;
  insert into app.task_blobs(kind, ref_id, bytes, size_bytes) values ('starter', p_task, b, octet_length(b))
  on conflict (kind, ref_id) do update set bytes = excluded.bytes, size_bytes = excluded.size_bytes, created_at = now(), purged_at = null;
  update app.paid_tasks set starter_name = trim(p_name), starter_size = octet_length(b), updated_at = now() where id = p_task;
  perform app.log('task.starter_set', 'paid_task', p_task::text, jsonb_build_object('name', trim(p_name), 'size', octet_length(b)));
end $$;

create or replace function app.set_task_settings(p_budget_cents int, p_min_payout_cents int) returns void language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can change task settings'; end if;
  update app.task_settings set monthly_budget_cents = p_budget_cents, min_payout_cents = p_min_payout_cents, updated_at = now() where id;
  perform app.log('task.settings', 'task_settings', 'budget', jsonb_build_object('monthly_budget_cents', p_budget_cents, 'min_payout_cents', p_min_payout_cents));
end $$;

-- ---------- workers: claim, release, submit ----------
create or replace function app.claim_paid_task(p_task uuid, p_confidential_ack boolean default false) returns uuid language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); t app.paid_tasks; s app.task_settings; b jsonb; c uuid; live int;
begin
  if me is null then raise exception 'sign in required'; end if;
  perform app.expire_task_claims();
  select * into s from app.task_settings where id for update;   -- one claim at a time across the platform, so the budget holds
  select * into t from app.paid_tasks where id = p_task for update;
  if t.id is null or t.status = 'draft' then raise exception 'task not found'; end if;
  if t.status <> 'open' then raise exception 'someone else has taken this task, or it is closed'; end if;
  if not app.task_eligible(me, p_task) then raise exception 'expert work is for passport holders: pass an assessment in this field first'; end if;
  if not exists (select 1 from app.task_terms where user_id = me) then raise exception 'accept the paid task terms first'; end if;
  select count(*) into live from app.task_claims where worker_id = me and status in ('active', 'changes');
  if live >= s.max_live_claims then raise exception 'finish, submit or release the task you hold before claiming another'; end if;
  if t.confidential and not coalesce(p_confidential_ack, false) then raise exception 'this is confidential client work: confirm you will keep it confidential'; end if;
  if t.kind = 'practice' then
    b := app.task_budget();
    if (b ->> 'used_cents')::int + t.pay_cents > s.monthly_budget_cents then raise exception 'this month''s calibration tasks are fully booked: new ones open on the 1st'; end if;
  end if;
  insert into app.task_claims(task_id, worker_id, pay_cents, due_at, from_budget, confidential_ack_at)
  values (p_task, me, t.pay_cents, now() + make_interval(hours => t.hours_allowed), t.kind = 'practice', case when t.confidential then now() end) returning id into c;
  update app.paid_tasks set status = 'claimed', updated_at = now() where id = p_task;
  perform app.log('task.claimed', 'task_claim', c::text, jsonb_build_object('task', t.code, 'pay_cents', t.pay_cents));
  return c;
end $$;

create or replace function app.release_task_claim(p_claim uuid) returns void language plpgsql security definer set search_path = app as $$
declare c app.task_claims;
begin
  select * into c from app.task_claims where id = p_claim for update;
  if c.id is null or c.worker_id <> app.uid() then raise exception 'claim not found'; end if;
  if c.status not in ('active', 'changes') then raise exception 'only a task you are working on can be released'; end if;
  update app.task_claims set status = 'released', ended_at = now(), end_note = 'Released by the worker' where id = p_claim;
  update app.paid_tasks set status = 'open', updated_at = now() where id = c.task_id and status = 'claimed';
  perform app.log('task.released', 'task_claim', p_claim::text, '{}');
end $$;

-- the owner can take a task back (for example a worker who stopped answering)
create or replace function app.admin_release_task_claim(p_claim uuid, p_reason text) returns void language plpgsql security definer set search_path = app as $$
declare c app.task_claims;
begin
  if not app.is_admin() then raise exception 'only an administrator can take a task back'; end if;
  if coalesce(length(trim(p_reason)), 0) < 5 then raise exception 'say why, so the worker understands'; end if;
  select * into c from app.task_claims where id = p_claim for update;
  if c.id is null then raise exception 'claim not found'; end if;
  if c.status not in ('active', 'changes', 'submitted') then raise exception 'that claim has already ended'; end if;
  update app.task_claims set status = 'released', ended_at = now(), end_note = 'Taken back by Cupel: ' || left(trim(p_reason), 300) where id = p_claim;
  update app.paid_tasks set status = 'open', updated_at = now() where id = c.task_id and status in ('claimed', 'in_review');
  perform app.log('task.taken_back', 'task_claim', p_claim::text, jsonb_build_object('reason', left(trim(p_reason), 300)));
end $$;

-- the server has already read the zip and run the checks; the database decodes and fingerprints the bytes itself
create or replace function app.submit_task_work(p_claim uuid, p_file_name text, p_b64 text, p_manifest jsonb, p_checks jsonb, p_note text, p_overrides jsonb default '{}') returns uuid
language plpgsql security definer set search_path = app as $$
declare c app.task_claims; b bytea; v int; s uuid; pre app.task_prechecks; r jsonb; ov jsonb := '{}';
begin
  perform app.expire_task_claims();
  select * into c from app.task_claims where id = p_claim for update;
  if c.id is null or c.worker_id <> app.uid() then raise exception 'claim not found'; end if;
  if c.status = 'expired' then raise exception 'the time allowed for this task ran out, so it went back to the pool'; end if;
  if c.status not in ('active', 'changes') then raise exception 'this task is not waiting for your work'; end if;
  if coalesce((p_checks ->> 'ok')::boolean, false) is not true then raise exception 'fix the problems the checks found before submitting'; end if;
  if p_file_name !~* '\.zip$' then raise exception 'submit your work as one .zip file'; end if;
  b := decode(p_b64, 'base64');
  if octet_length(b) < 22 or octet_length(b) > 4194304 then raise exception 'the zip file must be under 4 MB'; end if;
  -- the full check must have run on this exact file; every requirement it read as not met needs the worker's explanation
  select * into pre from app.task_prechecks where claim_id = p_claim and sha256 = encode(sha256(b), 'hex');
  if pre.id is null then raise exception 'run the full check on this exact zip before submitting'; end if;
  if pre.ai_status = 'done' then
    for r in select * from jsonb_array_elements(coalesce(pre.ai_result -> 'requirements', '[]')) loop
      if r ->> 'verdict' = 'not_met' then
        if coalesce(length(trim(p_overrides ->> (r ->> 'id'))), 0) < 15 then
          raise exception 'requirement % was read as not met: fix it and run the check again, or explain in a sentence why it is met', r ->> 'id';
        end if;
        ov := ov || jsonb_build_object(r ->> 'id', left(trim(p_overrides ->> (r ->> 'id')), 1000));
      end if;
    end loop;
  end if;
  select coalesce(max(version), 0) + 1 into v from app.task_submissions where claim_id = p_claim;
  if v > 20 then raise exception 'too many versions of this task'; end if;
  insert into app.task_submissions(claim_id, version, file_name, size_bytes, sha256, manifest, checks, note, overrides, ai_status, ai_result, ai_attempts, ai_checked_at)
  values (p_claim, v, left(trim(p_file_name), 200), octet_length(b), encode(sha256(b), 'hex'), coalesce(p_manifest, '[]'), coalesce(p_checks, '{}'), left(coalesce(p_note, ''), 2000), ov,
          case pre.ai_status when 'done' then 'done' when 'off' then 'off' else 'pending' end, case when pre.ai_status = 'done' then pre.ai_result end,
          case when pre.ai_status in ('done', 'failed') then 1 else 0 end, case when pre.ai_status = 'done' then pre.created_at end)
  returning id into s;
  insert into app.task_blobs(kind, ref_id, bytes, size_bytes) values ('submission', s, b, octet_length(b));
  update app.task_claims set status = 'submitted', submitted_at = now() where id = p_claim;
  update app.paid_tasks set status = 'in_review', updated_at = now() where id = c.task_id;
  perform app.log('task.submitted', 'task_submission', s::text, jsonb_build_object('claim', p_claim, 'version', v, 'size', octet_length(b)));
  return s;
end $$;

-- ---------- the full check before submission (written by the server only, after it has checked who is asking) ----------
create or replace function app.store_task_precheck(p_claim uuid, p_sha text, p_checks jsonb, p_ai_status text, p_ai_result jsonb) returns void
language plpgsql security definer set search_path = app as $$
begin
  insert into app.task_prechecks(claim_id, sha256, checks, ai_status, ai_result) values (p_claim, lower(p_sha), coalesce(p_checks, '{}'), p_ai_status, p_ai_result)
  on conflict (claim_id, sha256) do update set checks = excluded.checks, ai_status = excluded.ai_status, ai_result = excluded.ai_result, created_at = now();
end $$;
-- how many automatic readings this claim has used (they cost money: the API allows 10 per task)
create or replace function app.task_precheck_count(p_claim uuid) returns int language sql stable security definer set search_path = app as $$
  select count(*)::int from app.task_prechecks where claim_id = p_claim and ai_status in ('done', 'failed')
$$;

-- ---------- the automatic first look (written by the server only) ----------
create or replace function app.can_run_task_ai(p_submission uuid) returns boolean language sql stable security definer set search_path = app as $$
  select app.is_admin() or exists (select 1 from app.task_submissions s join app.task_claims c on c.id = s.claim_id where s.id = p_submission and c.worker_id = app.uid())
$$;
create or replace function app.task_ai_inputs(p_submission uuid) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('ai_status', s.ai_status, 'ai_attempts', s.ai_attempts, 'ai_result', s.ai_result, 'note', s.note, 'manifest', s.manifest, 'overrides', s.overrides,
    'file_b64', encode(b.bytes, 'base64'),
    'task', jsonb_build_object('code', t.code, 'title', t.title, 'instructions', t.instructions, 'context', t.context, 'requirements', t.requirements, 'examples', t.examples,
      'constraints', t.constraints, 'deliverable', t.deliverable, 'rubric', t.rubric,
      'required_files', t.required_files, 'level', t.level, 'domain', d.name))
  from app.task_submissions s join app.task_claims c on c.id = s.claim_id join app.paid_tasks t on t.id = c.task_id join app.domains d on d.id = t.domain_id
  left join app.task_blobs b on b.kind = 'submission' and b.ref_id = s.id
  where s.id = p_submission
$$;
create or replace function app.store_task_ai(p_submission uuid, p_status text, p_result jsonb) returns void language plpgsql security definer set search_path = app as $$
begin
  if p_status not in ('done', 'failed', 'off') then raise exception 'unknown first-look status'; end if;
  update app.task_submissions set ai_status = p_status, ai_result = p_result, ai_attempts = ai_attempts + case when p_status = 'off' then 0 else 1 end, ai_checked_at = now()
  where id = p_submission;
end $$;

-- ---------- the owner: review ----------
create or replace function app.review_task_submission(p_submission uuid, p_decision text, p_score int, p_feedback text, p_reopen boolean default true) returns void
language plpgsql security definer set search_path = app as $$
declare s app.task_submissions; c app.task_claims; latest int;
begin
  if not app.is_admin() then raise exception 'only an administrator can review paid tasks'; end if;
  select * into s from app.task_submissions where id = p_submission;
  if s.id is null then raise exception 'submission not found'; end if;
  select * into c from app.task_claims where id = s.claim_id for update;
  if c.worker_id = app.uid() then raise exception 'you cannot review your own work'; end if;
  if c.status <> 'submitted' then raise exception 'this submission is not waiting for review'; end if;
  select max(version) into latest from app.task_submissions where claim_id = c.id;
  if s.version <> latest then raise exception 'review the latest version of this work'; end if;
  if p_decision not in ('accepted', 'changes', 'rejected') then raise exception 'decide accepted, changes or rejected'; end if;
  if p_decision = 'accepted' and (p_score is null or p_score not between 1 and 5) then raise exception 'give a score from 1 to 5 when accepting'; end if;
  if coalesce(length(trim(p_feedback)), 0) < 5 then raise exception 'write feedback the worker can learn from'; end if;
  insert into app.task_reviews(submission_id, reviewer_id, decision, score, feedback) values (p_submission, app.uid(), p_decision, p_score, left(trim(p_feedback), 4000));
  if p_decision = 'accepted' then
    update app.task_claims set status = 'accepted', ended_at = now() where id = c.id;
    update app.paid_tasks set status = 'done', updated_at = now() where id = c.task_id;
    insert into app.task_earnings(claim_id, worker_id, amount_cents) values (c.id, c.worker_id, c.pay_cents);
  elsif p_decision = 'changes' then
    update app.task_claims set status = 'changes', due_at = greatest(due_at, now() + interval '72 hours') where id = c.id;
    update app.paid_tasks set status = 'claimed', updated_at = now() where id = c.task_id;
  else
    update app.task_claims set status = 'rejected', ended_at = now() where id = c.id;
    update app.paid_tasks set status = case when coalesce(p_reopen, true) then 'open' else 'closed' end, updated_at = now() where id = c.task_id;
  end if;
  perform app.log('task.reviewed', 'task_submission', p_submission::text, jsonb_build_object('decision', p_decision, 'score', p_score));
end $$;

-- ---------- payouts ----------
create or replace function app.request_task_payout(p_method text, p_destination text) returns uuid language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); avail int; minp int; dest text := trim(coalesce(p_destination, '')); p uuid;
begin
  if me is null then raise exception 'sign in required'; end if;
  if p_method = 'paypal' then
    if dest !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'give the email address of your PayPal account'; end if;
    dest := lower(dest);
  elsif p_method = 'mpesa' then
    dest := regexp_replace(dest, '[\s-]', '', 'g');
    if dest !~ '^(\+?254|0)(7|1)[0-9]{8}$' then raise exception 'give a Kenyan M-PESA number such as 0712 345 678'; end if;
  else raise exception 'choose PayPal or M-PESA'; end if;
  if exists (select 1 from app.task_payouts where worker_id = me and status = 'requested') then raise exception 'you already have a payout waiting'; end if;
  select coalesce(sum(amount_cents), 0) into avail from app.task_earnings where worker_id = me and payout_id is null;
  select min_payout_cents into minp from app.task_settings where id;
  if avail < minp then raise exception 'you can ask for a payout once you have earned at least $%', to_char(minp / 100.0, 'FM999990.00'); end if;
  insert into app.task_payouts(worker_id, amount_cents, method, destination) values (me, avail, p_method, dest) returning id into p;
  update app.task_earnings set payout_id = p where worker_id = me and payout_id is null;
  perform app.log('task.payout_requested', 'task_payout', p::text, jsonb_build_object('amount_cents', avail, 'method', p_method));
  return p;
end $$;

create or replace function app.mark_task_payout_paid(p_payout uuid, p_reference text, p_note text default '') returns void language plpgsql security definer set search_path = app as $$
declare x app.task_payouts;
begin
  if not app.is_admin() then raise exception 'only an administrator can record payouts'; end if;
  select * into x from app.task_payouts where id = p_payout for update;
  if x.id is null then raise exception 'payout not found'; end if;
  if x.status <> 'requested' then raise exception 'this payout is not waiting'; end if;
  if coalesce(length(trim(p_reference)), 0) < 4 then raise exception 'give the PayPal or M-PESA transaction code'; end if;
  update app.task_payouts set status = 'paid', decided_at = now(), decided_by = app.uid(), reference = upper(trim(p_reference)), note = left(coalesce(p_note, ''), 500) where id = p_payout;
  perform app.log('task.payout_paid', 'task_payout', p_payout::text, jsonb_build_object('amount_cents', x.amount_cents, 'reference', upper(trim(p_reference))));
end $$;

create or replace function app.reject_task_payout(p_payout uuid, p_reason text) returns void language plpgsql security definer set search_path = app as $$
declare x app.task_payouts;
begin
  if not app.is_admin() then raise exception 'only an administrator can record payouts'; end if;
  if coalesce(length(trim(p_reason)), 0) < 5 then raise exception 'say why, so the worker can fix it'; end if;
  select * into x from app.task_payouts where id = p_payout for update;
  if x.id is null then raise exception 'payout not found'; end if;
  if x.status <> 'requested' then raise exception 'this payout is not waiting'; end if;
  update app.task_payouts set status = 'rejected', decided_at = now(), decided_by = app.uid(), note = left(trim(p_reason), 500) where id = p_payout;
  update app.task_earnings set payout_id = null where payout_id = p_payout;
  perform app.log('task.payout_rejected', 'task_payout', p_payout::text, jsonb_build_object('reason', left(trim(p_reason), 500)));
end $$;

-- ---------- files ----------
-- a submission file: its worker or an administrator. A starter file: an administrator, or the worker holding the task.
create or replace function app.task_file(p_kind text, p_ref uuid) returns jsonb language plpgsql stable security definer set search_path = app as $$
declare me uuid := app.uid(); ok boolean := false; nm text; b app.task_blobs;
begin
  if p_kind = 'submission' then
    select s.file_name, app.is_admin() or c.worker_id = me into nm, ok
      from app.task_submissions s join app.task_claims c on c.id = s.claim_id where s.id = p_ref;
  elsif p_kind = 'starter' then
    select t.starter_name, app.is_admin() or exists (select 1 from app.task_claims c where c.task_id = t.id and c.worker_id = me and c.status in ('active', 'changes', 'submitted'))
      into nm, ok from app.paid_tasks t where t.id = p_ref;
  end if;
  if not coalesce(ok, false) then raise exception 'file not found'; end if;
  select * into b from app.task_blobs where kind = p_kind and ref_id = p_ref;
  if b.ref_id is null then raise exception 'file not found'; end if;
  if b.bytes is null then raise exception 'this file was deleted after 90 days'; end if;
  return jsonb_build_object('file_name', nm, 'size', b.size_bytes, 'b64', encode(b.bytes, 'base64'));
end $$;

-- submission files are deleted 90 days after the work was decided; the record, checks and review stay
create or replace function app.purge_old_task_files() returns int language plpgsql security definer set search_path = app as $$
declare n int;
begin
  if not app.is_admin() then raise exception 'only an administrator can purge files'; end if;
  update app.task_blobs b set bytes = null, purged_at = now()
  from app.task_submissions s join app.task_claims c on c.id = s.claim_id
  where b.kind = 'submission' and b.ref_id = s.id and b.bytes is not null and c.ended_at is not null and c.ended_at < now() - interval '90 days';
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------- reads ----------
create or replace function app.task_json(t app.paid_tasks, full_detail boolean) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('id', t.id, 'code', t.code, 'title', t.title, 'summary', t.summary, 'domain_id', t.domain_id,
    'domain', (select name from app.domains where id = t.domain_id), 'also_open_to', t.also_open_to, 'pay_cents', t.pay_cents, 'level', t.level,
    'hours_allowed', t.hours_allowed, 'est_minutes', t.est_minutes, 'status', t.status, 'required_files', t.required_files, 'kind', t.kind, 'confidential', t.confidential,
    'starter', case when t.starter_name is null then null else jsonb_build_object('name', t.starter_name, 'size', t.starter_size) end)
  || case when full_detail then jsonb_build_object('instructions', t.instructions, 'context', t.context, 'requirements', t.requirements, 'examples', t.examples,
       'constraints', t.constraints, 'deliverable', t.deliverable, 'rubric', t.rubric) else '{}'::jsonb end
$$;

-- the worker-facing first look: the owner-only fields are removed
create or replace function app.ai_for_worker(r jsonb) returns jsonb language sql immutable as $$
  select case when r is null then null else r - 'suggested_score' - 'reviewer_notes' - 'model' - 'usage' end
$$;

create or replace function app.task_pool() returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); b jsonb;
begin
  if me is null then raise exception 'sign in required'; end if;
  perform app.expire_task_claims();
  b := app.task_budget();
  return jsonb_build_object(
    'terms_accepted', (select jsonb_build_object('version', version, 'accepted_at', accepted_at) from app.task_terms where user_id = me),
    'passport_domains', (select coalesce(jsonb_agg(distinct p.domain_id), '[]') from app.passports p where p.expert_id = me and p.status = 'active' and p.expires_at > now()),
    'fully_booked', (b ->> 'left_cents')::int < 100,
    'min_payout_cents', (b ->> 'min_payout_cents')::int,
    'tasks', (select coalesce(jsonb_agg(app.task_json(t, app.task_eligible(me, t.id)) || jsonb_build_object('eligible', app.task_eligible(me, t.id),
                'bookable', t.kind = 'project' or (b ->> 'left_cents')::int >= t.pay_cents) order by t.kind = 'project' desc, t.pay_cents desc, t.published_at), '[]')
              from app.paid_tasks t where t.status = 'open'),
    'in_progress', (select count(*) from app.paid_tasks where status in ('claimed', 'in_review')),
    'done', (select count(*) from app.paid_tasks where status = 'done'));
end $$;

create or replace function app.my_task_summary() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object(
    'accepted', (select count(*) from app.task_claims where worker_id = app.uid() and status = 'accepted'),
    'avg_score', (select round(avg(r.score), 1) from app.task_reviews r join app.task_submissions s on s.id = r.submission_id join app.task_claims c on c.id = s.claim_id where c.worker_id = app.uid() and r.decision = 'accepted'),
    'live', (select count(*) from app.task_claims where worker_id = app.uid() and status in ('active', 'changes', 'submitted')),
    'available_cents', (select coalesce(sum(amount_cents), 0) from app.task_earnings where worker_id = app.uid() and payout_id is null),
    'earned_cents', (select coalesce(sum(amount_cents), 0) from app.task_earnings where worker_id = app.uid()))
$$;

create or replace function app.my_task_work() returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid();
begin
  if me is null then raise exception 'sign in required'; end if;
  perform app.expire_task_claims();
  return jsonb_build_object(
    'summary', app.my_task_summary(),
    'claims', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'status', c.status, 'pay_cents', c.pay_cents, 'claimed_at', c.claimed_at, 'due_at', c.due_at,
        'submitted_at', c.submitted_at, 'ended_at', c.ended_at, 'end_note', c.end_note, 'checks_used', app.task_precheck_count(c.id),
        'task', app.task_json(t, true),
        'submissions', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'version', s.version, 'file_name', s.file_name, 'size_bytes', s.size_bytes, 'sha256', s.sha256,
             'manifest', s.manifest, 'checks', s.checks, 'note', s.note, 'overrides', s.overrides, 'ai_status', s.ai_status, 'ai', app.ai_for_worker(s.ai_result), 'ai_checked_at', s.ai_checked_at,
             'submitted_at', s.submitted_at,
             'review', (select jsonb_build_object('decision', r.decision, 'score', r.score, 'feedback', r.feedback, 'decided_at', r.decided_at) from app.task_reviews r where r.submission_id = s.id))
             order by s.version desc), '[]') from app.task_submissions s where s.claim_id = c.id),
        'earning', (select jsonb_build_object('amount_cents', e.amount_cents, 'earned_at', e.earned_at, 'payout_status', p.status, 'paid_at', p.decided_at)
                    from app.task_earnings e left join app.task_payouts p on p.id = e.payout_id where e.claim_id = c.id))
        order by c.claimed_at desc), '[]')
      from app.task_claims c join app.paid_tasks t on t.id = c.task_id where c.worker_id = me),
    'payouts', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'amount_cents', p.amount_cents, 'method', p.method, 'destination', p.destination, 'status', p.status,
        'requested_at', p.requested_at, 'decided_at', p.decided_at, 'reference', p.reference, 'note', p.note) order by p.requested_at desc), '[]')
      from app.task_payouts p where p.worker_id = me),
    'min_payout_cents', (select min_payout_cents from app.task_settings where id),
    'terms_accepted', (select jsonb_build_object('version', version, 'accepted_at', accepted_at) from app.task_terms where user_id = me));
end $$;

create or replace function app.admin_task_board() returns jsonb language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see the task board'; end if;
  perform app.expire_task_claims();
  return jsonb_build_object(
    'budget', app.task_budget(),
    'tasks', (select coalesce(jsonb_agg(app.task_json(t, true) || jsonb_build_object('created_at', t.created_at, 'published_at', t.published_at, 'reviewer_notes', t.reviewer_notes,
        'project', (select jsonb_build_object('id', pj.id, 'title', pj.title, 'org', o.name) from app.projects pj join app.organizations o on o.id = pj.org_id where pj.id = t.project_id),
        'holder', (select jsonb_build_object('claim_id', c.id, 'name', pr.full_name, 'email', pr.email, 'status', c.status, 'due_at', c.due_at, 'claimed_at', c.claimed_at)
                   from app.task_claims c join app.profiles pr on pr.id = c.worker_id where c.task_id = t.id and c.status in ('active', 'changes', 'submitted')),
        'history', (select count(*) from app.task_claims c where c.task_id = t.id))
        order by case t.status when 'in_review' then 0 when 'claimed' then 1 when 'open' then 2 when 'draft' then 3 when 'done' then 4 else 5 end, t.code), '[]')
      from app.paid_tasks t),
    'reviews', (select coalesce(jsonb_agg(jsonb_build_object('submission_id', s.id, 'claim_id', c.id, 'version', s.version, 'file_name', s.file_name, 'size_bytes', s.size_bytes,
        'sha256', s.sha256, 'manifest', s.manifest, 'checks', s.checks, 'note', s.note, 'overrides', s.overrides, 'ai_status', s.ai_status, 'ai', s.ai_result, 'submitted_at', s.submitted_at,
        'worker', jsonb_build_object('id', pr.id, 'name', pr.full_name, 'email', pr.email,
          'passports', (select coalesce(jsonb_agg(p.public_code), '[]') from app.passports p where p.expert_id = pr.id and p.status = 'active'),
          'accepted_before', (select count(*) from app.task_claims x where x.worker_id = pr.id and x.status = 'accepted')),
        'task', app.task_json(t, true) || jsonb_build_object('reviewer_notes', t.reviewer_notes,
          'project', (select jsonb_build_object('title', pj.title, 'org', o.name) from app.projects pj join app.organizations o on o.id = pj.org_id where pj.id = t.project_id)),
        'earlier', (select coalesce(jsonb_agg(jsonb_build_object('version', s2.version, 'decision', r.decision, 'feedback', r.feedback, 'decided_at', r.decided_at) order by s2.version), '[]')
                    from app.task_submissions s2 join app.task_reviews r on r.submission_id = s2.id where s2.claim_id = c.id))
        order by s.submitted_at), '[]')
      from app.task_claims c join app.task_submissions s on s.claim_id = c.id and s.version = (select max(version) from app.task_submissions where claim_id = c.id)
      join app.paid_tasks t on t.id = c.task_id join app.profiles pr on pr.id = c.worker_id where c.status = 'submitted'),
    'payouts', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'worker', pr.full_name, 'email', pr.email, 'amount_cents', p.amount_cents, 'method', p.method,
        'destination', p.destination, 'status', p.status, 'requested_at', p.requested_at, 'decided_at', p.decided_at, 'reference', p.reference, 'note', p.note,
        'tasks', (select coalesce(jsonb_agg(t.code order by t.code), '[]') from app.task_earnings e join app.task_claims c on c.id = e.claim_id join app.paid_tasks t on t.id = c.task_id where e.payout_id = p.id))
        order by (p.status = 'requested') desc, p.requested_at desc), '[]')
      from app.task_payouts p join app.profiles pr on pr.id = p.worker_id where p.status = 'requested' or p.requested_at > now() - interval '60 days'),
    'owed_cents', (select coalesce(sum(e.amount_cents), 0) from app.task_earnings e left join app.task_payouts p on p.id = e.payout_id where p.id is null or p.status = 'requested'),
    'paid_cents', (select coalesce(sum(amount_cents), 0) from app.task_payouts where status = 'paid'));
end $$;

-- client projects the owner can attach a task to
create or replace function app.task_project_choices() returns jsonb language sql stable security definer set search_path = app as $$
  select case when app.is_admin() then coalesce((select jsonb_agg(jsonb_build_object('id', pj.id, 'title', pj.title, 'org', o.name, 'status', pj.status) order by pj.created_at desc)
    from app.projects pj join app.organizations o on o.id = pj.org_id where pj.status <> 'closed'), '[]') else '[]'::jsonb end
$$;

-- what the public site shows to draw experts in: counts and pay only, no task content
create or replace function app.task_public_stats() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('open', count(*) filter (where status = 'open'), 'min_pay_cents', min(pay_cents) filter (where status = 'open'),
    'max_pay_cents', max(pay_cents) filter (where status = 'open'), 'done', count(*) filter (where status = 'done'),
    'fields', coalesce((select jsonb_agg(distinct d.name) from app.paid_tasks x join app.domains d on d.id = x.domain_id where x.status = 'open'), '[]'))
  from app.paid_tasks
$$;

-- counts for the owner's "needs action" list
create or replace function app.task_queue_counts() returns jsonb language sql stable security definer set search_path = app as $$
  select case when app.is_admin() then jsonb_build_object(
    'reviews', (select count(*) from app.task_claims where status = 'submitted'),
    'payouts', (select count(*) from app.task_payouts where status = 'requested')) else '{}'::jsonb end
$$;

-- ---------- the passport shows accepted paid work in its field ----------
create or replace view app.passport_verifications with (security_barrier = true) as
  select p.public_code, d.name as domain, s.name as specialisation, p.level,
         case when p.status = 'active' and p.expires_at < now() then 'expired' else p.status end as status,
         p.issued_at, p.expires_at,
         (select count(*)::int from app.task_claims c join app.paid_tasks t on t.id = c.task_id
            where c.worker_id = p.expert_id and c.status = 'accepted' and t.domain_id = p.domain_id) as tasks_accepted,
         (select round(avg(r.score), 1) from app.task_reviews r join app.task_submissions sb on sb.id = r.submission_id join app.task_claims c on c.id = sb.claim_id
            join app.paid_tasks t on t.id = c.task_id where c.worker_id = p.expert_id and r.decision = 'accepted' and t.domain_id = p.domain_id) as task_avg_score
  from app.passports p join app.domains d on d.id = p.domain_id left join app.specialisations s on s.id = p.specialisation_id;
grant select on app.passport_verifications to anon, authenticated;

-- ---------- privileges ----------
revoke all on app.task_settings, app.paid_tasks, app.task_claims, app.task_submissions, app.task_blobs, app.task_prechecks, app.task_reviews, app.task_payouts, app.task_earnings, app.task_terms from anon, authenticated;
revoke execute on function app.task_month_start(), app.task_budget(), app.task_eligible(uuid, uuid), app.expire_task_claims(), app.accept_task_terms(text),
  app.save_paid_task(uuid, jsonb), app.set_paid_task_status(uuid, text), app.set_task_starter(uuid, text, text), app.set_task_settings(int, int),
  app.claim_paid_task(uuid, boolean), app.release_task_claim(uuid), app.admin_release_task_claim(uuid, text), app.submit_task_work(uuid, text, text, jsonb, jsonb, text, jsonb),
  app.task_project_choices(), app.store_task_precheck(uuid, text, jsonb, text, jsonb), app.task_precheck_count(uuid), app.task_public_stats(), app.can_run_task_ai(uuid), app.task_ai_inputs(uuid), app.store_task_ai(uuid, text, jsonb), app.review_task_submission(uuid, text, int, text, boolean),
  app.request_task_payout(text, text), app.mark_task_payout_paid(uuid, text, text), app.reject_task_payout(uuid, text), app.task_file(text, uuid),
  app.purge_old_task_files(), app.task_json(app.paid_tasks, boolean), app.task_pool(), app.my_task_summary(), app.my_task_work(), app.admin_task_board(), app.task_queue_counts() from public;
grant execute on function app.task_month_start(), app.accept_task_terms(text), app.save_paid_task(uuid, jsonb), app.set_paid_task_status(uuid, text),
  app.set_task_starter(uuid, text, text), app.set_task_settings(int, int), app.claim_paid_task(uuid, boolean), app.release_task_claim(uuid), app.task_project_choices(),
  app.admin_release_task_claim(uuid, text), app.submit_task_work(uuid, text, text, jsonb, jsonb, text, jsonb), app.can_run_task_ai(uuid),
  app.review_task_submission(uuid, text, int, text, boolean), app.request_task_payout(text, text), app.mark_task_payout_paid(uuid, text, text),
  app.reject_task_payout(uuid, text), app.task_file(text, uuid), app.purge_old_task_files(), app.task_pool(), app.my_task_summary(), app.my_task_work(),
  app.admin_task_board(), app.ai_for_worker(jsonb), app.task_queue_counts() to authenticated;
grant execute on function app.task_ai_inputs(uuid), app.store_task_ai(uuid, text, jsonb), app.store_task_precheck(uuid, text, jsonb, text, jsonb), app.task_month_start() to service_role;
grant execute on function app.task_public_stats() to anon, authenticated;
