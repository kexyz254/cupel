// Cupel 2.9: frontier agent-task bundles. Part 1 checks the bundle reader (the TOML reader, the layout checks, what the reviewer reads)
// and the review client against a stubbed HTTP layer. Part 2 runs the API against a fresh local database with a stand-in reviewer:
// uploads, the review queue and its monthly cap, downloads, agent trials and the trial rule, decisions, the catalog, sales and the
// author's 60% share, and who may see what.
// Run: node test/v29_test.mjs
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { connect } from './lib/pgwire.mjs';
import { makeZip } from './lib/zipw.mjs';
import { createApi } from '../server/api.mjs';
import { makeDb } from '../server/db.mjs';
import { parseToml, TomlError, bundleChecks, readBundleText } from '../server/bundle.mjs';
import { makeFrontier, normalizeReview, costCents } from '../server/frontier.mjs';

let passed = 0; let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS: ' + name); } else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 700) : '')); }
}

// the bundle template that ships with the site (app/frontier_template.json: path -> text)
const TPLJ = JSON.parse(readFileSync('app/frontier_template.json', 'utf8'));
const tplFiles = Object.keys(TPLJ).sort().map((path) => ({ path, data: Buffer.from(TPLJ[path], 'utf8') }));
const zipOf = (files, top = 'my-task/') => makeZip(files.map((f) => ({ path: top + f.path, data: f.data })));
const without = (path) => tplFiles.filter((f) => f.path !== path);
const replace = (path, data) => tplFiles.map((f) => (f.path === path ? { path, data } : f));
const good = zipOf(tplFiles);

// ===== part 1: the TOML reader =====
const t1 = parseToml(`# a comment
schema_version = "1.4"
artifacts = ["/app/work/a.py", '/app/work/b.py']

[task]
name = "x/y"   # trailing comment
authors = [{ name = "A. B", email = "a@b.test" }]
keywords = [
  "one",
  "two",
]

[metadata]
expert_time_estimate_hours = 40
difficulty_explanation = """
Line one with a "quote".
Line two \\
  continues."""
lit = '''raw \\n stays'''

[verifier]
timeout_sec = 3600.0
environment_mode = "separate"

[verifier.environment]
network_mode = "no-network"
gpus = 0
`);
check('the TOML reader handles tables, dotted tables, arrays over lines, inline tables, comments and all string kinds',
  t1.schema_version === '1.4' && t1.artifacts.length === 2 && t1.task.name === 'x/y' && t1.task.authors[0].email === 'a@b.test' && t1.task.keywords.join() === 'one,two' &&
  t1.metadata.expert_time_estimate_hours === 40 && t1.metadata.difficulty_explanation === 'Line one with a "quote".\nLine two continues.' && t1.metadata.lit === 'raw \\n stays' &&
  t1.verifier.timeout_sec === 3600 && t1.verifier.environment.network_mode === 'no-network' && t1.verifier.environment_mode === 'separate', t1);
let te = null; try { parseToml('a = 1\na = 2\n'); } catch (e) { te = e; }
check('a duplicate key is an error that names the line', te instanceof TomlError && /line 2/.test(te.message) && /duplicate/.test(te.message), te && te.message);
te = null; try { parseToml('name = "unterminated\n'); } catch (e) { te = e; }
check('an unterminated string is an error', te instanceof TomlError, te && te.message);

// ===== part 1b: the layout checks =====
let r = bundleChecks(good);
check('the bundle template passes the layout checks with no notes, and its top folder is recognised', r.ok && r.hard.length === 0 && r.flags.length === 0 && r.root === 'my-task/', r);
check('the checks read task.toml into the task\'s summary', r.meta && r.meta.name === 'cupel-template/exact-ledger-sum' && r.meta.expert_hours === 8 && r.meta.verifier_separate === true &&
  r.meta.verifier_network === 'no-network' && r.meta.artifacts[0] === '/app/work/solve.py' && r.meta.instruction.includes('/app/work/solve.py') && r.meta.difficulty_explanation.length > 300, r.meta);
check('a zip without a top folder works too', bundleChecks(zipOf(tplFiles, '')).ok);
r = bundleChecks(zipOf(without('tests/test.sh')));
check('a missing required file is refused by name', !r.ok && r.hard.some((h) => h === 'Missing tests/test.sh.'), r.hard);
r = bundleChecks(zipOf([...tplFiles, { path: 'environment/.env', data: 'X=1' }]));
check('a secrets file is refused', !r.ok && r.hard.some((h) => /keys or passwords/.test(h)), r.hard);
r = bundleChecks(zipOf([...tplFiles, { path: 'authoring/notes.md', data: 'key: sk-ant-api03-' + 'a'.repeat(40) }]));
check('an API key pasted into a text file is refused', !r.ok && r.hard.some((h) => /API key/.test(h) && /authoring\/notes\.md/.test(h)), r.hard);
r = bundleChecks(zipOf([...tplFiles, { path: 'environment/tool.exe', data: 'MZ' }]));
check('a compiled program is refused', !r.ok && r.hard.some((h) => /compiled programs/.test(h)), r.hard);
r = bundleChecks(makeZip([...tplFiles.map((f) => ({ path: f.path, data: f.data })), { path: '../evil.sh', data: 'x' }]));
check('an unsafe path is refused', !r.ok && r.hard.some((h) => /Unsafe paths/.test(h)), r.hard);
r = bundleChecks(zipOf(replace('environment/Dockerfile', 'FROM python:3.12.14-slim\nCOPY tests/ /app/tests/\n')));
check('an agent container that copies tests/ is refused', !r.ok && r.hard.some((h) => /copies tests\/ or solution\//.test(h)), r.hard);
r = bundleChecks(zipOf([...without('tests/test.sh').filter((f) => f.path !== 'tests/verify.py'), { path: 'tests/test.sh', data: '#!/bin/sh\necho done\n' }]));
check('a verifier that never writes reward.txt is refused', !r.ok && r.hard.some((h) => /reward\.txt/.test(h)), r.hard);
const toml = TPLJ['task.toml'];
r = bundleChecks(zipOf(replace('task.toml', toml.replace(/difficulty_explanation = """[\s\S]*?"""/, 'difficulty_explanation = "short"'))));
check('a short difficulty explanation is refused', !r.ok && r.hard.some((h) => /difficulty_explanation/.test(h)), r.hard);
r = bundleChecks(zipOf(replace('task.toml', toml.replace('[task]', '[task]\n[task]'))));
check('an unreadable task.toml is refused with its line', !r.ok && r.hard.some((h) => /task\.toml line \d+/.test(h)), r.hard);
r = bundleChecks(zipOf(replace('task.toml', toml.replace('environment_mode = "separate"', 'environment_mode = "shared"').replace('network_mode = "no-network"', 'network_mode = "public"'))));
check('a verifier sharing the agent\'s container is a note, not a refusal', r.ok && r.flags.some((f) => /separate environment/.test(f)), r);
r = bundleChecks(zipOf([...tplFiles.filter((f) => !f.path.startsWith('authoring/')), { path: 'environment/data/golden_answers.json', data: '[]' }]));
check('missing evidence and answer-like files in the agent\'s container are notes', r.ok && r.flags.some((f) => /No authoring\//.test(f)) && r.flags.some((f) => /suggest answers/.test(f)), r.flags);
r = bundleChecks(Buffer.from('not a zip at all, just text that is long enough'));
check('a file that is not a zip is refused', !r.ok && /not a zip/.test(r.hard[0]), r.hard);
const rt = readBundleText(good);
check('the reviewer reads instruction.md, task.toml and README.md first, then the contract and the verifier', rt.files[0].path === 'instruction.md' && rt.files[1].path === 'task.toml' && rt.files[2].path === 'README.md' &&
  rt.files.some((f) => f.path === 'tests/verify.py') && rt.files.some((f) => f.path === 'environment/docs/contract.md'), rt.files.map((f) => f.path));
const small = readBundleText(good, 3000);
check('the reading budget is respected and the rest is listed as not read', small.files.reduce((a, f) => a + f.text.length, 0) <= 3000 && small.skipped.length > 5, small.skipped.length);

// ===== part 1c: the review client =====
const READY = { verdict: 'ready', safety: 'ok', spec_complete: true, verifier_sound: true, isolation_ok: true, solution_credible: true, evidence_ok: true, originality_concern: false,
  expert_level: 5, real_world: 4, issues: [], feedback: 'Solid.', reviewer_notes: 'only for Cupel', claimed_trials: 'none' };
check('the rules decide "ready", not the model: a weak point turns ready into changes', normalizeReview({ ...READY, evidence_ok: false }).verdict === 'changes' &&
  normalizeReview({ ...READY, expert_level: 3 }).verdict === 'changes' && normalizeReview({ ...READY, originality_concern: true }).verdict === 'changes' && normalizeReview(READY).verdict === 'ready');
check('unsafe always means reject', normalizeReview({ ...READY, safety: 'unsafe' }).verdict === 'reject');
check('cost is worked out per model, unknown models priced as the most expensive', costCents('claude-opus-5-5', { input_tokens: 1e6, output_tokens: 1e5 }) === 600 &&
  costCents('claude-fable-5-2', { input_tokens: 1e6 }) === 800 && costCents('mystery-model', { output_tokens: 1e6 }) === 4000);
let sent = []; let mode = 'ok';
const stub = async (url, opts) => {
  const body = JSON.parse(opts.body); sent.push(body);
  if (mode === 'nothink' && body.thinking) return { ok: false, status: 400, json: async () => ({ error: { type: 'invalid_request_error', message: 'thinking: adaptive is not supported on this model' } }) };
  if (mode === 'down') return { ok: false, status: 529, json: async () => ({ error: { type: 'overloaded_error', message: 'Overloaded' } }) };
  if (mode === 'refuse') return { ok: true, status: 200, json: async () => ({ model: body.model, stop_reason: 'refusal', content: [], usage: { input_tokens: 1000, output_tokens: 10 } }) };
  if (mode === 'prose') return { ok: true, status: 200, json: async () => ({ model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: 'I think it is fine.' }], usage: { input_tokens: 100000, output_tokens: 1000 } }) };
  return { ok: true, status: 200, json: async () => ({ model: body.model, stop_reason: 'tool_use', usage: { input_tokens: 200000, output_tokens: 20000 },
    content: [{ type: 'thinking', thinking: '...' }, { type: 'tool_use', id: 'tu1', name: 'record_review', input: READY }] }) };
};
const fr = makeFrontier({ apiKey: 'k', fetchImpl: stub });
const task = { code: 'FT-0001', version: 1, domain: 'astronomy', title: 'T', meta: { expert_hours: 40 }, checks: [], declarations: { ai_used: false } };
let rv = await fr.review(task, good);
check('the review sends the bundle to the strong model with adaptive thinking and the record_review tool, and returns the review with its cost',
  rv.review.verdict === 'ready' && rv.review.reviewer_notes === 'only for Cupel' && rv.run.cost_cents === costCents('claude-opus-5-5', { input_tokens: 200000, output_tokens: 20000 }) &&
  sent[0].model === 'claude-opus-5-5' && sent[0].thinking.type === 'adaptive' && sent[0].tools[0].name === 'record_review' && sent[0].messages[0].content.includes('<file path="instruction.md"'), [rv, Object.keys(sent[0])]);
check('the prompt names the brief-less origin, the declared AI use and the layout notes', sent[0].messages[0].content.includes('own idea') && sent[0].messages[0].content.includes('AI tools used to build the bundle: no'));
sent = []; mode = 'nothink'; rv = await fr.review(task, good);
check('a model that refuses adaptive thinking is asked again without it, and not asked with it again', rv.review.verdict === 'ready' && sent.length === 2 && !sent[1].thinking);
sent = []; rv = await fr.review(task, good);
check('...remembered for the next review', sent.length === 1 && !sent[0].thinking);
mode = 'refuse'; rv = await makeFrontier({ apiKey: 'k', fetchImpl: stub }).review(task, good);
check('a refusal by the reviewing model is a rejection on safety grounds', rv.review.verdict === 'reject' && rv.review.safety === 'unsafe');
mode = 'prose'; let err = null; try { await makeFrontier({ apiKey: 'k', fetchImpl: stub }).review(task, good); } catch (e) { err = e; }
check('a review that never records a result fails, carrying what the two calls cost', err && /did not record/.test(err.message) && err.run && err.run.cost_cents === 2 * costCents('claude-opus-5-5', { input_tokens: 100000, output_tokens: 1000 }), err && err.run);
mode = 'down'; err = null; try { await makeFrontier({ apiKey: 'k', fetchImpl: stub }).review(task, good); } catch (e) { err = e; }
check('an API failure is reported with its status', err && / 529 /.test(err.message) && err.run, err && err.message);
mode = 'ok';

// ===== part 2: the API =====
const DB = 'cupel_v29_test';
const psql = (args) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
psql(['-d', 'postgres', '-c', `drop database if exists ${DB}`, '-c', `create database ${DB}`]);
execFileSync('python3', ['build.py'], { stdio: 'ignore' });
for (const f of readdirSync('netlify/database/migrations').sort()) psql(['-d', DB, '-f', `netlify/database/migrations/${f}`]);
const sql = (q) => psql(['-d', DB, '-Atc', q]).trim();
const quiet = { error() {}, warn() {} };

// a stand-in reviewer: the verdict comes from the task's title (so each test task can ask for its own outcome)
let reviewCalls = 0;
const fakeFrontier = {
  configured: true, reviewModel: 'claude-opus-5-5',
  async ping(model) { return { ok: true, model, ms: 5 }; },
  async review(t, buf) {
    reviewCalls++;
    if (!bundleChecks(buf).ok) throw new Error('the stand-in got a broken bundle');
    if (/FAIL/.test(t.title)) { const e = new Error('the review: the API answered 529 (overloaded_error)'); e.run = { model: 'claude-opus-5-5', input_tokens: 10, output_tokens: 0, cost_cents: 3, ms: 5 }; throw e; }
    const v = /UNSAFE/.test(t.title) ? { ...READY, safety: 'unsafe' } : /CHANGES/.test(t.title) ? { ...READY, spec_complete: false, feedback: 'State the output format exactly.' } : READY;
    return { review: { ...normalizeReview(v), model: 'claude-opus-5-5', files_read: 18, files_not_read: 0 }, run: { model: 'claude-opus-5-5', input_tokens: 90000, output_tokens: 9000, cost_cents: 54, ms: 1000 } };
  },
};
const api = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: null, mailer: null, frontier: fakeFrontier, config: { adminEmails: ['admin@cupel.test'] }, log: quiet });
const U = (n, email, name) => ({ sub: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, email, user_metadata: { full_name: name } });
const admin = U(1, 'admin@cupel.test', 'Peter Owner'); const a1 = U(2, 'a1@cupel.test', 'Amina Author'); const a2 = U(3, 'a2@cupel.test', 'Brian Author');
const call = async (user, method, path, body) => api.handle({ method, path, user, rawBody: body === undefined ? '' : JSON.stringify(body) });
const ok = (x) => x.status === 200;
for (const u of [admin, a1, a2]) await call(u, 'GET', '/me');
const DECL = { original: true, unpublished: true, no_confidential: true, rights: true, safe: true, ai_used: false };
const upload = (user, title, extra = {}) => call(user, 'POST', '/frontier/bundles', { file_name: 'task.zip', data_b64: good.toString('base64'), domain: 'astronomy', title, declarations: DECL, ...extra });

r = await call(null, 'GET', '/frontier/briefs');
check('anyone can read the 36 briefs, three in each of the twelve domains, with no hidden fields', ok(r) && r.body.briefs.length === 36 && Object.keys(r.body.domains).length === 12 &&
  r.body.briefs.every((b) => b.code && b.problem && b.shape && b.answer && b.why_hard && b.limits), r.body.briefs && r.body.briefs.length);
const brief = r.body.briefs.find((b) => b.domain === 'astronomy');
r = await call(null, 'GET', '/frontier/stats');
check('the public counts start empty and name the solver and the trials needed', ok(r) && r.body.accepted === 0 && r.body.briefs === 36 && r.body.solver === 'claude-fable-5-2' && r.body.attempts === 3, r.body);
r = await call(null, 'GET', '/frontier/mine');
check('your own tasks need a sign-in', r.status === 401);

r = await upload(a1, 'No declarations', { declarations: { ...DECL, rights: false } });
check('a bundle needs every declaration', r.status === 400 && /declaration/.test(r.body.error), r.body);
r = await call(a1, 'POST', '/frontier/bundles', { file_name: 'task.zip', data_b64: zipOf(without('solution/solve.sh')).toString('base64'), domain: 'astronomy', declarations: DECL });
check('a bundle with a layout problem is refused before anything is stored, with the full list', r.status === 400 && r.body.checks && r.body.checks.hard.includes('Missing solution/solve.sh.') && sql('select count(*) from app.frontier_tasks') === '0', r.body);
r = await upload(a1, 'Astro linkage', { brief_id: brief.id, file_name: 'notzip.tar' });
check('only a .zip is accepted', r.status === 400 && /\.zip/.test(r.body.error));
r = await upload(a1, '', { brief_id: brief.id });
const t1id = r.body.id;
check('a good bundle becomes a queued task with its code, the title from task.toml, the brief, and the bundle\'s hash', ok(r) && r.body.status === 'queued' && /^FT-\d{4}$/.test(r.body.code) &&
  r.body.title === 'cupel-template/exact-ledger-sum' && r.body.brief.id === brief.id && r.body.bundle.files === 18 && r.body.bundle.sha256.length === 64 && r.body.meta.expert_hours === 8, r.body);
r = await upload(a1, 'Second CHANGES', { domain: 'physics', brief_id: brief.id });
check('a brief must be from the chosen domain', r.status === 400 && /not in this domain/.test(r.body.error), r.body);
r = await upload(a1, 'Second CHANGES', { domain: 'physics' });
const t2id = r.body.id;
r = await upload(a1, 'Third');
check('an author may have only two bundles waiting for review', r.status === 400 && /waiting for review/.test(r.body.error), r.body);

// downloads and privacy
r = await call(a1, 'GET', '/frontier/tasks/' + t1id + '/bundle');
check('the author downloads exactly the bundle they uploaded', ok(r) && Buffer.from(r.body.data_b64, 'base64').equals(good) && r.body.version === 1, r.status);
r = await call(a2, 'GET', '/frontier/tasks/' + t1id + '/bundle');
check('another expert cannot download it', r.status === 404, r.body);
r = await call(a2, 'GET', '/frontier/mine');
check('another expert does not see it', ok(r) && r.body.tasks.length === 0);
r = await call(a1, 'GET', '/admin/frontier');
check('only an administrator sees the admin view', r.status === 403, r.body);

// the review queue
r = await api.runFrontierQueue();
check('the queue reviews the waiting bundles: ready goes to agent trials, a weak point goes back with feedback', r.ok && r.done.length === 2 && reviewCalls === 2 &&
  sql(`select status from app.frontier_tasks where id = '${t1id}'`) === 'trials' && sql(`select status from app.frontier_tasks where id = '${t2id}'`) === 'needs_changes', r);
r = await call(a1, 'GET', '/frontier/mine');
const mine1 = r.body.tasks.find((t) => t.id === t1id); const mine2 = r.body.tasks.find((t) => t.id === t2id);
check('the author reads the review and its feedback, but never Cupel\'s own notes', mine1.review.verdict === 'ready' && !('reviewer_notes' in mine1.review) && mine2.review.feedback === 'State the output format exactly.', mine1.review);
check('each review\'s cost is recorded', sql("select sum(cost_cents) from app.frontier_runs") === '108');
r = await call(a1, 'POST', '/frontier/bundles', { file_name: 'v2.zip', data_b64: good.toString('base64'), domain: 'astronomy', declarations: DECL, task_id: t1id });
check('a new version cannot replace a task in trials', r.status === 400 && /sent back or found too easy/.test(r.body.error), r.body);
r = await call(a1, 'POST', '/frontier/bundles', { file_name: 'v2.zip', data_b64: zipOf(tplFiles, 'v2/').toString('base64'), domain: 'physics', title: 'Second fixed', declarations: DECL, task_id: t2id });
check('a task sent back takes a new version, which goes back in line', ok(r) && r.body.version === 2 && r.body.status === 'queued' && r.body.review === null && sql(`select count(*) from app.frontier_bundles where task_id = '${t2id}'`) === '2', r.body);
r = await call(a2, 'POST', '/frontier/bundles', { file_name: 'v3.zip', data_b64: good.toString('base64'), domain: 'physics', declarations: DECL, task_id: t2id });
check('nobody else can send a version of your task', r.status === 404, r.body);
const u1 = await upload(a2, 'UNSAFE idea'); const f1 = await upload(a2, 'FAIL often');
r = await api.runFrontierQueue();
check('an unsafe bundle is rejected; a failed review waits 20 minutes before it is tried again', sql(`select status from app.frontier_tasks where id = '${u1.body.id}'`) === 'rejected' &&
  sql(`select status, errors from app.frontier_tasks where id = '${f1.body.id}'`) === 'queued|1' && r.done.filter((x) => x.error).length === 1 &&
  sql(`select status from app.frontier_tasks where id = '${t2id}'`) === 'trials', r);
const later = () => sql(`update app.frontier_tasks set claimed_at = now() - interval '21 minutes' where id = '${f1.body.id}' returning 1`);
later(); await api.runFrontierQueue(); later(); await api.runFrontierQueue();
check('after three failed reviews the task waits for Cupel, and every failed call\'s cost still counts', sql(`select status from app.frontier_tasks where id = '${f1.body.id}'`) === 'stuck' &&
  sql(`select count(*), sum(cost_cents) from app.frontier_runs where task_id = '${f1.body.id}' and error is not null`) === '3|9');
// the monthly cap
r = await call(admin, 'PATCH', '/admin/frontier/settings', { test_cap_cents: 100 });
check('the owner changes the cap', ok(r) && r.body.test_cap_cents === 100, r.body);
const w1 = await upload(a2, 'Waits for the cap');
const before = reviewCalls; r = await api.runFrontierQueue();
check('when this month\'s spending reaches the cap, reviews wait', r.done.length === 1 && r.done[0].wait === 'budget' && reviewCalls === before && sql(`select status from app.frontier_tasks where id = '${w1.body.id}'`) === 'queued', r);
r = await call(a2, 'GET', '/frontier/mine');
check('the author is told reviews are paused', r.body.settings.reviews_paused === true);
await call(admin, 'PATCH', '/admin/frontier/settings', { test_cap_cents: 10000 });
await api.runFrontierQueue();
check('with room under the cap, the waiting bundle is reviewed', sql(`select status from app.frontier_tasks where id = '${w1.body.id}'`) === 'trials' && sql(`select status, version from app.frontier_tasks where id = '${t2id}'`) === 'trials|2');

// agent trials and the trial rule
r = await call(a1, 'POST', '/admin/frontier/' + t1id + '/trials', { model: 'claude-fable-5-2', fail: 3 });
check('only an administrator records trials', r.status === 403, r.body);
r = await call(admin, 'POST', '/admin/frontier/' + t1id + '/trials', { model: 'claude-fable-5-2', agent: 'terminus-2', fail: 2, refused: 1, cost_cents: 3000, minutes: 240 });
check('two failures and a refusal are not enough: refusals say nothing about difficulty', ok(r) && r.body.status === 'trials' && r.body.verdict.solver_fails === 2 && r.body.verdict.refused === 1 && r.body.trials.length === 3, r.body);
r = await call(admin, 'POST', '/admin/frontier/' + t1id + '/trials', { model: 'claude-fable-5-2', fail: 3, source: 'author' });
check('the author\'s own reported trials are shown but do not decide', ok(r) && r.body.status === 'trials', r.body.verdict);
r = await call(admin, 'POST', '/admin/frontier/' + t1id + '/trials', { model: 'claude-fable-5-2', agent: 'terminus-2', fail: 1, cost_cents: 1500 });
check('a third failed trial by the solver model makes the task frontier-hard', ok(r) && r.body.status === 'hard' && r.body.verdict.result === 'hard', r.body.verdict);
r = await call(admin, 'POST', '/admin/frontier/' + t1id + '/trials', { model: 'claude-opus-5-5', pass: 1 });
check('any passing trial makes it too easy', ok(r) && r.body.status === 'too_easy' && r.body.verdict.passed_by === 'claude-opus-5-5', r.body.verdict);
const passTrial = r.body.trials.find((x) => x.outcome === 'pass');
r = await call(admin, 'POST', '/admin/frontier/trials/' + passTrial.id + '/remove');
check('removing a mistaken trial works the status out again', ok(r) && r.body.status === 'hard', r.body.status);
check('Cupel\'s trial costs count toward the month\'s spending (the author\'s own do not)', sql('select app.frontier_spent_cents()') === String(Number(sql('select sum(cost_cents) from app.frontier_runs')) + 4500), sql('select app.frontier_spent_cents()'));
r = await call(admin, 'POST', '/admin/frontier/' + t1id + '/trials', { model: 'Bad Model!', fail: 1 });
check('a trial names a real model id', r.status === 400, r.body);
r = await call(a1, 'GET', '/frontier/mine');
const seen = r.body.tasks.find((t) => t.id === t1id);
check('the author sees the trials and the result, without Cupel\'s costs', seen.status === 'hard' && seen.trials.length === 7 && seen.trials.every((x) => !('cost_cents' in x)) && seen.verdict.result === 'hard', seen.trials[0]);

// decisions and the catalog
r = await call(admin, 'POST', '/admin/frontier/' + t2id + '/decide', { decision: 'accept' });
check('a task still in trials cannot be accepted', r.status === 400 && /frontier-hard/.test(r.body.error), r.body);
r = await call(admin, 'POST', '/admin/frontier/' + t2id + '/decide', { decision: 'return', note: 'too' });
check('returning a task needs a real note', r.status === 400, r.body);
r = await call(admin, 'POST', '/admin/frontier/' + t1id + '/decide', { decision: 'accept' });
check('a frontier-hard task is accepted into the catalog', ok(r) && r.body.status === 'accepted' && r.body.accepted_at, r.body.status);
r = await call(null, 'GET', '/frontier/stats');
check('the public counts show it by domain, and never a task', ok(r) && r.body.accepted === 1 && r.body.by_domain.astronomy === 1 && !JSON.stringify(r.body).includes('ledger'), r.body);
r = await call(a1, 'POST', '/frontier/tasks/' + t1id + '/withdraw');
check('an accepted task cannot be withdrawn', r.status === 400, r.body);

// sales and the author's share
r = await call(admin, 'POST', '/admin/frontier/sales', { buyer: 'Lab A', reference: 'PP-123', items: [{ task: 'FT-9999', price_cents: 150000 }] });
check('a sale names tasks that exist', r.status === 404 || r.status === 400, r.body);
const code1 = sql(`select code from app.frontier_tasks where id = '${t1id}'`); const code2 = sql(`select code from app.frontier_tasks where id = '${t2id}'`);
r = await call(admin, 'POST', '/admin/frontier/sales', { buyer: 'Lab A', items: [{ task: code2, price_cents: 150000 }] });
check('only a task in the catalog can be sold', r.status === 400 && /not in the catalog/.test(r.body.error), r.body);
r = await call(admin, 'POST', '/admin/frontier/sales', { buyer: 'Lab A', reference: 'PP-123', items: [{ task: code1, price_cents: 150000 }] });
check('a sale is recorded and the author\'s 60% becomes an available earning at once', ok(r) && r.body.total_cents === 150000 &&
  sql(`select amount_cents, status from app.task_earnings where worker_id = '${a1.sub}' and frontier_item_id is not null`) === '90000|available', r.body);
r = await call(admin, 'POST', '/admin/frontier/sales', { buyer: 'Lab B', items: [{ task: code1, price_cents: 500000, exclusive: true }] });
check('a task already sold cannot then be sold exclusively', r.status === 400 && /exclusively/.test(r.body.error), r.body);
r = await call(admin, 'POST', '/admin/frontier/sales', { buyer: 'Lab B', items: [{ task: code1.toLowerCase(), price_cents: 120000 }] });
check('it can be sold again non-exclusively (codes in any case)', ok(r) && sql(`select sum(amount_cents) from app.task_earnings where worker_id = '${a1.sub}'`) === '162000', r.body);
r = await call(a1, 'GET', '/frontier/mine');
check('the author sees the sales and what they earned', r.body.tasks.find((t) => t.id === t1id).sales === 2 && r.body.tasks.find((t) => t.id === t1id).earned_cents === 162000);
psql(['-d', DB, '-c', `insert into app.payout_details(user_id, paypal, preferred) values ('${a1.sub}', 'amina@example.com', 'paypal') on conflict do nothing`]);
r = await call(a1, 'POST', '/tasks/payouts', {});
check('the author\'s share is paid through an ordinary payout request', ok(r) && sql(`select amount_cents, method from app.task_payouts where worker_id = '${a1.sub}'`) === '162000|paypal', r.body);

// the admin view, settings and the audit log
r = await call(admin, 'GET', '/admin/frontier');
const at1 = r.body.tasks.find((t) => t.id === t1id);
check('the admin view has the author, Cupel\'s notes, costs, versions and sales', ok(r) && at1.author.email === 'a1@cupel.test' && at1.review.reviewer_notes === 'only for Cupel' &&
  at1.review_cost_cents === 54 && at1.versions.length === 1 && r.body.sales.length === 2 && r.body.configured === true && r.body.settings.author_pct === 60, at1);
r = await call(admin, 'PATCH', '/admin/frontier/settings', { solver: 'Not A Model' });
check('a model name is checked', r.status === 400, r.body);
r = await call(admin, 'POST', '/admin/frontier/ping');
check('the owner can test the reviewer and solver models', ok(r) && r.body.review.ok && r.body.solver.model === 'claude-fable-5-2', r.body);
check('every step is in the audit log', ['frontier.submit', 'frontier.review', 'frontier.trials', 'frontier.trial_removed', 'frontier.accept', 'frontier.sale', 'frontier.settings']
  .every((a) => Number(sql(`select count(*) from app.audit_log where action = '${a}'`)) >= 1));
r = await call(a2, 'POST', '/frontier/tasks/' + f1.body.id + '/withdraw');
check('an author withdraws a task that is not in the catalog', ok(r) && sql(`select status from app.frontier_tasks where id = '${f1.body.id}'`) === 'withdrawn');
r = await call(admin, 'POST', '/admin/frontier/' + u1.body.id + '/decide', { decision: 'review' });
check('Cupel can send a rejected bundle for a fresh review', ok(r) && r.body.status === 'queued' && r.body.review === null, r.body.status);
r = await call(a1, 'POST', '/frontier/bundles', { file_name: 'big.zip', data_b64: Buffer.alloc(4 * 1024 * 1024 + 10).toString('base64'), domain: 'ml', declarations: DECL });
check('a bundle over 4 MB is refused', r.status === 400 || r.status === 413, r.status);

let denied = '';
try { psql(['-d', DB, '-c', "set role authenticated; select count(*) from app.frontier_bundles"]); } catch (e) { denied = String(e.stderr || e.message); }
check('nobody reads bundles from the table directly: only through the checked functions', /permission denied/.test(denied), denied.slice(0, 200));
denied = '';
try { psql(['-d', DB, '-c', "set role anon; select app.admin_frontier()"]); } catch (e) { denied = String(e.stderr || e.message); }
check('a visitor cannot call Cupel\'s functions', /permission denied|administrator/.test(denied), denied.slice(0, 200));

console.log(failed ? `${failed} FAILED, ${passed} passed` : `ALL 2.9 TESTS PASSED (${passed})`);
process.exit(failed ? 1 : 0);
