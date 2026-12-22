# Cupel chat (Cupel 2.9.7, everyone from 2.9.8; replies, edits, reactions, tags and Support from 2.9.11): how it works

One group chat inside the portal (the **Chat** tab) where Cupel's team and Cupel's people talk: questions about tasks, reviews and pay,
announcements, and help between experts.

## Who is in it
- Cupel's team (admins and leads): always.
- Every other signed-in account, including people who have opened a business account (2.9.8; 2.9.7 left those out, which hid the chat
  from experts who had also opened one). Only suspended experts are left out: they see no Chat tab, and the API and the database both
  refuse them (`app.chat_member()`).

Members see each other's names, never emails. Cupel's team sees, in addition, each author's account id (to mute them) and who is muted.

## Messages
- Plain text up to 2,000 characters; new lines are kept, `https://` links become links that open in a new tab, nothing else is formatted.
- Enter sends, Shift+Enter adds a line.
- Limits for members: at most 6 messages a minute, and not the same text twice within two minutes. Cupel's team has no rate limit.
- A member can remove their own messages. The text is gone for everyone; the message shows as removed.
- The page fetches what is new every 4 seconds while it is open (every 20 seconds in a background tab); the other tabs check the unread
  count every minute and show it on the Chat tab. Opening the chat marks it read. Earlier messages load 60 at a time.

## Replies, edits, likes and emoji, tags (2.9.11)
Under every message: **Reply · Like · React**, and **Edit · Remove** on your own (shown on every device; no hovering needed).
- **Reply**: the box shows "Replying to …" (Esc or Cancel drops it). The reply carries a quote of the message it answers (author and the
  first 160 characters); clicking the quote scrolls to that message and flashes it. If the original is edited, the quote follows; if it is
  removed, the quote says so. A removed message cannot be answered, and a reply stays in its own conversation.
- **Edit** your own message (not someone else's, not even as the team): Enter saves, Esc cancels. It is marked *edited* (the time on hover);
  the audit log keeps the earlier text (`chat.edit`). A muted member, or any member while the chat is paused, cannot edit in the group chat.
  The team can edit its own pinned messages from the pinned box.
- **Like** gives 👍; **React** opens ten emoji: 👍 ❤️ 😂 🎉 🙏 👀 ✅ 🔥 😮 😢 (`app.chat_reactions`; the database refuses any other). Each emoji
  shows as a chip with its count, highlighted if it is yours, with up to ten names on hover; a second click takes it back.
- The 😊 button beside **Send** puts an emoji into the message.
- **Tags**: type `@` and a name: the box offers Cupel's team and the people who have taken part in the chat (at most 8; names only; never
  you; members who never wrote and suspended experts are not offered). Arrows choose, Enter or Tab picks. A message tags "@Full Name"
  followed by anything but a letter or digit, case aside; longer names win (`@Jeuri Kamau` does not also tag `Jeuri`); nobody tags
  themselves; at most 20 per message (`app.chat_mentions`, worked out again on edit). A tagged person sees the message marked *tagged you*
  and their name highlighted, and an **@** on their Chat tab until they read the chat (`chat_me().mentions`).

## Support (2.9.11)
A private conversation between each person and Cupel's team: the **Support** tab, for everyone signed in, including business accounts and
suspended experts. It opens with the person's first message (`app.support_threads`, one per person; its messages are rows of
`app.chat_messages` with their `thread_id`). Only that person and Cupel's team can see it: anyone else asking for one of its messages by
id is told it does not exist, and it never reaches the group chat, its pins, its counts or its tags. Reply, edit, like and emoji work as
in the group chat; the same limits apply (6 messages a minute, 2,000 characters); muting and pausing the group chat do not close it.

For Cupel's team the Support tab is the **inbox**: every conversation with the person's name and email, the last message, and *Waiting*
(the person wrote last), *Answered*, *Done* and *New* (not read by the team). Waiting ones come first, the longest wait at the top; the
tab counts the waiting ones. Opening one marks it read for the team; answering ends the wait. **Mark done** files it below the others
(`support.done` in the audit log) until the person writes again. The person's Support tab counts the team's unread answers. The inbox
refreshes every 15 seconds; an open conversation every 4.

## Moderation (Cupel's team)
- **Remove** any message: it shows as "Removed by Cupel's team"; its text is kept only in the audit log.
- **Pin** up to 5 messages; pinned messages show above the chat for everyone. Removing a pinned message unpins it.
- **Mute** a member (with an optional reason): they can still read but cannot post, and are told so. **Unmute** from the message or from
  the Moderation box below the chat, which lists who is muted, why and by whom. Cupel's team cannot be muted.
- **Pause the chat**: members can read but not post; Cupel's team can still post (for example to say why). **Open the chat** to undo.
- Every removal by the team, pin, unpin, mute, unmute and pause is in the audit log. The team can remove messages in support
  conversations too; pinning and muting are for the group chat only.

## Where it lives
- Database: `db/migrations/0043_v297_intake_domains_and_chat.sql`: tables `app.chat_messages`, `app.chat_reads`, `app.chat_mutes`
  (row-level security on, no direct access) and the functions `app.chat_feed`, `app.chat_post`, `app.chat_delete`, `app.chat_pin`,
  `app.chat_mute`, `app.chat_read`, `app.set_chat_settings`, `app.chat_me`. The setting is `task_settings.chat_on`.
- API (`server/api.mjs`): `GET /chat` (`?since=` for what changed, `?before=` for earlier messages), `GET /chat/unread`,
  `POST /chat/messages`, `POST /chat/messages/:id/delete`, `POST /chat/read`, `POST /admin/chat/messages/:id/pin`,
  `POST /admin/chat/mutes`, `PATCH /admin/chat/settings`. `/me` carries `chat: {member, unread}`.
- Portal: `VIEWS.chat` and the `chat*` helpers in `app/portal.js`; styles under `.chat-` in `app/portal.css`.
- 2.9.11: `db/migrations/0047_v2911_chat_replies_reactions_support.sql` adds `chat_messages.thread_id`, `reply_to`, `edited_at` and
  `mentions`, the tables `app.chat_reactions` and `app.support_threads`, and the functions `app.chat_edit`, `app.chat_react`,
  `app.chat_people`, `app.chat_mentions`, `app.support_feed`, `app.support_post`, `app.support_read`, `app.support_done`,
  `app.support_inbox`, `app.support_me`; every group-chat function was redefined to keep to `thread_id is null`. API: `PATCH
  /chat/messages/:id`, `POST /chat/messages/:id/react`, `GET /chat/people?q=`, `GET /me/counts`, `GET /support`, `GET /support/unread`,
  `POST /support/messages`, `POST /support/read`, `GET /admin/support`, `GET /admin/support/:id`, `POST /admin/support/:id/messages`,
  `POST /admin/support/:id/read`, `POST /admin/support/:id/done`; `POST /chat/messages` takes `reply_to`. `/me` carries `support`.
  Portal: one message view (`chatOpen`) serves the group chat and every support conversation; `VIEWS.support` is the person's
  conversation or, for the team, the inbox (`#support`) and a conversation (`#support/<id>`).

## Tests
`node test/v297_test.mjs` (membership, posting and limits, the feed, removing, pinning, muting, pausing, the audit log, the database's own
guards) and `python3 test/v297_e2e.py` (three people in Chrome at once, a business client, a phone). 2.9.11: `node test/v2911_test.mjs`
(replies, edits, reactions, tags, Support and who may see it) and `python3 test/v2911_e2e.py` (three people in Chrome, a touch phone).
