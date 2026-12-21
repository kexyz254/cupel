-- Cupel 2.9.7: Task intake by domain, and Cupel chat.
-- 1. Task intake takes tasks in four domains for now: Scientific computing, Astronomy, Astrophysics and Physics (an editable setting). A
--    contributor picks the task's domain when sending it; Cupel keeps it beside the task (never in the zip). Frontier tasks are unchanged.
-- 2. Cupel chat: one group chat inside Cupel where Cupel's team (administrators and the Lead) and its experts and contributors talk.
--    Members are every signed-in person except members of business organisations (they talk to Cupel inside their orders) and suspended
--    experts. Members see each other's names and messages, never emails. The team pins up to five announcements, removes messages, mutes
--    members and pauses the chat; members remove their own messages. At most 6 messages a minute per member. Removed messages keep their
--    text for the audit log but are never sent to anyone again.

-- ---------- 1. Task intake by domain ----------
alter table app.task_settings add column if not exists intake_domains text[] not null default array['Scientific computing', 'Astronomy', 'Astrophysics', 'Physics'];
alter table app.task_settings drop constraint if exists task_settings_intake_domains;
alter table app.task_settings add constraint task_settings_intake_domains check (cardinality(intake_domains) between 1 and 20 and array_position(intake_domains, null) is null);
alter table app.intake_tasks add column if not exists domain text check (domain is null or length(domain) between 2 and 60);

create or replace function app.intake_rule() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('on', intake_on, 'pay_cents', intake_pay_cents, 'model', intake_model, 'effort', intake_effort, 'trials', intake_trials,
    'max_passes', intake_max_passes, 'budget_minutes', intake_budget_minutes, 'waiting_max', intake_waiting_max, 'domains', to_jsonb(intake_domains))
  from app.task_settings where id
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
    'paid', (select jsonb_build_object('amount_cents', e.amount_cents, 'status', e.status, 'in_payout', e.payout_id is not null) from app.task_earnings e where e.intake_task_id = t.id))
  || case when p_admin then jsonb_build_object(
       'contributor', (select jsonb_build_object('id', p.id, 'name', p.full_name, 'email', p.email) from app.profiles p where p.id = t.contributor_id),
       'manifest', (select x.manifest from app.intake_bundles x where x.task_id = t.id and x.version = t.version),
       'versions', (select coalesce(jsonb_agg(jsonb_build_object('version', x.version, 'size', x.size, 'sha256', x.sha256, 'at', x.created_at) order by x.version), '[]')
                    from app.intake_bundles x where x.task_id = t.id)) else '{}'::jsonb end
$$;

drop function if exists app.submit_intake_task(uuid, text, text, jsonb, jsonb, jsonb, jsonb, jsonb);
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

create or replace function app.set_intake_settings(p jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
declare s app.task_settings; tr int; mp int; t uuid; doms text[];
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
  update app.task_settings set
    intake_on = coalesce((p ->> 'on')::boolean, intake_on),
    intake_pay_cents = coalesce((p ->> 'pay_cents')::int, intake_pay_cents),
    intake_model = coalesce(nullif(p ->> 'model', ''), intake_model),
    intake_effort = coalesce(nullif(p ->> 'effort', ''), intake_effort),
    intake_trials = tr, intake_max_passes = mp,
    intake_budget_minutes = coalesce((p ->> 'budget_minutes')::int, intake_budget_minutes),
    intake_waiting_max = coalesce((p ->> 'waiting_max')::int, intake_waiting_max),
    intake_domains = coalesce(doms, intake_domains),
    updated_at = now()
  where id;
  perform app.log('intake.settings', 'task_settings', 'intake', p);
  -- a changed rule can change where waiting tasks stand
  for t in select id from app.intake_tasks where status in ('submitted', 'in_review', 'verified', 'too_easy') loop perform app.intake_recompute(t); end loop;
  return app.intake_rule();
end $$;

revoke execute on function app.submit_intake_task(uuid, text, text, text, jsonb, jsonb, jsonb, jsonb, jsonb) from public;
grant execute on function app.submit_intake_task(uuid, text, text, text, jsonb, jsonb, jsonb, jsonb, jsonb) to authenticated;

-- ---------- 2. Cupel chat ----------
alter table app.task_settings add column if not exists chat_on boolean not null default true;

create table if not exists app.chat_messages (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references app.profiles(id),
  body text not null check (length(body) between 1 and 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),   -- moves on every change, so a member's next poll picks the change up
  deleted_at timestamptz,
  deleted_by uuid references app.profiles(id),
  pinned_at timestamptz,
  pinned_by uuid references app.profiles(id)
);
create index if not exists chat_messages_created on app.chat_messages(created_at desc);
create index if not exists chat_messages_updated on app.chat_messages(updated_at);
create index if not exists chat_messages_author_recent on app.chat_messages(author_id, created_at desc);
create table if not exists app.chat_reads (
  user_id uuid primary key references app.profiles(id) on delete cascade,
  last_read_at timestamptz not null default now()
);
create table if not exists app.chat_mutes (
  user_id uuid primary key references app.profiles(id) on delete cascade,
  muted_by uuid references app.profiles(id),
  reason text not null default '' check (length(reason) <= 300),
  muted_at timestamptz not null default now()
);
alter table app.chat_messages enable row level security;
alter table app.chat_reads enable row level security;
alter table app.chat_mutes enable row level security;
revoke all on app.chat_messages, app.chat_reads, app.chat_mutes from public, anon, authenticated;
grant all on app.chat_messages, app.chat_reads, app.chat_mutes to service_role;

-- Cupel's team in the chat: administrators and the Lead
create or replace function app.chat_team(p_user uuid) returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.platform_roles where user_id = p_user and role in ('admin', 'lead'))
$$;
-- who is in the chat: the team, and every signed-in person who is not in a business organisation and not a suspended expert
create or replace function app.chat_member() returns boolean language sql stable security definer set search_path = app as $$
  select app.uid() is not null and exists (select 1 from app.profiles where id = app.uid()) and (app.chat_team(app.uid()) or (
    not exists (select 1 from app.org_members where user_id = app.uid())
    and not exists (select 1 from app.expert_profiles where user_id = app.uid() and status = 'suspended')))
$$;

-- one message as members see it: a removed message has no text; the team also sees the author's id and whether they are muted
create or replace function app.chat_msg_json(m app.chat_messages) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('id', m.id, 'at', m.created_at, 'updated', m.updated_at, 'pinned', m.pinned_at is not null and m.deleted_at is null,
    'deleted', m.deleted_at is not null, 'removed_by_team', m.deleted_at is not null and m.deleted_by is distinct from m.author_id,
    'body', case when m.deleted_at is null then m.body end, 'mine', m.author_id = app.uid(),
    'author', jsonb_build_object('name', (select full_name from app.profiles where id = m.author_id), 'team', app.chat_team(m.author_id))
      || case when app.chat_team(app.uid()) then jsonb_build_object('id', m.author_id, 'muted', exists (select 1 from app.chat_mutes where user_id = m.author_id)) else '{}'::jsonb end)
$$;

-- the feed: the latest 60 messages; or what changed since a cursor (new, removed, pinned: a poll every few seconds); or 60 before a time
create or replace function app.chat_feed(p_since timestamptz, p_before timestamptz) returns jsonb language plpgsql stable security definer set search_path = app as $$
declare me uuid := app.uid(); team boolean := app.chat_team(app.uid()); msgs jsonb; oldest timestamptz;
begin
  if not app.chat_member() then raise exception 'not a member of the chat: it is for Cupel''s experts, contributors and team'; end if;
  if p_since is not null then
    select coalesce(jsonb_agg(app.chat_msg_json(m) order by m.created_at), '[]'::jsonb) into msgs
      from app.chat_messages m where m.updated_at > p_since - interval '5 seconds';   -- an overlap: a message committed late is not missed
  else
    select coalesce(jsonb_agg(x.j order by x.created_at), '[]'::jsonb), min(x.created_at) into msgs, oldest
      from (select app.chat_msg_json(m) j, m.created_at from app.chat_messages m where p_before is null or m.created_at < p_before order by m.created_at desc limit 60) x;
  end if;
  return jsonb_build_object('messages', msgs,
    'cursor', coalesce((select max(updated_at) from app.chat_messages), now()),
    'more', p_since is null and oldest is not null and exists (select 1 from app.chat_messages where created_at < oldest),
    'pinned', coalesce((select jsonb_agg(app.chat_msg_json(m) order by m.pinned_at desc) from app.chat_messages m where m.pinned_at is not null and m.deleted_at is null), '[]'::jsonb),
    'on', (select chat_on from app.task_settings where id),
    'last_read_at', (select last_read_at from app.chat_reads where user_id = me),
    'me', jsonb_build_object('name', (select full_name from app.profiles where id = me), 'team', team, 'muted', exists (select 1 from app.chat_mutes where user_id = me)),
    'muted', case when team then coalesce((select jsonb_agg(jsonb_build_object('id', u.user_id, 'name', p.full_name, 'reason', u.reason, 'at', u.muted_at) order by u.muted_at desc)
               from app.chat_mutes u join app.profiles p on p.id = u.user_id), '[]'::jsonb) else null end);
end $$;

create or replace function app.chat_post(p_body text) returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); b text := btrim(coalesce(p_body, '')); m app.chat_messages; n int; team boolean := app.chat_team(app.uid());
begin
  if not app.chat_member() then raise exception 'not a member of the chat: it is for Cupel''s experts, contributors and team'; end if;
  if not team then
    if not (select chat_on from app.task_settings where id) then raise exception 'The chat is paused for now'; end if;
    if exists (select 1 from app.chat_mutes where user_id = me) then raise exception 'Cupel''s team has muted you in the chat'; end if;
    select count(*) into n from app.chat_messages where author_id = me and created_at > now() - interval '1 minute';
    if n >= 6 then raise exception 'check limit: slow down: at most 6 messages a minute'; end if;
  end if;
  if b = '' then raise exception 'write a message first'; end if;
  if length(b) > 2000 then raise exception 'a message is at most 2,000 characters'; end if;
  if exists (select 1 from app.chat_messages where author_id = me and body = b and deleted_at is null and created_at > now() - interval '2 minutes') then
    raise exception 'you just sent that message';
  end if;
  insert into app.chat_messages(author_id, body) values (me, b) returning * into m;
  insert into app.chat_reads(user_id, last_read_at) values (me, now()) on conflict (user_id) do update set last_read_at = greatest(app.chat_reads.last_read_at, now());
  return app.chat_msg_json(m);
end $$;

-- remove a message: its author, or Cupel's team (logged, with the text, in the audit log)
create or replace function app.chat_delete(p_id uuid) returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); m app.chat_messages;
begin
  if not app.chat_member() then raise exception 'not a member of the chat: it is for Cupel''s experts, contributors and team'; end if;
  select * into m from app.chat_messages where id = p_id for update;
  if m.id is null then raise exception 'message not found'; end if;
  if m.author_id <> me and not app.chat_team(me) then raise exception 'only its author or an administrator can remove a message'; end if;
  if m.deleted_at is null then
    update app.chat_messages set deleted_at = now(), deleted_by = me, pinned_at = null, pinned_by = null, updated_at = now() where id = p_id returning * into m;
    if m.author_id <> me then
      perform app.log('chat.remove', 'chat_message', p_id::text, jsonb_build_object('author', m.author_id, 'body', left(m.body, 500)));
    end if;
  end if;
  return app.chat_msg_json(m);
end $$;

create or replace function app.chat_pin(p_id uuid, p_pin boolean) returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); m app.chat_messages;
begin
  if not app.chat_team(me) then raise exception 'only an administrator can pin a message'; end if;
  select * into m from app.chat_messages where id = p_id for update;
  if m.id is null then raise exception 'message not found'; end if;
  if p_pin and m.deleted_at is not null then raise exception 'a removed message cannot be pinned'; end if;
  if p_pin and m.pinned_at is null and (select count(*) from app.chat_messages where pinned_at is not null and deleted_at is null) >= 5 then
    raise exception 'at most 5 messages can be pinned: unpin one first';
  end if;
  update app.chat_messages set pinned_at = case when p_pin then coalesce(pinned_at, now()) end, pinned_by = case when p_pin then coalesce(pinned_by, me) end, updated_at = now()
  where id = p_id returning * into m;
  perform app.log(case when p_pin then 'chat.pin' else 'chat.unpin' end, 'chat_message', p_id::text, jsonb_build_object('body', left(m.body, 200)));
  return app.chat_msg_json(m);
end $$;

create or replace function app.chat_mute(p_user uuid, p_mute boolean, p_reason text) returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid();
begin
  if not app.chat_team(me) then raise exception 'only an administrator can mute a member'; end if;
  if not exists (select 1 from app.profiles where id = p_user) then raise exception 'member not found'; end if;
  if app.chat_team(p_user) then raise exception 'Cupel''s team cannot be muted'; end if;
  if p_mute then
    insert into app.chat_mutes(user_id, muted_by, reason) values (p_user, me, left(btrim(coalesce(p_reason, '')), 300))
    on conflict (user_id) do update set muted_by = excluded.muted_by, reason = excluded.reason, muted_at = now();
  else
    delete from app.chat_mutes where user_id = p_user;
  end if;
  update app.chat_messages set updated_at = now() where author_id = p_user and created_at > now() - interval '60 days';   -- the team's feeds show the change
  perform app.log(case when p_mute then 'chat.mute' else 'chat.unmute' end, 'profile', p_user::text, jsonb_build_object('reason', left(coalesce(p_reason, ''), 300)));
  return jsonb_build_object('user_id', p_user, 'muted', p_mute);
end $$;

create or replace function app.set_chat_settings(p jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
begin
  if not app.chat_team(app.uid()) then raise exception 'only an administrator can change this'; end if;
  update app.task_settings set chat_on = coalesce((p ->> 'on')::boolean, chat_on), updated_at = now() where id;
  perform app.log('chat.settings', 'task_settings', 'chat', p);
  return jsonb_build_object('on', (select chat_on from app.task_settings where id));
end $$;

create or replace function app.chat_read() returns void language plpgsql security definer set search_path = app as $$
begin
  if not app.chat_member() then raise exception 'not a member of the chat: it is for Cupel''s experts, contributors and team'; end if;
  insert into app.chat_reads(user_id, last_read_at) values (app.uid(), now()) on conflict (user_id) do update set last_read_at = now();
end $$;

-- for the tab: whether the person is in the chat, and how many messages from others they have not read (at most 99)
create or replace function app.chat_me() returns jsonb language sql stable security definer set search_path = app as $$
  select case when app.chat_member() then jsonb_build_object('member', true, 'unread', least(99, (select count(*) from app.chat_messages m
      where m.deleted_at is null and m.author_id <> app.uid()
        and m.created_at > coalesce((select last_read_at from app.chat_reads where user_id = app.uid()), '-infinity'::timestamptz)))::int)
  else jsonb_build_object('member', false, 'unread', 0) end
$$;

revoke execute on function app.chat_team(uuid), app.chat_member(), app.chat_msg_json(app.chat_messages), app.chat_feed(timestamptz, timestamptz), app.chat_post(text),
  app.chat_delete(uuid), app.chat_pin(uuid, boolean), app.chat_mute(uuid, boolean, text), app.set_chat_settings(jsonb), app.chat_read(), app.chat_me() from public;
grant execute on function app.chat_feed(timestamptz, timestamptz), app.chat_post(text), app.chat_delete(uuid), app.chat_pin(uuid, boolean),
  app.chat_mute(uuid, boolean, text), app.set_chat_settings(jsonb), app.chat_read(), app.chat_me() to authenticated;
