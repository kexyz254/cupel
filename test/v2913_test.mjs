// Cupel 2.9.13: a task going back to the pool no longer breaks Expert work.
// On a database at 2.9.12 (before the fix), a claim that ran out on a task that needs the difficulty test and has not passed it makes the
// task pool, the admin task board and the work board fail for everyone ("this task must resist the frontier difficulty test before it
// opens"). Then the fix is applied: everything loads, the claim has expired and the task is back in the pool. Releasing such a task works.
// The gate still holds when a task opens from a draft and when a closed task opens again. And a claim that cannot be expired for any other
// reason leaves every page working; it is logged once a day, and expires once the cause is gone.
// Run: node test/v2913_test.mjs
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { connect } from './lib/pgwire.mjs';
import { createApi } from '../server/api.mjs';
import { makeDb } from '../server/db.mjs';

let passed = 0; let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS: ' + name); } else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 500) : '')); }
}
const DB = 'cupel_v2913_test'; const FIX = '0048_v2913_difficulty_gate_pool_returns.sql';
const psql = (args) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
execFileSync('python3', ['build.py'], { stdio: 'ignore' });
psql(['-d', 'postgres', '-c', `drop database if exists ${DB}`, '-c', `create database ${DB}`]);
const MIG = readdirSync('netlify/database/migrations').sort();
for (const f of MIG.filter((x) => x < FIX)) psql(['-d', DB, '-f', `netlify/database/migrations/${f}`]);   // the database as 2.9.12 left it
const sql = (q) => psql(['-d', DB, '-Atc', q]).trim();
const api = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: null, mailer: null, config: { adminEmails: ['admin@cupel.test'] }, log: { error() {}, warn() {} } });
const U = (n, email, name) => ({ sub: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, email, user_metadata: { full_name: name } });
const admin = U(1, 'admin@cupel.test', 'Peter Owner'); const w1 = U(2, 'w1@cupel.test', 'Wanjiru Worker'); const w2 = U(3, 'w2@cupel.test', 'Otieno Expert');
const call = async (user, method, path, body) => api.handle({ method, path, user, rawBody: body === undefined ? '' : JSON.stringify(body) });
const ok = (x) => x.status === 200;
for (const u of [admin, w1, w2]) await call(u, 'GET', '/me');
const GATE = /must resist the frontier difficulty test/;
// practice tasks behave like any paid task (starter tasks always stay open, so they never go back to the pool)
const drafts = sql("select string_agg(id::text || ':' || code, ',' order by code) from (select id, code from app.paid_tasks where kind = 'practice' and status = 'draft' order by code limit 4) x").split(',').map((x) => x.split(':'));
const [[A, codeA], [B], [D], [E]] = drafts;
const C = sql("select id from app.paid_tasks where kind = 'practice' and status = 'closed' order by code limit 1");
check('the seeded practice tasks are there (four drafts, a closed one)', A && B && D && E && C, drafts);
// a claim the way production had it: a task that was open and claimed, then marked as needing the test, and its time has run out
const claim = (task, who, due) => sql(`insert into app.task_claims (task_id, worker_id, status, pay_cents, claimed_at, due_at) values ('${task}', '${who.sub}', 'active', 0, now() - interval '3 days', ${due}) returning id`).split('\n')[0];
sql(`update app.paid_tasks set status = 'claimed', difficulty_required = true, difficulty_override = null where id = '${A}'`);
const cA = claim(A, w1, "now() - interval '1 hour'");

// ===== before the fix: the fault =====
let r = await call(admin, 'GET', '/admin/tasks');
check('before the fix: the admin task board fails', r.status === 400 && GATE.test(r.body.error), r.body);
r = await call(admin, 'GET', '/admin/work');
check('before the fix: the work board fails', r.status === 400 && GATE.test(r.body.error), r.body);
r = await call(w2, 'GET', '/tasks');
check('before the fix: an expert cannot even see the task pool', r.status === 400 && GATE.test(r.body.error), r.body);

// ===== the fix =====
psql(['-d', DB, '-f', `netlify/database/migrations/${FIX}`]);
r = await call(admin, 'GET', '/admin/tasks');
check('after the fix: the admin task board loads', ok(r), r.body && r.body.error);
check('...the claim that ran out has expired, and the task is back in the pool', sql(`select status from app.task_claims where id = '${cA}'`) === 'expired' &&
  sql(`select status from app.paid_tasks where id = '${A}'`) === 'open' && sql(`select count(*) from app.audit_log where action = 'task.claim_expired' and entity_id = '${cA}'`) === '1');
r = await call(admin, 'GET', '/admin/work');
check('the work board loads', ok(r), r.body && r.body.error);
r = await call(w2, 'GET', '/tasks');
check('experts see the task pool again, the returned task in it', ok(r) && JSON.stringify(r.body).includes(codeA), r.body && r.body.error);
r = await call(w1, 'GET', '/tasks/mine');
check('...and their own work', ok(r), r.body && r.body.error);

// ===== releasing such a task =====
sql(`update app.paid_tasks set status = 'claimed', difficulty_required = true, difficulty_override = null where id = '${B}'`);
const cB = claim(B, w1, "now() + interval '2 days'");
r = await call(w1, 'POST', '/tasks/claims/' + cB + '/release');
check('an expert can release a task that needs the test; it goes back to the pool', ok(r) && sql(`select status from app.paid_tasks where id = '${B}'`) === 'open', r.body);

// ===== the gate still holds =====
sql(`update app.paid_tasks set difficulty_required = true where id = '${D}'`);
r = await call(admin, 'POST', '/admin/tasks/' + D + '/status', { status: 'open' });
check('the gate still holds: a draft that needs the test cannot open untested', r.status === 400 && GATE.test(r.body.error), r.body);
sql(`update app.paid_tasks set difficulty_required = true, difficulty_override = null where id = '${C}'`);
r = await call(admin, 'POST', '/admin/tasks/' + C + '/status', { status: 'open' });
check('...nor can a closed task that needs it open again', r.status === 400 && GATE.test(r.body.error), r.body);
await call(admin, 'POST', '/admin/tasks/' + D + '/difficulty-gate', { override: 'A known-hard task, tested by hand this week.' });
r = await call(admin, 'POST', '/admin/tasks/' + D + '/status', { status: 'open' });
check('...and a recorded reason still opens it', ok(r) && sql(`select status from app.paid_tasks where id = '${D}'`) === 'open', r.body);

// ===== a claim that cannot be expired, for any reason =====
sql(`update app.paid_tasks set status = 'claimed', difficulty_required = false where id = '${E}'`);
const cE = claim(E, w2, "now() - interval '2 hours'");
sql(`create function app.test_refuse() returns trigger language plpgsql as $$ begin if new.id = '${E}' and new.status = 'open' then raise exception 'refused for the test'; end if; return new; end $$;
     create trigger test_refuse before update of status on app.paid_tasks for each row execute function app.test_refuse()`);
r = await call(admin, 'GET', '/admin/tasks');
const r2 = await call(w2, 'GET', '/tasks'); const r3 = await call(admin, 'GET', '/admin/tasks');
check('a claim that cannot be expired leaves every page working', ok(r) && ok(r2) && ok(r3), [r.status, r2.status, r3.status]);
check('...stays as it was (active, the task claimed)', sql(`select status from app.task_claims where id = '${cE}'`) === 'active' && sql(`select status from app.paid_tasks where id = '${E}'`) === 'claimed');
check('...and is logged once a day, with the reason', sql(`select count(*) from app.audit_log where action = 'task.claim_expire_failed' and entity_id = '${cE}'`) === '1' &&
  sql(`select detail ->> 'error' from app.audit_log where action = 'task.claim_expire_failed' and entity_id = '${cE}'`) === 'refused for the test');
sql('drop trigger test_refuse on app.paid_tasks; drop function app.test_refuse()');
r = await call(admin, 'GET', '/admin/tasks');
check('once the cause is gone, the claim expires on the next load', ok(r) && sql(`select status from app.task_claims where id = '${cE}'`) === 'expired' && sql(`select status from app.paid_tasks where id = '${E}'`) === 'open');

console.log(failed ? `${failed} FAILED, ${passed} passed` : `ALL 2.9.13 TESTS PASSED (${passed})`);
process.exit(failed ? 1 : 0);
