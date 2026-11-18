-- Cupel 2.6.1: the Lead of Cupel.
-- One person holds every role for good: lead, admin and reviewer. The server locks the Lead on that person's first sign-in after this
-- release, from CUPEL_LEAD_EMAIL or, when that is not set, the first address in CUPEL_ADMIN_EMAILS; the address itself is never in the
-- code. Once locked, the Lead does not move when the settings change: nobody can remove a role from the Lead, a second Lead cannot be
-- made, and only the Lead can make or remove administrators. The Lead takes no assessments and needs no passport: every task is open
-- to them. Moving the Lead to someone else is a deliberate database change by hand.

alter table app.platform_roles drop constraint if exists platform_roles_role_check;
alter table app.platform_roles add constraint platform_roles_role_check check (role in ('admin', 'reviewer', 'lead'));
create unique index if not exists platform_roles_one_lead on app.platform_roles (role) where role = 'lead';

create or replace function app.lead_id() returns uuid language sql stable security definer set search_path = app as $$
  select user_id from app.platform_roles where role = 'lead' $$;
create or replace function app.is_lead() returns boolean language sql stable as $$ select app.has_role('lead') $$;

-- internal: called only from ensure_profile and the backfill below; does nothing once a Lead exists
create or replace function app.lock_lead(p_user uuid, p_how text) returns boolean language plpgsql security definer set search_path = app as $$
begin
  if p_user is null or app.lead_id() is not null or not exists (select 1 from app.profiles where id = p_user) then return false; end if;
  insert into app.platform_roles(user_id, role) values (p_user, 'lead') on conflict do nothing;
  if app.lead_id() is distinct from p_user then return false; end if;
  insert into app.platform_roles(user_id, role) values (p_user, 'admin'), (p_user, 'reviewer') on conflict do nothing;
  insert into app.audit_log(actor, action, entity, entity_id, detail)
  values (p_user, 'role.lead_locked', 'profile', p_user::text, jsonb_build_object('how', p_how));
  return true;
end $$;
revoke execute on function app.lock_lead(uuid, text) from public;

-- p_lead is decided by the server from its settings, never by the browser
create or replace function app.ensure_profile(p_id uuid, p_name text, p_email text, p_bootstrap_admin boolean, p_lead boolean) returns void
language plpgsql security definer set search_path = app as $$
begin
  perform app.ensure_profile(p_id, p_name, p_email, p_bootstrap_admin);
  if p_lead then perform app.lock_lead(p_id, 'first sign-in from the lead address'); end if;
  -- the Lead always holds every role, even if one went missing
  if p_id = app.lead_id() then
    insert into app.platform_roles(user_id, role) values (p_id, 'admin'), (p_id, 'reviewer') on conflict do nothing;
  end if;
end $$;
revoke execute on function app.ensure_profile(uuid, text, text, boolean, boolean) from public;
grant execute on function app.ensure_profile(uuid, text, text, boolean, boolean) to service_role;

create or replace function app.grant_role(p_user uuid, p_role text) returns void language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can change roles'; end if;
  if p_role not in ('admin', 'reviewer') then raise exception 'unknown role'; end if;   -- the lead role is never granted
  if p_role = 'admin' and app.lead_id() is not null and not app.is_lead() then raise exception 'only the Lead of Cupel can make or remove administrators'; end if;
  if not exists (select 1 from app.profiles where id = p_user) then raise exception 'person not found'; end if;
  insert into app.platform_roles(user_id, role) values (p_user, p_role) on conflict do nothing;
  perform app.log('role.grant', 'profile', p_user::text, jsonb_build_object('role', p_role));
end $$;

create or replace function app.revoke_role(p_user uuid, p_role text) returns void language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can change roles'; end if;
  if p_user = app.lead_id() then raise exception 'the Lead of Cupel keeps every role'; end if;
  if p_role = 'admin' and app.lead_id() is not null and not app.is_lead() then raise exception 'only the Lead of Cupel can make or remove administrators'; end if;
  if p_user = app.uid() and p_role = 'admin' then raise exception 'an administrator cannot remove their own admin role'; end if;
  delete from app.platform_roles where user_id = p_user and role = p_role;
  perform app.log('role.revoke', 'profile', p_user::text, jsonb_build_object('role', p_role));
end $$;

-- belt and braces: no path, including a deleted profile, takes a role away from the Lead
create or replace function app.guard_lead_roles() returns trigger language plpgsql security definer set search_path = app as $$
begin
  if old.role = 'lead' or (old.role in ('admin', 'reviewer') and exists (select 1 from app.platform_roles l where l.role = 'lead' and l.user_id = old.user_id)) then
    raise exception 'the Lead of Cupel keeps every role';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger platform_roles_guard_lead before update or delete on app.platform_roles for each row execute function app.guard_lead_roles();

-- the Lead needs no passport: every task is open to them
create or replace function app.task_eligible(p_user uuid, p_task uuid) returns boolean language sql stable security definer set search_path = app as $$
  select coalesce(p_user = app.lead_id(), false)
      or exists (select 1 from app.paid_tasks t where t.id = p_task and t.kind = 'starter')
      or exists (select 1 from app.passports p join app.paid_tasks t on t.id = p_task
                 where p.expert_id = p_user and p.status = 'active' and p.expires_at > now()
                   and (p.domain_id = t.domain_id or p.domain_id = any(t.also_open_to)))
$$;

grant execute on function app.is_lead(), app.lead_id() to authenticated, service_role;

-- backfill: when exactly one person has ever been made administrator from CUPEL_ADMIN_EMAILS, that person is the Lead now; otherwise
-- the Lead is locked on the next sign-in from the lead address
do $$
declare n int; u uuid;
begin
  if app.lead_id() is not null then return; end if;
  select count(distinct entity_id), min(entity_id)::uuid into n, u from app.audit_log where action = 'role.bootstrap_admin';
  if n = 1 and exists (select 1 from app.platform_roles where user_id = u and role = 'admin') then
    perform app.lock_lead(u, 'the only administrator set up from CUPEL_ADMIN_EMAILS');
  end if;
end $$;
