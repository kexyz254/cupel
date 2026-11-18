-- Cupel 2.4: starter tasks. Free tasks anyone signed in can take, without a passport, written and reviewed to the same
-- standard as paid work. Many people can work on the same starter task, each once. Three accepted starter tasks in a
-- field (each scored at least 3, average at least 4, by Cupel's review) issue a passport in that field, marked as earned
-- through reviewed work; paid tasks in that field then open to them.

-- ---------- settings ----------
alter table app.task_settings add column if not exists starter_needed int not null default 3 check (starter_needed between 1 and 10);
alter table app.task_settings add column if not exists starter_min_avg numeric(3, 2) not null default 4.00 check (starter_min_avg between 1 and 5);
alter table app.task_settings add column if not exists starter_min_score int not null default 3 check (starter_min_score between 1 and 5);

-- ---------- tasks and claims ----------
alter table app.paid_tasks drop constraint if exists paid_tasks_kind_check;
alter table app.paid_tasks add constraint paid_tasks_kind_check check (kind in ('practice', 'project', 'starter'));
alter table app.paid_tasks drop constraint if exists paid_tasks_pay_cents_check;
alter table app.paid_tasks add constraint paid_tasks_pay_cents_check check (pay_cents between 0 and 50000 and (kind = 'starter') = (pay_cents = 0));
alter table app.task_claims drop constraint if exists task_claims_pay_cents_check;
alter table app.task_claims add constraint task_claims_pay_cents_check check (pay_cents between 0 and 50000);
alter table app.task_claims add column if not exists multi boolean not null default false;   -- a starter task: many people, each once
drop index if exists app.task_claims_one_live;
create unique index if not exists task_claims_one_live on app.task_claims(task_id) where status in ('active', 'submitted', 'changes') and not multi;
create unique index if not exists task_claims_starter_once on app.task_claims(task_id, worker_id) where multi and status in ('active', 'submitted', 'changes', 'accepted');

-- a starter task stays open while people work on it; only Cupel drafts, opens or closes it
create or replace function app.keep_starter_open() returns trigger language plpgsql as $$
begin
  if old.kind = 'starter' and new.kind = 'starter' and new.status in ('claimed', 'in_review', 'done') then new.status := old.status; end if;
  return new;
end $$;
drop trigger if exists starter_stays_open on app.paid_tasks;
create trigger starter_stays_open before update of status on app.paid_tasks for each row execute function app.keep_starter_open();

-- starter work earns nothing: the zero-pay earning is not written
create or replace function app.skip_zero_earning() returns trigger language plpgsql as $$
begin if new.amount_cents = 0 then return null; end if; return new; end $$;
drop trigger if exists zero_earning_skip on app.task_earnings;
create trigger zero_earning_skip before insert on app.task_earnings for each row execute function app.skip_zero_earning();

-- ---------- passports earned through reviewed work ----------
alter table app.passports alter column assignment_id drop not null;
alter table app.passports add column if not exists basis text not null default 'assessment' check (basis in ('assessment', 'starter_tasks'));
alter table app.passports add column if not exists basis_detail jsonb;

create or replace function app.starter_progress(p_user uuid) returns jsonb language sql stable security definer set search_path = app as $$
  with s as (select * from app.task_settings where id),
       acc as (select t.domain_id, r.score from app.task_claims c join app.paid_tasks t on t.id = c.task_id and t.kind = 'starter'
               join lateral (select rv.score from app.task_reviews rv join app.task_submissions sb on sb.id = rv.submission_id
                             where sb.claim_id = c.id and rv.decision = 'accepted' order by rv.decided_at desc limit 1) r on true
               where c.worker_id = p_user and c.status = 'accepted'),
       doms as (select distinct domain_id from app.paid_tasks where kind = 'starter' and status = 'open' union select domain_id from acc)
  select coalesce(jsonb_agg(jsonb_build_object('domain_id', d.domain_id, 'domain', (select name from app.domains where id = d.domain_id),
      'accepted', (select count(*) from acc where acc.domain_id = d.domain_id),
      'qualifying', (select count(*) from acc, s where acc.domain_id = d.domain_id and acc.score >= s.starter_min_score),
      'avg_score', (select round(avg(score), 2) from acc where acc.domain_id = d.domain_id),
      'needed', (select starter_needed from s), 'min_avg', (select starter_min_avg from s), 'min_score', (select starter_min_score from s),
      'open_tasks', (select count(*) from app.paid_tasks t where t.kind = 'starter' and t.status = 'open' and t.domain_id = d.domain_id),
      'passport', (select public_code from app.passports p where p.expert_id = p_user and p.domain_id = d.domain_id and p.status = 'active' and p.expires_at > now() order by p.issued_at desc limit 1))
    order by d.domain_id), '[]')
  from doms d
$$;

-- when a starter task is accepted, check whether the person has earned a passport in its field
create or replace function app.on_starter_accepted() returns trigger language plpgsql security definer set search_path = app as $$
declare t app.paid_tasks; s app.task_settings; n int; av numeric; mn int; code text; ids text[];
begin
  if new.status <> 'accepted' or old.status = 'accepted' then return new; end if;
  select * into t from app.paid_tasks where id = new.task_id;
  if t.kind <> 'starter' then return new; end if;
  if exists (select 1 from app.passports where expert_id = new.worker_id and domain_id = t.domain_id and status = 'active' and expires_at > now()) then return new; end if;
  select * into s from app.task_settings where id;
  select count(*), avg(r.score), min(r.score), array_agg(x.code order by x.code) into n, av, mn, ids
  from app.task_claims c join app.paid_tasks x on x.id = c.task_id and x.kind = 'starter' and x.domain_id = t.domain_id
  join lateral (select rv.score from app.task_reviews rv join app.task_submissions sb on sb.id = rv.submission_id where sb.claim_id = c.id and rv.decision = 'accepted' order by rv.decided_at desc limit 1) r on true
  where c.worker_id = new.worker_id and c.status = 'accepted' and r.score >= s.starter_min_score;
  if n < s.starter_needed or av < s.starter_min_avg then return new; end if;
  insert into app.expert_profiles(user_id, headline, status) values (new.worker_id, 'Verified through reviewed starter work', 'verified')
  on conflict (user_id) do update set status = case when app.expert_profiles.status in ('suspended') then app.expert_profiles.status else 'verified' end;
  loop
    code := 'CP-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 10));
    exit when not exists (select 1 from app.passports where public_code = code);
  end loop;
  insert into app.passports(public_code, expert_id, domain_id, assignment_id, weighted_score, level, expires_at, basis, basis_detail)
  values (code, new.worker_id, t.domain_id, null, round(av - 1, 3), 'verified', now() + interval '1 year', 'starter_tasks',
          jsonb_build_object('tasks', ids, 'count', n, 'avg_score', round(av, 2)));
  perform app.log('passport.issued_by_starter_tasks', 'passport', code, jsonb_build_object('expert', new.worker_id, 'domain', t.domain_id, 'tasks', ids, 'avg_score', round(av, 2)));
  return new;
end $$;
drop trigger if exists starter_passport on app.task_claims;
create trigger starter_passport after update of status on app.task_claims for each row execute function app.on_starter_accepted();

-- the public check says how a passport was earned
create or replace view app.passport_verifications with (security_barrier = true) as
  select p.public_code, d.name as domain, s.name as specialisation, p.level,
         case when p.status = 'active' and p.expires_at < now() then 'expired' else p.status end as status,
         p.issued_at, p.expires_at,
         (select count(*)::int from app.task_claims c join app.paid_tasks t on t.id = c.task_id
            where c.worker_id = p.expert_id and c.status = 'accepted' and t.domain_id = p.domain_id and t.kind <> 'starter') as tasks_accepted,
         (select round(avg(r.score), 1) from app.task_reviews r join app.task_submissions sb on sb.id = r.submission_id join app.task_claims c on c.id = sb.claim_id
            join app.paid_tasks t on t.id = c.task_id where c.worker_id = p.expert_id and r.decision = 'accepted' and t.domain_id = p.domain_id and t.kind <> 'starter') as task_avg_score,
         p.basis, case when p.basis = 'starter_tasks' then (p.basis_detail ->> 'count')::int end as starter_tasks,
         case when p.basis = 'starter_tasks' then (p.basis_detail ->> 'avg_score')::numeric end as starter_avg_score
  from app.passports p join app.domains d on d.id = p.domain_id left join app.specialisations s on s.id = p.specialisation_id;
grant select on app.passport_verifications to anon, authenticated;

-- ---------- eligibility, claiming and the pool ----------
create or replace function app.task_eligible(p_user uuid, p_task uuid) returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.paid_tasks t where t.id = p_task and t.kind = 'starter')
      or exists (select 1 from app.passports p join app.paid_tasks t on t.id = p_task
                 where p.expert_id = p_user and p.status = 'active' and p.expires_at > now()
                   and (p.domain_id = t.domain_id or p.domain_id = any(t.also_open_to)))
$$;

create or replace function app.claim_paid_task(p_task uuid, p_confidential_ack boolean default false) returns uuid language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); t app.paid_tasks; s app.task_settings; b jsonb; c uuid; live int;
begin
  if me is null then raise exception 'sign in required'; end if;
  perform app.expire_task_claims();
  select * into s from app.task_settings where id for update;   -- one claim at a time across the platform, so the budget holds
  select * into t from app.paid_tasks where id = p_task for update;
  if t.id is null or t.status = 'draft' then raise exception 'task not found'; end if;
  if t.status <> 'open' then raise exception 'someone else has taken this task, or it is closed'; end if;
  if not app.task_eligible(me, p_task) then raise exception 'expert work is for passport holders: pass an assessment in this field first, or complete starter tasks in it'; end if;
  if not exists (select 1 from app.task_terms where user_id = me and version = s.terms_version) then raise exception 'accept the expert work terms first (they were updated)'; end if;
  if t.kind = 'starter' and exists (select 1 from app.task_claims where task_id = p_task and worker_id = me and status in ('active', 'submitted', 'changes', 'accepted')) then
    raise exception 'you have already done or are doing this starter task';
  end if;
  if t.project_id is not null and exists (select 1 from app.org_members m join app.projects pj on pj.org_id = m.org_id where pj.id = t.project_id and m.user_id = me) then
    raise exception 'this task is for a business you belong to, so another expert must do it';
  end if;
  select count(*) into live from app.task_claims where worker_id = me and status in ('active', 'changes');
  if live >= s.max_live_claims then raise exception 'finish, submit or release the task you hold before claiming another'; end if;
  if t.confidential and not coalesce(p_confidential_ack, false) then raise exception 'this is confidential client work: confirm you will keep it confidential'; end if;
  if t.kind = 'practice' then
    b := app.task_budget();
    if (b ->> 'used_cents')::int + t.pay_cents > s.monthly_budget_cents then raise exception 'this month''s calibration tasks are fully booked: new ones open on the 1st'; end if;
  end if;
  insert into app.task_claims(task_id, worker_id, pay_cents, due_at, from_budget, confidential_ack_at, multi)
  values (p_task, me, t.pay_cents, now() + make_interval(hours => t.hours_allowed), t.kind = 'practice', case when t.confidential then now() end, t.kind = 'starter') returning id into c;
  update app.paid_tasks set status = 'claimed', updated_at = now() where id = p_task;   -- a starter task stays open (trigger)
  perform app.log('task.claimed', 'task_claim', c::text, jsonb_build_object('task', t.code, 'pay_cents', t.pay_cents, 'kind', t.kind));
  return c;
end $$;

create or replace function app.task_pool() returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); b jsonb;
begin
  if me is null then raise exception 'sign in required'; end if;
  perform app.expire_task_claims();
  b := app.task_budget();
  return jsonb_build_object(
    'terms_version', (select terms_version from app.task_settings where id),
    'terms_accepted', (select jsonb_build_object('version', version, 'accepted_at', accepted_at) from app.task_terms where user_id = me and version = (select terms_version from app.task_settings where id)),
    'passport_domains', (select coalesce(jsonb_agg(distinct p.domain_id), '[]') from app.passports p where p.expert_id = me and p.status = 'active' and p.expires_at > now()),
    'fully_booked', (b ->> 'left_cents')::int < 100,
    'min_payout_cents', (b ->> 'min_payout_cents')::int,
    'starter', app.starter_progress(me),
    'tasks', (select coalesce(jsonb_agg(app.task_json(t, app.task_eligible(me, t.id)) || jsonb_build_object('eligible', app.task_eligible(me, t.id),
                'bookable', t.kind in ('project', 'starter') or (b ->> 'left_cents')::int >= t.pay_cents,
                'mine', (select c.status from app.task_claims c where c.task_id = t.id and c.worker_id = me and c.status in ('active', 'submitted', 'changes', 'accepted') order by c.claimed_at desc limit 1),
                'working', case when t.kind = 'starter' then (select count(*) from app.task_claims c where c.task_id = t.id and c.status in ('active', 'submitted', 'changes')) end,
                'done_count', case when t.kind = 'starter' then (select count(*) from app.task_claims c where c.task_id = t.id and c.status = 'accepted') end)
                order by t.kind = 'project' desc, t.kind = 'starter', t.pay_cents desc, t.published_at), '[]')
              from app.paid_tasks t where t.status = 'open'
                and not exists (select 1 from app.org_members m join app.projects pj on pj.org_id = m.org_id where pj.id = t.project_id and m.user_id = me)),
    'in_progress', (select count(*) from app.paid_tasks where status in ('claimed', 'in_review')),
    'done', (select count(*) from app.paid_tasks where status = 'done'));
end $$;

-- the owner's board: a starter task can be held by many people at once
create or replace function app.admin_task_board() returns jsonb language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see the task board'; end if;
  perform app.expire_task_claims();
  perform app.settle_work();
  return jsonb_build_object(
    'budget', app.task_budget(),
    'fee_pct', (select client_fee_pct from app.task_settings where id),
    'starter_rule', (select jsonb_build_object('needed', starter_needed, 'min_avg', starter_min_avg, 'min_score', starter_min_score) from app.task_settings where id),
    'tasks', (select coalesce(jsonb_agg(app.task_json(t, true) || jsonb_build_object('created_at', t.created_at, 'published_at', t.published_at, 'reviewer_notes', t.reviewer_notes,
        'in_order', t.in_order_at is not null, 'cancelled_at', t.cancelled_at,
        'project', (select jsonb_build_object('id', pj.id, 'title', pj.title, 'org', o.name, 'kind', pj.kind, 'status', pj.status) from app.projects pj join app.organizations o on o.id = pj.org_id where pj.id = t.project_id),
        'holder', case when t.kind <> 'starter' then (select jsonb_build_object('claim_id', c.id, 'name', pr.full_name, 'email', pr.email, 'status', c.status, 'due_at', c.due_at, 'claimed_at', c.claimed_at)
                   from app.task_claims c join app.profiles pr on pr.id = c.worker_id where c.task_id = t.id and c.status in ('active', 'changes', 'submitted') limit 1) end,
        'working', case when t.kind = 'starter' then (select count(*) from app.task_claims c where c.task_id = t.id and c.status in ('active', 'changes', 'submitted')) end,
        'done_count', case when t.kind = 'starter' then (select count(*) from app.task_claims c where c.task_id = t.id and c.status = 'accepted') end,
        'history', (select count(*) from app.task_claims c where c.task_id = t.id))
        order by case t.status when 'in_review' then 0 when 'claimed' then 1 when 'open' then 2 when 'draft' then 3 when 'done' then 4 else 5 end, t.code), '[]')
      from app.paid_tasks t),
    'reviews', (select coalesce(jsonb_agg(jsonb_build_object('submission_id', s.id, 'claim_id', c.id, 'version', s.version, 'file_name', s.file_name, 'size_bytes', s.size_bytes,
        'sha256', s.sha256, 'manifest', s.manifest, 'checks', s.checks, 'note', s.note, 'overrides', s.overrides, 'ai_status', s.ai_status, 'ai', s.ai_result, 'submitted_at', s.submitted_at,
        'revision_round', c.revision_round, 'revision_note', c.revision_note, 'client_work', app.work_order_of_task(t.id) is not null, 'starter', t.kind = 'starter',
        'starter_progress', case when t.kind = 'starter' then (select x from jsonb_array_elements(app.starter_progress(c.worker_id)) x where x ->> 'domain_id' = t.domain_id) end,
        'worker', jsonb_build_object('id', pr.id, 'name', pr.full_name, 'email', pr.email,
          'passports', (select coalesce(jsonb_agg(p.public_code), '[]') from app.passports p where p.expert_id = pr.id and p.status = 'active'),
          'accepted_before', (select count(*) from app.task_claims x where x.worker_id = pr.id and x.status = 'accepted')),
        'task', app.task_json(t, true) || jsonb_build_object('reviewer_notes', t.reviewer_notes,
          'project', (select jsonb_build_object('title', pj.title, 'org', o.name) from app.projects pj join app.organizations o on o.id = pj.org_id where pj.id = t.project_id)),
        'earlier', (select coalesce(jsonb_agg(jsonb_build_object('version', s2.version, 'decision', r.decision, 'feedback', r.feedback, 'decided_at', r.decided_at) order by s2.version), '[]')
                    from app.task_submissions s2 join app.task_reviews r on r.submission_id = s2.id where s2.claim_id = c.id))
        order by t.kind = 'starter', s.submitted_at), '[]')
      from app.task_claims c join app.task_submissions s on s.claim_id = c.id and s.version = (select max(version) from app.task_submissions where claim_id = c.id)
      join app.paid_tasks t on t.id = c.task_id join app.profiles pr on pr.id = c.worker_id where c.status = 'submitted'),
    'payouts', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'worker', pr.full_name, 'email', pr.email, 'amount_cents', p.amount_cents, 'method', p.method,
        'destination', p.destination, 'status', p.status, 'requested_at', p.requested_at, 'decided_at', p.decided_at, 'reference', p.reference, 'note', p.note,
        'tasks', (select coalesce(jsonb_agg(t.code order by t.code), '[]') from app.task_earnings e join app.task_claims c on c.id = e.claim_id join app.paid_tasks t on t.id = c.task_id where e.payout_id = p.id))
        order by (p.status = 'requested') desc, p.requested_at desc), '[]')
      from app.task_payouts p join app.profiles pr on pr.id = p.worker_id where p.status = 'requested' or p.requested_at > now() - interval '60 days'),
    'owed_cents', (select coalesce(sum(e.amount_cents), 0) from app.task_earnings e left join app.task_payouts p on p.id = e.payout_id where e.status = 'available' and (p.id is null or p.status = 'requested')),
    'held_cents', (select coalesce(sum(amount_cents), 0) from app.task_earnings where status = 'held'),
    'paid_cents', (select coalesce(sum(amount_cents), 0) from app.task_payouts where status = 'paid'));
end $$;

-- the public numbers count paid work only; starter tasks are counted apart
create or replace function app.task_public_stats() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('open', count(*) filter (where status = 'open' and kind <> 'starter'), 'min_pay_cents', min(pay_cents) filter (where status = 'open' and kind <> 'starter'),
    'max_pay_cents', max(pay_cents) filter (where status = 'open' and kind <> 'starter'), 'done', count(*) filter (where status = 'done'),
    'starter_open', count(*) filter (where status = 'open' and kind = 'starter'),
    'fields', coalesce((select jsonb_agg(distinct d.name) from app.paid_tasks x join app.domains d on d.id = x.domain_id where x.status = 'open' and x.kind <> 'starter'), '[]'),
    'starter_fields', coalesce((select jsonb_agg(distinct d.name) from app.paid_tasks x join app.domains d on d.id = x.domain_id where x.status = 'open' and x.kind = 'starter'), '[]'))
  from app.paid_tasks
$$;

-- the owner writes starter tasks too: pay 0, up to 7 days
create or replace function app.check_starter_fields() returns trigger language plpgsql as $$
begin
  if new.kind = 'starter' then new.pay_cents := 0; new.project_id := null; new.confidential := false; new.also_open_to := '{}'; end if;
  return new;
end $$;
drop trigger if exists starter_fields on app.paid_tasks;
create trigger starter_fields before insert or update on app.paid_tasks for each row execute function app.check_starter_fields();

-- the owner's task editor also writes starter tasks (pay 0, up to 7 days)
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
  if coalesce(p ->> 'kind', 'practice') not in ('practice', 'project', 'starter') then raise exception 'a task is calibration, client or starter work'; end if;
  if coalesce(p ->> 'kind', 'practice') = 'starter' and coalesce((p ->> 'hours_allowed')::int, 48) > 168 then raise exception 'starter tasks allow up to 7 days'; end if;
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
            case when p ->> 'kind' = 'starter' then 0 else (p ->> 'pay_cents')::int end, p ->> 'level', coalesce((p ->> 'hours_allowed')::int, 48), coalesce((p ->> 'est_minutes')::int, 60), app.uid())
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
    deliverable = trim(p ->> 'deliverable'), required_files = files, rubric = rub, pay_cents = case when p ->> 'kind' = 'starter' then 0 else (p ->> 'pay_cents')::int end, level = p ->> 'level',
    hours_allowed = coalesce((p ->> 'hours_allowed')::int, 48), est_minutes = coalesce((p ->> 'est_minutes')::int, 60), updated_at = now()
  where id = p_id;
  perform app.log('task.edited', 'paid_task', p_id::text, jsonb_build_object('pay_cents', (p ->> 'pay_cents')::int));
  return p_id;
end $$;

revoke execute on function app.starter_progress(uuid), app.keep_starter_open(), app.skip_zero_earning(), app.on_starter_accepted(), app.check_starter_fields() from public;
grant execute on function app.claim_paid_task(uuid, boolean), app.task_pool(), app.admin_task_board() to authenticated;
grant execute on function app.task_public_stats() to anon, authenticated;
