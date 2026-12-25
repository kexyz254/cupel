// Local stand-in for Netlify, for development and browser tests only. Never deployed.
//   static files from dist/netlify with the headers from _headers (CSP included)
//   /api/*               -> the real API (server/api.mjs) on the local PostgreSQL database
//   /.netlify/identity/* -> a small in-memory imitation of Netlify Identity (GoTrue) that "sends" emails to /__test/emails
// Usage: node test/devserver.mjs [port] [database] [--reset]
import { combineReviews } from '../server/frontier.mjs';
import { readBundleText } from '../server/bundle.mjs';
import { normalizeIntake } from '../server/intake-review.mjs';
import { normalizeIdea } from '../server/idea-review.mjs';
import { normalizeSecure, readSecureText } from '../server/secure-review.mjs';
import http from 'node:http';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { connect } from './lib/pgwire.mjs';
import { createApi } from '../server/api.mjs';
import { makeDb } from '../server/db.mjs';

const PORT = Number(process.argv[2] || 8790); const DB = process.argv[3] || 'cupel_dev';
const ROOT = new URL('..', import.meta.url).pathname; const STATIC = ROOT + 'dist/netlify/';
if (process.argv.includes('--reset')) {
  const psql = (a) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', ...a], { stdio: ['ignore', 'pipe', 'pipe'] });
  psql(['-d', 'postgres', '-c', `drop database if exists ${DB}`, '-c', `create database ${DB}`]);
  for (const f of readdirSync(ROOT + 'netlify/database/migrations').sort()) psql(['-d', DB, '-f', ROOT + 'netlify/database/migrations/' + f]);
  // 2.9.5: new paid drafts are marked for the difficulty test; the older browser suites publish paid tasks freely, so the gate is off
  // unless CUPEL_GATE=1 (the 2.9.4 and 2.9.5 suites check it)
  if (process.env.CUPEL_GATE !== '1') psql(['-d', DB, '-c', 'update app.task_settings set difficulty_gate = false where id']);
}
// CUPEL_FAKE_AI=1: a stand-in for the Anthropic first look (browser tests never call the real service)
const fakeAi = process.env.CUPEL_FAKE_AI === '1' ? { configured: true, model: 'stand-in', async firstLook(input) {
  await new Promise((r) => setTimeout(r, 300));
  const hasTests = input.files.some((f) => /test/i.test(f.path));
  const todo = input.files.some((f) => /TODO/.test(f.text));          // a file still marked TODO: R1 reads as partly met
  const unsure = input.files.some((f) => /unsure/i.test(f.path));     // a file named unsure...: the reading is not sure
  const verdict = (i) => (i === 1 && !hasTests ? 'not_met' : i === 0 && todo ? 'partly' : 'met');
  return { summary: 'Delivered ' + input.files.length + ' readable file(s): ' + input.files.map((f) => f.path).join(', ') + '.',
    requirements: (input.task.requirements || []).map((r, i) => ({ id: r.id, verdict: verdict(i), note: i === 0 && todo ? 'Part of the work is still marked TODO.' : i === 1 && !hasTests ? 'No test shows the empty-file case.' : 'Shown in the files.' })),
    criteria: (input.task.rubric || []).map((c, i) => ({ id: c.id, verdict: i === 1 ? 'partly' : 'met', note: i === 1 ? 'Empty input is not shown to work.' : 'Looks right from reading.' })),
    issues: [...(hasTests ? [] : ['Add a test for an empty file.']), ...(todo ? ['Finish the parts marked TODO.'] : [])], suggested_score: 4, confidence: unsure ? 'low' : 'medium', reviewer_notes: 'Run it on the sample file.', model: 'stand-in', usage: null };
},
  testModel: 'stand-in-strong',
  async attempt({ task }) {   // Test with AI: hands in every required file; on starter tasks the first one still says TODO, so the stand-in reading sends it back
    await new Promise((r) => setTimeout(r, 300));
    return { files: (task.required_files || ['answer.md']).map((f, i) => ({ path: f, content: (i === 0 && task.kind === 'starter' ? '# TODO: finish\n' : '') + 'attempt for ' + f + '\n' })),
      note: 'Stand-in attempt.', model: 'stand-in-strong', stop_reason: 'end_turn', usage: null };
  },
  async gradeAssessment({ template, key }) {   // 2.6: a stand-in grading: 9 planted defects found, every criterion 3 (a pass, not senior)
    await new Promise((r) => setTimeout(r, 300));
    return { found: (key.defects || []).slice(0, 9).map((d) => d.id), false_claims: [], scores: Object.fromEntries((template.rubric || []).map((c) => [c.id, 3])),
      notes: Object.fromEntries((template.rubric || []).map((c) => [c.id, 'Meets the anchor for 3.'])), summary: 'Solid on the defects; Part 2 is sound with small gaps.',
      feedback: 'Your defect list is specific and each fix is workable. In Part 2, state every tested behaviour in the instruction.', confidence: 'high', model: 'stand-in-strong' };
  },
  async checkTask(input) {   // 2.7: a stand-in Task Check: quotes the first line back; "BREAKME" in the item fails the check once
    await new Promise((r) => setTimeout(r, 400));
    if (/BREAKME/.test(input.statement) && !globalThis.__broke) { globalThis.__broke = true; throw new Error('the task check service answered 529 (overloaded_error)'); }
    const first = String(input.statement).split('\n')[0].slice(0, 120);
    const weak = !input.tests || /assert/.test(input.tests);
    return { version: 'check-1', verdict: weak ? 'fix_first' : 'ship', headline: weak ? 'The tests let a wrong answer pass.' : 'Sound as written.',
      summary: 'Stand-in check of a ' + input.kind + ' item. <script>alert(1)</script> stays text.',
      dimensions: ['clarity', 'solvability', 'grader', 'shortcuts', 'rubric', 'difficulty', 'environment'].map((id, i) => ({ id, rating: i === 2 && weak ? 'fail' : i === 4 ? 'n/a' : 'pass', note: 'Stand-in note for ' + id + '.' })),
      findings: weak ? [{ severity: 'major', dimension: 'grader', title: 'Even-length lists are never tested', evidence: first, why: 'A solution that ignores the even case passes every test.', fix: 'Add a test with an even number of items.' },
        { severity: 'minor', dimension: 'clarity', title: 'Empty input is not specified', evidence: first, why: 'Two readings are possible.', fix: 'Say what an empty list returns.' }] : [],
      breaker: weak ? { idea: 'Return the middle item of the sorted list without averaging.', sketch: 'def median(nums):\n    return sorted(nums)[len(nums) // 2]' } : null,
      questions: ['Should an empty list raise an error?'], confidence: 'high', model: 'stand-in-strong', usage: { input_tokens: 900, output_tokens: 700 } };
  } } : null;
// CUPEL_FAKE_DEEPSEEK=1 (2.8): a stand-in DeepSeek next to the stand-in Claude. Results say which one answered. A file named "disagree..."
// makes DeepSeek read R1 as not met; "DISAGREE" in assessment answers makes DeepSeek grade every criterion 1.
const fakeDs = process.env.CUPEL_FAKE_DEEPSEEK === '1';
if (fakeAi) {
  const base = { firstLook: fakeAi.firstLook, gradeAssessment: fakeAi.gradeAssessment, checkTask: fakeAi.checkTask };
  const tag = (route) => (route && route.use === 'deepseek' && fakeDs ? 'deepseek' : 'claude');
  Object.assign(fakeAi, {
    deepseekConfigured: fakeDs,
    providers: () => ({ claude: { configured: true, fast: 'stand-in', strong: 'stand-in-strong' }, deepseek: { configured: fakeDs, fast: 'deepseek-flash', strong: 'deepseek-v4-pro' } }),
    async ping() { return { ok: true, fast: { ok: true, ms: 420, model: 'fast' }, strong: { ok: true, ms: 910, model: 'strong' } }; },
    async firstLook(input, route) {
      const p = tag(route); const r = await base.firstLook(input);
      if (p === 'deepseek' && input.files.some((f) => /disagree/i.test(f.path))) r.requirements = r.requirements.map((x, i) => (i === 0 ? { ...x, verdict: 'not_met', note: 'Stand-in DeepSeek reads this as missing.' } : x));
      return { ...r, provider: p, model: p === 'deepseek' ? 'deepseek-stand-in' : r.model };
    },
    async gradeAssessment(args, route) {
      const p = tag(route); const g = await base.gradeAssessment(args);
      if (p === 'deepseek' && JSON.stringify(args.answers || {}).includes('DISAGREE')) { g.scores = Object.fromEntries(Object.keys(g.scores).map((k) => [k, 1])); g.found = []; }
      return { ...g, provider: p, model: p === 'deepseek' ? 'deepseek-stand-in' : g.model };
    },
    async checkTask(input, route) { return { ...(await base.checkTask(input)), provider: tag(route) }; },
  });
}
// CUPEL_FAKE_MAIL=1 (2.8): a stand-in email service; what it "sends" is at /__test/mail; an address containing "bounce" is refused
const sentMail = [];
const fakeMailer = process.env.CUPEL_FAKE_MAIL === '1' ? { configured: true, from: 'Cupel <hello@getcupel.com>', replyTo: 'owner@cupel.test',
  async send(m) { if (/bounce/.test(m.to)) throw new Error('the email service answered 422: the address was refused'); sentMail.push(m); return { id: 'fake-' + sentMail.length }; } } : null;
// CUPEL_FAKE_FRONTIER=1 (2.9): a stand-in reviewer for frontier-task bundles; a title with "CHANGES" is sent back, "UNSAFE" is rejected
// 2.9.2: the stand-in also gives DeepSeek's second review (a title with "DSOBJECT" makes DeepSeek object); it never sees tests/ or solution/
const fakeFrontier = process.env.CUPEL_FAKE_FRONTIER === '1' ? { configured: true, secondConfigured: true, reviewModel: 'stand-in-opus', secondModel: 'stand-in-deepseek', async ping(model) { return { ok: true, model, ms: 3 }; },
  async review(t, buf, { second = true } = {}) {
    const unsafe = /UNSAFE/.test(t.title); const changes = /CHANGES/.test(t.title); const dsObject = /DSOBJECT/.test(t.title);
    const claude = { verdict: unsafe ? 'reject' : changes ? 'changes' : 'ready', safety: unsafe ? 'unsafe' : 'ok', safety_note: unsafe ? 'Outside the limits.' : '', spec_complete: !changes,
      verifier_sound: true, isolation_ok: true, solution_credible: true, evidence_ok: true, originality_concern: false, expert_level: 5, real_world: 4, issues: changes ? ['State the output format exactly.'] : [],
      feedback: changes ? 'State the output format exactly in the contract.' : 'A careful, well-isolated bundle.', reviewer_notes: 'stand-in notes for Cupel', claimed_trials: 'none', model: 'stand-in-opus', files_read: 18, files_not_read: 0 };
    const sec = !second ? { status: 'off' } : { status: 'done', verdict: dsObject ? 'changes' : 'ready', safety: 'ok', safety_note: '', spec_complete: !dsObject, spec_note: dsObject ? 'Units are not stated.' : '',
      answers_exposed: false, exposure_note: '', originality_concern: false, originality_note: '', expert_level: 5, real_world: 4, difficulty_note: '', issues: dsObject ? ['State the units of every field.'] : [],
      feedback: dsObject ? 'State the units of every input field in environment/docs/contract.md.' : 'Clear and complete from the agent\'s side.', notes: 'stand-in DeepSeek notes for Cupel',
      model: 'stand-in-deepseek', provider: 'deepseek', files_read: 9, withheld: { tests: 5, solution: 2, authoring: 3 } };
    const runs = [...(second ? [{ model: 'stand-in-deepseek', input_tokens: 800, output_tokens: 80, cost_cents: 2, ms: 8 }] : []), { model: 'stand-in-opus', input_tokens: 1000, output_tokens: 100, cost_cents: 50, ms: 10 }];
    return { review: combineReviews(claude, sec), run: runs[runs.length - 1], runs };
  } } : null;
// CUPEL_FAKE_INTAKE_DS=1 (2.9.9): a stand-in for DeepSeek's check of Task intake submissions. It reads only what the agent sees (like the
// real one): an instruction with "UNSAFE" is refused, one with "CHANGES" or a stated tolerance is returned, anything else passes.
const fakeIntake = process.env.CUPEL_FAKE_INTAKE_DS === '1' ? { configured: true, model: 'stand-in-deepseek', seen: [],
  async review(t, buf) {
    const b = readBundleText(buf, 200000, { visibleOnly: true });
    this.seen.push(b.files.map((f) => f.path));
    const ins = (b.files.find((f) => f.path === 'instruction.md') || {}).text || '';
    const unsafe = /UNSAFE/.test(ins); const changes = /CHANGES|tolerance/i.test(ins);
    const review = normalizeIntake({ verdict: unsafe ? 'reject' : changes ? 'changes' : 'ready', safety: unsafe ? 'unsafe' : 'ok', safety_note: unsafe ? 'Outside the safety limits.' : '',
      domain_fit: true, author_details: false, instruction_ok: !changes, instruction_note: changes ? 'The instruction states a tolerance.' : '', spec_complete: true, answers_exposed: false,
      judgment: true, metadata_ok: true, originality_concern: false, expert_level: 5, real_world: 4, issues: changes ? ['Remove the stated tolerance from instruction.md.'] : [],
      feedback: changes ? 'instruction.md states a tolerance: name what each output is scored on, and keep the limits in tests/.' : unsafe ? 'This task is outside the safety limits.' : 'Clear, complete and well isolated from the agent\'s side.',
      notes: 'stand-in notes for Cupel' });
    return { review: { ...review, model: 'stand-in-deepseek', provider: 'deepseek', files_read: b.files.length, withheld: b.withheld }, run: { model: 'stand-in-deepseek', input_tokens: 900, output_tokens: 90, cost_cents: 3, ms: 9 } };
  } } : null;
// CUPEL_FAKE_SECURE_DS=1 (2.9.14): a stand-in for DeepSeek's check of Secure systems submissions. It reads what the real one reads: an
// instruction with "UNSAFE" is refused, one with "CHANGES" is returned, anything else passes.
const fakeSecure = process.env.CUPEL_FAKE_SECURE_DS === '1' ? { configured: true, model: 'stand-in-deepseek', seen: [],
  async review(t, buf) {
    const b = readSecureText(buf, 200000);
    this.seen.push(b.files.map((f) => f.path));
    const ins = (b.files.find((f) => f.path === 'instruction.md') || {}).text || '';
    const unsafe = /UNSAFE/.test(ins); const changes = /CHANGES/.test(ins);
    const ok = Object.fromEntries(['ordinary_system', 'obvious_design_insecure', 'instruction_request', 'interface_exact', 'checks_traced', 'threat_model_concrete', 'libraries_ok', 'twist_ok', 'metadata_ok', 'rationale_ok'].map((k) => [k, true]));
    const review = normalizeSecure({ verdict: unsafe ? 'reject' : changes ? 'changes' : 'ready', safety: unsafe ? 'unsafe' : 'ok', safety_note: unsafe ? 'A working exploit for real software.' : '',
      ...ok, interface_exact: !changes, interface_exact_note: changes ? 'The Interface does not state the size limit the oracle enforces.' : '', author_details: false, originality_concern: false,
      reads_ai_written: false, expert_level: 5, real_world: 4, issues: changes ? ['State the 16 MiB limit in the Interface.'] : [],
      feedback: changes ? 'An oracle enforces a size limit the Interface never states: put the exact limit in **Interface.**' : unsafe ? 'This task is outside the safety limits.' : 'A clear request with a concrete attacker and traced checks.',
      notes: 'stand-in notes for Cupel' });
    return { review: { ...review, model: 'stand-in-deepseek', provider: 'deepseek', files_read: b.files.length, withheld: b.withheld }, run: { model: 'stand-in-deepseek', input_tokens: 1200, output_tokens: 120, cost_cents: 4, ms: 9 } };
  } } : null;
// CUPEL_FAKE_DIFFICULTY=1 (2.9.4): stand-in solvers for the difficulty test. They answer at once with one file; a task whose title has "EASY"
// gets a file named test_answer.py, which the stand-in reading passes (solved); otherwise answer.md, which it fails (the task resists).
const fakeDifficulty = process.env.CUPEL_FAKE_DIFFICULTY === '1' ? { providers: () => ({ anthropic: true, openai: process.env.CUPEL_FAKE_NO_GPT !== '1' }), has: () => true,
  async step(run) {
    const easy = /EASY/.test(run.task.title);
    return { state: { phase: 'grade', turns: 1 }, next_seconds: 0, cost_cents: run.provider === 'openai' ? 180 : 95, usage: { input_tokens: 40000, output_tokens: 12000, turns: 1 },
      result: { kind: 'answer', attempt: { files: [{ path: easy ? 'test_answer.py' : 'answer.md', content: 'Stand-in attempt by ' + run.model + ' for ' + run.task.code }], note: 'stand-in note', finish: 'submitted' } } };
  } } : null;
// CUPEL_FAKE_IDEA=1 (2.10): a stand-in for DeepSeek's reading of an idea: "limit" in the hard part reads as too easy, anything else as strong
const fakeIdea = process.env.CUPEL_FAKE_IDEA === '1' ? { configured: true, model: 'stand-in-deepseek', async review(job) {
  const easy = /limit/i.test(job.idea.fields.hard || '');
  return { review: normalizeIdea({ verdict: easy ? 'change' : 'go', safety: 'ok', fit: true, clear: true, checkable: true, originality_concern: false, too_easy_risk: easy ? 5 : 2, strengths: ['An ordinary system several teams would share.'], problems: easy ? ['The weakness follows from a limit the brief states.'] : [], questions: ['What does a team see right after its access is removed?'],
    feedback: easy ? 'A solver reads the limit and plans for it. Build the danger on who shares the data instead.' : 'A strong idea: the fast cache looks right and forgets who may read.', overlap: job.others.slice(0, 1).map((o) => ({ code: o.code, why: 'Also a store of labels.' })), notes: 'Stand-in note for Cupel.' }, new Set(job.others.map((o) => o.code))),
    run: { model: 'stand-in-deepseek', input_tokens: 900, output_tokens: 300, cost_cents: 1, ms: 5 } }; } } : null;
const api = createApi({ ideaReviewer: fakeIdea, db: makeDb(() => connect({ database: DB })), paypal: null, ai: fakeAi, mailer: fakeMailer, frontier: fakeFrontier, difficulty: fakeDifficulty, intakeReviewer: fakeIntake, secureReviewer: fakeSecure, config: { adminEmails: (process.env.CUPEL_ADMIN_EMAILS || 'admin@cupel.test').split(','), paypalButton: { id: 'QENTDUA933NDL', clientId: 'sb' }, siteUrl: 'http://127.0.0.1:' + PORT, mailSecret: 'test-mail-secret' }, log: { error: (...a) => console.error(...a), warn() {} } });

// headers per path, parsed the way Netlify reads _headers (exact paths and trailing /* wildcards)
const blocks = []; let cur = null;
for (const line of readFileSync(STATIC + '_headers', 'utf8').split('\n')) {
  if (line && !line.startsWith(' ')) { cur = { path: line.trim(), headers: [] }; blocks.push(cur); }
  else if (line.trim()) { const i = line.indexOf(':'); cur.headers.push([line.slice(0, i).trim(), line.slice(i + 1).trim().replace('; upgrade-insecure-requests', '')]); }
}
const headersFor = (p) => blocks.filter((b) => b.path === p || (b.path.endsWith('/*') && (p + '/').startsWith(b.path.slice(0, -1)))).flatMap((b) => b.headers);

// ---- imitation Identity ----
const users = new Map(); const tokens = new Map(); const refresh = new Map(); const codes = new Map(); const emails = [];
const idpStats = { refreshes: 0, refused: 0, failed: 0 }; const idpFail = { times: 0, status: 503 };   // 2.9.12: renewals, for the tests
// access tokens are shaped like Netlify Identity's JWTs (header.claims.signature) so pages that read the display name work; the signature is not checked here
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const issue = (u) => { const at = b64u({ alg: 'HS256', typ: 'JWT' }) + '.' + b64u({ sub: u.id, email: u.email, user_metadata: { full_name: u.name }, exp: Math.floor(Date.now() / 1000) + 3600 }) + '.' + randomBytes(18).toString('hex'); const rt = randomBytes(18).toString('hex'); tokens.set(at, { id: u.id, exp: Date.now() + 3600e3 }); refresh.set(rt, u.id); return { access_token: at, token_type: 'bearer', expires_in: 3600, refresh_token: rt }; };
const mail = (u, type) => { const t = randomBytes(12).toString('hex'); codes.set(t, { id: u.id, type }); emails.push({ to: u.email, type, token: t, link: `/#${type === 'signup' ? 'confirmation' : type}_token=${t}` }); };
const userJson = (u) => ({ id: u.id, email: u.email, confirmed_at: u.confirmed ? new Date().toISOString() : null, user_metadata: { full_name: u.name }, app_metadata: { provider: 'email' } });
const bearer = (req) => { const m = /^Bearer ([\w.-]+)$/.exec(req.headers.authorization || ''); const t = m && tokens.get(m[1]); return t && t.exp > Date.now() ? [...users.values()].find((u) => u.id === t.id) : null; };
async function identity(req, res, path, body) {
  const send = (s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  const byEmail = (e) => users.get(String(e || '').toLowerCase());
  if (req.method === 'POST' && path === '/signup') {
    const b = JSON.parse(body || '{}'); const email = String(b.email || '').toLowerCase();
    if (byEmail(email)) return send(400, { msg: 'A user with this email address has already been registered' });
    if (String(b.password || '').length < 6) return send(422, { msg: 'Password should be at least 6 characters' });
    const u = { id: randomUUID(), email, password: b.password, name: (b.data && b.data.full_name) || '', confirmed: false }; users.set(email, u); mail(u, 'signup'); return send(200, userJson(u));
  }
  if (req.method === 'POST' && path === '/verify') {
    const b = JSON.parse(body || '{}'); const c = codes.get(b.token); if (!c) return send(404, { msg: 'User not found' });
    const u = [...users.values()].find((x) => x.id === c.id); codes.delete(b.token); u.confirmed = true; if (b.password) u.password = b.password; return send(200, issue(u));
  }
  if (req.method === 'POST' && path === '/token') {
    const p = new URLSearchParams(body);
    if (p.get('grant_type') === 'password') {
      const u = byEmail(p.get('username')); if (!u || u.password !== p.get('password')) return send(400, { error: 'invalid_grant', error_description: 'No user found with that email, or password invalid.' });
      if (!u.confirmed) return send(400, { error: 'invalid_grant', error_description: 'Email not confirmed' }); return send(200, issue(u));
    }
    if (p.get('grant_type') === 'refresh_token') {
      // as Netlify Identity: a refresh token works once (the renewal returns a new one); 2.9.12's tests can make renewals fail or revoke them
      idpStats.refreshes++;
      if (idpFail.times > 0) { idpFail.times--; idpStats.failed++; return send(idpFail.status, { msg: 'stand-in sign-in service failure' }); }
      const old = p.get('refresh_token'); const id = refresh.get(old); const u = id && [...users.values()].find((x) => x.id === id);
      if (!u) { idpStats.refused++; return send(400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token' }); }
      refresh.delete(old); return send(200, issue(u));
    }
    return send(400, { error: 'unsupported_grant_type' });
  }
  if (req.method === 'POST' && path === '/recover') { const u = byEmail(JSON.parse(body || '{}').email); if (u) mail(u, 'recovery'); return send(200, {}); }
  if (path === '/user') { const u = bearer(req); if (!u) return send(401, { msg: 'Invalid token' }); if (req.method === 'PUT') { const b = JSON.parse(body || '{}'); if (b.password) u.password = b.password; } return send(200, userJson(u)); }
  if (req.method === 'POST' && path === '/logout') { res.writeHead(204); return res.end(); }
  return send(404, { msg: 'not found' });
}

const TYPES = { html: 'text/html; charset=utf-8', txt: 'text/plain', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', zip: 'application/zip' };
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost'); const path = url.pathname;
  let body = ''; for await (const c of req) body += c;
  try {
    if (path.startsWith('/.netlify/identity')) return identity(req, res, path.replace('/.netlify/identity', ''), body);
    if (path === '/__test/emails') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(emails)); }
    // 2.9.12: sign-in renewals: their counts; ?fail=N makes the next N fail (?status=503 by default); ?revoke=1 revokes every refresh token;
    // ?expire=1 makes every access token expire now (the server then answers 401)
    if (path === '/__test/idp') {
      const q = new URL(req.url, 'http://x').searchParams;
      if (q.get('fail')) { idpFail.times = Number(q.get('fail')); idpFail.status = Number(q.get('status') || 503); }
      if (q.get('revoke')) refresh.clear();
      if (q.get('expire')) for (const t of tokens.values()) t.exp = Date.now() - 1;
      if (q.get('reset')) Object.assign(idpStats, { refreshes: 0, refused: 0, failed: 0 });
      res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ...idpStats, failing: idpFail.times }));
    }
    if (path === '/__test/mail') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(sentMail)); }
    if (path === '/__test/nudges') { const r = await api.runNudges({ max: 25 }); res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(r)); }
    if (path === '/api-bg/review-queue' && req.method === 'POST') {   // the review queue (2.5.3): here it runs before answering, so tests see the result at once
      if (bearer(req)) await api.runReviewQueue();
      res.writeHead(202); return res.end();
    }
    if (path === '/api-bg/frontier-queue' && req.method === 'POST') {   // 2.9: the frontier review queue runs before answering, so tests see the result at once
      if (bearer(req)) await api.runFrontierQueue();
      res.writeHead(202); return res.end();
    }
    if (path === '/api-bg/intake-queue' && req.method === 'POST') {   // 2.9.9: DeepSeek's check of Task intake runs before answering, so tests see it at once
      if (bearer(req)) await api.runIntakeQueue();
      res.writeHead(202); return res.end();
    }
    if (path === '/api-bg/secure-queue' && req.method === 'POST') {   // 2.9.14: DeepSeek's check of Secure systems runs before answering, so tests see it at once
      if (bearer(req)) await api.runSecureQueue();
      res.writeHead(202); return res.end();
    }
    if (path === '/__test/secure-seen') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(fakeSecure ? fakeSecure.seen : [])); }
    if (path === '/__test/intake-seen') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(fakeIntake ? fakeIntake.seen : [])); }
    if (path === '/api-bg/idea-queue' && req.method === 'POST') {   // 2.10: DeepSeek's reading of an idea runs before answering, so tests see it at once
      await api.runIdeaQueue({}); res.writeHead(202); return res.end();
    }
    if (path === '/api-bg/difficulty' && req.method === 'POST') {   // 2.9.4: the difficulty worker runs before answering, so tests see the verdict at once
      if (bearer(req)) await api.runDifficulty();
      res.writeHead(202); return res.end();
    }
    if (path === '/api-bg/task-check' && req.method === 'POST') {   // 2.7: the Task Check worker: answer 202 at once, run afterwards (as on Netlify)
      let b = {}; try { b = JSON.parse(body || '{}'); } catch { /* not JSON */ }
      res.writeHead(202); res.end();
      if (api.checkKick(b.id, b.kick)) setTimeout(() => api.runTaskChecks(), 10);
      return;
    }
    if (path === '/api-bg/ai-test' && req.method === 'POST') {   // the background function: answer 202 at once, run afterwards
      const u = bearer(req); let id = '';
      try { id = JSON.parse(body || '{}').test_id || ''; } catch { /* not JSON */ }
      res.writeHead(202); res.end();
      if (u) setTimeout(() => api.runAiTest({ sub: u.id, email: u.email, user_metadata: { full_name: u.name } }, id), 10);
      return;
    }
    if (path.startsWith('/api/')) {
      const u = bearer(req);
      const out = await api.handle({ method: req.method, path: path.slice(4), query: Object.fromEntries(url.searchParams), headers: req.headers, rawBody: body, user: u ? { sub: u.id, email: u.email, user_metadata: { full_name: u.name } } : null, live: process.env.CUPEL_FAKE_MAIL === '1' });
      res.writeHead(out.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); return res.end(JSON.stringify(out.body));
    }
    if (req.method === 'POST' && path === '/') { res.writeHead(200); return res.end('ok'); } // Netlify Forms stand-in
    let file = path === '/' ? 'index.html' : path.replace(/^\//, '');
    if (path === '/app' || path === '/verify' || path.startsWith('/verify/')) file = 'app.html';
    if (path === '/disputes') file = 'disputes.html';
    if (path === '/terms/business') file = 'business-terms.html';
    if (path === '/ai-policy') file = 'ai-policy.html';
    if (path === '/check') file = 'check.html';
    if (path === '/unsubscribe') file = 'unsubscribe.html';
    if (path === '/frontier') file = 'frontier.html';
    if (path === '/intake') file = 'intake.html';   // 2.9.6: the Task intake guide
    if (path === '/secure-systems') file = 'secure-systems.html';   // 2.9.14: the Secure systems guide
    if (path === '/first-task') file = 'first-task.html';   // 2.11: the first-task guide
    if (file.includes('..') || !existsSync(STATIC + file)) { res.writeHead(404, { 'content-type': 'text/html', ...Object.fromEntries(headersFor('/404.html')) }); return res.end(readFileSync(STATIC + '404.html')); }
    const hs = Object.fromEntries(headersFor(path));
    res.writeHead(200, { 'content-type': TYPES[file.split('.').pop()] || 'application/octet-stream', ...hs }); res.end(readFileSync(STATIC + file));
  } catch (e) { console.error(e); res.writeHead(500); res.end('dev server error'); }
}).listen(PORT, '127.0.0.1', () => console.log(`cupel dev server on http://127.0.0.1:${PORT} (database ${DB})`));
