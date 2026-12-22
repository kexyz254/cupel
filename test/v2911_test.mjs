// Cupel 2.9.11: the chat's replies, edits, reactions and tags, and the private support chat, against a fresh local database.
// The group chat: a reply quotes the message it answers (and says so when that message is removed); only the author edits, the message is
// marked edited and the audit log keeps the earlier text; ten emoji can be given and taken back, with counts and names; @Name tags Cupel's
// team and people who have taken part (longest name first, never the author), counts on the tagged person's tab, and the names offered
// after "@" leave out people who never wrote and suspended experts. Support: each person's conversation opens with their first message,
// only they and Cupel's team see it (nobody else, not even by a message's id), the team answers from an inbox (waiting, new, done), the
// tabs count what is unread; support never reaches the group chat, its pins, its counts or its tags.
// Run: node test/v2911_test.mjs
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { connect } from './lib/pgwire.mjs';
import { createApi } from '../server/api.mjs';
import { makeDb } from '../server/db.mjs';

let passed = 0; let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS: ' + name); } else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 700) : '')); }
}
const DB = 'cupel_v2911_test';
const psql = (args) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
execFileSync('python3', ['build.py'], { stdio: 'ignore' });
psql(['-d', 'postgres', '-c', `drop database if exists ${DB}`, '-c', `create database ${DB}`]);
for (const f of readdirSync('netlify/database/migrations').sort()) psql(['-d', DB, '-f', `netlify/database/migrations/${f}`]);
const sql = (q) => psql(['-d', DB, '-Atc', q]).trim();
const api = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: null, mailer: null, config: { adminEmails: ['admin@cupel.test'] }, log: { error() {}, warn() {} } });
const U = (n, email, name) => ({ sub: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, email, user_metadata: { full_name: name } });
const admin = U(1, 'admin@cupel.test', 'Peter Owner'); const e1 = U(2, 'amina@cupel.test', 'Amina Otieno'); const e2 = U(3, 'brian@cupel.test', 'Brian Kim');
const jeuri = U(4, 'jeuri@cupel.test', 'Jeuri'); const jk = U(5, 'jk@cupel.test', 'Jeuri Kamau'); const quiet = U(6, 'quiet@cupel.test', 'Quiet Reader');
const biz = U(7, 'buyer@acme.test', 'Acme Buyer'); const sus = U(8, 'sus@cupel.test', 'Suspended Expert');
const call = async (user, method, path, body) => api.handle({ method, path, user, rawBody: body === undefined ? '' : JSON.stringify(body) });
const ok = (x) => x.status === 200;
for (const u of [admin, e1, e2, jeuri, jk, quiet, biz, sus]) await call(u, 'GET', '/me');
sql(`insert into app.organizations (id, name, created_by) values ('00000000-0000-4000-9000-000000000001', 'Acme Labs', '${biz.sub}');
     insert into app.org_members (org_id, user_id, role) values ('00000000-0000-4000-9000-000000000001', '${biz.sub}', 'owner');
     insert into app.expert_profiles (user_id, status) values ('${sus.sub}', 'suspended') on conflict (user_id) do update set status = 'suspended'`);
const post = (u, body, reply_to) => call(u, 'POST', '/chat/messages', reply_to ? { body, reply_to } : { body });
const feed = async (u) => (await call(u, 'GET', '/chat')).body;
const msgIn = (f, id) => f.messages.find((m) => m.id === id);
const counts = async (u) => (await call(u, 'GET', '/me/counts')).body;

// ===== replies =====
let r = await post(e1, 'What does the probe need, exactly?');
const q1 = r.body;
r = await post(e2, 'Eight trials of one model, each 4 hours.', q1.id);
const a1 = r.body;
check('a reply quotes the message it answers: its author and the start of its text', ok(r) && a1.reply && a1.reply.id === q1.id && a1.reply.name === 'Amina Otieno' &&
  a1.reply.body === 'What does the probe need, exactly?' && a1.reply.deleted === false, r.body);
r = await post(e2, 'Reply to nothing.', '00000000-0000-4000-8000-0000000000ff');
check('a reply to a message that does not exist is refused', r.status === 400 && /not in this conversation/.test(r.body.error), r.body);
r = await post(e2, 'Bad id.', 'not-an-id');
check('...and so is a reply with a malformed id', r.status === 400, r.body);
const gone = (await post(jk, 'A message I will take back.')).body;
await call(jk, 'POST', '/chat/messages/' + gone.id + '/delete');
r = await post(e2, 'Answering a removed one.', gone.id);
check('a removed message cannot be answered', r.status === 400 && /was removed/.test(r.body.error), r.body);

// ===== edits =====
r = await call(e2, 'PATCH', '/chat/messages/' + q1.id, { body: 'Hijacked' });
check('only the author edits a message', r.status === 400 && /only its author/.test(r.body.error), r.body);
r = await call(admin, 'PATCH', '/chat/messages/' + q1.id, { body: 'Hijacked' });
check('...not even Cupel\'s team edits someone else\'s', r.status === 400, r.body);
r = await call(e1, 'PATCH', '/chat/messages/' + q1.id, { body: 'What does the difficulty probe need, exactly?' });
check('the author edits it: new text, marked edited', ok(r) && r.body.body === 'What does the difficulty probe need, exactly?' && typeof r.body.edited === 'string', r.body);
check('the audit log keeps the earlier text', sql(`select detail ->> 'before' from app.audit_log where action = 'chat.edit' and entity_id = '${q1.id}'`) === 'What does the probe need, exactly?');
let f = await feed(e2);
check('the answer\'s quote shows the new text', msgIn(f, a1.id).reply.body === 'What does the difficulty probe need, exactly?', msgIn(f, a1.id).reply);
r = await call(e1, 'PATCH', '/chat/messages/' + q1.id, { body: '   ' });
check('an edit cannot empty a message', r.status === 400, r.body);
r = await call(jk, 'PATCH', '/chat/messages/' + gone.id, { body: 'Back again' });
check('a removed message cannot be edited', r.status === 400 && /removed message cannot be edited/.test(r.body.error), r.body);
r = await call(e1, 'PATCH', '/chat/messages/' + q1.id, { body: 'x'.repeat(2001) });
check('an edit keeps the 2,000-character limit', r.status === 400, r.body);
const editedAt = (await feed(e1)).messages.find((m) => m.id === q1.id).edited;
r = await call(e1, 'PATCH', '/chat/messages/' + q1.id, { body: 'What does the difficulty probe need, exactly?' });
check('saving the same text changes nothing', ok(r) && r.body.edited === editedAt, [r.body.edited, editedAt]);

// ===== reactions =====
r = await call(e2, 'POST', '/chat/messages/' + q1.id + '/react', { emoji: '👍' });
check('a like: 👍 with its count, marked as the reader\'s own', ok(r) && r.body.reactions.length === 1 && r.body.reactions[0].emoji === '👍' && r.body.reactions[0].n === 1 && r.body.reactions[0].mine === true, r.body.reactions);
await call(admin, 'POST', '/chat/messages/' + q1.id + '/react', { emoji: '👍' });
await call(admin, 'POST', '/chat/messages/' + q1.id + '/react', { emoji: '❤' });
r = await call(e2, 'POST', '/chat/messages/' + q1.id + '/react', { emoji: '👍' });
check('giving the same emoji twice counts once', ok(r) && r.body.reactions.find((x) => x.emoji === '👍').n === 2, r.body.reactions);
f = await feed(e1);
let rq = msgIn(f, q1.id).reactions;
check('the author sees 👍 2 (Brian Kim, Peter Owner) and ❤️ 1, none of them their own', rq.length === 2 && rq[0].emoji === '👍' && rq[0].n === 2 && rq[0].mine === false &&
  JSON.stringify(rq[0].names) === '["Brian Kim","Peter Owner"]' && rq[1].emoji === '❤️' && rq[1].n === 1, rq);
r = await call(e2, 'POST', '/chat/messages/' + q1.id + '/react', { emoji: '👍', on: false });
check('a like is taken back', ok(r) && r.body.reactions.find((x) => x.emoji === '👍').n === 1 && r.body.reactions.find((x) => x.emoji === '👍').mine === false, r.body.reactions);
r = await call(e2, 'POST', '/chat/messages/' + q1.id + '/react', { emoji: '💩' });
check('only the ten emoji are taken', r.status === 400 && /react with one of/.test(r.body.error), r.body);
r = await call(e2, 'POST', '/chat/messages/' + gone.id + '/react', { emoji: '👍' });
check('a removed message takes no reactions', r.status === 400, r.body);
const cur0 = f.cursor;
await call(e2, 'POST', '/chat/messages/' + q1.id + '/react', { emoji: '🎉' });
r = await call(e1, 'GET', '/chat?since=' + encodeURIComponent(cur0));
check('a reaction reaches other feeds through the poll', ok(r) && r.body.messages.some((m) => m.id === q1.id && m.reactions.some((x) => x.emoji === '🎉')), r.body.messages.length);
let blocked = null;
try { sql(`insert into app.chat_reactions (message_id, user_id, emoji) values ('${q1.id}', '${e2.sub}', '💩')`); } catch (e) { blocked = String(e.stderr || e.message); }
check('the database itself takes only the ten emoji', blocked && /check constraint/.test(blocked), blocked);

// ===== tags =====
await post(jeuri, 'Hi all, Jeuri here.'); await post(jk, 'Jeuri Kamau, new contributor.');
r = await post(e1, 'Thanks @Brian Kim! And @peter owner, can you confirm?');
const t1 = r.body;
check('@Name tags people, whatever the case', ok(r) && JSON.stringify(t1.mentions.slice().sort()) === '["Brian Kim","Peter Owner"]', t1.mentions);
r = await post(admin, 'Welcome @Jeuri Kamau.');
check('the longest name wins: "@Jeuri Kamau" tags Jeuri Kamau, not also Jeuri', ok(r) && JSON.stringify(r.body.mentions) === '["Jeuri Kamau"]', r.body.mentions);
r = await post(admin, 'And @Jeuri, welcome too; @Jeurix is nobody.');
check('"@Jeuri," tags Jeuri; "@Jeurix" tags nobody', ok(r) && JSON.stringify(r.body.mentions) === '["Jeuri"]', r.body.mentions);
r = await post(admin, 'Note to self, @Peter Owner.');
check('nobody tags themselves', ok(r) && r.body.mentions.length === 0, r.body.mentions);
r = await post(admin, 'Has @Quiet Reader seen this? Or @Suspended Expert?');
check('people who never wrote in the chat, and suspended experts, are not tagged', ok(r) && r.body.mentions.length === 0, r.body.mentions);
let c = await counts(e2);
check('Brian\'s Chat tab counts the tag', c.chat.mentions === 1 && c.chat.unread >= 1, c.chat);
f = await feed(e2);
check('...and the tagged message says it tags him', msgIn(f, t1.id).mentions_me === true && msgIn(f, a1.id).mentions_me === false);
await call(e2, 'POST', '/chat/read');
c = await counts(e2);
check('reading the chat clears the tag count', c.chat.mentions === 0 && c.chat.unread === 0, c.chat);
r = await call(e1, 'PATCH', '/chat/messages/' + t1.id, { body: 'Thanks @Brian Kim!' });
check('an edit works the tags out again', ok(r) && JSON.stringify(r.body.mentions) === '["Brian Kim"]', r.body.mentions);
r = await call(e2, 'GET', '/chat/people?q=je');
check('after "@je": Jeuri and Jeuri Kamau, names only', ok(r) && JSON.stringify(r.body.map((x) => x.name).sort()) === '["Jeuri","Jeuri Kamau"]' && r.body.every((x) => Object.keys(x).sort().join() === 'name,team'), r.body);
r = await call(e2, 'GET', '/chat/people?q=kam');
check('a later word of a name matches too ("kam": Jeuri Kamau)', ok(r) && r.body.length === 1 && r.body[0].name === 'Jeuri Kamau', r.body);
r = await call(e2, 'GET', '/chat/people?q=');
check('"@" alone offers at most 8 people: the team and those who wrote, never the reader, nobody who never wrote', ok(r) && r.body.length <= 8 && r.body.some((x) => x.name === 'Peter Owner' && x.team) &&
  !r.body.some((x) => ['Brian Kim', 'Quiet Reader', 'Suspended Expert', 'Acme Buyer'].includes(x.name)), r.body);
r = await call(sus, 'GET', '/chat/people?q=a');
check('a suspended expert cannot look names up', r.status === 403, r.body);

// ===== support: the person's side =====
r = await call(e1, 'GET', '/support');
check('before a first message, the support chat is empty', ok(r) && r.body.thread === null && r.body.messages.length === 0, r.body);
check('...and the Support tab has nothing unread', (await counts(e1)).support.unread === 0 && (await counts(e1)).support.team === false);
r = await call(e1, 'POST', '/support/messages', { body: 'Hello support, my payout has not arrived.' });
const s1 = r.body;
check('the first message opens the conversation', ok(r) && s1.mine === true && s1.body === 'Hello support, my payout has not arrived.', r.body);
r = await call(e1, 'GET', '/support');
const th1 = r.body.thread;
check('the person sees their conversation: waiting for an answer, no email shown to them', ok(r) && th1 && th1.waiting === true && r.body.messages.length === 1 && !('email' in th1.user), r.body.thread);
r = await call(sus, 'POST', '/support/messages', { body: 'Why was I suspended?' });
check('a suspended expert can still write to support', ok(r), r.body);
r = await call(biz, 'POST', '/support/messages', { body: 'Question about our invoice.' });
check('so can someone with a business account', ok(r), r.body);

// ===== support: nobody else sees it =====
f = await feed(e1);
check('support messages never show in the group chat', !f.messages.some((m) => /payout has not arrived|suspended|invoice/.test(m.body || '')), f.messages.map((m) => m.body));
r = await call(e2, 'GET', '/admin/support/' + th1.id);
check('another member cannot open someone\'s support chat', r.status === 403, r.body);
r = await call(e2, 'POST', '/chat/messages/' + s1.id + '/react', { emoji: '👍' });
check('...nor react to it by its id (told it does not exist)', r.status === 404, r.body);
r = await call(e2, 'PATCH', '/chat/messages/' + s1.id, { body: 'edited by someone else' });
check('...nor edit it', r.status === 404, r.body);
r = await call(e2, 'POST', '/chat/messages/' + s1.id + '/delete');
check('...nor remove it', r.status === 404, r.body);
r = await post(e2, 'Quoting a support message.', s1.id);
check('...nor quote it in the group chat', r.status === 400, r.body);
r = await call(admin, 'POST', '/admin/chat/messages/' + s1.id + '/pin', { pin: true });
check('support messages cannot be pinned', r.status === 400 && /group chat/.test(r.body.error), r.body);
r = await call(e2, 'POST', '/admin/support/' + th1.id + '/messages', { body: 'I am not the team' });
check('a member cannot answer in another person\'s support chat', r.status === 403, r.body);
r = await call(e2, 'GET', '/admin/support');
check('a member cannot see the inbox', r.status === 403, r.body);
c = await counts(e2);
check('support does not count on the group chat tab', c.chat.unread === 0, c.chat);

// ===== support: the team =====
c = await counts(admin);
check('the team\'s Support tab counts 3 waiting, 3 new', c.support.team === true && c.support.waiting === 3 && c.support.unread === 3, c.support);
r = await call(admin, 'GET', '/admin/support');
const box = r.body;
check('the inbox lists the 3 conversations waiting, oldest wait first, with name, email and the last message', ok(r) && box.threads.length === 3 && box.waiting === 3 &&
  box.threads[0].user.name === 'Amina Otieno' && box.threads[0].user.email === 'amina@cupel.test' && box.threads[0].waiting && box.threads[0].unread &&
  box.threads[0].last.body === 'Hello support, my payout has not arrived.' && box.threads[0].last.team === false, box.threads.map((x) => x.user && x.user.name));
r = await call(admin, 'GET', '/admin/support/' + th1.id);
check('the team opens a conversation', ok(r) && r.body.thread.id === th1.id && r.body.messages.length === 1 && r.body.thread.user.email === 'amina@cupel.test', r.body.thread);
await call(admin, 'POST', '/admin/support/' + th1.id + '/read');
check('opening it marks it read for the team (still waiting)', (await counts(admin)).support.unread === 2 && (await counts(admin)).support.waiting === 3);
r = await call(admin, 'POST', '/admin/support/' + th1.id + '/messages', { body: 'Hi Amina, it goes out on Friday.', reply_to: s1.id });
const s2 = r.body;
check('the team answers, quoting her message, marked as the team', ok(r) && s2.reply.id === s1.id && s2.author.team === true, r.body);
c = await counts(e1);
check('her Support tab counts the answer', c.support.unread === 1, c.support);
r = await call(e1, 'GET', '/support');
check('she sees it, the conversation no longer waiting', ok(r) && r.body.messages.length === 2 && r.body.thread.waiting === false && r.body.messages[1].author.team === true, r.body.thread);
await call(e1, 'POST', '/support/read');
check('reading clears her count', (await counts(e1)).support.unread === 0);
r = await call(e1, 'POST', '/chat/messages/' + s2.id + '/react', { emoji: '🙏' });
check('she reacts to the team\'s answer', ok(r) && r.body.reactions[0].emoji === '🙏', r.body);
r = await call(e1, 'PATCH', '/chat/messages/' + s1.id, { body: 'Hello support, my December payout has not arrived.' });
check('she edits her own support message', ok(r) && typeof r.body.edited === 'string' && r.body.mentions.length === 0, r.body);
r = await call(e1, 'PATCH', '/chat/messages/' + s2.id, { body: 'changed' });
check('...but not the team\'s answer', r.status === 400, r.body);
r = await call(e1, 'POST', '/support/messages', { body: 'Thanks! Also @Brian Kim says hi.' });
check('support messages tag nobody', ok(r) && r.body.mentions.length === 0, r.body.mentions);
check('her new message makes it wait again', (await call(admin, 'GET', '/admin/support')).body.threads.find((x) => x.id === th1.id).waiting === true);
r = await call(admin, 'POST', '/admin/support/' + th1.id + '/done', { done: true });
check('the team marks it done', ok(r) && r.body.done === true && r.body.waiting === false, r.body);
r = await call(admin, 'GET', '/admin/support');
check('a done conversation goes below the waiting ones', r.body.threads[r.body.threads.length - 1].id === th1.id && r.body.waiting === 2, r.body.threads.map((x) => [x.user.name, x.waiting, x.done]));
r = await call(e1, 'POST', '/support/messages', { body: 'One more thing.' });
check('her next message opens it again', (await call(admin, 'GET', '/admin/support')).body.threads.find((x) => x.id === th1.id).done === false);
r = await call(e1, 'POST', '/admin/support/' + th1.id + '/done', { done: true });
check('a member cannot mark conversations done', r.status === 403, r.body);
r = await call(admin, 'POST', '/chat/messages/' + s1.id + '/delete');
check('the team can remove a message in a support chat (logged with its text)', ok(r) && r.body.deleted === true &&
  sql(`select detail ->> 'thread' from app.audit_log where action = 'chat.remove' order by at desc limit 1`) === th1.id);
r = await call(e1, 'GET', '/support');
check('...and the person sees it removed by the team, and the quote of it says so', r.body.messages.find((m) => m.id === s1.id).removed_by_team === true &&
  r.body.messages.find((m) => m.id === s2.id).reply.deleted === true, r.body.messages.map((m) => [m.body, m.deleted]));
r = await call(admin, 'GET', '/admin/support/00000000-0000-4000-8000-0000000000ff');
check('an unknown conversation is 404', r.status === 404, r.body);
for (let k = 0; k < 6; k++) await call(e2, 'POST', '/support/messages', { body: 'Quick message ' + k });
r = await call(e2, 'POST', '/support/messages', { body: 'One too many' });
check('support keeps the chat\'s limit of 6 messages a minute', r.status === 429, r.body);
r = await call(e2, 'POST', '/support/messages', { body: 'x'.repeat(2001) });
check('...and its 2,000 characters', r.status === 400, r.body);

// ===== the group chat's own rules still hold =====
await call(admin, 'POST', '/admin/chat/mutes', { user_id: jeuri.sub, mute: true, reason: 'test' });
const jm = (await feed(jeuri)).messages.find((m) => m.mine);
r = await call(jeuri, 'PATCH', '/chat/messages/' + jm.id, { body: 'Edited while muted' });
check('a muted member cannot edit in the group chat', r.status === 400 && /muted/.test(r.body.error), r.body);
r = await call(jeuri, 'POST', '/chat/messages/' + q1.id + '/react', { emoji: '👍' });
check('...nor react', r.status === 400 && /muted/.test(r.body.error), r.body);
r = await call(jeuri, 'POST', '/support/messages', { body: 'Why am I muted?' });
check('...but can still write to support', ok(r), r.body);
await call(admin, 'POST', '/admin/chat/mutes', { user_id: jeuri.sub, mute: false });
await call(admin, 'PATCH', '/admin/chat/settings', { on: false });
r = await call(e1, 'POST', '/chat/messages/' + q1.id + '/react', { emoji: '👀' });
check('while the chat is paused, members cannot react', r.status === 400 && /paused/.test(r.body.error), r.body);
r = await call(admin, 'POST', '/chat/messages/' + q1.id + '/react', { emoji: '👀' });
check('...the team can', ok(r), r.body);
r = await call(biz, 'POST', '/support/messages', { body: 'Support stays open while the chat is paused.' });
check('...and support stays open', ok(r), r.body);
await call(admin, 'PATCH', '/admin/chat/settings', { on: true });
r = await call(sus, 'GET', '/chat');
check('a suspended expert is still outside the group chat', r.status === 403, r.body);
r = await call(sus, 'GET', '/support');
check('...yet sees their own support chat', ok(r) && r.body.messages.length === 1, r.body);
let direct = null;
try { sql('set role authenticated; select count(*) from app.support_threads'); } catch (e) { direct = String(e.stderr || e.message); }
check('signed-in users cannot read the support or reaction tables directly', direct && /permission denied/.test(direct), direct);
direct = null;
try { sql('set role authenticated; select count(*) from app.chat_reactions'); } catch (e) { direct = String(e.stderr || e.message); }
check('...nor the reactions', direct && /permission denied/.test(direct), direct);
r = await call(e1, 'GET', '/me');
check('/me carries the Support tab\'s count', ok(r) && r.body.support && r.body.support.team === false && typeof r.body.support.unread === 'number', r.body.support);
check('the audit log records edits, removals and done marks', ['chat.edit', 'chat.remove', 'support.done'].every((a) => Number(sql(`select count(*) from app.audit_log where action = '${a}'`)) > 0));

console.log(failed ? `${failed} FAILED, ${passed} passed` : `ALL 2.9.11 TESTS PASSED (${passed})`);
process.exit(failed ? 1 : 0);
