// Cupel 2.9.1: administrators and project leads post frontier briefs; an administrator corrects a task's title, domain or brief; three
// frontier assessments; three frontier starter tasks that hand the candidate a flawed agent-task bundle. Part 1 checks the bundles
// themselves (no database). Part 2 runs the API against a fresh local database.
// Run: node test/v291_test.mjs   (after python3 tools/gen_v291_starters.py, which writes the seed and the fixed references)
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { connect } from './lib/pgwire.mjs';
import { makeZip } from './lib/zipw.mjs';
import { createApi } from '../server/api.mjs';
import { makeDb } from '../server/db.mjs';
import { bundleChecks } from '../server/bundle.mjs';
import { taskChecks, textForReview } from '../server/tasks.mjs';

let passed = 0; let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS: ' + name); } else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 700) : '')); }
}
const GLOBAL_RE = /kenya|nairobi|m-?pesa|\bKES\b|shilling|sacco|safaricom|\+254/i;

// ===== part 1: the bundles =====
const fixed = Object.fromEntries(['S-0019', 'S-0020', 'S-0021'].map((c) => [c, readFileSync(`tools/v291/${c}-fixed-reference.zip`)]));
for (const [code, buf] of Object.entries(fixed)) {
  const r = bundleChecks(buf);
  check(code + ': the fixed reference passes the frontier layout check (only the honest "under 4 hours" note)', r.ok && r.hard.length === 0 && r.flags.every((f) => /under 4 hours/.test(f)), r);
  check(code + ': it runs its verifier separately with no network and pins its images', r.meta.verifier_separate === true && r.meta.verifier_network === 'no-network', r.meta);
}
const seed = readFileSync('db/seed/0035_v291_frontier_starters.sql', 'utf8');
const flawed = {};
for (const m of seed.matchAll(/decode\(\$c291\$([A-Za-z0-9+/=]+)\$c291\$, 'base64'\), \d+ from app\.paid_tasks where code = \$c291\$(S-\d{4})\$c291\$/g)) flawed[m[2]] = Buffer.from(m[1], 'base64');
check('the seed attaches a flawed bundle to each of the three starter tasks', Object.keys(flawed).sort().join() === 'S-0019,S-0020,S-0021', Object.keys(flawed));
let r = bundleChecks(flawed['S-0019']);
check('S-0019: the flawed bundle shows the planted problems Cupel itself would catch (thin explanations, shared verifier, an answers file in the agent\'s environment, an unpinned image)',
  !r.ok && r.hard.some((h) => /difficulty_explanation/.test(h)) && r.flags.some((f) => /separate environment/.test(f)) && r.flags.some((f) => /suggest answers/.test(f)) && r.flags.some((f) => /unpinned/.test(f)), r);
r = bundleChecks(flawed['S-0021']);
check('S-0021: the flawed bundle runs its verifier in the agent\'s environment', r.flags.some((f) => /separate environment/.test(f)), r.flags);
const tr = textForReview(fixed['S-0019']);
check('the automatic reviewer now reads Dockerfiles, so it can judge pinned images and what the agent can see',
  tr.files.some((f) => f.path === 'environment/Dockerfile') && tr.files.some((f) => f.path === 'tests/Dockerfile'), tr.files.map((f) => f.path));
const req = { 'S-0019': ['FIXES.md', 'instruction.md', 'task.toml', 'environment/Dockerfile', 'environment/docs/contract.md', 'tests/Dockerfile', 'tests/test.sh', 'tests/verify.py', 'tests/golden.json', 'solution/solve.sh'],
  'S-0020': ['FIXES.md', 'authoring/certify.md', 'environment/docs/contract.md', 'tests/verify.py', 'tests/golden.json', 'solution/chain.py'],
  'S-0021': ['FIXES.md', 'environment/Dockerfile', 'environment/docs/contract.md', 'environment/examples/ex2_output.json', 'tests/Dockerfile', 'tests/verify.py', 'task.toml'] };
for (const code of Object.keys(req)) {
  r = taskChecks({ buf: fixed[code], fileName: code + '.zip', requiredFiles: req[code] });
  check(code + ': a candidate who hands back the fixed reference passes the submission check with every required file', r.ok && r.hard.length === 0, r.hard);
}
check('nothing in the starter seed is specific to one country', !GLOBAL_RE.test(seed.replace(/decode\(\$c291\$[^$]+\$c291\$/g, '')));

// ===== part 2: the API =====
const DB = 'cupel_v291_test';
const psql = (args) => execFileSync('psql', ['-h', '/tmp', '-p', '5433', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
psql(['-d', 'postgres', '-c', `drop database if exists ${DB}`, '-c', `create database ${DB}`]);
execFileSync('python3', ['build.py'], { stdio: 'ignore' });
for (const f of readdirSync('netlify/database/migrations').sort()) psql(['-d', DB, '-f', `netlify/database/migrations/${f}`]);
const sql = (q) => psql(['-d', DB, '-Atc', q]).trim();
const quiet = { error() {}, warn() {} };
const api = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: null, mailer: null, frontier: null, config: { adminEmails: ['admin@cupel.test'] }, log: quiet });
const U = (n, email, name) => ({ sub: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, email, user_metadata: { full_name: name } });
const admin = U(1, 'admin@cupel.test', 'Peter Owner'); const lead = U(2, 'lead@cupel.test', 'Lina Lead'); const ex = U(3, 'ex@cupel.test', 'Omar Expert');
const call = async (user, method, path, body) => api.handle({ method, path, user, rawBody: body === undefined ? '' : JSON.stringify(body) });
const ok = (x) => x.status === 200;
for (const u of [admin, lead, ex]) await call(u, 'GET', '/me');
sql(`insert into app.expert_profiles(user_id) values ('${lead.sub}'), ('${ex.sub}') on conflict do nothing;
  insert into app.organizations(id, name, created_by) values ('00000000-0000-4000-8000-0000000000f1', 'Pod Org', '${admin.sub}');
  insert into app.projects(id, org_id, title, kind, status) values ('00000000-0000-4000-8000-0000000000f2', '00000000-0000-4000-8000-0000000000f1', 'A running pod', 'project', 'active');
  insert into app.project_members(project_id, expert_id, role, assigned_by) values ('00000000-0000-4000-8000-0000000000f2', '${lead.sub}', 'lead', '${admin.sub}'), ('00000000-0000-4000-8000-0000000000f2', '${ex.sub}', 'expert', '${admin.sub}');`);

r = await call(lead, 'GET', '/me');
const r2 = await call(ex, 'GET', '/me');
check('the account tells a project lead apart from a pod member', ok(r) && r.body.project_lead === true && r2.body.project_lead === false, [r.body.project_lead, r2.body.project_lead]);

const BRIEF = { domain: 'physics', title: 'Radiative transfer through a layered atmosphere',
  problem: 'Climate and remote-sensing scientists compute how radiation crosses layered atmospheres; a wrong boundary condition shifts retrieved temperatures by kelvins.',
  shape: 'The agent writes /app/work/rt.py, which reads layer optical depths, single-scattering albedos and boundary conditions as JSON on standard input and prints upward and downward fluxes at every interface. The public contract fixes units, sign conventions and the two-stream closure.',
  answer: 'The verifier compares every flux within a relative tolerance justified by the closure; the hidden bank covers optically thick layers, conservative scattering and a reflecting surface.',
  why_hard: 'Agents mix up the two-stream closures and mishandle conservative scattering, where the usual formulas divide by zero.', limits: 'Synthetic profiles only.' };
r = await call(admin, 'POST', '/admin/frontier/briefs', { ...BRIEF, problem: 'Too short.' });
check('a thin brief is refused with what is missing', r.status === 400 && /problem/.test(r.body.error), r.body);
r = await call(admin, 'POST', '/admin/frontier/briefs', BRIEF);
const b1 = r.body;
check('an administrator posts a brief and gets the next code in its domain', ok(r) && b1.code === 'FB-PHY-04' && b1.open === true, r.body);
r = await call(lead, 'POST', '/admin/frontier/briefs', { ...BRIEF, title: 'Line-by-line absorption with pressure broadening' });
const b2 = r.body;
check('a project lead posts a brief too', ok(r) && b2.code === 'FB-PHY-05', r.body);
r = await call(ex, 'POST', '/admin/frontier/briefs', { ...BRIEF, title: 'Not allowed' });
check('a pod member who is not its lead cannot post', !ok(r) && /project lead/.test(r.body.error), r);
r = await call(lead, 'PUT', '/admin/frontier/briefs/' + b1.id, { ...BRIEF, title: 'Taken over' });
check('a project lead cannot edit an administrator\'s brief', !ok(r) && /only the briefs they posted/.test(r.body.error), r.body);
r = await call(lead, 'PUT', '/admin/frontier/briefs/' + b2.id, { ...BRIEF, title: 'Line-by-line absorption with Voigt profiles' });
check('a project lead edits their own brief', ok(r) && r.body.title === 'Line-by-line absorption with Voigt profiles', r.body);
r = await call(lead, 'GET', '/admin/frontier/briefs');
check('a project lead\'s list marks only their own brief as editable', ok(r) && r.body.filter((b) => b.can_edit).map((b) => b.code).join() === 'FB-PHY-05' && r.body.length === 38, r.body.length);
r = await call(null, 'GET', '/frontier/briefs');
check('both new briefs are public at once (38)', ok(r) && r.body.briefs.length === 38 && r.body.briefs.some((b) => b.code === 'FB-PHY-05' && !('posted_by' in b)), r.body.briefs.length);
r = await call(admin, 'POST', '/admin/frontier/briefs/' + b2.id + '/open', { open: false });
check('an administrator closes a project lead\'s brief', ok(r) && r.body.open === false, r.body);
r = await call(null, 'GET', '/frontier/briefs');
check('a closed brief leaves the public list', r.body.briefs.length === 37 && !r.body.briefs.some((b) => b.code === 'FB-PHY-05'));
r = await call(admin, 'GET', '/admin/frontier/briefs');
check('the administrator sees every brief, who posted the new ones, and may edit all', ok(r) && r.body.length === 38 && r.body.every((b) => b.can_edit) &&
  r.body.find((b) => b.code === 'FB-PHY-05').posted_by === 'Lina Lead' && r.body.find((b) => b.code === 'FB-PHY-04').posted_by === 'Peter Owner', r.body.length);

// an administrator corrects an uploaded task; nobody else can
sql(`insert into app.frontier_tasks(id, author_id, domain, title) values ('00000000-0000-4000-8000-0000000000f3', '${ex.sub}', 'physics', 'rt task')`);
r = await call(admin, 'PATCH', '/admin/frontier/00000000-0000-4000-8000-0000000000f3', { title: 'Two-stream radiative transfer', brief_id: b1.id });
check('an administrator corrects a task\'s title and links it to a brief', ok(r) && r.body.title === 'Two-stream radiative transfer' && r.body.brief.code === 'FB-PHY-04', r.body);
r = await call(admin, 'PATCH', '/admin/frontier/00000000-0000-4000-8000-0000000000f3', {});
check('an empty correction is refused', r.status === 400);
r = await call(lead, 'PATCH', '/admin/frontier/00000000-0000-4000-8000-0000000000f3', { title: 'Lead rename' });
check('a project lead cannot edit an uploaded task', !ok(r), r.status);
r = await call(admin, 'PUT', '/admin/frontier/briefs/' + b1.id, { ...BRIEF, domain: 'chemistry' });
check('a brief with tasks keeps its domain', !ok(r) && /domain stays/.test(r.body.error), r.body);

// the three frontier assessments in the public catalog, without their keys
r = await call(null, 'GET', '/catalog');
const fts = (r.body.templates || []).filter((t) => /^frontier-/.test(t.code));
const ctext = JSON.stringify(fts);
check('the catalog lists the three frontier assessments', ok(r) && fts.map((t) => t.code).sort().join() === 'frontier-ml,frontier-sci,frontier-sw', fts.map((t) => t.code));
check('their public briefs carry no answer key, model answer or defect terms, and are global', !/model_answers|"defects"|"terms"|release-blocking|stability limit dt/.test(ctext) && !GLOBAL_RE.test(ctext));

// the three starter tasks: open to anyone, free, with the flawed bundle to download once claimed
r = await call(ex, 'GET', '/tasks');
const st = (r.body.starter_tasks || r.body.tasks || []).filter((t) => ['S-0019', 'S-0020', 'S-0021'].includes(t.code));
check('a new account sees the three frontier starter tasks, free and expert level', ok(r) && st.length === 3 && st.every((t) => t.pay_cents === 0 && t.level === 'expert'), st.map((t) => [t.code, t.pay_cents, t.level]));
const s19 = st.find((t) => t.code === 'S-0019');
check('their hidden solutions never reach the candidate', !JSON.stringify(r.body).includes('HIDDEN SOLUTION'));
r = await call(ex, 'GET', '/tasks/files/starter/' + s19.id);
check('the attachment needs the task to be started first', !ok(r));
await call(ex, 'POST', '/tasks/terms', { version: 'tasks-2026-11e' }); await call(ex, 'PUT', '/me/payout', { paypal: 'https://paypal.me/omar' });
r = await call(ex, 'POST', '/tasks/' + s19.id + '/claim', {});
const claimId = r.body.claim_id;
check('the candidate starts S-0019', ok(r) && claimId, r.body);
r = await call(ex, 'GET', '/tasks/files/starter/' + s19.id);
check('then downloads exactly the flawed bundle', ok(r) && r.body.file_name === 's-0019-booking-intervals-bundle.zip' && Buffer.from(r.body.b64, 'base64').equals(flawed['S-0019']), r.body && r.body.file_name);
r = await call(ex, 'POST', '/tasks/claims/' + claimId + '/precheck', { file_name: 'fixed.zip', data_b64: fixed['S-0019'].toString('base64') });
check('handing back the fixed reference passes the pre-check, ready to hand in', ok(r) && r.body.ready === true && (r.body.checks.hard || []).length === 0, r.body);
r = await call(ex, 'POST', '/tasks/claims/' + claimId + '/precheck', { file_name: 'flawed.zip', data_b64: flawed['S-0019'].toString('base64') });
check('handing back the untouched bundle is stopped: FIXES.md and tests/Dockerfile are missing', ok(r) && r.body.ready === false && JSON.stringify(r.body.checks).includes('FIXES.md'), r.body);

console.log(failed ? `${failed} FAILED, ${passed} passed` : `ALL 2.9.1 TESTS PASSED (${passed})`);
process.exit(failed ? 1 : 0);
