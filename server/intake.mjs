// Cupel 2.9.6: Task intake. Contributors send a finished agent task in the Harbor layout, the task only: no author details (Cupel owns an
// accepted task, adds the author fields itself and submits it under its own name). 2.9.9: the layout and the task.toml fields follow the
// rules of the task catalogues Cupel submits to: controls in solution/controls/, README.md with Difficulty, Reference solution and
// Verification, /app/METHODS.md among the artifacts, the task's own [metadata] (research question, explanations, data source, tier...)
// without any author field, the agent's 8 hours, a separate verifier with no network, standard resources, and the probe report in
// authoring/evidence/. intakeChecks(buf, rule) reads the zip without unpacking it to disk or running anything in it, and returns
//   { ok, hard: [...] (refused until fixed), flags: [...] (shown to the contributor and to Cupel), summary, probe, manifest, root }.
// The task must carry its difficulty probe, authoring/evidence/difficulty_probe.json. Under the default rule it shows GPT-6.3 Astra at xhigh
// effort, with at least 4 hours per trial, solving the task in at most 3 of at least 8 trials that ran to a result:
//   { "model": "gpt-6.3-astra", "effort": "xhigh", "budget_minutes": 240, "harness": "...", "run_date": "YYYY-MM-DD",
//     "trials": [ { "outcome": "fail", "minutes": 240, "log": "authoring/evidence/probe/trial-1.log" }, ... ] }
// The database checks the probe's figures again (app.intake_probe_ok); Cupel verifies the difficulty before it accepts and pays.

import { layout, textOf, get, parseToml, TomlError, MAX_BUNDLE_BYTES, MAX_FILES, MAX_UNPACKED, SECRET_RE, KEY_RE, EXEC_EXT, TEXT_RE } from './bundle.mjs';
import { ZipError } from './tasks.mjs';

export const MAX_INTAKE_BYTES = MAX_BUNDLE_BYTES;   // 4 MB, as for frontier bundles: keep large data out, or build it in the Dockerfile
export const PROBE_PATH = 'authoring/evidence/difficulty_probe.json';
export const LEGACY_PROBE_PATH = 'authoring/difficulty_probe.json';   // 2.9.6's place: still read, with a note to move it
// 2.9.10: the probe may use any of the listed models, each at its own effort; at most 4 passes in 8
export const DEFAULT_MODELS = [{ model: 'gpt-6.3-astra', effort: 'xhigh', label: 'GPT-6.3 Astra' }, { model: 'claude-opus-5-6', effort: 'xhigh', label: 'Claude Opus 5.6' }];
export const DEFAULT_RULE = { model: 'gpt-6.3-astra', effort: 'xhigh', models: DEFAULT_MODELS, trials: 8, max_passes: 4, budget_minutes: 240 };
// the rule's models as a list, whatever the rule gives (an older rule has only model and effort)
export const ruleModels = (rule) => (Array.isArray(rule.models) && rule.models.length ? rule.models : [{ model: rule.model, effort: rule.effort, label: rule.model }]);
// "GPT-6.3 Astra (gpt-6.3-astra) at xhigh effort or Claude Opus 5.6 (claude-opus-5-6) at xhigh effort"; one effort is said once
export function modelsText(rule) {
  const ms = ruleModels(rule); const one = ms.every((m) => m.effort === ms[0].effort);
  const names = ms.map((m) => (m.label && m.label !== m.model ? m.label + ' (' + m.model + ')' : m.model) + (one ? '' : ' at ' + m.effort + ' effort'));
  return (names.length > 1 ? names.slice(0, -1).join(', ') + ' or ' + names[names.length - 1] : names[0]) + (one ? ' at ' + ms[0].effort + ' effort' : '');
}
export const INTAKE_REQUIRED = ['instruction.md', 'task.toml', 'README.md', 'environment/Dockerfile', 'tests/test.sh', 'tests/Dockerfile', 'solution/solve.sh', PROBE_PATH];
export const CONTROLS = ['shortcut', 'near-copy', 'perturbed'];
export const AGENT_TIMEOUT_SEC = 28800;
export const README_SECTIONS = ['Difficulty', 'Reference solution', 'Verification'];
export const META_DOMAINS = ['life-sciences', 'chemistry-and-materials', 'clinical-and-population', 'physics-and-astronomy', 'math-and-scientific-ml', 'neuroscience', 'earth-sciences', 'engineering-sciences'];
// the task's own fields in [metadata]: Cupel needs every one of them to submit the task
export const META_TEXT = ['field', 'subfield', 'subcategory', 'difficulty_explanation', 'solution_explanation', 'verification_explanation', 'data_source', 'research_question', 'expert_result'];
const CPUS = [1, 2, 4, 8, 16]; const MEMORY = [1024, 2048, 4096, 8192, 16384];
// keys that name or reach a person, anywhere in task.toml (2.9.9: the author's background, advisor, referrer and conflicts too)
const AUTHOR_KEY = /^(authors?|author[_-][a-z_-]+|maintainers?|contributors?|creators?|owners?|contacts?|e-?mails?|organi[sz]ations?|affiliations?|institutions?|research[_-]advisors?|referred[_-]by|relevant[_-]experience|conflicts?[_-]of[_-]interests?)$/i;
const SLUG_RE = /^[a-z0-9][a-z0-9_.-]*\/[a-z0-9]+(-[a-z0-9]+){0,2}$/;
const TOLERANCE_RE = /\b(tolerances?|thresholds?|pass(ing)? limits?|within\s*±|to within|accurate to|error (of|below|under|less than))\b/i;
export const LOG_RE = /\.(log|out|err)$/i;   // probe logs: read like text, scanned for keys like text
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;
const clip = (s, n) => (typeof s === 'string' || typeof s === 'number' ? String(s).trim().slice(0, n) : '');
// a model's API id as the rule spells it: lower case, no provider prefix, and a dotted Claude version written with a hyphen
// (claude-opus-5.6 and anthropic/claude-opus-5-6 are claude-opus-5-6)
export const normModel = (m) => {
  const x = String(m == null ? '' : m).trim().toLowerCase().replace(/^(openai|anthropic)\//, '');
  return /^claude-/.test(x) ? x.replace(/(\d)\.(\d)/g, '$1-$2') : x;
};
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
function flatKeys(o, base = '', out = {}) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return out;
  for (const [k, v] of Object.entries(o)) { const p = base ? base + '.' + k : k; out[p] = true; flatKeys(v, p, out); }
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
  const allowed = ruleModels(rule); const which = allowed.find((m) => m.model === model);
  if (!which) hard.push(`The probe must use ${modelsText(rule)}; ${PROBE_PATH} says "${clip(j.model, 60) || 'nothing'}".`);
  else if (effort !== which.effort) hard.push(`A probe by ${which.label || which.model} must run at ${which.effort} effort; ${PROBE_PATH} says "${clip(j.effort, 20) || 'nothing'}".`);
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
  if (n.pass > rule.max_passes) hard.push(`${(which && which.label) || model || 'The model'} passed ${n.pass} of ${ran} trials. Cupel takes a task only when it passes at most ${rule.max_passes} of ${rule.trials}: make the task harder for a real reason, then probe it again.`);
  if (longer.length) flags.push('Probe trial(s) ' + longer.slice(0, 10).join(', ') + ' ran longer than the budget the report gives.');
  if (!logs) flags.push('The probe names no trial logs: add them under authoring/evidence/probe/ (or link them with log_url). Cupel reads them to verify the task.');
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
  const probePath = byPath.has(PROBE_PATH) ? PROBE_PATH : byPath.has(LEGACY_PROBE_PATH) ? LEGACY_PROBE_PATH : PROBE_PATH;
  if (probePath === LEGACY_PROBE_PATH) flags.push(`Move the probe report to ${PROBE_PATH} (and its logs under authoring/evidence/probe/): only hint.md goes directly in authoring/.`);
  for (const f of INTAKE_REQUIRED) {
    if (byPath.has(f) || (f === PROBE_PATH && probePath === LEGACY_PROBE_PATH)) continue;
    hard.push(f === PROBE_PATH ? `Missing ${PROBE_PATH}: the report of your difficulty probe (${modelsText(rule)}, at least ${hours(rule.budget_minutes)} per trial, at least ${rule.trials} trials, at most ${rule.max_passes} passes).`
      : f === 'README.md' ? 'Missing README.md: give it the sections ## Difficulty, ## Reference solution and ## Verification.'
      : f === 'tests/Dockerfile' ? 'Missing tests/Dockerfile: the verifier runs in its own image (pin pytest==8.4.1 and pytest-json-ctrf==0.3.5).' : 'Missing ' + f + '.');
  }
  // the controls: executable, in solution/controls/ (or, in older bundles, controls/ at the root), never both
  const ctlRoots = ['solution/controls/', 'controls/'].filter((r) => entries.some((e) => e.rel.startsWith(r)));
  if (ctlRoots.length > 1) hard.push('Controls are in both solution/controls/ and controls/. Keep them in solution/controls/ only.');
  const ctlRoot = ctlRoots[0] || 'solution/controls/';
  const missingCtl = CONTROLS.filter((c) => !byPath.has(ctlRoot + c + '/solve.sh'));
  if (missingCtl.length) hard.push('Missing control(s): ' + missingCtl.map((c) => ctlRoot + c + '/solve.sh').join(', ') + '. Every task ships a shortcut, a near-copy and a perturbed control, each of which must run and fail.');
  if (ctlRoot === 'controls/' && ctlRoots.length === 1) flags.push('Controls are in controls/ at the root. That still works, but solution/controls/ is the place for new bundles.');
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
    if (who.length) hard.push('task.toml has author details (' + who.slice(0, 6).join(', ') + '). Send the task only: remove every author field. Cupel adds them.');
    const mails = emailsIn(toml);
    if (mails.length && !who.length) hard.push('task.toml contains an email address. Remove it: send the task only.');
    // [task]
    const tname = get(toml, 'task.name');
    if (typeof tname !== 'string' || !SLUG_RE.test(tname)) hard.push('task.toml: [task] name must be "cupel/<slug>", the slug lowercase kebab-case of at most three words (for example cupel/lens-time-delay).');
    if (!clip(get(toml, 'task.description'), 10)) hard.push('task.toml: [task] description is required: one sentence on what the task asks for.');
    if (!Array.isArray(get(toml, 'task.keywords')) || !get(toml, 'task.keywords').length) flags.push('task.toml: [task] keywords is empty; it mirrors [metadata] tags.');
    if (String(get(toml, 'schema_version') || '') !== '1.4') flags.push('task.toml: schema_version should be "1.4".');
    // [metadata]: the task's own fields, without any author field
    const meta = toml.metadata && typeof toml.metadata === 'object' ? toml.metadata : null;
    if (!meta) hard.push('task.toml has no [metadata] table. Fill in the task\'s own fields (research question, expert result, the difficulty, solution and verification explanations, data source, tier, domain and field) and leave out every author field.');
    else {
      const missing = META_TEXT.filter((k) => typeof meta[k] !== 'string' || meta[k].trim().length < 2);
      if (missing.length) hard.push('task.toml [metadata] is missing: ' + missing.join(', ') + '.');
      if (!META_DOMAINS.includes(meta.domain)) hard.push('task.toml [metadata] domain must be one of ' + META_DOMAINS.join(', ') + '.');
      if (meta.category !== 'Science') hard.push('task.toml [metadata] category must be exactly "Science".');
      if (!Array.isArray(meta.tags) || !meta.tags.length || meta.tags.some((x) => typeof x !== 'string' || !x.trim())) hard.push('task.toml [metadata] tags needs at least one keyword.');
      if (!(Number(meta.expert_time_estimate_hours) > 0)) hard.push('task.toml [metadata] expert_time_estimate_hours must be more than 0.');
      if (typeof meta.published_answer !== 'boolean') hard.push('task.toml [metadata] published_answer must be true or false.');
      if (!['T1', 'T2'].includes(meta.tier)) hard.push('task.toml [metadata] tier must be "T1" (synthetic inputs) or "T2" (real observations).');
      if (!Array.isArray(meta.allowed_hosts)) flags.push('task.toml [metadata] allowed_hosts should be a list (empty when the agent needs no other site).');
      const synth = /^\s*synthetic\b/i.test(String(meta.data_source || ''));
      if (meta.tier === 'T1' && !synth) flags.push('Tier T1 takes synthetic inputs: data_source should start with "Synthetic" and name the simulator.');
      if (meta.tier === 'T2' && synth) flags.push('Tier T2 starts from real observations: data_source should name the dataset or paper, not a simulator.');
      if (meta.published_answer === true && !byPath.has(ctlRoot + 'published-answer/solve.sh')) hard.push('published_answer is true, so ' + ctlRoot + 'published-answer/solve.sh is required.');
    }
    // the run
    const at = Number(get(toml, 'agent.timeout_sec')); const vt = Number(get(toml, 'verifier.timeout_sec'));
    if (at !== AGENT_TIMEOUT_SEC) hard.push(`task.toml: [agent] timeout_sec must be exactly ${AGENT_TIMEOUT_SEC} (8 hours), the budget every task runs with.`);
    if (!(vt >= 600 && vt <= 28800)) hard.push('task.toml: [verifier] timeout_sec must be between 600 and 28800.');
    const vmode = get(toml, 'verifier.environment_mode'); const vnet = get(toml, 'verifier.environment.network_mode');
    if (vmode !== 'separate') hard.push('task.toml: [verifier] environment_mode must be "separate": the verifier runs in its own container.');
    if (vnet !== 'no-network') hard.push('task.toml: [verifier.environment] network_mode must be "no-network": grading runs offline.');
    const cpus = Number(get(toml, 'environment.cpus')); const mem = Number(get(toml, 'environment.memory_mb')); const disk = Number(get(toml, 'environment.storage_mb'));
    const gpus = get(toml, 'environment.gpus') === undefined ? 0 : Number(get(toml, 'environment.gpus'));
    if (!CPUS.includes(cpus)) hard.push('task.toml: [environment] cpus must be a standard size: 1, 2, 4, 8 or 16.');
    if (!MEMORY.includes(mem)) hard.push('task.toml: [environment] memory_mb must be a standard size: 1024, 2048, 4096, 8192 or 16384.');
    if (!(disk > 0 && disk <= 40960)) hard.push('task.toml: [environment] storage_mb must be at most 40960.');
    if (![0, 1].includes(gpus)) hard.push('task.toml: [environment] gpus must be 0, or 1 with the GPU option.');
    if (gpus === 1 && !(Array.isArray(get(toml, 'environment.gpu_types')) && get(toml, 'environment.gpu_types').length === 1)) hard.push('task.toml: with gpus = 1, gpu_types must name exactly one class (for example ["H100"]).');
    if (Object.keys(flatKeys(toml)).some((k) => /(^|\.)allow_internet$/.test(k))) hard.push('task.toml sets allow_internet: remove it (the key is deprecated and fails validation).');
    const artifacts = get(toml, 'artifacts');
    if (!(Array.isArray(artifacts) && artifacts.includes('/app/METHODS.md'))) hard.push('task.toml: artifacts must include "/app/METHODS.md", the methods file every task asks the agent for.');
    summary = {
      name: clip(get(toml, 'task.name'), 200), description: clip(get(toml, 'task.description'), 1500),
      tier: meta ? clip(meta.tier, 4) : '', meta_domain: meta ? clip(meta.domain, 60) : '', field: meta ? clip(meta.field, 80) : '', subfield: meta ? clip(meta.subfield, 200) : '',
      research_question: meta ? clip(meta.research_question, 1500) : '', expert_result: meta ? clip(meta.expert_result, 1500) : '', data_source: meta ? clip(meta.data_source, 1500) : '',
      published_answer: meta ? meta.published_answer === true : false, expert_hours: meta && Number(meta.expert_time_estimate_hours) > 0 ? Number(meta.expert_time_estimate_hours) : null,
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
      if (!/METHODS\.md/.test(ins)) flags.push('instruction.md never asks for /app/METHODS.md, the methods file (choices, evidence, limitations) every task requires.');
      if (TOLERANCE_RE.test(ins)) flags.push('instruction.md seems to state a tolerance or pass threshold. Name every output, its format and what it is scored on, and keep the limits in tests/.');
      if (summary) summary.instruction = ins.slice(0, 8000);
    }
  }
  // the verifier writes the reward; the agent never sees tests/ or solution/
  if (byPath.has('tests/test.sh')) {
    const t = read('tests/test.sh', 200_000) || '';
    const verifierText = t + '\n' + entries.filter((e) => /^tests\/.*\.(py|sh)$/.test(e.rel) && e.size < 500_000).map((e) => { try { return textOf(buf, e); } catch { return ''; } }).join('\n');
    if (!/reward\.(txt|json)/.test(verifierText)) hard.push('The verifier must write its result to /logs/verifier/reward.txt (1 for pass, 0 for fail); tests/ never mentions reward.txt.');
  }
  if (byPath.has('README.md')) {
    const rd = read('README.md', 400_000) || '';
    const lack = README_SECTIONS.filter((h) => !new RegExp('^##\\s+' + h.replace(' ', '\\s+') + '\\s*$', 'im').test(rd));
    if (lack.length) hard.push('README.md needs the section(s) ' + lack.map((h) => '## ' + h).join(', ') + '.');
  }
  if (byPath.has('tests/Dockerfile')) {
    const pins = (read('tests/Dockerfile') || '') + '\n' + (byPath.has('tests/requirements.txt') ? read('tests/requirements.txt') || '' : '');
    if (!byPath.has('tests/requirements.txt')) flags.push('tests/requirements.txt is missing: pin the verifier\'s direct and transitive packages there.');
    if (!/pytest==8\.4\.1/.test(pins) || !/pytest-json-ctrf==0\.3\.5/.test(pins)) flags.push('The verifier image should pin pytest==8.4.1 and pytest-json-ctrf==0.3.5 (tests/Dockerfile or tests/requirements.txt), so it writes the test report.');
  }
  const refsTests = entries.filter((e) => e.rel.startsWith('environment/') && e.rel !== 'environment/Dockerfile' && TEXT_RE.test(e.rel) && e.size < 2_000_000 && (() => {
    try { return /(^|[\s"'`(=:])\/(solution|tests)\//.test(textOf(buf, e, 2_000_000)); } catch { return false; } })()).map((e) => e.rel);
  if (refsTests.length) flags.push('Files the agent sees mention /solution/ or /tests/: ' + refsTests.slice(0, 5).join(', ') + '. Nothing in environment/ may reference solution or test files.');
  const looseAuthoring = entries.filter((e) => /^authoring\/[^/]+$/.test(e.rel) && e.rel !== 'authoring/hint.md' && e.rel !== LEGACY_PROBE_PATH).map((e) => e.rel);
  if (looseAuthoring.length) flags.push('Only hint.md goes directly in authoring/; move ' + looseAuthoring.slice(0, 5).join(', ') + ' into authoring/provenance/ or authoring/evidence/.');
  if (byPath.has('solution/solve.sh')) {
    const lines = (read('solution/solve.sh') || '').split('\n').filter((l) => l.trim()).length;
    if (lines > 20) flags.push('solution/solve.sh has ' + lines + ' lines: put long code in its own file in solution/ and run it from solve.sh.');
  }
  const leaky = entries.filter((e) => e.rel.startsWith('environment/') && /(golden|answer|solution|expected|hidden|cases?_bank|reference)[^/]*$/i.test(e.rel) && !/examples?\//i.test(e.rel)).map((e) => e.rel);
  if (leaky.length) flags.push('Files the agent can see have names that suggest answers: ' + leaky.slice(0, 5).join(', ') + '. Keep hidden cases and answers in tests/ only.');
  if (byPath.has('environment/Dockerfile')) {
    const d = read('environment/Dockerfile') || '';
    if (/^\s*(COPY|ADD)\b[^\n]*\b(tests|solution)\b/im.test(d)) hard.push('environment/Dockerfile copies tests/ or solution/ into the agent\'s container. The agent must never see them.');
    if (/^\s*FROM\s+\S+:latest\b|^\s*FROM\s+[^\s:@]+\s*$/im.test(d)) flags.push('environment/Dockerfile uses an unpinned base image. Pin a version (for example python:3.12.14-slim).');
  }
  // the probe
  if (byPath.has(probePath)) {
    const text = read(probePath, 2_000_000);
    if (text === null) hard.push(probePath + ' could not be read.');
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
