// API integration test: the real router and database adapter against a fresh local PostgreSQL database.
// Identity users are passed the way Netlify passes a verified token's claims; PayPal is a stand-in that returns
// the response shapes the real adapter produces. Run: node test/api_test.mjs  (needs the local cluster on port 5433)
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { connect } from './lib/pgwire.mjs';
import { createApi } from '../server/api.mjs';
import { makeDb } from '../server/db.mjs';
import { makePayPal, toCents, fromCents } from '../server/paypal.mjs';

const DB = 'cupel_api_test';
const psql = (args) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
psql(['-d', 'postgres', '-c', `drop database if exists ${DB}`, '-c', `create database ${DB}`]);
execFileSync('python3', ['build.py'], { stdio: 'ignore' }); // writes the ordered migrations Netlify applies
for (const f of readdirSync('netlify/database/migrations').sort()) psql(['-d', DB, '-f', `netlify/database/migrations/${f}`]);

let passed = 0; let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS: ' + name); } else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 400) : '')); }
}

// ---- stand-in PayPal (same interface as server/paypal.mjs) ----
let seq = 0;
const pp = {
  configured: true, webhookConfigured: true, clientId: 'test-client-id', env: 'sandbox',
  orders: new Map(), captures: new Map(), override: null,
  async verifyWebhook(h) { return h['paypal-transmission-sig'] === 'valid-signature'; },
  async createOrder({ invoiceNumber, amountCents, currency }) { const id = 'ORDER' + String(++seq).padStart(8, '0'); this.orders.set(id, { invoiceNumber, amountCents, currency }); return { id, status: 'CREATED' }; },
  async captureOrder(id) {
    const o = this.orders.get(id); if (!o) throw Object.assign(new Error('PayPal POST capture failed (404)'), { paypal: { name: 'RESOURCE_NOT_FOUND' } });
    const cap = { id: 'CAP' + String(++seq).padStart(10, '0'), status: 'COMPLETED', amount_cents: o.amountCents, currency: o.currency, invoice_id: o.invoiceNumber, ...(this.override || {}) };
    this.captures.set(cap.id, cap); return { order_status: cap.status, capture: cap };
  },
  async getCapture(id) { return this.captures.get(id) || null; },
};

const pool = () => connect({ database: DB });
const quiet = { error() {}, warn() {} };
const api = createApi({ db: makeDb(pool), paypal: pp, config: { adminEmails: ['admin@cupel.test'] }, log: quiet });

const U = (n, email, name) => ({ sub: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, email, user_metadata: { full_name: name } });
const admin = U(1, 'Admin@Cupel.test', 'Ada Admin');
const r1 = U(2, 'r1@cupel.test', 'Rui Reviewer'), r2 = U(3, 'r2@cupel.test', 'Rosa Reviewer');
const e1 = U(4, 'e1@cupel.test', 'Eli Expert'), e2 = U(5, 'e2@cupel.test', 'Eva Expert');
const c1 = U(6, 'c1@client-a.test', 'Cam Client'), c2 = U(7, 'c2@client-b.test', 'Cy Client'), x = U(8, 'x@outside.test', 'Xan Outsider');

async function call(user, method, path, body, headers) {
  const res = await api.handle({ method, path, user, headers: headers || {}, rawBody: body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body) });
  return res;
}
const ok = (r) => r.status === 200;
let r;
const today = new Date(); const inDays = (d) => new Date(today.getTime() + d * 864e5).toISOString().slice(0, 10);

// ===== basics =====
check('health is public', ok(await call(null, 'GET', '/health')));
r = await call(null, 'GET', '/health/db');
check('the database check switches into the request role and reads the 14 domains', ok(r) && r.body.db === 'ok' && r.body.domains === 14, r.body);
psql(['-d', DB, '-c', "do $$ begin if not exists (select 1 from pg_roles where rolname = 'cupel_noroles') then create role cupel_noroles login; end if; end $$"]);
const misconfigured = createApi({ db: makeDb(() => connect({ database: DB, user: 'cupel_noroles' })), paypal: null, log: quiet });
r = await misconfigured.handle({ method: 'GET', path: '/health/db' });
check('a database user without the role grants gets a plain deploy hint, not a crash', r.status === 503 && /grant anon, authenticated and service_role/.test(r.body.error), r.body);
check('profile endpoints need sign-in', (await call(null, 'GET', '/me')).status === 401);
check('unknown endpoint is 404 and wrong method is 405', (await call(null, 'GET', '/nope')).status === 404 && (await call(admin, 'DELETE', '/me')).status === 405);
check('a token without a valid subject is treated as signed out', (await call({ sub: 'not-a-uuid', email: 'a@b.c' }, 'GET', '/me')).status === 401);
r = await call(admin, 'GET', '/me');
check('first sign-in creates the profile and the bootstrap email becomes admin', ok(r) && r.body.roles.includes('admin') && r.body.profile.email === 'admin@cupel.test' && r.body.profile.full_name === 'Ada Admin', r.body);
r = await call(r1, 'GET', '/me');
check('any other new user has no platform role', ok(r) && r.body.roles.length === 0);
for (const u of [r2, e1, e2, c1, c2, x]) await call(u, 'GET', '/me');
check('invalid JSON is rejected', (await call(admin, 'POST', '/admin/roles', '{oops')).status === 400);
check('a malformed id is rejected before the database', (await call(admin, 'POST', '/admin/roles', { user_id: 'abc', role: 'reviewer' })).status === 400);

// ===== roles =====
check('a non-admin cannot grant roles', (await call(r1, 'POST', '/admin/roles', { user_id: r1.sub, role: 'admin' })).status === 403);
check('admin grants the reviewer role to two people', ok(await call(admin, 'POST', '/admin/roles', { user_id: r1.sub, role: 'reviewer' })) && ok(await call(admin, 'POST', '/admin/roles', { user_id: r2.sub, role: 'reviewer' })));
check('an admin cannot remove their own admin role', (await call(admin, 'POST', '/admin/roles', { user_id: admin.sub, role: 'admin', action: 'revoke' })).status === 403);
r = await call(admin, 'GET', '/admin/people');
check('admin sees everyone with roles', ok(r) && r.body.length === 8 && r.body.find((p) => p.id === r1.sub).roles.includes('reviewer'));
check('a non-admin cannot list people', (await call(x, 'GET', '/admin/people')).status === 403);
// 2.6.1: the Lead of Cupel
r = await call(admin, 'GET', '/me');
check('the first bootstrap email is locked as the Lead and holds every role', ok(r) && r.body.roles.join(',') === 'admin,lead,reviewer', r.body.roles);
check('the Lead does not take assessments or apply as an expert', (await call(admin, 'POST', '/expert/start', { code: 'anything', preflight: {} })).status === 409 &&
  (await call(admin, 'POST', '/expert/apply', { headline: 'Owner', links: [] })).status === 409);
check('the lead role cannot be granted through the API', (await call(admin, 'POST', '/admin/roles', { user_id: x.sub, role: 'lead' })).status === 400);
check('the Lead makes an administrator', ok(await call(admin, 'POST', '/admin/roles', { user_id: x.sub, role: 'admin' })));
check('another administrator cannot remove a role from the Lead', (await call(x, 'POST', '/admin/roles', { user_id: admin.sub, role: 'reviewer', action: 'revoke' })).status === 403);
check('only the Lead makes or removes administrators', (await call(x, 'POST', '/admin/roles', { user_id: r1.sub, role: 'admin' })).status === 403);
check('the Lead removes that administrator again', ok(await call(admin, 'POST', '/admin/roles', { user_id: x.sub, role: 'admin', action: 'revoke' })) &&
  (await call(x, 'GET', '/admin/people')).status === 403);

// ===== Scenario 1: expert verification through the API =====
check('expert links must be https', (await call(e1, 'POST', '/expert/apply', { headline: 'Numerical PDE solvers', links: ['http://x.test'] })).status === 400);
check('an expert applies', ok(await call(e1, 'POST', '/expert/apply', { headline: 'Numerical PDE solvers', links: ['https://github.com/e1'], hours_per_week: 10 })));
await call(e2, 'POST', '/expert/apply', { headline: 'Compiler testing', links: [], hours_per_week: 6 });
const cat = (await call(null, 'GET', '/catalog')).body;
check('the public catalog lists 14 domains and the 15 assessment templates', cat.domains.length === 14 && cat.templates.length === 15, { d: cat.domains && cat.domains.length, t: cat.templates && cat.templates.length });
const sci = cat.templates.find((t) => t.code === 'sci-tasks');
check('a non-admin cannot assign an assessment', (await call(r1, 'POST', '/admin/assignments', { expert_id: e1.sub, template_id: sci.id })).status === 403);
r = await call(admin, 'POST', '/admin/assignments', { expert_id: e1.sub, template_id: sci.id, due_at: new Date(Date.now() + 7 * 864e5).toISOString() });
const asg = r.body.assignment_id;
check('admin assigns an assessment', ok(r) && !!asg);
r = await call(e1, 'GET', '/expert/assignments');
check('the expert sees the brief and rubric but no answer key', ok(r) && r.body.length === 1 && r.body[0].brief && !JSON.stringify(r.body[0]).includes('"defects"'), r.body);
check('another expert sees none of it', (await call(e2, 'GET', '/expert/assignments')).body.length === 0);
const parts = Object.fromEntries((r.body[0].brief.parts || [{ id: 'p1' }, { id: 'p2' }]).map((p, i) => [p.id || `p${i + 1}`, `Answer for ${p.id || i}: I would check the boundary handling first, then the time step against the stability limit, and report the order of convergence. I would also state the tolerances, the invariants checked and the run time of the reference.`]));
check('an admin-set assessment cannot be submitted before its preflight', (await call(e1, 'POST', `/expert/assignments/${asg}/submit`, { answers: parts, links: ['https://gist.test/1'], declarations: { own_work: true, no_confidential: true } })).status === 400);
check('the expert confirms the preflight', ok(await call(e1, 'POST', `/expert/assignments/${asg}/preflight`, { preflight: { rules_read: true, own_work: true, no_confidential: true, live_call: true, time_ok: true } })));
check('submission needs the declarations', (await call(e1, 'POST', `/expert/assignments/${asg}/submit`, { answers: parts })).status === 400);
check('someone else cannot submit for the expert', (await call(e2, 'POST', `/expert/assignments/${asg}/submit`, { answers: parts, declarations: { own_work: true, no_confidential: true } })).status === 404);
check('the expert submits', ok(await call(e1, 'POST', `/expert/assignments/${asg}/submit`, { answers: parts, links: ['https://gist.test/1'], declarations: { own_work: true, no_confidential: true } })));
check('a second submission is refused', (await call(e1, 'POST', `/expert/assignments/${asg}/submit`, { answers: parts, declarations: { own_work: true, no_confidential: true } })).status === 400);
check('one person cannot be both reviewers', (await call(admin, 'POST', `/admin/assignments/${asg}/reviewers`, { reviewer_1: r1.sub, reviewer_2: r1.sub })).status === 400);
check('both reviewers must hold the role', (await call(admin, 'POST', `/admin/assignments/${asg}/reviewers`, { reviewer_1: r1.sub, reviewer_2: x.sub })).status === 400);
check('admin assigns two reviewers', ok(await call(admin, 'POST', `/admin/assignments/${asg}/reviewers`, { reviewer_1: r1.sub, reviewer_2: r2.sub })));
let q1 = (await call(r1, 'GET', '/reviewer/queue')).body;
check('the reviewer queue has the key and the answers but not who the expert is', q1.length === 1 && q1[0].key && q1[0].answers && !JSON.stringify(q1[0]).includes(e1.sub) && !JSON.stringify(q1[0]).includes('Eli'), q1);
const rubric = q1[0].rubric; const sc = (n, first) => Object.fromEntries(rubric.map((c, i) => [c.id, i === 0 && first !== undefined ? first : n]));
const ra1 = q1[0].review_assignment_id; const ra2 = (await call(r2, 'GET', '/reviewer/queue')).body[0].review_assignment_id;
check('scores outside 0 to 4 are refused', (await call(r1, 'POST', `/reviewer/reviews/${ra1}`, { scores: sc(5) })).status === 400);
check('a reviewer saves a draft', ok(await call(r1, 'POST', `/reviewer/reviews/${ra1}`, { scores: sc(3), evidence: { c1: 'boundary bug found' } })));
check('a reviewer cannot write into another reviewer\'s review', (await call(r2, 'POST', `/reviewer/reviews/${ra1}`, { scores: sc(1) })).status === 404);
check('submitting needs a recommendation', (await call(r1, 'POST', `/reviewer/reviews/${ra1}`, { scores: sc(3), submit: true })).status === 400);
check('reviewer one submits', ok(await call(r1, 'POST', `/reviewer/reviews/${ra1}`, { scores: sc(4, 3), evidence: { c1: 'found the boundary defect' }, recommendation: 'pass', submit: true })));
check('a submitted review is locked', (await call(r1, 'POST', `/reviewer/reviews/${ra1}`, { scores: sc(1), recommendation: 'fail', submit: true })).status === 400);
let q2 = (await call(r2, 'GET', '/reviewer/queue')).body[0];
check('reviewer two cannot see reviewer one\'s scores before submitting', q2.my_review === null && q2.agreement === null);
check('a decision needs two reviews', (await call(admin, 'POST', `/admin/assignments/${asg}/decide`)).status === 400);
check('reviewer two submits', ok(await call(r2, 'POST', `/reviewer/reviews/${ra2}`, { scores: sc(4), recommendation: 'pass', submit: true })));
q1 = (await call(r1, 'GET', '/reviewer/queue')).body[0];
check('after both submit, a reviewer sees the agreement summary', q1.agreement && q1.agreement.complete === true && q1.agreement.needs_adjudication === false, q1.agreement);
r = await call(admin, 'GET', '/admin/overview');
check('the admin queue shows one assessment awaiting a decision', ok(r) && r.body.queue.awaiting_decision === 1, r.body.queue);
check('a non-admin cannot decide', (await call(r1, 'POST', `/admin/assignments/${asg}/decide`)).status === 403);
r = await call(admin, 'POST', `/admin/assignments/${asg}/decide`);
check('admin records a pass from the two reviews', ok(r) && r.body.outcome === 'pass', r.body);
r = await call(admin, 'POST', `/admin/assignments/${asg}/passport`);
const code = r.body.code;
check('admin issues a passport', ok(r) && /^CP-[A-Z0-9]{10}$/.test(code), r.body);
r = await call(null, 'GET', `/verify/${code}`);
check('anyone can verify the passport by code, and it shows nothing private', ok(r) && r.body.passport.status === 'active' && r.body.passport.level === 'senior' && !JSON.stringify(r.body).includes('Eli'), r.body);
check('an unknown code is 404 and a malformed code is 400', (await call(null, 'GET', '/verify/CP-0000000000')).status === 404 && (await call(null, 'GET', '/verify/hello')).status === 400);
r = await call(e1, 'GET', '/me');
check('the expert now shows as verified with the passport', r.body.expert.status === 'verified' && r.body.passports[0].code === code);

// ----- disagreement goes to adjudication -----
const codeTpl = cat.templates.find((t) => t.code === 'code-tasks');
const asg2 = (await call(admin, 'POST', '/admin/assignments', { expert_id: e2.sub, template_id: codeTpl.id })).body.assignment_id;
const parts2 = Object.fromEntries(((await call(e2, 'GET', '/expert/assignments')).body[0].brief.parts || [{ id: 'p1' }]).map((p, i) => [p.id || `p${i + 1}`, 'A short but genuine answer that names the failing test and the off-by-one in the loop bound, then explains how the hidden tests should check behaviour rather than private storage details.']));
await call(e2, 'POST', `/expert/assignments/${asg2}/preflight`, { preflight: { rules_read: true, own_work: true, no_confidential: true, live_call: true, time_ok: true } });
check('code tasks refuse a submission without a link', (await call(e2, 'POST', `/expert/assignments/${asg2}/submit`, { answers: parts2, declarations: { own_work: true, no_confidential: true } })).status === 400);
await call(e2, 'POST', `/expert/assignments/${asg2}/submit`, { answers: parts2, links: ['https://gist.test/2'], declarations: { own_work: true, no_confidential: true } });
await call(admin, 'POST', `/admin/assignments/${asg2}/reviewers`, { reviewer_1: r1.sub, reviewer_2: r2.sub });
const rb2 = (await call(r1, 'GET', '/reviewer/queue')).body.find((q) => q.assignment_id === asg2);
const sc2 = (n) => Object.fromEntries(rb2.rubric.map((c) => [c.id, n]));
await call(r1, 'POST', `/reviewer/reviews/${rb2.review_assignment_id}`, { scores: sc2(1), recommendation: 'fail', submit: true });
const rb2b = (await call(r2, 'GET', '/reviewer/queue')).body.find((q) => q.assignment_id === asg2);
await call(r2, 'POST', `/reviewer/reviews/${rb2b.review_assignment_id}`, { scores: sc2(4), recommendation: 'pass', submit: true });
let al = (await call(admin, 'GET', '/admin/assignments')).body.find((a) => a.id === asg2);
check('reviews three points apart are flagged for adjudication', al.agreement.needs_adjudication === true && al.reviews.length === 2);
check('a decision is refused until someone adjudicates', (await call(admin, 'POST', `/admin/assignments/${asg2}/decide`)).status === 400);
check('adjudication notes must explain the call', (await call(admin, 'POST', `/admin/assignments/${asg2}/adjudicate`, { scores: sc2(1), notes: 'fail' })).status === 400);
check('admin adjudicates with reasons', ok(await call(admin, 'POST', `/admin/assignments/${asg2}/adjudicate`, { scores: sc2(1), notes: 'The submission missed the seeded defect; reviewer two scored the write-up, not the finding.' })));
r = await call(admin, 'POST', `/admin/assignments/${asg2}/decide`);
check('the decision follows the adjudicated scores', ok(r) && r.body.outcome === 'fail', r.body);
check('a failed assessment cannot get a passport', (await call(admin, 'POST', `/admin/assignments/${asg2}/passport`)).status === 400);
check('the failed expert shows as rejected', (await call(e2, 'GET', '/me')).body.expert.status === 'rejected');

// ===== Scenario 2: client project, quote, pod, deliverables =====
const orgA = (await call(c1, 'POST', '/orgs', { name: 'Client A Labs' })).body.org_id;
const orgB = (await call(c2, 'POST', '/orgs', { name: 'Client B Data' })).body.org_id;
check('two clients create organisations', !!orgA && !!orgB);
check('a project needs a real brief', (await call(c1, 'POST', `/client/orgs/${orgA}/projects`, { title: 'Eval audit', kind: 'audit', brief: 'short' })).status === 400);
check('a client cannot open a project in another organisation', (await call(c2, 'POST', `/client/orgs/${orgA}/projects`, { title: 'Sneaky', kind: 'audit', brief: 'This is a long enough brief to pass the length validation easily.' })).status === 403);
r = await call(c1, 'POST', `/client/orgs/${orgA}/projects`, { title: 'Scientific eval set audit', kind: 'audit', brief: 'Audit 40 scientific-computing evaluation items for answer correctness, ambiguity and leakage before we train on them.' });
const proj = r.body.project_id;
check('a client requests a project', ok(r) && !!proj);
check('adding a member needs an existing account', (await call(c1, 'POST', `/client/orgs/${orgA}/members`, { email: 'nobody@nowhere.test' })).status === 400);
check('an owner adds a colleague by email', ok(await call(c1, 'POST', `/client/orgs/${orgA}/members`, { email: 'x@outside.test', role: 'member' })));
check('a member who is not an owner cannot add people', (await call(x, 'POST', `/client/orgs/${orgA}/members`, { email: 'e2@cupel.test' })).status === 403);
let cb = (await call(c2, 'GET', '/client')).body;
check('client B sees only its own organisation', cb.length === 1 && cb[0].id === orgB && !JSON.stringify(cb).includes('Scientific eval'));
check('a quote must be valid today', (await call(admin, 'POST', `/admin/projects/${proj}/quote`, { scope: 'Audit of 40 items with written findings', amount_cents: 60000, valid_until: inDays(-1) })).status === 400);
r = await call(admin, 'POST', `/admin/projects/${proj}/quote`, { scope: 'Audit of 40 items with written findings and a fix list.', amount_cents: 60000, currency: 'USD', valid_until: inDays(14) });
const quote = r.body.quote_id;
check('admin sends a quote', ok(r) && !!quote);
check('another client cannot accept it', (await call(c2, 'POST', `/client/quotes/${quote}/decision`, { accept: true })).status === 404);
check('a plain member cannot accept it', (await call(x, 'POST', `/client/quotes/${quote}/decision`, { accept: true })).status === 404);
check('experts cannot be staffed before the quote is accepted', (await call(admin, 'POST', `/admin/projects/${proj}/staff`, { expert_id: e1.sub })).status === 400);
check('the client owner accepts the quote', ok(await call(c1, 'POST', `/client/quotes/${quote}/decision`, { accept: true })));
check('an expert without an active passport cannot be staffed', (await call(admin, 'POST', `/admin/projects/${proj}/staff`, { expert_id: e2.sub })).status === 400);
check('admin staffs the verified expert as lead', ok(await call(admin, 'POST', `/admin/projects/${proj}/staff`, { expert_id: e1.sub, role: 'lead' })));
let ca = (await call(c1, 'GET', '/client')).body[0];
check('the client sees the pod with the passport behind each expert', ca.projects[0].status === 'active' && ca.projects[0].pod[0].passport_code === code && ca.projects[0].pod[0].role === 'lead', ca.projects[0]);
let ep = (await call(e1, 'GET', '/expert/projects')).body;
check('the staffed expert sees the project brief', ep.length === 1 && ep[0].brief.startsWith('Audit 40'));
check('an expert outside the pod cannot submit a deliverable', (await call(e2, 'POST', `/projects/${proj}/deliverables`, { title: 'Findings', summary: 'Twenty-character minimum summary text here.' })).status === 403);
r = await call(e1, 'POST', `/projects/${proj}/deliverables`, { title: 'Findings, round 1', summary: 'Seven items have wrong reference answers; three are ambiguous. Fixes attached.', link: 'https://docs.test/findings-1' });
const d1 = r.body.deliverable_id;
check('the pod submits a deliverable', ok(r) && !!d1);
check('asking for changes needs a note', (await call(c1, 'POST', `/client/deliverables/${d1}/decision`, { accept: false })).status === 400);
check('another client cannot decide it', (await call(c2, 'POST', `/client/deliverables/${d1}/decision`, { accept: true })).status === 404);
check('the client asks for changes', ok(await call(c1, 'POST', `/client/deliverables/${d1}/decision`, { accept: false, note: 'Please add the corrected answers for items 12 and 31.' })));
const d2 = (await call(e1, 'POST', `/projects/${proj}/deliverables`, { title: 'Findings, round 2', summary: 'Corrected answers for items 12 and 31 added with derivations.' })).body.deliverable_id;
check('the client accepts the revised deliverable', ok(await call(c1, 'POST', `/client/deliverables/${d2}/decision`, { accept: true })));
check('the client cannot sign off before delivery', (await call(c1, 'POST', `/client/projects/${proj}/sign-off`)).status === 400);
check('admin marks the project delivered', ok(await call(admin, 'POST', `/admin/projects/${proj}/status`, { status: 'delivered' })));
check('the client owner signs it off', ok(await call(c1, 'POST', `/client/projects/${proj}/sign-off`)));

// ===== Scenario 3: money =====
check('a non-admin cannot invoice', (await call(c1, 'POST', '/admin/invoices', { org_id: orgA, number: 'INV-1001', amount_cents: 60000 })).status === 403);
check('admin issues three invoices', ok(await call(admin, 'POST', '/admin/invoices', { org_id: orgA, project_id: proj, number: 'INV-1001', amount_cents: 60000 }))
  && ok(await call(admin, 'POST', '/admin/invoices', { org_id: orgA, number: 'INV-1002', amount_cents: 30000 }))
  && ok(await call(admin, 'POST', '/admin/invoices', { org_id: orgA, number: 'INV-1003', amount_cents: 12500 })));
check('invoice numbers are unique', (await call(admin, 'POST', '/admin/invoices', { org_id: orgA, number: 'INV-1001', amount_cents: 100 })).status === 409);
check('another client cannot start paying it', (await call(c2, 'POST', '/client/invoices/INV-1001/paypal/order')).status === 404);
r = await call(c1, 'POST', '/client/invoices/INV-1001/paypal/order');
check('the client starts a PayPal order for the invoice amount', ok(r) && pp.orders.get(r.body.order_id).amountCents === 60000);
const order1 = r.body.order_id;
pp.override = { status: 'PENDING' };
r = await call(c1, 'POST', '/client/invoices/INV-1001/paypal/capture', { order_id: order1 });
check('a pending capture does not mark the invoice paid', ok(r) && r.body.status === 'pending');
pp.override = null;
r = await call(c1, 'POST', '/client/invoices/INV-1001/paypal/capture', { order_id: order1 });
check('a completed capture confirmed by PayPal marks the invoice paid', ok(r) && r.body.status === 'paid', r.body);
ca = (await call(c1, 'GET', '/client')).body[0];
const i1001 = ca.invoices.find((i) => i.number === 'INV-1001');
check('the client sees the invoice paid with the provider reference', i1001.status === 'paid' && i1001.payments.length === 1);
check('a paid invoice cannot be paid again', (await call(c1, 'POST', '/client/invoices/INV-1001/paypal/order')).status === 400);
const order2 = (await call(c1, 'POST', '/client/invoices/INV-1002/paypal/order')).body.order_id;
pp.override = { amount_cents: 10000 };
r = await call(c1, 'POST', '/client/invoices/INV-1002/paypal/capture', { order_id: order2 });
check('a capture for the wrong amount is refused and the invoice stays unpaid', r.status === 400 && /does not match/.test(r.body.error), r.body);
pp.override = { invoice_id: 'INV-9999' };
const order3 = (await call(c1, 'POST', '/client/invoices/INV-1002/paypal/order')).body.order_id;
r = await call(c1, 'POST', '/client/invoices/INV-1002/paypal/capture', { order_id: order3 });
check('a capture that belongs to another invoice is refused', r.status === 400);
pp.override = null;
check('the success URL is never proof: there is no endpoint that marks paid from a query flag', (await call(c1, 'GET', '/client/invoices/INV-1002/paid?paid=1')).status === 404);

const evt = (type, resource) => JSON.stringify({ id: 'WH-' + (++seq), event_type: type, resource });
const sig = { 'paypal-transmission-sig': 'valid-signature', 'paypal-auth-algo': 'SHA256withRSA' };
check('a webhook with a bad signature records nothing', (await call(null, 'POST', '/paypal/webhook', evt('PAYMENT.CAPTURE.COMPLETED', { id: 'CAPX0000000001', status: 'COMPLETED', invoice_id: 'INV-1002', amount: { value: '300.00', currency_code: 'USD' } }), { 'paypal-transmission-sig': 'forged' })).status === 400);
const whBody = evt('PAYMENT.CAPTURE.COMPLETED', { id: 'CAPW0000000002', status: 'COMPLETED', invoice_id: 'INV-1002', amount: { value: '300.00', currency_code: 'USD' } });
r = await call(null, 'POST', '/paypal/webhook', whBody, sig);
check('a verified webhook capture pays the matching invoice', ok(r) && r.body.recorded === 'invoice', r.body);
r = await call(null, 'POST', '/paypal/webhook', whBody, sig);
check('a replayed webhook is idempotent', ok(r) && r.body.recorded === 'invoice');
r = await call(null, 'POST', '/paypal/webhook', evt('PAYMENT.CAPTURE.COMPLETED', { id: 'CAPH0000000003', status: 'COMPLETED', amount: { value: '125.00', currency_code: 'USD' }, payer: { email_address: 'Buyer@Client-A.test' } }), sig);
check('a hosted-button payment with no invoice is kept as unmatched', ok(r) && r.body.recorded === 'unmatched');
r = await call(admin, 'GET', '/admin/payments');
check('admin sees verified and unmatched payments', ok(r) && r.body.payments.length === 2 && r.body.unmatched.length === 1 && r.body.unmatched[0].payer_email === 'buyer@client-a.test');
check('reconciling a capture PayPal does not know is refused', (await call(admin, 'POST', '/admin/payments/reconcile', { invoice_number: 'INV-1003', capture_id: 'CAPH0000000003' })).status === 400);
pp.captures.set('CAPH0000000003', { id: 'CAPH0000000003', status: 'COMPLETED', amount_cents: 12500, currency: 'USD', invoice_id: null });
check('a non-admin cannot reconcile', (await call(c1, 'POST', '/admin/payments/reconcile', { invoice_number: 'INV-1003', capture_id: 'CAPH0000000003' })).status === 403);
r = await call(admin, 'POST', '/admin/payments/reconcile', { invoice_number: 'INV-1003', capture_id: 'CAPH0000000003' });
check('admin reconciles it after PayPal confirms the capture again', ok(r) && r.body.status === 'paid', r.body);
r = await call(admin, 'GET', '/admin/payments');
check('the unmatched payment is now linked to the invoice', r.body.unmatched[0].matched_invoice === 'INV-1003');
const cap1001 = i1001.payments[0].provider_ref;
r = await call(null, 'POST', '/paypal/webhook', evt('PAYMENT.CAPTURE.REFUNDED', { id: 'REF0000000001', amount: { value: '600.00', currency_code: 'USD' }, links: [{ rel: 'up', href: `https://api-m.sandbox.paypal.com/v2/payments/captures/${cap1001}` }] }), sig);
check('a verified full refund marks the invoice refunded', ok(r) && r.body.recorded === 'refunded', r.body);
ca = (await call(c1, 'GET', '/client')).body[0];
check('the client sees the refund', ca.invoices.find((i) => i.number === 'INV-1001').status === 'refunded');

// ===== Scenario 4: passport lifecycle =====
check('a non-admin cannot suspend a passport', (await call(r1, 'POST', `/admin/passports/${code}/status`, { status: 'suspended', reason: 'checking access rules' })).status === 403);
check('admin suspends a passport with a reason', ok(await call(admin, 'POST', `/admin/passports/${code}/status`, { status: 'suspended', reason: 'Client reported a quality concern under review.' })));
check('public verification shows it suspended', (await call(null, 'GET', `/verify/${code}`)).body.passport.status === 'suspended');
await call(admin, 'POST', `/admin/passports/${code}/status`, { status: 'active', reason: 'Concern reviewed and closed with no finding.' });

// ===== Scenario 5: AgentTrust through the API =====
r = await call(c1, 'POST', `/client/orgs/${orgA}/agents`, { name: 'Test triage agent', description: 'Labels failing CI runs' });
const agent = r.body.agent_id;
check('a client registers an agent', ok(r) && !!agent);
check('another organisation cannot add versions to it', (await call(c2, 'POST', `/agents/${agent}/versions`, { label: 'v1', capabilities: ['software-engineering'] })).status === 403);
r = await call(c1, 'POST', `/agents/${agent}/versions`, { label: 'v1', model: 'model-x', model_version: '2026-10', framework: 'custom', runtime: 'node22', tools: ['git'], permissions: { network: false }, capabilities: ['software-engineering'] });
const ver = r.body.version_id;
check('the owner adds a version', ok(r) && !!ver);
const run = (passed) => ({ capability: 'software-engineering', suite: 'ci-triage-v1', inputs: { log: 'x' }, expected: { label: 'flaky' }, outputs: { label: passed ? 'flaky' : 'bug' }, environment: { runner: 'eval-1', seed: 7 }, passed, duration_ms: 1200, cost_cents: 3 });
check('the owner cannot grade their own agent', (await call(c1, 'POST', `/eval/versions/${ver}/runs`, run(true))).status === 403);
check('a run without an environment is refused', (await call(r1, 'POST', `/eval/versions/${ver}/runs`, { ...run(true), environment: {} })).status === 400);
for (const p of [true, true, true, false]) await call(r1, 'POST', `/eval/versions/${ver}/runs`, run(p));
check('approval needs verified ownership first', (await call(admin, 'POST', `/admin/versions/${ver}/approve`, { capability: 'software-engineering', limitations: 'Tested on CI logs only.' })).status === 400);
check('admin verifies ownership', ok(await call(admin, 'POST', `/admin/agents/${agent}/ownership`, { evidence: 'DNS TXT record on client-a.test checked' })));
check('an evaluator records the security review', ok(await call(r1, 'POST', `/eval/versions/${ver}/security-review`, { findings: [{ item: 'no network access', ok: true }], risk_class: 'low', passed: true })));
r = await call(admin, 'POST', `/admin/versions/${ver}/approve`, { capability: 'software-engineering', limitations: 'Tested on CI logs from one stack; not for production deploy decisions.' });
const acode = r.body.code;
check('admin approves an agent passport from 4 runs at 75 percent', ok(r) && /^CPA-/.test(acode), r.body);
r = await call(null, 'GET', `/verify/${acode}`);
check('the agent passport is public with evidence and conditional status', ok(r) && r.body.kind === 'agent' && r.body.passport.status === 'conditionally_verified' && r.body.passport.evidence.runs === 4, r.body);
r = await call(c1, 'GET', '/agents');
check('the owner sees the agent with runs and passport', ok(r) && r.body[0].versions[0].run_summary[0].runs === 4 && r.body[0].mine === true);
check('an outsider sees no agents', (await call(c2, 'GET', '/agents')).body.length === 0);
check('the owner stops the agent', ok(await call(c1, 'POST', `/agents/${agent}/stop`, { reason: 'Mislabelled a release blocker' })));
check('the public passport now shows suspended', (await call(null, 'GET', `/verify/${acode}`)).body.passport.status === 'suspended');

// ===== audit and metrics =====
r = await call(admin, 'GET', '/admin/audit?limit=500');
const actions = new Set((r.body || []).map((a) => a.action));
check('the audit log records every sensitive step', ['role.bootstrap_admin', 'role.grant', 'assessment.assign', 'assessment.submit', 'review.submit', 'assessment.decide', 'passport.issue',
  'quote.accept', 'project.staff', 'deliverable.accept', 'project.accepted', 'invoice.issue', 'payment.verified', 'payment.unmatched', 'payment.refunded', 'passport.suspended', 'agent.passport_issue', 'agent.emergency_stop'].every((a) => actions.has(a)),
  [...actions]);
const reco = r.body.find((a) => a.action === 'payment.verified' && a.entity_id === 'INV-1003');
check('the reconciled payment names the admin who matched it', reco && reco.actor_name === 'Ada Admin', reco);
check('a non-admin cannot read the audit log', (await call(c1, 'GET', '/admin/audit')).status === 403);
r = await call(admin, 'GET', '/admin/metrics');
check('quality metrics come from recorded data', ok(r) && r.body.assessments_decided === 2 && Number(r.body.pass_rate) === 0.5 && Number(r.body.adjudication_rate) === 0.5 && Number(r.body.deliverable_acceptance_rate) === 0.5 && Number(r.body.collected_cents) === 30000 + 12500, r.body);

// ===== PayPal adapter (real code, scripted HTTP responses; live PayPal is only reachable after deployment) =====
check('cents conversion is exact', toCents('600.00') === 60000 && toCents('0.5') === 50 && toCents('19.99') === 1999 && fromCents(1999) === '19.99' && fromCents(60000) === '600.00');
const calls = [];
const fakeFetch = async (url, init) => {
  calls.push({ url, init });
  const json = (o, status = 200) => ({ ok: status < 300, status, json: async () => o, text: async () => JSON.stringify(o) });
  if (url.endsWith('/v1/oauth2/token')) return json({ access_token: 'tok', expires_in: 3600 });
  if (url.endsWith('/verify-webhook-signature')) { JSON.parse(init.body); return json({ verification_status: 'SUCCESS' }); }
  if (url.endsWith('/v2/checkout/orders')) return json({ id: 'ORDERABC123', status: 'CREATED' }, 201);
  if (url.includes('/capture')) return json({ status: 'COMPLETED', purchase_units: [{ invoice_id: 'INV-7', payments: { captures: [{ id: 'CAPABC12345', status: 'COMPLETED', amount: { value: '125.00', currency_code: 'USD' } }] } }] }, 201);
  return json({ name: 'RESOURCE_NOT_FOUND' }, 404);
};
const real = makePayPal({ clientId: 'id', secret: 'secret', env: 'sandbox', webhookId: 'WH-ID', fetchImpl: fakeFetch });
const raw = '{"id":"WH-1","event_type":"PAYMENT.CAPTURE.COMPLETED","resource":{"amount":{"value":"1.10"}}}';
check('webhook verification embeds the raw event unchanged', (await real.verifyWebhook({ 'paypal-transmission-id': 't1' }, raw)) === true && calls.find((c) => c.url.endsWith('verify-webhook-signature')).init.body.includes(raw));
const created = await real.createOrder({ invoiceNumber: 'INV-7', amountCents: 12500, currency: 'USD', description: 'x' });
const sent = JSON.parse(calls.find((c) => c.url.endsWith('/v2/checkout/orders')).init.body);
check('orders are created server-side for the invoice amount', created.id === 'ORDERABC123' && sent.purchase_units[0].amount.value === '125.00' && sent.purchase_units[0].invoice_id === 'INV-7');
const capd = await real.captureOrder('ORDERABC123');
check('captures are read into cents with the invoice reference', capd.capture.amount_cents === 12500 && capd.capture.invoice_id === 'INV-7' && capd.capture.status === 'COMPLETED');
let threw = false; try { await real.captureOrder('../../v1/evil'); } catch { threw = true; }
check('order ids are validated before any PayPal call', threw);
check('calls use the sandbox API with a bearer token and never send the secret beyond the token call', calls.every((c) => c.url.startsWith('https://api-m.sandbox.paypal.com/'))
  && calls.filter((c) => !c.url.endsWith('/oauth2/token')).every((c) => c.init.headers.authorization === 'Bearer tok'));


// ===== 2.1: self-started assessments, preflight, drafts, automated checks, key hints, payment claims =====
const n1 = U(21, 'new1@cupel.test', 'Nia Newcomer'), n2 = U(22, 'new2@cupel.test', 'Noor Second');
r = await call(null, 'GET', '/catalog');
const gt = r.body.templates.find((t) => t.code === 'gen-trainer');
check('2.1 catalog: 15 assessments (12, and the three 2.9.1 frontier ones) with public briefs and tracks, and no answer keys', r.body.templates.length === 15 && gt && gt.brief.track === 'generalist' && gt.brief.parts.length === 2 && !JSON.stringify(r.body).includes('"defects"'));
check('2.1 config: the PayPal button and payment link are off unless configured', (await call(null, 'GET', '/config')).body.paypal_button === null && (await call(null, 'GET', '/config')).body.paypal_link === null);
const PF = { rules_read: true, own_work: true, no_confidential: true, live_call: true, time_ok: true };
check('2.1 start needs sign-in', (await call(null, 'POST', '/expert/start', { code: 'gen-trainer', preflight: PF })).status === 401);
check('2.1 start needs every preflight confirmation', (await call(n1, 'POST', '/expert/start', { code: 'gen-trainer', preflight: { rules_read: true }, headline: 'Generalist' })).status === 400);
r = await call(n1, 'POST', '/expert/start', { code: 'gen-trainer', preflight: PF, headline: 'Careful generalist', links: ['https://example.com/me'], hours_per_week: 8 });
const sa = r.body.assignment_id;
check('2.1 a new user starts the generalist assessment after preflight', ok(r) && !!sa, r.body);
check('2.1 a second open attempt is refused', (await call(n1, 'POST', '/expert/start', { code: 'fact-check', preflight: PF })).status === 400);
r = await call(n1, 'GET', '/me');
check('2.1 the profile exists with the assessment pending', r.body.expert && r.body.expert.status === 'assessment_pending' && r.body.expert.headline === 'Careful generalist');
check('2.1 a draft saves to the account', ok(await call(n1, 'PUT', `/expert/assignments/${sa}/draft`, { answers: { p1: 'notes so far' }, links: [] })));
r = await call(n1, 'GET', '/expert/assignments');
check('2.1 the attempt shows its draft, preflight and start time, and no key', r.body[0].draft.answers.p1 === 'notes so far' && r.body[0].preflight_done === true && r.body[0].origin === 'self' && !!r.body[0].started_at && !JSON.stringify(r.body).includes('"defects"'), r.body[0]);
check('2.1 another user cannot save a draft on it', (await call(n2, 'PUT', `/expert/assignments/${sa}/draft`, { answers: { p1: 'x' }, links: [] })).status === 404);
r = await call(n1, 'POST', `/expert/assignments/${sa}/check`, { answers: { p1: 'too short', p2: '' }, links: ['http://insecure.example'] });
check('2.1 run checks reports hard problems without submitting', ok(r) && r.body.ok === false && r.body.hard.some((h) => h.id === 'empty_part') && r.body.hard.some((h) => h.id === 'bad_links'), r.body);
r = await call(n1, 'POST', `/expert/assignments/${sa}/submit`, { answers: { p1: 'too short', p2: '' }, declarations: { own_work: true, no_confidential: true } });
check('2.1 a submission with hard problems is refused, with the checks', r.status === 400 && r.body.checks && r.body.checks.hard.length >= 2, r.body);
const strong = `Response A: Best. Three bullets, 32 words, nothing added; it meets every instruction. Score 7.
Response B: Four bullets, breaking the 3-bullet rule. Adds a booking tip and a preamble. Says economy on all flights, but the rule is flights under 6 hours. Drops written approval and that late claims are not paid. Score 2.
Response C: Invents business class for longer flights, which is not in the rule. Score 5.
Response D: Correct and safe: 750 g, 3 litres, sound storage. Prefer D. Score 7.
Response E: Stock wrong: 1.2 x 2.5 = 3 litres, not 2.5. Unsafe: reheating does not destroy Bacillus cereus toxins; do not leave rice out overnight. Score 1.`;
const design = '(a) Prompt: ' + 'a realistic request with three instructions and a trap. '.repeat(6) + '(b) Ideal response that meets every instruction. (c) Flawed response with labelled flaws. (d) Rubric: four weighted criteria. (e) Checks: I recomputed every number.';
r = await call(n1, 'POST', `/expert/assignments/${sa}/submit`, { answers: { p1: strong, p2: design }, links: [], declarations: { own_work: true, no_confidential: true } });
check('2.1 a sound submission goes through and returns its flags', ok(r) && Array.isArray(r.body.checks.flags), r.body);
r = await call(n1, 'GET', '/expert/assignments');
check('2.1 the candidate sees their checks but never the key hint', r.body[0].status === 'submitted' && r.body[0].submission.checks && !('hint' in r.body[0]) && !JSON.stringify(r.body).includes('suggested') && r.body[0].draft === null, r.body[0]);
await call(admin, 'POST', `/admin/assignments/${sa}/reviewers`, { reviewer_1: r1.sub, reviewer_2: r2.sub });
let rq = (await call(r1, 'GET', '/reviewer/queue')).body.find((q) => q.assignment_id === sa);
check('2.1 reviewers see the checks but no key hint before scoring', rq && rq.checks && rq.checks.ok === true && rq.hint === null, rq && { checks: rq.checks, hint: rq.hint });
await call(r1, 'POST', `/reviewer/reviews/${rq.review_assignment_id}`, { scores: { c1: 4, c2: 4, c3: 4, c4: 3, c5: 3 }, recommendation: 'pass', submit: true });
rq = (await call(r1, 'GET', '/reviewer/queue')).body.find((q) => q.assignment_id === sa);
check('2.1 after scoring, the reviewer sees the key hint against the 2.0 key: the 9 version 1 defects found of 12, a high band suggested', rq.hint && rq.hint.of === 12 && rq.hint.found >= 9 && rq.hint.suggested >= 3 && rq.hint.duplicate_of_another === false, rq.hint);
check('2.5.1 the assigned reviewer\'s key carries the decoys and the model answers for both parts', rq.key && Array.isArray(rq.key.decoys) && rq.key.decoys.length >= 1 && rq.key.model_answers && rq.key.model_answers.p1.length > 100 && rq.key.model_answers.p2.length > 100, rq.key && Object.keys(rq.key));
r = await call(n1, 'GET', '/expert/assignments');
check('2.5.1 the candidate never receives the key, the decoys or the model answers', !JSON.stringify(r.body).includes('model_answers') && !JSON.stringify(r.body).includes('decoys'));
r = await call(admin, 'GET', '/admin/assignments');
const aa = r.body.find((x) => x.id === sa);
check('2.1 admins see origin, preflight, checks and hint', aa.origin === 'self' && aa.preflight_done && aa.checks && aa.hint && aa.hint.found >= 9 && aa.hint.of === 12);
check('2.1 the audit log records the self-start', (await call(admin, 'GET', '/admin/audit')).body.some((e) => e.action === 'assessment.start'));

// payment claims for invoices paid through the button
r = await call(c1, 'GET', '/client');
const orgId = r.body[0].id;
await call(admin, 'POST', '/admin/invoices', { org_id: orgId, number: 'INV-2101', amount_cents: 75000 });
check('2.1 an outsider cannot claim a payment', (await call(c2, 'POST', '/client/invoices/INV-2101/claim', { reference: '9XY12345AB678901C' })).status === 404);
check('2.1 the client claims a PayPal payment with its transaction id', ok(await call(c1, 'POST', '/client/invoices/INV-2101/claim', { reference: '9xy12345ab678901c', note: 'Paid by card' })));
r = await call(admin, 'GET', '/admin/payments');
check('2.1 admins see the open claim', r.body.claims.some((c) => c.invoice === 'INV-2101' && c.status === 'open' && c.reference === '9XY12345AB678901C'));
check('2.1 the client cannot confirm their own payment', (await call(c1, 'POST', '/admin/invoices/INV-2101/confirm-payment', { provider_ref: '9XY12345AB678901C', amount_cents: 75000 })).status === 403);
check('2.1 a wrong amount is refused', (await call(admin, 'POST', '/admin/invoices/INV-2101/confirm-payment', { provider_ref: '9XY12345AB678901C', amount_cents: 70000 })).status === 400);
check('2.1 the admin confirms after checking PayPal', ok(await call(admin, 'POST', '/admin/invoices/INV-2101/confirm-payment', { provider_ref: '9XY12345AB678901C', amount_cents: 75000, note: 'Seen in PayPal activity' })));
r = await call(c1, 'GET', '/client');
const inv = r.body[0].invoices.find((i) => i.number === 'INV-2101');
check('2.1 the client sees the invoice paid and the claim confirmed', inv.status === 'paid' && inv.claims[0].status === 'confirmed', inv);

console.log(failed === 0 ? `ALL API TESTS PASSED (${passed})` : `${failed} FAILED, ${passed} passed`);
process.exit(failed === 0 ? 0 : 1);
