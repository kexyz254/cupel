// Cupel 2.9.6: Task intake. Part 1 checks the intake checks (no database): the template, the difficulty probe and its rule, author details
// and metadata in task.toml, the evidence of each attempt. Part 2 runs the API against a fresh local database: sending tasks, who may see
// what, the evidence and its logs, In review, Cupel's probe trials and the status they decide, acceptance and the flat fee as an earning,
// rejections, returns and new versions, withdrawals, the waiting limit, the settings and the offer fixed when a task is sent.
// Run: node test/v296_test.mjs
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { connect } from './lib/pgwire.mjs';
import { makeZip } from './lib/zipw.mjs';
import { createApi } from '../server/api.mjs';
import { makeDb } from '../server/db.mjs';
import { readZip, readEntry } from '../server/tasks.mjs';
import { intakeChecks, intakeFile, checkProbe, DEFAULT_RULE, PROBE_PATH } from '../server/intake.mjs';

let passed = 0; let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS: ' + name); } else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 700) : '')); }
}

// ===== part 1: the checks =====
execFileSync('python3', ['build.py'], { stdio: 'ignore' });
const TPL = readFileSync('dist/netlify/intake-bundle-template.zip');
const tplFiles = readZip(TPL).filter((e) => !e.dir).map((e) => ({ path: e.path.replace(/^intake-task\//, ''), data: readEntry(TPL, e, 5e6) }));
const zipOf = (files, top = 'my-task/') => makeZip(files.map((f) => ({ path: top + f.path, data: Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data) })));
const LOGS = Array.from({ length: 8 }, (_, k) => ({ path: 'authoring/evidence/probe/trial-' + (k + 1) + '.log', data: 'trial ' + (k + 1) + ': reward 0' }));
const probeOf = (outcomes, extra = {}) => JSON.stringify({ model: 'gpt-6.3-astra', effort: 'xhigh', budget_minutes: 240, harness: 'harbor, terminus-2', run_date: '2026-12-19',
  trials: outcomes.map((o, k) => ({ outcome: o, minutes: o === 'pass' ? 150 : 240, log: 'authoring/evidence/probe/trial-' + (k + 1) + '.log' })), ...extra });
const ONE_PASS = ['fail', 'fail', 'pass', 'fail', 'fail', 'fail', 'fail', 'fail'];
// a task: the template's files with a real probe; `tweak` changes one file (so every zip differs)
const taskFiles = ({ probe = probeOf(ONE_PASS), tweak = '', toml = null, drop = [], add = [] } = {}) => [
  ...tplFiles.filter((f) => f.path !== PROBE_PATH && !drop.includes(f.path)).map((f) => (f.path === 'instruction.md' && tweak ? { path: f.path, data: f.data.toString() + '\n' + tweak + '\n' }
    : f.path === 'task.toml' && toml ? { path: f.path, data: toml } : f)),
  ...(drop.includes(PROBE_PATH) ? [] : [{ path: PROBE_PATH, data: probe }]), ...LOGS, ...add];
const task = (o) => zipOf(taskFiles(o));
const TOML = tplFiles.find((f) => f.path === 'task.toml').data.toString();

let r = intakeChecks(TPL);
check('the intake template is refused only because its probe is still the example', !r.ok && r.hard.length === 1 && /still the template's example/.test(r.hard[0]), r.hard);
check('2.9.9: the template has no author field and carries the task\'s own [metadata] and settings', !/^(authors|author_[a-z]+|relevant_experience|research_advisor|referred_by|conflicts_of_interest)\s*=/m.test(TOML) &&
  /^\[metadata\]/m.test(TOML) && /^research_question\s*=/m.test(TOML) && /\[verifier\]/.test(TOML) && /\[agent\]/.test(TOML) && /timeout_sec = 28800\.0/.test(TOML), TOML);
r = intakeChecks(task());
check('a task with a real probe in the band passes with no notes', r.ok && r.hard.length === 0 && r.flags.length === 0, r);
check('the check reads the probe and a summary without author details', r.probe.model === 'gpt-6.3-astra' && r.probe.effort === 'xhigh' && r.probe.trials === 8 && r.probe.passes === 1 &&
  r.probe.logs === 8 && r.summary.agent_timeout_sec === 28800 && r.summary.tier === 'T1' && r.summary.field === 'physics' && r.summary.research_question.length > 5 && r.summary.instruction.length > 200 && !('authors' in r.summary), [r.probe, r.summary && Object.keys(r.summary)]);
check('each attempt is kept as evidence: its result, time, log and an excerpt of the log', r.probe.attempts.length === 8 && r.probe.attempts[2].outcome === 'pass' && r.probe.attempts[0].outcome === 'fail' &&
  r.probe.attempts[0].minutes === 240 && r.probe.attempts[0].log === 'authoring/evidence/probe/trial-1.log' && r.probe.attempts[0].excerpt === 'trial 1: reward 0' && r.probe.attempts[0].log_bytes > 0, r.probe.attempts[0]);
const longLog = 'START ' + 'x'.repeat(6000) + ' FINAL: reward 0';
const withLog = (k, data) => zipOf([...taskFiles().filter((f) => f.path !== 'authoring/evidence/probe/trial-' + k + '.log'), { path: 'authoring/evidence/probe/trial-' + k + '.log', data }]);
r = intakeChecks(withLog(4, longLog));
check('a long log keeps its start and its end in the excerpt (the result is at the end)', r.ok && r.probe.attempts[3].excerpt.startsWith('START') && r.probe.attempts[3].excerpt.endsWith('FINAL: reward 0') &&
  r.probe.attempts[3].excerpt.includes('[...]') && r.probe.attempts[3].excerpt.length < 3300, r.probe && r.probe.attempts[3]);
const f1 = intakeFile(task(), 'authoring/evidence/probe/trial-2.log');
check('a stored task serves one file whole (a log)', f1 && f1.text === 'trial 2: reward 0' && f1.cut === false, f1);
const big = intakeFile(zipOf([...taskFiles(), { path: 'authoring/evidence/probe/big.log', data: 'HEAD' + 'y'.repeat(500_000) + 'TAIL' }]), 'authoring/evidence/probe/big.log');
check('...and a very long one as its start and its end', big.cut === true && big.text.startsWith('HEAD') && big.text.endsWith('TAIL') && /characters not shown/.test(big.text), big && big.text.length);
r = intakeChecks(withLog(5, 'export OPENAI_API_KEY=sk-' + 'A'.repeat(40)));
check('a key left in a probe log is refused (logs are scanned like text)', !r.ok && r.hard.some((h) => /API key or token: authoring\/evidence\/probe\/trial-5\.log/.test(h)), r.hard);
r = intakeChecks(task({ probe: probeOf(['pass', 'pass', 'pass', 'pass', 'pass', 'fail', 'fail', 'fail']) }));
check('2.9.10: five passes in eight is refused as too easy, saying how many passed', !r.ok && r.hard.some((h) => /GPT-6\.3 Astra passed 5 of 8 trials/.test(h) && /at most 4 of 8/.test(h)), r.hard);
r = intakeChecks(task({ probe: probeOf(['pass', 'pass', 'pass', 'pass', 'fail', 'fail', 'fail', 'fail']) }));
check('2.9.10: four passes in eight is inside the band', r.ok, r.hard);
r = intakeChecks(task({ probe: probeOf(ONE_PASS, { model: 'openai/gpt-6.3-astra' }) }));
check('the model may carry its provider prefix (openai/gpt-6.3-astra)', r.ok && r.probe.model === 'gpt-6.3-astra', r.hard);
r = intakeChecks(task({ probe: probeOf(ONE_PASS, { model: 'gpt-6.2-astra' }) }));
check('a probe by another model is refused, and the message names both models', !r.ok && r.hard.some((h) => /must use GPT-6\.3 Astra \(gpt-6\.3-astra\) or Claude Opus 5\.6 \(claude-opus-5-6\) at xhigh effort/.test(h)), r.hard);
r = intakeChecks(task({ probe: probeOf(ONE_PASS, { effort: 'high' }) }));
check('a probe below xhigh effort is refused', !r.ok && r.hard.some((h) => /xhigh effort/.test(h)), r.hard);
r = intakeChecks(task({ probe: probeOf(ONE_PASS, { budget_minutes: 120 }) }));
check('a probe with less than 4 hours per trial is refused', !r.ok && r.hard.some((h) => /at least 240 minutes \(4 hours\)/.test(h)), r.hard);
r = intakeChecks(task({ probe: probeOf(['fail', 'fail', 'fail', 'fail', 'fail', 'fail', 'fail', 'error']) }));
check('trials that did not run do not count: seven results are too few', !r.ok && r.hard.some((h) => /at least 8 trials that ran/.test(h) && /has 7/.test(h)), r.hard);
r = intakeChecks(task({ probe: probeOf(['fail', 'fail', 'fail', 'fail', 'fail', 'fail', 'fail', 'fail', 'refused']) }));
check('...and with eight results plus a refusal it passes, noting the refusal', r.ok && r.flags.some((f) => /refused or did not run/.test(f)), r);
r = intakeChecks(task({ probe: '{"model": "gpt-6.3-astra",' }));
check('an unreadable probe is refused', !r.ok && r.hard.some((h) => /not valid JSON/.test(h)), r.hard);
r = intakeChecks(task({ drop: [PROBE_PATH] }));
check('a task without a probe is refused, and the message states the rule', !r.ok && r.hard.some((h) => /Missing authoring\/evidence\/difficulty_probe\.json/.test(h) && /\(gpt-6\.3-astra\) or Claude Opus 5\.6 \(claude-opus-5-6\) at xhigh/.test(h) && /at most 4 passes/.test(h)), r.hard);
r = intakeChecks(task({ toml: TOML.replace('[task]\n', '[task]\nauthors = [{ name = "Jane Doe", email = "jane@example.com" }]\n') }));
check('author details in task.toml are refused', !r.ok && r.hard.some((h) => /author details \(task\.authors\)/.test(h)), r.hard);
r = intakeChecks(task({ toml: TOML.replace('[metadata]\n', '[metadata]\nrelevant_experience = "Ten years of lens modelling"\nauthor_name = "Jane Doe"\n') }));
check('2.9.9: author fields inside [metadata] are refused (relevant_experience, author_name)', !r.ok && r.hard.some((h) => /author details/.test(h) && /metadata\.relevant_experience/.test(h) && /metadata\.author_name/.test(h)), r.hard);
r = intakeChecks(task({ toml: TOML.replace(/^research_question = .*\n/m, '').replace(/^expert_result = .*\n/m, '') }));
check('2.9.9: a missing content field of [metadata] is refused, by name', !r.ok && r.hard.some((h) => /missing: research_question, expert_result/.test(h) || (/research_question/.test(h) && /expert_result/.test(h))), r.hard);
r = intakeChecks(task({ toml: TOML.replace(/\[metadata\][\s\S]*?(?=\n\[verifier\])/, '') }));
check('2.9.9: a task.toml without [metadata] is refused, saying what to fill in', !r.ok && r.hard.some((h) => /no \[metadata\] table/.test(h) && /leave out every author field/.test(h)), r.hard);
r = intakeChecks(task({ toml: TOML.replace('tier = "T1"', 'tier = "T3"').replace('domain = "physics-and-astronomy"', 'domain = "astronomy"').replace('category = "Science"', 'category = "Physics"') }));
check('2.9.9: tier, domain and category must be the catalogue\'s values', !r.ok && r.hard.some((h) => /tier must be/.test(h)) && r.hard.some((h) => /domain must be one of/.test(h)) && r.hard.some((h) => /category must be exactly/.test(h)), r.hard);
r = intakeChecks(task({ toml: TOML.replace('data_source = "Synthetic.', 'data_source = "Measured.') }));
check('2.9.9: a T1 task whose data source is not synthetic is pointed out', r.ok && r.flags.some((f) => /T1 takes synthetic inputs/.test(f)), r.flags);
r = intakeChecks(task({ toml: TOML.replace('name = "cupel/decay-dead-time"', 'name = "cupel/Decay_Dead_Time_Fit"') }));
check('2.9.9: the task name must be a short kebab-case slug', !r.ok && r.hard.some((h) => /name must be "cupel\/<slug>"/.test(h)), r.hard);
r = intakeChecks(task({ toml: TOML.replace('artifacts = ["/app/METHODS.md", "/app/result.json"]', 'artifacts = ["/app/result.json"]') }));
check('2.9.9: the artifacts must include /app/METHODS.md', !r.ok && r.hard.some((h) => /METHODS\.md/.test(h)), r.hard);
r = intakeChecks(task({ toml: TOML.replace('cpus = 1', 'cpus = 3').replace('memory_mb = 2048', 'memory_mb = 3000').replace('gpus = 0', 'gpus = 0\nallow_internet = true') }));
check('2.9.9: non-standard CPU and memory sizes and allow_internet are refused', !r.ok && r.hard.some((h) => /cpus must be a standard size/.test(h)) && r.hard.some((h) => /memory_mb must be a standard size/.test(h)) && r.hard.some((h) => /allow_internet/.test(h)), r.hard);
r = intakeChecks(task({ toml: TOML.replace('environment_mode = "separate"', 'environment_mode = "shared"').replace('network_mode = "no-network"', 'network_mode = "bridge"') }));
check('2.9.9: the verifier must run separately with no network', !r.ok && r.hard.some((h) => /environment_mode must be "separate"/.test(h)) && r.hard.some((h) => /network_mode must be "no-network"/.test(h)), r.hard);
r = intakeChecks(task({ drop: ['solution/controls/near-copy/solve.sh', 'solution/controls/near-copy/fit.py'] }));
check('2.9.9: a missing control is refused, by path', !r.ok && r.hard.some((h) => /Missing control\(s\): solution\/controls\/near-copy\/solve\.sh/.test(h)), r.hard);
r = intakeChecks(task({ add: [{ path: 'controls/shortcut/solve.sh', data: '#!/bin/bash\n' }] }));
check('2.9.9: controls in both places are refused', !r.ok && r.hard.some((h) => /both solution\/controls\/ and controls\//.test(h)), r.hard);
r = intakeChecks(zipOf(taskFiles().map((f) => (f.path.startsWith('solution/controls/') ? { ...f, path: f.path.replace('solution/controls/', 'controls/') } : f))));
check('2.9.9: older bundles with controls/ at the root still pass, with a note', r.ok && r.flags.some((f) => /controls\/ at the root/.test(f)), [r.hard, r.flags]);
r = intakeChecks(task({ toml: TOML.replace('published_answer = false', 'published_answer = true') }));
check('2.9.9: a published answer needs its published-answer control', !r.ok && r.hard.some((h) => /published-answer\/solve\.sh is required/.test(h)), r.hard);
r = intakeChecks(task({ drop: ['README.md'], add: [{ path: 'README.md', data: '# My task\n\n## Difficulty\n\nHard.\n' }] }));
check('2.9.9: README.md needs its three sections', !r.ok && r.hard.some((h) => /## Reference solution/.test(h) && /## Verification/.test(h)), r.hard);
r = intakeChecks(task({ tweak: 'The half-life must be within a tolerance of 0.05 s.' }));
check('2.9.9: an instruction that states a tolerance is pointed out', r.ok && r.flags.some((f) => /tolerance or pass threshold/.test(f)), r.flags);
r = intakeChecks(task({ add: [{ path: 'authoring/notes.md', data: 'notes' }] }));
check('2.9.9: a loose file directly in authoring/ is pointed out (only hint.md goes there)', r.ok && r.flags.some((f) => /Only hint\.md goes directly in authoring\//.test(f)), r.flags);
r = intakeChecks(zipOf(taskFiles().map((f) => (f.path === PROBE_PATH ? { ...f, path: 'authoring/difficulty_probe.json' } : f))));
check('2.9.9: the probe in its old place is still read, with a note to move it', r.ok && r.probe && r.probe.trials === 8 && r.flags.some((f) => /Move the probe report/.test(f)), [r.hard, r.flags]);
r = intakeChecks(task({ drop: ['tests/Dockerfile'] }));
check('2.9.9: the verifier needs its own Dockerfile', !r.ok && r.hard.some((h) => /Missing tests\/Dockerfile/.test(h)), r.hard);
r = intakeChecks(task({ toml: TOML.replace('[task]\n', '[task]\nauthor_email = "x@y.org"\n') }));
check('an author_email key is refused', !r.ok && r.hard.some((h) => /task\.author_email/.test(h)), r.hard);
r = intakeChecks(task({ toml: TOML.replace(/description = "[^"]*"/, 'description = "Ask me at someone@lab.example.org"') }));
check('an email address anywhere in task.toml is refused', !r.ok && r.hard.some((h) => /contains an email address/.test(h)), r.hard);
r = intakeChecks(task({ add: [{ path: 'README.md2', data: '' }, { path: 'environment/docs/notes.md', data: 'Questions: tasks@cupel.example.com' }] }));
check('an email address elsewhere is pointed out but not refused (data may hold made-up ones)', r.ok && r.flags.some((f) => /Email addresses appear in environment\/docs\/notes\.md/.test(f)), r);
r = intakeChecks(task({ probe: JSON.stringify({ model: 'gpt-6.3-astra', effort: 'xhigh', budget_minutes: 240, trials: ONE_PASS.map((o) => ({ outcome: o })) }) }));
check('a probe without logs passes with a note asking for them', r.ok && r.flags.some((f) => /names no trial logs/.test(f)), r.flags);
r = intakeChecks(task({ probe: probeOf(ONE_PASS).replace('trial-8.log', 'trial-9.log') }));
check('a log the probe names but the zip lacks is pointed out', r.ok && r.flags.some((f) => /trial-9\.log/.test(f)), r.flags);
r = intakeChecks(task({ drop: ['tests/test.sh', 'tests/verify.py'], add: [{ path: 'tests/test.sh', data: '#!/bin/sh\necho done\n' }] }));
check('a verifier that never writes the reward is refused', !r.ok && r.hard.some((h) => /reward\.txt/.test(h)), r.hard);
r = intakeChecks(task({ add: [{ path: 'environment/.env', data: 'KEY=1' }] }));
check('a keys file is refused', !r.ok && r.hard.some((h) => /keys or passwords/.test(h)), r.hard);
r = intakeChecks(task({ toml: TOML.replace('timeout_sec = 28800.0', 'timeout_sec = 14400.0') }));
check('2.9.9: the agent timeout must be exactly 28800 s', !r.ok && r.hard.some((h) => /timeout_sec must be exactly 28800/.test(h)), r.hard);
const strict = { ...DEFAULT_RULE, trials: 10, max_passes: 2, budget_minutes: 300 };
r = intakeChecks(task(), strict);
check('the rule in force is applied (10 trials, at most 2 passes, 300 minutes)', !r.ok && r.hard.some((h) => /at least 300 minutes/.test(h)) && r.hard.some((h) => /at least 10 trials/.test(h)), r.hard);
check('checkProbe alone refuses a list without outcomes', checkProbe(JSON.stringify({ model: 'gpt-6.3-astra', effort: 'xhigh', budget_minutes: 240, trials: [{}, {}] })).hard.some((h) => /no outcome/.test(h)));
r = intakeChecks(Buffer.from('not a zip, only text that is long enough to look like one'));
check('a file that is not a zip is refused', !r.ok && r.hard.length === 1, r.hard);

// ===== part 2: the API =====
const DB = 'cupel_v296_test';
const psql = (args) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
psql(['-d', 'postgres', '-c', `drop database if exists ${DB}`, '-c', `create database ${DB}`]);
for (const f of readdirSync('netlify/database/migrations').sort()) psql(['-d', DB, '-f', `netlify/database/migrations/${f}`]);
const sql = (q) => psql(['-d', DB, '-Atc', q]).trim();
const quiet = { error() {}, warn() {} };
const api = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: null, mailer: null, config: { adminEmails: ['admin@cupel.test'] }, log: quiet });
const U = (n, email, name) => ({ sub: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, email, user_metadata: { full_name: name } });
const admin = U(1, 'admin@cupel.test', 'Peter Owner'); const c1 = U(2, 'c1@cupel.test', 'Amina Contributor'); const c2 = U(3, 'c2@cupel.test', 'Brian Contributor');
const call = async (user, method, path, body) => api.handle({ method, path, user, rawBody: body === undefined ? '' : JSON.stringify(body) });
const ok = (x) => x.status === 200;
for (const u of [admin, c1, c2]) await call(u, 'GET', '/me');
const DECL = { original: true, unpublished: true, no_confidential: true, no_author: true, sale: true, safe: true, ai_used: false };
const send = (user, zip, extra = {}) => call(user, 'POST', '/intake/tasks', { data_b64: zip.toString('base64'), declarations: DECL, domain: 'Astronomy', ...extra });

r = await call(null, 'GET', '/intake/rule');
check('2.9.10: the rule is public: $80, GPT-6.3 Astra or Claude Opus 5.6 at xhigh, 8 trials, at most 4 passes, 240 minutes, a $20 bonus every 3', ok(r) && r.body.pay_cents === 8000 &&
  r.body.model === 'gpt-6.3-astra' && r.body.effort === 'xhigh' && JSON.stringify(r.body.models.map((m) => m.model + '@' + m.effort)) === '["gpt-6.3-astra@xhigh","claude-opus-5-6@xhigh"]' &&
  r.body.trials === 8 && r.body.max_passes === 4 && r.body.budget_minutes === 240 && r.body.on === true && r.body.bonus_cents === 2000 && r.body.bonus_every === 3, r.body);
check('2.9.7: the domains Cupel takes for now are part of the rule', JSON.stringify(r.body.domains) === JSON.stringify(['Scientific computing', 'Astronomy', 'Astrophysics', 'Physics']), r.body.domains);
r = await send(c1, TPL);
check('the template as it ships is refused with the check\'s list', r.status === 400 && /needs fixing/.test(r.body.error) && r.body.checks.hard.length === 1, r.body);
r = await send(c1, task({ toml: TOML.replace('[metadata]\n', '[metadata]\nauthor_email = "jane@lab.example.org"\n') }));
check('a task with an author field is refused before anything is stored', r.status === 400 && r.body.checks && r.body.checks.hard.some((h) => /author details/.test(h)) && sql('select count(*) from app.intake_tasks') === '0', r.body);
const zip1 = task({ tweak: 'Task one.' });
r = await send(c1, zip1, { declarations: { ...DECL, sale: false } });
check('every declaration must be ticked, the sale included', r.status === 400 && /tick every declaration/.test(r.body.error), r.body);
r = await send(c1, zip1, { declarations: { ...DECL, ai_used: undefined } });
check('the contributor must say whether AI tools were used', r.status === 400 && /AI tools/.test(r.body.error), r.body);
r = await send(c1, zip1, { domain: undefined });
check('2.9.7: a task needs its domain', r.status === 400 && /choose the task's domain/.test(r.body.error), r.body);
r = await send(c1, zip1, { domain: 'Chemistry' });
check('2.9.7: a domain Cupel does not take now is refused, and the answer names the four', r.status === 400 && /Scientific computing, Astronomy, Astrophysics, Physics/.test(r.body.error) &&
  sql('select count(*) from app.intake_tasks') === '0', r.body);
r = await send(c1, zip1, { domain: 'astronomy' });
const t1 = r.body;
check('2.9.7: the domain is matched without regard to case and kept as Cupel names it', ok(r) && t1.domain === 'Astronomy', t1.domain);
check('a good task is taken: TI-0001, waiting for Cupel, with its probe and no notes', ok(r) && t1.code === 'TI-0001' && t1.status === 'submitted' && t1.probe.passes === 1 && t1.probe.trials === 8 &&
  t1.flags.length === 0 && t1.offer_cents === 8000 && t1.bundle.sha256 === createHash('sha256').update(zip1).digest('hex'), r.body);
check('the original file name is not kept anywhere', !JSON.stringify(t1).includes('.zip') && sql("select count(*) from information_schema.columns where table_schema = 'app' and table_name = 'intake_bundles' and column_name = 'file_name'") === '0');
r = await send(c2, zip1);
check('the exact same zip cannot be sent twice, by anyone', r.status === 400 && /sent before/.test(r.body.error), r.body);
r = await call(c1, 'GET', '/intake/tasks/' + t1.id + '/bundle');
check('the contributor downloads what they sent, named by the code', ok(r) && r.body.file_name === 'TI-0001-v1.zip' && Buffer.from(r.body.data_b64, 'base64').equals(zip1), r.body.file_name);
r = await call(c2, 'GET', '/intake/tasks/' + t1.id + '/bundle');
check('another contributor cannot', r.status === 404, r.status);
r = await call(c1, 'GET', '/admin/intake');
check('a contributor cannot open the inbox', r.status === 403, r.status);
r = await call(admin, 'GET', '/admin/intake');
let a1 = r.body.tasks.find((x) => x.id === t1.id);
check('the inbox shows the task with its contributor (for payment), probe, summary and declared AI use', ok(r) && a1.contributor.email === 'c1@cupel.test' && a1.probe.passes === 1 &&
  a1.summary.instruction.includes('Task one.') && a1.declarations.ai_used === false && r.body.counts.submitted === 1, r.body);
r = await call(admin, 'GET', '/intake/tasks/' + t1.id + '/bundle');
check('Cupel downloads the task', ok(r) && Buffer.from(r.body.data_b64, 'base64').equals(zip1));
check('the inbox carries the evidence: every attempt with its excerpt', a1.probe.attempts.length === 8 && a1.probe.attempts.every((a) => a.excerpt && a.log), a1.probe.attempts.length);
r = await call(c1, 'GET', '/intake/tasks/' + t1.id + '/file?path=' + encodeURIComponent('authoring/evidence/probe/trial-3.log'));
check('the contributor opens a whole log of the probe', ok(r) && r.body.text === 'trial 3: reward 0' && r.body.path === 'authoring/evidence/probe/trial-3.log', r.body);
r = await call(admin, 'GET', '/intake/tasks/' + t1.id + '/file?path=instruction.md');
check('Cupel opens the whole instructions', ok(r) && r.body.text.includes('Task one.'), r.status);
r = await call(c2, 'GET', '/intake/tasks/' + t1.id + '/file?path=instruction.md');
check('another contributor cannot', r.status === 404, r.status);
r = await call(admin, 'GET', '/intake/tasks/' + t1.id + '/file?path=' + encodeURIComponent('authoring/evidence/probe/none.log'));
check('a file that is not in the task is a 404', r.status === 404, r.body);
r = await call(c1, 'POST', '/admin/intake/' + t1.id + '/review');
check('a contributor cannot mark a task in review', r.status === 403, r.body);
r = await call(admin, 'POST', '/admin/intake/' + t1.id + '/review');
check('Cupel marks the task in review', ok(r) && r.body.status === 'in_review', r.body.status);
r = await call(c1, 'GET', '/intake/mine');
check('the contributor sees it in review', ok(r) && r.body.tasks.find((x) => x.id === t1.id).status === 'in_review');
r = await call(admin, 'POST', '/admin/intake/' + t1.id + '/review');
check('only a new task can be marked in review', r.status === 400, r.body);
const PROBE = { model: 'gpt-6.3-astra', effort: 'xhigh', budget_minutes: 240, agent: 'terminus-2' };
r = await call(c1, 'POST', '/admin/intake/' + t1.id + '/trials', { ...PROBE, fail: 5 });
check('a contributor cannot record trials', r.status === 403, r.body);
r = await call(admin, 'POST', '/admin/intake/' + t1.id + '/trials', { ...PROBE, fail: 3, cost_cents: 4000, minutes: 240, evidence_url: 'https://example.org/run/1' });
check('three failures are not yet decisive: still in review, and the verdict says four are needed', ok(r) && r.body.status === 'in_review' && r.body.verdict.fails === 3 && r.body.verdict.fails_needed === 4 && r.body.verdict.result === 'open', r.body.verdict);
r = await call(admin, 'POST', '/admin/intake/' + t1.id + '/trials', { model: 'claude-fable-5-2', effort: 'xhigh', budget_minutes: 240, fail: 3 });
check('trials by another model do not count', ok(r) && r.body.status === 'in_review' && r.body.verdict.fails === 3, r.body.verdict);
r = await call(admin, 'POST', '/admin/intake/' + t1.id + '/trials', { model: 'claude-opus-5-6', effort: 'xhigh', budget_minutes: 240, fail: 3 });
check('2.9.10: trials by the other listed model do not count for a task probed with GPT-6.3 Astra', ok(r) && r.body.status === 'in_review' && r.body.verdict.fails === 3 && r.body.verdict.model === 'gpt-6.3-astra', r.body.verdict);
r = await call(admin, 'POST', '/admin/intake/' + t1.id + '/trials', { ...PROBE, budget_minutes: 120, fail: 2 });
check('trials with a shorter budget than the rule do not count', ok(r) && r.body.status === 'in_review' && r.body.verdict.fails === 3, r.body.verdict);
r = await call(admin, 'POST', '/admin/intake/' + t1.id + '/trials', { ...PROBE, effort: 'high', fail: 2 });
check('trials at a lower effort do not count', ok(r) && r.body.status === 'in_review', r.body.verdict);
r = await call(admin, 'POST', '/admin/intake/' + t1.id + '/trials', { ...PROBE, fail: 1 });
check('2.9.10: a fourth failure verifies the task: whatever the other four trials do, at most 4 of 8 can pass', ok(r) && r.body.status === 'verified' && r.body.verdict.result === 'in_band', r.body);
r = await call(admin, 'POST', '/admin/intake/' + t1.id + '/trials', { ...PROBE, pass: 4 });
check('2.9.10: four passes keep it in the band', ok(r) && r.body.status === 'verified', r.body.verdict);
r = await call(admin, 'POST', '/admin/intake/' + t1.id + '/trials', { model: 'openai/gpt-6.3-astra', effort: 'xhigh', budget_minutes: 240, pass: 1 });
const easy = r.body;
check('2.9.10: a fifth pass makes it too easy (the provider prefix is understood)', ok(r) && easy.status === 'too_easy' && easy.verdict.passes === 5, r.body.verdict);
r = await call(admin, 'POST', '/admin/intake/' + t1.id + '/decide', { decision: 'accept' });
check('a task Cupel\'s probe found too easy cannot be accepted', r.status === 400 && /too easy/.test(r.body.error), r.body);
const lastPass = easy.trials.filter((x) => x.outcome === 'pass').pop();
r = await call(admin, 'POST', '/admin/intake/trials/' + lastPass.id + '/remove');
check('removing a mistaken trial works the status out again', ok(r) && r.body.status === 'verified', r.body.status);
r = await call(c1, 'GET', '/intake/mine');
let m1 = r.body.tasks.find((x) => x.id === t1.id);
check('the contributor sees the status and Cupel\'s trials, without costs, evidence links, notes or their own contact', ok(r) && m1.status === 'verified' && m1.trials.length > 0 &&
  m1.trials.every((x) => !('cost_cents' in x) && !('evidence_url' in x) && !('note' in x)) && !('contributor' in m1) && !('manifest' in m1), m1);
r = await call(admin, 'POST', '/admin/intake/' + t1.id + '/decide', { decision: 'accept' });
check('acceptance pays the offer: $80 becomes the contributor\'s earning at once, with no bonus for a first task', ok(r) && r.body.status === 'accepted' && r.body.pay_cents === 8000 && r.body.paid.amount_cents === 8000 &&
  r.body.paid.status === 'available' && r.body.paid.bonus_cents === null, r.body);
check('the earning is an ordinary one, available for a payout request', sql(`select amount_cents || ' ' || status || ' ' || (payout_id is null) from app.task_earnings where intake_task_id = '${t1.id}'`) === '8000 available true' &&
  sql(`select coalesce(sum(amount_cents), 0) from app.task_earnings where worker_id = '${c1.sub}' and status = 'available' and payout_id is null`) === '8000');
r = await call(c1, 'GET', '/intake/mine');
check('the contributor sees the acceptance, what they earned and how far the next bonus is', ok(r) && r.body.earned_cents === 8000 && r.body.tasks.find((x) => x.id === t1.id).status === 'accepted' &&
  r.body.bonus.accepted === 1 && r.body.bonus.to_next === 2 && r.body.bonus.cents === 2000 && r.body.bonus.every === 3 && r.body.bonus.earned_cents === 0, r.body.bonus);
check('2.9.8: an accepted task says its pay is not in a payout yet', r.body.tasks.find((x) => x.id === t1.id).paid.payout_status === null, r.body.tasks.find((x) => x.id === t1.id).paid);
r = await call(c1, 'POST', '/tasks/payouts', { method: 'paypal', destination: 'amina@example.com' });
const pay1 = r.body.payout_id;
r = await call(c1, 'GET', '/intake/mine');
check('2.9.8: once the contributor asks for a payout, the task says so', ok(r) && r.body.tasks.find((x) => x.id === t1.id).paid.payout_status === 'requested' && r.body.tasks.find((x) => x.id === t1.id).paid.paid_at === null, r.body.tasks.find((x) => x.id === t1.id).paid);
r = await call(admin, 'POST', '/admin/tasks/payouts/' + pay1 + '/paid', { reference: 'PAYPAL-8000-TI1', note: 'Paid by PayPal' });
r = await call(c1, 'GET', '/intake/mine');
check('2.9.8: once Cupel pays it, the task says when it was paid', ok(r) && r.body.tasks.find((x) => x.id === t1.id).paid.payout_status === 'paid' && typeof r.body.tasks.find((x) => x.id === t1.id).paid.paid_at === 'string', r.body.tasks.find((x) => x.id === t1.id).paid);
r = await call(admin, 'GET', '/admin/intake');
check('2.9.8: ...and so does the inbox', r.body.tasks.find((x) => x.id === t1.id).paid.payout_status === 'paid');
r = await call(admin, 'GET', '/admin/intake');
a1 = r.body.tasks.find((x) => x.id === t1.id);
check('a decided task comes into the inbox without its long texts (they load on demand), keeping each attempt\'s result and log', ok(r) && !('instruction' in a1.summary) &&
  a1.probe.attempts.length === 8 && a1.probe.attempts.every((a) => !('excerpt' in a) && a.log && a.outcome) && a1.probe.passes === 1, a1.probe.attempts[0]);
r = await call(admin, 'POST', '/admin/intake/' + t1.id + '/decide', { decision: 'accept' });
check('a task is paid once', r.status === 400 && sql(`select count(*) from app.task_earnings where intake_task_id = '${t1.id}'`) === '1', r.body);
r = await call(admin, 'POST', '/admin/intake/' + t1.id + '/trials', { ...PROBE, pass: 5 });
check('an accepted task takes no more trials', r.status === 400, r.body);
r = await call(admin, 'POST', '/admin/intake/trials/' + easy.trials[0].id + '/remove');
check('...and its trials stay as they are', r.status === 400 && /accepted/.test(r.body.error), r.body);
r = await call(c1, 'POST', '/intake/tasks/' + t1.id + '/withdraw');
check('an accepted task cannot be withdrawn', r.status === 400, r.body);

// a second task: verified by hand, returned, sent again
const zip2 = task({ tweak: 'Task two.' });
r = await send(c1, zip2); const t2 = r.body;
check('a second task is TI-0002', ok(r) && t2.code === 'TI-0002', r.body);
r = await call(admin, 'POST', '/admin/intake/' + t2.id + '/review');
r = await call(admin, 'POST', '/admin/intake/' + t2.id + '/trials', { ...PROBE, pass: 5 });
check('a task in review that Astra passes five times is too easy', ok(r) && r.body.status === 'too_easy', r.body.status);
r = await call(admin, 'POST', '/admin/intake/' + t2.id + '/decide', { decision: 'return', note: 'short' });
check('returning needs a reason of at least 10 characters', r.status === 400, r.body);
r = await call(admin, 'POST', '/admin/intake/' + t2.id + '/decide', { decision: 'return', note: 'Astra passed 4 of 4 of our trials: the hidden cases need the drift term.' });
check('returned to the contributor with the note', ok(r) && r.body.status === 'returned', r.body.status);
r = await send(c1, zip2, { task_id: t2.id });
check('the same zip is not taken as a new version', r.status === 400 && /sent before/.test(r.body.error), r.body);
const zip2b = task({ tweak: 'Task two, harder.' });
r = await send(c2, zip2b, { task_id: t2.id });
check('someone else cannot send a version of it', r.status === 404, r.body);
r = await call(admin, 'PATCH', '/admin/intake/settings', { pay_cents: 10000 });
check('the pay can change', ok(r) && r.body.pay_cents === 10000, r.body);
r = await send(c1, zip2b, { task_id: t2.id });
check('a new version starts over: version 2, new (no longer in review), no trials, the new offer fixed', ok(r) && r.body.version === 2 && r.body.status === 'submitted' &&
  r.body.trials.length === 0 && r.body.offer_cents === 10000, r.body);
r = await call(admin, 'GET', '/admin/intake');
a1 = r.body.tasks.find((x) => x.id === t2.id);
check('every version is kept', a1.versions.length === 2 && a1.versions[1].version === 2, a1.versions);
r = await call(c1, 'GET', '/intake/tasks/' + t2.id + '/bundle?version=1');
check('an earlier version can be downloaded', ok(r) && r.body.file_name === 'TI-0002-v1.zip' && Buffer.from(r.body.data_b64, 'base64').equals(zip2), r.body.file_name);
r = await call(admin, 'POST', '/admin/intake/' + t2.id + '/decide', { decision: 'accept' });
check('Cupel can accept a new task straight away (it verified the evidence itself), at the offer in force when it was sent ($100)', ok(r) && r.body.status === 'accepted' && r.body.pay_cents === 10000, r.body);

// the waiting limit, withdrawals, rejections
const zips = [3, 4, 5, 6].map((k) => task({ tweak: 'Task ' + k + ' by c2.' }));
const sent = [];
for (const z of zips.slice(0, 3)) { r = await send(c2, z); sent.push(r.body); }
check('a contributor may have three tasks waiting', sent.every((x) => x.status === 'submitted'), sent.map((x) => x.status));
r = await send(c2, zips[3]);
check('...and not a fourth', r.status === 400 && /already have 3 task/.test(r.body.error), r.body);
r = await call(c2, 'POST', '/intake/tasks/' + sent[0].id + '/withdraw');
check('a waiting task can be withdrawn', ok(r) && sql(`select status from app.intake_tasks where id = '${sent[0].id}'`) === 'withdrawn');
r = await send(c2, zips[3]);
check('...which frees a place', ok(r) && r.body.status === 'submitted', r.body);
r = await call(admin, 'GET', '/admin/intake');
check('withdrawn tasks leave the inbox', ok(r) && !r.body.tasks.some((x) => x.id === sent[0].id), r.body.counts);
r = await call(admin, 'POST', '/admin/intake/' + sent[1].id + '/decide', { decision: 'reject', note: 'The verifier accepts a hard-coded answer for case 3.' });
check('a task can be rejected with a reason', ok(r) && r.body.status === 'rejected', r.body);
r = await call(c2, 'GET', '/intake/mine');
check('the contributor sees the reason', ok(r) && /hard-coded/.test(r.body.tasks.find((x) => x.id === sent[1].id).admin_note));
r = await call(admin, 'POST', '/admin/intake/' + sent[1].id + '/decide', { decision: 'accept' });
check('a rejected task cannot be accepted', r.status === 400, r.body);

// settings
r = await call(admin, 'PATCH', '/admin/intake/settings', { trials: 3, max_passes: 3 });
check('the most passes must be fewer than the trials', r.status === 400 && /fewer than the trials/.test(r.body.error), r.body);
r = await call(c1, 'PATCH', '/admin/intake/settings', { pay_cents: 1 });
check('a contributor cannot change the settings', r.status === 403, r.body);
r = await call(admin, 'POST', '/admin/intake/' + sent[2].id + '/trials', { ...PROBE, fail: 6 });
check('six failures verify a task under the default rule', ok(r) && r.body.status === 'verified', r.body.status);
r = await call(admin, 'PATCH', '/admin/intake/settings', { trials: 10, max_passes: 2 });
check('a stricter rule moves waiting tasks back: six failures of ten needed eight', ok(r) && sql(`select status from app.intake_tasks where id = '${sent[2].id}'`) === 'submitted', r.body);
r = await call(c1, 'POST', '/intake/tasks', { data_b64: task({ tweak: 'Under the strict rule.' }).toString('base64'), declarations: DECL });
check('uploads follow the rule in force (10 trials)', r.status === 400 && r.body.checks.hard.some((h) => /at least 10 trials/.test(h)), r.body);
r = await call(admin, 'PATCH', '/admin/intake/settings', { domains: ['Physics', ' Physics ', 'Scientific computing'], trials: 8, max_passes: 4 });
check('2.9.7: the domains can change (trimmed, without repeats)', ok(r) && JSON.stringify(r.body.domains) === JSON.stringify(['Physics', 'Scientific computing']), r.body.domains);
r = await call(admin, 'PATCH', '/admin/intake/settings', { domains: [] });
check('2.9.7: at least one domain stays', r.status === 400, r.body);
r = await send(c1, task({ tweak: 'An astronomy task after the change.' }), { domain: 'Astronomy' });
check('2.9.7: after the change an astronomy task is refused', r.status === 400 && /Physics, Scientific computing/.test(r.body.error), r.body);
r = await call(admin, 'PATCH', '/admin/intake/settings', { domains: ['Scientific computing', 'Astronomy', 'Astrophysics', 'Physics'] });
r = await call(admin, 'PATCH', '/admin/intake/settings', { trials: 8, max_passes: 4, on: false });
r = await send(c1, task({ tweak: 'While closed.' }));
check('a closed intake takes nothing', r.status === 400 && /closed/.test(r.body.error), r.body);
r = await call(admin, 'PATCH', '/admin/intake/settings', { on: true, model: 'openai/gpt-6.3-astra' });
check('the model is stored without its provider prefix (the 2.9.6 field changes the first probe model and keeps the second)', ok(r) && r.body.model === 'gpt-6.3-astra' && r.body.on === true &&
  r.body.models.length === 2 && r.body.models[0].label === 'GPT-6.3 Astra' && r.body.models[1].model === 'claude-opus-5-6', r.body);

// the database's own guard: a probe outside the rule is refused even if it reached the database
let guard = null;
try { sql(`set request.jwt.claims = '{"sub": "${c2.sub}"}'; select app.submit_intake_task(null, 'Astronomy', encode('x', 'base64'), repeat('a', 64), '[]', '{}', '{"model": "gpt-6.3-astra", "effort": "xhigh", "budget_minutes": 240, "trials": 8, "passes": 5}', '[]', '{"original": true, "unpublished": true, "no_confidential": true, "sale": true, "no_author": true, "safe": true, "ai_used": false}')`); }
catch (e) { guard = String(e.stderr || e.message); }
check('the database refuses a probe outside the rule on its own', guard && /difficulty probe must show/.test(guard), guard);
let direct = null;
try { sql('set role authenticated; select count(*) from app.intake_tasks'); } catch (e) { direct = String(e.stderr || e.message); }
check('signed-in users cannot read the intake tables directly', direct && /permission denied/.test(direct), direct);
check('the audit log records sending, review, trials, acceptance, returns, rejections, withdrawals and settings',
  ['intake.submit', 'intake.in_review', 'intake.trials', 'intake.accept', 'intake.return', 'intake.reject', 'intake.withdraw', 'intake.settings'].every((a) => Number(sql(`select count(*) from app.audit_log where action = '${a}'`)) > 0));
check('2.9.6 also repairs the frontier trials\' evidence-link check (PostgreSQL allows at most 255 repeats)', !sql("select pg_get_constraintdef(oid) from pg_constraint where conname = 'frontier_trials_evidence_url_check'").includes('490') &&
  sql("select ('https://example.org/run/1' ~ '^https://\\S+$')::text") === 'true');

console.log(failed ? `${failed} FAILED, ${passed} passed` : `ALL 2.9.6 TESTS PASSED (${passed})`);
process.exit(failed ? 1 : 0);
