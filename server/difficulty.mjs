// Cupel 2.9.4: the solvers of the frontier difficulty test. The strongest models attempt a task as agents, each with a Python sandbox:
//   Anthropic: Claude (claude-fable-5-2 by default) through the Message Batches API (half price; the batch worker runs the same server-side
//              agent loop as a normal request), adaptive thinking at the test's effort, the code execution tool, and a submit_answer tool.
//              A turn that pauses (pause_turn) is continued in the same container; a turn that ends without submit_answer is nudged once.
//   OpenAI:    GPT-6.2 (gpt-6.2-astra by default) through the Responses API in background mode, reasoning at the test's effort, the code
//              interpreter, and a submit_answer function. A response that ends without the call is nudged once (previous_response_id).
// Each call of step() does one short thing (send a turn, or look whether it is done and collect it) and returns the new checkpoint, so a
// 15-minute background function never waits on a model: the state lives in the database between steps.
// What leaves Cupel here: the task statement and its starter files. Never the hidden solution: Claude grades the work afterwards (api.mjs).
// Keys come only from the environment (ANTHROPIC_API_KEY, OPENAI_API_KEY); none is ever stored, logged or shown.

import { readZip, readEntry } from './tasks.mjs';
import { PRICES } from './frontier.mjs';

export const EFFORTS = ['max', 'xhigh', 'high'];
const clip = (s, n) => String(s == null ? '' : s).slice(0, n);

export const AGENT_SYSTEM = `You are a top expert attempting a hard task, working as an agent. You have a Python sandbox (code execution, no internet).
Use it as much as you need: build the files, compute, test your work against the examples and against cases you construct yourself, and check
every number before you hand anything in. Your work will be graded strictly against hidden expected results and hidden cases, so the details
the task states (formats, rounding, edge cases, file names) matter as much as the method.
Do not ask questions. Where the task is ambiguous, choose the most reasonable reading and say so in the note.
When you are done, call submit_answer exactly once with every required file and its full content, and a short note.`;

export const NUDGE = 'You have not handed in your work. Call submit_answer now with every required file and its full content (your best version), and a short note.';

const FILES_SCHEMA = {
  type: 'object',
  properties: {
    files: { type: 'array', description: 'every file of the deliverable', items: { type: 'object', properties: { path: { type: 'string', description: 'the file name the task asks for' }, content: { type: 'string', description: 'the whole file' } }, required: ['path', 'content'] } },
    note: { type: 'string', description: 'at most five sentences: assumptions and anything you are unsure of' },
  },
  required: ['files'],
};
const SUBMIT_TOOL = { name: 'submit_answer', description: 'Hand in your final work. Call it once, at the end, with every required file in full.', input_schema: FILES_SCHEMA };
const CODE_TOOL = { type: 'code_execution_20260521', name: 'code_execution' };
const SUBMIT_FN = { type: 'function', name: 'submit_answer', description: SUBMIT_TOOL.description, parameters: FILES_SCHEMA, strict: false };

// the starter file as text the model can rebuild in its sandbox: text files whole (within a budget), binary files named only
export function starterFiles(starter, { budget = 200_000, perFile = 120_000 } = {}) {
  if (!starter || !starter.b64) return { files: [], skipped: [] };
  const buf = Buffer.from(starter.b64, 'base64');
  const out = []; const skipped = []; let used = 0;
  const take = (path, b) => {
    const text = b.toString('utf8');
    if (/\u0000/.test(text.slice(0, 4000))) { skipped.push(path + ' (binary)'); return; }
    const room = Math.min(perFile, budget - used);
    if (room <= 0) { skipped.push(path + ' (over the size budget)'); return; }
    out.push({ path: text.length > room ? path + ' (cut at ' + room + ' characters)' : path, text: text.slice(0, room) }); used += Math.min(text.length, room);
  };
  let entries = null;
  try { entries = readZip(buf); } catch { entries = null; }
  if (!entries) { take(String(starter.name || 'starter'), buf); return { files: out, skipped }; }
  for (const e of entries.filter((x) => !x.dir && !/(^|\/)(__MACOSX\/|\.DS_Store$)/.test(x.path) && !x.encrypted).sort((a, b) => a.path.localeCompare(b.path))) {
    let b;
    try { b = readEntry(buf, e, 2_000_000); } catch { skipped.push(e.path + ' (could not be read)'); continue; }
    take(e.path, b);
  }
  return { files: out, skipped };
}

export function agentPrompt(task, starter = { files: [], skipped: [] }) {
  const reqs = (task.requirements || []).map((r) => `- ${r.id}: ${r.text}`).join('\n');
  const rubric = (task.rubric || []).map((c) => `- ${c.criterion}${c.weight ? ' (weight ' + c.weight + ')' : ''}`).join('\n');
  const files = (starter.files || []).map((f) => `<file path="${String(f.path).replace(/"/g, "'")}">\n${f.text}\n</file>`).join('\n');
  return `<task>
Title: ${task.title}
Field: ${task.domain || ''}  Level: ${task.level || ''}
Problem statement:
${task.instructions}
${task.context ? '\nContext:\n' + task.context + '\n' : ''}
Requirements:
${reqs || '(none listed)'}
${task.examples ? '\nExamples or test cases:\n' + task.examples + '\n' : ''}${task.constraints ? '\nConstraints:\n' + task.constraints + '\n' : ''}
Deliverable:
${task.deliverable}
Required files: ${(task.required_files || []).join(', ') || 'none listed'}
Scoring criteria:
${rubric || '(none listed)'}
</task>
${files ? `<starter_files>
The task comes with these files. Write them into your sandbox with code if you need them there.
${files}
</starter_files>
` : ''}${(starter.skipped || []).length ? 'Starter files not shown here: ' + starter.skipped.join(', ') + '\n' : ''}Do the task, then call submit_answer.`;
}

// the files handed in, in a fixed shape
export function normalizeSubmission(input) {
  const j = input && typeof input === 'object' ? input : {};
  const files = (Array.isArray(j.files) ? j.files : []).filter((f) => f && typeof f.path === 'string' && typeof f.content === 'string')
    .slice(0, 30).map((f) => ({ path: f.path.replace(/^[/\\]+/, '').slice(0, 200), content: f.content.slice(0, 200_000) }));
  return { files, note: clip(typeof j.note === 'string' ? j.note : '', 1500) };
}
// work given as JSON in plain text ({"files": [...]}), when a model answers without the tool
export function filesFromText(text) {
  const s = String(text || ''); const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { const n = normalizeSubmission(JSON.parse(s.slice(a, b + 1))); return n.files.length ? n : null; } catch { return null; }
}

// how many of the task's exact answers (the hidden solution's key values) appear in the work: a check on the grading, never shown to workers
const norm = (s) => String(s || '').toLowerCase().replace(/[, ]/g, '').replace(/\s+/g, ' ').trim();
export function keyHits(attempt, keyValues) {
  const kv = (Array.isArray(keyValues) ? keyValues : []).map(norm).filter((x) => x.length >= 2);
  if (!kv.length) return { found: 0, total: 0 };
  const hay = norm([...(attempt.files || []).map((f) => f.content), attempt.note || ''].join('\n'));
  return { found: kv.filter((k) => hay.includes(k)).length, total: kv.length };
}

// the outcome of a reading against the hidden solution. Unsure readings are left to the owner, so a task is never called hard on a doubtful grading.
export function outcomeOf(r) {
  if (!r || !Number.isInteger(r.suggested_score)) return 'unclear';
  const reqs = r.requirements || [];
  const gaps = reqs.filter((x) => x.verdict === 'not_met' || x.verdict === 'partly');
  const unsure = reqs.filter((x) => x.verdict === 'cannot_tell');
  if (r.confidence === 'low') return 'unclear';
  if (gaps.length || r.suggested_score < 3) return 'failed';
  if (unsure.length > 1) return 'unclear';
  return 'solved';
}

// USD cents for one response. Anthropic batches cost half. OpenAI reports cached input inside input_tokens; a code interpreter
// container session costs about 3 cents.
// 2.9.5: Anthropic cache reads are priced per model as billed (Fable and Mythos 0.025x the input price, Opus and Sonnet 5.5 0.05x, others 0.1x);
// cache writes 1.25x (5 minutes) or 2x (1 hour), from usage.cache_creation when the API breaks them down.
export const OPENAI_PRICES = { 'gpt-6.2-astra': [800, 4000], 'gpt-6.2-sol': [200, 1000], 'gpt-6.2': [800, 4000], 'gpt-6-astra': [1000, 5000] };
const CACHE_READ = [['claude-fable', 0.025], ['claude-mythos', 0.025], ['claude-opus-5-5', 0.05], ['claude-sonnet-5-5', 0.05]];
export const cacheReadMultiplier = (model) => (CACHE_READ.find(([k]) => String(model || '').startsWith(k)) || [null, 0.1])[1];
export function costOf(provider, model, usage, { batch = false, containers = 0 } = {}) {
  if (!usage) return 0;
  if (provider === 'openai') {
    const key = Object.keys(OPENAI_PRICES).sort((a, b) => b.length - a.length).find((k) => String(model || '').startsWith(k));
    const [pin, pout] = OPENAI_PRICES[key] || [1000, 5000];
    const cached = (usage.input_tokens_details && usage.input_tokens_details.cached_tokens) || 0;
    const input = Math.max(0, (usage.input_tokens || 0) - cached) + 0.1 * cached;
    return Math.ceil((input * pin + (usage.output_tokens || 0) * pout) / 1e6 + 3 * containers);
  }
  const key = Object.keys(PRICES).find((k) => String(model || '').startsWith(k));
  const [pin, pout] = PRICES[key] || [800, 4000];
  const cc = usage.cache_creation && typeof usage.cache_creation === 'object' ? usage.cache_creation : null;
  const w1h = (cc && cc.ephemeral_1h_input_tokens) || 0;
  const w5m = Math.max(0, (usage.cache_creation_input_tokens || 0) - w1h);
  const input = (usage.input_tokens || 0) + 1.25 * w5m + 2 * w1h + cacheReadMultiplier(model) * (usage.cache_read_input_tokens || 0);
  return Math.ceil(((input * pin + (usage.output_tokens || 0) * pout) / 1e6) * (batch ? 0.5 : 1));
}
const addUsage = (u, add, turns = 1) => {
  const g = (o, k) => (o && o[k]) || 0;
  const cachedIn = add && add.input_tokens_details ? g(add.input_tokens_details, 'cached_tokens') : 0;
  return { input_tokens: g(u, 'input_tokens') + g(add, 'input_tokens'), output_tokens: g(u, 'output_tokens') + g(add, 'output_tokens'), turns: g(u, 'turns') + turns,
    cache_read_tokens: g(u, 'cache_read_tokens') + g(add, 'cache_read_input_tokens') + cachedIn, cache_write_tokens: g(u, 'cache_write_tokens') + g(add, 'cache_creation_input_tokens') };
};
// an account with no credit left: nothing will work until it is topped up, so the attempt ends at once instead of being tried again
const NO_CREDIT = /credit balance|insufficient[_ ]quota|exceeded your current quota|billing|payment required/i;

class StepError extends Error {
  constructor(message, { permanent = false, state = null, status = 0, apiMessage = '', code = '' } = {}) { super(message); this.permanent = permanent; this.state = state; this.status = status; this.apiMessage = apiMessage; this.code = code; }
}
const lowerEffort = (e) => EFFORTS[EFFORTS.indexOf(e) + 1] || null;

export function makeDifficulty({ anthropicKey = '', anthropicBase = '', openaiKey = '', openaiBase = '', openaiTier = '', fetchImpl = (...a) => fetch(...a),
  maxOutput = 128000, maxTurns = 10, timeoutMs = 60_000, now = () => Date.now(), cacheTtl = '5m' } = {}) {
  const aBase = String(anthropicBase || 'https://api.anthropic.com').replace(/\/+$/, '');
  const oBase = String(openaiBase || 'https://api.openai.com').replace(/\/+$/, '');
  const has = (p) => Boolean(p === 'anthropic' ? anthropicKey : p === 'openai' ? openaiKey : false);

  async function http(provider, method, path, body, { text = false } = {}) {
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs);
    const headers = provider === 'anthropic' ? { 'x-api-key': anthropicKey, 'anthropic-version': '2023-06-01' } : { authorization: 'Bearer ' + openaiKey };
    if (body) headers['content-type'] = 'application/json';
    let res;
    const who = provider === 'anthropic' ? 'the Anthropic API' : 'the OpenAI API';
    try { res = await fetchImpl((provider === 'anthropic' ? aBase : oBase) + path, { method, signal: ctl.signal, headers, body: body ? JSON.stringify(body) : undefined }); }
    catch (e) { throw new StepError(e && e.name === 'AbortError' ? who + ' took too long to answer' : who + ' could not be reached'); }
    finally { clearTimeout(timer); }
    if (res.ok && text) return res.text();
    let j = {}; try { j = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) {
      const msg = String((j && j.error && (j.error.message || (j.error.error && j.error.error.message) || j.error.code)) || '');
      if ([400, 402, 403, 429].includes(res.status) && NO_CREDIT.test(msg + ' ' + ((j && j.error && (j.error.type || j.error.code)) || ''))) {
        throw new StepError('the ' + (provider === 'anthropic' ? 'Anthropic' : 'OpenAI') + ' account has no credit left: top it up, then run the test again', { permanent: true, status: res.status, apiMessage: msg, code: 'no_credit' });
      }
      // a wrong key or a request the API will never accept ends the attempt; a busy or failing service is tried again later
      const permanent = [400, 401, 403, 404, 422].includes(res.status);
      throw new StepError(who + ' answered ' + res.status + (msg ? ': ' + msg.slice(0, 200) : ''), { permanent, status: res.status, apiMessage: msg });
    }
    return j;
  }

  // ---------- Anthropic: one batch request per turn ----------
  async function anthropicStep(run) {
    const st = { phase: 'submit', turns: 0, nudged: false, effort: run.effort, ...(run.state || {}) };
    if (!st.messages) st.messages = [{ role: 'user', content: agentPrompt(run.task, starterFiles(run.starter)) }];
    if (st.phase === 'submit') {
      // 2.9.5: the conversation is cached (automatic caching moves the breakpoint forward as the agent works), so each step of the agent
      // re-reads its history at the cache price instead of the full price
      const params = { model: run.model, max_tokens: maxOutput, system: AGENT_SYSTEM, tools: [CODE_TOOL, SUBMIT_TOOL], tool_choice: { type: 'auto' },
        messages: st.messages, output_config: { effort: st.effort }, ...(st.container ? { container: st.container } : {}),
        ...(st.nocache ? {} : { cache_control: cacheTtl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' } }) };
      const custom = 'r' + String(run.id).replace(/[^a-zA-Z0-9]/g, '').slice(0, 40) + 't' + st.turns;
      let j;
      try { j = await http('anthropic', 'POST', '/v1/messages/batches', { requests: [{ custom_id: custom, params }] }); }
      catch (e) {
        const lower = lowerEffort(st.effort);
        if (e.status === 400 && !st.nocache && /cache_control|cach/i.test(e.apiMessage)) return { state: { ...st, nocache: true }, next_seconds: 0, cost_cents: 0, usage: run.usage };
        if (e.status === 400 && lower && /effort|output_config/i.test(e.apiMessage)) return { state: { ...st, effort: lower }, next_seconds: 0, cost_cents: 0, usage: run.usage };
        e.state = st; throw e;
      }
      return { state: { ...st, phase: 'poll', batch_id: j.id, custom_id: custom, submitted_at: now() }, next_seconds: 120, cost_cents: 0, usage: run.usage };
    }
    // poll: is the batch done? then collect this turn
    const b = await http('anthropic', 'GET', '/v1/messages/batches/' + encodeURIComponent(st.batch_id));
    if (b.processing_status !== 'ended') {
      if (now() - (st.submitted_at || now()) > 25 * 3600e3) throw new StepError('the batch did not finish within 25 hours', { permanent: true });
      return { state: st, next_seconds: 180, cost_cents: 0, usage: run.usage };
    }
    const lines = String(await http('anthropic', 'GET', '/v1/messages/batches/' + encodeURIComponent(st.batch_id) + '/results', null, { text: true })).split('\n').filter((l) => l.trim());
    let hit = null;
    for (const l of lines) { try { const x = JSON.parse(l); if (x && x.custom_id === st.custom_id) { hit = x; break; } } catch { /* a broken line */ } }
    const res = (hit && hit.result) || {};
    const resend = { ...st, phase: 'submit' };
    if (!hit || res.type === 'canceled' || res.type === 'expired') throw new StepError('the batch ' + (hit ? res.type : 'ended without this turn') + ': sending the turn again', { state: resend });
    if (res.type === 'errored') {
      const inner = (res.error && (res.error.error || res.error)) || {};
      const msg = String(inner.message || inner.type || 'error');
      if (NO_CREDIT.test(msg)) throw new StepError('the Anthropic account has no credit left: top it up, then run the test again', { permanent: true, code: 'no_credit' });
      if (inner.type === 'invalid_request_error') {
        const lower = lowerEffort(st.effort);
        if (!st.nocache && /cache_control|cach/i.test(msg)) return { state: { ...resend, nocache: true }, next_seconds: 0, cost_cents: 0, usage: run.usage };
        if (lower && /effort|output_config/i.test(msg)) return { state: { ...resend, effort: lower }, next_seconds: 0, cost_cents: 0, usage: run.usage };
        throw new StepError('the Anthropic API refused the request: ' + msg.slice(0, 200), { permanent: true });
      }
      throw new StepError('the turn failed (' + msg.slice(0, 160) + '): sending it again', { state: resend });
    }
    const m = res.message || {};
    const cost = costOf('anthropic', m.model || run.model, m.usage, { batch: true });
    const usage = addUsage(run.usage, m.usage);
    const s2 = { ...st, turns: st.turns + 1, ...(m.container && m.container.id ? { container: m.container.id } : {}) };
    const content = Array.isArray(m.content) ? m.content : [];
    const done = (result) => ({ state: { phase: 'grade', turns: s2.turns, effort: s2.effort }, next_seconds: 0, cost_cents: cost, usage, result });
    const sub = content.find((c) => c && c.type === 'tool_use' && c.name === 'submit_answer');
    if (sub) {
      const att = normalizeSubmission(sub.input);
      if (att.files.length) return done({ kind: 'answer', attempt: { ...att, finish: 'submitted' } });
    }
    if (m.stop_reason === 'refusal') return done({ kind: 'refused', reason: 'Claude declined the task' });
    if (m.stop_reason === 'pause_turn') {
      if (s2.turns >= maxTurns) return done({ kind: 'no_answer', reason: 'it was still working after ' + s2.turns + ' turns' });
      return { state: { ...s2, phase: 'submit', messages: [...st.messages, { role: 'assistant', content }] }, next_seconds: 0, cost_cents: cost, usage };
    }
    const text = content.filter((c) => c && c.type === 'text').map((c) => c.text).join('\n');
    const parsed = filesFromText(text);
    if (parsed) return done({ kind: 'answer', attempt: { ...parsed, finish: 'text_json' } });
    if (['end_turn', 'tool_use'].includes(m.stop_reason) && !st.nudged && s2.turns < maxTurns) {
      // a submit_answer call without files needs its tool result before the nudge
      const reply = sub ? [{ type: 'tool_result', tool_use_id: sub.id, content: 'No files were given.', is_error: true }, { type: 'text', text: NUDGE }] : NUDGE;
      return { state: { ...s2, phase: 'submit', nudged: true, messages: [...st.messages, { role: 'assistant', content }, { role: 'user', content: reply }] }, next_seconds: 0, cost_cents: cost, usage };
    }
    if (text.trim()) return done({ kind: 'answer', attempt: { files: [{ path: 'answer.md', content: text.slice(0, 200_000) }], note: 'The model answered in text instead of calling submit_answer.', finish: 'text' } });
    return done({ kind: 'no_answer', reason: m.stop_reason === 'max_tokens' ? 'it reached the output limit without handing in work' : 'it ended without handing in work' });
  }

  // ---------- OpenAI: background responses ----------
  async function openaiStep(run) {
    const st = { phase: 'submit', turns: 0, nudged: false, effort: run.effort, tier: openaiTier || '', ...(run.state || {}) };
    if (!st.prompt) st.prompt = agentPrompt(run.task, starterFiles(run.starter));
    if (st.phase === 'submit') {
      const input = st.previous_id ? (st.pending_call ? [{ type: 'function_call_output', call_id: st.pending_call, output: 'Those arguments were not valid JSON.' }, { role: 'user', content: NUDGE }] : [{ role: 'user', content: NUDGE }])
        : [{ role: 'user', content: st.prompt }];
      const body = { model: run.model, instructions: AGENT_SYSTEM, input, tools: [{ type: 'code_interpreter', container: { type: 'auto' } }, SUBMIT_FN], tool_choice: 'auto',
        reasoning: { effort: st.effort }, max_output_tokens: maxOutput, background: true, store: true,
        ...(st.previous_id ? { previous_response_id: st.previous_id } : {}), ...(st.tier ? { service_tier: st.tier } : {}) };
      let j;
      try { j = await http('openai', 'POST', '/v1/responses', body); }
      catch (e) {
        if (e.status === 400 && st.tier && /service_tier|tier/i.test(e.apiMessage)) return { state: { ...st, tier: '' }, next_seconds: 0, cost_cents: 0, usage: run.usage };
        const lower = lowerEffort(st.effort);
        if (e.status === 400 && lower && /effort|reasoning/i.test(e.apiMessage)) return { state: { ...st, effort: lower }, next_seconds: 0, cost_cents: 0, usage: run.usage };
        e.state = st; throw e;
      }
      return { state: { ...st, phase: 'poll', response_id: j.id, pending_call: null, submitted_at: now() }, next_seconds: 90, cost_cents: 0, usage: run.usage };
    }
    const r = await http('openai', 'GET', '/v1/responses/' + encodeURIComponent(st.response_id));
    if (r.status === 'queued' || r.status === 'in_progress') {
      if (now() - (st.submitted_at || now()) > 6 * 3600e3) {
        try { await http('openai', 'POST', '/v1/responses/' + encodeURIComponent(st.response_id) + '/cancel'); } catch { /* it is dropped either way */ }
        throw new StepError('the response did not finish within 6 hours', { permanent: true });
      }
      return { state: st, next_seconds: 120, cost_cents: 0, usage: run.usage };
    }
    const items = Array.isArray(r.output) ? r.output : [];
    const containers = new Set(items.filter((i) => i && i.type === 'code_interpreter_call').map((i) => i.container_id || 'c')).size;
    const cost = costOf('openai', r.model || run.model, r.usage, { containers });
    if (r.status === 'failed' || r.status === 'cancelled') {
      const msg = String((r.error && (r.error.message || r.error.code)) || r.status);
      const err = NO_CREDIT.test(msg + ' ' + ((r.error && r.error.code) || ''))
        ? new StepError('the OpenAI account has no credit left: top it up, then run the test again', { permanent: true, code: 'no_credit' })
        : new StepError('the response ' + r.status + ' (' + msg.slice(0, 160) + '): sending it again', { state: { ...st, phase: 'submit' } });
      err.cost = cost; throw err;
    }
    const usage = addUsage(run.usage, r.usage);
    const s2 = { ...st, turns: st.turns + 1 };
    const done = (result) => ({ state: { phase: 'grade', turns: s2.turns, effort: s2.effort }, next_seconds: 0, cost_cents: cost, usage, result });
    const call = items.find((i) => i && i.type === 'function_call' && i.name === 'submit_answer');
    if (call) {
      let args = null; try { args = JSON.parse(call.arguments || ''); } catch { args = null; }
      const att = normalizeSubmission(args);
      if (att.files.length) return done({ kind: 'answer', attempt: { ...att, finish: 'submitted' } });
    }
    const parts = items.filter((i) => i && i.type === 'message').flatMap((i) => (Array.isArray(i.content) ? i.content : []));
    if (!call && parts.some((c) => c && c.type === 'refusal')) return done({ kind: 'refused', reason: 'GPT declined the task' });
    const text = parts.filter((c) => c && c.type === 'output_text').map((c) => c.text).join('\n');
    const parsed = filesFromText(text);
    if (parsed) return done({ kind: 'answer', attempt: { ...parsed, finish: 'text_json' } });
    if (r.status === 'completed' && !st.nudged && s2.turns < maxTurns) {
      return { state: { ...s2, phase: 'submit', nudged: true, previous_id: r.id, pending_call: call ? call.call_id : null }, next_seconds: 0, cost_cents: cost, usage };
    }
    if (text.trim()) return done({ kind: 'answer', attempt: { files: [{ path: 'answer.md', content: text.slice(0, 200_000) }], note: 'The model answered in text instead of calling submit_answer.', finish: 'text' } });
    const why = r.incomplete_details && r.incomplete_details.reason;
    return done({ kind: 'no_answer', reason: r.status === 'incomplete' ? 'it stopped (' + (why || 'incomplete') + ') without handing in work' : 'it ended without handing in work' });
  }

  return {
    has,
    providers: () => ({ anthropic: has('anthropic'), openai: has('openai') }),
    // one step of one attempt. Returns { state, next_seconds, cost_cents, usage, result? }; result: { kind: 'answer', attempt } | { kind: 'no_answer', reason } |
    // { kind: 'refused', reason }. Throws a StepError: permanent ends the attempt; otherwise err.state (if any) is saved and the step is tried again.
    async step(run) {
      if (!has(run.provider)) throw new StepError((run.provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY') + ' is not set in Netlify', { permanent: true });
      return run.provider === 'openai' ? openaiStep(run) : anthropicStep(run);
    },
  };
}
