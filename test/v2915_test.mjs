// Cupel 2.9.15: the submission form in four steps (kind of task, domain and field, task name, zip), for Secure systems and Task intake. What
// is chosen on the form must be what task.toml carries: every difference is listed with the check's other problems. A Secure systems name
// is at most three words. Cupel sets where it needs tasks (a level per property, and per kind of system within a property); signed-in
// accounts see it, the public rule does not carry it. A form from before 2.9.15, which sends none of the choices, still works.
// Run: node test/v2915_test.mjs
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { connect } from './lib/pgwire.mjs';
import { makeZip } from './lib/zipw.mjs';
import { createApi } from '../server/api.mjs';
import { makeDb } from '../server/db.mjs';
import { readZip, readEntry } from '../server/tasks.mjs';
import { readKit, secureChecks, choicesMatch, nameMatches } from '../server/secure.mjs';
import { KIT, tomlOf, bundle } from './lib/secure_fixture.mjs';

let passed = 0; let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS: ' + name); } else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 900) : '')); }
}
const PIN = readKit(KIT).pin; let r = secureChecks(bundle({ toml: tomlOf({ name: 'zenith/shared-lab-tag-store' }) }), { pin: PIN, names: PIN.names });
check('a Secure systems name of four words is refused', r.hard.some((h) => /at most three words/.test(h)), r.hard);
r = secureChecks(bundle({ toml: tomlOf({ name: 'zenith/lab-tag-store' }) }), { pin: PIN, names: PIN.names });
check('three words pass', r.ok, r.hard);
check('matching choices say nothing', choicesMatch({ domain: 'confinement', field: 'filesystems', name: 'zenith/tag-store' }, { domain: 'confinement', field: 'filesystems', name: 'tag-store' }).length === 0);
check('each difference is named', choicesMatch({ domain: 'confinement', field: 'filesystems', name: 'zenith/tag-store' }, { domain: 'injection', field: 'storage-engines', name: 'tags' }).length === 3 && nameMatches({ name: 'cupel/a-b' }, null).length === 0);

// ===== part 2: the API =====
const DB = 'cupel_v2915_test';
const psql = (args, db = DB) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-d', db, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
execFileSync('python3', ['build.py'], { stdio: 'ignore' });
const MIG = readdirSync('netlify/database/migrations').sort();
psql(['-c', `drop database if exists ${DB}`, '-c', `create database ${DB}`], 'postgres');
for (const f of MIG) psql(['-f', `netlify/database/migrations/${f}`]);
const sql = (q, db = DB) => psql(['-Atc', q], db).trim();
const quiet = { error() {}, warn() {} };
const api = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: null, mailer: null, config: { adminEmails: ['admin@cupel.test'] }, log: quiet });
const U = (n, email, name) => ({ sub: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, email, user_metadata: { full_name: name } });
const admin = U(1, 'admin@cupel.test', 'Peter Owner'); const e1 = U(2, 'e1@cupel.test', 'Amina Expert'); const e2 = U(3, 'e2@cupel.test', 'Brian Expert'); const e3 = U(4, 'e3@cupel.test', 'Suspended Expert');
const call = async (user, method, path, body, a = api) => a.handle({ method, path, user, rawBody: body === undefined ? '' : JSON.stringify(body) });
const ok = (x) => x.status === 200;
for (const u of [admin, e1, e2, e3]) await call(u, 'GET', '/me');
sql(`insert into app.expert_profiles (user_id, status) values ('${e3.sub}', 'suspended') on conflict (user_id) do update set status = 'suspended'`);
const DECL = { original: true, unpublished: true, no_confidential: true, no_author: true, own_words: true, validated: true, sale: true, safe: true, ai_used: false };
let n = 0;
const fresh = (o = {}) => bundle({ ...o, add: { 'authoring/notes.md': 'Attack attempts, version ' + (++n) + '.\n', ...(o.add || {}) } });
const send = (user, zip, extra = {}) => call(user, 'POST', '/secure/tasks', { data_b64: zip.toString('base64'), declarations: DECL, ...extra });
const ATT = { model: 'gpt-6.3-astra', effort: 'xhigh', budget_minutes: 150, agent: 'terminus-2' };
const attempts = (t, counts, extra = {}) => call(admin, 'POST', '/admin/secure/' + t.id + '/attempts', { ...ATT, ...counts, ...extra });

await call(admin, 'POST', '/admin/secure/kit', { data_b64: KIT.toString('base64'), file_name: 'kit.zip' });
const CH = { domain: 'confinement', field: 'filesystems', name: 'tag-store' };
r = await send(e1, fresh(), { domain: 'injection', field: 'storage-engines', name: 'tag-box' });
check('a form that differs from task.toml is refused, all three listed', r.status === 400 && ['property injection', 'kind of system storage-engines', 'task name "tag-box"'].every((x) => r.body.checks.hard.some((h) => h.includes(x))), r.body);
check('...and nothing is stored', sql('select count(*) from app.secure_tasks') === '0');
r = await send(e1, fresh(), { ...CH, domain: 'security' });
check('an unknown property is refused', r.status === 400 && /security property must be one of/.test(r.body.error), r.body);
r = await send(e1, fresh(), { ...CH, name: 'Tag Store' });
check('a name that is not hyphenated lowercase is refused', r.status === 400 && /at most three/.test(r.body.error), r.body);
r = await send(e1, fresh(), CH);
check('matching choices: the task is taken', ok(r) && r.body.code === 'SYS-0001', r.body);
r = await send(e1, fresh());
check('a form without the choices still works', ok(r), r.body);

// Task intake: the name too
const TPL = readFileSync('dist/netlify/intake-bundle-template.zip');
const tpl = readZip(TPL).filter((e) => !e.dir).map((e) => ({ path: e.path, data: readEntry(TPL, e, 5e6) }));
const P = 'authoring/evidence/difficulty_probe.json';
const science = makeZip([...tpl.filter((f) => !f.path.endsWith(P)), { path: 'intake-task/' + P, data: JSON.stringify({ model: 'gpt-6.3-astra', effort: 'xhigh', budget_minutes: 240, harness: 'harbor', run_date: '2026-12-24',
  trials: Array.from({ length: 8 }, (_, k) => ({ outcome: 'fail', minutes: 240, log: 'authoring/evidence/probe/trial-' + (k + 1) + '.log' })) }) },
  ...Array.from({ length: 8 }, (_, k) => ({ path: 'intake-task/authoring/evidence/probe/trial-' + (k + 1) + '.log', data: 'reward 0' }))]);
const TI = { data_b64: science.toString('base64'), domain: 'Physics', declarations: { original: true, unpublished: true, no_confidential: true, no_author: true, sale: true, safe: true, ai_used: false } };
r = await call(e1, 'POST', '/intake/tasks', { ...TI, name: 'other-name' });
check('Task intake: another name than task.toml\'s is refused', r.status === 400 && r.body.checks.hard.length === 1 && /task name "other-name"/.test(r.body.checks.hard[0]), r.body);
r = await call(e1, 'POST', '/intake/tasks', { ...TI, name: 'decay-dead-time' });
check('...and the matching one is taken', ok(r) && r.body.code === 'TI-0001', r.body);

// where Cupel needs tasks
r = await call(e1, 'GET', '/secure/mine');
check('an expert sees the levels: memory safety in high need; availability\'s kinds of system', r.body.needs.domains['memory-safety'] === 'high' && r.body.needs.domains.injection === 'more' && r.body.needs.fields.availability['protocol-stacks'] === 'well' && !r.body.needs.fields.injection, r.body.needs);
check('the public rule does not carry them', !('needs' in (await call(null, 'GET', '/secure/rule')).body));
r = await call(e1, 'PATCH', '/admin/secure/needs', { domains: {}, fields: {} });
check('an expert cannot set them', r.status === 403, r.body);
r = await call(admin, 'PATCH', '/admin/secure/needs', { domains: { injection: 'urgent' }, fields: {} });
check('a wrong level is refused', r.status === 400, r.body);
r = await call(admin, 'PATCH', '/admin/secure/needs', { domains: { injection: 'high' }, fields: { injection: { filesystems: 'well', 'storage-engines': '' }, availability: {} } });
check('Cupel sets them; an empty level is dropped', ok(r) && JSON.stringify(r.body) === JSON.stringify({ fields: { injection: { filesystems: 'well' } }, domains: { injection: 'high' } }), r.body);
check('...and the inbox carries them', (await call(admin, 'GET', '/admin/secure')).body.needs.domains.injection === 'high');

console.log(failed ? `${failed} FAILED, ${passed} passed` : `ALL 2.9.15 TESTS PASSED (${passed})`);
process.exit(failed ? 1 : 0);
