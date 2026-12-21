# Cupel chat (Cupel 2.9.7, everyone from 2.9.8): how it works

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

## Moderation (Cupel's team)
- **Remove** any message: it shows as "Removed by Cupel's team"; its text is kept only in the audit log.
- **Pin** up to 5 messages; pinned messages show above the chat for everyone. Removing a pinned message unpins it.
- **Mute** a member (with an optional reason): they can still read but cannot post, and are told so. **Unmute** from the message or from
  the Moderation box below the chat, which lists who is muted, why and by whom. Cupel's team cannot be muted.
- **Pause the chat**: members can read but not post; Cupel's team can still post (for example to say why). **Open the chat** to undo.
- Every removal by the team, pin, unpin, mute, unmute and pause is in the audit log.

## Where it lives
- Database: `db/migrations/0043_v297_intake_domains_and_chat.sql`: tables `app.chat_messages`, `app.chat_reads`, `app.chat_mutes`
  (row-level security on, no direct access) and the functions `app.chat_feed`, `app.chat_post`, `app.chat_delete`, `app.chat_pin`,
  `app.chat_mute`, `app.chat_read`, `app.set_chat_settings`, `app.chat_me`. The setting is `task_settings.chat_on`.
- API (`server/api.mjs`): `GET /chat` (`?since=` for what changed, `?before=` for earlier messages), `GET /chat/unread`,
  `POST /chat/messages`, `POST /chat/messages/:id/delete`, `POST /chat/read`, `POST /admin/chat/messages/:id/pin`,
  `POST /admin/chat/mutes`, `PATCH /admin/chat/settings`. `/me` carries `chat: {member, unread}`.
- Portal: `VIEWS.chat` and the `chat*` helpers in `app/portal.js`; styles under `.chat-` in `app/portal.css`.

## Tests
`node test/v297_test.mjs` (membership, posting and limits, the feed, removing, pinning, muting, pausing, the audit log, the database's own
guards) and `python3 test/v297_e2e.py` (three people in Chrome at once, a business client, a phone).
