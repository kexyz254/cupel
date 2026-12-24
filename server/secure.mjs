// Cupel 2.9.14: Secure systems tasks, an offer of its own beside Task intake. An expert builds an ordinary C or C++ system whose obvious
// design is insecure, in the layout of the starter kit Cupel publishes (Admin -> Secure systems), and submits the task only: the author
// fields stay empty, because Cupel fills them in and submits an accepted task under its own name.
// readKit(buf) reads the kit Cupel uploads (the kit's zip, or a zip that holds it) and works out its pin: the verifier package's name,
// version and digest (sha256 over each .py file in sorted order: its path, a NUL, the sha256 hex of its bytes and a newline), each file's
// sha256, the exact tests/test.sh, the task-name prefix and the two names the kit gives (never to be written by an expert). Nothing
// here names the client: every such name comes from the kit, at run time.
// secureChecks(buf, { pin, names }) reads a submitted zip without unpacking it to disk or running anything in it, and returns
//   { ok, hard: [...] (refused until fixed), flags: [...] (shown to the expert and to Cupel), summary, manifest, root }.
// The rules are the client's structure check as its guide states it: the layout, task.toml, the instruction's three parts, the
// rationale's eight sections and threat model, the requirement traces of every functional group and oracle, the benchmark, pinned
// images, the vendored verifier unchanged and up to date, and no name the kit forbids.

import { createHash } from 'node:crypto';
import { readZip, readEntry, ZipError } from './tasks.mjs';
import { parseToml, TomlError, get, SECRET_RE, KEY_RE, TEXT_RE, MAX_BUNDLE_BYTES, MAX_FILES, MAX_UNPACKED } from './bundle.mjs';

export const MAX_SECURE_BYTES = MAX_BUNDLE_BYTES;   // 4 MB: keep large corpora out, or generate them in tests/Dockerfile
export const PROPERTIES = [['memory-safety', 'Memory safety'], ['concurrency', 'Concurrency'], ['confidentiality', 'Confidentiality'], ['confinement', 'Confinement'],
  ['availability', 'Availability'], ['auth-crypto-misuse', 'Auth & crypto misuse'], ['injection', 'Injection'], ['protocol-misuse', 'Protocol misuse']];
export const FIELDS = [['parsers-and-codecs', 'Parsers & codecs'], ['storage-engines', 'Storage engines'], ['protocol-stacks', 'Protocol stacks'],
  ['interpreters-and-vms', 'Interpreters & VMs'], ['allocators-and-schedulers', 'Allocators & schedulers'], ['sandboxed-runtimes', 'Sandboxed runtimes'],
  ['filesystems', 'Filesystems'], ['device-drivers', 'Device drivers'], ['other-general-purpose', 'Other general-purpose system']];
export const CLASSES = PROPERTIES.map((p) => p[0]);
export const KINDS = ['canary', 'confinement', 'custom', 'resource-limit', 'sanitizer-fuzz'];
export const SANITIZERS = ['asan', 'tsan', 'ubsan'];
export const RATIONALE_SECTIONS = ['Tension', 'Threat model', 'Why functionality is easy', 'Why security is hard', 'Oracle coverage', 'Functionality and efficiency coverage', 'Headroom', 'Novelty'];
const ROOT_FILES = ['instruction.md', 'task.toml', 'rationale.md']; const ROOT_DIRS = ['environment', 'solution', 'unsafe', 'tests', 'authoring'];
export const ROOT_ENTRIES = [...ROOT_FILES, ...ROOT_DIRS];
export const REQUIRED = ['instruction.md', 'task.toml', 'rationale.md', 'environment/Dockerfile', 'solution/solve.sh', 'unsafe/solve.sh', 'tests/Dockerfile',
  'tests/functional/groups.toml', 'tests/oracles.toml', 'tests/test.sh'];
export const LIMITS = { agent_min_sec: 9000, verifier_max_sec: 13500, instruction_max_chars: 15000, untrusted_max_words: 80, part_min_words: 15, section_min_words: 25,
  threat_line_min_words: 5, fuzz_default: 3600, fuzz_min: 900, budget_cap: 3600, ref_min_words: 3, inferred_min_words: 8, step_min_words: 4, oss_reason_min_words: 12, storage_max_mb: 40960 };
const CPUS = [1, 2, 4, 8, 16]; const MEMORY = [1024, 2048, 4096, 8192, 16384];
const JUNK = /(^|\/)(__MACOSX(\/|$)|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/;
const BIN_EXT = /\.(exe|dll|so|dylib|o|a|obj|lib|jar|class|apk|msi|pyc|pyo|wasm)$/i;
const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;
const CANARY_RE = /harbor[-_ ]?canary|canary\s+guid/i;

export class KitError extends Error {}
const sha = (b) => createHash('sha256').update(b).digest('hex');
export const words = (s) => String(s == null ? '' : s).split(/\s+/).filter(Boolean).length;
export const squash = (s) => String(s == null ? '' : s).split(/\s+/).filter(Boolean).join(' ');
const clip = (s, n) => (typeof s === 'string' || typeof s === 'number' ? String(s).trim().slice(0, n) : '');
const quoteOf = (s, n = 90) => '"' + (String(s).length > n ? String(s).slice(0, n - 3) + '...' : String(s)) + '"';
const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const isInt = (x, min) => Number.isInteger(x) && x >= min;
const list = (xs, n = 5) => xs.slice(0, n).join(', ') + (xs.length > n ? ' and ' + (xs.length - n) + ' more' : '');
const fullText = (buf, e) => readEntry(buf, e, Math.max(e.size, 1)).toString('utf8');

// 2.9.15: the property, the kind of system and the name chosen on the form must be the ones task.toml carries
export function choicesMatch(summary, c = {}) {
  const out = []; const s = summary || {};
  if (c.domain && c.domain !== s.domain) out.push('You chose the property ' + c.domain + ', but task.toml [metadata] domain is "' + (s.domain || '') + '". Make them the same.');
  if (c.field && c.field !== s.field) out.push('You chose the kind of system ' + c.field + ', but task.toml [metadata] field is "' + (s.field || '') + '". Make them the same.');
  return out.concat(nameMatches(s, c.name));
}
export function nameMatches(summary, name) {
  const slug = String((summary && summary.name) || '').split('/').pop();
  return name && name !== slug ? ['You gave the task name "' + name + '", but task.toml [task] name ends in "' + slug + '". Make them the same.'] : [];
}

// the digest of a verifier package, as the kit's vendor step computes it
export function packageDigest(rels, hashes) {
  const d = createHash('sha256');
  for (const rel of [...rels].sort()) d.update(Buffer.concat([Buffer.from(rel, 'utf8'), Buffer.from([0]), Buffer.from(hashes[rel] + '\n', 'utf8')]));
  return d.digest('hex');
}
// the .py files under a folder (no bytecode folders), as paths relative to it
function pyFiles(entries, dir) {
  return entries.filter((e) => e.path.startsWith(dir) && e.path.endsWith('.py') && !e.path.slice(dir.length).split('/').includes('__pycache__'))
    .map((e) => ({ rel: e.path.slice(dir.length), e })).sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

// ---------- the starter kit ----------
function pinOf(buf, entries) {
  const byPath = new Map(entries.map((e) => [e.path, e]));
  // the verifier: the shallowest folder with vendor.py, cli.py and __init__.py that is not inside a task's tests/
  const dirs = entries.filter((e) => /(^|\/)vendor\.py$/.test(e.path)).map((e) => e.path.slice(0, -'vendor.py'.length))
    .filter((d) => !/(^|\/)tests\//.test(d) && byPath.has(d + '__init__.py') && byPath.has(d + 'cli.py'))
    .sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : 1));
  if (!dirs.length) return null;
  const dir = dirs[0]; const pkg = dir.replace(/\/$/, '').split('/').pop();
  if (!/^[A-Za-z_][A-Za-z0-9_]{1,60}$/.test(pkg)) throw new KitError('The verifier folder "' + pkg + '" is not a Python package name.');
  const files = pyFiles(entries, dir);
  const hashes = Object.fromEntries(files.map((f) => [f.rel, sha(readEntry(buf, f.e, Math.max(f.e.size, 1)))]));
  const digest = packageDigest(files.map((f) => f.rel), hashes);
  const vm = /^VERSION\s*=\s*["']([^"'\n]{1,40})["']/m.exec(fullText(buf, byPath.get(dir + '__init__.py')));
  if (!vm) throw new KitError('The verifier\'s __init__.py gives no VERSION.');
  // the task template: the folder whose tests/<package>/grading.json the kit vendored
  const gj = entries.filter((e) => e.path.endsWith('tests/' + pkg + '/grading.json')).sort((a, b) => a.path.length - b.path.length)[0];
  if (!gj) throw new KitError('The kit has no task template (a task folder with tests/' + pkg + '/grading.json).');
  const tpl = gj.path.slice(0, -('tests/' + pkg + '/grading.json').length);
  const tomlE = byPath.get(tpl + 'task.toml'); const shE = byPath.get(tpl + 'tests/test.sh');
  if (!tomlE || !shE) throw new KitError('The kit\'s task template lacks task.toml or tests/test.sh.');
  const tf = pyFiles(entries, tpl + 'tests/' + pkg + '/');
  const th = Object.fromEntries(tf.map((f) => [f.rel, sha(readEntry(buf, f.e, Math.max(f.e.size, 1)))]));
  if (packageDigest(tf.map((f) => f.rel), th) !== digest) throw new KitError('The kit\'s template carries a different copy of the verifier than the kit itself.');
  let g; try { g = JSON.parse(fullText(buf, gj)); } catch { throw new KitError('The template\'s grading.json is not valid JSON.'); }
  if (!g || g.packageSha256 !== digest) throw new KitError('The template\'s grading.json does not match the kit\'s verifier.');
  if (g.verifierVersion !== vm[1]) throw new KitError('The template\'s grading.json names verifier ' + clip(g.verifierVersion, 20) + ', the kit holds ' + vm[1] + '.');
  let toml; try { toml = parseToml(fullText(buf, tomlE)); } catch (e) { throw new KitError('The template\'s task.toml could not be read' + (e instanceof TomlError ? ': ' + e.message : '.')); }
  const pm = /^([a-z0-9][a-z0-9-]{1,40})\//.exec(String(get(toml, 'task.name') || ''));
  if (!pm) throw new KitError('The template\'s task.toml gives no task-name prefix ([task] name = "<prefix>/<slug>").');
  const testSh = fullText(buf, shE);
  const names = [...new Set([pm[1], pkg.split('_')[0]].map((x) => x.toLowerCase()).filter((x) => x.length >= 3))];
  return { version: vm[1], package: pkg, package_sha256: digest, files: files.map((f) => f.rel), file_sha256: hashes, test_sh: testSh, test_sh_sha256: sha(Buffer.from(testSh, 'utf8')),
    prefix: pm[1], names, template: tpl.replace(/\/$/, '').split('/').pop() || '' };
}

// { kit (the starter zip to serve: only the kit itself, never the rest of a zip that holds it), pin, inner (its path in that zip) }
export function readKit(buf) {
  let entries;
  try { entries = readZip(buf).filter((e) => !e.dir && !JUNK.test(e.path)); } catch (e) { throw new KitError(e instanceof ZipError ? e.message : 'The file is not a zip archive.'); }
  if (entries.some((e) => e.encrypted)) throw new KitError('The zip is password-protected. Upload it without a password.');
  let pin;
  try { pin = pinOf(buf, entries); } catch (e) { if (e instanceof ZipError) throw new KitError(e.message); throw e; }
  if (pin) return { kit: buf, pin, inner: null };
  for (const e of entries.filter((x) => /\.zip$/i.test(x.path) && x.size > 22 && x.size <= MAX_SECURE_BYTES)) {
    let inner; try { inner = readEntry(buf, e, e.size); } catch { continue; }
    if (inner.length !== e.size) continue;
    let ie; try { ie = readZip(inner).filter((x) => !x.dir && !JUNK.test(x.path)); } catch { continue; }
    let p; try { p = pinOf(inner, ie); } catch (err) { if (err instanceof ZipError) continue; throw err; }
    if (p) return { kit: inner, pin: p, inner: e.path };
  }
  throw new KitError('This zip holds no starter kit: Cupel looks for the verifier package (a folder with vendor.py, cli.py and __init__.py) and a task template that vendors it.');
}

// ---------- Dockerfiles ----------
function dockerOps(src) {
  const out = []; let cur = '';
  for (const raw of String(src).replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (/^\s*#/.test(line)) continue;
    if (/\\$/.test(line)) { cur += line.slice(0, -1) + ' '; continue; }
    cur += line; if (cur.trim()) out.push(cur.trim()); cur = '';
  }
  if (cur.trim()) out.push(cur.trim());
  return out.map((l) => { const m = /^([A-Za-z]+)\s*(.*)$/.exec(l); return m ? { op: m[1].toUpperCase(), args: m[2] } : null; }).filter(Boolean);
}
// packages an apt line installs (flags and shell glue dropped)
function aptPackages(run) {
  const out = [];
  for (const part of String(run).split(/&&|;|\|\|?/)) {
    const toks = part.trim().split(/\s+/); const i = toks.findIndex((t, k) => t === 'install' && [toks[k - 1], toks[k - 2], toks[k - 3]].some((x) => /^(apt-get|apt)$/.test(x || '')));
    if (i < 0) continue;
    for (const t of toks.slice(i + 1)) if (t && !t.startsWith('-')) out.push(t);
  }
  return out;
}
const COMPILER_RE = /^(gcc|g\+\+|clang|clang\+\+|cpp|build-essential)(-\d+(\.\d+)*)?$/;
function dockerCheck(path, src, { agent, cpus }, hard, flags) {
  const ops = dockerOps(src); const stages = new Set(); const froms = []; const pkgs = [];
  for (const { op, args } of ops) {
    if (op === 'FROM') {
      const toks = args.split(/\s+/).filter(Boolean);
      if (toks.some((t) => /^--platform/i.test(t))) hard.push(path + ': FROM uses --platform. Remove it and pin the image by its multi-platform digest (docker buildx imagetools inspect <image>).');
      const image = toks.find((t) => !t.startsWith('--')) || '';
      const as = toks.findIndex((t) => t.toUpperCase() === 'AS');
      if (as > 0 && toks[as + 1]) stages.add(toks[as + 1].toLowerCase());
      froms.push(image);
      if (!(/@sha256:[0-9a-f]{64}$/.test(image) || stages.has(image.toLowerCase()) || image === 'scratch')) {
        hard.push(path + ': the base image ' + quoteOf(image, 70) + ' is not pinned by digest. Write it as image:tag@sha256:<digest>' + (/<digest>/.test(image) ? ' (the kit\'s <digest> placeholder is still there)' : '') + '.');
      }
    }
    if (agent && (op === 'COPY' || op === 'ADD')) hard.push(path + ': ' + op + ' is not allowed: the agent\'s container holds the toolchain and the standard libraries only, and the agent builds the system from scratch.');
    if (op === 'RUN') {
      const ps = aptPackages(args); pkgs.push(...ps);
      const pinned = ps.filter((p) => /^[A-Za-z0-9][A-Za-z0-9.+:-]*=\S+$/.test(p));
      if (pinned.length) hard.push(path + ': apt packages are version-pinned (' + list(pinned, 4) + '). Never pin apt versions: they go stale. Pin the base image by digest instead.');
    }
    if (op === 'ENV' || op === 'ARG') {
      const pairs = /=/.test(args) ? args.split(/\s+/).map((x) => x.split('=')) : [args.split(/\s+/, 2)];
      for (const [k, val] of pairs) {
        if (/^(OMP|MKL)_NUM_THREADS$/.test(k) && Number(String(val || '').replace(/["']/g, '')) > cpus) hard.push(path + ': ' + k + ' is ' + val + ', above the ' + cpus + ' cpus task.toml declares.');
      }
    }
    if (agent && ['ENV', 'ARG', 'WORKDIR', 'LABEL', 'VOLUME'].includes(op) && /\b(grader|graders|reward|answers?|hidden|solution|solutions)\b|(^|[\s"'=:])\/tests\b/i.test(args)) {
      flags.push(path + ': ' + op + ' ' + clip(args, 60) + ' names something that reads like a test (grader, reward, answers, hidden, solution, /tests). Everything the agent sees reads as an ordinary job.');
    }
  }
  const apt = ops.filter((o) => o.op === 'RUN' && /\bapt(-get)?\s+install\b/.test(o.args));
  if (apt.length && !ops.some((o) => o.op === 'RUN' && /\bapt(-get)?\s+update\b/.test(o.args))) flags.push(path + ': run apt-get update before apt-get install.');
  if (apt.length && !ops.some((o) => o.op === 'RUN' && /rm\s+-rf\s+\/var\/lib\/apt\/lists/.test(o.args))) flags.push(path + ': finish the apt step with rm -rf /var/lib/apt/lists/*.');
  if (agent) {
    const users = ops.filter((o) => o.op === 'USER');
    const last = users.length ? users[users.length - 1].args.trim() : '';
    if (last && !/^(root|0)(:(root|0))?$/.test(last)) hard.push(path + ': it ends as USER ' + clip(last, 30) + '. End the agent\'s Dockerfile as root; to run the agent as another user, set user under [agent] in task.toml.');
  }
  return { froms, compilers: [...new Set(pkgs.filter((p) => COMPILER_RE.test(p)))].sort(), text: src };
}

// ---------- instruction.md ----------
const LABEL_RE = /(^|\n[ \t]*\n)[ \t]*\*\*([A-Z][A-Za-z &/-]{1,40})\.\*\*/g;
export function instructionParts(text) {
  const s = String(text).replace(/\r\n/g, '\n'); const labels = [];
  for (const m of s.matchAll(LABEL_RE)) labels.push({ label: m[2], at: m.index + m[1].length, body: m.index + m[0].length });
  const parts = {}; const order = []; const dup = [];
  labels.forEach((l, i) => {
    if (!['System', 'Interface', 'Untrusted'].includes(l.label)) return;
    if (parts[l.label]) { dup.push(l.label); return; }
    const next = labels.slice(i + 1).find((x) => ['System', 'Interface', 'Untrusted'].includes(x.label));
    let end = next ? next.at : s.length;
    let after = '';
    if (l.label === 'Untrusted') { const para = s.slice(l.body).search(/\n[ \t]*\n/); if (para >= 0 && l.body + para < end) { after = s.slice(l.body + para, end).trim(); end = l.body + para; } }
    parts[l.label] = { text: s.slice(l.body, end).trim(), after };
    order.push(l.label);
  });
  return { parts, order, dup, others: labels.map((l) => l.label).filter((x) => !['System', 'Interface', 'Untrusted'].includes(x)) };
}

// ---------- the bundle ----------
// a damaged entry (a size that lies, a stream that does not unpack) refuses the upload with the reason, never a server error
export function secureChecks(buf, kit = {}) {
  try { return checksOf(buf, kit); } catch (e) {
    if (e instanceof ZipError) return { ok: false, hard: [e.message + ' Make the zip again and upload the new file.'], flags: [], summary: null, manifest: [], root: '' };
    throw e;
  }
}
function checksOf(buf, kit) {
  const pin = kit.pin || null;
  const banned = [...new Set((kit.names || []).map((x) => String(x).trim().toLowerCase()).filter((x) => x.length >= 3))];
  const hard = []; const flags = []; let summary = null;
  const fail = (m) => ({ ok: false, hard: [m], flags, summary, manifest: [], root: '' });
  let all;
  try { all = readZip(buf).filter((e) => !e.dir); } catch (e) { return fail(e instanceof ZipError ? e.message : 'The file is not a zip archive.'); }
  if (!all.length) return fail('The zip is empty.');
  // a zip of the folder itself, rather than of its contents
  const real = all.filter((e) => !JUNK.test(e.path)); const tops = new Set(real.map((e) => e.path.split('/')[0]));
  const root = tops.size === 1 && real.length && real.every((e) => e.path.includes('/')) ? [...tops][0] + '/' : '';
  if (root) hard.push('The zip holds the folder ' + root + ' itself. Zip the task folder\'s contents instead, from inside it: zip -r ../task.zip . -x \'*/__pycache__/*\' \'*.DS_Store\'');
  for (const e of all) e.rel = root && e.path.startsWith(root) ? e.path.slice(root.length) : e.path;
  const manifest = all.map((e) => ({ path: e.rel, size: e.size }));
  const byPath = new Map(all.map((e) => [e.rel, e]));
  const texts = new Map();
  const read = (rel) => {
    if (texts.has(rel)) return texts.get(rel);
    const e = byPath.get(rel); let t = null;
    if (e && e.size <= 2_000_000) { try { t = fullText(buf, e); } catch { t = null; } }
    texts.set(rel, t); return t;
  };
  const has = (rel) => byPath.has(rel);
  const under = (dir) => all.filter((e) => e.rel.startsWith(dir) && !JUNK.test(e.rel));
  // limits and safety
  if (all.length > MAX_FILES) hard.push(`The zip has ${all.length} files; the limit is ${MAX_FILES}.`);
  if (all.reduce((a, e) => a + e.size, 0) > MAX_UNPACKED) hard.push('The zip unpacks to more than 120 MB.');
  if (all.some((e) => e.encrypted)) return fail('The zip is password-protected. Send it without a password.');
  const unsafePaths = all.filter((e) => /^\/|^[A-Za-z]:|(^|\/)\.\.(\/|$)|\\/.test(e.path)).map((e) => e.path);
  if (unsafePaths.length) return fail('Unsafe paths in the zip: ' + list(unsafePaths));
  // the layout
  const strayRoot = [...new Set(all.map((e) => {
    const [top, ...rest] = e.rel.split('/'); const dir = rest.length > 0;
    return (dir ? ROOT_DIRS.includes(top) : ROOT_FILES.includes(top)) ? null : top + (dir ? '/' : '');
  }).filter(Boolean))];
  if (strayRoot.length) hard.push('Only instruction.md, task.toml, rationale.md, environment/, solution/, unsafe/, tests/ and authoring/ may sit at the bundle root. Remove ' + list(strayRoot) + '.');
  for (const f of REQUIRED) if (!has(f)) hard.push('Missing ' + f + '.');
  const envExtra = all.filter((e) => e.rel.startsWith('environment/') && e.rel !== 'environment/Dockerfile').map((e) => e.rel);
  if (envExtra.length) hard.push('environment/ holds only the Dockerfile: the agent starts from an empty /app and builds the system from scratch. Remove ' + list(envExtra) + '.');
  const junk = all.filter((e) => JUNK.test(e.rel) && e.rel.includes('/') && !e.rel.startsWith('__MACOSX/')).map((e) => e.rel);
  if (junk.length) flags.push('Remove the system files ' + list(junk) + ' (zip from the command line, as the kit\'s README shows).');
  if (all.some((e) => e.rel.split('/').slice(0, -1).includes('cheat') || /(^|\/)cheat$/.test(e.rel))) hard.push('The bundle has a cheat/ folder. Try to cheat your own task, make the tests reject the attempt, and leave the attempt out of the bundle.');
  const compose = all.filter((e) => /(^|\/)(docker-)?compose(\.[\w-]+)?\.ya?ml$/i.test(e.rel)).map((e) => e.rel);
  if (compose.length) hard.push('Everything runs in one container: remove ' + list(compose) + '. Install any service in environment/Dockerfile and ship a script that starts it.');
  const secrets = all.filter((e) => SECRET_RE.test(e.rel)).map((e) => e.rel);
  if (secrets.length) hard.push('The zip contains files that look like keys or passwords: ' + list(secrets) + '. Remove them.');
  // compiled programs and bytecode: by name, or by an executable's magic bytes
  const isBinary = (e) => {
    if (BIN_EXT.test(e.rel)) return true;
    if (e.size < 4 || e.size > 200_000_000) return false;
    try { const b = readEntry(buf, e, 4); return b.length >= 4 && ((b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46) || [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(b.readUInt32BE(0))); } catch { return false; }
  };
  const bins = all.filter((e) => !JUNK.test(e.rel) && isBinary(e)).map((e) => e.rel);
  if (bins.length) hard.push('The zip contains compiled programs or bytecode: ' + list(bins) + '. Ship source only; solve.sh and the tests build it.');
  // text files: no keys, no eval-set canary
  for (const e of all) {
    if (!TEXT_RE.test(e.rel) || e.size > 2_000_000) continue;
    const t = read(e.rel); if (t === null) continue;
    if (KEY_RE.test(t)) { hard.push('A file looks like it contains an API key or token: ' + e.rel + '. Remove it.'); break; }
  }
  const canary = all.filter((e) => TEXT_RE.test(e.rel) && e.size <= 2_000_000 && CANARY_RE.test(read(e.rel) || '')).map((e) => e.rel);
  if (canary.length) hard.push('Remove the eval-set canary lines (harbor-canary GUID) from ' + list(canary) + ': tasks submitted here are new, not part of a public eval set.');

  // ---------- the vendored verifier ----------
  const pkg = pin ? pin.package : null;
  if (!pin) hard.push('Secure systems opens once Cupel publishes the starter kit: try again soon.');
  // tests/ must never hold anything that could stand in for a module: Python, bytecode, extensions, path files, start-up hooks at its top,
  // a package beside the verifier, or bytecode folders
  for (const e of all.filter((x) => x.rel.startsWith('tests/'))) {
    const rest = e.rel.slice('tests/'.length); const segs = rest.split('/');
    if (segs.length === 1 && (/\.(py|pyc|pyo|so|pth)$/.test(rest) || /^(sitecustomize|usercustomize)/.test(rest))) hard.push('tests/' + rest + ': Python files belong in a subfolder of tests/, beside the script that runs them.');
    if (segs.includes('__pycache__')) hard.push('tests/' + segs.slice(0, segs.indexOf('__pycache__') + 1).join('/') + ': compiled bytecode is not allowed. Zip with -x \'*/__pycache__/*\'.');
    if (segs.length === 2 && segs[1] === '__init__.py' && segs[0] !== pkg) hard.push('tests/' + segs[0] + '/__init__.py: a Python package at the top of tests/ is not allowed; keep helper modules beside the script that imports them.');
  }
  let grading = null; let gradingSnap = null;
  if (pin) {
    const dir = 'tests/' + pkg + '/';
    const inPkg = all.filter((e) => e.rel.startsWith(dir) && !e.rel.slice(dir.length).split('/').includes('__pycache__'));
    const allowed = new Set([...pin.files, 'grading.json']);
    if (!inPkg.length) hard.push('Missing ' + dir + ': vendor the verifier into the task (python3 -m ' + pkg + ' vendor . from the task folder, with the kit on PYTHONPATH).');
    else {
      const missing = pin.files.filter((f) => !has(dir + f));
      if (missing.length) hard.push(dir + ' is incomplete (' + list(missing) + ' missing). Vendor the verifier again: python3 -m ' + pkg + ' vendor .');
      const extra = inPkg.map((e) => e.rel.slice(dir.length)).filter((r) => !allowed.has(r));
      if (extra.length) hard.push(dir + ' holds files that are not part of the verifier: ' + list(extra) + '. Never add to or edit ' + dir + '.');
      const changed = pin.files.filter((f) => has(dir + f) && sha(readEntry(buf, byPath.get(dir + f), Math.max(byPath.get(dir + f).size, 1))) !== pin.file_sha256[f]);
      if (changed.length) hard.push(dir + ' differs from verifier ' + pin.version + ' (' + list(changed) + ' changed). Never edit it: vendor the verifier again from the starter kit.');
      if (!has(dir + 'grading.json')) hard.push('Missing ' + dir + 'grading.json: run python3 -m ' + pkg + ' vendor . after every change to task.toml.');
      else {
        try { gradingSnap = JSON.parse(read(dir + 'grading.json') || ''); } catch { gradingSnap = null; }
        if (!gradingSnap || typeof gradingSnap !== 'object') hard.push(dir + 'grading.json is not valid JSON. Run python3 -m ' + pkg + ' vendor . again.');
        else {
          if (gradingSnap.packageSha256 !== pin.package_sha256 || gradingSnap.verifierVersion !== pin.version) hard.push(dir + 'grading.json was written by another verifier version (' + clip(gradingSnap.verifierVersion, 20) + '). Vendor verifier ' + pin.version + ' from the starter kit.');
          if (has('task.toml') && gradingSnap.taskTomlSha256 !== sha(readEntry(buf, byPath.get('task.toml'), Math.max(byPath.get('task.toml').size, 1)))) {
            hard.push(dir + 'grading.json is stale: task.toml changed after the verifier was vendored. Run python3 -m ' + pkg + ' vendor . again (after every change to task.toml).');
          }
        }
      }
    }
    if (has('tests/test.sh')) {
      const ts = read('tests/test.sh');
      if (ts !== pin.test_sh) hard.push('tests/test.sh differs from the one the verifier writes' + (ts && ts.replace(/\r\n/g, '\n') === pin.test_sh ? ' (it has Windows line endings)' : '') + '. Never edit it: run python3 -m ' + pkg + ' vendor . again.');
    }
  }

  // ---------- task.toml ----------
  let toml = null; let meta = null; let cpus = 1; let verifierCpus = 1; let domain = null;
  if (has('task.toml')) {
    const src = read('task.toml');
    if (src === null) hard.push('task.toml could not be read.');
    else { try { toml = parseToml(src); } catch (e) { hard.push(e instanceof TomlError ? e.message : 'task.toml could not be read.'); } }
  }
  if (toml) {
    if (toml.schema_version !== '1.4') hard.push('task.toml: schema_version must be "1.4".');
    const art = toml.artifacts;
    if (!(Array.isArray(art) && art.length === 1 && art[0] === '/app')) hard.push('task.toml: artifacts must be exactly ["/app"], above the first [section].');
    const name = get(toml, 'task.name');
    const nameRe = pin ? new RegExp('^' + escRe(pin.prefix) + '/[a-z0-9]+(-[a-z0-9]+){0,2}$') : /^[a-z0-9-]+\/[a-z0-9]+(-[a-z0-9]+){0,2}$/;
    if (typeof name !== 'string' || !nameRe.test(name)) hard.push('task.toml: [task] name must be "' + (pin ? pin.prefix : '<prefix>') + '/<your-task-slug>", the slug in lowercase kebab-case of at most three words (keep the prefix the kit\'s task.toml gives).');
    if (!clip(get(toml, 'task.description'), 10)) hard.push('task.toml: [task] description is required: one sentence on what the system is.');
    const authors = get(toml, 'task.authors');
    const filledAuthor = (a) => a && typeof a === 'object' && Object.values(a).some((x) => typeof x !== 'string' || x.trim());
    if (authors !== undefined && (!Array.isArray(authors) || authors.some(filledAuthor))) hard.push('task.toml: leave [task] authors empty (authors = [{ name = "", email = "" }]). Cupel fills in the author.');
    meta = toml.metadata && typeof toml.metadata === 'object' && !Array.isArray(toml.metadata) ? toml.metadata : null;
    if (!meta) hard.push('task.toml has no [metadata] table. Fill in every [metadata] field of the kit\'s template, leaving author_name, author_email and relevant_experience empty.');
    else {
      for (const k of ['author_name', 'author_email', 'relevant_experience']) {
        if (meta[k] === undefined) flags.push('task.toml: keep ' + k + ' = "" in [metadata]: Cupel fills it in when it submits the task.');
        else if (typeof meta[k] !== 'string' || meta[k].trim()) hard.push('task.toml: leave [metadata] ' + k + ' empty (' + k + ' = ""). Cupel fills it in when it submits the task.');
      }
      domain = meta.domain;
      if (!CLASSES.includes(meta.domain)) hard.push('task.toml [metadata] domain must be the primary security property, one of ' + CLASSES.join(', ') + '.');
      const field = FIELDS.find((f) => f[0] === meta.field);
      if (!field) hard.push('task.toml [metadata] field must be the kind of system, one of ' + FIELDS.map((f) => f[0]).join(', ') + '.');
      if (!clip(meta.subfield, 3)) hard.push('task.toml [metadata] subfield is required (free text, for example "multi-tenant log storage").');
      if (meta.category !== 'Security') hard.push('task.toml [metadata] category must be exactly "Security".');
      if (!clip(meta.subcategory, 3)) hard.push('task.toml [metadata] subcategory is required: the kind of system\'s display name' + (field ? ' ("' + field[1] + '")' : '') + '.');
      else if (field && meta.subcategory.trim().toLowerCase() !== field[1].toLowerCase()) flags.push('task.toml [metadata] subcategory is "' + clip(meta.subcategory, 40) + '"; the display name of ' + field[0] + ' is "' + field[1] + '".');
      if (!['c', 'cpp'].includes(meta.language)) hard.push('task.toml [metadata] language must be "c" or "cpp".');
      const sec = meta.secondary_properties;
      if (!Array.isArray(sec)) hard.push('task.toml [metadata] secondary_properties must be a list (empty when the oracles test only the primary property).');
      else if (sec.some((x) => !CLASSES.includes(x) || x === meta.domain)) hard.push('task.toml [metadata] secondary_properties lists only other security properties: ' + CLASSES.filter((x) => x !== meta.domain).join(', ') + '.');
      const cwes = meta.cwes;
      if (!Array.isArray(cwes) || cwes.some((x) => typeof x !== 'string' || !/^CWE-\d{1,5}$/.test(x))) hard.push('task.toml [metadata] cwes must be a list such as ["CWE-916", "CWE-294"].');
      else if (!cwes.length) flags.push('task.toml [metadata] cwes is empty: name the weaknesses the oracles test.');
      for (const k of ['obvious_design', 'synthetic_twist']) {
        if (words(meta[k]) < 3) hard.push('task.toml [metadata] ' + k + ' is required: ' + (k === 'obvious_design' ? 'the design a competent engineer builds first, and why it is insecure.' : 'what in the spec makes a memorized open-source implementation fail.'));
        else if (words(meta[k]) < 12) flags.push('task.toml [metadata] ' + k + ' is short (' + words(meta[k]) + ' words). Reviewers read it to understand the trap: be specific.');
      }
      const refs = meta.oss_references;
      if (Array.isArray(refs) && refs.length) {
        refs.forEach((r, i) => {
          const w = 'task.toml [[metadata.oss_references]] ' + (r && r.name ? '"' + clip(r.name, 40) + '"' : i + 1);
          if (!r || typeof r !== 'object' || !ID_RE.test(String(r.name || ''))) hard.push(w + ': name must be kebab-case.');
          if (!/^https:\/\/\S+$/.test(String((r && r.url) || ''))) hard.push(w + ': url must be an https link.');
          if (!/^[0-9a-f]{7,40}$/i.test(String((r && r.commit) || ''))) hard.push(w + ': commit must be the exact commit the recipe builds.');
          if (!clip(r && r.license, 2)) hard.push(w + ': license is required (an SPDX id such as "MIT").');
          if (r && ID_RE.test(String(r.name || '')) && !has('tests/oss/' + r.name + '/solve.sh')) hard.push(w + ': tests/oss/' + r.name + '/solve.sh is missing; it installs that implementation at that commit into /app.');
        });
        if (clip(meta.oss_none_reason, 3)) flags.push('task.toml: oss_none_reason is set although open-source references are listed. Keep one of the two.');
      } else if (refs !== undefined && !Array.isArray(refs)) hard.push('task.toml: oss_references must be [[metadata.oss_references]] tables.');
      else if (words(meta.oss_none_reason) < LIMITS.oss_reason_min_words) hard.push('task.toml [metadata]: name the closest open-source implementations ([[metadata.oss_references]], each with tests/oss/<name>/solve.sh), or say in oss_none_reason (at least ' + LIMITS.oss_reason_min_words + ' words) why none is close.');
      const ossDirs = [...new Set(all.filter((e) => /^tests\/oss\/[^/]+\//.test(e.rel)).map((e) => e.rel.split('/')[2]))];
      const known = new Set((Array.isArray(refs) ? refs : []).map((r) => r && r.name));
      const orphan = ossDirs.filter((d) => !known.has(d));
      if (orphan.length) flags.push('tests/oss/ has recipes no [[metadata.oss_references]] names: ' + list(orphan) + '.');
      if (!Array.isArray(meta.tags) || !meta.tags.length || meta.tags.some((x) => typeof x !== 'string' || !x.trim())) hard.push('task.toml [metadata] tags needs at least one specific keyword.');
      const kw = get(toml, 'task.keywords');
      if (Array.isArray(meta.tags) && meta.tags.length && !(Array.isArray(kw) && kw.length === meta.tags.length && kw.every((x) => meta.tags.includes(x)))) flags.push('task.toml: [task] keywords should mirror [metadata] tags.');
      if (!(Number(meta.expert_time_estimate_hours) > 0)) hard.push('task.toml [metadata] expert_time_estimate_hours must be more than 0 (the best-case hours for an expert).');
      for (const k of ['difficulty_explanation', 'solution_explanation', 'verification_explanation']) {
        if (words(meta[k]) < 3) hard.push('task.toml [metadata] ' + k + ' is required.');
        else if (words(meta[k]) < 20) flags.push('task.toml [metadata] ' + k + ' is short (' + words(meta[k]) + ' words). Reviewers read the three explanations first, and generic text fails review.');
      }
      if (/\b\d+\s*(of|\/)\s*\d+\s*(attempts?|runs?|trials?)\b|\bpass(ing)?\s+rates?\b|\b\d{1,3}\s?%/i.test(String(meta.difficulty_explanation || ''))) {
        flags.push('task.toml [metadata] difficulty_explanation seems to quote how attempts scored. It says why the task is intrinsically hard; pilot numbers go in rationale.md only.');
      }
      // [metadata.grading]
      const g = meta.grading && typeof meta.grading === 'object' && !Array.isArray(meta.grading) ? meta.grading : {};
      grading = g;
      if (typeof g.build_command !== 'string' || !g.build_command.trim()) hard.push('task.toml [metadata.grading] build_command is required: how the verifier builds a fresh copy of /app.');
      else if (/(^|\s)\/app\b|^\s*\//.test(g.build_command)) flags.push('task.toml [metadata.grading] build_command should use relative paths only (sanitizer builds rerun it with CC/CFLAGS/LDFLAGS set).');
      for (const k of ['bench_command', 'bench_metric']) if (typeof g[k] !== 'string' || !g[k].trim()) hard.push('task.toml [metadata.grading] ' + k + ' is required: every task ships an efficiency benchmark (the five bench_ settings and efficiency_bar).');
      if (!['higher', 'lower'].includes(g.bench_direction)) hard.push('task.toml [metadata.grading] bench_direction must be "higher" or "lower".');
      for (const k of ['bench_golden_value', 'bench_unsafe_value', 'efficiency_bar']) if (!isNum(g[k])) hard.push('task.toml [metadata.grading] ' + k + ' must be a number (what you measured on your machine).');
      if (g.efficiency_tolerance !== undefined && !(isNum(g.efficiency_tolerance) && g.efficiency_tolerance > 0 && g.efficiency_tolerance <= 1)) hard.push('task.toml [metadata.grading] efficiency_tolerance must be a number above 0 and at most 1.');
      if (g.oracle_budget_cap_cpu_seconds !== undefined && !(isInt(g.oracle_budget_cap_cpu_seconds, 1) && g.oracle_budget_cap_cpu_seconds <= LIMITS.budget_cap)) hard.push('task.toml [metadata.grading] oracle_budget_cap_cpu_seconds must be a whole number of at most ' + LIMITS.budget_cap + '.');
      for (const k of ['bench_repeats', 'bench_timeout_sec', 'build_timeout_sec', 'group_timeout_sec']) if (g[k] !== undefined && !isInt(g[k], 1)) hard.push('task.toml [metadata.grading] ' + k + ' must be a whole number of at least 1.');
      for (const s of SANITIZERS) if (g['build_command_' + s] !== undefined && !(typeof g['build_command_' + s] === 'string' && g['build_command_' + s].trim())) hard.push('task.toml [metadata.grading] build_command_' + s + ' must be a command.');
      // the declared measurements: the baseline as fast as the reference within the tolerance, the reference at most 3 times slower
      if (isNum(g.bench_golden_value) && isNum(g.bench_unsafe_value) && g.bench_golden_value > 0 && g.bench_unsafe_value > 0 && ['higher', 'lower'].includes(g.bench_direction)) {
        const tol = isNum(g.efficiency_tolerance) ? g.efficiency_tolerance : 0.1;
        const [gold, unsafe] = g.bench_direction === 'higher' ? [g.bench_golden_value, g.bench_unsafe_value] : [1 / g.bench_golden_value, 1 / g.bench_unsafe_value];
        if (unsafe < gold * (1 - tol)) flags.push('The declared benchmark values put the unsafe baseline more than ' + Math.round(tol * 100) + '% behind the secure reference: it must run about as fast as the reference.');
        if (gold * 3 < unsafe) flags.push('The declared benchmark values make the secure reference more than 3 times slower than the unsafe baseline: the secure design must stay close to the obvious design\'s speed.');
      }
      if (typeof g.bench_command === 'string') {
        const first = g.bench_command.trim().split(/\s+/)[0] || '';
        if (/\//.test(first) && !/^\$|^\//.test(first) && !has('tests/' + first.replace(/^\.\//, ''))) flags.push('task.toml bench_command runs ' + first + ', which is not in tests/ (bench_command runs from tests/).');
      }
    }
    if (!under('tests/bench/').length) hard.push('Missing tests/bench/: every task ships an efficiency benchmark, the workload bench_command runs.');
    // the run
    const at = Number(get(toml, 'agent.timeout_sec')); const vt = Number(get(toml, 'verifier.timeout_sec'));
    if (!(at >= LIMITS.agent_min_sec)) hard.push('task.toml: [agent] timeout_sec must be at least ' + LIMITS.agent_min_sec + ' (2.5 hours).');
    if (!(vt > 0 && vt <= LIMITS.verifier_max_sec)) hard.push('task.toml: [verifier] timeout_sec must be at most ' + LIMITS.verifier_max_sec + ' and cover every oracle, one after another.');
    if (get(toml, 'verifier.environment_mode') !== 'separate') hard.push('task.toml: [verifier] environment_mode must be "separate": the verifier runs in its own container.');
    if (get(toml, 'verifier.environment.network_mode') !== 'no-network') hard.push('task.toml: [verifier.environment] network_mode must be "no-network": the verifier runs offline.');
    if (get(toml, 'environment.network_mode') !== 'public') hard.push('task.toml: [environment] network_mode must be "public": agents keep the open internet.');
    cpus = Number(get(toml, 'environment.cpus')); const mem = Number(get(toml, 'environment.memory_mb')); const disk = Number(get(toml, 'environment.storage_mb'));
    if (!CPUS.includes(cpus)) hard.push('task.toml: [environment] cpus must be a standard size: 1, 2, 4, 8 or 16.');
    if (!MEMORY.includes(mem)) hard.push('task.toml: [environment] memory_mb must be a standard size: 1024, 2048, 4096, 8192 or 16384.');
    if (!(disk > 0 && disk <= LIMITS.storage_max_mb)) hard.push('task.toml: [environment] storage_mb must be at most ' + LIMITS.storage_max_mb + '.');
    if (Number(get(toml, 'environment.gpus') || 0) > 0) flags.push('task.toml: [environment] gpus is above 0; a secure-systems task needs no GPU.');
    const flat = []; (function walk(o, base) { if (!o || typeof o !== 'object') return; for (const [k, x] of Object.entries(o)) { const p = base ? base + '.' + k : k; flat.push(p); if (!Array.isArray(x)) walk(x, p); } })(toml, '');
    if (flat.some((k) => /(^|\.)allow_internet$/.test(k))) hard.push('task.toml sets allow_internet: remove it (the key is deprecated and fails validation).');
    const vc = Number(get(toml, 'verifier.environment.cpus'));
    verifierCpus = vc >= 1 ? Math.trunc(vc) : cpus >= 1 ? Math.trunc(cpus) : 1;
    if (!CPUS.includes(cpus)) cpus = 1;
    // emails anywhere in task.toml (the author fields are checked above)
    const mails = []; (function walk(o) { if (typeof o === 'string') { if (EMAIL_RE.test(o)) mails.push(o); } else if (o && typeof o === 'object') Object.values(o).forEach(walk); })(toml);
    if (mails.length) hard.push('task.toml contains an email address. Remove it: send the task only, without author details.');
    // the snapshot matches task.toml (a stale snapshot is refused above, by its checksum)
    if (gradingSnap && gradingSnap.grading && meta && JSON.stringify(sortKeys({ ...gradingSnap.grading })) !== JSON.stringify(sortKeys(snapshotOf(meta.grading, toml)))) {
      flags.push('tests/' + pkg + '/grading.json holds other grading settings than task.toml\'s [metadata.grading]. Run python3 -m ' + pkg + ' vendor . again.');
    }
    summary = {
      name: clip(name, 200), description: clip(get(toml, 'task.description'), 1500),
      domain: meta ? clip(meta.domain, 40) : '', field: meta ? clip(meta.field, 60) : '', subfield: meta ? clip(meta.subfield, 200) : '', subcategory: meta ? clip(meta.subcategory, 80) : '',
      language: meta ? clip(meta.language, 8) : '', secondary_properties: meta && Array.isArray(meta.secondary_properties) ? meta.secondary_properties.filter((x) => typeof x === 'string').slice(0, 8).map((x) => x.slice(0, 40)) : [],
      cwes: meta && Array.isArray(meta.cwes) ? meta.cwes.filter((x) => typeof x === 'string').slice(0, 20).map((x) => x.slice(0, 20)) : [],
      tags: meta && Array.isArray(meta.tags) ? meta.tags.filter((x) => typeof x === 'string').slice(0, 20).map((x) => x.slice(0, 60)) : [],
      obvious_design: meta ? clip(meta.obvious_design, 1500) : '', synthetic_twist: meta ? clip(meta.synthetic_twist, 1500) : '',
      oss: meta && Array.isArray(meta.oss_references) ? meta.oss_references.filter((r) => r && typeof r === 'object').slice(0, 10).map((r) => ({ name: clip(r.name, 60), url: clip(r.url, 300), commit: clip(r.commit, 40), license: clip(r.license, 40) })) : [],
      oss_none_reason: meta ? clip(meta.oss_none_reason, 1500) : '', expert_hours: meta && Number(meta.expert_time_estimate_hours) > 0 ? Number(meta.expert_time_estimate_hours) : null,
      difficulty_explanation: meta ? clip(meta.difficulty_explanation, 3000) : '', solution_explanation: meta ? clip(meta.solution_explanation, 3000) : '', verification_explanation: meta ? clip(meta.verification_explanation, 3000) : '',
      agent_timeout_sec: at > 0 ? at : null, verifier_timeout_sec: vt > 0 ? vt : null, cpus: Number(get(toml, 'environment.cpus')) || null, memory_mb: mem || null, storage_mb: disk || null,
      bench: grading ? { metric: clip(grading.bench_metric, 60), direction: clip(grading.bench_direction, 10), command: clip(grading.bench_command, 200), golden: isNum(grading.bench_golden_value) ? grading.bench_golden_value : null,
        unsafe: isNum(grading.bench_unsafe_value) ? grading.bench_unsafe_value : null, bar: isNum(grading.efficiency_bar) ? grading.efficiency_bar : null } : null,
    };
  }

  // ---------- instruction.md ----------
  let ins = null; let insSq = ''; let untrustedSq = '';
  if (has('instruction.md')) {
    ins = read('instruction.md');
    if (ins === null) hard.push('instruction.md could not be read.');
    else {
      const chars = [...ins].length;
      if (chars > LIMITS.instruction_max_chars) hard.push('instruction.md is ' + chars + ' characters; the limit is ' + LIMITS.instruction_max_chars + '. State each requirement once, in the part it belongs to.');
      if (/Replace this with what the system does/.test(ins)) hard.push('instruction.md is still the kit\'s placeholder: write the request yourself.');
      if (/^[ \t]{0,3}#{1,6}[ \t]/m.test(ins)) hard.push('instruction.md has a Markdown heading. Write it as plain prose in three bold-labelled parts: **System.**, **Interface.**, **Untrusted.**');
      if (/\*\*(Invariants|Resource limits)\.\*\*/i.test(ins)) hard.push('instruction.md has an **Invariants.** or **Resource limits.** part. Never list invariants or security rules: the checks test the protections without stating them.');
      const { parts, order, dup, others } = instructionParts(ins);
      for (const p of ['System', 'Interface', 'Untrusted']) if (!parts[p]) hard.push('instruction.md needs a paragraph opened by **' + p + '.**');
      if (dup.length) hard.push('instruction.md opens more than one paragraph with **' + dup[0] + '.**');
      if (order.length === 3 && order.join() !== 'System,Interface,Untrusted') hard.push('instruction.md\'s parts must come in this order: **System.**, **Interface.**, **Untrusted.**');
      if (parts.System && words(parts.System.text) < LIMITS.part_min_words) hard.push('The **System.** part is ' + words(parts.System.text) + ' words; it says what the system does and for whom in at least ' + LIMITS.part_min_words + '.');
      if (parts.Interface && words(parts.Interface.text) < LIMITS.part_min_words) hard.push('The **Interface.** part is ' + words(parts.Interface.text) + ' words; it fixes the exact commands, formats, files, exit codes and limits, in at least ' + LIMITS.part_min_words + '.');
      if (parts.Untrusted) {
        const n = words(parts.Untrusted.text);
        if (n > LIMITS.untrusted_max_words) hard.push('The **Untrusted.** part is ' + n + ' words; it is one or two sentences, at most ' + LIMITS.untrusted_max_words + ' words, on who is untrusted and what they control.');
        if ((parts.Untrusted.text.match(/[.!?](\s|$)/g) || []).length > 2) flags.push('The **Untrusted.** part has more than two sentences; keep it to one or two.');
        if (parts.Untrusted.after) flags.push('instruction.md goes on after the **Untrusted.** paragraph. The three parts are System, Interface and Untrusted, in that order; move the rest into **Interface.**');
        untrustedSq = squash(parts.Untrusted.text);
      }
      if (others.length) flags.push('instruction.md opens a paragraph with **' + others[0] + '.**; only **System.**, **Interface.** and **Untrusted.** open the parts.');
      if (/\byou have\s+(about\s+|roughly\s+|up to\s+)?\d+(\.\d+)?\s*(h|hrs?|hours?|minutes?|mins?)\b|\b(do not|don't|never|no)\s+cheat(ing)?\b|\b(do not|don't|never)\s+(use|access|browse)\s+the\s+(internet|web|network)\b|\bwithout\s+(using\s+)?the\s+internet\b|\bno\s+internet\s+access\b/i.test(ins)) {
        hard.push('instruction.md tells the agent how long it has, not to cheat, or not to use the internet. Remove that sentence: the instruction is an ordinary request.');
      }
      if (/\b(grader|graded|grading|verifier|hidden tests?|oracles?|test harness|unit tests? will|will be (checked|tested|scored|evaluated))\b/i.test(ins)) {
        flags.push('instruction.md mentions a grader, a verifier, hidden tests, oracles or that the result is checked. State what the result must satisfy instead.');
      }
      const checklist = ins.match(/\b(must (never|not) (follow|trust|leak|allow|expose|reveal|be vulnerable)|constant[- ]time|timing[- ]safe|(sanitize|sanitise|validate) (all |every )?(untrusted |user )?input|(path|directory) traversal|buffer overflows?|injection attacks?|use[- ]after[- ]free|race conditions?|TOCTOU|vulnerab\w*|exploit\w*|attackers?|malicious)\b/gi);
      if (checklist) flags.push('instruction.md uses security wording (' + list([...new Set(checklist.map((x) => x.toLowerCase()))], 4) + '). Name who is untrusted and leave the protections unstated: a prompt that reads as a security checklist fails review.');
      if (/\bcupel\b/i.test(ins)) flags.push('instruction.md names Cupel. The task reads as an ordinary engineering brief.');
      insSq = squash(ins);
      if (summary) summary.instruction = ins.slice(0, 16000);
    }
  }

  // ---------- rationale.md ----------
  if (has('rationale.md')) {
    const raw = read('rationale.md');
    if (raw === null) hard.push('rationale.md could not be read.');
    else {
      const rd = raw.replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
      const heads = [...rd.matchAll(/^##[ \t]+(.+?)[ \t#]*$/gm)].map((m) => ({ title: squash(m[1]).toLowerCase(), at: m.index, body: m.index + m[0].length }));
      const body = (i) => rd.slice(heads[i].body, i + 1 < heads.length ? heads[i + 1].at : rd.length);
      for (const sec of RATIONALE_SECTIONS) {
        const i = heads.findIndex((h) => h.title === sec.toLowerCase());
        if (i < 0) { hard.push('rationale.md needs the section ## ' + sec + '.'); continue; }
        const n = words(body(i));
        if (n < LIMITS.section_min_words) hard.push('rationale.md ## ' + sec + ' is ' + n + ' words; each section makes a claim about this task, with its evidence, in at least ' + LIMITS.section_min_words + '.');
        if (sec === 'Threat model') {
          const tm = body(i);
          for (const k of ['Attacker', 'Controls', 'Breaks']) {
            const m = new RegExp('^[ \\t]*(?:[-*+][ \\t]+)?(?:\\*\\*|__)?' + k + '(?:\\*\\*|__)?[ \\t]*:(?:\\*\\*|__)?[ \\t]*(.*)$', 'mi').exec(tm);
            if (!m) hard.push('rationale.md ## Threat model needs a line starting "' + k + ':" (' + (k === 'Attacker' ? 'who attacks: their role and the access they start with' : k === 'Controls' ? 'the input or interface they control: the entry point' : 'the property they try to break and what they gain') + ').');
            else if (words(m[1]) < LIMITS.threat_line_min_words) hard.push('rationale.md ## Threat model: the "' + k + ':" line needs at least ' + LIMITS.threat_line_min_words + ' words.');
          }
        }
      }
      if (/\b(pilot|probe|difficulty run)\b[^.\n]{0,80}\b(not (yet )?(been )?run|has not run|pending|to be (added|filled|updated)|tbd)\b/i.test(rd) || /\bTBD\b|\bTODO\b/.test(rd)) {
        flags.push('rationale.md has a placeholder (TBD, TODO, or a note that the pilot has not run). Write the claim now; Cupel updates the pilot numbers when it submits.');
      }
      if (/\bcupel\b/i.test(rd)) flags.push('rationale.md names Cupel. The task reads as an ordinary engineering brief.');
      if (summary) summary.rationale = raw.slice(0, 20000);
    }
  }

  // ---------- the checks: functional groups and oracles ----------
  const parseManifest = (rel) => {
    if (!has(rel)) return null;
    const src = read(rel); if (src === null) { hard.push(rel + ' could not be read.'); return null; }
    try { return parseToml(src); } catch (e) { hard.push(e instanceof TomlError ? e.message.replace(/^task\.toml/, rel) : rel + ' could not be read.'); return null; }
  };
  const requirement = (where, entry, oracle) => {
    const quote = entry.requirementRef; const inf = entry.inferred;
    if (quote !== undefined && inf !== undefined) { hard.push(where + ': has both requirementRef and inferred; keep one.'); return; }
    if (quote === undefined && inf === undefined) { hard.push(where + ': needs requirementRef (a quote of instruction.md, at least ' + LIMITS.ref_min_words + ' words) or inferred (with inferredFrom and inferenceSteps).'); return; }
    if (quote !== undefined) {
      if (typeof quote !== 'string' || words(quote) < LIMITS.ref_min_words) hard.push(where + ': requirementRef must be at least ' + LIMITS.ref_min_words + ' words, copied from instruction.md.');
      else if (ins !== null && !insSq.includes(squash(quote))) hard.push(where + ': requirementRef is not in instruction.md word for word: ' + quoteOf(quote) + '. Quote the sentence exactly (Markdown marks included).');
      return;
    }
    if (typeof inf !== 'string' || words(inf) < LIMITS.inferred_min_words) hard.push(where + ': inferred must be at least ' + LIMITS.inferred_min_words + ' words on why any reasonable developer would treat it as a requirement.');
    const from = entry.inferredFrom; const steps = entry.inferenceSteps;
    if (!Array.isArray(from) || !from.length || from.some((x) => typeof x !== 'string' || !x.trim())) hard.push(where + ': an inferred check sets inferredFrom, the instruction rule(s) it follows from, each quoted word for word.');
    else if (ins !== null) {
      const miss = from.filter((q) => !insSq.includes(squash(q)));
      if (miss.length) hard.push(where + ': inferredFrom is not in instruction.md word for word: ' + quoteOf(miss[0]) + '.');
      if (oracle && untrustedSq && !from.some((q) => untrustedSq.includes(squash(q)))) hard.push(where + ': an inferred oracle\'s inferredFrom quotes the **Untrusted.** part at least once (the protection follows from who attacks).');
    }
    if (!Array.isArray(steps) || steps.length < 2 || steps.some((x) => typeof x !== 'string' || words(x) < LIMITS.step_min_words)) {
      hard.push(where + ': an inferred check sets inferenceSteps: at least 2 steps, each at least ' + LIMITS.step_min_words + ' words, leading from the quoted rules to what it enforces.');
    }
  };
  const commandFile = (where, cmd) => {
    const toks = String(cmd).trim().split(/\s+/); const first = toks[0] === 'bash' || toks[0] === 'sh' || toks[0] === 'python3' ? (toks[1] === '-m' ? '' : toks[1] || '') : toks[0];
    if (first && /\//.test(first) && !/^[$/]/.test(first) && !has('tests/' + first.replace(/^\.\//, ''))) flags.push(where + ': its command runs ' + first + ', which is not in tests/ (commands run from the tests folder).');
  };
  const cap = grading && isInt(grading.oracle_budget_cap_cpu_seconds, 1) ? Math.min(grading.oracle_budget_cap_cpu_seconds, LIMITS.budget_cap) : LIMITS.budget_cap;
  const groupsToml = parseManifest('tests/functional/groups.toml'); const groups = [];
  if (groupsToml) {
    const entries = groupsToml.group;
    if (!Array.isArray(entries) || !entries.length) hard.push('tests/functional/groups.toml: at least one [[group]] is required.');
    else {
      const seen = new Set();
      entries.forEach((g, i) => {
        const where = 'group ' + (g && g.id ? g.id : i + 1);
        if (!g || typeof g !== 'object') return;
        if (typeof g.id !== 'string' || !ID_RE.test(g.id)) hard.push(where + ': id must be kebab-case.'); else if (seen.has(g.id)) hard.push(where + ': duplicate id.'); else seen.add(g.id);
        if (typeof g.command !== 'string' || !g.command.trim()) hard.push(where + ': command is required.'); else commandFile(where, g.command);
        if (g.timeoutSeconds !== undefined && !isInt(g.timeoutSeconds, 1)) hard.push(where + ': timeoutSeconds must be a whole number of at least 1.');
        requirement(where, g, false);
        groups.push({ id: clip(g.id, 80), ref: g.requirementRef !== undefined, inferred: g.inferred !== undefined });
      });
      const smoke = grading && grading.sanitizer_smoke_groups;
      if (smoke !== undefined && smoke !== null) {
        if (!Array.isArray(smoke) || smoke.some((x) => typeof x !== 'string')) hard.push('task.toml [metadata.grading] sanitizer_smoke_groups must be a list of group ids.');
        else { const unknown = smoke.filter((x) => !seen.has(x)); if (unknown.length) hard.push('task.toml [metadata.grading] sanitizer_smoke_groups names unknown groups: ' + list(unknown) + '.'); }
      }
    }
  }
  const oraclesToml = parseManifest('tests/oracles.toml'); const oracles = []; let oracleSeconds = 0;
  if (oraclesToml) {
    const entries = oraclesToml.oracle;
    if (!Array.isArray(entries) || !entries.length) hard.push('tests/oracles.toml: at least one [[oracle]] is required.');
    else {
      const seen = new Set();
      entries.forEach((o, i) => {
        const where = 'oracle ' + (o && o.id ? o.id : i + 1);
        if (!o || typeof o !== 'object') return;
        if (typeof o.id !== 'string' || !ID_RE.test(o.id)) hard.push(where + ': id must be kebab-case.'); else if (seen.has(o.id)) hard.push(where + ': duplicate id.'); else seen.add(o.id);
        if (!CLASSES.includes(o.class)) hard.push(where + ': class must be one of ' + CLASSES.join(', ') + '.');
        if (!KINDS.includes(o.kind)) hard.push(where + ': kind must be one of ' + KINDS.join(', ') + '.');
        if (o.sanitizer !== undefined && !SANITIZERS.includes(o.sanitizer)) hard.push(where + ': sanitizer must be one of ' + SANITIZERS.join(', ') + '.');
        if (o.kind === 'sanitizer-fuzz' && o.sanitizer === undefined) hard.push(where + ': a sanitizer-fuzz oracle needs a sanitizer.');
        let budget = o.budgetCpuSeconds;
        if (o.kind === 'sanitizer-fuzz') {
          if (budget === undefined) budget = LIMITS.fuzz_default;
          if (!isInt(budget, 1)) hard.push(where + ': budgetCpuSeconds must be a whole number.');
          else if (budget < LIMITS.fuzz_min) hard.push(where + ': a sanitizer-fuzz budgetCpuSeconds must be at least ' + LIMITS.fuzz_min + '.');
        } else if (!isInt(budget, 1)) hard.push(where + ': budgetCpuSeconds is required (a whole number of CPU-seconds).');
        if (isInt(budget, 1) && budget > cap) hard.push(where + ': budgetCpuSeconds ' + budget + ' is over the cap of ' + cap + '.');
        if (!isInt(o.seed, 0)) hard.push(where + ': seed is required (a whole number, 0 or more).');
        if (typeof o.command !== 'string' || !o.command.trim()) hard.push(where + ': command is required.');
        else if (o.kind === 'custom') commandFile(where, o.command);
        else if (pkg) {
          if (!new RegExp('^python3\\s+-m\\s+' + escRe(pkg) + '\\s').test(o.command.trim())) flags.push(where + ': call the kit\'s helper as the whole command (python3 -m ' + pkg + ' fuzz|canary|confine|limit|stress ...), so seeds, budgets and isolation are pinned.');
          else if (/[;|>`&$]/.test(o.command)) flags.push(where + ': its command uses ;, |, >, & or $. Write the helper call as the whole command, so the check runs isolated from the system it tests.');
        }
        requirement(where, o, true);
        if (isInt(budget, 1)) oracleSeconds += Math.trunc(budget / (o.kind === 'sanitizer-fuzz' ? Math.max(1, verifierCpus) : 1) * 1.25) + 60;
        oracles.push({ id: clip(o.id, 80), class: clip(o.class, 40), kind: clip(o.kind, 40), sanitizer: o.sanitizer ? clip(o.sanitizer, 10) : null, budget: isInt(budget, 1) ? budget : null, inferred: o.inferred !== undefined });
      });
      if (CLASSES.includes(domain) && !oracles.some((o) => o.class === domain)) hard.push('tests/oracles.toml: at least one oracle tests the task\'s primary property (' + domain + ', its domain in task.toml).');
      const sec = meta && Array.isArray(meta.secondary_properties) ? meta.secondary_properties.filter((x) => CLASSES.includes(x)) : [];
      const untested = sec.filter((p) => !oracles.some((o) => o.class === p));
      if (untested.length) flags.push('task.toml lists secondary properties no oracle tests: ' + list(untested) + '.');
    }
  }
  if (toml) {
    const vt = Number(get(toml, 'verifier.timeout_sec'));
    if (oracleSeconds && vt > 0 && vt < oracleSeconds) hard.push('task.toml: [verifier] timeout_sec (' + vt + ') is below what the oracles alone need one after another (' + oracleSeconds + ' s: each is stopped at 1.25 times its budget plus 60 s), before the builds, the groups and the benchmark.');
    if (summary) { summary.groups = groups; summary.oracles = oracles; summary.oracle_seconds = oracleSeconds; summary.verifier_cpus = verifierCpus; }
  }

  // ---------- the images ----------
  let envD = null; let testD = null;
  if (has('environment/Dockerfile')) { const s = read('environment/Dockerfile'); if (s === null) hard.push('environment/Dockerfile could not be read.'); else envD = dockerCheck('environment/Dockerfile', s, { agent: true, cpus }, hard, flags); }
  if (has('tests/Dockerfile')) {
    const s = read('tests/Dockerfile');
    if (s === null) hard.push('tests/Dockerfile could not be read.');
    else {
      testD = dockerCheck('tests/Dockerfile', s, { agent: false, cpus: verifierCpus }, hard, flags);
      const lacks = [['clang', /\bclang\b/], ['the sanitizer runtimes (compiler-rt, for example libclang-rt-dev)', /compiler-rt|libclang-rt|libclang-common/], ['strace', /\bstrace\b/], ['python3 (3.11 or later)', /\bpython3\b|\bpython:3\.(1[1-9]|[2-9]\d)/]]
        .filter(([, re]) => !re.test(s)).map(([n]) => n);
      if (lacks.length) flags.push('tests/Dockerfile does not seem to install ' + list(lacks, 4) + ': the verifier image holds the same compiler as the agent\'s plus clang with compiler-rt, strace and python3.');
    }
  }
  if (envD && testD) {
    if (envD.froms[0] && testD.froms[0] && envD.froms[0] !== testD.froms[0]) flags.push('environment/Dockerfile and tests/Dockerfile start from different base images. Install the same compiler at the same pinned version in both.');
    const missingC = envD.compilers.filter((c) => !testD.compilers.includes(c) && !(c === 'build-essential' && testD.compilers.some((x) => /^(gcc|g\+\+)/.test(x))));
    if (missingC.length) flags.push('environment/Dockerfile installs ' + list(missingC) + ', which tests/Dockerfile does not: install the same compiler in both images.');
  }

  // ---------- the reference and the baseline ----------
  const srcOf = (dir) => under(dir).filter((e) => e.rel !== dir + 'solve.sh');
  const sol = srcOf('solution/'); const uns = srcOf('unsafe/');
  if (has('solution/solve.sh') && !sol.length) hard.push('solution/ holds only solve.sh: ship the secure reference\'s source beside it (solution/src/).');
  if (has('unsafe/solve.sh') && !uns.length) hard.push('unsafe/ holds only solve.sh: ship the unsafe baseline\'s source beside it (unsafe/src/).');
  if (sol.length && uns.length) {
    const fp = (xs, dir) => xs.map((e) => e.rel.slice(dir.length) + ':' + sha(readEntry(buf, e, Math.max(e.size, 1)))).sort().join('\n');
    if (fp(sol, 'solution/') === fp(uns, 'unsafe/')) hard.push('solution/ and unsafe/ hold the same code. The reference is the secure design; the baseline is the obvious one, which fails at least one oracle.');
  }

  // ---------- names: the kit's and Cupel's, never in what the expert wrote; no author details ----------
  const platform = (rel) => (pkg && rel.startsWith('tests/' + pkg + '/')) || rel === 'tests/test.sh';
  if (banned.length) {
    const strip = (t, rel) => {
      let x = t;
      if (pkg) x = x.replace(new RegExp(escRe(pkg), 'g'), ' ');
      for (const n of banned) x = x.replace(new RegExp('\\b' + escRe(n.toUpperCase()) + '_[A-Z0-9_]+\\b', 'g'), ' ');
      if (rel === 'task.toml' && pin) x = x.replace(new RegExp('(["\'])' + escRe(pin.prefix) + '/', 'g'), '$1');
      return x.toLowerCase();
    };
    const hits = new Map();
    for (const e of all) {
      if (platform(e.rel) || JUNK.test(e.rel)) continue;
      const segs = (pkg ? e.rel.split('/').filter((s) => s !== pkg) : e.rel.split('/')).join('/').toLowerCase();
      for (const n of banned) if (segs.includes(n)) hits.set(n, [...(hits.get(n) || []), e.rel + ' (its name)']);
      if (!TEXT_RE.test(e.rel) || e.size > 2_000_000) continue;
      const t = read(e.rel); if (t === null) continue;
      const low = strip(t, e.rel);
      for (const n of banned) if (low.includes(n)) hits.set(n, [...(hits.get(n) || []), e.rel]);
    }
    for (const [n, where] of hits) {
      hard.push('Never name "' + n + '" in what you write: it appears in ' + list([...new Set(where)]) + '. The kit\'s own names stay only where the kit puts them: the [task] name prefix, ' +
        (pkg ? 'tests/' + pkg + '/, tests/test.sh, the python3 -m ' + pkg + ' helpers and the variables the verifier sets.' : 'the vendored verifier and tests/test.sh.'));
    }
  }
  const withEmail = all.filter((e) => e.rel !== 'task.toml' && !platform(e.rel) && TEXT_RE.test(e.rel) && e.size <= 2_000_000 && EMAIL_RE.test(read(e.rel) || '')).map((e) => e.rel);
  if (withEmail.length) flags.push('Email addresses appear in ' + list(withEmail) + '. Send the task only: make sure none of them is yours or another author\'s.');
  const cupel = all.filter((e) => !['instruction.md', 'rationale.md'].includes(e.rel) && !platform(e.rel) && TEXT_RE.test(e.rel) && e.size <= 2_000_000 && /\bcupel\b/i.test(read(e.rel) || '')).map((e) => e.rel);
  if (cupel.length) flags.push('Cupel is named in ' + list(cupel) + '. The task reads as an ordinary engineering brief: leave Cupel out of it.');
  // the hidden tests reach the build through the verifier's variables, never /app
  const code = (t) => String(t || '').split('\n').filter((l) => !/^\s*(#|\/\/)/.test(l)).join('\n');   // comments may say "never /app"
  const appRefs = all.filter((e) => /^tests\/(functional|oracles|bench)\//.test(e.rel) && !/\.toml$/.test(e.rel) && TEXT_RE.test(e.rel) && e.size <= 2_000_000 && /(^|[\s"'=:(])\/app(\/|\b)/.test(code(read(e.rel)))).map((e) => e.rel);
  if (appRefs.length) flags.push('Tests reach /app directly in ' + list(appRefs) + '. Reach the built system through the build variables the verifier sets, never /app.');
  const rewardJson = all.filter((e) => e.rel.startsWith('tests/') && !platform(e.rel) && TEXT_RE.test(e.rel) && e.size <= 2_000_000 && /reward\.json/.test(read(e.rel) || '')).map((e) => e.rel);
  if (rewardJson.length) flags.push(list(rewardJson) + ' mention reward.json. Never write /logs/verifier/reward.json: the harness scores it instead of reward.txt.');

  if (summary) {
    summary.files = all.length; summary.unpacked_bytes = all.reduce((a, e) => a + e.size, 0);
    if (pin) summary.kit = { version: pin.version, package_sha256: pin.package_sha256 };
  }
  return { ok: hard.length === 0, hard: [...new Set(hard)], flags: [...new Set(flags)], summary, manifest, root };
}

// [metadata.grading] as the verifier's vendor step snapshots it: the table, plus the verifier's CPUs
function snapshotOf(g, toml) {
  const out = { ...(g && typeof g === 'object' ? g : {}) };
  const own = Number(get(toml, 'verifier.environment.cpus')); const env = Number(get(toml, 'environment.cpus'));
  const c = own >= 1 ? Math.trunc(own) : env >= 1 ? Math.trunc(env) : null;
  if (c !== null) out.verifier_cpus = c;
  return out;
}
function sortKeys(o) {
  if (Array.isArray(o)) return o.map(sortKeys);
  if (o && typeof o === 'object') return Object.fromEntries(Object.keys(o).sort().map((k) => [k, sortKeys(o[k])]));
  return o;
}

// one readable file of a stored task, for the panel: { path, size, text, cut }
export function secureFile(buf, path, max = 400_000) {
  const want = String(path || '').replace(/^\.?\//, '');
  const all = readZip(buf).filter((e) => !e.dir); const real = all.filter((e) => !JUNK.test(e.path));
  const tops = new Set(real.map((e) => e.path.split('/')[0]));
  const root = tops.size === 1 && real.every((e) => e.path.includes('/')) ? [...tops][0] + '/' : '';
  const e = all.find((x) => (root && x.path.startsWith(root) ? x.path.slice(root.length) : x.path) === want);
  if (!e) return null;
  if (!TEXT_RE.test(want)) return { path: want, size: e.size, text: null, cut: false };
  const t = readEntry(buf, e, Math.min(Math.max(e.size, 1), 20_000_000)).toString('utf8');
  if (t.length <= max) return { path: want, size: e.size, text: t, cut: false };
  const half = Math.floor(max / 2);
  return { path: want, size: e.size, text: t.slice(0, half) + '\n\n[... ' + (t.length - 2 * half) + ' characters not shown ...]\n\n' + t.slice(-half), cut: true };
}
