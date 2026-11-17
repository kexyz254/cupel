(function () {
'use strict';
// Cupel portal. Signs people in with Netlify Identity, then talks only to /api. It holds no secrets and decides
// nothing about access: the API and the database refuse anything a person is not allowed to do, and the portal
// shows their message.
const esc = CupelKit.esc;
const $ = (s, r) => (r || document).querySelector(s);
const IDP = '/.netlify/identity';
const S = { session: null, me: null, authMode: 'signin', invite: null, config: null, catalog: null, cats: null, notice: '' };
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage blocked: session lasts for this page only */ } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
};
let toastT = 0;
function toast(m, bad) { const t = $('#toast'); t.textContent = m; t.className = 'toast' + (bad ? ' bad' : ''); clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hide'), bad ? 6000 : 3500); }
const main = (html) => { $('#main').innerHTML = html; };

// ---------- formatting ----------
const fmtDate = (s) => (s ? new Date(s).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) : '');
const fmtTime = (s) => (s ? new Date(s).toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const money = (c, cur) => { try { return (Number(c) / 100).toLocaleString('en-US', { style: 'currency', currency: cur || 'USD' }); } catch (e) { return (Number(c) / 100).toFixed(2) + ' ' + cur; } };
const pct = (x) => (x === null || x === undefined ? 'No data yet' : Math.round(Number(x) * 1000) / 10 + '%');
const short = (id) => String(id || '').slice(0, 8).toUpperCase();
const STATUS = {
  applicant: ['Applied', 'info'], assessment_pending: ['Assessment set', 'wait'], under_review: ['Under review', 'wait'], verified: ['Verified', 'ok'],
  suspended: ['Suspended', 'act'], expired: ['Expired', 'off'], rejected: ['Not passed', 'off'], assigned: ['To do', 'act'], submitted: ['Submitted', 'wait'],
  decided: ['Decided', 'info'], active: ['Active', 'ok'], revoked: ['Revoked', 'act'], requested: ['Requested', 'wait'], quoted: ['Quote sent', 'act'],
  delivered: ['Delivered', 'info'], accepted: ['Accepted', 'ok'], closed: ['Closed', 'off'], proposed: ['Awaiting decision', 'act'], declined: ['Declined', 'off'],
  withdrawn: ['Withdrawn', 'off'], changes_requested: ['Changes requested', 'act'], issued: ['Due', 'act'], paid: ['Paid', 'ok'], refunded: ['Refunded', 'off'],
  void: ['Void', 'off'], draft: ['Draft', 'off'], registered: ['Registered', 'info'], under_evaluation: ['Under evaluation', 'wait'],
  conditionally_verified: ['Conditionally verified', 'ok'], restricted: ['Restricted', 'act'], pass: ['Pass', 'ok'], fail: ['Not passed', 'off'], hold: ['Hold', 'wait'],
  open: ['Open', 'act'], investigating: ['Investigating', 'wait'], resolved: ['Resolved', 'off'], senior: ['Senior', 'ok'], low: ['Low risk', 'ok'],
  moderate: ['Moderate risk', 'wait'], high: ['High risk', 'act'], critical: ['Critical risk', 'act'], lead: ['Lead', 'info'], expert: ['Expert', 'info'],
  owner: ['Owner', 'info'], member: ['Member', 'off'], admin: ['Admin', 'act'], reviewer: ['Reviewer', 'info'], audit: ['Audit', 'info'], pilot: ['Pilot', 'info'],
};
const stamp = (s) => { const v = STATUS[s] || [String(s || '').replace(/_/g, ' '), 'off']; return '<span class="stamp ' + v[1] + '">' + esc(v[0]) + '</span>'; };
const slipCls = (s) => ({ ok: 'st-ok', act: 'st-act', wait: 'st-wait', info: 'st-info' }[(STATUS[s] || [])[1]] || '');
const verifyLink = (code) => '<a href="/verify/' + encodeURIComponent(code) + '" class="code">' + esc(code) + '</a>';
const empty = (t) => '<div class="empty">' + t + '</div>';
const errBox = (e) => '<div class="wrap"><div class="empty"><b>That did not load.</b> ' + esc(e.message) + ' <button class="linkish" data-act="reload">Try again</button></div></div>';
const opt = (v, label, sel) => '<option value="' + esc(v) + '"' + (sel ? ' selected' : '') + '>' + esc(label) + '</option>';
function dollarsToCents(s) { const m = /^\s*\$?\s*(\d{1,7})(?:\.(\d{1,2}))?\s*$/.exec(String(s || '')); if (!m) throw new Error('Enter an amount like 600 or 600.50'); return Number(m[1]) * 100 + Number(((m[2] || '') + '00').slice(0, 2)); }
function lines(s) { return String(s || '').split(/\n+/).map((x) => x.trim()).filter(Boolean); }
function jsonField(s, name) { try { return JSON.parse(s); } catch (e) { throw new Error(name + ' must be valid JSON'); } }

// ---------- Netlify Identity (GoTrue REST) ----------
function friendlyIdErr(m) {
  if (/email not confirmed/i.test(m)) return 'Confirm your email first: open the link we sent you.';
  if (/invalid.*(grant|password|login|credentials)|no user found|wrong password/i.test(m)) return 'That email and password do not match.';
  if (/already.*(registered|exists)/i.test(m)) return 'An account with that email exists. Sign in instead, or reset your password.';
  if (/signups? not allowed|disabled/i.test(m)) return 'New accounts are by invitation at the moment. Ask Cupel for an invite.';
  if (/password.*(short|least)/i.test(m)) return 'Use a longer password: at least 10 characters.';
  return m;
}
async function idp(method, path, body, opts) {
  opts = opts || {};
  const headers = {}; let payload;
  if (opts.form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(body).toString(); }
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  if (opts.token) headers.Authorization = 'Bearer ' + opts.token;
  let res;
  try { res = await fetch(IDP + path, { method, headers, body: payload }); } catch (e) { throw new Error('Could not reach the sign-in service. Check your connection.'); }
  let j = {}; try { j = await res.json(); } catch (e) { /* empty body */ }
  if (!res.ok) throw new Error(friendlyIdErr(j.error_description || j.msg || j.message || j.error || ('Sign-in request failed (' + res.status + ')')));
  return j;
}
function setSession(t) {
  if (!t || !t.access_token) throw new Error('The sign-in service did not return a session.');
  S.session = { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Date.now() + (Number(t.expires_in) || 3600) * 1000 };
  store.set('cupel.session', S.session);
}
function clearSession() { S.session = null; S.me = null; store.del('cupel.session'); }
async function token() {
  if (!S.session) return null;
  if (S.session.expires_at - 60000 < Date.now()) {
    try { setSession(await idp('POST', '/token', { grant_type: 'refresh_token', refresh_token: S.session.refresh_token }, { form: true })); }
    catch (e) { clearSession(); return null; }
  }
  return S.session.access_token;
}
const clearHash = () => history.replaceState(null, '', location.pathname + location.search);

// ---------- API ----------
async function api(method, path, body) {
  const t = await token();
  const headers = { Accept: 'application/json' };
  if (t) headers.Authorization = 'Bearer ' + t;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try { res = await fetch('/api' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }); }
  catch (e) { throw new Error('Could not reach Cupel. Check your connection and try again.'); }
  let j = {}; try { j = await res.json(); } catch (e) { /* not JSON */ }
  if (res.status === 401 && t) { clearSession(); setTimeout(render, 0); throw new Error('Your session ended. Sign in again.'); }
  if (!res.ok) { const err = new Error(j.error || ('Request failed (' + res.status + ')')); if (j.checks) err.checks = j.checks; throw err; }
  return j;
}
async function config() { if (!S.config) S.config = await api('GET', '/config'); return S.config; }
async function catalog() { if (!S.catalog) S.catalog = await api('GET', '/catalog'); return S.catalog; }

// ---------- events ----------
const FORMS = {}; const ACTS = {};
document.addEventListener('submit', async (e) => {
  const f = e.target.closest('form[data-form]'); if (!f) return;
  e.preventDefault();
  const fn = FORMS[f.dataset.form]; if (!fn) return;
  const intent = e.submitter && e.submitter.value ? e.submitter.value : '';
  if (e.submitter && e.submitter.dataset.confirm && !window.confirm(e.submitter.dataset.confirm)) return;
  const btns = [...f.querySelectorAll('button')]; btns.forEach((b) => { b.disabled = true; });
  const err = f.querySelector('.err'); if (err) err.textContent = '';
  try { await fn(f, Object.fromEntries(new FormData(f)), intent); }
  catch (x) { if (err) err.textContent = x.message; else toast(x.message, true); }
  finally { btns.forEach((b) => { b.disabled = false; }); }
});
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  e.preventDefault();
  const fn = ACTS[b.dataset.act]; if (!fn) return;
  if (b.dataset.confirm && !window.confirm(b.dataset.confirm)) return;
  b.disabled = true;
  try { await fn(b.dataset, b); } catch (x) { toast(x.message, true); } finally { b.disabled = false; }
});
document.addEventListener('input', (e) => {
  const f = e.target.closest('form[data-draft]'); if (!f) return;
  const d = { _at: Date.now() }; for (const el of f.querySelectorAll('textarea[name], input[type=text][name]')) d[el.name] = el.value;
  store.set('cupel.draft.' + f.dataset.draft, d);
});
// clicking the tab or sub-tab you are already on refreshes it (the hash does not change, so no hashchange fires)
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="#"]');
  if (a && !a.dataset.act && a.getAttribute('href') === location.hash) { e.preventDefault(); S.me = null; render(); }
});
ACTS.reload = async () => { S.me = null; await render(); };
ACTS.signout = async () => {
  const t = S.session && S.session.access_token;
  clearSession(); S.authMode = 'signin';
  if (t) idp('POST', '/logout', undefined, { token: t }).catch(() => {});
  location.hash = ''; await render(); toast('Signed out.');
};
async function after(msg) { if (msg) toast(msg); S.me = null; await render(); }

// ---------- routing ----------
function parseHash() { const h = location.hash.replace(/^#/, ''); if (h.includes('=')) return ['', '']; const [a, b] = h.split('/'); return [a || '', decodeURIComponent(b || '')]; }
function tabsFor(me) {
  const r = me.roles, admin = r.includes('admin'), rev = r.includes('reviewer');
  const t = [['overview', 'Overview'], ['expert', 'Assessments']];
  if (me.pods > 0) t.push(['projects', 'Projects']);
  if (rev || admin) t.push(['review', 'Reviews', me.reviews_pending]);
  t.push(['client', 'Client work']);
  if (me.orgs.length || rev || admin) t.push(['agents', 'Agents']);
  if (admin) t.push(['admin', 'Admin']);
  return t;
}
function renderWho() {
  const w = $('#who');
  if (S.session && S.me) {
    w.innerHTML = '<span class="ws">Workspace</span><span><b>' + esc(S.me.profile.full_name) + '</b> <span class="email">' + esc(S.me.profile.email) + '</span></span><button class="btn sm quiet" data-act="signout">Sign out</button>';
  } else {
    w.innerHTML = '<a href="/verify">Verify a passport</a>' + (location.pathname.startsWith('/verify') ? ' <a class="btn sm" href="/app">Sign in</a>' : '');
  }
}
const VIEWS = {};
// renders never overlap: a request made while one is running waits and runs once afterwards
let rendering = null; let again = false;
function render() {
  if (rendering) { again = true; return rendering; }
  rendering = (async () => { try { do { again = false; await renderNow(); } while (again); } finally { rendering = null; } })();
  return rendering;
}
async function renderNow() {
  lastPath = location.pathname;
  if (location.pathname.startsWith('/verify')) { $('#tabs').classList.add('hide'); renderWho(); return renderVerify(); }
  if (!S.session && location.hash.startsWith('#start/')) { store.set('cupel.next', location.hash); S.pending = decodeURIComponent(location.hash.slice(7)); }
  if (!S.session || S.authMode === 'newpw' || S.authMode === 'invite') { $('#tabs').classList.add('hide'); renderWho(); return renderAuth(); }
  const next = store.get('cupel.next');
  if (next && location.hash !== next) { store.del('cupel.next'); S.pending = null; location.hash = next; return; }
  if (next) { store.del('cupel.next'); S.pending = null; }
  if (!S.me) {
    main('<div class="wrap loading">Loading your account</div>');
    try { S.me = await api('GET', '/me'); } catch (e) { if (!S.session) return renderNow(); renderWho(); return main(errBox(e)); }
  }
  renderWho();
  const ts = tabsFor(S.me); const [tab, sub] = parseHash();
  const cur = tab === 'start' ? 'start' : ts.find((x) => x[0] === tab) ? tab : 'overview';
  $('#tabrow').innerHTML = ts.map((x) => '<a href="#' + x[0] + '" role="tab" aria-selected="' + (x[0] === cur || (cur === 'start' && x[0] === 'expert')) + '">' + esc(x[1]) + (x[2] ? '<span class="count">' + x[2] + '</span>' : '') + '</a>').join('');
  $('#tabs').classList.remove('hide');
  main('<div class="wrap loading">Loading</div>');
  try { await VIEWS[cur](sub); } catch (e) { main(errBox(e)); }
}

// ---------- sign-in ----------
function renderAuth() {
  const m = S.authMode;
  let card;
  if (m === 'checkemail') {
    card = '<h2 style="margin-top:0">Check your email</h2><div class="notice">' + esc(S.notice || 'We sent you a link. Open it on this device to continue.') + '</div><div class="actions"><button class="linkish" data-act="authmode" data-mode="signin">Back to sign in</button></div>';
  } else if (m === 'newpw' || m === 'invite') {
    card = '<h2 style="margin-top:0">' + (m === 'invite' ? 'Accept your invitation' : 'Choose a new password') + '</h2><form data-form="' + (m === 'invite' ? 'invite' : 'newpw') + '">' +
      '<label class="fld">New password<input type="password" name="password" autocomplete="new-password" minlength="10" required><small>At least 10 characters.</small></label>' +
      '<p class="err" role="alert"></p><button class="btn seal" type="submit">' + (m === 'invite' ? 'Create my account' : 'Save password') + '</button></form>';
  } else if (m === 'reset') {
    card = '<h2 style="margin-top:0">Reset your password</h2><form data-form="recover"><label class="fld">Email<input type="email" name="email" autocomplete="email" required></label>' +
      '<p class="err" role="alert"></p><button class="btn seal" type="submit">Email me a reset link</button></form><div class="actions"><button class="linkish" data-act="authmode" data-mode="signin">Back to sign in</button></div>';
  } else {
    const up = m === 'signup';
    card = '<div class="seg" role="group" aria-label="Account"><button type="button" data-act="authmode" data-mode="signin" aria-pressed="' + !up + '">Sign in</button><button type="button" data-act="authmode" data-mode="signup" aria-pressed="' + up + '">Create account</button></div>' +
      '<form data-form="' + (up ? 'signup' : 'signin') + '">' +
      (up ? '<label class="fld">Full name<input type="text" name="name" autocomplete="name" required maxlength="200"></label>' : '') +
      '<label class="fld">Email<input type="email" name="email" autocomplete="email" required></label>' +
      '<label class="fld">Password<input type="password" name="password" autocomplete="' + (up ? 'new-password' : 'current-password') + '" ' + (up ? 'minlength="10" ' : '') + 'required>' + (up ? '<small>At least 10 characters.</small>' : '') + '</label>' +
      '<p class="err" role="alert"></p><button class="btn seal" type="submit">' + (up ? 'Create account' : 'Sign in') + '</button></form>' +
      (up ? '<p class="muted" style="font-size:14px">By creating an account you agree that Cupel stores your name, email and the work you submit to run assessments and client projects.</p>'
          : '<div class="actions"><button class="linkish" data-act="authmode" data-mode="reset">Forgot your password?</button></div>');
  }
  const pend = S.pending ? '<div class="notice" style="margin-bottom:14px"><b>Next: your assessment.</b> Sign in, or create an account, and the preflight steps open straight away.' + (m === 'signup' || m === 'checkemail' ? ' If we email you a confirmation link, open it on this device.' : '') + '</div>' : '';
  card = pend + card;
  main('<div class="wrap auth"><div class="auth-l"><canvas id="authG" aria-hidden="true"></canvas><h1>Your Cupel workspace</h1>' +
    '<p class="lede">Assessments, blind reviews, client projects and invoices, each recorded with who did what and when.</p>' +
    '<dl><div><dt>Experts</dt><dd>Take an assessment, then hold a passport anyone can check.</dd></div><div><dt>Reviewers</dt><dd>Score submissions without seeing who wrote them.</dd></div>' +
    '<div><dt>Clients</dt><dd>Request work, accept quotes, review deliverables and pay invoices.</dd></div></dl></div>' +
    '<div class="auth-card">' + card + '</div></div>');
  const g = $('#authG'); if (g) requestAnimationFrame(() => CupelKit.guilloche(g, { color: '#2C6E8F', alpha: 0.2, cx: 0.85, cy: 0.25, scale: 0.55 }));
}
ACTS.authmode = async (d) => { S.authMode = d.mode; renderAuth(); };
FORMS.signin = async (f, v) => {
  setSession(await idp('POST', '/token', { grant_type: 'password', username: v.email.trim(), password: v.password }, { form: true }));
  S.authMode = 'signin'; await render();
};
FORMS.signup = async (f, v) => {
  const r = await idp('POST', '/signup', { email: v.email.trim(), password: v.password, data: { full_name: v.name.trim() } });
  if (r.access_token) { setSession(r); return render(); }
  S.authMode = 'checkemail'; S.notice = 'We sent a confirmation link to ' + v.email.trim() + '. Open it to finish creating your account.'; renderAuth();
};
FORMS.recover = async (f, v) => {
  await idp('POST', '/recover', { email: v.email.trim() });
  S.authMode = 'checkemail'; S.notice = 'If an account uses ' + v.email.trim() + ', a reset link is on its way.'; renderAuth();
};
FORMS.newpw = async (f, v) => {
  await idp('PUT', '/user', { password: v.password }, { token: await token() });
  S.authMode = 'signin'; await render(); toast('Password saved.');
};
FORMS.invite = async (f, v) => {
  setSession(await idp('POST', '/verify', { token: S.invite, type: 'signup', password: v.password }));
  S.invite = null; S.authMode = 'signin'; await render(); toast('Welcome to Cupel.');
};

// ---------- public verification ----------
async function renderVerify() {
  const code = decodeURIComponent(location.pathname.replace(/^\/verify\/?/, '')).trim().toUpperCase();
  const form = '<form data-form="verify" class="inline" style="max-width:560px;margin-top:18px"><label class="fld">Passport code<input type="text" name="code" placeholder="CP-XXXXXXXXXX" value="' + esc(code) + '" required></label><button class="btn seal" type="submit">Check</button><p class="err" role="alert" style="flex-basis:100%"></p></form>';
  let body = '';
  if (code) {
    try {
      const r = await api('GET', '/verify/' + encodeURIComponent(code));
      const p = r.passport;
      const live = p.status === 'active' || p.status === 'verified' || p.status === 'conditionally_verified';
      body = '<div class="passport" style="margin-top:22px"><canvas id="ppG" aria-hidden="true"></canvas><div class="slip-h"><div><p class="muted">' + (r.kind === 'agent' ? 'AI agent passport' : 'Expert passport') + '</p><div class="code">' + esc(p.public_code) + '</div></div>' + stamp(p.status) + '</div>' +
        (r.kind === 'agent'
          ? '<dl class="facts"><div><dt>Agent</dt><dd>' + esc(p.agent) + '</dd></div><div><dt>Owner</dt><dd>' + esc(p.owner) + '</dd></div><div><dt>Version</dt><dd>' + esc(p.version) + '</dd></div><div><dt>Model</dt><dd>' + esc([p.model, p.model_version].filter(Boolean).join(' ')) + '</dd></div><div><dt>Capability</dt><dd>' + esc(p.capability) + '</dd></div>' +
            '<div><dt>Runs</dt><dd class="num">' + esc(p.evidence.runs) + ' (' + pct(p.evidence.pass_rate) + ' passed)</dd></div><div><dt>Issued</dt><dd>' + fmtDate(p.issued_at) + '</dd></div><div><dt>Expires</dt><dd>' + fmtDate(p.expires_at) + '</dd></div></dl>' +
            '<section><h3>Known limitations</h3><p>' + esc(p.limitations) + '</p><p class="muted" style="font-size:14px">Configuration fingerprint <span class="code">' + esc(String(p.config_hash).slice(0, 16)) + '</span>. A passport covers this exact configuration only; a changed model, tool set or permission needs a new assessment.</p></section>'
          : '<dl class="facts"><div><dt>Domain</dt><dd>' + esc(p.domain) + '</dd></div>' + (p.specialisation ? '<div><dt>Specialisation</dt><dd>' + esc(p.specialisation) + '</dd></div>' : '') + '<div><dt>Level</dt><dd>' + esc(p.level === 'senior' ? 'Senior' : 'Verified') + '</dd></div><div><dt>Issued</dt><dd>' + fmtDate(p.issued_at) + '</dd></div><div><dt>Expires</dt><dd>' + fmtDate(p.expires_at) + '</dd></div></dl>' +
            '<section><p class="muted" style="font-size:14.5px">Issued after a written assessment scored by two independent reviewers against a published rubric. Cupel verifies skills in this domain; it does not verify professional licences.</p></section>') +
        (live ? '' : '<section><p class="err">This passport is not currently valid.</p></section>') + '</div>';
    } catch (e) { body = '<div class="empty" style="margin-top:22px">' + esc(e.message) + '</div>'; }
  }
  main('<div class="wrap"><div class="head"><div><h1>Verify a passport</h1><p>Check a Cupel expert or AI agent passport. You see its status, domain or capability, and dates. Nothing private is shown.</p></div></div>' + form + body + '</div>');
  const g = $('#ppG'); if (g) requestAnimationFrame(() => CupelKit.guilloche(g, { color: '#2C6E8F', alpha: 0.14, cx: 0.9, cy: 0.2, scale: 0.7 }));
}
FORMS.verify = async (f, v) => { history.pushState(null, '', '/verify/' + encodeURIComponent(v.code.trim().toUpperCase())); await renderVerify(); };
// popstate also fires on every hash change; only path changes (the verify pages) are handled here, hashchange does the rest
let lastPath = location.pathname;
window.addEventListener('popstate', () => { if (location.pathname !== lastPath) { lastPath = location.pathname; render(); } });

// ---------- overview ----------
VIEWS.overview = async () => {
  const me = S.me; const roles = me.roles; const todo = [];
  if (me.expert && me.expert.status === 'assessment_pending') todo.push(['act', 'Your assessment is open', 'Write your answers, run the checks and submit within 7 days of starting. Drafts save to your account as you type.', '#expert', 'Open the assessment']);
  if (me.reviews_pending) todo.push(['act', me.reviews_pending + (me.reviews_pending === 1 ? ' review is' : ' reviews are') + ' waiting for you', 'Score each criterion against its written anchors, note your evidence, then submit.', '#review', 'Open reviews']);
  if (roles.includes('admin')) {
    const ov = await api('GET', '/admin/overview'); const q = ov.queue;
    const items = [[q.applicants, 'applicant(s) to assess', '#admin/people'], [q.needs_reviewers, 'submission(s) need reviewers', '#admin/assessments'], [q.awaiting_decision, 'assessment(s) ready for a decision', '#admin/assessments'],
      [q.needs_passport, 'pass(es) without a passport', '#admin/assessments'], [q.projects_requested, 'project request(s) to quote', '#admin/clients'], [q.deliverables_waiting, 'deliverable(s) waiting on clients', '#admin/clients'],
      [q.unmatched_payments, 'payment(s) to match to invoices', '#admin/payments'], [q.agents_pending, 'agent(s) in evaluation', '#agents']];
    items.filter((i) => i[0] > 0).forEach((i) => todo.push(['wait', i[0] + ' ' + i[1], '', i[2], 'Open']));
  }
  if (!me.expert) todo.push(['info', 'Get verified', 'Choose one of 12 assessments, specialist or generalist. Preflight, write, run the checks, submit; two reviewers score it without seeing your name. A pass earns a passport clients can check.', '#expert', 'Choose an assessment']);
  if (!me.orgs.length) todo.push(['info', 'Bring work to Cupel', 'Set up your organisation to request a task audit or pilot, accept quotes, review deliverables and pay invoices.', '#client', 'Set up an organisation']);
  const passports = me.passports.length ? '<h2>Your passports</h2><div class="tblwrap"><table class="tbl"><thead><tr><th>Code</th><th>Domain</th><th>Level</th><th>Status</th><th>Expires</th></tr></thead><tbody>' +
    me.passports.map((p) => '<tr><td>' + verifyLink(p.code) + '</td><td>' + esc(p.domain) + '</td><td>' + esc(p.level === 'senior' ? 'Senior' : 'Verified') + '</td><td>' + stamp(p.status) + '</td><td>' + fmtDate(p.expires_at) + '</td></tr>').join('') + '</tbody></table></div>' : '';
  main('<div class="wrap"><div class="head"><div><h1>' + esc(me.profile.full_name) + '</h1><p>' + (roles.length ? roles.map(stamp).join('') : '') + (me.expert ? stamp(me.expert.status) : '') + (me.orgs.length ? ' Member of ' + me.orgs.map((o) => esc(o.name)).join(', ') : '') + '</p></div></div>' +
    '<h2>What needs you</h2>' + (todo.length ? todo.map((t) => '<div class="slip st-' + t[0] + '"><div class="slip-h"><div><h3>' + esc(t[1]) + '</h3>' + (t[2] ? '<p>' + esc(t[2]) + '</p>' : '') + '</div><a class="btn sm" href="' + t[3] + '">' + esc(t[4]) + '</a></div></div>').join('') : empty('Nothing is waiting on you right now.')) +
    passports +
    '<h2>Your profile</h2><form data-form="profile" class="inline" style="max-width:640px"><label class="fld">Name shown to Cupel and clients<input type="text" name="full_name" value="' + esc(me.profile.full_name) + '" maxlength="200" required></label><button class="btn" type="submit">Save name</button><p class="err" role="alert" style="flex-basis:100%"></p></form>' +
    '<p class="muted" style="font-size:14.5px">Signed in as ' + esc(me.profile.email) + '. To change your email or password, use <button class="linkish" data-act="pwreset">a reset link</button>.</p></div>');
};
FORMS.profile = async (f, v) => { await api('PATCH', '/me', { full_name: v.full_name }); await after('Name saved.'); };
ACTS.pwreset = async () => { await idp('POST', '/recover', { email: S.me.profile.email }); toast('A reset link is on its way to ' + S.me.profile.email + '.'); };

// ---------- expert: assessments (2.1: self-start with preflight, account drafts, automated checks) ----------
const TRACKS = [['specialist', 'Specialist', 'Deep expertise in one field.'], ['generalist', 'Generalist', 'No specialist degree needed: careful reading, checking and judgement.']];
const hours = (m) => (Math.round(Number(m || 0) / 6) / 10) + ' hours';
function catalogHtml(cat, busy) {
  const dn = Object.fromEntries((cat.domains || []).map((d) => [d.id, d.name]));
  return TRACKS.map(([id, label, blurb]) => {
    const ts = (cat.templates || []).filter((t) => ((t.brief && t.brief.track) || 'specialist') === id);
    if (!ts.length) return '';
    return '<h3 style="margin:22px 0 2px">' + esc(label) + ' assessments</h3><p class="muted" style="margin:0 0 6px">' + esc(blurb) + '</p><div class="cat">' +
      ts.map((t) => '<div class="catrow"><div><b>' + esc(t.title) + '</b><span class="muted"> ' + esc(dn[t.domain_id] || '') + ', about ' + hours(t.brief && t.brief.minutes) + '</span></div>' +
        (busy ? '<span class="muted" style="font-size:14px">Finish your open assessment first</span>' : '<a class="btn sm" href="#start/' + encodeURIComponent(t.code) + '">Start</a>') + '</div>').join('') + '</div>';
  }).join('');
}
function checksHtml(c, title) {
  if (!c || (!c.hard && !c.flags)) return '';
  const li = (cls, sym, x) => '<li class="' + cls + '"><span aria-hidden="true">' + sym + '</span> ' + esc(x.message) + '</li>';
  const hard = (c.hard || []).map((x) => li('ck-hard', '✖', x)).join(''); const flags = (c.flags || []).map((x) => li('ck-flag', '!', x)).join('');
  const info = (c.info || []).filter((x) => x.id !== 'words').map((x) => li('ck-info', '·', x)).join('');
  const verdict = (c.hard || []).length ? '<b class="ck-bad">' + c.hard.length + ' problem' + (c.hard.length === 1 ? '' : 's') + ' to fix before submitting.</b>' : '<b class="ck-ok">Ready to submit.</b>' + ((c.flags || []).length ? ' ' + c.flags.length + ' note' + (c.flags.length === 1 ? '' : 's') + ' for you and the reviewers.' : ' No flags.');
  return '<div class="checks"><h4>' + esc(title || 'Automated checks') + '</h4><p>' + verdict + '</p><ul>' + hard + flags + info + '</ul></div>';
}
function hintHtml(h, locked) {
  if (!h || h.found === undefined) return locked === false ? '<div class="checks"><h4>Answer-key hint</h4><p class="muted">Appears after you submit your own scores, so it cannot anchor your review.</p></div>' : '';
  return '<div class="checks"><h4>Answer-key hint</h4><p><b>' + esc(h.found) + ' of ' + esc(h.of) + '</b> planted issues matched in the answer; this suggests <b>' + esc(h.suggested) + '</b> on ' + esc(h.criterion_name || h.criterion) + '.' +
    (h.duplicate_of_another ? ' <b class="ck-bad">The answers are identical to another submission.</b>' : '') + '</p><p class="muted" style="font-size:13.5px">' + esc(h.note || '') + '</p>' +
    '<details><summary>Item by item</summary><ul>' + (h.detail || []).map((d) => '<li class="' + (d.found ? 'ck-info' : 'ck-flag') + '">' + esc(d.id) + (d.ref ? ' (item ' + esc(d.ref) + (d.located ? '' : ', not labelled') + ')' : '') + ': ' + (d.found ? 'matched "' + esc((d.evidence || []).join('", "')) + '"' : 'not matched') + '</li>').join('') + '</ul></details></div>';
}
function briefHtml(b) {
  return (b.who ? '<p>' + esc(b.who) + '</p>' : '') +
    (b.good && b.good.length ? '<h3 style="margin-top:14px">What good work looks like</h3><ul>' + b.good.map((g) => '<li>' + esc(g) + '</li>').join('') + '</ul>' : '') +
    (b.policy ? '<div class="notice" style="margin:14px 0">' + [b.policy.ai, b.policy.nda, b.policy.privacy].filter(Boolean).map(esc).join(' ') + '</div>' : '');
}
function preflightBoxes(prefix) {
  return CupelKit.PREFLIGHT.map((x) => '<label class="check"><input type="checkbox" name="' + prefix + x.id + '" required> ' + esc(x.text) + '</label>').join('');
}
function readPreflight(v, prefix) { const o = {}; for (const x of CupelKit.PREFLIGHT) o[x.id] = v[prefix + x.id] === 'on'; return o; }
function sinceText(iso) { if (!iso) return ''; const m = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000)); return m < 90 ? m + ' minutes ago' : m < 2880 ? Math.round(m / 60) + ' hours ago' : Math.round(m / 1440) + ' days ago'; }
VIEWS.expert = async () => {
  const me = S.me;
  const appForm = (e) => '<form data-form="apply"><div class="grid">' +
    '<label class="fld wide">Your field, in a few words<input type="text" name="headline" maxlength="300" required value="' + esc(e ? e.headline : '') + '" placeholder="For example: numerical methods for fluid dynamics"></label>' +
    '<label class="fld">Links to your work<textarea name="links" placeholder="One https link per line: repositories, papers, profiles">' + esc(e ? e.links.join('\n') : '') + '</textarea><small>Up to five. Public work only.</small></label>' +
    '<label class="fld">Hours a week you could give<input type="number" name="hours" min="0" max="80" value="' + esc(e && e.hours_per_week != null ? e.hours_per_week : '') + '"></label>' +
    '</div><p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit">' + (e ? 'Save details' : 'Apply') + '</button></div></form>';
  const [list, cat] = await Promise.all([me.expert ? api('GET', '/expert/assignments') : Promise.resolve([]), catalog()]);
  const busy = list.some((a) => a.status === 'assigned');
  const e = me.expert;
  const intro = '<div class="head"><div><h1>Assessments</h1><p>' + (e ? stamp(e.status) + ' ' + esc(e.headline) : 'Cupel verifies people on written work, not CVs. Choose an assessment: preflight, write, run the checks, submit. Two reviewers score it without seeing your name; a pass earns a passport.') + '</p></div></div>';
  main('<div class="wrap">' + intro + (list.length ? list.map(assignmentSlip).join('') : '') +
    '<h2>' + (list.length ? 'Start another assessment' : 'Choose an assessment') + '</h2>' + catalogHtml(cat, busy) +
    (e ? '<details style="margin-top:28px"><summary>Your profile details</summary><div class="slip">' + appForm(e) + '</div></details>'
       : '<details style="margin-top:28px"><summary>Not ready to start? Register your interest instead</summary><div class="slip"><p class="muted">Tell us your field and Cupel can set an assessment for you. You will still confirm the preflight before it opens.</p>' + appForm(null) + '</div></details>') + '</div>');
  for (const a of list) {
    const f = $('form[data-draft="' + a.id + '"]'); if (!f) continue;
    const local = store.get('cupel.draft.' + a.id); const server = a.draft;
    const useLocal = local && (!server || (local._at && local._at > Date.parse(server.updated_at)));
    const src = useLocal ? local : server ? Object.assign({ links: (server.links || []).join('\n') }, Object.fromEntries(Object.entries(server.answers || {}).map(([k, val]) => ['part:' + k, val]))) : null;
    if (src) for (const [k, val] of Object.entries(src)) { const el = f.querySelector('[name="' + k + '"]'); if (el && !el.value && typeof val === 'string') el.value = val; }
    const n = f.querySelector('.draftnote'); if (n && server) n.textContent = 'Draft saved to your account ' + fmtTime(server.updated_at) + '.';
  }
};
function assignmentSlip(a) {
  const b = a.brief || {}; const parts = b.parts || [];
  const head = '<div class="slip-h"><div><h3>' + esc(a.title) + '</h3><p>' + esc(a.domain) + ', version ' + esc(a.version) + (a.started_at ? '. Started ' + sinceText(a.started_at) : '') + (a.due_at ? '. Due ' + fmtDate(a.due_at) : '') + '</p></div>' + stamp(a.status) + '</div>';
  const rubric = '<details><summary>How it is scored</summary><ul>' + (a.rubric || []).map((c) => '<li>' + esc(c.name) + ', ' + esc(c.weight) + '%' + (c.objective ? ' (must reach 2 of 4)' : '') + '</li>').join('') + '</ul></details>';
  if (a.status === 'assigned' && !a.preflight_done) {
    return '<div class="slip st-act">' + head + '<section><h3>Preflight</h3><p>Cupel set this assessment for you. Before you open it, confirm the rules. About ' + hours(b.minutes) + ' in total; you can save drafts and come back.</p>' + briefHtml(b) + rubric +
      '<form data-form="preflight" data-id="' + esc(a.id) + '"><div style="display:grid;gap:8px;margin-top:10px">' + preflightBoxes('pf:') + '</div><p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit">Confirm and open the assessment</button></div></form></section></div>';
  }
  if (a.status === 'assigned') {
    return '<div class="slip st-act">' + head + '<section>' + briefHtml(b) + rubric + '</section>' +
      '<form data-form="submitAssessment" data-id="' + esc(a.id) + '" data-draft="' + esc(a.id) + '">' +
      parts.map((p) => '<section class="part"><h3>' + esc(p.title) + (p.minutes ? ' <span class="muted" style="font-weight:500;font-size:15px">about ' + esc(p.minutes) + ' minutes</span>' : '') + '</h3><p>' + esc(p.prompt) + '</p>' +
        (p.material ? '<pre class="mat" tabindex="0">' + esc(p.material) + '</pre>' : '') +
        '<label class="fld">' + esc(p.answerLabel || 'Your answer') + '<textarea class="tall" name="part:' + esc(p.id) + '" required></textarea></label></section>').join('') +
      '<section><label class="fld">Links to code or notes' + (parts.some((p) => p.linksRequired) ? ' (required)' : '') + '<textarea name="links" placeholder="One https link per line"></textarea></label>' +
      '<div style="display:grid;gap:8px;margin-top:12px"><label class="check"><input type="checkbox" name="own_work" required> This is my own work, written for this assessment.</label>' +
      '<label class="check"><input type="checkbox" name="no_confidential" required> It contains nothing from employer, client or platform work that I must keep confidential.</label></div>' +
      '<div id="checks-' + esc(a.id) + '"></div>' +
      '<p class="err" role="alert"></p><div class="actions"><button class="btn" type="button" data-act="runChecks" data-id="' + esc(a.id) + '">Run checks</button><button class="btn seal" type="submit" data-confirm="Submit your assessment? You cannot change it afterwards.">Submit assessment</button><span class="muted draftnote" style="font-size:14px">Drafts save to your account as you type.</span></div></section></form></div>';
  }
  const answers = a.submission ? '<details><summary>Your submitted answers</summary>' + parts.map((p) => '<h3 style="margin-top:12px">' + esc(p.title) + '</h3><div class="answer">' + esc(a.submission.answers[p.id] || '') + '</div>').join('') + '</details>' : '';
  const ck = a.submission && a.submission.checks && a.submission.checks.flags ? checksHtml(a.submission.checks, 'Automated checks at submission') : '';
  let state = '';
  if (a.decision) {
    state = '<dl class="facts"><div><dt>Outcome</dt><dd>' + stamp(a.decision.outcome) + '</dd></div><div><dt>Weighted score</dt><dd class="num">' + esc(Number(a.decision.weighted_score).toFixed(2)) + ' of 4</dd></div><div><dt>Decided</dt><dd>' + fmtDate(a.decision.decided_at) + '</dd></div>' +
      (a.passport_code ? '<div><dt>Passport</dt><dd>' + verifyLink(a.passport_code) + '</dd></div>' : '') + '</dl>' +
      (a.decision.outcome === 'pass' && !a.passport_code ? '<p class="muted">Your passport is being issued.</p>' : '') +
      (a.decision.outcome === 'fail' ? '<p class="muted">This attempt did not pass. You can retake this assessment 90 days after the decision, and start a different one at any time.</p>' : '');
  } else {
    state = '<p>Submitted ' + fmtDate(a.submission && a.submission.submitted_at) + '. Two reviewers score it independently against the rubric. You will see the decision here.</p>';
  }
  return '<div class="slip ' + slipCls(a.decision ? a.decision.outcome : a.status) + '">' + head + '<section>' + state + ck + answers + rubric + '</section></div>';
}
function formAnswers(f) {
  const answers = {}; for (const el of f.querySelectorAll('textarea[name^="part:"]')) answers[el.name.slice(5)] = el.value;
  return { answers, links: lines(f.querySelector('textarea[name="links"]').value) };
}
FORMS.apply = async (f, v) => {
  await api('POST', '/expert/apply', { headline: v.headline, links: lines(v.links), hours_per_week: v.hours === '' ? null : Number(v.hours) });
  await after('Details saved.');
};
FORMS.preflight = async (f, v) => { await api('POST', '/expert/assignments/' + f.dataset.id + '/preflight', { preflight: readPreflight(v, 'pf:') }); await after('Preflight confirmed. The assessment is open.'); };
ACTS.runChecks = async (d) => {
  const f = $('form[data-draft="' + d.id + '"]'); const box = document.getElementById('checks-' + d.id);
  const er = f.querySelector('.err'); if (er) er.textContent = '';
  const { answers, links } = formAnswers(f);
  const r = await api('POST', '/expert/assignments/' + d.id + '/check', { answers, links });
  box.innerHTML = checksHtml(r, 'Automated checks'); box.scrollIntoView({ block: 'nearest' });
};
FORMS.submitAssessment = async (f, v) => {
  const { answers, links } = formAnswers(f);
  try {
    await api('POST', '/expert/assignments/' + f.dataset.id + '/submit', { answers, links, declarations: { own_work: v.own_work === 'on', no_confidential: v.no_confidential === 'on' } });
  } catch (e) {
    if (e.checks) { const box = document.getElementById('checks-' + f.dataset.id); if (box) { box.innerHTML = checksHtml(e.checks, 'Automated checks'); box.scrollIntoView({ block: 'nearest' }); } }
    throw e;
  }
  store.del('cupel.draft.' + f.dataset.id);
  await after('Assessment submitted. Two reviewers will score it.');
};
// drafts go to the account a few seconds after typing stops (and stay on this device as a backup)
const draftT = {};
document.addEventListener('input', (e) => {
  const f = e.target.closest('form[data-draft]'); if (!f) return;
  const id = f.dataset.draft; clearTimeout(draftT[id]);
  draftT[id] = setTimeout(async () => {
    const n = f.querySelector('.draftnote');
    try { const { answers, links } = formAnswers(f); const r = await api('PUT', '/expert/assignments/' + id + '/draft', { answers, links }); if (n) n.textContent = 'Draft saved to your account ' + fmtTime(r.saved_at) + '.'; }
    catch (x) { if (n) n.textContent = 'Saved on this device only: ' + x.message; }
  }, 3000);
});

// ---------- start an assessment: preflight steps ----------
const PF_STEPS = ['The assessment', 'About you', 'The rules', 'Your setup'];
VIEWS.start = async (code) => {
  const [cat, list] = await Promise.all([catalog(), S.me.expert ? api('GET', '/expert/assignments') : Promise.resolve([])]);
  const t = (cat.templates || []).find((x) => x.code === code);
  if (!t) return main('<div class="wrap">' + empty('That assessment does not exist. <a href="#expert">See all assessments</a>.') + '</div>');
  const open = list.find((a) => a.status === 'assigned');
  if (open) return main('<div class="wrap"><div class="head"><div><h1>' + esc(t.title) + '</h1></div></div><div class="notice">You have an assessment in progress (' + esc(open.title) + '). Finish or submit it first; you can then start this one.</div><div class="actions"><a class="btn seal" href="#expert">Open my assessment</a></div></div>');
  if (!S.pf || S.pf.code !== code) S.pf = { code, step: 0, data: { headline: S.me.expert ? S.me.expert.headline : '', links: S.me.expert ? S.me.expert.links.join('\n') : '', hours: S.me.expert && S.me.expert.hours_per_week != null ? String(S.me.expert.hours_per_week) : '' } };
  const st = S.pf.step; const b = t.brief || {}; const dom = (cat.domains || []).find((d) => d.id === t.domain_id) || {};
  const due = new Date(Date.now() + 7 * 864e5);
  const bar = '<ol class="pfbar">' + PF_STEPS.map((x, i) => '<li class="' + (i < st ? 'done' : i === st ? 'cur' : '') + '"><span>' + (i + 1) + '</span>' + esc(x) + '</li>').join('') + '</ol>';
  let body = '';
  if (st === 0) {
    body = '<p>' + esc(b.who || '') + '</p><dl class="facts"><div><dt>Field</dt><dd>' + esc(dom.name || '') + '</dd></div><div><dt>Track</dt><dd>' + esc(b.track === 'generalist' ? 'Generalist' : 'Specialist') + '</dd></div><div><dt>Time</dt><dd>About ' + hours(b.minutes) + '</dd></div><div><dt>Deadline</dt><dd>7 days from the start</dd></div></dl>' +
      (dom.restrictions ? '<div class="notice" style="margin:10px 0">' + esc(dom.restrictions) + '</div>' : '') +
      '<h3>The parts</h3><ol>' + (b.parts || []).map((p) => '<li><b>' + esc(p.title.replace(/^Part \d+\.\s*/, '')) + '</b>, about ' + esc(p.minutes) + ' minutes. <span class="muted">' + esc(p.prompt.split('. ')[0]) + '.</span></li>').join('') + '</ol>' +
      ((b.good || []).length ? '<h3>What good work looks like</h3><ul>' + b.good.map((g) => '<li>' + esc(g) + '</li>').join('') + '</ul>' : '') +
      '<h3>How it is scored</h3><ul>' + (t.rubric || []).map((c) => '<li>' + esc(c.name) + ', ' + esc(c.weight) + '%' + (c.objective ? ' (must reach 2 of 4)' : '') + '</li>').join('') + '</ul>' +
      '<p class="muted">Two reviewers score each criterion from 0 to 4 against written anchors, without seeing your name. A weighted score of ' + esc((t.pass_rules && t.pass_rules.verified_min) || 2.6) + ' passes; ' + esc((t.pass_rules && t.pass_rules.senior_min) || 3.2) + ' earns a senior passport. Before you submit, automated checks look for empty parts, missing labelled sections, unusable links and pasted material.</p>';
  } else if (st === 1) {
    body = '<form data-form="pfStep" id="pfForm"><div class="grid"><label class="fld wide">Your field, in a few words<input type="text" name="headline" maxlength="300" required value="' + esc(S.pf.data.headline) + '" placeholder="For example: careful generalist, or numerical methods for fluid dynamics"></label>' +
      '<label class="fld">Links to your work (optional)<textarea name="links" placeholder="One https link per line">' + esc(S.pf.data.links) + '</textarea></label><label class="fld">Hours a week you could give<input type="number" name="hours" min="0" max="80" value="' + esc(S.pf.data.hours) + '"></label></div><p class="err" role="alert"></p></form>';
  } else if (st === 2) {
    body = '<div class="notice" style="margin-bottom:12px">' + [b.policy && b.policy.ai, b.policy && b.policy.nda, b.policy && b.policy.privacy].filter(Boolean).map(esc).join('<br><br>') + '</div>' +
      '<form data-form="pfStep" id="pfForm"><div style="display:grid;gap:8px">' + CupelKit.PREFLIGHT.filter((x) => x.id !== 'time_ok').map((x) => '<label class="check"><input type="checkbox" name="pf:' + x.id + '"' + (S.pf.data['pf:' + x.id] ? ' checked' : '') + ' required> ' + esc(x.text) + '</label>').join('') + '</div><p class="err" role="alert"></p></form>';
  } else {
    let storage = false; try { localStorage.setItem('cupel.t', '1'); localStorage.removeItem('cupel.t'); storage = true; } catch (x) { /* blocked */ }
    const wide = window.innerWidth >= 700;
    const row = (ok, txt) => '<li class="' + (ok ? 'ck-info' : 'ck-flag') + '"><span aria-hidden="true">' + (ok ? '✓' : '!') + '</span> ' + esc(txt) + '</li>';
    body = '<div class="checks"><h4>Your setup</h4><ul>' + row(true, 'Drafts save to your account a few seconds after you stop typing, so you can switch devices.') +
      row(storage, storage ? 'This browser also keeps a backup copy of your draft.' : 'This browser blocks storage: drafts still save to your account, but keep the tab open while you write.') +
      row(navigator.onLine !== false, navigator.onLine !== false ? 'You are online.' : 'You seem to be offline: drafts save when you reconnect.') +
      row(wide, wide ? 'Your screen is wide enough to read the material comfortably.' : 'A phone works, but a larger screen is easier for the material.') + '</ul></div>' +
      '<h3>Your time plan</h3><ul>' + (b.parts || []).map((p) => '<li>' + esc(p.title.replace(/\..*$/, '')) + ': about ' + esc(p.minutes) + ' minutes</li>').join('') + '<li>Deadline: ' + fmtDate(due.toISOString()) + ' (7 days after you start)</li></ul>' +
      '<form data-form="pfStart" id="pfForm"><label class="check"><input type="checkbox" name="pf:time_ok" required> ' + esc(CupelKit.PREFLIGHT.find((x) => x.id === 'time_ok').text) + '</label><p class="err" role="alert"></p></form>';
  }
  const nav = '<div class="actions">' + (st > 0 ? '<button class="btn" data-act="pfBack">Back</button>' : '') +
    (st < 3 ? '<button class="btn seal" ' + (st === 0 ? 'data-act="pfNext"' : 'type="submit" form="pfForm"') + '>Next: ' + esc(PF_STEPS[st + 1].toLowerCase()) + '</button>' : '<button class="btn seal" type="submit" form="pfForm">Start the assessment</button>') + '</div>';
  main('<div class="wrap"><p><a href="#expert">All assessments</a></p><div class="head"><div><h1>' + esc(t.title) + '</h1><p>Preflight: four short steps before the clock starts. Nothing is recorded until you press Start.</p></div></div>' + bar + '<div class="slip st-info pf">' + body + nav + '</div></div>');
};
ACTS.pfNext = async () => { S.pf.step = Math.min(3, S.pf.step + 1); await VIEWS.start(S.pf.code); window.scrollTo(0, 0); };
ACTS.pfBack = async () => { S.pf.step = Math.max(0, S.pf.step - 1); await VIEWS.start(S.pf.code); window.scrollTo(0, 0); };
FORMS.pfStep = async (f, v) => {
  if (S.pf.step === 1) { if (String(v.headline || '').trim().length < 3) throw new Error('Describe your field in a few words.'); const bad = lines(v.links).filter((l) => !/^https:\/\//.test(l)); if (bad.length) throw new Error('Links must start with https://'); Object.assign(S.pf.data, { headline: v.headline.trim(), links: v.links || '', hours: v.hours || '' }); }
  if (S.pf.step === 2) { for (const x of CupelKit.PREFLIGHT) if (x.id !== 'time_ok') { if (v['pf:' + x.id] !== 'on') throw new Error('Confirm every rule to continue.'); S.pf.data['pf:' + x.id] = true; } }
  await ACTS.pfNext();
};
FORMS.pfStart = async (f, v) => {
  const pf = {}; for (const x of CupelKit.PREFLIGHT) pf[x.id] = x.id === 'time_ok' ? v['pf:time_ok'] === 'on' : Boolean(S.pf.data['pf:' + x.id]);
  if (!pf.time_ok) throw new Error('Confirm your time plan to start.');
  const d = S.pf.data;
  await api('POST', '/expert/start', { code: S.pf.code, preflight: pf, headline: d.headline, links: lines(d.links), hours_per_week: d.hours === '' ? null : Number(d.hours) });
  S.pf = null; S.me = null; location.hash = '#expert'; toast('Your assessment has started. Drafts save to your account.');
};

// ---------- expert: project pods ----------
VIEWS.projects = async () => {
  const list = await api('GET', '/expert/projects');
  main('<div class="wrap"><div class="head"><div><h1>Projects</h1><p>Client projects you are staffed on. Clients see your name, role and passport, nothing else.</p></div></div>' +
    (list.length ? list.map((p) => '<div class="slip ' + slipCls(p.status) + '"><div class="slip-h"><div><h3>' + esc(p.title) + '</h3><p>' + esc(p.kind === 'audit' ? 'Task audit' : 'Pilot') + '. Your role: ' + esc(p.my_role) + '</p></div>' + stamp(p.status) + '</div>' +
      '<section><h3>Brief</h3><p style="white-space:pre-wrap">' + esc(p.brief) + '</p></section>' +
      '<section><h3>Pod</h3><p>' + p.pod.map((m) => esc(m.full_name) + ' (' + esc(m.role) + (m.passport_code ? ', ' + verifyLink(m.passport_code) : '') + ')').join('; ') + '</p></section>' +
      '<section><h3>Deliverables</h3>' + (p.deliverables.length ? p.deliverables.map((d) => deliverableRow(d, false)).join('') : '<p class="muted">Nothing delivered yet.</p>') + '</section>' +
      (p.status === 'active' ? '<section><h3>Submit a deliverable</h3><form data-form="deliver" data-id="' + esc(p.id) + '"><div class="grid"><label class="fld wide">Title<input type="text" name="title" maxlength="200" required></label>' +
        '<label class="fld wide">Summary for the client<textarea name="summary" required minlength="20" placeholder="What is delivered, what was checked, what is still open"></textarea></label><label class="fld wide">Link<input type="url" name="link" placeholder="https://"></label></div>' +
        '<p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit">Submit deliverable</button></div></form></section>' : '') + '</div>').join('') : empty('You are not staffed on a project yet.')) + '</div>');
};
function deliverableRow(d, clientCanDecide) {
  return '<div class="slip ' + slipCls(d.status) + '" style="margin:10px 0"><div class="slip-h"><div><h3>' + esc(d.title) + '</h3><p>Submitted ' + fmtDate(d.submitted_at) + '</p></div>' + stamp(d.status) + '</div>' +
    '<p style="white-space:pre-wrap">' + esc(d.summary) + '</p>' + (d.link ? '<p><a href="' + esc(d.link) + '" rel="noopener noreferrer" target="_blank">' + esc(d.link) + '</a></p>' : '') +
    (d.client_note ? '<div class="notice">Client note: ' + esc(d.client_note) + '</div>' : '') +
    (clientCanDecide && d.status === 'submitted' ? '<form data-form="decideDeliverable" data-id="' + esc(d.id) + '" style="margin-top:10px"><label class="fld">Note for the pod<textarea name="note" placeholder="Required if you ask for changes"></textarea></label><p class="err" role="alert"></p>' +
      '<div class="actions"><button class="btn seal" type="submit" value="accept">Accept deliverable</button><button class="btn" type="submit" value="changes">Ask for changes</button></div></form>' : '') + '</div>';
}
FORMS.deliver = async (f, v) => { await api('POST', '/projects/' + f.dataset.id + '/deliverables', { title: v.title, summary: v.summary, link: v.link || null }); await after('Deliverable submitted.'); };

// ---------- reviewers ----------
VIEWS.review = async (sub) => {
  const q = await api('GET', '/reviewer/queue');
  const item = sub && q.find((x) => x.review_assignment_id === sub);
  if (!item) {
    const rows = q.map((x) => { const st = x.my_review ? (x.my_review.submitted_at ? 'submitted' : 'draft') : 'assigned';
      return '<tr><td><a href="#review/' + esc(x.review_assignment_id) + '">Submission ' + short(x.assignment_id) + '</a></td><td>' + esc(x.title) + '</td><td>' + fmtDate(x.assigned_at) + '</td><td>' + stamp(st === 'assigned' ? 'assigned' : st) + '</td></tr>'; }).join('');
    return main('<div class="wrap"><div class="head"><div><h1>Reviews</h1><p>Submissions are anonymous. You see another reviewer\'s scores only after you submit your own.</p></div></div>' +
      (q.length ? '<div class="tblwrap"><table class="tbl"><thead><tr><th>Submission</th><th>Assessment</th><th>Assigned</th><th>Your review</th></tr></thead><tbody>' + rows + '</tbody></table></div>' : empty('No reviews are assigned to you.')) + '</div>');
  }
  const b = item.brief || {}; const parts = b.parts || []; const mine = item.my_review; const locked = mine && mine.submitted_at;
  const keyHtml = item.key ? (Array.isArray(item.key.defects) ? '<ol>' + item.key.defects.map((d) => '<li>' + esc(d.text) + '</li>').join('') + '</ol>' + (item.key.notes ? '<p class="muted">' + esc(item.key.notes) + '</p>' : '') : '<pre class="mat">' + esc(JSON.stringify(item.key, null, 2)) + '</pre>') : '<p class="muted">No answer key for this assessment.</p>';
  const left = '<div><h2 style="margin-top:0">Submission ' + short(item.assignment_id) + '</h2>' + parts.map((p) => '<div class="part"><h3>' + esc(p.title) + '</h3><details><summary>Prompt and material</summary><p>' + esc(p.prompt) + '</p>' + (p.material ? '<pre class="mat">' + esc(p.material) + '</pre>' : '') + '</details><div class="answer">' + esc((item.answers || {})[p.id] || '(no answer)') + '</div></div>').join('') +
    (item.links && item.links.length ? '<p>Links: ' + item.links.map((l) => '<a href="' + esc(l) + '" rel="noopener noreferrer" target="_blank">' + esc(l) + '</a>').join(', ') + '</p>' : '') +
    checksHtml(item.checks, 'Automated checks') + hintHtml(item.hint, Boolean(locked)) +
    '<details><summary>Answer key (reviewers only)</summary>' + keyHtml + '</details></div>';
  const ev = (mine && mine.evidence) || {}; const sc = (mine && mine.scores) || {};
  const crit = (item.rubric || []).map((c) => '<div class="crit"><h4>' + esc(c.name) + ' <span class="muted" style="font-weight:500">' + esc(c.weight) + '%' + (c.objective ? ', must reach 2' : '') + '</span></h4>' +
    '<div class="anchors" role="radiogroup" aria-label="' + esc(c.name) + '">' + [0, 1, 2, 3, 4].map((n) => '<label><input type="radio" name="s:' + esc(c.id) + '" value="' + n + '"' + (Number(sc[c.id]) === n && sc[c.id] !== undefined ? ' checked' : '') + (locked ? ' disabled' : '') + ' required><b>' + n + '</b>' + esc((c.anchors || [])[n] || '') + '</label>').join('') + '</div>' +
    '<label class="fld">Evidence<textarea name="e:' + esc(c.id) + '"' + (locked ? ' readonly' : '') + ' placeholder="Quote or point to what in the submission justifies this score">' + esc(ev[c.id] || '') + '</textarea></label></div>').join('');
  const rec = mine && mine.recommendation;
  const right = '<form data-form="review" data-id="' + esc(item.review_assignment_id) + '"><h2 style="margin-top:0">Your scores</h2>' + crit +
    '<div class="crit"><h4>Recommendation</h4><div style="display:flex;gap:16px;flex-wrap:wrap">' + ['pass', 'hold', 'fail'].map((r) => '<label class="check"><input type="radio" name="rec" value="' + r + '"' + (rec === r ? ' checked' : '') + (locked ? ' disabled' : '') + '> ' + esc(STATUS[r][0]) + '</label>').join('') + '</div>' +
    '<label class="fld" style="margin-top:10px">Overall note<textarea name="e:overall"' + (locked ? ' readonly' : '') + '>' + esc(ev.overall || '') + '</textarea></label></div>' +
    (locked ? '<div class="notice">Submitted ' + fmtTime(mine.submitted_at) + '. It can no longer be changed.</div>' + agreementHtml(item.agreement)
      : '<p class="err" role="alert"></p><div class="actions"><button class="btn" type="submit" value="draft">Save draft</button><button class="btn seal" type="submit" value="submit" data-confirm="Submit this review? It is locked once submitted.">Submit review</button></div>') + '</form>';
  main('<div class="wrap"><p><a href="#review">All reviews</a></p><div class="head"><div><h1>' + esc(item.title) + '</h1><p>Score what is on the page. Use the anchors; write the evidence a second reviewer could check.</p></div></div><div class="two">' + left + '<div class="slip">' + right + '</div></div></div>');
}
function agreementHtml(ag) {
  if (!ag) return '';
  if (!ag.complete) return '<p class="muted">Waiting for the second reviewer.</p>';
  return '<dl class="facts"><div><dt>Weighted scores</dt><dd class="num">' + ag.weighted.map((w) => Number(w).toFixed(2)).join(' and ') + '</dd></div><div><dt>Largest split on one criterion</dt><dd class="num">' + esc(ag.max_split) + ' point(s)</dd></div><div><dt>Adjudication</dt><dd>' + (ag.needs_adjudication ? 'Needed' : 'Not needed') + '</dd></div></dl>';
}
FORMS.review = async (f, v, intent) => {
  const scores = {}; const evidence = {};
  for (const [k, val] of Object.entries(v)) { if (k.startsWith('s:')) scores[k.slice(2)] = Number(val); if (k.startsWith('e:') && val.trim()) evidence[k.slice(2)] = val.trim(); }
  const submit = intent === 'submit';
  await api('POST', '/reviewer/reviews/' + f.dataset.id, { scores, evidence, recommendation: v.rec || null, submit });
  if (submit) { await after('Review submitted.'); } else { toast('Draft saved.'); }
};

// ---------- clients ----------
VIEWS.client = async (sub) => {
  const orgs = await api('GET', '/client');
  if (!orgs.length) {
    return main('<div class="wrap"><div class="head"><div><h1>Client work</h1><p>Set up your organisation to request a task audit or pilot. Colleagues you add can follow the work; owners accept quotes and sign off.</p></div></div>' +
      '<div class="slip st-info" style="max-width:640px"><form data-form="createOrg" class="inline"><label class="fld">Organisation name<input type="text" name="name" required maxlength="200"></label><button class="btn seal" type="submit">Create organisation</button><p class="err" role="alert" style="flex-basis:100%"></p></form></div></div>');
  }
  const org = orgs.find((o) => o.id === sub) || orgs[0]; const owner = org.my_role === 'owner';
  const nav = orgs.length > 1 ? '<div class="subnav">' + orgs.map((o) => '<a href="#client/' + esc(o.id) + '" aria-current="' + (o.id === org.id) + '">' + esc(o.name) + '</a>').join('') + '</div>' : '';
  const projTitle = Object.fromEntries(org.projects.map((p) => [p.id, p.title]));
  main('<div class="wrap">' + nav + '<div class="head"><div><h1>' + esc(org.name) + '</h1><p>' + stamp(org.my_role) + ' ' + org.members.length + ' member(s)</p></div></div>' +
    '<h2>Projects</h2><details' + (org.projects.length ? '' : ' open') + '><summary>Request new work</summary><div class="slip st-info"><form data-form="requestProject" data-org="' + esc(org.id) + '"><div class="grid">' +
    '<label class="fld">Title<input type="text" name="title" maxlength="200" required placeholder="For example: audit of our physics eval set"></label><label class="fld">Kind<select name="kind">' + opt('audit', 'Task audit') + opt('pilot', 'Two-week pilot') + '</select></label>' +
    '<label class="fld wide">Brief<textarea name="brief" required minlength="30" placeholder="What the work is, how much of it, what done means for you, and any deadline"></textarea><small>Do not paste confidential data here. Describe it; we agree how to share it after the quote.</small></label></div>' +
    '<p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit">Send request</button></div></form></div></details>' +
    (org.projects.length ? org.projects.map((p) => projectSlip(p, owner, false)).join('') : empty('No projects yet. Send a request above and Cupel replies with a fixed quote.')) +
    '<h2>Invoices</h2>' + (org.invoices.length ? '<div class="tblwrap"><table class="tbl stack"><thead><tr><th>Invoice</th><th>For</th><th>Amount</th><th>Status</th><th>Issued</th><th></th></tr></thead><tbody>' +
      org.invoices.map((i) => '<tr><td class="code" data-label="Invoice">' + esc(i.number) + '</td><td data-label="For">' + esc(projTitle[i.project_id] || 'General') + '</td><td class="num" data-label="Amount">' + money(i.amount_cents, i.currency) + '</td><td data-label="Status">' + stamp(i.status) +
        (i.payments.length ? '<div class="muted" style="font-size:13px">PayPal ' + esc(i.payments[0].provider_ref) + '</div>' : '') + claimLine(i) + '</td><td data-label="Issued">' + fmtDate(i.created_at) + '</td><td>' +
        (i.status === 'issued' && !(i.claims || []).some((c) => c.status === 'open') ? '<button class="btn sm seal" data-act="pay" data-number="' + esc(i.number) + '" data-currency="' + esc(i.currency) + '" data-amount="' + esc(i.amount_cents) + '">Pay</button><div id="pp-' + esc(i.number) + '" style="min-width:220px;margin-top:8px"></div>' : '') + '</td></tr>').join('') + '</tbody></table></div>'
      : empty('No invoices yet.')) +
    '<p class="muted" style="font-size:14.5px">An invoice shows as paid only after PayPal confirms the payment to Cupel\'s server. Returning from PayPal is not enough on its own.</p>' +
    '<h2>Team</h2><div class="tblwrap"><table class="tbl stack"><thead><tr><th>Name</th><th>Email</th><th>Role</th></tr></thead><tbody>' + org.members.map((m) => '<tr><td data-label="Name">' + esc(m.full_name) + '</td><td data-label="Email">' + esc(m.email) + '</td><td data-label="Role">' + stamp(m.role) + '</td></tr>').join('') + '</tbody></table></div>' +
    (owner ? '<form data-form="addMember" data-org="' + esc(org.id) + '" class="inline" style="max-width:720px"><label class="fld">Colleague\'s email<input type="email" name="email" required></label><label class="fld" style="flex:0 0 150px">Role<select name="role">' + opt('member', 'Member') + opt('owner', 'Owner') + '</select></label><button class="btn" type="submit">Add</button><p class="err" role="alert" style="flex-basis:100%"></p></form><p class="muted" style="font-size:14px">The colleague needs a Cupel account first.</p>' : '') + '</div>');
};
function projectSlip(p, owner, adminView) {
  const q = p.quotes.find((x) => x.status === 'proposed');
  const quotes = p.quotes.length ? '<section><h3>Quote</h3>' + p.quotes.map((x) => '<div style="margin:8px 0"><p>' + stamp(x.status) + ' <b class="num">' + money(x.amount_cents, x.currency) + '</b>, valid until ' + fmtDate(x.valid_until + 'T12:00:00') + '</p><p style="white-space:pre-wrap">' + esc(x.scope) + '</p></div>').join('') +
    (q && owner && !adminView ? '<div class="actions"><button class="btn seal" data-act="quote" data-id="' + esc(q.id) + '" data-accept="1" data-confirm="Accept this quote? Cupel then staffs the project and invoices you.">Accept quote</button><button class="btn" data-act="quote" data-id="' + esc(q.id) + '" data-accept="0" data-confirm="Decline this quote?">Decline</button></div>' : '') +
    (q && !owner && !adminView ? '<p class="muted">An owner of your organisation can accept or decline this quote.</p>' : '') + '</section>' : '';
  const pod = p.pod.length ? '<section><h3>Pod</h3><div class="tblwrap"><table class="tbl stack"><thead><tr><th>Expert</th><th>Role</th><th>Passport</th><th>Level</th><th>Domain</th>' + (adminView ? '<th></th>' : '') + '</tr></thead><tbody>' +
    p.pod.map((m) => '<tr><td data-label="Expert">' + esc(m.full_name) + '</td><td data-label="Role">' + stamp(m.role) + '</td><td data-label="Passport">' + (m.passport_code ? verifyLink(m.passport_code) : '<span class="muted">none active</span>') + '</td><td data-label="Level">' + esc(m.level ? (m.level === 'senior' ? 'Senior' : 'Verified') : '') + '</td><td data-label="Domain">' + esc(m.domain || '') + '</td>' +
      (adminView ? '<td><button class="btn sm quiet" data-act="unstaff" data-project="' + esc(p.id) + '" data-expert="' + esc(m.expert_id) + '" data-confirm="Remove ' + esc(m.full_name) + ' from this pod?">Remove</button></td>' : '') + '</tr>').join('') + '</tbody></table></div></section>' : '';
  const dels = p.deliverables.length ? '<section><h3>Deliverables</h3>' + p.deliverables.map((d) => deliverableRow(d, !adminView)).join('') + '</section>' : '';
  const signoff = p.status === 'delivered' && owner && !adminView ? '<section><p>The pod has delivered. If the work meets the brief, sign it off.</p><button class="btn seal" data-act="signoff" data-id="' + esc(p.id) + '" data-confirm="Sign off this project as accepted?">Sign off project</button></section>' : '';
  return '<div class="slip ' + slipCls(p.status) + '"><div class="slip-h"><div><h3>' + esc(p.title) + '</h3><p>' + esc(p.kind === 'audit' ? 'Task audit' : 'Pilot') + ', requested ' + fmtDate(p.created_at) + '</p></div>' + stamp(p.status) + '</div>' +
    '<section><p style="white-space:pre-wrap">' + esc(p.brief) + '</p></section>' + quotes + pod + dels + signoff + (adminView ? adminView(p) : '') + '</div>';
}
FORMS.createOrg = async (f, v) => { await api('POST', '/orgs', { name: v.name }); await after('Organisation created.'); };
FORMS.requestProject = async (f, v) => { await api('POST', '/client/orgs/' + f.dataset.org + '/projects', { title: v.title, kind: v.kind, brief: v.brief }); await after('Request sent. Cupel replies with a quote.'); };
FORMS.addMember = async (f, v) => { await api('POST', '/client/orgs/' + f.dataset.org + '/members', { email: v.email, role: v.role }); await after('Member added.'); };
FORMS.decideDeliverable = async (f, v, intent) => { await api('POST', '/client/deliverables/' + f.dataset.id + '/decision', { accept: intent === 'accept', note: v.note || null }); await after(intent === 'accept' ? 'Deliverable accepted.' : 'Changes requested.'); };
ACTS.quote = async (d) => { await api('POST', '/client/quotes/' + d.id + '/decision', { accept: d.accept === '1' }); await after(d.accept === '1' ? 'Quote accepted.' : 'Quote declined.'); };
ACTS.signoff = async (d) => { await api('POST', '/client/projects/' + d.id + '/sign-off'); await after('Project signed off.'); };
const sdkLoads = {};
function loadPayPal(clientId, currency) {
  const src = 'https://www.paypal.com/sdk/js?client-id=' + encodeURIComponent(clientId) + '&currency=' + encodeURIComponent(currency) + '&components=buttons&intent=capture&disable-funding=venmo';
  if (!sdkLoads[src]) sdkLoads[src] = new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('PayPal did not load. Check your connection or try another browser.')); document.head.appendChild(s); });
  return sdkLoads[src];
}
function claimLine(i) {
  const c = (i.claims || [])[0]; if (!c || i.status !== 'issued') return '';
  if (c.status === 'open') return '<div class="muted" style="font-size:13px">Payment reported (' + esc(c.reference) + '): Cupel is checking it with PayPal.</div>';
  if (c.status === 'rejected') return '<div class="err" style="font-size:13px">' + esc(c.note.replace(/^.*Rejected: /, 'Not found: ')) + '</div>';
  return '';
}
function loadHostedButton(clientId) {
  const src = 'https://www.paypal.com/sdk/js?client-id=' + encodeURIComponent(clientId) + '&components=hosted-buttons&disable-funding=venmo&currency=USD';
  if (!sdkLoads[src]) sdkLoads[src] = new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = src; sc.onload = res; sc.onerror = () => rej(new Error('PayPal did not load. Check your connection or try another browser.')); document.head.appendChild(sc); });
  return sdkLoads[src];
}
ACTS.pay = async (d) => {
  const box = document.getElementById('pp-' + d.number);
  const cfg = await config();
  if (!cfg.paypal && cfg.paypal_button) {
    // the PayPal button takes any amount: the client enters the invoice amount, then reports the transaction id
    box.innerHTML = '<ol class="paysteps"><li>Enter <b>' + money(d.amount, d.currency) + '</b> exactly.</li><li>Put <b class="code">' + esc(d.number) + '</b> in the PayPal note.</li><li>Pay, then copy the transaction ID from PayPal\'s receipt into the box below.</li></ol><div id="ppb-' + esc(d.number) + '"></div>' +
      '<form data-form="claim" data-number="' + esc(d.number) + '" style="margin-top:10px"><label class="fld">PayPal transaction ID<input type="text" name="reference" required minlength="4" maxlength="80" placeholder="For example 8AB12345CD6789012"></label><p class="err" role="alert"></p><button class="btn sm seal" type="submit">I have paid</button></form>';
    try { await loadHostedButton(cfg.paypal_button.client_id); await window.paypal.HostedButtons({ hostedButtonId: cfg.paypal_button.id }).render('#ppb-' + d.number); }
    catch (e) { document.getElementById('ppb-' + d.number).innerHTML = '<p class="muted" style="font-size:14px">The PayPal button did not load here. Use the Pay tab on cupel\'s site (<a href="/#pay">open it</a>), then report the transaction ID below.</p>'; }
    return;
  }
  if (!cfg.paypal) { box.innerHTML = '<p class="muted" style="font-size:14px">Online payment is not switched on yet. Reply to the invoice email and Cupel will arrange payment.</p>'; return; }
  box.innerHTML = '<p class="muted" style="font-size:14px">Loading PayPal</p>';
  await loadPayPal(cfg.paypal.client_id, d.currency);
  box.innerHTML = '';
  await window.paypal.Buttons({
    style: { layout: 'vertical', shape: 'rect', label: 'pay' },
    createOrder: async () => (await api('POST', '/client/invoices/' + encodeURIComponent(d.number) + '/paypal/order')).order_id,
    onApprove: async (data) => {
      const r = await api('POST', '/client/invoices/' + encodeURIComponent(d.number) + '/paypal/capture', { order_id: data.orderID });
      await after(r.status === 'paid' ? 'Payment confirmed by PayPal. Thank you.' : r.message);
    },
    onError: (err) => toast((err && err.message) || 'PayPal could not complete the payment.', true),
  }).render(box);
};

FORMS.claim = async (f, v) => { await api('POST', '/client/invoices/' + encodeURIComponent(f.dataset.number) + '/claim', { reference: v.reference.trim() }); await after('Thank you. Cupel checks the payment with PayPal and marks the invoice paid.'); };

// ---------- AgentTrust ----------
VIEWS.agents = async () => {
  const me = S.me; const evaluator = me.roles.includes('reviewer') || me.roles.includes('admin'); const admin = me.roles.includes('admin');
  const [list, cats] = await Promise.all([api('GET', '/agents'), S.cats ? Promise.resolve(S.cats) : api('GET', '/agents/categories')]);
  S.cats = cats; const catName = Object.fromEntries(cats.map((c) => [c.id, c.name]));
  const register = me.orgs.length ? '<details' + (list.some((a) => a.mine) ? '' : ' open') + '><summary>Register an agent</summary><div class="slip st-info"><form data-form="registerAgent"><div class="grid">' +
    '<label class="fld">Owning organisation<select name="org">' + me.orgs.map((o) => opt(o.id, o.name)).join('') + '</select></label><label class="fld">Agent name<input type="text" name="name" maxlength="120" required></label>' +
    '<label class="fld wide">What it does<textarea name="description" maxlength="2000"></textarea></label></div><p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit">Register agent</button></div></form></div></details>' : '';
  main('<div class="wrap"><div class="head"><div><h1>Agents</h1><p>Register an AI agent, describe each configuration, and get a passport for a capability after independent evaluation runs and a security review. A passport covers one exact configuration.</p></div></div>' +
    register + (list.length ? list.map((a) => agentSlip(a, { evaluator, admin, catName })).join('') : empty('No agents to show.')) + '</div>');
};
function agentSlip(a, o) {
  const versions = a.versions.map((v) => {
    const runs = v.run_summary.length ? v.run_summary.map((r) => esc(o.catName[r.capability] || r.capability) + ': ' + r.passes + ' of ' + r.runs + ' passed').join('; ') : 'No evaluation runs yet';
    const sec = v.security_review ? stamp(v.security_review.risk_class) + (v.security_review.passed ? ' Security review passed ' : ' Security review failed ') + fmtDate(v.security_review.reviewed_at) : '<span class="muted">No security review yet</span>';
    const pass = v.passports.map((p) => '<p>' + verifyLink(p.public_code) + ' ' + stamp(p.status) + ' ' + esc(o.catName[p.capability] || p.capability) + ', ' + pct(p.evidence.pass_rate) + ' of ' + esc(p.evidence.runs) + ' runs, expires ' + fmtDate(p.expires_at) + (p.status_reason ? '<br><span class="muted">' + esc(p.status_reason) + '</span>' : '') + '</p>').join('');
    const capOpts = v.capabilities.map((c) => opt(c, o.catName[c] || c)).join('');
    const evalForms = o.evaluator && !a.mine ? '<details><summary>Record an evaluation run</summary><form data-form="agentRun" data-id="' + esc(v.id) + '"><div class="grid">' +
      '<label class="fld">Capability<select name="capability">' + capOpts + '</select></label><label class="fld">Test suite<input type="text" name="suite" required maxlength="120"></label>' +
      '<label class="fld">Inputs (JSON)<textarea class="mono" name="inputs" required>{}</textarea></label><label class="fld">Expected (JSON)<textarea class="mono" name="expected" required>{}</textarea></label>' +
      '<label class="fld">Outputs (JSON)<textarea class="mono" name="outputs" required>{}</textarea></label><label class="fld">Environment (JSON)<textarea class="mono" name="environment" required placeholder=\'{"runner":"eval-1","seed":7}\'></textarea></label>' +
      '<label class="fld">Duration (ms)<input type="number" name="duration_ms" min="0"></label><label class="fld">Cost (cents)<input type="number" name="cost_cents" min="0"></label>' +
      '<label class="check wide"><input type="checkbox" name="passed"> This run passed</label></div><p class="err" role="alert"></p><div class="actions"><button class="btn" type="submit">Record run</button></div></form></details>' +
      (v.security_review ? '' : '<details><summary>Record the security review</summary><form data-form="agentSecurity" data-id="' + esc(v.id) + '"><div class="grid"><label class="fld wide">Findings (JSON list)<textarea class="mono" name="findings" required>[]</textarea></label>' +
        '<label class="fld">Risk class<select name="risk">' + ['low', 'moderate', 'high', 'critical'].map((r) => opt(r, STATUS[r][0])).join('') + '</select></label><label class="check"><input type="checkbox" name="passed"> Passed</label></div><p class="err" role="alert"></p><div class="actions"><button class="btn" type="submit">Save review</button></div></form></details>') : '';
    const approve = o.admin && !a.mine ? '<details><summary>Approve a passport</summary><form data-form="agentApprove" data-id="' + esc(v.id) + '"><div class="grid"><label class="fld">Capability<select name="capability">' + capOpts + '</select></label>' +
      '<label class="fld wide">Known limitations<textarea name="limitations" required minlength="10" placeholder="Where it was not tested, and what it must not be used for"></textarea></label></div>' +
      (v.approvals.length ? '<p class="muted">Approvals so far: ' + v.approvals.length + '. High and critical risk need two different administrators.</p>' : '') +
      '<p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit">Approve</button></div></form></details>' : '';
    return '<section><h3>' + esc(v.label) + ' <span class="muted" style="font-weight:500;font-size:15px">' + esc([v.model, v.model_version, v.framework, v.runtime].filter(Boolean).join(', ')) + '</span></h3>' +
      '<p class="muted" style="font-size:14px">Capabilities: ' + v.capabilities.map((c) => esc(o.catName[c] || c)).join(', ') + '. Fingerprint <span class="code">' + esc(v.config_hash.slice(0, 12)) + '</span></p>' +
      '<p>' + sec + '</p><p>' + runs + '</p>' + pass + evalForms + approve + '</section>';
  }).join('');
  const owner = a.mine ? '<section><details><summary>Add a configuration version</summary><form data-form="agentVersion" data-id="' + esc(a.id) + '"><div class="grid">' +
    '<label class="fld">Version label<input type="text" name="label" required maxlength="60" placeholder="v2"></label><label class="fld">Model<input type="text" name="model" maxlength="120"></label>' +
    '<label class="fld">Model version<input type="text" name="model_version" maxlength="120"></label><label class="fld">Framework<input type="text" name="framework" maxlength="120"></label>' +
    '<label class="fld">Runtime<input type="text" name="runtime" maxlength="120"></label><label class="fld">Endpoint<input type="url" name="endpoint" placeholder="https://"></label>' +
    '<label class="fld">Tools (JSON list)<textarea class="mono" name="tools">[]</textarea></label><label class="fld">Permissions (JSON)<textarea class="mono" name="permissions">{}</textarea></label>' +
    '<fieldset class="wide" style="border:1px solid var(--line);border-radius:6px"><legend>Capabilities to assess</legend><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:6px">' +
    S.cats.map((c) => '<label class="check"><input type="checkbox" name="cap:' + esc(c.id) + '"> ' + esc(c.name) + '</label>').join('') + '</div></fieldset></div>' +
    '<p class="muted" style="font-size:14px">Any change to model, tools or permissions creates a new fingerprint, and earlier passports do not cover it.</p><p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit">Add version</button></div></form></details>' +
    '<details><summary>Report an incident or stop the agent</summary><form data-form="agentIncident" data-id="' + esc(a.id) + '"><div class="grid"><label class="fld">Severity<select name="severity">' + ['low', 'moderate', 'high', 'critical'].map((r) => opt(r, r[0].toUpperCase() + r.slice(1))).join('') + '</select></label>' +
    '<label class="fld wide">What happened<textarea name="description" required minlength="10"></textarea></label></div><p class="err" role="alert"></p><div class="actions"><button class="btn" type="submit" value="incident">Report incident</button>' +
    '<button class="btn seal" type="submit" value="stop" data-confirm="Stop this agent now? Every passport for it is suspended at once.">Emergency stop</button></div></form></details></section>' : '';
  const adminOwn = o.admin && !a.owner_verified_at && !a.mine ? '<section><form data-form="agentOwnership" data-id="' + esc(a.id) + '" class="inline"><label class="fld">Ownership evidence<input type="text" name="evidence" required minlength="10" placeholder="What you checked, for example a DNS record or signed letter"></label><button class="btn" type="submit">Verify ownership</button><p class="err" role="alert" style="flex-basis:100%"></p></form></section>' : '';
  const incidents = a.incidents.length ? '<section><h3>Incidents</h3>' + a.incidents.map((i) => '<p>' + stamp(i.severity) + ' ' + fmtDate(i.reported_at) + ': ' + esc(i.description) + '</p>').join('') + '</section>' : '';
  return '<div class="slip ' + slipCls(a.status) + '"><div class="slip-h"><div><h3>' + esc(a.name) + '</h3><p>' + esc(a.owner_org || 'Owner organisation') + (a.owner_verified_at ? ', ownership verified ' + fmtDate(a.owner_verified_at) : ', ownership not yet verified') + '</p></div><div>' + stamp(a.status) + (a.risk_class ? stamp(a.risk_class) : '') + '</div></div>' +
    (a.description ? '<p>' + esc(a.description) + '</p>' : '') + (versions || '<section><p class="muted">No configuration versions yet.</p></section>') + owner + adminOwn + incidents + '</div>';
}
FORMS.registerAgent = async (f, v) => { await api('POST', '/client/orgs/' + v.org + '/agents', { name: v.name, description: v.description }); await after('Agent registered.'); };
FORMS.agentVersion = async (f, v) => {
  const capabilities = Object.keys(v).filter((k) => k.startsWith('cap:')).map((k) => k.slice(4));
  await api('POST', '/agents/' + f.dataset.id + '/versions', { label: v.label, model: v.model || null, model_version: v.model_version || null, framework: v.framework || null, runtime: v.runtime || null,
    endpoint: v.endpoint || null, tools: jsonField(v.tools || '[]', 'Tools'), permissions: jsonField(v.permissions || '{}', 'Permissions'), capabilities });
  await after('Version added. It needs its own evaluation.');
};
FORMS.agentIncident = async (f, v, intent) => {
  if (intent === 'stop') await api('POST', '/agents/' + f.dataset.id + '/stop', { reason: v.description });
  else await api('POST', '/agents/' + f.dataset.id + '/incidents', { severity: v.severity, description: v.description });
  await after(intent === 'stop' ? 'Agent stopped and its passports suspended.' : 'Incident recorded.');
};
FORMS.agentRun = async (f, v) => {
  await api('POST', '/eval/versions/' + f.dataset.id + '/runs', { capability: v.capability, suite: v.suite, inputs: jsonField(v.inputs, 'Inputs'), expected: jsonField(v.expected, 'Expected'), outputs: jsonField(v.outputs, 'Outputs'),
    environment: jsonField(v.environment, 'Environment'), passed: v.passed === 'on', duration_ms: v.duration_ms ? Number(v.duration_ms) : null, cost_cents: v.cost_cents ? Number(v.cost_cents) : null });
  await after('Run recorded.');
};
FORMS.agentSecurity = async (f, v) => { await api('POST', '/eval/versions/' + f.dataset.id + '/security-review', { findings: jsonField(v.findings, 'Findings'), risk_class: v.risk, passed: v.passed === 'on' }); await after('Security review recorded.'); };
FORMS.agentApprove = async (f, v) => { const r = await api('POST', '/admin/versions/' + f.dataset.id + '/approve', { capability: v.capability, limitations: v.limitations }); await after(r.code ? 'Passport ' + r.code + ' issued.' : 'Approval recorded: ' + r.status + '.'); };
FORMS.agentOwnership = async (f, v) => { await api('POST', '/admin/agents/' + f.dataset.id + '/ownership', { evidence: v.evidence }); await after('Ownership verified.'); };

// ---------- admin ----------
const ADMIN_TABS = [['queue', 'Queue and quality'], ['people', 'People'], ['assessments', 'Assessments'], ['clients', 'Clients'], ['payments', 'Payments'], ['audit', 'Audit log']];
VIEWS.admin = async (sub) => {
  const cur = ADMIN_TABS.find((t) => t[0] === sub) ? sub : 'queue';
  const nav = '<div class="subnav">' + ADMIN_TABS.map((t) => '<a href="#admin/' + t[0] + '" aria-current="' + (t[0] === cur) + '">' + esc(t[1]) + '</a>').join('') + '</div>';
  const body = await ADMIN[cur]();
  main('<div class="wrap">' + nav + body + '</div>');
};
const ADMIN = {};
ADMIN.queue = async () => {
  const ov = await api('GET', '/admin/overview'); const q = ov.queue; const m = ov.metrics;
  const qrows = [['Applicants without an assessment', q.applicants, '#admin/people'], ['Submissions needing reviewers', q.needs_reviewers, '#admin/assessments'], ['Assessments ready for a decision', q.awaiting_decision, '#admin/assessments'],
    ['Passes without a passport', q.needs_passport, '#admin/assessments'], ['Project requests to quote', q.projects_requested, '#admin/clients'], ['Deliverables waiting on clients', q.deliverables_waiting, '#admin/clients'],
    ['Payments to match to invoices', q.unmatched_payments, '#admin/payments'], ['Agents in evaluation', q.agents_pending, '#agents']];
  const n = (x) => (x === null || x === undefined ? 'No data yet' : esc(x));
  const mrows = [['Assessments decided', n(m.assessments_decided)], ['Pass rate', pct(m.pass_rate)], ['Share needing adjudication', pct(m.adjudication_rate)], ['Median hours, submission to decision', n(m.median_hours_submission_to_decision)],
    ['Reviews submitted', n(m.reviews_submitted)], ['Active passports', n(m.passports_active)], ['Passports expiring in 30 days', n(m.passports_expiring_30d)], ['Deliverables decided by clients', n(m.deliverables_decided)],
    ['Deliverable acceptance rate', pct(m.deliverable_acceptance_rate)], ['Invoiced (issued and paid)', money(m.invoiced_cents, 'USD')], ['Collected, verified by PayPal', money(m.collected_cents, 'USD')],
    ['Unmatched payments', n(m.unmatched_payments)], ['Agents verified', n(m.agents_verified)], ['Open agent incidents', n(m.agent_incidents_open)]];
  return '<div class="head"><div><h1>Queue and quality</h1><p>Every figure here is counted from records in the database. Nothing is estimated.</p></div></div><div class="two"><div><h2>Needs action</h2><table class="tbl metric-tbl"><tbody>' +
    qrows.map((r) => '<tr><td>' + (r[1] ? '<a href="' + r[2] + '">' + esc(r[0]) + '</a>' : esc(r[0])) + '</td><td class="num">' + esc(r[1]) + '</td></tr>').join('') + '</tbody></table></div><div><h2>Quality</h2><table class="tbl metric-tbl"><tbody>' +
    mrows.map((r) => '<tr><td>' + esc(r[0]) + '</td><td class="num">' + r[1] + '</td></tr>').join('') + '</tbody></table></div></div>';
};
ADMIN.people = async () => {
  const [people, cat] = await Promise.all([api('GET', '/admin/people'), catalog()]);
  const tpl = cat.templates.map((t) => opt(t.id, t.title + ' (' + t.code + ')')).join('');
  const rows = people.map((p) => {
    const isRev = p.roles.includes('reviewer'), isAdm = p.roles.includes('admin');
    return '<tr><td><b>' + esc(p.full_name) + '</b><div class="muted" style="font-size:13.5px">' + esc(p.email || '') + '</div><div class="muted" style="font-size:13px">Joined ' + fmtDate(p.created_at) + '</div></td>' +
      '<td>' + (p.roles.length ? p.roles.map(stamp).join('') : '<span class="muted">none</span>') + '<div class="actions" style="margin-top:6px">' +
      '<button class="btn sm quiet" data-act="role" data-user="' + esc(p.id) + '" data-role="reviewer" data-action="' + (isRev ? 'revoke' : 'grant') + '">' + (isRev ? 'Remove reviewer' : 'Make reviewer') + '</button>' +
      '<button class="btn sm quiet" data-act="role" data-user="' + esc(p.id) + '" data-role="admin" data-action="' + (isAdm ? 'revoke' : 'grant') + '"' + (isAdm ? '' : ' data-confirm="Give ' + esc(p.full_name) + ' full administrator access?"') + '>' + (isAdm ? 'Remove admin' : 'Make admin') + '</button></div></td>' +
      '<td>' + (p.expert_status ? stamp(p.expert_status) + '<div>' + esc(p.headline) + '</div>' + (p.links || []).map((l) => '<div><a href="' + esc(l) + '" rel="noopener noreferrer" target="_blank" style="font-size:13.5px">' + esc(l) + '</a></div>').join('') + (p.hours_per_week != null ? '<div class="muted" style="font-size:13.5px">' + esc(p.hours_per_week) + ' hours a week</div>' : '') : '<span class="muted">not applied</span>') +
      p.passports.map((x) => '<div>' + verifyLink(x.code) + ' ' + stamp(x.status) + '</div>').join('') + '</td>' +
      '<td>' + (p.expert_status ? '<form data-form="assign" data-expert="' + esc(p.id) + '"><select name="template" aria-label="Assessment">' + tpl + '</select><input type="date" name="due" aria-label="Due date" style="margin-top:6px"><p class="err" role="alert"></p><button class="btn sm" type="submit" style="margin-top:6px">Assign assessment</button></form>' : '') + '</td></tr>';
  }).join('');
  return '<div class="head"><div><h1>People</h1><p>Roles, applications and passports. Reviewers you appoint here can then be assigned to submissions.</p></div></div><div class="tblwrap"><table class="tbl"><thead><tr><th>Person</th><th>Roles</th><th>Expert</th><th>Assess</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
};
ACTS.role = async (d) => { await api('POST', '/admin/roles', { user_id: d.user, role: d.role, action: d.action }); await after('Role updated.'); };
FORMS.assign = async (f, v) => { await api('POST', '/admin/assignments', { expert_id: f.dataset.expert, template_id: v.template, due_at: v.due ? new Date(v.due + 'T23:59:00').toISOString() : null }); await after('Assessment assigned.'); };
ADMIN.assessments = async () => {
  const [list, people] = await Promise.all([api('GET', '/admin/assignments'), api('GET', '/admin/people')]);
  const reviewers = people.filter((p) => p.roles.includes('reviewer'));
  const slips = list.map((a) => {
    const crit = a.rubric || [];
    const reviews = a.reviews.length ? '<div class="tblwrap"><table class="tbl"><thead><tr><th>Reviewer</th><th>State</th>' + crit.map((c) => '<th title="' + esc(c.name) + '">' + esc(c.id) + '</th>').join('') + '<th>Recommends</th></tr></thead><tbody>' +
      a.reviews.map((r) => '<tr><td>' + esc(r.reviewer_name) + '</td><td>' + (r.submitted_at ? stamp('submitted') : r.scores ? stamp('draft') : '<span class="muted">not started</span>') + '</td>' + crit.map((c) => '<td class="num">' + (r.submitted_at && r.scores ? esc(r.scores[c.id]) : '') + '</td>').join('') + '<td>' + (r.submitted_at && r.recommendation ? stamp(r.recommendation) : '') + '</td></tr>').join('') + '</tbody></table></div>' : '';
    const pickers = a.status === 'submitted' ? '<form data-form="reviewers" data-id="' + esc(a.id) + '" class="inline"><label class="fld">First reviewer<select name="r1">' + reviewers.filter((r) => r.id !== a.expert_id).map((r) => opt(r.id, r.full_name)).join('') + '</select></label>' +
      '<label class="fld">Second reviewer<select name="r2">' + reviewers.filter((r) => r.id !== a.expert_id).map((r, i) => opt(r.id, r.full_name, i === 1)).join('') + '</select></label><button class="btn seal" type="submit">Assign reviewers</button><p class="err" role="alert" style="flex-basis:100%"></p></form>' +
      (reviewers.length < 2 ? '<p class="err">Appoint at least two reviewers on the People tab first.</p>' : '') : '';
    const ag = a.agreement;
    const needsAdj = ag && ag.complete && ag.needs_adjudication && !a.adjudication && a.status === 'under_review';
    const adj = needsAdj ? '<form data-form="adjudicate" data-id="' + esc(a.id) + '"><h3>Adjudicate</h3><p class="muted">The reviewers disagree. Set the final score for each criterion and explain why.</p><div class="grid">' +
      crit.map((c) => '<label class="fld">' + esc(c.name) + '<select name="s:' + esc(c.id) + '">' + [0, 1, 2, 3, 4].map((n) => opt(n, n + ': ' + ((c.anchors || [])[n] || ''))).join('') + '</select></label>').join('') +
      '<label class="fld wide">Reasons<textarea name="notes" required minlength="20"></textarea></label></div><p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit">Record adjudication</button></div></form>' : '';
    const decide = a.status === 'under_review' && ag && ag.complete && (!ag.needs_adjudication || a.adjudication) ? '<div class="actions"><button class="btn seal" data-act="decide" data-id="' + esc(a.id) + '" data-confirm="Record the decision from these scores?">Record decision</button></div>' : '';
    const issue = a.decision && a.decision.outcome === 'pass' && !a.passport_code ? '<div class="actions"><button class="btn seal" data-act="passport" data-id="' + esc(a.id) + '" data-confirm="Issue the passport?">Issue passport</button></div>' : '';
    const pstat = a.passport_code ? '<form data-form="passportStatus" data-code="' + esc(a.passport_code) + '" class="inline"><label class="fld" style="flex:0 0 160px">Passport status<select name="status">' + opt('active', 'Active') + opt('suspended', 'Suspended') + opt('revoked', 'Revoked') + '</select></label><label class="fld">Reason<input type="text" name="reason" required minlength="10"></label><button class="btn" type="submit" data-confirm="Change this passport\'s status? Clients checking the code see it at once.">Change status</button><p class="err" role="alert" style="flex-basis:100%"></p></form>' : '';
    return '<div class="slip ' + slipCls(a.decision ? a.decision.outcome : a.status) + '"><div class="slip-h"><div><h3>' + esc(a.expert_name) + ': ' + esc(a.title) + '</h3><p>Submission ' + short(a.id) + ', assigned ' + fmtDate(a.assigned_at) + (a.submitted_at ? ', submitted ' + fmtDate(a.submitted_at) : '') + '</p></div>' + stamp(a.status) + '</div>' +
      '<p class="muted" style="font-size:14px">' + (a.origin === 'self' ? 'Started by the candidate' : 'Set by an administrator') + (a.preflight_done ? ', preflight confirmed' : ', preflight not yet confirmed') + (a.checks && a.checks.flags ? ', ' + a.checks.flags.length + ' check flag(s)' : '') + (a.hint && a.hint.found !== undefined ? ', key hint ' + a.hint.found + ' of ' + a.hint.of + ' (suggests ' + a.hint.suggested + ')' : '') + '.</p>' +
      (a.answers ? '<details><summary>Answers</summary>' + Object.entries(a.answers).map(([k, val]) => '<h3 style="margin-top:10px">' + esc(k) + '</h3><div class="answer">' + esc(val) + '</div>').join('') + checksHtml(a.checks, 'Automated checks') + hintHtml(a.hint) + '</details>' : '') +
      (reviews || pickers || ag ? '<section>' + pickers + reviews + agreementHtml(ag) + (a.adjudication ? '<div class="notice">Adjudicated ' + fmtDate(a.adjudication.decided_at) + ': ' + esc(a.adjudication.notes) + '</div>' : '') + adj + decide + '</section>' : '') +
      (a.decision ? '<section><dl class="facts"><div><dt>Decision</dt><dd>' + stamp(a.decision.outcome) + '</dd></div><div><dt>Weighted score</dt><dd class="num">' + Number(a.decision.weighted_score).toFixed(3) + '</dd></div><div><dt>Passport</dt><dd>' + (a.passport_code ? verifyLink(a.passport_code) : 'none') + '</dd></div></dl>' + issue + pstat + '</section>' : '') + '</div>';
  }).join('');
  return '<div class="head"><div><h1>Assessments</h1><p>Two independent reviews, adjudication when they disagree, then a decision and passport. Each step is checked in the database and written to the audit log.</p></div></div>' + (slips || empty('No assessments assigned yet. Assign one from the People tab.'));
};
FORMS.reviewers = async (f, v) => { await api('POST', '/admin/assignments/' + f.dataset.id + '/reviewers', { reviewer_1: v.r1, reviewer_2: v.r2 }); await after('Reviewers assigned.'); };
FORMS.adjudicate = async (f, v) => { const scores = {}; for (const [k, val] of Object.entries(v)) if (k.startsWith('s:')) scores[k.slice(2)] = Number(val); await api('POST', '/admin/assignments/' + f.dataset.id + '/adjudicate', { scores, notes: v.notes }); await after('Adjudication recorded.'); };
FORMS.passportStatus = async (f, v) => { await api('POST', '/admin/passports/' + encodeURIComponent(f.dataset.code) + '/status', { status: v.status, reason: v.reason }); await after('Passport updated.'); };
ACTS.decide = async (d) => { const r = await api('POST', '/admin/assignments/' + d.id + '/decide'); await after('Decision recorded: ' + (r.outcome === 'pass' ? 'pass' : 'not passed') + '.'); };
ACTS.passport = async (d) => { const r = await api('POST', '/admin/assignments/' + d.id + '/passport'); await after('Passport ' + r.code + ' issued.'); };
ADMIN.clients = async () => {
  const [orgs, people] = await Promise.all([api('GET', '/admin/clients'), api('GET', '/admin/people')]);
  const staffable = people.filter((p) => p.passports.some((x) => x.status === 'active'));
  const today = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
  const adminView = (p) => {
    const parts = [];
    if (p.status === 'requested' || p.status === 'quoted') parts.push('<form data-form="quote" data-id="' + esc(p.id) + '"><h3>' + (p.status === 'quoted' ? 'Replace the quote' : 'Send a quote') + '</h3><div class="grid"><label class="fld wide">Scope<textarea name="scope" required minlength="20" placeholder="What is included, how many items, what the client receives, and when"></textarea></label>' +
      '<label class="fld">Amount<input type="text" name="amount" required placeholder="750"></label><label class="fld">Valid until<input type="date" name="until" required value="' + today + '"></label></div><p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit">Send quote</button></div></form>');
    if (p.status === 'active') parts.push('<form data-form="staff" data-id="' + esc(p.id) + '" class="inline"><label class="fld">Add to pod<select name="expert">' + (staffable.length ? staffable.map((x) => opt(x.id, x.full_name + ' (' + x.passports.filter((y) => y.status === 'active').map((y) => y.code).join(', ') + ')')).join('') : '<option value="">No experts hold an active passport</option>') + '</select></label>' +
      '<label class="fld" style="flex:0 0 140px">Role<select name="role">' + opt('expert', 'Expert') + opt('lead', 'Lead') + '</select></label><button class="btn" type="submit">Staff</button><p class="err" role="alert" style="flex-basis:100%"></p></form>');
    const st = [];
    if (p.status === 'active' && p.deliverables.length) st.push('<button class="btn" data-act="projectStatus" data-id="' + esc(p.id) + '" data-status="delivered" data-confirm="Mark this project delivered? The client owner is then asked to sign off.">Mark delivered</button>');
    if (p.status === 'delivered' || p.status === 'accepted') st.push('<button class="btn quiet" data-act="projectStatus" data-id="' + esc(p.id) + '" data-status="active">Reopen</button>');
    if (p.status !== 'closed') st.push('<button class="btn quiet" data-act="projectStatus" data-id="' + esc(p.id) + '" data-status="closed" data-confirm="Close this project?">Close</button>');
    return '<section>' + parts.join('') + (st.length ? '<div class="actions">' + st.join('') + '</div>' : '') + '</section>';
  };
  const out = orgs.map((o) => {
    const projOpts = opt('', 'No specific project') + o.projects.map((p) => opt(p.id, p.title)).join('');
    const inv = '<h3 style="margin-top:20px">Invoices</h3>' + (o.invoices.length ? '<div class="tblwrap"><table class="tbl"><thead><tr><th>Number</th><th>Amount</th><th>Status</th><th>Issued</th><th></th></tr></thead><tbody>' + o.invoices.map((i) => '<tr><td class="code">' + esc(i.number) + '</td><td class="num">' + money(i.amount_cents, i.currency) + '</td><td>' + stamp(i.status) + '</td><td>' + fmtDate(i.created_at) + '</td><td>' +
      (i.status === 'issued' ? '<form data-form="voidInvoice" data-number="' + esc(i.number) + '" class="inline"><input type="text" name="reason" placeholder="Reason to void" required minlength="10" aria-label="Reason to void"><button class="btn sm quiet" type="submit" data-confirm="Void invoice ' + esc(i.number) + '?">Void</button></form>' : '') + '</td></tr>').join('') + '</tbody></table></div>' : '<p class="muted">No invoices.</p>') +
      '<details><summary>Issue an invoice</summary><form data-form="invoice" data-org="' + esc(o.id) + '"><div class="grid"><label class="fld">Invoice number<input type="text" name="number" required pattern="[A-Za-z0-9][A-Za-z0-9\\-]{2,39}" value="INV-' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '-' + (o.invoices.length + 1) + '"></label>' +
      '<label class="fld">Project<select name="project">' + projOpts + '</select></label><label class="fld">Amount<input type="text" name="amount" required placeholder="750"></label><label class="fld">Currency<select name="currency">' + opt('USD', 'USD') + '</select></label></div>' +
      '<p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit" data-confirm="Issue this invoice? The client sees it at once.">Issue invoice</button></div></form></details>';
    return '<h2>' + esc(o.name) + '</h2><p class="muted">' + o.members.map((m) => esc(m.full_name) + ' (' + esc(m.role) + ')').join(', ') + '</p>' + (o.projects.length ? o.projects.map((p) => projectSlip(p, false, adminView)).join('') : '<p class="muted">No projects.</p>') + inv;
  }).join('');
  return '<div class="head"><div><h1>Clients</h1><p>Quote requested work, staff accepted projects with passport holders, mark delivery and issue invoices.</p></div></div>' + (out || empty('No client organisations yet.'));
};
FORMS.quote = async (f, v) => { await api('POST', '/admin/projects/' + f.dataset.id + '/quote', { scope: v.scope, amount_cents: dollarsToCents(v.amount), currency: 'USD', valid_until: v.until }); await after('Quote sent.'); };
FORMS.staff = async (f, v) => { if (!v.expert) throw new Error('No expert holds an active passport yet.'); await api('POST', '/admin/projects/' + f.dataset.id + '/staff', { expert_id: v.expert, role: v.role }); await after('Expert staffed.'); };
FORMS.invoice = async (f, v) => { await api('POST', '/admin/invoices', { org_id: f.dataset.org, project_id: v.project || null, number: v.number.trim(), amount_cents: dollarsToCents(v.amount), currency: v.currency }); await after('Invoice issued.'); };
FORMS.voidInvoice = async (f, v) => { await api('POST', '/admin/invoices/' + encodeURIComponent(f.dataset.number) + '/void', { reason: v.reason }); await after('Invoice voided.'); };
ACTS.projectStatus = async (d) => { await api('POST', '/admin/projects/' + d.id + '/status', { status: d.status }); await after('Project updated.'); };
ACTS.unstaff = async (d) => { await api('POST', '/admin/projects/' + d.project + '/unstaff', { expert_id: d.expert }); await after('Removed from the pod.'); };
ADMIN.payments = async () => {
  const p = await api('GET', '/admin/payments');
  return '<div class="head"><div><h1>Payments</h1><p>Only payments PayPal has confirmed appear here: a completed capture, a capture fetched back from PayPal, or a webhook PayPal has signed.</p></div></div>' +
    '<h2>Verified payments</h2>' + (p.payments.length ? '<div class="tblwrap"><table class="tbl"><thead><tr><th>Invoice</th><th>Client</th><th>Amount</th><th>Status</th><th>PayPal capture</th><th>Verified</th></tr></thead><tbody>' +
      p.payments.map((x) => '<tr><td class="code">' + esc(x.invoice) + '</td><td>' + esc(x.org) + '</td><td class="num">' + money(x.amount_cents, x.currency) + '</td><td>' + stamp(x.status === 'verified' ? 'paid' : x.status) + '</td><td class="code">' + esc(x.provider_ref) + '</td><td>' + fmtTime(x.verified_at) + '</td></tr>').join('') + '</tbody></table></div>' : empty('No verified payments yet.')) +
    '<h2>Payments reported by clients</h2><p class="muted">Paid through the PayPal button. Find the transaction in PayPal (Activity), check the amount and note, then confirm. The audit log records your name.</p>' +
    ((p.claims || []).filter((c) => c.status === 'open').length ? (p.claims || []).filter((c) => c.status === 'open').map((c) => '<div class="slip st-act"><div class="slip-h"><div><h3>' + esc(c.org) + ': invoice <span class="code">' + esc(c.invoice) + '</span>, ' + money(c.amount_cents, c.currency) + '</h3><p>Reported by ' + esc(c.claimed_by) + ' ' + fmtTime(c.created_at) + '. PayPal transaction ID <span class="code">' + esc(c.reference) + '</span>' + (c.note ? '. Note: ' + esc(c.note) : '') + '</p></div></div>' +
      '<form data-form="confirmPay" data-number="' + esc(c.invoice) + '" data-cents="' + esc(c.amount_cents) + '" data-currency="' + esc(c.currency) + '" class="inline"><label class="fld">PayPal transaction ID<input type="text" name="ref" required value="' + esc(c.reference) + '"></label><button class="btn seal" type="submit" data-confirm="Confirm you found this payment in PayPal for the full amount?">Confirm payment</button><p class="err" role="alert" style="flex-basis:100%"></p></form>' +
      '<form data-form="rejectClaim" data-id="' + esc(c.id) + '" class="inline"><label class="fld">Or reject, with the reason the client will see<input type="text" name="reason" required minlength="5"></label><button class="btn" type="submit">Reject</button><p class="err" role="alert" style="flex-basis:100%"></p></form></div>').join('') : empty('No payments waiting for confirmation.')) +
    '<details><summary>Record a payment you found in PayPal</summary><form data-form="confirmPay" class="inline"><label class="fld">Invoice number<input type="text" name="invoice" required></label><label class="fld">Amount<input type="text" name="amount" required placeholder="750"></label><label class="fld">PayPal transaction ID<input type="text" name="ref" required></label><button class="btn" type="submit" data-confirm="Record this payment? Check the amount in PayPal first.">Record payment</button><p class="err" role="alert" style="flex-basis:100%"></p></form></details>' +
    '<h2>Payments without an invoice</h2><p class="muted">For example deposits through the public pay button. Match each to an invoice; Cupel asks PayPal again before recording it.</p>' +
    (p.unmatched.length ? '<div class="tblwrap"><table class="tbl"><thead><tr><th>PayPal capture</th><th>Amount</th><th>Payer</th><th>Received</th><th>Match</th></tr></thead><tbody>' +
      p.unmatched.map((u) => '<tr><td class="code">' + esc(u.provider_ref) + '</td><td class="num">' + money(u.amount_cents, u.currency) + '</td><td>' + esc(u.payer_email || '') + '</td><td>' + fmtTime(u.received_at) + '</td><td>' +
        (u.matched_invoice ? 'Matched to <span class="code">' + esc(u.matched_invoice) + '</span>' : '<form data-form="reconcile" data-capture="' + esc(u.provider_ref) + '" class="inline"><input type="text" name="invoice" placeholder="Invoice number" required aria-label="Invoice number"><button class="btn sm" type="submit">Match</button><p class="err" role="alert" style="flex-basis:100%"></p></form>') + '</td></tr>').join('') + '</tbody></table></div>' : empty('Nothing to match.')) +
    '<details><summary>Match a PayPal capture by its id</summary><form data-form="reconcile" class="inline"><label class="fld">PayPal capture id<input type="text" name="capture" required></label><label class="fld">Invoice number<input type="text" name="invoice" required></label><button class="btn" type="submit">Check with PayPal and match</button><p class="err" role="alert" style="flex-basis:100%"></p></form></details>';
};
FORMS.confirmPay = async (f, v) => {
  const number = f.dataset.number || v.invoice.trim();
  const cents = f.dataset.cents ? Number(f.dataset.cents) : dollarsToCents(v.amount);
  await api('POST', '/admin/invoices/' + encodeURIComponent(number) + '/confirm-payment', { provider_ref: v.ref.trim(), amount_cents: cents, currency: f.dataset.currency || 'USD', note: 'Checked in PayPal' });
  await after('Payment recorded. The invoice is paid.');
};
FORMS.rejectClaim = async (f, v) => { await api('POST', '/admin/claims/' + f.dataset.id + '/reject', { reason: v.reason.trim() }); await after('Claim rejected. The client sees your reason.'); };
FORMS.reconcile = async (f, v) => { await api('POST', '/admin/payments/reconcile', { invoice_number: v.invoice.trim(), capture_id: (f.dataset.capture || v.capture || '').trim() }); await after('Payment confirmed with PayPal and matched.'); };
ADMIN.audit = async () => {
  const rows = await api('GET', '/admin/audit?limit=300');
  return '<div class="head"><div><h1>Audit log</h1><p>Every sensitive action, newest first. Entries cannot be edited or deleted through the platform.</p></div></div><div class="tblwrap"><table class="tbl"><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Record</th><th>Detail</th></tr></thead><tbody>' +
    rows.map((r) => '<tr><td style="white-space:nowrap">' + fmtTime(r.at) + '</td><td>' + esc(r.actor_name || 'System') + '</td><td class="code">' + esc(r.action) + '</td><td>' + esc(r.entity) + ' <span class="code">' + esc(String(r.entity_id || '').slice(0, 14)) + '</span></td><td class="code" style="font-size:12.5px;max-width:380px;overflow-wrap:anywhere">' + esc(JSON.stringify(r.detail)) + '</td></tr>').join('') + '</tbody></table></div>';
};

// ---------- start ----------
async function boot() {
  $('#logoMark').innerHTML = CupelKit.hallmarks([{ shape: 'shield', text: 'C', label: 'Cupel' }], 30);
  S.session = store.get('cupel.session');
  const h = location.hash.slice(1);
  if (h.includes('=')) {
    const p = new URLSearchParams(h);
    try {
      if (p.get('confirmation_token')) {
        clearHash();
        try { setSession(await idp('POST', '/verify', { token: p.get('confirmation_token'), type: 'signup' })); toast('Email confirmed. You are signed in.'); }
        catch (e) { if (/password/i.test(e.message)) { clearSession(); S.invite = p.get('confirmation_token'); S.authMode = 'invite'; } else throw e; }
      }
      else if (p.get('recovery_token')) { clearHash(); setSession(await idp('POST', '/verify', { token: p.get('recovery_token'), type: 'recovery' })); S.authMode = 'newpw'; }
      else if (p.get('invite_token')) { clearHash(); clearSession(); S.invite = p.get('invite_token'); S.authMode = 'invite'; }
      else if (p.get('email_change_token') && S.session) { clearHash(); await idp('PUT', '/user', { email_change_token: p.get('email_change_token') }, { token: await token() }); toast('Email address updated.'); }
      else if (p.get('access_token')) { clearHash(); setSession({ access_token: p.get('access_token'), refresh_token: p.get('refresh_token'), expires_in: p.get('expires_in') }); }
      else if (p.get('error_description')) { clearHash(); toast(p.get('error_description'), true); }
    } catch (e) { clearHash(); toast(e.message, true); }
  }
  window.addEventListener('hashchange', render);
  await render();
}
boot();
})();
