// Cupel 2.10: accounts (suspend, reactivate, delete), the activity log, screening questions, the idea check and the Overview's data.
// Run: node test/v2100_test.mjs   (needs the cluster on port 5433)
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { connect } from './lib/pgwire.mjs';
import { createApi } from '../server/api.mjs';
import { makeDb } from '../server/db.mjs';
import { normalizeIdea, ideaPrompt, IDEA_SYSTEM, makeIdeaReviewer } from '../server/idea-review.mjs';
import { accountEmail } from '../server/mail.mjs';

let passed = 0; let failed = 0;
function check(name, cond, extra) { if (cond) { passed++; console.log('PASS: ' + name); } else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 900) : '')); } }

// ===== the idea reading's rules =====
const good = { verdict: 'go', safety: 'ok', fit: true, clear: true, checkable: true, originality_concern: false, too_easy_risk: 2, strengths: ['a'], problems: [], questions: [], feedback: 'Build it. It is close to SYS-0009.', overlap: [{ code: 'SYS-0009', why: 'same store' }, { code: 'SYS-9999', why: 'made up' }] };
let n = normalizeIdea(good, new Set(['SYS-0009', 'IDEA-0002']));
check('a strong idea reads go', n.verdict === 'go');
check('another person\'s code never reaches the expert\'s text', !/SYS-0009/.test(n.feedback) && /another task/.test(n.feedback), n.feedback);
check('overlap keeps only codes Cupel really has', n.overlap.length === 1 && n.overlap[0].code === 'SYS-0009');
check('go is refused when it is probably too easy', normalizeIdea({ ...good, too_easy_risk: 3 }).verdict === 'change' && normalizeIdea({ ...good, too_easy_risk: 'x' }).verdict === 'change');
check('unsafe reads no', normalizeIdea({ ...good, safety: 'unsafe' }).verdict === 'no');
check('the readers know what Cupel\'s own runs taught', /limit the brief states/.test(IDEA_SYSTEM.secure) && /4 of 8/.test(IDEA_SYSTEM.science));
let sent = null;
const rv = makeIdeaReviewer({ deepseekKey: 'k', fetchImpl: async (u, o) => { sent = JSON.parse(o.body); return { ok: true, json: async () => ({ model: 'deepseek-v4-pro', usage: { input_tokens: 900, output_tokens: 300 }, content: [{ type: 'tool_use', name: 'record_idea_reading', input: good }] }) }; } });
const rr = await rv.review({ idea: { code: 'IDEA-0001', version: 1, lane: 'secure', title: 'A shared label store', fields: { what: 'x' }, history: [] }, others: [{ code: 'SYS-0009', title: 'cupel/tag-store', gist: 'g' }] });
check('the reader calls DeepSeek once with the lane\'s rules', rr.review.verdict === 'go' && /secure-systems/.test(sent.system) && /SYS-0009: cupel\/tag-store/.test(sent.messages[0].content) && rr.run.cost_cents >= 0);
const em = accountEmail('suspended', { name: 'Amina Expert', reason: 'Shared a task in public.', site: 'https://getcupel.com' });
check('the suspension email gives the reason and the way back', /suspended/.test(em.subject) && /Shared a task in public\./.test(em.text) && /#support/.test(em.text) && em.text.startsWith('Hi Amina,'));

// ===== the API =====
const DB = 'cupel_v2100_test';
const psql = (args, db = DB) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-d', db, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
execFileSync('python3', ['build.py'], { stdio: 'ignore' });
psql(['-c', `drop database if exists ${DB}`, '-c', `create database ${DB}`], 'postgres');
for (const f of readdirSync('netlify/database/migrations').sort()) psql(['-f', `netlify/database/migrations/${f}`]);
const sql = (q) => psql(['-Atc', q]).trim();
const mails = []; const gone = []; let mailDown = false;
const mailer = { configured: true, from: 'x', replyTo: null, async send(m) { if (mailDown) throw new Error('the email service answered 500'); mails.push(m); return { id: 'm' + mails.length }; } };
const identity = { async deleteUser(id) { if (id.endsWith('09')) throw new Error('Not Found'); gone.push(id); } };
const jobs = []; let next = good;
const ideaReviewer = { configured: true, model: 'ds', async review(job) { jobs.push(job); if (next instanceof Error) throw next; return { review: normalizeIdea(next, new Set(job.others.map((o) => o.code))), run: { model: 'ds', input_tokens: 10, output_tokens: 5, cost_cents: 1.5, ms: 9 } }; } };
const quiet = { error() {}, warn() {} };
const api = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: null, mailer, identity, ideaReviewer, config: { adminEmails: ['admin@cupel.test', 'admin2@cupel.test'], leadEmail: 'admin@cupel.test' }, log: quiet });
const U = (k, email, name) => ({ sub: `00000000-0000-4000-8000-${String(k).padStart(12, '0')}`, email, user_metadata: { full_name: name } });
const lead = U(1, 'admin@cupel.test', 'Peter Owner'); const adm = U(2, 'admin2@cupel.test', 'Second Admin'); const e1 = U(3, 'amina@cupel.test', 'Amina Expert'); const e2 = U(4, 'brian@cupel.test', 'Brian Expert');
const e3 = U(5, 'carol@cupel.test', 'Carol Client'); const e9 = U(9, 'nina@cupel.test', 'Nina Gone');
const call = async (user, method, path, body, live = true) => { const [p, q] = path.split('?'); return api.handle({ method, path: p, query: Object.fromEntries(new URLSearchParams(q || '')), user, live, rawBody: body === undefined ? '' : JSON.stringify(body) }); };
const ok = (x) => x.status === 200; let r;
for (const u of [lead, adm, e1, e9]) r = await call(u, 'GET', '/me');
check('/me says the account is active', r.body.account.status === 'active' && r.body.account.screening === false, r.body.account);
check('joining is in the activity log, once', (await call(e1, 'GET', '/me')) && sql(`select count(*) from app.audit_log where action = 'account.join' and entity_id = '${e1.sub}'`) === '1');
check('last seen is kept', sql(`select last_seen_at is not null from app.accounts where user_id = '${e1.sub}'`) === 't');

// ----- screening -----
check('a new, empty Cupel starts with screening off', sql('select screening_on from app.task_settings') === 'f');
check('only administrators touch screening', (await call(e1, 'GET', '/admin/screening')).status === 403 && (await call(e1, 'PATCH', '/admin/screening', { on: true })).status === 403);
r = await call(adm, 'PATCH', '/admin/screening', { on: true });
check('switched on, nine questions ready', ok(r) && r.body.on === true && r.body.questions.length === 9 && r.body.questions[0].key === 'purpose', r.body);
check('people already here are not asked', (await call(e1, 'GET', '/me')).body.account.screening === false && ok(await call(e1, 'GET', '/home')));
r = await call(e2, 'GET', '/me');
check('a new person is asked', r.body.account.screening === true, r.body.account);
r = await call(e2, 'GET', '/secure/mine');
check('...and nothing else opens until they answer', r.status === 403 && r.body.code === 'screening', r.body);
check('...except Support', ok(await call(e2, 'POST', '/support/messages', { body: 'Hello, a question first.' })) && ok(await call(e2, 'GET', '/support')));
const form = (await call(e2, 'GET', '/screening')).body; const Q = Object.fromEntries(form.questions.map((q) => [q.label.slice(0, 12), q]));
const ans = {}; const setA = (label, val) => { ans[form.questions.find((q) => q.label.startsWith(label)).id] = val; };
setA('What brings', 'To do paid work as an expert');
r = await call(e2, 'POST', '/screening', { answers: ans });
check('a missing answer is named', r.status === 400 && /Which country do you live in/.test(r.body.error), r.body);
setA('Which country', 'Kenya'); setA('What do you do', 'Freelancer or contractor'); setA('How many years', '4 to 7'); setA('Which work', ['Secure systems tasks in C or C++', 'Not a choice']); setA('How many hours', '15 to 30'); setA('Describe one', 'Too short');
r = await call(e2, 'POST', '/screening', { answers: ans }); check('a choice outside the list is refused', r.status === 400 && /choose from the list/.test(r.body.error), r.body);
setA('Which work', ['Secure systems tasks in C or C++', 'Science tasks']);
r = await call(e2, 'POST', '/screening', { answers: ans }); check('a thin answer to the hard question is refused', r.status === 400 && /at least 80/.test(r.body.error), r.body);
setA('Describe one', 'A storage daemon lost writes after a crash. I traced it to a missing fsync of the directory and wrote a crash test to prove it.'); setA('A link', 'javascript:alert(1)');
r = await call(e2, 'POST', '/screening', { answers: ans }); check('only a web link is taken', r.status === 400 && /full link/.test(r.body.error), r.body);
setA('A link', 'https://github.com/brian');
r = await call(e2, 'POST', '/screening', { answers: ans }); check('answers taken', ok(r) && r.body.purpose === 'work', r.body);
check('Cupel opens at once', ok(await call(e2, 'GET', '/secure/mine')) && (await call(e2, 'GET', '/me')).body.account.screening === false);
check('the questions are asked once', (await call(e2, 'POST', '/screening', { answers: ans })).status === 400);
await call(e3, 'GET', '/me');
r = await call(e3, 'POST', '/screening', { answers: { [form.questions[0].id]: 'To get work done for my business' } });
check('a business answers one question and is in', ok(r) && r.body.purpose === 'hire' && ok(await call(e3, 'GET', '/home')), r.body);
r = (await call(adm, 'GET', '/admin/screening')).body;
check('the owner sees both, new first, with the questions as asked', r.unread === 2 && r.answers.length === 2 && r.answers.find((a) => a.name === 'Brian Expert').answers.some((a) => a.label.startsWith('Which country') && a.value === 'Kenya'), r.answers);
await call(adm, 'POST', `/admin/screening/answers/${e2.sub}/read`);
check('marked read', (await call(adm, 'GET', '/admin/screening')).body.unread === 1);
const country = form.questions.find((q) => q.label.startsWith('Which country'));
r = await call(adm, 'PUT', `/admin/screening/questions/${country.id}`, { kind: 'choice', label: 'Where do you live?', options: ['Kenya', 'Uganda', 'Elsewhere'], required: true, audience: 'experts' });
check('a question can be changed', ok(r) && r.body.questions.some((q) => q.label === 'Where do you live?' && q.options.length === 3));
check('...and old answers keep the old question', r.body.answers.find((a) => a.name === 'Brian Expert').answers.some((a) => a.label.startsWith('Which country')));
check('two choices at least', (await call(adm, 'POST', '/admin/screening/questions', { kind: 'choice', label: 'One?', options: ['a'], audience: 'experts' })).status === 400);
r = await call(adm, 'POST', '/admin/screening/questions', { kind: 'long', label: 'Tell us about your setup', required: false, audience: 'experts' });
const added = r.body.questions.find((q) => q.label === 'Tell us about your setup');
r = await call(adm, 'POST', `/admin/screening/questions/${added.id}/move`, { up: true });
check('a question can be added and moved up', ok(r) && r.body.questions[r.body.questions.length - 2].id === added.id, r.body.questions.map((q) => q.label));
check('the first question cannot be removed', (await call(adm, 'POST', `/admin/screening/questions/${form.questions[0].id}/remove`)).status === 400 && ok(await call(adm, 'POST', `/admin/screening/questions/${added.id}/remove`)));

// ----- ideas -----
const idea = { lane: 'secure', title: 'A shared label store', fields: { property: 'confidentiality', field: 'storage-engines', what: 'A small store where several teams keep labels for their files and read each other\'s when they were given the right to.', hard: 'The obvious cache is keyed by label only, so a team can read an entry it lost the right to a moment ago. It is faster and passes every test.', check: 'A team whose right was taken back asks again through each command.', source: 'My own work on a file service.' } };
check('a thin idea is refused', (await call(e1, 'POST', '/ideas', { ...idea, fields: { ...idea.fields, what: 'short' } })).status === 400);
r = await call(e1, 'POST', '/ideas', idea);
check('an idea is taken and waits for DeepSeek', ok(r) && r.body.code === 'IDEA-0001' && r.body.ai.status === 'queued' && r.body.person === undefined, r.body);
const id1 = r.body.id;
await call(e2, 'POST', '/ideas', { ...idea, title: 'Another label store' });
r = await api.runIdeaQueue({});
check('the queue reads both', r.done.length === 2 && r.done.every((x) => x.applied === 'recorded'), r);
check('DeepSeek is told of other work by code and title, never by person', jobs[1].others.some((o) => o.code === 'IDEA-0001') && !JSON.stringify(jobs).includes('Amina') && !JSON.stringify(jobs).includes('cupel.test'));
r = (await call(e1, 'GET', '/ideas')).body.ideas[0];
check('the expert sees the reading, not the overlap or the notes', r.ai.verdict === 'go' && r.ai_review === undefined && !JSON.stringify(r).includes('overlap'), r);
check('others\' ideas stay private', (await call(e2, 'GET', '/ideas')).body.ideas.length === 1 && (await call(e2, 'POST', `/ideas/${id1}/withdraw`)).status === 404 && (await call(e1, 'GET', '/admin/ideas')).status === 403);
check('no without a reason is refused', (await call(adm, 'POST', `/admin/ideas/${id1}/decide`, { decision: 'no' })).status === 400);
r = await call(adm, 'POST', `/admin/ideas/${id1}/decide`, { decision: 'change', note: 'Say what the losing team can still see.' });
check('Cupel asks for a change', ok(r) && r.body.status === 'change');
r = (await call(e1, 'GET', '/home')).body.me.ideas; check('the Overview shows the answer until it is seen', r.answers.length === 1 && r.answers[0].status === 'change', r);
await call(e1, 'POST', '/ideas/seen', { lane: 'secure' }); check('...then not', (await call(e1, 'GET', '/home')).body.me.ideas.answers.length === 0);
r = await call(e1, 'POST', '/ideas', { ...idea, id: id1, title: 'A shared label store, revised' });
check('the same idea comes back as version 2, with its history', ok(r) && r.body.version === 2 && r.body.code === 'IDEA-0001' && r.body.history.length === 1 && r.body.status === 'new', r.body);
next = new Error('the DeepSeek review: the API answered 500'); r = await api.runIdeaQueue({});
check('a failed reading is tried again later, and costs nothing twice', r.done.length === 1 && /500/.test(r.done[0].error) && sql(`select ai_status from app.task_ideas where id = '${id1}'`) === 'queued' && (await api.runIdeaQueue({})).done.length === 0); next = good;
r = await call(adm, 'POST', `/admin/ideas/${id1}/decide`, { decision: 'go' }); check('go needs no note, and no DeepSeek', ok(r) && r.body.status === 'go');
await call(e1, 'POST', '/ideas', { ...idea, title: 'Second idea here' }); await call(e1, 'POST', '/ideas', { ...idea, title: 'Third idea here' }); await call(e1, 'POST', '/ideas', { ...idea, title: 'Fourth idea here' });
r = await call(e1, 'POST', '/ideas', { ...idea, title: 'Fifth idea here' }); check('at most three wait per kind of task', r.status === 400 && /3 ideas waiting/.test(r.body.error), r.body);
r = await call(adm, 'PATCH', '/admin/ideas', { on: false }); check('idea checks can be closed', ok(r) && (await call(e2, 'POST', '/ideas', idea)).status === 400);

// ----- suspend and reactivate -----
check('only administrators', (await call(e2, 'POST', `/admin/people/${e1.sub}/suspend`, { reason: 'because I can do it' })).status === 403 && (await call(e2, 'GET', `/admin/people/${e1.sub}`)).status === 403);
check('a reason is needed', (await call(adm, 'POST', `/admin/people/${e1.sub}/suspend`, { reason: 'no' })).status === 400);
check('never yourself, never the Lead', (await call(adm, 'POST', `/admin/people/${adm.sub}/suspend`, { reason: 'testing myself now' })).status === 400 && /Lead/.test((await call(adm, 'POST', `/admin/people/${lead.sub}/suspend`, { reason: 'taking over Cupel' })).body.error));
r = await call(adm, 'POST', `/admin/people/${e1.sub}/suspend`, { reason: 'Shared a task in public.' });
check('suspended, and told why by email', ok(r) && r.body.emailed === true && mails.at(-1).to === 'amina@cupel.test' && /Shared a task in public/.test(mails.at(-1).text), r.body);
r = await call(e1, 'GET', '/secure/mine'); check('every other page is refused at once', r.status === 403 && r.body.code === 'suspended', r.body);
r = await call(e1, 'GET', '/me'); check('/me still answers, with the reason', ok(r) && r.body.account.status === 'suspended' && r.body.account.reason === 'Shared a task in public.');
check('Support stays open to them', ok(await call(e1, 'POST', '/support/messages', { body: 'I think this is a mistake.' })));
check('out of the group chat', sql(`select app.chat_is_member('${e1.sub}')`) === 'f');
check('not suspended twice', (await call(adm, 'POST', `/admin/people/${e1.sub}/suspend`, { reason: 'Shared a task in public.' })).status === 400);
r = await call(adm, 'POST', `/admin/people/${e1.sub}/reactivate`, { note: 'Cleared up in Support.', notify: false });
check('reactivated, without an email when unticked', ok(r) && r.body.emailed === false && mails.length === 1 && ok(await call(e1, 'GET', '/secure/mine')), r.body);
r = await call(lead, 'POST', `/admin/people/${adm.sub}/suspend`, { reason: 'Left the team in December.' }, false);
check('the Lead can suspend an administrator; a preview sends no email', ok(r) && r.body.emailed === false && /preview/.test(r.body.email_note) && (await call(adm, 'GET', '/admin/people')).status === 403, r.body);
await call(lead, 'POST', `/admin/people/${adm.sub}/reactivate`, { notify: false });
sql(`insert into app.platform_roles(user_id, role) values ('${e2.sub}', 'admin')`);
check('an administrator cannot touch another', (await call(adm, 'POST', `/admin/people/${e2.sub}/suspend`, { reason: 'internal argument' })).status === 403); sql(`delete from app.platform_roles where user_id = '${e2.sub}'`);
mailDown = true; r = await call(adm, 'POST', `/admin/people/${e2.sub}/suspend`, { reason: 'Spam in the chat.' });
check('a failed email does not undo the suspension, and is said', ok(r) && r.body.emailed === false && /500/.test(r.body.email_note) && sql(`select status from app.accounts where user_id = '${e2.sub}'`) === 'suspended', r.body); mailDown = false;
await call(adm, 'POST', `/admin/people/${e2.sub}/reactivate`, {});
r = await call(adm, 'POST', `/admin/people/${e9.sub}/support`, { body: 'Hello Nina, how is it going?' });
check('the team can write first', ok(r) && r.body.thread && (await call(e9, 'GET', '/support')).body.messages.length === 1, r.body);

// ----- a person's page -----
r = await call(adm, 'GET', `/admin/people/${e1.sub}`);
check('a person\'s page: account, answers, ideas, money, support, activity', ok(r) && r.body.account.status === 'active' && r.body.tasks.length === 4 && r.body.tasks[0].kind === 'ideas' && r.body.money.earned_cents === 0 && r.body.support && r.body.may_change === true && r.body.activity.some((a) => a.action === 'account.suspend'), r.body);
r = await call(adm, 'GET', '/admin/people'); const row = r.body.find((p) => p.id === e2.sub);
check('the list carries status, answers and last seen', row.account_status === 'active' && row.screening === 'read' && row.tasks === 0 && Boolean(row.last_seen_at), row);

check('someone who sent an idea has started; a business that only signed up has not', r.body.find((p) => p.id === e1.sub).not_started === false && r.body.find((p) => p.id === e3.sub).not_started === true);

// ----- the activity log -----
r = await call(adm, 'GET', '/admin/activity?limit=5'); check('newest first, in pages', ok(r) && r.body.rows.length === 5 && r.body.more === true && r.body.rows[0].id > r.body.rows[4].id);
const p2 = await call(adm, 'GET', '/admin/activity?limit=5&before=' + r.body.rows[4].id); check('the next page follows on', p2.body.rows[0].id < r.body.rows[4].id);
r = await call(adm, 'GET', `/admin/activity?person=${e1.sub}&area=people`); check('one person, one area: what they did and what was done to them', r.body.rows.length === 3 && r.body.rows.every((x) => x.area === 'people') && r.body.rows[1].subject_name === 'Amina Expert' && r.body.rows[1].actor_name === 'Second Admin', r.body.rows);
r = await call(adm, 'GET', '/admin/activity?q=' + encodeURIComponent('in public')); check('words are searched', r.body.rows.length === 1 && r.body.rows[0].action === 'account.suspend', r.body.rows);
check('% is a character, not a wildcard', (await call(adm, 'GET', '/admin/activity?q=%25')).body.rows.length === 0);
check('by date', (await call(adm, 'GET', '/admin/activity?to=2020-01-01T00:00:00Z')).body.rows.length === 0);
check('only administrators read it', (await call(e2, 'GET', '/admin/activity')).status === 403);
r = (await call(adm, 'GET', '/home')).body.admin; check('the owner\'s Overview counts what waits', r.support === 2 && r.ideas === 4 && r.screening === 1 && r.people === 6, r);
check('...and an expert gets none of it', (await call(e2, 'GET', '/home')).body.admin === null);

// ----- delete -----
sql(`with t as (insert into app.secure_tasks(contributor_id, status, pay_cents) values ('${e1.sub}', 'accepted', 8000) returning id) insert into app.task_earnings(worker_id, amount_cents, secure_task_id) select '${e1.sub}', 8000, id from t`);
sql(`insert into app.secure_tasks(contributor_id, summary) values ('${e1.sub}', '{"name": "z/tag-store"}')`); sql(`insert into app.payout_details(user_id, paypal, preferred) values ('${e1.sub}', 'amina@pay.test', 'paypal')`);
sql(`insert into app.chat_messages(author_id, body) values ('${e1.sub}', 'Good morning all')`);
check('DELETE must be typed', (await call(adm, 'POST', `/admin/people/${e1.sub}/delete`, { reason: 'Asked us to close it.', confirm: 'yes' })).status === 400);
r = await call(adm, 'POST', `/admin/people/${e1.sub}/delete`, { reason: 'Asked us to close it.', confirm: 'DELETE' });
check('money still owed stops it, with the amount', r.status === 400 && /\$80\.00/.test(r.body.error), r.body);
sql(`insert into app.task_payouts(worker_id, amount_cents, method, destination) values ('${e1.sub}', 8000, 'paypal', 'amina@pay.test')`);
check('a payout waiting stops it, whatever is ticked', /payout waiting/.test((await call(adm, 'POST', `/admin/people/${e1.sub}/delete`, { reason: 'Asked us to close it.', confirm: 'DELETE', settled: true })).body.error));
sql(`update app.task_payouts set status = 'paid', decided_at = now()`);
r = await call(adm, 'POST', `/admin/people/${e1.sub}/delete`, { reason: 'Asked us to close it.', confirm: 'DELETE', settled: true });
check('deleted: tasks withdrawn, sign-in ended, told by email', ok(r) && r.body.tasks_withdrawn === 1 && r.body.signin_removed === true && gone[0] === e1.sub && r.body.emailed === true && mails.at(-1).to === 'amina@cupel.test', r.body);
check('personal details are erased', sql(`select full_name || '|' || coalesce(email, 'none') from app.profiles where id = '${e1.sub}'`) === 'Deleted account|none' && sql(`select (select count(*) from app.payout_details where user_id = '${e1.sub}') + (select count(*) from app.support_threads where user_id = '${e1.sub}') + (select count(*) from app.email_log where user_id = '${e1.sub}')`) === '0');
check('pay records and the log are kept', sql(`select count(*) from app.task_payouts where worker_id = '${e1.sub}'`) === '1' && sql(`select count(*) from app.audit_log where action = 'account.delete' and entity_id = '${e1.sub}'`) === '1');
check('the log of the deletion holds no name or address', !/amina/i.test(sql(`select detail::text from app.audit_log where action = 'account.delete'`)));
r = await call(e1, 'GET', '/me'); check('an old sign-in finds a closed account, and nothing comes back', r.status === 403 && r.body.code === 'closed' && sql(`select coalesce(email, 'none') from app.profiles where id = '${e1.sub}'`) === 'none', r.body);
check('a deleted account cannot be changed again', (await call(adm, 'POST', `/admin/people/${e1.sub}/reactivate`, {})).status === 400);
r = await call(adm, 'POST', `/admin/people/${e9.sub}/delete`, { reason: 'Duplicate account.', confirm: 'DELETE' });
check('when the sign-in cannot be removed, the owner is told what to do', ok(r) && r.body.signin_removed === false && /Netlify, Identity/.test(r.body.signin_note), r.body);
r = await call(e3, 'POST', '/orgs', { name: 'Carol Ltd' }); const org = sql(`select org_id from app.org_members where user_id = '${e3.sub}'`);
if (org) { sql(`insert into app.projects(org_id, title, kind, status) values ('${org}', 'Audit', 'audit', 'active')`);
  check('the only owner of a business with open work cannot be deleted', /only owner of Carol Ltd/.test((await call(adm, 'POST', `/admin/people/${e3.sub}/delete`, { reason: 'Asked us to close it.', confirm: 'DELETE' })).body.error)); }
else check('the business was made', false, r.body);
// ===== the upgrade of a Cupel that already has people =====
const UP = 'cupel_v2100_up'; psql(['-c', `drop database if exists ${UP}`, '-c', `create database ${UP}`], 'postgres');
const up = (q) => psql(['-Atc', q], UP).trim(); const all = readdirSync('netlify/database/migrations').sort(); const cut = all.findIndex((f) => f.startsWith('0053'));
for (const f of all.slice(0, cut)) psql(['-f', `netlify/database/migrations/${f}`], UP);
const oldApi = createApi({ db: makeDb(() => connect({ database: UP })), paypal: null, ai: null, mailer: null, config: { adminEmails: ['admin@cupel.test'] }, log: quiet });
up(`insert into app.profiles(id, full_name, email, created_at) values ('${e1.sub}', 'Amina Expert', 'amina@cupel.test', now() - interval '3 days'), ('${e3.sub}', 'Carol Client', 'carol@cupel.test', now() - interval '3 days')`);
up(`insert into app.secure_tasks(contributor_id) values ('${e1.sub}')`);
check('this code answers during the moment before the database update runs', (await oldApi.handle({ method: 'GET', path: '/me', user: e1, rawBody: '' })).status === 200);
check('...when Amina, who sent a task, was still due a "you have not started" email', JSON.parse(up('select app.nudges_due(20)')).some((x) => x.user_id === e1.sub));
for (const f of all.slice(cut)) psql(['-f', `netlify/database/migrations/${f}`], UP);
check('after it, screening is on for people who join from now, not for those already here', up('select screening_on from app.task_settings') === 't' && up(`select app.screening_due('${e1.sub}')`) === 'f' && up('select count(*) from app.accounts') === '2');
const due = JSON.parse(up('select app.nudges_due(20)')).map((x) => x.user_id); check('...and only the person who sent nothing is nudged', !due.includes(e1.sub) && due.includes(e3.sub), due);
r = await oldApi.handle({ method: 'GET', path: '/me', user: e2, rawBody: '' }); check('...a new person is asked', r.status === 200 && r.body.account.screening === true, r.body.account);

// ===== nothing this release ships names the client or its program (by hash: this file names neither) =====
const sha = (b) => createHash('sha256').update(b).digest('hex'); const BANNED = new Set(['e00811bb53630e3bb65a55380e7bb6c427b8ef895015915d7711a9fb9c93660a', 'e26717241346a1b2003c005d8f46b5147f9bdcf3062b43010d99796436bc8586', '633928652af260e5e257c6c76ec279f8509ac6a5ee3ea0fb375ed9e338d13896']);
const shipped = ['server/accounts.mjs', 'server/idea-review.mjs', 'server/api.mjs', 'server/mail.mjs', 'server/netlify-app.mjs', 'netlify/functions/idea-queue.mjs', 'netlify/functions/api.mjs', ...all.slice(cut).map((f) => 'db/migrations/' + f), 'app/portal.js', 'app/portal.css', 'build.py', 'docs/control-panel.md', 'test/v2100_test.mjs', 'test/v2100_e2e.py'];
const named = shipped.filter((f) => (readFileSync(f, 'utf8').toLowerCase().match(/[a-z0-9]+/g) || []).some((w) => BANNED.has(sha(w)))); check('no file of this release names the client (' + shipped.length + ' files)', named.length === 0, named);
console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
