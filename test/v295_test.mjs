// Cupel 2.9.5: the difficulty test, affordable.
// Part 1 runs the solvers against a stubbed HTTP layer: the conversation is cached, cache reads and writes are priced as billed, a refused
// cache setting is dropped, and an account with no credit ends the attempt at once with a clear reason.
// Part 2 runs the API, the worker and the database with the default ladder: the cheap screen goes first and an easy task never reaches the
// expensive models; an attempt that reaches its cap without handing in work counts as no answer; attempts run one at a time; the budget keeps
// aside all an attempt in flight may still spend; no credit ends the test with the reason.
// Run: node test/v295_test.mjs
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { connect } from './lib/pgwire.mjs';
import { createApi } from '../server/api.mjs';
import { makeDb } from '../server/db.mjs';
import { makeDifficulty, costOf, cacheReadMultiplier } from '../server/difficulty.mjs';

let passed = 0; let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS: ' + name); } else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 700) : '')); }
}

// ---------- a fake Anthropic batch service and a fake OpenAI responses service ----------
function fakeApis() {
  const calls = []; const batches = {}; const responses = {}; let n = 0;
  const behave = { anthropic: null, openai: null, createStatus: {} };
  const reply = (status, body, text) => ({ ok: status < 300, status, json: async () => body, text: async () => (text !== undefined ? text : JSON.stringify(body)) });
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    const u = new URL(url); const path = u.pathname;
    const who = u.host === 'api.anthropic.com' ? 'anthropic' : u.host === 'api.openai.com' ? 'openai' : 'other';
    calls.push({ who, method: init.method || 'GET', path, body, raw: init.body || '' });
    if (who === 'anthropic') {
      if (init.method === 'POST' && path === '/v1/messages/batches') {
        const forced = behave.createStatus.anthropic && behave.createStatus.anthropic(body);
        if (forced) return reply(forced.status, { type: 'error', error: { type: forced.type || 'invalid_request_error', message: forced.message } });
        const id = 'msgbatch_' + (++n); batches[id] = { req: body.requests[0], polls: 0 };
        return reply(200, { id, processing_status: 'in_progress' });
      }
      const m = /^\/v1\/messages\/batches\/([^/]+)(\/results)?$/.exec(path);
      if (m && batches[m[1]]) {
        const b = batches[m[1]];
        if (!m[2]) { b.polls++; return reply(200, { id: m[1], processing_status: b.polls >= 2 ? 'ended' : 'in_progress' }); }
        return reply(200, null, JSON.stringify({ custom_id: b.req.custom_id, result: behave.anthropic(b.req.params) }) + '\n');
      }
    }
    if (who === 'openai') {
      if (init.method === 'POST' && path === '/v1/responses') {
        const forced = behave.createStatus.openai && behave.createStatus.openai(body);
        if (forced) return reply(forced.status, { error: { message: forced.message, code: forced.code } });
        const id = 'resp_' + (++n); responses[id] = { body, polls: 0 };
        return reply(200, { id, status: 'queued' });
      }
      const m = /^\/v1\/responses\/([^/]+)$/.exec(path);
      if (m && responses[m[1]]) {
        const r = responses[m[1]]; r.polls++;
        if (r.polls < 2) return reply(200, { id: m[1], status: 'in_progress' });
        return reply(200, { id: m[1], model: r.body.model, ...behave.openai(r.body) });
      }
    }
    return reply(404, { error: { message: 'no such route ' + path } });
  };
  return { calls, fetchImpl, behave };
}
const aMsg = (model, content, stop_reason, usage) => ({ type: 'succeeded', message: { model, content, stop_reason, usage: usage || { input_tokens: 2000, output_tokens: 3000 }, container: { id: 'cntr_1' } } });
const submitBlock = (text) => ({ type: 'tool_use', id: 'toolu_1', name: 'submit_answer', input: { files: [{ path: 'activity.md', content: text }], note: 'done' } });
const TASK = { id: 't', code: 'S-0099', title: 'Decay chain', instructions: 'Compute the activity.', context: '', requirements: [{ id: 'R1', text: 'Give A(t)' }],
  examples: '', constraints: '', deliverable: 'activity.md', rubric: [{ criterion: 'Correct', weight: 100 }], required_files: ['activity.md'], level: 'expert', kind: 'starter', domain: 'Physics' };
const run0 = (provider, model, extra = {}) => ({ id: '11111111-2222-4333-8444-555555555555', provider, model, effort: 'max', status: 'waiting', state: {}, usage: {}, task: TASK, starter: null, ...extra });
const posts = (f) => f.calls.filter((c) => c.method === 'POST' && c.path === '/v1/messages/batches');

// ===== part 1: the solvers =====
check('cache reads are priced per model as billed: Fable and Mythos 0.025x, Opus and Sonnet 5.5 0.05x, others 0.1x',
  cacheReadMultiplier('claude-fable-5-2') === 0.025 && cacheReadMultiplier('claude-mythos-5-2') === 0.025 && cacheReadMultiplier('claude-opus-5-5') === 0.05 && cacheReadMultiplier('claude-haiku-5-5') === 0.1);
// Fable: 1,000 fresh + 100,000 written for 5 minutes (1.25x) + 1,000,000 read (0.025x) = 151,000 at $8/M, plus 10,000 out at $40/M; half in a batch
const fab = costOf('anthropic', 'claude-fable-5-2', { input_tokens: 1000, cache_creation_input_tokens: 100000, cache_creation: { ephemeral_5m_input_tokens: 100000, ephemeral_1h_input_tokens: 0 }, cache_read_input_tokens: 1000000, output_tokens: 10000 }, { batch: true });
check('a cached Fable turn costs what is billed (81 cents here, not $4.40 at full price)', fab === Math.ceil(((151000 * 800 + 10000 * 4000) / 1e6) * 0.5) && fab === 81, fab);
const oneHour = costOf('anthropic', 'claude-fable-5-2', { input_tokens: 0, cache_creation_input_tokens: 100000, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 100000 }, output_tokens: 0 });
check('a one-hour cache write costs twice the input price', oneHour === Math.ceil(200000 * 800 / 1e6), oneHour);
check('the 2.9.4 uncached turn of $46 would cost about $45.81 again, so the price list did not change underneath',
  costOf('anthropic', 'claude-fable-5-2', { input_tokens: 10278328, output_tokens: 235091 }, { batch: true }) === 4582);

let f = fakeApis(); let d = makeDifficulty({ anthropicKey: 'ak', openaiKey: 'ok', fetchImpl: f.fetchImpl });
let out = await d.step(run0('anthropic', 'claude-fable-5-2'));
let pr = posts(f).pop().body.requests[0].params;
check('every turn asks for automatic caching (five minutes by default)', JSON.stringify(pr.cache_control) === '{"type":"ephemeral"}' && out.state.phase === 'poll', pr.cache_control);
f = fakeApis(); d = makeDifficulty({ anthropicKey: 'ak', fetchImpl: f.fetchImpl, cacheTtl: '1h' });
await d.step(run0('anthropic', 'claude-fable-5-2'));
check('a one-hour cache can be chosen', JSON.stringify(posts(f).pop().body.requests[0].params.cache_control) === '{"type":"ephemeral","ttl":"1h"}');

f = fakeApis(); d = makeDifficulty({ anthropicKey: 'ak', fetchImpl: f.fetchImpl });
f.behave.createStatus.anthropic = (b) => (b.requests[0].params.cache_control ? { status: 400, message: 'cache_control: Extra inputs are not permitted' } : null);
out = await d.step(run0('anthropic', 'claude-fable-5-2'));
check('if the API refuses the cache setting, the turn is sent again without it', out.state.nocache === true && out.state.phase === 'submit' && out.next_seconds === 0);
out = await d.step(run0('anthropic', 'claude-fable-5-2', { state: out.state }));
check('and then goes out without caching', out.state.phase === 'poll' && !('cache_control' in posts(f).pop().body.requests[0].params));

f = fakeApis(); d = makeDifficulty({ anthropicKey: 'ak', fetchImpl: f.fetchImpl });
f.behave.createStatus.anthropic = () => ({ status: 400, message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' });
let err = null; try { await d.step(run0('anthropic', 'claude-fable-5-2')); } catch (e) { err = e; }
check('an Anthropic account with no credit ends the attempt at once, with a clear reason', err && err.permanent && err.code === 'no_credit' && /Anthropic account has no credit left: top it up/.test(err.message), err && err.message);

f = fakeApis(); d = makeDifficulty({ anthropicKey: 'ak', fetchImpl: f.fetchImpl });
f.behave.anthropic = () => ({ type: 'errored', error: { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } } });
out = await d.step(run0('anthropic', 'claude-fable-5-2'));
out = await d.step(run0('anthropic', 'claude-fable-5-2', { status: 'working', state: out.state }));
err = null; try { await d.step(run0('anthropic', 'claude-fable-5-2', { status: 'working', state: out.state })); } catch (e) { err = e; }
check('a batch turn refused for credit ends the attempt the same way', err && err.permanent && err.code === 'no_credit', err && err.message);

f = fakeApis(); d = makeDifficulty({ openaiKey: 'ok', fetchImpl: f.fetchImpl });
f.behave.createStatus.openai = () => ({ status: 429, message: 'You exceeded your current quota, please check your plan and billing details.', code: 'insufficient_quota' });
err = null; try { await d.step(run0('openai', 'gpt-6.2-astra')); } catch (e) { err = e; }
check('an OpenAI account with no quota ends the attempt at once instead of being tried again', err && err.permanent && err.code === 'no_credit' && /OpenAI account has no credit left/.test(err.message), err && err.message);
f = fakeApis(); d = makeDifficulty({ openaiKey: 'ok', fetchImpl: f.fetchImpl });
f.behave.createStatus.openai = () => ({ status: 429, message: 'Rate limit reached for requests', code: 'rate_limit_exceeded' });
err = null; try { await d.step(run0('openai', 'gpt-6.2-astra')); } catch (e) { err = e; }
check('a plain rate limit is still tried again later', err && !err.permanent, err && err.message);

f = fakeApis(); d = makeDifficulty({ anthropicKey: 'ak', fetchImpl: f.fetchImpl });
f.behave.anthropic = (p) => aMsg(p.model, [submitBlock('x')], 'tool_use', { input_tokens: 500, cache_read_input_tokens: 40000, cache_creation_input_tokens: 9000, output_tokens: 700 });
out = await d.step(run0('anthropic', 'claude-fable-5-2'));
out = await d.step(run0('anthropic', 'claude-fable-5-2', { status: 'working', state: out.state }));
out = await d.step(run0('anthropic', 'claude-fable-5-2', { status: 'working', state: out.state }));
check('the attempt records what it read from the cache and wrote to it', out.usage.cache_read_tokens === 40000 && out.usage.cache_write_tokens === 9000 && out.usage.input_tokens === 500, out.usage);

// ===== part 2: the API, the worker and the database =====
const DB = 'cupel_v295_test';
const psql = (args) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
psql(['-d', 'postgres', '-c', `drop database if exists ${DB}`, '-c', `create database ${DB}`]);
execFileSync('python3', ['build.py'], { stdio: 'ignore' });
for (const file of readdirSync('netlify/database/migrations').sort()) psql(['-d', DB, '-f', `netlify/database/migrations/${file}`]);
const sql = (q) => psql(['-d', DB, '-Atc', q]).trim();

const fakeAi = { configured: true, testModel: 'claude-opus-5-5', model: 'claude-haiku-5-5',
  async firstLook(input) {
    const good = input.files.some((x) => /CORRECT/.test(x.text));
    return { summary: 'read', requirements: (input.task.requirements || []).map((x, i) => ({ id: x.id, verdict: good || i > 0 ? 'met' : 'not_met', note: '' })), criteria: [], issues: [],
      suggested_score: good ? 4 : 2, confidence: 'high', reviewer_notes: '', model: 'claude-opus-5-5', usage: { input_tokens: 2000, output_tokens: 300 }, provider: 'claude' };
  } };
const svc = fakeApis();
// the screen (Opus) answers ANS.screen; Fable keeps working (pause_turn) at $8 a turn when FABLE_WORKS, else answers ANS.fable; GPT answers ANS.gpt
const ANS = { screen: 'wrong', fable: 'wrong', gpt: 'wrong' }; let FABLE_WORKS = false;
svc.behave.anthropic = (p) => {
  if (p.model === 'claude-opus-5-5') return aMsg(p.model, [submitBlock('Opus says ' + ANS.screen)], 'tool_use');
  if (FABLE_WORKS) return aMsg(p.model, [{ type: 'server_tool_use', id: 'srvtoolu_1', name: 'code_execution', input: { code: 'print(1)' } }], 'pause_turn', { input_tokens: 2000000, output_tokens: 0 });
  return aMsg(p.model, [submitBlock('Fable says ' + ANS.fable)], 'tool_use');
};
svc.behave.openai = () => ({ status: 'completed', output: [{ type: 'function_call', name: 'submit_answer', call_id: 'c1', arguments: JSON.stringify({ files: [{ path: 'activity.md', content: 'GPT says ' + ANS.gpt }], note: 'n' }) }], usage: { input_tokens: 5000, output_tokens: 1000 } });
const difficulty = makeDifficulty({ anthropicKey: 'ak', openaiKey: 'ok', fetchImpl: svc.fetchImpl });
const api = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: fakeAi, mailer: null, frontier: null, difficulty, config: { adminEmails: ['admin@cupel.test'] }, log: { error() {}, warn() {} } });
const admin = { sub: '00000000-0000-4000-8000-000000000001', email: 'admin@cupel.test', user_metadata: { full_name: 'Peter Owner' } };
const call = async (method, path, body) => api.handle({ method, path, user: admin, rawBody: body === undefined ? '' : JSON.stringify(body) });
const ok = (x) => x.status === 200;
await call('GET', '/me');
const T = (code) => sql(`select id from app.paid_tasks where code = '${code}'`);
const S20 = T('S-0020'); const S21 = T('S-0021');
const work = async (rounds = 30, max = 40) => { for (let i = 0; i < rounds; i++) { sql(`update app.difficulty_runs set next_at = now() where status in ('waiting','working')`); const o = await api.runDifficulty({ windowMs: 13 * 60_000, max }); if (!o.steps) break; } };
const models = (c) => [...new Set(c.filter((x) => x.method === 'POST').map((x) => (x.who === 'openai' ? x.body.model : x.body.requests[0].params.model)))];

let r = await call('GET', '/admin/difficulty');
check('the default plan is the ladder: the $3 Opus screen at high effort, then Fable and GPT at maximum, at most $15 each, one at a time',
  ok(r) && r.body.plan.map((m) => m.model + ':' + m.effort + ':' + m.cap_cents).join() === 'claude-opus-5-5:high:300,claude-fable-5-2:max:1500,gpt-6.2-astra:max:1500' && r.body.parallel === 1 && r.body.round_cents === 3300, r.body.plan);
await call('PATCH', '/admin/difficulty/settings', { attempts: 1 });

// ---- an easy task: the screen solves it; Fable and GPT are never called
ANS.screen = 'CORRECT';
r = await call('POST', '/admin/tasks/' + S21 + '/difficulty'); const tEasy = r.body.test_id;
await work();
check('an easy task is caught by the cheap screen: solved, and the expensive models are never called', sql(`select verdict from app.difficulty_tests where id = '${tEasy}'`) === 'solved' &&
  models(svc.calls).join() === 'claude-opus-5-5' && sql(`select string_agg(model || ':' || outcome, ',' order by seq) from app.difficulty_runs where test_id = '${tEasy}'`) === 'claude-opus-5-5:solved,claude-fable-5-2:skipped,gpt-6.2-astra:skipped',
  sql(`select string_agg(model || ':' || coalesce(outcome, '-'), ',' order by seq) from app.difficulty_runs where test_id = '${tEasy}'`));
check('and it cost cents, not dollars', Number(sql(`select cost_cents from app.difficulty_tests where id = '${tEasy}'`)) < 100, sql(`select cost_cents from app.difficulty_tests where id = '${tEasy}'`));
const screenReq = svc.calls.find((c) => c.method === 'POST' && c.who === 'anthropic').body.requests[0].params;
check('the screen runs at high effort, and its conversation is cached', screenReq.output_config.effort === 'high' && screenReq.cache_control.type === 'ephemeral');

// ---- a hard task: the screen fails; Fable works past its $15 cap and is stopped; GPT fails: resisted
ANS.screen = 'wrong'; FABLE_WORKS = true; svc.calls.length = 0;
r = await call('POST', '/admin/tasks/' + S20 + '/difficulty'); const tHard = r.body.test_id;
await work(2, 1);   // two single steps: the screen is sent and waits
const leftNow = (await call('GET', '/admin/difficulty')).body.left_cents;
const spentNow = Number(sql(`select coalesce(sum(cents), 0) from app.difficulty_spend`));
check('while the screen is in flight, the budget keeps aside all it may still spend (its $3 cap)', leftNow === 10000 - spentNow - 300, { leftNow, spentNow });
await work();
const fable = sql(`select outcome || '|' || array_to_string(flags, ',') || '|' || cost_cents || '|' || coalesce(error, '') from app.difficulty_runs where test_id = '${tHard}' and model = 'claude-fable-5-2'`);
check('Fable, still working at its cap, is stopped there: no work handed in, flagged, about $16 spent of $15 (one turn may run over)', /^no_answer\|no_answer,attempt_budget\|1600\|No work handed in: it used its \$15\.00 attempt budget/.test(fable), fable);
const fablePosts = svc.calls.filter((c) => c.method === 'POST' && c.who === 'anthropic' && c.body.requests[0].params.model === 'claude-fable-5-2').length;
check('only two Fable turns were sent ($8 each): none after the cap', fablePosts === 2, fablePosts);
check('the verdict: every attempt failed, so the task resisted', sql(`select verdict from app.difficulty_tests where id = '${tHard}'`) === 'resisted', sql(`select verdict || '|' || note from app.difficulty_tests where id = '${tHard}'`));
const idx = (pred) => svc.calls.findIndex(pred);
const lastFable = svc.calls.map((c, i) => [c, i]).filter(([c]) => c.who === 'anthropic' && c.path.startsWith('/v1/messages/batches') && c.method === 'GET').pop()[1];
check('one at a time, in order: GPT starts only after Fable is over, and Fable only after the screen', idx((c) => c.who === 'openai') > lastFable &&
  idx((c) => c.method === 'POST' && c.who === 'anthropic' && c.body.requests[0].params.model === 'claude-fable-5-2') > idx((c) => c.method === 'POST' && c.who === 'anthropic' && c.body.requests[0].params.model === 'claude-opus-5-5'));
r = await call('GET', '/admin/difficulty/' + tHard);
check('the owner sees each attempt with its cap', ok(r) && r.body.runs.map((x) => x.cap_cents).join() === '300,1500,1500' && r.body.runs[1].flags.includes('attempt_budget'), r.body.runs && r.body.runs.map((x) => x.cap_cents));
FABLE_WORKS = false;

// ---- no credit: the test ends with the reason
svc.behave.createStatus.anthropic = () => ({ status: 400, message: 'Your credit balance is too low to access the Anthropic API.' });
r = await call('POST', '/admin/tasks/' + S20 + '/difficulty'); const tBroke = r.body.test_id;
await work();
check('with no Anthropic credit, the first attempt ends with the reason and the test is inconclusive (nothing tried again)',
  sql(`select verdict || '|' || note from app.difficulty_tests where id = '${tBroke}'`).startsWith('inconclusive|The attempt by claude-opus-5-5 ended with an error: the Anthropic account has no credit left') &&
  sql(`select max(errors) from app.difficulty_runs where test_id = '${tBroke}'`) === '0', sql(`select coalesce(verdict, '-') || '|' || coalesce(note, '') from app.difficulty_tests where id = '${tBroke}'`));
svc.behave.createStatus.anthropic = null;

// ---- a test needs the budget for a whole round
const spent = Number(sql(`select coalesce(sum(cents), 0) from app.difficulty_spend`));
await call('PATCH', '/admin/difficulty/settings', { cap_cents: spent + 3000 });
r = await call('POST', '/admin/tasks/' + S20 + '/difficulty');
check('a test that cannot pay for a whole round ($33 here) does not start, and says what is needed', r.status === 400 && /\$33\.00 needed/.test(r.body.error), r.body);
r = await call('PATCH', '/admin/difficulty/settings', { models: [{ provider: 'anthropic', model: 'claude-fable-5-2', cap_cents: 50 }] });
check('a cap under $1 is refused', r.status === 400, r.body);
r = await call('PATCH', '/admin/difficulty/settings', { attempt_cap_cents: 2000, parallel: 2, models: [{ provider: 'anthropic', model: 'claude-opus-5-5', effort: 'high', cap_cents: 200 }, { provider: 'anthropic', model: 'claude-fable-5-2' }] });
check('the owner sets the ladder, the default cap and the attempts at once', ok(r) && r.body.round_cents === 2200 && r.body.parallel === 2 && r.body.plan[1].cap_cents === 2000, r.body);

console.log(failed ? `${failed} FAILED, ${passed} passed` : `ALL 2.9.5 TESTS PASSED (${passed})`);
process.exit(failed ? 1 : 0);
