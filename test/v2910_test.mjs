// Cupel 2.9.10: Task intake pays $80 per accepted task and a $20 bonus for every 3 accepted tasks, takes a difficulty probe by
// Claude Opus 5.6 as well as GPT-6.3 Astra (each at xhigh effort), and takes tasks the probe model passes at most 4 times in 8.
// Part 1 checks the upload check (no database). Part 2 runs the API against a fresh local database: the rule, an Opus probe and
// Cupel's own trials for it, the bonus (when it comes, once, in the earnings and the payouts, the progress the contributor sees),
// the offer kept by tasks sent before a change, the settings for the models and the bonus, and the database's own guard.
// Part 3 upgrades a database from 2.9.9: the default pay and band move to $80 and 4 of 8, a pay Cupel set itself stays.
// Run: node test/v2910_test.mjs
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { connect } from './lib/pgwire.mjs';
import { makeZip } from './lib/zipw.mjs';
import { createApi } from '../server/api.mjs';
import { makeDb } from '../server/db.mjs';
import { readZip, readEntry } from '../server/tasks.mjs';
import { intakeChecks, checkProbe, normModel, modelsText, DEFAULT_RULE, PROBE_PATH } from '../server/intake.mjs';

let passed = 0; let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS: ' + name); } else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 700) : '')); }
}

// ===== part 1: the upload check =====
execFileSync('python3', ['build.py'], { stdio: 'ignore' });
const TPL = readFileSync('dist/netlify/intake-bundle-template.zip');
const tplFiles = readZip(TPL).filter((e) => !e.dir).map((e) => ({ path: e.path.replace(/^intake-task\//, ''), data: readEntry(TPL, e, 5e6) }));
const zipOf = (files) => makeZip(files.map((f) => ({ path: 'my-task/' + f.path, data: Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data) })));
const LOGS = Array.from({ length: 8 }, (_, k) => ({ path: 'authoring/evidence/probe/trial-' + (k + 1) + '.log', data: 'trial ' + (k + 1) + ': reward 0' }));
const probeOf = (outcomes, extra = {}) => JSON.stringify({ model: 'gpt-6.3-astra', effort: 'xhigh', budget_minutes: 240, harness: 'harbor, terminus-2', run_date: '2026-12-21',
  trials: outcomes.map((o, k) => ({ outcome: o, minutes: o === 'pass' ? 150 : 240, log: 'authoring/evidence/probe/trial-' + (k + 1) + '.log' })), ...extra });
const ONE_PASS = ['fail', 'fail', 'pass', 'fail', 'fail', 'fail', 'fail', 'fail'];
const FOUR_PASS = ['pass', 'fail', 'pass', 'fail', 'pass', 'fail', 'pass', 'fail'];
const FIVE_PASS = ['pass', 'pass', 'pass', 'pass', 'pass', 'fail', 'fail', 'fail'];
const task = ({ probe = probeOf(ONE_PASS), tweak = '' } = {}) => zipOf([
  ...tplFiles.filter((f) => f.path !== PROBE_PATH).map((f) => (f.path === 'instruction.md' && tweak ? { path: f.path, data: f.data.toString() + '\n' + tweak + '\n' } : f)),
  { path: PROBE_PATH, data: probe }, ...LOGS]);
const OPUS = { model: 'claude-opus-5-6' };

let r = intakeChecks(task({ probe: probeOf(ONE_PASS, OPUS) }));
check('a probe by Claude Opus 5.6 at xhigh is taken, with no notes', r.ok && r.flags.length === 0 && r.probe.model === 'claude-opus-5-6' && r.probe.effort === 'xhigh', r);
for (const spelling of ['Claude-Opus-5.6', 'anthropic/claude-opus-5-6', ' claude-opus-5.6 ']) {
  r = intakeChecks(task({ probe: probeOf(ONE_PASS, { model: spelling }) }));
  check(`"${spelling}" is read as claude-opus-5-6`, r.ok && r.probe.model === 'claude-opus-5-6', r.hard);
}
check('the spelling of a GPT model is kept (its dots are part of the id)', normModel('openai/GPT-6.3-Astra') === 'gpt-6.3-astra' && normModel('gpt-6.3-astra') === 'gpt-6.3-astra');
r = intakeChecks(task({ probe: probeOf(ONE_PASS, { ...OPUS, effort: 'high' }) }));
check('a probe by Claude Opus 5.6 at high effort is refused, naming the effort it needs', !r.ok && r.hard.some((h) => /A probe by Claude Opus 5\.6 must run at xhigh effort; .* says "high"/.test(h)), r.hard);
r = intakeChecks(task({ probe: probeOf(ONE_PASS, { effort: 'high' }) }));
check('...and so is GPT-6.3 Astra at high effort (Astra stays at xhigh)', !r.ok && r.hard.some((h) => /A probe by GPT-6\.3 Astra must run at xhigh effort/.test(h)), r.hard);
r = intakeChecks(task({ probe: probeOf(FOUR_PASS, OPUS) }));
check('Claude Opus 5.6 passing 4 of 8 is inside the band', r.ok && r.probe.passes === 4, r.hard);
r = intakeChecks(task({ probe: probeOf(FIVE_PASS, OPUS) }));
check('Claude Opus 5.6 passing 5 of 8 is refused as too easy, naming the model', !r.ok && r.hard.some((h) => /^Claude Opus 5\.6 passed 5 of 8 trials\. Cupel takes a task only when it passes at most 4 of 8/.test(h)), r.hard);
for (const other of ['claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5-5']) {
  r = intakeChecks(task({ probe: probeOf(ONE_PASS, { model: other }) }));
  check(`a probe by ${other} is refused`, !r.ok && r.hard.some((h) => /must use GPT-6\.3 Astra \(gpt-6\.3-astra\) or Claude Opus 5\.6 \(claude-opus-5-6\) at xhigh effort/.test(h)), r.hard);
}
const mixed = { ...DEFAULT_RULE, models: [{ model: 'gpt-6.3-astra', effort: 'xhigh', label: 'GPT-6.3 Astra' }, { model: 'claude-opus-5-6', effort: 'max', label: 'Claude Opus 5.6' }] };
check('models at different efforts are named each with its effort', modelsText(mixed) === 'GPT-6.3 Astra (gpt-6.3-astra) at xhigh effort or Claude Opus 5.6 (claude-opus-5-6) at max effort', modelsText(mixed));
r = intakeChecks(task({ probe: probeOf(ONE_PASS, OPUS) }), mixed);
check('...and each model is held to its own effort', !r.ok && r.hard.some((h) => /Claude Opus 5\.6 must run at max effort/.test(h)), r.hard);
r = intakeChecks(task({ probe: probeOf(ONE_PASS, { ...OPUS, effort: 'max' }) }), mixed);
check('...which it then passes', r.ok, r.hard);
const old = { model: 'gpt-6.3-astra', effort: 'xhigh', trials: 8, max_passes: 3, budget_minutes: 240 };
check('a rule from before the list (one model, no models) still works', checkProbe(probeOf(ONE_PASS), old).hard.length === 0 &&
  checkProbe(probeOf(ONE_PASS, OPUS), old).hard.some((h) => /must use gpt-6\.3-astra at xhigh effort/.test(h)), checkProbe(probeOf(ONE_PASS, OPUS), old).hard);
const noLogs = checkProbe(JSON.stringify({ model: 'gpt-6.3-astra', effort: 'xhigh', budget_minutes: 240, trials: Array.from({ length: 8 }, () => ({ outcome: 'fail' })) }));
check('the note for a probe that names no logs points at authoring/evidence/probe/', noLogs.flags.some((f) => /authoring\/evidence\/probe\//.test(f)), noLogs.flags);

// ===== part 2: the API =====
const DB = 'cupel_v2910_test';
const psql = (args, db = DB) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-d', db, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
const MIG = readdirSync('netlify/database/migrations').sort();
psql(['-c', `drop database if exists ${DB}`, '-c', `create database ${DB}`], 'postgres');
for (const f of MIG) psql(['-f', `netlify/database/migrations/${f}`]);
const sql = (q, db = DB) => psql(['-Atc', q], db).trim();
const quiet = { error() {}, warn() {} };
const api = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: null, mailer: null, config: { adminEmails: ['admin@cupel.test'] }, log: quiet });
const U = (n, email, name) => ({ sub: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, email, user_metadata: { full_name: name } });
const admin = U(1, 'admin@cupel.test', 'Peter Owner'); const c1 = U(2, 'c1@cupel.test', 'Amina Contributor'); const c2 = U(3, 'c2@cupel.test', 'Brian Contributor');
const call = async (user, method, path, body) => api.handle({ method, path, user, rawBody: body === undefined ? '' : JSON.stringify(body) });
const ok = (x) => x.status === 200;
for (const u of [admin, c1, c2]) await call(u, 'GET', '/me');
const DECL = { original: true, unpublished: true, no_confidential: true, no_author: true, sale: true, safe: true, ai_used: false };
const send = (user, zip, extra = {}) => call(user, 'POST', '/intake/tasks', { data_b64: zip.toString('base64'), declarations: DECL, domain: 'Astrophysics', ...extra });
let n = 0;
const fresh = (probe) => task({ probe, tweak: 'Task ' + (++n) + '.' });
const accept = (t) => call(admin, 'POST', '/admin/intake/' + t.id + '/decide', { decision: 'accept' });
const bonusRows = (who) => sql(`select count(*) from app.task_earnings where worker_id = '${who.sub}' and intake_bonus_task_id is not null`);

r = await call(null, 'GET', '/intake/rule');
check('the public rule: $80, at most 4 of 8, both models at xhigh with their names, a $20 bonus every 3 accepted tasks', ok(r) && r.body.pay_cents === 8000 && r.body.max_passes === 4 && r.body.trials === 8 &&
  r.body.models.length === 2 && r.body.models[1].label === 'Claude Opus 5.6' && r.body.models[1].effort === 'xhigh' && r.body.bonus_cents === 2000 && r.body.bonus_every === 3, r.body);
check('task_settings keeps the first model in the 2.9.6 columns', sql('select intake_model || \' \' || intake_effort from app.task_settings') === 'gpt-6.3-astra xhigh');

// an Opus probe, and Cupel's own trials for it
r = await send(c1, fresh(probeOf(FOUR_PASS, { model: 'Claude-Opus-5.6' })));
const o1 = r.body;
check('a task probed with Claude Opus 5.6 (4 of 8) is taken, its probe stored under the API id', ok(r) && o1.status === 'submitted' && o1.probe.model === 'claude-opus-5-6' && o1.probe.passes === 4 && o1.offer_cents === 8000, r.body);
check('it is sent under the 2.9.10 terms', sql(`select declarations ->> 'terms' from app.intake_tasks where id = '${o1.id}'`) === 'intake-2026-12b');
check('its verdict follows its own probe model: Claude Opus 5.6 at xhigh', o1.verdict.model === 'claude-opus-5-6' && o1.verdict.label === 'Claude Opus 5.6' && o1.verdict.effort === 'xhigh' && o1.verdict.fails_needed === 4, o1.verdict);
const PROBE = { model: 'gpt-6.3-astra', effort: 'xhigh', budget_minutes: 240, agent: 'terminus-2' };
r = await call(admin, 'POST', '/admin/intake/' + o1.id + '/trials', { ...PROBE, fail: 4 });
check('Cupel\'s trials by GPT-6.3 Astra do not count for a task probed with Opus', ok(r) && r.body.status === 'submitted' && r.body.verdict.fails === 0, r.body.verdict);
r = await call(admin, 'POST', '/admin/intake/' + o1.id + '/trials', { ...PROBE, model: 'claude-opus-5-6', effort: 'high', fail: 4 });
check('...nor do Opus trials at high effort', ok(r) && r.body.verdict.fails === 0, r.body.verdict);
r = await call(admin, 'POST', '/admin/intake/' + o1.id + '/trials', { ...PROBE, model: 'anthropic/claude-opus-5.6', fail: 3 });
check('Opus trials at xhigh count, however the model is spelled (stored as claude-opus-5-6)', ok(r) && r.body.verdict.fails === 3 && r.body.status === 'submitted' &&
  sql(`select string_agg(distinct model, ',') from app.intake_trials where task_id = '${o1.id}' and effort = 'xhigh' and model like 'claude%'`) === 'claude-opus-5-6', r.body.verdict);
r = await call(admin, 'POST', '/admin/intake/' + o1.id + '/trials', { ...PROBE, model: 'claude-opus-5-6', fail: 1 });
check('a fourth Opus failure verifies it', ok(r) && r.body.status === 'verified' && r.body.verdict.result === 'in_band', r.body.verdict);
r = await call(admin, 'POST', '/admin/intake/' + o1.id + '/trials', { ...PROBE, model: 'claude-opus-5-6', pass: 5 });
check('five Opus passes make it too easy', ok(r) && r.body.status === 'too_easy' && r.body.verdict.passes === 5, r.body.verdict);
const lastPass = r.body.trials.filter((x) => x.outcome === 'pass').pop();
r = await call(admin, 'POST', '/admin/intake/trials/' + lastPass.id + '/remove');
check('removing that entry verifies it again', ok(r) && r.body.status === 'verified', r.body.status);

// the bonus: every 3 accepted tasks
r = await accept(o1);
check('the first accepted task pays $80 and no bonus', ok(r) && r.body.paid.amount_cents === 8000 && r.body.paid.bonus_cents === null && bonusRows(c1) === '0', r.body.paid);
r = await call(c1, 'GET', '/intake/mine');
check('the contributor sees 2 more accepted tasks to the next $20 bonus', ok(r) && r.body.bonus.accepted === 1 && r.body.bonus.to_next === 2 && r.body.bonus.earned_cents === 0 && r.body.earned_cents === 8000, r.body.bonus);
const t2 = (await send(c1, fresh(probeOf(ONE_PASS)))).body;
r = await accept(t2);
check('the second pays $80 and no bonus', ok(r) && r.body.paid.amount_cents === 8000 && r.body.paid.bonus_cents === null && bonusRows(c1) === '0', r.body.paid);
const t3 = (await send(c1, fresh(probeOf(FOUR_PASS, OPUS)))).body;
r = await call(c2, 'GET', '/intake/mine');
check('another contributor\'s count is their own', ok(r) && r.body.bonus.accepted === 0 && r.body.bonus.to_next === 3, r.body.bonus);
r = await accept(t3);
check('the third pays $80 and a $20 bonus with it', ok(r) && r.body.paid.amount_cents === 8000 && r.body.paid.bonus_cents === 2000, r.body.paid);
check('the bonus is its own available earning, naming the task that completed the set', sql(`select amount_cents || ' ' || status || ' ' || (intake_task_id is null) from app.task_earnings where intake_bonus_task_id = '${t3.id}'`) === '2000 available true');
check('...and the audit log records it', sql(`select detail ->> 'accepted' || '/' || (detail ->> 'every') || ' ' || (detail ->> 'bonus_cents') from app.audit_log where action = 'intake.bonus'`) === '3/3 2000');
r = await call(c1, 'GET', '/intake/mine');
check('the contributor sees $260 earned (3 x $80 + $20), the bonus, and 3 more to the next', ok(r) && r.body.earned_cents === 26000 && r.body.bonus.earned_cents === 2000 && r.body.bonus.accepted === 3 &&
  r.body.bonus.to_next === 3 && r.body.tasks.find((x) => x.id === t3.id).paid.bonus_cents === 2000, r.body.bonus);
r = await accept(t3);
check('a task is accepted once, so its bonus comes once', r.status === 400 && bonusRows(c1) === '1', r.body);
r = await call(c1, 'POST', '/tasks/payouts', { method: 'paypal', destination: 'amina@example.com' });
check('the bonus goes into a payout request with the fees ($260)', ok(r) && sql(`select sum(amount_cents) from app.task_earnings where payout_id = '${r.body.payout_id}'`) === '26000', r.body);
r = await call(admin, 'GET', '/admin/intake');
check('the inbox counts the bonus in what Task intake paid', ok(r) && r.body.paid_total_cents === 26000 && r.body.paid_month_cents === 26000 && r.body.bonus_total_cents === 2000, [r.body.paid_total_cents, r.body.bonus_total_cents]);
for (let k = 4; k <= 6; k++) {
  const t = (await send(c1, fresh(probeOf(ONE_PASS)))).body;
  r = await accept(t);
  if (k < 6) check(`the ${k}th accepted task brings no bonus`, ok(r) && r.body.paid.bonus_cents === null, r.body.paid);
  else check('the 6th brings the second bonus', ok(r) && r.body.paid.bonus_cents === 2000 && bonusRows(c1) === '2', r.body.paid);
}
// a task sent under the old offer keeps it, and still counts toward the bonus
r = await call(admin, 'PATCH', '/admin/intake/settings', { pay_cents: 7500 });
const oldOffer = (await send(c2, fresh(probeOf(ONE_PASS)))).body;
r = await call(admin, 'PATCH', '/admin/intake/settings', { pay_cents: 8000 });
check('a task sent while the pay was $75 keeps the $75 offer', oldOffer.offer_cents === 7500, oldOffer.offer_cents);
r = await accept(oldOffer);
check('...and is paid $75 when accepted after the change', ok(r) && r.body.paid.amount_cents === 7500, r.body.paid);
const c2a = (await send(c2, fresh(probeOf(ONE_PASS)))).body; await accept(c2a);
const c2b = (await send(c2, fresh(probeOf(ONE_PASS)))).body; r = await accept(c2b);
check('...and counts toward the bonus: the contributor\'s third acceptance brings $20', ok(r) && r.body.paid.amount_cents === 8000 && r.body.paid.bonus_cents === 2000, r.body.paid);
// a cancelled earning: the task stays accepted, so its set does not earn a second bonus
sql(`update app.task_earnings set status = 'cancelled' where intake_task_id = '${c2a.id}'`);
const c2c = (await send(c2, fresh(probeOf(ONE_PASS)))).body; r = await accept(c2c);
check('an earning cancelled by hand does not reopen its set: the 4th acceptance brings no second bonus', ok(r) && r.body.paid.bonus_cents === null && bonusRows(c2) === '1', r.body.paid);
r = await call(c2, 'GET', '/intake/mine');
check('...the progress counts the 4 accepted tasks, and the cancelled $80 is not in what they earned', ok(r) && r.body.bonus.accepted === 4 && r.body.bonus.to_next === 2 &&
  r.body.earned_cents === 7500 + 8000 + 8000 + 2000, [r.body.bonus, r.body.earned_cents]);

// the settings: the bonus
r = await call(admin, 'PATCH', '/admin/intake/settings', { bonus_every: 0 });
check('the bonus can be turned off', ok(r) && r.body.bonus_every === 0, r.body);
const c2d = (await send(c2, fresh(probeOf(ONE_PASS)))).body; await accept(c2d);
const c2e = (await send(c2, fresh(probeOf(ONE_PASS)))).body; r = await accept(c2e);
check('...and then the 6th acceptance brings none', ok(r) && r.body.paid.bonus_cents === null && bonusRows(c2) === '1', r.body.paid);
r = await call(c2, 'GET', '/intake/mine');
check('...and the contributor sees no progress line', ok(r) && r.body.bonus.to_next === null, r.body.bonus);
r = await call(admin, 'PATCH', '/admin/intake/settings', { bonus_every: 7, bonus_cents: 5000 });
check('the bonus and its count can change ($50 for every 7)', ok(r) && r.body.bonus_every === 7 && r.body.bonus_cents === 5000, r.body);
const c2f = (await send(c2, fresh(probeOf(ONE_PASS)))).body; r = await accept(c2f);
check('...and apply from the next acceptance (the 7th brings $50)', ok(r) && r.body.paid.bonus_cents === 5000, r.body.paid);
for (const [bad, why] of [[{ bonus_cents: 100001 }, 'a bonus over $1,000'], [{ bonus_every: 51 }, 'more than 50 tasks per bonus'], [{ bonus_every: -1 }, 'a negative count'], [{ bonus_cents: 'x' }, 'a bonus that is not a number']]) {
  r = await call(admin, 'PATCH', '/admin/intake/settings', bad);
  check('the settings refuse ' + why, r.status === 400, r.body);
}
r = await call(c1, 'PATCH', '/admin/intake/settings', { bonus_cents: 100000 });
check('a contributor cannot change the bonus', r.status === 403, r.body);
r = await call(admin, 'PATCH', '/admin/intake/settings', { bonus_every: 3, bonus_cents: 2000 });

// the settings: the probe models
const M = (model, effort = 'xhigh', label) => ({ model, effort, ...(label === undefined ? {} : { label }) });
for (const [bad, why] of [[[], 'an empty list'], [Array.from({ length: 7 }, (_, k) => M('model-' + k)), 'seven models'], [[M('gpt-6.3-astra'), M('openai/gpt-6.3-astra')], 'a model listed twice'],
  [[M('GPT 6.3 Astra')], 'a name in place of the API id'], [[M('claude-opus-5-6', 'low')], 'an effort other than high, xhigh or max'], ['gpt-6.3-astra', 'a list that is not a list']]) {
  r = await call(admin, 'PATCH', '/admin/intake/settings', { models: bad });
  check('the probe models refuse ' + why, r.status === 400, r.body);
}
r = await call(admin, 'PATCH', '/admin/intake/settings', { models: [M('claude-opus-5.6', 'max', '  Claude Opus 5.6  '), M('gpt-6.3-astra', 'xhigh', '')] });
check('the models can change: ids read like probes, names trimmed, an empty name becomes the id, the first is the 2.9.6 model', ok(r) &&
  JSON.stringify(r.body.models) === JSON.stringify([{ label: 'Claude Opus 5.6', model: 'claude-opus-5-6', effort: 'max' }, { label: 'gpt-6.3-astra', model: 'gpt-6.3-astra', effort: 'xhigh' }]) &&
  r.body.model === 'claude-opus-5-6' && r.body.effort === 'max' && sql("select intake_model || ' ' || intake_effort from app.task_settings") === 'claude-opus-5-6 max', r.body);
r = await send(c1, fresh(probeOf(ONE_PASS, OPUS)));
check('uploads follow the new list: Opus now needs max effort', r.status === 400 && r.body.checks.hard.some((h) => /Claude Opus 5\.6 must run at max effort/.test(h)), r.body);
r = await call(admin, 'PATCH', '/admin/intake/settings', { models: [M('gpt-6.3-astra', 'xhigh', 'GPT-6.3 Astra')] });
r = await send(c1, fresh(probeOf(ONE_PASS, OPUS)));
check('with Astra alone listed, an Opus probe is refused', r.status === 400 && r.body.checks.hard.some((h) => /must use GPT-6\.3 Astra \(gpt-6\.3-astra\) at xhigh effort;/.test(h)), r.body.checks);
const waiting = (await send(c1, fresh(probeOf(ONE_PASS)))).body;
r = await call(admin, 'PATCH', '/admin/intake/settings', { models: [M('gpt-6.3-astra', 'xhigh', 'GPT-6.3 Astra'), M('claude-opus-5-6', 'xhigh', 'Claude Opus 5.6')] });
check('the default pair can be restored', ok(r) && r.body.models.length === 2 && r.body.models[1].model === 'claude-opus-5-6', r.body.models);
r = await call(admin, 'PATCH', '/admin/intake/settings', { model: 'claude-opus-5-6' });
check('the 2.9.6 model field cannot make the first model repeat the second', r.status === 400 && /each probe model once/.test(r.body.error), r.body);
r = await call(admin, 'PATCH', '/admin/intake/settings', { effort: 'max' });
check('the 2.9.6 effort field changes the first model only', ok(r) && r.body.models[0].effort === 'max' && r.body.models[1].effort === 'xhigh' && r.body.models[0].label === 'GPT-6.3 Astra', r.body.models);
r = await call(admin, 'PATCH', '/admin/intake/settings', { effort: 'xhigh' });
r = await call(admin, 'GET', '/admin/intake');
check('a task waiting while the models change keeps its verdict on its own probe model', ok(r) && r.body.tasks.find((x) => x.id === waiting.id).verdict.model === 'gpt-6.3-astra', r.body.tasks.find((x) => x.id === waiting.id).verdict);

// the database's own guard
const probeJson = (model, effort, passes) => JSON.stringify({ model, effort, budget_minutes: 240, trials: 8, passes });
const okProbe = (model, effort, passes) => sql(`select app.intake_probe_ok('${probeJson(model, effort, passes)}'::jsonb)`);
check('the database takes an Opus probe at xhigh with 4 passes', okProbe('claude-opus-5-6', 'xhigh', 4) === 't');
check('...and refuses 5 passes, Opus at high effort, and a model not listed', okProbe('claude-opus-5-6', 'xhigh', 5) === 'f' && okProbe('claude-opus-5-6', 'high', 0) === 'f' && okProbe('claude-opus-5-5', 'xhigh', 0) === 'f');
let guard = null;
try {
  sql(`set request.jwt.claims = '{"sub": "${c2.sub}"}'; select app.submit_intake_task(null, 'Astronomy', encode('x', 'base64'), repeat('a', 64), '[]', '{}', '${probeJson('claude-opus-5-5', 'xhigh', 0)}', '[]', ` +
    `'{"original": true, "unpublished": true, "no_confidential": true, "no_author": true, "sale": true, "safe": true, "ai_used": false}')`);
} catch (e) { guard = String(e.stderr || e.message); }
check('the database\'s refusal names every probe model', guard && /must show gpt-6\.3-astra at xhigh effort or claude-opus-5-6 at xhigh effort, at least 240 minutes per trial, at least 8 trials and at most 4 passes/.test(guard), guard);
let direct = null;
try { sql('set role authenticated; select app.intake_bonus_trg()'); } catch (e) { direct = String(e.stderr || e.message); }
check('nobody can call the bonus trigger function directly', direct && /permission denied|trigger functions can only be called as triggers/.test(direct), direct);
check('the earnings check knows the bonus as a source', /intake_bonus_task_id IS NOT NULL/.test(sql("select pg_get_constraintdef(oid) from pg_constraint where conname = 'task_earnings_source'")));

// ===== part 3: upgrading from 2.9.9 =====
const UP = 'cupel_v2910_upgrade';
const upTo = (k) => MIG.filter((f) => f < k);
for (const [pay, maxp, wantPay, wantMax, what] of [[7500, 3, 8000, 4, 'the 2.9.9 defaults ($75, 3 of 8) become $80 and 4 of 8'], [9000, 2, 9000, 2, 'a pay and band Cupel set itself ($90, 2 of 8) stay']]) {
  psql(['-c', `drop database if exists ${UP}`, '-c', `create database ${UP}`], 'postgres');
  for (const f of upTo('0046')) psql(['-f', `netlify/database/migrations/${f}`], UP);
  sql(`update app.task_settings set intake_pay_cents = ${pay}, intake_max_passes = ${maxp} where id`, UP);
  for (const f of MIG.filter((x) => x >= '0046')) psql(['-f', `netlify/database/migrations/${f}`], UP);
  check('upgrade: ' + what, sql('select intake_pay_cents || \' \' || intake_max_passes || \' \' || intake_bonus_cents || \' \' || intake_bonus_every || \' \' || jsonb_array_length(intake_models) from app.task_settings', UP) ===
    `${wantPay} ${wantMax} 2000 3 2`, sql('select intake_pay_cents, intake_max_passes from app.task_settings', UP));
}
psql(['-c', `drop database if exists ${UP}`], 'postgres');

console.log(failed ? `${failed} FAILED, ${passed} passed` : `ALL 2.9.10 TESTS PASSED (${passed})`);
process.exit(failed ? 1 : 0);
