// Cupel 2.9.7: Cupel chat, against a fresh local database. Who is in the chat (the team, experts and contributors; not business clients or
// suspended experts), posting and its limits, the feed and polling by cursor, unread counts, removing, pinning, muting and pausing, what
// each member may see, and the audit log.
// 2.9.8: people with a business account are in the chat too (only suspended experts are left out).
// Run: node test/v297_test.mjs
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { connect } from './lib/pgwire.mjs';
import { createApi } from '../server/api.mjs';
import { makeDb } from '../server/db.mjs';

let passed = 0; let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS: ' + name); } else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 600) : '')); }
}
const DB = 'cupel_v297_test';
const psql = (args) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
execFileSync('python3', ['build.py'], { stdio: 'ignore' });
psql(['-d', 'postgres', '-c', `drop database if exists ${DB}`, '-c', `create database ${DB}`]);
for (const f of readdirSync('netlify/database/migrations').sort()) psql(['-d', DB, '-f', `netlify/database/migrations/${f}`]);
const sql = (q) => psql(['-d', DB, '-Atc', q]).trim();
const api = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: null, mailer: null, config: { adminEmails: ['admin@cupel.test'] }, log: { error() {}, warn() {} } });
const U = (n, email, name) => ({ sub: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, email, user_metadata: { full_name: name } });
const admin = U(1, 'admin@cupel.test', 'Peter Owner'); const e1 = U(2, 'amina@cupel.test', 'Amina Expert'); const e2 = U(3, 'brian@cupel.test', 'Brian Contributor');
const biz = U(4, 'buyer@acme.test', 'Acme Buyer'); const sus = U(5, 'sus@cupel.test', 'Suspended Expert');
const call = async (user, method, path, body) => api.handle({ method, path, user, rawBody: body === undefined ? '' : JSON.stringify(body) });
const ok = (x) => x.status === 200;
for (const u of [admin, e1, e2, biz, sus]) await call(u, 'GET', '/me');
sql(`insert into app.organizations (id, name, created_by) values ('00000000-0000-4000-9000-000000000001', 'Acme Labs', '${biz.sub}');
     insert into app.org_members (org_id, user_id, role) values ('00000000-0000-4000-9000-000000000001', '${biz.sub}', 'owner');
     insert into app.expert_profiles (user_id, status) values ('${sus.sub}', 'suspended') on conflict (user_id) do update set status = 'suspended'`);
const post = (u, body) => call(u, 'POST', '/chat/messages', { body });

// ===== who is in the chat =====
let r = await call(e1, 'GET', '/me');
check('an expert is in the chat, with nothing unread', ok(r) && r.body.chat.member === true && r.body.chat.unread === 0, r.body.chat);
r = await call(admin, 'GET', '/me');
check('Cupel\'s team is in the chat', ok(r) && r.body.chat.member === true, r.body.chat);
r = await call(biz, 'GET', '/me');
check('2.9.8: someone with a business account is in the chat too', ok(r) && r.body.chat.member === true, r.body.chat);
r = await call(sus, 'GET', '/me');
check('a suspended expert is not in the chat', ok(r) && r.body.chat.member === false, r.body.chat);
r = await call(biz, 'GET', '/chat');
check('...and reads it', ok(r) && Array.isArray(r.body.messages), r.status);
r = await call(sus, 'GET', '/chat');
check('a suspended expert cannot read the chat (403)', r.status === 403 && /not a member of the chat/.test(r.body.error), r.body);
r = await post(sus, 'Hello?');
check('...or post in it', r.status === 403, r.body);
r = await call(null, 'GET', '/chat');
check('nor anyone signed out', r.status === 401, r.status);

// ===== posting =====
r = await call(e1, 'GET', '/chat');
check('an empty chat: no messages, open, the member is not team and not muted', ok(r) && r.body.messages.length === 0 && r.body.more === false && r.body.on === true &&
  r.body.me.team === false && r.body.me.muted === false && r.body.me.name === 'Amina Expert' && r.body.muted === null && r.body.pinned.length === 0, r.body);
r = await post(e1, '  Hello Cupel! Where do I ask about the probe? https://getcupel.com/intake  ');
const m1 = r.body;
check('a member posts: the text is trimmed, the message is theirs', ok(r) && m1.body === 'Hello Cupel! Where do I ask about the probe? https://getcupel.com/intake' && m1.mine === true &&
  m1.author.name === 'Amina Expert' && m1.author.team === false && !('id' in m1.author) && !('email' in m1.author), m1);
r = await call(e2, 'GET', '/me');
check('another member has it unread', r.body.chat.unread === 1, r.body.chat);
r = await call(e2, 'GET', '/chat');
check('...and sees it, not as theirs, without the author\'s id or email', ok(r) && r.body.messages.length === 1 && r.body.messages[0].mine === false &&
  !('id' in r.body.messages[0].author) && !JSON.stringify(r.body).includes('amina@cupel.test'), r.body.messages[0]);
r = await call(admin, 'GET', '/chat');
check('the team sees the author\'s id and whether they are muted, never their email', ok(r) && r.body.messages[0].author.id === e1.sub && r.body.messages[0].author.muted === false &&
  !JSON.stringify(r.body).includes('amina@cupel.test') && Array.isArray(r.body.muted), r.body.messages[0].author);
r = await post(e1, '   ');
check('an empty message is refused', r.status === 400, r.body);
r = await post(e1, 'x'.repeat(2001));
check('a message is at most 2,000 characters', r.status === 400 && /2,000/.test(r.body.error), r.body);
r = await post(e1, 'Hello Cupel! Where do I ask about the probe? https://getcupel.com/intake');
check('the same message twice in two minutes is refused', r.status === 400 && /just sent/.test(r.body.error), r.body);
for (let k = 2; k <= 6; k++) await post(e1, 'Message number ' + k);
r = await post(e1, 'Message number 7');
check('at most 6 messages a minute (429)', r.status === 429 && /Slow down/.test(r.body.error), r);
for (let k = 1; k <= 8; k++) r = await post(admin, 'Team note ' + k);
check('Cupel\'s team is not rate-limited, and its messages carry the team mark', ok(r) && r.body.author.team === true, r.body);

// ===== the feed: polling by cursor, reading, older messages =====
r = await call(e2, 'GET', '/chat');
const cursor = r.body.cursor;
check('the feed has a cursor and the last read time (none yet)', typeof cursor === 'string' && r.body.last_read_at === null, r.body.cursor);
await new Promise((res) => setTimeout(res, 50));
r = await post(admin, 'Welcome, everyone. Pinned rules follow.');
const welcome = r.body;
r = await call(e2, 'GET', '/chat?since=' + encodeURIComponent(cursor));
check('a poll since the cursor returns what is new', ok(r) && r.body.messages.some((m) => m.id === welcome.id) && r.body.messages.length < 20, r.body.messages.length);
r = await call(e2, 'GET', '/chat?since=not-a-time');
check('a malformed cursor is refused', r.status === 400, r.body);
r = await call(e2, 'POST', '/chat/read');
check('reading the chat clears the unread count', ok(r) && (await call(e2, 'GET', '/me')).body.chat.unread === 0);
await post(admin, 'One more note.');
check('...which counts again from there', (await call(e2, 'GET', '/me')).body.chat.unread === 1);
r = await call(e2, 'GET', '/chat');
check('the feed says when the member last read it', typeof r.body.last_read_at === 'string', r.body.last_read_at);

// ===== removing =====
r = await call(e2, 'POST', '/chat/messages/' + m1.id + '/delete');
check('a member cannot remove another member\'s message', r.status === 403, r.body);
r = await call(e1, 'POST', '/chat/messages/' + m1.id + '/delete');
check('a member removes their own message: no text, not by the team', ok(r) && r.body.deleted === true && r.body.body === null && r.body.removed_by_team === false, r.body);
r = await call(e2, 'GET', '/chat?since=' + encodeURIComponent(cursor));
check('the removal reaches the others at their next poll, without the text', r.body.messages.some((m) => m.id === m1.id && m.deleted && m.body === null) && !JSON.stringify(r.body).includes('Where do I ask about the probe'), r.body.messages.length);
const e2msg = (await post(e2, 'Selling my account, DM me')).body;
r = await call(admin, 'POST', '/chat/messages/' + e2msg.id + '/delete');
check('the team removes a member\'s message, marked as removed by the team', ok(r) && r.body.removed_by_team === true && r.body.body === null, r.body);
check('...and the audit log keeps the text', sql(`select detail ->> 'body' from app.audit_log where action = 'chat.remove' order by at desc limit 1`) === 'Selling my account, DM me');
r = await call(e1, 'POST', '/chat/messages/00000000-0000-4000-8000-0000000000ff/delete');
check('removing a message that does not exist is a 404', r.status === 404, r.status);

// ===== pinning =====
r = await call(e1, 'POST', '/admin/chat/messages/' + welcome.id + '/pin', { pin: true });
check('a member cannot pin', r.status === 403, r.body);
r = await call(admin, 'POST', '/admin/chat/messages/' + welcome.id + '/pin', { pin: true });
check('the team pins a message', ok(r) && r.body.pinned === true, r.body);
r = await call(e2, 'GET', '/chat');
check('members see it among the pinned messages', r.body.pinned.length === 1 && r.body.pinned[0].id === welcome.id, r.body.pinned);
const extra = [];
for (let k = 1; k <= 5; k++) extra.push((await post(admin, 'Rule ' + k)).body);
for (const m of extra.slice(0, 4)) await call(admin, 'POST', '/admin/chat/messages/' + m.id + '/pin', { pin: true });
r = await call(admin, 'POST', '/admin/chat/messages/' + extra[4].id + '/pin', { pin: true });
check('at most five messages are pinned', r.status === 400 && /at most 5/.test(r.body.error), r.body);
r = await call(admin, 'POST', '/admin/chat/messages/' + extra[0].id + '/pin', { pin: false });
check('unpinning makes room', ok(r) && r.body.pinned === false && ok(await call(admin, 'POST', '/admin/chat/messages/' + extra[4].id + '/pin', { pin: true })));
r = await call(admin, 'POST', '/admin/chat/messages/' + m1.id + '/pin', { pin: true });
check('a removed message cannot be pinned', r.status === 400, r.body);
await call(admin, 'POST', '/chat/messages/' + extra[4].id + '/delete');
r = await call(e1, 'GET', '/chat');
check('removing a pinned message unpins it', !r.body.pinned.some((m) => m.id === extra[4].id) && r.body.pinned.length === 4, r.body.pinned.length);

// ===== muting =====
r = await call(e1, 'POST', '/admin/chat/mutes', { user_id: e2.sub, mute: true });
check('a member cannot mute', r.status === 403, r.body);
r = await call(admin, 'POST', '/admin/chat/mutes', { user_id: admin.sub, mute: true });
check('the team cannot be muted', r.status === 400, r.body);
r = await call(admin, 'POST', '/admin/chat/mutes', { user_id: e2.sub, mute: true, reason: 'Selling accounts' });
check('the team mutes a member', ok(r) && r.body.muted === true, r.body);
r = await post(e2, 'Can I still talk?');
check('a muted member cannot post', r.status === 400 && /muted you/.test(r.body.error), r.body);
r = await call(e2, 'GET', '/chat');
check('...but can read, and is told they are muted', ok(r) && r.body.me.muted === true && r.body.messages.length > 0, r.body.me);
r = await call(admin, 'GET', '/chat');
check('the team sees who is muted and why', r.body.muted.length === 1 && r.body.muted[0].name === 'Brian Contributor' && r.body.muted[0].reason === 'Selling accounts' &&
  r.body.messages.filter((m) => m.author.id === e2.sub).every((m) => m.author.muted === true), r.body.muted);
r = await call(admin, 'POST', '/admin/chat/mutes', { user_id: e2.sub, mute: false });
check('unmuted, the member posts again', ok(r) && ok(await post(e2, 'Thanks, understood.')));
check('muting and unmuting are in the audit log', Number(sql(`select count(*) from app.audit_log where action in ('chat.mute', 'chat.unmute')`)) === 2);

// ===== pausing =====
r = await call(e1, 'PATCH', '/admin/chat/settings', { on: false });
check('a member cannot pause the chat', r.status === 403, r.body);
r = await call(admin, 'PATCH', '/admin/chat/settings', { on: false });
check('the team pauses the chat', ok(r) && r.body.on === false, r.body);
r = await post(e2, 'Is it paused?');
check('while paused, members cannot post', r.status === 400 && /paused/.test(r.body.error), r.body);
r = await post(admin, 'Paused for maintenance; back soon.');
check('...the team still can', ok(r), r.body);
r = await call(e2, 'GET', '/chat');
check('...and members still read it, told it is paused', ok(r) && r.body.on === false, r.body.on);
r = await call(admin, 'PATCH', '/admin/chat/settings', { on: true });
check('reopened, members post again', ok(r) && ok(await post(e2, 'Back again.')));

// ===== older messages =====
for (let k = 1; k <= 60; k++) await post(admin, 'Bulk ' + k);
r = await call(e1, 'GET', '/chat');
const first = r.body;
check('the feed opens with the latest 60, saying there is more', first.messages.length === 60 && first.more === true && first.messages[59].body === 'Bulk 60', [first.messages.length, first.more]);
r = await call(e1, 'GET', '/chat?before=' + encodeURIComponent(first.messages[0].at));
check('earlier messages come 60 at a time, oldest first, until none are left', ok(r) && r.body.messages.length > 0 && r.body.messages.length <= 60 && r.body.more === false &&
  r.body.messages.every((m) => Date.parse(m.at) < Date.parse(first.messages[0].at)), [r.body.messages.length, r.body.more]);

// ===== the database's own guards =====
let direct = null;
try { sql('set role authenticated; select count(*) from app.chat_messages'); } catch (e) { direct = String(e.stderr || e.message); }
check('signed-in users cannot read the chat tables directly', direct && /permission denied/.test(direct), direct);
let sus2 = null;
try { sql(`set request.jwt.claims = '{"sub": "${sus.sub}"}'; select app.chat_post('direct')`); } catch (e) { sus2 = String(e.stderr || e.message); }
check('the database refuses a suspended expert on its own', sus2 && /not a member of the chat/.test(sus2), sus2);
r = await post(biz, 'Hello from a business account.');
check('2.9.8: someone with a business account posts like any member', ok(r) && r.body.author.name === 'Acme Buyer' && r.body.author.team === false, r.body);
check('the audit log records pins and settings', ['chat.pin', 'chat.unpin', 'chat.settings'].every((a) => Number(sql(`select count(*) from app.audit_log where action = '${a}'`)) > 0));

console.log(failed ? `${failed} FAILED, ${passed} passed` : `ALL 2.9.7 TESTS PASSED (${passed})`);
process.exit(failed ? 1 : 0);
