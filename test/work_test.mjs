// Cupel 2.3 business work, end to end through the API against a fresh local PostgreSQL database:
// a business account posts a task, Cupel reviews and quotes it, the business pays, a verified expert does it, Cupel QA
// delivers it, the business asks for a revision and accepts, the expert's pay is released. Also a project brief, a
// declined quote, a cancelled order and the access rules. Run: node test/work_test.mjs (needs the cluster on port 5433)
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { connect } from './lib/pgwire.mjs';
import { makeZip } from './lib/zipw.mjs';
import { createApi } from '../server/api.mjs';
import { makeDb } from '../server/db.mjs';

let passed = 0; let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS: ' + name); } else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 600) : '')); }
}
const DB = 'cupel_work_test';
const psql = (args) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
psql(['-d', 'postgres', '-c', `drop database if exists ${DB}`, '-c', `create database ${DB}`]);
execFileSync('python3', ['build.py'], { stdio: 'ignore' });
for (const f of readdirSync('netlify/database/migrations').sort()) psql(['-d', DB, '-f', `netlify/database/migrations/${f}`]);
// 2.9.5: new paid drafts are marked for the difficulty test; this suite publishes paid tasks freely, so the gate is off here
psql(['-d', DB, '-c', 'update app.task_settings set difficulty_gate = false where id']);
const quiet = { error() {}, warn() {} };
const api = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: null, config: { adminEmails: ['admin@cupel.test'] }, log: quiet });
const U = (n, email, name) => ({ sub: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, email, user_metadata: { full_name: name } });
const admin = U(1, 'admin@cupel.test', 'Peter Owner'); const boss = U(2, 'cto@acme.test', 'Amina CTO'); const staff = U(3, 'eng@acme.test', 'Brian Engineer');
const expert = U(4, 'expert@cupel.test', 'Wanjiru Expert'); const outsider = U(5, 'x@other.test', 'Other Person');
const call = async (user, method, path, body) => api.handle({ method, path, user, rawBody: body === undefined ? '' : JSON.stringify(body) });
const ok = (x) => x.status === 200;
for (const u of [admin, boss, staff, expert, outsider]) await call(u, 'GET', '/me');
await call(expert, 'POST', '/expert/apply', { headline: 'Python', links: [] });
psql(['-d', DB, '-c', `do $$ declare tpl uuid; a uuid; begin select id into tpl from app.assessment_templates where code = 'code-tasks';
  insert into app.assessment_assignments(template_id, expert_id, assigned_by, status) values (tpl, '${expert.sub}', '${admin.sub}', 'decided') returning id into a;
  insert into app.passports(public_code, expert_id, domain_id, assignment_id, weighted_score, level, expires_at) values ('CP-WORKTEST01', '${expert.sub}', 'software-engineering', a, 3.4, 'verified', now() + interval '1 year'); end $$`]);

// ===== the business account =====
let res = await call(boss, 'POST', '/business', { name: 'Acme Evals', country: 'Kenya', billing_email: 'ap@acme.test' });
check('a business account needs the business terms accepted', res.status === 400 && /terms/.test(res.body.error), res.body);
res = await call(boss, 'POST', '/business', { name: 'Acme Evals', country: 'Kenya', billing_email: 'not an email', terms_version: 'business-2026-11c' });
check('a business account needs a real billing email', res.status === 400 && /email/.test(res.body.error), res.body);
res = await call(boss, 'POST', '/business', { name: 'Acme Evals', website: 'acme.test', country: 'Kenya', billing_email: 'ap@acme.test', about: 'We build agent evals.', terms_version: 'business-2026-11c' });
const org = res.body.org_id;
check('the owner opens a business account', ok(res) && org, res.body);
res = await call(boss, 'POST', '/client/orgs/' + org + '/members', { email: 'eng@acme.test', role: 'member' });
check('the owner adds a colleague', ok(res), res.body);
res = await call(staff, 'GET', '/client');
check('the colleague sees the business, its profile and an empty work list', ok(res) && res.body[0].work.profile.website === 'https://acme.test' && res.body[0].work.orders.length === 0 && res.body[0].work.fee_pct === 20, res.body);

// ===== posting a task =====
const spec = { summary: 'Fix ISO date parsing in our ingest script.', instructions: 'parse() in ingest.py drops UTC offsets. Make it return aware datetimes for every ISO 8601 offset form, with tests.',
  requirements: ['parse() returns timezone-aware datetimes for +HH:MM, +HHMM and Z', 'test_ingest.py covers at least five formats and passes'], examples: 'parse("2026-01-01T10:00:00+03:00").utcoffset() == timedelta(hours=3)',
  constraints: 'Python 3.11, standard library only', deliverable: 'A zip with ingest.py and test_ingest.py', required_files: ['ingest.py', 'test_ingest.py'],
  criteria: ['All formats parse correctly | 70', 'Readable tests | 30'] };
res = await call(staff, 'POST', '/business/' + org + '/orders', { kind: 'task', title: 'Fix ingest date parsing', domain_id: 'software-engineering', spec: { ...spec, requirements: [] } });
check('a task without requirements is refused', res.status === 400 && /requirement/.test(res.body.error), res.body);
res = await call(staff, 'POST', '/business/' + org + '/orders', { kind: 'task', title: 'Fix ingest date parsing', domain_id: 'software-engineering', wanted_by: '2099-01-31', budget_cents: 8000, spec });
const order = res.body.id;
check('a member posts a task written to the standard', ok(res) && order, res.body);
res = await call(outsider, 'PUT', '/business/orders/' + order, { title: 'Hijacked title here', domain_id: 'software-engineering', spec });
check('someone outside the business cannot edit it', res.status === 400 || res.status === 404, res.body);
res = await call(staff, 'POST', '/business/orders/' + order + '/attachment', { file_name: 'samples.csv', data_b64: Buffer.from('when\n2026-01-01T10:00:00+0300\n').toString('base64') });
check('a member attaches an input file', ok(res) && res.body.size > 10, res.body);
res = await call(staff, 'POST', '/business/orders/' + order + '/submit');
check('the member sends it to Cupel', ok(res), res.body);
res = await call(admin, 'GET', '/admin/overview');
check('Cupel\'s queue shows one request to review', ok(res) && res.body.queue.work.to_review === 1, res.body.queue);

// ===== Cupel: review, task, quote =====
res = await call(admin, 'POST', '/admin/work/' + order + '/return', { note: 'Say whether +05 (hours only) must work.' });
check('Cupel returns it with a question', ok(res), res.body);
res = await call(boss, 'GET', '/me');
check('the business tab shows one thing to act on', res.body.business_actions === 1, res.body.business_actions);
res = await call(staff, 'PUT', '/business/orders/' + order, { title: 'Fix ingest date parsing', domain_id: 'software-engineering', wanted_by: '2099-01-31', budget_cents: 8000,
  spec: { ...spec, requirements: [...spec.requirements, 'parse() also accepts +HH (hours only)'] } });
check('the member answers by editing the request', ok(res), res.body);
await call(staff, 'POST', '/business/orders/' + order + '/submit');
res = await call(admin, 'POST', '/admin/work/' + order + '/task');
const task = res.body.id;
check('Cupel turns the spec into a draft task', ok(res) && task, res.body);
res = await call(admin, 'GET', '/admin/tasks');
let t = res.body.tasks.find((x) => x.id === task);
check('the draft carries the spec, the confidential flag, the attachment as starter and a pay estimate from the budget', t && t.kind === 'project' && t.confidential && t.requirements.length === 3 && t.starter && t.starter.name === 'samples.csv' && t.pay_cents === 7000 && t.rate_cents === 3500 && t.est_minutes === 120, t);   // 2.6.2: the budget's expert share as hours at $35
res = await call(admin, 'PUT', '/admin/tasks/' + task, { ...t, rubric: t.rubric.map((c) => c.criterion + ' | ' + c.weight), requirements: t.requirements.map((r) => r.text), project_id: order, rate_cents: 3600, est_minutes: 100, hours_allowed: 72, reviewer_notes: 'Run their samples.csv.' });
check('Cupel edits the task (pay $60, 72 hours)', ok(res), res.body);
res = await call(admin, 'POST', '/admin/tasks/' + task + '/status', { status: 'open' });
check('it cannot be published before the business pays', res.status === 400 && /pays/.test(res.body.error), res.body);
res = await call(admin, 'POST', '/admin/work/' + order + '/quote', { message: 'One verified expert, 72 hours from payment. Includes Cupel QA and up to two revisions.', valid_days: 10 });
check('Cupel sends the quote', ok(res) && res.body.quote_id, res.body);
res = await call(staff, 'GET', '/client');
let o = res.body[0].work.orders[0];
check('the quote shows expert pay $60 plus the 20% fee: $72', o.status === 'quoted' && o.quote.amount_cents === 7200 && o.quote.expert_cents === 6000 && o.quote.fee_cents === 1200 && o.quote.lines.length === 1, o.quote);
check('the business never sees Cupel\'s private notes', !JSON.stringify(res.body).includes('Run their samples'), null);
res = await call(staff, 'POST', '/business/quotes/' + o.quote.id + '/decision', { accept: true });
check('a member cannot accept the quote', res.status === 400 && /owner/.test(res.body.error), res.body);
res = await call(boss, 'POST', '/client/quotes/' + o.quote.id + '/decision', { accept: true });
check('the old quote route cannot skip payment', res.status === 400, res.body);
res = await call(boss, 'POST', '/business/quotes/' + o.quote.id + '/decision', { accept: true });
const invoice = res.body.invoice;
check('the owner accepts: an invoice is issued', ok(res) && /^CW-\d{4}-\d{4}$/.test(invoice), res.body);
res = await call(expert, 'GET', '/tasks');
check('nothing is in the pool before payment', !res.body.tasks.some((x) => x.id === task), res.body.tasks.length);
res = await call(boss, 'POST', '/client/invoices/' + invoice + '/claim', { reference: '8XY12345AB678' });
check('the owner reports the PayPal payment', ok(res), res.body);
res = await call(admin, 'POST', '/admin/invoices/' + invoice + '/confirm-payment', { provider_ref: '8XY12345AB678', amount_cents: 7200, currency: 'USD' });
check('Cupel confirms it after checking PayPal', ok(res), res.body);
res = await call(staff, 'GET', '/client');
o = res.body[0].work.orders[0];
check('the work is active and the item open to verified experts', o.status === 'active' && o.items[0].state === 'open' && o.events.some((e) => e.kind === 'published'), o);

// ===== the expert =====
res = await call(expert, 'POST', '/tasks/terms', { version: 'tasks-2026-11' });
check('the old terms are refused', res.status === 400 && /updated/.test(res.body.error), res.body);
await call(expert, 'POST', '/tasks/terms', { version: 'tasks-2026-11e' }); await call(expert, 'PUT', '/me/payout', { paypal: 'https://paypal.me/expert' });
res = await call(expert, 'GET', '/tasks');
const card = res.body.tasks.find((x) => x.id === task);
check('the expert sees confidential client work, without the business name', card && card.confidential && !JSON.stringify(res.body).includes('Acme'), card);
res = await call(expert, 'POST', '/tasks/' + task + '/claim', { confidential_ack: true });
const claim = res.body.claim_id;
check('the expert claims it', ok(res) && claim, res.body);
const zip = makeZip([{ path: 'ingest.py', data: 'def parse(s):\n    return s\n' }, { path: 'test_ingest.py', data: 'def test_a():\n    assert True\n' }]).toString('base64');
res = await call(expert, 'POST', '/tasks/claims/' + claim + '/precheck', { file_name: 'work.zip', data_b64: zip });
check('the full check runs (reading off without a key)', ok(res) && res.body.ready, res.body);
res = await call(expert, 'POST', '/tasks/claims/' + claim + '/submit', { ai_policy: true, file_name: 'work.zip', data_b64: zip, note: 'All formats handled.' });
check('the expert hands in', ok(res), res.body);
res = await call(boss, 'GET', '/client');
o = res.body[0].work.orders[0];
check('the business sees "in Cupel QA" with the passport code, not the name', o.items[0].state === 'in_qa' && o.items[0].passport === 'CP-WORKTEST01' && !JSON.stringify(o).includes('Wanjiru'), o.items[0]);

// ===== QA, delivery, revision, acceptance =====
res = await call(admin, 'GET', '/admin/tasks');
const sub = res.body.reviews.find((r) => r.task.id === task);
check('the submission is in Cupel\'s review queue, marked as client work', sub && sub.client_work === true, sub);
res = await call(admin, 'POST', '/admin/tasks/submissions/' + sub.submission_id + '/review', { decision: 'accepted', score: 4, feedback: 'Good work.' });
check('accepting client work needs a note for the business', res.status === 400 && /QA note/.test(res.body.error), res.body);
res = await call(admin, 'POST', '/admin/tasks/submissions/' + sub.submission_id + '/review', { decision: 'accepted', score: 4, feedback: 'Good work.', client_note: 'All three offset forms parse; six tests pass on Python 3.11.' });
check('Cupel QA accepts with a note', ok(res), res.body);
res = await call(expert, 'GET', '/tasks/mine');
check('the expert\'s pay is held until the business accepts', res.body.summary.held_cents === 6000 && res.body.summary.available_cents === 0 && res.body.claims[0].earning.status === 'held' && res.body.claims[0].earning.held_until, res.body.summary);
res = await call(staff, 'GET', '/client');
o = res.body[0].work.orders[0]; const del = o.items[0].deliveries[0];
check('the business sees the delivery, Cupel\'s note and a 7-day window', o.items[0].state === 'delivered' && del.qa_note.startsWith('All three') && new Date(del.respond_by) > new Date(Date.now() + 6 * 864e5), del);
res = await call(staff, 'GET', '/business/files/delivery/' + del.id);
check('the business downloads the delivered zip', ok(res) && res.body.file_name === 'work.zip' && Buffer.from(res.body.b64, 'base64').length > 50, res.body.file_name);
res = await call(outsider, 'GET', '/business/files/delivery/' + del.id);
check('nobody else can download it', res.status === 400 || res.status === 404, res.body);
res = await call(staff, 'POST', '/business/deliveries/' + del.id + '/decision', { accept: false, reason: 'Hours-only offsets like +05 still fail on our samples.', requirements: ['R3'] });
check('a member asks for a revision on R3', ok(res), res.body);
res = await call(admin, 'GET', '/admin/work');
check('Cupel sees the revision request', ok(res) && res.body.counts.revisions === 1 && res.body.orders[0].items[0].state === 'revision', res.body.counts);
res = await call(admin, 'POST', '/admin/work/deliveries/' + del.id + '/revision', { action: 'send_back', note: 'Their samples.csv has two +05 rows.' });
check('Cupel sends it back to the expert', ok(res), res.body);
res = await call(expert, 'GET', '/tasks/mine');
let mc = res.body.claims.find((x) => x.id === claim);
check('the expert sees the revision, round 1, with the reason and Cupel\'s note', mc.status === 'changes' && mc.revision_round === 1 && /\+05/.test(mc.revision_note) && /samples\.csv/.test(mc.revision_note), mc);
await call(expert, 'POST', '/tasks/claims/' + claim + '/precheck', { file_name: 'work2.zip', data_b64: makeZip([{ path: 'ingest.py', data: 'def parse(s):\n    return s  # +05\n' }, { path: 'test_ingest.py', data: 'def test_b():\n    assert True\n' }]).toString('base64') });
res = await call(expert, 'POST', '/tasks/claims/' + claim + '/submit', { ai_policy: true, file_name: 'work2.zip', data_b64: makeZip([{ path: 'ingest.py', data: 'def parse(s):\n    return s  # +05\n' }, { path: 'test_ingest.py', data: 'def test_b():\n    assert True\n' }]).toString('base64'), note: 'Added +05.' });
check('the expert hands in the revision', ok(res), res.body);
res = await call(admin, 'GET', '/admin/tasks');
const sub2 = res.body.reviews.find((r) => r.task.id === task);
check('the revision is in the queue with its round and reason', sub2 && sub2.revision_round === 1 && /\+05/.test(sub2.revision_note), sub2);
res = await call(admin, 'POST', '/admin/tasks/submissions/' + sub2.submission_id + '/review', { decision: 'accepted', score: 5, feedback: 'Handles +05 now.', client_note: 'Revision 1: +05 parses; two more tests cover it. All pass.' });
check('the revision passes QA and is delivered again', ok(res), res.body);
res = await call(boss, 'GET', '/client');
o = res.body[0].work.orders[0];
check('the business sees round 1 delivered, one revision used', o.items[0].state === 'delivered' && o.items[0].deliveries[0].round === 1 && o.items[0].rounds_used === 1, o.items[0]);
res = await call(boss, 'POST', '/business/deliveries/' + o.items[0].deliveries[0].id + '/decision', { accept: true });
check('the owner accepts the delivery', ok(res), res.body);
res = await call(boss, 'GET', '/client');
o = res.body[0].work.orders[0];
check('the work is complete, and the log tells the whole story in order', o.status === 'accepted' && o.events[0].kind === 'completed' &&
  ['created', 'submitted', 'returned', 'submitted', 'quoted', 'quote_accepted', 'invoice_issued', 'paid', 'published', 'claimed', 'submitted', 'delivered', 'revision_requested', 'revision_sent', 'submitted', 'delivered', 'accepted', 'completed']
    .join() === o.events.slice().reverse().map((e) => e.kind).join(), o.events.slice().reverse().map((e) => e.kind));
res = await call(expert, 'GET', '/tasks/mine');
check('the expert\'s $60 is now payable', res.body.summary.available_cents === 6000 && res.body.summary.held_cents === 0, res.body.summary);
res = await call(expert, 'POST', '/tasks/payouts', { method: 'mpesa', destination: '0712 345 678' });
check('and the expert asks for the payout', ok(res), res.body);

// ===== a project brief, a declined quote, a cancellation =====
res = await call(boss, 'POST', '/business/' + org + '/orders', { kind: 'project', title: 'Build 20 SQL eval tasks', domain_id: 'software-engineering',
  spec: { summary: 'Twenty SQL tasks with verified answers.', outcome: 'Twenty SQL tasks over one schema, each with a question and a verified answer query.', scope: 'Joins, windows, dates; twenty in all.', acceptance: 'Every answer query runs on the schema\nNo two tasks test the same idea' } });
const project = res.body.id;
check('the owner posts a project brief', ok(res) && project, res.body);
await call(boss, 'POST', '/business/orders/' + project + '/submit');
res = await call(admin, 'POST', '/admin/work/' + project + '/task');
check('Cupel turns the brief into a task', ok(res) && res.body.id, res.body);
await call(admin, 'POST', '/admin/work/' + project + '/task');
res = await call(admin, 'POST', '/admin/work/settings', { fee_pct: 25 });
check('Cupel can change its fee', ok(res), res.body);
res = await call(admin, 'POST', '/admin/work/' + project + '/quote', { message: 'Two tasks of ten SQL items each, two verified experts, about a week.' });
res = await call(boss, 'GET', '/client');
o = res.body[0].work.orders.find((x) => x.id === project);
check('the project quote has two lines at the new 25% fee', o.quote.lines.length === 2 && o.quote.fee_pct === 25 && o.quote.amount_cents === Math.round(o.quote.expert_cents * 1.25), o.quote);
res = await call(boss, 'POST', '/business/quotes/' + o.quote.id + '/decision', { accept: false, reason: 'Too slow for us.' });
check('the owner declines with a reason; it goes back to Cupel', ok(res), res.body);
res = await call(admin, 'GET', '/admin/work');
let ao = res.body.orders.find((x) => x.id === project);
check('Cupel sees the reason', ao.status === 'requested' && ao.last_decline.reason === 'Too slow for us.', ao.last_decline);
await call(admin, 'POST', '/admin/work/' + project + '/quote', { message: 'Same two tasks; we can do it in four days with two experts in parallel.' });
res = await call(boss, 'GET', '/client');
o = res.body[0].work.orders.find((x) => x.id === project);
res = await call(boss, 'POST', '/business/quotes/' + o.quote.id + '/decision', { accept: true });
check('the owner accepts the new quote', ok(res) && res.body.invoice, res.body);
res = await call(staff, 'POST', '/business/orders/' + project + '/cancel', { reason: 'Budget moved.' });
check('a member cannot cancel', res.status === 400 && /owner/.test(res.body.error), res.body);
res = await call(boss, 'POST', '/business/orders/' + project + '/cancel', { reason: 'Budget moved.' });
check('the owner cancels before paying', ok(res), res.body);
res = await call(boss, 'GET', '/client');
o = res.body[0].work.orders.find((x) => x.id === project);
check('the work is closed with the reason and the invoice voided', o.status === 'closed' && /Budget moved/.test(o.closed_reason) && o.invoice.status === 'void', o);
res = await call(outsider, 'GET', '/admin/work');
check('the work board is for Cupel only', res.status === 403, res.body);


// ===== 2.3.1: notes, terms, appeals, the ledger =====
res = await call(staff, 'POST', '/business/orders/' + order + '/notes', { text: 'Can the expert also cover +0530 offsets?' });
check('a member writes a note to Cupel on the order', ok(res), res.body);
res = await call(admin, 'POST', '/business/orders/' + order + '/notes', { text: 'Yes, within the same requirements.' });
res = await call(boss, 'GET', '/client');
o = res.body[0].work.orders.find((x) => x.id === order);
check('both notes are in the order log, with who wrote them', o.events.filter((e) => e.kind === 'note').map((e) => e.actor).join() === 'cupel,business', o.events.slice(0, 3));
res = await call(outsider, 'POST', '/business/orders/' + order + '/notes', { text: 'hello there' });
check('an outsider cannot write on the order', res.status === 400 || res.status === 404, res.body);
res = await call(boss, 'POST', '/business/deliveries/' + o.items[0].deliveries[0].id + '/appeal', { reason: 'x'.repeat(60), requirements: ['R1'] });
check('a delivery the business accepted itself cannot be appealed', res.status === 400 && /appeal is for/.test(res.body.error), res.body);
res = await call(boss, 'POST', '/business/' + org + '/terms', { version: 'business-2020-01' });
check('old business terms cannot be accepted', res.status === 400 && /updated/.test(res.body.error), res.body);
res = await call(boss, 'POST', '/business/' + org + '/terms', { version: 'business-2026-11c' });
check('the owner can accept the current business terms again', ok(res), res.body);
res = await call(admin, 'GET', '/admin/work/ledger');
check('the ledger lists the PayPal payment and totals', ok(res) && res.body.payments.some((x) => x.provider_ref === '8XY12345AB678') && res.body.totals.paid_in_cents >= 7200, res.body.totals);
res = await call(staff, 'GET', '/admin/work/ledger');
check('the ledger is for Cupel only', res.status === 403, res.body);

// ===== 2.4: starter tasks through the API =====
const learner = U(9, 'learner@cupel.test', 'Lerato Learner');
await call(learner, 'GET', '/me');
res = await call(learner, 'GET', '/tasks');
const st = res.body.tasks.filter((x) => x.kind === 'starter');
check('a new account sees twelve free starter tasks it can take, with progress per field', st.length === 12 && st.every((x) => x.eligible && x.pay_cents === 0 && x.instructions) && res.body.starter.length === 5, res.body.starter);
await call(learner, 'POST', '/tasks/terms', { version: 'tasks-2026-11e' }); await call(learner, 'PUT', '/me/payout', { mpesa: '0712345678' });
res = await call(learner, 'POST', '/tasks/' + st.find((x) => x.code === 'S-0022').id + '/claim');
check('without a passport, the learner starts a starter task', ok(res) && res.body.claim_id, res.body);
const lc = res.body.claim_id;
const lzip = makeZip([{ path: 'sla.py', data: 'x' }, { path: 'test_sla.py', data: 'y' }, { path: 'answers.txt', data: 'a' }, { path: 'README.md', data: 'z' }]).toString('base64');
res = await call(learner, 'POST', '/tasks/claims/' + lc + '/precheck', { file_name: 'w.zip', data_b64: lzip });
check('starter work gets the same full check, with 3 automatic readings', ok(res) && res.body.ready && res.body.checks_allowed === 3, res.body);
res = await call(admin, 'POST', '/admin/tasks', { kind: 'starter', domain_id: 'data-science', title: 'Read a chart honestly', summary: 'Describe what a chart shows and what it does not.', instructions: 'Write three sentences on what the chart shows and two on what it cannot tell you.',
  requirements: ['answer.md has five sentences in two parts'], deliverable: 'answer.md in a zip', required_files: ['answer.md'], rubric: ['Accurate reading | 60', 'Honest limits | 40'], level: 'basic', hours_allowed: 48, est_minutes: 30 });
check('Cupel writes a new starter task without a price', ok(res) && res.body.id, res.body);
res = await call(null, 'GET', '/tasks/public');
check('the public numbers count starter tasks apart from paid work', ok(res) && res.body.starter_open === 12 && res.body.starter_fields.length === 5, res.body);

// ===== 2.4.1: starter work handed in before the reading was switched on =====
res = await call(learner, 'POST', '/tasks/claims/' + lc + '/submit', { ai_policy: true, file_name: 'w.zip', data_b64: lzip, note: 'First try.', overrides: {} });
check('without the automatic reading, starter work is handed in and waits for Cupel', ok(res) && res.body.submission_id && res.body.auto === null, res.body);
const lsid = res.body.submission_id;
res = await call(admin, 'GET', '/admin/tasks');
const lrev = ok(res) && res.body.reviews.find((r) => r.submission_id === lsid);
check('Cupel sees it in the queue with no reading, the switch on and no automatic decisions yet', lrev && lrev.starter && lrev.ai_status === 'off' && res.body.starter_auto_review === true && res.body.ai_first_look === false && Array.isArray(res.body.auto_reviews), lrev);
res = await call(admin, 'POST', '/admin/tasks/submissions/' + lsid + '/auto-review');
check('asking for an automatic review without the key says what to add', res.status === 503 && /ANTHROPIC_API_KEY/.test(res.body.error), res.body);
res = await call(staff, 'POST', '/admin/tasks/submissions/' + lsid + '/auto-review');
check('only Cupel can ask for an automatic review', res.status === 403, res.body);
// the same database once the key is in: a stand-in for the model reads every requirement as met
const reader = { configured: true, model: 'stand-in', async firstLook(input) {
  return { summary: 'All three files are there and match the task.', requirements: (input.task.requirements || []).map((r) => ({ id: r.id, verdict: 'met', note: 'Shown in the files.' })),
    criteria: (input.task.rubric || []).map((c) => ({ id: c.id, verdict: 'met', note: 'ok' })), issues: ['Cover one more invalid input.'], suggested_score: 4, confidence: 'high', reviewer_notes: '', model: 'stand-in', usage: null };
} };
const api2 = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: reader, config: { adminEmails: ['admin@cupel.test'] }, log: quiet });
const call2 = async (user, method, path, body) => api2.handle({ method, path, user, rawBody: body === undefined ? '' : JSON.stringify(body) });
res = await call2(admin, 'POST', '/admin/tasks/submissions/' + lsid + '/auto-review');
check('once the key is in, Cupel can queue older starter work for the automatic review', ok(res) && res.body.decision === 'queued', res.body);
let qrun = await api2.runReviewQueue();
check('2.5.3: the queue reviews it: accepted', qrun.ok && qrun.done.some((x) => x.id === lsid && x.decision === 'accepted'), qrun);
res = await call(learner, 'GET', '/tasks/mine');
const lcl = ok(res) && res.body.claims.find((c) => c.id === lc);
check('the learner sees the acceptance and the automatic feedback', lcl && lcl.status === 'accepted' && /Reviewed automatically/.test(lcl.submissions[0].review.feedback), lcl && lcl.submissions && lcl.submissions[0]);
res = await call2(admin, 'POST', '/admin/tasks/submissions/' + lsid + '/auto-review');
check('work already decided is not reviewed twice', res.status === 404, res.body);
res = await call2(admin, 'GET', '/admin/tasks');
check('the automatic decision is listed for Cupel with the learner and the task', ok(res) && res.body.auto_reviews.some((x) => x.submission_id === lsid && x.decision === 'accepted' && x.task.code === 'S-0022'), res.body.auto_reviews && res.body.auto_reviews[0]);

// ===== 2.4.3: paid calibration work reviewed automatically (client work stays with Cupel) =====
res = await call(admin, 'POST', '/admin/tasks', { kind: 'practice', domain_id: 'software-engineering', title: 'Clamp a number into a range', summary: 'Write clamp(x, lo, hi) with tests.',
  instructions: 'Write clamp(x, lo, hi) that returns x limited to [lo, hi] and raises ValueError when lo > hi.', requirements: ['clamp.py defines clamp(x, lo, hi)', 'test_clamp.py covers both edges and lo > hi'],
  deliverable: 'clamp.py and test_clamp.py in a zip', required_files: ['clamp.py', 'test_clamp.py'], rubric: ['Correct | 60', 'Tests | 40'], level: 'basic', hours_allowed: 24, est_minutes: 12 });
check('Cupel writes a $5 calibration task ($25 an hour, 12 minutes)', ok(res) && res.body.id, res.body);
const ct = res.body.id;
await call(admin, 'POST', '/admin/tasks/' + ct + '/status', { status: 'open' });
res = await call2(expert, 'POST', '/tasks/' + ct + '/claim');
check('the passport holder claims the calibration task', ok(res) && res.body.claim_id, res.body);
const ec = res.body.claim_id;
const czip = makeZip([{ path: 'clamp.py', data: 'def clamp(x, lo, hi):\n    return max(lo, min(hi, x))\n' }, { path: 'test_clamp.py', data: 'def test_a():\n    assert True\n' }]).toString('base64');
res = await call2(expert, 'POST', '/tasks/claims/' + ec + '/precheck', { file_name: 'c.zip', data_b64: czip });
check('the full check reads every requirement of the paid task', ok(res) && res.body.ready && res.body.ai_status === 'done', res.body);
res = await call2(expert, 'POST', '/tasks/claims/' + ec + '/submit', { ai_policy: true, file_name: 'c.zip', data_b64: czip, note: '', overrides: {} });
check('2.5.3: the hand-in is queued for the automatic review (no web request waits on it)', ok(res) && res.body.auto && res.body.auto.decision === 'queued', res.body);
res = await call(expert, 'GET', '/tasks/submissions/' + res.body.submission_id + '/auto');
check('2.5.3: the expert can follow their hand-in in the queue', ok(res) && res.body.state === 'queued' && res.body.decided === false, res.body);
qrun = await api2.runReviewQueue();
check('a highly confident reading accepts paid calibration work and records the pay', qrun.done.length === 1 && qrun.done[0].decision === 'accepted', qrun);
res = await call(expert, 'GET', '/tasks/mine');
check('the expert sees the acceptance and $5.00 in their balance', ok(res) && res.body.summary.available_cents >= 500 && res.body.claims.find((c) => c.id === ec).status === 'accepted', res.body.summary);
res = await call2(admin, 'GET', '/admin/tasks');
const prow = ok(res) && res.body.auto_reviews.find((x) => x.task.code && x.kind === 'practice');
check('Cupel sees the paid automatic decision with its pay, and both switches', prow && prow.decision === 'accepted' && prow.pay_cents === 500 && prow.pay.status === 'available' && res.body.paid_auto_review === true && res.body.starter_auto_review === true, prow);
const before = res.body.budget ? res.body.budget.earned_cents : null;
res = await call2(admin, 'POST', '/admin/tasks/reviews/' + prow.review_id + '/overturn', { reason: 'The tests do not check either edge, which R2 asks for.' });
check('Cupel can overturn it before payout: the $5.00 is cancelled', ok(res) && res.body.pay_cancelled_cents === 500, res.body);
res = await call(expert, 'GET', '/tasks/mine');
check('the expert sees why and the pay is gone from their balance', ok(res) && /Overturned on review by Cupel: The tests do not check either edge/.test(res.body.claims.find((c) => c.id === ec).submissions[0].review.feedback) && res.body.summary.available_cents === 0, res.body.summary);
res = await call2(admin, 'GET', '/admin/tasks');
check('the task is open again and the budget no longer counts the cancelled pay', ok(res) && res.body.tasks.find((t) => t.id === ct).status === 'open' && (before === null || res.body.budget.earned_cents === before - 500), res.body.budget);
// a medium-confidence reading leaves paid work for Cupel
const unsureReader = { configured: true, model: 'stand-in', async firstLook(input) { const r = await reader.firstLook(input); return { ...r, confidence: 'medium' }; } };
const api3 = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: unsureReader, config: { adminEmails: ['admin@cupel.test'] }, log: quiet });
const call3 = async (user, method, path, body) => api3.handle({ method, path, user, rawBody: body === undefined ? '' : JSON.stringify(body) });
res = await call3(expert, 'POST', '/tasks/' + ct + '/claim');
const ec2 = res.body.claim_id;
await call3(expert, 'POST', '/tasks/claims/' + ec2 + '/precheck', { file_name: 'c.zip', data_b64: czip });
res = await call3(expert, 'POST', '/tasks/claims/' + ec2 + '/submit', { ai_policy: true, file_name: 'c.zip', data_b64: czip, note: '', overrides: {} });
const ec2sid = res.body.submission_id;
check('paid work is queued', ok(res) && res.body.auto && res.body.auto.decision === 'queued', res.body);
// 2.5.3: a first reading that is only fairly sure gets a second, stronger reading, which decides; only a second reading with low confidence goes to Cupel
const lowReader = { configured: true, model: 'stand-in', async firstLook(input) { const r = await reader.firstLook(input); return { ...r, confidence: input.strong ? 'low' : 'medium' }; } };
const apiLow = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: lowReader, config: { adminEmails: ['admin@cupel.test'] }, log: quiet });
qrun = await apiLow.runReviewQueue();
check('paid work that even the second reading cannot confirm waits for Cupel', qrun.done.length === 1 && qrun.done[0].decision === 'cupel', qrun);
res = await call2(admin, 'GET', '/admin/tasks');
check('2.5.3: Cupel sees why it is waiting', ok(res) && res.body.auto_queue[ec2sid] && res.body.auto_queue[ec2sid].state === 'cupel', res.body.auto_queue);
res = await call2(admin, 'POST', '/admin/tasks/submissions/' + ec2sid + '/auto-review');
qrun = await api3.runReviewQueue();
check('2.5.3: queued again, a second reading that is fairly sure decides: accepted', ok(res) && res.body.decision === 'queued' && qrun.done.length === 1 && qrun.done[0].decision === 'accepted', [res.body, qrun]);
res = await call(admin, 'POST', '/admin/tasks/auto-review', { kind: 'practice', on: false });
check('Cupel can switch automatic review of paid work off', ok(res) && res.body.kind === 'practice' && res.body.on === false, res.body);
res = await call2(admin, 'GET', '/admin/tasks');
check('the switch shows off while starter review stays on', ok(res) && res.body.paid_auto_review === false && res.body.starter_auto_review === true, [res.body.paid_auto_review, res.body.starter_auto_review]);
await call(admin, 'POST', '/admin/tasks/auto-review', { kind: 'practice', on: true });


// ===== 2.5: hidden solutions and Test with AI =====
let seen = null;
const solReader = { configured: true, model: 'stand-in', testModel: 'stand-in-strong', async firstLook(input) { seen = input.solution || null; return reader.firstLook(input); },
  async attempt({ task }) { return { files: (task.required_files || []).map((f) => ({ path: f, content: 'attempt for ' + f })), note: 'did my best', model: 'stand-in-strong', stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 20 } }; } };
const api4 = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: solReader, config: { adminEmails: ['admin@cupel.test'] }, log: quiet });
const call4 = async (user, method, path, body) => api4.handle({ method, path, user, rawBody: body === undefined ? '' : JSON.stringify(body) });
const learner2 = U(31, 'learner25@cupel.test', 'Lerato Two');
await call4(learner2, 'GET', '/me'); await call4(learner2, 'POST', '/tasks/terms', { version: 'tasks-2026-11e' }); await call4(learner2, 'PUT', '/me/payout', { mpesa: '0712345679' });
res = await call4(learner2, 'GET', '/tasks');
const s11 = res.body.tasks.find((x) => x.code === 'S-0011');
check('2.5: the pool never carries a hidden solution', ok(res) && s11 && !JSON.stringify(res.body).includes('HIDDEN SOLUTION') && !('solution' in s11), s11 && Object.keys(s11));
res = await call4(learner2, 'POST', '/tasks/' + s11.id + '/claim');
const c11 = res.body.claim_id;
const z11 = makeZip([{ path: 'resolver.py', data: 'x' }, { path: 'test_resolver.py', data: 'y' }, { path: 'answers.txt', data: 'a' }, { path: 'README.md', data: 'z' }]).toString('base64');
res = await call4(learner2, 'POST', '/tasks/claims/' + c11 + '/precheck', { file_name: 'w.zip', data_b64: z11 });
check('2.5: the full check grades against the hidden solution, and the learner\'s reply does not contain it', ok(res) && seen && /^HIDDEN SOLUTION, S-0011/.test(seen.solution) && seen.key_values.includes('1.10.0') && !JSON.stringify(res.body).includes('HIDDEN SOLUTION'), seen && seen.solution.slice(0, 40));
seen = null;
res = await call4(learner2, 'POST', '/tasks/claims/' + c11 + '/submit', { ai_policy: true, file_name: 'w.zip', data_b64: z11, note: '', overrides: {} });
const sid11 = res.body.submission_id;
qrun = await api4.runReviewQueue();
check('2.5: the hand-in is decided from that same reading (graded against the solution), without reading it twice', ok(res) && res.body.auto && res.body.auto.decision === 'queued' && qrun.done[0] && qrun.done[0].decision === 'accepted' && seen === null, [res.body.auto, qrun]);
res = await call4(admin, 'POST', '/tasks/submissions/' + sid11 + '/first-look', { again: true });
check('2.5: Cupel\'s "run the reading again" grades against the hidden solution too', ok(res) && res.body.ai_status === 'done' && seen && /^HIDDEN SOLUTION, S-0011/.test(seen.solution), res.body);
res = await call4(learner2, 'GET', '/admin/tasks/' + s11.id + '/solution');
check('2.5: a learner cannot read a hidden solution', res.status === 403, res.status);
res = await call4(learner2, 'PUT', '/admin/tasks/' + s11.id + '/solution', { solution: 'my own version of the answer', key_values: [] });
check('2.5: or change one', res.status === 403, res.status);
res = await call4(learner2, 'POST', '/admin/tasks/' + s11.id + '/ai-tests');
check('2.5: or start a Test with AI', res.status === 403, res.status);
res = await call4(admin, 'GET', '/admin/tasks');
const x11 = ok(res) && res.body.extras[s11.id];
check('2.5: the board shows Cupel which tasks have a hidden solution, which are retired, and the test model', x11 && x11.has_solution && x11.solution_chars > 500 && res.body.extras[res.body.tasks.find((t) => t.code === 'S-0001').id].retired === true && res.body.ai_test_model === 'stand-in-strong', x11);
res = await call4(admin, 'GET', '/admin/tasks/' + s11.id + '/solution');
check('2.5: Cupel reads the hidden solution with its key values', ok(res) && /^HIDDEN SOLUTION, S-0011/.test(res.body.solution) && res.body.key_values.includes('1.10.0'), res.body.key_values);
res = await call(admin, 'POST', '/admin/tasks/' + s11.id + '/ai-tests');
check('2.5: without the key, Test with AI says what to add', res.status === 503 && /ANTHROPIC_API_KEY/.test(res.body.error), res.body);
res = await call4(admin, 'POST', '/admin/tasks/' + s11.id + '/ai-tests');
const tid = res.body.test_id;
check('2.5: Cupel starts a Test with AI', ok(res) && tid && res.body.model === 'stand-in-strong', res.body);
res = await call4(admin, 'POST', '/admin/tasks/' + s11.id + '/ai-tests');
check('2.5: one test of a task at a time', res.status === 400 && /already running/.test(res.body.error), res.body);
let run = await api4.runAiTest(learner2, tid);
check('2.5: a learner\'s token cannot run the test in the background', run.ok === false);
seen = null;
run = await api4.runAiTest(admin, tid);
check('2.5: the background run attempts the task and grades the attempt against the hidden solution', run.ok === true && run.decision === 'accepted' && seen && /^HIDDEN SOLUTION, S-0011/.test(seen.solution), run);
run = await api4.runAiTest(admin, tid);
check('2.5: a repeated background call does not run (or pay for) the test twice', run.ok === false);
res = await call4(admin, 'GET', '/admin/tasks/' + s11.id + '/solution');
const t0 = ok(res) && res.body.tests[0];
check('2.5: Cupel sees what the AI handed in, the reading and the decision', t0 && t0.status === 'done' && t0.decision === 'accepted' && t0.score === 4 && t0.solver_model === 'stand-in-strong' && t0.attempt.files.map((f) => f.path).join(',') === 'resolver.py,test_resolver.py,answers.txt,README.md' && t0.reading.summary, t0);
const failing = { ...solReader, async attempt() { throw new Error('the AI attempt took too long'); } };
const api5 = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: failing, config: { adminEmails: ['admin@cupel.test'] }, log: quiet });
res = await api5.handle({ method: 'POST', path: '/admin/tasks/' + s11.id + '/ai-tests', user: admin, rawBody: '' });
run = await api5.runAiTest(admin, res.body.test_id);
res = await call4(admin, 'GET', '/admin/tasks/' + s11.id + '/solution');
check('2.5: a failed run is recorded with its reason, not retried', run.ok === false && res.body.tests[0].status === 'failed' && /too long/.test(res.body.tests[0].error), res.body.tests[0]);
res = await call4(admin, 'PUT', '/admin/tasks/' + s11.id + '/solution', { solution: 'A shorter replacement solution for S-0011.', key_values: ['1.10.0', 'x'] });
const after25 = await call4(admin, 'GET', '/admin/tasks/' + s11.id + '/solution');
check('2.5: Cupel replaces a hidden solution; one-letter key values are dropped', ok(res) && after25.body.solution === 'A shorter replacement solution for S-0011.' && JSON.stringify(after25.body.key_values) === '["1.10.0"]', after25.body);
res = await call4(admin, 'POST', '/admin/tasks', { kind: 'practice', domain_id: 'data-science', title: 'Six hours of careful work', summary: 'A long calibration task at the top rate.', instructions: 'Do the long careful work described here.',
  requirements: ['answer.md exists'], deliverable: 'answer.md in a zip', required_files: ['answer.md'], rubric: ['All of it | 100'], level: 'expert', hours_allowed: 72, est_minutes: 360 });
check('2.6.2: a six-hour expert calibration task pays $420 ($70 an hour)', ok(res) && res.body.id, res.body);
res = await call4(admin, 'POST', '/admin/tasks', { kind: 'practice', domain_id: 'data-science', title: 'Too much pay for calibration', summary: 'Over the cap.', instructions: 'Do the long careful work described here.',
  requirements: ['answer.md exists'], deliverable: 'answer.md in a zip', required_files: ['answer.md'], rubric: ['All of it | 100'], level: 'expert', hours_allowed: 72, est_minutes: 360, rate_cents: 7100 });
check('2.6.2: but not above $70 an hour', res.status === 400, res.body);

// ===== 2.5.2: the AI-use policy =====
res = await call(expert, 'POST', '/tasks/claims/' + claim + '/submit', { file_name: 'w.zip', data_b64: 'AA==' });
check('2.5.2: work cannot be submitted without confirming the AI-use policy', res.status === 400 && /AI-use policy/.test(res.body.error), res.body);
res = await call(boss, 'GET', '/client');
let o252 = res.body[0].work.orders.find((x) => x.id === order);
check('2.5.2: AI checks are off on an order by default', o252 && o252.ai_checks_ok === false, o252 && o252.ai_checks_ok);
res = await call(expert, 'GET', '/tasks/mine');
const csub = res.body.claims.find((c) => c.id === claim).submissions[0].id;
res = await call2(admin, 'POST', '/tasks/submissions/' + csub + '/first-look', { again: true });
check('2.5.2: client work the business has not allowed is never sent to the AI, even when Cupel asks', ok(res) && res.body.ai_status === 'off' && res.body.reason === 'client', res.body);
res = await call2(admin, 'POST', '/admin/tasks/' + task + '/ai-tests');
check('2.5.2: Test with AI refuses that client task', res.status === 400 && /not allowed AI checks/.test(res.body.error), res.body);
res = await call(staff, 'POST', '/business/orders/' + order + '/ai-checks', { on: true });
check('2.5.2: a member cannot allow AI checks', res.status === 400 && /owner/.test(res.body.error), res.body);
res = await call(outsider, 'POST', '/business/orders/' + order + '/ai-checks', { on: true });
check('2.5.2: nor can someone outside the business', [400, 404].includes(res.status) && /not found/.test(res.body.error), res.body);
res = await call(boss, 'POST', '/business/orders/' + order + '/ai-checks', { on: 'yes' });
check('2.5.2: the setting is a yes or no', res.status === 400, res.body);
res = await call(boss, 'POST', '/business/orders/' + order + '/ai-checks', { on: true });
check('2.5.2: an owner allows AI checks on the order', ok(res) && res.body.on === true, res.body);
res = await call(boss, 'GET', '/client');
o252 = res.body[0].work.orders.find((x) => x.id === order);
check('2.5.2: the order shows it, and the log says who changed what', o252.ai_checks_ok === true && o252.events.some((e) => e.actor === 'business' && /AI checks allowed/.test(e.note)), o252.events.slice(0, 2));
res = await call2(admin, 'POST', '/tasks/submissions/' + csub + '/first-look', { again: true });
check('2.5.2: once allowed, Cupel can run the reading on that client work', ok(res) && res.body.ai_status === 'done', res.body);
res = await call2(admin, 'POST', '/admin/tasks/' + task + '/ai-tests');
check('2.5.2: and Test with AI goes on to its own checks (a hidden solution first)', res.status === 400 && /hidden solution first/.test(res.body.error), res.body);
res = await call(boss, 'POST', '/business/orders/' + order + '/ai-checks', { on: false });
res = await call(admin, 'GET', '/admin/work');
check('2.5.2: an owner switches it off again, and Cupel\'s board shows the setting', ok(res) && res.body.orders.find((x) => x.id === order).ai_checks_ok === false, res.body.orders && res.body.orders[0]);
res = await call2(admin, 'POST', '/tasks/submissions/' + csub + '/first-look', { again: true });
check('2.5.2: and the AI is off for that work again', ok(res) && res.body.ai_status === 'off', res.body);

// ===== 2.5.3: the queue retries a failed reading; a first reading that would send work back is checked by the strong model =====
res = await call4(learner2, 'GET', '/tasks');
const s13 = res.body.tasks.find((x) => x.code === 'S-0023');
res = await call4(learner2, 'POST', '/tasks/' + s13.id + '/claim');
const c13 = res.body.claim_id;
const z13 = makeZip([{ path: 'reconcile.py', data: 'x' }, { path: 'test_reconcile.py', data: 'y' }, { path: 'answers.txt', data: 'a' }, { path: 'README.md', data: 'z' }]).toString('base64');
const broken = { configured: true, model: 'stand-in', async firstLook() { throw new Error('the first look did not return JSON (the reply was cut off at the output limit)'); } };
const apiBroken = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: broken, config: { adminEmails: ['admin@cupel.test'] }, log: quiet });
await apiBroken.handle({ method: 'POST', path: '/tasks/claims/' + c13 + '/precheck', user: learner2, rawBody: JSON.stringify({ file_name: 'w.zip', data_b64: z13 }) });
res = await apiBroken.handle({ method: 'POST', path: '/tasks/claims/' + c13 + '/submit', user: learner2, rawBody: JSON.stringify({ ai_policy: true, file_name: 'w.zip', data_b64: z13, note: '', overrides: {} }) });
const sid13 = res.body.submission_id;
qrun = await apiBroken.runReviewQueue();
res = await call4(admin, 'GET', '/admin/tasks');
const q13 = res.body.auto_queue[sid13];
check('2.5.3: a reading that fails is recorded as failed with its reason, to be tried again', qrun.done[0].decision === 'failed' && q13 && q13.state === 'failed' && q13.attempts === 1 && /cut off/.test(q13.error), [qrun, q13]);
qrun = await api4.runReviewQueue();
check('2.5.3: and it is not retried before the wait', qrun.done.length === 0, qrun);
psql(['-d', DB, '-c', `update app.task_submissions set auto_claimed_at = now() - interval '5 minutes' where id = '${sid13}'`]);
let reads = [];
const strict = { configured: true, model: 'fast', testModel: 'strong', async firstLook(input) {
  reads.push(input.strong ? 'strong' : 'fast');
  const r = await reader.firstLook(input);
  return input.strong ? { ...r, model: 'strong' } : { ...r, model: 'fast', requirements: r.requirements.map((x, i) => (i === 0 ? { ...x, verdict: 'not_met', note: 'R1 looks wrong.' } : x)) };
} };
const apiStrict = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: strict, config: { adminEmails: ['admin@cupel.test'] }, log: quiet });
qrun = await apiStrict.runReviewQueue();
check('2.5.3: the retry runs; the fast reading would send it back, so the strong model reads it again and its reading decides (accepted)', qrun.done[0] && qrun.done[0].decision === 'accepted' && reads.join(',') === 'fast,strong', [qrun, reads]);
res = await call(learner2, 'GET', '/tasks/mine');
const cl13 = res.body.claims.find((c) => c.id === c13);
check('2.5.3: the learner sees the acceptance', cl13 && cl13.status === 'accepted' && /Reviewed automatically/.test(cl13.submissions[0].review.feedback), cl13 && cl13.status);

console.log(failed ? `${failed} FAILED, ${passed} passed` : `ALL 2.3 TO 2.5.3 WORK TESTS PASSED (${passed})`);
process.exit(failed ? 1 : 0);
