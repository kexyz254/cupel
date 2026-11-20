// Cupel 2.8: DeepSeek next to Claude, the AI-use policy for paid work, and email Cupel sends itself.
// Part 1 checks makeAi's routing against a stubbed HTTP layer. Part 2 runs the API against a fresh local database with stand-ins for the
// two providers and the email service: the four switches, client work kept on Claude, the second opinion and holds, the declaration of
// AI tools at hand-in, AI help per order, the Task Check route, sending from the Email desk, automatic nudges and unsubscribing.
// Run: node test/v28_test.mjs
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { connect } from './lib/pgwire.mjs';
import { makeZip } from './lib/zipw.mjs';
import { createApi } from '../server/api.mjs';
import { makeDb } from '../server/db.mjs';
import { makeAi } from '../server/ai.mjs';
import { unsubscribeToken, unsubscribeOk, nudgeEmail, makeMailer } from '../server/mail.mjs';

let passed = 0; let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS: ' + name); } else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 700) : '')); }
}

// ===== part 1: makeAi with two providers =====
const READING = { summary: 'ok', requirements: [{ id: 'R1', verdict: 'met', note: 'fine' }], criteria: [], issues: [], suggested_score: 4, confidence: 'high', reviewer_notes: '' };
let sent = []; let claudeDown = false; let dsDown = false;
const stub = async (url, opts) => {
  const body = JSON.parse(opts.body); sent.push({ url, key: opts.headers['x-api-key'], body });
  const ds = url.startsWith('https://api.deepseek.com/anthropic');
  if ((ds && dsDown) || (!ds && claudeDown)) return { ok: false, status: 529, json: async () => ({ error: { type: 'overloaded_error', message: 'Overloaded' } }) };
  if (body.messages[0].content === 'Reply with the single word: ready') return { ok: true, status: 200, json: async () => ({ model: body.model, content: [{ type: 'text', text: 'ready' }] }) };
  return { ok: true, status: 200, json: async () => ({ model: body.model, content: [{ type: 'tool_use', name: 'record_reading', input: READING }] }) };
};
const task = { title: 'T', instructions: 'Do it', deliverable: 'A zip', rubric: [], requirements: [{ id: 'R1', text: 'It works' }] };
const both = makeAi({ apiKey: 'claude-key', deepseekKey: 'ds-key', fetchImpl: stub });
let r = await both.firstLook({ task, files: [], manifest: [] });
check('with no route a reading goes to Claude, as before', r.provider === 'claude' && sent[0].url === 'https://api.anthropic.com/v1/messages' && sent[0].key === 'claude-key' && sent[0].body.model === 'claude-haiku-5-5' && sent[0].body.tool_choice.type === 'tool', sent[0]);
sent = [];
r = await both.firstLook({ task, files: [], manifest: [] }, { use: 'deepseek', backup: 'claude' });
check('a DeepSeek reading goes to its Anthropic-compatible endpoint with its own key, the quick model, and tool_choice auto', r.provider === 'deepseek' && !r.backup_for &&
  sent[0].url === 'https://api.deepseek.com/anthropic/v1/messages' && sent[0].key === 'ds-key' && sent[0].body.model === 'deepseek-flash' && sent[0].body.tool_choice.type === 'auto' && sent.length === 1, sent);
sent = [];
r = await both.firstLook({ task, files: [], manifest: [], strong: true }, { use: 'deepseek' });
check('the strong DeepSeek reading uses deepseek-v4-pro with room to think', sent[0].body.model === 'deepseek-v4-pro' && sent[0].body.max_tokens === 32000, sent[0].body);
sent = []; claudeDown = true;
r = await both.firstLook({ task, files: [], manifest: [] }, { use: 'claude', backup: 'deepseek' });
check('when Claude fails, the backup answers and says for whom and why', r.provider === 'deepseek' && r.backup_for === 'claude' && /529/.test(r.backup_reason) && sent.length === 2, r);
let err = null; try { await both.firstLook({ task, files: [], manifest: [] }, { use: 'claude', backup: null }); } catch (e) { err = e; }
check('without a backup the failure stands', err && /529/.test(err.message));
dsDown = true; err = null; try { await both.gradeAssessment({ template: { title: 'T', code: 'x', version: '1', brief: {}, rubric: [{ id: 'c1', weight: 1 }] }, key: { defects: [] }, answers: {} }, { use: 'claude', backup: 'deepseek' }); } catch (e) { err = e; }
check('when both fail, the error names both', err && /backup \(DeepSeek\) also failed/.test(err.message), err && err.message);
claudeDown = false; dsDown = false;
const onlyClaude = makeAi({ apiKey: 'claude-key', fetchImpl: stub }); sent = [];
r = await onlyClaude.firstLook({ task, files: [], manifest: [] }, { use: 'deepseek', backup: 'claude' });
check('with no DeepSeek key, a DeepSeek route quietly runs on Claude', r.provider === 'claude' && !r.backup_for && sent[0].key === 'claude-key' && onlyClaude.deepseekConfigured === false, r);
const pv = both.providers();
check('providers() shows models and whether a key is set, never a key', pv.claude.configured && pv.deepseek.configured && pv.deepseek.strong === 'deepseek-v4-pro' && !JSON.stringify(pv).includes('ds-key') && !JSON.stringify(pv).includes('claude-key'), pv);
sent = []; const ping = await both.ping('deepseek');
check('the connection test asks both DeepSeek models for one word, without thinking', ping.ok && ping.fast.ok && ping.strong.ok && sent.length === 2 && sent[0].body.thinking && sent[0].body.thinking.type === 'disabled', ping);
check('a provider without a key says so on the test', (await onlyClaude.ping('deepseek')).error === 'no key is set');
sent = [];
const at = await both.attempt({ task: { ...task, required_files: ['a.py'] } });
check('Test with AI stays on Claude', at.provider === 'claude' && sent[0].url.startsWith('https://api.anthropic.com'), sent[0] && sent[0].url);

// ===== part 1b: email helpers =====
const tok = unsubscribeToken('s3cret', '00000000-0000-4000-8000-000000000071');
check('an unsubscribe link is signed per person and cannot be forged', unsubscribeOk('s3cret', '00000000-0000-4000-8000-000000000071', tok) && !unsubscribeOk('s3cret', '00000000-0000-4000-8000-000000000072', tok) && !unsubscribeOk('other', '00000000-0000-4000-8000-000000000071', tok) && !unsubscribeOk('s3cret', 'x', 'nothex'));
const ne = nudgeEmail({ person: { full_name: 'Amina Wanjiku', background: 'data' }, template: { code: 'data-analysis', title: 'Data analysis', minutes: 150 }, round: 1, site: 'https://getcupel.com', signature: 'Peter\nCupel', unsubscribeUrl: 'https://getcupel.com/unsubscribe?u=x&t=y' });
check('the first nudge greets by first name, names the best-fit assessment with its link, and ends with the unsubscribe link', ne.subject === 'Your next step on Cupel' && ne.text.startsWith('Hi Amina,') &&
  ne.text.includes('https://getcupel.com/app#start/data-analysis') && ne.text.includes('2.5 hours') && ne.text.trim().endsWith('https://getcupel.com/unsubscribe?u=x&t=y'), ne.text);
check('the reminder has its own subject', nudgeEmail({ person: { full_name: '', background: null }, template: null, round: 2, site: 's', signature: 'x', unsubscribeUrl: 'u' }).subject.startsWith('Still interested'));
let mailSent = null;
const mailer = makeMailer({ apiKey: 're_key', from: 'Cupel <hello@getcupel.com>', replyTo: 'owner@example.com', fetchImpl: async (url, o) => { mailSent = { url, auth: o.headers.authorization, body: JSON.parse(o.body) }; return { ok: true, status: 200, json: async () => ({ id: 'em_1' }) }; } });
const ms = await mailer.send({ to: 'a@b.test', subject: 'Hi', text: 'Body', listUnsubscribe: 'https://getcupel.com/api/unsubscribe?u=1&t=2' });
check('the mailer posts to Resend with the key, the sender, reply-to and one-click unsubscribe headers', ms.id === 'em_1' && mailSent.url === 'https://api.resend.com/emails' && mailSent.auth === 'Bearer re_key' &&
  mailSent.body.from === 'Cupel <hello@getcupel.com>' && mailSent.body.reply_to === 'owner@example.com' && mailSent.body.headers['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click', mailSent);

// ===== part 2: the API =====
const DB = 'cupel_v28_test';
const psql = (args) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
psql(['-d', 'postgres', '-c', `drop database if exists ${DB}`, '-c', `create database ${DB}`]);
execFileSync('python3', ['build.py'], { stdio: 'ignore' });
for (const f of readdirSync('netlify/database/migrations').sort()) psql(['-d', DB, '-f', `netlify/database/migrations/${f}`]);
// 2.9.5: new paid drafts are marked for the difficulty test; this suite publishes paid tasks freely, so the gate is off here
psql(['-d', DB, '-c', 'update app.task_settings set difficulty_gate = false where id']);
const sql = (q) => psql(['-d', DB, '-Atc', q]).trim();
const quiet = { error() {}, warn() {} };

// stand-ins for the two providers: every call records its route; "disagree" plans make DeepSeek reach another decision
const calls = []; let dsSays = 'same'; let gradeScore = 3;
const fake = {
  configured: true, deepseekConfigured: true, model: 'fast', testModel: 'strong',
  providers: () => ({ claude: { configured: true, fast: 'fast', strong: 'strong' }, deepseek: { configured: true, fast: 'deepseek-flash', strong: 'deepseek-v4-pro' } }),
  async ping(name) { return { ok: true, fast: { ok: true, ms: 1 }, strong: { ok: true, ms: 2 }, name }; },
  async firstLook(input, route) {
    const p = route && route.use === 'deepseek' ? 'deepseek' : 'claude';
    calls.push({ fn: 'firstLook', strong: !!input.strong, route: route || null, provider: p });
    const miss = p === 'deepseek' && dsSays === 'disagree';
    return { summary: 'read by ' + p, requirements: (input.task.requirements || []).map((x, i) => ({ id: x.id, verdict: miss && i === 0 ? 'not_met' : 'met', note: 'n' })),
      criteria: (input.task.rubric || []).map((x) => ({ id: x.id, verdict: 'met', note: 'ok' })), issues: [], suggested_score: 4, confidence: 'high', reviewer_notes: 'owner', model: p + '-m', provider: p };
  },
  async gradeAssessment({ template, key, second }, route) {
    const p = route && route.use === 'deepseek' ? 'deepseek' : 'claude';
    calls.push({ fn: 'grade', second: !!second, route: route || null, provider: p });
    const sc = p === 'deepseek' && dsSays === 'disagree' ? 1 : gradeScore;
    return { found: (key.defects || []).slice(0, sc >= 3 ? 9 : 1).map((d) => d.id), false_claims: [], scores: Object.fromEntries(template.rubric.map((c) => [c.id, sc])), notes: {}, summary: p + ' grading',
      feedback: 'Clear and specific work overall.', confidence: 'high', model: p + '-m', provider: p };
  },
  async checkTask(input, route) {
    calls.push({ fn: 'check', route: route || null, ai: input._ai });
    return { version: 'check-1', verdict: 'ship', headline: 'Fine.', summary: 's', dimensions: [], findings: [], breaker: null, questions: [], confidence: 'high', model: 'm', provider: route && route.use === 'deepseek' ? 'deepseek' : 'claude', backup_reason: 'should not be public' };
  },
};
const outbox = [];
const fakeMailer = { configured: true, from: 'Cupel <hello@getcupel.com>', replyTo: 'owner@cupel.test', async send(m) { if (/bounce/.test(m.to)) throw new Error('the email service answered 422: refused'); outbox.push(m); return { id: 'em-' + outbox.length }; } };
const cfg = { adminEmails: ['admin@cupel.test'], siteUrl: 'https://getcupel.com', mailSecret: 'test-secret', mailSignature: 'Peter\nCupel' };
const api = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: fake, mailer: fakeMailer, config: cfg, log: quiet });
const apiNoMail = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: fake, mailer: null, config: cfg, log: quiet });
const U = (n, email, name) => ({ sub: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, email, user_metadata: { full_name: name } });
const admin = U(1, 'admin@cupel.test', 'Peter Owner'); const w1 = U(2, 'w1@cupel.test', 'Wanjiru Worker'); const c1 = U(61, 'c1@cupel.test', 'Achieng Candidate'); const c2 = U(62, 'c2@cupel.test', 'Baraka Candidate');
const call = async (user, method, path, body, a = api) => a.handle({ method, path, user, rawBody: body === undefined ? '' : JSON.stringify(body) });
const ok = (x) => x.status === 200;
for (const u of [admin, w1, c1, c2]) await call(u, 'GET', '/me');

// --- Admin -> AI ---
r = await call(w1, 'GET', '/admin/ai');
check('only an administrator sees the AI settings', r.status === 403, r.body);
r = await call(admin, 'GET', '/admin/ai');
check('the AI tab shows the four switches (Task Check off by default), both providers and the week\'s usage', ok(r) && r.body.settings.backup === true && r.body.settings.cheap_first === true && r.body.settings.second_opinion === true &&
  r.body.settings.check_deepseek === false && r.body.providers.deepseek.configured && r.body.usage && r.body.usage.held_tasks === 0, r.body);
r = await call(admin, 'PATCH', '/admin/ai', { nonsense: true });
check('an unknown switch is refused', r.status === 400, r.body);
r = await call(w1, 'PATCH', '/admin/ai', { backup: false });
check('only an administrator changes a switch', r.status >= 400, r.body);
r = await call(admin, 'POST', '/admin/ai/ping', { provider: 'deepseek' });
check('the owner tests a connection', ok(r) && r.body.ok && r.body.name === 'deepseek', r.body);
check('a change is written to the audit log', ok(await call(admin, 'PATCH', '/admin/ai', { second_opinion: true })) && Number(sql("select count(*) from app.audit_log where action = 'ai.settings'")) >= 1);

// --- assessments: the second opinion, a hold, grade again ---
const PF = { rules_read: true, own_work: true, no_confidential: true, live_call: true, time_ok: true };
const words = (n, tag) => Array.from({ length: n }, (_, i) => tag + i).join(' ');
async function take(u, code, extra = '') {
  const s0 = await call(u, 'POST', '/expert/start', { code, preflight: PF, headline: 'Careful analyst', links: ['https://example.com/me'], hours_per_week: 8 });
  const id = s0.body.assignment_id;
  const mine = (await call(u, 'GET', '/expert/assignments')).body.find((x) => x.id === id);
  const answers = Object.fromEntries(mine.brief.parts.map((p) => [p.id, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((l, i) => `(${l}) ${i + 1}. ${words(40, 'point' + l)} because the evidence shows it. ${extra}`).join('\n')]));
  const s = await call(u, 'POST', `/expert/assignments/${id}/submit`, { answers, links: ['https://example.com/work'], declarations: { own_work: true, no_confidential: true } });
  return { id, s };
}
const a1 = await take(c1, 'gen-trainer');
calls.length = 0; dsSays = 'same'; gradeScore = 3;
let q = await api.runReviewQueue();
check('an assessment is graded by Claude (DeepSeek as backup), then DeepSeek gives a second opinion; they agree, so it is decided',
  q.done.some((x) => x.assignment === a1.id && x.decision === 'pass') && calls[0].route.use === 'claude' && calls[0].route.backup === 'deepseek' &&
  calls.some((c) => c.fn === 'grade' && c.provider === 'deepseek' && c.route.backup === null), [q, calls]);
const g1 = JSON.parse(sql(`select detail from app.assessment_gradings where assignment_id = '${a1.id}'`));
check('the grading record keeps both readings, the second marked as the second opinion that agrees', g1.length === 2 && g1[1].second_opinion === true && g1[1].agrees === true && g1[1].provider === 'deepseek', g1);
const a2 = await take(c2, 'data-analysis');
calls.length = 0; dsSays = 'disagree';
q = await api.runReviewQueue();
check('when DeepSeek reaches another outcome, the assessment is held for Cupel, not decided', q.done.some((x) => x.assignment === a2.id && x.decision === 'cupel') &&
  sql(`select status from app.assessment_assignments where id = '${a2.id}'`) !== 'decided' && sql(`select count(*) from app.decisions where assignment_id = '${a2.id}'`) === '0', q);
r = await call(admin, 'GET', '/admin/assessment-gradings');
const held = r.body.queue && r.body.queue[a2.id];
check('the owner sees it held, with the reason and both readings', held && held.state === 'cupel' && /disagree/.test(held.held.reason) && held.held.readings.length >= 2, held);
r = await call(c2, 'GET', `/expert/assignments/${a2.id}/grading`);
check('the candidate sees that Cupel is deciding it', ok(r) && r.body.state === 'cupel' && r.body.decided === false, r.body);
r = await call(admin, 'GET', '/admin/ai');
check('the AI tab counts the held assessment', r.body.usage.held_assessments === 1, r.body.usage);
dsSays = 'same';
r = await call(admin, 'POST', `/admin/assessments/${a2.id}/grade`);
q = await api.runReviewQueue();
check('"grade it again" takes a held assessment back into the queue and it is decided', ok(r) && r.body.decision === 'queued' && q.done.some((x) => x.assignment === a2.id && x.decision === 'pass'), [r.body, q]);
await call(admin, 'PATCH', '/admin/ai', { second_opinion: false, backup: false });
const a3 = await take(U(63, 'c3@cupel.test', 'Chebet Candidate'), 'fact-check');
calls.length = 0; dsSays = 'disagree';
q = await api.runReviewQueue();
check('with the second opinion and the backup off, only Claude grades, with no backup', q.done.some((x) => x.assignment === a3.id && x.decision === 'pass') && calls.every((c) => c.provider === 'claude' && c.route.backup === null), calls);
await call(admin, 'PATCH', '/admin/ai', { second_opinion: true, backup: true }); dsSays = 'same';

// --- paid calibration work: the declaration, cheap first readings, the second opinion ---
await call(w1, 'POST', '/expert/apply', { headline: 'Python and data work', links: [] });
psql(['-d', DB, '-c', `do $$ declare tpl uuid; a uuid; begin select id into tpl from app.assessment_templates where code = 'code-tasks';
  insert into app.assessment_assignments(template_id, expert_id, assigned_by, status) values (tpl, '${w1.sub}', '${admin.sub}', 'decided') returning id into a;
  insert into app.passports(public_code, expert_id, domain_id, assignment_id, weighted_score, level, expires_at) values ('CP-' || upper(substr(md5(a::text), 1, 10)), '${w1.sub}', 'software-engineering', a, 3.0, 'verified', now() + interval '1 year');
  end $$`]);
const taskBody = { domain_id: 'software-engineering', title: 'Total the payments in a CSV', summary: 'Read a CSV of payments and return totals per customer.',
  instructions: 'Write solution.py with a function totals(path) that reads the CSV and returns a dict of customer to total. Add a README.',
  requirements: ['solution.py defines totals(path)', 'An empty file returns an empty dict', 'README.md says how to run it'], deliverable: 'A zip with solution.py and README.md',
  required_files: ['solution.py', 'README.md'], rubric: ['Totals are correct | 50', 'Handles an empty file | 30', 'README | 20'], rate_cents: 2500, level: 'standard', hours_allowed: 24, est_minutes: 12 };
async function paidTask(title) {
  const t = await call(admin, 'POST', '/admin/tasks', { ...taskBody, title }); await call(admin, 'POST', '/admin/tasks/' + t.body.id + '/status', { status: 'open' }); return t.body.id;
}
await call(w1, 'POST', '/tasks/terms', { version: 'tasks-2026-11e' });
let t0 = await paidTask('Total the payments in a CSV list');
r = await call(w1, 'POST', '/tasks/' + t0 + '/claim');
check('paid work cannot be claimed before saving how you want to be paid', r.status === 400 && /How you get paid/.test(r.body.error), r.body);
r = await call(w1, 'PUT', '/me/payout', { paypal: 'not a link', preferred: 'paypal' });
check('a PayPal destination must be a paypal.me link or an email', r.status === 400 && /paypal\.me/.test(r.body.error), r.body);
r = await call(w1, 'PUT', '/me/payout', { mpesa: '0812 345 678' });
check('an M-PESA number must be Kenyan', r.status === 400 && /M-PESA/.test(r.body.error), r.body);
r = await call(w1, 'PUT', '/me/payout', { paypal: 'www.PayPal.me/Wanjiru_K/', mpesa: '+254 712-345-678', preferred: 'mpesa' });
check('the expert saves a PayPal link and an M-PESA number, M-PESA as the default; both are tidied', ok(r) && r.body.paypal === 'https://paypal.me/Wanjiru_K' && r.body.mpesa === '0712345678' && r.body.preferred === 'mpesa', r.body);
check('the audit log records that details changed, never the details', sql("select count(*) from app.audit_log where action = 'payout.details_saved' and detail::text not like '%712345678%' and detail::text not like '%Wanjiru%'") === '1');
r = await call(c1, 'GET', '/me/payout');
check('nobody else reads them', ok(r) && r.body === null, r.body);
r = await call(w1, 'POST', '/tasks/' + t0 + '/claim');
check('with details saved, paid work can be claimed', ok(r) && r.body.claim_id, r.body);
await call(w1, 'POST', '/tasks/claims/' + r.body.claim_id + '/release');
const work = (name = 'solution.py') => makeZip([{ path: name, data: 'def totals(path):\n    return {}\n'.repeat(3) }, { path: 'README.md', data: 'Run python solution.py on the CSV file.\n' }]).toString('base64');
let t1 = await paidTask('Total the payments in a CSV file');
r = await call(w1, 'POST', '/tasks/' + t1 + '/claim'); let claim = r.body.claim_id;
r = await call(w1, 'GET', '/tasks/mine');
check('the expert sees that AI tools are allowed (declared) on a paid calibration task', ok(r) && r.body.claims.find((c) => c.id === claim).ai_help === true, r.body.claims && r.body.claims[0]);
calls.length = 0;
r = await call(w1, 'POST', '/tasks/claims/' + claim + '/precheck', { file_name: 'w.zip', data_b64: work() });
check('with cheaper first readings on, the full check before hand-in goes to DeepSeek first, Claude as backup', ok(r) && r.body.ai_status === 'done' && calls[0].route.use === 'deepseek' && calls[0].route.backup === 'claude' && r.body.ai.provider === 'deepseek' && !('backup_reason' in r.body.ai), [calls, r.body.ai]);
r = await call(w1, 'POST', '/tasks/claims/' + claim + '/submit', { ai_policy: true, file_name: 'w.zip', data_b64: work(), ai_used: true, tools: 'Claude Code to draft the parser' });
check('declaring AI tools needs the confirmation that the work was checked, run and rewritten', r.status === 400 && /checked/.test(r.body.error), r.body);
r = await call(w1, 'POST', '/tasks/claims/' + claim + '/submit', { ai_policy: true, file_name: 'w.zip', data_b64: work(), ai_used: true, tools: 'x' });
check('the tools must be named', r.status === 400, r.body);
calls.length = 0;
r = await call(w1, 'POST', '/tasks/claims/' + claim + '/submit', { ai_policy: true, file_name: 'w.zip', data_b64: work(), ai_used: true, tools: 'Claude Code to draft the parser', ai_checked: true });
const sid1 = r.body.submission_id;
check('a declared hand-in is accepted and queued', ok(r) && r.body.auto && r.body.auto.decision === 'queued', r.body);
check('the declaration is stored with the hand-in', sql(`select ai_used || '|' || tools_used from app.task_submissions where id = '${sid1}'`) === 'true|Claude Code to draft the parser');
q = await api.runReviewQueue();
const strong = calls.filter((c) => c.fn === 'firstLook' && c.strong);
check('a DeepSeek first reading never accepts paid work: Claude\'s strong reading decides, then DeepSeek gives the second opinion; they agree, so it is accepted',
  q.done.some((x) => x.id === sid1 && x.decision === 'accepted') && strong.length === 2 && strong[0].provider === 'claude' && strong[0].route.backup === 'deepseek' && strong[1].provider === 'deepseek' && strong[1].route.backup === null, [q, calls]);
r = await call(admin, 'GET', '/admin/tasks');
check('the owner\'s board carries the AI settings', ok(r) && r.body.ai_settings && r.body.ai_settings.second_opinion === true);
sql('update app.task_settings set min_payout_cents = 100 where id');
r = await call(w1, 'POST', '/tasks/payouts', {});
check('a payout request with no destination goes to the saved default (M-PESA)', ok(r) && sql(`select method || ' ' || destination from app.task_payouts where id = '${r.body.payout_id}'`) === 'mpesa 0712345678', r.body);
sql(`update app.task_payouts set status = 'rejected', note = 'test' where id = '${r.body.payout_id}'`); sql(`update app.task_earnings set payout_id = null where worker_id = '${w1.sub}'`);
r = await call(w1, 'POST', '/tasks/payouts', { method: 'paypal' });
check('or to the saved PayPal link when the expert picks PayPal', ok(r) && sql(`select destination from app.task_payouts where id = '${r.body.payout_id}'`) === 'https://paypal.me/Wanjiru_K', r.body);
// disagreement: held for Cupel
t1 = await paidTask('Total the payments in another CSV');
r = await call(w1, 'POST', '/tasks/' + t1 + '/claim'); claim = r.body.claim_id;
await call(w1, 'POST', '/tasks/claims/' + claim + '/precheck', { file_name: 'w.zip', data_b64: work() });
r = await call(w1, 'POST', '/tasks/claims/' + claim + '/submit', { ai_policy: true, file_name: 'w.zip', data_b64: work() });
const sid2 = r.body.submission_id;
dsSays = 'disagree'; calls.length = 0;
q = await api.runReviewQueue();
check('when DeepSeek\'s second opinion reaches another decision, the paid work is held for Cupel', q.done.some((x) => x.id === sid2 && x.decision === 'cupel') && sql(`select auto_state from app.task_submissions where id = '${sid2}'`) === 'cupel', q);
r = await call(admin, 'GET', '/admin/tasks');
const rev = r.body.reviews.find((x) => x.submission_id === sid2);
check('Cupel sees the second opinion that disagrees, and the expert\'s declaration (no AI tools)', rev && rev.ai.second_opinion && rev.ai.second_opinion.agrees === false && rev.ai.second_opinion.provider === 'deepseek' && rev.tools && rev.tools.ai_used === false, rev && { ai: rev.ai, tools: rev.tools });
r = await call(w1, 'GET', '/tasks/mine');
const mineSub = r.body.claims.find((c) => c.id === claim);
check('the expert does not see the second opinion or the owner\'s notes', mineSub && !JSON.stringify(mineSub).includes('second_opinion') && !JSON.stringify(mineSub).includes('backup_reason'), mineSub && mineSub.submissions);
dsSays = 'same';

// --- starter tasks stay AI-free ---
const starter = JSON.parse(sql(`select row_to_json(t) from (select id, required_files from app.paid_tasks where kind = 'starter' and status = 'open' order by code limit 1) t`) || 'null');
r = await call(c1, 'POST', '/tasks/' + starter.id + '/claim');
if (r.status !== 200) { await call(c1, 'POST', '/tasks/terms', { version: 'tasks-2026-11e' }); r = await call(c1, 'POST', '/tasks/' + starter.id + '/claim'); }
const sclaim = r.body.claim_id;
r = await call(c1, 'GET', '/tasks/mine');
check('a starter task shows that no AI tools are allowed', r.body.claims.find((c) => c.id === sclaim).ai_help === false);
const swork = makeZip(starter.required_files.map((f) => ({ path: f, data: 'The answer, written with care and checked twice for this starter task.\n'.repeat(4) }))).toString('base64');
await call(c1, 'POST', '/tasks/claims/' + sclaim + '/precheck', { file_name: 's.zip', data_b64: swork });
r = await call(c1, 'POST', '/tasks/claims/' + sclaim + '/submit', { ai_policy: true, file_name: 's.zip', data_b64: swork, ai_used: true, tools: 'ChatGPT', ai_checked: true });
check('declaring AI tools on a starter task is refused, with the reason', r.status === 400 && /starter tasks are done without AI tools/.test(r.body.error), r.body);

// --- client work: never DeepSeek; AI help per order; the declaration on the delivery ---
check('a business task is not expert work, a calibration task is', sql(`select app.expert_work_task(id) from app.paid_tasks where kind = 'practice' limit 1`) === 't' &&
  sql(`select coalesce(bool_or(app.expert_work_task(id)), false) from app.paid_tasks where kind = 'project'`) === 'f');
// routing is decided before the provider is called: a non-expert job never gets DeepSeek, whatever the switches
const boss = U(70, 'boss@acme.test', 'Amani Boss');
await call(boss, 'GET', '/me');
r = await call(boss, 'POST', '/business', { name: 'Acme Evals', website: 'acme.test', country: 'Kenya', billing_email: 'ap@acme.test', about: 'We build agent evals.', terms_version: 'business-2026-11c' });
const org = r.body.org_id || r.body.id;
r = await call(boss, 'POST', '/business/' + org + '/orders', { kind: 'task', title: 'Fix ingest date parsing', domain_id: 'software-engineering', spec: { summary: 'Fix ISO date parsing in our ingest script.',
  instructions: 'parse() in ingest.py drops UTC offsets. Make it return aware datetimes for every ISO 8601 offset form, with tests.', requirements: ['parse() returns aware datetimes for +HH:MM, +HHMM and Z', 'test_ingest.py covers five formats and passes'],
  constraints: 'Python 3.11, standard library only', deliverable: 'A zip with ingest.py and test_ingest.py', required_files: ['ingest.py', 'test_ingest.py'], criteria: ['All formats parse correctly | 70', 'Readable tests | 30'] } });
const order = r.body.id;
if (order) {
  r = await call(boss, 'POST', '/business/orders/' + order + '/ai-help', { on: true });
  check('an owner of the business allows AI help on an order; the order says so and its log records it', ok(r) && sql(`select ai_help_ok from app.projects where id = '${order}'`) === 't' &&
    sql(`select count(*) from app.work_events where order_id = '${order}' and kind = 'ai_help_on'`) === '1', r.body);
  r = await call(w1, 'POST', '/business/orders/' + order + '/ai-help', { on: false });
  check('someone outside the business cannot change it', r.status >= 400, r.body);
} else check('a business order could be created for the AI-help test', false, r.body);
check('AI help on client work follows the business\'s choice, and starter tasks never have it', order && sql(`select app.ai_help_allowed_for_task(id) from app.paid_tasks where kind = 'starter' limit 1`) === 'f');

// --- Task Check: what the page said decides the route ---
r = await call(null, 'GET', '/config');
check('/config names Claude for the Task Check while the switch is off', r.body.check_ai === 'claude', r.body);
const item = { kind: 'eval', statement: 'What is the median of [3, 1, 2]? Answer with a number only, no words.', tests: 'expect 2', consent: true };
calls.length = 0;
r = await call(null, 'POST', '/check', { ...item, ai: 'deepseek' });
await api.runTaskChecks();
check('a paste sent while the switch is off goes to Claude only, even if the page claimed DeepSeek', calls[0] && calls[0].route.use === 'claude' && calls[0].route.backup === null && calls[0].ai === undefined, calls);
await call(admin, 'PATCH', '/admin/ai', { check_deepseek: true });
r = await call(null, 'GET', '/config');
check('/config names DeepSeek once the owner switches it on', r.body.check_ai === 'deepseek');
calls.length = 0;
r = await call(null, 'POST', '/check', { ...item, statement: item.statement + ' (second)' });
await api.runTaskChecks();
check('a page that still named Claude keeps the paste on Claude', calls[0] && calls[0].route.use === 'claude' && calls[0].route.backup === null, calls);
calls.length = 0;
r = await call(null, 'POST', '/check', { ...item, statement: item.statement + ' (third)', ai: 'deepseek' });
const chk = r.body.id;
await api.runTaskChecks();
r = await call(null, 'GET', '/check/' + chk);
check('a paste sent under the DeepSeek notice goes to DeepSeek (Claude as backup); the report says so and hides the backup reason', calls[0].route.use === 'deepseek' && calls[0].route.backup === 'claude' &&
  r.body.result.provider === 'deepseek' && !('backup_reason' in r.body.result) && !JSON.stringify(calls[0]).includes('_ai":"deepseek"'), [calls, r.body.result]);
check('what was pasted is deleted after the check, as before', sql(`select input is null from app.task_checks where id = '${chk}'`) === 't');
await call(admin, 'PATCH', '/admin/ai', { check_deepseek: false });

// --- email: the desk sends from Cupel; automatic nudges; unsubscribe ---
r = await call(admin, 'GET', '/admin/emails/status', undefined, apiNoMail);
check('without the email service the desk says so', ok(r) && r.body.configured === false && r.body.auto_nudge === false, r.body);
r = await call(admin, 'POST', '/admin/emails/auto', { on: true }, apiNoMail);
check('automatic nudges cannot be switched on without the email service', r.status === 400 && /RESEND_API_KEY/.test(r.body.error), r.body);
r = await call(admin, 'POST', '/admin/emails/send', { messages: [{ user_id: c1.sub, subject: 'Hi', body: 'Hello there, this is a note.' }] }, apiNoMail);
check('sending needs the email service', r.status === 503, r.body);
r = await call(w1, 'POST', '/admin/emails/send', { messages: [{ user_id: c1.sub, subject: 'Hi', body: 'Hello there, this is a note.' }] });
check('only an administrator sends', r.status === 403, r.body);
const bounce = U(80, 'bounce@cupel.test', 'Bounce Person'); await call(bounce, 'GET', '/me');
r = await call(admin, 'POST', '/admin/emails/send', { template: 'paid_tasks', messages: [
  { user_id: c1.sub, subject: 'New paid tasks', body: 'Hi Achieng,\n\nNew paid tasks are open on Cupel.' }, { user_id: bounce.sub, subject: 'New paid tasks', body: 'Hi Bounce,\n\nNew paid tasks are open.' }] });
check('the desk sends each person their own email from Cupel; a refused address is recorded as failed', ok(r) && r.body.sent === 1 && r.body.failed === 1 && /refused/.test(r.body.errors[0]) && outbox.length === 1 && outbox[0].to === 'c1@cupel.test', r.body);
check('the email carries the unsubscribe line and the one-click header link, signed for that person', outbox[0].text.includes('Unsubscribe from these emails: https://getcupel.com/unsubscribe?u=' + c1.sub) &&
  outbox[0].listUnsubscribe === 'https://getcupel.com/api/unsubscribe?u=' + c1.sub + '&t=' + unsubscribeToken('test-secret', c1.sub), outbox[0]);
check('both are in the email log, with who sent them', sql(`select string_agg(status, ',' order by status) from app.email_log where template = 'paid_tasks'`) === 'failed,sent' && sql(`select count(*) from app.email_log where sent_by = '${admin.sub}' and status = 'sent'`) === '1');
r = await call(admin, 'GET', '/admin/people');
check('People shows when someone was last emailed (a failed send does not count)', r.body.find((p) => p.id === c1.sub).last_emailed_at && !r.body.find((p) => p.id === bounce.sub).last_emailed_at);
// nudges: two fresh sign-ups who have not started; one who started; one too old
const n1 = U(90, 'new1@cupel.test', 'Neema Kamau'); const n2 = U(91, 'new2@cupel.test', 'Juma Otieno'); const old = U(92, 'old@cupel.test', 'Old Account');
for (const u of [n1, n2, old]) await call(u, 'GET', '/me');
await call(n1, 'PATCH', '/me', { background: 'data' });
sql(`update app.profiles set created_at = now() - interval '2 days' where id in ('${n1.sub}', '${n2.sub}')`);
sql(`update app.profiles set created_at = now() - interval '40 days' where id = '${old.sub}'`);
sql(`update app.profiles set created_at = now() - interval '2 days' where id = '${c1.sub}'`);   // c1 has started (an assessment)
outbox.length = 0;
r = await api.runNudges();
check('nudges are off until the owner switches them on', r.sent === 0 && r.reason === 'off' && outbox.length === 0, r);
r = await call(admin, 'POST', '/admin/emails/auto', { on: true });
check('the owner switches automatic nudges on', ok(r) && r.body.on === true);
r = await api.runNudges();
const to = outbox.map((m) => m.to).sort();
check('the sweep emails people who signed up a day or more ago and have not started; not those who started, not old accounts, not administrators', r.sent === 2 && JSON.stringify(to) === JSON.stringify(['new1@cupel.test', 'new2@cupel.test']), [r, to]);
const m1 = outbox.find((m) => m.to === 'new1@cupel.test');
check('the nudge names the person\'s best-fit assessment from their background', m1.subject === 'Your next step on Cupel' && m1.text.startsWith('Hi Neema,') && m1.text.includes('#start/data-analysis') && m1.text.includes('Peter\nCupel'), m1.text);
r = await api.runNudges();
check('nobody gets the same nudge twice', r.sent === 0 && outbox.length === 2, r);
sql(`update app.email_log set at = now() - interval '4 days' where auto`);
r = await api.runNudges();
check('three days later, one reminder', r.sent === 2 && outbox.slice(2).every((m) => m.subject.startsWith('Still interested')), outbox.slice(2).map((m) => m.subject));
sql(`update app.email_log set at = now() - interval '9 days' where auto`);
check('and never a third', (await api.runNudges()).sent === 0);
// unsubscribing
const n3 = U(93, 'new3@cupel.test', 'Wambui N'); await call(n3, 'GET', '/me'); sql(`update app.profiles set created_at = now() - interval '2 days' where id = '${n3.sub}'`);
r = await api.handle({ method: 'POST', path: '/unsubscribe?u=' + n3.sub + '&t=' + 'f'.repeat(32), rawBody: '' });
check('a forged unsubscribe link is refused', r.status === 400, r.body);
r = await api.handle({ method: 'POST', path: '/unsubscribe?u=' + n3.sub + '&t=' + unsubscribeToken('test-secret', n3.sub), rawBody: 'List-Unsubscribe=One-Click' });
check('the mail app\'s one-click unsubscribe (a form post) works', ok(r) && sql(`select email_opt_out_at is not null from app.profiles where id = '${n3.sub}'`) === 't', r.body);
outbox.length = 0;
r = await api.runNudges();
check('someone who unsubscribed is not nudged', outbox.every((m) => m.to !== 'new3@cupel.test'), outbox.map((m) => m.to));
r = await call(admin, 'POST', '/admin/emails/send', { messages: [{ user_id: n3.sub, subject: 'Hi', body: 'Hello there, this is a note.' }] });
check('nor sent desk emails', ok(r) && r.body.skipped === 1 && r.body.sent === 0, r.body);
r = await call(admin, 'GET', '/admin/emails/status');
check('the desk shows the switch, the week\'s counts and recent emails', ok(r) && r.body.configured && r.body.auto_nudge && r.body.sent_7d >= 1 && r.body.failed_7d >= 1 && r.body.opted_out === 1 && r.body.recent.length >= 1, r.body);

// --- 2.8.1: an administrator removes an assessment nobody has handed in ---
{
  const c9 = U(69, 'c9@cupel.test', 'Remove Me');
  const s0 = await call(c9, 'POST', '/expert/start', { code: 'data-analysis', preflight: PF, headline: 'Careful analyst', links: ['https://example.com/me'], hours_per_week: 8 });
  const id = s0.body.assignment_id;
  r = await call(c9, 'POST', `/admin/assignments/${id}/remove`);
  check('a candidate cannot remove an assessment', r.status === 403, r.body);
  const listed = (await call(admin, 'GET', '/admin/assignments')).body.find((x) => x.id === id);
  check('the admin list shows it as not handed in', listed && listed.status === 'assigned' && !listed.submitted_at, listed);
  r = await call(admin, 'POST', `/admin/assignments/${id}/remove`);
  check('an administrator removes it, and it is gone from both lists', ok(r) && r.body.removed &&
    !(await call(admin, 'GET', '/admin/assignments')).body.some((x) => x.id === id) && !(await call(c9, 'GET', '/expert/assignments')).body.some((x) => x.id === id), r.body);
  r = await call(admin, 'POST', `/admin/assignments/${a1.id}/remove`);
  check('a handed-in assessment is refused', r.status === 400 && /handed in/.test(r.body.error), r.body);
}

console.log(failed ? `${failed} FAILED, ${passed} passed` : `ALL 2.8 TESTS PASSED (${passed})`);
process.exit(failed ? 1 : 0);
