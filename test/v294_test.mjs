// Cupel 2.9.4: the frontier difficulty test.
// Part 1 runs the real solvers (Anthropic batches with code execution, OpenAI background responses with the code interpreter) against a
// stubbed HTTP layer: what is sent (never the hidden solution), turns that pause, nudges, fallbacks, failures and costs.
// Part 2 runs the API, the worker and the database: rounds, an early solve, the verdict, the monthly cap, the gate, settling and stopping.
// Run: node test/v294_test.mjs
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { connect } from './lib/pgwire.mjs';
import { makeZip } from './lib/zipw.mjs';
import { createApi } from '../server/api.mjs';
import { makeDb } from '../server/db.mjs';
import { makeDifficulty, starterFiles, agentPrompt, keyHits, outcomeOf, costOf, filesFromText, NUDGE } from '../server/difficulty.mjs';

let passed = 0; let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS: ' + name); } else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 700) : '')); }
}

// ---------- a fake Anthropic batch service and a fake OpenAI responses service ----------
function fakeApis() {
  const calls = []; const batches = {}; const responses = {}; let n = 0;
  const behave = { anthropic: null, openai: null, createStatus: {}, };
  const reply = (status, body, text) => ({ ok: status < 300, status, json: async () => body, text: async () => (text !== undefined ? text : JSON.stringify(body)) });
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    const u = new URL(url); const path = u.pathname;
    const who = u.host === 'api.anthropic.com' ? 'anthropic' : u.host === 'api.openai.com' ? 'openai' : 'other';
    calls.push({ who, method: init.method || 'GET', path, body, raw: init.body || '', headers: init.headers || {} });
    if (who === 'anthropic') {
      if (init.method === 'POST' && path === '/v1/messages/batches') {
        const forced = behave.createStatus.anthropic && behave.createStatus.anthropic(body);
        if (forced) return reply(forced.status, { type: 'error', error: { type: 'invalid_request_error', message: forced.message } });
        const id = 'msgbatch_' + (++n); batches[id] = { req: body.requests[0], polls: 0 };
        return reply(200, { id, processing_status: 'in_progress' });
      }
      const m = /^\/v1\/messages\/batches\/([^/]+)(\/results)?$/.exec(path);
      if (m && batches[m[1]]) {
        const b = batches[m[1]];
        if (!m[2]) { b.polls++; return reply(200, { id: m[1], processing_status: b.polls >= 2 ? 'ended' : 'in_progress' }); }
        const result = behave.anthropic(b.req.params, b.req.custom_id);
        return reply(200, null, JSON.stringify({ custom_id: 'someone-else', result: { type: 'succeeded', message: {} } }) + '\n' + JSON.stringify({ custom_id: b.req.custom_id, result }) + '\n');
      }
    }
    if (who === 'openai') {
      if (init.method === 'POST' && path === '/v1/responses') {
        const forced = behave.createStatus.openai && behave.createStatus.openai(body);
        if (forced) return reply(forced.status, { error: { message: forced.message } });
        const id = 'resp_' + (++n); responses[id] = { body, polls: 0 };
        return reply(200, { id, status: 'queued' });
      }
      const m = /^\/v1\/responses\/([^/]+)(\/cancel)?$/.exec(path);
      if (m && responses[m[1]]) {
        const r = responses[m[1]];
        if (m[2]) return reply(200, { id: m[1], status: 'cancelled' });
        r.polls++;
        if (r.polls < 2) return reply(200, { id: m[1], status: 'in_progress' });
        return reply(200, { id: m[1], model: r.body.model, ...behave.openai(r.body) });
      }
    }
    return reply(404, { error: { message: 'no such route ' + path } });
  };
  return { calls, fetchImpl, behave, batches, responses };
}
const aMsg = (content, stop_reason, extra = {}) => ({ type: 'succeeded', message: { model: 'claude-fable-5-2', content, stop_reason, usage: { input_tokens: 100000, output_tokens: 20000 }, container: { id: 'cntr_1' }, ...extra } });
const submitBlock = (files, note = 'done') => ({ type: 'tool_use', id: 'toolu_1', name: 'submit_answer', input: { files, note } });
const oDone = (output, extra = {}) => ({ status: 'completed', output, usage: { input_tokens: 50000, input_tokens_details: { cached_tokens: 20000 }, output_tokens: 10000 }, ...extra });
const oCall = (files) => ({ type: 'function_call', name: 'submit_answer', call_id: 'call_1', arguments: JSON.stringify({ files, note: 'gpt note' }) });

const SECRET = 'HIDDEN-SOLUTION-58113';
const TASK = { id: 't', code: 'S-0099', title: 'Decay chain', instructions: 'Compute the activity.', context: 'Use the data file.', requirements: [{ id: 'R1', text: 'Give A(t)' }],
  examples: 'A(0) = 100', constraints: '', deliverable: 'activity.md', rubric: [{ criterion: 'Correct', weight: 100 }], required_files: ['activity.md'], level: 'expert', kind: 'starter', domain: 'Physics' };
const zip = makeZip([{ path: 'bundle/data.csv', data: Buffer.from('t,count\n0,100\n1,61\n') }, { path: 'bundle/README.md', data: Buffer.from('Read me first.') }, { path: 'bundle/blob.bin', data: Buffer.from([0, 1, 2, 0, 5]) }]);
const STARTER = { name: 'bundle.zip', b64: zip.toString('base64') };
const run0 = (provider, model, extra = {}) => ({ id: '11111111-2222-4333-8444-555555555555', provider, model, effort: 'max', status: 'waiting', state: {}, usage: {}, task: TASK, starter: STARTER, ...extra });

// ===== helpers =====
const sf = starterFiles(STARTER);
check('starter files: text files whole, binary files named only', sf.files.some((f) => f.path === 'bundle/data.csv' && f.text.includes('1,61')) && sf.files.some((f) => f.path === 'bundle/README.md') && sf.skipped.some((x) => /blob\.bin \(binary\)/.test(x)), sf);
check('a starter file that is not a zip is read whole', starterFiles({ name: 'dates.csv', b64: Buffer.from('a,b\n1,2\n').toString('base64') }).files[0].text === 'a,b\n1,2\n');
const prompt = agentPrompt(TASK, sf);
check('the agent prompt has the task, its starter files and the hand-in instruction', /Compute the activity/.test(prompt) && /R1: Give A\(t\)/.test(prompt) && /<file path="bundle\/data.csv">/.test(prompt) && /blob\.bin/.test(prompt) && /call submit_answer/.test(prompt));
check('key answers are counted in the work, ignoring case, thousands separators and spacing', JSON.stringify(keyHits({ files: [{ path: 'a', content: 'Total 1066.19 and  ALPHA beta' }], note: '' }, ['1,066.19', 'alpha beta', 'missing'])) === '{"found":2,"total":3}');
const R = (verdicts, score, confidence = 'high') => ({ suggested_score: score, confidence, requirements: verdicts.map((v, i) => ({ id: 'R' + (i + 1), verdict: v })) });
check('outcomes: every requirement met is solved; a gap or a low score is failed; low confidence or doubt is unclear',
  outcomeOf(R(['met', 'met'], 4)) === 'solved' && outcomeOf(R(['met', 'partly'], 4)) === 'failed' && outcomeOf(R(['met', 'met'], 2)) === 'failed' &&
  outcomeOf(R(['met', 'not_met'], 2, 'low')) === 'unclear' && outcomeOf(R(['met', 'cannot_tell', 'cannot_tell'], 4)) === 'unclear' && outcomeOf(R(['met', 'cannot_tell'], 4)) === 'solved' && outcomeOf(null) === 'unclear');
check('costs: Anthropic batches cost half; OpenAI cached input at a tenth; a container session about 3 cents',
  costOf('anthropic', 'claude-fable-5-2', { input_tokens: 1e6, output_tokens: 1e6 }, { batch: true }) === 2400 && costOf('anthropic', 'claude-fable-5-2', { input_tokens: 1e6, output_tokens: 0 }) === 800 &&
  costOf('openai', 'gpt-6.2-astra', { input_tokens: 1e6, input_tokens_details: { cached_tokens: 5e5 }, output_tokens: 1e6 }, { containers: 1 }) === Math.ceil(400 + 40 + 4000 + 3) &&
  costOf('openai', 'gpt-6.2-sol-2026', { input_tokens: 1e6 }) === 200);
check('work given as JSON in text is read as files', filesFromText('Here: {"files":[{"path":"a.md","content":"x"}],"note":"n"}').files[0].path === 'a.md' && filesFromText('no json') === null);

// ===== Anthropic =====
let f = fakeApis(); let d = makeDifficulty({ anthropicKey: 'ak-test', openaiKey: 'ok-test', fetchImpl: f.fetchImpl });
let turn = 0;
f.behave.anthropic = (params) => { turn++; return turn === 1 ? aMsg([{ type: 'thinking', thinking: 'plan', signature: 'sig' }, { type: 'server_tool_use', id: 'srvtoolu_1', name: 'code_execution', input: { code: 'print(1)' } }], 'pause_turn')
  : aMsg([{ type: 'text', text: 'Handing in.' }, submitBlock([{ path: 'activity.md', content: 'A(t) = 100 e^{-0.5t}' }])], 'tool_use'); };
let run = run0('anthropic', 'claude-fable-5-2');
let out = await d.step(run);
const sent = f.calls.find((c) => c.path === '/v1/messages/batches');
const p = sent.body.requests[0].params;
check('Claude: one batch request with the model, maximum effort, code execution and submit_answer, tool choice auto, no thinking field',
  p.model === 'claude-fable-5-2' && p.output_config.effort === 'max' && p.tools[0].type === 'code_execution_20260521' && p.tools[1].name === 'submit_answer' && p.tool_choice.type === 'auto' && !('thinking' in p) && p.max_tokens === 128000, p);
check('the request has the task and its starter data, and the key goes in x-api-key', /Compute the activity/.test(p.messages[0].content) && /0,100/.test(p.messages[0].content) && sent.headers['x-api-key'] === 'ak-test' && /^r[0-9a-f]{32}t0$/.test(sent.body.requests[0].custom_id));
check('after sending, it waits about two minutes', out.state.phase === 'poll' && out.next_seconds === 120 && out.cost_cents === 0);
run = { ...run, status: 'working', state: out.state };
out = await d.step(run);
check('while the batch runs, it waits again', out.state.phase === 'poll' && out.next_seconds === 180);
out = await d.step({ ...run, state: out.state });
check('a paused turn is continued: the assistant content is kept whole and the container is carried', out.state.phase === 'submit' && out.state.container === 'cntr_1' && out.state.turns === 1 &&
  out.state.messages.length === 2 && out.state.messages[1].content[0].signature === 'sig' && out.cost_cents === Math.ceil((100000 * 800 + 20000 * 4000) / 1e6 * 0.5) && out.usage.turns === 1, out.state);
run = { ...run, state: out.state, usage: out.usage };
out = await d.step(run);
const p2 = f.calls.filter((c) => c.path === '/v1/messages/batches').pop().body.requests[0].params;
check('the next turn goes in the same container, with the same system and tools', p2.container === 'cntr_1' && p2.messages.length === 2 && p2.system === p.system && JSON.stringify(p2.tools) === JSON.stringify(p.tools) &&
  f.calls.filter((c) => c.path === '/v1/messages/batches').pop().body.requests[0].custom_id.endsWith('t1'));
run = { ...run, state: out.state }; out = await d.step(run); out = await d.step({ ...run, state: out.state });
check('submit_answer ends the attempt with the files, and the work goes to grading', out.result && out.result.kind === 'answer' && out.result.attempt.files[0].path === 'activity.md' && out.result.attempt.finish === 'submitted' && out.state.phase === 'grade' && out.usage.turns === 2, out);
check('nothing the solver received holds the hidden solution', !f.calls.some((c) => c.raw.includes(SECRET)));

// effort fallback, nudge, text answer, refusal, errors
f = fakeApis(); d = makeDifficulty({ anthropicKey: 'ak', fetchImpl: f.fetchImpl });
f.behave.createStatus.anthropic = (b) => (b.requests[0].params.output_config.effort === 'max' ? { status: 400, message: 'output_config.effort: max is not supported for this model' } : null);
out = await d.step(run0('anthropic', 'claude-opus-5-5'));
check('a model that refuses maximum effort is asked again one step lower', out.state.effort === 'xhigh' && out.state.phase === 'submit' && out.next_seconds === 0);
out = await d.step({ ...run0('anthropic', 'claude-opus-5-5'), state: out.state });
check('and the lower effort is used from then on', out.state.phase === 'poll' && f.calls.filter((c) => c.method === 'POST').pop().body.requests[0].params.output_config.effort === 'xhigh');
f = fakeApis(); d = makeDifficulty({ anthropicKey: 'ak', fetchImpl: f.fetchImpl }); turn = 0;
f.behave.anthropic = () => { turn++; return turn === 1 ? aMsg([{ type: 'text', text: 'I think the answer is about 61.' }], 'end_turn') : aMsg([{ type: 'text', text: 'Final: 61.' }], 'end_turn'); };
const drive = async (dd, r, limit = 12) => { let o; for (let i = 0; i < limit; i++) { o = await dd.step(r); r = { ...r, status: 'working', state: o.state, usage: o.usage }; if (o.result) break; } return o; };
out = await drive(d, run0('anthropic', 'claude-fable-5-2'));
const nudged = f.calls.filter((c) => c.path === '/v1/messages/batches').pop().body.requests[0].params.messages;
check('a turn that ends without submit_answer is nudged once', nudged.length === 3 && nudged[2].content === NUDGE && nudged[1].role === 'assistant');
check('after the nudge, a text answer is graded as answer.md and marked', out.result.kind === 'answer' && out.result.attempt.files[0].path === 'answer.md' && out.result.attempt.finish === 'text' && /Final: 61/.test(out.result.attempt.files[0].content));
f = fakeApis(); d = makeDifficulty({ anthropicKey: 'ak', fetchImpl: f.fetchImpl });
f.behave.anthropic = () => aMsg([], 'refusal');
out = await drive(d, run0('anthropic', 'claude-fable-5-2'));
check('a refusal ends the attempt as refused', out.result.kind === 'refused');
f = fakeApis(); d = makeDifficulty({ anthropicKey: 'ak', fetchImpl: f.fetchImpl, maxTurns: 2 });
f.behave.anthropic = () => aMsg([{ type: 'server_tool_use', id: 's', name: 'code_execution', input: {} }], 'pause_turn');
out = await drive(d, run0('anthropic', 'claude-fable-5-2'));
check('an attempt still working after the turn limit ends with no answer', out.result.kind === 'no_answer' && /still working after 2 turns/.test(out.result.reason), out.result);
f = fakeApis(); d = makeDifficulty({ anthropicKey: 'ak', fetchImpl: f.fetchImpl });
f.behave.anthropic = () => ({ type: 'expired' });
let err = null; run = run0('anthropic', 'claude-fable-5-2'); out = await d.step(run); out = await d.step({ ...run, state: out.state });
try { await d.step({ ...run, state: out.state }); } catch (e) { err = e; }
check('an expired batch turn is sent again (not permanent, state back to submit)', err && !err.permanent && err.state && err.state.phase === 'submit' && /expired/.test(err.message), err && err.message);
f.behave.anthropic = () => ({ type: 'errored', error: { type: 'error', error: { type: 'invalid_request_error', message: 'messages: bad block' } } });
err = null; out = await d.step(run); out = await d.step({ ...run, state: out.state });
try { await d.step({ ...run, state: out.state }); } catch (e) { err = e; }
check('a request the API refuses ends the attempt', err && err.permanent && /bad block/.test(err.message));
err = null; try { await makeDifficulty({ fetchImpl: f.fetchImpl }).step(run0('anthropic', 'x')); } catch (e) { err = e; }
check('without a key, the attempt ends with a clear reason', err && err.permanent && /ANTHROPIC_API_KEY is not set/.test(err.message));

// ===== OpenAI =====
f = fakeApis(); d = makeDifficulty({ anthropicKey: 'ak', openaiKey: 'ok-test', fetchImpl: f.fetchImpl });
f.behave.openai = () => oDone([{ type: 'reasoning', summary: [] }, { type: 'code_interpreter_call', container_id: 'cntr_o', code: 'x' }, oCall([{ path: 'activity.md', content: 'A = 61' }])]);
run = run0('openai', 'gpt-6.2-astra');
out = await d.step(run);
const ob = f.calls.find((c) => c.path === '/v1/responses').body;
check('GPT: a background response with maximum reasoning, the code interpreter and the submit_answer function', ob.model === 'gpt-6.2-astra' && ob.background === true && ob.store === true && ob.reasoning.effort === 'max' &&
  ob.tools[0].type === 'code_interpreter' && ob.tools[0].container.type === 'auto' && ob.tools[1].type === 'function' && ob.tools[1].name === 'submit_answer' && /Compute the activity/.test(ob.input[0].content) && !('service_tier' in ob), ob);
check('the OpenAI key goes in the Authorization header', f.calls[0].headers.authorization === 'Bearer ok-test');
check('it keeps the prompt in its checkpoint, so a failed response can be sent again', out.state.phase === 'poll' && typeof out.state.prompt === 'string' && out.next_seconds === 90);
run = { ...run, status: 'working', state: out.state, starter: null };
out = await d.step(run);
check('while the response runs, it waits', out.state.phase === 'poll' && out.next_seconds === 120);
out = await d.step({ ...run, state: out.state });
check('the submit_answer call ends the attempt, costed with the container', out.result.kind === 'answer' && out.result.attempt.files[0].content === 'A = 61' && out.result.attempt.note === 'gpt note' &&
  out.cost_cents === Math.ceil((30000 * 800 + 2000 * 800 + 10000 * 4000) / 1e6 + 3), out.cost_cents);
f = fakeApis(); d = makeDifficulty({ openaiKey: 'ok', fetchImpl: f.fetchImpl }); turn = 0;
f.behave.openai = () => { turn++; return turn === 1 ? oDone([{ type: 'message', content: [{ type: 'output_text', text: 'Thinking aloud.' }] }]) : oDone([oCall([{ path: 'a.md', content: 'ok' }])]); };
out = await drive(d, run0('openai', 'gpt-6.2-astra'));
const nb = f.calls.filter((c) => c.path === '/v1/responses' && c.method === 'POST').pop().body;
check('GPT: a response without the call is nudged once through previous_response_id', nb.previous_response_id && nb.input[0].content === NUDGE && out.result.kind === 'answer', nb);
f = fakeApis(); d = makeDifficulty({ openaiKey: 'ok', fetchImpl: f.fetchImpl });
f.behave.openai = () => ({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [{ type: 'reasoning' }], usage: { input_tokens: 1000, output_tokens: 128000 } });
out = await drive(d, run0('openai', 'gpt-6.2-astra'));
check('a response cut at the output limit without work ends with no answer', out.result.kind === 'no_answer' && /max_output_tokens/.test(out.result.reason) && out.cost_cents > 0, out.result);
f = fakeApis(); d = makeDifficulty({ openaiKey: 'ok', fetchImpl: f.fetchImpl, openaiTier: 'flex' });
f.behave.createStatus.openai = (b) => (b.service_tier ? { status: 400, message: 'service_tier flex is not available for this model' } : b.reasoning.effort === 'max' ? { status: 400, message: 'reasoning.effort max is not supported' } : null);
run = run0('openai', 'gpt-6.2-astra'); out = await d.step(run);
check('a refused service tier is dropped', out.state.tier === '' && out.state.phase === 'submit');
out = await d.step({ ...run, state: out.state });
check('a refused reasoning effort steps down', out.state.effort === 'xhigh');
out = await d.step({ ...run, state: out.state });
check('then the response is sent', out.state.phase === 'poll');
f.behave.createStatus.openai = null;
f.behave.openai = () => ({ status: 'failed', error: { code: 'server_error', message: 'try again' }, output: [], usage: { input_tokens: 100, output_tokens: 0 } });
run = run0('openai', 'gpt-6.2-astra'); out = await d.step(run); out = await d.step({ ...run, state: out.state }); err = null;
try { await d.step({ ...run, state: out.state }); } catch (e) { err = e; }
check('a failed response is sent again from its saved prompt', err && !err.permanent && err.state.phase === 'submit' && err.state.prompt && /try again/.test(err.message));

// ===== the background function: only a signed-in user or the sweep starts the worker =====
{
  const realFetch = globalThis.fetch; const asked = [];
  globalThis.fetch = async (url, init) => { asked.push(String(url)); return new Response('{"msg":"unauthorized"}', { status: 401 }); };
  delete process.env.ANTHROPIC_API_KEY; process.env.URL = 'https://cupel.test';
  const bg = await import('../netlify/functions/difficulty.mjs');
  const res1 = await bg.default(new Request('https://cupel.test/api-bg/difficulty', { method: 'POST' }));
  const res2 = await bg.default(new Request('https://cupel.test/api-bg/difficulty', { method: 'POST', headers: { 'x-cupel-sweep': 'guess', authorization: 'Bearer bad.token' } }));
  check('the background function does nothing without a valid sign-in or the sweep token', res1 === undefined && res2 === undefined && asked.every((u) => u === 'https://cupel.test/.netlify/identity/user') &&
    bg.config.path === '/api-bg/difficulty' && bg.config.background === true, asked);
  globalThis.fetch = realFetch;
}

// ===== part 2: the API, the worker and the database =====
const DB = 'cupel_v294_test';
const psql = (args) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
psql(['-d', 'postgres', '-c', `drop database if exists ${DB}`, '-c', `create database ${DB}`]);
execFileSync('python3', ['build.py'], { stdio: 'ignore' });
for (const file of readdirSync('netlify/database/migrations').sort()) psql(['-d', DB, '-f', `netlify/database/migrations/${file}`]);
const sql = (q) => psql(['-d', DB, '-Atc', q]).trim();

// the fake grader: work that says CORRECT meets every requirement; anything else misses one. It records what it was given.
const graded = [];
const fakeAi = { configured: true, testModel: 'claude-opus-5-5', model: 'claude-haiku-5-5',
  async firstLook(input, route) {
    graded.push({ hasSolution: Boolean(input.solution && input.solution.solution), strong: input.strong, route, files: input.files.map((x) => x.path) });
    const good = input.files.some((x) => /CORRECT/.test(x.text)); const unsure = input.files.some((x) => /UNSURE/.test(x.text));
    const reqs = (input.task.requirements || []).map((x, i) => ({ id: x.id, verdict: good || i > 0 ? 'met' : 'not_met', note: '' }));
    return { summary: 'read', requirements: reqs, criteria: [], issues: [], suggested_score: good ? 4 : 2, confidence: unsure ? 'low' : 'high', reviewer_notes: '', model: 'claude-opus-5-5', usage: { input_tokens: 20000, output_tokens: 3000 }, provider: 'claude' };
  } };
const svc = fakeApis();
const ANS = { anthropic: 'wrong', openai: 'wrong' };
svc.behave.anthropic = () => aMsg([submitBlock([{ path: 'activity.md', content: 'Claude says ' + ANS.anthropic }])], 'tool_use');
svc.behave.openai = () => oDone([oCall([{ path: 'activity.md', content: 'GPT says ' + ANS.openai }])]);
const difficulty = makeDifficulty({ anthropicKey: 'ak', openaiKey: 'ok', fetchImpl: svc.fetchImpl });
const api = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: fakeAi, mailer: null, frontier: null, difficulty, config: { adminEmails: ['admin@cupel.test'] }, log: { error() {}, warn() {} } });
const U = (n, email, name) => ({ sub: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, email, user_metadata: { full_name: name } });
const admin = U(1, 'admin@cupel.test', 'Peter Owner'); const worker = U(2, 'w@cupel.test', 'Wanjiru Worker');
const call = async (user, method, path, body) => api.handle({ method, path, user, rawBody: body === undefined ? '' : JSON.stringify(body) });
const ok = (x) => x.status === 200;
for (const u of [admin, worker]) await call(u, 'GET', '/me');
const T = (code) => sql(`select id from app.paid_tasks where code = '${code}'`);
const S20 = T('S-0020'); const C5 = T('C-0005');
sql(`update app.task_solutions set solution = solution || ' ${SECRET}' where task_id = '${S20}'`);
// drive the worker until nothing is due, moving the clock: every step's wait is cut to now
const work = async (rounds = 12) => { for (let i = 0; i < rounds; i++) { sql(`update app.difficulty_runs set next_at = now() where status in ('waiting','working')`); const o = await api.runDifficulty({ windowMs: 13 * 60_000 }); if (!o.steps) break; } };

let r = await call(admin, 'GET', '/admin/difficulty');
// 2.9.5 changed the default plan to a ladder (the Opus screen, then Fable, then GPT, one at a time): this suite checks the 2.9.4 logic
// with the 2.9.4 plan (Fable and GPT, both at once), set below; test/v295_test.mjs checks the ladder
check('defaults: $100 a month, 3 attempts per model, the Opus screen then Fable 5.2 and GPT-6.2 Astra at maximum effort, the gate on, both providers reachable',
  ok(r) && r.body.cap_cents === 10000 && r.body.attempts === 3 && r.body.effort === 'max' && r.body.gate === true && r.body.models.map((m) => m.model).join() === 'claude-opus-5-5,claude-fable-5-2,gpt-6.2-astra' &&
  r.body.providers.anthropic && r.body.providers.openai && r.body.spent_cents === 0, r.body);
check('a worker cannot see it, change it or start a test', !ok(await call(worker, 'GET', '/admin/difficulty')) && !ok(await call(worker, 'PATCH', '/admin/difficulty/settings', { attempts: 1 })) && !ok(await call(worker, 'POST', '/admin/tasks/' + S20 + '/difficulty')));
r = await call(admin, 'PATCH', '/admin/difficulty/settings', { attempts: 2, parallel: 2, models: [{ provider: 'anthropic', model: 'claude-fable-5-2' }, { provider: 'openai', model: 'gpt-6.2-astra' }] });
check('the owner sets the attempts per model', ok(r) && r.body.attempts === 2 && r.body.parallel === 2);
check('a model name is checked', !ok(await call(admin, 'PATCH', '/admin/difficulty/settings', { models: [{ provider: 'anthropic', model: 'Claude Fable!' }] })) &&
  !ok(await call(admin, 'PATCH', '/admin/difficulty/settings', { models: [{ provider: 'google', model: 'gemini-4' }] })));
sql(`update app.paid_tasks set kind = 'project' where code = 'C-0001'`);   // stands in for client work
const proj = T('C-0001');
r = await call(admin, 'POST', '/admin/tasks/' + proj + '/difficulty');
check('client work is never sent to the solvers', r.status === 400 && /client work never goes/.test(r.body.error), r.body);
const noSol = T('S-0025'); sql(`delete from app.task_solutions where task_id = '${noSol}'`);
r = await call(admin, 'POST', '/admin/tasks/' + noSol + '/difficulty');
check('a task without a hidden solution cannot be tested', r.status === 400 && /hidden solution first/.test(r.body.error), r.body);

// ---- 1: every attempt fails: two rounds, then "resisted"
r = await call(admin, 'POST', '/admin/tasks/' + S20 + '/difficulty');
check('the owner starts a test', ok(r) && r.body.test_id, r.body);
const t1 = r.body.test_id;
check('round 1 has one attempt per model', sql(`select string_agg(provider || ':' || model || ':' || effort || ':' || round, ',' order by provider) from app.difficulty_runs where test_id = '${t1}'`) === 'anthropic:claude-fable-5-2:max:1,openai:gpt-6.2-astra:max:1');
r = await call(admin, 'POST', '/admin/tasks/' + S20 + '/difficulty');
check('a second test of the same task waits for the first', r.status === 400 && /already running/.test(r.body.error));
await work();
check('round 1 failed on both models, so round 2 ran, and then the test resisted', sql(`select status || '|' || verdict || '|' || round from app.difficulty_tests where id = '${t1}'`) === 'done|resisted|2',
  sql(`select status || '|' || coalesce(verdict, '-') || '|' || round || '|' || coalesce(note, '') from app.difficulty_tests where id = '${t1}'`));
check('four attempts, all failed and graded by Claude with the hidden solution', sql(`select count(*) || '|' || count(*) filter (where outcome = 'failed' and solved is false and reading is not null) from app.difficulty_runs where test_id = '${t1}'`) === '4|4' &&
  graded.length === 4 && graded.every((g) => g.hasSolution && g.strong === true && g.route.use === 'claude' && g.route.backup === null), graded);
check('the solvers never saw the hidden solution, and the starter bundle reached them', !svc.calls.some((c) => c.raw.includes(SECRET)) && svc.calls.some((c) => /decay|Decay/.test(c.raw) && c.raw.includes('starter_files')));
const spent = Number(sql(`select cents from app.difficulty_spend`));
check('what it cost is recorded on the attempts, the test and the month', spent > 0 && spent === Number(sql(`select sum(cost_cents) from app.difficulty_runs`)) && spent === Number(sql(`select cost_cents from app.difficulty_tests where id = '${t1}'`)), spent);
r = await call(admin, 'GET', '/admin/difficulty/' + t1);
check('the owner sees each attempt: the work, the grading, the key answers found and the cost (never the checkpoint)', ok(r) && r.body.verdict === 'resisted' && r.body.runs.length === 4 &&
  r.body.runs[0].attempt.files[0].path === 'activity.md' && r.body.runs[0].reading.suggested_score === 2 && r.body.runs[0].key_hits.total === 8 && !('state' in r.body.runs[0]) && !JSON.stringify(r.body).includes('"messages"'), r.body.runs && r.body.runs[0]);
r = await call(admin, 'GET', '/admin/tasks');
check('the Expert work page shows the latest verdict per task', ok(r) && r.body.difficulty[S20].latest.verdict === 'resisted' && r.body.difficulty[S20].testable === true && r.body.difficulty[proj].testable === false && r.body.difficulty_providers.openai === true);

// ---- 2: Claude solves it in round 1: the test ends at once, GPT's attempt in flight is collected but changes nothing
ANS.anthropic = 'CORRECT'; const graded2 = graded.length;
r = await call(admin, 'POST', '/admin/tasks/' + S20 + '/difficulty'); const t2 = r.body.test_id;
await work();
check('one solve ends the test: solved, no round 2', sql(`select status || '|' || verdict || '|' || round from app.difficulty_tests where id = '${t2}'`) === 'done|solved|1' && /claude-fable-5-2 solved it in round 1/.test(sql(`select note from app.difficulty_tests where id = '${t2}'`)));
check('the round\'s other attempt counts only if it finished first; a later one is collected and skipped', ['anthropic:solved,openai:skipped', 'anthropic:solved,openai:failed'].includes(sql(`select string_agg(provider || ':' || outcome, ',' order by provider) from app.difficulty_runs where test_id = '${t2}'`)) &&
  graded.length - graded2 <= 2 && sql(`select count(*) from app.difficulty_runs where test_id = '${t2}' and round = 2`) === '0', sql(`select string_agg(provider || ':' || coalesce(outcome, '-') || ':' || status, ',' order by provider) from app.difficulty_runs where test_id = '${t2}'`));
ANS.anthropic = 'wrong';

// ---- 3: an unsure grading leaves the verdict to the owner
ANS.openai = 'UNSURE'; sql(`update app.task_settings set difficulty_attempts = 1`);
r = await call(admin, 'POST', '/admin/tasks/' + S20 + '/difficulty'); const t3 = r.body.test_id;
await work();
check('an unsure grading makes the test inconclusive and says why', sql(`select verdict || '|' || note from app.difficulty_tests where id = '${t3}'`) === 'inconclusive|1 grading was not sure: settle it by hand.',
  sql(`select coalesce(verdict, '-') || '|' || coalesce(note, '') from app.difficulty_tests where id = '${t3}'`));
const unsureRun = sql(`select id from app.difficulty_runs where test_id = '${t3}' and outcome = 'unclear'`);
check('a worker cannot settle it, and a reason is needed', !ok(await call(worker, 'POST', '/admin/difficulty/runs/' + unsureRun + '/resolve', { outcome: 'failed', note: 'Wrong decay constant.' })) &&
  !ok(await call(admin, 'POST', '/admin/difficulty/runs/' + unsureRun + '/resolve', { outcome: 'failed', note: 'no' })));
r = await call(admin, 'POST', '/admin/difficulty/runs/' + unsureRun + '/resolve', { outcome: 'failed', note: 'The decay constant is wrong in section 2.' });
check('the owner settles it as failed: the test resisted', ok(r) && sql(`select verdict from app.difficulty_tests where id = '${t3}'`) === 'resisted' && sql(`select count(*) from app.audit_log where action = 'task.difficulty_settled'`) === '1', r.body);
ANS.openai = 'wrong';

// ---- 4: the work holds most of the exact answers but the grading failed it: unclear, not a fail
const keys = sql(`select array_to_string(key_values, ' ; ') from app.task_solutions where task_id = '${S20}'`);
ANS.anthropic = keys;
r = await call(admin, 'POST', '/admin/tasks/' + S20 + '/difficulty'); const t4 = r.body.test_id;
await work();
check('a failed grading of work that holds most exact answers is flagged and left unclear', sql(`select outcome || '|' || array_to_string(flags, ',') from app.difficulty_runs where test_id = '${t4}' and provider = 'anthropic'`) === 'unclear|most_answers_present' &&
  sql(`select verdict from app.difficulty_tests where id = '${t4}'`) === 'inconclusive');
ANS.anthropic = 'wrong';

// ---- 5: the gate
sql(`update app.paid_tasks set difficulty_required = true where id = '${C5}'`);
r = await call(admin, 'POST', '/admin/tasks/' + C5 + '/status', { status: 'open' });
check('a task that must pass cannot open before it resisted the test', r.status === 400 && /must resist the frontier difficulty test/.test(r.body.error), r.body);
r = await call(admin, 'POST', '/admin/tasks/' + C5 + '/difficulty'); const t5 = r.body.test_id;
await work();
check('a calibration task is tested the same way', sql(`select verdict from app.difficulty_tests where id = '${t5}'`) === 'resisted');
r = await call(admin, 'POST', '/admin/tasks/' + C5 + '/status', { status: 'open' });
check('once it resisted, it opens', ok(r) && sql(`select status from app.paid_tasks where id = '${C5}'`) === 'open', r.body);
const S23 = T('S-0023');
await call(admin, 'POST', '/admin/tasks/' + S23 + '/status', { status: 'draft' });
r = await call(admin, 'POST', '/admin/tasks/' + S23 + '/difficulty-gate', { required: true });
r = await call(admin, 'POST', '/admin/tasks/' + S23 + '/status', { status: 'open' });
check('the owner marks a task as needing the test; it then cannot reopen untested', r.status === 400);
check('a reason to open anyway must be a sentence', !ok(await call(admin, 'POST', '/admin/tasks/' + S23 + '/difficulty-gate', { override: 'ok' })));
await call(admin, 'POST', '/admin/tasks/' + S23 + '/difficulty-gate', { override: 'A known-hard benchmark task, tested by hand in October.' });
r = await call(admin, 'POST', '/admin/tasks/' + S23 + '/status', { status: 'open' });
check('with a recorded reason it opens, and both changes are in the audit log', ok(r) && sql(`select count(*) from app.audit_log where action in ('task.difficulty_required', 'task.difficulty_override')`) === '2');
r = await call(admin, 'PATCH', '/admin/difficulty/settings', { gate: false });
sql(`update app.paid_tasks set difficulty_override = null, status = 'draft' where id = '${S23}'`);
check('with the gate switched off, the mark does not stop opening', ok(await call(admin, 'POST', '/admin/tasks/' + S23 + '/status', { status: 'open' })));
await call(admin, 'PATCH', '/admin/difficulty/settings', { gate: true });

// ---- 6: stopping, and the monthly cap
r = await call(admin, 'POST', '/admin/tasks/' + S20 + '/difficulty'); const t6 = r.body.test_id;
await api.runDifficulty({ windowMs: 13 * 60_000 });   // both attempts sent, waiting on the models
check('a worker cannot stop a test', !ok(await call(worker, 'POST', '/admin/difficulty/' + t6 + '/stop')));
r = await call(admin, 'POST', '/admin/difficulty/' + t6 + '/stop');
check('the owner stops it: attempts in flight are dropped, nothing more is sent', ok(r) && sql(`select status || '|' || verdict from app.difficulty_tests where id = '${t6}'`) === 'stopped|inconclusive' &&
  sql(`select count(*) from app.difficulty_runs where test_id = '${t6}' and status = 'skipped'`) === '2');
const before = svc.calls.length; await work();
check('the worker leaves a stopped test alone', svc.calls.length === before);
const nowSpent = Number(sql(`select cents from app.difficulty_spend`));
await call(admin, 'PATCH', '/admin/difficulty/settings', { cap_cents: nowSpent + 600 });
r = await call(admin, 'POST', '/admin/tasks/' + S20 + '/difficulty');
check('a test needs the budget for a whole round left this month (2.9.5: every cap of the plan)', r.status === 400 && /not enough of this month's difficulty budget is left/.test(r.body.error), r.body);
await call(admin, 'PATCH', '/admin/difficulty/settings', { cap_cents: nowSpent + 3000, attempts: 3 });   // 2.9.5: one round = two $15 caps
r = await call(admin, 'POST', '/admin/tasks/' + S20 + '/difficulty'); const t7 = r.body.test_id;
await work();
check('when the budget runs out between rounds, the test stops and says how far it got', sql(`select status || '|' || verdict from app.difficulty_tests where id = '${t7}'`) === 'stopped|inconclusive' &&
  /cannot pay for round 2 of 3/.test(sql(`select note from app.difficulty_tests where id = '${t7}'`)), sql(`select status || '|' || coalesce(verdict, '-') || '|' || coalesce(note, '') from app.difficulty_tests where id = '${t7}'`));
r = await call(admin, 'GET', '/admin/difficulty');
check('the overview lists the tests, this month\'s spending and what is left', ok(r) && r.body.tests.length === 7 && r.body.spent_cents === Number(sql(`select cents from app.difficulty_spend`)) && r.body.months.length === 1 && r.body.left_cents >= 0, r.body.left_cents);

// ---- 7: failures: a step error is tried again; the third in a row ends the attempt and the test
await call(admin, 'PATCH', '/admin/difficulty/settings', { cap_cents: 100000, attempts: 1 });
const realBehave = svc.behave.openai;
svc.behave.createStatus.openai = () => ({ status: 503, message: 'overloaded' });
r = await call(admin, 'POST', '/admin/tasks/' + S20 + '/difficulty'); const t8 = r.body.test_id;
await work(1);
check('a busy service is tried again later, with the error shown', sql(`select status || '|' || errors || '|' || (error like '%503%') from app.difficulty_runs where test_id = '${t8}' and provider = 'openai'`) === 'waiting|1|true');
await work(4);
check('the third error in a row ends the attempt and the test, inconclusive, naming the model', sql(`select status from app.difficulty_runs where test_id = '${t8}' and provider = 'openai'`) === 'error' &&
  /The attempt by gpt-6.2-astra ended with an error/.test(sql(`select note from app.difficulty_tests where id = '${t8}'`)), sql(`select coalesce(note, '') from app.difficulty_tests where id = '${t8}'`));
svc.behave.createStatus.openai = null; svc.behave.openai = realBehave;
check('the worker never left an attempt leased', sql(`select count(*) from app.difficulty_runs where lease_until > now()`) === '0');

// ---- 8: without an OpenAI key, Claude alone
const apiNoGpt = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: fakeAi, mailer: null, difficulty: makeDifficulty({ anthropicKey: 'ak', fetchImpl: svc.fetchImpl }), config: { adminEmails: ['admin@cupel.test'] }, log: { error() {}, warn() {} } });
r = await apiNoGpt.handle({ method: 'POST', path: '/admin/tasks/' + S20 + '/difficulty', user: admin, rawBody: '' });
check('without OPENAI_API_KEY, the test runs with Claude only', r.status === 200 && sql(`select string_agg(provider, ',') from app.difficulty_runs where test_id = '${r.body.test_id}'`) === 'anthropic', r.body);

console.log(failed ? `${failed} FAILED, ${passed} passed` : `ALL 2.9.4 TESTS PASSED (${passed})`);
process.exit(failed ? 1 : 0);
