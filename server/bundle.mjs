// Cupel 2.9: frontier-task bundles. An expert uploads one zip in the agent-task (Harbor) layout:
//   instruction.md        what the agent is told
//   task.toml             the task's settings and explanations (difficulty, solution, verification), timeouts and isolation
//   environment/          the agent's container: Dockerfile and the public files (contract, examples, data)
//   tests/                the verifier: test.sh (writes /logs/verifier/reward.txt, 1 or 0), its own Dockerfile, the hidden case bank
//   solution/             the reference solution: solve.sh puts the artifact where the verifier expects it
//   README.md             what the task is, why it is hard, the case inventory
//   authoring/            evidence: validation, oracle and no-op runs, independent audits, agent trials, and the tools that built the bank
// bundleChecks(buf) reads the zip without unpacking it to disk or running anything in it, and returns
//   { ok, hard: [...] (refused until fixed), flags: [...] (shown to the author and to Cupel), meta, manifest, root }.
// readBundleText(buf) gives the reviewing model the readable files, most important first, within a size budget.

import { readZip, readEntry, ZipError } from './tasks.mjs';

export const MAX_BUNDLE_BYTES = 4 * 1024 * 1024;
export const MAX_FILES = 1500;
export const MAX_UNPACKED = 120 * 1024 * 1024;
export const SECRET_RE = /(^|\/)(\.env(\.[\w-]+)?|id_rsa|id_ed25519|id_dsa|credentials\.json|service[-_]account.*\.json|.*\.pem|.*\.p12|.*\.pfx|\.netrc|\.npmrc|\.pypirc)$/i;
export const KEY_RE = /\b(sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{32,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|xox[baprs]-[A-Za-z0-9-]{20,}|AIza[0-9A-Za-z_-]{35}|re_[A-Za-z0-9]{20,})\b/;
export const EXEC_EXT = /\.(exe|dll|so|dylib|bat|cmd|msi|apk|jar|com|scr|app|bin|elf)$/i;
const JUNK_RE = /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$|desktop\.ini$|\.git\/|__pycache__\/|\.pyc$)/;
export const TEXT_RE = /\.(md|txt|toml|py|sh|json|jsonl|csv|tsv|yaml|yml|cfg|ini|c|h|cc|cpp|hpp|rs|go|js|mjs|ts|java|kt|jl|r|m|tex|v|sv|vhd|vhdl|sql|lean|smt2|dockerfile)$|(^|\/)Dockerfile$/i;
export const REQUIRED = ['instruction.md', 'task.toml', 'README.md', 'environment/Dockerfile', 'tests/test.sh', 'solution/solve.sh'];

// ---------- a small TOML reader: the parts task.toml uses (tables, strings of all four kinds, numbers, booleans, arrays, inline tables) ----------
export class TomlError extends Error {}
export function parseToml(src) {
  const s = String(src).replace(/\r\n/g, '\n'); let i = 0; let line = 1;
  const root = {}; let cur = root; const defined = new Set();
  const err = (m) => { throw new TomlError('task.toml line ' + line + ': ' + m); };
  const peek = () => s[i];
  const eat = () => { const c = s[i++]; if (c === '\n') line++; return c; };
  const ws = () => { while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++; };
  const wsnl = () => { for (;;) { ws(); if (s[i] === '#') { while (i < s.length && s[i] !== '\n') i++; } if (s[i] === '\n') { eat(); continue; } break; } };
  const bare = () => { const m = /^[A-Za-z0-9_-]+/.exec(s.slice(i)); if (!m) err('expected a key'); i += m[0].length; return m[0]; };
  const key = () => { ws(); const parts = []; for (;;) { ws(); parts.push(s[i] === '"' || s[i] === "'" ? str() : bare()); ws(); if (s[i] === '.') { i++; continue; } break; } return parts; };
  const esc = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };
  function str() {
    if (s.startsWith('"""', i)) {
      i += 3; if (s[i] === '\n') eat(); let out = '';
      for (;;) {
        if (i >= s.length) err('unterminated string');
        if (s.startsWith('"""', i) && !s.startsWith('""""', i)) { i += 3; return out; }
        const c = eat();
        if (c === '\\') {
          if (s[i] === '\n' || s[i] === ' ' || s[i] === '\t') { while (i < s.length && /\s/.test(s[i])) eat(); continue; }
          const e = eat(); if (e === 'u' || e === 'U') { const n = e === 'u' ? 4 : 8; out += String.fromCodePoint(parseInt(s.slice(i, i + n), 16)); i += n; } else if (esc[e] !== undefined) out += esc[e]; else err('bad escape');
        } else out += c;
      }
    }
    if (s.startsWith("'''", i)) { i += 3; if (s[i] === '\n') eat(); const end = s.indexOf("'''", i); if (end < 0) err('unterminated string'); const out = s.slice(i, end); for (const c of out) if (c === '\n') line++; i = end + 3; return out; }
    if (s[i] === "'") { i++; const end = s.indexOf("'", i); if (end < 0 || s.slice(i, end).includes('\n')) err('unterminated string'); const out = s.slice(i, end); i = end + 1; return out; }
    if (s[i] !== '"') err('expected a string');
    i++; let out = '';
    for (;;) {
      if (i >= s.length || s[i] === '\n') err('unterminated string');
      const c = s[i++];
      if (c === '"') return out;
      if (c === '\\') { const e = s[i++]; if (e === 'u' || e === 'U') { const n = e === 'u' ? 4 : 8; out += String.fromCodePoint(parseInt(s.slice(i, i + n), 16)); i += n; } else if (esc[e] !== undefined) out += esc[e]; else err('bad escape'); } else out += c;
    }
  }
  function value() {
    ws(); const c = s[i];
    if (c === '"' || c === "'") return str();
    if (c === '[') {
      i++; const arr = [];
      for (;;) { wsnl(); if (s[i] === ']') { i++; return arr; } arr.push(value()); wsnl(); if (s[i] === ',') { i++; continue; } wsnl(); if (s[i] === ']') { i++; return arr; } err('expected , or ] in an array'); }
    }
    if (c === '{') {
      i++; const obj = {}; ws(); if (s[i] === '}') { i++; return obj; }
      for (;;) { const k = key(); ws(); if (s[i] !== '=') err('expected ='); i++; setPath(obj, k, value()); ws(); if (s[i] === ',') { i++; continue; } if (s[i] === '}') { i++; return obj; } err('expected , or } in an inline table'); }
    }
    const m = /^(true|false|[-+]?(?:inf|nan)|[-+]?0x[0-9A-Fa-f_]+|[-+]?[0-9_]+(?:\.[0-9_]+)?(?:[eE][-+]?[0-9_]+)?|\d{4}-\d{2}-\d{2}(?:[T ][0-9:.]+(?:Z|[-+]\d{2}:\d{2})?)?)/.exec(s.slice(i));
    if (!m) err('unreadable value');
    i += m[0].length; const t = m[0];
    if (t === 'true') return true; if (t === 'false') return false;
    if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t;
    return Number(t.replace(/_/g, ''));
  }
  function setPath(obj, parts, v) {
    let o = obj; for (const p of parts.slice(0, -1)) { if (o[p] === undefined) o[p] = {}; if (typeof o[p] !== 'object' || Array.isArray(o[p])) err('key ' + p + ' is not a table'); o = o[p]; }
    const last = parts[parts.length - 1]; if (Object.prototype.hasOwnProperty.call(o, last)) err('duplicate key ' + last); o[last] = v;
  }
  for (;;) {
    wsnl(); if (i >= s.length) break;
    if (s[i] === '[') {
      const arrTable = s[i + 1] === '['; i += arrTable ? 2 : 1; const k = key(); ws();
      if (s[i] !== ']' || (arrTable && s[i + 1] !== ']')) err('expected ]'); i += arrTable ? 2 : 1;
      let o = root; for (const p of k.slice(0, -1)) { if (o[p] === undefined) o[p] = {}; o = Array.isArray(o[p]) ? o[p][o[p].length - 1] : o[p]; }
      const last = k[k.length - 1];
      if (arrTable) { if (o[last] === undefined) o[last] = []; if (!Array.isArray(o[last])) err('not an array of tables'); const t = {}; o[last].push(t); cur = t; }
      else {
        const name = k.join('.'); if (defined.has(name)) err('table [' + name + '] is defined twice'); defined.add(name);
        if (o[last] === undefined) o[last] = {}; else if (typeof o[last] !== 'object' || Array.isArray(o[last])) err('table ' + last + ' is not a table'); cur = o[last];
      }
    } else { const k = key(); ws(); if (s[i] !== '=') err('expected ='); i++; setPath(cur, k, value()); }
    ws(); if (s[i] === '#') { while (i < s.length && s[i] !== '\n') i++; }
    if (i < s.length && s[i] !== '\n') err('unexpected text after a value');
  }
  return root;
}

// ---------- reading the zip (2.9.6: shared with the Task intake checks, server/intake.mjs) ----------
export function layout(buf) {
  const entries = readZip(buf).filter((e) => !e.dir && !JUNK_RE.test(e.path));
  // a zip of the task folder itself: strip that one top folder
  const tops = new Set(entries.map((e) => e.path.split('/')[0]));
  const root = tops.size === 1 && entries.every((e) => e.path.includes('/')) && !entries.some((e) => e.path === [...tops][0]) ? [...tops][0] + '/' : '';
  for (const e of entries) e.rel = root && e.path.startsWith(root) ? e.path.slice(root.length) : e.path;
  return { entries, root };
}
export const textOf = (buf, e, max = 400_000) => readEntry(buf, e, max).toString('utf8');
export const get = (o, path) => path.split('.').reduce((a, k) => (a && typeof a === 'object' ? a[k] : undefined), o);

export function bundleChecks(buf) {
  const hard = []; const flags = []; let meta = null;
  let entries; let root = '';
  try { ({ entries, root } = layout(buf)); } catch (e) { return { ok: false, hard: [e instanceof ZipError ? e.message : 'The file is not a zip archive.'], flags, meta, manifest: [], root }; }
  if (!entries.length) return { ok: false, hard: ['The zip is empty.'], flags, meta, manifest: [], root };
  const manifest = entries.map((e) => ({ path: e.rel, size: e.size }));
  const byPath = new Map(entries.map((e) => [e.rel, e]));
  if (entries.length > MAX_FILES) hard.push(`The bundle has ${entries.length} files; the limit is ${MAX_FILES}.`);
  if (entries.reduce((a, e) => a + e.size, 0) > MAX_UNPACKED) hard.push('The bundle unpacks to more than 120 MB.');
  if (entries.some((e) => e.encrypted)) hard.push('The zip is password-protected. Upload it without a password.');
  const unsafe = entries.filter((e) => /^\/|^[A-Za-z]:|(^|\/)\.\.(\/|$)|\\/.test(e.path)).map((e) => e.path);
  if (unsafe.length) hard.push('Unsafe paths in the zip: ' + unsafe.slice(0, 5).join(', '));
  const secrets = entries.filter((e) => SECRET_RE.test(e.rel)).map((e) => e.rel);
  if (secrets.length) hard.push('The zip contains files that look like keys or passwords: ' + secrets.slice(0, 5).join(', ') + '. Remove them.');
  const exe = entries.filter((e) => EXEC_EXT.test(e.rel)).map((e) => e.rel);
  if (exe.length) hard.push('The zip contains compiled programs, which Cupel does not accept: ' + exe.slice(0, 5).join(', ') + '. Build them in the Dockerfile from source instead.');
  for (const f of REQUIRED) if (!byPath.has(f)) hard.push('Missing ' + f + '.');
  // keys pasted into text files
  for (const e of entries) {
    if (!TEXT_RE.test(e.rel) || e.size > 2_000_000) continue;
    let t = ''; try { t = textOf(buf, e, 2_000_000); } catch { continue; }
    if (KEY_RE.test(t)) { hard.push('A file looks like it contains an API key or token: ' + e.rel + '. Remove it.'); break; }
  }
  // task.toml
  let toml = null;
  if (byPath.has('task.toml')) {
    try { toml = parseToml(textOf(buf, byPath.get('task.toml'))); } catch (e) { hard.push(e instanceof TomlError ? e.message : 'task.toml could not be read.'); }
  }
  let instruction = '';
  if (byPath.has('instruction.md')) {
    try { instruction = textOf(buf, byPath.get('instruction.md'), 200_000); } catch { hard.push('instruction.md could not be read.'); }
    if (instruction && (instruction.trim().length < 200 || instruction.length > 20000)) hard.push('instruction.md must be 200 to 20,000 characters (it is ' + instruction.trim().length + ').');
  }
  if (toml) {
    const need = (path, what, min = 1) => { const v = get(toml, path); if (typeof v !== 'string' || v.trim().length < min) hard.push(`task.toml: ${path} is missing${min > 1 ? ' or shorter than ' + min + ' characters' : ''} (${what}).`); return typeof v === 'string' ? v.trim() : ''; };
    need('task.name', 'the task\'s name');
    need('task.description', 'one or two sentences on what the task asks', 40);
    const diff = need('metadata.difficulty_explanation', 'who does this work in practice and why it is hard', 300);
    const sol = need('metadata.solution_explanation', 'how the reference solution works and how the case bank was built', 300);
    const ver = need('metadata.verification_explanation', 'how the verifier decides, what it protects, its limits', 300);
    const hours = Number(get(toml, 'metadata.expert_time_estimate_hours'));
    if (!(hours > 0)) hard.push('task.toml: metadata.expert_time_estimate_hours must be a number of hours.');
    else if (hours < 4) flags.push('The expert time estimate is under 4 hours. Frontier tasks usually take a specialist a day or more.');
    const vt = Number(get(toml, 'verifier.timeout_sec')); const at = Number(get(toml, 'agent.timeout_sec'));
    if (!(vt > 0)) hard.push('task.toml: verifier.timeout_sec is required.');
    if (!(at > 0)) hard.push('task.toml: agent.timeout_sec is required.');
    const vmode = get(toml, 'verifier.environment_mode');
    const vnet = get(toml, 'verifier.environment.network_mode');
    if (vmode !== 'separate') flags.push('The verifier does not run in a separate environment (verifier.environment_mode = "separate"), so the hidden cases share a container with the agent.');
    else if (!byPath.has('tests/Dockerfile')) hard.push('verifier.environment_mode is "separate" but tests/Dockerfile is missing.');
    if (vmode === 'separate' && vnet !== 'no-network') flags.push('The verifier\'s environment is not set to network_mode = "no-network".');
    const artifacts = get(toml, 'artifacts');
    if (!Array.isArray(artifacts) || !artifacts.length) flags.push('task.toml lists no artifacts (the files the verifier collects from the agent).');
    meta = {
      schema_version: get(toml, 'schema_version') || null,
      name: String(get(toml, 'task.name') || '').slice(0, 200), description: String(get(toml, 'task.description') || '').slice(0, 1500),
      category: String(get(toml, 'metadata.category') || '').slice(0, 120), subcategory: String(get(toml, 'metadata.subcategory') || '').slice(0, 120),
      field: String(get(toml, 'metadata.field') || '').slice(0, 120), subfield: String(get(toml, 'metadata.subfield') || '').slice(0, 200),
      keywords: (Array.isArray(get(toml, 'task.keywords')) ? get(toml, 'task.keywords') : []).filter((x) => typeof x === 'string').slice(0, 12).map((x) => x.slice(0, 60)),
      expert_hours: hours > 0 ? hours : null, agent_timeout_sec: at > 0 ? at : null, verifier_timeout_sec: vt > 0 ? vt : null,
      verifier_separate: vmode === 'separate', verifier_network: typeof vnet === 'string' ? vnet : null, agent_network: String(get(toml, 'environment.network_mode') || '') || null,
      cpus: Number(get(toml, 'environment.cpus')) || null, memory_mb: Number(get(toml, 'environment.memory_mb')) || null, gpus: Number(get(toml, 'environment.gpus')) || 0,
      artifacts: Array.isArray(artifacts) ? artifacts.filter((x) => typeof x === 'string').slice(0, 10) : [],
      difficulty_explanation: diff.slice(0, 4000), solution_explanation: sol.slice(0, 4000), verification_explanation: ver.slice(0, 4000),
    };
  }
  if (meta) meta.instruction = instruction.slice(0, 8000);
  // the verifier writes the reward
  if (byPath.has('tests/test.sh')) {
    let t = ''; try { t = textOf(buf, byPath.get('tests/test.sh'), 200_000); } catch { /* reported below */ }
    const verifierText = t + '\n' + entries.filter((e) => /^tests\/.*\.(py|sh)$/.test(e.rel) && e.size < 500_000).map((e) => { try { return textOf(buf, e); } catch { return ''; } }).join('\n');
    if (!/reward\.(txt|json)/.test(verifierText)) hard.push('The verifier must write its result to /logs/verifier/reward.txt (1 for pass, 0 for fail); tests/ never mentions reward.txt.');
  }
  // what the agent can see must not hold the answers
  const envFiles = entries.filter((e) => e.rel.startsWith('environment/'));
  const leaky = envFiles.filter((e) => /(golden|answer|solution|expected|hidden|cases?_bank|reference)[^/]*$/i.test(e.rel) && !/examples?\//i.test(e.rel)).map((e) => e.rel);
  if (leaky.length) flags.push('Files the agent can see have names that suggest answers: ' + leaky.slice(0, 5).join(', ') + '. Keep hidden cases and answers in tests/ only.');
  if (byPath.has('environment/Dockerfile')) {
    let d = ''; try { d = textOf(buf, byPath.get('environment/Dockerfile')); } catch { /* ignore */ }
    if (/^\s*(COPY|ADD)\b[^\n]*\b(tests|solution)\b/im.test(d)) hard.push('environment/Dockerfile copies tests/ or solution/ into the agent\'s container. The agent must never see them.');
    if (/^\s*FROM\s+\S+:latest\b|^\s*FROM\s+[^\s:@]+\s*$/im.test(d)) flags.push('environment/Dockerfile uses an unpinned base image. Pin a version (for example python:3.12.14-slim).');
  }
  if (!entries.some((e) => e.rel.startsWith('authoring/'))) flags.push('No authoring/ folder: include the validation evidence (oracle and no-op runs, independent checks, agent trials) and the tools that built the case bank.');
  if (!entries.some((e) => /^authoring\/.*(valid|evidence|trial|audit)/i.test(e.rel))) flags.push('No validation or agent-trial evidence found under authoring/.');
  if (!entries.some((e) => /^environment\/.*examples?\//i.test(e.rel))) flags.push('No worked examples in environment/: give the agent a few solved cases.');
  if (byPath.has('README.md')) {
    let r = ''; try { r = textOf(buf, byPath.get('README.md')); } catch { /* ignore */ }
    if (r.length < 1500) flags.push('README.md is short. Explain the real-world practice behind the task, why it is hard and the case inventory.');
  }
  return { ok: hard.length === 0, hard: [...new Set(hard)], flags, meta, manifest, root };
}

// the readable files for the reviewing model, most important first, within a character budget
// HIDDEN_RE: the parts of a bundle the agent never sees and that hold the answers (the case bank and verifier, the reference solution, the
// authoring evidence). visibleOnly (2.9.2) leaves them out entirely, for a reviewer outside Anthropic: not their text, not their names;
// only how many files were held back from each folder.
export const HIDDEN_RE = /^(tests|solution|authoring)(\/|$)/;
export function readBundleText(buf, budget = 260_000, { visibleOnly = false } = {}) {
  const all = layout(buf).entries;
  const entries = visibleOnly ? all.filter((e) => !HIDDEN_RE.test(e.rel)) : all;
  const withheld = {};
  if (visibleOnly) for (const e of all) { const m = HIDDEN_RE.exec(e.rel); if (m) withheld[m[1]] = (withheld[m[1]] || 0) + 1; }
  const rank = (p) => (p === 'instruction.md' ? 0 : p === 'task.toml' ? 1 : p === 'README.md' ? 2 : /^environment\/Dockerfile$/.test(p) ? 3 : /^environment\/.*\.md$/i.test(p) ? 4
    : /^tests\/(test\.sh|Dockerfile)$/.test(p) ? 5 : /^tests\/.*\.(py|sh)$/.test(p) ? 6 : /^solution\/solve\.sh$/.test(p) ? 7 : /^authoring\/.*\.md$/i.test(p) ? 8
    : /^environment\/.*examples?\//i.test(p) ? 9 : /^solution\//.test(p) ? 10 : /^tests\//.test(p) ? 12 : /^authoring\/tools\//.test(p) ? 13 : 11);
  const files = entries.filter((e) => TEXT_RE.test(e.rel)).sort((a, b) => rank(a.rel) - rank(b.rel) || a.size - b.size);
  const out = []; let used = 0; const skipped = [];
  for (const e of files) {
    const cap = rank(e.rel) <= 7 ? 60_000 : 12_000;
    if (used >= budget) { skipped.push(e.rel); continue; }
    let t = ''; try { t = textOf(buf, e, Math.min(cap, budget - used) + 1); } catch { skipped.push(e.rel); continue; }
    const cut = t.length > Math.min(cap, budget - used);
    t = t.slice(0, Math.min(cap, budget - used));
    out.push({ path: e.rel, size: e.size, text: t, cut }); used += t.length;
  }
  const rest = entries.filter((e) => !TEXT_RE.test(e.rel)).map((e) => e.rel);
  return { files: out, skipped: [...skipped, ...rest], manifest: entries.map((e) => ({ path: e.rel, size: e.size })), withheld };
}
