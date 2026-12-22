-- Cupel 2.9.11: the chat grows up, and every person gets a private support chat with Cupel's team.
-- 1. The group chat: reply to a message (a quote of it shows above the reply), edit your own messages (marked edited; the audit log keeps
--    the earlier text), like and react with a few emoji, and tag people with @Name. Cupel's team and anyone who has taken part in the chat
--    can be tagged; a tagged person sees the message marked, and the tag counted on their Chat tab until they read it.
-- 2. Support: a private conversation between each person and Cupel's team, opened by the person's first message. Everyone signed in has
--    one (business accounts and suspended experts too: they need it most). The team answers from one inbox: waiting for an answer, new,
--    done. Replies, edits and reactions work there too; tags, pins and mutes are for the group chat only.
-- Support messages are rows of app.chat_messages with their thread_id; the group chat is thread_id null, and every group function filters on it.

-- ---------- tables ----------
create table if not exists app.support_threads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references app.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  last_message_at timestamptz,
  last_user_at timestamptz,      -- the person's latest message
  last_team_at timestamptz,      -- the team's latest answer
  user_read_at timestamptz,
  team_read_at timestamptz,
  team_read_by uuid references app.profiles(id),
  done_at timestamptz,           -- the team marked it done; the person's next message opens it again
  done_by uuid references app.profiles(id)
);
create index if not exists support_threads_recent on app.support_threads(last_message_at desc);

alter table app.chat_messages add column if not exists thread_id uuid references app.support_threads(id) on delete cascade;   -- null: the group chat
alter table app.chat_messages add column if not exists reply_to uuid references app.chat_messages(id) on delete set null;
alter table app.chat_messages add column if not exists edited_at timestamptz;
alter table app.chat_messages add column if not exists mentions uuid[] not null default '{}';
create index if not exists chat_messages_group on app.chat_messages(created_at desc) where thread_id is null;
create index if not exists chat_messages_thread on app.chat_messages(thread_id, created_at desc) where thread_id is not null;
create index if not exists chat_messages_reply on app.chat_messages(reply_to) where reply_to is not null;
create index if not exists chat_messages_mentions on app.chat_messages using gin (mentions);

create table if not exists app.chat_reactions (
  message_id uuid not null references app.chat_messages(id) on delete cascade,
  user_id uuid not null references app.profiles(id) on delete cascade,
  emoji text not null check (emoji in ('👍', '❤️', '😂', '🎉', '🙏', '👀', '✅', '🔥', '😮', '😢')),
  created_at timestamptz not null default now(),
  primary key (message_id, user_id, emoji)
);
alter table app.support_threads enable row level security;
alter table app.chat_reactions enable row level security;
revoke all on app.support_threads, app.chat_reactions from public, anon, authenticated;
grant all on app.support_threads, app.chat_reactions to service_role;

-- ---------- who ----------
-- the 2.9.8 rule for anyone, not only the caller: Cupel's team, and every account except suspended experts
create or replace function app.chat_is_member(p_user uuid) returns boolean language sql stable security definer set search_path = app as $$
  select p_user is not null and exists (select 1 from app.profiles where id = p_user) and (app.chat_team(p_user)
    or not exists (select 1 from app.expert_profiles where user_id = p_user and status = 'suspended'))
$$;
create or replace function app.chat_member() returns boolean language sql stable security definer set search_path = app as $$
  select app.chat_is_member(app.uid())
$$;
-- who can be tagged: Cupel's team, and members who have taken part in the group chat (a member who never wrote is not listed to others)
create or replace function app.chat_taggable() returns table(id uuid, name text, team boolean) language sql stable security definer set search_path = app as $$
  select p.id, btrim(p.full_name), app.chat_team(p.id)
  from app.profiles p
  where p.id in (select author_id from app.chat_messages where thread_id is null union select user_id from app.platform_roles where role in ('admin', 'lead'))
    and length(btrim(p.full_name)) >= 2 and app.chat_is_member(p.id)
$$;

-- the people a message tags: "@Full Name" followed by anything but a letter or digit, case aside. Longer names are matched first and their
-- text set aside, so "@Jeuri Kamau" tags Jeuri Kamau and not also a member called Jeuri. The author is never tagged. At most 20.
create or replace function app.chat_mentions(p_body text, p_author uuid) returns uuid[] language plpgsql stable security definer set search_path = app as $$
declare masked text := lower(coalesce(p_body, '')); r record; pos int; len int; nxt text; hit boolean; ids uuid[] := '{}';
begin
  if position('@' in masked) = 0 then return ids; end if;
  for r in select t.id, lower(t.name) as n from app.chat_taggable() t
            where t.id is distinct from p_author and position('@' || lower(t.name) in masked) > 0
            order by length(t.name) desc, t.id loop
    len := length(r.n) + 1; hit := false; pos := position('@' || r.n in masked);
    while pos > 0 loop
      nxt := substr(masked, pos + len, 1);
      if nxt = '' or nxt !~ '[[:alnum:]_]' then hit := true; masked := overlay(masked placing repeat('#', len) from pos for len);
      else masked := overlay(masked placing '#' from pos for 1);
      end if;
      pos := position('@' || r.n in masked);
    end loop;
    if hit then ids := ids || r.id; end if;
    exit when cardinality(ids) >= 20;
  end loop;
  return ids;
end $$;

-- may the caller act on this message where it is? The group chat: its members. A support conversation: its person and Cupel's team
-- (anyone else is told it does not exist).
create or replace function app.chat_room_check(m app.chat_messages) returns void language plpgsql stable security definer set search_path = app as $$
begin
  if m.thread_id is null then
    if not app.chat_member() then raise exception 'not a member of the chat: it is for Cupel''s experts, contributors and team'; end if;
  elsif not (app.chat_team(app.uid()) or exists (select 1 from app.support_threads t where t.id = m.thread_id and t.user_id = app.uid())) then
    raise exception 'message not found';
  end if;
end $$;
-- the group chat's own limits for its members: paused, muted (Cupel's team is never held back)
create or replace function app.chat_can_write() returns void language plpgsql stable security definer set search_path = app as $$
begin
  if app.chat_team(app.uid()) then return; end if;
  if not (select chat_on from app.task_settings where id) then raise exception 'The chat is paused for now'; end if;
  if exists (select 1 from app.chat_mutes where user_id = app.uid()) then raise exception 'Cupel''s team has muted you in the chat'; end if;
end $$;
-- a reply answers a message of the same conversation that is still there
create or replace function app.chat_reply_ok(p_reply_to uuid, p_thread uuid) returns void language plpgsql stable security definer set search_path = app as $$
declare r app.chat_messages;
begin
  select * into r from app.chat_messages where id = p_reply_to;
  if r.id is null or r.thread_id is distinct from p_thread then raise exception 'the message you answer is not in this conversation'; end if;
  if r.deleted_at is not null then raise exception 'that message was removed: answer another one'; end if;
end $$;

-- ---------- one message ----------
-- 2.9.7's fields, and: edited (when), the quoted message it answers, its reactions (each emoji with its count, whether the reader gave
-- it, and up to 10 names), the names it tags and whether it tags the reader. A removed message shows none of these.
create or replace function app.chat_msg_json(m app.chat_messages) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('id', m.id, 'at', m.created_at, 'updated', m.updated_at, 'pinned', m.pinned_at is not null and m.deleted_at is null,
    'deleted', m.deleted_at is not null, 'removed_by_team', m.deleted_at is not null and m.deleted_by is distinct from m.author_id,
    'body', case when m.deleted_at is null then m.body end, 'mine', m.author_id = app.uid(),
    'edited', case when m.deleted_at is null then m.edited_at end,
    'author', jsonb_build_object('name', (select full_name from app.profiles where id = m.author_id), 'team', app.chat_team(m.author_id))
      || case when app.chat_team(app.uid()) then jsonb_build_object('id', m.author_id, 'muted', exists (select 1 from app.chat_mutes where user_id = m.author_id)) else '{}'::jsonb end,
    'reply', case when m.reply_to is not null and m.deleted_at is null then (select jsonb_build_object('id', r.id, 'name', (select full_name from app.profiles where id = r.author_id),
        'body', case when r.deleted_at is null then left(r.body, 160) end, 'deleted', r.deleted_at is not null) from app.chat_messages r where r.id = m.reply_to) end,
    'reactions', case when m.deleted_at is null then coalesce((select jsonb_agg(jsonb_build_object('emoji', x.emoji, 'n', x.n, 'mine', x.mine, 'names', to_jsonb(x.names)) order by x.first, x.emoji)
        from (select r.emoji, count(*)::int n, bool_or(r.user_id = app.uid()) mine, (array_agg(p.full_name order by r.created_at))[1:10] names, min(r.created_at) first
                from app.chat_reactions r join app.profiles p on p.id = r.user_id where r.message_id = m.id group by r.emoji) x), '[]'::jsonb) else '[]'::jsonb end,
    'mentions', case when m.deleted_at is null and cardinality(m.mentions) > 0
      then coalesce((select jsonb_agg(p.full_name order by length(p.full_name) desc) from app.profiles p where p.id = any(m.mentions)), '[]'::jsonb) else '[]'::jsonb end,
    'mentions_me', m.deleted_at is null and coalesce(app.uid() = any(m.mentions), false))
$$;

-- ---------- the group chat (2.9.7's functions, kept to thread_id null) ----------
create or replace function app.chat_feed(p_since timestamptz, p_before timestamptz) returns jsonb language plpgsql stable security definer set search_path = app as $$
declare me uuid := app.uid(); team boolean := app.chat_team(app.uid()); msgs jsonb; oldest timestamptz;
begin
  if not app.chat_member() then raise exception 'not a member of the chat: it is for Cupel''s experts, contributors and team'; end if;
  if p_since is not null then
    select coalesce(jsonb_agg(app.chat_msg_json(m) order by m.created_at), '[]'::jsonb) into msgs
      from app.chat_messages m where m.thread_id is null and m.updated_at > p_since - interval '5 seconds';   -- an overlap: a message committed late is not missed
  else
    select coalesce(jsonb_agg(x.j order by x.created_at), '[]'::jsonb), min(x.created_at) into msgs, oldest
      from (select app.chat_msg_json(m) j, m.created_at from app.chat_messages m
             where m.thread_id is null and (p_before is null or m.created_at < p_before) order by m.created_at desc limit 60) x;
  end if;
  return jsonb_build_object('messages', msgs,
    'cursor', coalesce((select max(updated_at) from app.chat_messages where thread_id is null), now()),
    'more', p_since is null and oldest is not null and exists (select 1 from app.chat_messages where thread_id is null and created_at < oldest),
    'pinned', coalesce((select jsonb_agg(app.chat_msg_json(m) order by m.pinned_at desc) from app.chat_messages m
                         where m.thread_id is null and m.pinned_at is not null and m.deleted_at is null), '[]'::jsonb),
    'on', (select chat_on from app.task_settings where id),
    'last_read_at', (select last_read_at from app.chat_reads where user_id = me),
    'me', jsonb_build_object('name', (select full_name from app.profiles where id = me), 'team', team, 'muted', exists (select 1 from app.chat_mutes where user_id = me)),
    'muted', case when team then coalesce((select jsonb_agg(jsonb_build_object('id', u.user_id, 'name', p.full_name, 'reason', u.reason, 'at', u.muted_at) order by u.muted_at desc)
               from app.chat_mutes u join app.profiles p on p.id = u.user_id), '[]'::jsonb) else null end);
end $$;

drop function if exists app.chat_post(text);
create or replace function app.chat_post(p_body text, p_reply_to uuid default null) returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); b text := btrim(coalesce(p_body, '')); m app.chat_messages; n int; team boolean := app.chat_team(app.uid());
begin
  if not app.chat_member() then raise exception 'not a member of the chat: it is for Cupel''s experts, contributors and team'; end if;
  perform app.chat_can_write();
  if not team then
    select count(*) into n from app.chat_messages where author_id = me and created_at > now() - interval '1 minute';
    if n >= 6 then raise exception 'check limit: slow down: at most 6 messages a minute'; end if;
  end if;
  if b = '' then raise exception 'write a message first'; end if;
  if length(b) > 2000 then raise exception 'a message is at most 2,000 characters'; end if;
  if exists (select 1 from app.chat_messages where author_id = me and thread_id is null and body = b and deleted_at is null and created_at > now() - interval '2 minutes') then
    raise exception 'you just sent that message';
  end if;
  if p_reply_to is not null then perform app.chat_reply_ok(p_reply_to, null); end if;
  insert into app.chat_messages(author_id, body, reply_to, mentions) values (me, b, p_reply_to, app.chat_mentions(b, me)) returning * into m;
  insert into app.chat_reads(user_id, last_read_at) values (me, now()) on conflict (user_id) do update set last_read_at = greatest(app.chat_reads.last_read_at, now());
  return app.chat_msg_json(m);
end $$;

-- remove a message: its author, or Cupel's team (logged, with the text, in the audit log). Works in support conversations too.
create or replace function app.chat_delete(p_id uuid) returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); m app.chat_messages;
begin
  select * into m from app.chat_messages where id = p_id for update;
  if m.id is null then
    if not app.chat_member() and app.uid() is not null and not exists (select 1 from app.support_threads where user_id = app.uid()) then
      raise exception 'not a member of the chat: it is for Cupel''s experts, contributors and team';
    end if;
    raise exception 'message not found';
  end if;
  perform app.chat_room_check(m);
  if m.author_id <> me and not app.chat_team(me) then raise exception 'only its author or an administrator can remove a message'; end if;
  if m.deleted_at is null then
    update app.chat_messages set deleted_at = now(), deleted_by = me, pinned_at = null, pinned_by = null, updated_at = now() where id = p_id returning * into m;
    update app.chat_messages set updated_at = now() where reply_to = p_id;   -- their quotes now say it was removed
    if m.author_id <> me then
      perform app.log('chat.remove', 'chat_message', p_id::text, jsonb_build_object('author', m.author_id, 'thread', m.thread_id, 'body', left(m.body, 500)));
    end if;
  end if;
  return app.chat_msg_json(m);
end $$;

-- edit your own message: marked edited; the audit log keeps the earlier text. The group chat's tags are worked out again.
create or replace function app.chat_edit(p_id uuid, p_body text) returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); m app.chat_messages; b text := btrim(coalesce(p_body, '')); old text;
begin
  select * into m from app.chat_messages where id = p_id for update;
  if m.id is null then raise exception 'message not found'; end if;
  perform app.chat_room_check(m);
  if m.author_id <> me then raise exception 'only its author can edit a message'; end if;
  if m.deleted_at is not null then raise exception 'a removed message cannot be edited'; end if;
  if m.thread_id is null then perform app.chat_can_write(); end if;
  if b = '' then raise exception 'a message cannot be empty: remove it instead'; end if;
  if length(b) > 2000 then raise exception 'a message is at most 2,000 characters'; end if;
  if b = m.body then return app.chat_msg_json(m); end if;
  old := m.body;
  update app.chat_messages set body = b, edited_at = now(), updated_at = now(),
    mentions = case when thread_id is null then app.chat_mentions(b, me) else '{}'::uuid[] end
  where id = p_id returning * into m;
  update app.chat_messages set updated_at = now() where reply_to = p_id;   -- their quotes show the new text
  perform app.log('chat.edit', 'chat_message', p_id::text, jsonb_build_object('thread', m.thread_id, 'before', left(old, 2000)));
  return app.chat_msg_json(m);
end $$;

-- like or react: one of ten emoji, on or off; the message's updated_at moves so every open feed picks the change up
create or replace function app.chat_react(p_id uuid, p_emoji text, p_on boolean) returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); m app.chat_messages;
begin
  select * into m from app.chat_messages where id = p_id for update;
  if m.id is null then raise exception 'message not found'; end if;
  perform app.chat_room_check(m);
  if m.deleted_at is not null then raise exception 'a removed message cannot take reactions'; end if;
  if m.thread_id is null then perform app.chat_can_write(); end if;
  if p_emoji is null or p_emoji not in ('👍', '❤️', '😂', '🎉', '🙏', '👀', '✅', '🔥', '😮', '😢') then
    raise exception 'react with one of 👍 ❤️ 😂 🎉 🙏 👀 ✅ 🔥 😮 😢';
  end if;
  if coalesce(p_on, true) then insert into app.chat_reactions(message_id, user_id, emoji) values (p_id, me, p_emoji) on conflict do nothing;
  else delete from app.chat_reactions where message_id = p_id and user_id = me and emoji = p_emoji;
  end if;
  update app.chat_messages set updated_at = now() where id = p_id returning * into m;
  return app.chat_msg_json(m);
end $$;

create or replace function app.chat_pin(p_id uuid, p_pin boolean) returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); m app.chat_messages;
begin
  if not app.chat_team(me) then raise exception 'only an administrator can pin a message'; end if;
  select * into m from app.chat_messages where id = p_id for update;
  if m.id is null then raise exception 'message not found'; end if;
  if m.thread_id is not null then raise exception 'only messages of the group chat can be pinned'; end if;
  if p_pin and m.deleted_at is not null then raise exception 'a removed message cannot be pinned'; end if;
  if p_pin and m.pinned_at is null and (select count(*) from app.chat_messages where thread_id is null and pinned_at is not null and deleted_at is null) >= 5 then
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
  update app.chat_messages set updated_at = now() where author_id = p_user and thread_id is null and created_at > now() - interval '60 days';   -- the team's feeds show the change
  perform app.log(case when p_mute then 'chat.mute' else 'chat.unmute' end, 'profile', p_user::text, jsonb_build_object('reason', left(coalesce(p_reason, ''), 300)));
  return jsonb_build_object('user_id', p_user, 'muted', p_mute);
end $$;

-- for the tab: unread messages of others in the group chat, and how many of them tag the reader (each at most 99)
create or replace function app.chat_me() returns jsonb language sql stable security definer set search_path = app as $$
  with r as (select coalesce((select last_read_at from app.chat_reads where user_id = app.uid()), '-infinity'::timestamptz) as at)
  select case when app.chat_member() then jsonb_build_object('member', true,
      'unread', least(99, (select count(*) from app.chat_messages m, r where m.thread_id is null and m.deleted_at is null and m.author_id <> app.uid() and m.created_at > r.at))::int,
      'mentions', least(99, (select count(*) from app.chat_messages m, r where m.thread_id is null and m.deleted_at is null and m.author_id <> app.uid() and m.created_at > r.at
                                                                      and app.uid() = any(m.mentions)))::int)
  else jsonb_build_object('member', false, 'unread', 0, 'mentions', 0) end
$$;

-- the names to offer after "@": the taggable people whose name, or a word of it, starts with what was typed (at most 8; never the reader)
create or replace function app.chat_people(p_q text) returns jsonb language plpgsql stable security definer set search_path = app as $$
declare q text := lower(btrim(coalesce(p_q, '')));
begin
  if not app.chat_member() then raise exception 'not a member of the chat: it is for Cupel''s experts, contributors and team'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('name', x.name, 'team', x.team) order by x.rank) from (
    select t.name, t.team, row_number() over (order by (position(q in lower(t.name)) = 1) desc, t.team desc,
             (select max(created_at) from app.chat_messages m where m.author_id = t.id and m.thread_id is null) desc nulls last, t.name) as rank
      from app.chat_taggable() t
     where t.id <> app.uid() and (q = '' or position(q in lower(t.name)) = 1 or position(' ' || q in lower(t.name)) > 0)
     order by 3 limit 8) x), '[]'::jsonb);
end $$;

-- ---------- support ----------
create or replace function app.support_thread_json(t app.support_threads) returns jsonb language sql stable security definer set search_path = app as $$
  select case when t.id is null then null else jsonb_build_object('id', t.id, 'created_at', t.created_at, 'last_message_at', t.last_message_at,
    'waiting', t.last_user_at is not null and t.last_user_at > coalesce(t.last_team_at, '-infinity'::timestamptz) and t.done_at is null,
    'done', t.done_at is not null, 'done_at', t.done_at,
    'user', jsonb_build_object('name', (select full_name from app.profiles where id = t.user_id))
      || case when app.chat_team(app.uid()) then jsonb_build_object('id', t.user_id, 'email', (select email from app.profiles where id = t.user_id)) else '{}'::jsonb end) end
$$;

-- a support conversation: the reader's own (p_thread null), or any one for Cupel's team; as the group feed, with a cursor for polls
create or replace function app.support_feed(p_thread uuid, p_since timestamptz, p_before timestamptz) returns jsonb language plpgsql stable security definer set search_path = app as $$
declare me uuid := app.uid(); team boolean := app.chat_team(app.uid()); t app.support_threads; msgs jsonb := '[]'::jsonb; oldest timestamptz;
begin
  if me is null or not exists (select 1 from app.profiles where id = me) then raise exception 'sign in first'; end if;
  if p_thread is null then
    select * into t from app.support_threads where user_id = me;
  else
    if not team then raise exception 'only an administrator can open another person''s support chat'; end if;
    select * into t from app.support_threads where id = p_thread;
    if t.id is null then raise exception 'support chat not found'; end if;
  end if;
  if t.id is not null then
    if p_since is not null then
      select coalesce(jsonb_agg(app.chat_msg_json(m) order by m.created_at), '[]'::jsonb) into msgs
        from app.chat_messages m where m.thread_id = t.id and m.updated_at > p_since - interval '5 seconds';
    else
      select coalesce(jsonb_agg(x.j order by x.created_at), '[]'::jsonb), min(x.created_at) into msgs, oldest
        from (select app.chat_msg_json(m) j, m.created_at from app.chat_messages m
               where m.thread_id = t.id and (p_before is null or m.created_at < p_before) order by m.created_at desc limit 60) x;
    end if;
  end if;
  return jsonb_build_object('thread', app.support_thread_json(t), 'messages', msgs,
    'cursor', coalesce((select max(updated_at) from app.chat_messages where thread_id = t.id), now()),
    'more', p_since is null and oldest is not null and exists (select 1 from app.chat_messages where thread_id = t.id and created_at < oldest),
    'last_read_at', case when t.id is null then null when t.user_id = me then t.user_read_at else t.team_read_at end,
    'me', jsonb_build_object('name', (select full_name from app.profiles where id = me), 'team', team));
end $$;

-- write in a support conversation: the person in their own (opened by their first message), the team in any one
create or replace function app.support_post(p_thread uuid, p_body text, p_reply_to uuid default null) returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); team boolean := app.chat_team(app.uid()); t app.support_threads; b text := btrim(coalesce(p_body, '')); m app.chat_messages; n int;
begin
  if me is null or not exists (select 1 from app.profiles where id = me) then raise exception 'sign in first'; end if;
  if b = '' then raise exception 'write a message first'; end if;
  if length(b) > 2000 then raise exception 'a message is at most 2,000 characters'; end if;
  if p_thread is null then
    insert into app.support_threads(user_id) values (me) on conflict (user_id) do nothing;
    select * into t from app.support_threads where user_id = me for update;
  else
    if not team then raise exception 'only an administrator can answer in another person''s support chat'; end if;
    select * into t from app.support_threads where id = p_thread for update;
    if t.id is null then raise exception 'support chat not found'; end if;
  end if;
  if not team then
    select count(*) into n from app.chat_messages where author_id = me and created_at > now() - interval '1 minute';
    if n >= 6 then raise exception 'check limit: slow down: at most 6 messages a minute'; end if;
  end if;
  if exists (select 1 from app.chat_messages where thread_id = t.id and author_id = me and body = b and deleted_at is null and created_at > now() - interval '2 minutes') then
    raise exception 'you just sent that message';
  end if;
  if p_reply_to is not null then perform app.chat_reply_ok(p_reply_to, t.id); end if;
  insert into app.chat_messages(author_id, body, thread_id, reply_to) values (me, b, t.id, p_reply_to) returning * into m;
  if t.user_id = me then
    update app.support_threads set last_message_at = now(), last_user_at = now(), user_read_at = now(), done_at = null, done_by = null where id = t.id;
  else
    update app.support_threads set last_message_at = now(), last_team_at = now(), team_read_at = now(), team_read_by = me where id = t.id;
  end if;
  return app.chat_msg_json(m);
end $$;

create or replace function app.support_read(p_thread uuid) returns void language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid();
begin
  if me is null then raise exception 'sign in first'; end if;
  if p_thread is null then
    update app.support_threads set user_read_at = now() where user_id = me;
  else
    if not app.chat_team(me) then raise exception 'only an administrator can do this'; end if;
    update app.support_threads set team_read_at = now(), team_read_by = me where id = p_thread;
    if not found then raise exception 'support chat not found'; end if;
  end if;
end $$;

create or replace function app.support_done(p_thread uuid, p_done boolean) returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); t app.support_threads;
begin
  if not app.chat_team(me) then raise exception 'only an administrator can do this'; end if;
  update app.support_threads set done_at = case when p_done then now() end, done_by = case when p_done then me end where id = p_thread returning * into t;
  if t.id is null then raise exception 'support chat not found'; end if;
  perform app.log(case when p_done then 'support.done' else 'support.reopen' end, 'support_thread', p_thread::text, jsonb_build_object('user', t.user_id));
  return app.support_thread_json(t);
end $$;

-- the team's inbox: every conversation with a message, waiting ones first (oldest wait first), then the newest; at most 300
create or replace function app.support_inbox() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.chat_team(app.uid()) then raise exception 'only an administrator can see the support inbox'; end if;
  return jsonb_build_object(
    'threads', coalesce((select jsonb_agg(x.j order by x.waiting desc, case when x.waiting then x.wait_from end asc, x.done, x.last desc) from (
      select app.support_thread_json(t) || jsonb_build_object(
          'unread', t.last_user_at is not null and t.last_user_at > coalesce(t.team_read_at, '-infinity'::timestamptz),
          'messages', (select count(*) from app.chat_messages m where m.thread_id = t.id and m.deleted_at is null),
          'last', (select jsonb_build_object('body', case when m.deleted_at is null then left(m.body, 140) end, 'team', m.author_id <> t.user_id, 'at', m.created_at)
                     from app.chat_messages m where m.thread_id = t.id order by m.created_at desc limit 1)) j,
        (t.last_user_at is not null and t.last_user_at > coalesce(t.last_team_at, '-infinity'::timestamptz) and t.done_at is null) waiting,
        (select min(m.created_at) from app.chat_messages m where m.thread_id = t.id and m.author_id = t.user_id and m.created_at > coalesce(t.last_team_at, '-infinity'::timestamptz)) wait_from,
        t.done_at is not null done, t.last_message_at last
      from app.support_threads t where t.last_message_at is not null order by t.last_message_at desc limit 300) x), '[]'::jsonb),
    'waiting', (select count(*) from app.support_threads t where t.last_user_at > coalesce(t.last_team_at, '-infinity'::timestamptz) and t.done_at is null),
    'unread', (select count(*) from app.support_threads t where t.last_user_at > coalesce(t.team_read_at, '-infinity'::timestamptz)));
end $$;

-- for the Support tab: the team's waiting and unread conversations; a person's unread answers from the team (at most 99)
create or replace function app.support_me() returns jsonb language sql stable security definer set search_path = app as $$
  select case when app.uid() is null then null
    when app.chat_team(app.uid()) then jsonb_build_object('team', true,
      'waiting', (select count(*)::int from app.support_threads t where t.last_user_at > coalesce(t.last_team_at, '-infinity'::timestamptz) and t.done_at is null),
      'unread', (select count(*)::int from app.support_threads t where t.last_user_at > coalesce(t.team_read_at, '-infinity'::timestamptz)))
    else jsonb_build_object('team', false, 'started', exists (select 1 from app.support_threads where user_id = app.uid()),
      'unread', least(99, (select count(*) from app.support_threads t join app.chat_messages m on m.thread_id = t.id
        where t.user_id = app.uid() and m.author_id <> app.uid() and m.deleted_at is null and m.created_at > coalesce(t.user_read_at, '-infinity'::timestamptz)))::int) end
$$;

revoke execute on function app.chat_is_member(uuid), app.chat_taggable(), app.chat_mentions(text, uuid), app.chat_room_check(app.chat_messages), app.chat_can_write(),
  app.chat_reply_ok(uuid, uuid), app.support_thread_json(app.support_threads), app.chat_msg_json(app.chat_messages), app.chat_member() from public;
revoke execute on function app.chat_post(text, uuid), app.chat_edit(uuid, text), app.chat_react(uuid, text, boolean), app.chat_people(text),
  app.support_feed(uuid, timestamptz, timestamptz), app.support_post(uuid, text, uuid), app.support_read(uuid), app.support_done(uuid, boolean),
  app.support_inbox(), app.support_me() from public;
grant execute on function app.chat_post(text, uuid), app.chat_edit(uuid, text), app.chat_react(uuid, text, boolean), app.chat_people(text),
  app.support_feed(uuid, timestamptz, timestamptz), app.support_post(uuid, text, uuid), app.support_read(uuid), app.support_done(uuid, boolean),
  app.support_inbox(), app.support_me() to authenticated;
