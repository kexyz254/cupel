-- Cupel 2.10: the owner's control panel. Every account has a state: active, suspended or deleted (closed).
--   suspended: the person can sign in, reads why, and can write to Support; every other request is refused (server/api.mjs asks
--              app.account_gate on each request). An administrator can reactivate the account.
--   deleted:   the account is closed for good and its personal details are erased: name, email, payout details, headline, links, screening
--              answers, support conversation and email history. What is kept, under "Deleted account": earnings and payouts, work already
--              handed in or bought, and the activity log. Tasks still waiting are withdrawn, held work goes back to the pool, passports end.
-- Nobody can suspend or delete the Lead or themselves, and only the Lead can suspend or delete an administrator.
-- The activity log is app.audit_log, read through app.admin_activity: who did what and when, by person, area, date and words.

create table if not exists app.accounts (
  user_id uuid primary key references app.profiles(id) on delete cascade,
  status text not null default 'active' check (status in ('active', 'suspended', 'deleted')),
  reason text not null default '' check (length(reason) <= 1000),   -- what the person is told
  status_at timestamptz,
  status_by uuid references app.profiles(id),
  last_seen_at timestamptz
);
create index if not exists accounts_not_active on app.accounts(status) where status <> 'active';
insert into app.accounts(user_id) select id from app.profiles on conflict do nothing;
alter table app.accounts enable row level security;
revoke all on app.accounts from public, anon, authenticated;
grant all on app.accounts to service_role;

create index if not exists audit_log_actor on app.audit_log(actor, id desc);
create index if not exists audit_log_entity on app.audit_log(entity, entity_id);

-- the first request of a new account makes its profile (and says so in the activity log); a closed account stays erased
create or replace function app.ensure_profile(p_id uuid, p_name text, p_email text, p_bootstrap_admin boolean) returns void
language plpgsql security definer set search_path = app as $$
begin
  if p_id is null or coalesce(p_email, '') !~ '^[^@\s]+@[^@\s]+$' then raise exception 'a verified identity with an email is required'; end if;
  if exists (select 1 from app.accounts where user_id = p_id and status = 'deleted') then return; end if;
  insert into app.profiles(id, full_name, email)
  values (p_id, left(coalesce(nullif(trim(p_name), ''), split_part(p_email, '@', 1)), 200), lower(p_email)) on conflict (id) do nothing;
  if found then
    insert into app.audit_log(actor, action, entity, entity_id, detail) values (p_id, 'account.join', 'profile', p_id::text, '{}');
  else
    update app.profiles set email = lower(p_email) where id = p_id and email is distinct from lower(p_email);
  end if;
  insert into app.accounts(user_id) values (p_id) on conflict do nothing;
  if p_bootstrap_admin and not exists (select 1 from app.platform_roles where user_id = p_id and role = 'admin') then
    insert into app.platform_roles(user_id, role) values (p_id, 'admin');
    insert into app.audit_log(actor, action, entity, entity_id, detail)
    values (p_id, 'role.bootstrap_admin', 'profile', p_id::text, jsonb_build_object('email', lower(p_email)));
  end if;
end $$;

-- the same rule for the lead's address: a closed account gets no role back
create or replace function app.ensure_profile(p_id uuid, p_name text, p_email text, p_bootstrap_admin boolean, p_lead boolean) returns void
language plpgsql security definer set search_path = app as $$
begin
  perform app.ensure_profile(p_id, p_name, p_email, p_bootstrap_admin);
  if exists (select 1 from app.accounts where user_id = p_id and status = 'deleted') then return; end if;
  if p_lead then perform app.lock_lead(p_id, 'first sign-in from the lead address'); end if;
  if p_id = app.lead_id() then
    insert into app.platform_roles(user_id, role) values (p_id, 'admin'), (p_id, 'reviewer') on conflict do nothing;
  end if;
end $$;

-- suspended and closed accounts are out of the group chat and cannot be tagged; Support stays open to a suspended person
create or replace function app.chat_is_member(p_user uuid) returns boolean language sql stable security definer set search_path = app as $$
  select p_user is not null and exists (select 1 from app.profiles where id = p_user)
    and not exists (select 1 from app.accounts where user_id = p_user and status <> 'active')
    and (app.chat_team(p_user) or not exists (select 1 from app.expert_profiles where user_id = p_user and status = 'suspended'))
$$;

-- a person has started when they sent a task or an idea too: until now only assessments, expert work, passports, roles and businesses counted, so
-- people who went straight to the task intakes were listed as "not started" and could get the nudge email
create or replace function app.has_started(p_user uuid) returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.expert_profiles where user_id = p_user)
      or exists (select 1 from app.task_claims where worker_id = p_user)
      or exists (select 1 from app.passports where expert_id = p_user)
      or exists (select 1 from app.platform_roles where user_id = p_user)
      or exists (select 1 from app.org_members where user_id = p_user)
      or exists (select 1 from app.intake_tasks where contributor_id = p_user)
      or exists (select 1 from app.secure_tasks where contributor_id = p_user)
      or exists (select 1 from app.frontier_tasks where author_id = p_user)
      or exists (select 1 from app.task_ideas where user_id = p_user)
$$;
create or replace function app.not_started(p_user uuid) returns boolean language plpgsql stable security definer set search_path = app, public as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see who has started'; end if;
  return not app.has_started(p_user) and not exists (select 1 from app.accounts where user_id = p_user and status = 'deleted');
end $$;

-- no automatic "next step" email to an account that is not active
create or replace function app.nudges_due(p_limit int default 20) returns jsonb language sql stable security definer set search_path = app as $$
  with n as (select user_id, count(*) filter (where status = 'sent') sent, max(at) filter (where status = 'sent') last_at,
                    count(*) filter (where status = 'failed' and at > now() - interval '1 day') failed_today
             from app.email_log where template = 'next_step' group by user_id)
  select coalesce(jsonb_agg(jsonb_build_object('user_id', p.id, 'email', p.email, 'full_name', p.full_name, 'background', p.background, 'round', coalesce(n.sent, 0) + 1)
                            order by p.created_at), '[]'::jsonb)
  from (select p.* from app.profiles p left join n on n.user_id = p.id
        where p.email is not null and p.email_opt_out_at is null
          and p.created_at > now() - interval '30 days' and p.created_at < now() - interval '1 day'
          and not exists (select 1 from app.platform_roles r where r.user_id = p.id)
          and not exists (select 1 from app.accounts a where a.user_id = p.id and a.status <> 'active')
          and not app.has_started(p.id)
          and coalesce(n.failed_today, 0) < 2
          and (coalesce(n.sent, 0) = 0 or (n.sent = 1 and n.last_at < now() - interval '3 days'))
        order by p.created_at limit greatest(1, least(coalesce(p_limit, 20), 100))) p
  left join n on n.user_id = p.id
$$;

-- asked on every signed-in request (the API remembers an open account for a few seconds). It also notes when the person was last here.
create or replace function app.account_gate(p_user uuid) returns jsonb language plpgsql security definer set search_path = app as $$
declare a app.accounts;
begin
  insert into app.accounts(user_id, last_seen_at) values (p_user, now()) on conflict (user_id) do nothing;
  select * into a from app.accounts where user_id = p_user;
  if a.status = 'active' and (a.last_seen_at is null or a.last_seen_at < now() - interval '10 minutes') then update app.accounts set last_seen_at = now() where user_id = p_user; end if;
  return jsonb_build_object('status', a.status, 'reason', a.reason, 'at', a.status_at, 'screening', a.status = 'active' and app.screening_due(p_user));
end $$;

-- ---------- changing an account ----------
create or replace function app.account_target(p_user uuid) returns app.accounts language plpgsql security definer set search_path = app as $$
declare a app.accounts;
begin
  if not app.is_admin() then raise exception 'only an administrator can change an account'; end if;
  if not exists (select 1 from app.profiles where id = p_user) then raise exception 'person not found'; end if;
  if p_user = app.uid() then raise exception 'you cannot do this to your own account'; end if;
  if p_user = app.lead_id() then raise exception 'the Lead of Cupel cannot be suspended or deleted'; end if;
  if exists (select 1 from app.platform_roles where user_id = p_user and role = 'admin') and app.lead_id() is not null and not app.is_lead() then
    raise exception 'only the Lead of Cupel can change an administrator''s account';
  end if;
  insert into app.accounts(user_id) values (p_user) on conflict do nothing;
  select * into a from app.accounts where user_id = p_user for update;
  if a.status = 'deleted' then raise exception 'this account was deleted'; end if;
  return a;
end $$;

create or replace function app.suspend_account(p_user uuid, p_reason text) returns jsonb language plpgsql security definer set search_path = app as $$
declare a app.accounts := app.account_target(p_user); r text := btrim(coalesce(p_reason, ''));
begin
  if a.status = 'suspended' then raise exception 'this account is already suspended'; end if;
  if length(r) < 10 then raise exception 'write the reason (at least 10 characters): the person reads it'; end if;
  update app.accounts set status = 'suspended', reason = left(r, 1000), status_at = now(), status_by = app.uid() where user_id = p_user;
  perform app.log('account.suspend', 'profile', p_user::text, jsonb_build_object('reason', left(r, 1000)));
  return (select jsonb_build_object('email', email, 'full_name', full_name, 'reason', left(r, 1000)) from app.profiles where id = p_user);
end $$;

create or replace function app.reactivate_account(p_user uuid, p_note text) returns jsonb language plpgsql security definer set search_path = app as $$
declare a app.accounts := app.account_target(p_user); n text := left(btrim(coalesce(p_note, '')), 1000);
begin
  if a.status <> 'suspended' then raise exception 'this account is not suspended'; end if;
  update app.accounts set status = 'active', reason = '', status_at = now(), status_by = app.uid() where user_id = p_user;
  perform app.log('account.reactivate', 'profile', p_user::text, jsonb_strip_nulls(jsonb_build_object('note', nullif(n, ''))));
  return (select jsonb_build_object('email', email, 'full_name', full_name, 'note', n) from app.profiles where id = p_user);
end $$;

-- what a person still has open on Cupel, and what Cupel owes them: shown before a deletion, and used by it
create or replace function app.account_money(p_user uuid) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object(
    'earned_cents', (select coalesce(sum(amount_cents), 0) from app.task_earnings where worker_id = p_user and status <> 'cancelled'),
    'available_cents', (select coalesce(sum(amount_cents), 0) from app.task_earnings where worker_id = p_user and status = 'available' and payout_id is null),
    'held_cents', (select coalesce(sum(amount_cents), 0) from app.task_earnings where worker_id = p_user and status = 'held'),
    'requested_cents', (select coalesce(sum(amount_cents), 0) from app.task_payouts where worker_id = p_user and status = 'requested'),
    'paid_cents', (select coalesce(sum(amount_cents), 0) from app.task_payouts where worker_id = p_user and status = 'paid'))
$$;

create or replace function app.delete_account(p_user uuid, p_reason text, p_settled boolean) returns jsonb language plpgsql security definer set search_path = app as $$
declare a app.accounts := app.account_target(p_user); r text := btrim(coalesce(p_reason, '')); m jsonb := app.account_money(p_user); who app.profiles; owed bigint; c record; o record;
  n_intake int; n_secure int; n_frontier int; n_claims int := 0; n_pass int;
begin
  if length(r) < 10 then raise exception 'write the reason (at least 10 characters): the activity log keeps it'; end if;
  if (m ->> 'requested_cents')::bigint > 0 then raise exception 'this person has a payout waiting: pay it or turn it down first (Admin, Expert work)'; end if;
  owed := (m ->> 'available_cents')::bigint + (m ->> 'held_cents')::bigint;
  if owed > 0 and not coalesce(p_settled, false) then raise exception 'Cupel still owes this person $%: confirm that you will settle it outside Cupel', to_char(owed / 100.0, 'FM999999990.00'); end if;
  for o in select org.id, org.name from app.org_members om join app.organizations org on org.id = om.org_id where om.user_id = p_user and om.role = 'owner'
             and not exists (select 1 from app.org_members x where x.org_id = om.org_id and x.user_id <> p_user and x.role = 'owner') loop
    if exists (select 1 from app.projects where org_id = o.id and status not in ('draft', 'returned', 'accepted', 'closed')) or exists (select 1 from app.invoices where org_id = o.id and status = 'issued') then
      raise exception 'this person is the only owner of %, which has open work or an unpaid invoice: finish it, or add another owner first', o.name;
    end if;
  end loop;
  select * into who from app.profiles where id = p_user;
  -- open work ends
  update app.intake_tasks set status = 'withdrawn', updated_at = now() where contributor_id = p_user and status in ('submitted', 'in_review', 'verified', 'too_easy', 'returned'); get diagnostics n_intake = row_count;
  update app.secure_tasks set status = 'withdrawn', updated_at = now() where contributor_id = p_user and status in ('submitted', 'in_review', 'in_range', 'too_easy', 'unworkable', 'returned'); get diagnostics n_secure = row_count;
  update app.frontier_tasks set status = 'withdrawn', updated_at = now() where author_id = p_user and status in ('queued', 'needs_changes', 'trials', 'too_easy', 'hard', 'stuck'); get diagnostics n_frontier = row_count;
  update app.task_ideas set status = 'withdrawn' where user_id = p_user and status in ('new', 'change');
  for c in select id from app.task_claims where worker_id = p_user and status in ('active', 'changes', 'submitted') loop
    perform app.admin_release_task_claim(c.id, 'the account was closed'); n_claims := n_claims + 1;
  end loop;
  update app.passports set status = 'revoked', status_reason = 'The account was closed' where expert_id = p_user and status in ('active', 'suspended'); get diagnostics n_pass = row_count;
  -- personal details are erased
  delete from app.payout_details where user_id = p_user;
  delete from app.support_threads where user_id = p_user;   -- with its messages
  delete from app.email_log where user_id = p_user;
  delete from app.screening_answers where user_id = p_user;
  delete from app.chat_mutes where user_id = p_user;
  delete from app.org_members where user_id = p_user;
  delete from app.platform_roles where user_id = p_user;
  update app.expert_profiles set headline = '', links = '{}', hours_per_week = null where user_id = p_user;
  update app.profiles set full_name = 'Deleted account', email = null, background = null, email_opt_out_at = coalesce(email_opt_out_at, now()) where id = p_user;
  update app.accounts set status = 'deleted', reason = left(r, 1000), status_at = now(), status_by = app.uid(), last_seen_at = null where user_id = p_user;
  perform app.log('account.delete', 'profile', p_user::text, jsonb_build_object('reason', left(r, 1000), 'owed_cents', owed, 'tasks_withdrawn', n_intake + n_secure + n_frontier, 'work_released', n_claims, 'passports_ended', n_pass));
  return jsonb_build_object('email', who.email, 'full_name', who.full_name, 'reason', left(r, 1000), 'tasks_withdrawn', n_intake + n_secure + n_frontier, 'work_released', n_claims, 'passports_ended', n_pass);
end $$;

-- the team writes first: a support conversation for a person who has none yet
create or replace function app.support_write_to(p_user uuid, p_body text) returns jsonb language plpgsql security definer set search_path = app as $$
declare t app.support_threads;
begin
  if not app.is_admin() then raise exception 'only an administrator can write to a person'; end if;
  if not exists (select 1 from app.profiles where id = p_user) or exists (select 1 from app.accounts where user_id = p_user and status = 'deleted') then raise exception 'person not found'; end if;
  if p_user = app.uid() then raise exception 'this is your own account'; end if;
  insert into app.support_threads(user_id) values (p_user) on conflict (user_id) do nothing;
  select * into t from app.support_threads where user_id = p_user;
  perform app.support_post(t.id, p_body, null);
  return jsonb_build_object('thread', t.id);
end $$;

-- ---------- the activity log ----------
create or replace function app.activity_area(p_action text) returns text language sql immutable as $$
  select case
    when p_action ~ '^(payment|invoice|payout)\.' or p_action like 'task.payout%' then 'money'
    when p_action ~ '\.settings$' or p_action ~ '^(settings|check|ai)\.' or p_action in ('secure.kit', 'secure.needs', 'screening.question', 'screening.order', 'email.auto_nudge', 'task.repriced') then 'settings'
    when p_action ~ '^(account|role|expert|screening)\.' then 'people'
    when p_action ~ '^(intake|secure|frontier|idea)\.' then 'intake'
    when p_action ~ '^task\.' then 'work'
    when p_action ~ '^(assessment|review|passport)\.' then 'assessments'
    when p_action ~ '^(business|org|work|quote|project|deliverable)\.' then 'business'
    when p_action ~ '^(chat|support|email)\.' then 'messages'
    when p_action ~ '^agent\.' then 'agents'
    else 'other' end
$$;

create or replace function app.admin_activity(p jsonb) returns jsonb language plpgsql stable security definer set search_path = app as $$
declare who uuid := nullif(p ->> 'person', '')::uuid; area text := nullif(p ->> 'area', ''); q text := nullif(btrim(coalesce(p ->> 'q', '')), ''); lim int := least(greatest(coalesce((p ->> 'limit')::int, 50), 1), 200);
  t0 timestamptz := (nullif(p ->> 'from', ''))::timestamptz; t1 timestamptz := (nullif(p ->> 'to', ''))::timestamptz; before bigint := (nullif(p ->> 'before', ''))::bigint; pat text; rows jsonb;
begin
  if not app.is_admin() then raise exception 'only an administrator can read the activity log'; end if;
  if q is not null then pat := '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%'; end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.id desc), '[]'::jsonb) into rows from (
    select a.id, a.at, a.action, app.activity_area(a.action) as area, a.entity, a.entity_id, a.detail, a.actor as actor_id, pr.full_name as actor_name,
      exists (select 1 from app.platform_roles r where r.user_id = a.actor and r.role in ('admin', 'lead')) as actor_team,
      case when a.entity = 'profile' then (select s.full_name from app.profiles s where s.id::text = a.entity_id)
           when a.detail ->> 'user' ~ '^[0-9a-f-]{36}$' then (select s.full_name from app.profiles s where s.id::text = a.detail ->> 'user') end as subject_name,
      case when a.entity = 'profile' then a.entity_id when a.detail ->> 'user' ~ '^[0-9a-f-]{36}$' then a.detail ->> 'user' end as subject_id
    from app.audit_log a left join app.profiles pr on pr.id = a.actor
    where (before is null or a.id < before) and (t0 is null or a.at >= t0) and (t1 is null or a.at < t1)
      and (area is null or app.activity_area(a.action) = area)
      and (who is null or a.actor = who or (a.entity = 'profile' and a.entity_id = who::text) or a.detail ->> 'user' = who::text
           or (a.entity = 'secure_task' and exists (select 1 from app.secure_tasks s where s.id::text = a.entity_id and s.contributor_id = who))
           or (a.entity = 'task_idea' and exists (select 1 from app.task_ideas s where s.id::text = a.entity_id and s.user_id = who))
           or (a.entity = 'intake_task' and exists (select 1 from app.intake_tasks s where s.id::text = a.entity_id and s.contributor_id = who))
           or (a.entity = 'frontier_task' and exists (select 1 from app.frontier_tasks s where s.id::text = a.entity_id and s.author_id = who)))
      and (pat is null or a.action ilike pat or a.detail::text ilike pat or pr.full_name ilike pat or a.entity_id ilike pat
           or (a.entity = 'profile' and exists (select 1 from app.profiles s where s.id::text = a.entity_id and s.full_name ilike pat)))
    order by a.id desc limit lim + 1) x;
  return jsonb_build_object('rows', case when jsonb_array_length(rows) > lim then rows - lim else rows end, 'more', jsonb_array_length(rows) > lim);
end $$;

-- ---------- the control panel's list and a person's page ----------
create or replace function app.admin_accounts() returns table(user_id uuid, status text, reason text, status_at timestamptz, last_seen_at timestamptz, screening text, tasks int, owed_cents bigint)
language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see this'; end if;
  return query select p.id, coalesce(a.status, 'active'), coalesce(a.reason, ''), a.status_at, a.last_seen_at,
    case when s.user_id is not null then case when s.read_at is null then 'new' else 'read' end when app.screening_due(p.id) then 'waiting' else 'none' end,
    ((select count(*) from app.intake_tasks t where t.contributor_id = p.id and t.status <> 'withdrawn') + (select count(*) from app.secure_tasks t where t.contributor_id = p.id and t.status <> 'withdrawn')
      + (select count(*) from app.frontier_tasks t where t.author_id = p.id and t.status <> 'withdrawn') + (select count(*) from app.task_claims t where t.worker_id = p.id))::int,
    (select coalesce(sum(e.amount_cents), 0) from app.task_earnings e where e.worker_id = p.id and e.status = 'available' and e.payout_id is null)::bigint
  from app.profiles p left join app.accounts a on a.user_id = p.id left join app.screening_answers s on s.user_id = p.id;
end $$;

create or replace function app.admin_person(p_user uuid) returns jsonb language plpgsql stable security definer set search_path = app as $$
declare p app.profiles; a app.accounts;
begin
  if not app.is_admin() then raise exception 'only an administrator can see this'; end if;
  select * into p from app.profiles where id = p_user;
  if p.id is null then raise exception 'person not found'; end if;
  select * into a from app.accounts where user_id = p_user;
  return jsonb_build_object('id', p.id, 'full_name', p.full_name, 'email', p.email, 'created_at', p.created_at, 'background', p.background, 'email_opt_out_at', p.email_opt_out_at,
    'account', jsonb_build_object('status', coalesce(a.status, 'active'), 'reason', coalesce(a.reason, ''), 'at', a.status_at, 'by', (select full_name from app.profiles where id = a.status_by), 'last_seen_at', a.last_seen_at),
    'may_change', p_user <> app.uid() and p_user is distinct from app.lead_id() and coalesce(a.status, 'active') <> 'deleted' and
      (app.is_lead() or app.lead_id() is null or not exists (select 1 from app.platform_roles where user_id = p_user and role = 'admin')),
    'has_lead', app.lead_id() is not null,
    'roles', (select coalesce(jsonb_agg(role order by role), '[]'::jsonb) from app.platform_roles where user_id = p_user),
    'expert', (select jsonb_build_object('status', e.status, 'headline', e.headline, 'links', to_jsonb(e.links), 'hours_per_week', e.hours_per_week) from app.expert_profiles e where e.user_id = p_user),
    'passports', (select coalesce(jsonb_agg(jsonb_build_object('code', x.public_code, 'level', x.level, 'status', x.status, 'domain', d.name, 'expires_at', x.expires_at) order by x.issued_at desc), '[]'::jsonb) from app.passports x join app.domains d on d.id = x.domain_id where x.expert_id = p_user),
    'orgs', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'role', m.role) order by o.name), '[]'::jsonb) from app.org_members m join app.organizations o on o.id = m.org_id where m.user_id = p_user),
    'screening', (select jsonb_build_object('purpose', s.purpose, 'answers', s.answers, 'at', s.submitted_at, 'read', s.read_at is not null) from app.screening_answers s where s.user_id = p_user),
    'screening_due', app.screening_due(p_user),
    'money', app.account_money(p_user),
    'tasks', (select coalesce(jsonb_agg(to_jsonb(x) order by x.at desc), '[]'::jsonb) from (
        select 'intake' as kind, code, coalesce(summary ->> 'name', '') as name, status, submitted_at as at from app.intake_tasks where contributor_id = p_user
        union all select 'secure', code, coalesce(summary ->> 'name', ''), status, submitted_at from app.secure_tasks where contributor_id = p_user
        union all select 'frontier', code, title, status, submitted_at from app.frontier_tasks where author_id = p_user
        union all select 'ideas', code, title, status, submitted_at from app.task_ideas where user_id = p_user
        union all select 'tasks', 'Expert work', t.title, c.status, c.claimed_at from app.task_claims c join app.paid_tasks t on t.id = c.task_id where c.worker_id = p_user
        order by at desc limit 60) x),
    'support', (select t.id from app.support_threads t where t.user_id = p_user and t.last_message_at is not null),
    'emails', (select coalesce(jsonb_agg(jsonb_build_object('at', l.at, 'subject', l.subject, 'status', l.status, 'auto', l.auto) order by l.at desc), '[]'::jsonb) from (select * from app.email_log where user_id = p_user order by at desc limit 8) l),
    'activity', app.admin_activity(jsonb_build_object('person', p_user, 'limit', 12)) -> 'rows');
end $$;

-- ---------- who may call what ----------
revoke all on function app.account_target(uuid), app.account_money(uuid), app.suspend_account(uuid, text), app.reactivate_account(uuid, text),
  app.delete_account(uuid, text, boolean), app.support_write_to(uuid, text), app.admin_activity(jsonb), app.activity_area(text),
  app.account_gate(uuid), app.admin_accounts(), app.admin_person(uuid) from public, anon, authenticated;
grant execute on function app.account_gate(uuid) to service_role;
grant execute on function app.suspend_account(uuid, text), app.reactivate_account(uuid, text), app.delete_account(uuid, text, boolean),
  app.support_write_to(uuid, text), app.admin_activity(jsonb), app.admin_accounts(), app.admin_person(uuid) to authenticated;
