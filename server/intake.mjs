// Cupel 2.9.6: Task intake. Contributors send a finished agent task in the Harbor layout, the task only: no author details and no
// metadata (Cupel owns an accepted task, adds those itself and submits it under its own name). intakeChecks(buf, rule) reads the zip
// without unpacking it to disk or running anything in it, and returns
//   { ok, hard: [...] (refused until fixed), flags: [...] (shown to the contributor and to Cupel), summary, probe, manifest, root }.
// The task must carry its difficulty probe, authoring/difficulty_probe.json. Under the default rule it shows GPT-6.3 Astra at xhigh
// effort, with at least 4 hours per trial, solving the task in at most 3 of at least 8 trials that ran to a result:
//   { "model": "gpt-6.3-astra", "effort": "xhigh", "budget_minutes": 240, "harness": "...", "run_date": "YYYY-MM-DD",
//     "trials": [ { "outcome": "fail", "minutes": 240, "log": "authoring/probe/trial-1.log" }, ... ] }
// The database checks the probe's figures again (app.intake_probe_ok); Cupel verifies the difficulty before it accepts and pays.

import { layout, textOf, get, parseToml, TomlError, MAX_BUNDLE_BYTES, MAX_FILES, MAX_UNPACKED, SECRET_RE, KEY_RE, EXEC_EXT, TEXT_RE } from './bundle.mjs';
import { ZipError } from './tasks.mjs';

export const MAX_INTAKE_BYTES = MAX_BUNDLE_BYTES;   // 4 MB, as for frontier bundles: keep large data out, or build it in the Dockerfile
export const PROBE_PATH = 'authoring/difficulty_probe.json';
export const DEFAULT_RULE = { model: 'gpt-6.3-astra', effort: 'xhigh', trials: 8, max_passes: 3, budget_minutes: 240 };
export const INTAKE_REQUIRED = ['instruction.md', 'task.toml', 'environment/Dockerfile', 'tests/test.sh', 'solution/solve.sh', PROBE_PATH];
// keys that name or reach a person, anywhere in task.toml
const AUTHOR_KEY = /^(authors?|author[_-][a-z_-]+|maintainers?|contributors?|creators?|owners?|contacts?|e-?mails?|organi[sz]ations?|affiliations?|institutions?)$/i;
export const LOG_RE = /\.(log|out|err)$/i;   // probe logs: read like text, scanned for keys like text
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;
const clip = (s, n) => (typeof s === 'string' || typeof s === 'number' ? String(s).trim().slice(0, n) : '');
export const normModel = (m) => String(m == null ? '' : m).trim().toLowerCase().replace(/^openai\//, '');
const hours = (min) => (min % 60 === 0 ? min / 60 + ' hours' : min + ' minutes');

// dotted paths of author keys in a parsed TOML document
export function authorKeys(o, base = '', out = []) {
  if (Array.isArray(o)) { o.forEach((x, i) => authorKeys(x, base + '[' + i + ']', out)); return out; }
  if (!o || typeof o !== 'object') return out;
  for (const [k, val] of Object.entries(o)) {
    const p = base ? base + '.' + k : k;
    if (AUTHOR_KEY.test(k)) out.push(p); else authorKeys(val, p, out);
  }
  return out;
}
function emailsIn(o, out = []) {
  if (typeof o === 'string') { const m = EMAIL_RE.exec(o); if (m) out.push(m[0]); return out; }
  if (Array.isArray(o)) { o.forEach((x) => emailsIn(x, out)); return out; }
  if (o && typeof o === 'object') Object.values(o).forEach((x) => emailsIn(x, out));
  return out;
}

// the probe report: { hard, flags, probe } (probe is null when the report cannot be read)
export function checkProbe(text, rule = DEFAULT_RULE, has = () => true) {
  const hard = []; const flags = [];
  let j;
  try { j = JSON.parse(String(text)); } catch { return { hard: [PROBE_PATH + ' is not valid JSON.'], flags, probe: null }; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { hard: [PROBE_PATH + ' must be one JSON object (see the template).'], flags, probe: null };
  if (j.example === true) return { hard: [PROBE_PATH + ' is still the template\'s example. Run the probe on your task and put your own results in it.'], flags, probe: null };
  const model = normModel(j.model); const effort = String(j.effort == null ? '' : j.effort).trim().toLowerCase(); const budget = Number(j.budget_minutes);
  if (model !== rule.model) hard.push(`The probe must use ${rule.model}; ${PROBE_PATH} says "${clip(j.model, 60) || 'nothing'}".`);
  if (effort !== rule.effort) hard.push(`The probe must run at ${rule.effort} effort; ${PROBE_PATH} says "${clip(j.effort, 20) || 'nothing'}".`);
  if (!(budget >= rule.budget_minutes)) hard.push(`Each probe trial must get at least ${rule.budget_minutes} minutes (${hours(rule.budget_minutes)}); ${PROBE_PATH} gives ${Number.isFinite(budget) ? budget : 'no'} budget_minutes.`);
  const trials = Array.isArray(j.trials) ? j.trials : [];
  if (!trials.length) { hard.push(PROBE_PATH + ' lists no trials.'); return { hard, flags, probe: null }; }
  if (trials.length > 100) hard.push(PROBE_PATH + ' lists more than 100 trials.');
  const n = { pass: 0, fail: 0, refused: 0, error: 0 }; let logs = 0; let noOutcome = 0; const longer = []; const missing = []; const attempts = [];
  trials.forEach((t, i) => {
    const o = String((t && t.outcome) || '').trim().toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(n, o)) { noOutcome++; return; }
    n[o]++;
    const minutes = Number(t.minutes);
    if (minutes > budget * 1.05) longer.push(i + 1);
    let log = null; let logUrl = null;
    if (typeof t.log === 'string' && t.log.trim()) { logs++; log = t.log.trim().replace(/^\.?\//, '').slice(0, 300); if (!has(log)) missing.push(log); }
    else if (typeof t.log_url === 'string' && /^https:\/\/\S+$/.test(t.log_url.trim())) { logs++; logUrl = t.log_url.trim().slice(0, 500); }
    // each attempt as evidence: Cupel's panel shows it with its log
    if (attempts.length < 100) attempts.push({ n: i + 1, outcome: o, minutes: Number.isFinite(minutes) ? minutes : null, log, log_url: logUrl, note: clip(t.note, 300) });
  });
  if (noOutcome) hard.push(`${noOutcome} trial(s) in ${PROBE_PATH} have no outcome: each trial's "outcome" is pass, fail, refused or error.`);
  const ran = n.pass + n.fail;
  if (ran < rule.trials) hard.push(`The probe needs at least ${rule.trials} trials that ran to a result (pass or fail); ${PROBE_PATH} has ${ran}.`);
  if (n.pass > rule.max_passes) hard.push(`${rule.model} passed ${n.pass} of ${ran} trials. Cupel takes a task only when it passes at most ${rule.max_passes} of ${rule.trials}: make the task harder for a real reason, then probe it again.`);
  if (longer.length) flags.push('Probe trial(s) ' + longer.slice(0, 10).join(', ') + ' ran longer than the budget the report gives.');
  if (!logs) flags.push('The probe names no trial logs: add them under authoring/probe/ (or link them with log_url). Cupel reads them to verify the task.');
  if (missing.length) flags.push('Logs named in the probe are not in the zip: ' + missing.slice(0, 5).join(', ') + '.');
  if (n.refused + n.error) flags.push((n.refused + n.error) + ' probe trial(s) were refused or did not run; they do not count.');
  const probe = { model, effort, budget_minutes: Number.isFinite(budget) ? budget : null, trials: ran, passes: n.pass, fails: n.fail, refused: n.refused, errors: n.error,
    logs, harness: clip(j.harness, 120), run_date: clip(j.run_date, 40), attempts };
  return { hard, flags, probe };
}

export function intakeChecks(buf, rule = DEFAULT_RULE) {
  rule = { ...DEFAULT_RULE, ...(rule || {}) };
  const hard = []; const flags = []; let summary = null; let probe = null;
  let entries; let root = '';
  try { ({ entries, root } = layout(buf)); } catch (e) { return { ok: false, hard: [e instanceof ZipError ? e.message : 'The file is not a zip archive.'], flags, summary, probe, manifest: [], root }; }
  if (!entries.length) return { ok: false, hard: ['The zip is empty.'], flags, summary, probe, manifest: [], root };
  const manifest = entries.map((e) => ({ path: e.rel, size: e.size }));
  const byPath = new Map(entries.map((e) => [e.rel, e]));
  const read = (path, max) => { try { return textOf(buf, byPath.get(path), max); } catch { return null; } };
  if (entries.length > MAX_FILES) hard.push(`The zip has ${entries.length} files; the limit is ${MAX_FILES}.`);
  if (entries.reduce((a, e) => a + e.size, 0) > MAX_UNPACKED) hard.push('The zip unpacks to more than 120 MB.');
  if (entries.some((e) => e.encrypted)) hard.push('The zip is password-protected. Send it without a password.');
  const unsafe = entries.filter((e) => /^\/|^[A-Za-z]:|(^|\/)\.\.(\/|$)|\\/.test(e.path)).map((e) => e.path);
  if (unsafe.length) hard.push('Unsafe paths in the zip: ' + unsafe.slice(0, 5).join(', '));
  const secrets = entries.filter((e) => SECRET_RE.test(e.rel)).map((e) => e.rel);
  if (secrets.length) hard.push('The zip contains files that look like keys or passwords: ' + secrets.slice(0, 5).join(', ') + '. Remove them.');
  const exe = entries.filter((e) => EXEC_EXT.test(e.rel)).map((e) => e.rel);
  if (exe.length) hard.push('The zip contains compiled programs, which Cupel does not take: ' + exe.slice(0, 5).join(', ') + '. Build them in the Dockerfile from source instead.');
  for (const f of INTAKE_REQUIRED) {
    if (byPath.has(f)) continue;
    hard.push(f === PROBE_PATH ? `Missing ${PROBE_PATH}: the report of your difficulty probe (${rule.model} at ${rule.effort} effort, at least ${hours(rule.budget_minutes)} per trial, at least ${rule.trials} trials, at most ${rule.max_passes} passes).` : 'Missing ' + f + '.');
  }
  // text files: no keys anywhere; email addresses outside task.toml are pointed out (data can hold made-up ones)
  const withEmail = [];
  for (const e of entries) {
    if (!(TEXT_RE.test(e.rel) || LOG_RE.test(e.rel)) || e.size > 2_000_000) continue;
    let t = ''; try { t = textOf(buf, e, 2_000_000); } catch { continue; }
    if (KEY_RE.test(t)) { hard.push('A file looks like it contains an API key or token: ' + e.rel + '. Remove it.'); break; }
    if (e.rel !== 'task.toml' && EMAIL_RE.test(t)) withEmail.push(e.rel);
  }
  if (withEmail.length) flags.push('Email addresses appear in ' + withEmail.slice(0, 5).join(', ') + (withEmail.length > 5 ? ' and ' + (withEmail.length - 5) + ' more' : '') + '. Send the task only: make sure none of them is yours or another author\'s.');
  // task.toml: the task's settings, without author details or metadata
  let toml = null;
  if (byPath.has('task.toml')) {
    const src = read('task.toml', 400_000);
    if (src === null) hard.push('task.toml could not be read.');
    else { try { toml = parseToml(src); } catch (e) { hard.push(e instanceof TomlError ? e.message : 'task.toml could not be read.'); } }
  }
  if (toml) {
    const who = authorKeys(toml);
    if (who.length) hard.push('task.toml has author details (' + who.slice(0, 6).join(', ') + '). Send the task only: remove them. Cupel adds the metadata.');
    if (toml.metadata !== undefined) hard.push('task.toml has a [metadata] table. Leave it out: Cupel writes the metadata. Anything a reviewer should know can go in README.md.');
    const mails = emailsIn(toml);
    if (mails.length && !who.length) hard.push('task.toml contains an email address. Remove it: send the task only.');
    const at = Number(get(toml, 'agent.timeout_sec')); const vt = Number(get(toml, 'verifier.timeout_sec'));
    if (!(at > 0)) hard.push('task.toml: agent.timeout_sec is required.');
    if (!(vt > 0)) hard.push('task.toml: verifier.timeout_sec is required.');
    if (at > rule.budget_minutes * 60) flags.push(`agent.timeout_sec gives the agent ${Math.round(at / 60)} minutes, more than the probe's ${rule.budget_minutes} minutes per trial.`);
    const vmode = get(toml, 'verifier.environment_mode'); const vnet = get(toml, 'verifier.environment.network_mode');
    if (vmode !== 'separate') flags.push('The verifier does not run in a separate environment (verifier.environment_mode = "separate"), so the hidden cases share a container with the agent.');
    else if (!byPath.has('tests/Dockerfile')) hard.push('verifier.environment_mode is "separate" but tests/Dockerfile is missing.');
    if (vmode === 'separate' && vnet !== 'no-network') flags.push('The verifier\'s environment is not set to network_mode = "no-network".');
    const artifacts = get(toml, 'artifacts');
    summary = {
      name: clip(get(toml, 'task.name'), 200), description: clip(get(toml, 'task.description'), 1500),
      agent_timeout_sec: at > 0 ? at : null, verifier_timeout_sec: vt > 0 ? vt : null, verifier_separate: vmode === 'separate', verifier_network: typeof vnet === 'string' ? vnet : null,
      agent_network: clip(get(toml, 'environment.network_mode'), 40) || null, cpus: Number(get(toml, 'environment.cpus')) || null, memory_mb: Number(get(toml, 'environment.memory_mb')) || null,
      gpus: Number(get(toml, 'environment.gpus')) || 0, artifacts: Array.isArray(artifacts) ? artifacts.filter((x) => typeof x === 'string').slice(0, 10).map((x) => x.slice(0, 200)) : [],
    };
  }
  // instruction.md
  if (byPath.has('instruction.md')) {
    const ins = read('instruction.md', 200_000);
    if (ins === null) hard.push('instruction.md could not be read.');
    else {
      if (ins.trim().length < 200 || ins.length > 20000) hard.push('instruction.md must be 200 to 20,000 characters (it is ' + ins.trim().length + ').');
      if (summary) summary.instruction = ins.slice(0, 8000);
    }
  }
  // the verifier writes the reward; the agent never sees tests/ or solution/
  if (byPath.has('tests/test.sh')) {
    const t = read('tests/test.sh', 200_000) || '';
    const verifierText = t + '\n' + entries.filter((e) => /^tests\/.*\.(py|sh)$/.test(e.rel) && e.size < 500_000).map((e) => { try { return textOf(buf, e); } catch { return ''; } }).join('\n');
    if (!/reward\.(txt|json)/.test(verifierText)) hard.push('The verifier must write its result to /logs/verifier/reward.txt (1 for pass, 0 for fail); tests/ never mentions reward.txt.');
  }
  const leaky = entries.filter((e) => e.rel.startsWith('environment/') && /(golden|answer|solution|expected|hidden|cases?_bank|reference)[^/]*$/i.test(e.rel) && !/examples?\//i.test(e.rel)).map((e) => e.rel);
  if (leaky.length) flags.push('Files the agent can see have names that suggest answers: ' + leaky.slice(0, 5).join(', ') + '. Keep hidden cases and answers in tests/ only.');
  if (byPath.has('environment/Dockerfile')) {
    const d = read('environment/Dockerfile') || '';
    if (/^\s*(COPY|ADD)\b[^\n]*\b(tests|solution)\b/im.test(d)) hard.push('environment/Dockerfile copies tests/ or solution/ into the agent\'s container. The agent must never see them.');
    if (/^\s*FROM\s+\S+:latest\b|^\s*FROM\s+[^\s:@]+\s*$/im.test(d)) flags.push('environment/Dockerfile uses an unpinned base image. Pin a version (for example python:3.12.14-slim).');
  }
  // the probe
  if (byPath.has(PROBE_PATH)) {
    const text = read(PROBE_PATH, 2_000_000);
    if (text === null) hard.push(PROBE_PATH + ' could not be read.');
    else {
      const r = checkProbe(text, rule, (p) => byPath.has(p)); hard.push(...r.hard); flags.push(...r.flags); probe = r.probe;
      // the start and the end of each attempt's log, so Cupel sees the evidence without opening the zip (the full log is served on demand)
      for (const a of (probe && probe.attempts) || []) {
        const e = a.log && byPath.get(a.log);
        if (!e) continue;
        a.log_bytes = e.size;
        if (probe.attempts.indexOf(a) >= 40) continue;
        const t = read(a.log, Math.min(e.size, 20_000_000));   // the whole log (up to 20 MB), so its true end is shown
        if (t === null || /\u0000/.test(t.slice(0, 4000))) continue;
        a.excerpt = t.length > 3200 ? t.slice(0, 1200) + '\n[...]\n' + t.slice(-1800) : t;
      }
    }
  }
  if (summary) { summary.files = entries.length; summary.unpacked_bytes = entries.reduce((a, e) => a + e.size, 0); }
  return { ok: hard.length === 0, hard: [...new Set(hard)], flags, summary, probe, manifest, root };
}

// one readable file of a stored task, for the panel (a probe log, instruction.md): { path, size, text, cut }
// A file over the limit shows its start and its end (a log's result is at its end).
export function intakeFile(buf, path, max = 400_000) {
  const want = String(path || '').replace(/^\.?\//, '');
  const e = layout(buf).entries.find((x) => x.rel === want);
  if (!e) return null;
  if (!(TEXT_RE.test(e.rel) || LOG_RE.test(e.rel))) return { path: e.rel, size: e.size, text: null, cut: false };
  const t = textOf(buf, e, Math.min(Math.max(e.size, 1), 20_000_000));
  if (t.length <= max) return { path: e.rel, size: e.size, text: t, cut: false };
  const half = Math.floor(max / 2);
  return { path: e.rel, size: e.size, text: t.slice(0, half) + '\n\n[... ' + (t.length - 2 * half) + ' characters not shown ...]\n\n' + t.slice(-half), cut: true };
}
