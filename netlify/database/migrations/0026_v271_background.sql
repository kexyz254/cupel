-- Cupel 2.7.1: point new people to a role.
-- At sign-up a person can say what they know best (one of the eleven areas the role finder uses). It is kept on their profile, so the
-- welcome guide opens on their best-fit role on any device, and administrators see it beside each person. Administrators also see who
-- has signed up but not started anything yet (no application, task, passport, role or business), so the owner can write to them.

alter table app.profiles add column if not exists background text;
alter table app.profiles drop constraint if exists profiles_background_check;
alter table app.profiles add constraint profiles_background_check check (background is null or background in
  ('software', 'data', 'finance', 'law', 'health', 'science', 'teaching', 'security', 'research', 'ai', 'general'));
grant update (background) on app.profiles to authenticated;

-- true when the person has not begun anything on Cupel; administrators only (it reads tables people cannot read directly)
create or replace function app.not_started(p_user uuid) returns boolean
language plpgsql stable security definer set search_path = app, public as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see who has started'; end if;
  return not exists (select 1 from app.expert_profiles where user_id = p_user)
     and not exists (select 1 from app.task_claims where worker_id = p_user)
     and not exists (select 1 from app.passports where expert_id = p_user)
     and not exists (select 1 from app.platform_roles where user_id = p_user)
     and not exists (select 1 from app.org_members where user_id = p_user);
end $$;
revoke all on function app.not_started(uuid) from public;
grant execute on function app.not_started(uuid) to authenticated;

-- 2.7.1 email desk: administrators write to people from their own mail (Cupel opens the drafts; nothing is sent from here) and record
-- who they emailed, when and about what, so People can show "Last emailed". Only administrators read or add records.
create table if not exists app.email_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app.profiles(id) on delete cascade,
  sent_by uuid not null references app.profiles(id),
  subject text not null check (length(subject) between 1 and 300),
  template text not null default 'custom' check (template in ('next_step', 'paid_tasks', 'custom')),
  at timestamptz not null default now()
);
create index if not exists email_log_user on app.email_log(user_id, at desc);
alter table app.email_log enable row level security;
drop policy if exists email_log_admin_read on app.email_log;
create policy email_log_admin_read on app.email_log for select using (app.is_admin());
grant select on app.email_log to authenticated;

create or replace function app.log_emails(p_users uuid[], p_subject text, p_template text) returns int
language plpgsql security definer set search_path = app, public as $$
declare n int;
begin
  if not app.is_admin() then raise exception 'only an administrator can record emails'; end if;
  if p_users is null or cardinality(p_users) = 0 or cardinality(p_users) > 500 then raise exception 'choose between 1 and 500 people'; end if;
  insert into app.email_log (user_id, sent_by, subject, template)
    select distinct u, app.uid(), p_subject, coalesce(p_template, 'custom') from unnest(p_users) u where exists (select 1 from app.profiles where id = u);
  get diagnostics n = row_count;
  perform app.log('email.recorded', 'profile', null, jsonb_build_object('people', n, 'subject', p_subject, 'template', coalesce(p_template, 'custom')));
  return n;
end $$;
revoke all on function app.log_emails(uuid[], text, text) from public;
grant execute on function app.log_emails(uuid[], text, text) to authenticated;
