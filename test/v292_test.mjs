// Cupel 2.9.2: DeepSeek's second review of frontier bundles, next to Claude's.
// Part 1 runs the real review client against a stubbed HTTP layer: what reaches DeepSeek (never tests/, solution/ or authoring/), the order
// of the calls, how the two verdicts combine, failures and costs. Part 2 runs the API and the queue against a fresh local database.
// Run: node test/v292_test.mjs
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { connect } from './lib/pgwire.mjs';
import { makeZip } from './lib/zipw.mjs';
import { createApi } from '../server/api.mjs';
import { makeDb } from '../server/db.mjs';
import { readBundleText, bundleChecks } from '../server/bundle.mjs';
import { makeFrontier, normalizeReview, normalizeSecond, combineReviews, costCents } from '../server/frontier.mjs';

let passed = 0; let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS: ' + name); } else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 700) : '')); }
}
const SECRET = 'HIDDEN-ANSWER-7731';
const TPLJ = JSON.parse(readFileSync('app/frontier_template.json', 'utf8'));
const files = Object.keys(TPLJ).sort().map((path) => ({ path, data: Buffer.from(TPLJ[path] + (/^(tests|solution|authoring)\//.test(path) ? '\n# ' + SECRET + '\n' : ''), 'utf8') }));
const bundle = makeZip(files.map((f) => ({ path: 'my-task/' + f.path, data: f.data })));
check('the test bundle is a valid bundle', bundleChecks(bundle).ok);

// ===== the reader =====
const vis = readBundleText(bundle, 200_000, { visibleOnly: true });
const visText = JSON.stringify(vis);
check('the agent-visible reading leaves out tests/, solution/ and authoring/: no text, no names', !visText.includes(SECRET) && !vis.files.some((f) => /^(tests|solution|authoring)\//.test(f.path)) &&
  !vis.manifest.some((m) => /^(tests|solution|authoring)\//.test(m.path)) && !/verify|solve\.sh|VALIDATION/.test(JSON.stringify(vis.manifest)), vis.manifest.map((m) => m.path));
check('it keeps what the agent sees and says how many files were held back per folder', vis.files.some((f) => f.path === 'instruction.md') && vis.files.some((f) => f.path === 'task.toml') &&
  vis.files.some((f) => f.path === 'README.md') && vis.files.some((f) => f.path.startsWith('environment/')) && vis.withheld.tests > 0 && vis.withheld.solution > 0 && vis.withheld.authoring > 0, vis.withheld);
check('the full reading (Claude\'s) still has every part', JSON.stringify(readBundleText(bundle)).includes(SECRET));

// ===== the rules =====
const C_READY = { verdict: 'ready', safety: 'ok', spec_complete: true, verifier_sound: true, isolation_ok: true, solution_credible: true, evidence_ok: true, originality_concern: false, expert_level: 5, real_world: 4, issues: [], feedback: 'Fine.', reviewer_notes: 'c-notes' };
const D_READY = { verdict: 'ready', safety: 'ok', spec_complete: true, answers_exposed: false, originality_concern: false, expert_level: 5, real_world: 4, issues: [], feedback: 'Clear.', notes: 'd-notes' };
check('DeepSeek\'s rules decide, not its word: answers in the agent\'s environment, a thin spec or a low level mean changes; unsafe means reject',
  normalizeSecond({ ...D_READY, answers_exposed: true }).verdict === 'changes' && normalizeSecond({ ...D_READY, spec_complete: false }).verdict === 'changes' &&
  normalizeSecond({ ...D_READY, expert_level: 3 }).verdict === 'changes' && normalizeSecond({ ...D_READY, safety: 'unsafe' }).verdict === 'reject' && normalizeSecond(D_READY).verdict === 'ready');
const cr = (c, d) => combineReviews(normalizeReview(c), { status: 'done', ...normalizeSecond(d) });
let r = cr(C_READY, D_READY);
check('both pass: ready, no objections', r.verdict === 'ready' && r.objections.length === 0 && r.feedback === 'Fine.', r);
r = cr(C_READY, { ...D_READY, verdict: 'changes', spec_complete: false, feedback: 'State the units.' });
check('DeepSeek objects: the bundle goes back with DeepSeek\'s notes and says Claude passed it', r.verdict === 'changes' && r.objections.join() === 'deepseek' && r.claude_verdict === 'ready' &&
  /DeepSeek \(read the instruction, task\.toml, README and environment\/ only\): State the units\./.test(r.feedback) && /Claude passed the bundle/.test(r.feedback), r.feedback);
r = cr({ ...C_READY, verdict: 'changes', verifier_sound: false, feedback: 'The verifier compares lengths only.' }, D_READY);
check('Claude objects: back, with Claude\'s notes', r.verdict === 'changes' && r.objections.join() === 'claude' && /Claude \(read the whole bundle\): The verifier/.test(r.feedback) && /DeepSeek passed/.test(r.feedback), r.feedback);
r = cr({ ...C_READY, verdict: 'changes', spec_complete: false, feedback: 'A.' }, { ...D_READY, verdict: 'changes', spec_complete: false, feedback: 'B.' });
check('both object: both sets of notes', r.verdict === 'changes' && r.objections.length === 2 && /: A\./.test(r.feedback) && /: B\./.test(r.feedback));
r = cr(C_READY, { ...D_READY, safety: 'unsafe', safety_note: 'Working exploit.' });
check('DeepSeek finds it unsafe: rejected, and the review says so', r.verdict === 'reject' && r.safety === 'unsafe' && /DeepSeek: Working exploit/.test(r.safety_note), r);
r = combineReviews(normalizeReview(C_READY), { status: 'not_configured' });
check('without DeepSeek, Claude\'s verdict stands and the review says why', r.verdict === 'ready' && r.second.status === 'not_configured');
check('DeepSeek is priced from its own rates, not the most expensive model\'s', costCents('deepseek-v4-pro', { input_tokens: 1e6, output_tokens: 1e6 }) === 574 && costCents('deepseek-v4-pro-0813', { input_tokens: 1e6 }) === 174);

// ===== the client against a stubbed HTTP layer =====
function stub(script) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body); const who = url.startsWith('https://api.deepseek.com/anthropic/') ? 'deepseek' : url.startsWith('https://api.anthropic.com/') ? 'anthropic' : 'other';
    calls.push({ who, url, key: init.headers['x-api-key'], body, raw: init.body });
    const step = script[who] ? script[who](body, calls) : null;
    if (!step) return { ok: false, status: 500, json: async () => ({ error: { type: 'api_error', message: 'boom' } }) };
    return { ok: true, status: 200, json: async () => step };
  };
  return { calls, fetchImpl };
}
const tool = (name, input, usage = { input_tokens: 60000, output_tokens: 9000 }) => ({ model: name === 'record_review' ? 'claude-opus-5-5' : 'deepseek-v4-pro', content: [{ type: 'tool_use', name, input }], usage, stop_reason: 'tool_use' });
const TASK = { id: 'x', code: 'FT-0009', version: 1, domain: 'physics', title: 'Radiative transfer', meta: { expert_hours: 20 }, checks: [], declarations: {} };
let st = stub({ deepseek: () => tool('record_second_review', D_READY), anthropic: () => tool('record_review', C_READY) });
let fr = makeFrontier({ apiKey: 'ak-test', deepseekKey: 'ds-test', fetchImpl: st.fetchImpl });
let out = await fr.review(TASK, bundle);
const ds = st.calls.find((c) => c.who === 'deepseek'); const an = st.calls.find((c) => c.who === 'anthropic');
check('DeepSeek is asked first, then Claude', st.calls.map((c) => c.who).join() === 'deepseek,anthropic', st.calls.map((c) => c.who));
const dsMsg = ds.body.messages[0].content;
check('what reaches DeepSeek holds nothing from tests/, solution/ or authoring/: no hidden text, no hidden file and no hidden path listed',
  !ds.raw.includes(SECRET) && !/<file path="(tests|solution|authoring)\//.test(dsMsg) && !/^(tests|solution|authoring)\/\S+ \(\d+ bytes\)$/m.test(dsMsg) && /Withheld from you on purpose[^\n]*tests\/: \d+ file/.test(dsMsg), dsMsg.slice(0, 300));
check('Claude reads the whole bundle', an.raw.includes(SECRET));
check('DeepSeek gets its own key, endpoint, model and an auto tool choice', ds.key === 'ds-test' && an.key === 'ak-test' && ds.body.model === 'deepseek-v4-pro' && ds.body.tool_choice.type === 'auto' && ds.body.tools[0].name === 'record_second_review');
check('both pass: ready, with DeepSeek\'s review under "second" and both calls costed', out.review.verdict === 'ready' && out.review.second.status === 'done' && out.review.second.withheld.tests > 0 &&
  out.runs.length === 2 && out.runs[0].model === 'deepseek-v4-pro' && out.runs[0].cost_cents === Math.ceil((60000 * 174 + 9000 * 400) / 1e6) && out.run === out.runs[1], out.runs);
st = stub({ deepseek: () => ({ model: 'deepseek-v4-pro', content: [{ type: 'text', text: 'Here is my review: ```json\n' + JSON.stringify({ ...D_READY, verdict: 'changes', spec_complete: false, feedback: 'Units.' }) + '\n```' }], usage: { input_tokens: 10, output_tokens: 5 } }),
  anthropic: () => tool('record_review', C_READY) });
out = await makeFrontier({ apiKey: 'a', deepseekKey: 'd', fetchImpl: st.fetchImpl }).review(TASK, bundle);
check('a DeepSeek answer given as JSON in text is read, and its objection sends the bundle back', out.review.verdict === 'changes' && out.review.objections.join() === 'deepseek', out.review.objections);
st = stub({ anthropic: () => tool('record_review', C_READY) });
let err = null; try { await makeFrontier({ apiKey: 'a', deepseekKey: 'd', fetchImpl: st.fetchImpl }).review(TASK, bundle); } catch (e) { err = e; }
check('when DeepSeek fails, Claude is not paid for: the job fails and is tried again later', err && /DeepSeek review/.test(err.message) && st.calls.every((c) => c.who === 'deepseek') && err.runs.length === 1, err && err.message);
st = stub({ deepseek: () => tool('record_second_review', D_READY) });
err = null; try { await makeFrontier({ apiKey: 'a', deepseekKey: 'd', fetchImpl: st.fetchImpl }).review(TASK, bundle); } catch (e) { err = e; }
check('when Claude fails after DeepSeek, both calls are reported for the cost record', err && err.runs.length === 2 && err.runs[0].model === 'deepseek-v4-pro', err && err.runs);
st = stub({ deepseek: () => tool('record_second_review', D_READY), anthropic: () => tool('record_review', C_READY) });
out = await makeFrontier({ apiKey: 'a', deepseekKey: 'd', fetchImpl: st.fetchImpl }).review(TASK, bundle, { second: false });
check('with the second review switched off, DeepSeek is not called', out.review.second.status === 'off' && st.calls.every((c) => c.who === 'anthropic') && out.runs.length === 1);
st = stub({ anthropic: () => tool('record_review', C_READY) });
out = await makeFrontier({ apiKey: 'a', fetchImpl: st.fetchImpl }).review(TASK, bundle);
check('without a DeepSeek key, Claude reviews alone and the review says so', out.review.second.status === 'not_configured' && out.review.verdict === 'ready' && st.calls.length === 1);
st = stub({ deepseek: () => ({ model: 'deepseek-v4-pro', content: [{ type: 'text', text: 'ready' }], usage: {} }) });
const pg = await makeFrontier({ apiKey: 'a', deepseekKey: 'd', fetchImpl: st.fetchImpl }).ping('deepseek-v4-pro');
check('testing the DeepSeek model goes to DeepSeek', pg.ok && st.calls[0].who === 'deepseek');
check('without a DeepSeek key, its test says so', (await makeFrontier({ apiKey: 'a', fetchImpl: st.fetchImpl }).ping('deepseek-v4-pro')).error === 'DEEPSEEK_API_KEY is not set');

// ===== part 2: the API and the queue =====
const DB = 'cupel_v292_test';
const psql = (args) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
psql(['-d', 'postgres', '-c', `drop database if exists ${DB}`, '-c', `create database ${DB}`]);
execFileSync('python3', ['build.py'], { stdio: 'ignore' });
for (const f of readdirSync('netlify/database/migrations').sort()) psql(['-d', DB, '-f', `netlify/database/migrations/${f}`]);
const sql = (q) => psql(['-d', DB, '-Atc', q]).trim();
// the real client with stubbed providers: DeepSeek objects when the title says DSOBJECT, fails when it says DSFAIL
const seen = [];
const live = stub({
  deepseek: (body) => { const t = body.messages[0].content; seen.push({ second: true, hasSecret: t.includes(SECRET) }); if (/DSFAIL/.test(t)) return null;
    return tool('record_second_review', /DSOBJECT/.test(t) ? { ...D_READY, verdict: 'changes', spec_complete: false, feedback: 'State the units of every field.', notes: 'ds-only-notes' } : { ...D_READY, notes: 'ds-only-notes' }); },
  anthropic: (body) => { seen.push({ second: false }); return tool('record_review', { ...C_READY, reviewer_notes: 'claude-only-notes' }); },
});
const frontier = makeFrontier({ apiKey: 'ak', deepseekKey: 'dk', fetchImpl: live.fetchImpl });
const api = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: null, mailer: null, frontier, config: { adminEmails: ['admin@cupel.test'] }, log: { error() {}, warn() {} } });
const U = (n, email, name) => ({ sub: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, email, user_metadata: { full_name: name } });
const admin = U(1, 'admin@cupel.test', 'Peter Owner'); const a1 = U(2, 'a1@cupel.test', 'Amina Author'); const a2 = U(3, 'a2@cupel.test', 'Brian Author');
const call = async (user, method, path, body) => api.handle({ method, path, user, rawBody: body === undefined ? '' : JSON.stringify(body) });
const ok = (x) => x.status === 200;
for (const u of [admin, a1, a2]) await call(u, 'GET', '/me');
const DECL = { original: true, unpublished: true, no_confidential: true, rights: true, safe: true, ai_used: false };
const upload = (user, title) => call(user, 'POST', '/frontier/bundles', { file_name: 'task.zip', data_b64: bundle.toString('base64'), domain: 'physics', title, declarations: DECL });

r = await call(admin, 'GET', '/admin/frontier');
check('Admin shows the second review on by default, configured, with its model', ok(r) && r.body.settings.second_review === true && r.body.second_configured === true && r.body.second_model === 'deepseek-v4-pro', [r.body.settings, r.body.second_configured]);
let t1 = (await upload(a1, 'Radiative transfer DSOBJECT')).body;
// the bundle's own title is not in the prompt text DeepSeek reads... the task title is: the stub reads it from the prompt
await api.runFrontierQueue();
r = await call(a1, 'GET', '/frontier/mine');
let mine = r.body.tasks.find((x) => x.id === t1.id);
check('DeepSeek\'s objection sends the bundle back to the author', mine.status === 'needs_changes' && mine.review.objections.join() === 'deepseek', [mine.status, mine.review && mine.review.objections]);
check('the author sees both reviews and DeepSeek\'s feedback, but neither reviewer\'s notes for Cupel', mine.review.second.status === 'done' && /State the units/.test(mine.review.feedback) &&
  !JSON.stringify(mine.review).includes('ds-only-notes') && !JSON.stringify(mine.review).includes('claude-only-notes'), mine.review);
r = await call(admin, 'GET', '/admin/frontier');
let adm = r.body.tasks.find((x) => x.id === t1.id);
check('Cupel sees both sets of notes', adm.review.second.notes === 'ds-only-notes' && adm.review.reviewer_notes === 'claude-only-notes');
check('both calls are recorded and count toward the monthly cap', sql(`select count(*) || '|' || string_agg(model, ',' order by created_at) from app.frontier_runs where task_id = '${t1.id}'`) === '2|deepseek-v4-pro,claude-opus-5-5' &&
  Number(r.body.spent_cents) === Number(sql(`select sum(cost_cents) from app.frontier_runs`)), sql(`select count(*) || '|' || string_agg(model, ',' order by created_at) from app.frontier_runs where task_id = '${t1.id}'`));
check('nothing from tests/, solution/ or authoring/ reached DeepSeek through the queue', seen.filter((x) => x.second).length === 1 && seen.filter((x) => x.second).every((x) => !x.hasSecret));
const t2 = (await upload(a2, 'Radiative transfer clean')).body;
await api.runFrontierQueue();
r = await call(a2, 'GET', '/frontier/mine');
check('when both pass, the bundle goes to agent trials', r.body.tasks.find((x) => x.id === t2.id).status === 'trials');

// a DeepSeek failure: retried later, Claude not paid
const before = seen.length;
const t3 = (await upload(a2, 'Radiative transfer DSFAIL')).body;
await api.runFrontierQueue();
check('a DeepSeek failure leaves the bundle queued for a retry, records the call and does not call Claude',
  sql(`select status || '|' || errors from app.frontier_tasks where id = '${t3.id}'`) === 'queued|1' && seen.slice(before).every((x) => x.second) &&
  sql(`select count(*) from app.frontier_runs where task_id = '${t3.id}' and error like '%DeepSeek%'`) === '1', sql(`select status || '|' || errors from app.frontier_tasks where id = '${t3.id}'`));

// the switch
r = await call(a1, 'PATCH', '/admin/frontier/settings', { second_review: false });
check('only an administrator can switch the second review', !ok(r));
r = await call(admin, 'PATCH', '/admin/frontier/settings', { second_review: false });
check('the administrator switches it off', ok(r) && r.body.second_review === false && sql('select frontier_second_review from app.task_settings') === 'f', r.body);
sql(`update app.frontier_tasks set claimed_at = now() - interval '1 hour' where id = '${t3.id}'`);
const before2 = seen.length;
await api.runFrontierQueue();
check('with it off, Claude reviews alone and the review says so', seen.slice(before2).every((x) => !x.second) && sql(`select status || '|' || (review -> 'second' ->> 'status') from app.frontier_tasks where id = '${t3.id}'`) === 'trials|off',
  sql(`select status || '|' || (review -> 'second' ->> 'status') from app.frontier_tasks where id = '${t3.id}'`));
r = await call(admin, 'PATCH', '/admin/frontier/settings', { second_review: true, attempts: 3 });
check('switching it back on works alongside the other settings', ok(r) && r.body.second_review === true && r.body.attempts === 3, r.body);
check('the switch is in the audit log', sql(`select count(*) from app.audit_log where action = 'frontier.settings' and detail ? 'second_review'`) === '2');
r = await call(admin, 'POST', '/admin/frontier/ping');
check('testing the models includes DeepSeek', ok(r) && r.body.second && r.body.second.model === 'deepseek-v4-pro', r.body);

console.log(failed ? `${failed} FAILED, ${passed} passed` : `ALL 2.9.2 TESTS PASSED (${passed})`);
process.exit(failed ? 1 : 0);
