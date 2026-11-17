(function () {
'use strict';
// Netlify Identity email links land on the site root with a token in the hash: hand them to the portal.
if (/(confirmation|recovery|invite|email_change)_token=|access_token=/.test(location.hash) && location.protocol !== 'file:') { location.replace('/app' + location.hash); return; }
const CONFIG = { contactEmail: null }; // no public email address: people reach Cupel through the contact form
const B = window.CUPEL_BANK, esc = CupelKit.esc, $ = s => document.querySelector(s);
const ACCEPT = {
  'code-tasks': ['Repository tasks for coding agents: an instruction, hidden behavioural tests and a reference solution.', 'Accepted when the tests are deterministic, hermetic and block the shortcuts we name.'],
  'sci-tasks': ['Numerical and modelling problems with units, conventions and a verification plan.', 'Accepted when analytic limits, invariants and convergence checks pass, with tolerances from an error estimate.'],
  'eval-items': ['Hard questions with one defensible answer, a worked solution and a note on why strong models fail.', 'Accepted when an independent expert reproduces the answer from the question alone.'],
  'output-review': ['Line-by-line checks of model answers, preference judgements and rubrics other reviewers can apply.', 'Accepted when a second reviewer lands within one point on every criterion.']
};
let role = B.roles[0].id, saveT = 0;
async function netlifySend(formName, fields) {
  if (window.CUPEL_NETLIFY !== true) return false;
  try { const r = await fetch('/', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(Object.assign({ 'form-name': formName }, fields)).toString() }); return r.ok; } catch (e) { return false; }
}
function sentBox(kind, text) { return '<div class="packet"><h3>' + (kind === 'app' ? 'Submission received' : 'Request received') + '</h3><p>Thank you. We reply within one working day' + (CONFIG.contactEmail ? ' from ' + esc(CONFIG.contactEmail) : '') + '.</p><details><summary>Keep a copy</summary><textarea readonly>' + esc(text) + '</textarea></details></div>'; }
const store = { get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } } };
let tt = 0; function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.remove('hide'); clearTimeout(tt); tt = setTimeout(() => t.classList.add('hide'), 3200); }

function mark(r, size) { return CupelKit.hallmarks([{ shape: 'cut', text: r.mark, label: r.title }], size || 44); }
function renderStatic() {
  $('#logoMark').innerHTML = CupelKit.hallmarks([{ shape: 'shield', text: 'C', label: 'Cupel' }], 32);
  $('#heroMarks').innerHTML = CupelKit.hallmarks(CupelKit.passportMarks('SC', 3.375, 2, '2026-11-08T00:00:00Z'), 48);
  $('#workList').innerHTML = B.roles.map(r => '<div><span class="mark">' + mark(r) + '</span><h3>' + esc(r.title) + '</h3><p>' + esc(ACCEPT[r.id][0]) + '</p><p class="acc"><b>Done means:</b> ' + esc(ACCEPT[r.id][1]) + '</p></div>').join('');
  $('#roleList').innerHTML = B.roles.map(r => '<div class="role">' + mark(r, 52) + '<div><h3>' + esc(r.title) + '</h3><p>' + esc(r.who) + '</p></div><div class="time">About ' + (Math.round(r.minutes / 6) / 10) + ' hours<br><a href="#assessment" data-role="' + r.id + '">Take this assessment</a></div></div>').join('');
  $('#ruleAi').textContent = B.policy.ai; $('#ruleNda').textContent = B.policy.nda;
  $('#pf-work').innerHTML = B.roles.map(r => '<option>' + esc(r.title) + '</option>').join('');
  $('#contactLine').textContent = CONFIG.contactEmail ? 'Contact: ' + CONFIG.contactEmail : '';
}
function drawHero() { const c = $('#heroG'); if (c) CupelKit.guilloche(c, { color: '#2C6E8F', alpha: 0.24, cx: 0.92, cy: 0.18, scale: 0.62 }); }

function renderRole() {
  const r = CupelKit.role(role);
  $('#picker').innerHTML = B.roles.map(x => '<button type="button" data-pick="' + x.id + '" aria-pressed="' + (x.id === role) + '">' + esc(x.title) + '</button>').join('');
  $('#briefCol').innerHTML = '<p>' + esc(r.who) + ' About ' + (Math.round(r.minutes / 6) / 10) + ' hours in total.</p><h3>What good work looks like</h3><ul class="good">' + r.goodLooksLike.map(g => '<li>' + esc(g) + '</li>').join('') + '</ul>' +
    r.parts.map(p => '<div class="part" style="margin-top:26px"><h3>' + esc(p.title) + ' <small>About ' + p.minutes + ' minutes</small></h3><p>' + esc(p.prompt) + '</p>' + (p.material ? '<pre class="mat" tabindex="0" aria-label="' + esc(p.title) + ' material">' + esc(p.material) + '</pre>' : '') + '</div>').join('') +
    '<h3>How it is scored</h3><ul class="good">' + r.rubric.map(c => '<li>' + esc(c.name) + ', ' + c.weight + '%</li>').join('') + '</ul>';
  $('#partFields').innerHTML = r.parts.map(p => '<label class="fld wide" for="ap-' + p.id + '" style="margin-top:14px"><span>' + esc(p.title) + ': ' + esc(p.answerLabel) + '</span><textarea id="ap-' + p.id + '" name="' + p.id + '" style="min-height:200px" required></textarea>' + (p.wantsLinks ? '<small>Put the files in a repository or gist and add the link below.</small>' : '') + '</label>').join('');
  $('#applyOut').innerHTML = ''; $('#applyErr').textContent = '';
  const d = store.get('cupel-draft-' + role) || store.get('cupel-draft-person');
  const f = $('#applyForm');
  ['name', 'email', 'domains', 'qual', 'years', 'hours', 'rate', 'links'].forEach(k => { const v = (store.get('cupel-draft-person') || {})[k]; if (v != null && f.elements[k] && !f.elements[k].value) f.elements[k].value = v; });
  const rd = store.get('cupel-draft-' + role) || {};
  r.parts.forEach(p => { if (rd[p.id]) f.elements[p.id].value = rd[p.id]; });
  if (rd.worklinks) f.elements.worklinks.value = rd.worklinks; if (rd.minutes) f.elements.minutes.value = rd.minutes;
  $('#draftNote').textContent = d ? 'Draft restored from this browser.' : '';
}
function saveDraft() {
  clearTimeout(saveT); saveT = setTimeout(() => {
    const f = $('#applyForm'); const r = CupelKit.role(role); const person = {}; const work = {};
    ['name', 'email', 'domains', 'qual', 'years', 'hours', 'rate', 'links'].forEach(k => person[k] = f.elements[k].value);
    r.parts.forEach(p => work[p.id] = f.elements[p.id].value); work.worklinks = f.elements.worklinks.value; work.minutes = f.elements.minutes.value;
    if (store.set('cupel-draft-person', person) && store.set('cupel-draft-' + role, work)) $('#draftNote').textContent = 'Draft saved in this browser.';
  }, 600);
}
function packetBox(kind, text) {
  const addr = CONFIG.contactEmail; const subject = kind === 'app' ? 'Cupel application' : 'Cupel request';
  return '<div class="packet"><h3>' + (kind === 'app' ? 'Your submission is ready to send' : 'Your request is ready to send') + '</h3>' +
    (addr ? '<p>Email it to <span class="addr">' + esc(addr) + '</span> with the subject "' + subject + '". Copy the text, then paste it into your message.</p>' : '<p>It could not be sent just now. Copy the text and try again in a few minutes, or paste it into the <a href="#contact">contact form</a>.</p>') +
    '<div class="actions"><button class="btn seal" type="button" data-copy>Copy</button>' + (addr ? '<a class="btn" href="mailto:' + esc(addr) + '?subject=' + encodeURIComponent(subject) + '">Open an email</a>' : '') + '</div>' +
    '<label class="fld" style="margin-top:14px"><span>' + (kind === 'app' ? 'Submission' : 'Request') + '</span><textarea readonly>' + esc(text) + '</textarea></label><p class="saved">Nothing has been sent yet. Keep the whole text, including the lines from BEGIN to END: it carries everything you entered.</p></div>';
}
function lines(t) { return String(t || '').split(/\s+/).map(x => x.trim()).filter(x => /^https?:\/\//i.test(x)); }

document.addEventListener('click', async e => {
  const pick = e.target.closest('[data-pick]'); if (pick) { role = pick.dataset.pick; renderRole(); return; }
  const rl = e.target.closest('[data-role]'); if (rl) { role = rl.dataset.role; renderRole(); return; }
  const of = e.target.closest('[data-offer]'); if (of) { const sel = $('#pf-offer'); if (sel) sel.value = of.dataset.offer; }
  const cp = e.target.closest('[data-copy]');
  if (cp) { const ta = cp.closest('.packet').querySelector('textarea'); try { await navigator.clipboard.writeText(ta.value); toast('Copied. Paste it into your email.'); } catch (x) { ta.focus(); ta.select(); toast('Press Ctrl+C or Cmd+C to copy the selected text.'); } }
});
document.addEventListener('input', e => { if (e.target.closest('#applyForm')) saveDraft(); });
$('#applyForm').addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target; const r = CupelKit.role(role); const err = $('#applyErr');
  const miss = [];
  if (!f.elements.name.value.trim()) miss.push('your name');
  if (!/^\S+@\S+\.\S+$/.test(f.elements.email.value.trim())) miss.push('a valid email');
  r.parts.forEach(p => { if (f.elements[p.id].value.trim().length < 40) miss.push(p.title.replace(/\..*$/, '') + ' answer'); });
  if (!f.elements.ai.checked || !f.elements.nda.checked || !f.elements.consent.checked) miss.push('the three confirmations');
  if (miss.length) { err.textContent = 'Add ' + miss.join(', ') + ' first.'; return; }
  err.textContent = '';
  const person = { name: f.elements.name.value.trim(), email: f.elements.email.value.trim(), domains: f.elements.domains.value.trim(), qual: f.elements.qual.value, years: f.elements.years.value ? Number(f.elements.years.value) : null, hours: f.elements.hours.value ? Number(f.elements.hours.value) : null, rate: f.elements.rate.value ? Number(f.elements.rate.value) : null, links: lines(f.elements.links.value) };
  const answers = {}; r.parts.forEach(p => answers[p.id] = f.elements[p.id].value.trim());
  const obj = { v: 1, kind: 'application', at: new Date().toISOString(), role: r.id, bankVersion: B.version, person, answers, links: lines(f.elements.worklinks.value), ai: 'Confirmed: no AI assistant used on the materials; answers are my own writing. Confirmed: no confidential client, employer or platform material.', minutes: f.elements.minutes.value ? Number(f.elements.minutes.value) : null, consent: true };
  const summary = 'Cupel application\nRole: ' + r.title + ' (assessment version ' + B.version + ')\nName: ' + person.name + '\nEmail: ' + person.email + (person.domains ? '\nFields: ' + person.domains : '') + (obj.minutes ? '\nMinutes spent: ' + obj.minutes : '') + '\n\nPlease keep the block below intact. It carries the full submission.';
  const pk = CupelKit.packet.encode(obj, summary); const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
  const fields = { role: r.id, name: person.name, email: person.email, domains: person.domains, qual: person.qual, years: person.years ?? '', hours: person.hours ?? '', rate: person.rate ?? '', links: person.links.join(' '), worklinks: obj.links.join(' '), minutes: obj.minutes ?? '', part1: answers.p1 || '', part2: answers.p2 || '', ai: 'yes', nda: 'yes', consent: 'yes', packet: pk };
  const sent = await netlifySend('expert-application', fields); btn.disabled = false;
  $('#applyOut').innerHTML = sent ? sentBox('app', pk) : packetBox('app', pk);
  $('#applyOut').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
});
$('#pilotForm').addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target; const err = $('#pilotErr'); const miss = [];
  if (!f.elements.org.value.trim()) miss.push('your organisation'); if (!f.elements.contactName.value.trim()) miss.push('your name'); if (!/^\S+@\S+\.\S+$/.test(f.elements.contactEmail.value.trim())) miss.push('a valid work email');
  if (miss.length) { err.textContent = 'Add ' + miss.join(', ') + ' first.'; return; }
  err.textContent = '';
  const o = { v: 1, kind: 'pilot-request', at: new Date().toISOString() }; ['offer', 'org', 'type', 'contactName', 'contactRole', 'contactEmail', 'workType', 'volume', 'timing', 'needs', 'security'].forEach(k => o[k] = f.elements[k].value.trim());
  const summary = 'Cupel request: ' + o.offer + '\nOrganisation: ' + o.org + ' (' + o.type + ')\nContact: ' + o.contactName + (o.contactRole ? ', ' + o.contactRole : '') + ', ' + o.contactEmail + '\nWork type: ' + o.workType + (o.volume ? '\nVolume: ' + o.volume : '') + (o.timing ? '\nTiming: ' + o.timing : '') + (o.needs ? '\nNeeds: ' + o.needs : '') + (o.security ? '\nSecurity: ' + o.security : '');
  const pk = CupelKit.packet.encode(o, summary); const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
  const sent = await netlifySend('pilot-request', Object.assign({}, o, { packet: pk })); btn.disabled = false;
  $('#pilotOut').innerHTML = sent ? sentBox('pilot', pk) : packetBox('pilot', pk);
});
renderStatic(); renderRole();
const TABS = ['overview', 'audit', 'pilot', 'vetting', 'experts', 'pay', 'about'];
function showTab(tab, target) {
  document.querySelectorAll('.panel').forEach(p => { p.hidden = p.id !== 'p-' + tab; });
  document.querySelectorAll('.tabrow a').forEach(a => a.setAttribute('aria-selected', String(a.dataset.tab === tab)));
  if (tab === 'overview') requestAnimationFrame(drawHero);
  if (tab === 'pay') loadPayPal();
  const el = target && target !== tab ? document.getElementById(target) : null;
  if (el) el.scrollIntoView({ block: 'start' }); else window.scrollTo(0, 0);
}
function route() {
  const id = decodeURIComponent((location.hash || '#overview').slice(1)) || 'overview';
  if (TABS.includes(id)) return showTab(id, null);
  const el = document.getElementById(id); const p = el && el.closest('.panel');
  showTab(p ? p.id.slice(2) : 'overview', p ? id : null);
}
addEventListener('hashchange', route);
function estimate() {
  const n = Number($('#est-n').value); const [unit, label] = $('#est-type').value.split('|'); const rush = $('#est-rush').checked;
  const u = Number(unit); let cost = Math.min(n, 20) * u + Math.max(0, Math.min(n, 60) - 20) * u * 0.8 + Math.max(0, n - 60) * u * 0.65;
  cost = Math.max(cost, 500); if (rush) cost *= 1.3; cost = Math.round(cost / 50) * 50;
  const days = (rush ? 3 : 5) + Math.max(0, Math.ceil((n - 20) / 15));
  const tooBig = rush && n > 40;
  $('#est-nv').textContent = n;
  $('#est-price').textContent = '$' + cost.toLocaleString('en-US');
  $('#est-found').textContent = '$' + (Math.round(cost / 2 / 50) * 50).toLocaleString('en-US') + ', for our first three clients';
  $('#est-days').textContent = tooBig ? 'Rush covers up to 40 items; choose standard for larger sets' : days + ' working days';
  return { n, label, rush, cost, days };
}
['input', 'change'].forEach(ev => { const f = document.getElementById('estimate'); if (f) f.addEventListener(ev, estimate); });
if (document.getElementById('est-n')) estimate();
document.addEventListener('click', e => {
  if (!e.target.closest('#est-cta')) return;
  const q = estimate(); const v = $('#pf-vol'), nd = $('#pf-needs');
  if (v && !v.value) v.value = q.n + ' ' + q.label;
  if (nd && !nd.value) nd.value = 'Audit estimate: ' + q.n + ' ' + q.label + (q.rush ? ', rush' : '') + ', $' + q.cost.toLocaleString('en-US') + ' standard, report in ' + q.days + ' working days.';
});

const PAYPAL_SRC = 'https://www.paypal.com/sdk/js?client-id=BAAVkpjTIJh8g6TAmcEOYiDGGM8R1DyVRzWtUjGD4ZFwZimayaQv-rs9_K9kTpihltiEhjoSHzpibcyogY&components=hosted-buttons&disable-funding=venmo&currency=USD';
let payState = 'idle';
function payFail() { payState = 'failed'; const f = $('#payFallback'); if (f) f.classList.remove('hide'); }
function loadPayPal() {
  if (payState !== 'idle') return; payState = 'loading';
  const t = setTimeout(payFail, 12000);
  const sc = document.createElement('script'); sc.src = PAYPAL_SRC; sc.async = true;
  sc.onload = () => {
    clearTimeout(t);
    try {
      if (!window.paypal || !window.paypal.HostedButtons) return payFail();
      const r = window.paypal.HostedButtons({ hostedButtonId: 'QENTDUA933NDL' }).render('#paypal-container-QENTDUA933NDL');
      payState = 'ready'; if (r && typeof r.catch === 'function') r.catch(payFail);
    } catch (e) { payFail(); }
  };
  sc.onerror = () => { clearTimeout(t); payFail(); };
  document.body.appendChild(sc);
}
(function setupPay() {
  const sec = document.getElementById('pay'); if (!sec) return;
  if (location.hash === '#pay') loadPayPal();
  if ('IntersectionObserver' in window) { const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { io.disconnect(); loadPayPal(); } }, { rootMargin: '600px' }); io.observe(sec); }
  else loadPayPal();
  if (/[?&]paid=1/.test(location.search) || location.hash === '#paid') { const b = document.getElementById('paidBar'); if (b) b.classList.remove('hide'); }
})();

const cf = $('#contactForm');
if (cf) cf.addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target; const err = $('#contactErr'); const out = $('#contactOut');
  if (f.elements['bot-field'].value) return;
  const o = {}; ['name', 'email', 'topic', 'message'].forEach(k => { o[k] = f.elements[k].value.trim(); });
  const miss = []; if (!o.name) miss.push('your name'); if (!/^\S+@\S+\.\S+$/.test(o.email)) miss.push('a valid email'); if (o.message.length < 10) miss.push('a message');
  if (miss.length) { err.textContent = 'Add ' + miss.join(', ') + ' first.'; return; }
  err.textContent = ''; const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
  const sent = await netlifySend('contact', o); btn.disabled = false;
  if (sent) { f.reset(); out.innerHTML = '<div class="packet"><h3>Message received</h3><p>Thank you. Peter replies within one working day, by email to ' + esc(o.email) + '.</p></div>'; }
  else out.innerHTML = '<div class="packet"><h3>Not sent yet</h3><p>Your message could not be sent just now. Please try again in a few minutes.</p></div>';
});

let rz = 0; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(drawHero, 150); });
if (document.fonts && document.fonts.ready) document.fonts.ready.then(drawHero);
// Route last, once every declaration above exists: a page opened on #pay used to call loadPayPal()
// before payState was initialised, which threw and stopped the rest of this script.
route();
})();
