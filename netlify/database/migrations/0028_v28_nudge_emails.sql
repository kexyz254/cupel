-- Cupel 2.8: nudge emails sent by Cupel itself (through an email service, from a getcupel.com address), not drafted in Gmail.
-- 1. Automatic nudges (a switch in Admin -> Email desk, off until the owner turns it on): a person who signed up in the last 30 days
--    and has not started anything gets the "next step" email a day after signing up, and one reminder three days after that. Two at most.
-- 2. The Email desk can send straight from Cupel too. Every email sent, failed or drafted is recorded in the email log.
-- 3. Every email Cupel sends carries a one-click unsubscribe link; a person who unsubscribed gets no more of these emails
--    (sign-in and account emails are not affected).

alter table app.task_settings add column if not exists auto_nudge boolean not null default false;
alter table app.profiles add column if not exists email_opt_out_at timestamptz;

alter table app.email_log alter column sent_by drop not null;   -- an automatic email has no sender
alter table app.email_log add column if not exists auto boolean not null default false;
alter table app.email_log add column if not exists status text not null default 'drafted';
alter table app.email_log drop constraint if exists email_log_status_check;
alter table app.email_log add constraint email_log_status_check check (status in ('drafted', 'sent', 'failed'));
alter table app.email_log add column if not exists provider_id text;
alter table app.email_log add column if not exists error text;
create index if not exists email_log_template on app.email_log(user_id, template, at desc);

-- the same test as app.not_started, for the server's own runs (no administrator signed in)
create or replace function app.has_started(p_user uuid) returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.expert_profiles where user_id = p_user)
      or exists (select 1 from app.task_claims where worker_id = p_user)
      or exists (select 1 from app.passports where expert_id = p_user)
      or exists (select 1 from app.platform_roles where user_id = p_user)
      or exists (select 1 from app.org_members where user_id = p_user)
$$;

create or replace function app.auto_nudge_on() returns boolean language sql stable security definer set search_path = app as $$
  select coalesce((select auto_nudge from app.task_settings where id), false)
$$;
create or replace function app.set_auto_nudge(p_on boolean) returns boolean language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can change automatic nudges'; end if;
  update app.task_settings set auto_nudge = coalesce(p_on, false) where id;
  perform app.log('email.auto_nudge', 'task_settings', 'auto_nudge', jsonb_build_object('on', coalesce(p_on, false)));
  return coalesce(p_on, false);
end $$;

-- who is due a nudge now: signed up in the last 30 days, not started, not unsubscribed, not an administrator.
-- first: a day after signing up, never nudged; second: three days after the first, and only once.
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
          and not app.has_started(p.id)
          and coalesce(n.failed_today, 0) < 2
          and (coalesce(n.sent, 0) = 0 or (n.sent = 1 and n.last_at < now() - interval '3 days'))
        order by p.created_at limit greatest(1, least(coalesce(p_limit, 20), 100))) p
  left join n on n.user_id = p.id
$$;

-- record an email Cupel sent (or tried to send); p_by is the administrator for desk emails, null for automatic ones
create or replace function app.record_email(p_user uuid, p_by uuid, p_subject text, p_template text, p_auto boolean, p_status text, p_provider_id text, p_error text)
returns uuid language plpgsql security definer set search_path = app as $$
declare id uuid;
begin
  insert into app.email_log (user_id, sent_by, subject, template, auto, status, provider_id, error)
  values (p_user, p_by, left(coalesce(nullif(trim(p_subject), ''), '(no subject)'), 300), coalesce(p_template, 'custom'), coalesce(p_auto, false), p_status, left(p_provider_id, 200), left(p_error, 300))
  returning email_log.id into id;
  return id;
end $$;

-- the recipients of a desk send, as the server needs them (the administrator's choice of people; the addresses come from here)
create or replace function app.email_recipients(p_users uuid[]) returns jsonb language sql stable security definer set search_path = app as $$
  select coalesce(jsonb_object_agg(p.id, jsonb_build_object('email', p.email, 'full_name', p.full_name, 'opted_out', p.email_opt_out_at is not null)), '{}'::jsonb)
  from app.profiles p where p.id = any(p_users)
$$;

-- one-click unsubscribe (the link in every email is signed by the server, so only the person's own link works)
create or replace function app.email_opt_out(p_user uuid) returns boolean language plpgsql security definer set search_path = app as $$
begin
  update app.profiles set email_opt_out_at = coalesce(email_opt_out_at, now()) where id = p_user;
  if found then perform app.log('email.opt_out', 'profile', p_user::text, '{}'::jsonb); end if;
  return found;
end $$;

-- the desk's view of automatic emails: the switch, what was sent lately and what failed
create or replace function app.admin_email_status() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see this'; end if;
  return jsonb_build_object('auto_nudge', app.auto_nudge_on(),
    'sent_7d', (select count(*) from app.email_log where status = 'sent' and at > now() - interval '7 days'),
    'auto_7d', (select count(*) from app.email_log where status = 'sent' and auto and at > now() - interval '7 days'),
    'failed_7d', (select count(*) from app.email_log where status = 'failed' and at > now() - interval '7 days'),
    'opted_out', (select count(*) from app.profiles where email_opt_out_at is not null),
    'recent', coalesce((select jsonb_agg(jsonb_build_object('at', l.at, 'to', p.full_name, 'subject', l.subject, 'status', l.status, 'auto', l.auto, 'error', l.error) order by l.at desc)
                        from (select * from app.email_log where status in ('sent', 'failed') order by at desc limit 15) l join app.profiles p on p.id = l.user_id), '[]'::jsonb));
end $$;

revoke execute on function app.has_started(uuid), app.auto_nudge_on(), app.set_auto_nudge(boolean), app.nudges_due(int),
  app.record_email(uuid, uuid, text, text, boolean, text, text, text), app.email_recipients(uuid[]), app.email_opt_out(uuid), app.admin_email_status() from public;
grant execute on function app.has_started(uuid), app.auto_nudge_on(), app.nudges_due(int), app.record_email(uuid, uuid, text, text, boolean, text, text, text),
  app.email_recipients(uuid[]), app.email_opt_out(uuid) to service_role;
grant execute on function app.set_auto_nudge(boolean), app.admin_email_status() to authenticated;
