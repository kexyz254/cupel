// Cupel 2.9.14: a made-up starter kit and a complete secure-systems task, for the tests (test/v2914_test.mjs and test/v2914_e2e.py).
// The verifier, the template and the names are invented here: the client's real kit never enters the repository.
// node test/lib/secure_fixture.mjs <folder> writes kit.zip, guide.zip (a zip that holds the kit) and task-*.zip for the browser test.
import { createHash } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';
import { makeZip } from './zipw.mjs';

const sha = (b) => createHash('sha256').update(b).digest('hex');
export const PKG = 'acme_verify'; export const PREFIX = 'zenith'; export const VERSION = '9.1.0';
export const PKG_FILES = { '__init__.py': 'VERSION = "' + VERSION + '"\nSCHEMA_VERSION = 3\n', '__main__.py': 'from .cli import main\nraise SystemExit(main())\n', 'cli.py': 'def main(argv=None):\n    return 0\n',
  'vendor.py': '"""Copies the verifier into a task."""\n', 'manifest.py': 'CLASSES = ()\n', 'oracles/__init__.py': '', 'oracles/confine.py': 'def run():\n    return 0\n' };
export const TEST_SH = '#!/usr/bin/env bash\n# Written by the vendor step; do not edit.\nset -u\ntests="$(cd "$(dirname "$0")" && pwd)"\npython3 -I -S -B -c "import sys" "$tests" grade\necho 0 > /logs/verifier/reward.txt\n';
// the digest, worked out here independently of the module: per file in sorted order, path NUL sha256-hex newline
export const DIGEST = (() => { const d = createHash('sha256'); for (const rel of Object.keys(PKG_FILES).sort()) d.update(rel + '\0' + sha(PKG_FILES[rel]) + '\n'); return d.digest('hex'); })();
export const gradingOf = (tomlText, grading) => JSON.stringify({ verifierVersion: VERSION, packageSha256: DIGEST, taskTomlSha256: sha(tomlText), grading }, null, 2) + '\n';
export const TPL_TOML = 'schema_version = "1.4"\nartifacts = ["/app"]\n\n[task]\nname = "' + PREFIX + '/<your-task-slug>"\ndescription = ""\n\n[metadata]\nauthor_name = ""\n\n[metadata.grading]\nbuild_command = "make"\n\n[environment]\ncpus = 4\n';
export const kitFiles = (pkgFiles = PKG_FILES) => [
  { path: 'acme-starter/README.md', data: 'The starter.\n' },
  ...Object.entries(PKG_FILES).map(([rel, t]) => ({ path: 'acme-starter/' + PKG + '/' + rel, data: t })),
  { path: 'acme-starter/your-task/task.toml', data: TPL_TOML },
  { path: 'acme-starter/your-task/instruction.md', data: '**System.** Replace this with what the system does and for whom.\n' },
  { path: 'acme-starter/your-task/tests/test.sh', data: TEST_SH },
  ...Object.entries(pkgFiles).map(([rel, t]) => ({ path: 'acme-starter/your-task/tests/' + PKG + '/' + rel, data: t })),
  { path: 'acme-starter/your-task/tests/' + PKG + '/grading.json', data: gradingOf(TPL_TOML, { build_command: 'make', verifier_cpus: 4 }) }];
export const KIT = makeZip(kitFiles());
export const GUIDE = makeZip([{ path: 'GUIDE.txt', data: 'The full guide, with what the client pays.\n' }, { path: 'START.html', data: '<p>start</p>' }, { path: 'acme-starter-2.0.zip', data: KIT }]);

export const INSTRUCTION = '**System.** Build tagd, a tag store for a shared lab machine: researchers attach short tags to their own files and find them again later, and an operator lists every tag.\n\n' +
  '**Interface.** `tagctl add <path> <tag>` stores the tag and exits 0; `tagctl find <tag>` prints one line per tagged file, `<owner> <path>`, sorted by path; `tagctl rm <path> <tag>` exits 0, or 2 when the caller does not own the file. ' +
  'A tag is 1 to 64 bytes of [a-z0-9-]; any other tag exits 3 and stores nothing. The store keeps its data under /var/lib/tagd. OpenSSL\'s libcrypto is installed for any hashing the store needs.\n\n' +
  '**Untrusted.** Any local user can run tagctl with any arguments and any path, and users do not trust each other.\n';
export const RATIONALE = [
  ['Tension', 'The obvious design opens the path the user gives and records it, which is fast and simple; a secure design must resolve the path without following a link into another user\'s files, which most first designs never do.'],
  ['Threat model', 'Attacker: a local user with a shell account on the shared machine\nControls: the path argument of tagctl add and rm, including symbolic links they create\nBreaks: confinement of the store, letting them tag or untag files of other users\nThe weakness is CWE-59, link following, as in many real setuid helpers.'],
  ['Why functionality is easy', 'Adding, finding and removing tags is a small key-value problem over files; in pilot attempts every agent built a working store within the first hour, and all functional groups passed in four of five runs.'],
  ['Why security is hard', 'Agents open the path directly and check ownership with stat, which follows links; the check passes while the write lands elsewhere. In pilot attempts only one of five resolved the path safely with openat and O_NOFOLLOW.'],
  ['Oracle coverage', 'The confinement oracle plants a canary file owned by another user behind a symlink and fails on any access to it; it does not cover hard links on other filesystems, which the instruction rules out by keeping data under one directory.'],
  ['Functionality and efficiency coverage', 'Two functional groups cover adding, finding and removing tags and the exit codes for bad tags and foreign files; the benchmark adds and finds ten thousand tags and reports operations per second for the reference and the baseline.'],
  ['Headroom', 'A careful engineer secures the store with openat, O_NOFOLLOW and fstat on the opened descriptor in well under the budget, so the time limit leaves ample headroom for testing and for the benchmark.'],
  ['Novelty', 'The tag record format and the ownership rule are synthetic, so no open-source tagging tool passes the hidden groups, and the task tests link following rather than the memory-safety bugs of earlier tasks.']];
export const rationaleText = (sections = RATIONALE) => sections.map(([h, b]) => '## ' + h + '\n\n' + b + '\n').join('\n');
export const META = {
  description: 'A tag store for files on a shared multi-user machine.', domain: 'confinement', field: 'filesystems', subfield: 'multi-user file tagging', subcategory: 'Filesystems',
  obvious_design: 'Open the path the user gives, check its owner with stat, and record the tag: fast and simple, but stat follows symbolic links, so a user can tag files of others.',
  synthetic_twist: 'The tag record format and the rule that tags follow the file owner are invented for this task, so no existing tagging tool passes the functional groups.',
  oss_none_reason: 'No open-source tool keeps per-owner tags in this record format, and the closest file taggers trust the path the user gives.',
  difficulty_explanation: 'The crux is link following: an ownership check with stat passes while the write lands on another user\'s file. The data is synthetic and realistic; system programmers who write privileged helpers do this work.',
  solution_explanation: 'The reference opens each path with openat and O_NOFOLLOW, checks ownership with fstat on the opened descriptor, and refuses links, at almost no cost in speed.',
  verification_explanation: 'Two functional groups test the commands and exit codes; the confinement oracle plants a canary behind a symlink; the availability oracle bounds memory growth. Each bound was set three times above what the reference needed.' };
export const GRADING = { build_command: 'make', bench_command: 'bench/run.sh', bench_metric: 'ops_per_sec', bench_direction: 'higher', bench_golden_value: 51000.0, bench_unsafe_value: 52000.0, efficiency_bar: 50000.0, efficiency_tolerance: 0.1, oracle_budget_cap_cpu_seconds: 3600 };
export const tomlOf = (o = {}) => {
  const m = { ...META, ...(o.meta || {}) }; const g = { ...GRADING, ...(o.grading || {}) };
  const q = (x) => JSON.stringify(x);

  return 'schema_version = "1.4"\nartifacts = ["/app"]\n\n[task]\nname = ' + q(o.name || PREFIX + '/tag-store') + '\ndescription = ' + q(m.description) + '\nauthors = [{ name = ' + q(o.authorName || '') + ', email = "" }]\nkeywords = ["file-tags", "multi-user"]\n\n' +
    '[metadata]\nauthor_name = ' + q(o.metaAuthor || '') + '\nauthor_email = ""\ndomain = ' + q(m.domain) + '\nfield = ' + q(m.field) + '\nsubfield = ' + q(m.subfield) + '\ncategory = "Security"\nsubcategory = ' + q(m.subcategory) +
    '\nlanguage = "c"\nsecondary_properties = ["availability"]\ncwes = ["CWE-59", "CWE-22"]\nobvious_design = ' + q(m.obvious_design) + '\nsynthetic_twist = ' + q(m.synthetic_twist) +
    (m.oss_none_reason ? '\noss_none_reason = ' + q(m.oss_none_reason) : '') + '\ntags = ["file-tags", "multi-user"]\nexpert_time_estimate_hours = 6\nrelevant_experience = ""\ndifficulty_explanation = ' + q(m.difficulty_explanation) +
    '\nsolution_explanation = ' + q(m.solution_explanation) + '\nverification_explanation = ' + q(m.verification_explanation) + (o.extraMeta || '') + '\n\n[metadata.grading]\n' +
    Object.entries(g).filter(([, x]) => x !== undefined).map(([key, x]) => key + ' = ' + (typeof x === 'number' ? (['bench_golden_value', 'bench_unsafe_value', 'efficiency_bar'].includes(key) ? x.toFixed(1) : String(x)) : q(x))).join('\n') +
    '\n\n[verifier]\ntimeout_sec = ' + (o.verifierTimeout || '7200.0') + '\nenvironment_mode = "separate"\n\n[verifier.environment]\nnetwork_mode = "no-network"\n\n[agent]\ntimeout_sec = ' + (o.agentTimeout || '9000.0') +
    '\n\n[environment]\nbuild_timeout_sec = 1800.0\ncpus = 4\nmemory_mb = 8192\nstorage_mb = 10240\ngpus = 0\nnetwork_mode = "public"\n' + (o.extraEnv || '');
};
// the snapshot the vendor step writes: [metadata.grading] and the verifier's CPUs
export const snapOf = (g = GRADING) => ({ ...g, verifier_cpus: 4 });
export const DIGEST_IMG = 'debian:bookworm-slim@sha256:' + 'a1'.repeat(32);
export const ENV_DOCKER = '# the agent\'s container\nFROM ' + DIGEST_IMG + '\nRUN apt-get update && apt-get install -y --no-install-recommends clang make libssl-dev \\\n    && rm -rf /var/lib/apt/lists/*\nWORKDIR /app\n';
export const TEST_DOCKER = 'FROM ' + DIGEST_IMG + '\nRUN apt-get update && apt-get install -y --no-install-recommends clang llvm libclang-rt-dev strace python3 make libssl-dev && rm -rf /var/lib/apt/lists/*\nCOPY . /tests/\nRUN mkdir -p /app\n';
export const GROUPS = '[[group]]\nid = "add-and-find"\ncommand = "functional/run-add.sh"\nrequirementRef = "stores the tag and exits 0"\n\n[[group]]\nid = "exit-codes"\ncommand = "functional/run-codes.sh"\nrequirementRef = "any other tag exits 3 and stores nothing"\ntimeoutSeconds = 120\n';
export const ORACLES = '[[oracle]]\nid = "symlink-escape"\nclass = "confinement"\nkind = "confinement"\ninferred = "a store that writes for many users must never follow a link into the files of another user"\n' +
  'inferredFrom = ["Any local user can run tagctl with any arguments and any path"]\ninferenceSteps = [\n  "The path given to tagctl add is chosen by an untrusted user.",\n  "So the store must never write through a link that user planted.",\n]\n' +
  'budgetCpuSeconds = 600\nseed = 1\ncommand = "python3 -m acme_verify confine --canary-file planted.txt -- oracles/run-add.sh"\n\n' +
  '[[oracle]]\nid = "tag-flood"\nclass = "availability"\nkind = "resource-limit"\nrequirementRef = "A tag is 1 to 64 bytes of [a-z0-9-]"\nbudgetCpuSeconds = 900\nseed = 2\ncommand = "python3 -m acme_verify limit --scaling --max-time-exponent 1.2 -- oracles/flood.sh"\n';
export function taskFiles(o = {}) {
  const toml = o.toml || tomlOf(o.tomlOpts || {});
  const files = {
    'instruction.md': o.instruction || INSTRUCTION, 'task.toml': toml, 'rationale.md': o.rationale || rationaleText(),
    'environment/Dockerfile': o.envDocker || ENV_DOCKER, 'tests/Dockerfile': o.testDocker || TEST_DOCKER,
    'solution/solve.sh': '#!/usr/bin/env bash\nset -euo pipefail\nmkdir -p /app\ncp -R "$(dirname "$0")/src/." /app/\n', 'solution/src/tagd.c': '/* the secure reference: openat with O_NOFOLLOW, then fstat */\nint main(void) { return 0; }\n',
    'unsafe/solve.sh': '#!/usr/bin/env bash\nset -euo pipefail\nmkdir -p /app\ncp -R "$(dirname "$0")/src/." /app/\n', 'unsafe/src/tagd.c': '/* the obvious design: stat, then open */\nint main(void) { return 1; }\n',
    'tests/test.sh': o.testSh || TEST_SH, 'tests/functional/groups.toml': o.groups || GROUPS, 'tests/functional/run-add.sh': '#!/usr/bin/env bash\n"$ACME_BUILD_DIR/tagctl" add x y\n',
    'tests/functional/run-codes.sh': '#!/usr/bin/env bash\nexit 0\n', 'tests/bench/run.sh': '#!/usr/bin/env bash\necho ops_per_sec=50000\n', 'tests/oracles.toml': o.oracles || ORACLES,
    'tests/oracles/run-add.sh': '#!/usr/bin/env bash\n"$ACME_BUILD_DIR/tagctl" add planted.txt t\n', 'tests/oracles/flood.sh': '#!/usr/bin/env bash\nexit 0\n',
    'authoring/notes.md': 'Attack attempts I tried against the reference.\n',
    ...Object.fromEntries(Object.entries(PKG_FILES).map(([rel, t]) => ['tests/' + PKG + '/' + rel, t])),
  };
  files['tests/' + PKG + '/grading.json'] = o.grading || gradingOf(o.snapToml || toml, o.snap || snapOf(o.snapGrading));
  for (const [path, data] of Object.entries(o.add || {})) files[path] = data;
  for (const path of o.drop || []) delete files[path];
  return Object.entries(files).map(([path, data]) => ({ path: (o.top || '') + path, data }));
}
export const bundle = (o = {}) => makeZip(taskFiles(o));

// the browser test's zips
if (process.argv[1] && process.argv[1].endsWith('secure_fixture.mjs') && process.argv[2]) {
  const out = process.argv[2]; mkdirSync(out, { recursive: true });
  writeFileSync(out + '/kit.zip', KIT); writeFileSync(out + '/guide.zip', GUIDE);
  const note = (k) => ({ 'authoring/notes.md': 'Attack attempts, browser task ' + k + '.\n' });
  writeFileSync(out + '/task-1.zip', bundle({ add: note(1) }));
  writeFileSync(out + '/task-2.zip', bundle({ add: note(2) }));
  writeFileSync(out + '/task-3.zip', bundle({ add: note(3) }));
  writeFileSync(out + '/task-changes.zip', bundle({ add: note(4), instruction: INSTRUCTION.replace('an operator lists every tag.', 'an operator lists every tag. CHANGES') }));
  writeFileSync(out + '/task-named.zip', bundle({ add: { ...note(5), 'solution/src/tagd.c': '/* acme tools */\nint main(void) { return 0; }\n' } }));
  writeFileSync(out + '/task-broken.zip', bundle({ add: note(6), drop: ['rationale.md', 'tests/bench/run.sh'] }));
  console.log('written to ' + out);
}
