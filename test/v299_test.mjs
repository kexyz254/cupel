// Cupel 2.9.9: DeepSeek's automatic check of Task intake submissions, against a fresh local database with a stand-in reviewer.
// A submission is queued; the queue reviews it and applies the verdict (ready -> In review, changes -> Returned with the notes, unsafe ->
// Rejected); a new version is checked again; failures are retried three times; Cupel can run the check again or overrule it; the switch and
// the monthly cap stop the queue; the reviewer receives only what the agent sees; the contributor sees the notes but not Cupel's.
// Run: node test/v299_test.mjs
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { connect } from './lib/pgwire.mjs';
import { makeZip } from './lib/zipw.mjs';
import { createApi } from '../server/api.mjs';
import { makeDb } from '../server/db.mjs';
import { readZip, readEntry } from '../server/tasks.mjs';
import { PROBE_PATH } from '../server/intake.mjs';
import { normalizeIntake, intakePrompt, makeIntakeReviewer } from '../server/intake-review.mjs';
import { readBundleText } from '../server/bundle.mjs';

let passed = 0; let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS: ' + name); } else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 700) : '')); }
}
execFileSync('python3', ['build.py'], { stdio: 'ignore' });

// ===== the rules of the review, without a database =====
const base = { verdict: 'ready', safety: 'ok', domain_fit: true, author_details: false, instruction_ok: true, spec_complete: true, answers_exposed: false, judgment: true,
  metadata_ok: true, originality_concern: false, expert_level: 5, real_world: 4, issues: [], feedback: 'Fine.' };
check('a review that meets every rule stays ready', normalizeIntake(base).verdict === 'ready');
check('"ready" with a stated tolerance in the instruction becomes changes (the rules decide, not the model)', normalizeIntake({ ...base, instruction_ok: false }).verdict === 'changes');
check('...and so does visible author detail, an exposed answer, missing judgment or thin metadata',
  ['author_details', 'answers_exposed'].every((k) => normalizeIntake({ ...base, [k]: true }).verdict === 'changes') &&
  ['judgment', 'metadata_ok', 'domain_fit'].every((k) => normalizeIntake({ ...base, [k]: false }).verdict === 'changes'));
check('expert level 3 is not enough', normalizeIntake({ ...base, expert_level: 3 }).verdict === 'changes');
check('an unsafe task is rejected whatever the model says', normalizeIntake({ ...base, safety: 'unsafe' }).verdict === 'reject');
check('a safe task in the domains that the model rejects is returned instead: Cupel rejects', normalizeIntake({ ...base, verdict: 'reject', spec_complete: false }).verdict === 'changes');
check('the review keeps a fixed shape (checks summarised for the panel)', JSON.stringify(Object.keys(normalizeIntake(base).checks)) ===
  JSON.stringify(['safety', 'domain_fit', 'author_details', 'instruction_ok', 'spec_complete', 'answers_exposed', 'judgment', 'metadata_ok', 'originality_concern', 'expert_level', 'real_world']));
const SAMPLE = readFileSync('dist/netlify/intake-sample-task.zip');
const seen = readBundleText(SAMPLE, 200000, { visibleOnly: true });
const prompt = intakePrompt({ code: 'TI-9', version: 1, domain: 'Astrophysics', summary: { tier: 'T1', field: 'astronomy' }, probe: { model: 'gpt-6.3-astra', effort: 'xhigh', budget_minutes: 240, passes: 1, trials: 8 },
  rule: { domains: ['Scientific computing', 'Astronomy', 'Astrophysics', 'Physics'] }, checks: [], declarations: { ai_used: false } }, seen);
check('DeepSeek is given only what the agent sees: no tests/, solution/ or authoring/ file, nor their contents', seen.files.every((f) => !/^(tests|solution|authoring)\//.test(f.path)) &&
  !/<file path="(tests|solution|authoring)\//.test(prompt) && !prompt.includes('Offline verifier.  Reads /app/results.json') && !prompt.includes('Implementation 1 (the one shipped in solution/)') &&
  !prompt.includes('Second implementation: builds tests/reference.json') && seen.withheld.tests > 0 && seen.withheld.solution > 0 && seen.withheld.authoring > 0, seen.withheld);
check('...and its prompt names the domains, the tier and the probe\'s figures', /Astrophysics, Physics/.test(prompt) && /Tier: T1/.test(prompt) && /1 passes in 8 trials/.test(prompt) && /instruction\.md/.test(prompt));

// a reviewer through a fake endpoint: the tool call is read, the cost estimated
let lastBody = null;
const viaFetch = makeIntakeReviewer({ deepseekKey: 'test-key', fetchImpl: async (url, opt) => { lastBody = JSON.parse(opt.body);
  return { ok: true, json: async () => ({ model: 'deepseek-v4-pro', usage: { input_tokens: 50000, output_tokens: 3000 }, content: [{ type: 'tool_use', name: 'record_intake_review', input: base }] }) }; } });
const vr = await viaFetch.review({ code: 'TI-9', version: 1, rule: {}, summary: {}, probe: {} }, SAMPLE);
check('the reviewer calls DeepSeek\'s Anthropic-format endpoint with the tool offered (auto), and records tokens and cost', lastBody.model === 'deepseek-v4-pro' && lastBody.tool_choice.type === 'auto' &&
  lastBody.tools[0].name === 'record_intake_review' && vr.review.verdict === 'ready' && vr.run.input_tokens === 50000 && vr.run.cost_cents > 0, vr.run);
const viaText = makeIntakeReviewer({ deepseekKey: 'k', fetchImpl: async () => ({ ok: true, json: async () => ({ model: 'deepseek-v4-pro', usage: {}, content: [{ type: 'text', text: 'Here: ```json\n' + JSON.stringify({ ...base, judgment: false }) + '\n```' }] }) }) });
check('a review given as JSON text instead of a tool call is read too (and the rules still apply)', (await viaText.review({ rule: {}, summary: {}, probe: {} }, SAMPLE)).review.verdict === 'changes');
const viaError = makeIntakeReviewer({ deepseekKey: 'k', fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid key' } }) }) });
let err = null; try { await viaError.review({ rule: {}, summary: {}, probe: {} }, SAMPLE); } catch (e) { err = e; }
check('an API error is thrown with what it cost so far', err && / 401/.test(err.message) && err.run && err.run.cost_cents === 0, err && err.message);

// ===== the pipeline through the API and the database =====
const DB = 'cupel_v299_test';
const psql = (args) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
psql(['-d', 'postgres', '-c', `drop database if exists ${DB}`, '-c', `create database ${DB}`]);
for (const f of readdirSync('netlify/database/migrations').sort()) psql(['-d', DB, '-f', `netlify/database/migrations/${f}`]);
const sql = (q) => psql(['-d', DB, '-Atc', q]).trim();

const fake = { configured: true, model: 'stand-in-deepseek', seen: [], fail: 0,
  async review(t, buf) {
    const b = readBundleText(buf, 200000, { visibleOnly: true });
    this.seen.push(b.files.map((f) => f.path));
    if (this.fail > 0) { this.fail--; const e = new Error('the DeepSeek review: the API answered 503: busy'); e.run = { model: 'stand-in-deepseek', input_tokens: 100, output_tokens: 0, cost_cents: 1, ms: 5 }; throw e; }
    const ins = (b.files.find((f) => f.path === 'instruction.md') || {}).text || '';
    const unsafe = /UNSAFE/.test(ins); const changes = /CHANGES/.test(ins);
    const review = normalizeIntake({ ...base, verdict: unsafe ? 'reject' : changes ? 'changes' : 'ready', safety: unsafe ? 'unsafe' : 'ok', instruction_ok: !changes,
      feedback: changes ? 'instruction.md states a tolerance: keep the limits in tests/.' : unsafe ? 'Outside the safety limits.' : 'Clear and complete.', issues: changes ? ['Remove the tolerance.'] : [],
      notes: 'notes for Cupel only' });
    return { review: { ...review, model: 'stand-in-deepseek', provider: 'deepseek' }, run: { model: 'stand-in-deepseek', input_tokens: 900, output_tokens: 90, cost_cents: 3, ms: 9 } };
  } };
const mkApi = (reviewer) => createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: null, mailer: null, intakeReviewer: reviewer, config: { adminEmails: ['admin@cupel.test'] }, log: { error() {}, warn() {} } });
const api = mkApi(fake); const bare = mkApi(null);
const U = (n, email, name) => ({ sub: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, email, user_metadata: { full_name: name } });
const admin = U(1, 'admin@cupel.test', 'Peter Owner'); const c1 = U(2, 'c1@cupel.test', 'Amina Contributor'); const c2 = U(3, 'c2@cupel.test', 'Brian Contributor');
const call = async (user, method, path, body, a = api) => a.handle({ method, path, user, rawBody: body === undefined ? '' : JSON.stringify(body) });
const ok = (x) => x.status === 200;
for (const u of [admin, c1, c2]) await call(u, 'GET', '/me');

const TPL = readFileSync('dist/netlify/intake-bundle-template.zip');
const tplFiles = readZip(TPL).filter((e) => !e.dir).map((e) => ({ path: e.path.replace(/^intake-task\//, ''), data: readEntry(TPL, e, 5e6) }));
const probe = JSON.stringify({ model: 'gpt-6.3-astra', effort: 'xhigh', budget_minutes: 240, harness: 'harbor', run_date: '2026-12-20',
  trials: ['fail', 'fail', 'pass', 'fail', 'fail', 'fail', 'fail', 'fail'].map((o, k) => ({ outcome: o, minutes: 240, log: 'authoring/evidence/probe/trial-' + (k + 1) + '.log' })) });
const zipWith = (insExtra) => makeZip([...tplFiles.filter((f) => f.path !== PROBE_PATH).map((f) => (f.path === 'instruction.md' ? { ...f, data: Buffer.from(f.data.toString() + '\n' + insExtra + '\n') } : f)),
  { path: PROBE_PATH, data: Buffer.from(probe) }, ...Array.from({ length: 8 }, (_, k) => ({ path: 'authoring/evidence/probe/trial-' + (k + 1) + '.log', data: Buffer.from('trial ' + (k + 1)) }))]
  .map((f) => ({ path: 'task/' + f.path, data: f.data })));
const DECL = { original: true, unpublished: true, no_confidential: true, no_author: true, sale: true, safe: true, ai_used: false };
const send = (user, zip, extra = {}, a = api) => call(user, 'POST', '/intake/tasks', { data_b64: zip.toString('base64'), declarations: DECL, domain: 'Physics', ...extra }, a);
const mine = async (u, id) => (await call(u, 'GET', '/intake/mine')).body.tasks.find((t) => t.id === id);
const inbox = async (id) => (await call(admin, 'GET', '/admin/intake')).body.tasks.find((t) => t.id === id);

let r = await send(c1, zipWith('Task one: a clean task.'));
const t1 = r.body;
check('a submission is queued for DeepSeek\'s check at once', ok(r) && t1.status === 'submitted' && t1.ai.status === 'queued' && !t1.ai.verdict, r.body.ai);
r = await call(admin, 'GET', '/admin/intake');
check('the inbox says DeepSeek is connected and on, with this month\'s spending and one task waiting', ok(r) && r.body.ai.configured === true && r.body.ai.on === true && r.body.ai.waiting === 1 &&
  r.body.ai.spent_month_cents === 0 && r.body.ai.cap_cents === 5000 && r.body.ai.model === 'stand-in-deepseek', r.body.ai);
let q = await api.runIntakeQueue();
check('the queue reviews it: ready, so it goes to Cupel\'s review', q.ok && q.done.length === 1 && q.done[0].verdict === 'ready' && q.done[0].applied === 'in_review', q);
let m = await mine(c1, t1.id);
check('the contributor sees In review, DeepSeek\'s verdict and notes, but not Cupel\'s notes or the cost', m.status === 'in_review' && m.ai.status === 'done' && m.ai.verdict === 'ready' &&
  m.ai.applied === 'in_review' && m.ai.feedback === 'Clear and complete.' && !('review' in m.ai) && !('cost_cents' in m.ai) && !JSON.stringify(m).includes('notes for Cupel only'), m.ai);
let a1 = await inbox(t1.id);
check('Cupel sees the whole review and its cost', a1.ai.review.notes === 'notes for Cupel only' && a1.ai.cost_cents === 3 && a1.ai.review.checks.instruction_ok === true, a1.ai);
check('the check is in the audit log and its run is recorded', sql(`select count(*) from app.audit_log where action = 'intake.ai_review'`) === '1' && sql('select sum(cost_cents) from app.intake_ai_runs') === '3');
check('DeepSeek was given only what the agent sees', fake.seen.length === 1 && fake.seen[0].includes('instruction.md') && fake.seen[0].includes('task.toml') && fake.seen[0].includes('README.md') &&
  fake.seen[0].every((p) => !/^(tests|solution|authoring)\//.test(p)), fake.seen[0]);
q = await api.runIntakeQueue();
check('a second run finds nothing to do', q.ok && q.done.length === 0, q);

// changes: returned with the notes; a new version is checked again
r = await send(c1, zipWith('Task two. CHANGES: the result must be within a tolerance of 1 percent.'));
const t2 = r.body;
q = await api.runIntakeQueue();
m = await mine(c1, t2.id);
check('a task with problems is returned with DeepSeek\'s notes', m.status === 'returned' && m.ai.applied === 'returned' && m.ai.verdict === 'changes' &&
  /^DeepSeek's review: instruction\.md states a tolerance/.test(m.admin_note) && m.ai.issues[0] === 'Remove the tolerance.', m);
r = await send(c1, zipWith('Task two, fixed: every output is named and scored, no limits stated.'), { task_id: t2.id });
check('its new version is queued again, the old review forgotten', ok(r) && r.body.version === 2 && r.body.status === 'submitted' && r.body.ai.status === 'queued' && !r.body.ai.verdict && r.body.ai.applied === null, r.body.ai);
q = await api.runIntakeQueue();
m = await mine(c1, t2.id);
check('...and passes this time', m.status === 'in_review' && m.ai.verdict === 'ready' && m.ai.version === 2, m.ai);

// unsafe: rejected; Cupel overrules it
r = await send(c2, zipWith('Task three. UNSAFE content.'));
const t3 = r.body;
q = await api.runIntakeQueue();
m = await mine(c2, t3.id);
check('an unsafe task is rejected with the reason', m.status === 'rejected' && m.ai.applied === 'rejected' && /^DeepSeek's review: Outside the safety limits/.test(m.admin_note), m);
r = await call(c2, 'POST', '/admin/intake/' + t3.id + '/reopen');
check('a contributor cannot overrule the check', r.status === 403, r.status);
r = await call(admin, 'POST', '/admin/intake/' + t3.id + '/reopen');
check('Cupel puts a task DeepSeek rejected back in its review', ok(r) && r.body.status === 'in_review' && r.body.ai.applied === null && r.body.admin_note === '', r.body);
check('...in the audit log', sql(`select count(*) from app.audit_log where action = 'intake.reopen'`) === '1');
r = await call(admin, 'POST', '/admin/intake/' + t1.id + '/reopen');
check('only a task DeepSeek returned or rejected can be reopened', r.status === 400 && /DeepSeek returned or rejected/.test(r.body.error), r.body);

// Cupel runs the check again: what DeepSeek did is undone first
r = await call(admin, 'POST', '/admin/intake/' + t1.id + '/ai-rerun');
check('running the check again takes a passed task back to the queue', ok(r) && r.body.status === 'submitted' && r.body.ai.status === 'queued', r.body);
q = await api.runIntakeQueue();
check('...and it passes again', (await mine(c1, t1.id)).status === 'in_review', q);
r = await call(c1, 'POST', '/admin/intake/' + t1.id + '/ai-rerun');
check('a contributor cannot run it again', r.status === 403, r.status);
r = await call(admin, 'POST', '/admin/intake/' + t1.id + '/decide', { decision: 'accept' });
r = await call(admin, 'POST', '/admin/intake/' + t1.id + '/ai-rerun');
check('an accepted task keeps its review', r.status === 400 && /accepted/.test(r.body.error), r.body);

// failures: retried, then the task waits for Cupel
r = await send(c2, zipWith('Task four: the API is busy.'));
const t4 = r.body; fake.fail = 1;
q = await api.runIntakeQueue();
let row = sql(`select ai_status || ' ' || ai_attempts || ' ' || (ai_error is not null) from app.intake_tasks where id = '${t4.id}'`);
check('a failed call is kept for another try, with its error and cost', q.done[0].error && row === 'queued 1 true' && sql(`select count(*) from app.intake_ai_runs where task_id = '${t4.id}' and error is not null`) === '1', [q, row]);
q = await api.runIntakeQueue();
check('...not tried again in the same minutes (the next sweep does it)', q.done.length === 0 && sql(`select ai_attempts from app.intake_tasks where id = '${t4.id}'`) === '1', q);
const later = () => sql(`update app.intake_tasks set ai_claimed_at = now() - interval '5 minutes' where id = '${t4.id}'`);
fake.fail = 5;
later(); await api.runIntakeQueue(); later(); await api.runIntakeQueue();
row = sql(`select status || ' ' || ai_status || ' ' || ai_attempts from app.intake_tasks where id = '${t4.id}'`);
check('after three failed tries the task waits for Cupel, as before', row === 'submitted failed 3', row);
a1 = await inbox(t4.id);
check('Cupel sees that the check did not run, and why', a1.ai.status === 'failed' && /503/.test(a1.ai.error), a1.ai);
fake.fail = 0;
r = await call(admin, 'POST', '/admin/intake/' + t4.id + '/ai-rerun');
q = await api.runIntakeQueue();
check('...and can run it again', (await mine(c2, t4.id)).status === 'in_review', q);

// the switch, the cap and an unconnected DeepSeek
r = await call(admin, 'PATCH', '/admin/intake/settings', { ai_on: false });
check('the check can be switched off', ok(r) && r.body.ai_review === false, r.body);
r = await send(c2, zipWith('Task five: arrives while the check is off.'));
check('a task submitted while it is off is not queued', ok(r) && r.body.ai.status === 'off', r.body.ai);
q = await api.runIntakeQueue();
check('...and the queue waits', q.done.length === 1 && q.done[0].wait === 'off', q);
r = await call(admin, 'PATCH', '/admin/intake/settings', { ai_on: true, ai_cap_cents: 0 });
q = await api.runIntakeQueue();
check('with the monthly cap spent the queue waits too', q.done.length === 1 && q.done[0].wait === 'budget', q);
r = await call(admin, 'PATCH', '/admin/intake/settings', { ai_cap_cents: 5000 });
r = await call(c1, 'GET', '/intake/mine', undefined, bare);
check('where DeepSeek is not connected, nothing shows as being checked', ok(r) && r.body.tasks.every((t) => t.ai.status !== 'queued' && t.ai.status !== 'running'), r.body.tasks.map((t) => t.ai.status));
q = await bare.runIntakeQueue();
check('...and its queue says why', q.ok === false && /not connected/.test(q.reason), q);
r = await send(c1, zipWith('Task six: withdrawn before its check.'));
const t6 = r.body;
await call(c1, 'POST', '/intake/tasks/' + t6.id + '/withdraw');
q = await api.runIntakeQueue();
check('a task withdrawn before its check is not reviewed', q.done.every((x) => x.task !== t6.code) && sql(`select ai_status from app.intake_tasks where id = '${t6.id}'`) === 'queued', q);
let direct = null;
try { sql(`set role authenticated; select count(*) from app.intake_ai_runs`); } catch (e) { direct = String(e.stderr || e.message); }
check('signed-in users cannot read the review runs directly', direct && /permission denied/.test(direct), direct);

console.log(failed ? `${failed} FAILED, ${passed} passed` : `ALL 2.9.9 TESTS PASSED (${passed})`);
process.exit(failed ? 1 : 0);
