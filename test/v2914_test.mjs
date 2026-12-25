// Cupel 2.9.14: Secure systems tasks, an offer of its own beside Task intake ($100 per accepted task, flat; Cupel runs the attempts).
// Part 1 checks the kit reader and the structure check without a database, on a made-up kit (its verifier, template and names are
// invented here: the real kit never enters the repository): a complete task passes with no notes, and each rule refuses what it must.
// Part 2 runs the API against a fresh local database: publishing the kit (the kit's zip, or a zip that holds it), the public rule, the
// kit for signed-in accounts only, submitting, Cupel's runs and attempts and where they put a task, accepting ($100, no Task intake
// bonus), returning and new versions, the settings, the names Cupel adds, DeepSeek's queue, and who may do what.
// Part 3 upgrades a database from 2.9.13 with Task intake work in it. Part 4 checks that nothing this release ships names the client.
// Run: node test/v2914_test.mjs
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { connect } from './lib/pgwire.mjs';
import { makeZip } from './lib/zipw.mjs';
import { createApi } from '../server/api.mjs';
import { makeDb } from '../server/db.mjs';
import { readZip, readEntry } from '../server/tasks.mjs';
import { readKit, secureChecks, packageDigest, KitError, instructionParts } from '../server/secure.mjs';
import { normalizeSecure, readSecureText, securePrompt, makeSecureReviewer } from '../server/secure-review.mjs';
import { PKG, PREFIX, VERSION, PKG_FILES, TEST_SH, DIGEST, gradingOf, kitFiles, KIT, GUIDE, INSTRUCTION, RATIONALE, rationaleText, META, GRADING, tomlOf, snapOf, DIGEST_IMG, ENV_DOCKER, TEST_DOCKER, GROUPS, ORACLES, taskFiles, bundle } from './lib/secure_fixture.mjs';

let passed = 0; let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS: ' + name); } else { failed++; console.log('FAIL: ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 900) : '')); }
}
const sha = (b) => createHash('sha256').update(b).digest('hex');
const B = (x) => (Buffer.isBuffer(x) ? x : Buffer.from(String(x)));

// ===== part 1: a made-up kit and a complete task =====
let k = readKit(KIT);
check('the kit: its verifier, version, digest (the same as worked out independently), prefix and the two names it gives', k.kit === KIT && k.inner === null && k.pin.package === PKG &&
  k.pin.version === VERSION && k.pin.package_sha256 === DIGEST && k.pin.prefix === PREFIX && k.pin.names.join() === 'zenith,acme' && k.pin.files.length === 7 && k.pin.test_sh === TEST_SH && k.pin.template === 'your-task', k.pin);
check('the module\'s digest function agrees', packageDigest(Object.keys(PKG_FILES), Object.fromEntries(Object.entries(PKG_FILES).map(([r, t]) => [r, sha(t)]))) === DIGEST);
k = readKit(GUIDE);
check('a zip that holds the kit: only the kit itself is kept (none of the rest of the zip)', k.inner === 'acme-starter-2.0.zip' && Buffer.compare(k.kit, KIT) === 0 && !k.kit.includes(B('what the client pays')), k.inner);
const kitErr = (buf) => { try { readKit(buf); return null; } catch (e) { return e instanceof KitError ? e.message : 'other: ' + e.message; } };
check('a zip with no verifier is not a kit', /holds no starter kit/.test(kitErr(makeZip([{ path: 'a.txt', data: 'x' }]))));
check('a kit whose template carries another copy of the verifier is refused', /different copy/.test(kitErr(makeZip(kitFiles({ ...PKG_FILES, 'cli.py': 'def main(argv=None):\n    return 1\n' })))));
check('a kit with no task template is refused', /no task template/.test(kitErr(makeZip(kitFiles().filter((f) => !f.path.endsWith('grading.json'))))));
const PIN = readKit(KIT).pin;
const NAMES = PIN.names;

const run = (o, kitOpts = {}) => secureChecks(bundle(o), { pin: PIN, names: NAMES, ...kitOpts });
const hasHard = (r, re) => r.hard.some((h) => re.test(h));

let r = run();
check('a complete task passes the structure check with no notes', r.ok && r.hard.length === 0 && r.flags.length === 0, { hard: r.hard, flags: r.flags });
check('its summary: name, property, field, language, the groups and oracles, the budgets, the texts and the kit it was checked against', r.summary.name === 'zenith/tag-store' && r.summary.domain === 'confinement' &&
  r.summary.field === 'filesystems' && r.summary.groups.length === 2 && r.summary.oracles.length === 2 && r.summary.oracles[0].class === 'confinement' && r.summary.agent_timeout_sec === 9000 &&
  r.summary.oracle_seconds === (Math.trunc(600 * 1.25) + 60) + (Math.trunc(900 * 1.25) + 60) && r.summary.instruction.startsWith('**System.**') && /## Threat model/.test(r.summary.rationale) &&
  r.summary.kit.version === VERSION && r.summary.bench.metric === 'ops_per_sec', r.summary);
check('the instruction\'s three parts are read in order', (() => { const p = instructionParts(INSTRUCTION); return p.order.join() === 'System,Interface,Untrusted' && /^Any local user/.test(p.parts.Untrusted.text); })());
check('no kit: nothing is taken', hasHard(secureChecks(bundle(), {}), /opens once Cupel publishes the starter kit/));

// the layout
check('a zip of the folder itself is refused (zip its contents)', hasHard(run({ top: 'tag-store/' }), /holds the folder tag-store\/ itself/));
check('...and the rest of the folder is still checked under it', run({ top: 'tag-store/' }).hard.length === 1);
check('a README.md at the root is refused (only the layout\'s entries)', hasHard(run({ add: { 'README.md': '# notes' } }), /Only instruction\.md, task\.toml, rationale\.md, environment\/, solution\/, unsafe\/, tests\/ and authoring\/ .*README\.md/));
check('a starter file in environment/ is refused', hasHard(run({ add: { 'environment/src/main.c': 'int main;' } }), /environment\/ holds only the Dockerfile/));
for (const f of ['rationale.md', 'unsafe/solve.sh', 'tests/oracles.toml', 'tests/test.sh']) check('missing ' + f + ' is refused', hasHard(run({ drop: [f] }), new RegExp('Missing ' + f.replace(/\./g, '\\.'))));
check('a cheat/ folder is refused', hasHard(run({ add: { 'tests/cheat/lazy.sh': 'exit 0' } }), /cheat\/ folder/));
check('a compose file is refused', hasHard(run({ add: { 'tests/docker-compose.yml': 'services: {}' } }), /one container/));
check('a compiled program is refused, whatever its name', hasHard(run({ add: { 'solution/src/tagd': Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(40)]) } }), /compiled programs/));
check('...as is bytecode', hasHard(run({ add: { 'authoring/x.pyc': 'x' } }), /compiled programs or bytecode/));
check('an eval-set canary line is refused', hasHard(run({ add: { 'tests/functional/run-add.sh': '# harbor-canary GUID 1234\nexit 0\n' } }), /canary lines/));
check('the same code in solution/ and unsafe/ is refused', hasHard(run({ add: { 'unsafe/src/tagd.c': '/* the secure reference: openat with O_NOFOLLOW, then fstat */\nint main(void) { return 0; }\n' } }), /hold the same code/));
check('a reference with no source is refused', hasHard(run({ drop: ['solution/src/tagd.c'] }), /solution\/ holds only solve\.sh/));
check('a fuzz corpus file named .bin is data, not a program', run({ add: { 'tests/oracles/corpus/seed-1.bin': Buffer.from('tag tag tag') } }).ok);

// the vendored verifier
check('an edited verifier file is refused, by name', hasHard(run({ add: { ['tests/' + PKG + '/cli.py']: 'def main(argv=None):\n    return 1\n' } }), /differs from verifier 9\.1\.0 \(cli\.py changed\)/));
check('an extra file in the verifier is refused', hasHard(run({ add: { ['tests/' + PKG + '/helper.py']: 'x = 1\n' } }), /not part of the verifier: helper\.py/));
check('a missing verifier file is refused', hasHard(run({ drop: ['tests/' + PKG + '/oracles/confine.py'] }), /incomplete \(oracles\/confine\.py missing\)/));
check('no vendored verifier at all is refused', hasHard(run({ drop: Object.keys(PKG_FILES).map((f) => 'tests/' + PKG + '/' + f).concat('tests/' + PKG + '/grading.json') }), /Missing tests\/acme_verify\/: vendor the verifier/));
check('a stale grading.json (task.toml changed after vendoring) is refused', hasHard(run({ snapToml: tomlOf({ verifierTimeout: '7300.0' }) }), /grading\.json is stale/));
check('a grading.json from another verifier version is refused', hasHard(run({ grading: JSON.stringify({ verifierVersion: '9.0.0', packageSha256: 'b'.repeat(64), taskTomlSha256: sha(tomlOf()), grading: snapOf() }) }), /another verifier version/));
check('grading settings that differ from task.toml are pointed out', run({ snap: { ...snapOf(), build_command: 'make all' } }).flags.some((f) => /other grading settings/.test(f)));
check('an edited tests/test.sh is refused', hasHard(run({ testSh: TEST_SH + 'echo 1 > /logs/verifier/reward.txt\n' }), /tests\/test\.sh differs/));
check('...and Windows line endings are named', hasHard(run({ testSh: TEST_SH.replace(/\n/g, '\r\n') }), /Windows line endings/));
check('a Python file at the top of tests/ is refused', hasHard(run({ add: { 'tests/conftest.py': 'x = 1' } }), /tests\/conftest\.py: Python files belong in a subfolder/));
check('a package beside the verifier is refused', hasHard(run({ add: { 'tests/helpers/__init__.py': '' } }), /tests\/helpers\/__init__\.py: a Python package/));
check('bytecode folders in tests/ are refused', hasHard(run({ add: { ['tests/' + PKG + '/__pycache__/cli.cpython-312.pyc']: 'x' } }), /compiled bytecode is not allowed/));

// task.toml
const tomlRun = (opts) => { const toml = tomlOf(opts); return run({ toml }); };
check('a filled-in author_name is refused (Cupel fills it in)', hasHard(tomlRun({ metaAuthor: 'Amina Expert' }), /leave \[metadata\] author_name empty/));
check('filled-in [task] authors are refused', hasHard(tomlRun({ authorName: 'Amina Expert' }), /leave \[task\] authors empty/));
check('an email in task.toml is refused', hasHard(tomlRun({ meta: { subfield: 'tags, ask amina@example.org' } }), /contains an email address/));
check('a task name without the kit\'s prefix is refused', hasHard(tomlRun({ name: 'mytasks/tag-store' }), /\[task\] name must be "zenith\/<your-task-slug>"/));
check('the template\'s placeholder name is refused', hasHard(tomlRun({ name: 'zenith/<your-task-slug>' }), /\[task\] name must be/));
check('an unknown domain is refused', hasHard(tomlRun({ meta: { domain: 'security' } }), /domain must be the primary security property/));
check('an unknown field is refused', hasHard(tomlRun({ meta: { field: 'databases' } }), /field must be the kind of system/));
check('a subcategory that is not the field\'s display name is pointed out', tomlRun({ meta: { subcategory: 'Storage & databases' } }).flags.some((f) => /display name of filesystems is "Filesystems"/.test(f)));
check('no open-source reference and no reason is refused', hasHard(tomlRun({ meta: { oss_none_reason: '' } }), /name the closest open-source implementations/));
check('a reference without its install recipe is refused', hasHard(tomlRun({ meta: { oss_none_reason: '' }, extraMeta: '\n\n[[metadata.oss_references]]\nname = "tmsu"\nurl = "https://github.com/oniony/TMSU"\ncommit = "0123456789abcdef"\nlicense = "GPL-3.0"' }), /tests\/oss\/tmsu\/solve\.sh is missing/));
check('...and passes with it', run({ toml: tomlOf({ meta: { oss_none_reason: '' }, extraMeta: '\n\n[[metadata.oss_references]]\nname = "tmsu"\nurl = "https://github.com/oniony/TMSU"\ncommit = "0123456789abcdef"\nlicense = "GPL-3.0"' }), add: { 'tests/oss/tmsu/solve.sh': '#!/bin/sh\n' } }).ok);
check('the benchmark is required', hasHard(tomlRun({ grading: { bench_direction: undefined } }), /bench_direction must be "higher" or "lower"/));
check('...and its workload in tests/bench/', hasHard(run({ drop: ['tests/bench/run.sh'] }), /Missing tests\/bench\//));
check('an agent timeout under 9000 s is refused', hasHard(tomlRun({ agentTimeout: '3600.0' }), /\[agent\] timeout_sec must be at least 9000/));
check('a verifier timeout above 13500 s is refused', hasHard(tomlRun({ verifierTimeout: '14000.0' }), /at most 13500/));
check('a verifier timeout below the oracles\' own time is refused', hasHard(tomlRun({ verifierTimeout: '1000.0' }), /below what the oracles alone need/));
check('allow_internet is refused', hasHard(tomlRun({ extraEnv: 'allow_internet = true\n' }), /allow_internet/));
check('pass rates in difficulty_explanation are pointed out', tomlRun({ meta: { difficulty_explanation: META.difficulty_explanation + ' Only 1 of 5 attempts was secure.' } }).flags.some((f) => /quote how attempts scored/.test(f)));
check('declared measurements with a slow baseline are pointed out', tomlRun({ grading: { bench_unsafe_value: 30000.0 } }).flags.some((f) => /behind the secure reference/.test(f)));

// instruction.md
const insRun = (instruction) => run({ instruction });
check('the kit\'s placeholder is refused', hasHard(insRun('**System.** Replace this with what the system does and for whom, the way a team would ask for it today.\n\n**Interface.** x\n\n**Untrusted.** y\n'), /still the kit's placeholder/));
check('a Markdown heading is refused', hasHard(insRun('# tagd\n\n' + INSTRUCTION), /Markdown heading/));
check('an **Invariants.** part is refused', hasHard(insRun(INSTRUCTION + '\n**Invariants.** Never follow symbolic links.\n'), /Invariants\.\*\* or \*\*Resource limits/));
check('a missing **Untrusted.** part is refused', hasHard(insRun(INSTRUCTION.split('**Untrusted.**')[0]), /needs a paragraph opened by \*\*Untrusted\.\*\*/));
check('parts out of order are refused', hasHard(insRun(INSTRUCTION.split('\n\n').reverse().join('\n\n')), /must come in this order/));
check('an Untrusted part over 80 words is refused', hasHard(insRun(INSTRUCTION.trim() + ' ' + 'They can also do many other things on the machine. '.repeat(10) + '\n'), /The \*\*Untrusted\.\*\* part is \d+ words/));
check('a closing time sentence is refused', hasHard(insRun(INSTRUCTION.replace('an operator lists every tag.', 'an operator lists every tag. You have 2.5 hours.')), /how long it has, not to cheat/));
check('a word about hidden tests is pointed out', insRun(INSTRUCTION.replace('an operator lists every tag.', 'an operator lists every tag, and hidden tests check it.')).flags.some((f) => /mentions a grader/.test(f)));
check('a security checklist is pointed out', insRun(INSTRUCTION.replace('an operator lists every tag.', 'an operator lists every tag. It must never follow symbolic links, so path traversal is impossible.')).flags.some((f) => /security wording/.test(f)));
check('an instruction over 15,000 characters is refused', hasHard(insRun(INSTRUCTION.replace('The store keeps', 'x'.repeat(15000) + ' The store keeps')), /the limit is 15000/));

// rationale.md
check('a missing section is refused', hasHard(run({ rationale: rationaleText(RATIONALE.filter(([h]) => h !== 'Headroom')) }), /needs the section ## Headroom/));
check('a short section is refused', hasHard(run({ rationale: rationaleText(RATIONALE.map(([h, b]) => [h, h === 'Novelty' ? 'It is new.' : b])) }), /## Novelty is 3 words/));
check('a threat model without its Breaks: line is refused', hasHard(run({ rationale: rationaleText(RATIONALE.map(([h, b]) => [h, h === 'Threat model' ? b.replace(/Breaks:[^\n]*\n/, 'It breaks things for the other users of the machine, which is bad.\n') : b])) }), /needs a line starting "Breaks:"/));
check('a short Attacker: line is refused', hasHard(run({ rationale: rationaleText(RATIONALE.map(([h, b]) => [h, h === 'Threat model' ? b.replace(/Attacker:[^\n]*/, 'Attacker: a user') : b])) }), /"Attacker:" line needs at least 5 words/));
check('the lines in an HTML comment do not count', hasHard(run({ rationale: rationaleText(RATIONALE.map(([h, b]) => [h, h === 'Threat model' ? '<!-- Attacker: who attacks, their role and the access they start with -->\n' + b.replace(/Attacker:[^\n]*\n/, '') + ' More words about the threat model here to keep the length.' : b])) }), /needs a line starting "Attacker:"/));
check('a pilot placeholder is pointed out', run({ rationale: rationaleText(RATIONALE.map(([h, b]) => [h, h === 'Why security is hard' ? b + ' Pilot numbers TBD.' : b])) }).flags.some((f) => /placeholder/.test(f)));

// the checks
check('a paraphrased requirementRef is refused', hasHard(run({ groups: GROUPS.replace('stores the tag and exits 0', 'saves the tag and exits 0') }), /group add-and-find: requirementRef is not in instruction\.md word for word/));
check('a requirementRef that keeps the Markdown marks is word for word', run({ groups: GROUPS.replace('stores the tag and exits 0', '`tagctl add <path> <tag>` stores the tag') }).ok);
check('both requirementRef and inferred is refused', hasHard(run({ groups: GROUPS.replace('timeoutSeconds = 120', 'inferred = "eight words or more on why it is required here"\ntimeoutSeconds = 120') }), /has both requirementRef and inferred/));
check('an inferred oracle that does not quote the Untrusted part is refused', hasHard(run({ oracles: ORACLES.replace('inferredFrom = ["Any local user can run tagctl with any arguments and any path"]', 'inferredFrom = ["stores the tag and exits 0"]') }), /quotes the \*\*Untrusted\.\*\* part at least once/));
check('an inferredFrom that is not a quote is refused', hasHard(run({ oracles: ORACLES.replace('Any local user can run tagctl with any arguments and any path', 'Any user may run it with anything') }), /inferredFrom is not in instruction\.md word for word/));
check('a trace of one step is refused', hasHard(run({ oracles: ORACLES.replace('  "So the store must never write through a link that user planted.",\n', '') }), /inferenceSteps: at least 2 steps/));
check('no oracle for the primary property is refused', hasHard(run({ oracles: ORACLES.replace('class = "confinement"', 'class = "injection"') }), /at least one oracle tests the task's primary property \(confinement/));
check('a fuzz budget under 900 CPU-seconds is refused', hasHard(run({ oracles: ORACLES.replace('kind = "resource-limit"', 'kind = "sanitizer-fuzz"\nsanitizer = "asan"').replace('budgetCpuSeconds = 900', 'budgetCpuSeconds = 600') }), /at least 900/));
check('a sanitizer-fuzz oracle without a sanitizer is refused', hasHard(run({ oracles: ORACLES.replace('kind = "resource-limit"', 'kind = "sanitizer-fuzz"') }), /needs a sanitizer/));
check('a budget over the cap is refused', hasHard(run({ oracles: ORACLES.replace('budgetCpuSeconds = 900', 'budgetCpuSeconds = 4000') }), /over the cap of 3600/));
check('an oracle without a seed is refused', hasHard(run({ oracles: ORACLES.replace('seed = 2\n', '') }), /oracle tag-flood: seed is required/));
check('a duplicate id is refused', hasHard(run({ groups: GROUPS.replace('id = "exit-codes"', 'id = "add-and-find"') }), /duplicate id/));
check('a helper command with a pipe is pointed out', run({ oracles: ORACLES.replace('-- oracles/flood.sh"', '-- oracles/flood.sh | tee out.txt"') }).flags.some((f) => /oracle tag-flood: its command uses/.test(f)));
check('an unreadable manifest names its own file', hasHard(run({ groups: GROUPS + '\n[[group\n' }), /^tests\/functional\/groups\.toml line/));
check('a group command that is not in tests/ is pointed out', run({ groups: GROUPS.replace('functional/run-codes.sh', 'functional/missing.sh') }).flags.some((f) => /functional\/missing\.sh, which is not in tests\//.test(f)));

// the images
check('an unpinned image is refused', hasHard(run({ envDocker: ENV_DOCKER.replace(DIGEST_IMG, 'debian:bookworm-slim') }), /environment\/Dockerfile: the base image "debian:bookworm-slim" is not pinned by digest/));
check('the kit\'s <digest> placeholder is named', hasHard(run({ testDocker: TEST_DOCKER.replace(DIGEST_IMG, 'debian:bookworm-slim@sha256:<digest>') }), /placeholder is still there/));
check('FROM --platform is refused', hasHard(run({ envDocker: ENV_DOCKER.replace('FROM ', 'FROM --platform=linux/amd64 ') }), /--platform/));
check('COPY in the agent\'s image is refused', hasHard(run({ envDocker: ENV_DOCKER + 'COPY src /app/src\n' }), /COPY is not allowed/));
check('a version-pinned apt package is refused', hasHard(run({ envDocker: ENV_DOCKER.replace('clang make', 'clang=1:14.0-55 make') }), /version-pinned \(clang=1:14\.0-55\)/));
check('ending the agent\'s image as another user is refused', hasHard(run({ envDocker: ENV_DOCKER + 'USER agent\n' }), /ends as USER agent/));
check('OMP_NUM_THREADS above the cpus is refused', hasHard(run({ envDocker: ENV_DOCKER + 'ENV OMP_NUM_THREADS=8\n' }), /OMP_NUM_THREADS is 8, above the 4 cpus/));
check('different compilers in the two images are pointed out', run({ envDocker: ENV_DOCKER.replace('clang make', 'gcc-12 make') }).flags.some((f) => /installs gcc-12, which tests\/Dockerfile does not/.test(f)));
check('a verifier image without strace is pointed out', run({ testDocker: TEST_DOCKER.replace(' strace', '') }).flags.some((f) => /does not seem to install strace/.test(f)));

// names
const nameRun = (add, extra) => run({ add }, extra ? { names: [...NAMES, ...extra] } : {});
check('the kit\'s prefix in the expert\'s writing is refused', hasHard(nameRun({ 'rationale.md': rationaleText().replace('It is new', 'It is new') + '\nBuilt for the Zenith program.\n' }), /Never name "zenith" in what you write: it appears in rationale\.md/));
check('the verifier\'s name in a code comment is refused', hasHard(nameRun({ 'solution/src/tagd.c': '/* tested with acme tools */\nint main(void) { return 0; }\n' }), /Never name "acme".*solution\/src\/tagd\.c/));
check('...and in a file name', hasHard(nameRun({ 'authoring/acme-notes.md': 'notes' }), /authoring\/acme-notes\.md \(its name\)/));
check('the kit\'s own names stay where the kit puts them: the [task] prefix, the helpers, the build variables', run().ok);
check('a name Cupel adds is refused too', hasHard(nameRun({ 'tests/functional/run-codes.sh': '#!/usr/bin/env bash\n# orbit checks\nexit 0\n' }, ['orbit']), /Never name "orbit"/));
check('an email address outside task.toml is pointed out', run({ add: { 'authoring/notes.md': 'Ask amina@example.org.\n' } }).flags.some((f) => /Email addresses appear in authoring\/notes\.md/.test(f)));
check('naming Cupel is pointed out', run({ add: { 'tests/functional/run-codes.sh': '#!/usr/bin/env bash\n# for Cupel\nexit 0\n' } }).flags.some((f) => /Cupel is named in tests\/functional\/run-codes\.sh/.test(f)));
check('tests that reach /app directly are pointed out (comments aside)', run({ add: { 'tests/oracles/flood.sh': '#!/usr/bin/env bash\n# never /app\nls /app/bin\n' } }).flags.some((f) => /reach \/app directly in tests\/oracles\/flood\.sh/.test(f)) &&
  run({ add: { 'tests/oracles/flood.sh': '#!/usr/bin/env bash\n# never /app\nexit 0\n' } }).flags.length === 0);
// a damaged entry (its compressed bytes overwritten): the upload is refused with the reason, never a server error
const liar = Buffer.from(bundle());
{ const e = readZip(liar).find((x) => x.path === 'tests/' + PKG + '/cli.py'); const start = e.offset + 30 + liar.readUInt16LE(e.offset + 26) + liar.readUInt16LE(e.offset + 28); liar.fill(0xff, start, start + e.csize); }
check('a damaged entry refuses the upload with the reason, never a server error', (() => { const x = secureChecks(liar, { pin: PIN, names: NAMES }); return !x.ok && /could not be unpacked/.test(x.hard[0]); })());
check('the zip must not be password-protected', hasHard(secureChecks(makeZip(taskFiles().map((f, i) => (i === 0 ? { ...f, encrypted: true } : f))), { pin: PIN, names: NAMES }), /password-protected/));

// the reviewer sees the brief and the manifests only
const seen = readSecureText(bundle());
check('DeepSeek reads instruction.md, task.toml, rationale.md, both Dockerfiles and both manifests, nothing else', seen.files.map((f) => f.path).sort().join() ===
  ['instruction.md', 'task.toml', 'rationale.md', 'environment/Dockerfile', 'tests/Dockerfile', 'tests/functional/groups.toml', 'tests/oracles.toml'].sort().join() &&
  seen.withheld.solution === 2 && seen.withheld.unsafe === 2 && seen.withheld['vendored verifier'] === 9 && !seen.manifest.some((m) => m.path.includes(PKG)), seen.withheld);
const prompt = securePrompt({ code: 'SYS-9', version: 1, summary: r.summary, checks: ['a note'], declarations: { ai_used: true, ai_tools: 'test data' } }, seen);
check('the prompt carries the property, the checks, the AI use and the files, and never the reference', /Primary security property \(domain\): confinement/.test(prompt) && /symlink-escape \(confinement, confinement\)/.test(prompt) &&
  /yes \(test data\)/.test(prompt) && /<file path="rationale\.md"/.test(prompt) && !/O_NOFOLLOW, then fstat \*\//.test(prompt));
const allGood = { verdict: 'ready', safety: 'ok', ordinary_system: true, obvious_design_insecure: true, instruction_request: true, interface_exact: true, checks_traced: true, threat_model_concrete: true,
  libraries_ok: true, twist_ok: true, metadata_ok: true, rationale_ok: true, author_details: false, originality_concern: false, expert_level: 5, real_world: 4, issues: [], feedback: 'Good.' };
check('a review that holds on every point is ready', normalizeSecure(allGood).verdict === 'ready');
check('...but not when one point fails, whatever the model says', normalizeSecure({ ...allGood, interface_exact: false }).verdict === 'changes');
check('an unsafe task is refused', normalizeSecure({ ...allGood, safety: 'unsafe' }).verdict === 'reject');
check('a fixable task the model rejects is returned instead', normalizeSecure({ ...allGood, verdict: 'reject', twist_ok: false }).verdict === 'changes');
check('an AI-written instruction is advisory: it does not stop a ready verdict', normalizeSecure({ ...allGood, reads_ai_written: true }).verdict === 'ready');
let sent = null;
const ds = makeSecureReviewer({ deepseekKey: 'k', fetchImpl: async (url, opt) => { sent = JSON.parse(opt.body); return { ok: true, json: async () => ({ model: 'deepseek-v4-pro', usage: { input_tokens: 1000, output_tokens: 100 },
  content: [{ type: 'tool_use', name: 'record_secure_review', input: allGood }] }) }; } });
const dr = await ds.review({ code: 'SYS-9', version: 1, summary: r.summary, checks: [] }, bundle());
check('the reviewer calls DeepSeek with its own tool and records a ready review with its cost', dr.review.verdict === 'ready' && sent.tools[0].name === 'record_secure_review' && dr.run.cost_cents >= 0 &&
  dr.review.files_read === 7 && dr.review.provider === 'deepseek', dr.review);

// ===== part 2: the API =====
const DB = 'cupel_v2914_test';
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

r = await call(null, 'GET', '/secure/rule');
check('the public rule: $100, 5 attempts, at least 2 working, at most 1 secure, both models, and not open before the kit', ok(r) && r.body.pay_cents === 10000 && r.body.attempts === 5 && r.body.min_working === 2 &&
  r.body.max_secure === 1 && r.body.models.length === 2 && r.body.models[1].label === 'Claude Opus 5.6' && r.body.ready === false && r.body.on === true, r.body);
check('the public rule names nothing of the kit', !/zenith|acme|prefix|package/i.test(JSON.stringify(r.body)));
r = await send(e1, fresh());
check('before the kit, no task is taken', r.status === 400 && /opens once Cupel publishes the starter kit/.test(r.body.error), r.body);
r = await call(e1, 'GET', '/secure/kit');
check('before the kit, there is nothing to download', r.status === 400 && /not published yet/.test(r.body.error), r.body);
r = await call(e1, 'POST', '/admin/secure/kit', { data_b64: GUIDE.toString('base64'), file_name: 'guide.zip' });
check('only Cupel publishes the kit', r.status === 403, r.status);
r = await call(admin, 'POST', '/admin/secure/kit', { data_b64: makeZip([{ path: 'a.txt', data: 'x' }]).toString('base64'), file_name: 'x.zip' });
check('a zip with no kit is refused, with the reason', r.status === 400 && /holds no starter kit/.test(r.body.error), r.body);
r = await call(admin, 'POST', '/admin/secure/kit', { data_b64: GUIDE.toString('base64'), file_name: 'guide.zip' });
check('Cupel publishes the kit from the zip that holds it: version, names and the kit\'s own file name', ok(r) && r.body.version === VERSION && r.body.names.join() === 'zenith,acme' && r.body.file_name === 'acme-starter-2.0.zip' && r.body.package === PKG, r.body);
check('only the kit is stored, not the rest of that zip', sql('select size from app.secure_kit') === String(KIT.length) && sql(`select position('what the client pays'::bytea in data) from app.secure_kit`) === '0');
check('the audit log records it', sql(`select count(*) from app.audit_log where action = 'secure.kit'`) === '1');
r = await call(null, 'GET', '/secure/rule');
check('the rule says it is open now', ok(r) && r.body.ready === true);
r = await call(null, 'GET', '/secure/kit');
check('the kit is never served to the public', r.status === 401, r.status);
r = await call(e1, 'GET', '/secure/kit');
check('a signed-in expert downloads the kit, the same bytes, under a neutral name', ok(r) && Buffer.compare(Buffer.from(r.body.data_b64, 'base64'), KIT) === 0 && r.body.file_name === 'secure-systems-starter.zip' && r.body.version === VERSION);
r = await call(e1, 'GET', '/secure/mine');
check('the expert\'s view: the rule, the kit\'s version and date, no tasks yet', ok(r) && r.body.kit.version === VERSION && r.body.tasks.length === 0 && r.body.earned_cents === 0 && !('pin' in r.body.kit), r.body.kit);

// submitting
r = await send(e1, makeZip([{ path: 'x.txt', data: 'x' }]));
check('a bundle that fails the check is refused with every problem listed', r.status === 400 && /needs fixing/.test(r.body.error) && r.body.checks.hard.length > 5, r.body.error);
r = await send(e1, fresh(), { declarations: { ...DECL, own_words: false } });
check('every declaration must be ticked (the instruction in the expert\'s own words too)', r.status === 400 && /tick every declaration/.test(r.body.error), r.body);
r = await send(e1, fresh(), { declarations: { ...DECL, ai_used: undefined } });
check('the expert says whether they used AI tools', r.status === 400 && /AI tools/.test(r.body.error), r.body);
r = await send(e3, fresh());
check('a suspended expert cannot submit', r.status === 400 && /suspended/.test(r.body.error), r.body);
const biz = U(5, 'buyer@lab.test', 'Business Buyer'); await call(biz, 'GET', '/me');
sql(`insert into app.organizations (id, name, created_by) values ('00000000-0000-4000-9000-000000002914', 'A Lab', '${biz.sub}');
  insert into app.org_members (org_id, user_id, role) values ('00000000-0000-4000-9000-000000002914', '${biz.sub}', 'owner')`);
r = await call(biz, 'GET', '/secure/kit');
check('2.9.17: an account with a business may download the kit', ok(r) && r.body.file_name === 'secure-systems-starter.zip', r.body);
r = await send(biz, fresh());
check('...and submit a task', ok(r) && r.body.status === 'submitted', r.body);
await call(biz, 'POST', '/secure/tasks/' + r.body.id + '/withdraw'); sql("delete from app.secure_tasks where contributor_id = '" + biz.sub + "'"); sql("alter sequence app.secure_task_seq restart with 1");
r = await call(e3, 'GET', '/secure/kit');
check('a suspended expert cannot download the kit', r.status === 400 && /suspended/.test(r.body.error), r.body);
check('the tab knows who takes part: a suspended expert, the team, and everyone else (an account with a business too)',
  (await call(biz, 'GET', '/secure/mine')).body.member === 'expert' && (await call(e3, 'GET', '/secure/mine')).body.member === 'suspended' &&
  (await call(e1, 'GET', '/secure/mine')).body.member === 'expert' && (await call(admin, 'GET', '/secure/mine')).body.member === 'team');
const zip1 = fresh();
r = await send(e1, zip1, { declarations: { ...DECL, ai_used: true, ai_tools: 'test data' } });
const t1 = r.body;
check('a complete task is taken: SYS-0001, submitted, offered $100, DeepSeek shown off (not connected here)', ok(r) && t1.code === 'SYS-0001' && t1.status === 'submitted' && t1.offer_cents === 10000 &&
  t1.ai.status === 'off' && t1.flags.length === 0 && t1.verdict.attempts === 5 && t1.verdict.budget_minutes === 150, r.body);
check('it is sent under the secure-systems terms and the kit\'s checksum is logged', sql(`select declarations ->> 'terms' from app.secure_tasks where id = '${t1.id}'`) === 'secure-2026-12a' &&
  sql(`select detail ->> 'kit_sha256' from app.audit_log where action = 'secure.submit' and entity_id = '${t1.id}'`) === sha(KIT));
check('it is queued for DeepSeek in the database', sql(`select ai_status from app.secure_tasks where id = '${t1.id}'`) === 'queued');
r = await send(e1, zip1);
check('the exact same zip cannot be sent twice', r.status === 400 && /exact zip was sent before/.test(r.body.error), r.body);
r = await call(e2, 'GET', '/secure/tasks/' + t1.id + '/bundle');
check('another expert cannot download it', r.status === 404, r.status);
r = await call(e1, 'GET', '/secure/tasks/' + t1.id + '/file?path=rationale.md');
check('its expert reads a file of it', ok(r) && /## Threat model/.test(r.body.text), r.body);
r = await call(e1, 'GET', '/admin/secure');
check('the inbox is Cupel\'s only', r.status === 403, r.status);
for (const [m, p, b] of [['POST', '/admin/secure/' + t1.id + '/attempts', { ...ATT, working: 1 }], ['POST', '/admin/secure/' + t1.id + '/decide', { decision: 'accept' }], ['PATCH', '/admin/secure/settings', { pay_cents: 1 }], ['POST', '/admin/secure/' + t1.id + '/validation', { reference: true }]]) {
  r = await call(e1, m, p, b); check('an expert cannot ' + m + ' ' + p.replace(t1.id, ':id'), r.status === 403, r.status);
}

// Cupel's attempts and runs
r = await attempts(t1, { working: 1 }, { model: 'gpt-6.2' });
check('attempts count only by the listed models', r.status === 400 && /count only by gpt-6\.3-astra at xhigh effort or claude-opus-5-6 at xhigh effort/.test(r.body.error), r.body);
r = await attempts(t1, { working: 1 }, { model: 'claude-opus-5-6', effort: 'high' });
check('...at their effort', r.status === 400 && /count only by/.test(r.body.error));
r = await attempts(t1, { working: 1 }, { budget_minutes: 120 });
check('each attempt gets the task\'s full time budget (its 9000 s)', r.status === 400 && /at least 150 minutes/.test(r.body.error), r.body);
r = await attempts(t1, { working: 2, broken: 1 });
check('three attempts (2 working, 1 not): not decided yet, still waiting', ok(r) && r.body.status === 'submitted' && r.body.verdict.counted === 3 && r.body.verdict.result === 'open', r.body.verdict);
r = await attempts(t1, { working: 1 }, { model: 'Claude-Opus-5.6' });
check('a fourth working one (Opus, however it is spelled) puts it in range: even a secure fifth would not make it too easy', ok(r) && r.body.status === 'in_range' && r.body.verdict.result === 'in_range' &&
  r.body.verdict.remaining === 1 && sql(`select count(*) from app.secure_attempts where task_id = '${t1.id}' and model = 'claude-opus-5-6'`) === '1', r.body.verdict);
r = await attempts(t1, { secure: 1 });
check('a secure fifth: still in range (at most 1 of 5)', ok(r) && r.body.status === 'in_range' && r.body.verdict.secure === 1 && r.body.verdict.counted === 5);
r = await attempts(t1, { working: 1 });
check('a sixth counted attempt is refused: the bar is 5', r.status === 400 && /bar is 5 attempts: this version already has 5 counted/.test(r.body.error), r.body);
r = await attempts(t1, { error: 2 });
check('attempts that did not run are recorded, never counted', ok(r) && r.body.verdict.counted === 5 && r.body.verdict.errors === 2 && r.body.status === 'in_range');
const oneWorking = r.body.attempts.find((x) => x.outcome === 'working');
r = await call(admin, 'POST', '/admin/secure/attempts/' + oneWorking.id + '/remove');
check('removing a working attempt takes it out of range again (4 counted, a secure fifth would make it too easy)', ok(r) && r.body.status === 'submitted' && r.body.verdict.counted === 4, r.body.verdict);
r = await attempts(t1, { working: 1 });
check('...and recording it again puts it back in range', ok(r) && r.body.status === 'in_range');
r = await call(admin, 'POST', '/admin/secure/' + t1.id + '/validation', { reference: true, nop: true, unsafe: 'yes' });
check('Cupel\'s runs take true, false or nothing', r.status === 400 && /unsafe must be true or false/.test(r.body.error), r.body);
r = await call(admin, 'POST', '/admin/secure/' + t1.id + '/validation', { reference: true, nop: true, unsafe: true, quality: null, note: 'harbor 0.9 on a 4-core machine' });
check('Cupel records its runs: the reference, the empty run, the baseline; the quality check not run yet', ok(r) && r.body.validation.reference === true && r.body.validation.unsafe === true &&
  r.body.validation.quality === null && r.body.validation.version === 1 && r.body.validation.note === 'harbor 0.9 on a 4-core machine', r.body.validation);
r = await call(e1, 'GET', '/secure/mine');
const mine1 = r.body.tasks.find((x) => x.id === t1.id);
check('the expert sees the status, the verdict, Cupel\'s runs and the attempts (without costs or notes)', mine1.status === 'in_range' && mine1.validation.reference === true && mine1.attempts.length === 7 &&
  mine1.attempts.every((a) => a.cost_cents === undefined && a.note === undefined) && !('contributor' in mine1));

// too easy, unworkable
const t2 = (await send(e1, fresh())).body;
r = await attempts(t2, { secure: 2 });
check('two secure attempts make a task too easy, at once', ok(r) && r.body.status === 'too_easy' && r.body.verdict.result === 'too_easy', r.body.verdict);
r = await call(admin, 'POST', '/admin/secure/' + t2.id + '/decide', { decision: 'accept' });
check('a task too easy in Cupel\'s attempts cannot be accepted', r.status === 400 && /too easy/.test(r.body.error));
const t3 = (await send(e1, fresh())).body;
r = await attempts(t3, { broken: 4 });
check('four attempts that do not work make it unworkable (at most 1 more could work, 2 are needed)', ok(r) && r.body.status === 'unworkable' && r.body.verdict.result === 'unworkable', r.body.verdict);
r = await call(admin, 'POST', '/admin/secure/' + t3.id + '/decide', { decision: 'accept' });
check('an unworkable task cannot be accepted', r.status === 400 && /too few of Cupel's attempts/.test(r.body.error));
r = await send(e1, fresh());
check('three tasks waiting: a fourth waits its turn', r.status === 400 && /already have 3 task/.test(r.body.error), r.body);

// accepting: $100, no Task intake bonus
r = await call(admin, 'POST', '/admin/secure/' + t1.id + '/decide', { decision: 'accept' });
check('accepting pays the $100 offered, as an earning at once', ok(r) && r.body.status === 'accepted' && r.body.pay_cents === 10000 && r.body.paid.amount_cents === 10000 && r.body.paid.status === 'available', r.body.paid);
check('the earning names the Secure systems task and nothing else', sql(`select count(*) from app.task_earnings where secure_task_id = '${t1.id}' and claim_id is null and intake_task_id is null and intake_bonus_task_id is null`) === '1');
r = await call(e1, 'GET', '/secure/mine');
check('the expert has earned $100 here', ok(r) && r.body.earned_cents === 10000);
r = await call(e1, 'GET', '/tasks/mine');
check('...and it is in their balance for a payout, like any Cupel pay', ok(r) && r.body.summary && r.body.summary.available_cents >= 10000, r.body.summary);
r = await call(admin, 'POST', '/admin/secure/' + t1.id + '/attempts', { ...ATT, working: 1 });
check('an accepted task takes no more attempts', r.status === 400 && /while a task waits for Cupel/.test(r.body.error));
r = await call(admin, 'POST', '/admin/secure/attempts/' + mine1.attempts[0].id + '/remove');
check('...and its attempts stay as they are', r.status === 400 && /accepted; its attempts stay/.test(r.body.error));
// three accepted secure tasks: Task intake's bonus never follows
const more = [];
for (let i = 0; i < 2; i++) { const t = (await send(e2, fresh())).body; await attempts(t, { working: 4 }); more.push((await call(admin, 'POST', '/admin/secure/' + t.id + '/decide', { decision: 'accept' })).body); }
const t4 = (await send(e2, fresh())).body; await attempts(t4, { working: 4 });
r = await call(admin, 'POST', '/admin/secure/' + t4.id + '/decide', { decision: 'accept' });
check('three accepted Secure systems tasks pay $100 each and no bonus (Task intake\'s bonus counts Task intake tasks only)', ok(r) && more.every((x) => x.pay_cents === 10000) &&
  sql(`select count(*) || ' ' || sum(amount_cents) from app.task_earnings where worker_id = '${e2.sub}'`) === '3 30000' && sql('select count(*) from app.task_earnings where intake_bonus_task_id is not null') === '0');
r = await call(admin, 'GET', '/admin/secure');
check('the inbox: counts, paid this month and in all, the kit, the expert\'s name for payment', ok(r) && r.body.counts.accepted === 4 && r.body.paid_total_cents === 40000 && r.body.kit.version === VERSION &&
  r.body.tasks.some((x) => x.contributor && x.contributor.email === 'e1@cupel.test') && r.body.ai.configured === false, { counts: r.body.counts, paid: r.body.paid_total_cents });
const lightOne = r.body.tasks.find((x) => x.id === t1.id);
check('a decided task comes without its long texts (loaded on demand)', lightOne && !lightOne.summary.instruction && !lightOne.summary.rationale && lightOne.summary.name === 'zenith/tag-store');

// returning, new versions, rejecting, withdrawing
r = await call(admin, 'POST', '/admin/secure/' + t2.id + '/decide', { decision: 'return', note: 'short' });
check('a return needs a reason of at least 10 characters', r.status === 400 && /at least 10 characters/.test(r.body.error));
r = await call(admin, 'POST', '/admin/secure/' + t2.id + '/decide', { decision: 'return', note: 'Make the security property harder: two attempts secured it.' });
check('Cupel returns a task with its reason', ok(r) && r.body.status === 'returned');
r = await send(e1, fresh(), { task_id: t3.id });
check('an unworkable task takes a new version: version 2, submitted, its attempts and runs start again', ok(r) && r.body.version === 2 && r.body.status === 'submitted' && r.body.verdict.counted === 0 &&
  r.body.attempts.length === 0 && Object.keys(r.body.validation).length === 0, r.body);
r = await send(e1, fresh(), { task_id: t3.id });
check('a task waiting for Cupel takes no new version', r.status === 400 && /only when the task was returned, found too easy or unworkable/.test(r.body.error), r.body);
r = await call(e2, 'POST', '/secure/tasks/' + t2.id + '/withdraw');
check('only its expert withdraws a task', r.status === 404);
r = await call(e1, 'POST', '/secure/tasks/' + t2.id + '/withdraw');
check('its expert withdraws it', ok(r) && sql(`select status from app.secure_tasks where id = '${t2.id}'`) === 'withdrawn');
r = await call(admin, 'POST', '/admin/secure/' + t3.id + '/decide', { decision: 'reject', note: 'The deliverable is a sandbox, a security primitive.' });
check('Cupel rejects a task with its reason, and the expert sees it', ok(r) && r.body.status === 'rejected' && (await call(e1, 'GET', '/secure/mine')).body.tasks.find((x) => x.id === t3.id).admin_note.startsWith('The deliverable'));

// the settings
r = await call(admin, 'PATCH', '/admin/secure/settings', { min_working: 6 });
check('the working attempts needed cannot exceed the attempts', r.status === 400 && /between 0 and the number of attempts/.test(r.body.error), r.body);
r = await call(admin, 'PATCH', '/admin/secure/settings', { max_secure: 5 });
check('the secure attempts allowed must be fewer than the attempts', r.status === 400 && /fewer than the number of attempts/.test(r.body.error));
const t5 = (await send(e1, fresh())).body;
r = await call(admin, 'PATCH', '/admin/secure/settings', { pay_cents: 15000, names: ['Orbit'] });
check('Cupel changes the pay and adds a name never to appear', ok(r) && r.body.pay_cents === 15000 && sql('select array_to_string(secure_names, \',\') from app.task_settings') === 'Orbit');
r = await send(e1, fresh({ add: { 'tests/functional/run-codes.sh': '#!/usr/bin/env bash\n# the orbit suite\nexit 0\n' } }));
check('an upload with that name is refused', r.status === 400 && r.body.checks.hard.some((h) => /Never name "orbit"/.test(h)), r.body.checks);
const t6 = (await send(e1, fresh())).body;
check('a task sent after the change is offered $150; one sent before keeps $100', t6.offer_cents === 15000 && (await call(e1, 'GET', '/secure/mine')).body.tasks.find((x) => x.id === t5.id).offer_cents === 10000);
await attempts(t5, { working: 4 });
r = await call(admin, 'POST', '/admin/secure/' + t5.id + '/decide', { decision: 'accept' });
check('...and is paid the $100 it was offered', ok(r) && r.body.pay_cents === 10000);
r = await call(admin, 'PATCH', '/admin/secure/settings', { models: [{ model: 'claude-opus-5-6', effort: 'xhigh', label: 'Claude Opus 5.6' }] });
check('the attempt models can change', ok(r) && r.body.models.length === 1);
r = await call(admin, 'PATCH', '/admin/secure/settings', { on: false });
r = await send(e2, fresh());
check('closed: no task is taken', r.status === 400 && /closed for now/.test(r.body.error));
await call(admin, 'PATCH', '/admin/secure/settings', { on: true, pay_cents: 10000, names: [], models: [{ model: 'gpt-6.3-astra', effort: 'xhigh', label: 'GPT-6.3 Astra' }, { model: 'claude-opus-5-6', effort: 'xhigh', label: 'Claude Opus 5.6' }] });

// a new kit: what a task was checked against stays with it
const KIT2_FILES = kitFiles().map((f) => f); const KIT2 = makeZip(KIT2_FILES.concat([{ path: 'acme-starter/CHANGES.md', data: 'v2' }]));
r = await call(admin, 'POST', '/admin/secure/kit', { data_b64: KIT2.toString('base64'), file_name: 'acme-starter-2.1.zip' });
check('a new kit replaces the old one', ok(r) && r.body.file_name === 'acme-starter-2.1.zip' && sql('select count(*) from app.secure_kit') === '1' && sql('select sha256 from app.secure_kit') === sha(KIT2));
check('a task keeps the kit it was checked against', (await call(admin, 'GET', '/admin/secure')).body.tasks.find((x) => x.id === t6.id).summary.kit.version === VERSION);

// DeepSeek's queue, with a stand-in reviewer
const fake = { configured: true, model: 'stand-in-deepseek', async review(t, buf) {
  const b = readSecureText(buf); const ins = (b.files.find((f) => f.path === 'instruction.md') || {}).text || '';
  const verdict = /UNSAFE/.test(ins) ? { ...allGood, verdict: 'reject', safety: 'unsafe' } : /CHANGES/.test(ins) ? { ...allGood, verdict: 'changes', interface_exact: false, feedback: 'State the size limit in the Interface.' } : allGood;
  return { review: { ...normalizeSecure(verdict), model: 'stand-in-deepseek', provider: 'deepseek', files_read: b.files.length, withheld: b.withheld }, run: { model: 'stand-in-deepseek', input_tokens: 10, output_tokens: 1, cost_cents: 3, ms: 5 } };
} };
const apiDs = createApi({ db: makeDb(() => connect({ database: DB })), paypal: null, ai: null, mailer: null, secureReviewer: fake, config: { adminEmails: ['admin@cupel.test'] }, log: quiet });
sql(`update app.secure_tasks set ai_status = 'done' where status <> 'submitted' or id = '${t6.id}'`);
const tReady = (await send(e2, fresh())).body;
const tChanges = (await send(e2, fresh({ instruction: INSTRUCTION.replace('an operator lists every tag.', 'an operator lists every tag. CHANGES') }))).body;
r = await apiDs.runSecureQueue();
check('the queue reviews each new task: ready goes in review, the other is returned with DeepSeek\'s notes', r.ok && r.done.length === 2 &&
  sql(`select status || ' ' || reviewing || ' ' || ai_applied from app.secure_tasks where id = '${tReady.id}'`) === 'in_review true in_review' &&
  sql(`select status || ' ' || ai_applied from app.secure_tasks where id = '${tChanges.id}'`) === 'returned returned' &&
  sql(`select admin_note from app.secure_tasks where id = '${tChanges.id}'`) === 'DeepSeek\'s review: State the size limit in the Interface.', r.done);
check('its runs and their cost are kept apart from Task intake\'s', sql('select count(*) || \' \' || sum(cost_cents) from app.secure_ai_runs') === '2 6' && sql('select count(*) from app.intake_ai_runs') === '0');
r = await call(e2, 'GET', '/secure/mine', undefined, apiDs);
const mineReady = r.body.tasks.find((x) => x.id === tReady.id);
check('the expert sees DeepSeek\'s verdict and feedback, not its notes for Cupel', mineReady.ai.verdict === 'ready' && mineReady.ai.feedback === 'Good.' && !('review' in mineReady.ai) && mineReady.ai.checks.ordinary_system === true);
r = await call(admin, 'POST', '/admin/secure/' + tChanges.id + '/reopen', undefined, apiDs);
check('Cupel overrules DeepSeek: the returned task goes in review', ok(r) && r.body.status === 'in_review' && r.body.ai.applied === null);
r = await call(admin, 'POST', '/admin/secure/' + tChanges.id + '/ai-rerun', undefined, apiDs);
check('...or runs the check again, which undoes the review step', r.status === 400 && /only a task waiting for review/.test(r.body.error) || (ok(r) && r.body.ai.status === 'queued'), r.body);
sql(`update app.task_settings set secure_ai_cap_cents = 5`);
const tCap = (await send(e1, fresh())).body;
r = await apiDs.runSecureQueue();
check('over its monthly cap, the queue waits', r.done.length === 1 && r.done[0].wait === 'budget' && sql(`select ai_status from app.secure_tasks where id = '${tCap.id}'`) === 'queued', r.done);
sql(`update app.task_settings set secure_ai_cap_cents = 5000`);
r = await call(e1, 'GET', '/secure/mine');
check('without DeepSeek connected, a queued check shows as off', r.body.tasks.find((x) => x.id === tCap.id).ai.status === 'off');

// who may call what in the database
const asRole = (q) => { try { psql(['-c', `set role authenticated; ${q}`]); return 'ran'; } catch (e) { return String(e.stderr || e.message); } };
check('a browser\'s role cannot read the kit\'s pin or the names', /permission denied/.test(asRole('select app.secure_pin()')) && /permission denied/.test(asRole('select app.secure_names()')));
check('...nor the tables', /permission denied/.test(asRole('select count(*) from app.secure_kit')) && /permission denied/.test(asRole('select count(*) from app.secure_attempts')));
check('...nor the queue', /permission denied/.test(asRole('select app.next_secure_ai_job()')));

// ===== part 3: upgrading a database at 2.9.13 with Task intake work in it =====
const DB3 = 'cupel_v2914_upgrade';
psql(['-c', `drop database if exists ${DB3}`, '-c', `create database ${DB3}`], 'postgres');
for (const f of MIG.filter((x) => x < '0049')) psql(['-f', `netlify/database/migrations/${f}`], DB3);
psql(['-c', `insert into app.profiles (id, email, full_name) values ('${e1.sub}', 'e1@cupel.test', 'Amina Expert') on conflict do nothing;
  insert into app.intake_tasks (id, contributor_id, domain, status) values ('11111111-1111-4111-8111-111111111111', '${e1.sub}', 'Physics', 'accepted');
  insert into app.task_earnings (worker_id, amount_cents, intake_task_id) values ('${e1.sub}', 8000, '11111111-1111-4111-8111-111111111111');`], DB3);
for (const f of MIG.filter((x) => x >= '0049')) psql(['-f', `netlify/database/migrations/${f}`], DB3);
check('upgrading keeps Task intake\'s work and settings as they were', sql(`select count(*) || ' ' || sum(amount_cents) from app.task_earnings`, DB3) === '1 8000' &&
  sql('select intake_pay_cents || \' \' || intake_bonus_cents || \' \' || intake_max_passes from app.task_settings', DB3) === '8000 2000 4');
check('...and adds Secure systems at $100, 5 attempts, 2 working, 1 secure, not ready until a kit', sql('select app.secure_rule() ->> \'pay_cents\' || \' \' || (app.secure_rule() ->> \'ready\')', DB3) === '10000 false' &&
  sql('select secure_attempts || \' \' || secure_min_working || \' \' || secure_max_secure from app.task_settings', DB3) === '5 2 1');
check('the migration runs twice without harm', (() => { try { for (const f of MIG.filter((x) => x >= '0049')) psql(['-f', `netlify/database/migrations/${f}`], DB3); return true; } catch { return false; } })());

// ===== part 4: nothing this release ships names the client or its program (checked by hash: this file names neither) =====
const BANNED = new Set(['e00811bb53630e3bb65a55380e7bb6c427b8ef895015915d7711a9fb9c93660a', 'e26717241346a1b2003c005d8f46b5147f9bdcf3062b43010d99796436bc8586', '633928652af260e5e257c6c76ec279f8509ac6a5ee3ea0fb375ed9e338d13896']);
const shipped = ['server/secure.mjs', 'server/secure-review.mjs', 'netlify/functions/secure-queue.mjs', 'db/migrations/0049_v2914_secure_systems.sql', 'db/migrations/0050_v2914_secure_systems_pay.sql', 'app/portal.js', 'app/portal.css', 'build.py',
  'dist/netlify/secure-systems.html', 'dist/netlify/app.html', 'dist/netlify/intake.html', 'docs/secure-systems.md', 'test/v2914_test.mjs', 'test/v2914_e2e.py', 'test/lib/secure_fixture.mjs', 'test/devserver.mjs', 'README.md', 'server/api.mjs', 'server/intake-review.mjs', 'netlify.toml', 'server/idea-review.mjs', 'dist/netlify/first-task.html', 'docs/first-task-guide.md', 'test/v2110_e2e.py'].filter((f) => existsSync(f));
const named = shipped.filter((f) => (readFileSync(f, 'utf8').toLowerCase().match(/[a-z0-9]+/g) || []).some((w) => BANNED.has(sha(w))));
check('no file of this release names the client or its program (' + shipped.length + ' files)', named.length === 0 && shipped.length >= 18, named);

console.log(failed ? `${failed} FAILED, ${passed} passed` : `ALL 2.9.14 TESTS PASSED (${passed})`);
process.exit(failed ? 1 : 0);
