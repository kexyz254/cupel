(function () {
'use strict';
const B = window.CUPEL_BANK, esc = CupelKit.esc, $ = s => document.querySelector(s);
const COLS = ['candidates', 'submissions', 'reviews', 'passports', 'buyers', 'pilots', 'deliveries'];
const STAGES = [['applied', 'Applied'], ['screening', 'Screening'], ['assessment', 'Assessment sent'], ['submitted', 'Submitted'], ['review', 'In review'], ['followup', 'Follow-up call'], ['passed', 'Passed'], ['active', 'On a pilot'], ['hold', 'On hold'], ['rejected', 'Not now'], ['withdrawn', 'Withdrawn']];
const FUNNEL = ['applied', 'screening', 'assessment', 'submitted', 'review', 'followup', 'passed', 'active'];
const BSTAGES = [['target', 'Target'], ['contacted', 'Contacted'], ['replied', 'Replied'], ['call', 'Call held'], ['proposal', 'Proposal sent'], ['pilot', 'Pilot running'], ['paid', 'Paid'], ['retained', 'Retained'], ['lost', 'Lost']];
const BTYPES = ['AI lab', 'Data vendor', 'RL environment builder', 'Evaluation company', 'Enterprise AI team', 'Other'];
const PSTAT = [['draft', 'Draft'], ['proposed', 'Proposed'], ['active', 'Active'], ['complete', 'Complete'], ['cancelled', 'Cancelled']];
const QA = [['pending', 'Pending'], ['accepted', 'Accepted'], ['revise', 'Revise'], ['rejected', 'Rejected']];
const TAGS = ['Ambiguity', 'Weak tests', 'Shortcut open', 'Wrong reference', 'Format', 'Policy'];
const VIEWS = [['dashboard', 'Dashboard'], ['candidates', 'Experts'], ['review', 'Review'], ['passports', 'Passports'], ['buyers', 'Buyers'], ['pilots', 'Pilots'], ['economics', 'Economics'], ['assessments', 'Assessments'], ['workspace', 'Workspace']];
const WS_DEFAULT = { org: 'Cupel', siteUrl: '', contactEmail: '', currency: 'USD', billRate: 125, payRate: 75, reviewRate: 95, qaRatio: 0.15, feePct: 4, toolingMonthly: 60, acceptanceTarget: 85, reworkPolicy: 'Any task that fails your acceptance check is reworked or replaced at no charge.' };
const label = (list, v) => (list.find(x => x[0] === v) || [v, v || ''])[1];
const now = () => new Date().toISOString();
const today = () => new Date().toISOString().slice(0, 10);
const roles = B.roles;

/* ---------- state ---------- */
const S = { mode: 'loading', slow: false, data: {}, ws: {}, me: { id: null, name: '' }, canEdit: true, view: 'dashboard', drawer: null, modal: null, reviewing: null, pilot: null, rtab: 'queue', role: roles[0].id, q: '', stageF: '', roleF: '', showNames: true, profiles: {} };
COLS.forEach(c => S.data[c] = new Map());
let DB = null, USER = null, SAMPLE = null, DL = null;
const ws = () => Object.assign({}, WS_DEFAULT, S.ws || {});
const all = c => Array.from(S.data[c].values());
const get = (c, id) => S.data[c].get(id) || null;

/* ---------- data layer ---------- */
const chains = {};
const clean = o => { const x = JSON.parse(JSON.stringify(o)); delete x.id; return x; };
function errText(e) {
  const c = e && e.code;
  if (c === 'invalid_argument') return 'You do not have permission to change this data, or the record is invalid.';
  if (c === 'quota_exceeded') return 'Storage is full. Remove old records, then try again.';
  if (c === 'resource_exhausted') return 'Too many changes at once. Wait a moment and try again.';
  return 'Could not save. Check your connection and try again.';
}
function queued(path, fn) {
  const p = (chains[path] || Promise.resolve()).catch(() => {}).then(fn);
  chains[path] = p;
  return p.catch(e => { toast(errText(e)); throw e; });
}
async function put(col, id, data) {
  data = Object.assign({}, data, { updatedAt: now() }); if (!data.createdAt) data.createdAt = data.updatedAt;
  S.data[col].set(id, Object.assign({}, data, { id })); paint();
  if (S.mode === 'demo') return;
  return queued(col + '/' + id, () => DB.collection(col).doc(id).set(clean(data)));
}
async function patch(col, id, data) {
  const cur = get(col, id) || {}; data = Object.assign({}, data, { updatedAt: now() });
  S.data[col].set(id, Object.assign({}, cur, data, { id })); paint();
  if (S.mode === 'demo') return;
  return queued(col + '/' + id, () => DB.collection(col).doc(id).update(clean(data)));
}
async function remove(col, id) {
  S.data[col].delete(id); paint();
  if (S.mode === 'demo') return;
  return queued(col + '/' + id, () => DB.collection(col).doc(id).delete());
}
async function saveWs(data) {
  S.ws = Object.assign({}, S.ws, data); paint();
  if (S.mode === 'demo') return;
  return queued('workspace/main', () => DB.doc('workspace/main').set(clean(S.ws)));
}

/* ---------- computed ---------- */
const reviewsFor = sid => all('reviews').filter(r => r.submissionId === sid);
const subsFor = cid => all('submissions').filter(s => s.candidateId === cid).sort((a, b) => (b.submittedAt || b.createdAt || '').localeCompare(a.submittedAt || a.createdAt || ''));
function subScore(sub) {
  const role = CupelKit.role(sub.roleId); const rv = reviewsFor(sub.id);
  if (!role || !rv.length) return { rv, means: null, score: null, objective: null, level: null, maxDiff: 0, adjudicate: false };
  const means = {}; role.rubric.forEach(c => { const vals = rv.map(r => r.scores && r.scores[c.id]).filter(v => typeof v === 'number'); if (vals.length) means[c.id] = vals.reduce((a, b) => a + b, 0) / vals.length; });
  let maxDiff = 0, wdiff = 0;
  if (rv.length >= 2) {
    role.rubric.forEach(c => { const vals = rv.map(r => r.scores && r.scores[c.id]).filter(v => typeof v === 'number'); if (vals.length >= 2) maxDiff = Math.max(maxDiff, Math.max(...vals) - Math.min(...vals)); });
    const ws_ = rv.map(r => CupelKit.weighted(role, r.scores)).filter(v => v != null); if (ws_.length >= 2) wdiff = Math.max(...ws_) - Math.min(...ws_);
  }
  const score = CupelKit.weighted(role, means); const obj = role.rubric.find(c => c.objective); const objective = obj ? means[obj.id] : null;
  return { rv, means, score, objective, level: CupelKit.levelFor(score, objective), maxDiff, wdiff, adjudicate: rv.length >= 2 && (maxDiff >= 2 || wdiff >= 0.75) };
}
function bestFor(cid) { let best = null; subsFor(cid).forEach(s => { const r = subScore(s); if (r.score != null && (!best || r.score > best.score)) best = Object.assign({ sub: s }, r); }); return best; }
function agreement() {
  let pairs = 0, agree = 0, n = 0;
  all('submissions').forEach(s => { const role = CupelKit.role(s.roleId); const rv = reviewsFor(s.id); if (!role || rv.length < 2) return; n++;
    for (let i = 0; i < rv.length; i++) for (let j = i + 1; j < rv.length; j++) role.rubric.forEach(c => { const a = rv[i].scores && rv[i].scores[c.id], b = rv[j].scores && rv[j].scores[c.id]; if (typeof a === 'number' && typeof b === 'number') { pairs++; if (Math.abs(a - b) <= 1) agree++; } }); });
  return { n, rate: pairs ? agree / pairs : null };
}
function pilotStats(p) {
  const d = all('deliveries').filter(x => x.pilotId === p.id);
  const acc = d.filter(x => x.qa === 'accepted').length, decided = d.filter(x => x.qa === 'accepted' || x.qa === 'rejected' || x.qa === 'revise').length;
  const hours = d.reduce((s, x) => s + (Number(x.hours) || 0), 0);
  const tags = {}; d.forEach(x => (x.tags || []).forEach(t => tags[t] = (tags[t] || 0) + 1));
  const billable = p.pricing === 'task' ? acc * (Number(p.taskPrice) || 0) : hours * (Number(p.billRate) || 0);
  const payout = hours * (Number(p.payRate) || 0), qa = hours * (Number(p.qaRatio) || 0) * (Number(p.reviewRate) || 0);
  const fees = billable * (Number(ws().feePct) || 0) / 100;
  return { d, n: d.length, acc, decided, rate: decided ? acc / decided : null, hours, tags, billable, payout, qa, fees, margin: billable - payout - qa - fees };
}
const stageChip = st => { const cls = ['passed', 'active'].includes(st) ? 'good' : st === 'hold' ? 'warn' : ['rejected', 'withdrawn'].includes(st) ? 'bad' : ['review', 'followup', 'submitted'].includes(st) ? 'info' : ''; return '<span class="chip ' + cls + '">' + esc(label(STAGES, st)) + '</span>'; };
const levelChip = lv => lv ? '<span class="chip ' + (lv.id === 'senior' ? 'good' : 'info') + '">' + esc(lv.label) + '</span>' : '';
const nameOf = c => c ? (S.showNames && c.name ? c.name : c.code) : 'Unknown';

/* ---------- forms ---------- */
const F = {
  candidates: [
    { k: 'name', l: 'Name', t: 'text', req: 1 }, { k: 'email', l: 'Email', t: 'email' },
    { k: 'roleId', l: 'Role', t: 'select', o: roles.map(r => [r.id, r.title]) }, { k: 'stage', l: 'Stage', t: 'select', o: STAGES },
    { k: 'domains', l: 'Fields of expertise', t: 'text', ph: 'e.g. numerical PDEs, compilers', wide: 1 },
    { k: 'qual', l: 'Highest qualification', t: 'select', o: [['', 'Not given'], ['phd', 'PhD'], ['masters', 'Masters'], ['bachelors', 'Bachelors'], ['industry', 'Industry experience']] },
    { k: 'years', l: 'Years of experience', t: 'number' }, { k: 'hours', l: 'Hours per week', t: 'number' }, { k: 'rate', l: 'Minimum rate per hour (USD)', t: 'number' },
    { k: 'source', l: 'Source', t: 'select', o: [['referral', 'Referral'], ['inbound', 'Inbound'], ['outreach', 'Outreach'], ['community', 'Community']] },
    { k: 'links', l: 'Links', t: 'textarea', ph: 'Portfolio, code, publications: one per line', wide: 1 }, { k: 'notes', l: 'Notes', t: 'textarea', wide: 1 },
    { k: 'consent', l: 'Agreed to the assessment terms and data use', t: 'check', wide: 1 }
  ],
  buyers: [
    { k: 'org', l: 'Organisation', t: 'text', req: 1 }, { k: 'type', l: 'Type', t: 'select', o: BTYPES.map(x => [x, x]) },
    { k: 'contactName', l: 'Contact name', t: 'text' }, { k: 'contactRole', l: 'Contact role', t: 'text' }, { k: 'contactEmail', l: 'Contact email', t: 'email' },
    { k: 'stage', l: 'Stage', t: 'select', o: BSTAGES }, { k: 'value', l: 'Estimated deal size (USD)', t: 'number' }, { k: 'source', l: 'How we met', t: 'text' },
    { k: 'nextStep', l: 'Next step', t: 'text', wide: 1 }, { k: 'nextDate', l: 'Next step date', t: 'date' },
    { k: 'needs', l: 'What they need', t: 'textarea', ph: 'Domains, task types, volume, timing', wide: 1 }, { k: 'notes', l: 'Notes', t: 'textarea', wide: 1 }
  ],
  pilots: [
    { k: 'name', l: 'Pilot name', t: 'text', req: 1 }, { k: 'buyerId', l: 'Buyer', t: 'select', o: () => [['', 'Choose a buyer']].concat(all('buyers').map(b => [b.id, b.org])) },
    { k: 'workType', l: 'Work type', t: 'select', o: roles.map(r => [r.id, r.title]) }, { k: 'status', l: 'Status', t: 'select', o: PSTAT },
    { k: 'start', l: 'Start date', t: 'date' }, { k: 'weeks', l: 'Length (weeks)', t: 'number' }, { k: 'targetTasks', l: 'Target accepted tasks', t: 'number' },
    { k: 'pricing', l: 'Pricing', t: 'select', o: [['hour', 'Per expert hour'], ['task', 'Per accepted task']] },
    { k: 'billRate', l: 'Bill rate per hour (USD)', t: 'number' }, { k: 'taskPrice', l: 'Price per accepted task (USD)', t: 'number' },
    { k: 'payRate', l: 'Expert pay per hour (USD)', t: 'number' }, { k: 'reviewRate', l: 'Reviewer pay per hour (USD)', t: 'number' },
    { k: 'qaRatio', l: 'Review hours per expert hour', t: 'number', step: '0.01' }, { k: 'acceptanceTarget', l: 'Acceptance target (%)', t: 'number' },
    { k: 'scope', l: 'Scope and acceptance criteria', t: 'textarea', wide: 1, ph: 'What counts as an accepted task, in the buyer\'s words' },
    { k: 'invoiced', l: 'Invoiced so far (USD)', t: 'number' }, { k: 'paid', l: 'Paid so far (USD)', t: 'number' }
  ],
  workspace: [
    { k: 'org', l: 'Company name', t: 'text' }, { k: 'contactEmail', l: 'Contact email on documents', t: 'email' },
    { k: 'siteUrl', l: 'Public site link', t: 'url', ph: 'Paste the link to your Cupel site', wide: 1 },
    { k: 'currency', l: 'Currency', t: 'text' }, { k: 'feePct', l: 'Payment and payout fees (% of revenue)', t: 'number', step: '0.1' },
    { k: 'billRate', l: 'Default bill rate per hour', t: 'number' }, { k: 'payRate', l: 'Default expert pay per hour', t: 'number' },
    { k: 'reviewRate', l: 'Default reviewer pay per hour', t: 'number' }, { k: 'qaRatio', l: 'Default review hours per expert hour', t: 'number', step: '0.01' },
    { k: 'acceptanceTarget', l: 'Default acceptance target (%)', t: 'number' }, { k: 'toolingMonthly', l: 'Tools per month', t: 'number' },
    { k: 'reworkPolicy', l: 'Quality promise on proposals', t: 'textarea', wide: 1 }
  ]
};
function fieldHTML(f, v, pre) {
  const id = (pre || 'f') + '-' + f.k; const val = v == null ? '' : v;
  if (f.t === 'check') return '<label class="check fld wide" for="' + id + '"><input type="checkbox" id="' + id + '" name="' + f.k + '"' + (v ? ' checked' : '') + '> <span>' + esc(f.l) + '</span></label>';
  let input;
  if (f.t === 'select') { const o = typeof f.o === 'function' ? f.o() : f.o; input = '<select id="' + id + '" name="' + f.k + '">' + o.map(x => '<option value="' + esc(x[0]) + '"' + (String(val) === String(x[0]) ? ' selected' : '') + '>' + esc(x[1]) + '</option>').join('') + '</select>'; }
  else if (f.t === 'textarea') input = '<textarea id="' + id + '" name="' + f.k + '" placeholder="' + esc(f.ph || '') + '">' + esc(val) + '</textarea>';
  else input = '<input id="' + id + '" name="' + f.k + '" type="' + f.t + '"' + (f.step ? ' step="' + f.step + '"' : '') + ' value="' + esc(val) + '" placeholder="' + esc(f.ph || '') + '"' + (f.req ? ' required' : '') + '>';
  return '<label class="fld' + (f.wide ? ' wide' : '') + '" for="' + id + '"><span>' + esc(f.l) + '</span>' + input + '</label>';
}
function formHTML(name, fields, values, submit, extra) {
  return '<form data-form="' + name + '" data-id="' + esc(values.id || '') + '" data-hold><div class="fgrid">' + fields.map(f => fieldHTML(f, values[f.k], name)).join('') + '</div>' + (extra || '') + '<div class="actions"><button class="btn primary" type="submit">' + esc(submit) + '</button><button class="btn" type="button" data-a="close">Cancel</button></div></form>';
}
function readForm(form, fields) {
  const o = {}; fields.forEach(f => { const el = form.elements[f.k]; if (!el) return; let v = f.t === 'check' ? el.checked : el.value; if (f.t === 'number') v = v === '' ? null : Number(v); o[f.k] = v; }); return o;
}

/* ---------- shell ---------- */
let raf = 0;
function paint(force) { if (force) S.force = true; if (raf) return; raf = requestAnimationFrame(() => { raf = 0; renderAll(); }); }
function renderAll() {
  const counts = { candidates: all('candidates').filter(c => !['rejected', 'withdrawn'].includes(c.stage)).length, review: queue().length, buyers: all('buyers').filter(b => !['lost'].includes(b.stage)).length, pilots: all('pilots').filter(p => p.status === 'active').length, passports: all('passports').filter(p => p.status !== 'revoked').length };
  $('#nav').innerHTML = VIEWS.map(v => '<a href="#' + v[0] + '"' + (S.view === v[0] ? ' aria-current="page"' : '') + '><span>' + v[1] + '</span>' + (counts[v[0]] ? '<span class="count">' + counts[v[0]] + '</span>' : '') + '</a>').join('');
  $('#who').textContent = S.mode === 'demo' ? 'Example mode' : S.mode === 'loading' ? 'Connecting' : (S.me.name ? 'Signed in as ' + S.me.name : 'Signed in');
  const main = $('#main');
  if (S.force || !main.querySelector('[data-hold]')) main.innerHTML = banner() + view();
  S.force = false;
  const ov = $('#overlay');
  if (S.drawer && !ov.querySelector('[data-hold]')) ov.innerHTML = '<div class="scrim" data-a="close"></div><aside class="drawer" role="dialog" aria-modal="true" aria-label="Details">' + drawer() + '</aside>';
  if (!S.drawer && !S.modal) ov.innerHTML = '';
  requestAnimationFrame(drawCanvases);
}
function banner() {
  if (S.mode === 'loading') return '<div class="banner info">Connecting to your data…</div>';
  if (S.mode === 'demo') return '<div class="banner">Example mode: this view is not connected to saved data, so changes are not kept. Open the console from its claude.ai link to work with real records.</div>';
  let h = '';
  if (S.slow) h += '<div class="banner">Your data can\'t be reached yet. What you see may be out of date.</div>';
  if (!S.canEdit) h += '<div class="banner info">You can read this console but not change it. Ask the owner for Editor access.</div>';
  if (all('candidates').some(c => c.example) || all('buyers').some(b => b.example)) h += '<div class="banner info">Records marked Example show how the console works. Remove them in Workspace when you add your own.</div>';
  return h;
}
function view() {
  switch (S.view) {
    case 'candidates': return vCandidates();
    case 'review': return S.reviewing ? vReviewing(S.reviewing) : vReview();
    case 'passports': return vPassports();
    case 'buyers': return vBuyers();
    case 'pilots': return S.pilot ? vPilot(S.pilot) : vPilots();
    case 'economics': return vEconomics();
    case 'assessments': return vAssessments();
    case 'workspace': return vWorkspace();
    default: return vDashboard();
  }
}
function top(title, sub, actions) { return '<div class="top"><div><h1>' + esc(title) + '</h1>' + (sub ? '<p class="sub">' + sub + '</p>' : '') + '</div><div class="row">' + (actions || '') + '</div></div>'; }

/* ---------- dashboard ---------- */
function vDashboard() {
  const C = all('candidates'), P = all('pilots'), Bu = all('buyers');
  const due = Bu.filter(b => b.nextDate && b.nextDate <= today() && !['lost', 'retained'].includes(b.stage));
  const adj = all('submissions').filter(s => subScore(s).adjudicate && s.status !== 'decided');
  const follow = C.filter(c => c.stage === 'followup');
  const decide = all('submissions').filter(s => s.status !== 'decided' && reviewsFor(s.id).length >= 2 && !subScore(s).adjudicate);
  const low = P.filter(p => p.status === 'active').map(p => [p, pilotStats(p)]).filter(x => x[1].rate != null && x[1].rate * 100 < (Number(x[0].acceptanceTarget) || ws().acceptanceTarget));
  const todo = [];
  if (queue().length) todo.push(['<a href="#review">' + queue().length + ' submission' + (queue().length > 1 ? 's' : '') + ' waiting for your review</a>', 'Review']);
  if (adj.length) todo.push(['<a href="#review" data-a="rtab" data-v="cal">' + adj.length + ' score split' + (adj.length > 1 ? 's' : '') + ' to settle</a>', 'Calibration']);
  if (decide.length) todo.push(['<a href="#review" data-a="rtab" data-v="cal">' + decide.length + ' double-reviewed submission' + (decide.length > 1 ? 's' : '') + ' ready for a decision</a>', 'Decision']);
  follow.forEach(c => todo.push(['<a href="#candidates" data-a="cand" data-id="' + c.id + '">Hold the follow-up call with ' + esc(nameOf(c)) + '</a>', 'Expert']));
  due.forEach(b => todo.push(['<a href="#buyers" data-a="buyer" data-id="' + b.id + '">' + esc(b.org) + ': ' + esc(b.nextStep || 'next step') + '</a>', CupelKit.fmtDate(b.nextDate)]));
  low.forEach(x => todo.push(['<a href="#pilots" data-a="pilot" data-id="' + x[0].id + '">' + esc(x[0].name) + ' acceptance is ' + CupelKit.pct(x[1].rate) + '</a>', 'Below target']));
  const reached = c => Math.max(c.reached || 0, FUNNEL.indexOf(c.stage));
  const fun = FUNNEL.map((st, i) => [st, C.filter(c => reached(c) >= i).length]);
  const maxF = Math.max(1, fun[0][1]);
  const ag = agreement();
  const decided = C.filter(c => ['passed', 'active', 'rejected'].includes(c.stage) || (c.stage === 'hold' && reached(c) >= 4));
  const passRate = decided.length ? C.filter(c => ['passed', 'active'].includes(c.stage)).length / decided.length : null;
  const openB = Bu.filter(b => !['lost', 'paid', 'retained'].includes(b.stage));
  const ps = P.map(pilotStats); const tot = ps.reduce((a, s) => ({ n: a.n + s.n, acc: a.acc + s.acc, dec: a.dec + s.decided, bill: a.bill + s.billable, m: a.m + s.margin }), { n: 0, acc: 0, dec: 0, bill: 0, m: 0 });
  const paid = P.reduce((s, p) => s + (Number(p.paid) || 0), 0), inv = P.reduce((s, p) => s + (Number(p.invoiced) || 0), 0);
  return top('Dashboard', 'What needs you, then how the expert pipeline, buyers and pilots stand.') +
    '<div class="grid g2"><section class="box"><h2>Needs you now</h2>' + (todo.length ? '<ul class="todo">' + todo.map(t => '<li><span>' + t[0] + '</span><span class="muted small">' + t[1] + '</span></li>').join('') + '</ul>' : '<p class="muted">Nothing is waiting. Add experts or buyers to start the week.</p>') + '</section>' +
    '<section class="box"><h2>Expert funnel</h2><div class="bars">' + fun.map((f, i) => '<div class="bar"><span>' + esc(label(STAGES, f[0])) + '</span><span class="t"><i style="width:' + (f[1] / maxF * 100) + '%"></i></span><span class="v">' + f[1] + (i ? ' (' + (fun[i - 1][1] ? Math.round(f[1] / fun[i - 1][1] * 100) : 0) + '%)' : '') + '</span></div>').join('') + '</div><p class="muted small">Each bar counts experts who reached that step; the percentage is conversion from the step before.</p></section></div>' +
    '<div class="grid g4" style="margin-top:16px">' +
    tile(ag.rate == null ? '—' : CupelKit.pct(ag.rate), 'Reviewer agreement', ag.n + ' double-reviewed submissions; criteria within 1 point') +
    tile(CupelKit.pct(passRate), 'Pass rate', decided.length + ' decided experts') +
    tile(String(openB.length), 'Open buyer deals', CupelKit.fmtMoney(openB.reduce((s, b) => s + (Number(b.value) || 0), 0), ws().currency) + ' estimated') +
    tile(tot.dec ? CupelKit.pct(tot.acc / tot.dec) : '—', 'Task acceptance', tot.acc + ' accepted of ' + tot.dec + ' checked') + '</div>' +
    '<div class="grid g3" style="margin-top:16px">' + tile(CupelKit.fmtMoney(tot.bill, ws().currency), 'Billable work delivered', 'From pilot logs') + tile(CupelKit.fmtMoney(inv, ws().currency), 'Invoiced', CupelKit.fmtMoney(paid, ws().currency) + ' paid') + tile(CupelKit.fmtMoney(tot.m, ws().currency), 'Gross margin on delivered work', 'After expert pay, review and fees') + '</div>' +
    '<section class="box" style="margin-top:16px"><h2>Buyer pipeline</h2><div class="bars">' + BSTAGES.map(b => { const n = Bu.filter(x => x.stage === b[0]).length; return '<div class="bar"><span>' + b[1] + '</span><span class="t"><i style="width:' + (n / Math.max(1, Bu.length) * 100) + '%"></i></span><span class="v">' + n + '</span></div>'; }).join('') + '</div></section>';
}
const tile = (n, l, s) => '<div class="box tile"><div class="n">' + esc(n) + '</div><div><b>' + esc(l) + '</b></div><div class="l">' + esc(s || '') + '</div></div>';

/* ---------- experts ---------- */
function vCandidates() {
  let C = all('candidates');
  if (S.q) { const q = S.q.toLowerCase(); C = C.filter(c => [c.name, c.code, c.email, c.domains].join(' ').toLowerCase().includes(q)); }
  if (S.stageF) C = C.filter(c => c.stage === S.stageF); if (S.roleF) C = C.filter(c => c.roleId === S.roleF);
  C.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  const rows = C.map(c => { const b = bestFor(c.id); return '<tr class="click" data-a="cand" data-id="' + c.id + '"><td class="code">' + esc(c.code) + '</td><td>' + esc(S.showNames ? c.name : '') + (c.example ? ' <span class="chip">Example</span>' : '') + '<div class="muted small">' + esc(c.domains || '') + '</div></td><td>' + esc((CupelKit.role(c.roleId) || {}).title || '') + '</td><td>' + stageChip(c.stage) + '</td><td class="num">' + (b ? CupelKit.num1(b.score) : '—') + '</td><td>' + levelChip(b && b.level) + '</td><td class="num muted">' + CupelKit.fmtDate(c.updatedAt) + '</td></tr>'; }).join('');
  return top('Experts', 'Everyone who has applied, from first contact to a pilot.', '<button class="btn" data-a="import">Import application</button><button class="btn primary" data-a="newCand">Add expert</button>') +
    '<div class="filters"><input type="search" id="q" placeholder="Search name, code or field" value="' + esc(S.q) + '" aria-label="Search experts"><select id="stageF" aria-label="Filter by stage"><option value="">All stages</option>' + STAGES.map(s => '<option value="' + s[0] + '"' + (S.stageF === s[0] ? ' selected' : '') + '>' + s[1] + '</option>').join('') + '</select><select id="roleF" aria-label="Filter by role"><option value="">All roles</option>' + roles.map(r => '<option value="' + r.id + '"' + (S.roleF === r.id ? ' selected' : '') + '>' + esc(r.title) + '</option>').join('') + '</select><label class="check"><input type="checkbox" id="showNames"' + (S.showNames ? ' checked' : '') + '> Show names</label></div>' +
    (C.length ? '<div class="tablewrap"><table><thead><tr><th>Code</th><th>Name</th><th>Role</th><th>Stage</th><th class="num">Score</th><th>Level</th><th class="num">Updated</th></tr></thead><tbody>' + rows + '</tbody></table></div>' : '<div class="empty">No experts match. Add one, or import an application packet from your site.</div>');
}
function dCandidate(c) {
  const role = CupelKit.role(c.roleId) || roles[0]; const subs = subsFor(c.id); const b = bestFor(c.id);
  const pp = all('passports').find(p => p.candidateId === c.id && p.status !== 'revoked');
  const reached = Math.max(c.reached || 0, FUNNEL.indexOf(c.stage));
  const canIssue = !pp && b && b.level;
  return '<button class="btn small x" data-a="close">Close</button><div class="muted code">' + esc(c.code) + '</div><h1>' + esc(c.name || c.code) + '</h1><p class="sub">' + esc(role.title) + (c.domains ? ', ' + esc(c.domains) : '') + '</p>' +
    '<div class="steps">' + FUNNEL.map((st, i) => '<span class="' + (st === c.stage ? 'now' : i <= reached ? 'done' : '') + '">' + esc(label(STAGES, st)) + '</span>').join('') + '</div>' +
    '<div class="row"><label class="fld" for="stageSel" style="min-width:220px"><span>Stage</span><select id="stageSel" data-id="' + c.id + '">' + STAGES.map(s => '<option value="' + s[0] + '"' + (c.stage === s[0] ? ' selected' : '') + '>' + s[1] + '</option>').join('') + '</select></label></div>' +
    '<div class="actions"><button class="btn" data-a="invite" data-id="' + c.id + '">Copy assessment invitation</button><button class="btn" data-a="logSub" data-id="' + c.id + '">Log a submission</button><button class="btn" data-a="editCand" data-id="' + c.id + '">Edit details</button>' + (canIssue ? '<button class="btn primary" data-a="issue" data-id="' + c.id + '">Issue passport</button>' : '') + '</div>' +
    (b ? '<section class="sect box"><div class="spread"><h2>Best result</h2>' + levelChip(b.level) + '</div><p>Weighted score <b>' + CupelKit.num1(b.score) + '</b> of 4 from ' + b.rv.length + ' review' + (b.rv.length > 1 ? 's' : '') + '. ' + (b.level ? 'Meets the ' + esc(b.level.label) + ' bar.' : 'Below the passport bar' + (b.objective != null && b.objective < 2 ? ': Part 1 detection is under 2.' : '.')) + '</p>' + role.rubric.map(cr => scoreBar(cr.name, b.means[cr.id])).join('') + '</section>' : '') +
    (pp ? '<section class="sect box"><div class="spread"><h2>Passport ' + esc(pp.number) + '</h2><button class="btn small" data-a="pp" data-id="' + pp.id + '">Open</button></div><p class="muted">Issued ' + CupelKit.fmtDate(pp.issuedAt) + ' at ' + esc(pp.levelLabel) + ' level.</p></section>' : '') +
    '<section class="sect"><h2>Submissions</h2>' + (subs.length ? '<div class="tablewrap"><table><thead><tr><th>Code</th><th>Received</th><th>Status</th><th class="num">Reviews</th><th class="num">Score</th><th></th></tr></thead><tbody>' + subs.map(s => { const r = subScore(s); return '<tr><td class="code">' + esc(s.code) + '</td><td>' + CupelKit.fmtDate(s.submittedAt || s.createdAt) + '</td><td>' + esc(s.status || '') + (r.adjudicate ? ' <span class="chip warn">Split</span>' : '') + '</td><td class="num">' + r.rv.length + '</td><td class="num">' + CupelKit.num1(r.score) + '</td><td><button class="btn small" data-a="review" data-id="' + s.id + '">Open review</button></td></tr>'; }).join('') + '</tbody></table></div>' : '<p class="muted">No submission yet. Copy the invitation, then log the work when it arrives, or import it from a packet.</p>') + '</section>' +
    '<section class="sect"><h2>Details</h2><dl class="kv"><dt>Email</dt><dd>' + esc(c.email || '—') + '</dd><dt>Qualification</dt><dd>' + esc({ phd: 'PhD', masters: 'Masters', bachelors: 'Bachelors', industry: 'Industry experience' }[c.qual] || '—') + '</dd><dt>Experience</dt><dd>' + (c.years != null ? esc(c.years) + ' years' : '—') + '</dd><dt>Availability</dt><dd>' + (c.hours ? esc(c.hours) + ' hours a week' : '—') + '</dd><dt>Minimum rate</dt><dd>' + (c.rate ? CupelKit.fmtMoney(c.rate, 'USD') + ' per hour' : '—') + '</dd><dt>Source</dt><dd>' + esc(c.source || '—') + '</dd><dt>Consent</dt><dd>' + (c.consent ? 'Agreed' : 'Not recorded') + '</dd><dt>Links</dt><dd>' + linkList(c.links) + '</dd><dt>Notes</dt><dd style="white-space:pre-wrap">' + esc(c.notes || '—') + '</dd></dl></section>' +
    '<section class="sect"><h2>History</h2><ul class="todo">' + (c.history || []).slice().reverse().map(h => '<li><span>' + esc(label(STAGES, h.stage)) + '</span><span class="muted small">' + CupelKit.fmtDate(h.at) + '</span></li>').join('') + '</ul></section>' +
    '<div class="actions"><button class="btn ghost" data-a="delCand" data-id="' + c.id + '">Delete expert</button></div>';
}
const scoreBar = (n, v) => '<div class="scorebar"><span>' + esc(n) + '</span><span class="t"><i style="width:' + ((v || 0) / 4 * 100) + '%"></i></span><span class="num">' + CupelKit.num1(v) + '</span></div>';
function linkList(t) { const l = String(t || '').split(/\s+/).filter(x => /^https?:\/\//i.test(x)); return l.length ? l.map(u => '<a href="' + esc(u) + '" target="_blank" rel="noopener">' + esc(u.replace(/^https?:\/\//, '').slice(0, 60)) + '</a>').join('<br>') : esc(t || '—'); }
async function setStage(c, stage) {
  const idx = FUNNEL.indexOf(stage); const hist = (c.history || []).concat([{ stage, at: now() }]);
  await patch('candidates', c.id, { stage, reached: Math.max(c.reached || 0, idx), history: hist });
}

/* ---------- review ---------- */
function queue() { return all('submissions').filter(s => ['submitted', 'review'].includes(s.status) && reviewsFor(s.id).length < 2 && !reviewsFor(s.id).some(r => r.reviewerId && r.reviewerId === S.me.id)).sort((a, b) => (a.submittedAt || '').localeCompare(b.submittedAt || '')); }
function vReview() {
  const tabs = '<div class="tabs" role="tablist"><button role="tab" aria-selected="' + (S.rtab === 'queue') + '" data-a="rtab" data-v="queue">Queue</button><button role="tab" aria-selected="' + (S.rtab === 'cal') + '" data-a="rtab" data-v="cal">Calibration and decisions</button></div>';
  if (S.rtab === 'cal') return top('Review', 'Every submission gets two blind reviews. Splits of 2 points or more on a criterion are settled before a decision.') + tabs + vCalibration();
  const Q = queue();
  return top('Review', 'Blind review: you see a submission code, never the expert\'s name.') + tabs +
    (Q.length ? '<div class="tablewrap"><table><thead><tr><th>Submission</th><th>Role</th><th>Received</th><th class="num">Reviews</th><th></th></tr></thead><tbody>' + Q.map(s => '<tr class="click" data-a="review" data-id="' + s.id + '"><td class="code">' + esc(s.code) + '</td><td>' + esc((CupelKit.role(s.roleId) || {}).title || '') + '</td><td>' + CupelKit.fmtDate(s.submittedAt || s.createdAt) + '</td><td class="num">' + reviewsFor(s.id).length + ' of 2</td><td><span class="btn small">Review</span></td></tr>').join('') + '</tbody></table></div>' : '<div class="empty">The queue is clear. New submissions appear here when you log or import them.</div>');
}
function vCalibration() {
  const subs = all('submissions').filter(s => reviewsFor(s.id).length >= 1).sort((a, b) => (b.submittedAt || '').localeCompare(a.submittedAt || ''));
  const ag = agreement();
  if (!subs.length) return '<div class="empty">No reviews yet.</div>';
  return '<p class="muted">Agreement across double-reviewed work: <b>' + (ag.rate == null ? 'not enough data' : CupelKit.pct(ag.rate)) + '</b> of criterion scores within 1 point.</p><div class="tablewrap"><table><thead><tr><th>Submission</th><th>Role</th><th class="num">Reviewer scores</th><th class="num">Largest split</th><th class="num">Final</th><th>Suggested</th><th>Status</th><th></th></tr></thead><tbody>' +
    subs.map(s => { const r = subScore(s); const role = CupelKit.role(s.roleId); const c = get('candidates', s.candidateId); const per = r.rv.map(x => CupelKit.num1(CupelKit.weighted(role, x.scores))).join(' / ');
      const sug = r.rv.length < 2 ? 'Needs a second review' : r.adjudicate ? 'Settle the split' : r.level ? 'Follow-up call, then pass' : 'Not now or hold';
      return '<tr><td class="code">' + esc(s.code) + '</td><td>' + esc(role ? role.title : '') + '</td><td class="num">' + per + '</td><td class="num">' + (r.rv.length >= 2 ? r.maxDiff : '—') + (r.adjudicate ? ' <span class="chip warn">Split</span>' : '') + '</td><td class="num">' + CupelKit.num1(r.score) + '</td><td>' + esc(sug) + ' ' + levelChip(r.level) + '</td><td>' + esc(s.status || '') + '</td><td class="row">' + (s.status !== 'decided' && c ? '<button class="btn small" data-a="decide" data-id="' + s.id + '">Decide</button>' : '') + '<button class="btn small" data-a="review" data-id="' + s.id + '">Open</button></td></tr>'; }).join('') + '</tbody></table></div>';
}
function vReviewing(sid) {
  const s = get('submissions', sid); if (!s) { S.reviewing = null; return vReview(); }
  const role = CupelKit.role(s.roleId); const mine = reviewsFor(s.id).find(r => r.reviewerId && r.reviewerId === S.me.id);
  const others = reviewsFor(s.id).filter(r => r !== mine);
  const obj = role.rubric.find(c => c.objective);
  const v = mine || { scores: {}, notes: {}, found: [] };
  const left = '<div><div class="spread"><h2>Submission ' + esc(s.code) + '</h2><span class="muted small">' + esc(role.title) + ', assessment v' + esc(s.bankVersion || B.version) + '</span></div>' +
    role.parts.map(p => '<section class="sect"><h3>' + esc(p.title) + '</h3><details><summary class="small muted">Show the brief</summary><p class="small">' + esc(p.prompt) + '</p>' + (p.material ? '<pre class="mat">' + esc(p.material) + '</pre>' : '') + '</details><div class="answer">' + esc((s.answers || {})[p.id] || 'No answer given.') + '</div></section>').join('') +
    '<section class="sect"><h3>Links</h3><p>' + linkList((s.links || []).join(' ')) + '</p><h3>Declarations</h3><p class="small">' + esc(s.aiDeclaration || 'None given.') + (s.minutes ? ' Time spent: ' + esc(s.minutes) + ' minutes.' : '') + '</p></section>' +
    (others.length && (mine || !S.canEdit) ? '<section class="sect box"><h3>Other reviews</h3>' + others.map(o => '<p class="small"><b>' + esc(S.profiles[o.reviewerId] || 'Reviewer') + '</b>: ' + CupelKit.num1(CupelKit.weighted(role, o.scores)) + '. ' + esc(o.summary || '') + '</p>').join('') + '</section>' : '') + '</div>';
  const crit = role.rubric.map(c => '<div class="crit"><div class="spread"><b>' + esc(c.name) + '</b><span class="muted small">Weight ' + c.weight + '%</span></div>' +
    (c.objective ? '<div class="small muted" style="margin:6px 0">Tick each planted issue the candidate found with a workable fix. The score below is suggested from the count; change it if needed.</div>' + role.key.defects.map(d => '<label class="check small"><input type="checkbox" name="found" value="' + d.id + '"' + ((v.found || []).includes(d.id) ? ' checked' : '') + '><span>' + esc(d.text) + '</span></label>').join('') : '') +
    '<div class="scale" role="radiogroup" aria-label="' + esc(c.name) + ' score">' + [0, 1, 2, 3, 4].map(n => '<label><input type="radio" name="s-' + c.id + '" value="' + n + '"' + (v.scores && v.scores[c.id] === n ? ' checked' : '') + '>' + n + '</label>').join('') + '</div><div class="anchor" id="anc-' + c.id + '">' + esc(v.scores && typeof v.scores[c.id] === 'number' ? c.anchors[v.scores[c.id]] : 'Choose a score to see its anchor.') + '</div>' +
    '<textarea name="n-' + c.id + '" placeholder="Evidence for this score (optional)" style="min-height:54px">' + esc((v.notes || {})[c.id] || '') + '</textarea></div>').join('');
  const right = '<form data-form="review" data-id="' + s.id + '" data-hold><div class="spread"><h2>Your review</h2><span class="tile"><span class="n" id="wscore">' + CupelKit.num1(CupelKit.weighted(role, v.scores)) + '</span> <span class="muted small">of 4</span></span></div>' +
    (SAMPLE ? '<div class="row" style="margin-bottom:10px"><button class="btn" type="button" data-a="aiDraft" data-id="' + s.id + '">Draft with Claude</button><span class="muted small" id="aiNote">Claude suggests scores and questions. You decide.</span></div>' : '') + crit +
    '<label class="fld wide" for="rv-summary"><span>Summary for the decision</span><textarea id="rv-summary" name="summary">' + esc(v.summary || '') + '</textarea></label>' +
    '<label class="fld wide" for="rv-follow" style="margin-top:10px"><span>Questions for the follow-up call</span><textarea id="rv-follow" name="followUps" placeholder="Ask about choices only the author would know">' + esc(v.followUps || '') + '</textarea></label>' +
    '<label class="fld" for="rv-rec" style="margin-top:10px"><span>Recommendation</span><select id="rv-rec" name="rec">' + [['advance', 'Advance to follow-up call'], ['hold', 'Hold'], ['reject', 'Not now']].map(o => '<option value="' + o[0] + '"' + (v.rec === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select></label>' +
    '<div class="actions"><button class="btn primary" type="submit"' + (S.canEdit ? '' : ' disabled') + '>' + (mine ? 'Update review' : 'Save review') + '</button><button class="btn" type="button" data-a="closeReview">Back to queue</button></div><input type="hidden" name="obj" value="' + (obj ? obj.id : '') + '"></form>';
  return '<div class="revgrid">' + left + right + '</div>';
}
function onReviewInput(form) {
  const s = get('submissions', form.dataset.id); const role = CupelKit.role(s.roleId); const sc = {};
  role.rubric.forEach(c => { const el = form.querySelector('input[name="s-' + c.id + '"]:checked'); if (el) { sc[c.id] = Number(el.value); const a = form.querySelector('#anc-' + c.id); if (a) a.textContent = c.anchors[sc[c.id]]; } });
  const w = form.querySelector('#wscore'); if (w) w.textContent = CupelKit.num1(CupelKit.weighted(role, sc));
}
function suggestObjective(form) {
  const s = get('submissions', form.dataset.id); const role = CupelKit.role(s.roleId); const obj = role.rubric.find(c => c.objective); if (!obj) return;
  const n = form.querySelectorAll('input[name="found"]:checked').length; const score = obj.bands.filter(b => n >= b).length;
  const el = form.querySelector('input[name="s-' + obj.id + '"][value="' + score + '"]'); if (el) el.checked = true; onReviewInput(form);
}
async function saveReview(form) {
  const s = get('submissions', form.dataset.id); const role = CupelKit.role(s.roleId); const scores = {}, notes = {};
  role.rubric.forEach(c => { const el = form.querySelector('input[name="s-' + c.id + '"]:checked'); if (el) scores[c.id] = Number(el.value); const n = form.elements['n-' + c.id]; if (n && n.value.trim()) notes[c.id] = n.value.trim(); });
  const missing = role.rubric.filter(c => scores[c.id] == null).map(c => c.name);
  if (missing.length) { toast('Score every criterion first: ' + missing.join(', ') + '.'); return; }
  const found = Array.from(form.querySelectorAll('input[name="found"]:checked')).map(x => x.value);
  const mine = reviewsFor(s.id).find(r => r.reviewerId && r.reviewerId === S.me.id);
  const data = { submissionId: s.id, candidateId: s.candidateId, roleId: s.roleId, reviewerId: S.me.id || 'owner', scores, notes, found, summary: form.elements.summary.value.trim(), followUps: form.elements.followUps.value.trim(), rec: form.elements.rec.value, aiDraft: form.dataset.ai === '1' };
  form.removeAttribute('data-hold');
  if (mine) await patch('reviews', mine.id, data); else await put('reviews', CupelKit.uid('r'), data);
  if (s.status === 'submitted') await patch('submissions', s.id, { status: 'review' });
  const c = get('candidates', s.candidateId); if (c && FUNNEL.indexOf(c.stage) < FUNNEL.indexOf('review') && !['hold', 'rejected', 'withdrawn'].includes(c.stage)) await setStage(c, 'review');
  S.reviewing = null; toast('Review saved.'); paint();
}
async function aiDraft(sid, btn) {
  const s = get('submissions', sid); const role = CupelKit.role(s.roleId); const form = btn.closest('form'); const note = $('#aiNote');
  btn.disabled = true; note.textContent = 'Claude is reading the submission…';
  const prompt = 'You help a human reviewer grade an expert assessment for the role "' + role.title + '". Grade strictly against the rubric; the human makes the final decision. Be sceptical and specific.\n\nRUBRIC (integer scores 0 to 4):\n' +
    role.rubric.map(c => c.id + ' ' + c.name + ' (weight ' + c.weight + '%, part ' + c.part + '): ' + c.anchors.map((a, i) => i + '=' + a).join('; ')).join('\n') +
    '\n\nPART 1 ANSWER KEY (planted issues):\n' + role.key.defects.map(d => d.id + ': ' + d.text).join('\n') + '\nReviewer notes: ' + role.key.notes +
    '\n\nPART 1 BRIEF:\n' + role.parts[0].prompt + '\n' + role.parts[0].material + '\n\nPART 2 BRIEF:\n' + role.parts[1].prompt +
    '\n\nCANDIDATE PART 1 ANSWER:\n' + ((s.answers || {}).p1 || '(none)') + '\n\nCANDIDATE PART 2 ANSWER:\n' + ((s.answers || {}).p2 || '(none)') + '\n\nLINKS: ' + (s.links || []).join(' ') +
    '\n\nReturn only JSON with this shape: {"found":["d1"],"scores":{"c1":0},"notes":{"c1":"one sentence of evidence"},"summary":"two or three sentences","followUps":["three questions that test whether the candidate wrote this themselves"],"concerns":["anything that suggests copied or AI-written work, or say none"]}';
  try {
    const res = await SAMPLE(prompt, { modelTier: 'complex' });
    const t = res.text || ''; const j = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1));
    (j.found || []).forEach(id => { const el = form.querySelector('input[name="found"][value="' + id + '"]'); if (el) el.checked = true; });
    Object.entries(j.scores || {}).forEach(([k, v]) => { const el = form.querySelector('input[name="s-' + k + '"][value="' + Math.max(0, Math.min(4, Math.round(v))) + '"]'); if (el) el.checked = true; });
    Object.entries(j.notes || {}).forEach(([k, v]) => { const el = form.elements['n-' + k]; if (el && !el.value) el.value = v; });
    if (j.summary && !form.elements.summary.value) form.elements.summary.value = j.summary + (j.concerns && j.concerns.length ? '\nClaude flagged: ' + j.concerns.join('; ') : '');
    if (j.followUps && !form.elements.followUps.value) form.elements.followUps.value = j.followUps.map((q, i) => (i + 1) + '. ' + q).join('\n');
    form.dataset.ai = '1'; onReviewInput(form); note.textContent = 'Draft filled in. Check every score before you save.';
  } catch (e) {
    note.textContent = e && e.code === 'rate_limited' ? 'Claude is busy. Try again in a minute.' : e && e.code === 'not_granted' ? 'Claude is not available on this page.' : 'Claude could not draft this one. Score it by hand.';
  } finally { btn.disabled = false; }
}
function mDecide(sid) {
  const s = get('submissions', sid); const r = subScore(s); const c = get('candidates', s.candidateId);
  return '<button class="btn small x" data-a="close">Close</button><h1>Decide ' + esc(s.code) + '</h1><p class="sub">' + esc(nameOf(c)) + '. Final score ' + CupelKit.num1(r.score) + ' from ' + r.rv.length + ' review' + (r.rv.length > 1 ? 's' : '') + '. ' + (r.level ? 'Meets the ' + esc(r.level.label) + ' bar.' : 'Below the passport bar.') + '</p>' +
    r.rv.map(x => '<p class="small"><b>' + esc(S.profiles[x.reviewerId] || 'Reviewer') + '</b> recommends ' + esc({ advance: 'the follow-up call', hold: 'a hold', reject: 'not now' }[x.rec] || '—') + '. ' + esc(x.summary || '') + '</p>').join('') +
    '<div class="actions"><button class="btn" data-a="decision" data-v="followup" data-id="' + sid + '">Book the follow-up call</button><button class="btn primary" data-a="decision" data-v="passed" data-id="' + sid + '"' + (r.level ? '' : ' disabled') + '>Pass</button><button class="btn" data-a="decision" data-v="hold" data-id="' + sid + '">Hold</button><button class="btn" data-a="decision" data-v="rejected" data-id="' + sid + '">Not now</button></div>';
}

/* ---------- passports ---------- */
function vPassports() {
  const P = all('passports').sort((a, b) => (b.issuedAt || '').localeCompare(a.issuedAt || ''));
  return top('Passports', 'A passport records what an expert proved, who checked it and when. Pod sheets show buyers the code, never the name.') +
    (P.length ? '<div class="tablewrap"><table><thead><tr><th>Number</th><th>Expert</th><th>Role</th><th>Level</th><th class="num">Score</th><th class="num">Reviews</th><th>Issued</th><th>Status</th></tr></thead><tbody>' + P.map(p => { const c = get('candidates', p.candidateId); return '<tr class="click" data-a="pp" data-id="' + p.id + '"><td class="code">' + esc(p.number) + '</td><td>' + esc(nameOf(c)) + '</td><td>' + esc((CupelKit.role(p.roleId) || {}).title || '') + '</td><td>' + levelChip({ id: p.level, label: p.levelLabel }) + '</td><td class="num">' + CupelKit.num1(p.score) + '</td><td class="num">' + esc(p.reviewers) + '</td><td>' + CupelKit.fmtDate(p.issuedAt) + '</td><td>' + (p.status === 'revoked' ? '<span class="chip bad">Revoked</span>' : '<span class="chip good">Active</span>') + '</td></tr>'; }).join('') + '</tbody></table></div>' : '<div class="empty">No passports yet. Pass an expert, then issue one from their record.</div>');
}
function passportHTML(p, forExport) {
  const c = get('candidates', p.candidateId) || {}; const role = CupelKit.role(p.roleId) || roles[0];
  const st = all('deliveries').filter(d => d.expertId === p.candidateId); const acc = st.filter(d => d.qa === 'accepted').length, dec = st.filter(d => d.qa !== 'pending').length;
  const who = p.showName && c.name ? c.name : 'Expert ' + (c.code || '');
  return '<div class="passport">' + (forExport ? '<img alt="" src="' + guillocheURL() + '" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.9">' : '<canvas data-g="1"></canvas>') +
    '<div class="pp-head"><b>Cupel expert passport</b><span class="code">No. ' + esc(p.number) + '</span></div><div class="pp-name">' + esc(who) + '</div><div>' + esc(role.title) + ', ' + esc(p.levelLabel) + ' level</div>' +
    '<div style="margin:14px 0">' + CupelKit.hallmarks(CupelKit.passportMarks(role.mark, p.score, p.reviewers, p.issuedAt)) + '</div>' +
    role.rubric.map(cr => scoreBar(cr.name, (p.scores || {})[cr.id])).join('') +
    '<p style="max-width:62ch">' + esc(p.evidence || '') + '</p><dl class="kv small"><dt>Weighted score</dt><dd>' + CupelKit.num1(p.score) + ' of 4</dd><dt>Independent reviews</dt><dd>' + esc(p.reviewers) + ', blind to identity</dd><dt>Assessment</dt><dd>' + esc(role.title) + ', version ' + esc(p.bankVersion || B.version) + '</dd><dt>Issued</dt><dd>' + CupelKit.fmtDate(p.issuedAt) + '</dd><dt>Delivery record</dt><dd>' + (dec ? acc + ' of ' + dec + ' checked tasks accepted' : 'No pilot tasks yet') + '</dd><dt>Status</dt><dd>' + (p.status === 'revoked' ? 'Revoked' : 'Active') + '</dd></dl></div>';
}
function mPassport(id) {
  const p = get('passports', id);
  return '<button class="btn small x" data-a="close">Close</button><h1>Passport ' + esc(p.number) + '</h1><p class="sub">Send the file to the expert, or attach it to a pod sheet.</p>' + passportHTML(p) +
    '<div class="actions">' + (DL ? '<button class="btn primary" data-a="dlPassport" data-id="' + id + '">Download passport</button>' : '') + '<button class="btn" data-a="copyPassport" data-id="' + id + '">Copy summary</button><button class="btn ghost" data-a="revoke" data-id="' + id + '">' + (p.status === 'revoked' ? 'Restore' : 'Revoke') + '</button></div>';
}
function mIssue(cid) {
  const c = get('candidates', cid); const b = bestFor(cid); const role = CupelKit.role(c.roleId);
  const ev = b.rv.map(r => r.summary).filter(Boolean).join(' ');
  return '<button class="btn small x" data-a="close">Close</button><h1>Issue a passport</h1><p class="sub">' + esc(nameOf(c)) + ', ' + esc(role.title) + '. Score ' + CupelKit.num1(b.score) + ' from ' + b.rv.length + ' review' + (b.rv.length > 1 ? 's' : '') + ', ' + esc(b.level.label) + ' level.' + (b.rv.length < 2 ? ' Only one review so far: the passport will say so.' : '') + '</p>' +
    '<form data-form="issue" data-id="' + cid + '" data-hold><label class="fld wide" for="iss-ev"><span>Evidence statement buyers will read</span><textarea id="iss-ev" name="evidence" style="min-height:120px">' + esc(ev) + '</textarea><small>Two or three factual sentences on what the work showed. No praise words.</small></label>' +
    '<label class="check" style="margin-top:10px"><input type="checkbox" name="showName" checked> Show the expert\'s name on their copy</label>' +
    '<div class="actions"><button class="btn primary" type="submit">Issue passport</button>' + (SAMPLE ? '<button class="btn" type="button" data-a="aiEvidence" data-id="' + cid + '">Tighten with Claude</button>' : '') + '<button class="btn" type="button" data-a="close">Cancel</button></div></form>';
}

/* ---------- buyers ---------- */
function vBuyers() {
  const Bu = all('buyers');
  return top('Buyers', 'AI labs, data vendors and evaluation teams, from first contact to repeat work.', '<button class="btn" data-a="importBuyer">Import pilot request</button><button class="btn primary" data-a="newBuyer">Add buyer</button>') +
    (Bu.length ? '<div class="board">' + BSTAGES.map(st => { const L = Bu.filter(b => b.stage === st[0]); return '<div class="col"><h3><span>' + st[1] + '</span><span>' + L.length + '</span></h3>' + L.map(b => '<div class="card" data-a="buyer" data-id="' + b.id + '" tabindex="0" role="button"><b>' + esc(b.org) + '</b><span class="muted">' + esc(b.type || '') + '</span>' + (b.nextStep ? '<div class="small">' + esc(b.nextStep) + (b.nextDate ? ', ' + CupelKit.fmtDate(b.nextDate) : '') + '</div>' : '') + (b.example ? '<span class="chip">Example</span>' : '') + '</div>').join('') + '</div>'; }).join('') + '</div>' : '<div class="empty">No buyers yet. Add the first ten teams you would most like to work with.</div>');
}
function dBuyer(b) {
  const P = all('pilots').filter(p => p.buyerId === b.id);
  return '<button class="btn small x" data-a="close">Close</button><div class="muted">' + esc(b.type || '') + '</div><h1>' + esc(b.org) + '</h1><p class="sub">' + esc([b.contactName, b.contactRole].filter(Boolean).join(', ')) + '</p>' +
    '<div class="row"><label class="fld" for="bstageSel" style="min-width:220px"><span>Stage</span><select id="bstageSel" data-id="' + b.id + '">' + BSTAGES.map(s => '<option value="' + s[0] + '"' + (b.stage === s[0] ? ' selected' : '') + '>' + s[1] + '</option>').join('') + '</select></label></div>' +
    '<div class="actions"><button class="btn" data-a="outreach" data-id="' + b.id + '">Copy first email</button><button class="btn" data-a="editBuyer" data-id="' + b.id + '">Edit</button><button class="btn primary" data-a="newPilot" data-id="' + b.id + '">Plan a pilot</button></div>' +
    '<section class="sect"><dl class="kv"><dt>Email</dt><dd>' + esc(b.contactEmail || '—') + '</dd><dt>Deal size</dt><dd>' + CupelKit.fmtMoney(b.value, ws().currency) + '</dd><dt>Next step</dt><dd>' + esc(b.nextStep || '—') + (b.nextDate ? ', ' + CupelKit.fmtDate(b.nextDate) : '') + '</dd><dt>How we met</dt><dd>' + esc(b.source || '—') + '</dd><dt>Needs</dt><dd style="white-space:pre-wrap">' + esc(b.needs || '—') + '</dd><dt>Notes</dt><dd style="white-space:pre-wrap">' + esc(b.notes || '—') + '</dd></dl></section>' +
    '<section class="sect"><h2>Pilots</h2>' + (P.length ? '<ul class="todo">' + P.map(p => '<li><a href="#pilots" data-a="pilot" data-id="' + p.id + '">' + esc(p.name) + '</a><span class="muted small">' + esc(label(PSTAT, p.status)) + '</span></li>').join('') + '</ul>' : '<p class="muted">None yet.</p>') + '</section>' +
    '<div class="actions"><button class="btn ghost" data-a="delBuyer" data-id="' + b.id + '">Delete buyer</button></div>';
}

/* ---------- pilots ---------- */
function vPilots() {
  const P = all('pilots').sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  return top('Pilots', 'Each pilot is a pod of passed experts working to the buyer\'s acceptance check.', '<button class="btn primary" data-a="newPilot">Plan a pilot</button>') +
    (P.length ? '<div class="tablewrap"><table><thead><tr><th>Pilot</th><th>Buyer</th><th>Work</th><th>Status</th><th class="num">Team</th><th class="num">Accepted</th><th class="num">Acceptance</th><th class="num">Billable</th></tr></thead><tbody>' + P.map(p => { const s = pilotStats(p); const b = get('buyers', p.buyerId); return '<tr class="click" data-a="pilot" data-id="' + p.id + '"><td>' + esc(p.name) + '</td><td>' + esc(b ? b.org : '—') + '</td><td>' + esc((CupelKit.role(p.workType) || {}).title || '') + '</td><td><span class="chip ' + (p.status === 'active' ? 'good' : p.status === 'cancelled' ? 'bad' : '') + '">' + esc(label(PSTAT, p.status)) + '</span></td><td class="num">' + (p.members || []).length + '</td><td class="num">' + s.acc + (p.targetTasks ? ' of ' + p.targetTasks : '') + '</td><td class="num">' + CupelKit.pct(s.rate) + '</td><td class="num">' + CupelKit.fmtMoney(s.billable, ws().currency) + '</td></tr>'; }).join('') + '</tbody></table></div>' : '<div class="empty">No pilots yet. Plan one from a buyer\'s record.</div>');
}
function vPilot(id) {
  const p = get('pilots', id); if (!p) { S.pilot = null; return vPilots(); }
  const s = pilotStats(p); const b = get('buyers', p.buyerId); const cur = ws().currency;
  const team = (p.members || []).map(m => get('candidates', m)).filter(Boolean);
  const pool = all('candidates').filter(c => ['passed', 'active'].includes(c.stage) && !(p.members || []).includes(c.id));
  const target = Number(p.acceptanceTarget) || ws().acceptanceTarget;
  return top(p.name, esc(b ? b.org : 'No buyer') + ', ' + esc((CupelKit.role(p.workType) || {}).title || '') + (p.start ? ', from ' + CupelKit.fmtDate(p.start) : '') + (p.weeks ? ' for ' + esc(p.weeks) + ' weeks' : ''), '<button class="btn" data-a="pilotsBack">All pilots</button><button class="btn" data-a="editPilot" data-id="' + p.id + '">Edit terms</button>') +
    '<div class="grid g4">' + tile(String(s.acc) + (p.targetTasks ? ' of ' + p.targetTasks : ''), 'Accepted tasks', s.n + ' submitted') + tile(CupelKit.pct(s.rate), 'Acceptance', 'Target ' + target + '%') + tile(CupelKit.fmtMoney(s.billable, cur), 'Billable', p.pricing === 'task' ? 'Per accepted task' : s.hours + ' expert hours') + tile(CupelKit.fmtMoney(s.margin, cur), 'Gross margin', s.billable ? CupelKit.pct(s.margin / s.billable) + ' of billable' : '') + '</div>' +
    '<div class="grid g2" style="margin-top:16px"><section class="box"><div class="spread"><h2>Team</h2><span class="muted small">' + team.length + ' experts</span></div>' + (team.length ? '<ul class="todo">' + team.map(c => { const bb = bestFor(c.id); return '<li><span><span class="code">' + esc(c.code) + '</span> ' + esc(S.showNames ? c.name : '') + ' ' + levelChip(bb && bb.level) + '</span><button class="btn small ghost" data-a="unteam" data-id="' + c.id + '">Remove</button></li>'; }).join('') + '</ul>' : '<p class="muted">Add passed experts to form the pod.</p>') +
    (pool.length ? '<div class="row" style="margin-top:10px"><select id="teamAdd" aria-label="Add an expert">' + pool.map(c => '<option value="' + c.id + '">' + esc(c.code + ' ' + (S.showNames ? c.name : '') + ' (' + ((CupelKit.role(c.roleId) || {}).mark || '') + ')') + '</option>').join('') + '</select><button class="btn" data-a="team" data-id="' + p.id + '">Add to team</button></div>' : '') + '</section>' +
    '<section class="box"><h2>Documents for the buyer</h2><p class="muted small">Pod sheets use expert codes and passport evidence only. Proposals use the terms on this pilot.</p><div class="actions">' + (DL ? '<button class="btn primary" data-a="dlDoc" data-v="pod" data-id="' + p.id + '">Download pod sheet</button><button class="btn" data-a="dlDoc" data-v="proposal" data-id="' + p.id + '">Download proposal</button>' : '') + '<button class="btn" data-a="copyDoc" data-v="pod" data-id="' + p.id + '">Copy pod sheet</button><button class="btn" data-a="copyDoc" data-v="proposal" data-id="' + p.id + '">Copy proposal</button><button class="btn" data-a="copyDoc" data-v="report" data-id="' + p.id + '">Copy weekly report</button></div>' +
    (Object.keys(s.tags).length ? '<h3 style="margin-top:14px">Defects found by the buyer\'s checks</h3><div class="bars">' + Object.entries(s.tags).sort((a, b) => b[1] - a[1]).map(t => '<div class="bar"><span>' + esc(t[0]) + '</span><span class="t"><i style="width:' + (t[1] / Math.max(1, s.n) * 100) + '%"></i></span><span class="v">' + t[1] + '</span></div>').join('') + '</div>' : '') + '</section></div>' +
    '<section class="box" style="margin-top:16px"><h2>Task log</h2><form data-form="delivery" data-id="' + p.id + '" class="fgrid six">' +
    '<label class="fld" for="dl-expert"><span>Expert</span><select id="dl-expert" name="expertId">' + team.map(c => '<option value="' + c.id + '">' + esc(c.code) + '</option>').join('') + '</select></label>' +
    '<label class="fld" for="dl-ref"><span>Task reference</span><input id="dl-ref" name="ref" type="text" placeholder="Your own label" required></label><label class="fld" for="dl-hours"><span>Hours</span><input id="dl-hours" name="hours" type="number" step="0.25" min="0"></label>' +
    '<label class="fld" for="dl-qa"><span>Buyer check</span><select id="dl-qa" name="qa">' + QA.map(q => '<option value="' + q[0] + '">' + q[1] + '</option>').join('') + '</select></label><label class="fld" for="dl-tag"><span>Defect</span><select id="dl-tag" name="tag"><option value="">None</option>' + TAGS.map(t => '<option>' + t + '</option>').join('') + '</select></label>' +
    '<div><button class="btn primary" type="submit"' + (team.length ? '' : ' disabled') + '>Log task</button></div></form><p class="muted small">Log only your own labels and outcomes. Keep the buyer\'s task content in the buyer\'s systems.</p>' +
    (s.d.length ? '<div class="tablewrap" style="margin-top:10px"><table><thead><tr><th>Logged</th><th>Expert</th><th>Task</th><th class="num">Hours</th><th>Buyer check</th><th>Defect</th><th></th></tr></thead><tbody>' + s.d.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')).map(d => { const c = get('candidates', d.expertId); return '<tr><td>' + CupelKit.fmtDate(d.createdAt) + '</td><td class="code">' + esc(c ? c.code : '?') + '</td><td>' + esc(d.ref) + '</td><td class="num">' + esc(d.hours || '') + '</td><td><select data-qa="' + d.id + '" aria-label="Buyer check for ' + esc(d.ref) + '">' + QA.map(q => '<option value="' + q[0] + '"' + (d.qa === q[0] ? ' selected' : '') + '>' + q[1] + '</option>').join('') + '</select></td><td>' + esc((d.tags || []).join(', ')) + '</td><td><button class="btn small ghost" data-a="delDelivery" data-id="' + d.id + '">Remove</button></td></tr>'; }).join('') + '</tbody></table></div>' : '') + '</section>';
}

/* ---------- economics ---------- */
let ECON = null;
function econDefaults() { const w = ws(); return { model: 'hour', experts: 10, hours: 15, weeks: 2, billRate: w.billRate, payRate: w.payRate, reviewRate: w.reviewRate, qaRatio: w.qaRatio, feePct: w.feePct, tooling: w.toolingMonthly, taskPrice: 600, hoursPerTask: 4, acceptance: 85 }; }
function econCalc(e) {
  const H = e.experts * e.hours * e.weeks; const tasks = H / Math.max(0.1, e.hoursPerTask); const acc = tasks * e.acceptance / 100;
  const revenue = e.model === 'task' ? acc * e.taskPrice : H * e.billRate;
  const pay = H * e.payRate, qa = H * e.qaRatio * e.reviewRate, fees = revenue * e.feePct / 100, tools = e.tooling * Math.max(1, e.weeks / 4.33);
  const margin = revenue - pay - qa - fees - tools;
  const costPerAcc = acc ? (pay + qa + tools) / acc : null; const breakEvenAcc = e.model === 'task' && e.taskPrice ? (pay + qa + tools) / (tasks * e.taskPrice * (1 - e.feePct / 100)) : null;
  return { H, tasks, acc, revenue, pay, qa, fees, tools, margin, mpct: revenue ? margin / revenue : null, costPerAcc, breakEvenAcc };
}
function vEconomics() {
  const e = ECON || (ECON = econDefaults()); const r = econCalc(e); const cur = ws().currency;
  const inp = (k, l, step) => '<label class="fld" for="ec-' + k + '"><span>' + l + '</span><input id="ec-' + k + '" data-econ="' + k + '" type="number" step="' + (step || 1) + '" value="' + esc(e[k]) + '"></label>';
  const accs = [60, 70, 80, 90, 95];
  const sens = e.model === 'task' ? '<table class="sens"><thead><tr><th>Acceptance</th>' + accs.map(a => '<th class="num">' + a + '%</th>').join('') + '</tr></thead><tbody><tr><td>Margin</td>' + accs.map(a => { const x = econCalc(Object.assign({}, e, { acceptance: a })); return '<td>' + CupelKit.pct(x.mpct) + '</td>'; }).join('') + '</tr></tbody></table>' :
    '<table class="sens"><thead><tr><th>Bill rate</th>' + [0.85, 1, 1.15, 1.3].map(f => '<th class="num">' + CupelKit.fmtMoney(e.billRate * f, cur) + '</th>').join('') + '</tr></thead><tbody><tr><td>Margin</td>' + [0.85, 1, 1.15, 1.3].map(f => { const x = econCalc(Object.assign({}, e, { billRate: e.billRate * f })); return '<td>' + CupelKit.pct(x.mpct) + '</td>'; }).join('') + '</tr></tbody></table>';
  return top('Economics', 'Model a pod before you quote it. Every input is a hypothesis until a pilot replaces it with real numbers.') +
    '<div class="grid g2 calc"><section class="box" data-hold-soft><h2>Inputs</h2><div class="fgrid"><label class="fld" for="ec-model"><span>Pricing</span><select id="ec-model" data-econ="model"><option value="hour"' + (e.model === 'hour' ? ' selected' : '') + '>Per expert hour</option><option value="task"' + (e.model === 'task' ? ' selected' : '') + '>Per accepted task</option></select></label>' +
    inp('experts', 'Experts in the pod') + inp('hours', 'Hours per expert per week') + inp('weeks', 'Weeks') + inp('billRate', 'Bill rate per hour') + inp('taskPrice', 'Price per accepted task') + inp('hoursPerTask', 'Expert hours per task', 0.5) + inp('acceptance', 'Acceptance rate (%)') + inp('payRate', 'Expert pay per hour') + inp('reviewRate', 'Reviewer pay per hour') + inp('qaRatio', 'Review hours per expert hour', 0.01) + inp('feePct', 'Payment and payout fees (%)', 0.1) + inp('tooling', 'Tools per month') + '</div><div class="actions"><button class="btn" data-a="econSave">Save rates as defaults</button><button class="btn ghost" data-a="econReset">Reset</button></div></section>' +
    '<section class="box"><h2>Result</h2><div class="out"><span>Expert hours</span><b>' + Math.round(r.H).toLocaleString() + '</b><span>Tasks attempted</span><b>' + Math.round(r.tasks) + '</b><span>Tasks accepted</span><b>' + Math.round(r.acc) + '</b><span>Revenue</span><b>' + CupelKit.fmtMoney(r.revenue, cur) + '</b><span>Expert pay</span><b>' + CupelKit.fmtMoney(r.pay, cur) + '</b><span>Review and QA</span><b>' + CupelKit.fmtMoney(r.qa, cur) + '</b><span>Fees</span><b>' + CupelKit.fmtMoney(r.fees, cur) + '</b><span>Tools</span><b>' + CupelKit.fmtMoney(r.tools, cur) + '</b><span class="big">Gross margin</span><b class="big">' + CupelKit.fmtMoney(r.margin, cur) + ' (' + CupelKit.pct(r.mpct) + ')</b><span>Cost per accepted task</span><b>' + CupelKit.fmtMoney(r.costPerAcc, cur) + '</b>' + (r.breakEvenAcc != null ? '<span>Break-even acceptance</span><b>' + CupelKit.pct(r.breakEvenAcc) + '</b>' : '') + '</div><h3 style="margin-top:16px">Sensitivity</h3><div class="tablewrap">' + sens + '</div><p class="muted small">Per-task pricing moves the acceptance risk onto you, so quote it only once a pilot shows your real acceptance rate.</p></section></div>';
}

/* ---------- assessments ---------- */
function vAssessments() {
  const r = CupelKit.role(S.role) || roles[0];
  return top('Assessments', 'The live bank, version ' + esc(B.version) + '. Answer keys show only here, never on the public site.', '<button class="btn" data-a="copyBrief" data-id="' + r.id + '">Copy brief as text</button>') +
    '<div class="tabs" role="tablist">' + roles.map(x => '<button role="tab" aria-selected="' + (x.id === r.id) + '" data-a="role" data-v="' + x.id + '">' + esc(x.title) + '</button>').join('') + '</div>' +
    '<div class="grid g2"><section class="box"><h2>' + esc(r.title) + '</h2><p>' + esc(r.who) + '</p><p class="muted">About ' + Math.round(r.minutes / 60 * 10) / 10 + ' hours in total.</p><h3>What good work looks like</h3><ul>' + r.goodLooksLike.map(g => '<li>' + esc(g) + '</li>').join('') + '</ul></section>' +
    '<section class="box"><h2>Answer key for Part 1</h2><ol class="small">' + r.key.defects.map(d => '<li>' + esc(d.text) + '</li>').join('') + '</ol><p class="small muted">' + esc(r.key.notes) + '</p></section></div>' +
    r.parts.map(p => '<section class="box sect"><h2>' + esc(p.title) + '</h2><p class="muted small">About ' + p.minutes + ' minutes</p><p>' + esc(p.prompt) + '</p>' + (p.material ? '<pre class="mat">' + esc(p.material) + '</pre>' : '') + '</section>').join('') +
    '<section class="box sect"><h2>Rubric</h2><div class="tablewrap"><table><thead><tr><th>Criterion</th><th class="num">Weight</th>' + [0, 1, 2, 3, 4].map(n => '<th>' + n + '</th>').join('') + '</tr></thead><tbody>' + r.rubric.map(c => '<tr><td><b>' + esc(c.name) + '</b><div class="muted small">' + (c.part === 'p1' ? 'Part 1' : 'Part 2') + '</div></td><td class="num">' + c.weight + '%</td>' + c.anchors.map(a => '<td class="small">' + esc(a) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div><p class="small muted">Passport bars: Senior from ' + B.levels[0].min + ', Verified from ' + B.levels[1].min + ', and Part 1 detection must average at least 2.</p></section>';
}
function briefText(r) {
  return 'Cupel assessment: ' + r.title + ' (version ' + B.version + ')\nAbout ' + Math.round(r.minutes / 60 * 10) / 10 + ' hours in total.\n\n' + r.parts.map(p => p.title + ' (about ' + p.minutes + ' minutes)\n' + p.prompt + (p.material ? '\n\n' + p.material : '')).join('\n\n') + '\n\nRules\n' + B.policy.ai + '\n' + B.policy.nda + '\n' + B.policy.privacy + '\n';
}

/* ---------- workspace ---------- */
function vWorkspace() {
  const ex = COLS.reduce((n, c) => n + all(c).filter(x => x.example).length, 0);
  return top('Workspace', 'Company details, default rates and your data.') +
    '<div class="grid g2"><section class="box"><h2>Settings</h2>' + formHTML('workspace', F.workspace, ws(), 'Save settings').replace('data-hold', '') + '</section>' +
    '<section class="box"><h2>Your data</h2><p>' + COLS.map(c => all(c).length + ' ' + c).join(', ') + '.</p><p class="muted small">Only you, and people you invite to this console as Editors, can open these records. Share the console by email invitation, not by public link: a public link turns off Editor access for people outside your account.</p><div class="actions">' + (DL ? '<button class="btn" data-a="exportJson">Download all data</button>' : '') + '<button class="btn" data-a="copyJson">Copy all data</button>' + (ex ? '<button class="btn" data-a="clearEx">Remove ' + ex + ' example records</button>' : '') + '</div></section></div>';
}

/* ---------- drawers and modals ---------- */
function drawer() {
  const d = S.drawer; if (!d) return '';
  if (d.type === 'cand') { const c = get('candidates', d.id); return c ? dCandidate(c) : '<p>Record removed.</p>'; }
  if (d.type === 'buyer') { const b = get('buyers', d.id); return b ? dBuyer(b) : '<p>Record removed.</p>'; }
  return d.html || '';
}
function openDrawer(d) { S.drawer = d; S.modal = null; const ov = $('#overlay'); ov.innerHTML = '<div class="scrim" data-a="close"></div><aside class="drawer" role="dialog" aria-modal="true" aria-label="Details">' + drawer() + '</aside>'; focusFirst(ov); requestAnimationFrame(drawCanvases); }
function openModal(html, wide) { S.modal = true; S.drawer = null; const ov = $('#overlay'); ov.innerHTML = '<div class="scrim" data-a="close"></div><div class="modal' + (wide ? ' wide' : '') + '" role="dialog" aria-modal="true">' + html + '</div>'; focusFirst(ov); requestAnimationFrame(drawCanvases); }
function closeAll() { S.drawer = null; S.modal = null; $('#overlay').innerHTML = ''; paint(); }
function focusFirst(el) { const f = el.querySelector('textarea, input:not([type=hidden]), select, button'); if (f) f.focus({ preventScroll: true }); }
let tt = 0; function toast(m) { let t = $('#toast'); t.textContent = m; t.classList.remove('hide'); clearTimeout(tt); tt = setTimeout(() => t.classList.add('hide'), 3200); }
async function copy(text, what) {
  try { await navigator.clipboard.writeText(text); toast((what || 'Text') + ' copied.'); }
  catch (e) { openModal('<button class="btn small x" data-a="close">Close</button><h1>Copy ' + esc((what || 'text').toLowerCase()) + '</h1><p class="sub">Your browser blocked copying. Select the text below and copy it.</p><textarea style="min-height:300px" readonly onfocus="this.select()">' + esc(text) + '</textarea>'); }
}
async function save(filename, data) {
  if (!DL) { toast('Downloads are not available here. Use Copy instead.'); return; }
  try { await DL.save({ filename, data }); toast('Saved ' + filename + '.'); }
  catch (e) { if (e && e.code === 'declined') return; toast(e && e.code === 'rate_limited' ? 'A download is already waiting for you to confirm.' : 'This download could not be offered here.'); }
}

/* ---------- documents ---------- */
function docShell(title, body) {
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(title) + '</title><style>' +
    'body{margin:0;background:#EEF1F4;color:#16202C;font:15px/1.55 Archivo,ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif}.page{max-width:820px;margin:28px auto;padding:34px;background:#fff;border:1px solid #CCD4DD;border-radius:12px}h1{font-size:26px;margin:0 0 4px}h2{font-size:17px;margin:26px 0 8px}p{max-width:68ch}.muted{color:#5B6776}table{border-collapse:collapse;width:100%;font-size:14px}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #CCD4DD;vertical-align:top}th{color:#5B6776;font-weight:600}.num{text-align:right;font-variant-numeric:tabular-nums}.passport{position:relative;border:1px solid #CCD4DD;border-radius:12px;padding:24px;overflow:hidden;background:#F9FAFB}.passport>*{position:relative}.pp-head{display:flex;justify-content:space-between}.pp-name{font-size:24px;font-weight:700;margin:8px 0 2px}.scorebar{display:grid;grid-template-columns:180px 1fr 36px;gap:10px;align-items:center;font-size:13.5px;margin:4px 0}.scorebar .t{height:8px;background:#E3E8EE;border-radius:4px;overflow:hidden}.scorebar .t i{display:block;height:100%;background:#8E1B3A}.kv{display:grid;grid-template-columns:170px 1fr;gap:4px 12px}.kv dt{color:#5B6776}.kv dd{margin:0}.hm-strip{display:inline-flex;gap:6px}.hm-o{fill:#E3E8EE;stroke:#16202C;stroke-width:2.6}.hm-i{fill:none;stroke:#16202C;stroke-width:1;opacity:.45}.hm-t{fill:#16202C;font-weight:800;font-family:Archivo,ui-sans-serif,system-ui,sans-serif}.chip{display:inline-block;padding:1px 8px;border-radius:999px;background:#E3EBF6;color:#2C5E9E;font-size:12.5px;font-weight:600}.code{font-variant-numeric:tabular-nums;font-weight:650}@media print{body{background:#fff}.page{border:0;margin:0}}' +
    '</style></head><body><div class="page">' + body + '<p class="muted" style="margin-top:30px;font-size:12.5px">' + esc(ws().org) + (ws().contactEmail ? ', ' + esc(ws().contactEmail) : '') + '. Generated ' + CupelKit.fmtDate(now()) + '.</p></div></body></html>';
}
function podSheet(p, asText) {
  const b = get('buyers', p.buyerId) || {}; const role = CupelKit.role(p.workType) || roles[0];
  const team = (p.members || []).map(id => get('candidates', id)).filter(Boolean).map(c => { const pp = all('passports').find(x => x.candidateId === c.id && x.status !== 'revoked'); const bb = bestFor(c.id); return { c, pp, bb, role: CupelKit.role(c.roleId) }; });
  if (asText) return 'Pod sheet: ' + p.name + '\nFor ' + (b.org || '') + '. Work: ' + role.title + '.\n\n' + team.map(t => t.c.code + ', ' + (t.role ? t.role.title : '') + ', ' + (t.pp ? t.pp.levelLabel + ' level, passport ' + t.pp.number : (t.bb && t.bb.level ? t.bb.level.label + ' level' : 'not yet passported')) + ', score ' + CupelKit.num1(t.pp ? t.pp.score : t.bb && t.bb.score) + ' of 4' + (t.c.hours ? ', ' + t.c.hours + ' hours a week' : '') + '.\n  ' + ((t.pp && t.pp.evidence) || '')).join('\n') + '\n\nHow each expert was vetted: a practical assessment with a planted-defect review and an original task, two blind reviews against a weighted rubric, a live follow-up call on their own work, and a passport that records the result.\n';
  return docShell('Pod sheet: ' + p.name, '<h1>Pod sheet</h1><p class="muted">' + esc(p.name) + ' for ' + esc(b.org || '') + '. Work type: ' + esc(role.title) + '.</p><table><thead><tr><th>Expert</th><th>Role</th><th>Level</th><th class="num">Score</th><th class="num">Hours a week</th><th>Evidence</th></tr></thead><tbody>' +
    team.map(t => '<tr><td class="code">' + esc(t.c.code) + (t.pp ? '<div class="muted">' + esc(t.pp.number) + '</div>' : '') + '</td><td>' + esc(t.role ? t.role.title : '') + '</td><td>' + esc(t.pp ? t.pp.levelLabel : (t.bb && t.bb.level ? t.bb.level.label : 'Pending')) + '</td><td class="num">' + CupelKit.num1(t.pp ? t.pp.score : t.bb && t.bb.score) + '</td><td class="num">' + esc(t.c.hours || '') + '</td><td>' + esc((t.pp && t.pp.evidence) || '') + '</td></tr>').join('') + '</tbody></table>' +
    '<h2>How every expert was vetted</h2><p>Each expert completed a practical assessment for their role: a planted-defect review scored against a fixed answer key, and an original task of their own. Two reviewers scored the work blind to identity against a weighted rubric; splits of two points or more were settled before any decision. A live follow-up call tested that the expert could defend their own choices. The passport records the scores, the reviewers and the date.</p>' +
    '<h2>Rules every expert works under</h2><p>No AI-written submissions. No reuse of any client\'s material. Work stays in your systems; we keep only our own task labels and outcomes.</p>');
}
function proposal(p, asText) {
  const b = get('buyers', p.buyerId) || {}; const role = CupelKit.role(p.workType) || roles[0]; const cur = ws().currency; const team = (p.members || []).length;
  const est = p.pricing === 'task' ? (Number(p.targetTasks) || 0) * (Number(p.taskPrice) || 0) : team * 15 * (Number(p.weeks) || 2) * (Number(p.billRate) || 0);
  const price = p.pricing === 'task' ? CupelKit.fmtMoney(p.taskPrice, cur) + ' per accepted task' : CupelKit.fmtMoney(p.billRate, cur) + ' per expert hour';
  const lines = [['Scope', p.scope || role.short], ['Team', team + ' vetted experts (' + role.title + '), plus a Cupel reviewer on every task'], ['Timing', (p.start ? 'Starting ' + CupelKit.fmtDate(p.start) + ', ' : '') + (p.weeks || 2) + ' weeks'], ['Volume', p.targetTasks ? p.targetTasks + ' accepted tasks' : 'Agreed on the scoping call'], ['Quality', 'Every task passes our internal review before it reaches you. Target acceptance on your checks: ' + (p.acceptanceTarget || ws().acceptanceTarget) + '%. ' + ws().reworkPolicy], ['Security', 'NDA with every expert, no AI-written submissions, no reuse of client material, access limited to named experts, and your task content stays in your systems.'], ['Price', price + '. Estimated pilot total ' + CupelKit.fmtMoney(est, cur) + '.'], ['Reporting', 'A weekly report: tasks submitted and accepted, acceptance rate, defects found by your checks and what we changed.']];
  if (asText) return 'Pilot proposal for ' + (b.org || '') + ': ' + p.name + '\n\n' + lines.map(l => l[0] + ': ' + l[1]).join('\n') + '\n\nNext step: confirm scope and acceptance criteria on a 30-minute call, then we start the pod within a week.\n';
  return docShell('Pilot proposal: ' + p.name, '<h1>Pilot proposal</h1><p class="muted">For ' + esc(b.org || '') + (b.contactName ? ', attention ' + esc(b.contactName) : '') + '. ' + esc(p.name) + '.</p><table><tbody>' + lines.map(l => '<tr><th style="width:150px">' + esc(l[0]) + '</th><td>' + esc(l[1]) + '</td></tr>').join('') + '</tbody></table><h2>Next step</h2><p>Confirm scope and acceptance criteria on a 30-minute call, then we start the pod within a week.</p>');
}
function weekly(p) {
  const s = pilotStats(p); const b = get('buyers', p.buyerId) || {};
  return 'Weekly report: ' + p.name + ' for ' + (b.org || '') + '\nTasks submitted: ' + s.n + '\nAccepted on your checks: ' + s.acc + (p.targetTasks ? ' of ' + p.targetTasks + ' target' : '') + '\nAcceptance rate: ' + CupelKit.pct(s.rate) + ' (target ' + (p.acceptanceTarget || ws().acceptanceTarget) + '%)\nDefects found: ' + (Object.entries(s.tags).map(t => t[0] + ' ' + t[1]).join(', ') || 'none') + '\nWhat we changed this week: \nNext week: \n';
}
let G_URL = null;
function guillocheURL() { if (G_URL) return G_URL; const c = document.createElement('canvas'); c.style.width = '820px'; c.style.height = '520px'; c.style.position = 'fixed'; c.style.left = '-9999px'; document.body.appendChild(c); CupelKit.guilloche(c, { color: '#2C6E8F', alpha: 0.32, cx: 0.86, cy: 0.3, scale: 0.5, bg: '#F9FAFB' }); G_URL = c.toDataURL('image/jpeg', 0.86); c.remove(); return G_URL; }
function drawCanvases() { document.querySelectorAll('canvas[data-g]').forEach(c => CupelKit.guilloche(c, { color: getComputedStyle(document.documentElement).getPropertyValue('--guil').trim() || '#2C6E8F', alpha: 0.28, cx: 0.86, cy: 0.3, scale: 0.5 })); }

/* ---------- imports ---------- */
function mImport(kind) {
  return '<button class="btn small x" data-a="close">Close</button><h1>' + (kind === 'buyer' ? 'Import a pilot request' : 'Import an application') + '</h1><p class="sub">Paste the whole email, or just the part from BEGIN to END. The console reads the packet and creates the records.</p><form data-form="import" data-v="' + kind + '" data-hold><textarea name="text" style="min-height:240px" aria-label="Packet text" required></textarea><div class="actions"><button class="btn primary" type="submit">Import</button><button class="btn" type="button" data-a="close">Cancel</button></div></form>';
}
async function doImport(form) {
  let o; try { o = CupelKit.packet.decode(form.elements.text.value); } catch (e) { toast(e.message || 'That packet could not be read.'); return; }
  const kind = form.dataset.v;
  if (o.__checkOk === false) toast('Warning: this packet looks damaged or edited after it was made. The check value only detects copy errors and proves nothing about who made it, so confirm the details with the sender.');
  if (kind === 'buyer') {
    if (o.kind !== 'pilot-request') { toast('This is not a pilot request packet.'); return; }
    const id = CupelKit.uid('b'); await put('buyers', id, { org: o.org || 'Unnamed', type: o.type || 'Other', contactName: o.contactName || '', contactRole: o.contactRole || '', contactEmail: o.contactEmail || '', stage: 'replied', needs: [o.workType && ('Work: ' + o.workType), o.volume && ('Volume: ' + o.volume), o.offer && ('Wants: ' + o.offer), o.timing && ('Timing: ' + o.timing), o.needs].filter(Boolean).join('\n'), notes: o.security ? 'Security needs: ' + o.security : '', source: 'Site request', nextStep: 'Reply and book a scoping call', nextDate: today() });
    closeAll(); openDrawer({ type: 'buyer', id }); toast('Pilot request imported.'); return;
  }
  if (o.kind !== 'application') { toast('This is not an application packet.'); return; }
  const p = o.person || {}; const existing = all('candidates').find(c => c.email && p.email && c.email.toLowerCase() === String(p.email).toLowerCase());
  const cid = existing ? existing.id : CupelKit.uid('c');
  if (!existing) await put('candidates', cid, { code: 'E-' + CupelKit.code4(), name: p.name || 'Unnamed', email: p.email || '', roleId: o.role, stage: 'submitted', reached: FUNNEL.indexOf('submitted'), history: [{ stage: 'applied', at: o.at || now() }, { stage: 'submitted', at: now() }], domains: p.domains || '', qual: p.qual || '', years: p.years ?? null, hours: p.hours ?? null, rate: p.rate ?? null, links: (p.links || []).join('\n'), source: 'inbound', consent: !!o.consent, notes: '' });
  else await setStage(existing, 'submitted');
  await put('submissions', CupelKit.uid('s'), { code: 'S-' + CupelKit.code4(), candidateId: cid, roleId: o.role, bankVersion: o.bankVersion || B.version, answers: o.answers || {}, links: o.links || [], aiDeclaration: o.ai || '', minutes: o.minutes ?? null, submittedAt: o.at || now(), status: 'submitted' });
  closeAll(); openDrawer({ type: 'cand', id: cid }); toast('Application imported into the review queue.');
}
function mLogSub(cid) {
  const c = get('candidates', cid); const role = CupelKit.role(c.roleId) || roles[0];
  return '<button class="btn small x" data-a="close">Close</button><h1>Log a submission</h1><p class="sub">' + esc(nameOf(c)) + ', ' + esc(role.title) + '. Paste the work as you received it.</p><form data-form="logsub" data-id="' + cid + '" data-hold>' + role.parts.map(p => '<label class="fld wide" for="ls-' + p.id + '"><span>' + esc(p.title) + '</span><textarea id="ls-' + p.id + '" name="' + p.id + '" style="min-height:140px"></textarea></label>').join('') +
    '<div class="fgrid" style="margin-top:10px"><label class="fld wide" for="ls-links"><span>Links</span><textarea id="ls-links" name="links" style="min-height:54px" placeholder="One per line"></textarea></label><label class="fld" for="ls-min"><span>Minutes spent</span><input id="ls-min" name="minutes" type="number"></label><label class="fld" for="ls-ai"><span>AI and originality declaration</span><input id="ls-ai" name="ai" type="text" placeholder="As stated by the expert"></label></div><div class="actions"><button class="btn primary" type="submit">Add to review queue</button><button class="btn" type="button" data-a="close">Cancel</button></div></form>';
}

/* ---------- actions ---------- */
const A = {
  close: () => closeAll(),
  cand: el => openDrawer({ type: 'cand', id: el.dataset.id }),
  buyer: el => openDrawer({ type: 'buyer', id: el.dataset.id }),
  newCand: () => openModal('<button class="btn small x" data-a="close">Close</button><h1>Add an expert</h1>' + formHTML('candidates', F.candidates, { stage: 'applied', roleId: S.roleF || roles[0].id, source: 'referral' }, 'Add expert')),
  editCand: el => { const c = get('candidates', el.dataset.id); openModal('<button class="btn small x" data-a="close">Close</button><h1>Edit ' + esc(c.code) + '</h1>' + formHTML('candidates', F.candidates, c, 'Save changes')); },
  delCand: el => confirmBox('Delete this expert and their submissions, reviews and passport? This cannot be undone.', 'Delete expert', async () => { const id = el.dataset.id; for (const s of subsFor(id)) { for (const r of reviewsFor(s.id)) await remove('reviews', r.id); await remove('submissions', s.id); } for (const p of all('passports').filter(x => x.candidateId === id)) await remove('passports', p.id); await remove('candidates', id); closeAll(); toast('Expert deleted.'); }),
  newBuyer: () => openModal('<button class="btn small x" data-a="close">Close</button><h1>Add a buyer</h1>' + formHTML('buyers', F.buyers, { stage: 'target', type: BTYPES[0] }, 'Add buyer')),
  editBuyer: el => { const b = get('buyers', el.dataset.id); openModal('<button class="btn small x" data-a="close">Close</button><h1>Edit ' + esc(b.org) + '</h1>' + formHTML('buyers', F.buyers, b, 'Save changes')); },
  delBuyer: el => confirmBox('Delete this buyer? Their pilots stay, without a buyer.', 'Delete buyer', async () => { await remove('buyers', el.dataset.id); closeAll(); }),
  import: () => openModal(mImport('cand')), importBuyer: () => openModal(mImport('buyer')),
  logSub: el => openModal(mLogSub(el.dataset.id)),
  invite: el => { const c = get('candidates', el.dataset.id); const r = CupelKit.role(c.roleId) || roles[0]; const site = ws().siteUrl; copy('Hi ' + (String(c.name || '').split(' ')[0] || 'there') + ',\n\nThanks for your interest in Cupel. The next step is a practical assessment for the ' + r.title + ' role. It takes about ' + Math.round(r.minutes / 60 * 10) / 10 + ' hours, and you can do it when it suits you this week.\n\n' + (site ? 'Open ' + site + ', choose "' + r.title + '" under "Take the assessment", and follow the steps. When you finish, the page gives you a packet to send back to me.\n\n' : 'The full brief is below. Reply with your answers and any links.\n\n' + briefText(r) + '\n') + 'Two reviewers score the work without seeing your name, and we follow up with a short call about your choices. If you pass, you receive a Cupel passport and we match you to paid pilot work.\n\nThanks,\n' + (S.me.name || ws().org), 'Invitation'); if (['applied', 'screening'].includes(c.stage)) setStage(c, 'assessment'); },
  review: el => { S.drawer = null; S.modal = null; $('#overlay').innerHTML = ''; S.reviewing = el.dataset.id; history.replaceState(null, '', '#review'); S.view = 'review'; paint(true); scrollTo(0, 0); },
  closeReview: () => { S.reviewing = null; paint(true); },
  rtab: el => { S.rtab = el.dataset.v; S.reviewing = null; if (S.view !== 'review') { history.replaceState(null, '', '#review'); S.view = 'review'; } paint(true); },
  aiDraft: el => aiDraft(el.dataset.id, el),
  decide: el => openModal(mDecide(el.dataset.id)),
  decision: async el => { const s = get('submissions', el.dataset.id); const c = get('candidates', s.candidateId); const v = el.dataset.v; if (v !== 'followup') await patch('submissions', s.id, { status: 'decided' }); if (c) await setStage(c, v); closeAll(); toast(v === 'passed' ? 'Passed. Issue the passport from their record.' : 'Decision saved.'); if (v === 'passed' && c) openDrawer({ type: 'cand', id: c.id }); },
  issue: el => openModal(mIssue(el.dataset.id)),
  aiEvidence: async el => { const c = get('candidates', el.dataset.id); const b = bestFor(c.id); const role = CupelKit.role(c.roleId); const ta = $('#iss-ev'); el.disabled = true; try { const res = await SAMPLE('Rewrite these reviewer notes as a two or three sentence evidence statement for a buyer of expert AI training work. Factual, specific, no praise words, no names. Role: ' + role.title + '. Scores out of 4: ' + role.rubric.map(cr => cr.name + ' ' + CupelKit.num1(b.means[cr.id])).join(', ') + '. Notes: ' + (ta.value || b.rv.map(r => r.summary).join(' ')) + '\nReturn only the statement.', { modelTier: 'default' }); if (res && res.text) ta.value = res.text.trim(); } catch (e) { toast('Claude could not help with this one.'); } finally { el.disabled = false; } },
  pp: el => openModal(mPassport(el.dataset.id), true),
  dlPassport: el => { const p = get('passports', el.dataset.id); save('cupel-passport-' + p.number + '.html', docShell('Cupel passport ' + p.number, passportHTML(p, true))); },
  copyPassport: el => { const p = get('passports', el.dataset.id); const c = get('candidates', p.candidateId) || {}; const role = CupelKit.role(p.roleId); copy('Cupel passport ' + p.number + '\n' + (p.showName && c.name ? c.name : 'Expert ' + c.code) + ', ' + role.title + ', ' + p.levelLabel + ' level\nWeighted score ' + CupelKit.num1(p.score) + ' of 4 from ' + p.reviewers + ' blind reviews, issued ' + CupelKit.fmtDate(p.issuedAt) + '.\n' + role.rubric.map(cr => cr.name + ': ' + CupelKit.num1((p.scores || {})[cr.id])).join('\n') + '\n' + (p.evidence || ''), 'Passport summary'); },
  revoke: async el => { const p = get('passports', el.dataset.id); await patch('passports', p.id, { status: p.status === 'revoked' ? 'active' : 'revoked' }); openModal(mPassport(p.id), true); },
  outreach: el => { const b = get('buyers', el.dataset.id); copy(b.draft ? b.draft.replace(/SkillGrid/g, ws().org).replace('https://claude.ai/artifact/GvAduHRQ2GChvUGkmzKfYk', ws().siteUrl || 'https://claude.ai/artifact/GvAduHRQ2GChvUGkmzKfYk') : 'Subject: Vetted experts for ' + (b.needs ? 'your ' + b.needs.split('\n')[0].replace(/^Work:\s*/i, '').toLowerCase() : 'expert AI training work') + '\n\nHi ' + (String(b.contactName || '').split(' ')[0] || 'there') + ',\n\nI run Cupel, a small network of experts who build verifiable coding and scientific-computing tasks, expert evaluation questions and rubric reviews for AI training.\n\nEvery expert passes a practical assessment, two blind reviews and a live follow-up call before they work on anything. We deliver as a managed pod with a reviewer on every task, and you see the acceptance rate on your own checks each week.\n\nWould a two-week pilot with a small pod be useful? I can send a pod sheet with the experts\' scores first.\n\nThanks,\n' + (S.me.name || ws().org), 'Email'); if (b.stage === 'target') patch('buyers', b.id, { stage: 'contacted', nextStep: 'Follow up if no reply', nextDate: new Date(Date.now() + 4 * 864e5).toISOString().slice(0, 10) }); },
  newPilot: el => { const w = ws(); const bid = el.dataset.id || ''; openModal('<button class="btn small x" data-a="close">Close</button><h1>Plan a pilot</h1>' + formHTML('pilots', F.pilots, { buyerId: bid, status: 'draft', workType: roles[0].id, weeks: 2, targetTasks: 40, pricing: 'hour', billRate: w.billRate, taskPrice: 600, payRate: w.payRate, reviewRate: w.reviewRate, qaRatio: w.qaRatio, acceptanceTarget: w.acceptanceTarget, name: bid ? (get('buyers', bid) || {}).org + ' pilot' : '' }, 'Create pilot'), true); },
  editPilot: el => { const p = get('pilots', el.dataset.id); openModal('<button class="btn small x" data-a="close">Close</button><h1>Edit pilot terms</h1>' + formHTML('pilots', F.pilots, p, 'Save terms'), true); },
  pilot: el => { S.drawer = null; S.modal = null; $('#overlay').innerHTML = ''; S.pilot = el.dataset.id; history.replaceState(null, '', '#pilots'); S.view = 'pilots'; paint(true); scrollTo(0, 0); },
  pilotsBack: () => { S.pilot = null; paint(true); },
  team: async el => { const p = get('pilots', el.dataset.id); const v = $('#teamAdd').value; if (!v) return; await patch('pilots', p.id, { members: (p.members || []).concat([v]) }); const c = get('candidates', v); if (c && c.stage === 'passed' && p.status === 'active') await setStage(c, 'active'); },
  unteam: async el => { const p = get('pilots', S.pilot); await patch('pilots', p.id, { members: (p.members || []).filter(m => m !== el.dataset.id) }); },
  delDelivery: el => remove('deliveries', el.dataset.id),
  dlDoc: el => { const p = get('pilots', el.dataset.id); const kind = el.dataset.v; save('cupel-' + kind + '-' + p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.html', kind === 'pod' ? podSheet(p) : proposal(p)); },
  copyDoc: el => { const p = get('pilots', el.dataset.id); const k = el.dataset.v; copy(k === 'pod' ? podSheet(p, true) : k === 'proposal' ? proposal(p, true) : weekly(p), k === 'pod' ? 'Pod sheet' : k === 'proposal' ? 'Proposal' : 'Report'); },
  econSave: () => { const e = ECON; saveWs({ billRate: e.billRate, payRate: e.payRate, reviewRate: e.reviewRate, qaRatio: e.qaRatio, feePct: e.feePct, toolingMonthly: e.tooling }); toast('Saved as defaults for new pilots.'); },
  econReset: () => { ECON = econDefaults(); paint(); },
  role: el => { S.role = el.dataset.v; paint(); },
  copyBrief: el => copy(briefText(CupelKit.role(el.dataset.id)), 'Brief'),
  exportJson: () => save('cupel-data-' + today() + '.json', JSON.stringify(dump(), null, 2)),
  copyJson: () => copy(JSON.stringify(dump(), null, 2), 'Data'),
  clearEx: () => confirmBox('Remove every record marked Example, and anything you added to them, such as reviews of example submissions? Your own records stay.', 'Remove examples', async () => { const ids = new Set(); COLS.forEach(c => all(c).filter(x => x.example).forEach(x => ids.add(x.id))); const refs = ['submissionId', 'candidateId', 'pilotId', 'expertId']; for (const c of COLS) for (const x of all(c).filter(x => x.example || refs.some(k => x[k] && ids.has(x[k])))) await remove(c, x.id); closeAll(); toast('Example records removed.'); }),
  confirmYes: async () => { const f = PENDING; PENDING = null; if (f) await f(); }
};
let PENDING = null;
function confirmBox(text, yes, fn) { PENDING = fn; openModal('<h1>Are you sure?</h1><p>' + esc(text) + '</p><div class="actions"><button class="btn primary" data-a="confirmYes">' + esc(yes) + '</button><button class="btn" data-a="close">Cancel</button></div>'); }
const dump = () => COLS.reduce((o, c) => (o[c] = all(c), o), { workspace: S.ws, exportedAt: now() });

document.addEventListener('click', e => {
  const el = e.target.closest('[data-a]'); if (!el) return;
  const fn = A[el.dataset.a]; if (!fn) return;
  if (el.tagName === 'A') e.preventDefault();
  if (el.tagName === 'A' && el.getAttribute('href')) { const h = el.getAttribute('href'); if (h.startsWith('#') && location.hash !== h) { history.replaceState(null, '', h); S.view = h.slice(1); S.reviewing = null; if (S.view !== 'pilots') S.pilot = null; paint(true); } }
  fn(el, e);
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && (S.drawer || S.modal)) closeAll(); if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.card[data-a]')) { e.preventDefault(); e.target.click(); } });
document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'q') { S.q = t.value; const pos = t.selectionStart; $('#main').innerHTML = banner() + view(); const q = $('#q'); q.focus(); q.setSelectionRange(pos, pos); }
  if (t.dataset.econ) { ECON[t.dataset.econ] = t.dataset.econ === 'model' ? t.value : Number(t.value) || 0; const id = t.id, pos = t.selectionStart; $('#main').innerHTML = banner() + view(); const n = document.getElementById(id); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch (x) {} } }
  const f = t.closest('form[data-form="review"]'); if (f) { if (t.name === 'found') suggestObjective(f); else onReviewInput(f); }
});
document.addEventListener('change', async e => {
  const t = e.target;
  if (t.id === 'stageF') { S.stageF = t.value; paint(); } if (t.id === 'roleF') { S.roleF = t.value; paint(); } if (t.id === 'showNames') { S.showNames = t.checked; paint(); }
  if (t.id === 'stageSel') { const c = get('candidates', t.dataset.id); await setStage(c, t.value); openDrawer({ type: 'cand', id: c.id }); }
  if (t.id === 'bstageSel') { await patch('buyers', t.dataset.id, { stage: t.value }); openDrawer({ type: 'buyer', id: t.dataset.id }); }
  if (t.dataset.qa) await patch('deliveries', t.dataset.qa, { qa: t.value });
  if (t.dataset.econ === 'model') { ECON.model = t.value; paint(); }
});
document.addEventListener('submit', async e => {
  const f = e.target; e.preventDefault(); const kind = f.dataset.form; const id = f.dataset.id;
  if (!S.canEdit && S.mode !== 'demo') { toast('You can read this console but not change it.'); return; }
  try {
    if (kind === 'candidates') { const v = readForm(f, F.candidates); f.removeAttribute('data-hold'); if (id) { const c = get('candidates', id); if (v.stage !== c.stage) { const st = v.stage; delete v.stage; await patch('candidates', id, v); await setStage(get('candidates', id), st); } else await patch('candidates', id, v); closeAll(); openDrawer({ type: 'cand', id }); } else { const nid = CupelKit.uid('c'); await put('candidates', nid, Object.assign(v, { code: 'E-' + CupelKit.code4(), reached: Math.max(0, FUNNEL.indexOf(v.stage)), history: [{ stage: v.stage, at: now() }] })); closeAll(); openDrawer({ type: 'cand', id: nid }); toast('Expert added.'); } }
    else if (kind === 'buyers') { const v = readForm(f, F.buyers); f.removeAttribute('data-hold'); const nid = id || CupelKit.uid('b'); if (id) await patch('buyers', id, v); else await put('buyers', nid, v); closeAll(); openDrawer({ type: 'buyer', id: nid }); }
    else if (kind === 'pilots') { const v = readForm(f, F.pilots); f.removeAttribute('data-hold'); const nid = id || CupelKit.uid('p'); if (id) await patch('pilots', id, v); else await put('pilots', nid, Object.assign(v, { members: [] })); if (v.status === 'active') for (const m of (get('pilots', nid).members || [])) { const c = get('candidates', m); if (c && c.stage === 'passed') await setStage(c, 'active'); } closeAll(); S.pilot = nid; S.view = 'pilots'; history.replaceState(null, '', '#pilots'); paint(); }
    else if (kind === 'workspace') { await saveWs(readForm(f, F.workspace)); toast('Settings saved.'); }
    else if (kind === 'review') await saveReview(f);
    else if (kind === 'import') await doImport(f);
    else if (kind === 'logsub') { const c = get('candidates', id); const role = CupelKit.role(c.roleId) || roles[0]; const answers = {}; role.parts.forEach(p => answers[p.id] = f.elements[p.id].value.trim()); f.removeAttribute('data-hold'); await put('submissions', CupelKit.uid('s'), { code: 'S-' + CupelKit.code4(), candidateId: id, roleId: c.roleId, bankVersion: B.version, answers, links: f.elements.links.value.split(/\s+/).filter(Boolean), minutes: f.elements.minutes.value ? Number(f.elements.minutes.value) : null, aiDeclaration: f.elements.ai.value, submittedAt: now(), status: 'submitted' }); await setStage(c, 'submitted'); closeAll(); openDrawer({ type: 'cand', id }); toast('Added to the review queue.'); }
    else if (kind === 'issue') { const c = get('candidates', id); const b = bestFor(id); const role = CupelKit.role(c.roleId); f.removeAttribute('data-hold'); const pid = CupelKit.uid('pp'); await put('passports', pid, { number: 'CP-' + CupelKit.code4() + CupelKit.code4().slice(0, 2), candidateId: id, roleId: c.roleId, submissionId: b.sub.id, level: b.level.id, levelLabel: b.level.label, score: b.score, scores: b.means, objective: b.objective, reviewers: b.rv.length, evidence: f.elements.evidence.value.trim(), showName: f.elements.showName.checked, issuedAt: now(), status: 'active', bankVersion: b.sub.bankVersion || B.version }); if (c.stage !== 'active') await setStage(c, 'passed'); closeAll(); openModal(mPassport(pid), true); toast('Passport issued.'); }
    else if (kind === 'delivery') { await put('deliveries', CupelKit.uid('d'), { pilotId: id, expertId: f.elements.expertId.value, ref: f.elements.ref.value.trim(), hours: f.elements.hours.value ? Number(f.elements.hours.value) : null, qa: f.elements.qa.value, tags: f.elements.tag.value ? [f.elements.tag.value] : [] }); }
  } catch (err) { /* toast already shown */ }
});
window.addEventListener('hashchange', () => { const v = location.hash.slice(1); if (VIEWS.some(x => x[0] === v)) { S.view = v; S.reviewing = null; S.pilot = null; S.drawer = null; S.modal = null; $('#overlay').innerHTML = ''; paint(true); scrollTo(0, 0); } });

/* ---------- boot ---------- */
function startDemo() {
  S.mode = 'demo'; const ex = window.CUPEL_EXAMPLES || {};
  COLS.forEach(c => (ex[c] || []).forEach(x => S.data[c].set(x.id, Object.assign({}, x))));
  S.me = { id: 'owner', name: '' }; paint();
}
async function boot() {
  const bm = $('#brandMark'); if (bm) bm.innerHTML = CupelKit.hallmarks([{ shape: 'shield', text: 'C', label: 'Cupel' }], 34);
  const v = location.hash.slice(1); if (VIEWS.some(x => x[0] === v)) S.view = v;
  paint();
  const c = window.claude;
  if (!c || typeof c.use !== 'function') { startDemo(); return; }
  const use = n => Promise.resolve().then(() => c.use(n)).catch(() => null);
  [DB, USER, SAMPLE, DL] = await Promise.all([use('db'), use('user'), use('sample'), use('downloads')]);
  if (!DB) { startDemo(); return; }
  if (USER) { try { S.me.id = await USER.id(); } catch (e) {} try { const me = await USER.me(); S.me.name = (me && me.name) || ''; } catch (e) {} try { const ce = await USER.canEdit(); S.canEdit = ce !== false; } catch (e) {} }
  S.mode = 'live'; const confirmed = new Set();
  const timer = setTimeout(() => { if (confirmed.size < COLS.length + 1) { S.slow = true; paint(); } }, 10000);
  const done = k => { confirmed.add(k); if (confirmed.size >= COLS.length + 1) { clearTimeout(timer); S.slow = false; } };
  COLS.forEach(col => DB.collection(col).onSnapshot(snap => {
    const m = new Map(); snap.docs.forEach(d => m.set(d.id, Object.assign({ id: d.id }, d.data()))); S.data[col] = m;
    if (!snap.metadata.fromCache) done(col); if (col === 'reviews') names(); paint();
  }, err => { done(col); S.slow = true; paint(); }));
  DB.doc('workspace/main').onSnapshot(d => { S.ws = d.exists ? Object.assign({}, d.data()) : {}; if (!d.metadata.fromCache) done('ws'); paint(); }, () => { done('ws'); paint(); });
}
let nameT = 0;
function names() { clearTimeout(nameT); nameT = setTimeout(async () => { if (!USER || !USER.profiles) return; const ids = Array.from(new Set(all('reviews').map(r => r.reviewerId).filter(Boolean))); if (!ids.length) return; try { const ps = await USER.profiles(ids); ids.forEach(id => { const p = ps && ps[id]; S.profiles[id] = (p && p.name) || (id === S.me.id ? 'You' : 'Reviewer'); }); paint(); } catch (e) {} }, 200); }
boot();
})();
