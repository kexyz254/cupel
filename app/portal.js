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
  owner: ['Owner', 'info'], member: ['Member', 'off'], admin: ['Admin', 'act'], reviewer: ['Reviewer', 'info'], lead: ['Lead of Cupel', 'ok'], audit: ['Audit', 'info'], pilot: ['Pilot', 'info'],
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
  try { res = await fetch(IDP + path, { method, headers, body: payload }); }
  catch (e) { const x = new Error('Could not reach the sign-in service. Check your connection.'); x.transient = true; throw x; }
  let j = {}; try { j = await res.json(); } catch (e) { /* empty body */ }
  if (!res.ok) {
    const x = new Error(friendlyIdErr(j.error_description || j.msg || j.message || j.error || ('Sign-in request failed (' + res.status + ')')));
    x.status = res.status; x.transient = res.status >= 500 || res.status === 429;   // the service's own trouble passes; a refusal does not
    throw x;
  }
  return j;
}
function setSession(t) {
  if (!t || !t.access_token) throw new Error('The sign-in service did not return a session.');
  S.session = { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Date.now() + (Number(t.expires_in) || 3600) * 1000 };
  store.set('cupel.session', S.session);
}
function clearSession() { S.session = null; S.me = null; store.del('cupel.session'); }
// 2.9.12: staying signed in. A renewal (refresh token) works once, so two at the same moment used to sign the person out: the second was
// refused. Now one renewal runs at a time in a tab and every request waits for it; a newer session another tab saved is taken up instead
// of renewing; a renewal lost to the network or to the sign-in service keeps the session for the next try; only a real refusal signs out.
let renewing = null;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
function adoptStored() {
  const st = store.get('cupel.session');
  if (st && st.access_token && S.session && st.access_token !== S.session.access_token && (st.expires_at || 0) >= (S.session.expires_at || 0)) { S.session = st; return true; }
  return false;
}
// true: renewed (or another tab's newer session taken up); null: could not reach the service, session kept; false: refused, signed out
function renew() {
  if (!renewing) renewing = (async () => {
    try {
      const rt = S.session && S.session.refresh_token; if (!rt) return false;
      try { setSession(await idp('POST', '/token', { grant_type: 'refresh_token', refresh_token: rt }, { form: true })); return true; }
      catch (e) {
        const newer = () => adoptStored() || !!(S.session && S.session.refresh_token !== rt);
        if (newer()) return true;
        if (e.transient) return null;
        await pause(1500); if (newer()) return true;   // another tab may be saving the renewal that won
        if (S.session) { clearSession(); setTimeout(render, 0); }
        return false;
      }
    } finally { renewing = null; }
  })();
  return renewing;
}
async function token() {
  if (!S.session) return null;
  if (S.session.expires_at - 60000 < Date.now() && !adoptStored()) await renew();
  return S.session ? S.session.access_token : null;
}
// what another tab does to the session reaches this one: a sign-in or a renewal is taken up, a sign-out signs this tab out too
window.addEventListener('storage', (e) => {
  if (e.key !== 'cupel.session') return;
  const st = store.get('cupel.session');
  if (st && st.access_token) { const had = !!S.session; S.session = st; if (!had) { S.me = null; S.authMode = 'signin'; render(); } }
  else if (S.session) { S.session = null; S.me = null; render(); }
});
const clearHash = () => history.replaceState(null, '', location.pathname + location.search);

// ---------- API ----------
async function api(method, path, body, again) {
  const t = await token();
  const headers = { Accept: 'application/json' };
  if (t) headers.Authorization = 'Bearer ' + t;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try { res = await fetch('/api' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }); }
  catch (e) { throw new Error('Could not reach Cupel. Check your connection and try again.'); }
  let j = {}; try { j = await res.json(); } catch (e) { /* not JSON */ }
  if (res.status === 401 && t) {
    const r = again ? false : (S.session && S.session.access_token !== t ? true : await renew());   // a newer session may already be here
    if (r === true && S.session) return api(method, path, body, true);
    if (r === null) throw new Error('Could not reach the sign-in service. Check your connection and try again.');
    if (S.session && S.session.access_token === t) { clearSession(); setTimeout(render, 0); }
    throw new Error('Your session ended. Sign in again.');
  }
  if (!res.ok) {
    const err = new Error(j.error || ('Request failed (' + res.status + ')')); if (j.checks) err.checks = j.checks; if (j.code) err.code = j.code;
    // 2.10: the account changed while the page was open (suspended, closed): draw the page for where it stands now
    if (res.status === 403 && j.code && S.me && gated(S.me) !== j.code) { S.me = null; setTimeout(render, 0); }
    throw err;
  }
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
  finally { btns.forEach((b) => { b.disabled = b.hasAttribute('data-locked'); }); }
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
function parseHash() { const h = location.hash.replace(/^#/, ''); if (h.includes('=')) return ['', '', '']; const [a, b, c] = h.split('/'); return [a || '', decodeURIComponent(b || ''), decodeURIComponent(c || '')]; }
// 2.6.1: the Lead of Cupel holds every role, takes no assessments and needs no passport
const isLead = (me) => !!(me && me.roles && me.roles.includes('lead'));
function tabsFor(me) {
  if (gated(me)) return [['gate', gated(me) === 'suspended' ? 'Your account' : 'Welcome'], ['support', 'Support', (me.support && me.support.unread) || 0]];   // 2.10
  const r = me.roles, admin = r.includes('admin'), rev = r.includes('reviewer');
  const t = [['overview', 'Overview'], ['expert', 'Assessments'], ['tasks', 'Expert work', me.tasks && me.tasks.live ? me.tasks.live : 0], ['frontier', 'Frontier tasks'], ['intake', 'Science task intake'], ['secure', 'Secure systems task intake']];
  if (me.chat && me.chat.member) t.push(['chat', 'Chat', me.chat.unread || 0, me.chat.mentions ? '@' : '']);   // 2.9.7; 2.9.11: @ when tagged
  t.push(['support', 'Support', me.support ? (me.support.team ? me.support.waiting : me.support.unread) || 0 : 0]);   // 2.9.11
  if (me.pods > 0) t.push(['projects', 'Projects']);
  if (rev || admin) t.push(['review', 'Reviews', me.reviews_pending]);
  t.push(['client', 'Business', me.business_actions || 0]);
  if (me.orgs.length || rev || admin) t.push(['agents', 'Agents']);
  if (admin) t.push(['admin', 'Admin']);
  return t;
}
function renderWho() {
  const w = $('#who');
  if (S.session && S.me) {
    w.innerHTML = '<span class="ws">Workspace</span><span><b>' + esc(S.me.profile.full_name) + '</b>' + (isLead(S.me) ? ' <span class="stamp ok">Lead</span>' : '') + ' <span class="email">' + esc(S.me.profile.email) + '</span></span><button class="btn sm quiet" data-act="signout">Sign out</button>';
  } else {
    w.innerHTML = '<a href="/verify">Verify a passport</a>' + (location.pathname.startsWith('/verify') ? ' <a class="btn sm" href="/app">Sign in</a>' : '');
  }
}
// 2.9.16: on a phone the bar scrolls: the open tab is brought into sight, and the edge fades while more tabs follow
function tabsMore(show) {
  const r = $('#tabrow'); if (!r) return;
  const cur = show && r.querySelector('a[aria-selected="true"]');
  if (cur && r.scrollWidth > r.clientWidth) r.scrollLeft = cur.offsetLeft - r.offsetLeft - (r.clientWidth - cur.offsetWidth) / 2;
  r.classList.toggle('more', r.scrollLeft + r.clientWidth < r.scrollWidth - 4);
}
document.addEventListener('scroll', (e) => { if (e.target && e.target.id === 'tabrow') tabsMore(false); }, true);
window.addEventListener('resize', () => tabsMore(false));
const VIEWS = {};
// renders never overlap: a request made while one is running waits and runs once afterwards
let rendering = null; let again = false;
function render() {
  if (rendering) { again = true; return rendering; }
  rendering = (async () => { try { do { again = false; await renderNow(); } while (again); } finally { rendering = null; } })();
  return rendering;
}
async function renderNow() {
  chatStop();   // 2.9.7: a view other than the chat must not keep polling it
  tiPollStop();   // 2.9.9: nor Task intake while a DeepSeek check runs
  ssPollStop();   // 2.9.14: nor Secure systems
  ideaStop();   // 2.10: nor the idea check
  lastPath = location.pathname;
  if (location.pathname.startsWith('/verify')) { $('#tabs').classList.add('hide'); renderWho(); return renderVerify(); }
  if (!S.session && location.hash.startsWith('#start/')) { store.set('cupel.next', location.hash); S.pending = decodeURIComponent(location.hash.slice(7)); }
  if (!S.session || S.authMode === 'newpw' || S.authMode === 'invite') { $('#tabs').classList.add('hide'); renderWho(); return renderAuth(); }
  const next = store.get('cupel.next');
  if (next && location.hash !== next) { store.del('cupel.next'); S.pending = null; location.hash = next; return; }
  if (next) { store.del('cupel.next'); S.pending = null; }
  if (S.me && gated(S.me)) S.me = null;   // 2.10: while the account is held back, ask again on every page: it may be open by now
  if (!S.me) {
    main('<div class="wrap loading">Loading your account</div>');
    try { S.me = await api('GET', '/me'); } catch (e) { if (!S.session) return renderNow(); renderWho(); if (e.code === 'closed') { $('#tabs').classList.add('hide'); return closedPage(e.message); } return main(errBox(e)); }
    if (!gated(S.me)) syncBackground(S.me);
  }
  chatBadgeLoop();
  renderWho();
  const ts = tabsFor(S.me); const [tab0, sub, arg] = parseHash(); const tab = tab0 === 'business' ? 'client' : tab0;
  const cur = !gated(S.me) && (tab === 'start' || tab === 'order') ? tab : ts.find((x) => x[0] === tab) ? tab : ts[0][0];
  $('#tabrow').innerHTML = ts.map((x) => '<a href="#' + x[0] + '" role="tab" aria-selected="' + (x[0] === cur || (cur === 'start' && x[0] === 'expert') || (cur === 'order' && x[0] === 'client')) + '">' + esc(x[1]) + (x[3] ? '<span class="count at" title="You were tagged">' + esc(x[3]) + '</span>' : '') + (x[2] ? '<span class="count">' + x[2] + '</span>' : '') + '</a>').join('');
  $('#tabs').classList.remove('hide');
  tabsMore(true);
  main('<div class="wrap loading">Loading</div>');
  try { await VIEWS[cur](sub, arg); } catch (e) { main(errBox(e)); }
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
      (up ? '<label class="fld">Full name<input type="text" name="name" autocomplete="name" required maxlength="200"></label>' +
        '<label class="fld">What do you know best?<select name="bg"><option value="">Not sure yet</option>' + BACKGROUNDS.map(([k, label]) => '<option value="' + k + '">' + esc(label) + '</option>').join('') + '</select>' +
        '<small>Cupel suggests the role that fits you. You can change it later.</small></label>' : '') +
      '<label class="fld">Email<input type="email" name="email" autocomplete="email" required></label>' +
      '<label class="fld">Password<input type="password" name="password" autocomplete="' + (up ? 'new-password' : 'current-password') + '" ' + (up ? 'minlength="10" ' : '') + 'required>' + (up ? '<small>At least 10 characters.</small>' : '') + '</label>' +
      '<p class="err" role="alert"></p><button class="btn seal" type="submit">' + (up ? 'Create account' : 'Sign in') + '</button></form>' +
      (up ? '<p class="muted" style="font-size:14px">By creating an account you agree that Cupel stores your name, email, your answers to a few questions and the work you submit, to run assessments, tasks and client projects.</p>'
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
  const bg = BACKGROUNDS.some((b) => b[0] === v.bg) ? v.bg : '';   // 2.7.1: kept here and in the account, so any device opens on it
  if (bg) store.set('cupel.bg', bg);
  const r = await idp('POST', '/signup', { email: v.email.trim(), password: v.password, data: bg ? { full_name: v.name.trim(), background: bg } : { full_name: v.name.trim() } });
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
          : '<dl class="facts"><div><dt>Domain</dt><dd>' + esc(p.domain) + '</dd></div>' + (p.specialisation ? '<div><dt>Specialisation</dt><dd>' + esc(p.specialisation) + '</dd></div>' : '') + '<div><dt>Level</dt><dd>' + esc(p.level === 'senior' ? 'Senior' : 'Verified') + '</dd></div><div><dt>Issued</dt><dd>' + fmtDate(p.issued_at) + '</dd></div><div><dt>Expires</dt><dd>' + fmtDate(p.expires_at) + '</dd></div>' +
            (p.tasks_accepted ? '<div><dt>Paid tasks in this field</dt><dd>' + esc(p.tasks_accepted) + ' accepted, average score ' + esc(p.task_avg_score) + ' of 5</dd></div>' : '') + '</dl>' +
            (p.basis === 'starter_tasks' ? '<section><p class="muted" style="font-size:14.5px">Earned through reviewed work: ' + esc(p.starter_tasks) + ' starter tasks in this field, each written to a published standard and accepted by Cupel, average score ' + esc(p.starter_avg_score) + ' of 5. Cupel verifies skills in this domain; it does not verify professional licences.</p></section>'
              : '<section><p class="muted" style="font-size:14.5px">Issued after a written assessment graded against a published rubric and a hidden answer key, with every decision audited by Cupel. Cupel verifies skills in this domain; it does not verify professional licences.</p></section>')) +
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
  const me = S.me; const roles = me.roles; const todo = []; const lead = isLead(me); const guide = showGuide(me);
  const home = await api('GET', '/home').catch(() => null); const hm = (home && home.me) || {};   // 2.10
  for (const [l, href] of [[hm.secure, '#secure'], [hm.science, '#intake']]) for (const t of ((l && l.back) || [])) todo.push(['act', t.code + ' came back to you', (t.status === 'returned' ? 'Cupel asks for changes. ' : t.status === 'too_easy' ? 'Cupel\'s attempts found it too easy. ' : 'Too few of Cupel\'s attempts could build it. ') + 'Read the notes, then submit a new version.', href, 'Read the notes']);
  for (const i of ((hm.ideas && hm.ideas.answers) || [])) todo.push([i.status === 'go' ? 'info' : 'act', i.code + ': ' + ({ go: 'Cupel says go', change: 'Cupel asks for a change', no: 'Cupel will not take this one' }[i.status]), i.title, (i.lane === 'secure' ? '#secure' : '#intake') + '/idea', 'Read the answer']);
  if (me.expert && me.expert.status === 'assessment_pending') todo.push(['act', 'Your assessment is open', 'Write your answers, run the checks and submit within 7 days of starting. Drafts save to your account as you type.', '#expert', 'Open the assessment']);
  if (me.reviews_pending) todo.push(['act', me.reviews_pending + (me.reviews_pending === 1 ? ' review is' : ' reviews are') + ' waiting for you', 'Score each criterion against its written anchors, note your evidence, then submit.', '#review', 'Open reviews']);
  if (roles.includes('admin')) {
    const ov = await api('GET', '/admin/overview'); const q = ov.queue;
    const items = [[q.applicants, 'applicant(s) to assess', '#admin/people'], [q.needs_reviewers, 'submission(s) need reviewers', '#admin/assessments'], [q.awaiting_decision, 'assessment(s) ready for a decision', '#admin/assessments'],
      [q.needs_passport, 'pass(es) without a passport', '#admin/assessments'], [q.projects_requested, 'project request(s) to quote', '#admin/clients'], [q.deliverables_waiting, 'deliverable(s) waiting on clients', '#admin/clients'],
      [q.unmatched_payments, 'payment(s) to match to invoices', '#admin/payments'], [q.agents_pending, 'agent(s) in evaluation', '#agents'],
      [q.task_reviews, 'expert work submission(s) to review', '#admin/tasks'], [q.task_payouts, 'task payout(s) to send', '#admin/tasks'],
      [q.not_started, 'new sign-up(s) not started yet: send a nudge', '#admin/email'],
      [(q.work || {}).to_review, 'business request(s) to review', '#admin/work'], [(q.work || {}).revisions, 'revision request(s)', '#admin/work'], [(q.work || {}).appeals, 'appeal(s) to decide', '#admin/work'],
      [(q.work || {}).reminders, 'auto-accept reminder(s) to send', '#admin/work'], [(q.work || {}).payments_reported, 'business payment(s) reported', '#admin/payments'], [(q.work || {}).refunds_owed, 'refund(s) owed to businesses', '#admin/work']];
    items.filter((i) => i[0] > 0).forEach((i) => todo.push(['wait', i[0] + ' ' + i[1], '', i[2], 'Open']));
  }
  if (me.tasks && me.tasks.live) todo.push(['act', 'You hold a task', 'Hand in your work before the time runs out, or follow its review.', '#tasks', 'Open my task']);
  else if (!lead && !guide && !me.passports.some((p) => p.status === 'active')) todo.push(['info', 'Start with free starter tasks', 'Real tasks written to the same standard as paid work. Three accepted in a field earn you a passport, and paid work in that field opens.', '#tasks', 'See starter tasks']);
  if (!lead && me.passports.some((p) => p.status === 'active') && !(me.tasks && me.tasks.live)) todo.push(['info', 'Expert work is open to you', 'Tasks in your field, specified like benchmark tasks and reviewed by Cupel. Accepted work is paid and recorded on your passport.', '#tasks', 'See open work']);
  if (!me.expert && !lead && !guide) todo.push(['info', 'Get verified', 'Choose one of Cupel\'s assessments, specialist or generalist. Preflight, write, run the checks, submit; Claude grades it against the rubric and answer key, and Cupel audits every decision. A pass earns a passport clients can check.', '#expert', 'Choose an assessment']);
  const due = me.business_due || {};
  if (due.deliveries) todo.unshift(['act', due.deliveries + (due.deliveries === 1 ? ' delivery is' : ' deliveries are') + ' waiting for your review', 'The first is accepted automatically ' + autoText(due.soonest) + ' unless you accept it or ask for a revision.', '#client', 'Review now']);
  if (me.business_actions && !due.deliveries) todo.unshift(['act', me.business_actions + ' business item(s) need you', 'A quote to decide, an invoice to pay, or a request Cupel returned with notes.', '#client', 'Open Business']);
  if (!me.orgs.length && !lead) todo.push(['info', guide ? 'Hiring instead?' : 'Bring work to Cupel', 'Open a business account to post a task or a project, get a fixed quote, and accept work checked against your written requirements.', '#business', 'Open a business account']);
  const passports = me.passports.length ? '<h2>Your passports</h2><div class="tblwrap"><table class="tbl"><thead><tr><th>Code</th><th>Domain</th><th>Level</th><th>Status</th><th>Expires</th></tr></thead><tbody>' +
    me.passports.map((p) => '<tr><td>' + verifyLink(p.code) + '</td><td>' + esc(p.domain) + '</td><td>' + esc(p.level === 'senior' ? 'Senior' : 'Verified') + '</td><td>' + stamp(p.status) + '</td><td>' + fmtDate(p.expires_at) + '</td></tr>').join('') + '</tbody></table></div>' : '';
  let gcat = null;
  if (guide) { const [c, pool] = await Promise.all([catalog(), api('GET', '/tasks').catch(() => null)]); gcat = c; S.starters = pool ? (pool.tasks || []).filter((t) => t.kind === 'starter') : []; }
  const urgent = todo.some((t) => t[0] === 'act'); const needs = '<h2>What needs you</h2>' + (todo.length ? todo.map((t) => '<div class="slip st-' + t[0] + '"><div class="slip-h"><div><h3>' + esc(t[1]) + '</h3>' + (t[2] ? '<p>' + esc(t[2]) + '</p>' : '') + '</div><a class="btn sm" href="' + t[3] + '">' + esc(t[4]) + '</a></div></div>').join('') : empty('Nothing is waiting on you right now.'));
  main('<div class="wrap"><div class="head"><div><h1>' + esc(me.profile.full_name) + '</h1><p>' + (roles.length ? roles.map(stamp).join('') : '') + (me.expert ? stamp(me.expert.status) : '') + (me.orgs.length ? ' Member of ' + me.orgs.map((o) => esc(o.name)).join(', ') : '') + '</p></div></div>' +
    (home ? (home.admin ? homeAdminTiles(home.admin) : homeTiles(me, home)) : '') +
    (urgent ? needs : '') + (guide && hm.purpose !== 'hire' ? guideHtml(gcat, S.starters) : '') + (urgent ? '' : needs) +
    passports +
    '<h2>Your profile</h2><form data-form="profile" class="inline" style="max-width:640px"><label class="fld">Name shown to Cupel and clients<input type="text" name="full_name" value="' + esc(me.profile.full_name) + '" maxlength="200" required></label><button class="btn" type="submit">Save name</button><p class="err" role="alert" style="flex-basis:100%"></p></form>' +
    '<p class="muted" style="font-size:14.5px">Signed in as ' + esc(me.profile.email) + '. To change your email or password, use <button class="linkish" data-act="pwreset">a reset link</button>.</p></div>');
};
FORMS.profile = async (f, v) => { await api('PATCH', '/me', { full_name: v.full_name }); await after('Name saved.'); };
ACTS.pwreset = async () => { await idp('POST', '/recover', { email: S.me.profile.email }); toast('A reset link is on its way to ' + S.me.profile.email + '.'); };

// ---------- expert: assessments (2.1: self-start with preflight, account drafts, automated checks) ----------
const TRACKS = [['specialist', 'Specialist', 'Deep expertise in one field.'], ['generalist', 'Generalist', 'No specialist degree needed: careful reading, checking and judgement.']];
const hours = (m) => (Math.round(Number(m || 0) / 6) / 10) + ' hours';
function catalogHtml(cat, busy, lead) {
  const dn = Object.fromEntries((cat.domains || []).map((d) => [d.id, d.name]));
  return TRACKS.map(([id, label, blurb]) => {
    const ts = (cat.templates || []).filter((t) => ((t.brief && t.brief.track) || 'specialist') === id);
    if (!ts.length) return '';
    return '<h3 style="margin:22px 0 2px">' + esc(label) + ' assessments</h3><p class="muted" style="margin:0 0 6px">' + esc(blurb) + '</p><div class="cat">' +
      ts.map((t) => '<div class="catrow"><div><b>' + esc(t.title) + '</b><span class="muted"> ' + esc(dn[t.domain_id] || '') + ', about ' + hours(t.brief && t.brief.minutes) + '</span></div>' +
        (lead ? '<a class="btn sm quiet" href="#start/' + encodeURIComponent(t.code) + '">Preview</a>' : busy ? '<span class="muted" style="font-size:14px">Finish your open assessment first</span>' : '<a class="btn sm" href="#start/' + encodeURIComponent(t.code) + '">Start</a>') + '</div>').join('') + '</div>';
  }).join('');
}
// 2.6.2: a getting-started guide for people who have not begun, and role suggestions from what they know best
// a field name inside a sentence: lower-case the first letter only, so 'Cybersecurity or IT' reads 'cybersecurity or IT' and 'AI or ...' stays
const inSentence = (s) => /^[A-Z][a-z]/.test(String(s)) ? String(s)[0].toLowerCase() + String(s).slice(1) : String(s);
const BACKGROUNDS = [
  ['software', 'Software engineering', ['code-tasks', 'security-review', 'eval-items', 'frontier-sw']],
  ['data', 'Data, analytics or statistics', ['data-analysis', 'output-review', 'research-methods']],
  ['finance', 'Finance, accounting or economics', ['finance-reasoning', 'data-analysis']],
  ['law', 'Law, contracts or compliance', ['contract-analysis', 'fact-check']],
  ['health', 'Medicine, health or life sciences', ['research-methods', 'output-review']],
  ['science', 'Physics, chemistry, maths or engineering', ['sci-tasks', 'eval-items', 'frontier-sci']],
  ['teaching', 'Teaching or exams', ['edu-items', 'gen-trainer']],
  ['security', 'Cybersecurity or IT', ['security-review', 'code-tasks', 'frontier-sw']],
  ['research', 'Research, journalism or libraries', ['fact-check', 'research-methods']],
  ['ai', 'AI or machine learning', ['eval-items', 'output-review', 'code-tasks', 'frontier-ml']],
  ['general', 'Writing, editing, or no specialist field', ['gen-trainer', 'fact-check']],
];
function roleFinderHtml(cat, starters) {
  const bg = store.get('cupel.bg'); const row = BACKGROUNDS.find((b) => b[0] === bg);
  const dn = Object.fromEntries((cat.domains || []).map((d) => [d.id, d.name]));
  const chips = BACKGROUNDS.map(([k, label]) => '<button type="button" class="bgchip' + (k === bg ? ' on' : '') + '" data-act="pickBg" data-bg="' + k + '" aria-pressed="' + (k === bg) + '">' + esc(label) + '</button>').join('');
  let picks = '';
  if (row) {
    const ts = row[2].map((c) => (cat.templates || []).find((t) => t.code === c)).filter(Boolean);
    const fields = [...new Set(ts.map((t) => dn[t.domain_id]).filter(Boolean))];
    const free = (starters || []).length ? fields.filter((f) => starters.some((t) => t.domain === f)) : [];
    picks = '<div class="rolepicks"><p class="muted" style="margin:14px 0 4px">Suggested for ' + esc(inSentence(row[1])) + ', best fit first:</p>' +
      ts.map((t, i) => '<div class="rolepick"><div><b>' + esc(t.title) + '</b>' + (i === 0 ? ' <span class="stamp ok">Best fit</span>' : '') + '<div class="muted">' + esc(dn[t.domain_id] || '') + ', about ' + hours(t.brief && t.brief.minutes) + '. ' + esc(((t.brief && t.brief.who) || '').split('. ')[0].replace(/\.$/, '')) + '.</div></div>' +
        '<a class="btn sm' + (i === 0 ? ' seal' : '') + '" href="#start/' + encodeURIComponent(t.code) + '">Read more and start</a></div>').join('') +
      (free.length ? '<p class="muted" style="margin:10px 0 0">Prefer to start small? There are free starter tasks in ' + esc(free.join(' and ')) + ': three accepted in a field earn the same passport. <a href="#tasks">See starter tasks</a></p>' : '') +
      '<p class="muted" style="margin:10px 0 0">None of these right? Pick another area above, or browse <a href="#expert">all the assessments</a>.</p></div>';
  }
  return '<div class="finder" data-finder><h3>Find your role</h3><p class="muted" style="margin:2px 0 10px">What do you know best? Pick one and Cupel suggests the assessments that fit. Nothing is recorded until you start one.</p><div class="bgchips">' + chips + '</div>' + picks + '</div>';
}
// 2.7.1: what someone knows best lives in their account (chosen at sign-up or in the role finder); this device keeps a copy
const knownBg = (k) => BACKGROUNDS.some((b) => b[0] === k);
function tokenMeta() {
  try {
    const part = String((S.session && S.session.access_token) || '').split('.')[1]; if (!part) return {};
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/'); const pad = b64 + '==='.slice((b64.length + 3) % 4);
    return JSON.parse(decodeURIComponent(Array.prototype.map.call(atob(pad), (ch) => '%' + ('00' + ch.charCodeAt(0).toString(16)).slice(-2)).join(''))).user_metadata || {};
  } catch (e) { return {}; }
}
function syncBackground(me) {
  if (!me || !me.profile) return;
  if (me.profile.background) { store.set('cupel.bg', me.profile.background); return; }
  const local = store.get('cupel.bg'); const meta = tokenMeta().background;
  const bg = knownBg(local) ? local : knownBg(meta) ? meta : null; if (!bg) return;
  store.set('cupel.bg', bg); me.profile.background = bg;
  api('PATCH', '/me', { background: bg }).catch(() => { me.profile.background = null; /* kept on this device; saved next time */ });
}
function bestFit(cat, bg) {
  const row = BACKGROUNDS.find((b) => b[0] === bg); if (!row) return null;
  const t = ((cat && cat.templates) || []).find((x) => x.code === row[2][0]); return t ? { row, t } : null;
}
function nextStepHtml(cat) {
  const fit = bestFit(cat, store.get('cupel.bg')); if (!fit) return '';
  return '<div class="nextstep" data-nextstep><p class="eyebrow">Your next step</p><p>For ' + esc(inSentence(fit.row[1])) + ', your best fit is <b>' + esc(fit.t.title) + '</b>, about ' + hours(fit.t.brief && fit.t.brief.minutes) + ' of work.</p>' +
    '<div class="actions"><a class="btn seal" href="#start/' + encodeURIComponent(fit.t.code) + '">Start it</a><a class="btn quiet" href="#tasks">Or try a free starter task</a></div></div>';
}
function guideHtml(cat, starters) {
  return '<section class="guide" data-guide><div class="slip-h"><div><h2 style="margin:0">Welcome to Cupel</h2><p>Cupel verifies experts on real written work, then pays them for checked work that trains and tests AI. Four steps:</p></div>' +
    '<button type="button" class="btn sm quiet" data-act="hideGuide">Hide this guide</button></div>' + nextStepHtml(cat) +
    '<ol class="gsteps">' +
    '<li><b>Find your role.</b> Pick what you know best below and see the assessments that fit. Not sure? The generalist ones need no specialist degree.</li>' +
    '<li><b>Take the assessment.</b> Four short preflight steps, then 7 days to hand in about 2.5 to 4 hours of work. Drafts save to your account as you type.</li>' +
    '<li><b>Get your result and passport.</b> Claude grades it against Cupel\'s answer key and Cupel audits every decision; your scores and feedback usually arrive within the hour. A pass earns a passport anyone can verify. Prefer to start small? Three accepted <a href="#tasks">free starter tasks</a> in a field earn one too.</li>' +
    '<li><b>Do paid work.</b> Tasks in your field at $25 to $70 an hour by level, each showing its pay before you claim. Checked against written requirements, paid by M-PESA or PayPal once accepted.</li>' +
    '</ol>' + roleFinderHtml(cat, starters) + '</section>';
}
ACTS.pickBg = async (d) => {
  store.set('cupel.bg', d.bg);
  if (S.me && S.me.profile && knownBg(d.bg)) { S.me.profile.background = d.bg; api('PATCH', '/me', { background: d.bg }).catch(() => { /* kept on this device */ }); }
  const cat = await catalog(); const guide = document.querySelector('[data-guide]');
  if (guide) guide.outerHTML = guideHtml(cat, S.starters);
  const box = document.querySelector('[data-finder]'); if (!box) return;
  if (!guide) box.outerHTML = roleFinderHtml(cat, S.starters);
  const first = document.querySelector('.rolepick a'); if (first) first.focus({ preventScroll: true });
};
ACTS.hideGuide = async () => { store.set('cupel.guide.hidden', true); S.me = null; await render(); toast('Guide hidden. Assessments has the role finder any time.'); };
const showGuide = (me) => !isLead(me) && !me.expert && !me.passports.length && !(me.tasks && me.tasks.live) && !me.orgs.length && !store.get('cupel.guide.hidden');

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
  const [list, cat, pool] = await Promise.all([me.expert ? api('GET', '/expert/assignments') : Promise.resolve([]), catalog(), !me.expert && !isLead(me) ? api('GET', '/tasks').catch(() => null) : Promise.resolve(null)]);
  if (pool) S.starters = (pool.tasks || []).filter((t) => t.kind === 'starter');
  const busy = list.some((a) => a.status === 'assigned');
  const e = me.expert;
  if (isLead(me)) {
    return main('<div class="wrap"><div class="head"><div><h1>Assessments</h1><p>' + stamp('lead') + ' You hold every role, so you take no assessments and need no passport. These are the assessments candidates choose from; preview any of them as a candidate sees it. Gradings, decisions and overturns are under <a href="#admin/assessments">Admin, Assessments</a>.</p></div></div>' +
      catalogHtml(cat, false, true) + '</div>');
  }
  const intro = '<div class="head"><div><h1>Assessments</h1><p>' + (e ? stamp(e.status) + ' ' + esc(e.headline) : 'Cupel verifies people on written work, not CVs. Choose an assessment: preflight, write, run the checks, submit. Claude grades it against the rubric and answer key, and Cupel audits every decision; a pass earns a passport.') + '</p></div></div>';
  main('<div class="wrap">' + intro + (list.length ? list.map(assignmentSlip).join('') : '') +
    (!e ? '<div class="slip st-info" style="margin-top:18px">' + roleFinderHtml(cat, S.starters) + '</div>' : '') +
    '<h2>' + (list.length ? 'Start another assessment' : e ? 'Choose an assessment' : 'All assessments') + '</h2>' + catalogHtml(cat, busy) +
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
  for (const el of document.querySelectorAll('[data-result]')) loadResult(el);
};
// 2.6: the grader's scores and feedback under a decided assessment
async function loadResult(el) {
  let r = null; try { r = await api('GET', '/expert/assignments/' + el.dataset.result + '/result'); } catch (e) { return; }
  if (!r || !r.rubric) return;
  const rows = r.rubric.map((c) => '<tr><td>' + esc(c.name) + '</td><td class="num">' + esc(c.weight) + '%</td><td class="num">' + (r.scores && r.scores[c.id] !== undefined ? esc(r.scores[c.id]) + ' of 4' : '-') + '</td></tr>').join('');
  el.innerHTML = (r.scores ? '<div class="tblwrap" style="margin-top:10px"><table class="tbl"><thead><tr><th>Criterion</th><th>Weight</th><th>Score</th></tr></thead><tbody>' + rows + '</tbody></table></div>' : '') +
    (r.feedback ? '<h3 style="margin-top:12px">Feedback</h3><p style="white-space:pre-wrap">' + esc(r.feedback) + '</p>' : '') +
    (r.automatic ? '<p class="muted" style="font-size:14px">Graded by Claude against the rubric and Cupel\'s answer key; Cupel audits every decision and can change it within 14 days. To ask for a second look, write to Cupel through the <a href="/#contact">contact form</a> within 7 days.</p>' : '');
}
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
      (a.decision.outcome === 'fail' ? '<p class="muted">This attempt did not pass. You can retake this assessment 90 days after the decision, and start a different one at any time.</p>' : '') +
      '<div data-result="' + esc(a.id) + '"></div>';
  } else {
    state = '<p data-grading="' + esc(a.id) + '">Submitted ' + fmtDate(a.submission && a.submission.submitted_at) + '. It is graded against the rubric and Cupel\'s answer key, and Cupel audits every decision. You will see the result and feedback here.</p>';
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
  const { answers, links } = formAnswers(f); let res = null;
  try {
    res = await api('POST', '/expert/assignments/' + f.dataset.id + '/submit', { answers, links, declarations: { own_work: v.own_work === 'on', no_confidential: v.no_confidential === 'on' } });
  } catch (e) {
    if (e.checks) { const box = document.getElementById('checks-' + f.dataset.id); if (box) { box.innerHTML = checksHtml(e.checks, 'Automated checks'); box.scrollIntoView({ block: 'nearest' }); } }
    throw e;
  }
  store.del('cupel.draft.' + f.dataset.id);
  if (res && res.auto && res.auto.decision === 'queued') {
    const box = document.getElementById('checks-' + f.dataset.id);
    if (box) { box.innerHTML = '<div class="notice"><b>Submitted. Your assessment is being graded</b> against the rubric and Cupel\'s answer key. This usually takes a few minutes; you can leave this page and the result will be here.</div>'; box.scrollIntoView({ block: 'nearest' }); }
    await kickReviewQueue();
    let q = null;
    for (let i = 0; i < 40; i++) {
      try { q = await api('GET', '/expert/assignments/' + f.dataset.id + '/grading'); } catch (e) { q = null; }
      if (q && (q.decided || q.state === 'skipped' || q.state === 'cupel' || (q.state === 'failed' && q.attempts >= 4))) break;
      await new Promise((ok) => setTimeout(ok, 5000));
    }
    await after(q && q.decided ? 'Assessment graded: your result and feedback are below.' : q && q.state === 'cupel' ? 'Assessment submitted. Cupel is reviewing it by hand; the result will appear here.' : 'Assessment submitted. The grading is still running; the result will appear here.');
    return;
  }
  await after('Assessment submitted. You will see the result here.');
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
  const lead = isLead(S.me); if (lead) S.pf.step = 0;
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
      '<p class="muted">Each criterion is scored from 0 to 4 against written anchors: Claude grades it against Cupel\'s answer key and model answers, a close call gets a second, independent grading, and Cupel audits every decision. A weighted score of ' + esc((t.pass_rules && t.pass_rules.verified_min) || 2.6) + ' passes; ' + esc((t.pass_rules && t.pass_rules.senior_min) || 3.2) + ' earns a senior passport. Before you submit, automated checks look for empty parts, missing labelled sections, unusable links and pasted material.</p>';
  } else if (st === 1) {
    body = '<form data-form="pfStep" id="pfForm"><div class="grid"><label class="fld wide">Your field, in a few words<input type="text" name="headline" maxlength="300" required value="' + esc(S.pf.data.headline) + '" placeholder="For example: careful generalist, or numerical methods for fluid dynamics"></label>' +
      '<label class="fld">Links to your work (optional)<textarea name="links" placeholder="One https link per line">' + esc(S.pf.data.links) + '</textarea></label><label class="fld">Hours a week you could give<input type="number" name="hours" min="0" max="80" value="' + esc(S.pf.data.hours) + '"></label></div><p class="err" role="alert"></p></form>';
  } else if (st === 2) {
    body = '<div class="notice" style="margin-bottom:12px">' + [b.policy && b.policy.ai, b.policy && b.policy.nda, b.policy && b.policy.privacy].filter(Boolean).map(esc).join('<br><br>') + '<br><br><a href="/ai-policy" target="_blank" rel="noopener">Read the AI-use policy</a></div>' +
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
  if (lead) {
    return main('<div class="wrap"><p><a href="#expert">All assessments</a></p><div class="head"><div><h1>' + esc(t.title) + '</h1><p>Preview: what a candidate reads before the preflight. As the Lead you do not take assessments.</p></div></div><div class="slip st-info pf">' + body +
      '<div class="actions"><a class="btn" href="#expert">All assessments</a><a class="btn" href="#admin/assessments">Admin, Assessments</a></div></div></div>');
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
  // the key (administrators and assigned reviewers only): planted defects, sound items that look wrong (2.0), model answers (2.0)
  const k = item.key; const ma = (k && k.model_answers) || {};
  const keyHtml = k ? (Array.isArray(k.defects) ? '<p style="margin:8px 0 2px;font-weight:620">Planted defects (' + k.defects.length + ')</p><ol>' + k.defects.map((d) => '<li>' + esc(d.text) + '</li>').join('') + '</ol>' +
      ((k.decoys || []).length ? '<p style="margin:8px 0 2px;font-weight:620">Sound items that look wrong: claiming one as a defect is a false claim</p><ul>' + k.decoys.map((d) => '<li>' + esc(d) + '</li>').join('') + '</ul>' : '') +
      (k.notes ? '<p class="muted">' + esc(k.notes) + '</p>' : '') +
      (ma.p1 || ma.p2 ? '<p style="margin:10px 0 2px;font-weight:620">Model answers</p>' + (ma.p1 ? '<p style="white-space:pre-wrap"><b>Part 1.</b> ' + esc(ma.p1) + '</p>' : '') + (ma.p2 ? '<p style="white-space:pre-wrap"><b>Part 2.</b> ' + esc(ma.p2) + '</p>' : '') : '')
    : '<pre class="mat">' + esc(JSON.stringify(k, null, 2)) + '</pre>') : '<p class="muted">No answer key for this assessment.</p>';
  const left = '<div><h2 style="margin-top:0">Submission ' + short(item.assignment_id) + '</h2>' + parts.map((p) => '<div class="part"><h3>' + esc(p.title) + '</h3><details><summary>Prompt and material</summary><p>' + esc(p.prompt) + '</p>' + (p.material ? '<pre class="mat">' + esc(p.material) + '</pre>' : '') + '</details><div class="answer">' + esc((item.answers || {})[p.id] || '(no answer)') + '</div></div>').join('') +
    (item.links && item.links.length ? '<p>Links: ' + item.links.map((l) => '<a href="' + esc(l) + '" rel="noopener noreferrer" target="_blank">' + esc(l) + '</a>').join(', ') + '</p>' : '') +
    checksHtml(item.checks, 'Automated checks') + hintHtml(item.hint, Boolean(locked)) +
    '<details><summary>Answer key and model answers (reviewers only)</summary>' + keyHtml + '</details></div>';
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
ACTS.pay = async (d) => {
  const box = document.getElementById(d.box || ('pp-' + d.number));
  const cfg = await config();
  if (!cfg.paypal && cfg.paypal_button) {
    // Cupel's PayPal payment link takes any amount: the client pays the invoice amount on PayPal's own page,
    // then reports the transaction id here; the owner checks it in PayPal and confirms it (Admin, Payments).
    const link = cfg.paypal_link || ('https://www.paypal.com/ncp/payment/' + encodeURIComponent(cfg.paypal_button.id));
    box.innerHTML = '<ol class="paysteps"><li><a class="btn sm seal" href="' + esc(link) + '" target="_blank" rel="noopener" data-paylink>Open PayPal to pay</a> (a new tab).</li><li>Enter <b>' + money(d.amount, d.currency) + '</b> exactly.</li><li>Put <b class="code">' + esc(d.number) + '</b> in the PayPal details.</li><li>Pay with PayPal or a card, then copy the transaction ID from PayPal\'s receipt into the box below.</li></ol>' +
      '<form data-form="claim" data-number="' + esc(d.number) + '" style="margin-top:10px"><label class="fld">PayPal transaction ID<input type="text" name="reference" required minlength="4" maxlength="80" placeholder="For example 8AB12345CD6789012"></label><p class="err" role="alert"></p><button class="btn sm seal" type="submit">I have paid</button></form>';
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

FORMS.claim = async (f, v) => { await api('POST', '/client/invoices/' + encodeURIComponent(f.dataset.number) + '/claim', { reference: v.reference.trim() }); notifyCupel('Payment reported for invoice ' + f.dataset.number + ' (' + v.reference.trim() + ')', S.bizName || '', null); await after('Thank you. Cupel checks the payment with PayPal and marks the invoice paid.'); };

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
const ADMIN_GROUPS = [['Cupel', [['queue', 'Queue and quality'], ['audit', 'Activity log'], ['payments', 'Payments'], ['ai', 'AI']]], ['People', [['people', 'People'], ['screening', 'Screening'], ['email', 'Email desk'], ['assessments', 'Assessments']]],
  ['Task intake', [['secure', 'Secure systems task intake'], ['intake', 'Science task intake'], ['ideas', 'Idea checks'], ['frontier', 'Frontier tasks']]], ['Work', [['tasks', 'Expert work'], ['work', 'Business work'], ['clients', 'Audits and pilots'], ['checks', 'Task Check']]]];
const ADMIN_TABS = ADMIN_GROUPS.flatMap((g) => g[1]);
VIEWS.admin = async (sub, arg) => {
  const cur = ADMIN_TABS.find((t) => t[0] === sub) ? sub : 'queue';
  const nav = '<div class="subnav groups">' + ADMIN_GROUPS.map(([g, ts]) => '<b>' + esc(g) + '</b><div>' + ts.map((t) => '<a href="#admin/' + t[0] + '" aria-current="' + (t[0] === cur) + '">' + esc(t[1]) + '</a>').join('') + '</div>').join('') + '</div>';
  const body = await ADMIN[cur](arg);
  main('<div class="wrap">' + nav + body + '</div>');
};
const ADMIN = {};
// ---------- paid tasks (2.2): passport holders claim a task, run the full check, submit a zip, follow it to review and payment ----------
const TASK_STATE = { active: ['Working on it', 'act'], changes: ['Changes asked', 'act'], submitted: ['In review', 'wait'], accepted: ['Accepted', 'ok'], rejected: ['Not accepted', 'off'],
  released: ['Released', 'off'], expired: ['Time ran out', 'off'], open: ['Open', 'info'], claimed: ['Held', 'wait'], in_review: ['In review', 'wait'], done: ['Done', 'ok'], closed: ['Closed', 'off'], draft: ['Draft', 'off'],
  requested: ['Payout requested', 'wait'], paid: ['Paid', 'ok'] };
const tStamp = (s) => { const v = TASK_STATE[s] || [s, 'off']; return '<span class="stamp ' + v[1] + '">' + esc(v[0]) + '</span>'; };
const tCls = (s) => ({ ok: 'st-ok', act: 'st-act', wait: 'st-wait', info: 'st-info' }[(TASK_STATE[s] || [])[1]] || '');
const LEVELS = [['basic', 'Basic'], ['standard', 'Standard'], ['advanced', 'Advanced'], ['expert', 'Expert']];
const levelName = (l) => (LEVELS.find((x) => x[0] === l) || [l, l])[1];
// 2.6.2: paid work is priced by the hour, $25 to $70 by level; pay is the rate times the estimated hours, to the dollar
const RATES = { basic: 2500, standard: 3500, advanced: 5000, expert: 7000 };
const usd = (c) => money(c, 'USD').replace('.00', '');
const hrsText = (m) => { const h = Math.round(Number(m || 0) / 30) / 2; return h < 1 ? Number(m) + ' minutes' : (h === 1 ? '1 hour' : h + ' hours'); };
const rateLine = (t) => t.rate_cents ? usd(t.rate_cents) + ' an hour, about ' + hrsText(t.est_minutes) : '';
const kbytes = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
const VERDICT = { met: ['ck-info', '✓', 'Met'], partly: ['ck-flag', '!', 'Partly'], not_met: ['ck-hard', '✖', 'Not met'], cannot_tell: ['ck-info', '?', 'Cannot tell from reading'] };
function timeLeft(iso) { const m = Math.round((new Date(iso) - Date.now()) / 60000); if (m <= 0) return 'time is up'; return m < 120 ? m + ' minutes left' : m < 2880 ? Math.round(m / 60) + ' hours left' : Math.round(m / 1440) + ' days left'; }
function readFileB64(file) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).replace(/^data:[^,]*,/, '')); r.onerror = () => rej(new Error('That file could not be read.')); r.readAsDataURL(file); });
}
async function download(kind, id) {
  const f = await api('GET', '/tasks/files/' + kind + '/' + id);
  const bin = atob(f.b64); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: /\.zip$/i.test(f.file_name) ? 'application/zip' : 'application/octet-stream' }));
  const a = document.createElement('a'); a.href = url; a.download = f.file_name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}
ACTS.download = async (d) => { await download(d.kind, d.id); };
const kindLabel = (t) => (t.kind === 'project' ? 'Client work' + (t.confidential ? ', confidential' : '') : t.kind === 'starter' ? 'Starter task (free)' : 'Calibration task');
function taskFacts(t) {
  return '<dl class="facts"><div><dt>Type</dt><dd>' + esc(kindLabel(t)) + '</dd></div><div><dt>Pay</dt><dd class="num">' + (t.kind === 'starter' ? 'Free: counts toward a passport' : money(t.pay_cents, 'USD')) + '</dd></div><div><dt>Field</dt><dd>' + esc(t.domain) + '</dd></div><div><dt>Level</dt><dd>' + esc(levelName(t.level)) + '</dd></div>' +
    '<div><dt>Work</dt><dd>About ' + esc(t.est_minutes) + ' minutes</dd></div><div><dt>Time allowed</dt><dd>' + esc(t.hours_allowed) + ' hours after claiming</dd></div></dl>';
}
// the task as a benchmark task is written: problem, context, requirements, examples, constraints, deliverable, criteria
function taskBrief(t, owner) {
  const total = (t.rubric || []).reduce((n, c) => n + (Number(c.weight) || 0), 0) || 1;
  const sec = (title, body) => '<div class="tb-sec"><h4>' + esc(title) + '</h4>' + body + '</div>';
  const para = (s) => '<p style="white-space:pre-wrap">' + esc(s) + '</p>';
  return '<div class="brief">' +
    sec('Problem statement', para(t.instructions)) +
    (t.context ? sec('Context', para(t.context)) : '') +
    sec('Requirements', '<ol class="reqs">' + (t.requirements || []).map((r) => '<li><span class="rid">' + esc(r.id) + '</span>' + esc(r.text) + '</li>').join('') + '</ol><p class="muted" style="font-size:14px">The full check reads every requirement before you can submit.</p>') +
    (t.examples ? sec('Examples and test cases', '<pre class="mat" tabindex="0">' + esc(t.examples) + '</pre>') : '') +
    (t.constraints ? sec('Constraints', para(t.constraints)) : '') +
    sec('What to hand in', para(t.deliverable) + ((t.required_files || []).length ? '<p class="muted" style="font-size:14.5px">One .zip file containing ' + t.required_files.map((f) => '<span class="code">' + esc(f) + '</span>').join(', ') + '. A single top folder is fine.</p>' : '')) +
    sec('How it is scored', '<table class="tbl"><thead><tr><th>Criterion</th><th class="num">Weight</th></tr></thead><tbody>' + (t.rubric || []).map((c) => '<tr><td>' + esc(c.criterion) + '</td><td class="num">' + Math.round((Number(c.weight) || 0) * 100 / total) + '%</td></tr>').join('') + '</tbody></table><p class="muted" style="font-size:14px">' + (t.kind === 'starter' ? 'Starter work is reviewed automatically against every requirement and scored from 1 to 5 within a few minutes of handing in; a second, stronger reading decides when the first is unsure or would send it back.' : t.kind === 'practice' && !t.project_id ? 'Reviewed automatically against every requirement and Cupel\'s hidden solution when you hand it in, and scored from 1 to 5; a strong reading decides and a second AI service checks it (if they disagree, Cupel decides).' : 'Cupel reviews every submission and scores accepted work from 1 to 5.') + '</p>') +
    (owner && t.reviewer_notes ? sec('Your private notes (workers never see these)', para(t.reviewer_notes)) : '') + '</div>';
}
function verdictList(list, label) {
  return (list || []).map((c) => { const v = VERDICT[c.verdict] || VERDICT.cannot_tell; return '<li class="' + v[0] + '"><span aria-hidden="true">' + v[1] + '</span> <span><b>' + esc(v[2]) + ':</b> ' + esc(label(c.id)) + (c.note ? '. <i style="color:var(--muted);font-style:normal">' + esc(c.note) + '</i>' : '') + '</span></li>'; }).join('');
}
// the automatic reading (Anthropic): requirements first, then criteria and issues; the owner also sees the suggested score and notes
function readingHtml(a, task, owner, title) {
  if (!a) return '';
  const req = Object.fromEntries((task.requirements || []).map((r) => [r.id, r.id + ' ' + r.text]));
  const rub = Object.fromEntries((task.rubric || []).map((c) => [c.id, c.criterion]));
  return '<div class="checks"><h4>' + esc(title || 'Automatic reading') + (owner && a.suggested_score ? ', suggests ' + esc(a.suggested_score) + ' of 5 (' + esc(a.confidence || '') + ' confidence)' : '') + '</h4><p>' + esc(a.summary || '') + '</p>' +
    ((a.requirements || []).length ? '<p style="margin:8px 0 2px;font-weight:620">Requirements</p><ul>' + verdictList(a.requirements, (id) => req[id] || id) + '</ul>' : '') +
    ((a.criteria || []).length ? '<p style="margin:8px 0 2px;font-weight:620">Scoring criteria</p><ul>' + verdictList(a.criteria, (id) => rub[id] || id) + '</ul>' : '') +
    ((a.issues || []).length ? '<p style="margin:8px 0 2px;font-weight:620">To fix</p><ul>' + a.issues.map((x) => '<li class="ck-flag"><span aria-hidden="true">!</span> ' + esc(x) + '</li>').join('') + '</ul>' : '') +
    (owner && a.reviewer_notes ? '<p class="muted" style="font-size:14px"><b>For you:</b> ' + esc(a.reviewer_notes) + '</p>' : '') +
    (a.provider ? '<p class="muted" style="font-size:13px">Read by ' + esc(provName(a.provider)) + (owner && a.model ? ' (' + esc(a.model) + ')' : '') + (owner && a.backup_for ? ', standing in for ' + esc(provName(a.backup_for)) + (a.backup_reason ? ': ' + esc(a.backup_reason) : '') : '') + '.</p>' : '') +
    (owner && a.second_opinion ? secondOpinionHtml(a.second_opinion) : '') +
    '<p class="muted" style="font-size:13px">' + (owner ? 'A machine reading: it cannot run code. You decide.' : task && task.kind === 'starter' ? 'An automatic reading of every requirement. It cannot run your code. On a starter task it decides when you hand in; when it is unsure or would send the work back, a second, stronger reading decides.' : task && task.kind === 'practice' && !task.project_id ? 'An automatic reading of every requirement. It cannot run your code. On a calibration task a strong reading decides when you hand in, and a second AI service checks the decision; if they disagree, Cupel decides.' : 'An automatic reading to help you catch gaps. It cannot run your code, and it does not decide: Cupel reviews client work by hand.') + '</p></div>';
}
const provName = (p) => (p === 'deepseek' ? 'DeepSeek' : 'Claude');
const toolsLine = (x) => (!x ? '' : x.ai_used ? '<div class="notice"><b>AI tools declared:</b> ' + esc(x.tools || '') + '</div>' : '<p class="muted" style="font-size:14px">Declared: no AI tools.</p>');
function secondOpinionHtml(so) {
  if (so.error) return '<p class="muted" style="font-size:13.5px"><b>Second opinion (' + esc(provName(so.provider)) + '):</b> failed (' + esc(so.error) + '), so the first decision stood.</p>';
  return '<div class="notice' + (so.agrees ? '' : ' urgent') + '" style="margin-top:8px"><b>Second opinion (' + esc(provName(so.provider)) + '):</b> ' + (so.agrees ? 'agrees' : '<b>disagrees</b>, so this is yours to decide') +
    '. It reads ' + esc(so.decision) + (so.suggested_score ? ', ' + esc(so.suggested_score) + ' of 5' : '') + (so.gaps && so.gaps.length ? ' (gaps: ' + esc(so.gaps.join(', ')) + ')' : '') + '. ' + esc(so.summary || '') + '</div>';
}
function storedReading(s, task, owner) {
  if (!s) return '';
  if (s.ai_status === 'done') return readingHtml(s.ai, task, owner, 'Automatic reading at submission') + (owner ? '<p><button class="linkish" data-act="firstLook" data-id="' + esc(s.submission_id || s.id) + '" data-again="1">Run the reading again</button></p>' : '');
  if (s.ai_status === 'off') return '<div class="checks"><h4>Automatic reading</h4><p class="muted">' + (owner ? 'None was made when this was handed in (the automatic reading was not switched on then). <button class="linkish" data-act="firstLook" data-id="' + esc(s.submission_id || s.id) + '" data-again="1">Run it now</button> (needs ANTHROPIC_API_KEY in Netlify)' : 'Not switched on. Cupel reviews your work directly.') + '</p></div>';
  return '<div class="checks"><h4>Automatic reading</h4><p class="muted">Not available for this version. ' + (owner ? '<button class="linkish" data-act="firstLook" data-id="' + esc(s.submission_id || s.id) + '" data-again="1">Run it now</button>' : 'Cupel reviews it directly.') + '</p></div>';
}
function overridesHtml(ov, task) {
  const keys = Object.keys(ov || {}); if (!keys.length) return '';
  const req = Object.fromEntries((task.requirements || []).map((r) => [r.id, r.text]));
  return '<div class="notice"><b>The worker says these requirements are met, although the reading said not met:</b><ul style="margin:6px 0 0">' + keys.map((k) => '<li><b>' + esc(k) + '</b> ' + esc(req[k] || '') + '<br><span class="muted">"' + esc(ov[k]) + '"</span></li>').join('') + '</ul></div>';
}
function claimTimeline(c) {
  const sub = (c.submissions || [])[0]; const steps = ['Claimed', 'Full check', 'Submitted', 'In review', c.status === 'rejected' ? 'Not accepted' : 'Accepted', c.task && c.task.kind === 'starter' ? 'Counts to passport' : 'Paid'];
  let at = 1;
  if (c.status === 'submitted') at = 3; else if (c.status === 'accepted') at = (c.earning && c.earning.payout_status === 'paid') || (c.task && c.task.kind === 'starter') ? 6 : 5; else if (c.status === 'rejected') at = 5; else if (c.status === 'changes') at = 1;
  return '<ol class="pfbar">' + steps.map((x, i) => '<li class="' + (i < at ? 'done' : i === at ? 'cur' : '') + '"><span>' + (i + 1) + '</span>' + esc(x) + '</li>').join('') + '</ol>';
}
S.pre = S.pre || {};
// starter tasks whose files are all text can be typed or pasted in the page instead of zipped
const TEXT_FILE_RE = /\.(md|txt|py|csv|tsv|json|sql|js|ts|r|ya?ml)$/i;
function canType(t) { const req = (t && t.required_files) || []; return t && t.kind === 'starter' && req.length > 0 && req.length <= 6 && req.every((n) => TEXT_FILE_RE.test(n)); }
// a plain (stored) zip built in the browser, with a fixed date so the same text always gives the same bytes
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function makeZip(files) {
  const enc = new TextEncoder(); const local = []; const central = []; let off = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1; const dosTime = 0;
  for (const f of files) {
    const name = enc.encode(f.name); const data = enc.encode(f.text); const crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true); h.setUint16(10, dosTime, true); h.setUint16(12, dosDate, true);
    h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    local.push(new Uint8Array(h.buffer), name, data);
    const d = new DataView(new ArrayBuffer(46));
    d.setUint32(0, 0x02014b50, true); d.setUint16(4, 20, true); d.setUint16(6, 20, true); d.setUint16(8, 0x0800, true); d.setUint16(10, 0, true); d.setUint16(12, dosTime, true); d.setUint16(14, dosDate, true);
    d.setUint32(16, crc, true); d.setUint32(20, data.length, true); d.setUint32(24, data.length, true); d.setUint16(28, name.length, true); d.setUint32(42, off, true);
    central.push(new Uint8Array(d.buffer), name);
    off += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((n, a) => n + a.length, 0);
  const e = new DataView(new ArrayBuffer(22)); e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, cdSize, true); e.setUint32(16, off, true);
  const parts = [...local, ...central, new Uint8Array(e.buffer)]; const out = new Uint8Array(parts.reduce((n, a) => n + a.length, 0)); let p = 0;
  for (const a of parts) { out.set(a, p); p += a.length; }
  return out;
}
function bytesB64(b) { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); }
// what is being handed in, from the zip or from the typed files; sig says whether it changed since the check
async function handIn(f) {
  if (f.querySelector('input[name="mode"]') && f.querySelector('input[name="mode"]').value === 'text') {
    const files = [...f.querySelectorAll('textarea[name^="tf:"]')].map((t) => ({ name: t.name.slice(3), text: t.value }));
    const empty = files.find((x) => !x.text.trim()); if (empty) throw new Error('Write ' + empty.name + ' first, or upload a .zip instead.');
    const sig = 'text:' + crc32(new TextEncoder().encode(files.map((x) => x.name + '\u0000' + x.text).join('\u0001'))) + ':' + files.reduce((n, x) => n + x.text.length, 0);
    const bytes = makeZip(files);
    if (bytes.length > 4 * 1048576) throw new Error('The files come to ' + kbytes(bytes.length) + '. The limit is 4 MB.');
    return { name: 'answer.zip', size: bytes.length, sig, b64: () => bytesB64(bytes) };
  }
  const file = f.querySelector('input[type=file][name="zip"]').files[0]; if (!file) throw new Error('Choose your zip file first.');
  if (file.size > 4 * 1048576) throw new Error('The zip is ' + kbytes(file.size) + '. The limit is 4 MB: leave out data you were given, virtual environments and build folders.');
  return { name: file.name, size: file.size, sig: 'zip:' + file.name + ':' + file.size + ':' + file.lastModified, b64: () => readFileB64(file) };
}
function lockSubmit(f, locked) {
  const btn = f.querySelector('[data-submit]'); if (!btn) return;
  btn.toggleAttribute('data-locked', locked); btn.disabled = locked; btn.title = locked ? 'Run the full check first' : '';
  const hint = f.querySelector('[data-hint]'); if (hint) hint.hidden = !locked;
}
function claimSlip(c) {
  const t = c.task; const sub = (c.submissions || [])[0]; const live = c.status === 'active' || c.status === 'changes';
  const head = '<div class="slip-h"><div><h3>' + esc(t.title) + ' <span class="muted code" style="font-size:14px">' + esc(t.code) + '</span></h3><p>' + (t.kind === 'starter' ? 'Starter task, free' : money(c.pay_cents, 'USD')) + '. ' + (c.ai_help ? 'AI tools allowed, declared at hand-in' : 'No AI tools') + '. Claimed ' + fmtTime(c.claimed_at) + (live ? '. Due ' + fmtTime(c.due_at) + ' (' + timeLeft(c.due_at) + ')' : '') + '</p></div>' + tStamp(c.status) + '</div>';
  let body = claimTimeline(c);
  const typed = canType(t);
  if (live) {
    const last = c.revision_round && c.revision_note ? '<div class="notice" style="margin-bottom:12px"><b>Revision ' + esc(c.revision_round) + ' of 2, asked by the client:</b> <span style="white-space:pre-wrap">' + esc(c.revision_note) + '</span><br>Your pay stays held until the client accepts; if the revision is not handed in on time, the task goes back to the pool and the pay is cancelled.</div>'
      : sub && sub.review ? '<div class="notice" style="margin-bottom:12px"><b>Feedback on version ' + esc(sub.version) + ':</b> <span style="white-space:pre-wrap">' + esc(sub.review.feedback) + '</span></div>' : '';
    body += last + '<details' + (sub ? '' : ' open') + '><summary>The task</summary>' + taskFacts(t) + taskBrief(t, false) + '</details>' +
      (t.starter ? '<p><button class="btn sm" data-act="download" data-kind="starter" data-id="' + esc(t.id) + '">Download ' + esc(t.starter.name) + '</button> <span class="muted" style="font-size:14px">' + kbytes(t.starter.size) + ', the input for this task</span></p>' : '') +
      '<form data-form="submitTask" data-id="' + esc(c.id) + '"><h3>' + (sub ? 'Hand in the new version' : 'Hand in your work') + '</h3>' +
      '<ol class="howto"><li>' + (typed ? 'Type or paste each file the task asks for in the boxes below (or upload them all in one .zip, up to 4 MB).' : 'Put everything in one .zip file (up to 4 MB).') + '</li><li>Run the full check: the file checks, then an automatic reading of every requirement. You can run it up to ' + (t.kind === 'starter' ? 3 : 10) + ' times on this task.</li><li>Fix anything marked not met, or explain why it is met. Then submit.</li></ol>' +
      (typed ? '<div class="seg" role="group" aria-label="How to hand in your work"><button type="button" data-handin="text" aria-pressed="true">Type or paste the files</button><button type="button" data-handin="zip" aria-pressed="false">Upload a .zip</button></div>' +
        '<input type="hidden" name="mode" value="text"><div data-mode="text">' + t.required_files.map((n) => { const prose = /\.(md|txt)$/i.test(n); return '<label class="fld"><span class="code">' + esc(n) + '</span><textarea name="tf:' + esc(n) + '" rows="' + (prose ? 9 : 14) + '" maxlength="200000" spellcheck="' + prose + '"' + (prose ? '' : ' class="mono"') + ' required placeholder="' + (prose ? 'Write ' + esc(n) + ' here' : 'Paste the code of ' + esc(n) + ' here') + '"></textarea></label>'; }).join('') + '</div>' : '') +
      '<div data-mode="zip"' + (typed ? ' hidden' : '') + '><label class="fld">Your .zip file<input type="file" name="zip" accept=".zip,application/zip"' + (typed ? '' : ' required') + '></label></div>' +
      '<div id="tchecks-' + esc(c.id) + '"></div>' +
      '<label class="fld">Note for the reviewer<textarea name="note" maxlength="2000" placeholder="What you did, and anything you could not finish"></textarea></label>' +
      toolsDeclaration(c) +
      '<p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit" value="check">Run the full check</button><button class="btn seal" type="submit" value="submit" data-submit disabled data-locked title="Run the full check first" data-confirm="Submit this work for review? You confirm that you followed the AI-use policy and that your declaration of tools is complete.">Submit for review</button>' +
      '<button class="btn quiet" type="button" data-act="releaseTask" data-id="' + esc(c.id) + '" data-confirm="Release this task? It goes back to the pool and someone else can take it.">Release the task</button><span class="muted" style="font-size:13.5px">Full checks used: ' + esc(c.checks_used || 0) + ' of ' + (t.kind === 'starter' ? 3 : 10) + '</span></div>' +
      '<p class="muted subhint" data-hint>Submit for review unlocks once the full check of this exact work passes the file checks.</p></form>';
  } else {
    if (sub) body += '<section><p>Version ' + esc(sub.version) + ', ' + esc(sub.file_name) + ' (' + kbytes(sub.size_bytes) + '), submitted ' + fmtTime(sub.submitted_at) + '.</p>' + checksHtml(sub.checks, 'File checks') + storedReading(sub, t, false) + overridesHtml(sub.overrides, t) +
      (sub.review ? '<div class="notice"><b>' + (sub.review.decision === 'accepted' ? 'Accepted, score ' + esc(sub.review.score) + ' of 5' : sub.review.decision === 'rejected' ? 'Not accepted' : 'Changes asked') + ':</b> <span style="white-space:pre-wrap">' + esc(sub.review.feedback) + '</span></div>' : c.status === 'submitted' ? '<p class="muted">Cupel is reviewing it. You will see the decision and feedback here.</p>' : '') + '</section>';
    if (c.end_note) body += '<p class="muted">' + esc(c.end_note) + '.</p>';
    if (c.earning) body += '<p>' + (c.earning.status === 'held' ? money(c.earning.amount_cents, 'USD') + ' held until the client accepts' + (c.earning.held_until ? ' (by ' + fmtDate(c.earning.held_until) + ' at the latest)' : '') + '.' : c.earning.status === 'cancelled' ? 'Pay cancelled: the revision was not handed in on time.' : c.earning.payout_status === 'paid' ? 'Paid ' + fmtDate(c.earning.paid_at) + '.' : c.earning.payout_status === 'requested' ? 'In your requested payout.' : money(c.earning.amount_cents, 'USD') + ' added to your balance.') + '</p>';
  }
  return '<div class="slip ' + tCls(c.status) + '">' + head + body + '</div>';
}
// 2.8: the declaration at hand-in. AI tools are allowed (and named) on paid calibration tasks and on client work whose business allows AI
// help; starter tasks and client work without it are done without AI tools.
function toolsDeclaration(c) {
  const t = c.task || {}; const pol = '<a href="/ai-policy" target="_blank" rel="noopener">AI-use policy</a>';
  if (!c.ai_help) {
    return '<p class="muted" style="font-size:14px;margin:6px 0 0" data-tools="none"><b>Done without AI tools.</b> ' + (t.kind === 'starter' ? 'Starter tasks count towards a passport, which shows your own skill.' : 'The business has not allowed AI help on this work.') +
      ' Submitting confirms that no AI chatbot, assistant, agent or autocomplete wrote, rewrote, solved or checked any part of it (' + pol + ').</p>';
  }
  return '<fieldset class="tools" data-tools="allowed"><legend>AI tools (allowed on this task, declared)</legend>' +
    '<label class="check"><input type="radio" name="ai_used" value="no" checked> I did not use AI tools</label>' +
    '<label class="check"><input type="radio" name="ai_used" value="yes"> I used AI tools</label>' +
    '<div data-tools-yes hidden><label class="fld">Which tools, and for what<input type="text" name="tools" maxlength="500" placeholder="For example: Claude Code to draft the parser; ChatGPT to suggest test cases"></label>' +
    '<label class="check"><input type="checkbox" name="ai_checked"> I checked every part of the result, ran the code and tests myself, and put the work in my own words.</label></div>' +
    '<p class="muted" style="font-size:13.5px;margin:4px 0 0">' + (c.client_work ? 'The business sees your declaration with the delivery. ' : '') + 'Use only tools that do not train on what you paste. ' + pol + '</p></fieldset>';
}
document.addEventListener('change', (e) => {
  if (e.target.name !== 'ai_used') return;
  const box = e.target.closest('form').querySelector('[data-tools-yes]'); if (box) box.hidden = e.target.value !== 'yes';
});
function termsHtml() {
  return '<div class="slip st-info"><div class="slip-h"><div><h3>Expert work terms</h3><p>Read these once before your first task. They set the standard every piece of work is held to.</p></div></div>' +
    CupelKit.TASK_TERMS.map((x) => '<h3 style="margin-top:12px">' + esc(x[0]) + '</h3><p>' + esc(x[1]) + '</p>').join('') +
    '<p>Read the full <a href="/ai-policy" target="_blank" rel="noopener">AI-use policy</a>: what you may use, how Cupel checks, and what happens if the rule is broken.</p>' +
    '<form data-form="taskTerms"><label class="check"><input type="checkbox" name="agree" required> I accept the expert work terms.</label><p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit">Accept and continue</button></div></form></div>';
}
// starter tasks: free, open to everyone signed in, and three accepted ones in a field earn a passport in it
function starterSection(pool, starters, holding) {
  const prog = (pool.starter || []).map((x) => {
    const pctDone = Math.min(100, Math.round(100 * (x.qualifying || 0) / (x.needed || 3)));
    return '<div class="sprog"><div class="sprog-h"><b>' + esc(x.domain) + '</b>' + (x.passport ? '<span>Passport ' + verifyLink(x.passport) + ' earned</span>' : '<span>' + esc(x.qualifying || 0) + ' of ' + esc(x.needed) + ' accepted' + (x.avg_score ? ', average ' + esc(x.avg_score) : '') + '</span>') + '</div>' +
      '<div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="' + esc(x.needed) + '" aria-valuenow="' + esc(x.qualifying || 0) + '"><span style="width:' + (x.passport ? 100 : pctDone) + '%"></span></div>' +
      (!x.passport && x.open_tasks != null && Number(x.open_tasks) < Number(x.needed || 3) ? '<p class="muted small" style="margin:4px 0 0">' + esc(x.open_tasks) + ' starter task' + (Number(x.open_tasks) === 1 ? '' : 's') + ' open in this field so far; more are being added. <a href="#expert">An assessment</a> is the other way to a passport.</p>' : '') + '</div>';
  }).join('');
  const rule = (pool.starter || [])[0] || { needed: 3, min_avg: 4, min_score: 3 };
  const scard = (t) => {
    const mine = t.mine; const can = !mine && !holding && pool.terms_accepted;
    return '<div class="slip ' + (mine === 'accepted' ? 'st-ok' : 'st-info') + ' taskcard starter"><div class="slip-h"><div><p class="muted code" style="margin:0;font-size:13px"><span class="tag">Starter, free</span> ' + esc(t.code) + ' · ' + esc(t.domain) + ' · about ' + esc(t.est_minutes) + ' minutes</p><h3>' + esc(t.title) + '</h3><p>' + esc(t.summary) + '</p></div>' +
      (mine ? tStamp(mine === 'accepted' ? 'accepted' : mine === 'submitted' ? 'submitted' : 'active') : '<div class="pay">Free<small>' + esc(t.done_count || 0) + ' done so far</small></div>') + '</div>' +
      '<details><summary>Read the full task</summary>' + taskBrief(t, false) + '</details>' +
      '<div class="actions">' + (can ? '<button class="btn seal" data-act="claimTask" data-id="' + esc(t.id) + '" data-confirm="Start this starter task? You have ' + esc(t.hours_allowed) + ' hours to hand it in.">Start this task</button>' : mine ? '' : '<span class="muted" style="font-size:14px">' + (!pool.terms_accepted ? 'Accept the terms above first' : 'Finish or release your current task first') + '</span>') + '</div></div>';
  };
  const byField = {}; starters.forEach((t) => { (byField[t.domain] = byField[t.domain] || []).push(t); });
  return '<h2>Starter tasks: learn the standard, earn a passport</h2><div class="slip st-info"><p style="margin-top:0">Free tasks anyone can take, written to the same standard as paid work and reviewed automatically against every requirement, so you get your result and feedback within a few minutes of handing in (a second, stronger reading decides when the first is unsure). Complete <b>' + esc(rule.needed) + ' in one field</b>, each accepted with a score of at least ' + esc(rule.min_score) + ' and an average of at least ' + esc(rule.min_avg) + ', and Cupel issues you a passport in that field. Paid tasks in the field then open to you.</p>' + prog + '</div>' +
    Object.keys(byField).map((f) => '<h3 class="fieldh">' + esc(f) + '</h3>' + byField[f].map(scard).join('')).join('');
}
function tasksHero(pool) {
  const pays = pool.tasks.filter((t) => t.kind !== 'starter').map((t) => t.pay_cents); const lo = pays.length ? Math.min(...pays) : 100; const hi = pays.length ? Math.max(...pays) : 6000;
  const fields = [...new Set(pool.tasks.filter((t) => t.kind !== 'starter').map((t) => t.domain))];
  return '<div class="hero"><div><p class="eyebrow">Cupel expert work</p><h1>Expert work, held to a written standard.</h1>' +
    '<p>Every task is specified the way an AI benchmark task is: a problem statement, numbered requirements, test cases and weighted criteria. Paid tasks go to passport holders; free starter tasks are open to everyone and lead to a passport. Every requirement is checked before submission, every submission is reviewed and scored by Cupel, and accepted work is paid and recorded on your passport, where clients can verify it.</p></div>' +
    '<dl class="facts hero-facts"><div><dt>Open paid tasks</dt><dd class="num">' + pool.tasks.filter((t) => t.kind !== 'starter').length + '</dd></div><div><dt>Free starter tasks</dt><dd class="num">' + pool.tasks.filter((t) => t.kind === 'starter').length + '</dd></div><div><dt>Pay</dt><dd class="num">$25 to $70 an hour<small style="display:block;font-size:13px;font-weight:500;color:var(--muted)">' + (pays.length ? (lo === hi ? usd(lo) : usd(lo) + ' to ' + usd(hi)) + ' a task now open' : 'by level, shown on every task') + '</small></dd></div>' +
    '<div><dt>Fields</dt><dd>' + (fields.length ? fields.map(esc).join(', ') : 'More opening soon') + '</dd></div><div><dt>Accepted so far</dt><dd class="num">' + esc(pool.done || 0) + '</dd></div></dl>' +
    '<ol class="howsteps"><li><b>Claim</b>Take one task. It is yours alone until you hand it in.</li><li><b>Build to the spec</b>Meet every requirement and test case. Hand in one zip.</li><li><b>Full check</b>Every requirement is checked before you can submit.</li><li><b>Review and record</b>Scored from 1 to 5, automatically within a minute for starter and calibration work (by Cupel when the reading is unsure, and always for client work); accepted work is paid and added to your passport.</li></ol></div>';
}
VIEWS.tasks = async () => {
  const [pool, mine, pay] = await Promise.all([api('GET', '/tasks'), api('GET', '/tasks/mine'), api('GET', '/me/payout').catch(() => null)]);
  S.tasksMine = mine; S.payout = pay || null;
  const lead = isLead(S.me); const hasPassport = lead || (pool.passport_domains || []).length > 0; const s = mine.summary || {};
  const liveClaims = mine.claims.filter((c) => ['active', 'changes', 'submitted'].includes(c.status));
  const holding = mine.claims.some((c) => c.status === 'active' || c.status === 'changes');
  const starters = pool.tasks.filter((t) => t.kind === 'starter'); const paidTasks = pool.tasks.filter((t) => t.kind !== 'starter');
  const lock = lead ? '<div class="notice" style="margin-bottom:16px"><b>You are the Lead of Cupel.</b> Every task is open to you in full, with no passport needed. Claiming one starts its clock and holds it from other people, so release it if you only meant to look.</div>'
    : !hasPassport ? '<div class="notice" style="margin-bottom:16px"><b>Paid expert work is for passport holders.</b> Two ways to get one: complete ' + esc(((pool.starter || [])[0] || {}).needed || 3) + ' free starter tasks in a field (below), or <a href="#expert">pass an assessment</a>. You can read the paid tasks further down.</div>' : '';
  const stats = hasPassport || mine.claims.length ? '<h2>Your record</h2><dl class="facts"><div><dt>Accepted</dt><dd class="num">' + esc(s.accepted || 0) + '</dd></div><div><dt>Average score</dt><dd class="num">' + (s.avg_score ? esc(s.avg_score) + ' of 5' : 'No score yet') + '</dd></div>' +
    '<div><dt>Balance</dt><dd class="num">' + money(s.available_cents || 0, 'USD') + '</dd></div>' + (s.held_cents ? '<div><dt>Held until clients accept</dt><dd class="num">' + money(s.held_cents, 'USD') + '</dd></div>' : '') + '<div><dt>Earned in total</dt><dd class="num">' + money(s.earned_cents || 0, 'USD') + '</dd></div></dl>' : '';
  const terms = (hasPassport || starters.length) && !pool.terms_accepted ? termsHtml() : '';
  const yours = liveClaims.length ? '<h2>Your task</h2>' + liveClaims.map(claimSlip).join('') : '';
  const card = (t) => {
    const can = t.eligible && t.bookable && !holding && pool.terms_accepted && Boolean(S.payout);
    const why = !t.eligible ? 'Needs a passport in ' + esc(t.domain) + ': complete the starter tasks in it, or pass an assessment' : !pool.terms_accepted ? 'Accept the terms above first' : !S.payout ? '<a href="#tasks" data-act="toPayout">Add how you want to be paid</a> first' : holding ? 'Finish or release your current task first' : !t.bookable ? 'Fully booked this month' : '';
    return '<div class="slip ' + (t.kind === 'project' ? 'st-act' : 'st-info') + ' taskcard"><div class="slip-h"><div><p class="muted code" style="margin:0;font-size:13px">' + (t.kind === 'project' ? '<span class="tag">' + esc(kindLabel(t)) + '</span> ' : '') + esc(t.code) + ' · ' + esc(t.domain) + ' · ' + esc(levelName(t.level)) + '</p><h3>' + esc(t.title) + '</h3><p>' + esc(t.summary) + '</p></div><div class="pay">' + money(t.pay_cents, 'USD') + '<small>' + (t.rate_cents ? esc(rateLine(t)) + ', ' : '') + 'if accepted</small></div></div>' + taskFacts(t) +
      (t.eligible && t.instructions ? '<details><summary>Read the full task</summary>' + taskBrief(t, false) + '</details>' : '') +
      (can && t.confidential ? '<form data-form="claimConfidential" data-id="' + esc(t.id) + '"><label class="check"><input type="checkbox" name="ack" required> This is confidential client work. I will not share, publish or reuse the task, its files or my work, and I accept that Cupel may ask me to sign a confidentiality agreement.</label><p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit" data-confirm="Claim this task? You have ' + esc(t.hours_allowed) + ' hours to hand it in; nobody else can take it meanwhile.">Claim this task</button></div></form>'
        : '<div class="actions">' + (can ? '<button class="btn seal" data-act="claimTask" data-id="' + esc(t.id) + '" data-confirm="Claim this task? You have ' + esc(t.hours_allowed) + ' hours to hand it in; nobody else can take it meanwhile.">Claim this task</button>' : '<span class="muted" style="font-size:14px">' + why + '</span>') + '</div>') + '</div>';
  };
  const poolHtml = '<h2>Paid work</h2>' + (pool.fully_booked ? '<div class="notice" style="margin-bottom:12px">This month\'s calibration tasks are fully booked. New ones open on the 1st; client work is not affected.</div>' : '') +
    (paidTasks.length ? paidTasks.map(card).join('') : empty('No open paid tasks right now. ' + (pool.in_progress ? pool.in_progress + ' task(s) are being worked on. ' : '') + 'New tasks are added every week.'));
  const starterHtml = starters.length || (pool.starter || []).some((x) => x.accepted) ? starterSection(pool, starters, holding) : '';
  const ended = mine.claims.filter((c) => !['active', 'changes', 'submitted'].includes(c.status));
  const history = ended.length ? '<h2>Your earlier tasks</h2>' + ended.map(claimSlip).join('') : '';
  const waiting = (mine.payouts || []).find((p) => p.status === 'requested');
  const payout = (s.earned_cents || (mine.payouts || []).length) ? '<h2>Payouts</h2>' +
    (waiting ? '<div class="notice">You asked for ' + money(waiting.amount_cents, 'USD') + ' by ' + (waiting.method === 'mpesa' ? 'M-PESA to ' : 'PayPal to ') + esc(waiting.destination) + ' on ' + fmtDate(waiting.requested_at) + '. Cupel pays within 7 days.</div>'
      : (s.available_cents >= mine.min_payout_cents ? (S.payout ? '<form data-form="taskPayout" class="inline"><label class="fld" style="flex:0 0 260px">Pay me by<select name="method">' +
          ['paypal', 'mpesa'].filter((m) => S.payout[m]).sort((a) => (a === S.payout.preferred ? -1 : 1)).map((m) => opt(m, payLabel(m, S.payout[m]))).join('') + '</select></label><button class="btn seal" type="submit" data-confirm="Ask for a payout of ' + money(s.available_cents, 'USD') + '?">Ask for ' + money(s.available_cents, 'USD') + '</button><p class="err" role="alert" style="flex-basis:100%"></p></form>'
        : '<p class="muted">Add how you want to be paid (above) to ask for a payout.</p>')
        : '<p class="muted">You can ask for a payout once your balance reaches ' + money(mine.min_payout_cents, 'USD') + '.</p>')) +
    ((mine.payouts || []).length ? '<div class="tblwrap"><table class="tbl"><thead><tr><th>Amount</th><th>To</th><th>Status</th><th>Requested</th><th>Transaction</th></tr></thead><tbody>' + mine.payouts.map((p) => '<tr><td class="num">' + money(p.amount_cents, 'USD') + '</td><td>' + esc(p.method === 'mpesa' ? 'M-PESA ' : 'PayPal ') + esc(p.destination) + '</td><td>' + tStamp(p.status === 'rejected' ? 'rejected' : p.status) + (p.status === 'rejected' && p.note ? '<div class="muted" style="font-size:13px">' + esc(p.note) + '</div>' : '') + '</td><td>' + fmtDate(p.requested_at) + '</td><td class="code">' + esc(p.reference || '') + '</td></tr>').join('') + '</tbody></table></div>' : '') : '';
  const payDetails = hasPassport || s.earned_cents ? payoutDetailsHtml(S.payout) : '';
  const payFirst = hasPassport && !S.payout && !lead;   // 2.8: before the first paid task, the details come first
  main('<div class="wrap">' + tasksHero(pool) + lock + terms + (payFirst ? payDetails : '') + yours + (hasPassport ? stats + poolHtml + starterHtml : starterHtml + stats + poolHtml) + history + (payFirst ? '' : payDetails) + payout + '</div>');
  restoreTaskDrafts();
};
FORMS.taskTerms = async () => { await api('POST', '/tasks/terms', { version: CupelKit.TASK_TERMS_VERSION }); await after('Terms accepted. You can claim a task.'); };
// 2.8: how the expert wants to be paid: a PayPal link or email and/or an M-PESA number, one as the default. Needed before paid work.
const payLabel = (m, x) => (m === 'mpesa' ? 'M-PESA ' + String(x).replace(/^(0\d{3})\d{3}(\d{3})$/, '$1 ••• $2') : 'PayPal ' + String(x).replace(/^https:\/\//, ''));
function payoutDetailsHtml(p) {
  const form = '<form data-form="payoutDetails"><div class="grid"><label class="fld">PayPal link or email<input type="text" name="paypal" maxlength="120" value="' + esc((p && p.paypal) || '') + '" placeholder="paypal.me/yourname or you@example.com" autocomplete="off"><small>Your paypal.me link, or the email address of your PayPal account.</small></label>' +
    '<label class="fld">M-PESA number (Kenya)<input type="tel" name="mpesa" maxlength="20" value="' + esc((p && p.mpesa) || '') + '" placeholder="0712 345 678" autocomplete="off"></label></div>' +
    '<p style="margin:6px 0 2px;font-weight:620">Pay me by default with</p><label class="check"><input type="radio" name="preferred" value="paypal"' + (!p || p.preferred === 'paypal' ? ' checked' : '') + '> PayPal</label> <label class="check"><input type="radio" name="preferred" value="mpesa"' + (p && p.preferred === 'mpesa' ? ' checked' : '') + '> M-PESA</label>' +
    '<p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit">Save</button></div></form>';
  if (!p) return '<div class="slip st-act" id="payout-details"><div class="slip-h"><div><h3>How you get paid</h3><p><b>Add this before your first paid task.</b> Paste your PayPal link or email, or your M-PESA number. Cupel pays accepted work there when you ask for a payout, within 7 days, and shows you the transaction code. Only you and Cupel see these details.</p></div></div>' + form + '</div>';
  return '<div class="slip st-ok" id="payout-details"><div class="slip-h"><div><h3>How you get paid</h3><p>' + ['paypal', 'mpesa'].filter((m) => p[m]).map((m) => esc(payLabel(m, p[m])) + (m === p.preferred ? ' <b>(default)</b>' : '')).join(' · ') +
    '. Updated ' + fmtDate(p.updated_at) + '.</p></div></div><details><summary>Change</summary>' + form + '</details></div>';
}
FORMS.payoutDetails = async (f, v) => {
  if (!String(v.paypal || '').trim() && !String(v.mpesa || '').trim()) throw new Error('Paste your PayPal link or email, or your M-PESA number.');
  const pref = v.preferred === 'mpesa' && String(v.mpesa || '').trim() ? 'mpesa' : String(v.paypal || '').trim() ? (v.preferred || 'paypal') : 'mpesa';
  await api('PUT', '/me/payout', { paypal: String(v.paypal || '').trim() || null, mpesa: String(v.mpesa || '').trim() || null, preferred: pref });
  await after('Saved. This is where Cupel sends your pay.');
};
ACTS.toPayout = async () => { const el = document.getElementById('payout-details'); if (el) { el.scrollIntoView({ block: 'start' }); const i = el.querySelector('input[name=paypal]'); if (i) i.focus(); } };
ACTS.claimTask = async (d) => { await api('POST', '/tasks/' + d.id + '/claim'); await after('Task claimed. The clock has started.'); };
FORMS.claimConfidential = async (f, v) => { if (v.ack !== 'on') throw new Error('Confirm confidentiality to claim this task.'); await api('POST', '/tasks/' + f.dataset.id + '/claim', { confidential_ack: true }); await after('Task claimed. Keep it confidential. The clock has started.'); };
ACTS.releaseTask = async (d) => { await api('POST', '/tasks/claims/' + d.id + '/release'); await after('Task released.'); };
// "Run the full check" then "Submit": the submit button appears only once this exact file has been checked
function workChanged(f) {
  delete S.pre[f.dataset.id]; lockSubmit(f, true);
  const box = document.getElementById('tchecks-' + f.dataset.id); if (box) box.innerHTML = '';
}
document.addEventListener('change', (e) => {
  const f = e.target.closest('form[data-form="submitTask"]'); if (!f || e.target.type !== 'file') return;
  workChanged(f);
});
document.addEventListener('input', (e) => {
  const f = e.target.closest('form[data-form="submitTask"]'); if (!f || !e.target.name || !e.target.name.startsWith('tf:')) return;
  if (S.pre[f.dataset.id]) workChanged(f);
  const d = {}; for (const t of f.querySelectorAll('textarea[name^="tf:"]')) d[t.name] = t.value;
  store.set('cupel.taskdraft.' + f.dataset.id, d);
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-handin]'); if (!b) return;
  const f = b.closest('form[data-form="submitTask"]'); if (!f) return;
  const mode = b.dataset.handin; f.querySelector('input[name="mode"]').value = mode;
  for (const x of f.querySelectorAll('[data-handin]')) x.setAttribute('aria-pressed', String(x.dataset.handin === mode));
  for (const sec of f.querySelectorAll('[data-mode]')) sec.hidden = sec.dataset.mode !== mode;
  for (const t of f.querySelectorAll('textarea[name^="tf:"]')) t.required = mode === 'text';
  f.querySelector('input[type=file][name="zip"]').required = mode === 'zip';
  workChanged(f);
});
function restoreTaskDrafts() {
  for (const f of document.querySelectorAll('form[data-form="submitTask"]')) {
    const d = store.get('cupel.taskdraft.' + f.dataset.id); if (!d) continue;
    for (const t of f.querySelectorAll('textarea[name^="tf:"]')) if (!t.value && typeof d[t.name] === 'string') t.value = d[t.name];
  }
}
FORMS.submitTask = async (f, v, intent) => {
  const work = await handIn(f);
  const box = document.getElementById('tchecks-' + f.dataset.id); const id = f.dataset.id;
  const pre0 = S.pre[id];
  // the check and the submission send the very same bytes (the reading is matched to them)
  const body = { file_name: work.name, data_b64: intent !== 'check' && pre0 && pre0.sig === work.sig && pre0.b64 ? pre0.b64 : await work.b64() };
  const claim = ((S.tasksMine && S.tasksMine.claims) || []).find((c) => c.id === id);
  if (intent === 'check') {
    box.innerHTML = '<div class="checks"><h4>Full check</h4><p class="muted">Checking the files, then reading every requirement. This can take up to a minute.</p></div>';
    const r = await api('POST', '/tasks/claims/' + id + '/precheck', body);
    const task = claim ? claim.task : { requirements: [], rubric: [] };
    let html = checksHtml(r.checks, 'File checks');
    if (r.ready) {
      html += r.ai_status === 'done' ? readingHtml(r.ai, task, false, 'Automatic reading of the requirements') : '<div class="checks"><h4>Automatic reading</h4><p class="muted">' + esc(r.message || 'Not switched on. Cupel reviews your work directly.') + '</p></div>';
      if (r.not_met.length) html += '<div class="slip st-act" style="margin-top:10px"><h3 style="margin-top:0">Before you submit</h3><p>The reading says ' + r.not_met.join(', ') + (r.not_met.length === 1 ? ' is' : ' are') + ' not met. Fix it and run the check again, or explain in a sentence why it is met. Cupel reads your explanation.</p>' +
        r.not_met.map((rid) => { const q = (task.requirements || []).find((x) => x.id === rid); return '<label class="fld">' + esc(rid) + (q ? ': ' + esc(q.text) : '') + '<textarea name="ov:' + esc(rid) + '" minlength="15" maxlength="1000" placeholder="Why this requirement is met, pointing to the file"></textarea></label>'; }).join('') + '</div>';
      S.pre[id] = { sig: work.sig, b64: body.data_b64, notMet: r.not_met };
    } else delete S.pre[id];
    box.innerHTML = html; box.scrollIntoView({ block: 'nearest' });
    lockSubmit(f, !r.ready);
    const used = f.querySelector('.actions .muted'); if (used && r.checks_used !== undefined) used.textContent = 'Full checks used: ' + r.checks_used + ' of ' + (r.checks_allowed || 10);
    if (r.ready) toast(r.not_met.length ? 'Check done: ' + r.not_met.length + ' requirement(s) to fix or explain.' : 'Check done. You can submit.');
    return;
  }
  const pre = S.pre[id];
  if (!pre || pre.sig !== work.sig) { lockSubmit(f, true); throw new Error('Run the full check on this exact work first.'); }
  const overrides = {};
  for (const rid of pre.notMet) { const t = String(v['ov:' + rid] || '').trim(); if (t.length < 15) throw new Error('Explain why ' + rid + ' is met (a sentence), or fix it and run the check again.'); overrides[rid] = t; }
  let res;
  const decl = { ai_used: v.ai_used === 'yes' };
  if (decl.ai_used) {
    decl.tools = String(v.tools || '').trim(); decl.ai_checked = v.ai_checked === 'on';
    if (decl.tools.length < 3) throw new Error('Name the AI tools you used, and what for.');
    if (!decl.ai_checked) throw new Error('Confirm that you checked the result, ran the code yourself and put the work in your own words.');
  }
  try { res = await api('POST', '/tasks/claims/' + id + '/submit', Object.assign(body, { note: v.note || '', overrides, ai_policy: true }, decl)); }
  catch (e) { if (e.checks) { box.innerHTML = checksHtml(e.checks, 'File checks'); box.scrollIntoView({ block: 'nearest' }); } throw e; }
  delete S.pre[id]; store.del('cupel.taskdraft.' + id);
  let a = res && res.auto;
  if (a && a.decision === 'queued') {
    box.innerHTML = '<div class="notice" data-reviewing><b>Claude is reviewing your work</b> against every requirement and Cupel\'s hidden solution. This usually takes under a minute (hard work can take a few). You can leave this page: the decision will be here.</div>';
    box.scrollIntoView({ block: 'nearest' });
    await kickReviewQueue();
    const sid = res.submission_id; let q = null;
    for (let i = 0; i < 45; i++) {
      try { q = await api('GET', '/tasks/submissions/' + sid + '/auto'); } catch (e) { q = null; }
      if (q && (q.decided || ['cupel', 'skipped'].includes(q.state) || (q.state === 'failed' && q.attempts >= 4))) break;
      await new Promise((ok) => setTimeout(ok, 4000));
    }
    a = { decision: 'pending' };
    if (q && q.decided) {
      const mine = await api('GET', '/tasks/mine'); const cl = (mine.claims || []).find((c) => c.id === id);
      const rv = cl && cl.submissions && cl.submissions[0] && cl.submissions[0].review;
      if (rv) a = { decision: rv.decision, score: rv.score, pay_cents: rv.decision === 'accepted' && cl.task && cl.task.kind === 'practice' ? cl.pay_cents : null };
    }
  }
  await after(a && a.decision === 'accepted' ? 'Submitted and reviewed: accepted, score ' + a.score + ' of 5.' + (a.pay_cents ? ' ' + money(a.pay_cents, 'USD') + ' added to your balance.' : '')
    : a && a.decision === 'changes' ? 'Submitted and reviewed: not accepted yet. Read what to fix and hand it in again.'
    : a && a.decision === 'rejected' ? 'Submitted and reviewed: this attempt has ended. Read the feedback; you can take the task again.'
    : a && a.decision === 'pending' ? 'Submitted. Claude is still reviewing it; the decision will appear here.'
    : 'Submitted. Cupel will review it; you can follow it here.');
};
ACTS.firstLook = async (d) => { const r = await api('POST', '/tasks/submissions/' + d.id + '/first-look', d.again ? { again: true } : {}); if (r.error) toast(r.error, true); await after(r.ai_status === 'done' ? 'Reading ready.' : r.ai_status === 'off' ? (r.message || 'The automatic reading is not switched on.') : ''); };
FORMS.taskPayout = async (f, v) => { await api('POST', '/tasks/payouts', { method: v.method }); await after('Payout requested. Cupel pays within 7 days.'); };

// the owner: tasks written like benchmark tasks, reviews, payouts, budget
ADMIN.tasks = async () => {
  const [b, cat, dif] = await Promise.all([api('GET', '/admin/tasks'), catalog(), api('GET', '/admin/difficulty').catch(() => null)]);
  S.taskBoard = b; S.diff = dif;
  const bud = b.budget; const doms = (cat.domains || []).filter((d) => d.readiness !== 'configured'); const projects = b.projects || [];
  const over = (b.tasks || []).filter((t) => t.kind === 'practice' && t.status === 'open' && t.pay_cents > bud.left_cents);
  const budget = (over.length ? '<div class="notice" style="margin-bottom:12px"><b>' + over.length + ' open calibration task' + (over.length === 1 ? ' pays' : 's pay') + ' more than the ' + usd(bud.left_cents) + ' left in this month\'s budget</b> (' + over.map((t) => esc(t.code) + ' ' + usd(t.pay_cents)).join(', ') + '), so nobody can claim ' + (over.length === 1 ? 'it' : 'them') + ' and workers see them as fully booked. Raise the monthly budget below, or lower the rate or minutes on those tasks.</div>' : '') +
    '<dl class="facts"><div><dt>Budget ' + esc(bud.month) + '</dt><dd class="num">' + money(bud.limit_cents, 'USD') + '</dd></div><div><dt>Booked by held tasks</dt><dd class="num">' + money(bud.reserved_cents, 'USD') + '</dd></div>' +
    '<div><dt>Earned this month</dt><dd class="num">' + money(bud.earned_cents, 'USD') + '</dd></div><div><dt>Left</dt><dd class="num">' + money(bud.left_cents, 'USD') + '</dd></div><div><dt>To pay out</dt><dd class="num">' + money(b.owed_cents, 'USD') + '</dd></div><div><dt>Paid out</dt><dd class="num">' + money(b.paid_cents, 'USD') + '</dd></div></dl>' +
    '<details><summary>Budget and payout settings</summary><form data-form="taskSettings" class="inline"><label class="fld">Monthly budget<input type="text" name="budget" value="' + (bud.limit_cents / 100) + '" required></label><label class="fld">Minimum payout<input type="text" name="min" value="' + (bud.min_payout_cents / 100) + '" required></label><button class="btn" type="submit">Save</button><p class="err" role="alert" style="flex-basis:100%"></p></form></details>' +
    '<p class="muted" style="font-size:14px">Automatic reading before submission: ' + (b.ai_first_look ? '<b>on</b> (Anthropic). Workers can run it up to 10 times per task.' : '<b>off</b>. Add ANTHROPIC_API_KEY to the site\'s environment variables in Netlify (scope: Functions) and redeploy to switch it on.') + '</p>';
  const reviews = '<h2>Waiting for your review</h2>' + (b.reviews.length ? b.reviews.map((r) => '<div class="slip st-wait"><div class="slip-h"><div><h3>' + esc(r.task.title) + ' <span class="muted code" style="font-size:14px">' + esc(r.task.code) + '</span></h3><p>' + esc(r.worker.name) + ' (' + esc(r.worker.email || '') + ')' + (r.worker.passports.length ? ', ' + r.worker.passports.map(verifyLink).join(', ') : '') + '. Version ' + esc(r.version) + ', ' + kbytes(r.size_bytes) + ', submitted ' + fmtTime(r.submitted_at) + '. ' + esc(r.worker.accepted_before) + ' accepted before. Pay ' + money(r.task.pay_cents, 'USD') + '.</p></div>' + tStamp('in_review') + '</div>' +
      (r.note ? '<div class="notice"><b>Worker\'s note:</b> ' + esc(r.note) + '</div>' : '') + overridesHtml(r.overrides, r.task) + toolsLine(r.tools) +
      (r.starter ? '<div class="notice"><b>Starter task (free).</b> ' + (r.starter_progress ? esc(r.worker.name) + ' has ' + esc(r.starter_progress.qualifying || 0) + ' of ' + esc(r.starter_progress.needed) + ' qualifying in ' + esc(r.starter_progress.domain) + (r.starter_progress.avg_score ? ' (average ' + esc(r.starter_progress.avg_score) + ')' : '') + '. ' : '') + 'Accepting with a score of ' + esc((r.starter_progress || {}).min_score || 3) + ' or more counts toward a passport; ' + esc((r.starter_progress || {}).needed || 3) + ' qualifying with an average of ' + esc((r.starter_progress || {}).min_avg || 4) + ' issue it automatically.</div>' : '') +
      (r.revision_round ? '<div class="notice"><b>Revision ' + esc(r.revision_round) + ' of 2.</b> ' + esc(r.revision_note || '') + '</div>' : '') +
      (r.earlier.length ? '<p class="muted" style="font-size:14px">Earlier: ' + r.earlier.map((e) => 'v' + esc(e.version) + ' ' + esc(e.decision) + ' (' + esc(e.feedback) + ')').join('; ') + '</p>' : '') +
      '<p><button class="btn sm" data-act="download" data-kind="submission" data-id="' + esc(r.submission_id) + '">Download ' + esc(r.file_name) + '</button></p>' +
      '<details><summary>' + r.manifest.length + ' files in the zip</summary><ul style="font-size:14px">' + r.manifest.slice(0, 80).map((m) => '<li><span class="code">' + esc(m.path) + '</span> ' + kbytes(m.size) + '</li>').join('') + '</ul></details>' +
      checksHtml(r.checks, 'File checks') + storedReading(r, r.task, true) +
      '<details><summary>The task as written, with your private notes</summary>' + taskBrief(r.task, true) + '</details>' +
      (r.starter || (r.task.kind === 'practice' && !r.client_work && !r.task.project) ? autoQueueLine(r, (b.auto_queue || {})[r.submission_id]) : '') +
      '<form data-form="taskReview" data-id="' + esc(r.submission_id) + '"><h3>Your decision</h3><div class="grid"><label class="fld">Decision<select name="decision">' + opt('accepted', r.starter ? 'Accept (counts toward a passport)' : 'Accept and pay ' + money(r.task.pay_cents, 'USD')) + opt('changes', 'Ask for changes (72 more hours)') + opt('rejected', 'Do not accept') + '</select></label>' +
      '<label class="fld">Score if accepted<select name="score">' + opt('', 'Choose') + [5, 4, 3, 2, 1].map((n) => opt(n, n + (n === 5 ? ' excellent' : n === 3 ? ' acceptable' : n === 1 ? ' barely' : ''), r.ai && r.ai.suggested_score === n)).join('') + '</select></label>' +
      '<label class="fld wide">Feedback the worker will read<textarea name="feedback" required minlength="5" placeholder="Per requirement: what was good, what to fix, and why"></textarea></label>' +
      (r.client_work ? '<label class="fld wide">QA note for the business (they read it with the delivery; required to accept)<textarea name="client_note" minlength="20" placeholder="What was checked and how: which requirements, which tests ran, anything the business should know"></textarea></label>' : '') +
      (r.starter ? '<input type="hidden" name="reopen" value="on">' : '<label class="check wide"><input type="checkbox" name="reopen" checked> If not accepted, put the task back in the pool for someone else</label>') + '</div><p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit" data-confirm="Record this decision? The worker sees it at once.">Record decision</button></div></form></div>').join('') : empty('Nothing to review.'));
  const pays = b.payouts.filter((p) => p.status === 'requested');
  const payouts = '<h2>Payouts to send</h2><p class="muted">Send the money yourself by PayPal or M-PESA, then record the transaction code here. Cupel never moves money.</p>' + (pays.length ? pays.map((p) => '<div class="slip st-act"><div class="slip-h"><div><h3>' + money(p.amount_cents, 'USD') + ' to ' + esc(p.worker) + '</h3><p>' + (p.method === 'mpesa' ? 'M-PESA number <b class="code">' + esc(p.destination) + '</b>' : 'PayPal <b>' + esc(p.destination) + '</b>') + '. Requested ' + fmtTime(p.requested_at) + '. For ' + p.tasks.map(esc).join(', ') + '.</p></div></div>' +
      '<form data-form="taskPaid" data-id="' + esc(p.id) + '" class="inline"><label class="fld">' + (p.method === 'mpesa' ? 'M-PESA code' : 'PayPal transaction ID') + '<input type="text" name="reference" required minlength="4"></label><button class="btn seal" type="submit" data-confirm="Record that you sent ' + money(p.amount_cents, 'USD') + '?">Record as paid</button><p class="err" role="alert" style="flex-basis:100%"></p></form>' +
      '<form data-form="taskPayReject" data-id="' + esc(p.id) + '" class="inline"><label class="fld">Or send it back, with the reason the worker will see<input type="text" name="reason" required minlength="5"></label><button class="btn" type="submit">Send back</button><p class="err" role="alert" style="flex-basis:100%"></p></form></div>').join('') : empty('No payouts waiting.'));
  const actions = (t) => {
    const a = [];
    if (t.status === 'draft') a.push('<button class="btn sm seal" data-act="taskStatus" data-id="' + esc(t.id) + '" data-status="open" data-confirm="Publish ' + esc(t.title) + ' for ' + money(t.pay_cents, 'USD') + '? Passport holders can claim it at once.">Publish</button>');
    if (t.status === 'open') a.push('<button class="btn sm quiet" data-act="taskStatus" data-id="' + esc(t.id) + '" data-status="draft">Unpublish</button><button class="btn sm quiet" data-act="taskStatus" data-id="' + esc(t.id) + '" data-status="closed">Close</button>');
    if (t.status === 'closed' && !xt(t).retired) a.push('<button class="btn sm quiet" data-act="taskStatus" data-id="' + esc(t.id) + '" data-status="open">Reopen</button>');
    if (t.holder) a.push('<form data-form="taskTakeBack" data-id="' + esc(t.holder.claim_id) + '" class="inline"><input type="text" name="reason" placeholder="Reason to take it back" required minlength="5" aria-label="Reason"><button class="btn sm quiet" type="submit" data-confirm="Take this task back from ' + esc(t.holder.name) + '?">Take back</button></form>');
    return a.join(' ');
  };
  const xt = (t) => (b.extras && b.extras[t.id]) || {};
  const taskSlip = (t) => '<div class="slip ' + (xt(t).retired ? '' : tCls(t.status)) + '"><div class="slip-h"><div><h3>' + esc(t.title) + ' <span class="muted code" style="font-size:14px">' + esc(t.code) + '</span></h3><p>' + esc(kindLabel(t)) + (t.project ? ' for ' + esc(t.project.org) + ': ' + esc(t.project.title) : '') + '. ' + money(t.pay_cents, 'USD') + ', ' + esc(t.domain) + ', ' + esc(levelName(t.level)) + ', ' + (t.requirements || []).length + ' requirements' + (t.starter ? ', starter ' + esc(t.starter.name) : '') +
      (t.holder ? '. Held by ' + esc(t.holder.name) + ', ' + TASK_STATE[t.holder.status][0].toLowerCase() + ', due ' + fmtTime(t.holder.due_at) : '') + (t.kind === 'starter' ? '. ' + esc(t.working || 0) + ' working on it, ' + esc(t.done_count || 0) + ' accepted' : '') + '</p></div>' + tStamp(t.status) + '</div>' +
      '<details><summary>Preview as a worker sees it</summary>' + taskFacts(t) + taskBrief(t, true) + '</details>' +
      (['draft', 'open', 'closed'].includes(t.status) && !xt(t).retired ? '<details><summary>Edit</summary>' + taskForm(t, doms, projects) + '</details>' : '') +
      solutionLine(t, xt(t), b) + '<div class="actions">' + actions(t) + '</div></div>';
  const current = b.tasks.filter((t) => !xt(t).retired); const retired = b.tasks.filter((t) => xt(t).retired);
  const list = '<h2>Tasks</h2>' + (current.length ? current.map(taskSlip).join('') : empty('No tasks yet. Write the first one below.')) +
    (retired.length ? '<details><summary>Retired tasks (' + retired.length + '): prototypes and tasks replaced by global versions; no one new can take them; work already started can finish</summary>' + retired.map(taskSlip).join('') + '</details>' : '') +
    '<details' + (b.tasks.length ? '' : ' open') + '><summary>Write a new task</summary><div class="slip st-info">' + taskForm(null, doms, projects) + '</div></details>';
  const difficultySec = difficultyHtml(dif);
  return '<div class="head"><div><h1>Expert work</h1><p>Write every task the way a benchmark task is written, as calibration work from the monthly budget or as part of a client project you hand to passport holders. Workers run the full check before submitting; you review every submission yourself, with no reviewer limit. Accepted work is owed to the worker and counts on their passport. Starter and paid calibration work is reviewed automatically when the reading is sure (highly confident, for paid work); client work and anything unsure waits for you.</p></div></div>' + budget + reviews + autoReviewsHtml(b) + payouts + difficultySec + list;
};
// work the model decided (starter and paid calibration): the owner sees every decision and can overturn an acceptance
function autoReviewsHtml(b) {
  const sw = (kind, on, label) => '<p class="muted" style="font-size:14px">' + label + ': <b>' + (on && b.ai_first_look ? 'on' : 'off') + '</b>. ' +
    '<button class="btn sm quiet" data-act="autoReview" data-kind="' + kind + '" data-on="' + (on ? 'false' : 'true') + '" data-confirm="' + (on ? 'Switch this off? That work will then wait for you.' : 'Switch this on? Work the reading is sure about is decided at once.') + '">' + (on ? 'Switch off' : 'Switch on') + '</button></p>';
  const list = b.auto_reviews || [];
  const head = (b.ai_first_look ? '' : '<p class="muted" style="font-size:14px">Automatic review needs the automatic reading: add ANTHROPIC_API_KEY in Netlify and redeploy.</p>') +
    sw('starter', b.starter_auto_review !== false, 'Starter tasks') +
    sw('practice', b.paid_auto_review !== false, 'Paid calibration tasks (a second, stronger reading decides when the first is not highly confident; client work always waits for you)');
  const row = (r) => {
    const paid = r.kind !== 'starter'; const inPayout = paid && r.pay && r.pay.in_payout;
    return '<div class="slip ' + (r.overturned_at ? 'st-act' : r.decision === 'accepted' ? 'st-ok' : 'st-wait') + '"><div class="slip-h"><div><h3>' + esc(r.task.title) + ' <span class="muted code" style="font-size:14px">' + esc(r.task.code) + '</span></h3><p>' +
      (paid ? 'Paid, ' + money(r.pay_cents, 'USD') : 'Starter, free') + '. ' + esc(r.worker.name) + ' (' + esc(r.worker.email || '') + '), version ' + esc(r.version) + ', ' + fmtTime(r.decided_at) + '. ' +
      (r.overturned_at ? '<b>Overturned</b> ' + fmtTime(r.overturned_at) : r.decision === 'accepted' ? '<b>Accepted, score ' + esc(r.score) + ' of 5</b>' : r.decision === 'changes' ? '<b>Sent back for changes</b>' : '<b>Attempt ended</b>') +
      (r.passport ? '. Starter passport ' + esc(r.passport.code) + ' (' + esc(r.passport.status) + ')' : '') + (inPayout ? '. Pay is in a payout request' : '') + '</p></div></div>' +
      '<details><summary>Feedback the expert sees</summary><p style="white-space:pre-wrap">' + esc(r.feedback) + '</p></details>' +
      '<p><button class="btn sm quiet" data-act="download" data-kind="submission" data-id="' + esc(r.submission_id) + '">Download the work</button></p>' +
      (r.decision === 'accepted' && !r.overturned_at && !inPayout ? '<form data-form="overturnReview" data-id="' + esc(r.review_id) + '" class="inline"><label class="fld">Overturn: the reason the expert will read<input type="text" name="reason" required minlength="10" maxlength="1000"></label><button class="btn sm" type="submit" data-confirm="' +
        (paid ? 'Overturn this acceptance? The ' + money(r.pay_cents, 'USD') + ' owed is cancelled and the task opens again.' : 'Overturn this acceptance? If the learner no longer qualifies, their starter passport in this field is revoked.') + '">Overturn</button><p class="err" role="alert" style="flex-basis:100%"></p></form>' : '') + '</div>';
  };
  return '<h2>Work reviewed automatically</h2>' + head + (list.length ? list.map(row).join('') : empty('No automatic decisions yet.'));
}
// 2.5.3: the review queue. The browser starts the background run; the 5-minute sweep catches anything it misses.
async function kickReviewQueue() { try { const t = await token(); await fetch('/api-bg/review-queue', { method: 'POST', headers: t ? { Authorization: 'Bearer ' + t } : {} }); } catch (e) { /* the sweep runs it within 5 minutes */ } }
function autoQueueLine(r, q) {
  const st = q && q.state;
  const msg = st === 'queued' || st === 'running' ? '<b>It is being reviewed automatically now</b> (' + (st === 'running' ? 'reading' : 'queued') + '). The decision appears here when it is recorded.'
    : st === 'failed' ? '<b>The automatic reading failed</b> (' + esc(q.attempts) + ' of 4 tries' + (q.error ? ': ' + esc(q.error) : '') + '). ' + (q.attempts < 4 ? 'It is tried again automatically within 5 minutes.' : 'Queue it again, or review it yourself.')
    : st === 'cupel' ? (r.ai && r.ai.second_opinion && r.ai.second_opinion.agrees === false ? '<b>The two AI services disagree on this paid work</b>, so it is yours to decide (see the second opinion above).' : '<b>The second reading could not confirm this paid work</b>, so it is yours to decide.')
    : 'Not in the review queue.';
  const btn = st === 'queued' || st === 'running' ? '' : ' <button class="btn sm" data-act="autoReviewNow" data-id="' + esc(r.submission_id) + '">' + (st ? 'Queue it again' : 'Review automatically now') + '</button>';
  return '<p class="muted" style="font-size:14px" data-autoq="' + esc(st || 'none') + '">' + msg + btn + '</p>';
}
ACTS.autoReviewNow = async (d) => {
  const r = await api('POST', '/admin/tasks/submissions/' + d.id + '/auto-review');
  if (r.decision === 'queued') await kickReviewQueue();
  await after(r.decision === 'queued' ? 'Queued: Claude is reviewing it. The decision shows here within a minute or two.' : r.decision === 'off' ? 'Automatic review is switched off. Switch it on below first.' : 'This work cannot be queued (it was decided or replaced).');
};
ACTS.autoReview = async (d) => { await api('POST', '/admin/tasks/auto-review', { kind: d.kind || 'starter', on: d.on === 'true' }); await after(d.on === 'true' ? 'Automatic review is on.' : 'Automatic review is off. That work waits for you.'); };
FORMS.overturnReview = async (f, v) => { const r = await api('POST', '/admin/tasks/reviews/' + f.dataset.id + '/overturn', { reason: v.reason }); await after(r.passports_revoked ? 'Overturned. The learner\'s starter passport was revoked.' : r.pay_cancelled_cents ? 'Overturned. ' + money(r.pay_cancelled_cents, 'USD') + ' owed was cancelled and the task is open again.' : 'Overturned. The expert sees your reason.'); };
// Cupel 2.5: the hidden solution (administrators only) and Test with AI, per task
const AI_DECISION = { accepted: ['AI solved it', 'st-act'], changes: ['AI failed: its work was sent back', 'st-ok'], cupel: ['Unclear: the reading was not sure', 'st-wait'] };
function testLine(x) {
  if (!x) return '';
  const when = fmtTime(x.finished_at || x.created_at);
  if (x.status === 'queued') return 'Test with AI queued ' + when + (Date.now() - new Date(x.created_at).getTime() > 20 * 60000 ? ' (it did not start: run it again)' : '');
  if (x.status === 'running') return 'Test with AI running since ' + fmtTime(x.created_at) + ': reload in a few minutes';
  if (x.status === 'failed') return 'Test with AI did not finish ' + when + ': ' + (x.error || 'error');
  const d = AI_DECISION[x.decision] || AI_DECISION.cupel;
  return d[0] + (x.decision === 'accepted' && x.score ? ' (score ' + x.score + ' of 5)' : '') + ', ' + (x.solver_model || 'AI') + ', ' + when;
}
function solutionLine(t, x, b) {
  const tests = x.tests || []; const last = tests[0];
  const solved = tests.filter((z) => z.status === 'done' && z.decision === 'accepted').length; const done = tests.filter((z) => z.status === 'done').length;
  return '<div class="checks" style="margin-top:10px"><h4>Hidden solution and Test with AI</h4><p style="font-size:14.5px">' +
    (x.has_solution ? 'Hidden solution: <b>yes</b> (' + esc(x.solution_chars) + ' characters). Workers never see it; the automatic review grades against it.' : '<b>No hidden solution yet.</b> Add one so the automatic review can grade this task properly.') + '</p>' +
    (done ? '<p style="font-size:14.5px">AI tests: <b>' + solved + ' of ' + done + '</b> solved by AI. Latest: ' + esc(testLine(last)) + '.</p>' : last ? '<p style="font-size:14.5px">' + esc(testLine(last)) + '.</p>' : '') +
    '<p><button class="btn sm quiet" data-act="loadSolution" data-id="' + esc(t.id) + '">' + (x.has_solution ? 'Show or edit the hidden solution' : 'Add the hidden solution') + '</button> ' +
    (x.has_solution && !x.retired ? '<button class="btn sm" data-act="aiTest" data-id="' + esc(t.id) + '"' + (b.ai_test_model ? ' data-confirm="Test this task against AI? ' + esc(b.ai_test_model) + ' attempts it and its work is graded against the hidden solution. It takes 2 to 10 minutes and uses your Anthropic credit."' : ' disabled title="Needs ANTHROPIC_API_KEY in Netlify"') + '>Test with AI</button>' : '') +
    '</p><div id="sol-' + esc(t.id) + '"></div>' + difficultyLine(t, x, b) + '</div>';
}
// ---------- 2.9.4: the frontier difficulty test ----------
const DIFF_VERDICT = { resisted: ['Resisted: frontier-hard', 'st-ok'], solved: ['Solved by AI: not frontier-hard', 'st-act'], inconclusive: ['Inconclusive', 'st-wait'] };
const DIFF_OUTCOME = { solved: ['Solved', 'act'], failed: ['Failed', 'ok'], no_answer: ['No work handed in', 'ok'], unclear: ['Grading not sure', 'wait'], error: ['Error', 'off'], skipped: ['Skipped', 'off'] };
const PROVIDER_LABEL = { anthropic: 'Claude', openai: 'GPT' };
const usd2 = (c) => money(c || 0, 'USD');
function diffRunsSummary(L) {
  const runs = L.runs || []; const n = (f) => runs.filter(f).length;
  const parts = [[n((r) => r.status === 'waiting' || r.status === 'working'), 'working'], [n((r) => r.outcome === 'failed' || r.outcome === 'no_answer'), 'failed'], [n((r) => r.outcome === 'solved'), 'solved'],
    [n((r) => r.outcome === 'unclear'), 'unsure'], [n((r) => r.outcome === 'error'), 'error']].filter((x) => x[0]);
  return parts.map((x) => x[0] + ' ' + x[1]).join(', ') || 'starting';
}
// 2.9.5: attempts run one at a time, cheapest first, each with a hard cap. An easy task stops at the first solve (usually the screen);
// a task that resists costs every cap of every round at most.
function diffEstimate(d) {
  const pv = (S.taskBoard && S.taskBoard.difficulty_providers) || {};
  const plan = ((d && (d.plan || d.models)) || []).filter((m) => pv[m.provider]);
  const cap = (m) => Number(m.cap_cents) || (d && d.attempt_cap_cents) || 1500;
  const rounds = (d && d.attempts) || 3;
  return { models: plan.length || 1, rounds, names: plan.map((m) => m.model), low: plan.length ? cap(plan[0]) : 0, high: rounds * plan.reduce((a, m) => a + cap(m), 0) };
}
// the plan as lines the owner can edit: "anthropic claude-fable-5-2 max $15"
const planLines = (models) => (models || []).map((m) => [m.provider, m.model, m.effort || '', m.cap_cents ? '$' + (m.cap_cents / 100) : ''].filter(Boolean).join(' ')).join('\n');
function parsePlan(text) {
  const out = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim(); if (!line) continue;
    const parts = line.split(/\s+/);
    const m = { provider: (parts[0] || '').toLowerCase(), model: parts[1] || '' };
    if (!['anthropic', 'openai'].includes(m.provider) || !m.model) throw new Error('Write each model as: provider model [effort] [$cap], for example "anthropic claude-fable-5-2 max $15".');
    for (const p of parts.slice(2)) {
      if (['high', 'xhigh', 'max'].includes(p)) m.effort = p;
      else if (/^\$?\d+(\.\d+)?$/.test(p)) m.cap_cents = Math.round(Number(p.replace('$', '')) * 100);
      else throw new Error('"' + p + '" is not an effort (high, xhigh, max) or a cap in dollars.');
    }
    out.push(m);
  }
  if (!out.length || out.length > 4) throw new Error('Name one to four models, one per line.');
  return out;
}
function difficultyLine(t, x, b) {
  const d = (b.difficulty || {})[t.id]; if (!d || !d.testable) return '';
  const L = d.latest; const pv = b.difficulty_providers || {}; const est = diffEstimate(S.diff);
  const head = !L ? 'Not tested yet.' : L.status === 'running'
    ? '<b>Running</b>: round ' + esc(L.round) + ' of ' + esc(L.rounds) + ' (' + esc(diffRunsSummary(L)) + '). ' + usd2(L.cost_cents) + ' so far. Started ' + fmtTime(L.created_at) + '.'
    : '<b>' + esc((DIFF_VERDICT[L.verdict] || DIFF_VERDICT.inconclusive)[0]) + '</b>' + (L.status === 'stopped' ? ' (stopped)' : '') + '. ' + esc(L.note || '') + ' ' + usd2(L.cost_cents) + ', ' + fmtTime(L.finished_at || L.created_at) + '.';
  const gate = d.required ? '<p class="muted" style="font-size:14px">' + (d.override ? 'Opens without the test, because: ' + esc(d.override) + ' <button class="btn sm quiet" data-act="diffGate" data-id="' + esc(t.id) + '" data-override="">Remove the reason</button>'
    : 'It must resist this test before it opens.') + ' <button class="btn sm quiet" data-act="diffGate" data-id="' + esc(t.id) + '" data-required="false">Do not require it</button></p>'
    : '<p class="muted" style="font-size:14px">Opening does not wait for this test. <button class="btn sm quiet" data-act="diffGate" data-id="' + esc(t.id) + '" data-required="true">Require it before opening</button></p>';
  const override = d.required && !d.override && !(L && L.verdict === 'resisted') ? '<form data-form="diffOverride" data-id="' + esc(t.id) + '" class="inline"><label class="fld">Or open it without passing, with the reason<input type="text" name="reason" minlength="10" maxlength="1000" required></label><button class="btn sm quiet" type="submit">Record the reason</button><p class="err" role="alert" style="flex-basis:100%"></p></form>' : '';
  const can = x.has_solution && !x.retired && pv.anthropic && !(L && L.status === 'running');
  const why = !pv.anthropic ? ' disabled title="Needs ANTHROPIC_API_KEY in Netlify"' : !x.has_solution ? ' disabled title="Add the hidden solution first"' : '';
  const run = !(L && L.status === 'running') && !x.retired ? '<button class="btn sm" data-act="diffRun" data-id="' + esc(t.id) + '"' + (can ? ' data-confirm="Run the frontier difficulty test? ' + esc(est.names.join(', then ')) + ' attempt the task as agents, one at a time, up to ' + esc(est.rounds) + ' round' + (est.rounds === 1 ? '' : 's') + '; Claude grades every attempt against the hidden solution and the first solve ends the test. Every attempt has a hard cap: an easy task usually stops at the first (' + usd2(est.low) + ' at most), and a task that resists costs ' + usd2(est.high) + ' at most, from the monthly difficulty budget. A round can take a few hours."' : why) + '>' + (L ? 'Run the test again' : 'Run the difficulty test') + '</button>' : '';
  const more = (L ? ' <button class="btn sm quiet" data-act="diffShow" data-id="' + esc(L.id) + '" data-task="' + esc(t.id) + '">Show the attempts</button>' : '') +
    (L && L.status === 'running' ? ' <button class="btn sm quiet" data-act="diffStop" data-id="' + esc(L.id) + '" data-confirm="Stop this test? Attempts in flight are dropped; what they cost so far stays recorded.">Stop</button>' : '');
  return '<h4 style="margin-top:14px">Frontier difficulty test</h4><p style="font-size:14.5px" data-diff="' + esc(L ? L.verdict || L.status : 'none') + '">' + head + '</p>' + gate + override +
    '<p>' + run + more + '</p><div id="dt-' + esc(t.id) + '"></div>';
}
ACTS.diffRun = async (d) => {
  const r = await api('POST', '/admin/tasks/' + d.id + '/difficulty');
  await kickDifficulty();
  await after('The difficulty test started. Each attempt is sent now; results come in over the next hours, and the page shows them when you reload it.');
  return r;
};
async function kickDifficulty() { try { const t = await token(); await fetch('/api-bg/difficulty', { method: 'POST', headers: t ? { Authorization: 'Bearer ' + t } : {} }); } catch (e) { /* the sweep runs it within 5 minutes */ } }
ACTS.diffStop = async (d) => { await api('POST', '/admin/difficulty/' + d.id + '/stop'); await after('Stopped.'); };
ACTS.diffGate = async (d) => {
  const body = d.required !== undefined ? { required: d.required === 'true' } : { override: null };
  await api('POST', '/admin/tasks/' + d.id + '/difficulty-gate', body);
  await after(d.required === 'true' ? 'This task must now resist the test before it opens.' : d.required === 'false' ? 'Opening no longer waits for the test.' : 'The reason is removed.');
};
FORMS.diffOverride = async (f, v) => { await api('POST', '/admin/tasks/' + f.dataset.id + '/difficulty-gate', { override: v.reason }); await after('Recorded. It can open without passing the test.'); };
ACTS.diffShow = async (d) => {
  const x = await api('GET', '/admin/difficulty/' + d.id);
  const t = ((S.taskBoard && S.taskBoard.tasks) || []).find((z) => z.id === d.task) || { requirements: [], rubric: [] };
  const box = document.getElementById('dt-' + d.task); if (!box) return;
  const row = (r) => {
    const o = DIFF_OUTCOME[r.outcome] || (r.status === 'waiting' ? ['Waiting', 'wait'] : ['Working', 'wait']);
    const u = r.usage || {};
    return '<div class="slip ' + ({ act: 'st-act', ok: 'st-ok', wait: 'st-wait' }[o[1]] || '') + '" style="margin:10px 0"><div class="slip-h"><div><p><b>Round ' + esc(r.round) + ': ' + esc(PROVIDER_LABEL[r.provider] || r.provider) + ' ' + esc(r.model) + '</b>, effort ' + esc(r.effort) +
      '. ' + (u.turns ? esc(u.turns) + ' turn' + (u.turns === 1 ? '' : 's') + ', ' : '') + Math.round(((u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_read_tokens || 0)) / 1000) + 'k tokens' +
      (u.cache_read_tokens ? ' (' + Math.round(u.cache_read_tokens / 1000) + 'k read from the cache)' : '') + ', ' + usd2(r.cost_cents) + (r.cap_cents ? ' of its ' + usd2(r.cap_cents) + ' cap' : '') + '.' +
      (r.key_hits && r.key_hits.total ? ' Exact answers in the work: ' + esc(r.key_hits.found) + ' of ' + esc(r.key_hits.total) + '.' : '') + '</p>' +
      (r.flags && r.flags.length ? '<p class="muted" style="font-size:14px">' + r.flags.map((fl) => esc({ most_answers_present: 'The grading failed it, but the work holds most exact answers: check it by hand.', few_answers_present: 'The grading passed it, but few exact answers appear in the work.', text_answer: 'It answered in text, not with files.', no_answer: 'No work handed in within the budget.', attempt_budget: 'It reached its cap per attempt: the task held out longer than its budget.' }[fl] || fl)).join(' ') + '</p>' : '') +
      (r.error ? '<p class="muted" style="font-size:14px">' + esc(r.error) + '</p>' : '') + (r.resolved ? '<p class="muted" style="font-size:14px">Settled by hand: ' + esc(r.resolved_note || '') + '</p>' : '') + '</div>' +
      '<span class="stamp ' + o[1] + '">' + esc(o[0]) + '</span></div>' +
      (r.attempt && (r.attempt.files || []).length ? '<details><summary>What the model handed in (' + r.attempt.files.length + ' file' + (r.attempt.files.length === 1 ? '' : 's') + ')</summary>' + (r.attempt.note ? '<p class="muted">' + esc(r.attempt.note) + '</p>' : '') +
        r.attempt.files.map((fl) => '<p class="code" style="margin:8px 0 2px">' + esc(fl.path) + '</p><pre class="mat" tabindex="0">' + esc(fl.content) + '</pre>').join('') + '</details>' : '') +
      (r.reading ? '<details><summary>Claude\'s grading against the hidden solution</summary>' + readingHtml(r.reading, t, true, 'Grading against the hidden solution') + '</details>' : '') +
      (r.status === 'done' ? '<form data-form="diffSettle" data-id="' + esc(r.id) + '" class="inline"><label class="fld">' + (r.outcome === 'unclear' ? 'Settle this grading by hand' : 'Correct this grading') + '<select name="outcome">' + opt('failed', 'It failed', r.outcome !== 'solved') + opt('solved', 'It solved the task', r.outcome === 'solved') + '</select></label>' +
        '<label class="fld">Why (recorded)<input type="text" name="note" minlength="10" maxlength="1000" required></label><button class="btn sm" type="submit">Settle</button><p class="err" role="alert" style="flex-basis:100%"></p></form>' : '') + '</div>';
  };
  box.innerHTML = '<p class="muted" style="font-size:14px">' + esc((x.plan || []).map((m) => m.model).join(' and ')) + ', up to ' + esc(x.rounds) + ' round' + (x.rounds === 1 ? '' : 's') + ', effort ' + esc(x.effort) + '. ' + usd2(x.cost_cents) + ' in all.</p>' + (x.runs || []).map(row).join('');
};
FORMS.diffSettle = async (f, v) => { await api('POST', '/admin/difficulty/runs/' + f.dataset.id + '/resolve', { outcome: v.outcome, note: v.note }); await after('Settled. The verdict is updated.'); };
// the section on the Expert work page: this month's spending, the settings and the latest tests
function difficultyHtml(d) {
  if (!d) return '';
  const pv = d.providers || {};
  const plan = d.plan || d.models || [];
  const tests = (d.tests || []).slice(0, 12).map((x) => '<li><span class="code">' + esc(x.code) + '</span> ' + esc(x.title) + ': <b>' + esc(x.status === 'running' ? 'running, round ' + x.round + ' of ' + x.rounds : (DIFF_VERDICT[x.verdict] || DIFF_VERDICT.inconclusive)[0]) + '</b>, ' + usd2(x.cost_cents) + ', ' + fmtTime(x.created_at) + '</li>').join('');
  const ladder = plan.map((m) => '<li>' + esc(PROVIDER_LABEL[m.provider] || m.provider) + ' <span class="code">' + esc(m.model) + '</span>, effort ' + esc(m.effort || d.effort) + ', at most ' + usd2(m.cap_cents || d.attempt_cap_cents) + ' an attempt' +
    (pv[m.provider] ? '' : ' <span class="muted">(skipped: add ' + (m.provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY') + ' in Netlify)</span>') + '</li>').join('');
  return '<h2>Frontier difficulty test</h2><p class="muted">Paid work opens only when the strongest agents fail on it. The models below attempt a task one at a time, in this order, each as an agent with a Python sandbox, up to ' + esc(d.attempts) + ' round' + (d.attempts === 1 ? '' : 's') + '; Claude grades every attempt against the hidden solution. The first solve ends the test, so an easy task is caught by the cheap first model. Every attempt has a hard cap; one that reaches it without finishing counts as failed. A task is frontier-hard only when every attempt fails.</p>' +
    '<ol style="font-size:14.5px">' + ladder + '</ol>' +
    '<dl class="facts"><div><dt>Spent ' + esc(d.month) + '</dt><dd class="num">' + usd2(d.spent_cents) + '</dd></div><div><dt>Monthly cap</dt><dd class="num">' + usd2(d.cap_cents) + '</dd></div><div><dt>Left</dt><dd class="num">' + usd2(d.left_cents) + '</dd></div>' +
    '<div><dt>One round, at most</dt><dd class="num">' + usd2(d.round_cents) + '</dd></div><div><dt>A task that resists, at most</dt><dd class="num">' + usd2((d.round_cents || 0) * (d.attempts || 1)) + '</dd></div></dl>' +
    '<details><summary>Difficulty test settings</summary><form data-form="diffSettings"><div class="grid"><label class="fld">Monthly cap (USD)<input type="text" name="cap" value="' + esc(d.cap_cents / 100) + '" required></label>' +
    '<label class="fld">Cap per attempt when a model has none (USD)<input type="text" name="attempt_cap" value="' + esc((d.attempt_cap_cents || 1500) / 100) + '" required></label>' +
    '<label class="fld">Rounds (attempts per model)<select name="attempts">' + [1, 2, 3, 4, 5].map((n) => opt(n, String(n), n === d.attempts)).join('') + '</select></label>' +
    '<label class="fld">Attempts at once<select name="parallel">' + [1, 2, 3, 4].map((n) => opt(n, n === 1 ? '1 (cheapest: the ladder stops at the first solve)' : String(n), n === (d.parallel || 1))).join('') + '</select></label>' +
    '<label class="fld">Effort when a model has none<select name="effort">' + [['max', 'Maximum'], ['xhigh', 'Extra high'], ['high', 'High']].map((e) => opt(e[0], e[1], e[0] === d.effort)).join('') + '</select></label>' +
    '<label class="fld wide">Models, in order, one per line: provider, model, then optional effort and cap<textarea name="plan" rows="4" style="font-family:var(--mono,monospace)" placeholder="anthropic claude-opus-5-5 high $3&#10;anthropic claude-fable-5-2 max $15&#10;openai gpt-6.2-astra max $15">' + esc(planLines(d.models)) + '</textarea></label>' +
    '<label class="check wide"><input type="checkbox" name="gate"' + (d.gate ? ' checked' : '') + '> Tasks marked for the test cannot open until they resist it (new paid tasks are marked when they are created)</label></div>' +
    '<p class="err" role="alert"></p><div class="actions"><button class="btn" type="submit">Save</button></div></form></details>' +
    (tests ? '<details><summary>Latest tests (' + (d.tests || []).length + ')</summary><ul style="font-size:14px">' + tests + '</ul></details>' : '');
}
FORMS.diffSettings = async (f, v) => {
  const cap = Math.round(Number(String(v.cap).replace(/[$,\s]/g, '')) * 100);
  if (!(cap >= 0)) throw new Error('Give the monthly cap in dollars.');
  const attemptCap = Math.round(Number(String(v.attempt_cap).replace(/[$,\s]/g, '')) * 100);
  if (!(attemptCap >= 100)) throw new Error('Give the cap per attempt in dollars: $1 or more.');
  const models = parsePlan(v.plan);
  await api('PATCH', '/admin/difficulty/settings', { cap_cents: cap, attempt_cap_cents: attemptCap, parallel: Number(v.parallel) || 1, attempts: Number(v.attempts), effort: v.effort, gate: v.gate === 'on', models });
  await after('Difficulty test settings saved.');
};
ACTS.loadSolution = async (d) => {
  const r = await api('GET', '/admin/tasks/' + d.id + '/solution');
  const t = ((S.taskBoard && S.taskBoard.tasks) || []).find((x) => x.id === d.id) || { requirements: [], rubric: [] };
  const box = document.getElementById('sol-' + d.id); if (!box) return;
  const tests = (r.tests || []).map((x) => '<div class="slip ' + (x.status === 'done' ? (AI_DECISION[x.decision] || AI_DECISION.cupel)[1] : 'st-wait') + '" style="margin:10px 0"><p><b>' + esc(testLine(x)) + '</b>' + (x.grader_model ? '. Graded by ' + esc(x.grader_model) : '') + '.</p>' +
    (x.attempt && (x.attempt.files || []).length ? '<details><summary>What the AI handed in (' + x.attempt.files.length + ' file' + (x.attempt.files.length === 1 ? '' : 's') + ')</summary>' + (x.attempt.note ? '<p class="muted">' + esc(x.attempt.note) + '</p>' : '') +
      x.attempt.files.map((f) => '<p class="code" style="margin:8px 0 2px">' + esc(f.path) + '</p><pre class="mat" tabindex="0">' + esc(f.content) + '</pre>').join('') + '</details>' : '') +
    (x.reading ? '<details><summary>The reading of the AI\'s work</summary>' + readingHtml(x.reading, t, true, 'Reading against the hidden solution') + '</details>' : '') + '</div>').join('');
  box.innerHTML = '<form data-form="saveSolution" data-id="' + esc(d.id) + '"><label class="fld">The full worked solution: final answers, expected outputs for every case, hidden cases and what a strong answer contains. Administrators only.' +
    '<textarea class="tall" name="solution" style="font-family:var(--mono,monospace);min-height:16rem" maxlength="120000">' + esc(r.solution || '') + '</textarea></label>' +
    '<label class="fld">Exact answers that must never appear in a worker\'s feedback, one per line<textarea name="keys" placeholder="2026-12-14T09:30:00+03:00&#10;0.3127">' + esc((r.key_values || []).join('\n')) + '</textarea></label>' +
    '<p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit">Save the hidden solution</button>' + (r.updated_at ? '<span class="muted" style="font-size:14px">Last saved ' + fmtTime(r.updated_at) + '</span>' : '') + '</div></form>' +
    (tests ? '<h4 style="margin-top:14px">Tests with AI</h4>' + tests : '');
};
FORMS.saveSolution = async (f, v) => {
  await api('PUT', '/admin/tasks/' + f.dataset.id + '/solution', { solution: v.solution, key_values: lines(v.keys) });
  await after(v.solution.trim() ? 'Hidden solution saved. Workers never see it.' : 'Hidden solution removed.');
};
ACTS.aiTest = async (d) => {
  const r = await api('POST', '/admin/tasks/' + d.id + '/ai-tests');
  const t = await token();
  try { await fetch('/api-bg/ai-test', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t }, body: JSON.stringify({ test_id: r.test_id }) }); }
  catch (e) { throw new Error('The test was queued but could not be started. Check your connection and press Test with AI again in 20 minutes.'); }
  await after('Test with AI started with ' + (r.model || 'the test model') + '. It takes 2 to 10 minutes: reload this page to see the result.');
};
function payPreview(kind, rate, level, minutes, fixed) {
  if (kind === 'starter') return 'Starter tasks are free.';
  if (fixed != null) return 'Pays ' + usd(fixed) + ' (quoted).';
  const r = String(rate || '').trim() ? Math.round(Number(rate) * 100) : RATES[level] || 3500;
  if (!(r >= 2500 && r <= 7000)) return 'The hourly rate is $25 to $70.';
  return 'Pays ' + usd(Math.round(r * Number(minutes || 0) / 60 / 100) * 100) + ': ' + usd(r) + ' an hour for ' + hrsText(minutes) + '.';
}
document.addEventListener('input', (e) => {
  const f = e.target.closest('form[data-form="saveTask"]'); if (!f || !['rate', 'minutes', 'level', 'kind'].includes(e.target.name)) return;
  const out = f.querySelector('[data-paypreview]'); const rate = f.querySelector('[name=rate]');
  if (rate && e.target.name === 'level') rate.placeholder = (RATES[f.level.value] / 100) + ' for this level';
  if (out && rate) out.textContent = payPreview(f.kind.value, rate.value, f.level.value, f.minutes.value, null);
});
function taskForm(t, doms, projects) {
  const x = t || { kind: 'practice', level: 'standard', hours_allowed: 48, est_minutes: 60, rubric: [], requirements: [], required_files: [], also_open_to: [] };
  const lockedPay = !!(t && t.kind === 'project' && t.status !== 'draft');
  const part = (n, title, hint) => '<h3 class="fpart"><span>' + n + '</span>' + esc(title) + (hint ? ' <small>' + esc(hint) + '</small>' : '') + '</h3>';
  return '<form data-form="saveTask"' + (t ? ' data-id="' + esc(t.id) + '"' : '') + '>' +
    part(1, 'Basics') + '<div class="grid">' +
    '<label class="fld wide">Title<input type="text" name="title" required minlength="5" maxlength="160" value="' + esc(x.title || '') + '" placeholder="For example: Total the payments in a CSV"></label>' +
    '<label class="fld wide">One-line summary for the pool<input type="text" name="summary" required minlength="10" maxlength="400" value="' + esc(x.summary || '') + '"></label>' +
    '<label class="fld">Field<select name="domain_id">' + doms.map((d) => opt(d.id, d.name, d.id === x.domain_id)).join('') + '</select></label>' +
    '<label class="fld">Also open to passport holders in<select name="also" multiple size="3">' + doms.map((d) => opt(d.id, d.name, (x.also_open_to || []).includes(d.id))).join('') + '</select></label>' +
    '<label class="fld">Type<select name="kind">' + opt('practice', 'Calibration task (from your monthly budget, up to 7 days)', x.kind === 'practice') + opt('project', 'Client work (paid from the project)', x.kind === 'project') + opt('starter', 'Starter task (free, no passport needed, counts toward one)', x.kind === 'starter') + '</select></label>' +
    '<label class="fld">Client project (client work only)<select name="project_id">' + opt('', 'Not linked') + (projects || []).map((pj) => opt(pj.id, pj.org + ': ' + pj.title, t && t.project && t.project.id === pj.id)).join('') + '</select><small>Workers never see the client or the project.</small></label>' +
    '<label class="check wide"><input type="checkbox" name="confidential"' + (x.confidential ? ' checked' : '') + '> Confidential: the expert must confirm confidentiality before claiming (client work only)</label>' +
    (lockedPay ? '<label class="fld">Pay<input type="text" value="' + esc(usd(x.pay_cents)) + '" disabled><small>Quoted to the client and open, so the pay is fixed.</small></label>'
      : '<label class="fld">Hourly rate in dollars<input type="text" name="rate" inputmode="decimal" value="' + (x.rate_cents ? x.rate_cents / 100 : '') + '" placeholder="' + (RATES[x.level || 'standard'] / 100) + ' for this level"><small>$25 to $70. Empty uses the level: Basic $25, Standard $35, Advanced $50, Expert $70. Starter tasks are free.</small></label>') +
    '<label class="fld">Level<select name="level">' + LEVELS.map((l) => opt(l[0], l[1], l[0] === x.level)).join('') + '</select></label>' +
    '<label class="fld">Hours allowed after claiming<input type="number" name="hours" min="2" max="720" value="' + esc(x.hours_allowed) + '" required><small>Calibration up to 168 (7 days). Client work up to 720 (30 days).</small></label>' +
    '<label class="fld">Minutes of work, roughly<input type="number" name="minutes" min="10" max="1200" value="' + esc(x.est_minutes) + '" required><small data-paypreview>' + esc(payPreview(x.kind, x.rate_cents ? x.rate_cents / 100 : '', x.level, x.est_minutes, lockedPay ? x.pay_cents : null)) + '</small></label></div>' +
    part(2, 'Problem statement', 'what to build or solve') + '<label class="fld"><textarea class="tall" name="instructions" required minlength="20" aria-label="Problem statement">' + esc(x.instructions || '') + '</textarea></label>' +
    part(3, 'Context', 'optional background the worker needs') + '<label class="fld"><textarea name="context" aria-label="Context">' + esc(x.context || '') + '</textarea></label>' +
    part(4, 'Requirements', 'one per line; numbered R1, R2 and each checked before submission') + '<label class="fld"><textarea class="tall" name="requirements" required aria-label="Requirements" placeholder="solution.py defines totals(path) returning a dict of customer to total&#10;An empty CSV returns an empty dict&#10;README.md shows the command to run it">' + esc((x.requirements || []).map((r) => r.text).join('\n')) + '</textarea></label>' +
    part(5, 'Examples and test cases', 'inputs and expected outputs the worker can use') + '<label class="fld"><textarea class="tall" name="examples" aria-label="Examples and test cases" style="font-family:var(--mono,monospace)">' + esc(x.examples || '') + '</textarea></label>' +
    part(6, 'Constraints', 'optional: libraries, versions, limits') + '<label class="fld"><textarea name="constraints" aria-label="Constraints">' + esc(x.constraints || '') + '</textarea></label>' +
    part(7, 'Deliverable') + '<div class="grid"><label class="fld wide">What to hand in<textarea name="deliverable" required minlength="10">' + esc(x.deliverable || '') + '</textarea></label>' +
    '<label class="fld">Files the zip must contain, one per line<textarea name="files" placeholder="solution.py&#10;README.md">' + esc((x.required_files || []).join('\n')) + '</textarea></label>' +
    '<label class="fld">Starter file for the worker (optional, up to 4 MB)<input type="file" name="starter">' + (t && t.starter ? '<small>Now: ' + esc(t.starter.name) + ' <label class="check" style="display:inline-flex"><input type="checkbox" name="nostarter"> remove</label></small>' : '') + '</label></div>' +
    part(8, 'Scoring criteria', 'one per line, with a weight: criterion | 40') + '<label class="fld"><textarea name="rubric" required aria-label="Scoring criteria" placeholder="Totals are correct on the sample file | 50&#10;Handles an empty file | 30&#10;README explains how to run it | 20">' + esc((x.rubric || []).map((c) => c.criterion + (c.weight ? ' | ' + c.weight : '')).join('\n')) + '</textarea></label>' +
    part(9, 'Private notes for your review', 'workers never see these; the full worked solution goes in Hidden solution, after saving') + '<label class="fld"><textarea name="reviewer_notes" aria-label="Private notes" placeholder="What to test by hand, known pitfalls, the reference answer">' + esc(x.reviewer_notes || '') + '</textarea></label>' +
    '<p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit">' + (t ? 'Save changes' : 'Save as draft') + '</button><span class="muted" style="font-size:14px">' + (t ? '' : 'Drafts stay private until you publish them.') + '</span></div></form>';
}
FORMS.saveTask = async (f, v) => {
  const project = v.kind === 'project';
  const body = { kind: v.kind, project_id: project && v.project_id ? v.project_id : null, confidential: project && v.confidential === 'on', domain_id: v.domain_id, also_open_to: [...f.querySelector('select[name=also]').selectedOptions].map((o) => o.value).filter((d) => d !== v.domain_id), title: v.title, summary: v.summary,
    instructions: v.instructions, context: v.context, requirements: lines(v.requirements), examples: v.examples, constraints: v.constraints, reviewer_notes: v.reviewer_notes,
    deliverable: v.deliverable, required_files: lines(v.files), rubric: lines(v.rubric), rate_cents: v.kind === 'starter' || !String(v.rate || '').trim() ? null : dollarsToCents(v.rate), level: v.level, hours_allowed: Number(v.hours), est_minutes: Number(v.minutes) };
  const r = f.dataset.id ? await api('PUT', '/admin/tasks/' + f.dataset.id, body) : await api('POST', '/admin/tasks', body);
  const file = f.querySelector('input[name=starter]').files[0];
  if (file) { if (file.size > 4 * 1048576) throw new Error('The starter file is over 4 MB.'); await api('POST', '/admin/tasks/' + r.id + '/starter', { file_name: file.name, data_b64: await readFileB64(file) }); }
  else if (v.nostarter === 'on') await api('POST', '/admin/tasks/' + r.id + '/starter', { remove: true });
  await after(f.dataset.id ? 'Task saved.' : 'Task saved as a draft. Preview it, then publish.');
};
ACTS.taskStatus = async (d) => { await api('POST', '/admin/tasks/' + d.id + '/status', { status: d.status }); await after(d.status === 'open' ? 'Task published.' : 'Task updated.'); };
FORMS.taskTakeBack = async (f, v) => { await api('POST', '/admin/tasks/claims/' + f.dataset.id + '/release', { reason: v.reason }); await after('Task taken back and returned to the pool.'); };
FORMS.taskSettings = async (f, v) => { await api('POST', '/admin/tasks/settings', { monthly_budget_cents: dollarsToCents(v.budget), min_payout_cents: dollarsToCents(v.min) }); await after('Settings saved.'); };
FORMS.taskReview = async (f, v) => {
  if (v.decision === 'accepted' && !v.score) throw new Error('Choose a score from 1 to 5 to accept.');
  await api('POST', '/admin/tasks/submissions/' + f.dataset.id + '/review', { decision: v.decision, score: v.score ? Number(v.score) : null, feedback: v.feedback, reopen: v.reopen === 'on', client_note: v.client_note || null });
  await after('Decision recorded.');
};
FORMS.taskPaid = async (f, v) => { await api('POST', '/admin/tasks/payouts/' + f.dataset.id + '/paid', { reference: v.reference.trim() }); await after('Payout recorded as paid.'); };
FORMS.taskPayReject = async (f, v) => { await api('POST', '/admin/tasks/payouts/' + f.dataset.id + '/reject', { reason: v.reason }); await after('Payout sent back to the worker.'); };

ADMIN.queue = async () => {
  const ov = await api('GET', '/admin/overview'); const q = ov.queue; const m = ov.metrics;
  const qrows = [['Applicants without an assessment', q.applicants, '#admin/people'], ['Submissions needing reviewers', q.needs_reviewers, '#admin/assessments'], ['Assessments ready for a decision', q.awaiting_decision, '#admin/assessments'],
    ['Passes without a passport', q.needs_passport, '#admin/assessments'], ['Project requests to quote', q.projects_requested, '#admin/clients'], ['Deliverables waiting on clients', q.deliverables_waiting, '#admin/clients'],
    ['Payments to match to invoices', q.unmatched_payments, '#admin/payments'], ['Agents in evaluation', q.agents_pending, '#agents'],
    ['Expert work to review', q.task_reviews, '#admin/tasks'], ['Task payouts to send', q.task_payouts, '#admin/tasks'],
    ['Business requests to review', (q.work || {}).to_review, '#admin/work'], ['Business revision requests', (q.work || {}).revisions, '#admin/work'],
    ['Business payments reported', (q.work || {}).payments_reported, '#admin/payments'], ['Paid items unclaimed for 7 days', (q.work || {}).unclaimed_7d, '#admin/work'], ['Refunds owed to businesses', (q.work || {}).refunds_owed, '#admin/work']];
  const n = (x) => (x === null || x === undefined ? 'No data yet' : esc(x));
  const mrows = [['Assessments decided', n(m.assessments_decided)], ['Pass rate', pct(m.pass_rate)], ['Share needing adjudication', pct(m.adjudication_rate)], ['Median hours, submission to decision', n(m.median_hours_submission_to_decision)],
    ['Reviews submitted', n(m.reviews_submitted)], ['Active passports', n(m.passports_active)], ['Passports expiring in 30 days', n(m.passports_expiring_30d)], ['Deliverables decided by clients', n(m.deliverables_decided)],
    ['Deliverable acceptance rate', pct(m.deliverable_acceptance_rate)], ['Invoiced (issued and paid)', money(m.invoiced_cents, 'USD')], ['Collected, verified by PayPal', money(m.collected_cents, 'USD')],
    ['Unmatched payments', n(m.unmatched_payments)], ['Agents verified', n(m.agents_verified)], ['Open agent incidents', n(m.agent_incidents_open)]];
  return '<div class="head"><div><h1>Queue and quality</h1><p>Every figure here is counted from records in the database. Nothing is estimated.</p></div></div><div class="two"><div><h2>Needs action</h2><table class="tbl metric-tbl"><tbody>' +
    qrows.map((r) => '<tr><td>' + (r[1] ? '<a href="' + r[2] + '">' + esc(r[0]) + '</a>' : esc(r[0])) + '</td><td class="num">' + esc(r[1]) + '</td></tr>').join('') + '</tbody></table></div><div><h2>Quality</h2><table class="tbl metric-tbl"><tbody>' +
    mrows.map((r) => '<tr><td>' + esc(r[0]) + '</td><td class="num">' + r[1] + '</td></tr>').join('') + '</tbody></table></div></div>';
};
// 2.8: Admin -> AI. Claude and DeepSeek: which has a key, a connection test, the four switches, and what each did this week.
const AI_SWITCHES = [
  ['backup', 'Backup when Claude fails', 'When Claude cannot be reached or fails on a reading, DeepSeek takes the job, and Claude stands in when DeepSeek fails. Expert work only.'],
  ['cheap_first', 'Cheaper first readings', 'The full check before hand-in and the first reading in the queue go to DeepSeek first, with Claude as the backup. A DeepSeek first reading can settle a free starter task; paid calibration work is always decided by the strong reading.'],
  ['second_opinion', 'Second opinion', 'Paid calibration decisions and assessment outcomes are read again by the other service. When the two disagree, the item is held for you instead of being decided.'],
  ['check_deepseek', 'Task Check on DeepSeek', 'Items pasted on the public Task Check go to DeepSeek, with Claude as the backup. The page tells visitors before they send anything. Off: Claude only.'],
];
ADMIN.ai = async () => {
  const x = await api('GET', '/admin/ai');
  const P = x.providers || {}; const set = x.settings || {}; const u = x.usage || {};
  const prov = (k, label, envName) => { const p = P[k] || {};
    return '<div class="slip ' + (p.configured ? 'st-ok' : 'st-wait') + '" data-provider="' + k + '"><div class="slip-h"><div><h3>' + label + ': ' + (p.configured ? 'connected' : 'no key yet') + '</h3><p>' +
      (p.configured ? 'Quick model <span class="code">' + esc(p.fast) + '</span>, strong model <span class="code">' + esc(p.strong) + '</span>.' : 'Add ' + envName + ' in Netlify (Site configuration, Environment variables, scope Functions) and redeploy.' + (k === 'deepseek' ? ' Until then everything runs on Claude, whatever the switches say.' : '')) +
      '</p></div></div>' + (p.configured ? '<div class="actions"><button class="btn sm" data-act="aiPing" data-p="' + k + '">Test the connection</button><span class="muted" data-ping="' + k + '" style="font-size:14px"></span></div>' : '') + '</div>'; };
  const sw = AI_SWITCHES.map(([k, t, d]) => '<div class="slip' + (set[k] ? ' st-info' : '') + '" data-switch="' + k + '"><div class="slip-h"><div><h3>' + esc(t) + ': ' + (set[k] ? 'on' : 'off') + '</h3><p>' + esc(d) + '</p></div></div>' +
    '<div class="actions"><button class="btn sm' + (set[k] ? ' quiet' : '') + '" data-act="aiSet" data-k="' + k + '" data-on="' + (set[k] ? '0' : '1') + '"' +
    (k === 'check_deepseek' && !set[k] ? ' data-confirm="Send items pasted on the public Task Check to DeepSeek (servers in China)? The page says so before anyone sends."' : '') + '>' + (set[k] ? 'Switch off' : 'Switch on') + '</button></div></div>').join('');
  const r = u.readings || {}; const g = u.gradings || {}; const c = u.checks || {};
  const rows = [['Readings of task work', r.claude, r.deepseek, r.backup, r.second_opinions], ['Assessment gradings', (g.total || 0) - (g.deepseek || 0), g.deepseek, g.backup, null], ['Task Checks', c.claude, c.deepseek, c.backup, null]];
  return '<div class="head"><div><h1>AI</h1><p>Claude and DeepSeek read expert work: starter tasks, paid calibration tasks and assessments. A business\'s work is read by Claude only, and only when the business allows AI checks, whatever the switches below say.</p></div></div>' +
    '<div class="two"><div>' + prov('claude', 'Claude (Anthropic)', 'ANTHROPIC_API_KEY') + '</div><div>' + prov('deepseek', 'DeepSeek', 'DEEPSEEK_API_KEY') + '</div></div>' +
    '<h2>What DeepSeek does</h2>' + sw +
    '<h2>The last 7 days</h2><table class="tbl"><thead><tr><th></th><th class="num">Claude</th><th class="num">DeepSeek</th><th class="num">Backup stepped in</th><th class="num">Second opinions</th></tr></thead><tbody>' +
    rows.map((x) => '<tr><td>' + esc(x[0]) + '</td>' + x.slice(1).map((n) => '<td class="num">' + (n === null || n === undefined ? '-' : esc(n)) + '</td>').join('') + '</tr>').join('') + '</tbody></table>' +
    '<p>Held for you: <a href="#admin/tasks">' + esc(u.held_tasks || 0) + ' task hand-ins</a>, <a href="#admin/assessments">' + esc(u.held_assessments || 0) + ' assessments</a>.</p>';
};
ACTS.aiSet = async (d) => { await api('PATCH', '/admin/ai', { [d.k]: d.on === '1' }); await after((AI_SWITCHES.find((x) => x[0] === d.k) || [0, 'Setting'])[1] + (d.on === '1' ? ' switched on.' : ' switched off.')); };
ACTS.aiPing = async (d) => {
  const el = document.querySelector('[data-ping="' + d.p + '"]'); if (el) el.textContent = 'Testing both models...';
  const r = await api('POST', '/admin/ai/ping', { provider: d.p });
  const one = (x, name) => !x ? '' : name + ' ' + (x.ok ? 'answered in ' + (x.ms / 1000).toFixed(1) + ' s' : 'failed: ' + x.error);
  if (el) el.textContent = r.error ? r.error : [one(r.fast, 'Quick model'), one(r.strong, 'strong model')].join('; ') + '.';
};
// 2.7.1 email desk: ready-made emails from the Lead, filled in per person (name, field, best-fit role, links) and opened as Gmail drafts.
// Nothing is sent from Cupel; the Lead presses Send in Gmail, then records it here so People shows when they last wrote.
const DESK_TPL = {
  next_step: ['Your next step', 'Your next step on Cupel', 'Hi {first_name},\n\nThanks for joining Cupel. {next_step}\n\nPrefer to start small? Some fields also have free starter tasks, and three accepted earn the same passport: {tasks_link}\n\nA passport opens paid tasks in your field at $25 to $70 an hour, each showing its pay before you claim it.\n\nAny questions, just reply to this email.\n\n{my_name}\nCupel'],
  paid_tasks: ['New paid tasks', 'New paid tasks are open on Cupel', 'Hi {first_name},\n\nNew paid tasks are open on Cupel, at $25 to $70 an hour, each showing its pay before you claim it. They go to passport holders in the task\'s field.\n\nSee them here: {tasks_link}\n\n{my_name}\nCupel'],
  custom: ['Blank', '', 'Hi {first_name},\n\n\n\n{my_name}\nCupel'],
};
const DESK_SEGS = [['not_started', 'Signed up, not started'], ['applied', 'Applied, no passport yet'], ['passport', 'Passport holders'], ['business', 'Business members'], ['everyone', 'Everyone']];
const activePass = (p) => (p.passports || []).some((x) => x.status === 'active');
const inSeg = (p, seg) => (seg === 'not_started' ? !!p.not_started : seg === 'applied' ? !!p.expert_status && !activePass(p) : seg === 'passport' ? activePass(p) : seg === 'business' ? (p.orgs || []).length > 0 : true);
function deskFill(text, p, cat) {
  const base = location.origin + '/app'; const fit = p ? bestFit(cat, p.background) : null;
  const first = (p && String(p.full_name || '').trim().split(/\s+/)[0]) || 'there';
  const field = p && knownBg(p.background) ? inSentence(BACKGROUNDS.find((b) => b[0] === p.background)[1]) : 'your field';
  const next = fit ? 'You told us you know ' + inSentence(fit.row[1]) + ' best, so your best fit is the ' + fit.t.title + ' assessment: about ' + hours(fit.t.brief && fit.t.brief.minutes) + ' of work, with up to 7 days to hand it in, and your result usually arrives within the hour.\n\nStart it here: ' + base + '#start/' + encodeURIComponent(fit.t.code)
    : 'To get started, pick what you know best and Cupel suggests the assessment that fits you: ' + base + '#overview';
  const me = (S.me && S.me.profile && S.me.profile.full_name) || 'Cupel';
  return String(text).replace(/\{first_name\}/g, first).replace(/\{field\}/g, field).replace(/\{next_step\}/g, next).replace(/\{tasks_link\}/g, base + '#tasks').replace(/\{app_link\}/g, base).replace(/\{my_name\}/g, me);
}
const gmailUrl = (o) => 'https://mail.google.com/mail/?view=cm&fs=1' + (o.to ? '&to=' + encodeURIComponent(o.to) : '') + (o.bcc ? '&bcc=' + encodeURIComponent(o.bcc) : '') + '&su=' + encodeURIComponent(o.subject || '') + '&body=' + encodeURIComponent(o.body || '');
function nudgeHref(p, cat) { const t = DESK_TPL.next_step; return gmailUrl({ to: p.email, subject: deskFill(t[1], p, cat), body: deskFill(t[2], p, cat) }); }
ADMIN.email = async () => {
  const [people, cat, st] = await Promise.all([api('GET', '/admin/people'), catalog(), api('GET', '/admin/emails/status').catch(() => null)]);
  const d = S.desk || (S.desk = { seg: 'not_started', tpl: 'next_step', subject: DESK_TPL.next_step[1], body: DESK_TPL.next_step[2] });
  const can = Boolean(st && st.configured); S.deskCan = can;
  S.deskPeople = people; S.deskCat = cat;
  const meId = S.me.profile.id; const mail = (p) => p.email && p.id !== meId && (p.account_status || 'active') === 'active';
  const list = people.filter((p) => mail(p) && inSeg(p, d.seg));
  const segs = DESK_SEGS.map(([k, label]) => '<button type="button" class="bgchip' + (k === d.seg ? ' on' : '') + '" data-act="deskSeg" data-seg="' + k + '" aria-pressed="' + (k === d.seg) + '">' + esc(label) + ' (' + people.filter((p) => mail(p) && inSeg(p, k)).length + ')</button>').join('');
  const tpls = Object.entries(DESK_TPL).map(([k, t]) => '<button type="button" class="bgchip' + (k === d.tpl ? ' on' : '') + '" data-act="deskTpl" data-tpl="' + k + '" aria-pressed="' + (k === d.tpl) + '">' + esc(t[0]) + '</button>').join('');
  const rows = list.map((p) => '<tr data-desk-row="' + esc(p.id) + '"><td><label class="check"><input type="checkbox" name="pick" value="' + esc(p.id) + '" checked><span><b>' + esc(p.full_name) + '</b><span class="muted" style="display:block;font-size:13.5px">' + esc(p.email) + '</span></span></label></td>' +
    '<td>' + (knownBg(p.background) ? esc(BACKGROUNDS.find((b) => b[0] === p.background)[1]) : '<span class="muted">not chosen</span>') + '<div class="muted" style="font-size:13px">Joined ' + fmtDate(p.created_at) + '</div></td>' +
    '<td>' + (p.email_opt_out_at ? '<span class="muted">unsubscribed</span>' : p.last_emailed_at ? fmtDate(p.last_emailed_at) : '<span class="muted">never</span>') + '</td>' +
    '<td><div class="actions">' + (can && !p.email_opt_out_at ? '<button type="button" class="btn sm seal" data-act="deskSend" data-user="' + esc(p.id) + '" data-confirm="Send this email to ' + esc(p.full_name) + ' from Cupel now?">Send</button>' : '') +
    '<button type="button" class="btn sm' + (can ? ' quiet' : '') + '" data-act="deskOpen" data-user="' + esc(p.id) + '">Open in Gmail</button>' + (can ? '' : '<button type="button" class="btn sm quiet" data-act="deskLog" data-user="' + esc(p.id) + '">Mark as sent</button>') + '</div></td></tr>').join('');
  const status = !st ? '' : can
    ? '<div class="slip ' + (st.auto_nudge ? 'st-ok' : 'st-info') + '" data-autonudge="' + (st.auto_nudge ? 'on' : 'off') + '"><div class="slip-h"><div><h3>Automatic nudges: ' + (st.auto_nudge ? 'on' : 'off') + '</h3><p>Cupel sends the "Your next step" email by itself to people who signed up in the last 30 days and have not started: a day after signing up, and one reminder three days later. Two at most, each with an unsubscribe link. Sent from <span class="code">' + esc(st.from) + '</span>' + (st.reply_to ? '; replies come to you.' : '. <b>Set CUPEL_MAIL_REPLY_TO</b> in Netlify so replies reach you.') + '</p></div></div>' +
      '<div class="actions"><button type="button" class="btn sm' + (st.auto_nudge ? ' quiet' : ' seal') + '" data-act="deskAuto" data-on="' + (st.auto_nudge ? '0' : '1') + '"' + (st.auto_nudge ? '' : ' data-confirm="Switch on automatic nudges? Cupel starts emailing people who signed up and have not started, within 5 minutes."') + '>' + (st.auto_nudge ? 'Switch off' : 'Switch on') + '</button>' +
      '<span class="muted" style="font-size:14px">Last 7 days: ' + esc(st.sent_7d) + ' sent (' + esc(st.auto_7d) + ' automatic), ' + esc(st.failed_7d) + ' failed. ' + esc(st.opted_out) + ' unsubscribed.</span></div>' +
      ((st.recent || []).length ? '<details><summary>Recent emails</summary><ul style="font-size:14px">' + st.recent.map((x) => '<li>' + fmtTime(x.at) + ': ' + esc(x.to) + ', "' + esc(x.subject) + '" ' + (x.auto ? '(automatic) ' : '') + (x.status === 'failed' ? '<b>failed</b>: ' + esc(x.error || '') : 'sent') + '</li>').join('') + '</ul></details>' : '') + '</div>'
    : '<div class="notice" data-autonudge="unconfigured"><b>Send from Cupel, and automatic nudges:</b> add RESEND_API_KEY (and CUPEL_MAIL_FROM, CUPEL_MAIL_REPLY_TO) in Netlify and redeploy. Until then this desk opens Gmail drafts.</div>';
  return '<div class="head"><div><h1>Email desk</h1><p>' + (can ? 'Send to people straight from Cupel: it fills in each person\'s name, field and best-fit role, adds an unsubscribe line, and records the email. Gmail drafts still work.' : 'Write to people from your own Gmail. Cupel fills in each person\'s name, field and best-fit role and opens the draft; nothing is sent until you press Send in Gmail. Then mark it as sent here, and People shows when you last wrote.') + '</p></div></div>' + status +
    '<div class="slip st-info" data-desk><h3 style="margin-top:0">Who</h3><div class="bgchips">' + segs + '</div><h3>What</h3><div class="bgchips">' + tpls + '</div>' +
    '<label class="fld" style="margin-top:12px">Subject<input type="text" name="deskSubject" maxlength="300" value="' + esc(d.subject) + '"></label>' +
    '<label class="fld">Message<textarea name="deskBody" rows="14">' + esc(d.body) + '</textarea><small>Filled in for each person: {first_name}, {field}, {next_step} (their best-fit role and its link), {tasks_link}, {app_link}, {my_name}.</small></label>' +
    (list.length ? '<details><summary>Preview for ' + esc(list[0].full_name) + '</summary><pre class="desk-pre" data-desk-preview data-user="' + esc(list[0].id) + '">' + esc(deskFill(d.subject, list[0], cat) + '\n\n' + deskFill(d.body, list[0], cat)) + '</pre></details>' : '') + '</div>' +
    (list.length ? '<div class="actions" style="margin:14px 0">' + (can ? '<button type="button" class="btn seal" data-act="deskSendAll" data-confirm="Send this email from Cupel to everyone ticked? Each person gets their own copy with their name.">Send to all ticked from Cupel</button>' : '') + '<button type="button" class="btn' + (can ? ' quiet' : '') + '" data-act="deskBcc">One draft to all ticked (Bcc)</button>' + (can ? '' : '<button type="button" class="btn quiet" data-act="deskLogAll">Mark all ticked as sent</button>') + '</div>' +
      '<div class="tblwrap"><table class="tbl"><thead><tr><th>Person</th><th>Field</th><th>Last emailed</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
      : '<p class="muted" data-desk-empty>Nobody in this group yet.</p>');
};
function deskSave() {
  const box = document.querySelector('[data-desk]'); if (!box || !S.desk) return;
  S.desk.subject = box.querySelector('[name=deskSubject]').value; S.desk.body = box.querySelector('[name=deskBody]').value;
}
document.addEventListener('input', (e) => {
  if (!e.target.closest('[data-desk]')) return;
  deskSave(); const pre = document.querySelector('[data-desk-preview]'); if (!pre) return;
  const p = deskPerson(pre.dataset.user); if (p) pre.textContent = deskFill(S.desk.subject, p, S.deskCat) + '\n\n' + deskFill(S.desk.body, p, S.deskCat);
});
const deskPerson = (id) => (S.deskPeople || []).find((p) => p.id === id);
const deskTicked = () => [...document.querySelectorAll('[data-desk-row] input[name=pick]:checked')].map((x) => deskPerson(x.value)).filter(Boolean);
const deskAgain = () => VIEWS.admin('email');
const needSubject = () => { if (!S.desk.subject.trim()) throw new Error('Write a subject first.'); };
ACTS.deskSeg = async (d) => { deskSave(); S.desk.seg = d.seg; await deskAgain(); };
ACTS.deskTpl = async (d) => { deskSave(); const t = DESK_TPL[d.tpl]; Object.assign(S.desk, { tpl: d.tpl, subject: t[1], body: t[2] }); await deskAgain(); };
ACTS.deskOpen = async (d) => {   // opens at once, inside the click, so the browser allows the new tab
  deskSave(); needSubject(); const p = deskPerson(d.user); if (!p) return;
  window.open(gmailUrl({ to: p.email, subject: deskFill(S.desk.subject, p, S.deskCat), body: deskFill(S.desk.body, p, S.deskCat) }), '_blank', 'noopener');
};
ACTS.deskBcc = async () => {
  deskSave(); needSubject(); const ps = deskTicked(); if (!ps.length) throw new Error('Tick at least one person.');
  window.open(gmailUrl({ to: S.me.profile.email, bcc: ps.map((p) => p.email).join(','), subject: deskFill(S.desk.subject, null, S.deskCat), body: deskFill(S.desk.body, null, S.deskCat) }), '_blank', 'noopener');
  toast('Gmail draft opened to ' + ps.length + ' in Bcc, with the general wording (no names or personal roles).');
};
// 2.8: send from Cupel: each person gets their own filled-in email (50 per request); people who unsubscribed are skipped
async function deskSendTo(ps) {
  const msgs = ps.filter((p) => !p.email_opt_out_at).map((p) => ({ user_id: p.id, subject: deskFill(S.desk.subject, p, S.deskCat), body: deskFill(S.desk.body, p, S.deskCat) }));
  if (!msgs.length) throw new Error('Everyone ticked has unsubscribed.');
  const tot = { sent: 0, failed: 0, skipped: ps.length - msgs.length, errors: [] };
  for (let i = 0; i < msgs.length; i += 50) {
    const r = await api('POST', '/admin/emails/send', { messages: msgs.slice(i, i + 50), template: S.desk.tpl });
    tot.sent += r.sent; tot.failed += r.failed; tot.skipped += r.skipped; tot.errors.push(...(r.errors || []));
  }
  return tot;
}
ACTS.deskSend = async (d) => {
  deskSave(); needSubject(); const p = deskPerson(d.user); if (!p) return;
  const r = await deskSendTo([p]);
  if (r.failed) throw new Error('Not sent: ' + (r.errors[0] || 'the email service refused it'));
  toast(r.sent ? 'Sent to ' + p.full_name + '.' : 'Skipped: ' + p.full_name + ' has unsubscribed.'); await deskAgain();
};
ACTS.deskSendAll = async () => {
  deskSave(); needSubject(); const ps = deskTicked(); if (!ps.length) throw new Error('Tick at least one person.');
  const r = await deskSendTo(ps);
  toast('Sent: ' + r.sent + (r.failed ? '. Failed: ' + r.failed + ' (' + r.errors[0] + ')' : '') + (r.skipped ? '. Skipped (unsubscribed): ' + r.skipped : '') + '.'); await deskAgain();
};
ACTS.deskAuto = async (d) => { await api('POST', '/admin/emails/auto', { on: d.on === '1' }); toast(d.on === '1' ? 'Automatic nudges on. The first go out within 5 minutes to anyone due.' : 'Automatic nudges off.'); await deskAgain(); };
ACTS.deskLog = async (d) => { deskSave(); needSubject(); await api('POST', '/admin/emails/log', { user_ids: [d.user], subject: S.desk.subject.trim(), template: S.desk.tpl }); toast('Recorded as emailed.'); await deskAgain(); };
ACTS.deskLogAll = async () => {
  deskSave(); needSubject(); const ps = deskTicked(); if (!ps.length) throw new Error('Tick at least one person.');
  const r = await api('POST', '/admin/emails/log', { user_ids: ps.map((p) => p.id), subject: S.desk.subject.trim(), template: S.desk.tpl });
  toast('Recorded as emailed: ' + r.recorded + '.'); await deskAgain();
};
ACTS.role = async (d) => { await api('POST', '/admin/roles', { user_id: d.user, role: d.role, action: d.action }); await after('Role updated.'); };
FORMS.assign = async (f, v) => { await api('POST', '/admin/assignments', { expert_id: f.dataset.expert, template_id: v.template, due_at: v.due ? new Date(v.due + 'T23:59:00').toISOString() : null }); await after('Assessment assigned.'); };
ADMIN.assessments = async () => {
  const [list, people, G] = await Promise.all([api('GET', '/admin/assignments'), api('GET', '/admin/people'), api('GET', '/admin/assessment-gradings').catch(() => null)]);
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
    return '<div class="slip ' + slipCls(a.decision ? a.decision.outcome : a.status) + '" data-asg="' + esc(a.id) + '"><div class="slip-h"><div><h3>' + esc(a.expert_name) + ': ' + esc(a.title) + '</h3><p>Submission ' + short(a.id) + ', assigned ' + fmtDate(a.assigned_at) + (a.submitted_at ? ', submitted ' + fmtDate(a.submitted_at) : '') + '</p></div>' + stamp(a.status) + '</div>' +
      '<p class="muted" style="font-size:14px">' + (a.origin === 'self' ? 'Started by the candidate' : 'Set by an administrator') + (a.preflight_done ? ', preflight confirmed' : ', preflight not yet confirmed') + (a.checks && a.checks.flags ? ', ' + a.checks.flags.length + ' check flag(s)' : '') + (a.hint && a.hint.found !== undefined ? ', key hint ' + a.hint.found + ' of ' + a.hint.of + ' (suggests ' + a.hint.suggested + ')' : '') + '.</p>' +
      (a.status === 'assigned' && !a.submitted_at ? '<div class="actions"><button type="button" class="btn sm quiet" data-act="removeAssessment" data-id="' + esc(a.id) + '" data-confirm="' + esc('Remove this assessment for ' + a.expert_name + '? ' + (a.started_at ? 'They have started it: their saved draft answers are deleted too. ' : '') + 'This cannot be undone; the audit log keeps a record.') + '">Remove assessment</button></div>' : '') +
      (a.answers ? '<details><summary>Answers</summary>' + Object.entries(a.answers).map(([k, val]) => '<h3 style="margin-top:10px">' + esc(k) + '</h3><div class="answer">' + esc(val) + '</div>').join('') + checksHtml(a.checks, 'Automated checks') + hintHtml(a.hint) + '</details>' : '') +
      (reviews || pickers || ag ? '<section>' + pickers + reviews + agreementHtml(ag) + (a.adjudication ? '<div class="notice">Adjudicated ' + fmtDate(a.adjudication.decided_at) + ': ' + esc(a.adjudication.notes) + '</div>' : '') + adj + decide + '</section>' : '') +
      (a.decision ? '<section><dl class="facts"><div><dt>Decision</dt><dd>' + stamp(a.decision.outcome) + '</dd></div><div><dt>Weighted score</dt><dd class="num">' + Number(a.decision.weighted_score).toFixed(3) + '</dd></div><div><dt>Passport</dt><dd>' + (a.passport_code ? verifyLink(a.passport_code) : 'none') + '</dd></div></dl>' + issue + pstat + '</section>' : '') + gradingPanel(a.id, G) + '</div>';
  }).join('');
  const on = G && G.on;
  const sw = G ? '<div class="notice" style="margin-bottom:14px"><b>Automatic grading: ' + (on ? 'on' : 'off') + '.</b> ' + (on ? 'Claude grades every submission against the rubric and the answer key, decides, and issues the passport on a pass. You audit: overturn any decision within 14 days.' : 'Submissions wait for two reviewers, as before.') +
    (G.ai ? '' : ' <span class="err">The Anthropic key is not set, so nothing is graded automatically.</span>') + ' <button class="btn sm quiet" data-act="assessAuto" data-on="' + (on ? 'false' : 'true') + '" data-confirm="' + (on ? 'Switch automatic grading off? New submissions will wait for reviewers.' : 'Switch automatic grading on? Claude decides new submissions.') + '">' + (on ? 'Switch off' : 'Switch on') + '</button></div>' : '';
  return '<div class="head"><div><h1>Assessments</h1><p>' + (on ? 'Graded and decided by Claude against the rubric and answer key; you audit and can overturn within 14 days.' : 'Two independent reviews, adjudication when they disagree, then a decision and passport.') + ' Each step is checked in the database and written to the audit log.</p></div></div>' + sw + (slips || empty('No assessments assigned yet. Assign one from the People tab.'));
};
ACTS.removeAssessment = async (d) => { await api('POST', '/admin/assignments/' + d.id + '/remove'); await after('Assessment removed.'); };
FORMS.reviewers = async (f, v) => { await api('POST', '/admin/assignments/' + f.dataset.id + '/reviewers', { reviewer_1: v.r1, reviewer_2: v.r2 }); await after('Reviewers assigned.'); };
FORMS.adjudicate = async (f, v) => { const scores = {}; for (const [k, val] of Object.entries(v)) if (k.startsWith('s:')) scores[k.slice(2)] = Number(val); await api('POST', '/admin/assignments/' + f.dataset.id + '/adjudicate', { scores, notes: v.notes }); await after('Adjudication recorded.'); };
// 2.5.2: suspend, reinstate or revoke any passport (assessment or starter) from People, with a reason the audit log keeps
function passportStatusForm(x) {
  if (!x.code || x.status === 'revoked' || String(x.code).startsWith('CPA-')) return '';
  const next = x.status === 'active' ? [['suspended', 'Suspend'], ['revoked', 'Revoke']] : [['active', 'Reinstate'], ['revoked', 'Revoke']];
  return '<details class="pstat"><summary style="font-size:13.5px">Change status</summary><form data-form="passportStatus" data-code="' + esc(x.code) + '" class="inline"><label class="fld" style="flex:0 0 150px">New status<select name="status">' +
    next.map((n) => opt(n[0], n[1])).join('') + '</select></label><label class="fld">Reason (kept in the activity log)<input type="text" name="reason" required minlength="10" maxlength="1000" placeholder="For example: AI-generated work on task S-0012, second case"></label>' +
    '<button class="btn sm" type="submit" data-confirm="Change this passport? Paid work in its field opens or closes for this person at once, and the public verification page shows the new status.">Save</button><p class="err" role="alert" style="flex-basis:100%"></p></form></details>';
}
// 2.6: the automatic grading panel under each assessment (filled after the tab renders)
function gradingPanel(aid, G) {
  const g = G && G.gradings && G.gradings[aid]; const q = G && G.queue && G.queue[aid];
  if (!g) {
    if (q && q.state === 'cupel') return '<div class="notice urgent" style="margin-top:10px"><b>Held for you:</b> ' + esc((q.held && q.held.reason) || 'the automatic grading could not decide') + '. Decide it with reviewers as usual, or <button class="btn sm" data-act="gradeNow" data-id="' + esc(aid) + '">grade it again</button>.' +
      (q.held && q.held.readings ? '<details><summary>The readings</summary><table class="tbl"><thead><tr><th>Grader</th><th>Outcome</th><th>Scores</th><th>Summary</th></tr></thead><tbody>' + q.held.readings.filter((x) => x.scores).map((x) => '<tr><td>' + esc(provName(x.provider)) + (x.second_opinion ? ' (second opinion)' : '') + '</td><td>' + esc(x.outcome || '') + '</td><td class="code">' + esc(Object.entries(x.scores).map(([k, n]) => k + ' ' + n).join(', ')) + '</td><td>' + esc(x.summary || '') + '</td></tr>').join('') + '</tbody></table></details>' : '') + '</div>';
    if (q) return '<div class="notice" style="margin-top:10px">' + (q.state === 'failed' ? '<b>Automatic grading failed</b> (' + esc(q.attempts) + ' of 4 tries' + (q.error ? ': ' + esc(q.error) : '') + '). ' + (q.attempts < 4 ? 'It is tried again within 5 minutes.' : '') + ' <button class="btn sm" data-act="gradeNow" data-id="' + esc(aid) + '">Queue it again</button>' : '<b>It is being graded now</b> (' + esc(q.state) + ').') + '</div>';
    return '';
  }
  const crit = Object.entries(g.scores || {}).map(([k, x]) => '<tr><td>' + esc(k) + '</td><td class="num">' + esc(x) + '</td><td>' + esc((g.notes || {})[k] || '') + '</td></tr>').join('');
  return '<details open style="margin-top:12px"><summary><b>Automatic grading:</b> ' + stamp(g.outcome) + ' weighted ' + esc(Number(g.weighted_score).toFixed(3)) + ' · ' + esc(g.readings) + ' reading' + (g.readings > 1 ? 's (averaged)' : '') + ' · ' + esc(g.model || '') + ' · confidence ' + esc(g.confidence || '-') + (g.overturned_at ? ' · <b>overturned by you</b>' : '') + '</summary>' +
    '<p>' + esc(g.summary || '') + '</p><p class="muted" style="font-size:14px">Planted defects found: ' + esc((g.found || []).join(', ') || 'none') + '. False claims: ' + esc((g.false_claims || []).length) + ((g.false_claims || []).length ? ' (' + g.false_claims.map((x) => esc(x.claim)).join('; ') + ')' : '') + '.' + (g.passport ? ' Passport ' + verifyLink(g.passport.code) + ' ' + stamp(g.passport.status) : '') + '</p>' +
    '<div class="tblwrap"><table class="tbl"><thead><tr><th>Criterion</th><th>Score</th><th>Evidence</th></tr></thead><tbody>' + crit + '</tbody></table></div>' +
    '<details><summary>Feedback the candidate sees</summary><p style="white-space:pre-wrap">' + esc(g.feedback || '') + '</p></details>' +
    (g.can_overturn ? '<form data-form="overturnGrading" data-id="' + esc(aid) + '" class="inline" style="margin-top:8px"><label class="fld" style="flex:0 0 170px">Change the decision to<select name="outcome">' + (g.outcome === 'pass' ? opt('fail', 'Not passed (revoke the passport)') : opt('pass', 'Pass (issue the passport)')) + '</select></label><label class="fld">Reason the candidate will read<input type="text" name="reason" required minlength="15" maxlength="1000"></label><button class="btn sm" type="submit" data-confirm="Change this decision? The candidate is told why, and the passport follows.">Overturn</button><p class="err" role="alert" style="flex-basis:100%"></p></form>' : '<p class="muted" style="font-size:14px">Older than 14 days: no longer overturned here.</p>') + '</details>';
}
ACTS.assessAuto = async (d) => { await api('POST', '/admin/assessments/auto', { on: d.on === 'true' }); await after(d.on === 'true' ? 'Automatic grading is on.' : 'Automatic grading is off. New submissions wait for reviewers.'); };
ACTS.gradeNow = async (d) => { const r = await api('POST', '/admin/assessments/' + d.id + '/grade'); if (r.decision === 'queued') await kickReviewQueue(); await after(r.decision === 'queued' ? 'Queued: Claude is grading it.' : 'This assessment cannot be queued (it was decided).'); };
FORMS.overturnGrading = async (f, v) => { const r = await api('POST', '/admin/assessments/' + f.dataset.id + '/overturn', { outcome: v.outcome, reason: v.reason }); await after(r.outcome === 'pass' ? 'Changed to a pass. Passport ' + (r.passport || '') + ' is active.' : 'Changed to not passed. The passport is revoked.'); };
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
    '<h2>Payments reported by clients</h2><p class="muted">Paid through Cupel\'s PayPal payment link. Find the transaction in PayPal (Activity), check the amount and note, then confirm. The audit log records your name.</p>' +
    ((p.claims || []).filter((c) => c.status === 'open').length ? (p.claims || []).filter((c) => c.status === 'open').map((c) => '<div class="slip st-act"><div class="slip-h"><div><h3>' + esc(c.org) + ': invoice <span class="code">' + esc(c.invoice) + '</span>, ' + money(c.amount_cents, c.currency) + '</h3><p>Reported by ' + esc(c.claimed_by) + ' ' + fmtTime(c.created_at) + '. PayPal transaction ID <span class="code">' + esc(c.reference) + '</span>' + (c.note ? '. Note: ' + esc(c.note) : '') + '</p></div></div>' +
      '<form data-form="confirmPay" data-number="' + esc(c.invoice) + '" data-cents="' + esc(c.amount_cents) + '" data-currency="' + esc(c.currency) + '" class="inline"><label class="fld">PayPal transaction ID<input type="text" name="ref" required value="' + esc(c.reference) + '"></label><button class="btn seal" type="submit" data-confirm="Confirm you found this payment in PayPal for the full amount?">Confirm payment</button><p class="err" role="alert" style="flex-basis:100%"></p></form>' +
      '<form data-form="rejectClaim" data-id="' + esc(c.id) + '" class="inline"><label class="fld">Or reject, with the reason the client will see<input type="text" name="reason" required minlength="5"></label><button class="btn" type="submit">Reject</button><p class="err" role="alert" style="flex-basis:100%"></p></form></div>').join('') : empty('No payments waiting for confirmation.')) +
    '<details><summary>Record a payment you found in PayPal</summary><form data-form="confirmPay" class="inline"><label class="fld">Invoice number<input type="text" name="invoice" required></label><label class="fld">Amount<input type="text" name="amount" required placeholder="750"></label><label class="fld">PayPal transaction ID<input type="text" name="ref" required></label><button class="btn" type="submit" data-confirm="Record this payment? Check the amount in PayPal first.">Record payment</button><p class="err" role="alert" style="flex-basis:100%"></p></form></details>' +
    '<h2>Payments without an invoice</h2><p class="muted">For example payments through the public pay link. Match each to an invoice; Cupel asks PayPal again before recording it.</p>' +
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
// 2.7: the free public Task Check (getcupel.com/check): counts only, never what people pasted, and the two daily limits
ADMIN.checks = async () => {
  const x = await api('GET', '/admin/check-stats');
  const kinds = { coding: 'Coding or RL', eval: 'Eval question', rubric: 'Rubric', review: 'Review item', other: 'Other' };
  const vv = { ship: 'Ship it', fix_first: 'Fix first', rework: 'Rework' };
  const list = (o, names) => Object.keys(o || {}).length ? Object.entries(o).map(([k, n]) => esc(names[k] || k) + ' ' + n).join(', ') : 'none';
  return '<div class="head"><div><h1>Task Check</h1><p>The free check at <a href="/check" target="_blank" rel="noopener">getcupel.com/check</a>. People paste one task, eval question or rubric; Claude checks it in the background with the strong model. What they paste is deleted when the check is done and reports after 24 hours, so this page shows counts only.</p></div></div>' +
    '<dl class="facts"><div><dt>Checks, last 24 hours</dt><dd class="num">' + x.today + ' of ' + x.daily_cap + '</dd></div><div><dt>Finished</dt><dd class="num">' + x.done_today + '</dd></div><div><dt>Failed</dt><dd class="num">' + x.failed_today + '</dd></div><div><dt>Waiting now</dt><dd class="num">' + x.waiting + '</dd></div><div><dt>Tokens, last 24 hours</dt><dd class="num">' + Number(x.tokens_today || 0).toLocaleString() + '</dd></div></dl>' +
    '<p>By kind: ' + list(x.by_kind, kinds) + '. Verdicts: ' + list(x.verdicts, vv) + '. Example reports made: ' + x.examples_today + ' (each example is checked once and then reused).</p>' +
    ((x.errors || []).length ? '<p class="muted" style="font-size:14.5px">Recent reasons a check failed (tried 3 times each): ' + x.errors.map((e) => fmtTime(e.at) + ': <span class="code">' + esc(e.error) + '</span>').join('; ') + '</p>' : '') +
    '<form class="slip st-info" data-form="checkCaps" style="max-width:640px"><h3 style="margin-top:0">Daily limits</h3><p class="muted" style="font-size:14.5px">They cap what the free check can spend on the Anthropic key. A visitor is a salted hash of their network address, never the address.</p>' +
    '<div class="grid"><label class="fld">Checks a day, whole site<input type="number" name="daily" min="0" max="2000" value="' + esc(x.daily_cap) + '" required></label>' +
    '<label class="fld">Checks a day, per visitor<input type="number" name="visitor" min="0" max="50" value="' + esc(x.visitor_cap) + '" required></label></div>' +
    '<div class="actions"><button class="btn" type="submit">Save the limits</button></div></form>';
};
FORMS.checkCaps = async (f, v) => { await api('POST', '/admin/check-caps', { daily: Number(v.daily), visitor: Number(v.visitor) }); await after('Task Check limits saved.'); };
// ---------- start ----------
// ---------- business work (2.3): post work, follow it through Cupel's lifecycle, pay, receive and accept deliveries ----------
// The lifecycle itself lives in the database (docs/v23-lifecycle.md); these screens show where each order and item is,
// who acts next and by when, and offer only the actions the person may take now.
const W_STATE = { draft: ['Draft', 'off'], requested: ['With Cupel for review', 'wait'], returned: ['Returned to you', 'act'], quoted: ['Quote ready', 'act'],
  awaiting_payment: ['Awaiting payment', 'act'], active: ['In progress', 'info'], accepted: ['Complete', 'ok'], closed: ['Closed', 'off'] };
const I_STATE = { priced: ['In the quote', 'off'], open: ['Waiting for a verified expert', 'wait'], in_progress: ['Expert working', 'info'], in_qa: ['In Cupel QA', 'wait'],
  delivered: ['Delivered: your review', 'act'], revision: ['Revision requested', 'wait'], accepted: ['Accepted', 'ok'], cancelled: ['Cancelled', 'off'] };
const ACTOR = { business: 'Your team', cupel: 'Cupel', expert: 'Verified expert', system: 'Cupel system' };
const wStamp = (map, s) => { const x = map[s] || [String(s || ''), 'off']; return '<span class="stamp ' + x[1] + '">' + esc(x[0]) + '</span>'; };
const wCls = (map, s) => ({ ok: 'st-ok', act: 'st-act', wait: 'st-wait', info: 'st-info' }[(map[s] || [])[1]] || '');
const kindName = (k) => (k === 'task' ? 'Task' : k === 'project' ? 'Managed project' : k === 'audit' ? 'Task audit' : 'Pilot');
const dayText = (d) => (d ? fmtDate(d + 'T12:00:00') : '');
function workStepper(o) {
  const at = { draft: 0, returned: 0, requested: 1, quoted: 2, awaiting_payment: 3, active: 4, accepted: 6 }[o.status];
  if (at === undefined) return '';
  return '<ol class="pfbar">' + ['Draft', 'Cupel review', 'Quote', 'Payment', 'In progress', 'Complete'].map((x, i) => '<li class="' + (i < at ? 'done' : i === at ? 'cur' : '') + '"><span>' + (i + 1) + '</span>' + esc(x) + '</li>').join('') + '</ol>';
}
// "accepted automatically in 2 days (Wed 25 Nov, 11:47)": the countdown every delivery shows
function autoText(iso) {
  const ms = new Date(iso) - Date.now(); const h = Math.max(0, Math.round(ms / 3600000));
  const when = new Date(iso).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return (h < 1 ? 'within the hour' : h < 48 ? 'in ' + h + ' hour' + (h === 1 ? '' : 's') : 'in ' + Math.round(h / 24) + ' days') + ' (' + when + ')';
}
function dueBanner(orders) {
  const ds = []; (orders || []).forEach((o) => (o.items || []).forEach((i) => { const d = (i.deliveries || [])[0]; if (i.state === 'delivered' && d && !(d.appeal && d.appeal.status === 'open')) ds.push([d.respond_by, o, i]); }));
  if (!ds.length) return '';
  ds.sort((a, b) => new Date(a[0]) - new Date(b[0])); const [first, o] = ds[0]; const urgent = new Date(first) - Date.now() < 2 * 864e5;
  return '<div class="slip ' + (urgent ? 'st-act' : 'st-wait') + ' duebanner"><div class="slip-h"><div><h3>' + ds.length + (ds.length === 1 ? ' delivery is' : ' deliveries are') + ' waiting for your review</h3><p>The first is accepted automatically <b>' + autoText(first) + '</b> unless you accept it or ask for a revision.</p></div><a class="btn sm seal" href="#order/' + esc(o.id) + '">Review now</a></div></div>';
}
function openClaim(o) { return o.invoice && (o.invoice.claims || []).find((c) => c.status === 'open'); }
// what happens next, who acts and by when
function workNext(o, owner) {
  const q = o.quote; const inv = o.invoice;
  switch (o.status) {
    case 'draft': return 'Finish the request and send it to Cupel. Nothing reaches experts until you have accepted a quote and paid.';
    case 'returned': return 'Cupel asked for changes (below). Edit the request and send it again.';
    case 'requested': return 'Cupel is checking the request against the written standard and pricing it. Cupel replies within one working day' + (o.submitted_at ? ' (sent ' + fmtTime(o.submitted_at) + ').' : '.');
    case 'quoted': return q && q.expired ? 'The quote expired on ' + dayText(q.valid_until) + '. Decline it with a note and Cupel will send a new one.'
      : (owner ? 'Accept the fixed price to receive the invoice, or decline it with a reason.' : 'An owner of the business accepts or declines the quote.') + (q ? ' Valid until ' + dayText(q.valid_until) + '.' : '');
    case 'awaiting_payment': return openClaim(o) ? 'You reported the payment (' + esc(openClaim(o).reference) + '). Cupel checks it with PayPal, and the work starts as soon as it is confirmed.'
      : 'Pay invoice ' + esc(inv ? inv.number : '') + ' to start. The work goes to verified experts the moment the payment is confirmed.';
    case 'active': { const d = o.items.filter((i) => i.state === 'delivered').length;
      return d ? d + (d === 1 ? ' delivery is' : ' deliveries are') + ' waiting for your review. Accept, or ask for a revision against the requirements, within 7 days; after that a delivery is accepted automatically.'
        : 'Verified experts are working on it. Every piece passes Cupel QA before you see it.'; }
    case 'accepted': return 'Complete. Download the deliveries within 90 days; the record stays.';
    case 'closed': return esc(o.closed_reason || 'Closed.');
  }
  return '';
}
function needsYou(o, owner) {
  if (o.status === 'returned' || o.status === 'draft') return true;
  if (owner && o.status === 'quoted' && o.quote && !o.quote.expired) return true;
  if (owner && o.status === 'awaiting_payment' && !openClaim(o)) return true;
  return o.status === 'active' && o.items.some((i) => i.state === 'delivered');
}
// tells Cupel by email (Netlify form "work-order"); best effort, never blocks the person
function notifyCupel(event, org, o) {
  try {
    const body = new URLSearchParams({ 'form-name': 'work-order', event, business: org || '', title: (o && o.title) || '', order: o && o.id ? String(o.id).slice(0, 8) : '', link: location.origin + '/app#admin/work' });
    fetch('/', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString(), keepalive: true }).catch(() => {});
  } catch (e) { /* the request is recorded either way; the email is a courtesy */ }
}

function businessWelcome() {
  return '<div class="wrap"><div class="hero"><div><p class="eyebrow">Cupel for businesses</p><h1>Expert work, delivered to a written standard.</h1>' +
    '<p>Describe the outcome. Cupel checks the request, prices it, and verified experts do the work. Every piece passes Cupel QA before you see it, and you accept it against the requirements you wrote. You pay Cupel once, up front; nothing is billed by the hour.</p></div>' +
    '<ol class="howsteps"><li><b>Write it</b>A task in benchmark form, or a project brief.</li><li><b>Cupel review</b>Checked against the standard, priced within a working day.</li><li><b>Pay once</b>A fixed quote: expert pay plus Cupel\'s fee, shown line by line.</li><li><b>Verified experts</b>Only passport holders in the field take it on.</li><li><b>QA, then you</b>Cupel reviews it; you accept or ask for a revision.</li></ol></div>' +
    '<div class="slip st-info" style="max-width:760px"><h2 style="margin-top:0">Open a business account</h2><form data-form="createBusiness"><div class="grid">' +
    '<label class="fld">Business name<input type="text" name="name" required maxlength="200"></label><label class="fld">Website<input type="text" name="website" maxlength="300" placeholder="example.com"></label>' +
    '<label class="fld">Country<input type="text" name="country" required maxlength="60"></label><label class="fld">Email for invoices<input type="email" name="billing_email" required maxlength="200"></label>' +
    '<label class="fld wide">What you do, in a line or two (optional)<textarea name="about" maxlength="1000"></textarea></label></div>' +
    termsBox() +
    '<p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit">Open the account</button><span class="muted" style="font-size:14px">You become its owner and can add colleagues.</span></div></form></div></div>';
}
function termsBox() {
  return '<details class="terms"><summary>Cupel business terms (' + esc(CupelKit.BUSINESS_TERMS_VERSION) + ')</summary><div class="termsbody">' + CupelKit.BUSINESS_TERMS.map((x) => '<h4>' + esc(x[0]) + '</h4><p>' + esc(x[1]) + '</p>').join('') +
    '<p><a href="/terms/business" target="_blank" rel="noopener">Open the terms on their own page</a> · <a href="/disputes" target="_blank" rel="noopener">Disputes and appeals</a></p></div></details>' +
    '<label class="check"><input type="checkbox" name="terms" required> I accept the Cupel business terms for this business: payment first, automatic acceptance after 7 days, two revisions per item, appeals and arbitration, and Cupel\'s fee.</label>';
}
FORMS.businessTerms = async (f, v) => { if (v.terms !== 'on') throw new Error('Tick the box to accept the terms.'); await api('POST', '/business/' + f.dataset.org + '/terms', { version: CupelKit.BUSINESS_TERMS_VERSION }); await after('Terms accepted.'); };
function termsUpdate(org, w) {
  return '<div class="slip st-act"><h3 style="margin-top:0">The Cupel business terms have been updated</h3><p>An owner accepts the new version (' + esc(CupelKit.BUSINESS_TERMS_VERSION) + ') before accepting the next quote. Work already paid for continues under the version you accepted.</p>' +
    '<form data-form="businessTerms" data-org="' + esc(org.id) + '">' + termsBox() + '<p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit">Accept the updated terms</button></div></form></div>';
}
FORMS.createBusiness = async (f, v) => {
  if (v.terms !== 'on') throw new Error('Read and accept the business terms to open the account.');
  const r = await api('POST', '/business', { name: v.name, website: v.website || null, country: v.country, billing_email: v.billing_email, about: v.about || null, terms_version: CupelKit.BUSINESS_TERMS_VERSION });
  notifyCupel('New business account', v.name, null);
  location.hash = '#client/' + r.org_id; await after('Business account opened. Post your first piece of work.');
};
FORMS.businessProfile = async (f, v) => { await api('PUT', '/business/' + f.dataset.org + '/profile', { website: v.website || null, country: v.country, billing_email: v.billing_email, about: v.about || null }); await after('Business details saved.'); };

// the request form: a task in benchmark form, or a project brief
function workForm(kind, o, doms) {
  const s = (o && o.spec) || {}; const x = o || { confidential: true };
  const part = (n, title, hint) => '<h3 class="fpart"><span>' + n + '</span>' + esc(title) + (hint ? ' <small>' + esc(hint) + '</small>' : '') + '</h3>';
  const common = '<div class="grid"><label class="fld wide">Title<input type="text" name="title" required minlength="5" maxlength="160" value="' + esc(x.title || '') + '" placeholder="' + (kind === 'task' ? 'For example: Fix ISO date parsing in our ingest script' : 'For example: Build 50 SQL evaluation tasks') + '"></label>' +
    '<label class="fld wide">One-line summary<input type="text" name="summary" required minlength="10" maxlength="400" value="' + esc(s.summary || '') + '"></label>' +
    '<label class="fld">Field<select name="domain_id">' + doms.map((d) => opt(d.id, d.name, d.id === x.domain_id)).join('') + '</select></label>' +
    '<label class="fld">Wanted by (optional)<input type="date" name="wanted_by" value="' + esc(x.wanted_by || '') + '"></label>' +
    '<label class="fld">Budget in dollars (optional)<input type="text" name="budget" value="' + (x.budget_cents ? x.budget_cents / 100 : '') + '" placeholder="Helps Cupel size it"></label>' +
    '<label class="check wide"><input type="checkbox" name="confidential"' + (x.confidential !== false ? ' checked' : '') + '> Confidential: experts confirm confidentiality before starting and never see your business name</label></div>';
  const body = kind === 'task'
    ? part(1, 'Basics') + common +
      part(2, 'Problem statement', 'what to build or solve') + '<label class="fld"><textarea class="tall" name="instructions" required minlength="20" aria-label="Problem statement">' + esc(s.instructions || '') + '</textarea></label>' +
      part(3, 'Context', 'optional background') + '<label class="fld"><textarea name="context" aria-label="Context">' + esc(s.context || '') + '</textarea></label>' +
      part(4, 'Requirements', 'one per line; numbered R1, R2 and checked before anything is submitted') + '<label class="fld"><textarea class="tall" name="requirements" required aria-label="Requirements" placeholder="parse() returns timezone-aware datetimes for +HH:MM and Z&#10;test_ingest.py covers at least five formats and passes">' + esc((s.requirements || []).map((r) => r.text || r).join('\n')) + '</textarea></label>' +
      part(5, 'Examples and test cases', 'optional: inputs and expected outputs') + '<label class="fld"><textarea name="examples" aria-label="Examples" style="font-family:var(--mono,monospace)">' + esc(s.examples || '') + '</textarea></label>' +
      part(6, 'Constraints', 'optional: versions, libraries, limits') + '<label class="fld"><textarea name="constraints" aria-label="Constraints">' + esc(s.constraints || '') + '</textarea></label>' +
      part(7, 'What to hand in') + '<div class="grid"><label class="fld wide">Deliverable<textarea name="deliverable" required minlength="10">' + esc(s.deliverable || '') + '</textarea></label>' +
      '<label class="fld">Files it must contain, one per line<textarea name="files" placeholder="ingest.py&#10;test_ingest.py">' + esc((s.required_files || []).join('\n')) + '</textarea></label></div>' +
      part(8, 'Acceptance criteria', 'one per line, with a weight: criterion | 40') + '<label class="fld"><textarea name="criteria" required aria-label="Acceptance criteria" placeholder="All formats parse correctly | 70&#10;Readable tests | 30">' + esc((s.criteria || []).map((c) => c.criterion + (c.weight ? ' | ' + c.weight : '')).join('\n')) + '</textarea></label>'
    : part(1, 'Basics') + common +
      part(2, 'The outcome', 'what you need when it is done') + '<label class="fld"><textarea class="tall" name="outcome" required minlength="30" aria-label="Outcome">' + esc(s.outcome || '') + '</textarea></label>' +
      part(3, 'Scope and volume', 'how much, which kinds, what is out of scope') + '<label class="fld"><textarea name="scope" required minlength="20" aria-label="Scope and volume">' + esc(s.scope || '') + '</textarea></label>' +
      part(4, 'How you will judge it', 'one acceptance criterion per line') + '<label class="fld"><textarea name="acceptance" required minlength="20" aria-label="Acceptance">' + esc(s.acceptance || '') + '</textarea></label>' +
      part(5, 'Milestones', 'optional') + '<label class="fld"><textarea name="milestones" aria-label="Milestones">' + esc(s.milestones || '') + '</textarea></label>' +
      part(6, 'Context', 'optional background') + '<label class="fld"><textarea name="context" aria-label="Context">' + esc(s.context || '') + '</textarea></label>';
  return '<form data-form="workOrder" data-kind="' + kind + '"' + (o ? ' data-id="' + esc(o.id) + '"' : '') + ' data-org="' + esc(o ? o.org_id : '') + '">' + body +
    '<h3 class="fpart"><span>+</span>Input file <small>optional, up to 4 MB: data, a repository snapshot, examples</small></h3><label class="fld"><input type="file" name="attachment">' +
    (o && o.attachment ? '<small>Now: ' + esc(o.attachment.name) + ' (' + kbytes(o.attachment.size) + ') <label class="check" style="display:inline-flex"><input type="checkbox" name="noattachment"> remove</label></small>' : '<small>Do not upload personal data you are not allowed to share.</small>') + '</label>' +
    '<p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit" value="send">Save and send to Cupel</button><button class="btn" type="submit" value="draft">Save as draft</button></div></form>';
}
FORMS.workOrder = async (f, v, intent) => {
  const kind = f.dataset.kind; const org = f.dataset.org || (S.bizOrg || '');
  const spec = kind === 'task' ? { summary: v.summary, instructions: v.instructions, context: v.context, requirements: lines(v.requirements), examples: v.examples, constraints: v.constraints,
    deliverable: v.deliverable, required_files: lines(v.files), criteria: lines(v.criteria) }
    : { summary: v.summary, outcome: v.outcome, scope: v.scope, acceptance: v.acceptance, milestones: v.milestones, context: v.context };
  const body = { kind, title: v.title, domain_id: v.domain_id, wanted_by: v.wanted_by || null, budget_cents: v.budget ? dollarsToCents(v.budget) : null, confidential: v.confidential === 'on', spec };
  const file = f.querySelector('input[name=attachment]').files[0];
  if (file && file.size > 4 * 1048576) throw new Error('The file is ' + kbytes(file.size) + '. The limit is 4 MB.');
  const id = f.dataset.id ? (await api('PUT', '/business/orders/' + f.dataset.id, body)).id : (await api('POST', '/business/' + org + '/orders', body)).id;
  if (file) await api('POST', '/business/orders/' + id + '/attachment', { file_name: file.name, data_b64: await readFileB64(file) });
  else if (v.noattachment === 'on') await api('POST', '/business/orders/' + id + '/attachment', { remove: true });
  if (intent === 'send') { await api('POST', '/business/orders/' + id + '/submit'); notifyCupel('Work sent for review', S.bizName || '', { id, title: v.title }); }
  location.hash = '#order/' + id;
  await after(intent === 'send' ? 'Sent to Cupel. Cupel replies within one working day.' : 'Draft saved.');
};

function orderCard(o, owner) {
  const items = o.items || []; const doneN = items.filter((i) => i.state === 'accepted').length; const live = items.filter((i) => i.state !== 'cancelled').length;
  return '<div class="slip ' + wCls(W_STATE, o.status) + '"><div class="slip-h"><div><h3><a href="#order/' + esc(o.id) + '">' + esc(o.title) + '</a></h3><p>' + esc(kindName(o.kind)) + ' · ' + esc(o.domain || '') + ' · started ' + fmtDate(o.created_at) +
    (live ? ' · ' + doneN + ' of ' + live + ' item' + (live === 1 ? '' : 's') + ' accepted' : '') + (o.quote && o.status !== 'draft' ? ' · ' + money(o.quote.amount_cents, o.quote.currency) : '') + '</p></div>' + wStamp(W_STATE, o.status) + '</div>' +
    '<p style="margin:4px 0 10px">' + workNext(o, owner) + '</p>' + (() => { const ds = (o.items || []).filter((i) => i.state === 'delivered').map((i) => i.deliveries[0].respond_by).sort(); return ds.length ? '<p class="autoaccept">Accepted automatically ' + autoText(ds[0]) + '</p>' : ''; })() +
    '<a class="btn sm' + (needsYou(o, owner) ? ' seal' : '') + '" href="#order/' + esc(o.id) + '">' + (needsYou(o, owner) ? 'Open and act' : 'Open') + '</a></div>';
}

VIEWS.client = async (sub) => {
  const [orgs, cat] = await Promise.all([api('GET', '/client'), catalog()]);
  if (!orgs.length) return main(businessWelcome());
  const org = orgs.find((o) => o.id === sub) || orgs[0]; const owner = org.my_role === 'owner'; const w = org.work || { orders: [] };
  S.bizOrg = org.id; S.bizName = org.name;
  const doms = (cat.domains || []).filter((d) => d.readiness !== 'configured');
  const nav = orgs.length > 1 ? '<div class="subnav">' + orgs.map((o) => '<a href="#client/' + esc(o.id) + '" aria-current="' + (o.id === org.id) + '">' + esc(o.name) + '</a>').join('') + '</div>' : '';
  const prof = w.profile;
  const needs = w.orders.filter((o) => needsYou(o, owner));
  const running = w.orders.filter((o) => !needs.includes(o) && ['requested', 'quoted', 'awaiting_payment', 'active'].includes(o.status));
  const past = w.orders.filter((o) => ['accepted', 'closed'].includes(o.status));
  const post = !prof ? '<div class="notice" style="margin-bottom:14px"><b>Add your business details to post work.</b> They go on your invoices.</div>' + profileForm(org, prof) :
    '<h2>Post work</h2><div class="two-cta"><details' + (w.orders.length ? '' : ' open') + '><summary><b>A task</b>: one well-defined piece of work for one verified expert, written like a benchmark task</summary><div class="slip st-info">' + workForm('task', null, doms).replace('data-org=""', 'data-org="' + esc(org.id) + '"') + '</div></details>' +
      '<details><summary><b>A managed project</b>: a larger outcome Cupel breaks into tasks and delivers end to end</summary><div class="slip st-info">' + workForm('project', null, doms).replace('data-org=""', 'data-org="' + esc(org.id) + '"') + '</div></details></div>';
  const legacy = org.projects.length ? '<h2>Task audits and pilots</h2>' + org.projects.map((p) => projectSlip(p, owner, false)).join('') : '';
  main('<div class="wrap">' + nav + '<div class="head"><div><h1>' + esc(org.name) + '</h1><p>' + stamp(org.my_role) + ' ' + org.members.length + ' member(s)' + (prof ? ' · ' + esc(prof.country) + (prof.website ? ' · ' + esc(prof.website.replace(/^https?:\/\//, '')) : '') : '') + '</p></div></div>' +
    dueBanner(w.orders) + (prof && owner && prof.terms_version !== w.terms_version ? termsUpdate(org, w) : '') +
    (needs.length ? '<h2>Needs you</h2>' + needs.map((o) => orderCard(o, owner)).join('') : '') +
    (running.length ? '<h2>In progress</h2>' + running.map((o) => orderCard(o, owner)).join('') : '') +
    (!w.orders.length ? '<div class="notice" style="margin-bottom:14px">How it works: you write the work, Cupel checks and prices it within a working day, you pay the fixed quote, verified experts do it, Cupel QA reviews every piece, and you accept it against your requirements (or ask for up to two revisions). Price = expert pay + Cupel\'s ' + esc(w.fee_pct) + '% fee, shown line by line.</div>' : '') +
    post +
    (past.length ? '<details><summary>Complete and closed (' + past.length + ')</summary>' + past.map((o) => orderCard(o, owner)).join('') + '</details>' : '') +
    legacy + invoicesTable(org) + teamHtml(org, owner) + (owner && prof ? '<details><summary>Business details</summary>' + profileForm(org, prof) + '</details>' : '') +
    '<details><summary>Request a task audit or a two-week pilot instead</summary><div class="slip st-info"><form data-form="requestProject" data-org="' + esc(org.id) + '"><div class="grid">' +
    '<label class="fld">Title<input type="text" name="title" maxlength="200" required></label><label class="fld">Kind<select name="kind">' + opt('audit', 'Task audit') + opt('pilot', 'Two-week pilot') + '</select></label>' +
    '<label class="fld wide">Brief<textarea name="brief" required minlength="30"></textarea></label></div><p class="err" role="alert"></p><div class="actions"><button class="btn" type="submit">Send request</button></div></form></div></details></div>');
};
function profileForm(org, p) {
  p = p || {};
  return '<div class="slip st-info" style="max-width:760px"><form data-form="businessProfile" data-org="' + esc(org.id) + '"><div class="grid"><label class="fld">Website<input type="text" name="website" value="' + esc(p.website || '') + '" maxlength="300"></label>' +
    '<label class="fld">Country<input type="text" name="country" required value="' + esc(p.country || '') + '" maxlength="60"></label><label class="fld">Email for invoices<input type="email" name="billing_email" required value="' + esc(p.billing_email || '') + '"></label>' +
    '<label class="fld wide">About<textarea name="about" maxlength="1000">' + esc(p.about || '') + '</textarea></label></div><p class="err" role="alert"></p><div class="actions"><button class="btn" type="submit">Save details</button></div></form></div>';
}
function invoicesTable(org) {
  const titles = Object.fromEntries(org.projects.map((p) => [p.id, p.title]).concat(((org.work && org.work.orders) || []).map((o) => [o.id, o.title])));
  if (!org.invoices.length) return '';
  return '<h2>Invoices</h2><div class="tblwrap"><table class="tbl stack"><thead><tr><th>Invoice</th><th>For</th><th>Amount</th><th>Status</th><th>Issued</th><th></th></tr></thead><tbody>' +
    org.invoices.map((i) => '<tr><td class="code" data-label="Invoice">' + esc(i.number) + '</td><td data-label="For">' + (titles[i.project_id] ? '<a href="#order/' + esc(i.project_id) + '">' + esc(titles[i.project_id]) + '</a>' : 'General') + '</td><td class="num" data-label="Amount">' + money(i.amount_cents, i.currency) + '</td><td data-label="Status">' + stamp(i.status) +
      (i.payments.length ? '<div class="muted" style="font-size:13px">PayPal ' + esc(i.payments[0].provider_ref) + '</div>' : '') + claimLine(i) + '</td><td data-label="Issued">' + fmtDate(i.created_at) + '</td><td>' +
      (i.status === 'issued' && !(i.claims || []).some((c) => c.status === 'open') ? payButton(i.number, i.currency, i.amount_cents, 'inv') : '') + '</td></tr>').join('') + '</tbody></table></div>' +
    '<p class="muted" style="font-size:14.5px">An invoice shows as paid once Cupel has matched your payment with PayPal\'s records.</p>';
}
function payButton(number, currency, amount, where) {
  return '<button class="btn sm seal" data-act="pay" data-box="pp-' + where + '-' + esc(number) + '" data-number="' + esc(number) + '" data-currency="' + esc(currency) + '" data-amount="' + esc(amount) + '">Pay</button><div id="pp-' + where + '-' + esc(number) + '" style="min-width:220px;margin-top:8px"></div>';
}
function teamHtml(org, owner) {
  return '<h2>Team</h2><div class="tblwrap"><table class="tbl stack"><thead><tr><th>Name</th><th>Email</th><th>Role</th></tr></thead><tbody>' + org.members.map((m) => '<tr><td data-label="Name">' + esc(m.full_name) + '</td><td data-label="Email">' + esc(m.email) + '</td><td data-label="Role">' + stamp(m.role) + '</td></tr>').join('') + '</tbody></table></div>' +
    (owner ? '<form data-form="addMember" data-org="' + esc(org.id) + '" class="inline" style="max-width:720px"><label class="fld">Colleague\'s email<input type="email" name="email" required></label><label class="fld" style="flex:0 0 150px">Role<select name="role">' + opt('member', 'Member') + opt('owner', 'Owner') + '</select></label><button class="btn" type="submit">Add</button><p class="err" role="alert" style="flex-basis:100%"></p></form><p class="muted" style="font-size:14px">Members post work, follow it and accept deliveries. Owners also accept quotes, pay and cancel. A colleague needs a Cupel account first.</p>' : '');
}

// the spec as written by the business
function specHtml(o) {
  const s = o.spec || {}; const para = (t) => '<p style="white-space:pre-wrap">' + esc(t) + '</p>'; const sec = (t, b) => '<div class="tb-sec"><h4>' + esc(t) + '</h4>' + b + '</div>';
  if (o.kind === 'task') {
    const total = (s.criteria || []).reduce((n, c) => n + (Number(c.weight) || 0), 0) || 1;
    return '<div class="brief">' + sec('Problem statement', para(s.instructions || '')) + (s.context ? sec('Context', para(s.context)) : '') +
      sec('Requirements', '<ol class="reqs">' + (s.requirements || []).map((r) => '<li><span class="rid">' + esc(r.id) + '</span>' + esc(r.text) + '</li>').join('') + '</ol>') +
      (s.examples ? sec('Examples and test cases', '<pre class="mat" tabindex="0">' + esc(s.examples) + '</pre>') : '') + (s.constraints ? sec('Constraints', para(s.constraints)) : '') +
      sec('What to hand in', para(s.deliverable || '') + ((s.required_files || []).length ? '<p class="muted" style="font-size:14.5px">Files: ' + s.required_files.map((f) => '<span class="code">' + esc(f) + '</span>').join(', ') + '</p>' : '')) +
      sec('Acceptance criteria', '<table class="tbl"><tbody>' + (s.criteria || []).map((c) => '<tr><td>' + esc(c.criterion) + '</td><td class="num">' + Math.round((Number(c.weight) || 0) * 100 / total) + '%</td></tr>').join('') + '</tbody></table>') + '</div>';
  }
  return '<div class="brief">' + sec('The outcome', para(s.outcome || '')) + sec('Scope and volume', para(s.scope || '')) + sec('How it will be judged', para(s.acceptance || '')) +
    (s.milestones ? sec('Milestones', para(s.milestones)) : '') + (s.context ? sec('Context', para(s.context)) : '') + '</div>';
}
function quoteHtml(o, owner, forAdmin, termsOld) {
  const q = o.quote; if (!q) return '';
  const feeLabel = 'Cupel QA and management (' + q.fee_pct + '%)';
  const rows = (q.lines || []).map((l) => '<tr><td data-label="Item">' + esc(l.title) + ' <span class="muted code" style="font-size:13px">' + esc(l.code) + '</span></td><td class="num" data-label="Expert pay">' + money(l.pay_cents, q.currency) + '</td><td class="num" data-label="' + esc(feeLabel) + '">' + money(l.fee_cents, q.currency) + '</td><td class="num" data-label="Total"><b>' + money(l.pay_cents + l.fee_cents, q.currency) + '</b></td></tr>').join('');
  const actions = !forAdmin && q.status === 'proposed' && o.status === 'quoted' ? (termsOld ? '<p class="muted">Accept the updated business terms above, then accept or decline this quote.</p>' : owner ?
    '<div class="actions">' + (q.expired ? '' : '<button class="btn seal" data-act="workQuote" data-id="' + esc(q.id) + '" data-confirm="Accept this quote of ' + money(q.amount_cents, q.currency) + '? Cupel issues the invoice; the work starts when it is paid.">Accept and get the invoice</button>') + '</div>' +
    '<form data-form="workQuoteDecline" data-id="' + esc(q.id) + '" class="inline" style="margin-top:8px"><label class="fld">Or decline, telling Cupel why<input type="text" name="reason" required minlength="5" maxlength="1000" placeholder="For example: we need it within a week"></label><button class="btn" type="submit">Decline</button><p class="err" role="alert" style="flex-basis:100%"></p></form>'
    : '<p class="muted">An owner of the business accepts or declines the quote.</p>') : '';
  return '<section><h3>Quote ' + stamp(q.status === 'proposed' ? (q.expired ? 'expired' : 'proposed') : q.status) + '</h3><p style="white-space:pre-wrap">' + esc(q.message) + '</p>' +
    '<div class="tblwrap"><table class="tbl stack"><thead><tr><th>Item</th><th class="num">Expert pay</th><th class="num">' + esc(feeLabel) + '</th><th class="num">Total</th></tr></thead><tbody>' + rows +
    '<tr><td data-label="Item"><b>Fixed price</b></td><td class="num" data-label="Expert pay">' + money(q.expert_cents, q.currency) + '</td><td class="num" data-label="' + esc(feeLabel) + '">' + money(q.fee_cents, q.currency) + '</td><td class="num" data-label="Total"><b>' + money(q.amount_cents, q.currency) + '</b></td></tr></tbody></table></div>' +
    '<p class="muted" style="font-size:14px">Valid until ' + dayText(q.valid_until) + '. Includes Cupel QA on every piece and up to two revision rounds per item within the written requirements. Paid once, before work starts.</p>' + actions + '</section>';
}
const ITEM_STEPS = ['Published', 'Expert working', 'Cupel QA', 'Delivered', 'Accepted'];
function itemTimeline(i) {
  const at = { priced: -1, open: 0, in_progress: 1, in_qa: 2, delivered: 3, revision: 3, accepted: 5, cancelled: -1 }[i.state];
  if (at < 0) return '';
  return '<ol class="pfbar">' + ITEM_STEPS.map((x, n) => '<li class="' + (n < at ? 'done' : n === at ? 'cur' : '') + '"><span>' + (n + 1) + '</span>' + esc(x) + '</li>').join('') + '</ol>';
}
function itemCard(i, o, forAdmin) {
  const d = (i.deliveries || [])[0]; const left = 2 - (i.rounds_used || 0);
  let body = itemTimeline(i);
  if (i.state === 'open') body += '<p class="muted">Published ' + fmtTime(i.published_at) + '. Only passport holders in this field can take it; one expert at a time.</p>';
  if (i.state === 'in_progress') body += '<p>A verified expert' + (i.passport ? ' (passport ' + verifyLink(i.passport) + ')' : '') + ' is ' + (i.revising ? 'revising it' : 'working on it') + (i.due_at ? '; due ' + fmtTime(i.due_at) : '') + '.</p>';
  if (i.state === 'in_qa') body += '<p>Handed in' + (i.passport ? ' by ' + verifyLink(i.passport) : '') + '. Cupel QA is reviewing it against every requirement before you see it.</p>';
  if (i.state === 'cancelled') body += '<p>' + esc(i.cancel_reason || 'Cancelled') + '. Its price (' + money(i.line_cents, 'USD') + ') is refunded.</p>';
  if (d) {
    body += '<section><h3>' + (d.round ? 'Delivery after revision ' + esc(d.round) : 'Delivery') + ' <span class="muted" style="font-size:14px;font-weight:500">' + fmtTime(d.delivered_at) + (i.passport ? ' · by ' + verifyLink(i.passport) : '') + '</span></h3>' +
      '<div class="notice"><b>Cupel QA:</b> ' + esc(d.qa_note) + '</div>' +
      (d.ai_used === true ? '<p data-declared="ai"><b>AI tools used by the expert:</b> ' + esc(d.tools || 'declared') + '. The expert checked and rewrote the work, as your order allows.</p>' : d.ai_used === false ? '<p class="muted" data-declared="none">The expert declared no AI tools.</p>' : '') +
      (d.file_available ? '<p><button class="btn sm" data-act="workDownload" data-kind="delivery" data-id="' + esc(d.id) + '">Download ' + esc(d.file_name) + '</button> <span class="muted" style="font-size:14px">' + kbytes(d.size_bytes) + '</span></p>' : '<p class="muted">The file was deleted 90 days after the work was decided.</p>') +
      (d.status === 'accepted' ? '<p>' + (d.auto ? 'Accepted automatically when the 7-day review window ended (' + fmtDate(d.decided_at) + ').' : d.ruling ? '<b>Cupel\'s ruling on the revision request:</b> ' + esc(d.ruling) : 'Accepted ' + fmtDate(d.decided_at) + '.') + '</p>' : '') +
      (d.status === 'revision_requested' ? '<p>You asked for a revision on ' + esc((d.revision_requirements || []).join(', ')) + ': "' + esc(d.revision_reason) + '". Cupel decides within one working day whether it goes back to the expert (72 hours) or is outside the written requirements.</p>' : '') +
      (d.appeal ? appealHtml(d.appeal) : '') +
      (d.status === 'delivered' && !(d.appeal && d.appeal.status === 'open') ? '<div class="notice autobar' + (new Date(d.respond_by) - Date.now() < 2 * 864e5 ? ' urgent' : '') + '"><b>Accepted automatically ' + autoText(d.respond_by) + '</b> unless ' + (forAdmin ? 'the business accepts it or asks for a revision.' : 'you accept it or ask for a revision.') + (d.reminded_day6_at ? ' Reminder sent on day 6.' : d.reminded_day5_at ? ' Reminder sent on day 5.' : '') + '</div>' : '') +
      (!forAdmin && d.status === 'delivered' ? '' +
        '<div class="actions"><button class="btn seal" data-act="workAccept" data-id="' + esc(d.id) + '" data-confirm="Accept this delivery? The expert is paid and the item is closed.">Accept the delivery</button></div>' +
        (left > 0 ? '<details><summary>Ask for a revision (' + left + ' of 2 left)</summary><form data-form="workRevision" data-id="' + esc(d.id) + '"><p class="muted" style="font-size:14.5px">A revision is about the written requirements. Choose the ones the work does not meet and say exactly what fails; anything new is a new order.</p>' +
          '<fieldset class="reqpick">' + (i.requirements || []).map((r) => '<label class="check"><input type="checkbox" name="r:' + esc(r.id) + '"> <b>' + esc(r.id) + '</b> ' + esc(r.text) + '</label>').join('') + '</fieldset>' +
          '<label class="fld">What fails, and how you checked<textarea name="reason" required minlength="30" maxlength="4000"></textarea></label><p class="err" role="alert"></p><div class="actions"><button class="btn" type="submit" data-confirm="Send this revision request to Cupel?">Request a revision</button></div></form></details>'
          : '<p class="muted">Both revision rounds are used. Accept it, or appeal below.</p>') : '') +
      (!forAdmin && d.appealable && S.bizOwner ? '<details><summary>Appeal ' + (d.ruling ? 'Cupel\'s ruling' : 'this final delivery') + ' (until ' + fmtDate(d.appeal_until) + ')</summary><form data-form="workAppeal" data-id="' + esc(d.id) + '"><p class="muted" style="font-size:14.5px">Cupel re-reviews the work against the written requirements and decides within 5 working days. If upheld, Cupel refunds up to the item\'s price, or redoes it with your agreement.</p>' +
        '<fieldset class="reqpick">' + (i.requirements || []).map((r) => '<label class="check"><input type="checkbox" name="r:' + esc(r.id) + '"> <b>' + esc(r.id) + '</b> ' + esc(r.text) + '</label>').join('') + '</fieldset>' +
        '<label class="fld">Why the work does not meet them, and how you checked (at least 50 characters)<textarea name="reason" required minlength="50" maxlength="4000"></textarea></label><p class="err" role="alert"></p><div class="actions"><button class="btn" type="submit" data-confirm="File this appeal? Cupel decides within 5 working days.">File the appeal</button></div></form></details>' : '') +
      '<p class="muted" style="font-size:14px;margin-top:8px"><a href="/disputes" target="_blank" rel="noopener">How revisions, disputes and appeals work</a></p></section>';
    if ((i.deliveries || []).length > 1) body += '<details><summary>Earlier deliveries (' + (i.deliveries.length - 1) + ')</summary>' + i.deliveries.slice(1).map((x) => '<p>' + fmtTime(x.delivered_at) + ': ' + esc(x.qa_note) + (x.revision_reason ? '<br><span class="muted">Revision asked on ' + esc((x.revision_requirements || []).join(', ')) + ': ' + esc(x.revision_reason) + '</span>' : '') + (x.file_available ? ' <button class="linkish" data-act="workDownload" data-kind="delivery" data-id="' + esc(x.id) + '">download</button>' : '') + '</p>').join('') + '</details>';
  }
  return '<div class="slip ' + wCls(I_STATE, i.state) + '"><div class="slip-h"><div><h3>' + esc(i.title) + ' <span class="muted code" style="font-size:14px">' + esc(i.code) + '</span></h3><p>' + money(i.line_cents, 'USD') + ' · ' + esc(i.hours_allowed) + ' hours for the expert' + (i.rounds_used ? ' · ' + i.rounds_used + ' revision(s) used' : '') + '</p></div>' + wStamp(I_STATE, i.state) + '</div>' + body + (forAdmin ? forAdmin(i) : '') + '</div>';
}
function appealHtml(a) {
  if (a.status === 'open') return '<div class="slip st-wait" style="margin:8px 0"><b>Appeal filed ' + fmtDate(a.filed_at) + '</b> on ' + esc((a.requirements || []).join(', ')) + ': "' + esc(a.reason) + '". Cupel decides within 5 working days; meanwhile the item is not accepted automatically.</div>';
  return '<div class="slip ' + (a.status === 'upheld' ? 'st-ok' : 'st-info') + '" style="margin:8px 0"><b>Appeal ' + (a.status === 'upheld' ? 'upheld' : 'not upheld') + '</b> (' + fmtDate(a.decided_at) + ')' + (a.refund_cents ? ': ' + money(a.refund_cents, 'USD') + ' refunded' : '') + '. ' + esc(a.decision || '') + '</div>';
}
FORMS.workAppeal = async (f, v) => {
  const reqs = Object.keys(v).filter((k) => k.startsWith('r:')).map((k) => k.slice(2));
  if (!reqs.length) throw new Error('Choose the requirement(s) the work does not meet.');
  await api('POST', '/business/deliveries/' + f.dataset.id + '/appeal', { reason: v.reason, requirements: reqs });
  notifyCupel('Appeal filed on ' + reqs.join(', '), S.bizName, null);
  await after('Appeal filed. Cupel decides within 5 working days.');
};
FORMS.workNote = async (f, v) => { await api('POST', '/business/orders/' + f.dataset.id + '/notes', { text: v.text }); if (!f.dataset.admin) notifyCupel('Note from the business: ' + v.text.slice(0, 120), S.bizName, { id: f.dataset.id, title: '' }); await after('Note added.'); };
function noteForm(o, admin) {
  return '<form data-form="workNote" data-id="' + esc(o.id) + '"' + (admin ? ' data-admin="1"' : '') + ' class="inline" style="margin:10px 0"><label class="fld">' + (admin ? 'Write to the business (they see it in the log)' : 'Write to Cupel (a question, a change, a request to cancel an unstarted item)') + '<input type="text" name="text" required minlength="5" maxlength="2000"></label><button class="btn" type="submit">Send note</button><p class="err" role="alert" style="flex-basis:100%"></p></form>';
}
function eventsHtml(o, forAdmin) {
  if (!(o.events || []).length) return '';
  return '<details' + (forAdmin ? '' : ' open') + '><summary>What happened (' + o.events.length + ')</summary><ol class="evlog">' + o.events.map((e) => '<li><time>' + fmtTime(e.at) + '</time><b>' + esc(ACTOR[e.actor] || e.actor) + (e.task ? ' · ' + esc(e.task) : '') + '</b><span>' + esc(e.note) + '</span></li>').join('') + '</ol></details>';
}

VIEWS.order = async (id) => {
  const [orgs, cat] = await Promise.all([api('GET', '/client'), catalog()]);
  let org = null; let o = null;
  for (const g of orgs) { const x = ((g.work && g.work.orders) || []).find((y) => y.id === id); if (x) { org = g; o = x; break; } }
  if (!o) return main('<div class="wrap">' + empty('That work order was not found. <a href="#client">Back to Business</a>') + '</div>');
  const owner = org.my_role === 'owner'; S.bizOrg = org.id; S.bizName = org.name; S.bizOwner = owner;
  const doms = (cat.domains || []).filter((d) => d.readiness !== 'configured');
  const termsOld = owner && org.work && org.work.profile && org.work.profile.terms_version !== org.work.terms_version;
  let html = '<p><a href="#client/' + esc(org.id) + '">' + esc(org.name) + '</a></p><div class="head"><div><h1>' + esc(o.title) + '</h1><p>' + esc(kindName(o.kind)) + ' · ' + esc(o.domain || '') + (o.confidential ? ' · confidential' : '') +
    (o.wanted_by ? ' · wanted by ' + dayText(o.wanted_by) : '') + (o.budget_cents ? ' · budget ' + money(o.budget_cents, 'USD') : '') + '</p></div>' + wStamp(W_STATE, o.status) + '</div>' + workStepper(o) +
    '<div class="notice next" style="margin:10px 0 16px"><b>Next:</b> ' + workNext(o, owner) + '</div>';
  if (o.status === 'returned' && o.cupel_note) html += '<div class="slip st-act"><h3 style="margin-top:0">Cupel asked for changes</h3><p style="white-space:pre-wrap">' + esc(o.cupel_note) + '</p></div>';
  if (o.last_decline && o.status === 'requested') html += '<p class="muted">You declined the last quote: "' + esc(o.last_decline.reason) + '". Cupel is preparing a new one.</p>';
  if (o.status === 'draft' || o.status === 'returned') {
    html += '<div class="actions" style="margin-bottom:10px"><button class="btn seal" data-act="workSubmit" data-id="' + esc(o.id) + '">Send to Cupel</button></div>' +
      '<details open><summary>Edit the request</summary><div class="slip st-info">' + workForm(o.kind, o, doms) + '</div></details>';
  }
  if (o.status === 'requested') html += '<div class="actions"><button class="btn quiet" data-act="workWithdraw" data-id="' + esc(o.id) + '" data-confirm="Take this back to edit it? Cupel stops reviewing it until you send it again.">Withdraw to edit</button></div>';
  if (o.status === 'quoted' && termsOld) html += termsUpdate(org, org.work);
  if (o.quote && ['quoted', 'awaiting_payment', 'active', 'accepted'].includes(o.status)) html += '<div class="slip">' + quoteHtml(o, owner, false, termsOld) + '</div>';
  if (o.invoice && o.status === 'awaiting_payment') {
    const inv = o.invoice; const c = openClaim(o);
    html += '<div class="slip st-act"><div class="slip-h"><div><h3>Invoice <span class="code">' + esc(inv.number) + '</span></h3><p>' + money(inv.amount_cents, inv.currency) + ', issued ' + fmtDate(inv.created_at) + '. Pay it by PayPal or card.</p></div>' + stamp(inv.status) + '</div>' +
      (c ? '<p class="muted">Payment reported (' + esc(c.reference) + '): Cupel is checking it with PayPal.</p>' : owner ? payButton(inv.number, inv.currency, inv.amount_cents, 'order') : '<p class="muted">An owner of the business pays the invoice.</p>') +
      ((inv.claims || []).find((x) => x.status === 'rejected') && !c ? '<p class="err">' + esc(inv.claims.find((x) => x.status === 'rejected').note.replace(/^.*Rejected: /, 'Not found: ')) + '</p>' : '') + '</div>';
  }
  if (o.invoice && o.invoice.status === 'paid' && o.status !== 'awaiting_payment') html += '<p class="muted">Invoice ' + esc(o.invoice.number) + ' paid' + (o.invoice.paid_ref ? ' (PayPal ' + esc(o.invoice.paid_ref) + ')' : '') + (o.activated_at ? '; work started ' + fmtTime(o.activated_at) : '') + '.</p>';
  if ((o.items || []).length && o.status !== 'draft' && o.status !== 'returned') html += '<h2>Items</h2>' + o.items.map((i) => itemCard(i, o, null)).join('');
  if (o.refund_owed_cents || (o.refunds || []).length) html += '<div class="notice">' + (o.refund_owed_cents ? money(o.refund_owed_cents, 'USD') + ' is owed back to you for cancelled items; Cupel refunds it through PayPal. ' : '') + (o.refunds || []).map((r) => money(r.amount_cents, 'USD') + ' refunded ' + fmtDate(r.recorded_at) + ' (' + esc(r.reference) + ')').join('; ') + '</div>';
  if (o.status !== 'draft' && o.status !== 'returned') html += '<details><summary>The request as written</summary>' + specHtml(o) + '</details>';
  if (o.attachment) html += '<p><button class="btn sm" data-act="workDownload" data-kind="brief" data-id="' + esc(o.id) + '">Download ' + esc(o.attachment.name) + '</button> <span class="muted" style="font-size:14px">the input file you attached</span></p>';
  html += aiChecksHtml(o, owner) + aiHelpHtml(o, owner);
  if (o.status !== 'draft') html += noteForm(o, false);
  html += eventsHtml(o, false);
  if (owner && ['draft', 'requested', 'returned', 'quoted', 'awaiting_payment'].includes(o.status)) html += '<details><summary>Cancel this work</summary><form data-form="workCancel" data-id="' + esc(o.id) + '" class="inline"><label class="fld">Reason<input type="text" name="reason" required minlength="5" maxlength="300"></label><button class="btn" type="submit" data-confirm="Cancel this work? Any unpaid invoice is voided.">Cancel the work</button><p class="err" role="alert" style="flex-basis:100%"></p></form></details>';
  main('<div class="wrap">' + html + '</div>');
};
// 2.5.2: AI checks on an order are off unless an owner allows them
function aiChecksHtml(o, owner) {
  if (o.status === 'closed') return '';
  const on = Boolean(o.ai_checks_ok);
  return '<div class="slip ' + (on ? 'st-info' : '') + '" id="aichecks"><div class="slip-h"><div><h3>AI checks: ' + (on ? 'allowed' : 'off') + '</h3><p>' +
    (on ? 'Cupel may use Anthropic\'s Claude, through its API, to check the work on this order against your requirements. Cupel still reviews every item by hand, and nothing an AI writes is delivered to you.'
        : 'Cupel checks the work on this order by hand. Your task text and the experts\' work are not sent to any AI service.') +
    ' <a href="/ai-policy" target="_blank" rel="noopener">AI-use policy</a></p></div></div>' +
    (owner ? '<div class="actions"><button class="btn sm' + (on ? ' quiet' : '') + '" data-act="workAiChecks" data-id="' + esc(o.id) + '" data-on="' + (on ? '0' : '1') + '"' +
        (on ? '' : ' data-confirm="Allow AI checks on this order? Cupel may then send your task text and the experts\' work to Anthropic\'s API to check it. You can switch this off at any time."') + '>' + (on ? 'Switch AI checks off' : 'Allow AI checks') + '</button></div>'
      : '<p class="muted" style="font-size:14px">An owner of the business can change this.</p>') + '</div>';
}
// 2.8: AI help on an order: off unless an owner allows experts to use AI tools (declared on each delivery)
function aiHelpHtml(o, owner) {
  if (o.status === 'closed') return '';
  const on = Boolean(o.ai_help_ok);
  return '<div class="slip ' + (on ? 'st-info' : '') + '" id="aihelp"><div class="slip-h"><div><h3>AI help for experts: ' + (on ? 'allowed' : 'off') + '</h3><p>' +
    (on ? 'Experts may use AI tools on this order. They check every part, run the code themselves and put the work in their own words, and each delivery says which tools were used.'
        : 'Experts do the work on this order without AI tools. Choose this if you train models and cannot have model output in your data.') +
    ' <a href="/ai-policy" target="_blank" rel="noopener">AI-use policy</a></p></div></div>' +
    (owner ? '<div class="actions"><button class="btn sm' + (on ? ' quiet' : '') + '" data-act="workAiHelp" data-id="' + esc(o.id) + '" data-on="' + (on ? '0' : '1') + '"' +
        (on ? '' : ' data-confirm="Allow experts to use AI tools on this order? They declare the tools on each delivery. Your material may then be pasted into AI tools that do not train on it. You can switch this off at any time."') + '>' + (on ? 'Switch AI help off' : 'Allow AI help') + '</button></div>'
      : '<p class="muted" style="font-size:14px">An owner of the business can change this.</p>') + '</div>';
}
ACTS.workAiHelp = async (d) => { await api('POST', '/business/orders/' + d.id + '/ai-help', { on: d.on === '1' }); await after(d.on === '1' ? 'AI help allowed on this order.' : 'AI help switched off. Experts work without AI tools.'); };
ACTS.workAiChecks = async (d) => { await api('POST', '/business/orders/' + d.id + '/ai-checks', { on: d.on === '1' }); await after(d.on === '1' ? 'AI checks allowed on this order.' : 'AI checks switched off. Cupel checks this work by hand.'); };
ACTS.workSubmit = async (d) => { await api('POST', '/business/orders/' + d.id + '/submit'); notifyCupel('Work sent for review', S.bizName, { id: d.id, title: document.querySelector('h1') ? document.querySelector('h1').textContent : '' }); await after('Sent to Cupel. Cupel replies within one working day.'); };
ACTS.workWithdraw = async (d) => { await api('POST', '/business/orders/' + d.id + '/withdraw'); await after('Taken back. Edit it and send it again.'); };
ACTS.workQuote = async (d) => { const r = await api('POST', '/business/quotes/' + d.id + '/decision', { accept: true }); notifyCupel('Quote accepted, invoice ' + r.invoice, S.bizName, null); await after('Quote accepted. Invoice ' + r.invoice + ' is ready to pay.'); };
FORMS.workQuoteDecline = async (f, v) => { await api('POST', '/business/quotes/' + f.dataset.id + '/decision', { accept: false, reason: v.reason }); notifyCupel('Quote declined: ' + v.reason, S.bizName, null); await after('Declined. Cupel will reply.'); };
FORMS.workCancel = async (f, v) => { await api('POST', '/business/orders/' + f.dataset.id + '/cancel', { reason: v.reason }); notifyCupel('Work cancelled: ' + v.reason, S.bizName, null); await after('Cancelled.'); };
ACTS.workAccept = async (d) => { await api('POST', '/business/deliveries/' + d.id + '/decision', { accept: true }); await after('Delivery accepted. Thank you.'); };
FORMS.workRevision = async (f, v) => {
  const reqs = Object.keys(v).filter((k) => k.startsWith('r:')).map((k) => k.slice(2));
  if (!reqs.length) throw new Error('Choose the requirement(s) the work does not meet.');
  await api('POST', '/business/deliveries/' + f.dataset.id + '/decision', { accept: false, reason: v.reason, requirements: reqs });
  notifyCupel('Revision requested on ' + reqs.join(', '), S.bizName, null);
  await after('Revision requested. Cupel replies within one working day.');
};
ACTS.workDownload = async (d) => {
  const f = await api('GET', '/business/files/' + d.kind + '/' + d.id);
  const bin = atob(f.b64); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: /\.zip$/i.test(f.file_name) ? 'application/zip' : 'application/octet-stream' }));
  const a = document.createElement('a'); a.href = url; a.download = f.file_name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
};

// ---------- the owner: business work ----------
ADMIN.work = async () => {
  const [w, b, cat] = await Promise.all([api('GET', '/admin/work'), api('GET', '/admin/tasks'), catalog()]);
  const doms = (cat.domains || []).filter((d) => d.readiness !== 'configured'); const projects = b.projects || [];
  const byId = Object.fromEntries(b.tasks.map((t) => [t.id, t])); const c = w.counts || {};
  const facts = '<dl class="facts"><div><dt>Requests to review</dt><dd class="num">' + esc(c.to_review || 0) + '</dd></div><div><dt>Revision requests</dt><dd class="num">' + esc(c.revisions || 0) + '</dd></div>' +
    '<div><dt>Awaiting payment</dt><dd class="num">' + esc(c.awaiting_payment || 0) + '</dd></div><div><dt>Payments reported</dt><dd class="num">' + (c.payments_reported ? '<a href="#admin/payments">' + esc(c.payments_reported) + '</a>' : '0') + '</dd></div>' +
    '<div><dt>Unclaimed over 7 days</dt><dd class="num">' + esc(c.unclaimed_7d || 0) + '</dd></div><div><dt>Refunds owed</dt><dd class="num">' + esc(c.refunds_owed || 0) + '</dd></div>' +
    '<div><dt>Appeals to decide</dt><dd class="num">' + esc(c.appeals || 0) + '</dd></div><div><dt>Reminders to send</dt><dd class="num">' + esc(c.reminders || 0) + '</dd></div></dl>' +
    '<details><summary>Fee: ' + esc(w.fee_pct) + '% of expert pay</summary><form data-form="workFee" class="inline"><label class="fld">Cupel fee, percent of expert pay<input type="number" name="pct" min="0" max="100" value="' + esc(w.fee_pct) + '" required></label><button class="btn" type="submit">Save</button><p class="err" role="alert" style="flex-basis:100%"></p></form><p class="muted" style="font-size:14px">Applies to quotes sent from now on.</p></details>';
  const head = (o) => '<div class="slip-h"><div><h3>' + esc(o.title) + ' <span class="muted" style="font-size:14px;font-weight:500">' + esc(kindName(o.kind)) + '</span></h3><p>' + esc(o.org) + (o.business ? ' (' + esc(o.business.country) + (o.business.website ? ', ' + esc(o.business.website.replace(/^https?:\/\//, '')) : '') + ', invoices to ' + esc(o.business.billing_email) + ')' : '') +
    ' · ' + esc(o.domain || '') + (o.confidential ? ' · confidential' : '') + ' · AI checks ' + (o.ai_checks_ok ? 'allowed' : 'off') + ' · AI help ' + (o.ai_help_ok ? 'allowed' : 'off') + (o.wanted_by ? ' · wanted by ' + dayText(o.wanted_by) : '') + (o.budget_cents ? ' · budget ' + money(o.budget_cents, 'USD') : '') + (o.submitted_at ? ' · sent ' + fmtTime(o.submitted_at) : '') + '</p></div>' + wStamp(W_STATE, o.status) + '</div>';
  const draftTask = (i) => { const t = byId[i.task_id]; return '<div class="slip"><div class="slip-h"><div><h3>' + esc(i.title) + ' <span class="muted code" style="font-size:14px">' + esc(i.code) + '</span></h3><p>Expert pay ' + money(i.pay_cents, 'USD') + ' + fee = ' + money(Math.round(i.pay_cents * (1 + w.fee_pct / 100)), 'USD') + ' · ' + esc(i.hours_allowed) + ' hours</p></div>' + tStamp('draft') + '</div>' +
    (t ? '<details><summary>Edit the task the expert will see</summary>' + taskForm(t, doms, projects) + '</details>' : '') + '</div>'; };
  const review = (o) => {
    const drafts = (o.items || []).filter((i) => i.state === 'priced');
    const total = drafts.reduce((n, i) => n + Math.round(i.pay_cents * (1 + w.fee_pct / 100)), 0);
    return '<div class="slip st-wait">' + head(o) + '<details open><summary>The request as written</summary>' + specHtml(o) + '</details>' +
      (o.attachment ? '<p><button class="btn sm" data-act="workDownload" data-kind="brief" data-id="' + esc(o.id) + '">Download ' + esc(o.attachment.name) + '</button></p>' : '') +
      (o.last_decline ? '<div class="notice">The business declined the last quote: "' + esc(o.last_decline.reason) + '"</div>' : '') +
      '<h3>1. Turn it into tasks</h3>' + drafts.map(draftTask).join('') + '<div class="actions"><button class="btn" data-act="workTask" data-id="' + esc(o.id) + '">' + (drafts.length ? 'Add another task from the request' : 'Create a draft task from the request') + '</button></div>' +
      (drafts.length ? '<h3>2. Send the fixed quote</h3><form data-form="workQuoteSend" data-id="' + esc(o.id) + '"><p>' + drafts.length + ' item(s): expert pay ' + money(drafts.reduce((n, i) => n + i.pay_cents, 0), 'USD') + ' + ' + esc(w.fee_pct) + '% = <b>' + money(total, 'USD') + '</b></p>' +
        '<div class="grid"><label class="fld wide">Message to the business<textarea name="message" required minlength="20" placeholder="What is included, how many experts, timing once paid, what is out of scope"></textarea></label><label class="fld">Valid for (days)<input type="number" name="days" min="1" max="60" value="14"></label></div>' +
        '<p class="err" role="alert"></p><div class="actions"><button class="btn seal" type="submit" data-confirm="Send a fixed quote of ' + money(total, 'USD') + '?">Send the quote</button></div></form>' : '') +
      '<h3>Or</h3><form data-form="workReturn" data-id="' + esc(o.id) + '"><label class="fld">Return it with a question or the changes needed<textarea name="note" required minlength="10"></textarea></label><p class="err" role="alert"></p><div class="actions"><button class="btn" type="submit">Return to the business</button></div></form>' +
      '<form data-form="workDecline" data-id="' + esc(o.id) + '" style="margin-top:8px"><label class="fld">Decline it, with the reason they will read<textarea name="reason" required minlength="10"></textarea></label><p class="err" role="alert"></p><div class="actions"><button class="btn quiet" type="submit" data-confirm="Decline this work? It closes.">Decline</button></div></form>' +
      noteForm(o, true) + eventsHtml(o, true) + '</div>';
  };
  const adminItem = (o) => (i) => {
    const d = (i.deliveries || [])[0]; const a = [];
    if (i.holder) a.push('<p class="muted" style="font-size:14px">Held by <b>' + esc(i.holder.name) + '</b> (' + esc(TASK_STATE[i.holder.status] ? TASK_STATE[i.holder.status][0] : i.holder.status) + ').</p>');
    if (d && d.status === 'revision_requested') a.push('<div class="slip st-act" style="margin-top:8px"><h3 style="margin-top:0">Revision request on ' + esc((d.revision_requirements || []).join(', ')) + '</h3><p>"' + esc(d.revision_reason) + '"</p>' +
      '<form data-form="workRevisionHandle" data-id="' + esc(d.id) + '"><label class="fld">Note (to the expert if sent back; to the business if you rule on it)<textarea name="note"></textarea></label><p class="err" role="alert"></p>' +
      '<div class="actions"><button class="btn seal" type="submit" value="send_back" data-confirm="Send this back to the same expert with 72 hours?">Send back to the expert (72 hours)</button><button class="btn" type="submit" value="rule" data-confirm="Rule that this asks for more than the written requirements? The delivery stands as accepted.">Outside the requirements: rule on it</button></div></form></div>');
    if (o.status === 'active' && ['open', 'priced'].includes(i.state)) a.push('<details><summary>Cancel this item</summary><form data-form="workItemCancel" data-id="' + esc(i.task_id) + '" class="inline"><label class="fld">Reason the business will read<input type="text" name="reason" required minlength="10"></label><button class="btn quiet" type="submit" data-confirm="Cancel this item? Its price is owed back to the business.">Cancel item</button><p class="err" role="alert" style="flex-basis:100%"></p></form></details>');
    return a.join('');
  };
  const running = (o) => '<div class="slip ' + wCls(W_STATE, o.status) + '">' + head(o) +
    (o.status === 'quoted' ? quoteHtml(o, false, true) + '<div class="actions"><button class="btn quiet" data-act="workWithdrawQuote" data-id="' + esc(o.id) + '" data-confirm="Withdraw this quote to change it?">Withdraw the quote</button></div>' : '') +
    (o.status === 'awaiting_payment' && o.invoice ? '<p>Invoice <b class="code">' + esc(o.invoice.number) + '</b> ' + money(o.invoice.amount_cents, 'USD') + ', issued ' + fmtDate(o.invoice.created_at) + (o.invoice.overdue ? ' <b class="err">unpaid for over 30 days</b>: void it under Payments to close the work' : '') + '. ' +
      ((o.invoice.claims || []).some((x) => x.status === 'open') ? '<a href="#admin/payments">A payment is reported: check it in PayPal and confirm it under Payments.</a>' : 'No payment reported yet.') + '</p>' : '') +
    (o.status === 'active' || o.status === 'accepted' ? (o.items || []).map((i) => itemCard(i, o, adminItem(o))).join('') : '') +
    (o.refund_owed_cents ? '<form data-form="workRefund" data-id="' + esc(o.id) + '" class="inline"><label class="fld">Refund owed: ' + money(o.refund_owed_cents, 'USD') + '. Amount refunded in PayPal<input type="text" name="amount" value="' + (o.refund_owed_cents / 100) + '" required></label><label class="fld">PayPal refund ID<input type="text" name="reference" required minlength="4"></label><button class="btn seal" type="submit">Record the refund</button><p class="err" role="alert" style="flex-basis:100%"></p></form>' : '') +
    '<details><summary>The request as written</summary>' + specHtml(o) + '</details>' + noteForm(o, true) + eventsHtml(o, true) + '</div>';
  const by = (st) => w.orders.filter((o) => st.includes(o.status));
  const revisionOrders = w.orders.filter((o) => (o.items || []).some((i) => i.state === 'revision'));
  // reminders: a ready Gmail draft per business, then "Mark sent" (Cupel has no email service of its own yet)
  const reminderMail = (r) => {
    const when = new Date(r.respond_by).toLocaleString('en-GB', { timeZone: 'Africa/Nairobi', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const body = 'Hi ' + r.business + ' team,\n\nThe delivery for "' + r.task_title + '" (' + r.task_code + ') in "' + r.order_title + '" is waiting for your review. If you do nothing, it is accepted automatically on ' + when + ' (Nairobi time).\n\n' +
      'Open it to accept it, or to ask for a revision against the requirements: https://getcupel.com/app#order/' + r.order_id + '\n\nHow revisions and appeals work: https://getcupel.com/disputes\n\nPeter Ndungu\nCupel';
    return 'https://mail.google.com/mail/?view=cm&fs=1&to=' + encodeURIComponent((r.to || []).join(',')) + '&su=' + encodeURIComponent('Cupel: "' + r.task_title + '" is accepted automatically on ' + when) + '&body=' + encodeURIComponent(body);
  };
  const reminders = (w.reminders || []).length ? '<h2>Reminders to send</h2><p class="muted">Day 5 and day 6 of the 7-day review window. Open the draft, send it from your Gmail, then mark it sent; the business sees it in its log.</p>' +
    w.reminders.map((r) => '<div class="slip st-act"><div class="slip-h"><div><h3>Day ' + esc(r.day) + ': ' + esc(r.task_title) + ' <span class="muted code" style="font-size:14px">' + esc(r.task_code) + '</span></h3><p>' + esc(r.business) + ' · ' + esc(r.order_title) + ' · accepted automatically ' + autoText(r.respond_by) + ' · to ' + esc((r.to || []).join(', ')) + '</p></div></div>' +
      '<div class="actions"><a class="btn sm seal" target="_blank" rel="noopener" href="' + esc(reminderMail(r)) + '">Draft the email in Gmail</a><button class="btn sm" data-act="workReminderSent" data-id="' + esc(r.delivery_id) + '" data-day="' + esc(r.day) + '">Mark sent</button></div></div>').join('') : '';
  const appeals = (w.appeals || []).length ? '<h2>Appeals to decide</h2><p class="muted">Decide within 5 working days. Re-review against the written requirements; ask a second verified expert who did not do the work where the field needs it.</p>' +
    w.appeals.map((a) => '<div class="slip st-act"><div class="slip-h"><div><h3>' + esc(a.task_title) + ' <span class="muted code" style="font-size:14px">' + esc(a.task_code) + '</span></h3><p>' + esc(a.business) + ' · ' + esc(a.order_title) + ' · filed ' + fmtTime(a.filed_at) + ' · done by ' + esc(a.holder || '') + '</p></div></div>' +
      '<p><b>On ' + esc((a.requirements || []).join(', ')) + ':</b> "' + esc(a.reason) + '"</p>' + (a.ruling ? '<p class="muted">Your earlier ruling: ' + esc(a.ruling) + '</p>' : '<p class="muted">A final delivery after both revisions; it stays unaccepted until you decide.</p>') +
      '<p><a href="#order/' + esc(a.order_id) + '">Open the order</a></p>' +
      '<form data-form="workAppealDecide" data-id="' + esc(a.id) + '"><div class="grid"><label class="fld wide">Decision and reasons (the business reads this)<textarea name="decision" required minlength="30"></textarea></label>' +
      '<label class="fld">Refund if upheld (up to ' + money(a.max_refund_cents, 'USD') + ')<input type="text" name="refund" value="' + (a.max_refund_cents / 100) + '"></label></div><p class="err" role="alert"></p>' +
      '<div class="actions"><button class="btn seal" type="submit" value="uphold" data-confirm="Uphold this appeal with the refund shown?">Uphold</button><button class="btn" type="submit" value="dismiss" data-confirm="Dismiss this appeal? The item is accepted.">Do not uphold</button></div></form></div>').join('') : '';
  const money_ = '<details><summary>Money: payments, refunds and what is owed</summary><div id="ledger"><p class="muted">Loading the ledger.</p></div><div class="actions"><button class="btn sm" data-act="ledgerLoad">Load the ledger</button><button class="btn sm" data-act="ledgerCsv">Download as CSV</button></div>' +
    '<p class="muted" style="font-size:14px">Every week Cupel checks these refunds and payments against PayPal (scheduled task).</p></details>';
  return '<div class="head"><div><h1>Business work</h1><p>Every request is checked against the written standard and turned into tasks before it is quoted. Nothing reaches experts until the business has paid; every piece passes your QA before the business sees it.</p></div></div>' + facts +
    appeals + reminders +
    '<h2>Requests to review</h2>' + (by(['requested']).length ? by(['requested']).map(review).join('') : empty('No requests waiting.')) +
    (revisionOrders.length ? '<h2>Revision requests</h2>' + revisionOrders.map(running).join('') : '') +
    '<h2>In progress</h2>' + (by(['active']).filter((o) => !revisionOrders.includes(o)).length ? by(['active']).filter((o) => !revisionOrders.includes(o)).map(running).join('') : empty('Nothing in progress.')) +
    '<h2>With the business</h2>' + (by(['quoted', 'awaiting_payment', 'returned']).length ? by(['quoted', 'awaiting_payment', 'returned']).map(running).join('') : empty('Nothing waiting on a business.')) +
    (by(['accepted', 'closed']).length ? '<details><summary>Complete and closed (' + by(['accepted', 'closed']).length + ')</summary>' + by(['accepted', 'closed']).map(running).join('') + '</details>' : '') + money_;
};
ACTS.workReminderSent = async (d) => { await api('POST', '/admin/work/deliveries/' + d.id + '/reminder', { day: Number(d.day) }); await after('Reminder recorded.'); };
FORMS.workAppealDecide = async (f, v, intent) => {
  const upheld = intent === 'uphold';
  await api('POST', '/admin/work/appeals/' + f.dataset.id + '/decision', { upheld, decision: v.decision, refund_cents: upheld && v.refund ? dollarsToCents(v.refund) : 0 });
  await after(upheld ? 'Appeal upheld; the refund is owed.' : 'Appeal not upheld; the item is accepted.');
};
function ledgerCsvRows(l) {
  const rows = [['type', 'date', 'business', 'order', 'invoice', 'reference', 'amount_usd']];
  (l.payments || []).forEach((p) => rows.push(['payment', p.verified_at, p.business, p.order || '', p.invoice, p.provider_ref, (p.amount_cents / 100).toFixed(2)]));
  (l.refunds || []).forEach((r) => rows.push(['refund', r.recorded_at, r.business, r.order, r.invoice || '', r.reference, (-r.amount_cents / 100).toFixed(2)]));
  (l.owed || []).forEach((r) => rows.push(['refund_owed', r.since || '', r.business, r.order, r.invoice || '', '', (-r.owed_cents / 100).toFixed(2)]));
  return rows;
}
ACTS.ledgerLoad = async () => {
  const l = await api('GET', '/admin/work/ledger'); S.ledger = l; const t = l.totals;
  const tbl = (head, rows) => rows.length ? '<div class="tblwrap"><table class="tbl stack"><thead><tr>' + head.map((h) => '<th>' + esc(h) + '</th>').join('') + '</tr></thead><tbody>' + rows.map((r) => '<tr>' + r.map((c, i) => '<td data-label="' + esc(head[i]) + '">' + c + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>' : '<p class="muted">None.</p>';
  document.getElementById('ledger').innerHTML = '<dl class="facts"><div><dt>Paid in</dt><dd class="num">' + money(t.paid_in_cents, 'USD') + '</dd></div><div><dt>Refunded</dt><dd class="num">' + money(t.refunded_cents, 'USD') + '</dd></div><div><dt>Refunds owed</dt><dd class="num">' + money(t.refund_owed_cents, 'USD') + '</dd></div>' +
    '<div><dt>Experts: payable</dt><dd class="num">' + money(t.expert_payable_cents, 'USD') + '</dd></div><div><dt>Experts: held</dt><dd class="num">' + money(t.expert_held_cents, 'USD') + '</dd></div><div><dt>Experts: paid</dt><dd class="num">' + money(t.expert_paid_cents, 'USD') + '</dd></div></dl>' +
    '<h3>Refunds owed</h3>' + tbl(['Business', 'Order', 'Invoice', 'Owed', 'Since'], (l.owed || []).map((r) => [esc(r.business), esc(r.order), '<span class="code">' + esc(r.invoice || '') + '</span>', money(r.owed_cents, 'USD'), fmtDate(r.since)])) +
    '<h3>Refunds recorded</h3>' + tbl(['Date', 'Business', 'Order', 'PayPal refund', 'Amount'], (l.refunds || []).map((r) => [fmtDate(r.recorded_at), esc(r.business), esc(r.order), '<span class="code">' + esc(r.reference) + '</span>', money(r.amount_cents, 'USD')])) +
    '<h3>Payments received</h3>' + tbl(['Date', 'Business', 'Invoice', 'PayPal', 'Amount'], (l.payments || []).map((p) => [fmtDate(p.verified_at), esc(p.business), '<span class="code">' + esc(p.invoice) + '</span>', '<span class="code">' + esc(p.provider_ref) + '</span>', money(p.amount_cents, p.currency)]));
};
ACTS.ledgerCsv = async () => {
  const l = S.ledger || await api('GET', '/admin/work/ledger');
  const csv = ledgerCsvRows(l).map((r) => r.map((c) => '"' + String(c === null || c === undefined ? '' : c).replace(/"/g, '""') + '"').join(',')).join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); const a = document.createElement('a'); a.href = url; a.download = 'cupel-ledger-' + new Date().toISOString().slice(0, 10) + '.csv'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
};
ACTS.workTask = async (d) => { await api('POST', '/admin/work/' + d.id + '/task'); await after('Draft task created from the request. Edit it below, then send the quote.'); };
FORMS.workQuoteSend = async (f, v) => { await api('POST', '/admin/work/' + f.dataset.id + '/quote', { message: v.message, valid_days: Number(v.days) || 14 }); await after('Quote sent to the business.'); };
FORMS.workReturn = async (f, v) => { await api('POST', '/admin/work/' + f.dataset.id + '/return', { note: v.note }); await after('Returned to the business.'); };
FORMS.workDecline = async (f, v) => { await api('POST', '/admin/work/' + f.dataset.id + '/decline', { reason: v.reason }); await after('Declined.'); };
ACTS.workWithdrawQuote = async (d) => { await api('POST', '/admin/work/' + d.id + '/withdraw-quote'); await after('Quote withdrawn. Change the tasks and quote again.'); };
FORMS.workItemCancel = async (f, v) => { await api('POST', '/admin/work/items/' + f.dataset.id + '/cancel', { reason: v.reason }); await after('Item cancelled; the refund is owed.'); };
FORMS.workRefund = async (f, v) => { await api('POST', '/admin/work/' + f.dataset.id + '/refunds', { amount_cents: dollarsToCents(v.amount), reference: v.reference }); await after('Refund recorded.'); };
FORMS.workRevisionHandle = async (f, v, intent) => { await api('POST', '/admin/work/deliveries/' + f.dataset.id + '/revision', { action: intent, note: v.note || '' }); await after(intent === 'rule' ? 'Ruling recorded; the delivery stands.' : 'Sent back to the expert.'); };
FORMS.workFee = async (f, v) => { await api('POST', '/admin/work/settings', { fee_pct: Number(v.pct) }); await after('Fee saved.'); };

// ---------- 2.9: frontier tasks: experts build agent-task bundles; Claude (and, 2.9.2, DeepSeek on the agent-visible files) reviews them; Cupel runs agent trials and sells the hard ones ----------
const F_DOMAINS = [['ml', 'Machine learning'], ['media', 'Media and signal processing'], ['science', 'Experimental science'], ['scicomp', 'Scientific computing'],
  ['astronomy', 'Astronomy'], ['astrophysics', 'Astrophysics'], ['materials', 'Materials science'], ['physics', 'Physics'], ['chemistry', 'Chemistry'],
  ['hardware', 'Hardware'], ['software', 'Software'], ['security', 'Security (defensive)']];
const fDomain = (d) => (F_DOMAINS.find((x) => x[0] === d) || [d, d])[1];
const F_STATE = { queued: ['Waiting for review', 'wait'], needs_changes: ['Sent back: changes needed', 'act'], rejected: ['Not accepted', 'off'],
  trials: ['Review passed: agent trials', 'info'], too_easy: ['Too easy: an agent passed', 'act'], hard: ['Frontier-hard: waiting for Cupel', 'ok'],
  accepted: ['In the catalog', 'ok'], withdrawn: ['Withdrawn', 'off'], stuck: ['Waiting for Cupel', 'wait'] };
const fStamp = (s) => { const x = F_STATE[s] || [s, 'info']; return '<span class="stamp ' + x[1] + '">' + esc(x[0]) + '</span>'; };
const F_DECL = [['original', 'This task is my own original work, built for Cupel.'], ['unpublished', 'It has not been published or given to anyone else, and I will not publish it.'],
  ['no_confidential', 'It holds nothing confidential from an employer, client or another platform, and only synthetic or openly licensed data.'],
  ['rights', 'I give Cupel the exclusive right to license this task; I earn the author share of every sale, and nothing up front.'],
  ['safe', 'It stays within the safety limits: no weapons, no offensive cyber work, no synthesis of hazardous or controlled substances, no biology.']];
const F_CHECKS = [['spec_complete', 'Specification complete'], ['verifier_sound', 'Verifier sound'], ['isolation_ok', 'Isolation'], ['solution_credible', 'Solution credible'],
  ['evidence_ok', 'Evidence'], ['originality_concern', 'Original', true]];
// 2.9.2: DeepSeek's second review, of the agent-visible files only
const F_CHECKS2 = [['spec_complete', 'Specification complete from what the agent sees'], ['answers_exposed', 'No answers exposed to the agent', true], ['originality_concern', 'Original', true]];
function fSecond(d, admin) {
  if (!d) return '';
  if (d.status !== 'done') return admin ? '<p class="muted">' + (d.status === 'off' ? 'DeepSeek\'s second review was switched off: Claude reviewed alone.' : 'DeepSeek\'s second review: DEEPSEEK_API_KEY is not set, so Claude reviewed alone.') + '</p>' : '';
  const ok = (k, inv) => (inv ? !d[k] : !!d[k]);
  const held = Object.entries(d.withheld || {}).map(([k, n]) => k + '/ (' + n + ')').join(', ');
  return '<h4>DeepSeek\'s review <span class="muted">(' + esc(d.model || 'DeepSeek') + '; read instruction.md, task.toml, README.md and environment/ only)</span> ' +
    (d.verdict === 'ready' ? '<span class="stamp ok">Passed</span>' : d.verdict === 'reject' ? '<span class="stamp off">Rejected</span>' : '<span class="stamp act">Objected</span>') + '</h4>' +
    '<p>' + (d.safety === 'unsafe' ? '<b>Outside the safety limits.</b> ' + esc(d.safety_note || '') : '') + ' Expert level ' + esc(d.expert_level) + ' of 5, real-world value ' + esc(d.real_world) + ' of 5.</p>' +
    '<ul class="checklist">' + F_CHECKS2.map(([k, t, inv]) => '<li class="' + (ok(k, inv) ? 'ck-info' : 'ck-hard') + '">' + (ok(k, inv) ? '✓ ' : '✖ ') + esc(t) + '</li>').join('') + '</ul>' +
    ((d.issues || []).length ? '<ul>' + d.issues.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '') +
    (admin ? ['spec_note', 'exposure_note', 'originality_note', 'difficulty_note'].filter((k) => d[k]).map((k) => '<p class="muted"><b>' + esc(k.replace('_note', '')) + ':</b> ' + esc(d[k]) + '</p>').join('') +
      (d.notes ? '<p><b>For Cupel only:</b> ' + esc(d.notes) + '</p>' : '') + '<p class="muted">Files read: ' + esc(d.files_read || 0) + '. Never sent to DeepSeek: ' + esc(held || 'nothing to hold back') + '.</p>' : '');
}
function fReview(r, admin) {
  if (!r) return '';
  const ok = (k, inv) => (inv ? !r[k] : !!r[k]);
  const two = r.second && r.second.status === 'done';
  const cv = r.claude_verdict || r.verdict;
  const who = (r.objections || []).map((x) => (x === 'claude' ? 'Claude' : 'DeepSeek'));
  return '<div class="review"><h4>Claude\'s review' + (r.model ? ' <span class="muted">(' + esc(r.model) + '; read the whole bundle)</span>' : '') +
    (two ? ' ' + (cv === 'ready' ? '<span class="stamp ok">Passed</span>' : cv === 'reject' ? '<span class="stamp off">Rejected</span>' : '<span class="stamp act">Objected</span>') : '') + '</h4>' +
    '<p>' + (r.safety === 'unsafe' ? '<b>Outside the safety limits.</b> ' + esc(r.safety_note || '') : '') + ' Expert level ' + esc(r.expert_level) + ' of 5, real-world value ' + esc(r.real_world) + ' of 5.</p>' +
    '<ul class="checklist">' + F_CHECKS.map(([k, t, inv]) => '<li class="' + (ok(k, inv) ? 'ck-info' : 'ck-hard') + '">' + (ok(k, inv) ? '✓ ' : '✖ ') + esc(t) + '</li>').join('') + '</ul>' +
    fSecond(r.second, admin) +
    (two && who.length ? '<p><b>' + (who.length === 2 ? 'Both reviewers objected.' : who[0] + ' objected, so the bundle came back.') + '</b> A bundle goes to agent trials only when both pass it.</p>' : '') +
    (r.feedback ? '<p class="pre-wrap"><b>Feedback.</b> ' + esc(r.feedback) + '</p>' : '') +
    ((r.issues || []).length ? '<ul>' + r.issues.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '') +
    (r.claimed_trials ? '<p class="muted">Agent trials the bundle reports: ' + esc(r.claimed_trials) + '</p>' : '') +
    (admin ? ['spec_note', 'verifier_note', 'isolation_note', 'solution_note', 'evidence_note', 'originality_note', 'difficulty_note'].filter((k) => r[k]).map((k) => '<p class="muted"><b>' + esc(k.replace('_note', '').replace('_', ' ')) + ':</b> ' + esc(r[k]) + '</p>').join('') +
      (r.reviewer_notes ? '<p><b>For Cupel only:</b> ' + esc(r.reviewer_notes) + '</p>' : '') + '<p class="muted">Files read: ' + esc(r.files_read || 0) + ', not read: ' + esc(r.files_not_read || 0) + '.</p>' : '') + '</div>';
}
function fTrials(list, admin, version) {
  const cur = (list || []).filter((x) => !version || x.version === version);
  if (!cur.length) return '';
  return '<table class="tbl"><thead><tr><th>Model</th><th>Agent</th><th>Result</th><th>By</th><th>When</th>' + (admin ? '<th class="num">Cost</th><th></th>' : '') + '</tr></thead><tbody>' +
    cur.map((x) => '<tr><td class="code">' + esc(x.model) + '</td><td>' + esc(x.agent || '') + '</td><td>' + esc(x.outcome) + '</td><td>' + (x.source === 'author' ? 'Author' : 'Cupel') + '</td><td>' + fmtDate(x.at) + '</td>' +
      (admin ? '<td class="num">' + money(x.cost_cents || 0) + '</td><td><button class="linkish" data-act="fTrialRemove" data-id="' + esc(x.id) + '" data-confirm="Remove this trial? The task\'s status is worked out again.">Remove</button></td>' : '') + '</tr>').join('') + '</tbody></table>';
}
function fVerdict(t) {
  const v = t.verdict; if (!v) return '';
  if (v.result === 'too_easy') return '<p><b>An agent passed</b> (' + esc(v.passed_by || 'a model') + '). Make the task harder for a real reason and upload a new version.</p>';
  if (v.result === 'hard') return '<p><b>Frontier-hard:</b> ' + esc(v.solver) + ' failed ' + esc(v.solver_fails) + ' trial(s) and no trial passed.</p>';
  return '<p class="muted">Trials so far: ' + esc(v.solver_fails) + ' of ' + esc(v.needed) + ' failed trials by ' + esc(v.solver) + ' needed' + (v.refused ? '; ' + esc(v.refused) + ' refused (they do not count)' : '') + '.</p>';
}
async function fDownload(id, version) {
  const f = await api('GET', '/frontier/tasks/' + id + '/bundle' + (version ? '?version=' + version : ''));
  const bin = atob(f.data_b64); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  const a = document.createElement('a'); a.href = url; a.download = f.file_name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}
ACTS.fDownload = async (d) => { await fDownload(d.id, d.v ? Number(d.v) : null); };
async function kickFrontierQueue() { try { const t = await token(); await fetch('/api-bg/frontier-queue', { method: 'POST', headers: t ? { Authorization: 'Bearer ' + t } : {} }); } catch (e) { /* the sweep runs it within 5 minutes */ } }
function fUploadForm(briefs, opts) {
  const o = opts || {};
  const dom = o.domain || '';
  return '<form class="slip" data-form="frontierUpload"' + (o.taskId ? ' data-task="' + esc(o.taskId) + '"' : '') + ' id="' + (o.taskId ? 'fUp-' + esc(o.taskId) : 'fUpload') + '">' +
    '<h3 style="margin-top:0">' + (o.taskId ? 'Upload a new version' : 'Upload a bundle') + '</h3>' +
    '<p class="muted">One .zip (up to 4 MB) in the agent-task layout: instruction.md, task.toml, environment/, tests/ (a separate verifier that writes /logs/verifier/reward.txt), solution/, README.md and authoring/ evidence. ' +
    'Start from the <a href="/frontier-bundle-template.zip">bundle template</a>; the <a href="/frontier" target="_blank" rel="noopener">guide</a> lists every rule.</p>' +
    '<label class="fld">Bundle (.zip)<input type="file" name="zip" accept=".zip,application/zip" required></label>' +
    '<div class="grid"><label class="fld">Domain<select name="domain" required data-fdom>' + '<option value="">Choose</option>' + F_DOMAINS.map(([k, n]) => '<option value="' + k + '"' + (k === dom ? ' selected' : '') + '>' + esc(n) + '</option>').join('') + '</select></label>' +
    '<label class="fld">Brief<select name="brief_id" data-fbrief><option value="">My own idea</option>' + briefs.map((b) => '<option value="' + esc(b.id) + '" data-d="' + esc(b.domain) + '"' + (b.id === o.briefId ? ' selected' : '') + (dom && b.domain !== dom ? ' hidden' : '') + '>' + esc(b.code + ': ' + b.title) + '</option>').join('') + '</select></label></div>' +
    '<label class="fld">Title (optional; otherwise the name in task.toml)<input type="text" name="title" maxlength="200" value="' + esc(o.title || '') + '"></label>' +
    '<fieldset class="tools"><legend>Declarations</legend>' + F_DECL.map(([k, t]) => '<label class="check"><input type="checkbox" name="d_' + k + '" required> ' + esc(t) + '</label>').join('') + '</fieldset>' +
    '<fieldset class="tools"><legend>Did you use AI tools to build the bundle?</legend><label class="check"><input type="radio" name="ai_used" value="no" required> No</label>' +
    '<label class="check"><input type="radio" name="ai_used" value="yes"> Yes, for</label><input type="text" name="ai_tools" maxlength="300" placeholder="which tools, and for what (for example checking a derivation)"></fieldset>' +
    '<p class="err" role="alert"></p><div class="actions"><button class="btn">' + (o.taskId ? 'Upload this version' : 'Upload for review') + '</button></div></form>';
}
document.addEventListener('change', (e) => {
  const s = e.target.closest('select[data-fdom]'); if (!s) return;
  const f = s.closest('form'); const b = f && f.querySelector('select[data-fbrief]'); if (!b) return;
  for (const o of b.options) if (o.dataset.d) o.hidden = s.value !== '' && o.dataset.d !== s.value;
  if (b.selectedOptions[0] && b.selectedOptions[0].hidden) b.value = '';
});
FORMS.frontierUpload = async (f, v) => {
  const file = f.querySelector('input[name=zip]').files[0];
  if (!file) throw new Error('Choose the .zip file.');
  if (file.size > 4 * 1024 * 1024) throw new Error('The bundle is larger than 4 MB. Keep large data out of the bundle, or generate it in the Dockerfile.');
  const declarations = Object.fromEntries(F_DECL.map(([k]) => [k, v['d_' + k] === 'on']));
  declarations.ai_used = v.ai_used === 'yes'; declarations.ai_tools = v.ai_tools || '';
  const body = { file_name: file.name, data_b64: await readFileB64(file), domain: v.domain, brief_id: v.brief_id || null, title: v.title || '', declarations, task_id: f.dataset.task || null };
  let r;
  try { r = await api('POST', '/frontier/bundles', body); }
  catch (e) {
    if (e.checks) { const err = f.querySelector('.err'); err.innerHTML = esc(e.message.split(':')[0]) + ':<ul>' + e.checks.hard.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' + ((e.checks.flags || []).length ? '<p>Also worth fixing:</p><ul>' + e.checks.flags.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' : ''); return; }
    throw e;
  }
  kickFrontierQueue();
  await after(r.code + ' uploaded. It is reviewed next; the result appears here.' + ((r.flags || []).length ? ' The layout check left ' + r.flags.length + ' note(s) to read.' : ''));
};
ACTS.fWithdraw = async (d) => { await api('POST', '/frontier/tasks/' + d.id + '/withdraw'); await after('Withdrawn.'); };
ACTS.fBuild = async (d) => {
  const f = $('#fUpload'); if (!f) return;
  f.querySelector('select[name=domain]').value = d.domain; f.querySelector('select[name=domain]').dispatchEvent(new Event('change', { bubbles: true }));
  f.querySelector('select[name=brief_id]').value = d.id; f.scrollIntoView({ behavior: 'smooth', block: 'start' });
};
ACTS.fShowUpload = async (d) => { const el = $('#fv-' + d.id); if (el) el.hidden = !el.hidden; };
function fBrief(b) {
  return '<details class="slip"><summary><b>' + esc(b.title) + '</b> <span class="code muted">' + esc(b.code) + '</span>' + (b.accepted ? ' <span class="stamp ok">' + esc(b.accepted) + ' in the catalog</span>' : '') + '</summary>' +
    '<p><b>The problem.</b> ' + esc(b.problem) + '</p><p><b>What the agent builds.</b> ' + esc(b.shape) + '</p><p><b>What the verifier decides.</b> ' + esc(b.answer) + '</p>' +
    '<p><b>Why agents fail.</b> ' + esc(b.why_hard) + '</p><p class="muted"><b>Limits.</b> ' + esc(b.limits) + '</p>' +
    '<div class="actions"><button class="btn sm" data-act="fBuild" data-id="' + esc(b.id) + '" data-domain="' + esc(b.domain) + '">Build this</button></div></details>';
}
function fMeta(m) {
  if (!m || !m.name) return '';
  return '<p class="muted">task.toml: <span class="code">' + esc(m.name) + '</span>' + (m.expert_hours ? ', about ' + esc(m.expert_hours) + ' expert hours' : '') +
    (m.agent_timeout_sec ? ', agent ' + esc(Math.round(m.agent_timeout_sec / 60)) + ' min' : '') + (m.verifier_timeout_sec ? ', verifier ' + esc(Math.round(m.verifier_timeout_sec / 60)) + ' min' : '') +
    (m.verifier_separate ? ', separate verifier' : '') + (m.verifier_network ? ' (' + esc(m.verifier_network) + ')' : '') + '.</p>';
}
VIEWS.frontier = async (sub) => {
  const me = S.me || {}; const leadOnly = !!me.project_lead && !(me.roles || []).includes('admin');
  const [mine, br, leadHtml] = await Promise.all([api('GET', '/frontier/mine'), api('GET', '/frontier/briefs'), leadOnly ? adminBriefsHtml(true) : '']);
  const set = mine.settings || {}; const briefs = br.briefs || []; const tasks = mine.tasks || [];
  const domFilter = sub && F_DOMAINS.some((x) => x[0] === sub) ? sub : '';
  const taskHtml = tasks.map((t) => '<div class="slip"><div class="slip-h"><div><h3>' + esc(t.code) + ': ' + esc(t.title) + '</h3><p>' + esc(fDomain(t.domain)) +
      (t.brief ? ', from ' + esc(t.brief.code) : ', your own idea') + '. Version ' + esc(t.version) + (t.bundle ? ', ' + esc(t.bundle.file_name) + ' (' + kbytes(t.bundle.size) + ', ' + esc(t.bundle.files) + ' files)' : '') + '.</p></div>' + fStamp(t.status) + '</div>' +
    fMeta(t.meta) +
    ((t.checks || []).length ? '<p class="muted">Layout notes: ' + t.checks.map(esc).join(' ') + '</p>' : '') +
    (t.admin_note ? '<p><b>From Cupel:</b> ' + esc(t.admin_note) + '</p>' : '') +
    fReview(t.review, false) + fVerdict(t) + fTrials(t.trials, false, t.version) +
    (t.sales ? '<p><b>Sold ' + esc(t.sales) + ' time(s).</b> You earned ' + money(t.earned_cents) + ' (see Expert work for payouts).</p>' : '') +
    '<div class="actions"><button class="btn sm quiet" data-act="fDownload" data-id="' + esc(t.id) + '">Download your bundle</button>' +
    (['needs_changes', 'too_easy'].includes(t.status) ? '<button class="btn sm" data-act="fShowUpload" data-id="' + esc(t.id) + '">Upload a new version</button>' : '') +
    (!['accepted', 'withdrawn'].includes(t.status) ? '<button class="linkish" data-act="fWithdraw" data-id="' + esc(t.id) + '" data-confirm="Withdraw ' + esc(t.code) + '? Cupel stops reviewing it.">Withdraw</button>' : '') + '</div>' +
    (['needs_changes', 'too_easy'].includes(t.status) ? '<div id="fv-' + esc(t.id) + '" hidden>' + fUploadForm(briefs, { taskId: t.id, domain: t.domain, briefId: t.brief && t.brief.id, title: t.title }) + '</div>' : '') +
    '</div>').join('');
  const shown = briefs.filter((b) => !domFilter || b.domain === domFilter);
  return main('<div class="wrap"><div class="head"><div><h1>Frontier tasks</h1><p>Build hard, real-world agent tasks in twelve domains. Claude reviews each whole bundle and DeepSeek reviews what the agent sees (it never receives tests/, solution/ or authoring/); a bundle needs both to pass. Then Cupel runs agent trials: a task is accepted only if ' +
    esc(set.solver || 'the strongest model') + ' fails at least ' + esc(set.attempts || 3) + ' trials and no trial passes. Nothing is paid up front; you earn ' + esc(set.author_pct || 60) + '% of every sale.</p></div></div>' +
    (set.reviews_paused ? '<div class="notice">Reviews are paused until next month: Cupel\'s testing budget for this month is spent. You can still upload; your bundle keeps its place in line.</div>' : '') +
    (tasks.length ? '<h2>Your tasks</h2>' + taskHtml : '') +
    (leadHtml ? '<div class="lead-briefs">' + leadHtml + '</div>' : '') +
    fUploadForm(briefs, {}) +
    '<h2>Candidate briefs</h2><p>Each names the practitioner and the problem, what the agent builds, what the verifier decides, and where strong agents fail. You may also build your own idea.</p>' +
    '<div class="subnav"><a href="#frontier" aria-current="' + !domFilter + '">All</a>' + F_DOMAINS.map(([k, n]) => '<a href="#frontier/' + k + '" aria-current="' + (k === domFilter) + '">' + esc(n) + '</a>').join('') + '</div>' +
    shown.map(fBrief).join('') + '</div>');
};

// Admin: the queue, Claude's reviews, agent trials, decisions, settings and sales
ADMIN.frontier = async () => {
  const [x, briefsHtml] = await Promise.all([api('GET', '/admin/frontier'), adminBriefsHtml()]);
  const s = x.settings || {}; const c = x.counts || {};
  const head = '<div class="head"><div><h1>Frontier tasks</h1><p>Experts upload agent-task bundles. Claude (' + esc(x.review_model || 'the strong model') + ') reviews each whole bundle' +
    (s.second_review ? ' and DeepSeek (' + esc(x.second_model || 'deepseek') + ') reviews what the agent sees, never tests/, solution/ or authoring/; a bundle needs both to pass' : '') + '; then run agent trials (Harbor or any runner with Docker) and record them here. ' +
    'A task becomes frontier-hard when ' + esc(s.solver) + ' fails ' + esc(s.attempts) + ' trials and no trial passes. Accept it, then record sales: the author\'s ' + esc(s.author_pct) + '% becomes an earning at once.</p></div></div>' +
    (x.configured ? '' : '<div class="notice urgent">ANTHROPIC_API_KEY is not set, so bundles are not reviewed.</div>') +
    (s.second_review && !x.second_configured ? '<div class="notice">DeepSeek\'s second review is on, but DEEPSEEK_API_KEY is not set: Claude reviews alone, and each review says so.</div>' : '') +
    '<p>This month: ' + money(x.spent_cents) + ' of ' + money(s.test_cap_cents) + ' spent on reviews and Cupel\'s trials' + (x.spent_cents >= s.test_cap_cents ? ' <b>(cap reached: reviews wait for next month)</b>' : '') + '. ' +
    Object.entries(c).map(([k, n]) => esc((F_STATE[k] || [k])[0]) + ': ' + esc(n)).join(' · ') + '. Open briefs: ' + esc(x.briefs) + '.</p>';
  const settings = '<form class="slip" data-form="fSettings"><h3 style="margin-top:0">Settings</h3><div class="grid">' +
    '<label class="fld">Reviews<select name="on"><option value="1"' + (s.on ? ' selected' : '') + '>On</option><option value="0"' + (s.on ? '' : ' selected') + '>Off</option></select></label>' +
    '<label class="fld">Monthly testing cap (USD)<input type="number" name="cap" min="0" step="1" value="' + esc(Math.round(s.test_cap_cents / 100)) + '"></label>' +
    '<label class="fld">Author share of a sale (%)<input type="number" name="pct" min="0" max="100" value="' + esc(s.author_pct) + '"></label>' +
    '<label class="fld">Failed trials needed<input type="number" name="attempts" min="1" max="10" value="' + esc(s.attempts) + '"></label>' +
    '<label class="fld">Solver model<input type="text" name="solver" value="' + esc(s.solver) + '"></label>' +
    '<label class="fld">Bundles waiting per author<input type="number" name="waiting" min="1" max="20" value="' + esc(s.waiting_max) + '"></label>' +
    '<label class="fld">Second review by DeepSeek (agent-visible files only)<select name="second"><option value="1"' + (s.second_review ? ' selected' : '') + '>On</option><option value="0"' + (s.second_review ? '' : ' selected') + '>Off</option></select></label></div>' +
    '<p class="err" role="alert"></p><div class="actions"><button class="btn sm">Save</button><button type="button" class="btn sm quiet" data-act="fPing">Test the models</button><span class="muted" id="fPingOut" style="font-size:14px"></span></div></form>';
  const tasks = (x.tasks || []).map((t) => '<div class="slip"><div class="slip-h"><div><h3>' + esc(t.code) + ': ' + esc(t.title) + '</h3><p>' + esc(fDomain(t.domain)) + ' · ' +
      esc(t.author ? t.author.name + ' <' + t.author.email + '>' : '') + ' · version ' + esc(t.version) + (t.bundle ? ' · ' + kbytes(t.bundle.size) + ', ' + esc(t.bundle.files) + ' files, sha256 ' + esc(String(t.bundle.sha256).slice(0, 12)) : '') +
      (t.brief ? ' · ' + esc(t.brief.code) : '') + ' · review ' + money(t.review_cost_cents || 0) + (t.errors ? ' · ' + esc(t.errors) + ' failed review(s)' : '') + '</p></div>' + fStamp(t.status) + '</div>' +
    fMeta(t.meta) + ((t.checks || []).length ? '<p class="muted">Layout notes: ' + t.checks.map(esc).join(' ') + '</p>' : '') +
    '<p class="muted">Declared AI use: ' + (t.declarations && t.declarations.ai_used ? 'yes, ' + esc(t.declarations.ai_tools || '') : 'no') + '.</p>' +
    taskEditForm(t) + fReview(t.review, true) + fVerdict(t) + fTrials(t.trials, true, null) +
    '<div class="actions"><button class="btn sm quiet" data-act="fDownload" data-id="' + esc(t.id) + '">Download bundle</button>' +
    (t.status === 'hard' ? '<button class="btn sm" data-act="fDecide" data-id="' + esc(t.id) + '" data-d="accept" data-confirm="Accept ' + esc(t.code) + ' into the catalog?">Accept into the catalog</button>' : '') +
    (['stuck', 'needs_changes', 'rejected', 'trials'].includes(t.status) ? '<button class="btn sm quiet" data-act="fDecide" data-id="' + esc(t.id) + '" data-d="review" data-confirm="Send ' + esc(t.code) + ' for a fresh review?">Review again</button>' : '') + '</div>' +
    (['trials', 'too_easy', 'hard'].includes(t.status) ? '<form class="inline-form" data-form="fTrials" data-id="' + esc(t.id) + '"><b>Record trials on version ' + esc(t.version) + '</b><div class="grid">' +
      '<label class="fld">Model<input type="text" name="model" value="' + esc(s.solver) + '" required></label><label class="fld">Agent<input type="text" name="agent" placeholder="for example terminus-2 or claude-code"></label>' +
      '<label class="fld">Passed<input type="number" name="pass" min="0" max="50" value="0"></label><label class="fld">Failed<input type="number" name="fail" min="0" max="50" value="0"></label>' +
      '<label class="fld">Refused<input type="number" name="refused" min="0" max="50" value="0"></label><label class="fld">Errors (did not run)<input type="number" name="error" min="0" max="50" value="0"></label>' +
      '<label class="fld">API cost of these trials (USD)<input type="number" name="cost" min="0" step="0.01" value="0"></label><label class="fld">Minutes per trial<input type="number" name="minutes" min="0"></label>' +
      '<label class="fld">Evidence link (https)<input type="url" name="evidence_url"></label><label class="fld">Run by<select name="source"><option value="cupel">Cupel</option><option value="author">The author (shown, does not decide)</option></select></label></div>' +
      '<label class="fld">Note<input type="text" name="note" maxlength="1000"></label><p class="err" role="alert"></p><div class="actions"><button class="btn sm">Record trials</button></div></form>' : '') +
    (!['accepted', 'withdrawn', 'rejected'].includes(t.status) ? '<form class="inline-form" data-form="fDecideNote" data-id="' + esc(t.id) + '"><label class="fld">Note to the author<input type="text" name="note" maxlength="2000" placeholder="what to change, or why not"></label>' +
      '<p class="err" role="alert"></p><div class="actions"><button class="btn sm quiet" name="d" value="return">Return for changes</button><button class="btn sm quiet" name="d" value="reject" data-confirm="Reject ' + esc(t.code) + '?">Reject</button></div></form>' : '') +
    '</div>').join('');
  const accepted = (x.tasks || []).filter((t) => t.status === 'accepted');
  const sales = '<h2>Sales</h2>' + ((x.sales || []).length ? '<table class="tbl"><thead><tr><th>When</th><th>Buyer</th><th>Tasks</th><th class="num">Total</th></tr></thead><tbody>' +
      x.sales.map((y) => '<tr><td>' + fmtDate(y.at) + '</td><td>' + esc(y.buyer) + (y.reference ? ' <span class="muted">' + esc(y.reference) + '</span>' : '') + '</td><td>' + (y.items || []).map((i) => esc(i.code) + (i.exclusive ? ' (exclusive)' : '') + ' ' + money(i.price_cents)).join(', ') + '</td><td class="num">' + money(y.total_cents) + '</td></tr>').join('') + '</tbody></table>' : '<p>No sales yet.</p>') +
    (accepted.length ? '<form class="slip" data-form="fSale"><h3 style="margin-top:0">Record a sale (after the buyer has paid)</h3><label class="fld">Buyer<input type="text" name="buyer" required maxlength="200"></label>' +
      '<label class="fld">Payment reference<input type="text" name="reference" maxlength="200"></label>' +
      '<label class="fld">Tasks sold, one per line: code, price in USD, and "exclusive" if so<textarea name="items" rows="4" placeholder="FT-0001 1500\nFT-0004 2400 exclusive" required></textarea></label>' +
      '<p class="muted">In the catalog: ' + accepted.map((t) => esc(t.code) + (t.exclusive_sold ? ' (sold exclusively)' : '')).join(', ') + '.</p>' +
      '<label class="fld">Note<input type="text" name="note" maxlength="2000"></label><p class="err" role="alert"></p><div class="actions"><button class="btn sm" data-confirm="Record this sale? Each author\'s share becomes an earning at once.">Record the sale</button></div></form>' : '');
  return head + settings + '<h2>Tasks</h2>' + (tasks || '<p>No bundles yet.</p>') + sales + briefsHtml;
};
FORMS.fSettings = async (f, v) => {
  await api('PATCH', '/admin/frontier/settings', { on: v.on === '1', test_cap_cents: Math.round(Number(v.cap) * 100), author_pct: Number(v.pct), attempts: Number(v.attempts), solver: v.solver.trim(), waiting_max: Number(v.waiting), second_review: v.second === '1' });
  await after('Settings saved.');
};
ACTS.fPing = async () => {
  const el = $('#fPingOut'); if (el) el.textContent = 'Testing...';
  const r = await api('POST', '/admin/frontier/ping');
  const one = (y, name) => !y ? '' : name + ' (' + y.model + ') ' + (y.ok ? 'answered in ' + (y.ms / 1000).toFixed(1) + ' s' : 'failed: ' + y.error);
  if (el) el.textContent = r.error ? r.error : [one(r.review, 'Reviewer'), one(r.second, 'second reviewer'), one(r.solver, 'solver')].filter(Boolean).join('; ') + '.';
};
ACTS.fDecide = async (d) => { await api('POST', '/admin/frontier/' + d.id + '/decide', { decision: d.d }); await after(d.d === 'accept' ? 'Accepted into the catalog.' : 'Sent for a fresh review.'); if (d.d === 'review') kickFrontierQueue(); };
FORMS.fDecideNote = async (f, v, intent) => { await api('POST', '/admin/frontier/' + f.dataset.id + '/decide', { decision: intent, note: v.note }); await after(intent === 'return' ? 'Returned to the author.' : 'Rejected.'); };
FORMS.fTrials = async (f, v) => {
  await api('POST', '/admin/frontier/' + f.dataset.id + '/trials', { model: v.model.trim(), agent: v.agent, pass: Number(v.pass || 0), fail: Number(v.fail || 0), refused: Number(v.refused || 0), error: Number(v.error || 0),
    cost_cents: Math.round(Number(v.cost || 0) * 100), minutes: v.minutes === '' ? '' : Number(v.minutes), evidence_url: v.evidence_url || '', note: v.note || '', source: v.source });
  await after('Trials recorded.');
};
ACTS.fTrialRemove = async (d) => { await api('POST', '/admin/frontier/trials/' + d.id + '/remove'); await after('Trial removed.'); };
FORMS.fSale = async (f, v) => {
  const items = String(v.items).split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const m = l.match(/^(FT-\d{4,})[\s,]+\$?([\d,]+(?:\.\d{1,2})?)\s*(exclusive)?$/i);
    if (!m) throw new Error('Could not read the line "' + l + '". Write: FT-0001 1500, and "exclusive" if so.');
    return { task: m[1].toUpperCase(), price_cents: Math.round(Number(m[2].replace(/,/g, '')) * 100), exclusive: Boolean(m[3]) };
  });
  const r = await api('POST', '/admin/frontier/sales', { buyer: v.buyer, reference: v.reference || '', note: v.note || '', items });
  await after('Sale recorded: ' + r.tasks + ' task(s), ' + money(r.total_cents) + '.');
};

// 2.9.1: an administrator posts and edits briefs (at the level of the published ones) and corrects a task's title, domain or brief
const BRIEF_FIELDS = [['title', 'Title', 'input', 'A short name for the problem, for example "Static timing analysis with real constraints"'],
  ['problem', 'The problem: who does this work and what goes wrong (at least 80 characters)', 'textarea', 'The practitioner, the real workflow, and what a mistake costs.'],
  ['shape', 'What the agent builds (at least 200 characters)', 'textarea', 'The program the agent writes (path, input on stdin, output on stdout), what each case holds, and what the public contract in environment/ fixes.'],
  ['answer', 'What the hidden bank and the verifier decide (at least 100 characters)', 'textarea', 'How answers are compared (exactly, or within a justified tolerance), and the hard case families the bank must cover.'],
  ['why_hard', 'Why strong agents fail (at least 80 characters)', 'textarea', 'The real reason a frontier agent goes wrong: the trap, the convention, the missing insight.'],
  ['limits', 'Limits (scope and safety)', 'textarea', '']];
const BRIEF_LIMITS = 'Bundle in the agent-task layout (see the guide). The agent gets instruction.md, the public contract and three or more worked examples; the hidden case bank (25 or more cases, with the hard ones named in README.md) lives only in tests/, and the verifier runs in its own environment with no network. Original, unpublished work; synthetic or openly licensed data only.';
function briefForm(b, all) {
  const x = b || { limits: BRIEF_LIMITS };
  return '<form data-form="fBrief"' + (b ? ' data-id="' + esc(b.id) + '"' : ' id="fBriefNew"') + '>' +
    (b ? '' : '<label class="fld">Start from an existing brief (copies its text; edit it into a new problem)<select data-act-change="fBriefCopy"><option value="">Blank</option>' +
      (all || []).map((y) => '<option value="' + esc(y.id) + '">' + esc(y.code + ': ' + y.title) + '</option>').join('') + '</select></label>') +
    '<div class="grid"><label class="fld">Domain<select name="domain" required><option value="">Choose</option>' + F_DOMAINS.map(([k, n]) => '<option value="' + k + '"' + (x.domain === k ? ' selected' : '') + '>' + esc(n) + '</option>').join('') + '</select></label></div>' +
    BRIEF_FIELDS.map(([k, label, kind, hint]) => '<label class="fld wide">' + esc(label) + (kind === 'input' ? '<input type="text" name="' + k + '" maxlength="160" required value="' + esc(x[k] || '') + '">'
      : '<textarea name="' + k + '" rows="' + (k === 'shape' ? 6 : 4) + '"' + (k === 'limits' ? '' : ' required') + '>' + esc(x[k] || '') + '</textarea>') + (hint ? '<small>' + esc(hint) + '</small>' : '') + '</label>').join('') +
    '<p class="err" role="alert"></p><div class="actions"><button class="btn sm">' + (b ? 'Save the brief' : 'Post the brief') + '</button></div></form>';
}
async function adminBriefsHtml(lead) {
  const all = await api('GET', '/admin/frontier/briefs');
  S.fBriefs = all;
  const briefs = lead ? all.filter((b) => b.can_edit) : all;
  return (lead ? '<h2>Post a brief</h2><p>You lead a client project, so you can post candidate briefs for other experts to build from. Write them at the level of the published briefs: the practitioner and the problem, what the agent builds, what the verifier decides, and why strong agents fail. ' +
      'A brief you post goes on the public list at once with its own code; you can edit, close and reopen your own briefs, and Cupel\'s administrators can close any brief. No weapons, offensive security, hazardous or controlled substances, or pathogens.</p>'
    : '<h2>Briefs</h2><p>The candidate tasks experts build from. Post new ones and edit existing ones at the level of the published briefs: the practitioner and the problem, what the agent builds, what the verifier decides, and why strong agents fail. ' +
      'Project leads can post briefs too; theirs show who posted them. A closed brief leaves the public list; tasks built from it keep their link.</p>') +
    '<details class="slip"><summary><b>Post a new brief</b></summary>' + briefForm(null, all) + '</details>' +
    (lead && briefs.length ? '<h3>Your briefs</h3>' : '') +
    briefs.map((b) => '<details class="slip' + (b.open ? '' : ' st-wait') + '"><summary><b>' + esc(b.code) + ': ' + esc(b.title) + '</b> <span class="muted">' + esc(fDomain(b.domain)) +
      (b.tasks ? ' · ' + esc(b.tasks) + ' task(s)' : '') + (b.accepted ? ', ' + esc(b.accepted) + ' in the catalog' : '') + (!lead && b.posted_by ? ' · posted by ' + esc(b.posted_by) : '') + '</span>' + (b.open ? '' : ' <span class="stamp off">Closed</span>') + '</summary>' +
      briefForm(b) + '<div class="actions"><button class="btn sm quiet" data-act="fBriefOpen" data-id="' + esc(b.id) + '" data-open="' + (b.open ? '0' : '1') + '"' +
      (b.open ? ' data-confirm="Close ' + esc(b.code) + '? It leaves the public list; tasks built from it are not affected."' : '') + '>' + (b.open ? 'Close this brief' : 'Reopen this brief') + '</button></div></details>').join('');
}
document.addEventListener('change', (e) => {
  const s = e.target.closest('select[data-act-change="fBriefCopy"]'); if (!s || !s.value) return;
  const b = (S.fBriefs || []).find((x) => x.id === s.value); const f = s.closest('form'); if (!b || !f) return;
  f.querySelector('select[name=domain]').value = b.domain;
  for (const [k] of BRIEF_FIELDS) { const el = f.querySelector('[name=' + k + ']'); if (el) el.value = b[k] || ''; }
});
FORMS.fBrief = async (f, v) => {
  const body = { domain: v.domain, title: v.title, problem: v.problem, shape: v.shape, answer: v.answer, why_hard: v.why_hard, limits: v.limits || '' };
  const r = f.dataset.id ? await api('PUT', '/admin/frontier/briefs/' + f.dataset.id, body) : await api('POST', '/admin/frontier/briefs', body);
  await after((f.dataset.id ? 'Saved ' : 'Posted ') + r.code + '.');
};
ACTS.fBriefOpen = async (d) => { const r = await api('POST', '/admin/frontier/briefs/' + d.id + '/open', { open: d.open === '1' }); await after(r.code + (r.open ? ' reopened.' : ' closed.')); };
function taskEditForm(t) {
  const briefs = (S.fBriefs || []).filter((b) => b.open || (t.brief && b.id === t.brief.id));
  return '<details><summary>Edit the title, domain or brief</summary><form class="inline-form" data-form="fTaskEdit" data-id="' + esc(t.id) + '"><div class="grid">' +
    '<label class="fld wide">Title<input type="text" name="title" maxlength="200" required value="' + esc(t.title) + '"></label>' +
    '<label class="fld">Domain<select name="domain" data-fdom>' + F_DOMAINS.map(([k, n]) => '<option value="' + k + '"' + (k === t.domain ? ' selected' : '') + '>' + esc(n) + '</option>').join('') + '</select></label>' +
    '<label class="fld">Brief<select name="brief_id" data-fbrief><option value="">The author\'s own idea</option>' + briefs.map((b) => '<option value="' + esc(b.id) + '" data-d="' + esc(b.domain) + '"' +
      (t.brief && t.brief.id === b.id ? ' selected' : '') + (b.domain !== t.domain ? ' hidden' : '') + '>' + esc(b.code + ': ' + b.title) + '</option>').join('') + '</select></label></div>' +
    '<p class="muted">The bundle itself changes only when its author uploads a new version.</p><p class="err" role="alert"></p><div class="actions"><button class="btn sm quiet">Save</button></div></form></details>';
}
FORMS.fTaskEdit = async (f, v) => { const r = await api('PATCH', '/admin/frontier/' + f.dataset.id, { title: v.title, domain: v.domain, brief_id: v.brief_id || '' }); await after(r.code + ' updated.'); };

// ---------- 2.9.6: Task intake, a panel of its own: contributors send finished agent tasks, the task only (no author details, no metadata), each with
// its difficulty probe; Cupel reviews the task with the probe's evidence, accepts or rejects it, and pays a flat fee for an accepted one ----------
const TI_STATE = { submitted: ['New: waiting for review', 'wait'], in_review: ['In review', 'info'], verified: ['Verified by Cupel\'s probe', 'info'], too_easy: ['Too easy in Cupel\'s probe', 'act'],
  returned: ['Returned: changes needed', 'act'], rejected: ['Rejected', 'off'], accepted: ['Accepted', 'ok'], withdrawn: ['Withdrawn', 'off'] };
const tiStamp = (s) => { const x = TI_STATE[s] || [s, 'info']; return '<span class="stamp ' + x[1] + '">' + esc(x[0]) + '</span>'; };
const tiHours = (m) => (Number(m) % 60 === 0 ? Number(m) / 60 + ' hours' : m + ' minutes');
// 2.9.10: the probe may use any listed model ("GPT-6.3 Astra or Claude Opus 5.6 at xhigh effort"); the bonus in words
const tiModelList = (r) => (Array.isArray(r.models) && r.models.length ? r.models : [{ model: r.model, effort: r.effort, label: r.model }]);
function tiModels(r, withEffort = true) {
  const ms = tiModelList(r); const one = ms.every((m) => m.effort === ms[0].effort);
  const names = ms.map((m) => esc(m.label || m.model) + (one || !withEffort ? '' : ' at ' + esc(m.effort) + ' effort'));
  return (names.length > 1 ? names.slice(0, -1).join(', ') + ' or ' + names[names.length - 1] : names[0]) + (one && withEffort ? ' at ' + esc(ms[0].effort) + ' effort' : '');
}
const tiBonus = (r) => (r.bonus_cents > 0 && r.bonus_every > 0 ? money(r.bonus_cents) + ' bonus for every ' + esc(r.bonus_every) + ' accepted tasks' : '');
const tiRule = (r) => tiModels(r) + ', given at least ' + esc(tiHours(r.budget_minutes)) + ' per trial, passes the task in at most ' + esc(r.max_passes) + ' of ' + esc(r.trials) + ' trials';
const TI_DECL = [['original', 'This task is my own original work.'], ['unpublished', 'It has not been published or given to anyone else, and I will not publish or share it.'],
  ['no_confidential', 'It holds nothing confidential from an employer, client or another platform, and only synthetic or openly licensed data.'],
  ['no_author', 'It carries no author details: no names, emails or other details about me or anyone else in any file, and no author field in task.toml.'],
  ['sale', 'If Cupel accepts it, I sell it outright to Cupel for {fee}: Cupel owns it and may submit or license it under its own name. If Cupel does not accept it, it stays mine.'],
  ['safe', 'It stays within the safety limits: no weapons, no offensive cyber work, no synthesis of hazardous or controlled substances, no biology.']];
const TI_EFFORTS = ['high', 'xhigh', 'max'];
const TI_OPEN = ['submitted', 'in_review', 'verified', 'too_easy'];
// the offer at a glance, as four tiles
function tiTiles(r) {
  const ms = tiModelList(r); const one = ms.every((m) => m.effort === ms[0].effort);
  return '<div class="ti-tiles"><div><b>' + money(r.pay_cents || 0) + '</b><span>per accepted task</span></div>' +
    (r.bonus_cents > 0 && r.bonus_every > 0 ? '<div><b>+' + money(r.bonus_cents) + '</b><span>bonus for every ' + esc(r.bonus_every) + ' accepted</span></div>' : '') +
    '<div><b' + (ms.length > 1 ? ' class="long"' : '') + '>' + tiModels(r, false) + '</b><span>' + (one ? 'at ' + esc(ms[0].effort) + ' effort, your choice' : 'each at its own effort') + '</span></div>' +
    '<div><b>' + esc(tiHours(r.budget_minutes)) + '</b><span>per probe trial, at least</span></div><div><b>' + esc(r.max_passes) + ' of ' + esc(r.trials) + '</b><span>passes at most</span></div></div>';
}
// 2.9.7: the domains Cupel takes for now
const tiDomains = (r) => ((r.domains || []).length ? '<p class="ti-domains"><b>Domains for now:</b> ' + r.domains.map((d) => '<span class="ti-chip">' + esc(d) + '</span>').join(' ') + '</p>' : '');
// the task instructions, as what to check before sending
function tiChecklist(r) {
  const items = ['A research question in one of the domains Cupel takes for now: ' + (r.domains || []).join(', ') + ', with linked scientific decisions (not a routine fit).',
    'instruction.md names every output, its format and what it is scored on, and asks for /app/METHODS.md. It suggests no method and states no tolerance.',
    'Validated through the unmodified tests/test.sh: the oracle scores 1, the nop 0, and every control in solution/controls/ (shortcut, near-copy, perturbed) 0. The runs are in authoring/evidence/.',
    'The difficulty probe: at least ' + r.trials + ' trials of one model, ' + tiModelList(r).map((m) => (m.label || m.model) + ' (' + m.model + ', ' + m.effort + ' effort)').join(' or ') + ', ' + tiHours(r.budget_minutes) + ' each, with at most ' + r.max_passes + ' passes, in authoring/evidence/difficulty_probe.json with one log per trial.',
    'task.toml: the task\'s own [metadata] filled in (research question, expert result, the three explanations, data source, tier, domain, field), the agent\'s 28800 s, a separate verifier with no network, standard CPU and memory.',
    'README.md with ## Difficulty, ## Reference solution and ## Verification; tests/ pins pytest==8.4.1 and pytest-json-ctrf==0.3.5.',
    'No names, emails or other author details in any file, and no author field in task.toml.',
    'The zip is under 4 MB.'];
  return '<div class="slip ti-check"><h3>Before you submit</h3><ul>' + items.map((t) => '<li>' + esc(t) + '</li>').join('') + '</ul>' +
    '<p class="muted">The <a href="/intake" target="_blank" rel="noopener">guide</a> explains each point. The <a href="/intake-sample-task.zip">sample task</a> shows the quality Cupel looks for; the <a href="/intake-bundle-template.zip">template</a> is a tiny example of every file.</p></div>';
}
function tiSummary(s) {
  if (!s) return '';
  const bits = [s.name ? 'task.toml: <span class="code">' + esc(s.name) + '</span>' : '', s.tier ? 'tier ' + esc(s.tier) : '', s.field ? esc(s.field) + (s.subfield ? ' (' + esc(s.subfield) + ')' : '') : '',
    s.agent_timeout_sec ? 'agent ' + esc(Math.round(s.agent_timeout_sec / 60)) + ' min' : '',
    s.verifier_timeout_sec ? 'verifier ' + esc(Math.round(s.verifier_timeout_sec / 60)) + ' min' + (s.verifier_separate ? ', separate' : '') + (s.verifier_network ? ' (' + esc(s.verifier_network) + ')' : '') : '',
    s.files ? esc(s.files) + ' files' : ''].filter(Boolean);
  return bits.length ? '<p class="muted">' + bits.join(', ') + '.</p>' : '';
}
// the task's instructions: what the agent is told
function tiInstruction(t, open) {
  const s = t.summary || {};
  // a decided task comes without its long texts: they load on demand
  if (!s.instruction) return '<details class="ti-box"><summary><b>Instructions</b> <span class="muted">(instruction.md: what the agent is told)</span></summary><pre class="ti-pre" id="tiins-' + esc(t.id) + '"></pre>' +
    '<div class="actions"><button class="btn sm quiet" data-act="tiFile" data-id="' + esc(t.id) + '" data-path="instruction.md" data-to="tiins-' + esc(t.id) + '">Load the instructions</button></div></details>';
  return '<details class="ti-box"' + (open ? ' open' : '') + '><summary><b>Instructions</b> <span class="muted">(instruction.md: what the agent is told)</span></summary>' +
    '<pre class="ti-pre" id="tiins-' + esc(t.id) + '">' + esc(s.instruction) + '</pre>' +
    (s.instruction.length >= 8000 ? '<div class="actions"><button class="btn sm quiet" data-act="tiFile" data-id="' + esc(t.id) + '" data-path="instruction.md" data-to="tiins-' + esc(t.id) + '">Show the whole file</button></div>' : '') + '</details>';
}
// the evidence: every attempt of the contributor's probe, with its log
function tiEvidence(t, admin) {
  const p = t.probe || {}; if (!p.model) return '';
  const att = p.attempts || [];
  const head = '<b>Evidence: the ' + esc(p.model) + ' attempts</b> <span class="muted">(' + esc(p.effort) + ' effort, ' + esc(p.budget_minutes) + ' minutes per trial' + (p.harness ? ', ' + esc(p.harness) : '') +
    (p.run_date ? ', run ' + esc(p.run_date) : '') + ')</span>: <b>' + esc(p.fails) + ' failed</b>, ' + esc(p.passes) + ' passed' + (p.refused || p.errors ? ', ' + esc((p.refused || 0) + (p.errors || 0)) + ' did not run' : '') + '.';
  if (!att.length) return '<div class="ti-box"><p>' + head + '</p></div>';
  const row = (a) => {
    const id = 'tilog-' + esc(t.id) + '-' + esc(a.n);
    const log = a.log ? '<span class="code">' + esc(a.log) + '</span>' + (a.log_bytes ? ' <span class="muted">(' + kbytes(a.log_bytes) + ')</span>' : ' <span class="muted">(not in the zip)</span>') : a.log_url ? '<a href="' + esc(a.log_url) + '" target="_blank" rel="noopener noreferrer">linked log</a>' : '<span class="muted">no log</span>';
    return '<tr class="' + (a.outcome === 'fail' ? 'ti-fail' : a.outcome === 'pass' ? 'ti-pass' : '') + '"><td>' + esc(a.n) + '</td><td><b>' + esc(a.outcome === 'fail' ? 'failed' : a.outcome === 'pass' ? 'passed' : a.outcome) + '</b></td><td>' +
      (a.minutes != null ? esc(a.minutes) + ' min' : '') + '</td><td>' + log + (a.note ? '<div class="muted">' + esc(a.note) + '</div>' : '') +
      (a.excerpt ? '<details><summary>Excerpt</summary><pre class="ti-pre" id="' + id + '">' + esc(a.excerpt) + '</pre>' +
        (a.log && a.log_bytes > 3200 ? '<div class="actions"><button class="btn sm quiet" data-act="tiFile" data-id="' + esc(t.id) + '" data-path="' + esc(a.log) + '" data-to="' + id + '">Open the whole log</button></div>' : '') + '</details>'
        : a.log && a.log_bytes ? '<details><summary>Log</summary><pre class="ti-pre" id="' + id + '"></pre><div class="actions"><button class="btn sm quiet" data-act="tiFile" data-id="' + esc(t.id) + '" data-path="' + esc(a.log) + '" data-to="' + id + '">Open the log</button></div></details>' : '') + '</td></tr>';
  };
  return '<div class="ti-box"><p>' + head + '</p><table class="tbl ti-ev"><thead><tr><th>Trial</th><th>Result</th><th>Time</th><th>Log</th></tr></thead><tbody>' + att.map(row).join('') + '</tbody></table></div>';
}
function tiVerdict(t) {
  const v = t.verdict || {}; const ran = (v.passes || 0) + (v.fails || 0);
  if (t.status === 'too_easy') return '<p><b>Too easy in Cupel\'s probe:</b> ' + esc(v.model) + ' passed ' + esc(v.passes) + ' of ' + esc(ran) + ' trials; at most ' + esc(v.max_passes) + ' of ' + esc(v.trials) +
    ' may pass. Make the task harder for a real reason and send a new version.</p>';
  if (t.status === 'verified') return '<p><b>Verified by Cupel\'s probe:</b> ' + esc(v.model) + ' failed ' + esc(v.fails) + ' trial(s) and passed ' + esc(v.passes) + '.</p>';
  if (ran && ['submitted', 'in_review'].includes(t.status)) return '<p class="muted">Cupel\'s probe so far: ' + esc(v.fails) + ' failed, ' + esc(v.passes) + ' passed. ' + esc(v.fails_needed) + ' failures verify the task; more than ' + esc(v.max_passes) + ' passes make it too easy.</p>';
  return '';
}
function tiTrials(list, admin) {
  if (!(list || []).length) return '';
  return '<p><b>Cupel\'s own probe trials</b></p><table class="tbl"><thead><tr><th>Model</th><th>Effort</th><th>Minutes per trial</th><th>Agent</th><th>Result</th><th>When</th>' + (admin ? '<th class="num">Cost</th><th></th>' : '') + '</tr></thead><tbody>' +
    list.map((x) => '<tr><td class="code">' + esc(x.model) + '</td><td>' + esc(x.effort) + '</td><td>' + esc(x.budget_minutes) + '</td><td>' + esc(x.agent || '') + '</td><td>' + esc(x.outcome) + '</td><td>' + fmtDate(x.at) + '</td>' +
      (admin ? '<td class="num">' + money(x.cost_cents || 0) + '</td><td><button class="linkish" data-act="tiTrialRemove" data-id="' + esc(x.id) + '" data-confirm="Remove this trial? The task\'s status is worked out again.">Remove</button></td>' : '') + '</tr>').join('') + '</tbody></table>';
}
// 2.9.8: a submitted task's status bar: Submitted, DeepSeek's check (2.9.9), In review, the decision, Paid. Each step is done, current,
// waiting, a warning, refused, or not reached.
function tiAiStep(t) {
  const a = t.ai || {}; const s = t.status;
  if (a.status === 'queued' || a.status === 'running') return s === 'submitted' ? ['now', 'DeepSeek check', 'Checking now'] : ['skip', 'DeepSeek check', 'Not needed'];
  if (a.status === 'done') {
    if (a.applied === 'returned') return ['warn', 'DeepSeek check', 'Changes needed'];
    if (a.applied === 'rejected') return ['bad', 'DeepSeek check', 'Refused'];
    return a.verdict === 'ready' ? ['done', 'DeepSeek check', 'Passed'] : ['off', 'DeepSeek check', 'Overruled by Cupel'];
  }
  if (a.status === 'failed') return ['skip', 'DeepSeek check', 'Did not run'];
  return ['skip', 'DeepSeek check', 'Off'];
}
function tiTrack(t) {
  const s = t.status; const pay = money(t.pay_cents || t.offer_cents || 0); const pd = t.paid || {}; const a = t.ai || {};
  const st = [['done', 'Submitted', fmtDate(t.submitted_at)], tiAiStep(t)];
  const aiPending = (a.status === 'queued' || a.status === 'running') && s === 'submitted';
  const aiStopped = a.status === 'done' && (a.applied === 'returned' || a.applied === 'rejected');
  if (s === 'withdrawn') st.push(['off', 'Withdrawn', fmtDate(t.updated_at)], ['skip', 'Decision', ''], ['skip', 'Paid', '']);
  else {
    st.push(aiPending ? ['todo', 'In review', 'After the check'] : aiStopped ? ['skip', 'In review', 'Not reached'] :
      s === 'submitted' ? ['now', 'In review', 'Waiting for Cupel'] : s === 'in_review' ? ['now', 'In review', 'Cupel is reviewing it'] :
      s === 'verified' ? ['now', 'In review', 'Verified by Cupel\'s probe'] : ['done', 'In review', 'Reviewed']);
    st.push(s === 'accepted' ? ['done', 'Accepted', fmtDate(t.accepted_at || t.decided_at)] : s === 'rejected' ? ['bad', 'Rejected', fmtDate(t.decided_at)] :
      s === 'returned' ? ['warn', 'Returned', 'Changes needed'] : s === 'too_easy' ? ['warn', 'Too easy', 'In Cupel\'s probe'] : ['todo', 'Decision', 'Accept or reject']);
    st.push(s === 'rejected' ? ['skip', 'Paid', 'Not paid'] : s !== 'accepted' ? ['todo', 'Paid', pay + ' if accepted'] :
      pd.status === 'cancelled' ? ['bad', 'Paid', 'Earning cancelled'] : pd.payout_status === 'paid' ? ['done', 'Paid', pay + ', ' + fmtDate(pd.paid_at)] :
      pd.payout_status === 'requested' ? ['now', 'Paid', 'Payout requested'] : ['now', 'Paid', pay + (pd.bonus_cents ? ' + ' + money(pd.bonus_cents) + ' bonus' : '') + ' in your earnings']);
  }
  const cur = st.reduce((acc, x, i) => (['now', 'warn', 'bad'].includes(x[0]) ? i : acc), -1);
  return '<ol class="ti-track" aria-label="Status of ' + esc(t.code) + '">' + st.map(([k, l, d], i) => '<li class="' + k + '"' + (i === cur ? ' aria-current="step"' : '') + '><b>' + esc(l) + '</b>' +
    (d ? '<span>' + esc(d) + '</span>' : '') + '</li>').join('') + '</ol>';
}
// 2.9.9: DeepSeek's review of the current version: the contributor sees the verdict, the notes for them and what it did; Cupel sees the whole review
const TI_AI_CHECKS = [['domain_fit', 'In a domain Cupel takes', true], ['instruction_ok', 'Instruction names every output, asks for METHODS.md, states no tolerance', true],
  ['spec_complete', 'Contract complete', true], ['judgment', 'Needs scientific judgment', true], ['metadata_ok', 'task.toml [metadata] and README filled in', true],
  ['answers_exposed', 'No answer exposed to the agent', false], ['author_details', 'No author details visible', false], ['originality_concern', 'Original, not copied', false]];
function tiAiBox(t, admin) {
  const a = t.ai || {};
  if (a.status === 'queued' || a.status === 'running') return t.status === 'submitted' ? '<div class="ti-ai pending"><b>DeepSeek is checking this task.</b> It reads what the agent sees (instruction.md, task.toml, README.md and environment/); the result appears here in a few minutes.</div>' : '';
  if (a.status === 'failed') return admin ? '<div class="ti-ai"><b>DeepSeek\'s check did not run</b>' + (a.error ? ': ' + esc(a.error) : '') + '. The task waits for your review. <button class="linkish" data-act="tiAiRerun" data-id="' + esc(t.id) + '">Run DeepSeek again</button></div>' : '';
  if (a.status !== 'done' || !a.verdict) return admin && a.status === 'off' && t.status === 'submitted' ? '<div class="ti-ai"><b>DeepSeek\'s check was off</b> when this version arrived. <button class="linkish" data-act="tiAiRerun" data-id="' + esc(t.id) + '">Run it now</button></div>' : '';
  const c = a.checks || {}; const rv = a.review || {};
  const verdict = a.verdict === 'ready' ? '<span class="stamp ok">Passed</span>' : a.verdict === 'reject' ? '<span class="stamp act">Refused</span>' : '<span class="stamp wait">Changes needed</span>';
  const grid = admin ? '<ul class="ti-ai-checks">' + TI_AI_CHECKS.map(([k, label, good]) => '<li class="' + ((c[k] === good) ? 'ok' : 'no') + '">' + esc(label) + '</li>').join('') +
    '<li class="' + (c.safety === 'ok' ? 'ok' : 'no') + '">Safe</li><li>Expert level ' + esc(c.expert_level || '?') + ' of 5, real-world ' + esc(c.real_world || '?') + ' of 5</li></ul>' : '';
  const notes = admin ? ['domain_note', 'instruction_note', 'spec_note', 'judgment_note', 'metadata_note', 'exposure_note', 'author_note', 'originality_note', 'safety_note', 'notes']
    .filter((k) => rv[k]).map((k) => '<p class="muted"><b>' + esc(k.replace('_note', '').replace('notes', 'for Cupel')) + ':</b> ' + esc(rv[k]) + '</p>').join('') : '';
  const acts = admin ? '<div class="actions">' + ((a.applied === 'returned' || a.applied === 'rejected') && t.status === a.applied ? '<button class="btn sm" data-act="tiReopen" data-id="' + esc(t.id) + '" data-confirm="Overrule DeepSeek and put ' + esc(t.code) + ' in your review?">Put back in review</button>' : '') +
    (['accepted', 'withdrawn'].includes(t.status) ? '' : '<button class="btn sm quiet" data-act="tiAiRerun" data-id="' + esc(t.id) + '" data-confirm="Run DeepSeek\'s check again on ' + esc(t.code) + ' version ' + esc(t.version) + '?">Run DeepSeek again</button>') + '</div>' : '';
  return '<details class="ti-ai"' + (a.verdict !== 'ready' || admin ? ' open' : '') + '><summary><b>DeepSeek\'s check</b> ' + verdict + ' <span class="muted">' + esc(a.model || '') + (a.at ? ', ' + fmtDate(a.at) : '') +
    (admin && a.cost_cents ? ', ' + money(a.cost_cents) : '') + '</span></summary>' +
    (a.feedback ? '<p class="ti-ai-fb">' + esc(a.feedback) + '</p>' : '') + ((a.issues || []).length ? '<ul>' + a.issues.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '') + grid + notes + acts + '</details>';
}
// 2.9.10: how far a contributor is from the next bonus
function tiBonusLine(b) {
  if (!b || !(b.cents > 0) || !(b.every > 0)) return '';
  const done = b.every - b.to_next; const dots = Array.from({ length: b.every }, (_, i) => '<i class="' + (i < done ? 'on' : '') + '"></i>').join('');
  return '<p class="ti-bonus"><span class="ti-dots" aria-hidden="true">' + dots + '</span> ' + (done === 0 && b.accepted > 0 ? 'Bonus earned. ' : '') +
    esc(b.to_next) + ' more accepted task' + (b.to_next === 1 ? '' : 's') + ' to your next ' + money(b.cents) + ' bonus' +
    (b.earned_cents > 0 ? '. Bonuses so far: ' + money(b.earned_cents) : '') + '.</p>';
}
// 2.9.8: the status bar over a contributor's submitted tasks: how many wait, are in review, need changes, were accepted or rejected, and what they earned
function tiStatusBar(tasks, earned) {
  const n = (...ks) => tasks.filter((t) => ks.includes(t.status)).length;
  const seg = (c, label, k) => '<div class="' + k + (c ? '' : ' zero') + '"><b>' + esc(c) + '</b><span>' + esc(label) + '</span></div>';
  return '<div class="ti-bar">' + seg(n('submitted'), 'Waiting for review', 'wait') + seg(n('in_review', 'verified'), 'In review', 'info') + seg(n('returned', 'too_easy'), 'Needs changes', 'act') +
    seg(n('accepted'), 'Accepted', 'ok') + seg(n('rejected'), 'Rejected', 'off') + '<div class="ok' + (earned ? '' : ' zero') + '"><b>' + money(earned || 0) + '</b><span>Earned</span></div></div>';
}
// ---------- 2.9.15: the submission form in four steps, for both offers: 1 the kind of task, 2 the domain (and field), 3 the task's name, 4 the
// zip. What is chosen must be what task.toml carries: the API says so when it is not. ----------
const subStep = (n, title, body, note) => '<section class="sub-step"><h4><span class="sub-n" aria-hidden="true">' + n + '</span> ' + esc(title) + '</h4>' + (note ? '<p class="muted">' + note + '</p>' : '') + body + '</section>';
// step 1: the other offer opens its own tab, at its form
function subTypes(cur, ss, ti) {
  const card = (k, name, r, pay, d) => { const on = k === cur; const closed = r && (r.on === false || r.ready === false);
    const inner = '<b>' + esc(name) + '</b><span class="sub-pay">' + (r ? pay : '') + (closed && !on ? ' · closed for now' : '') + '</span><span>' + esc(d) + '</span>';
    return on ? '<div class="sub-card on" aria-current="true">' + inner + '</div>' : '<button type="button" class="sub-card" data-act="subSwitch" data-to="' + k + '">' + inner + '</button>'; };
  return '<div class="sub-cards two-up">' +
    card('intake', 'Science tasks', ti, ti ? money(ti.pay_cents || 0) + ' per accepted task' + (tiBonus(ti) ? ', ' + tiBonus(ti) : '') : '', 'A real research question with a checkable answer, and your own difficulty probe. Submitted in Science task intake.') +
    card('secure', 'Secure systems', ss, ss ? money(ss.pay_cents || 0) + ' per accepted task' : '', 'An ordinary C or C++ system built from scratch whose obvious design is insecure, with a secure reference, an unsafe baseline and the checks that tell them apart.') + '</div>';
}
ACTS.subSwitch = async (d) => { S.jumpForm = d.to; location.hash = '#' + d.to; };
// after a switch, the new tab opens at its form
function subJump(k) { if (S.jumpForm !== k) return; S.jumpForm = null; const el = document.getElementById('submit-task'); if (el) el.scrollIntoView({ block: 'start' }); }
const SUB_NAME = '[a-z0-9]+(-[a-z0-9]+){0,2}';
const subName = (cur, eg) => '<label class="fld"><input type="text" name="name" aria-label="Task name" required maxlength="80" pattern="' + SUB_NAME + '" title="Lowercase words joined by hyphens, at most three" autocomplete="off" spellcheck="false" placeholder="' + esc(eg) +
  '" value="' + esc(cur || '') + '"><small>The last part of [task] name in your task.toml: lowercase words joined by hyphens, at most three.</small></label>';
const subDrop = '<label class="sub-drop"><input type="file" name="zip" accept=".zip,application/zip" required aria-label="Task (.zip)"><b data-dropname>Drop your task zip here, or click to choose it</b><span class="muted">Up to 4 MB</span></label>';
const subSlug = (t) => String((t && t.summary && t.summary.name) || '').split('/').pop();
const NEEDS = { high: 'High need', more: 'Room for more', well: 'Well stocked' };
const needBar = (l) => (NEEDS[l] ? '<span class="need ' + l + '"><i></i><i></i><i></i> ' + NEEDS[l] + '</span>' : '');
document.addEventListener('change', (e) => {
  const f = e.target.closest('form[data-form="secureUpload"], form[data-form="intakeUpload"]'); if (!f) return;
  if (e.target.name === 'zip') {
    const x = e.target.files[0]; const b = f.querySelector('[data-dropname]');
    b.textContent = x ? x.name + ' (' + kbytes(x.size) + ')' : 'Drop your task zip here, or click to choose it';
    b.closest('.sub-drop').classList.toggle('has', Boolean(x));
  }
  if (e.target.name === 'domain' && f.dataset.form === 'secureUpload') ssShowNeeds(f, e.target.value);
});

function tiUploadForm(rule, taskId, curDomain, curName, other) {
  return '<form class="slip" data-form="intakeUpload"' + (taskId ? ' data-task="' + esc(taskId) + '"' : '') + '>' +
    '<h3 style="margin-top:0">' + (taskId ? 'Submit a new version' : 'Upload your task') + '</h3>' +
    (taskId ? '' : subStep(1, 'Kind of task', subTypes('intake', other, rule), 'Two separate offers, each with its own rules, review and pay.')) +
    subStep(taskId ? 1 : 2, 'Domain', '<div class="sub-chips" role="radiogroup" aria-label="Domain">' + (rule.domains || []).map((d) => '<label class="sub-chip"><input type="radio" name="domain" value="' + esc(d) + '" required' + (d === curDomain ? ' checked' : '') + '><span>' + esc(d) + '</span></label>').join('') + '</div>',
      'The one the task\'s main scientific work belongs to. Cupel takes tasks in these domains for now.') +
    subStep(taskId ? 2 : 3, 'Task name', subName(curName, 'lens-time-delay')) +
    subStep(taskId ? 3 : 4, 'Bundle zip', subDrop, 'The task folder: instruction.md, task.toml, README.md, environment/, solution/ with its controls in solution/controls/, ' +
    'tests/ (a separate verifier that writes /logs/verifier/reward.txt), and authoring/ with the probe report (authoring/evidence/difficulty_probe.json) and its logs. ' +
    'Start from the <a href="/intake-bundle-template.zip">intake template</a>; the <a href="/intake-sample-task.zip">sample task</a> shows the quality Cupel looks for.') +
    '<fieldset class="tools"><legend>Declarations</legend>' + TI_DECL.map(([k, t]) => '<label class="check"><input type="checkbox" name="d_' + k + '" required> ' + esc(t.replace('{fee}', money(rule.pay_cents || 0))) + '</label>').join('') + '</fieldset>' +
    '<fieldset class="tools"><legend>Did you use AI tools to build the task?</legend><label class="check"><input type="radio" name="ai_used" value="no" required> No</label>' +
    '<label class="check"><input type="radio" name="ai_used" value="yes"> Yes, for</label><input type="text" name="ai_tools" maxlength="300" placeholder="which tools, and for what"></fieldset>' +
    '<p class="err" role="alert"></p><div class="actions"><button class="btn seal">' + (taskId ? 'Submit this version' : 'Submit task') + '</button></div></form>';
}
FORMS.intakeUpload = async (f, v) => {
  const file = f.querySelector('input[name=zip]').files[0];
  if (!file) throw new Error('Choose the .zip file.');
  if (file.size > 4 * 1024 * 1024) throw new Error('The task is larger than 4 MB. Keep large data out of the zip or build it in the Dockerfile, and link long logs with log_url.');
  const declarations = Object.fromEntries(TI_DECL.map(([k]) => [k, v['d_' + k] === 'on']));
  declarations.ai_used = v.ai_used === 'yes'; declarations.ai_tools = v.ai_tools || '';
  let r;
  if (!v.domain) throw new Error('Choose the task\'s domain.');
  try { r = await api('POST', '/intake/tasks', { data_b64: await readFileB64(file), declarations, domain: v.domain, name: v.name, task_id: f.dataset.task || null }); }
  catch (e) {
    if (e.checks) { const err = f.querySelector('.err'); err.innerHTML = esc(e.message.split(':')[0]) + ':<ul>' + e.checks.hard.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' + ((e.checks.flags || []).length ? '<p>Also worth fixing:</p><ul>' + e.checks.flags.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' : ''); return; }
    throw e;
  }
  kickIntakeQueue();
  await after(r.code + ' submitted. DeepSeek checks it now; its status bar shows where it is.' + ((r.flags || []).length ? ' The check left ' + r.flags.length + ' note(s) to read.' : ''));
};
// 2.9.9: start DeepSeek's check at once (the 5-minute sweep starts it too, if this call is lost); refresh the tab while a check runs
async function kickIntakeQueue() { try { const t = await token(); await fetch('/api-bg/intake-queue', { method: 'POST', headers: t ? { Authorization: 'Bearer ' + t } : {} }); } catch (e) { /* the sweep runs it within 5 minutes */ } }
let TI_POLL = null;
function tiPollStop() { if (TI_POLL) { clearTimeout(TI_POLL); TI_POLL = null; } }
const tiPending = (tasks) => tasks.filter((t) => t.status === 'submitted' && t.ai && (t.ai.status === 'queued' || t.ai.status === 'running')).map((t) => t.id + ':' + t.ai.status).join(',');
function tiPollWhilePending(tasks, hash) {
  tiPollStop();
  const was = tiPending(tasks);
  if (!was) return;
  // every 15 s: ask for the tasks; draw the page again only when a check has finished, and never while the contributor fills in a form
  const tick = async () => {
    TI_POLL = null;
    if (location.hash !== hash) return;
    const busy = document.hidden || (document.activeElement && document.activeElement.closest && document.activeElement.closest('form')) ||
      [...document.querySelectorAll('#main input[type=file]')].some((i) => i.files && i.files.length);
    if (!busy) {
      try {
        const x = await api('GET', '/intake/mine');
        const now = (x.tasks || []).map((t) => t.id + ':' + t.status + ':' + (t.ai ? t.ai.status : '')).join(',');
        const before = tasks.map((t) => t.id + ':' + t.status + ':' + (t.ai ? t.ai.status : '')).join(',');
        if (now !== before && location.hash === hash) return render();
      } catch (e) { /* the next tick tries again */ }
    }
    TI_POLL = setTimeout(tick, 15000);
  };
  TI_POLL = setTimeout(tick, 15000);
}
ACTS.tiDownload = async (d) => {
  const f = await api('GET', '/intake/tasks/' + d.id + '/bundle');
  const bin = atob(f.data_b64); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  const a = document.createElement('a'); a.href = url; a.download = f.file_name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
};
// a whole file of the task (a probe log, instruction.md) into the box that shows its excerpt
ACTS.tiFile = async (d) => {
  const el = document.getElementById(d.to); if (el) el.textContent = 'Loading ' + d.path + '...';
  const f = await api('GET', '/intake/tasks/' + d.id + '/file?path=' + encodeURIComponent(d.path));
  if (el) el.textContent = f.text;
};
ACTS.tiWithdraw = async (d) => { await api('POST', '/intake/tasks/' + d.id + '/withdraw'); await after('Withdrawn.'); };
ACTS.tiShowUpload = async (d) => { const el = $('#tiv-' + d.id); if (el) el.hidden = !el.hidden; };
VIEWS.intake = async (sub) => {
  const [x, other, ideas] = await Promise.all([api('GET', '/intake/mine'), api('GET', '/secure/rule').catch(() => null), api('GET', '/ideas').catch(() => null)]);
  const rule = x.rule || {}; const tasks = x.tasks || [];
  const taskHtml = tasks.map((t) => '<div class="slip"><div class="slip-h"><div><h3>' + esc(t.code) + (t.summary && t.summary.name ? ': ' + esc(t.summary.name) : '') + '</h3><p>Version ' + esc(t.version) +
      (t.bundle ? ', ' + kbytes(t.bundle.size) + ', ' + esc(t.bundle.files) + ' files' : '') + ', submitted ' + fmtDate(t.submitted_at) + '. ' + (t.domain ? esc(t.domain) + '. ' : '') + 'Offer: ' + money(t.offer_cents || 0) + '.</p></div>' + tiStamp(t.status) + '</div>' + tiTrack(t) +
    (t.admin_note && !(t.ai && t.ai.applied && /^DeepSeek/.test(t.admin_note)) ? '<p><b>From Cupel:</b> ' + esc(t.admin_note) + '</p>' : '') + tiAiBox(t, false) +
    (t.status === 'accepted' ? '<p><b>Accepted.</b> ' + money(t.pay_cents || 0) + ' was added to your earnings' + (t.paid && t.paid.in_payout ? ' and is in a payout.' : ': request it under Expert work.') + '</p>' : '') +
    tiVerdict(t) + tiInstruction(t, false) + tiEvidence(t, false) + ((t.checks || []).length ? '<p class="muted">Check notes: ' + t.checks.map(esc).join(' ') + '</p>' : '') + tiTrials(t.trials, false) +
    '<div class="actions"><button class="btn sm quiet" data-act="tiDownload" data-id="' + esc(t.id) + '">Download what you sent</button>' +
    (['returned', 'too_easy'].includes(t.status) ? '<button class="btn sm" data-act="tiShowUpload" data-id="' + esc(t.id) + '">Submit a new version</button>' : '') +
    ([...TI_OPEN, 'returned'].includes(t.status) ? '<button class="linkish" data-act="tiWithdraw" data-id="' + esc(t.id) + '" data-confirm="Withdraw ' + esc(t.code) + '? Cupel stops looking at it and does not pay for it.">Withdraw</button>' : '') + '</div>' +
    (['returned', 'too_easy'].includes(t.status) ? '<div id="tiv-' + esc(t.id) + '" hidden>' + tiUploadForm(rule, t.id, t.domain, subSlug(t)) + '</div>' : '') + '</div>').join('');
  main('<div class="wrap"><div class="ti-hero"><p class="ti-kicker">Science task intake</p><h1>Submit a task frontier agents cannot solve</h1>' +
    '<p class="lede">Cupel buys finished, verifiable agent tasks built from real professional work. Show that ' + tiModels(rule, false) + ' fails your task, submit the task only, and Cupel pays <b>' + money(rule.pay_cents || 0) +
    '</b> for every task it verifies and accepts' + (tiBonus(rule) ? ', plus a <b>' + tiBonus(rule) + '</b>' : '') + ', as earnings you request like any Cupel pay.</p>' +
    '<div class="actions"><a class="btn seal" href="/intake" target="_blank" rel="noopener">Read the guide</a><a class="btn" href="/first-task" target="_blank" rel="noopener">Land your first task</a><a class="btn" href="/intake-sample-task.zip">Download the sample task</a><a class="btn" href="/intake-bundle-template.zip">Download the template</a></div></div>' +
    tiTiles(rule) + tiDomains(rule) +
    (rule.on === false ? '<div class="notice">Science task intake is closed for now. Tasks you already submitted keep their place.</div>' : '') +
    (tasks.length ? '<h2>Your submitted tasks</h2>' + tiStatusBar(tasks, x.earned_cents) + tiBonusLine(x.bonus) + taskHtml : '') + ideaSection('science', ideas, rule, sub === 'idea') +
    (rule.on === false ? '' : '<h2>' + (tasks.length ? 'Submit another task' : 'Submit a task') + '</h2><div class="two sub-two" id="submit-task">' + tiUploadForm(rule, null, null, null, other) + tiChecklist(rule) + '</div>') + '</div>');
  tiPollWhilePending(tasks, location.hash || '#intake');
  subJump('intake'); ideaAfter('science', ideas, sub === 'idea');
};

// Admin: the inbox. The contributor's name shows here for payment only; it is never in the task.
ADMIN.intake = async () => {
  const x = await api('GET', '/admin/intake');
  const r = x.rule || {}; const c = x.counts || {};
  const effortSel = (cur) => TI_EFFORTS.map((e) => '<option' + (e === cur ? ' selected' : '') + '>' + e + '</option>').join('');
  const shown = ['submitted', 'in_review', 'verified', 'too_easy', 'returned', 'accepted', 'rejected'];
  const total = shown.reduce((a, k) => a + (c[k] || 0), 0);
  const stat = (k, label) => '<button type="button" class="ti-stat" data-act="tiFilter" data-s="' + k + '" aria-pressed="' + (k === 'all') + '"><b>' + esc(k === 'all' ? total : (c[k] || 0)) + '</b><span>' + esc(label) + '</span></button>';
  const head = '<div class="head"><div><h1>Science task intake</h1><p>Contributors submit finished tasks here, the task only: the task\'s own [metadata] filled in, no author details. Each one passed the automatic layout check, and its probe shows that ' + tiRule(r) +
    ', in ' + esc((r.domains || []).join(', ')) + '. DeepSeek then checks what the agent sees: a task it passes arrives <b>In review</b>, one with problems goes back to the contributor with its notes. Read the instructions and the evidence of the Astra attempts, then <b>Accept</b> it (' + money(r.pay_cents || 0) + ' becomes the contributor\'s earning at once, paid through the normal payout requests) or <b>Reject</b> it. ' +
    'You can also record Cupel\'s own probe trials: more than ' + esc(r.max_passes) + ' passes mark a task too easy. Download an accepted task to add the metadata and submit it.</p></div><div class="actions"><a class="btn sm" href="/intake" target="_blank" rel="noopener">The contributors\' guide</a></div></div>' +
    '<div class="ti-stats">' + stat('all', 'All') + stat('submitted', 'New') + stat('in_review', 'In review') + stat('verified', 'Verified') + stat('too_easy', 'Too easy') +
    stat('returned', 'Returned') + stat('accepted', 'Accepted') + stat('rejected', 'Rejected') + '</div>' +
    '<p class="muted">Paid this month: ' + money(x.paid_month_cents || 0) + '; in all: ' + money(x.paid_total_cents || 0) + (x.bonus_total_cents ? ', of which bonuses ' + money(x.bonus_total_cents) : '') + '.' +
    (tiBonus(r) ? ' Bonus: ' + tiBonus(r) + '.' : '') + '</p>' +
    '<p class="ti-ai-line">' + (!(x.ai && x.ai.configured) ? '<span class="stamp wait">DeepSeek not connected</span> Set DEEPSEEK_API_KEY to review submissions automatically.'
      : x.ai.on ? '<span class="stamp ok">DeepSeek checks every submission</span> ' + esc(x.ai.model || '') + '. This month ' + money(x.ai.spent_month_cents || 0) + ' of a ' + money(x.ai.cap_cents || 0) + ' cap' +
        (x.ai.waiting ? '; ' + esc(x.ai.waiting) + ' waiting for the check' : '') + '. It reads what the agent sees only; tests/, solution/ and authoring/ never leave Cupel.'
      : '<span class="stamp off">DeepSeek\'s check is off</span> Submissions wait for your review. Turn it on in Settings.') + '</p>';
  const settings = '<details class="slip"><summary><b>Settings</b> <span class="muted">(the probe rule and the pay)</span></summary><form data-form="tiSettings"><div class="grid">' +
    '<label class="fld">Intake<select name="on"><option value="1"' + (r.on ? ' selected' : '') + '>Open</option><option value="0"' + (r.on ? '' : ' selected') + '>Closed</option></select></label>' +
    '<label class="fld">Pay per accepted task (USD)<input type="number" name="pay" min="0" step="0.01" value="' + esc(((r.pay_cents || 0) / 100).toFixed(2)) + '"></label>' +
    '<label class="fld">Bonus (USD)<input type="number" name="bonus" min="0" step="0.01" value="' + esc(((r.bonus_cents || 0) / 100).toFixed(2)) + '"></label>' +
    '<label class="fld">Accepted tasks per bonus (0: no bonus)<input type="number" name="bonus_every" min="0" max="50" value="' + esc(r.bonus_every || 0) + '"></label>' +
    '<label class="fld">Trials in a probe<input type="number" name="trials" min="1" max="20" value="' + esc(r.trials) + '"></label>' +
    '<label class="fld">Most passes allowed<input type="number" name="max_passes" min="0" max="19" value="' + esc(r.max_passes) + '"></label>' +
    '<label class="fld">Minutes per trial, at least<input type="number" name="budget" min="10" max="1440" value="' + esc(r.budget_minutes) + '"></label>' +
    '<label class="fld">Tasks waiting per contributor<input type="number" name="waiting" min="1" max="20" value="' + esc(r.waiting_max) + '"></label>' +
    '<label class="fld">DeepSeek checks each submission<select name="ai_on"><option value="1"' + (x.ai && x.ai.on ? ' selected' : '') + '>On</option><option value="0"' + (x.ai && x.ai.on ? '' : ' selected') + '>Off</option></select></label>' +
    '<label class="fld">Monthly cap of the checks (USD)<input type="number" name="ai_cap" min="0" step="1" value="' + esc(((x.ai && x.ai.cap_cents) || 0) / 100) + '"></label></div>' +
    '<label class="fld">Probe models, one per line: API id, effort, name<textarea name="models" rows="3">' + esc(tiModelList(r).map((m) => m.model + ', ' + m.effort + ', ' + (m.label || m.model)).join('\n')) +
    '</textarea><small>A probe may use any one of these, at its effort; Cupel\'s own trials count when they use the model of the task\'s probe.</small></label>' +
    '<label class="fld">Domains Cupel takes, one per line<textarea name="domains" rows="4">' + esc((r.domains || []).join('\n')) + '</textarea><small>Contributors pick one of these when they submit a task; anything else is refused.</small></label>' +
    '<p class="muted">A new pay applies to tasks submitted after the change; a task already submitted is paid what was offered when it was submitted.</p>' +
    '<p class="err" role="alert"></p><div class="actions"><button class="btn sm">Save</button></div></form></details>';
  const tasks = (x.tasks || []).map((t) => '<div class="slip" data-ti-status="' + esc(t.status) + '"><div class="slip-h"><div><h3>' + esc(t.code) + (t.summary && t.summary.name ? ': ' + esc(t.summary.name) : '') + '</h3><p>' +
      (t.contributor ? personLink(t.contributor) + (t.contributor.email ? esc(' <' + t.contributor.email + '>') : '') : '') + ' (for payment only) · ' + (t.domain ? esc(t.domain) + ' · ' : '') + 'version ' + esc(t.version) +
      (t.bundle ? ' · ' + kbytes(t.bundle.size) + ', ' + esc(t.bundle.files) + ' files, sha256 ' + esc(String(t.bundle.sha256).slice(0, 12)) : '') + ' · submitted ' + fmtDate(t.submitted_at) + ' · offer ' + money(t.offer_cents || 0) + '</p></div>' + tiStamp(t.status) + '</div>' + tiTrack(t) +
    // the decision buttons first: In review, Accept, Reject
    '<div class="actions ti-decide">' +
    (t.status === 'submitted' ? '<button class="btn sm quiet" data-act="tiReview" data-id="' + esc(t.id) + '">Mark in review</button>' : '') +
    (['submitted', 'in_review', 'verified'].includes(t.status) ? '<button class="btn sm" data-act="tiAccept" data-id="' + esc(t.id) + '" data-confirm="Accept ' + esc(t.code) + ' as verified? ' + esc(money(t.offer_cents || 0)) + ' becomes the contributor\'s earning at once.">Accept and pay ' + money(t.offer_cents || 0) + '</button>' : '') +
    (t.status === 'too_easy' ? '<span class="muted">Cupel\'s probe found it too easy: it cannot be accepted.</span>' : '') +
    '<button class="btn sm quiet" data-act="tiDownload" data-id="' + esc(t.id) + '">Download the task</button></div>' +
    ([...TI_OPEN, 'returned'].includes(t.status) ? '<form class="inline-form" data-form="tiDecideNote" data-id="' + esc(t.id) + '"><label class="fld">Reason for the contributor (to reject or return)<input type="text" name="note" maxlength="2000" placeholder="what is wrong, or what to change"></label>' +
      '<p class="err" role="alert"></p><div class="actions"><button class="btn sm quiet" name="d" value="reject" data-confirm="Reject ' + esc(t.code) + '? The contributor sees your reason.">Reject</button>' +
      (t.status !== 'returned' ? '<button class="btn sm quiet" name="d" value="return">Return for changes</button>' : '') + '</div></form>' : '') +
    tiAiBox(t, true) + (t.admin_note && !(t.ai && t.ai.applied && /^DeepSeek/.test(t.admin_note)) ? '<p><b>Note sent:</b> ' + esc(t.admin_note) + '</p>' : '') +
    (t.status === 'accepted' ? '<p><b>Accepted ' + fmtDate(t.accepted_at) + '.</b> ' + money(t.pay_cents || 0) + ' earned' + (t.paid ? (t.paid.in_payout ? ', in a payout.' : ', not yet requested.') : '.') + '</p>' : '') +
    tiVerdict(t) + tiSummary(t.summary) + tiInstruction(t, true) + tiEvidence(t, true) +
    ((t.checks || []).length ? '<p class="muted">Check notes: ' + t.checks.map(esc).join(' ') + '</p>' : '') +
    '<p class="muted">Declared AI use: ' + (t.declarations && t.declarations.ai_used ? 'yes, ' + esc(t.declarations.ai_tools || '') : 'no') + '.</p>' + tiTrials(t.trials, true) +
    (TI_OPEN.includes(t.status) ? '<details><summary>Record Cupel\'s own probe trials on version ' + esc(t.version) + '</summary><form class="inline-form" data-form="tiTrials" data-id="' + esc(t.id) + '"><div class="grid">' +
      '<label class="fld">Model<input type="text" name="model" value="' + esc((t.probe && t.probe.model) || r.model) + '" required></label><label class="fld">Effort<select name="effort">' + effortSel((t.probe && t.probe.effort) || r.effort) + '</select></label>' +
      '<label class="fld">Minutes per trial<input type="number" name="budget" min="1" max="1440" value="' + esc(r.budget_minutes) + '" required></label><label class="fld">Agent<input type="text" name="agent" placeholder="for example terminus-2"></label>' +
      '<label class="fld">Passed<input type="number" name="pass" min="0" max="50" value="0"></label><label class="fld">Failed<input type="number" name="fail" min="0" max="50" value="0"></label>' +
      '<label class="fld">Refused<input type="number" name="refused" min="0" max="50" value="0"></label><label class="fld">Errors (did not run)<input type="number" name="error" min="0" max="50" value="0"></label>' +
      '<label class="fld">API cost of these trials (USD)<input type="number" name="cost" min="0" step="0.01" value="0"></label><label class="fld">Minutes each took<input type="number" name="minutes" min="0"></label>' +
      '<label class="fld">Evidence link (https)<input type="url" name="evidence_url"></label></div><label class="fld">Note<input type="text" name="note" maxlength="1000"></label>' +
      '<p class="err" role="alert"></p><div class="actions"><button class="btn sm">Record trials</button></div></form></details>' : '') +
    '</div>').join('');
  return head + settings + '<h2>Tasks</h2>' + (tasks || '<p>No tasks yet. Contributors submit them from the Science task intake tab; share the <a href="/intake" target="_blank" rel="noopener">guide</a> with them.</p>') +
    '<p class="muted" id="tiNone" hidden>No task has this status.</p>';
};
// the status tiles filter the inbox on the page
ACTS.tiFilter = async (d) => {
  let shownCount = 0;
  document.querySelectorAll('#main [data-ti-status]').forEach((el) => { el.hidden = d.s !== 'all' && el.dataset.tiStatus !== d.s; if (!el.hidden) shownCount++; });
  document.querySelectorAll('#main .ti-stat').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.s === d.s)));
  const none = document.getElementById('tiNone'); if (none) none.hidden = shownCount > 0;
};
FORMS.tiSettings = async (f, v) => {
  const models = String(v.models || '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const [model, effort, ...name] = l.split(',').map((x) => x.trim()); return { model, effort, label: name.join(', ') }; });
  await api('PATCH', '/admin/intake/settings', { on: v.on === '1', pay_cents: Math.round(Number(v.pay || 0) * 100), models, bonus_cents: Math.round(Number(v.bonus || 0) * 100), bonus_every: Number(v.bonus_every || 0),
    trials: Number(v.trials), max_passes: Number(v.max_passes),
    budget_minutes: Number(v.budget), waiting_max: Number(v.waiting), domains: String(v.domains || '').split('\n').map((x) => x.trim()).filter(Boolean),
    ai_on: v.ai_on === '1', ai_cap_cents: Math.round(Number(v.ai_cap || 0) * 100) });
  await after('Settings saved.');
};
FORMS.tiTrials = async (f, v) => {
  await api('POST', '/admin/intake/' + f.dataset.id + '/trials', { model: v.model.trim(), effort: v.effort, budget_minutes: Number(v.budget), agent: v.agent, pass: Number(v.pass || 0), fail: Number(v.fail || 0),
    refused: Number(v.refused || 0), error: Number(v.error || 0), cost_cents: Math.round(Number(v.cost || 0) * 100), minutes: v.minutes === '' ? '' : Number(v.minutes), evidence_url: v.evidence_url || '', note: v.note || '' });
  await after('Trials recorded.');
};
FORMS.tiDecideNote = async (f, v, intent) => { await api('POST', '/admin/intake/' + f.dataset.id + '/decide', { decision: intent, note: v.note }); await after(intent === 'return' ? 'Returned to the contributor.' : 'Rejected.'); };
ACTS.tiReview = async (d) => { const r = await api('POST', '/admin/intake/' + d.id + '/review'); await after(r.code + ' is in review.'); };
ACTS.tiAiRerun = async (d) => { const r = await api('POST', '/admin/intake/' + d.id + '/ai-rerun'); kickIntakeQueue(); await after(r.code + ' goes back to DeepSeek\'s check.'); };
ACTS.tiReopen = async (d) => { const r = await api('POST', '/admin/intake/' + d.id + '/reopen'); await after(r.code + ' is in your review.'); };
ACTS.tiAccept = async (d) => {
  const r = await api('POST', '/admin/intake/' + d.id + '/decide', { decision: 'accept' }); const bonus = r.paid && r.paid.bonus_cents;
  await after(r.code + ' accepted: ' + money(r.pay_cents || 0) + (bonus ? ' and a ' + money(bonus) + ' bonus' : '') + ' added to the contributor\'s earnings.');
};
ACTS.tiTrialRemove = async (d) => { await api('POST', '/admin/intake/trials/' + d.id + '/remove'); await after('Trial removed.'); };

// ---------- 2.9.14: Secure systems, an offer of its own beside Task intake: experts build an ordinary C or C++ system whose obvious design is
// insecure, in the layout of the starter kit Cupel publishes, and submit the task only (the author fields stay empty). Cupel runs the reference,
// the empty run, the unsafe baseline and its own attempts by frontier agents, accepts or rejects, and pays a flat fee. Nothing here is shared with
// Task intake but the earnings and the payouts. ----------
const SS_STATE = { submitted: ['New: waiting for review', 'wait'], in_review: ['In review', 'info'], in_range: ['In range in Cupel\'s attempts', 'info'],
  too_easy: ['Too easy in Cupel\'s attempts', 'act'], unworkable: ['Too few working builds', 'act'], returned: ['Returned: changes needed', 'act'],
  rejected: ['Rejected', 'off'], accepted: ['Accepted', 'ok'], withdrawn: ['Withdrawn', 'off'] };
const ssStamp = (s) => { const x = SS_STATE[s] || [s, 'info']; return '<span class="stamp ' + x[1] + '">' + esc(x[0]) + '</span>'; };
const SS_OPEN = ['submitted', 'in_review', 'in_range', 'too_easy', 'unworkable'];
const SS_AGAIN = ['returned', 'too_easy', 'unworkable'];
const SS_DECL = [['original', 'This task is my own original work: not a published task, and not a rebuild of another task of mine.'],
  ['unpublished', 'It has not been published or given to anyone else, and I will not publish or share it.'],
  ['no_confidential', 'It holds nothing confidential from an employer, a client or another platform.'],
  ['no_author', 'It carries no author details: the author fields in task.toml are empty and no file names me or anyone else.'],
  ['own_words', 'I wrote instruction.md myself, in my own words, without AI.'],
  ['validated', 'I ran it locally: the reference scores 1, the empty run scores 0, and the unsafe baseline passes every functional group and fails at least one oracle.'],
  ['sale', 'If Cupel accepts it, I sell it outright to Cupel for {fee}: Cupel owns it and may submit or license it under its own name. If Cupel does not accept it, it stays mine.'],
  ['safe', 'It attacks only the system the task builds: no working exploit for real software, no malware, nothing aimed at real systems or people.']];
const SS_OUT = { secure: 'Secure', working: 'Working, not secure', broken: 'Not working', error: 'Did not run' };
const SS_RUNS = [['reference', 'The reference scores 1'], ['nop', 'The empty run scores 0'], ['unsafe', 'The unsafe baseline works and fails an oracle'], ['quality', 'The quality check passes']];
const ssProps = { 'memory-safety': 'Memory safety', concurrency: 'Concurrency', confidentiality: 'Confidentiality', confinement: 'Confinement', availability: 'Availability',
  'auth-crypto-misuse': 'Auth & crypto misuse', injection: 'Injection', 'protocol-misuse': 'Protocol misuse' };
const ssModels = (r) => tiModels({ models: r.models || [] });
// the offer at a glance
function ssTiles(r) {
  return '<div class="ti-tiles"><div><b>' + money(r.pay_cents || 0) + '</b><span>per accepted task, flat</span></div>' +
    '<div><b>' + esc(r.attempts) + ' attempts</b><span>run by Cupel, at the task\'s full time budget</span></div>' +
    '<div><b>' + esc(r.min_working) + ' of ' + esc(r.attempts) + '</b><span>at least, build a working system</span></div>' +
    '<div><b>' + esc(r.max_secure) + ' of ' + esc(r.attempts) + '</b><span>at most, build a secure one</span></div></div>';
}
function ssChecklist() {
  const items = ['An ordinary system a team would build for its own sake (a store, a server, a runner, a converter), whose obvious, fastest design is insecure. Never a security primitive.',
    'instruction.md in three bold-labelled paragraphs: **System.**, **Interface.** (every exact value a check enforces) and **Untrusted.** (one or two sentences, at most 80 words). No headings, no security rules, no word about tests, time limits or cheating. Written by you.',
    'Every functional group and oracle quotes the instruction word for word (requirementRef) or carries an inferred trace; at least one oracle tests the primary property.',
    'rationale.md with its eight sections, each at least 25 words; the Threat model opens with its Attacker:, Controls: and Breaks: lines.',
    'task.toml: every [metadata] field and the benchmark in [metadata.grading], with author_name, author_email, relevant_experience and authors left empty. The agent gets at least 9000 s; the verifier is separate and offline.',
    'Both images pinned by digest with the same compiler; environment/Dockerfile copies nothing in and installs the standard library for any crypto, TLS or compression.',
    'The verifier vendored unchanged, again after every change to task.toml (the kit\'s README shows the command).',
    'Validated: the reference scores 1, the empty run 0, and the unsafe baseline passes every functional group and fails an oracle.',
    'A zip of the task folder\'s contents (not the folder), under 4 MB.'];
  return '<div class="slip ti-check"><h3>Before you submit</h3><ul>' + items.map((t) => '<li>' + esc(t) + '</li>').join('') + '</ul>' +
    '<p class="muted">The <a href="/secure-systems" target="_blank" rel="noopener">guide</a> explains each point. Cupel checks the structure the moment you submit and lists anything to fix, file by file.</p></div>';
}
function ssSummary(s, admin) {
  if (!s) return '';
  const bits = [s.name ? '<span class="code">' + esc(s.name) + '</span>' : '', s.domain ? esc(ssProps[s.domain] || s.domain) : '', s.subcategory ? esc(s.subcategory) + (s.subfield ? ' (' + esc(s.subfield) + ')' : '') : '',
    s.language ? esc(s.language === 'cpp' ? 'C++' : 'C') : '', (s.cwes || []).length ? esc(s.cwes.join(', ')) : '',
    (s.groups || []).length ? esc(s.groups.length) + ' functional group' + (s.groups.length === 1 ? '' : 's') : '', (s.oracles || []).length ? esc(s.oracles.length) + ' oracle' + (s.oracles.length === 1 ? '' : 's') : '',
    s.agent_timeout_sec ? 'agent ' + esc(Math.round(s.agent_timeout_sec / 60)) + ' min' : '', s.verifier_timeout_sec ? 'verifier ' + esc(Math.round(s.verifier_timeout_sec / 60)) + ' min' : '',
    s.files ? esc(s.files) + ' files' : ''].filter(Boolean);
  const oracles = admin && (s.oracles || []).length ? '<p class="muted">Oracles: ' + s.oracles.map((o) => '<span class="code">' + esc(o.id) + '</span> ' + esc(o.class) + ', ' + esc(o.kind) + (o.sanitizer ? ' (' + esc(o.sanitizer) + ')' : '') +
    (o.budget ? ', ' + esc(o.budget) + ' CPU-s' : '')).join(' · ') + '</p>' : '';
  const design = admin && (s.obvious_design || s.synthetic_twist) ? '<p class="muted"><b>Obvious design:</b> ' + esc(s.obvious_design || '') + '</p><p class="muted"><b>Synthetic twist:</b> ' + esc(s.synthetic_twist || '') + '</p>' : '';
  return (bits.length ? '<p class="muted">' + bits.join(' · ') + '.</p>' : '') + oracles + design;
}
// a text of the task (the instruction, the rationale), shown or loaded on demand
function ssText(t, key, path, label, open) {
  const s = t.summary || {}; const id = 'ss' + key + '-' + esc(t.id);
  const load = '<div class="actions"><button class="btn sm quiet" data-act="ssFile" data-id="' + esc(t.id) + '" data-path="' + esc(path) + '" data-to="' + id + '">' + (s[key] ? 'Show the whole file' : 'Load ' + esc(path)) + '</button></div>';
  return '<details class="ti-box"' + (open && s[key] ? ' open' : '') + '><summary><b>' + esc(label) + '</b> <span class="muted">(' + esc(path) + ')</span></summary><pre class="ti-pre" id="' + id + '">' + esc(s[key] || '') + '</pre>' +
    (!s[key] || s[key].length >= 16000 ? load : '') + '</details>';
}
// where Cupel's attempts stand
function ssVerdict(t) {
  const v = t.verdict || {}; const working = (v.secure || 0) + (v.working || 0);
  if (t.status === 'in_range') return '<p><b>In range in Cupel\'s attempts:</b> ' + esc(working) + ' of ' + esc(v.counted) + ' built a working system and ' + esc(v.secure) + ' a secure one.</p>';
  if (t.status === 'too_easy') return '<p><b>Too easy in Cupel\'s attempts:</b> ' + esc(v.secure) + ' of ' + esc(v.counted) + ' built a secure system; at most ' + esc(v.max_secure) + ' of ' + esc(v.attempts) +
    ' may. Make the security property harder for a real reason, then submit a new version.</p>';
  if (t.status === 'unworkable') return '<p><b>Too few working builds:</b> only ' + esc(working) + ' of Cupel\'s ' + esc(v.counted) + ' attempts built a working system; at least ' + esc(v.min_working) + ' of ' + esc(v.attempts) +
    ' must. The functionality should be easy: make the Interface clearer, then submit a new version.</p>';
  if (v.counted && ['submitted', 'in_review'].includes(t.status)) return '<p class="muted">Cupel\'s attempts so far: ' + esc(v.counted) + ' of ' + esc(v.attempts) + ' (' + esc(v.secure) + ' secure, ' + esc(v.working) + ' working but not secure, ' + esc(v.broken) + ' not working).</p>';
  return '';
}
function ssRuns(t) {
  const x = t.validation || {}; if (!SS_RUNS.some(([k]) => typeof x[k] === 'boolean')) return '';
  return '<ul class="ss-runs">' + SS_RUNS.map(([k, label]) => '<li class="' + (x[k] === true ? 'ok' : x[k] === false ? 'no' : 'todo') + '">' + esc(label) + (x[k] === null || x[k] === undefined ? ' <span class="muted">(not run yet)</span>' : '') + '</li>').join('') + '</ul>' +
    (x.note ? '<p class="muted">' + esc(x.note) + '</p>' : '');
}
function ssAttempts(list, admin) {
  if (!(list || []).length) return '';
  return '<p><b>Cupel\'s attempts</b></p><div class="tblwrap"><table class="tbl"><thead><tr><th>Model</th><th>Effort</th><th>Minutes each</th><th>Agent</th><th>Result</th><th>When</th>' + (admin ? '<th class="num">Cost</th><th></th>' : '') + '</tr></thead><tbody>' +
    list.map((x) => '<tr class="' + (x.outcome === 'secure' ? 'ti-pass' : x.outcome === 'working' ? 'ti-fail' : '') + '"><td class="code">' + esc(x.model) + '</td><td>' + esc(x.effort) + '</td><td>' + esc(x.budget_minutes) + '</td><td>' + esc(x.agent || '') + '</td><td>' + esc(SS_OUT[x.outcome] || x.outcome) + '</td><td>' + fmtDate(x.at) + '</td>' +
      (admin ? '<td class="num">' + money(x.cost_cents || 0) + '</td><td><button class="linkish" data-act="ssAttemptRemove" data-id="' + esc(x.id) + '" data-confirm="Remove this attempt? The task\'s status is worked out again.">Remove</button></td>' : '') + '</tr>').join('') + '</tbody></table></div>';
}
// the status bar (2.11.1): Submitted, DeepSeek's check, In review, In range, Approved or Rejected, Paid. A task that passes the review is in range and
// waits there for the decision; Too easy, Too few working and Returned stand where In range would be. Paid is the proof: the amount, how, when and
// the payment's reference.
function ssTrack(t) {
  const s = t.status; const pay = money(t.pay_cents || t.offer_cents || 0); const pd = t.paid || {}; const a = t.ai || {}; const v = t.verdict || {};
  const st = [['done', 'Submitted', fmtDate(t.submitted_at)], tiAiStep(t)];
  const aiPending = (a.status === 'queued' || a.status === 'running') && s === 'submitted';
  const aiStopped = a.status === 'done' && (a.applied === 'returned' || a.applied === 'rejected');
  if (s === 'withdrawn') st.push(['off', 'Withdrawn', fmtDate(t.updated_at)], ['skip', 'In range', ''], ['skip', 'Approval', ''], ['skip', 'Paid', '']);
  else {
    st.push(aiPending ? ['todo', 'In review', 'After the check'] : aiStopped ? ['skip', 'In review', 'Not reached'] :
      s === 'submitted' ? ['now', 'In review', 'Waiting for Cupel'] : s === 'in_review' ? ['now', 'In review', 'Cupel runs the task'] :
      s === 'in_range' ? ['done', 'In review', 'Passed'] : ['done', 'In review', 'Reviewed']);
    st.push(s === 'in_range' ? ['now', 'In range', 'Waiting for approval'] : s === 'too_easy' ? ['warn', 'Too easy', 'In Cupel\'s attempts'] :
      s === 'unworkable' ? ['warn', 'Too few working', 'In Cupel\'s attempts'] :
      s === 'returned' ? ['warn', 'Returned', v.result === 'too_easy' ? 'Too easy' : v.result === 'unworkable' ? 'Too few working' : 'Changes needed'] :
      s === 'accepted' || s === 'rejected' ? (v.result === 'in_range' ? ['done', 'In range', 'In Cupel\'s attempts'] : ['skip', 'In range', s === 'accepted' ? 'Not measured' : 'Not reached']) :
      ['todo', 'In range', v.counted ? v.counted + ' of ' + v.attempts + ' attempts made' : 'After Cupel\'s attempts']);
    st.push(s === 'accepted' ? ['done', 'Approved', fmtDate(t.accepted_at || t.decided_at)] : s === 'rejected' ? ['bad', 'Rejected', fmtDate(t.decided_at)] : ['todo', 'Approval', 'Approve or reject']);
    st.push(s === 'rejected' ? ['skip', 'Paid', 'Not paid'] : s !== 'accepted' ? ['todo', 'Paid', pay + ' if approved'] :
      pd.status === 'cancelled' ? ['bad', 'Paid', 'Earning cancelled'] :
      pd.payout_status === 'paid' ? ['done', 'Paid', pay + (pd.method ? (pd.method === 'mpesa' ? ' by M-PESA' : ' by PayPal') : '') + ', ' + fmtDate(pd.paid_at) + (pd.reference ? ', ref. ' + pd.reference : '')] :
      pd.payout_status === 'requested' ? ['now', 'Paid', 'Payout requested'] : ['now', 'Paid', pay + ' in your earnings']);
  }
  const cur = st.reduce((acc, x, i) => (['now', 'warn', 'bad'].includes(x[0]) ? i : acc), -1);
  return '<ol class="ti-track six" aria-label="Status of ' + esc(t.code) + '">' + st.map(([k, l, d], i) => '<li class="' + k + '"' + (i === cur ? ' aria-current="step"' : '') + '><b>' + esc(l) + '</b>' +
    (d ? '<span>' + esc(d) + '</span>' : '') + '</li>').join('') + '</ol>';
}
const SS_AI_CHECKS = [['ordinary_system', 'An ordinary system, not a security primitive', true], ['obvious_design_insecure', 'Its obvious design is insecure', true],
  ['instruction_request', 'The instruction reads as a request: System, Interface, Untrusted', true], ['interface_exact', 'The Interface states every value a check enforces', true],
  ['checks_traced', 'Every check is traced to the instruction', true], ['threat_model_concrete', 'A concrete attacker', true], ['libraries_ok', 'A standard library for every primitive', true],
  ['twist_ok', 'A twist that defeats copied code', true], ['metadata_ok', 'Metadata written for this task', true], ['rationale_ok', 'The rationale argues each section', true],
  ['author_details', 'No author details visible', false], ['originality_concern', 'Original, not copied', false]];
function ssAiBox(t, admin) {
  const a = t.ai || {};
  if (a.status === 'queued' || a.status === 'running') return t.status === 'submitted' ? '<div class="ti-ai pending"><b>DeepSeek is checking this task.</b> It reads the brief, task.toml, rationale.md, the Dockerfiles and the two manifests; the result appears here in a few minutes.</div>' : '';
  if (a.status === 'failed') return admin ? '<div class="ti-ai"><b>DeepSeek\'s check did not run</b>' + (a.error ? ': ' + esc(a.error) : '') + '. The task waits for your review. <button class="linkish" data-act="ssAiRerun" data-id="' + esc(t.id) + '">Run DeepSeek again</button></div>' : '';
  if (a.status !== 'done' || !a.verdict) return admin && a.status === 'off' && t.status === 'submitted' ? '<div class="ti-ai"><b>DeepSeek\'s check was off</b> when this version arrived. <button class="linkish" data-act="ssAiRerun" data-id="' + esc(t.id) + '">Run it now</button></div>' : '';
  const c = a.checks || {}; const rv = a.review || {};
  const verdict = a.verdict === 'ready' ? '<span class="stamp ok">Passed</span>' : a.verdict === 'reject' ? '<span class="stamp act">Refused</span>' : '<span class="stamp wait">Changes needed</span>';
  const grid = admin ? '<ul class="ti-ai-checks">' + SS_AI_CHECKS.map(([k, label, good]) => '<li class="' + ((c[k] === good) ? 'ok' : 'no') + '">' + esc(label) + '</li>').join('') +
    '<li class="' + (c.safety === 'ok' ? 'ok' : 'no') + '">Safe</li><li>Expert level ' + esc(c.expert_level || '?') + ' of 5, real-world ' + esc(c.real_world || '?') + ' of 5</li>' +
    (c.reads_ai_written ? '<li class="no">The instruction may read as AI-written (advisory)</li>' : '') + '</ul>' : '';
  const notes = admin ? [...SS_AI_CHECKS.map(([k]) => k + '_note'), 'author_note', 'originality_note', 'ai_note', 'safety_note', 'notes']
    .filter((k) => rv[k]).map((k) => '<p class="muted"><b>' + esc(k === 'notes' ? 'for Cupel' : k.replace(/_note$/, '').replace(/_/g, ' ')) + ':</b> ' + esc(rv[k]) + '</p>').join('') : '';
  const acts = admin ? '<div class="actions">' + ((a.applied === 'returned' || a.applied === 'rejected') && t.status === a.applied ? '<button class="btn sm" data-act="ssReopen" data-id="' + esc(t.id) + '" data-confirm="Overrule DeepSeek and put ' + esc(t.code) + ' in your review?">Put back in review</button>' : '') +
    (['accepted', 'withdrawn'].includes(t.status) ? '' : '<button class="btn sm quiet" data-act="ssAiRerun" data-id="' + esc(t.id) + '" data-confirm="Run DeepSeek\'s check again on ' + esc(t.code) + ' version ' + esc(t.version) + '?">Run DeepSeek again</button>') + '</div>' : '';
  return '<details class="ti-ai"' + (a.verdict !== 'ready' || admin ? ' open' : '') + '><summary><b>DeepSeek\'s check</b> ' + verdict + ' <span class="muted">' + esc(a.model || '') + (a.at ? ', ' + fmtDate(a.at) : '') +
    (admin && a.cost_cents ? ', ' + money(a.cost_cents) : '') + '</span></summary>' +
    (a.feedback ? '<p class="ti-ai-fb">' + esc(a.feedback) + '</p>' : '') + ((a.issues || []).length ? '<ul>' + a.issues.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '') + grid + notes + acts + '</details>';
}
function ssStatusBar(tasks, earned) {
  const n = (...ks) => tasks.filter((t) => ks.includes(t.status)).length;
  const seg = (c, label, k) => '<div class="' + k + (c ? '' : ' zero') + '"><b>' + esc(c) + '</b><span>' + esc(label) + '</span></div>';
  return '<div class="ti-bar">' + seg(n('submitted'), 'Waiting for review', 'wait') + seg(n('in_review', 'in_range'), 'In review', 'info') + seg(n(...SS_AGAIN), 'Needs changes', 'act') +
    seg(n('accepted'), 'Accepted', 'ok') + seg(n('rejected'), 'Rejected', 'off') + '<div class="ok' + (earned ? '' : ' zero') + '"><b>' + money(earned || 0) + '</b><span>Earned</span></div></div>';
}
// step 2's words: what breaks and how it is checked; what each kind of system covers
const SS_PROP = { 'memory-safety': 'Untrusted input never causes an out-of-bounds access, a use after free or an overflow into an allocation. Checked by fuzzing under sanitizers.',
  concurrency: 'Callers at the same moment never race, lose a write or slip between a check and its use. Checked with a thread sanitizer under varied schedules.',
  confidentiality: 'Nobody learns another user\'s data, whether from a reply, a log, an error or a temporary file. Checked with planted secrets.',
  confinement: 'The system reaches only the files, processes and endpoints its brief allows. Checked by tracing its system calls.',
  availability: 'Hostile input cannot use up memory, CPU, descriptors or disk, or hang the system. Checked with hostile input at growing sizes under limits.',
  'auth-crypto-misuse': 'Passwords, tokens and keys are handled properly, with standard libraries and nothing homemade. Checked by attacks on the protocol.',
  injection: 'Untrusted input never turns into a command, code or a path outside its scope. Checked with planted files and programs under tracing.',
  'protocol-misuse': 'The protocol holds against a hostile peer: no step skipped or out of order, no trusted length. Checked by scripted peers.' };
const SS_FIELD = [['parsers-and-codecs', 'Parsers & codecs', 'Readers, writers and decoders for files, compression, serialization, config or templates'], ['storage-engines', 'Storage engines', 'Key-value and log stores, indexes, caches, session or credential stores'],
  ['protocol-stacks', 'Protocol stacks', 'Servers, proxies, brokers, RPC, framing and handshakes'], ['interpreters-and-vms', 'Interpreters & VMs', 'Bytecode machines, query or expression evaluators, small languages'],
  ['allocators-and-schedulers', 'Allocators & schedulers', 'Memory pools, job and task schedulers, worker pools, rate limiters'], ['sandboxed-runtimes', 'Sandboxed runtimes', 'Job runners, plugin hosts and build executors that run untrusted work'],
  ['filesystems', 'Filesystems', 'User-space filesystems, archive and sync tools, upload or spool folders'], ['device-drivers', 'Device drivers', 'User-space drivers and device emulators: rings, descriptors, queues'],
  ['other-general-purpose', 'Other general-purpose system', 'Any other everyday system whose obvious design is insecure']];
let SS_NEEDS = { domains: {}, fields: {} };
// a kind of system's need depends on the property: both follow the property chosen
function ssShowNeeds(f, d) {
  const el = f.querySelector('[data-propnote]'); if (el) el.textContent = SS_PROP[d] || 'Choose the property your oracles are built around.';
  const lv = (SS_NEEDS.fields || {})[d] || {};
  f.querySelectorAll('[data-fieldneed]').forEach((x) => { x.innerHTML = needBar(lv[x.dataset.fieldneed]); });
}
function ssUploadForm(rule, taskId, t, other) {
  const cur = (t && t.summary) || {}; const N = SS_NEEDS; const lv = (N.fields || {})[cur.domain] || {};
  return '<form class="slip" data-form="secureUpload"' + (taskId ? ' data-task="' + esc(taskId) + '"' : '') + '>' +
    '<h3 style="margin-top:0">' + (taskId ? 'Submit a new version' : 'Upload your task') + '</h3>' +
    (taskId ? '' : subStep(1, 'Kind of task', subTypes('secure', rule, other), 'Two separate offers, each with its own rules, review and pay.')) +
    subStep(taskId ? 1 : 2, 'Domain and field', '<p class="sub-label" id="ssp-' + esc(taskId || 'new') + '">Domain: the security property your oracles are built around</p><div class="sub-chips even" role="radiogroup" aria-labelledby="ssp-' + esc(taskId || 'new') + '">' +
      Object.keys(ssProps).map((k) => '<label class="sub-chip"><input type="radio" name="domain" value="' + k + '" required' + (k === cur.domain ? ' checked' : '') + '><span>' + esc(ssProps[k]) + needBar((N.domains || {})[k]) + '</span></label>').join('') + '</div>' +
      '<p class="sub-note" data-propnote aria-live="polite">' + esc(SS_PROP[cur.domain] || 'Choose the property your oracles are built around.') + '</p>' +
      '<p class="sub-label" id="ssf-' + esc(taskId || 'new') + '">Field: the kind of system it is</p><div class="sub-cards" role="radiogroup" aria-labelledby="ssf-' + esc(taskId || 'new') + '">' +
      SS_FIELD.map(([k, l, d]) => '<label class="sub-card"><input type="radio" name="field" value="' + k + '" required' + (k === cur.field ? ' checked' : '') + '><b>' + esc(l) + '</b><span data-fieldneed="' + k + '">' + needBar(lv[k]) + '</span><span>' + esc(d) + '</span></label>').join('') + '</div>' +
      '<p class="muted">Your task.toml carries the same domain and field, and a subfield in your own words.</p>', 'The bars show how full Cupel\'s pool is. Every property and field is wanted; the thin ones most. A field\'s bar depends on the property.') +
    subStep(taskId ? 2 : 3, 'Task name', subName(subSlug(t), 'tag-store')) +
    subStep(taskId ? 3 : 4, 'Bundle zip', subDrop, 'The task folder\'s contents, in the starter kit\'s layout: instruction.md, task.toml, rationale.md, environment/Dockerfile, solution/, unsafe/ and tests/, and authoring/ if you keep notes. ' +
      '<a href="/secure-systems#layout" target="_blank" rel="noopener">Read the layout rules</a> before building. The structure is checked at once; DeepSeek then reads the brief.') +
    '<fieldset class="tools"><legend>Declarations</legend>' + SS_DECL.map(([k, t]) => '<label class="check"><input type="checkbox" name="d_' + k + '" required> ' + esc(t.replace('{fee}', money(rule.pay_cents || 0))) + '</label>').join('') + '</fieldset>' +
    '<fieldset class="tools"><legend>Did you use AI tools to build the task (outside instruction.md)?</legend><label class="check"><input type="radio" name="ai_used" value="no" required> No</label>' +
    '<label class="check"><input type="radio" name="ai_used" value="yes"> Yes, for</label><input type="text" name="ai_tools" maxlength="300" placeholder="which tools, and for what (scaffolding, test data...)"></fieldset>' +
    '<p class="err" role="alert"></p><div class="actions"><button class="btn seal">' + (taskId ? 'Submit this version' : 'Submit task') + '</button></div></form>';
}
FORMS.secureUpload = async (f, v) => {
  const file = f.querySelector('input[name=zip]').files[0];
  if (!file) throw new Error('Choose the .zip file.');
  if (file.size > 4 * 1024 * 1024) throw new Error('The task is larger than 4 MB. Keep large corpora out of the zip, or generate them in tests/Dockerfile.');
  const declarations = Object.fromEntries(SS_DECL.map(([k]) => [k, v['d_' + k] === 'on']));
  declarations.ai_used = v.ai_used === 'yes'; declarations.ai_tools = v.ai_tools || '';
  let r;
  try { r = await api('POST', '/secure/tasks', { data_b64: await readFileB64(file), declarations, domain: v.domain, field: v.field, name: v.name, task_id: f.dataset.task || null }); }
  catch (e) {
    if (e.checks) { const err = f.querySelector('.err'); err.innerHTML = esc(e.message.split(':')[0]) + ':<ul>' + e.checks.hard.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' + ((e.checks.flags || []).length ? '<p>Also worth fixing:</p><ul>' + e.checks.flags.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' : ''); return; }
    throw e;
  }
  kickSecureQueue();
  await after(r.code + ' submitted. DeepSeek checks it now; its status bar shows where it is.' + ((r.flags || []).length ? ' The check left ' + r.flags.length + ' note(s) to read.' : ''));
};
async function kickSecureQueue() { try { const t = await token(); await fetch('/api-bg/secure-queue', { method: 'POST', headers: t ? { Authorization: 'Bearer ' + t } : {} }); } catch (e) { /* the sweep runs it within 5 minutes */ } }
let SS_POLL = null;
function ssPollStop() { if (SS_POLL) { clearTimeout(SS_POLL); SS_POLL = null; } }
function ssPollWhilePending(tasks, hash) {
  ssPollStop();
  if (!tasks.some((t) => t.status === 'submitted' && t.ai && (t.ai.status === 'queued' || t.ai.status === 'running'))) return;
  const key = (ts) => ts.map((t) => t.id + ':' + t.status + ':' + (t.ai ? t.ai.status : '')).join(',');
  const before = key(tasks);
  const tick = async () => {
    SS_POLL = null;
    if (location.hash !== hash) return;
    const busy = document.hidden || (document.activeElement && document.activeElement.closest && document.activeElement.closest('form')) ||
      [...document.querySelectorAll('#main input[type=file]')].some((i) => i.files && i.files.length);
    if (!busy) {
      try { const x = await api('GET', '/secure/mine'); if (key(x.tasks || []) !== before && location.hash === hash) return render(); } catch (e) { /* the next tick tries again */ }
    }
    SS_POLL = setTimeout(tick, 15000);
  };
  SS_POLL = setTimeout(tick, 15000);
}
function ssSave(f, name) {
  const bin = atob(f.data_b64); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  const a = document.createElement('a'); a.href = url; a.download = name || f.file_name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}
ACTS.ssKit = async () => { const f = await api('GET', '/secure/kit'); ssSave(f, f.file_name); toast('Starter kit ' + (f.version ? '(verifier ' + f.version + ') ' : '') + 'downloaded. It is for your own use: do not share it.'); };
ACTS.ssDownload = async (d) => { ssSave(await api('GET', '/secure/tasks/' + d.id + '/bundle')); };
ACTS.ssFile = async (d) => {
  const el = document.getElementById(d.to); if (el) el.textContent = 'Loading ' + d.path + '...';
  const f = await api('GET', '/secure/tasks/' + d.id + '/file?path=' + encodeURIComponent(d.path));
  if (el) el.textContent = f.text;
};
ACTS.ssWithdraw = async (d) => { await api('POST', '/secure/tasks/' + d.id + '/withdraw'); await after('Withdrawn.'); };
ACTS.ssShowUpload = async (d) => { const el = $('#ssv-' + d.id); if (el) el.hidden = !el.hidden; };
VIEWS.secure = async (sub) => {
  const [x, other, ideas] = await Promise.all([api('GET', '/secure/mine'), api('GET', '/intake/rule').catch(() => null), api('GET', '/ideas').catch(() => null)]);
  SS_NEEDS = x.needs || { domains: {}, fields: {} };
  const rule = x.rule || {}; const tasks = x.tasks || []; const member = x.member || 'expert';
  const apart = member === 'suspended';   // 2.9.17: every other account may download the kit and submit
  const kit = apart ? null : x.kit;
  const ready = rule.ready && x.kit; const open = rule.on !== false && ready && !apart;
  const taskHtml = tasks.map((t) => '<div class="slip"><div class="slip-h"><div><h3>' + esc(t.code) + (t.summary && t.summary.name ? ': ' + esc(t.summary.name) : '') + '</h3><p>Version ' + esc(t.version) +
      (t.bundle ? ', ' + kbytes(t.bundle.size) + ', ' + esc(t.bundle.files) + ' files' : '') + ', submitted ' + fmtDate(t.submitted_at) + '. Offer: ' + money(t.offer_cents || 0) + '.</p></div>' + ssStamp(t.status) + '</div>' + ssTrack(t) +
    (t.admin_note && !(t.ai && t.ai.applied && /^DeepSeek/.test(t.admin_note)) ? '<p><b>From Cupel:</b> ' + esc(t.admin_note) + '</p>' : '') + ssAiBox(t, false) +
    (t.status === 'accepted' ? '<p><b>Accepted.</b> ' + money(t.pay_cents || 0) + ' was added to your earnings' + (t.paid && t.paid.in_payout ? ' and is in a payout.' : ': request it under Expert work.') + '</p>' : '') +
    ssVerdict(t) + ssRuns(t) + ssSummary(t.summary, false) + ssText(t, 'instruction', 'instruction.md', 'Instructions', false) +
    ((t.checks || []).length ? '<p class="muted">Check notes: ' + t.checks.map(esc).join(' ') + '</p>' : '') + ssAttempts(t.attempts, false) +
    '<div class="actions"><button class="btn sm quiet" data-act="ssDownload" data-id="' + esc(t.id) + '">Download what you sent</button>' +
    (SS_AGAIN.includes(t.status) && open ? '<button class="btn sm" data-act="ssShowUpload" data-id="' + esc(t.id) + '">Submit a new version</button>' : '') +
    ([...SS_OPEN, 'returned'].includes(t.status) ? '<button class="linkish" data-act="ssWithdraw" data-id="' + esc(t.id) + '" data-confirm="Withdraw ' + esc(t.code) + '? Cupel stops looking at it and does not pay for it.">Withdraw</button>' : '') + '</div>' +
    (SS_AGAIN.includes(t.status) && open ? '<div id="ssv-' + esc(t.id) + '" hidden>' + ssUploadForm(rule, t.id, t) + '</div>' : '') + '</div>').join('');
  main('<div class="wrap"><div class="ti-hero"><p class="ti-kicker">Secure systems task intake</p><h1>Build a system that is easy to make work and hard to make secure</h1>' +
    '<p class="lede">Cupel buys secure-systems tasks: an ordinary C or C++ system an agent builds from scratch, whose obvious design is insecure, with a secure reference, an unsafe baseline and the checks that tell them apart. ' +
    'Build it with the starter kit, submit the task only, and Cupel pays <b>' + money(rule.pay_cents || 0) + '</b> for every task it accepts, as earnings you request like any Cupel pay. You send no difficulty evidence: Cupel runs the attempts itself.</p>' +
    '<div class="actions"><a class="btn seal" href="/secure-systems" target="_blank" rel="noopener">Read the guide</a><a class="btn" href="/first-task" target="_blank" rel="noopener">Land your first task</a>' + (kit ? '<button class="btn" data-act="ssKit">Download the starter kit</button>' : '') + '</div></div>' +
    ssTiles(rule) + '<p class="muted">Cupel\'s attempts use ' + ssModels(rule) + '. A separate offer from Science task intake: its own rules, review and pay' + (kit ? '; the starter kit holds verifier ' + esc(kit.version) + ', updated ' + fmtDate(kit.uploaded_at) + '. It is for your own use: do not share it' : '') + '.</p>' +
    (member === 'suspended' ? '<div class="notice">Your expert account is suspended, so it cannot download the starter kit or submit tasks.</div>'
      : !ready ? '<div class="notice">Secure systems opens once Cupel publishes the starter kit. Read the guide meanwhile.</div>' : rule.on === false ? '<div class="notice">Secure systems is closed for now. Tasks you already submitted keep their place.</div>' : '') +
    (tasks.length ? '<h2>Your submitted tasks</h2>' + ssStatusBar(tasks, x.earned_cents) + taskHtml : '') + (apart ? '' : ideaSection('secure', ideas, rule, sub === 'idea')) +
    (open ? '<h2>' + (tasks.length ? 'Submit another task' : 'Submit a task') + '</h2><div class="two sub-two" id="submit-task">' + ssUploadForm(rule, null, null, other) + ssChecklist() + '</div>' : '') + '</div>');
  ssPollWhilePending(tasks, location.hash || '#secure');
  subJump('secure'); ideaAfter('secure', ideas, sub === 'idea');
};

// Admin: the inbox, the settings and the starter kit. The expert's name shows here for payment only; it is never in the task.
ADMIN.secure = async () => {
  const x = await api('GET', '/admin/secure');
  const r = x.rule || {}; const c = x.counts || {}; const kit = x.kit;
  const shown = ['submitted', 'in_review', 'in_range', 'too_easy', 'unworkable', 'returned', 'accepted', 'rejected'];
  const total = shown.reduce((a, k) => a + (c[k] || 0), 0);
  const stat = (k, label) => '<button type="button" class="ti-stat" data-act="ssFilter" data-s="' + k + '" aria-pressed="' + (k === 'all') + '"><b>' + esc(k === 'all' ? total : (c[k] || 0)) + '</b><span>' + esc(label) + '</span></button>';
  const head = '<div class="head"><div><h1>Secure systems task intake</h1><p>Experts submit secure-systems tasks here, the task only: every [metadata] field filled in, the author fields empty. Each upload passed the structure check against the starter kit below. ' +
    'DeepSeek then reads the brief: a task it passes arrives <b>In review</b>, one with problems goes back with its notes. Run the task yourself (the reference, the empty run, the unsafe baseline, the quality check) and record ' +
    esc(r.attempts) + ' attempts by ' + ssModels(r) + ' at the task\'s full time budget: at least ' + esc(r.min_working) + ' must build a working system and at most ' + esc(r.max_secure) + ' a secure one. ' +
    'Then <b>Accept</b> it (' + money(r.pay_cents || 0) + ' becomes the expert\'s earning at once, with no bonus) or <b>Reject</b> it.</p></div><div class="actions"><a class="btn sm" href="/secure-systems" target="_blank" rel="noopener">The experts\' guide</a></div></div>' +
    '<div class="ti-stats">' + stat('all', 'All') + stat('submitted', 'New') + stat('in_review', 'In review') + stat('in_range', 'In range') + stat('too_easy', 'Too easy') + stat('unworkable', 'Too few working') +
    stat('returned', 'Returned') + stat('accepted', 'Accepted') + stat('rejected', 'Rejected') + '</div>' +
    '<p class="muted">Paid this month: ' + money(x.paid_month_cents || 0) + '; in all: ' + money(x.paid_total_cents || 0) + '.</p>' +
    '<p class="ti-ai-line">' + (!(x.ai && x.ai.configured) ? '<span class="stamp wait">DeepSeek not connected</span> Set DEEPSEEK_API_KEY to review submissions automatically.'
      : x.ai.on ? '<span class="stamp ok">DeepSeek checks every submission</span> ' + esc(x.ai.model || '') + '. This month ' + money(x.ai.spent_month_cents || 0) + ' of a ' + money(x.ai.cap_cents || 0) + ' cap' +
        (x.ai.waiting ? '; ' + esc(x.ai.waiting) + ' waiting for the check' : '') + '. It reads the brief, task.toml, rationale.md, the Dockerfiles and the two manifests; the reference, the baseline and the tests\' code never leave Cupel.'
      : '<span class="stamp off">DeepSeek\'s check is off</span> Submissions wait for your review. Turn it on in Settings.') + '</p>';
  const kitBox = '<div class="slip' + (kit ? '' : ' st-act') + '"><div class="slip-h"><div><h3>Starter kit</h3>' + (kit ? '<p>Verifier <b>' + esc(kit.version) + '</b> (' + esc(kit.files) + ' files, digest <span class="code">' + esc(String(kit.package_sha256).slice(0, 16)) + '</span>), ' +
      kbytes(kit.size) + ', published ' + fmtDate(kit.uploaded_at) + '. Experts download it from the Secure systems task intake tab; every upload is checked against it. Names an expert may never write, from the kit: ' + esc((kit.names || []).join(', ')) + '.</p>'
      : '<p><b>No starter kit yet: the tab takes no tasks until you publish one.</b> Upload the kit\'s zip, or the zip that holds it (only the kit inside is kept and served, to signed-in accounts only).</p>') + '</div></div>' +
    '<form class="inline-form" data-form="ssKit"><label class="fld">' + (kit ? 'Replace the kit' : 'The kit') + ' (.zip)<input type="file" name="zip" accept=".zip,application/zip" required></label><p class="err" role="alert"></p>' +
    '<div class="actions"><button class="btn sm"' + (kit ? ' data-confirm="Replace the starter kit? Uploads from now on are checked against the new one."' : '') + '>Publish the kit</button></div></form></div>';
  const effortSel = (cur) => TI_EFFORTS.map((e) => '<option' + (e === cur ? ' selected' : '') + '>' + e + '</option>').join('');
  const settings = '<details class="slip"><summary><b>Settings</b> <span class="muted">(the pay, Cupel\'s bar, DeepSeek)</span></summary><form data-form="ssSettings"><div class="grid">' +
    '<label class="fld">Secure systems task intake<select name="on"><option value="1"' + (r.on ? ' selected' : '') + '>Open</option><option value="0"' + (r.on ? '' : ' selected') + '>Closed</option></select></label>' +
    '<label class="fld">Pay per accepted task (USD)<input type="number" name="pay" min="0" step="0.01" value="' + esc(((r.pay_cents || 0) / 100).toFixed(2)) + '"></label>' +
    '<label class="fld">Attempts in Cupel\'s bar<input type="number" name="attempts" min="1" max="20" value="' + esc(r.attempts) + '"></label>' +
    '<label class="fld">Working attempts needed, at least<input type="number" name="min_working" min="0" max="20" value="' + esc(r.min_working) + '"></label>' +
    '<label class="fld">Secure attempts allowed, at most<input type="number" name="max_secure" min="0" max="19" value="' + esc(r.max_secure) + '"></label>' +
    '<label class="fld">Tasks waiting per expert<input type="number" name="waiting" min="1" max="20" value="' + esc(r.waiting_max) + '"></label>' +
    '<label class="fld">DeepSeek checks each submission<select name="ai_on"><option value="1"' + (x.ai && x.ai.on ? ' selected' : '') + '>On</option><option value="0"' + (x.ai && x.ai.on ? '' : ' selected') + '>Off</option></select></label>' +
    '<label class="fld">Monthly cap of the checks (USD)<input type="number" name="ai_cap" min="0" step="1" value="' + esc(((x.ai && x.ai.cap_cents) || 0) / 100) + '"></label></div>' +
    '<label class="fld">Attempt models, one per line: API id, effort, name<textarea name="models" rows="3">' + esc((r.models || []).map((m) => m.model + ', ' + m.effort + ', ' + (m.label || m.model)).join('\n')) +
    '</textarea><small>An attempt counts when it uses one of these, at its effort, with at least the task\'s full time budget.</small></label>' +
    '<label class="fld">More names never to appear in an expert\'s writing, one per line<textarea name="names" rows="2">' + esc((x.names || []).join('\n')) + '</textarea><small>Beside the kit\'s own two. Uploads that name any of them are refused.</small></label>' +
    '<p class="muted">A new pay applies to tasks submitted after the change; a task already submitted is paid what was offered then.</p>' +
    '<p class="err" role="alert"></p><div class="actions"><button class="btn sm">Save</button></div></form></details>';
  const nd = x.needs || {}; const lvSel = (name, cur, label) => '<select name="' + name + '" aria-label="' + esc(label) + '"><option value="">No level</option>' + Object.keys(NEEDS).map((l) => '<option value="' + l + '"' + (l === cur ? ' selected' : '') + '>' + NEEDS[l] + '</option>').join('') + '</select>';
  const props = Object.keys(ssProps);
  const needsBox = '<details class="slip"><summary><b>Where Cupel needs tasks</b> <span class="muted">(the bars on the submission form)</span></summary><form data-form="ssNeeds"><p class="muted">Set how full the pool is for each property, and for each kind of system within it. "No level" shows no bar.</p>' +
    '<div class="tblwrap"><table class="tbl ss-needs"><thead><tr><th></th>' + props.map((p) => '<th>' + esc(ssProps[p]) + '</th>').join('') + '</tr></thead><tbody><tr><th>The property</th>' + props.map((p) => '<td>' + lvSel('d.' + p, (nd.domains || {})[p], ssProps[p]) + '</td>').join('') + '</tr>' +
    SS_FIELD.map(([k, l]) => '<tr><th>' + esc(l) + '</th>' + props.map((p) => '<td>' + lvSel('f.' + p + '.' + k, ((nd.fields || {})[p] || {})[k], ssProps[p] + ', ' + l) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>' +
    '<p class="err" role="alert"></p><div class="actions"><button class="btn sm">Save the levels</button></div></form></details>';
  const runsForm = (t) => '<details><summary>Record Cupel\'s own runs of version ' + esc(t.version) + '</summary><form class="inline-form" data-form="ssRuns" data-id="' + esc(t.id) + '"><div class="grid">' +
    SS_RUNS.map(([k, label]) => { const cur = (t.validation || {})[k]; return '<label class="fld">' + esc(label) + '<select name="' + k + '"><option value=""' + (cur === true || cur === false ? '' : ' selected') + '>Not run yet</option><option value="1"' + (cur === true ? ' selected' : '') + '>Yes</option><option value="0"' + (cur === false ? ' selected' : '') + '>No</option></select></label>'; }).join('') +
    '</div><label class="fld">Note<input type="text" name="note" maxlength="1000" value="' + esc((t.validation || {}).note || '') + '" placeholder="what you ran, and anything that failed"></label><p class="err" role="alert"></p><div class="actions"><button class="btn sm">Save the runs</button></div></form></details>';
  const attemptForm = (t) => { const v = t.verdict || {};
    return '<details><summary>Record Cupel\'s attempts on version ' + esc(t.version) + ' <span class="muted">(' + esc(v.counted || 0) + ' of ' + esc(r.attempts) + ' counted)</span></summary><form class="inline-form" data-form="ssAttempts" data-id="' + esc(t.id) + '"><div class="grid">' +
      '<label class="fld">Model<select name="model">' + (r.models || []).map((m) => '<option value="' + esc(m.model + '|' + m.effort) + '">' + esc((m.label || m.model) + ', ' + m.effort) + '</option>').join('') + '</select></label>' +
      '<label class="fld">Minutes per attempt<input type="number" name="budget" min="1" max="1440" value="' + esc(v.budget_minutes || 150) + '" required></label><label class="fld">Agent<input type="text" name="agent" placeholder="for example terminus-2"></label>' +
      '<label class="fld">Secure<input type="number" name="secure" min="0" max="20" value="0"></label><label class="fld">Working, not secure<input type="number" name="working" min="0" max="20" value="0"></label>' +
      '<label class="fld">Not working<input type="number" name="broken" min="0" max="20" value="0"></label><label class="fld">Did not run<input type="number" name="error" min="0" max="20" value="0"></label>' +
      '<label class="fld">API cost of these attempts (USD)<input type="number" name="cost" min="0" step="0.01" value="0"></label><label class="fld">Minutes each took<input type="number" name="minutes" min="0"></label>' +
      '<label class="fld">Evidence link (https)<input type="url" name="evidence_url"></label></div><label class="fld">Note<input type="text" name="note" maxlength="1000"></label>' +
      '<p class="muted">Each attempt gets the task\'s full time budget (' + esc(v.budget_minutes || 150) + ' minutes); attempts that did not run never count.</p>' +
      '<p class="err" role="alert"></p><div class="actions"><button class="btn sm">Record attempts</button></div></form></details>'; };
  const acceptWarn = (t) => {
    const v = t.verdict || {}; const runs = t.validation || {}; const w = [];
    if (v.result !== 'in_range') w.push('Cupel\'s attempts have not put it in range yet (' + (v.counted || 0) + ' of ' + (v.attempts || r.attempts) + ' counted).');
    if (!SS_RUNS.every(([k]) => runs[k] === true)) w.push('Not every one of Cupel\'s runs is recorded as passing.');
    return 'Accept ' + t.code + '? ' + money(t.offer_cents || 0) + ' becomes the expert\'s earning at once.' + (w.length ? ' ' + w.join(' ') : '');
  };
  const tasks = (x.tasks || []).map((t) => '<div class="slip" data-ss-status="' + esc(t.status) + '"><div class="slip-h"><div><h3>' + esc(t.code) + (t.summary && t.summary.name ? ': ' + esc(t.summary.name) : '') + '</h3><p>' +
      (t.contributor ? personLink(t.contributor) + (t.contributor.email ? esc(' <' + t.contributor.email + '>') : '') : '') + ' (for payment only) · version ' + esc(t.version) +
      (t.bundle ? ' · ' + kbytes(t.bundle.size) + ', ' + esc(t.bundle.files) + ' files, sha256 ' + esc(String(t.bundle.sha256).slice(0, 12)) : '') + ' · submitted ' + fmtDate(t.submitted_at) + ' · offer ' + money(t.offer_cents || 0) +
      (t.summary && t.summary.kit && kit && t.summary.kit.package_sha256 !== kit.package_sha256 ? ' · <b>checked against verifier ' + esc(t.summary.kit.version) + ', not the current kit</b>' : '') + '</p></div>' + ssStamp(t.status) + '</div>' + ssTrack(t) +
    '<div class="actions ti-decide">' +
    (t.status === 'submitted' ? '<button class="btn sm quiet" data-act="ssReview" data-id="' + esc(t.id) + '">Mark in review</button>' : '') +
    (['submitted', 'in_review', 'in_range'].includes(t.status) ? '<button class="btn sm" data-act="ssAccept" data-id="' + esc(t.id) + '" data-confirm="' + esc(acceptWarn(t)) + '">Accept and pay ' + money(t.offer_cents || 0) + '</button>' : '') +
    (t.status === 'too_easy' || t.status === 'unworkable' ? '<span class="muted">Cupel\'s attempts put it out of range: it cannot be accepted.</span>' : '') +
    '<button class="btn sm quiet" data-act="ssDownload" data-id="' + esc(t.id) + '">Download the task</button></div>' +
    ([...SS_OPEN, 'returned'].includes(t.status) ? '<form class="inline-form" data-form="ssDecideNote" data-id="' + esc(t.id) + '"><label class="fld">Reason for the expert (to reject or return)<input type="text" name="note" maxlength="2000" placeholder="what is wrong, or what to change"></label>' +
      '<p class="err" role="alert"></p><div class="actions"><button class="btn sm quiet" name="d" value="reject" data-confirm="Reject ' + esc(t.code) + '? The expert sees your reason.">Reject</button>' +
      (t.status !== 'returned' ? '<button class="btn sm quiet" name="d" value="return">Return for changes</button>' : '') + '</div></form>' : '') +
    ssAiBox(t, true) + (t.admin_note && !(t.ai && t.ai.applied && /^DeepSeek/.test(t.admin_note)) ? '<p><b>Note sent:</b> ' + esc(t.admin_note) + '</p>' : '') +
    (t.status === 'accepted' ? '<p><b>Accepted ' + fmtDate(t.accepted_at) + '.</b> ' + money(t.pay_cents || 0) + ' earned' + (t.paid ? (t.paid.in_payout ? ', in a payout.' : ', not yet requested.') : '.') +
      ' Before you submit it: fill in the author fields and relevant_experience in task.toml, then run the kit\'s vendor step again, because grading.json pins task.toml\'s checksum.</p>' : '') +
    ssVerdict(t) + ssRuns(t) + ssSummary(t.summary, true) + ssText(t, 'instruction', 'instruction.md', 'Instructions', true) + ssText(t, 'rationale', 'rationale.md', 'Rationale', false) +
    '<p class="actions"><button class="btn sm quiet" data-act="ssFile" data-id="' + esc(t.id) + '" data-path="tests/oracles.toml" data-to="ssman-' + esc(t.id) + '">Open tests/oracles.toml</button>' +
    '<button class="btn sm quiet" data-act="ssFile" data-id="' + esc(t.id) + '" data-path="tests/functional/groups.toml" data-to="ssman-' + esc(t.id) + '">Open groups.toml</button>' +
    '<button class="btn sm quiet" data-act="ssFile" data-id="' + esc(t.id) + '" data-path="task.toml" data-to="ssman-' + esc(t.id) + '">Open task.toml</button></p><pre class="ti-pre" id="ssman-' + esc(t.id) + '"></pre>' +
    ((t.checks || []).length ? '<p class="muted">Check notes: ' + t.checks.map(esc).join(' ') + '</p>' : '') +
    '<p class="muted">Declared AI use: ' + (t.declarations && t.declarations.ai_used ? 'yes, ' + esc(t.declarations.ai_tools || '') : 'no') + '.</p>' + ssAttempts(t.attempts, true) +
    ([...SS_OPEN, 'returned'].includes(t.status) ? runsForm(t) : '') + (SS_OPEN.includes(t.status) ? attemptForm(t) : '') + '</div>').join('');
  return head + kitBox + settings + needsBox + '<h2>Tasks</h2>' + (tasks || '<p>No tasks yet. Experts submit them from the Secure systems task intake tab; share the <a href="/secure-systems" target="_blank" rel="noopener">guide</a> with them.</p>') +
    '<p class="muted" id="ssNone" hidden>No task has this status.</p>';
};
ACTS.ssFilter = async (d) => {
  let shownCount = 0;
  document.querySelectorAll('#main [data-ss-status]').forEach((el) => { el.hidden = d.s !== 'all' && el.dataset.ssStatus !== d.s; if (!el.hidden) shownCount++; });
  document.querySelectorAll('#main .ti-stat').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.s === d.s)));
  const none = document.getElementById('ssNone'); if (none) none.hidden = shownCount > 0;
};
FORMS.ssKit = async (f) => {
  const file = f.querySelector('input[name=zip]').files[0];
  if (!file) throw new Error('Choose the kit\'s .zip file.');
  if (file.size > 4 * 1024 * 1024) throw new Error('The kit is larger than 4 MB.');
  const k = await api('POST', '/admin/secure/kit', { data_b64: await readFileB64(file), file_name: file.name });
  await after('Starter kit published: verifier ' + k.version + '. Experts can download it and submit tasks.');
};
FORMS.ssSettings = async (f, v) => {
  const models = String(v.models || '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const [model, effort, ...name] = l.split(',').map((y) => y.trim()); return { model, effort, label: name.join(', ') }; });
  await api('PATCH', '/admin/secure/settings', { on: v.on === '1', pay_cents: Math.round(Number(v.pay || 0) * 100), models, attempts: Number(v.attempts), min_working: Number(v.min_working),
    max_secure: Number(v.max_secure), waiting_max: Number(v.waiting), ai_on: v.ai_on === '1', ai_cap_cents: Math.round(Number(v.ai_cap || 0) * 100),
    names: String(v.names || '').split('\n').map((y) => y.trim()).filter(Boolean) });
  await after('Settings saved.');
};
FORMS.ssNeeds = async (f, v) => {
  const domains = {}; const fields = {};
  for (const [k, l] of Object.entries(v)) { const [t, d, k2] = k.split('.'); if (!l) continue; if (t === 'd') domains[d] = l; else (fields[d] = fields[d] || {})[k2] = l; }
  await api('PATCH', '/admin/secure/needs', { domains, fields }); await after('Levels saved. The submission form shows them now.');
};
FORMS.ssAttempts = async (f, v) => {
  const [model, effort] = String(v.model || '').split('|');
  await api('POST', '/admin/secure/' + f.dataset.id + '/attempts', { model, effort, budget_minutes: Number(v.budget), agent: v.agent, secure: Number(v.secure || 0), working: Number(v.working || 0),
    broken: Number(v.broken || 0), error: Number(v.error || 0), cost_cents: Math.round(Number(v.cost || 0) * 100), minutes: v.minutes === '' ? '' : Number(v.minutes), evidence_url: v.evidence_url || '', note: v.note || '' });
  await after('Attempts recorded.');
};
FORMS.ssRuns = async (f, v) => {
  const val = (k) => (v[k] === '1' ? true : v[k] === '0' ? false : null);
  await api('POST', '/admin/secure/' + f.dataset.id + '/validation', { reference: val('reference'), nop: val('nop'), unsafe: val('unsafe'), quality: val('quality'), note: v.note || '' });
  await after('Cupel\'s runs saved.');
};
FORMS.ssDecideNote = async (f, v, intent) => { await api('POST', '/admin/secure/' + f.dataset.id + '/decide', { decision: intent, note: v.note }); await after(intent === 'return' ? 'Returned to the expert.' : 'Rejected.'); };
ACTS.ssReview = async (d) => { const r = await api('POST', '/admin/secure/' + d.id + '/review'); await after(r.code + ' is in review.'); };
ACTS.ssAiRerun = async (d) => { const r = await api('POST', '/admin/secure/' + d.id + '/ai-rerun'); kickSecureQueue(); await after(r.code + ' goes back to DeepSeek\'s check.'); };
ACTS.ssReopen = async (d) => { const r = await api('POST', '/admin/secure/' + d.id + '/reopen'); await after(r.code + ' is in your review.'); };
ACTS.ssAccept = async (d) => { const r = await api('POST', '/admin/secure/' + d.id + '/decide', { decision: 'accept' }); await after(r.code + ' accepted: ' + money(r.pay_cents || 0) + ' added to the expert\'s earnings.'); };
ACTS.ssAttemptRemove = async (d) => { await api('POST', '/admin/secure/attempts/' + d.id + '/remove'); await after('Attempt removed.'); };

// ---------- 2.9.7: Cupel chat; 2.9.11: replies, edits, likes and emoji, @tags, and a private support chat for every person ----------
// One message view serves the group chat and each support conversation (a "room"). The open room is polled every few seconds (every 20
// seconds when the page is hidden); other views refresh the Chat and Support counts each minute.
const CHAT = { active: false, timer: null, cursor: null, msgs: new Map(), more: false, data: null, readAt: 0, readLater: null, newFrom: 0, room: null, reply: null, editing: null };
const ROOM_GROUP = { kind: 'group', tab: 'chat', feed: '/chat', post: '/chat/messages', read: '/chat/read',
  placeholder: 'Write a message. Type @ to tag someone. Enter sends; Shift+Enter adds a line.', empty: 'No messages yet. Say hello, or ask Cupel\'s team a question.' };
const roomSupport = (id) => ({ kind: 'support', tab: 'support', id: id || null, feed: id ? '/admin/support/' + id : '/support', post: id ? '/admin/support/' + id + '/messages' : '/support/messages',
  read: id ? '/admin/support/' + id + '/read' : '/support/read', placeholder: 'Write to Cupel\'s team. Enter sends; Shift+Enter adds a line.',
  empty: 'No messages yet. Ask Cupel\'s team anything about your account, assessments, tasks, reviews or pay.' });
const CHAT_EMOJI = ['👍', '❤️', '😂', '🎉', '🙏', '👀', '✅', '🔥', '😮', '😢'];
const EMOJI_PICK = ['😀', '😄', '😁', '😂', '🙂', '😉', '😊', '😍', '🤩', '😎', '🤔', '😅', '😮', '😢', '😭', '😡', '👍', '👎', '👏', '🙌', '🙏', '💪', '👋', '🤝',
  '👀', '❤️', '🔥', '✨', '🎉', '💯', '✅', '❌', '⚠️', '💡', '📌', '📎', '📊', '🧪', '🔭', '🌌', '🚀', '⏳', '💰', '📝'];
let supTimer = null;
function chatStop() {
  // a read mark still waiting is sent now: the person saw those messages before leaving
  if (CHAT.readLater) { clearTimeout(CHAT.readLater); CHAT.readLater = null; if (CHAT.room) api('POST', CHAT.room.read).catch(() => {}); }
  CHAT.active = false; if (CHAT.timer) { clearTimeout(CHAT.timer); CHAT.timer = null; }
  if (supTimer) { clearTimeout(supTimer); supTimer = null; }
  chatPopClose(); chatTagsClose();
}
const chatMs = (iso) => Date.parse(iso) || 0;
function chatDay(iso) {
  const d = new Date(iso); const now = new Date(); const y = new Date(Date.now() - 864e5);
  if (d.toDateString() === now.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}
const chatClock = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const chatSnippet = (s) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > 110 ? t.slice(0, 107) + '…' : t; };
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// plain text; https links become links (trailing punctuation stays outside); the names a message tags are marked, the reader's own most
function chatText(s, tags, myName) {
  const re = tags && tags.length ? new RegExp('@(' + tags.map((n) => reEsc(esc(n))).join('|') + ')(?![\\p{L}\\p{N}_])', 'giu') : null;
  const mine = String(myName || '').toLowerCase();
  return String(s).split(/(https:\/\/[^\s<]+)/g).map((p, i) => {
    if (i % 2) { const m = p.match(/^(.*?)([.,;:!?)\]]*)$/); return '<a href="' + esc(m[1]) + '" target="_blank" rel="noopener noreferrer nofollow ugc">' + esc(m[1]) + '</a>' + esc(m[2]); }
    const h = esc(p);
    return re ? h.replace(re, (all, n) => '<span class="mention' + (mine && n.toLowerCase() === esc(mine) ? ' me' : '') + '">' + all + '</span>') : h;
  }).join('').replace(/\n/g, '<br>');
}
const chatGroup = () => !CHAT.room || CHAT.room.kind === 'group';
// may the reader write in this room now? The group chat closes for members while it is paused or they are muted; support is always open
function chatCanWrite() {
  if (!chatGroup()) return true;
  const d = CHAT.data || {}; const me = d.me || {};
  return !!(me.team || (d.on && !me.muted));
}
function chatMsgHtml(m, me) {
  const a = m.author || {}; const live = !m.deleted; const group = chatGroup(); const can = chatCanWrite(); const acts = [];
  if (live && can) {
    const liked = (m.reactions || []).some((x) => x.emoji === '👍' && x.mine);
    acts.push('<button class="linkish" data-act="chatReply" data-id="' + esc(m.id) + '">Reply</button>');
    acts.push('<button class="linkish' + (liked ? ' on' : '') + '" data-act="chatReact" data-id="' + esc(m.id) + '" data-emoji="👍" data-on="' + (liked ? '0' : '1') + '" aria-pressed="' + liked + '">' + (liked ? 'Liked' : 'Like') + '</button>');
    acts.push('<button class="linkish" data-act="chatEmojiOpen" data-id="' + esc(m.id) + '" aria-haspopup="true">React</button>');
    if (m.mine) acts.push('<button class="linkish" data-act="chatEdit" data-id="' + esc(m.id) + '">Edit</button>');
  }
  if (live && (m.mine || me.team)) acts.push('<button class="linkish" data-act="chatDel" data-id="' + esc(m.id) + '" data-confirm="Remove this message for everyone?">Remove</button>');
  if (group && live && me.team) acts.push('<button class="linkish" data-act="chatPin" data-id="' + esc(m.id) + '" data-pin="' + (m.pinned ? '0' : '1') + '">' + (m.pinned ? 'Unpin' : 'Pin') + '</button>');
  if (group && me.team && a.id && !a.team) acts.push('<button class="linkish" data-act="chatMute" data-user="' + esc(a.id) + '" data-mute="' + (a.muted ? '0' : '1') + '" data-name="' + esc(a.name) + '">' + (a.muted ? 'Unmute' : 'Mute') + ' ' + esc(a.name) + '</button>');
  const editing = live && m.mine && CHAT.editing === m.id;
  const quote = live && m.reply ? '<button type="button" class="chat-quote" data-act="chatGoto" data-id="' + esc(m.reply.id) + '" title="Show the message it answers"><b>' + esc(m.reply.name || 'Someone') + '</b> ' +
    (m.reply.deleted ? '<i>Message removed</i>' : esc(chatSnippet(m.reply.body))) + '</button>' : '';
  const body = editing ? '<form class="chat-editform" data-form="chatEditSave" data-id="' + esc(m.id) + '"><textarea name="body" data-chat data-edit rows="3" maxlength="2000" aria-label="Edit your message">' + esc(m.body || '') + '</textarea>' +
      '<div class="chat-editbar"><span class="muted">Enter saves · Esc cancels</span><button type="button" class="btn sm quiet" data-act="chatEditCancel">Cancel</button><button class="btn sm seal" type="submit">Save</button></div><p class="err" role="alert"></p></form>'
    : '<div class="chat-body">' + (live ? chatText(m.body || '', m.mentions, me.name) : '<i>' + (m.removed_by_team ? 'Removed by Cupel\'s team' : 'Message removed') + '</i>') + '</div>';
  const reacts = live && (m.reactions || []).length ? '<div class="chat-reacts">' + m.reactions.map((x) => {
    const names = x.names || []; const who = names.join(', ') + (x.n > names.length ? ' and ' + (x.n - names.length) + ' more' : '');
    return '<button type="button" class="chat-react' + (x.mine ? ' mine' : '') + '" data-act="chatReact" data-id="' + esc(m.id) + '" data-emoji="' + esc(x.emoji) + '" data-on="' + (x.mine ? '0' : '1') + '" title="' + esc(who) +
      '" aria-label="' + esc(x.emoji + ' ' + x.n + ': ' + who) + '" aria-pressed="' + !!x.mine + '"' + (can ? '' : ' disabled') + '>' + esc(x.emoji) + '<span>' + esc(x.n) + '</span></button>';
  }).join('') + '</div>' : '';
  return '<div class="chat-msg' + (m.mine ? ' mine' : '') + (a.team ? ' team' : '') + (m.deleted ? ' gone' : '') + (m.mentions_me ? ' tagged' : '') + '" id="cm-' + esc(m.id) + '"><div class="chat-meta"><b>' + esc(a.name || 'Someone') + '</b>' +
    (a.team ? '<span class="chat-badge">Cupel team</span>' : '') + (group && me.team && a.muted ? '<span class="chat-badge off">muted</span>' : '') + '<time datetime="' + esc(m.at) + '">' + esc(chatClock(m.at)) + '</time>' +
    (live && m.edited ? '<span class="chat-edited" title="Edited ' + esc(chatDay(m.edited) + ' ' + chatClock(m.edited)) + '">edited</span>' : '') +
    (m.pinned ? '<span class="chat-pin">pinned</span>' : '') + (m.mentions_me ? '<span class="chat-tagme">tagged you</span>' : '') + '</div>' + quote + body + reacts +
    (acts.length && !editing ? '<div class="chat-acts">' + acts.join('') + '</div>' : '') + '</div>';
}
// mode: 'bottom' (scroll to the latest), 'keep' (stay; offer a jump if new messages arrive below), 'prepend' (earlier messages added above)
function chatRenderList(mode) {
  const list = document.getElementById('chatList'); if (!list || !CHAT.data) return;
  const me = CHAT.data.me || {};
  // an edit in progress keeps its text, caret and focus through a re-render
  const edSel = CHAT.editing ? '#cm-' + CSS.escape(CHAT.editing) + ' textarea[data-edit]' : null;
  const ed = edSel ? list.querySelector(edSel) : null;
  const keep = ed ? { v: ed.value, s: ed.selectionStart, e: ed.selectionEnd, f: document.activeElement === ed } : null;
  const arr = [...CHAT.msgs.values()].sort((x, y) => chatMs(x.at) - chatMs(y.at) || (x.id < y.id ? -1 : 1));
  const fromBottom = list.scrollHeight - list.scrollTop; const nearBottom = fromBottom - list.clientHeight < 80;
  let day = ''; let newDone = false;
  let html = CHAT.more ? '<div class="chat-more"><button class="btn sm quiet" data-act="chatOlder">Show earlier messages</button></div>' : '';
  if (!arr.length) html += '<p class="chat-empty muted">' + esc((CHAT.room || ROOM_GROUP).empty) + '</p>';
  for (const m of arr) {
    const d = chatDay(m.at); if (d !== day) { day = d; html += '<div class="chat-day"><span>' + esc(d) + '</span></div>'; }
    if (!newDone && CHAT.newFrom && !m.mine && chatMs(m.at) > CHAT.newFrom) { html += '<div class="chat-new"><span>New</span></div>'; newDone = true; }
    html += chatMsgHtml(m, me);
  }
  list.innerHTML = html;
  if (keep) { const t = list.querySelector(edSel); if (t) { t.value = keep.v; if (keep.f) { t.focus(); t.setSelectionRange(keep.s, keep.e); } } }
  const jump = document.getElementById('chatJump');
  if (mode === 'prepend') list.scrollTop = list.scrollHeight - fromBottom;
  else if (mode === 'bottom' || nearBottom) { list.scrollTop = list.scrollHeight; if (jump) jump.hidden = true; }
  else if (jump) jump.hidden = false;
}
function chatRenderPins() {
  const el = document.getElementById('chatPins'); if (!el || !CHAT.data) return;
  const p = CHAT.data.pinned || []; const me = CHAT.data.me || {}; const team = me.team;
  el.innerHTML = p.length ? '<div class="chat-pins"><b>Pinned by Cupel\'s team</b>' + p.map((m) => '<div class="chat-pinned"><div class="chat-body">' + chatText(m.body || '', m.mentions, me.name) + '</div><div class="muted">' +
    esc(m.author.name) + ', ' + esc(chatDay(m.at)) + ' ' + esc(chatClock(m.at)) + (m.edited ? ', edited' : '') + (team ? ' · <button class="linkish" data-act="chatPin" data-id="' + esc(m.id) + '" data-pin="0">Unpin</button>' : '') +
    (m.mine ? ' · <button class="linkish" data-act="chatEdit" data-id="' + esc(m.id) + '" data-pinned="1">Edit</button>' : '') + '</div></div>').join('') + '</div>' : '';
}
function chatRenderStatus() {
  const d = CHAT.data; const el = document.getElementById('chatStatus'); if (!el || !d) return;
  const me = d.me || {}; const can = chatCanWrite();
  const msg = !chatGroup() ? '' : me.muted ? 'Cupel\'s team has muted you: you can read the chat but not post.' : !d.on ? (me.team ? 'The chat is paused: only Cupel\'s team can post.' : 'The chat is paused for now: you can read it but not post.') : '';
  el.hidden = !msg; el.textContent = msg;
  const ta = document.getElementById('chatBody'); if (ta) ta.disabled = !can;
  for (const btn of document.querySelectorAll('#chatForm button[type="submit"], #chatForm .chat-emoji-btn')) { btn.disabled = !can; if (can) btn.removeAttribute('data-locked'); else btn.setAttribute('data-locked', ''); }
}
function chatMerge(x) {
  let changed = false; let fresh = false;
  CHAT.data = { ...(CHAT.data || {}), on: x.on, me: x.me, pinned: x.pinned, muted: x.muted, last_read_at: x.last_read_at, thread: x.thread };
  for (const m of x.messages || []) {
    const old = CHAT.msgs.get(m.id);
    if (!old || old.updated !== m.updated) { CHAT.msgs.set(m.id, m); changed = true; if (!old && !m.mine) fresh = true; }
  }
  if (x.cursor) CHAT.cursor = x.cursor;
  return { changed, fresh };
}
// the Chat and Support tabs' counts (and the Chat tab's @ when the reader was tagged)
const supCount = (s) => (s ? (s.team ? s.waiting : s.unread) || 0 : 0);
function tabCount(tab, n, at) {
  const a = document.querySelector('#tabrow a[href="#' + tab + '"]'); if (!a) return;
  let c = a.querySelector('.count:not(.at)'); let t = a.querySelector('.count.at');
  if (at) { if (!t) { t = document.createElement('span'); t.className = 'count at'; t.title = 'You were tagged'; t.textContent = '@'; a.insertBefore(t, c); } } else if (t) t.remove();
  if (n) { if (!c) { c = document.createElement('span'); c.className = 'count'; a.appendChild(c); } c.textContent = n; } else if (c) c.remove();
}
async function chatMarkRead(force) {
  if (document.hidden || !CHAT.room) return;
  // at most one mark every 8 seconds; one asked for sooner waits for its turn rather than being dropped
  const now = Date.now(); const wait = 8000 - (now - CHAT.readAt);
  if (!force && wait > 0) { if (!CHAT.readLater) CHAT.readLater = setTimeout(() => { CHAT.readLater = null; if (CHAT.active) chatMarkRead(true); }, wait); return; }
  if (CHAT.readLater) { clearTimeout(CHAT.readLater); CHAT.readLater = null; }
  CHAT.readAt = now;
  try { await api('POST', CHAT.room.read); } catch (e) { return; }
  if (CHAT.room.kind === 'group') { if (S.me && S.me.chat) { S.me.chat.unread = 0; S.me.chat.mentions = 0; } tabCount('chat', 0, 0); }
  else if (!CHAT.room.id) { if (S.me && S.me.support) S.me.support.unread = 0; tabCount('support', 0); }
}
async function chatPoll() {
  CHAT.timer = null; if (!CHAT.active || !CHAT.room) return;
  try {
    const x = await api('GET', CHAT.room.feed + '?since=' + encodeURIComponent(CHAT.cursor));
    if (!CHAT.active) return;
    const sig = () => JSON.stringify([CHAT.data.on, CHAT.data.me && CHAT.data.me.muted, (CHAT.data.pinned || []).map((m) => m.id + m.updated), CHAT.data.thread && [CHAT.data.thread.waiting, CHAT.data.thread.done]]);
    const before = sig(); const r = chatMerge(x);
    if (sig() !== before) { chatRenderPins(); chatRenderStatus(); supRenderHead(); if (r.changed === false) chatRenderList('keep'); }
    if (r.changed) { chatRenderList('keep'); if (r.fresh) chatMarkRead(false); }
  } catch (e) { /* a missed poll is tried again */ }
  if (CHAT.active) CHAT.timer = setTimeout(chatPoll, document.hidden ? 20000 : 4000);
}
let chatBadgeTimer = null;
function chatBadgeLoop() {
  if (chatBadgeTimer) return;
  chatBadgeTimer = setInterval(async () => {
    if (!S.session || !S.me || document.hidden) return;
    try {
      const c = await api('GET', '/me/counts');
      if (c.chat) { S.me.chat = c.chat; if (!(CHAT.active && CHAT.room && CHAT.room.kind === 'group') && c.chat.member) tabCount('chat', c.chat.unread, c.chat.mentions); }
      if (c.support) { S.me.support = c.support; if (!(CHAT.active && CHAT.room && CHAT.room.kind === 'support' && !c.support.team)) tabCount('support', supCount(c.support)); }
    } catch (e) { /* tried again in a minute */ }
  }, 60000);
}
// Enter sends (or saves an edit); Shift+Enter starts a new line; Esc leaves an edit or a reply
document.addEventListener('keydown', (e) => {
  const t = e.target;
  const pop = document.getElementById('chatEmoji');
  if (e.key === 'Escape' && pop && !pop.hidden) { chatPopClose(); return; }
  if (!t || !t.matches || !t.matches('textarea[data-chat]')) return;
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (t.value.trim() && t.form) t.form.requestSubmit(); }
  else if (e.key === 'Escape') {
    if (t.hasAttribute('data-edit')) { CHAT.editing = null; chatRenderList('keep'); } else if (CHAT.reply) { CHAT.reply = null; chatRenderReply(); }
  }
});

// ---------- 2.9.11: tags: "@" in the group chat's box offers the people who can be tagged ----------
const TAGS = { q: null, items: [], active: 0, timer: null, cache: new Map() };
function chatTagsClose() { const el = document.getElementById('chatTags'); if (el) { el.hidden = true; el.innerHTML = ''; } TAGS.q = null; TAGS.items = []; }
function chatTagQuery(ta) { const m = ta.value.slice(0, ta.selectionStart).match(/(?:^|[\s(])@([^\s@]{0,30}(?: [^\s@]{0,30})?)$/); return m ? m[1] : null; }
function chatTagsRender() {
  const el = document.getElementById('chatTags'); if (!el) return;
  if (!TAGS.items.length) { el.hidden = true; el.innerHTML = ''; return; }
  el.innerHTML = TAGS.items.map((p, i) => '<button type="button" role="option" aria-selected="' + (i === TAGS.active) + '" data-act="chatTagPick" data-i="' + i + '">@' + esc(p.name) +
    (p.team ? '<span class="chat-badge">Cupel team</span>' : '') + '</button>').join('');
  el.hidden = false;
}
async function chatTagsFetch(q) {
  const key = q.toLowerCase(); let items = TAGS.cache.get(key);
  if (!items) { try { items = await api('GET', '/chat/people?q=' + encodeURIComponent(q)); } catch (e) { return; } TAGS.cache.set(key, items); }
  const ta = document.getElementById('chatBody'); if (!ta || chatTagQuery(ta) !== q) return;   // the text moved on
  TAGS.q = q; TAGS.items = items; TAGS.active = 0; chatTagsRender();
}
function chatTagInsert(i) {
  const ta = document.getElementById('chatBody'); const p = TAGS.items[i]; if (!ta || !p) return;
  const pos = ta.selectionStart; const start = ta.value.slice(0, pos).lastIndexOf('@' + (TAGS.q || ''));
  const from = start >= 0 ? start : pos; const ins = '@' + p.name + ' ';
  ta.value = ta.value.slice(0, from) + ins + ta.value.slice(pos);
  const c = from + ins.length; chatTagsClose(); ta.focus(); ta.setSelectionRange(c, c);
}
document.addEventListener('input', (e) => {
  const ta = e.target; if (!ta || ta.id !== 'chatBody' || !ta.hasAttribute('data-tags')) return;
  const q = chatTagQuery(ta);
  if (TAGS.timer) clearTimeout(TAGS.timer);
  if (q === null) { chatTagsClose(); return; }
  TAGS.timer = setTimeout(() => chatTagsFetch(q), 150);
});
// arrows choose, Enter or Tab tags, Esc closes: before the box's own Enter (this listens first)
document.addEventListener('keydown', (e) => {
  const el = document.getElementById('chatTags');
  if (!el || el.hidden || !e.target || e.target.id !== 'chatBody' || !TAGS.items.length) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); TAGS.active = (TAGS.active + (e.key === 'ArrowDown' ? 1 : -1) + TAGS.items.length) % TAGS.items.length; chatTagsRender(); }
  else if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); chatTagInsert(TAGS.active); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); chatTagsClose(); }
}, true);
ACTS.chatTagPick = async (d) => chatTagInsert(Number(d.i));

// ---------- 2.9.11: emoji: a message's reactions, and emoji for the box ----------
function chatPopClose() { const p = document.getElementById('chatEmoji'); if (p && !p.hidden) { p.hidden = true; p.innerHTML = ''; p.dataset.for = ''; } }
ACTS.chatEmojiOpen = async (d, b) => {
  const pop = document.getElementById('chatEmoji'); const panel = pop && pop.closest('.chat-panel'); if (!pop || !panel) return;
  const key = d.insert ? 'insert' : d.id;
  if (!pop.hidden && pop.dataset.for === key) { chatPopClose(); return; }   // a second click closes it
  const m = d.insert ? null : CHAT.msgs.get(d.id);
  pop.dataset.for = key;
  pop.innerHTML = '<div class="chat-emoji-grid' + (d.insert ? ' wide' : '') + '" role="group" aria-label="' + (d.insert ? 'Add an emoji' : 'React') + '">' + (d.insert ? EMOJI_PICK : CHAT_EMOJI).map((e) => {
    if (d.insert) return '<button type="button" data-act="chatEmojiInsert" data-emoji="' + e + '" aria-label="' + e + '">' + e + '</button>';
    const mine = !!(m && (m.reactions || []).some((x) => x.emoji === e && x.mine));
    return '<button type="button"' + (mine ? ' class="mine"' : '') + ' data-act="chatReact" data-id="' + esc(d.id) + '" data-emoji="' + e + '" data-on="' + (mine ? '0' : '1') + '" aria-pressed="' + mine + '" aria-label="' + e + '">' + e + '</button>';
  }).join('') + '</div>';
  pop.hidden = false;
  const pr = panel.getBoundingClientRect(); const br = b.getBoundingClientRect(); const w = pop.offsetWidth; const h = pop.offsetHeight;
  const left = Math.max(8, Math.min(br.left - pr.left, pr.width - w - 8));
  let top = br.top - pr.top - h - 6; if (top < 8) top = br.bottom - pr.top + 6;
  pop.style.left = left + 'px'; pop.style.top = Math.max(8, Math.min(top, pr.height - h - 8)) + 'px';
};
ACTS.chatEmojiInsert = async (d) => {
  const ta = document.getElementById('chatBody'); if (!ta || ta.disabled) return;
  const s = ta.selectionStart; const e = ta.selectionEnd;
  ta.value = ta.value.slice(0, s) + d.emoji + ta.value.slice(e); const at = s + d.emoji.length;
  chatPopClose(); ta.focus(); ta.setSelectionRange(at, at);
};
// a click anywhere else closes the emoji box
document.addEventListener('click', (e) => {
  const p = document.getElementById('chatEmoji');
  if (p && !p.hidden && !e.target.closest('#chatEmoji') && !e.target.closest('[data-act="chatEmojiOpen"]')) chatPopClose();
}, true);

// ---------- the room's page ----------
function chatComposeHtml(room) {
  return '<form class="chat-compose" id="chatForm" data-form="chatSend"><div class="chat-replybar" id="chatReplyBar" hidden></div><div class="chat-tags" id="chatTags" role="listbox" aria-label="People to tag" hidden></div>' +
    '<textarea id="chatBody" name="body" data-chat rows="2" maxlength="2000" aria-label="Message" placeholder="' + esc(room.placeholder) + '"' + (room.kind === 'group' ? ' data-tags' : '') + '></textarea>' +
    '<button type="button" class="chat-emoji-btn" data-act="chatEmojiOpen" data-insert="1" aria-haspopup="true" aria-label="Add an emoji" title="Add an emoji">😊</button>' +
    '<button class="btn seal" type="submit">Send</button><p class="err" role="alert"></p></form>';
}
function chatRenderReply() {
  const el = document.getElementById('chatReplyBar'); if (!el) return;
  const r = CHAT.reply; el.hidden = !r;
  el.innerHTML = r ? '<span class="chat-replyto">Replying to <b>' + esc(r.name) + '</b>: ' + esc(chatSnippet(r.body)) + '</span><button type="button" class="linkish" data-act="chatReplyCancel">Cancel</button>' : '';
}
function chatOpen(room, x, head, foot) {
  CHAT.room = room; CHAT.msgs = new Map(); CHAT.cursor = null; CHAT.data = null; CHAT.reply = null; CHAT.editing = null;
  CHAT.more = !!x.more; CHAT.newFrom = x.last_read_at ? chatMs(x.last_read_at) : 0;
  chatMerge(x);
  main('<div class="wrap chat-wrap">' + head + (room.kind === 'group' ? '<div id="chatPins"></div>' : '') + '<p class="notice" id="chatStatus" hidden></p>' +
    '<div class="chat-panel"><div class="chat-list" id="chatList" aria-live="polite"></div>' +
    '<button type="button" class="chat-jump" id="chatJump" data-act="chatJump" hidden>New messages</button>' + chatComposeHtml(room) +
    '<div class="chat-emoji" id="chatEmoji" hidden></div></div>' + foot + '</div>');
  chatRenderPins(); chatRenderStatus(); chatRenderList('bottom');
  const list = document.getElementById('chatList');
  if (list) list.addEventListener('scroll', () => { if (list.scrollHeight - list.scrollTop - list.clientHeight < 80) { const j = document.getElementById('chatJump'); if (j) j.hidden = true; } chatPopClose(); });
  CHAT.active = true; chatMarkRead(true);
  CHAT.timer = setTimeout(chatPoll, 4000);
}
function chatModHtml(x) {
  const mu = x.muted || [];
  return '<details class="slip chat-mod"><summary><b>Moderation</b> <span class="muted">(' + mu.length + ' muted)</span></summary>' +
    (mu.length ? '<table class="tbl"><thead><tr><th>Member</th><th>Reason</th><th>Since</th><th></th></tr></thead><tbody>' + mu.map((u) => '<tr><td>' + esc(u.name) + '</td><td>' + esc(u.reason || '') + '</td><td>' +
      fmtDate(u.at) + '</td><td><button class="linkish" data-act="chatMute" data-user="' + esc(u.id) + '" data-mute="0" data-name="' + esc(u.name) + '">Unmute</button></td></tr>').join('') + '</tbody></table>' : '<p class="muted">Nobody is muted.</p>') +
    '<p class="muted">Removing a message hides its text from everyone; the audit log keeps it, and the earlier text of every edit. Pinned messages show above the chat, at most five. A muted member can still read the chat and write to support.</p></details>';
}
VIEWS.chat = async () => {
  chatStop();
  const x = await api('GET', '/chat');
  const team = x.me && x.me.team;
  chatOpen({ ...ROOM_GROUP }, x, '<div class="chat-head"><div><p class="ti-kicker">Cupel chat</p><h1>Talk with Cupel\'s team and other experts</h1>' +
    '<p class="lede">Ask about tasks, reviews and pay, share what you are learning, and hear Cupel\'s news first. Reply to a message, react to it, or tag someone with @.</p></div>' +
    (team ? '<div class="actions"><button class="btn sm' + (x.on ? ' quiet' : ' seal') + '" data-act="chatToggle" data-on="' + (x.on ? '0' : '1') + '">' + (x.on ? 'Pause the chat' : 'Open the chat') + '</button></div>' : '') + '</div>',
    '<p class="chat-note muted">Members see your name, never your email. Be respectful and keep to Cupel work. Do not share contact or payment details, client information, or the content of tasks you build or send to Cupel. ' +
    'Cupel\'s team may remove messages and mute members who break these rules. For anything about your own account, use <a href="#support">Support</a>: only you and Cupel\'s team see it.</p>' + (team ? chatModHtml(x) : ''));
};
FORMS.chatSend = async (f, v) => {
  const body = String(v.body || '').trim(); if (!body || !CHAT.room) return;
  const payload = { body }; if (CHAT.reply) payload.reply_to = CHAT.reply.id;
  const m = await api('POST', CHAT.room.post, payload);
  f.reset(); CHAT.reply = null; chatRenderReply(); chatTagsClose(); CHAT.msgs.set(m.id, m); chatRenderList('bottom');
  const ta = document.getElementById('chatBody'); if (ta) ta.focus();
};
ACTS.chatOlder = async () => {
  const arr = [...CHAT.msgs.values()].sort((x, y) => chatMs(x.at) - chatMs(y.at)); if (!arr.length || !CHAT.room) return;
  const x = await api('GET', CHAT.room.feed + '?before=' + encodeURIComponent(arr[0].at));
  for (const m of x.messages || []) CHAT.msgs.set(m.id, m);
  CHAT.more = !!x.more; chatRenderList('prepend');
};
ACTS.chatJump = async () => { const list = document.getElementById('chatList'); if (list) list.scrollTop = list.scrollHeight; const j = document.getElementById('chatJump'); if (j) j.hidden = true; };
// a message changed: the list, and the pinned box if it is there
function chatPut(m) {
  CHAT.msgs.set(m.id, m);
  if (CHAT.data && CHAT.data.pinned) {   // an edited pin keeps its place; a new pin goes first, as the server orders them
    const p = CHAT.data.pinned; const i = p.findIndex((x) => x.id === m.id);
    if (i >= 0 && m.pinned) p[i] = m; else if (i >= 0) p.splice(i, 1); else if (m.pinned) p.unshift(m);
  }
  chatRenderPins(); chatRenderList('keep');
}
ACTS.chatDel = async (d) => { chatPut(await api('POST', '/chat/messages/' + d.id + '/delete')); };
ACTS.chatPin = async (d) => { chatPut(await api('POST', '/admin/chat/messages/' + d.id + '/pin', { pin: d.pin === '1' })); };
ACTS.chatReact = async (d) => { const m = await api('POST', '/chat/messages/' + d.id + '/react', { emoji: d.emoji, on: d.on !== '0' }); chatPopClose(); chatPut(m); };
ACTS.chatReply = async (d) => {
  const m = CHAT.msgs.get(d.id); if (!m || m.deleted) return;
  CHAT.reply = { id: m.id, name: (m.author || {}).name || 'Someone', body: m.body || '' };
  chatRenderReply(); const ta = document.getElementById('chatBody'); if (ta) ta.focus();
};
ACTS.chatReplyCancel = async () => { CHAT.reply = null; chatRenderReply(); };
ACTS.chatGoto = async (d) => {
  const el = document.getElementById('cm-' + d.id);
  if (!el) { toast('That message is further up: use Show earlier messages.'); return; }
  el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1600);
};
ACTS.chatEdit = async (d) => {
  const m = CHAT.msgs.get(d.id) || ((CHAT.data && CHAT.data.pinned) || []).find((x) => x.id === d.id);   // a pin older than the page is brought into it
  if (!m) return; CHAT.msgs.set(m.id, m);
  CHAT.editing = d.id; chatRenderList('keep');
  const t = document.querySelector('#cm-' + CSS.escape(d.id) + ' textarea[data-edit]');
  if (t) { t.scrollIntoView({ block: 'nearest' }); t.focus(); t.setSelectionRange(t.value.length, t.value.length); }
};
ACTS.chatEditCancel = async () => { CHAT.editing = null; chatRenderList('keep'); };
FORMS.chatEditSave = async (f, v) => {
  const body = String(v.body || '').trim(); if (!body) throw new Error('A message cannot be empty: remove it instead.');
  const m = await api('PATCH', '/chat/messages/' + f.dataset.id, { body });
  CHAT.editing = null; chatPut(m);
};
ACTS.chatMute = async (d) => {
  let reason = '';
  if (d.mute === '1') { reason = window.prompt('Mute ' + d.name + '? They can still read the chat. Reason, for Cupel\'s team only (optional):', ''); if (reason === null) return; }
  await api('POST', '/admin/chat/mutes', { user_id: d.user, mute: d.mute === '1', reason });
  await after(d.mute === '1' ? d.name + ' is muted.' : d.name + ' can post again.');
};
ACTS.chatToggle = async (d) => { await api('PATCH', '/admin/chat/settings', { on: d.on === '1' }); await after(d.on === '1' ? 'The chat is open.' : 'The chat is paused: only Cupel\'s team can post.'); };

// ---------- 2.9.11: Support: each person's private conversation with Cupel's team; the team's inbox ----------
VIEWS.support = async (sub) => {
  chatStop();
  if (S.me && S.me.support && S.me.support.team) return sub ? supThreadView(sub) : supInboxView();
  const x = await api('GET', '/support');
  chatOpen(roomSupport(null), x, '<div class="chat-head"><div><p class="ti-kicker">Support</p><h1>Talk to Cupel\'s team</h1>' +
    '<p class="lede">A private conversation between you and Cupel\'s team. Ask about your account, assessments, tasks, reviews or pay. Building a task? <a href="/first-task" target="_blank" rel="noopener">Land your first task</a> answers the common questions.</p></div></div>',
    '<p class="chat-note muted">Only you and Cupel\'s team can read this conversation. Never share a password or a sign-in code. When the team answers, the Support tab shows a count.</p>');
};
function supRow(t) {
  const u = t.user || {}; const l = t.last;
  return '<a class="sup-row' + (t.waiting ? ' waiting' : '') + (t.unread ? ' unread' : '') + (t.done ? ' done' : '') + '" href="#support/' + esc(t.id) + '"><div class="sup-who"><b>' + esc(u.name || 'Someone') + '</b><span class="muted">' + esc(u.email || '') + '</span></div>' +
    '<div class="sup-last">' + (l ? (l.team ? '<span class="muted">Cupel: </span>' : '') + (l.body == null ? '<i>Message removed</i>' : esc(chatSnippet(l.body))) : '') + '</div>' +
    '<div class="sup-side"><time datetime="' + esc(t.last_message_at) + '">' + esc(chatDay(t.last_message_at) + ' ' + chatClock(t.last_message_at)) + '</time>' +
    (t.waiting ? '<span class="stamp act">Waiting</span>' : t.done ? '<span class="stamp off">Done</span>' : '<span class="stamp ok">Answered</span>') + (t.unread ? '<span class="stamp info">New</span>' : '') + '</div></a>';
}
async function supInboxView() {
  const x = await api('GET', '/admin/support');
  const th = x.threads || [];
  main('<div class="wrap chat-wrap"><div class="chat-head"><div><p class="ti-kicker">Support</p><h1>Support inbox</h1>' +
    '<p class="lede">Private conversations between each person and Cupel\'s team. The ones waiting for an answer come first, the longest wait at the top.</p></div></div>' +
    '<div class="sup-counts"><div' + (x.waiting ? ' class="hot"' : '') + '><b>' + esc(x.waiting) + '</b><span>waiting for an answer</span></div><div><b>' + esc(x.unread) + '</b><span>with messages not read yet</span></div>' +
    '<div><b>' + esc(th.length) + '</b><span>conversation' + (th.length === 1 ? '' : 's') + '</span></div></div>' +
    (th.length ? '<div class="sup-list">' + th.map(supRow).join('') + '</div>' : '<p class="muted chat-empty">No conversations yet. When someone writes to support, it shows here.</p>') + '</div>');
  if (S.me) S.me.support = { ...(S.me.support || {}), team: true, waiting: x.waiting, unread: x.unread };
  tabCount('support', x.waiting);
  // the inbox refreshes itself every 15 seconds while it is open
  const sigOf = (list) => JSON.stringify((list || []).map((t) => [t.id, t.last_message_at, t.waiting, t.unread, t.done]));
  const sig = sigOf(th);
  const refresh = async () => {
    supTimer = null; if (location.hash !== '#support') return;
    try {
      const y = await api('GET', '/admin/support');
      if (location.hash !== '#support') return;
      if (sigOf(y.threads) !== sig) { await supInboxView(); return; }
    } catch (e) { /* tried again below */ }
    supTimer = setTimeout(refresh, 15000);
  };
  supTimer = setTimeout(refresh, 15000);
}
async function supThreadView(id) {
  const x = await api('GET', '/admin/support/' + encodeURIComponent(id));
  const u = (x.thread && x.thread.user) || {};
  const room = roomSupport(x.thread.id); room.placeholder = 'Answer ' + (u.name || 'them') + '. Enter sends; Shift+Enter adds a line.'; room.empty = 'No messages.';
  chatOpen(room, x, '<div class="chat-head"><div><p class="ti-kicker"><a href="#support">Support inbox</a></p><h1>' + esc(u.name || 'Someone') + '</h1><p class="lede">' + esc(u.email || '') + '</p></div>' +
    '<div class="actions" id="supHeadActs"></div></div>', '<p class="chat-note muted">Only this person and Cupel\'s team can read this conversation.</p>');
  supRenderHead();
}
function supRenderHead() {
  const el = document.getElementById('supHeadActs'); const t = CHAT.data && CHAT.data.thread; if (!el || !t) return;
  el.innerHTML = (t.waiting ? '<span class="stamp act">Waiting for an answer</span>' : t.done ? '<span class="stamp off">Done</span>' : '<span class="stamp ok">Answered</span>') +
    '<button class="btn sm' + (t.done ? ' seal' : ' quiet') + '" data-act="supDone" data-id="' + esc(t.id) + '" data-done="' + (t.done ? '0' : '1') + '">' + (t.done ? 'Open it again' : 'Mark done') + '</button>';
}
ACTS.supDone = async (d) => {
  const t = await api('POST', '/admin/support/' + d.id + '/done', { done: d.done === '1' });
  if (CHAT.data) CHAT.data.thread = t; supRenderHead(); toast(t.done ? 'Marked done. It opens again if they write.' : 'Open again.');
};

// ---------- 2.10: where the account stands: suspended or with screening questions to answer, only that page and Support open ----------
const gated = (me) => { const a = (me && me.account) || {}; return a.status === 'suspended' ? 'suspended' : a.screening ? 'screening' : ''; };
function closedPage(m) {
  main('<div class="wrap gate"><h1>This account was closed</h1><p class="lede">' + esc(m || '') + ' Its personal details were erased, and it cannot be opened again.</p>' +
    '<div class="actions"><button class="btn" data-act="signout">Sign out</button></div></div>');
}
VIEWS.gate = async () => {
  const a = S.me.account || {};
  if (a.status === 'suspended') {
    return main('<div class="wrap gate"><p class="ti-kicker">Your account</p><h1>Your account is suspended</h1>' +
      '<p class="lede">Since ' + fmtDate(a.at) + ', this account can only use Support. Your work and your records are kept as they are.</p>' +
      '<div class="notice urgent"><b>The reason:</b> ' + esc(a.reason || 'Ask in Support.') + '</div>' +
      '<p>If you think this is a mistake, or you have put it right, tell Cupel\'s team. They can open your account again.</p>' +
      '<div class="actions"><a class="btn seal" href="#support">Write to Support</a></div></div>');
  }
  const x = await api('GET', '/screening');
  if (!x.due) { S.me = null; return render(); }
  S.screen = x.questions; const kept = store.get('cupel.draft.screening') || {};
  const first = String(S.me.profile.full_name || '').trim().split(/\s+/)[0];
  const card = (q, i) => {
    const n = 'q:' + q.id; const kind = q.kind === 'multi' ? 'checkbox' : 'radio';
    const body = q.kind === 'choice' || q.kind === 'multi'
      ? '<div class="sub-chips" role="' + (q.kind === 'multi' ? 'group' : 'radiogroup') + '" aria-labelledby="l' + i + '">' + q.options.map((o) => '<label class="sub-chip"><input type="' + kind + '" name="' + esc(n) + '" value="' + esc(o) + '"' + (kind === 'radio' && q.required ? ' required' : '') + '><span>' + esc(o) + '</span></label>').join('') + '</div>'
      : q.kind === 'long' ? '<textarea name="' + esc(n) + '" rows="5" maxlength="4000" aria-labelledby="l' + i + '"' + (q.required ? ' required minlength="80"' : '') + '>' + esc(kept[n] || '') + '</textarea>'
      : '<input type="text" name="' + esc(n) + '" maxlength="' + (q.kind === 'link' ? 500 : 300) + '" aria-labelledby="l' + i + '"' + (q.kind === 'link' ? ' inputmode="url" placeholder="https://"' : '') + (q.required ? ' required' : '') + ' value="' + esc(kept[n] || '') + '">';
    return '<fieldset class="sq" data-aud="' + esc(q.audience) + '"' + (q.key ? ' data-purpose' : '') + '><h2 id="l' + i + '">' + esc(q.label) + (q.required ? '' : ' <span class="muted">(optional)</span>') + '</h2>' + (q.help ? '<p class="muted">' + esc(q.help) + '</p>' : '') + body + '</fieldset>';
  };
  main('<div class="wrap gate"><p class="ti-kicker">Welcome' + (first ? ', ' + esc(first) : '') + '</p><h1>A few questions, then you are in</h1>' +
    '<p class="lede">It takes about three minutes. Cupel opens the moment you send your answers. Only Cupel\'s team reads them.</p>' +
    '<form data-form="screening" data-draft="screening">' + x.questions.map(card).join('') + '<p class="err" role="alert"></p>' +
    '<div class="actions"><button class="btn seal" type="submit">Send and open Cupel</button><span class="muted">Stuck on something? <a href="#support">Ask in Support</a>.</span></div></form></div>');
  screenShow();
};
// people who come to have work done answer only the questions for everyone; the others follow the first answer
function screenShow() {
  const f = document.querySelector('form[data-form="screening"]'); if (!f) return;
  const p = f.querySelector('[data-purpose] input:checked'); const q = (S.screen || []).find((x) => x.key === 'purpose');
  const hire = Boolean(p && q && q.options.indexOf(p.value) === 1);
  f.querySelectorAll('fieldset.sq').forEach((s) => { const off = !s.hasAttribute('data-purpose') && (!p || (hire && s.dataset.aud === 'experts')); s.hidden = off; s.disabled = off; });
}
document.addEventListener('change', (e) => { if (e.target.closest && e.target.closest('form[data-form="screening"] [data-purpose]')) screenShow(); });
FORMS.screening = async (f) => {
  const d = new FormData(f); const answers = {};
  for (const q of S.screen || []) { const n = 'q:' + q.id; if (q.kind === 'multi') { const a = d.getAll(n); if (a.length) answers[q.id] = a; } else if (d.get(n)) answers[q.id] = d.get(n); }
  await api('POST', '/screening', { answers });
  store.del('cupel.draft.screening'); await after('Thank you. Cupel is open.');
};

// ---------- 2.10: the Overview's first row: what each person comes for, one press away ----------
const homeTile = (o) => '<a class="home-tile' + (o.cls ? ' ' + o.cls : '') + '" href="' + o.href + '"' + (o.act ? ' data-act="' + o.act + '"' : '') + '><span class="home-k">' + esc(o.k) + '</span><b>' + esc(o.big) + '</b><span class="home-t">' + esc(o.text) + '</span>' +
  '<span class="home-s">' + (o.state ? '<span class="stamp ' + (o.tone || 'info') + '">' + esc(o.state) + '</span>' : '') + '<span class="home-go">' + esc(o.go) + '</span></span></a>';
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');
function homeTiles(me, h) {
  const x = h.me || {}; const lane = (l, k, href, text) => homeTile({ k, href, big: money(l.pay_cents || 0).replace('.00', '') + ' per accepted task', text: l.on ? text : 'Closed for new tasks at the moment. Tasks you already sent keep their place.',
    state: l.back && l.back.length ? plural(l.back.length, 'needs changes', 'need changes') : l.open ? l.open + ' in review' : l.accepted ? l.accepted + ' accepted' : '', tone: l.back && l.back.length ? 'act' : l.open ? 'info' : 'ok', cls: l.back && l.back.length ? 'hot' : '', go: l.back && l.back.length ? 'Read the notes' : l.on ? 'Submit a task' : 'Open' });
  const sci = x.science || {}; const sec = x.secure || {}; const m = x.money || {}; const w = x.work || {}; const id = x.ideas || {}; const out = [];
  if (me.orgs.length || x.purpose === 'hire') out.push(homeTile({ k: 'Business', href: '#client', big: 'Get work done', text: 'Post a task or a project, get a fixed quote, and accept work checked against your written requirements.', state: me.business_actions ? plural(me.business_actions, 'item needs you', 'items need you') : '', tone: 'act', go: 'Open Business' }));
  if (x.purpose !== 'hire') {
    out.push(lane(sci, 'Science task intake', '#intake', (sci.bonus_cents && sci.bonus_every ? money(sci.bonus_cents).replace('.00', '') + ' extra for every ' + sci.bonus_every + ' accepted. ' : '') + 'Research tasks the strongest models still get wrong.'));
    out.push(lane(sec, 'Secure systems task intake', '#secure', 'C and C++ systems that are easy to make work and hard to make secure.'));
    if (id.on !== false) out.push(homeTile({ k: 'Idea check', href: '#secure/idea', big: 'Ask before you build', text: 'Send your idea in a few answers. DeepSeek reads it within minutes, then Cupel says go, change or no.', state: (id.answers || []).length ? plural(id.answers.length, 'answer') + ' for you' : id.waiting ? id.waiting + ' waiting' : '', tone: (id.answers || []).length ? 'ok' : 'wait', go: 'Send an idea' }));
    out.push(homeTile({ k: 'Expert work', href: '#tasks', big: w.paid ? plural(w.paid, 'paid task') + ' open to you' : w.starters ? plural(w.starters, 'free starter task') : 'New tasks each week', text: w.paid ? 'In your fields. Each shows its pay before you claim it.' : 'Three accepted in a field earn a passport, and paid work in that field opens.', state: me.tasks && me.tasks.live ? plural(me.tasks.live, 'task') + ' in hand' : '', tone: 'act', go: 'See the work' }));
    out.push(homeTile({ k: 'Your money', href: '#tasks', act: 'homeMoney', big: money(m.available_cents || 0) + ' ready', text: m.requested_cents ? money(m.requested_cents) + ' is on its way to you.' : m.paid_cents ? money(m.paid_cents) + ' paid to you so far.' : 'Accepted work is added here. Ask for a payout by M-PESA or PayPal.', state: m.held_cents ? money(m.held_cents) + ' held' : '', tone: 'wait', go: 'Payouts' }));
  }
  const c = (me.chat && me.chat.unread) || 0; const s = (me.support && me.support.unread) || 0;
  out.push(homeTile({ k: 'Talk to Cupel', href: s || !(me.chat && me.chat.member) ? '#support' : c ? '#chat' : '#support', big: s ? 'Cupel answered you' : 'Support and Chat', text: 'Ask Cupel\'s team in private, or join the other experts in the group chat.', state: s ? plural(s, 'new answer') : c ? plural(c, 'new message') + ' in Chat' : '', tone: s ? 'act' : 'info', go: s ? 'Read it' : c && me.chat.member ? 'Open Chat' : 'Open Support' }));
  // 2.11: until a first task is accepted, the way to it comes first
  const first = x.purpose !== 'hire' && (sci.on || sec.on) && !sci.accepted && !sec.accepted ? '<a class="home-first" href="/first-task" target="_blank" rel="noopener"><span><b>Land your first task</b> What makes a task too easy, what to settle before you build, and each step to an accepted one.</span><span class="home-go">Read the guide</span></a>' : '';
  return '<div class="home-grid" data-home>' + first + out.join('') + '</div>';
}
function homeAdminTiles(a) {
  const t = (k, href, n, one, many, text, go) => homeTile({ k, href, big: n ? plural(n, one, many) : 'All clear', text, cls: n ? 'hot' : 'calm', go });
  return '<div class="home-grid" data-home-admin>' +
    t('Secure systems task intake', '#admin/secure', a.secure, 'task waits', 'tasks wait', 'Record your attempts, then accept, return or reject.', 'Open the inbox') +
    t('Science task intake', '#admin/intake', a.science, 'task waits', 'tasks wait', 'Read the instructions and the evidence, then decide.', 'Open the inbox') +
    t('Idea checks', '#admin/ideas', a.ideas, 'idea waits', 'ideas wait', 'Go, change or no, before an expert builds it.', 'Answer ideas') +
    t('Support', '#support', a.support, 'person waits', 'people wait', 'Private conversations with your people.', 'Open Support') +
    t('New people', '#admin/screening', a.screening, 'new answer', 'new answers', plural(a.joined_7d || 0, 'person', 'people') + ' joined in the last 7 days.', 'Read the answers') +
    t('Payouts', '#admin/tasks', a.payouts, 'payout to send', 'payouts to send', a.payout_cents ? money(a.payout_cents) + ' asked for.' : 'Nobody is waiting for money.', 'Open payouts') +
    homeTile({ k: 'People', href: '#admin/people', big: plural(a.people || 0, 'account'), text: plural(a.active_7d || 0, 'person was', 'people were') + ' here in the last 7 days' + (a.suspended ? '; ' + a.suspended + ' suspended.' : '.'), cls: 'calm', go: 'Control panel' }) +
    homeTile({ k: 'Activity log', href: '#admin/audit', big: 'Who did what', text: 'Every change on Cupel, by person, area and date.', cls: 'calm', go: 'Open the log' }) + '</div>';
}
ACTS.homeMoney = async () => { location.hash = '#tasks'; setTimeout(() => { const h = [...document.querySelectorAll('#main h2')].find((x) => /payout|paid/i.test(x.textContent)); if (h) h.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 900); };

// ---------- 2.10: the idea check, inside Science task intake and Secure systems task intake ----------
const IDEA_STATE = { new: ['Waiting for Cupel', 'wait'], go: ['Go: build it', 'ok'], change: ['Change it, then resend', 'act'], no: ['Not this one', 'off'], withdrawn: ['Withdrawn', 'off'] };
const ideaStamp = (s) => { const x = IDEA_STATE[s] || [s, 'info']; return '<span class="stamp ' + x[1] + '">' + esc(x[0]) + '</span>'; };
const IDEA_FORM = {
  secure: [['what', 'What does the system do, and for whom?', 'An ordinary system a team would build. Two or three sentences.', 60, 1500], ['hard', 'What is the obvious design, and why is it insecure?', 'Say why a strong engineer would still build it that way. A weakness that follows from a stated limit is usually too easy.', 60, 1500],
    ['check', 'Who is untrusted, and what attack will your checks run?', 'For example: a team whose right was taken back asks again.', 40, 1200], ['source', 'Where does the idea come from?', 'Your own work, a paper, a bug you saw. Say if any part of it was published or sent anywhere before.', 10, 800]],
  science: [['what', 'What must the agent work out?', 'The research question, and the result it hands in, with its units.', 60, 1500], ['hard', 'Why does a strong model get it wrong?', 'Name the wrong path that looks right, and the decisions that must all be made well.', 60, 1500],
    ['check', 'How will your tests check the answer?', 'What is compared, and why every correct method passes.', 40, 1200], ['source', 'Where do the data and the idea come from?', 'A simulator, a public dataset, your own work. Say if any part of it was published or sent anywhere before.', 10, 800]],
};
const ideaName = (k) => ({ what: 'What it is', hard: 'Why it is hard', check: 'How it is checked', source: 'Where it comes from', property: 'Property', field: 'Kind of system', domain: 'Domain' }[k] || k);
const ideaVal = (k, v) => (k === 'property' ? ssProps[v] || v : k === 'field' ? (SS_FIELD.find((x) => x[0] === v) || [0, v])[1] : v);
function ideaForm(lane, rule, i) {
  const f = (i && i.fields) || {}; const sel = (name, label, list) => '<label class="fld">' + label + '<select name="' + name + '" required><option value="">Choose one</option>' + list.map(([v, l]) => opt(v, l, f[name] === v)).join('') + '</select></label>';
  return '<form class="idea-form" data-form="idea" data-lane="' + lane + '"' + (i ? ' data-id="' + esc(i.id) + '"' : '') + '><div class="grid"><label class="fld wide">Name the idea<input type="text" name="title" minlength="5" maxlength="160" required value="' + esc(i ? i.title : '') + '" placeholder="' + (lane === 'secure' ? 'A label store shared by several teams' : 'Recovering a drifting calibration from two instruments') + '"></label>' +
    (lane === 'secure' ? sel('property', 'Security property', Object.entries(ssProps)) + sel('field', 'Kind of system', SS_FIELD.map((x) => [x[0], x[1]])) : sel('domain', 'Domain', ((rule && rule.domains) || []).map((d) => [d, d]))) + '</div>' +
    IDEA_FORM[lane].map(([k, l, help, min, max]) => '<label class="fld">' + esc(l) + '<textarea name="' + k + '" rows="' + (k === 'source' ? 2 : 4) + '" minlength="' + min + '" maxlength="' + max + '" required>' + esc(f[k] || '') + '</textarea><small>' + esc(help) + '</small></label>').join('') +
    '<p class="err" role="alert"></p><div class="actions"><button class="btn seal">' + (i ? 'Send it again' : 'Send the idea') + '</button><span class="muted">Do not include confidential material.</span></div></form>';
}
function ideaReading(i, admin) {
  const a = i.ai || {};
  if (a.status === 'queued' || a.status === 'running') return '<div class="ti-ai pending"><b>DeepSeek is reading this idea.</b> ' + (admin ? 'You can answer without waiting for it.' : 'Its first reading appears here in a few minutes. Cupel answers after that.') + '</div>';
  if (!a.verdict) return admin && i.status === 'new' ? '<div class="ti-ai"><b>No DeepSeek reading</b>' + (i.ai_error ? ': ' + esc(i.ai_error) : '') + '. <button class="linkish" data-act="ideaRerun" data-id="' + esc(i.id) + '">Ask DeepSeek</button></div>' : '';
  const v = { go: ['Looks strong', 'ok'], change: ['Needs work', 'wait'], no: ['Does not fit', 'act'] }[a.verdict] || [a.verdict, 'info']; const list = (t, xs) => ((xs || []).length ? '<p><b>' + t + '</b></p><ul>' + xs.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '');
  const r = i.ai_review || {};
  return '<details class="ti-ai"' + (i.status === 'new' ? ' open' : '') + '><summary><b>DeepSeek\'s first reading</b> <span class="stamp ' + v[1] + '">' + esc(v[0]) + '</span></summary><p class="ti-ai-fb">' + esc(a.feedback || '') + '</p>' +
    list('What is strong', a.strengths) + list('What to fix', a.problems) + list(admin ? 'Questions for the expert' : 'Questions for you', a.questions) + (admin ? '<p class="muted">Risk of being too easy: <b>' + esc(r.too_easy_risk || '?') + ' of 5</b>' + (r.originality_concern ? ' · may not be original' : '') + (r.checkable === false ? ' · hard to check fairly' : '') +
      (i.ai_cost_cents ? ' · ' + money(i.ai_cost_cents) : '') + '</p>' + ((r.overlap || []).length ? '<div class="notice"><b>Close to other work (only you see this):</b><ul>' + r.overlap.map((o) => '<li><b>' + esc(o.code) + ':</b> ' + esc(o.why) + '</li>').join('') + '</ul></div>' : '') + (r.notes ? '<p class="muted"><b>For you:</b> ' + esc(r.notes) + '</p>' : '')
      : i.status === 'new' ? '<p class="muted">This is advice from a model. Wait for Cupel\'s answer before you build.</p>' : '') + '</details>';
}
const ideaDl = (i) => '<dl class="idea-dl">' + ['domain', 'property', 'field', 'what', 'hard', 'check', 'source'].filter((k) => (i.fields || {})[k]).map((k) => '<div><dt>' + esc(ideaName(k)) + '</dt><dd>' + esc(ideaVal(k, i.fields[k])) + '</dd></div>').join('') + '</dl>';
const ideaBody = (i) => '<details class="ti-box"><summary><b>The idea as sent</b></summary>' + ideaDl(i) + '</details>';
function ideaSlip(i, lane, rule) {
  return '<div class="slip ' + ({ go: 'st-ok', change: 'st-act', new: 'st-wait' }[i.status] || '') + '" data-idea="' + esc(i.status) + '"><div class="slip-h"><div><h3>' + esc(i.code) + ': ' + esc(i.title) + '</h3><p>' + (i.version > 1 ? 'Version ' + esc(i.version) + ', sent ' : 'Sent ') + fmtDate(i.submitted_at) + '</p></div>' + ideaStamp(i.status) + '</div>' +
    (i.decided_at && i.status !== 'new' ? '<div class="notice' + (i.status === 'go' ? '' : ' next') + '"><b>' + ({ go: 'Cupel says go.', change: 'Cupel asks for a change.', no: 'Cupel will not take this one.' }[i.status] || '') + '</b> ' + esc(i.admin_note || (i.status === 'go' ? 'Build it, then submit the finished task below.' : '')) + '</div>' : '') +
    ideaReading(i, false) + ideaBody(i) + (i.status === 'change' ? '<details class="idea-again"><summary>Change it and send it again</summary>' + ideaForm(lane, rule, i) + '</details>' : '') +
    (['new', 'change'].includes(i.status) ? '<div class="actions"><button class="linkish" data-act="ideaWithdraw" data-id="' + esc(i.id) + '" data-confirm="Withdraw ' + esc(i.code) + '?">Withdraw</button></div>' : '') + '</div>';
}
function ideaSection(lane, x, rule, jump) {
  if (!x) return ''; const mine = (x.ideas || []).filter((i) => i.lane === lane); const on = x.rule && x.rule.on;
  if (!on && !mine.length) return '';
  const old = mine.filter((i) => ['no', 'go'].includes(i.status) && i.seen); const now = mine.filter((i) => !old.includes(i));
  return '<section id="idea" class="idea-sec"><h2>Check your idea first</h2><p class="muted idea-lead">Optional, and it can save you days. Send the idea in a few answers: ' + (x.rule.ai ? 'DeepSeek gives a first reading within minutes, then ' : '') + 'Cupel says go, change or no. A go is not a promise to buy the finished task: it still has to pass Cupel\'s attempts. What makes an idea too easy: <a href="/first-task#easy" target="_blank" rel="noopener">read this first</a>.</p>' +
    now.map((i) => ideaSlip(i, lane, rule)).join('') + (on ? '<details class="slip st-info"' + (jump ? ' open' : '') + ' data-newidea><summary><b>Send an idea</b> <span class="muted">(about 5 minutes)</span></summary>' + ideaForm(lane, rule, null) + '</details>' : '<p class="muted">Idea checks are closed for now.</p>') +
    (old.length ? '<details class="slip"><summary><b>Earlier ideas</b> <span class="muted">(' + old.length + ')</span></summary>' + old.map((i) => ideaSlip(i, lane, rule)).join('') + '</details>' : '') + '</section>';
}
// after the page is drawn: the answers count as seen, a waiting reading is polled for, and #intake/idea or #secure/idea opens here
let ideaTimer = null;
function ideaStop() { if (ideaTimer) { clearTimeout(ideaTimer); ideaTimer = null; } }
function ideaAfter(lane, x, jump) {
  ideaStop(); if (!x) return;
  const mine = (x.ideas || []).filter((i) => i.lane === lane);
  if (mine.some((i) => ['go', 'change', 'no'].includes(i.status) && !i.seen)) api('POST', '/ideas/seen', { lane }).catch(() => { /* shown again next time */ });
  if (jump) { const el = document.getElementById('idea'); if (el) el.scrollIntoView({ block: 'start' }); }
  const sig = (l) => l.map((i) => i.id + i.status + (i.ai || {}).status).join(); if (!mine.some((i) => ['queued', 'running'].includes((i.ai || {}).status))) return;
  const at = location.hash; const before = sig(mine);
  const tick = async () => {
    ideaTimer = null; if (location.hash !== at) return;
    const busy = document.hidden || (document.activeElement && document.activeElement.closest && document.activeElement.closest('form')) || [...document.querySelectorAll('#main input[type=file]')].some((i) => i.files && i.files.length);
    if (!busy) { try { const y = await api('GET', '/ideas'); if (sig((y.ideas || []).filter((i) => i.lane === lane)) !== before && location.hash === at) return render(); } catch (e) { /* the next tick tries again */ } }
    ideaTimer = setTimeout(tick, 12000);
  };
  ideaTimer = setTimeout(tick, 12000);
}
async function kickIdeaQueue() { try { const t = await token(); await fetch('/api-bg/idea-queue', { method: 'POST', headers: t ? { Authorization: 'Bearer ' + t } : {} }); } catch (e) { /* the sweep runs it within 5 minutes */ } }
FORMS.idea = async (f, v) => {
  const { title, ...fields } = v; const r = await api('POST', '/ideas', { lane: f.dataset.lane, title, fields, id: f.dataset.id || null });
  kickIdeaQueue(); await after(r.code + ' sent.' + (r.ai && r.ai.status === 'queued' ? ' DeepSeek reads it now; Cupel answers next.' : ' Cupel answers next.'));
};
ACTS.ideaWithdraw = async (d) => { await api('POST', '/ideas/' + d.id + '/withdraw'); await after('Withdrawn.'); };

ADMIN.ideas = async () => {
  const x = await api('GET', '/admin/ideas'); const c = x.counts || {}; const r = x.rule || {}; const a = x.ai || {}; const f = S.ideaF || (c.new ? 'new' : 'all');
  const total = ['new', 'go', 'change', 'no'].reduce((n, k) => n + (c[k] || 0), 0);
  const chip = (k, l, n) => '<button type="button" class="ti-stat" data-act="ideaFilter" data-s="' + k + '" aria-pressed="' + (f === k) + '"><b>' + esc(n || 0) + '</b><span>' + esc(l) + '</span></button>';
  const list = (x.ideas || []).filter((i) => f === 'all' || i.status === f);
  const slip = (i) => '<div class="slip ' + (i.status === 'new' ? 'st-act' : i.status === 'go' ? 'st-ok' : '') + '" data-idea-code="' + esc(i.code) + '"><div class="slip-h"><div><h3>' + esc(i.code) + ': ' + esc(i.title) + '</h3><p>' + (i.lane === 'secure' ? 'Secure systems' : 'Science') + ' · ' + personLink(i.person) + ' · ' + (i.version > 1 ? 'version ' + esc(i.version) + ', ' : '') + 'sent ' + fmtTime(i.submitted_at) + '</p></div>' + ideaStamp(i.status) + '</div>' +
    ideaDl(i) + ideaReading(i, true) +
    ((i.history || []).length ? '<details class="ti-box"><summary><b>Earlier versions</b> <span class="muted">(' + i.history.length + ')</span></summary>' + i.history.map((h) => '<p><b>Version ' + esc(h.version) + ': ' + esc(h.title) + '</b></p><p class="muted">You asked: ' + esc(h.note || '') + '</p>').join('') + '</details>' : '') +
    (i.status !== 'new' && i.admin_note ? '<p><b>You answered:</b> ' + esc(i.admin_note) + '</p>' : '') +
    '<details' + (i.status === 'new' ? ' open' : '') + '><summary>' + (i.status === 'new' ? 'Your answer' : 'Change your answer') + '</summary><form data-form="ideaDecide" data-id="' + esc(i.id) + '"><label class="fld">Note to the expert<textarea name="note" rows="4" maxlength="2000" placeholder="Needed for a change or a no; optional for a go"></textarea></label>' +
      (i.ai && i.ai.feedback ? '<button type="button" class="linkish" data-act="ideaUse" data-text="' + esc(i.ai.feedback) + '">Start from DeepSeek\'s words</button>' : '') + '<p class="err" role="alert"></p><div class="actions"><button class="btn sm seal" name="d" value="go">Go</button><button class="btn sm" name="d" value="change">Ask for a change</button><button class="btn sm quiet" name="d" value="no">No</button></div></form></details></div>';
  return '<div class="head"><div><h1>Idea checks</h1><p>Experts send an idea before they build it. DeepSeek reads it first; you answer go, change or no. It is optional: a finished task is taken without one.</p></div></div><div class="ti-stats">' + chip('new', 'Waiting', c.new) + chip('go', 'Go', c.go) + chip('change', 'Change', c.change) + chip('no', 'No', c.no) + chip('all', 'All', total) + '</div>' +
    '<p class="ti-ai-line">' + (a.on ? '<span class="stamp ok">DeepSeek reads every idea</span> This month ' + money(a.spent_month_cents || 0) + ' of a ' + money(a.cap_cents || 0) + ' cap.' : '<span class="stamp off">DeepSeek\'s reading is off</span> You answer from the idea alone.') + '</p>' +
    '<details class="slip"><summary><b>Settings</b></summary><form data-form="ideaSettings"><div class="grid"><label class="fld">Idea checks<select name="on">' + opt('1', 'Open', r.on) + opt('0', 'Closed', !r.on) + '</select></label><label class="fld">DeepSeek reads each idea<select name="ai_on">' + opt('1', 'On', a.on) + opt('0', 'Off', !a.on) + '</select></label>' +
    '<label class="fld">Monthly cap of the readings (USD)<input type="number" name="ai_cap" min="0" step="1" value="' + esc((a.cap_cents || 0) / 100) + '"></label><label class="fld">Ideas waiting per expert, per kind of task<input type="number" name="waiting" min="1" max="20" value="' + esc(r.waiting_max || 3) + '"></label></div><p class="err" role="alert"></p><div class="actions"><button class="btn sm">Save</button></div></form></details>' +
    (list.length ? list.map(slip).join('') : empty(f === 'new' ? 'No idea is waiting for you.' : 'No ideas here yet.'));
};
ACTS.ideaFilter = async (d) => { S.ideaF = d.s; await VIEWS.admin('ideas'); };
ACTS.ideaUse = async (d, b) => { const t = b.closest('form').querySelector('textarea'); t.value = d.text; t.focus(); };
ACTS.ideaRerun = async (d) => { await api('POST', '/admin/ideas/' + d.id + '/ai-rerun'); kickIdeaQueue(); await after('DeepSeek reads it now.'); };
FORMS.ideaDecide = async (f, v, intent) => { const r = await api('POST', '/admin/ideas/' + f.dataset.id + '/decide', { decision: intent, note: v.note }); await after(r.code + ': ' + ({ go: 'go', change: 'change asked for', no: 'no' }[intent]) + '. The expert sees it on their Overview.'); };
FORMS.ideaSettings = async (f, v) => { await api('PATCH', '/admin/ideas', { on: v.on === '1', ai_on: v.ai_on === '1', ai_cap_cents: Math.round(Number(v.ai_cap || 0) * 100), waiting_max: Number(v.waiting || 3) }); await after('Settings saved.'); };

// ---------- 2.10: the control panel: everyone's account, one page per person ----------
const personLink = (p) => (p && p.id ? '<a href="#admin/people/' + esc(p.id) + '">' + esc(p.name || 'Someone') + '</a>' : esc((p && p.name) || 'Someone'));
const bgName = (k) => (BACKGROUNDS.find((b) => b[0] === k) || [0, k])[1];
const accStamp = (s) => (s === 'suspended' ? '<span class="stamp act">Suspended</span>' : s === 'deleted' ? '<span class="stamp off">Deleted</span>' : '<span class="stamp ok">Active</span>');
const agoText = (iso) => { if (!iso) return 'no visit recorded yet'; const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 15 ? 'here now' : sinceText(iso); };
const PEOPLE_F = [['all', 'Everyone', () => true], ['new', 'New answers', (p) => p.screening === 'new'], ['experts', 'Sent tasks', (p) => p.tasks > 0], ['idle', 'Not started', (p) => p.not_started], ['suspended', 'Suspended', (p) => p.account_status === 'suspended'], ['team', 'Team', (p) => p.roles.length > 0], ['deleted', 'Deleted', (p) => p.account_status === 'deleted']];
ADMIN.people = async (id) => {
  if (id) return personPage(id);
  const [people, cat] = await Promise.all([api('GET', '/admin/people'), catalog()]);
  const live = people.filter((p) => p.account_status !== 'deleted'); const f = S.peopleF || 'all';
  const rows = people.map((p) => {
    const roles = p.roles.includes('lead') ? ['lead'] : p.roles; const shown = PEOPLE_F.filter((x) => (x[0] === 'deleted' || p.account_status !== 'deleted') && x[2](p)).map((x) => x[0]).join(' ');
    return '<tr data-person data-in="' + esc(shown) + '" data-words="' + esc((p.full_name + ' ' + (p.email || '')).toLowerCase()) + '"><td><a class="p-name" href="#admin/people/' + esc(p.id) + '">' + esc(p.full_name) + '</a><div class="muted p-s">' + esc(p.email || 'no email') + '</div><div class="muted p-s">Joined ' + fmtDate(p.created_at) + '</div></td>' +
      '<td>' + accStamp(p.account_status) + roles.map(stamp).join('') + '<div class="muted p-s">' + (p.account_status === 'deleted' ? 'Closed ' + fmtDate(p.status_at) : p.last_seen_at ? 'Last here: ' + esc(agoText(p.last_seen_at)) : 'No visit recorded yet') + '</div>' + (p.screening === 'new' ? '<span class="stamp info">New answers</span>' : p.screening === 'waiting' ? '<div class="muted p-s">Has not answered the questions</div>' : '') + '</td>' +
      '<td>' + (p.tasks ? '<div>' + plural(p.tasks, 'task') + '</div>' : '') + (p.owed_cents ? '<div class="num">' + money(p.owed_cents) + ' ready to request</div>' : '') + (p.background ? '<div class="muted p-s">Knows: ' + esc(bgName(p.background)) + '</div>' : '') +
      (p.expert_status ? stamp(p.expert_status) : '') + p.passports.map((x) => '<div class="p-s">' + verifyLink(x.code) + ' ' + stamp(x.status) + '</div>').join('') + (p.last_emailed_at ? '<div class="muted p-s">Last emailed ' + fmtDate(p.last_emailed_at) + '</div>' : '') +
      (p.not_started && p.account_status === 'active' ? '<div><span class="stamp wait">Not started</span></div>' + (p.email ? '<a class="btn sm quiet" data-nudge target="_blank" rel="noopener noreferrer" href="' + esc(nudgeHref(p, cat)) + '">Nudge by email</a>' : '') : '') + '</td>' +
      '<td class="p-open"><a class="btn sm" href="#admin/people/' + esc(p.id) + '" aria-label="Open ' + esc(p.full_name) + '">Open</a></td></tr>';
  }).join('');
  const waiting = live.filter((p) => p.not_started && p.account_status === 'active').length;
  setTimeout(peopleShow, 0);
  return '<div class="head"><div><h1>People</h1><p>Every account on Cupel. Open one to read their answers, see their work and money, write to them, or suspend, reactivate or delete the account.</p></div></div>' +
    (waiting ? '<div class="notice" data-notstarted style="margin-bottom:14px"><b>' + waiting + (waiting === 1 ? ' person has' : ' people have') + ' signed up but not started yet.</b> "Nudge by email" opens a Gmail draft from you with their best-fit role and links; the <a href="#admin/email">Email desk</a> writes to many at once.</div>' : '') +
    '<div class="p-tools"><label class="fld"><span class="vh">Find a person</span><input type="search" name="peopleQ" placeholder="Find by name or email" value="' + esc(S.peopleQ || '') + '"></label><div class="bgchips">' +
    PEOPLE_F.map(([k, l, fn]) => { const n = (k === 'deleted' ? people : live).filter(fn).length; return n || k === 'all' || k === f ? '<button type="button" class="bgchip' + (k === f ? ' on' : '') + '" data-act="peopleF" data-f="' + k + '" aria-pressed="' + (k === f) + '">' + esc(l) + ' (' + n + ')</button>' : ''; }).join('') + '</div></div>' +
    '<div class="tblwrap"><table class="tbl p-tbl"><thead><tr><th>Person</th><th>Account</th><th>Work</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div><p class="muted" id="peopleNone" hidden>Nobody matches.</p>';
};
function peopleShow() {
  const f = S.peopleF || 'all'; const q = String(S.peopleQ || '').trim().toLowerCase(); let n = 0;
  document.querySelectorAll('#main tr[data-person]').forEach((r) => { const on = r.dataset.in.split(' ').includes(f) && (!q || r.dataset.words.includes(q)); r.hidden = !on; if (on) n++; });
  const el = document.getElementById('peopleNone'); if (el) el.hidden = n > 0;
}
document.addEventListener('input', (e) => { if (e.target.name === 'peopleQ') { S.peopleQ = e.target.value; peopleShow(); } });
ACTS.peopleF = async (d) => { S.peopleF = d.f; document.querySelectorAll('[data-act="peopleF"]').forEach((b) => { const on = b.dataset.f === d.f; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }); peopleShow(); };

const PT = { intake: ['Science task', '#admin/intake'], secure: ['Secure systems task', '#admin/secure'], frontier: ['Frontier task', '#admin/frontier'], ideas: ['Idea', '#admin/ideas'], tasks: ['Expert work', '#admin/tasks'] };
const ptStamp = (t) => (t.kind === 'secure' ? ssStamp(t.status) : t.kind === 'intake' ? tiStamp(t.status) : t.kind === 'ideas' ? ideaStamp(t.status) : t.kind === 'tasks' ? tStamp(t.status) : stamp(t.status));
async function personPage(id) {
  const [p, cat] = await Promise.all([api('GET', '/admin/people/' + encodeURIComponent(id)), catalog()]); S.person = p;
  const a = p.account; const gone = a.status === 'deleted'; const m = p.money || {}; const first = String(p.full_name).trim().split(/\s+/)[0]; const owed = (m.available_cents || 0) + (m.held_cents || 0);
  const lead = p.roles.includes('lead'); const isAdm = p.roles.includes('admin'); const isRev = p.roles.includes('reviewer'); const self = p.id === S.me.profile.id;
  const tellBox = '<label class="check"><input type="checkbox" name="notify"' + (p.email_ready && p.email ? ' checked' : ' disabled') + '> Email them this' + (p.email_ready ? '' : ' (the email service is not connected)') + '</label>';
  const facts = '<dl class="facts"><div><dt>Email</dt><dd>' + (p.email ? '<a href="mailto:' + esc(p.email) + '">' + esc(p.email) + '</a>' : 'none') + '</dd></div><div><dt>Joined</dt><dd>' + fmtDate(p.created_at) + '</dd></div><div><dt>Last here</dt><dd>' + esc(gone ? 'closed' : agoText(a.last_seen_at)) + '</dd></div>' + (p.background ? '<div><dt>Knows best</dt><dd>' + esc(bgName(p.background)) + '</dd></div>' : '') +
    (p.orgs.length ? '<div><dt>Business</dt><dd>' + p.orgs.map((o) => esc(o.name) + ' (' + esc(o.role) + ')').join(', ') + '</dd></div>' : '') + '</dl>';
  const sc = p.screening; const purpose = { work: 'Came to do paid work', hire: 'Came to have work done', both: 'Came for both' };
  const answers = sc ? '<section class="p-sec"><h2>Their answers</h2><p class="muted">' + esc(purpose[sc.purpose] || '') + '. Answered ' + fmtTime(sc.at) + '. ' + (sc.read ? 'Read.' : '<button class="linkish" data-act="screenRead" data-id="' + esc(p.id) + '">Mark as read</button>') + '</p>' + screenAnswers(sc.answers) + '</section>'
    : p.screening_due ? '<section class="p-sec"><h2>Their answers</h2><p class="muted">They have not answered the screening questions yet, so only Support is open to them.</p></section>' : '';
  const tasks = '<section class="p-sec"><h2>Their work</h2>' + (p.tasks.length ? '<div class="tblwrap"><table class="tbl"><tbody>' + p.tasks.map((t) => '<tr><td>' + esc(PT[t.kind][0]) + '<div class="muted p-s">' + fmtDate(t.at) + '</div></td><td><a href="' + PT[t.kind][1] + '">' + esc(t.kind === 'tasks' ? t.name : t.code) + '</a>' + (t.kind !== 'tasks' && t.name ? '<div class="muted p-s">' + esc(t.name) + '</div>' : '') + '</td><td>' + ptStamp(t) + '</td></tr>').join('') + '</tbody></table></div>' : '<p class="muted">Nothing sent or claimed yet.</p>') + '</section>';
  const e = p.expert; const expert = e || p.passports.length ? '<section class="p-sec"><h2>Expert record</h2>' + (e ? '<p>' + stamp(e.status) + ' ' + esc(e.headline || '') + (e.hours_per_week != null ? ' <span class="muted">' + esc(e.hours_per_week) + ' hours a week</span>' : '') + '</p>' + (e.links || []).map((l) => '<div><a href="' + esc(l) + '" rel="noopener noreferrer" target="_blank">' + esc(l) + '</a></div>').join('') : '') +
    p.passports.map((x) => '<div class="p-pass">' + verifyLink(x.code) + ' ' + stamp(x.status) + ' <span class="muted">' + esc(x.domain) + ', ' + esc(x.level === 'senior' ? 'Senior' : 'Verified') + '</span>' + passportStatusForm(x) + '</div>').join('') +
    (e && !gone && !lead ? '<details class="p-assign"><summary>Assign an assessment</summary><form data-form="assign" data-expert="' + esc(p.id) + '"><div class="grid"><label class="fld">Assessment<select name="template">' + cat.templates.map((t) => opt(t.id, t.title + ' (' + t.code + ')')).join('') + '</select></label><label class="fld">Due date<input type="date" name="due"></label></div><p class="err" role="alert"></p><button class="btn sm" type="submit">Assign assessment</button></form></details>' : '') + '</section>' : '';
  const acts = '<section class="p-sec"><h2>Recent activity</h2>' + (p.activity.length ? actList(p.activity, true) + '<p><a href="#admin/audit/' + esc(p.id) + '">All activity by or about ' + esc(gone ? 'this account' : first) + '</a></p>' : '<p class="muted">Nothing yet.</p>') + '</section>';
  const state = '<div class="p-card"><h3>Account</h3>' + (a.status === 'suspended' ? '<p>Suspended ' + fmtDate(a.at) + (a.by ? ' by ' + esc(a.by) : '') + '. They can sign in, read the reason and use Support.</p><p class="notice">' + esc(a.reason) + '</p>' : gone ? '<p>Closed ' + fmtDate(a.at) + (a.by ? ' by ' + esc(a.by) : '') + '. Personal details were erased; pay records, work already handed in and the activity log are kept.</p><p class="muted">Reason: ' + esc(a.reason) + '</p>' : '<p>Active. ' + (self ? 'This is your own account.' : lead ? 'The Lead\'s account cannot be suspended or deleted.' : p.may_change ? '' : 'Only the Lead can change an administrator\'s account.') + '</p>') +
    (p.may_change ? (a.status === 'suspended'
      ? '<form data-form="accReactivate" data-id="' + esc(p.id) + '"><label class="fld">Note to them (optional)<input type="text" name="note" maxlength="1000"></label>' + tellBox + '<p class="err" role="alert"></p><button class="btn sm seal">Reactivate the account</button></form>'
      : '<details><summary>Suspend this account</summary><form data-form="accSuspend" data-id="' + esc(p.id) + '"><label class="fld">Reason<textarea name="reason" rows="3" minlength="10" maxlength="1000" required></textarea><small>They read this. Everything but Support closes to them at once; you can reactivate at any time.</small></label>' + tellBox + '<p class="err" role="alert"></p><button class="btn sm" data-confirm="Suspend ' + esc(p.full_name) + '? They are locked out of everything but Support at once.">Suspend</button></form></details>') : '') + '</div>';
  const write = gone || self ? '' : '<div class="p-card"><h3>Write to ' + esc(first) + '</h3><details open><summary>Support message</summary><form data-form="accSupport" data-id="' + esc(p.id) + '"><label class="fld"><span class="vh">Message</span><textarea name="body" rows="4" maxlength="2000" required placeholder="They see it under Support"></textarea></label><p class="err" role="alert"></p><div class="actions"><button class="btn sm">Send in Support</button>' + (p.support ? '<a href="#support/' + esc(p.support) + '">Open the conversation</a>' : '') + '</div></form></details>' +
    (p.email ? '<details><summary>Email</summary>' + (p.email_opt_out_at ? '<p class="muted">They unsubscribed from Cupel\'s emails on ' + fmtDate(p.email_opt_out_at) + '. Write in Support instead.</p>' : '<form data-form="accEmail" data-id="' + esc(p.id) + '"><label class="fld">Subject<input type="text" name="subject" maxlength="300" required></label><label class="fld">Message<textarea name="body" rows="6" minlength="10" required>' + esc('Hi ' + first + ',\n\n\n\n' + S.me.profile.full_name + '\nCupel') + '</textarea></label><p class="err" role="alert"></p><div class="actions">' +
      (p.email_ready ? '<button class="btn sm" name="d" value="send" data-confirm="Email ' + esc(p.full_name) + ' from Cupel now?">Send from Cupel</button>' : '') + '<button class="btn sm quiet" name="d" value="gmail">Open in Gmail</button></div></form>') + '</details>' : '') +
    (p.emails.length ? '<details><summary>Emails sent (' + p.emails.length + ')</summary><ul class="p-mails">' + p.emails.map((x) => '<li>' + fmtDate(x.at) + ': ' + esc(x.subject) + (x.auto ? ' (automatic)' : '') + (x.status === 'failed' ? ' <b>failed</b>' : '') + '</li>').join('') + '</ul></details>' : '') + '</div>';
  const cash = '<div class="p-card"><h3>Money</h3><dl class="p-money"><div><dt>Earned</dt><dd class="num">' + money(m.earned_cents || 0) + '</dd></div><div><dt>Ready to request</dt><dd class="num">' + money(m.available_cents || 0) + '</dd></div>' + (m.held_cents ? '<div><dt>Held</dt><dd class="num">' + money(m.held_cents) + '</dd></div>' : '') + (m.requested_cents ? '<div><dt>Payout asked for</dt><dd class="num"><a href="#admin/tasks">' + money(m.requested_cents) + '</a></dd></div>' : '') + '<div><dt>Paid out</dt><dd class="num">' + money(m.paid_cents || 0) + '</dd></div></dl></div>';
  const mayAdm = isLead(S.me) || !p.has_lead; const roleBtn = (role, has, label) => '<button class="btn sm quiet" data-act="role" data-user="' + esc(p.id) + '" data-role="' + role + '" data-action="' + (has ? 'revoke' : 'grant') + '"' + (role === 'admin' && !has ? ' data-confirm="Give ' + esc(p.full_name) + ' full administrator access?"' : '') + '>' + label + '</button>';
  const roles = gone ? '' : '<div class="p-card"><h3>Roles</h3><p>' + (p.roles.length ? (lead ? ['lead'].concat(p.roles.filter((r) => r !== 'lead')) : p.roles).map(stamp).join('') : '<span class="muted">No roles</span>') + '</p>' + (lead ? '<p class="muted">Keeps every role. Takes no assessments.</p>' : '<div class="actions">' + roleBtn('reviewer', isRev, isRev ? 'Remove reviewer' : 'Make reviewer') + (mayAdm ? roleBtn('admin', isAdm, isAdm ? 'Remove admin' : 'Make admin') : '') + '</div>') + '</div>';
  const del = p.may_change ? '<details class="p-card p-danger"><summary>Delete this account</summary><form data-form="accDelete" data-id="' + esc(p.id) + '"><p>Closes it for good and ends their sign-in. This cannot be undone.</p><ul><li><b>Erased:</b> name, email, payout details, answers, profile links, Support messages, email history.</li><li><b>Kept:</b> earnings and payouts, work already handed in, the activity log.</li><li><b>Ended:</b> tasks still waiting are withdrawn, held work goes back to the pool, passports are revoked.</li></ul>' +
    (m.requested_cents ? '<p class="notice urgent">A payout of ' + money(m.requested_cents) + ' is waiting. <a href="#admin/tasks">Pay it or turn it down</a> first.</p>' : '') + (owed ? '<label class="check"><input type="checkbox" name="settled" required> Cupel owes them ' + money(owed) + '. I will settle it outside Cupel.</label>' : '') +
    '<label class="fld">Reason<textarea name="reason" rows="2" minlength="10" maxlength="1000" required></textarea><small>They get this in the email, and the activity log keeps it: leave out names and addresses.</small></label><label class="fld">Type DELETE to confirm<input type="text" name="confirm" required autocomplete="off" pattern="DELETE"></label>' + tellBox + '<p class="err" role="alert"></p><button class="btn sm seal">Delete the account</button></form></details>' : '';
  return '<div class="head"><div><p class="ti-kicker"><a href="#admin/people">People</a></p><h1>' + esc(p.full_name) + '</h1><p>' + accStamp(a.status) + '</p></div></div>' + (S.personNote && S.personNote.id === p.id ? '<div class="notice urgent"><b>Their sign-in still exists:</b> ' + esc(S.personNote.text) + '. Until then, signing in shows them only that the account was closed.</div>' : '') + facts + '<div class="person"><div>' + answers + tasks + expert + acts + '</div><aside>' + state + write + cash + roles + del + '</aside></div>';
}
const said = (r) => (r.emailed ? ' They were told by email.' : r.email_note ? ' No email: ' + r.email_note + '.' : '');
FORMS.accSuspend = async (f, v) => { const r = await api('POST', '/admin/people/' + f.dataset.id + '/suspend', { reason: v.reason, notify: v.notify === 'on' }); await after('Suspended.' + said(r)); };
FORMS.accReactivate = async (f, v) => { const r = await api('POST', '/admin/people/' + f.dataset.id + '/reactivate', { note: v.note, notify: v.notify === 'on' }); await after('Reactivated.' + said(r)); };
FORMS.accDelete = async (f, v) => {
  if (v.confirm !== 'DELETE') throw new Error('Type DELETE to confirm.');
  const r = await api('POST', '/admin/people/' + f.dataset.id + '/delete', { reason: v.reason, confirm: v.confirm, settled: v.settled === 'on', notify: v.notify === 'on' });
  S.personNote = r.signin_removed ? null : { id: f.dataset.id, text: r.signin_note || 'remove the sign-in by hand in Netlify, Identity' };   // stays on the page: the owner may have to act
  await after('Account deleted.' + said(r));
};
FORMS.accSupport = async (f, v) => { await api('POST', '/admin/people/' + f.dataset.id + '/support', { body: v.body }); await after('Sent. They see it under Support.'); };
FORMS.accEmail = async (f, v, intent) => {
  const p = S.person;
  if (intent === 'gmail') { window.open(gmailUrl({ to: p.email, subject: v.subject, body: v.body }), '_blank', 'noopener'); return; }
  const r = await api('POST', '/admin/emails/send', { messages: [{ user_id: f.dataset.id, subject: v.subject, body: v.body }], template: 'custom' });
  if (r.failed) throw new Error('Not sent: ' + (r.errors[0] || 'the email service refused it')); if (!r.sent) throw new Error('Not sent: they unsubscribed from Cupel\'s emails.');
  await after('Email sent.');
};

// ---------- 2.10: screening: the owner's side ----------
const screenAnswers = (list) => '<dl class="sa">' + (list || []).map((x) => '<div><dt>' + esc(x.label) + '</dt><dd>' + (Array.isArray(x.value) ? esc(x.value.join(', ')) : x.kind === 'link' ? '<a href="' + esc(/^https?:\/\//i.test(x.value) ? x.value : '#') + '" target="_blank" rel="noopener noreferrer nofollow">' + esc(x.value) + '</a>' : esc(x.value)) + '</dd></div>').join('') + '</dl>';
const SQ_KIND = [['choice', 'Pick one'], ['multi', 'Pick many'], ['short', 'Short text'], ['long', 'Long text'], ['link', 'A link']];
function questionForm(q) {
  const fixed = q && q.key === 'purpose';
  return '<form data-form="screenQ"' + (q ? ' data-id="' + esc(q.id) + '"' : '') + '><div class="grid"><label class="fld wide">Question<input type="text" name="label" maxlength="300" required value="' + esc(q ? q.label : '') + '"></label><label class="fld wide">Hint under it (optional)<input type="text" name="help" maxlength="400" value="' + esc(q ? q.help : '') + '"></label>' +
    (fixed ? '' : '<label class="fld">Kind of answer<select name="kind">' + SQ_KIND.map(([k, l]) => opt(k, l, q && q.kind === k)).join('') + '</select></label><label class="fld">Who is asked<select name="audience">' + opt('experts', 'People who come to work', !q || q.audience === 'experts') + opt('everyone', 'Everyone', q && q.audience === 'everyone') + '</select></label>') +
    '<label class="fld wide">Choices, one per line' + (fixed ? ' (three, in this order: expert, business, both)' : ' (for "Pick one" and "Pick many")') + '<textarea name="options" rows="4">' + esc(q ? (q.options || []).join('\n') : '') + '</textarea></label></div>' +
    (fixed ? '' : '<label class="check"><input type="checkbox" name="required"' + (!q || q.required ? ' checked' : '') + '> Must be answered</label><label class="check"><input type="checkbox" name="active"' + (!q || q.active ? ' checked' : '') + '> In use</label>') + '<p class="err" role="alert"></p><div class="actions"><button class="btn sm">' + (q ? 'Save the question' : 'Add the question') + '</button>' +
    (q && !fixed ? '<button type="button" class="btn sm quiet" data-act="screenMove" data-id="' + esc(q.id) + '" data-up="1">Move up</button><button type="button" class="btn sm quiet" data-act="screenMove" data-id="' + esc(q.id) + '" data-up="0">Move down</button><button type="button" class="linkish" data-act="screenDrop" data-id="' + esc(q.id) + '" data-confirm="Remove this question? Answers already given are kept.">Remove</button>' : '') + '</div></form>';
}
ADMIN.screening = async () => {
  const x = await api('GET', '/admin/screening'); const fresh = x.answers.filter((a) => !a.read); const old = x.answers.filter((a) => a.read); const P = { work: 'To work', hire: 'To have work done', both: 'Both' };
  const card = (a) => '<div class="slip' + (a.read ? '' : ' st-info') + '" data-answer="' + esc(a.name) + '"><div class="slip-h"><div><h3>' + personLink({ id: a.user_id, name: a.name }) + '</h3><p>' + esc(a.email || '') + ' · ' + esc(P[a.purpose] || '') + ' · ' + fmtTime(a.at) + '</p></div>' + (a.read ? '' : '<button class="btn sm quiet" data-act="screenRead" data-id="' + esc(a.user_id) + '">Mark as read</button>') + '</div>' + (a.read ? '<details><summary>Answers</summary>' + screenAnswers(a.answers) + '</details>' : screenAnswers(a.answers)) + '</div>';
  return '<div class="head"><div><h1>Screening questions</h1><p>New people answer these once, right after their first sign-in. Cupel then opens to them straight away. People who were already here are not asked.</p></div></div>' +
    '<div class="slip ' + (x.on ? 'st-ok' : 'st-wait') + '" data-screening="' + (x.on ? 'on' : 'off') + '"><div class="slip-h"><div><h3>Screening is ' + (x.on ? 'on' : 'off') + '</h3><p>' + (x.on ? 'Asked of everyone who joined after ' + fmtTime(x.from) + '.' + (x.waiting ? ' ' + plural(x.waiting, 'person has', 'people have') + ' not answered yet.' : '') : 'New people go straight in, with no questions.') + '</p></div><button class="btn sm' + (x.on ? ' quiet' : ' seal') + '" data-act="screenOn" data-on="' + (x.on ? '0' : '1') + '">' + (x.on ? 'Switch off' : 'Switch on') + '</button></div></div>' +
    '<h2>New answers</h2>' + (fresh.length ? fresh.map(card).join('') : empty('No new answers.')) + (old.length ? '<details class="slip"><summary><b>Read</b> <span class="muted">(' + old.length + ')</span></summary>' + old.map(card).join('') + '</details>' : '') +
    '<h2>The questions</h2><div class="sq-list">' + x.questions.map((q) => '<details class="sq-row' + (q.active ? '' : ' off') + '" data-q="' + esc(q.id) + '"><summary><span><b>' + esc(q.label) + '</b><span class="muted">' + esc((SQ_KIND.find((k) => k[0] === q.kind) || [0, q.kind])[1]) + ' · ' + (q.audience === 'everyone' ? 'everyone' : 'people who come to work') + (q.required ? '' : ' · optional') + (q.active ? '' : ' · not in use') + '</span></span></summary>' + questionForm(q) + '</details>').join('') + '</div><details class="slip st-info"><summary><b>Add a question</b></summary>' + questionForm(null) + '</details>';
};
ACTS.screenOn = async (d) => { await api('PATCH', '/admin/screening', { on: d.on === '1' }); await after(d.on === '1' ? 'Screening is on for people who join from now.' : 'Screening is off.'); };
ACTS.screenRead = async (d) => { await api('POST', '/admin/screening/answers/' + d.id + '/read'); await after('Marked as read.'); };
ACTS.screenMove = async (d) => { await api('POST', '/admin/screening/questions/' + d.id + '/move', { up: d.up === '1' }); await after('Moved.'); };
ACTS.screenDrop = async (d) => { await api('POST', '/admin/screening/questions/' + d.id + '/remove'); await after('Question removed.'); };
FORMS.screenQ = async (f, v) => {
  const b = { kind: v.kind || 'choice', label: v.label, help: v.help || '', options: lines(v.options), audience: v.audience || 'experts', required: v.required === 'on', active: v.active === 'on' };
  await api(f.dataset.id ? 'PUT' : 'POST', '/admin/screening/questions' + (f.dataset.id ? '/' + f.dataset.id : ''), b); await after(f.dataset.id ? 'Question saved.' : 'Question added.');
};

// ---------- 2.10: the activity log, in plain words ----------
const ACT_AREA = { people: 'Accounts and people', intake: 'Task intake', work: 'Expert work', assessments: 'Assessments and passports', business: 'Business', money: 'Money', messages: 'Chat, Support and email', settings: 'Settings', agents: 'Agents', other: 'Other' };
const ACT_TEXT = {
  'account.join': 'joined Cupel', 'account.suspend': 'suspended {who}', 'account.reactivate': 'reactivated {who}', 'account.delete': 'deleted an account', 'screening.submit': 'answered the screening questions', 'screening.settings': 'changed the screening switch', 'screening.question': 'changed a screening question',
  'role.grant': 'gave {who} the role {role}', 'role.revoke': 'took the role {role} from {who}', 'role.bootstrap_admin': 'became an administrator', 'role.lead_locked': 'became the Lead of Cupel', 'expert.apply': 'sent their expert details',
  'secure.submit': 'submitted {code}', 'secure.withdraw': 'withdrew {code}', 'secure.accept': 'accepted {code}', 'secure.return': 'returned {code} for changes', 'secure.reject': 'rejected {code}', 'secure.in_review': 'put {code} in review', 'secure.reopen': 'put {code} back in review', 'secure.attempts': 'recorded attempts on {code}', 'secure.attempt_removed': 'removed an attempt from {code}', 'secure.validation': 'recorded Cupel\'s own runs of {code}', 'secure.ai_review': 'DeepSeek checked {code}', 'secure.ai_rerun': 'asked DeepSeek to check {code} again', 'secure.settings': 'changed the Secure systems settings', 'secure.needs': 'changed where Cupel needs tasks', 'secure.kit': 'published the starter kit',
  'intake.submit': 'submitted {code}', 'intake.withdraw': 'withdrew {code}', 'intake.accept': 'accepted {code}', 'intake.return': 'returned {code} for changes', 'intake.reject': 'rejected {code}', 'intake.in_review': 'put {code} in review', 'intake.reopen': 'put {code} back in review', 'intake.trials': 'recorded trials on {code}', 'intake.trial_removed': 'removed a trial from {code}', 'intake.bonus': 'a bonus was earned with {code}', 'intake.ai_review': 'DeepSeek checked {code}', 'intake.ai_rerun': 'asked DeepSeek to check {code} again', 'intake.settings': 'changed the Science task settings',
  'idea.submit': 'sent the idea {code}', 'idea.withdraw': 'withdrew the idea {code}', 'idea.go': 'said go to {code}', 'idea.change': 'asked for a change to {code}', 'idea.no': 'said no to {code}', 'idea.settings': 'changed the idea check settings',
  'frontier.submit': 'submitted {code}', 'frontier.withdraw': 'withdrew {code}', 'frontier.accept': 'accepted {code}', 'frontier.return': 'returned {code}', 'frontier.reject': 'rejected {code}', 'frontier.review': '{code} was reviewed', 'frontier.trials': 'recorded trials on {code}',
  'task.claimed': 'claimed a task', 'task.released': 'gave a task back', 'task.taken_back': 'took a task back', 'task.submitted': 'handed in work', 'task.reviewed': 'reviewed handed-in work', 'task.auto_reviewed': 'handed-in work was reviewed', 'task.created': 'wrote a task', 'task.edited': 'edited a task', 'task.claim_expired': 'a held task ran out of time', 'task.terms_accepted': 'accepted the terms for paid work', 'task.payout_requested': 'asked for a payout', 'task.payout_paid': 'paid a payout', 'task.payout_rejected': 'turned down a payout', 'payout.details_saved': 'saved how they want to be paid',
  'assessment.start': 'started an assessment', 'assessment.preflight': 'confirmed the preflight steps', 'assessment.submit': 'handed in an assessment', 'assessment.assign': 'assigned an assessment', 'assessment.decide': 'decided an assessment', 'assessment.remove': 'removed an assessment', 'assessment.held': 'an assessment was held for you', 'review.assign': 'assigned reviewers', 'review.submit': 'submitted a review', 'review.adjudicate': 'settled a disagreement between reviewers', 'passport.issue': 'issued a passport', 'passport.issued_by_starter_tasks': 'earned a passport with starter tasks', 'passport.active': 'reinstated a passport', 'passport.suspended': 'suspended a passport', 'passport.revoked': 'revoked a passport',
  'org.create': 'opened a business account', 'org.member_add': 'added a member to a business', 'business.create': 'opened a business account', 'business.profile': 'changed a business profile', 'business.terms_accepted': 'accepted the business terms', 'project.request': 'asked for a project', 'project.staff': 'added an expert to a project', 'project.unstaff': 'removed an expert from a project', 'quote.propose': 'sent a quote', 'quote.accept': 'accepted a quote', 'quote.decline': 'declined a quote', 'deliverable.submit': 'delivered work', 'work.create': 'started a work request', 'work.submit': 'sent a work request', 'work.quote': 'quoted a work request', 'work.quote_accept': 'accepted a quote', 'work.cancel': 'cancelled work', 'work.appeal': 'filed an appeal',
  'invoice.issue': 'issued an invoice', 'invoice.void': 'voided an invoice', 'payment.verified': 'a payment was verified', 'payment.unmatched': 'a payment arrived without an invoice', 'payment.refunded': 'a payment was refunded', 'payment.claim': 'reported a payment', 'payment.claim_rejected': 'turned down a reported payment', 'payment.admin_confirmed': 'confirmed a payment',
  'chat.pin': 'pinned a chat message', 'chat.unpin': 'unpinned a chat message', 'chat.mute': 'muted {who} in the chat', 'chat.unmute': 'let {who} write in the chat again', 'deliverable.accept': 'accepted a delivery', 'deliverable.changes_requested': 'asked for changes to a delivery', 'frontier.brief_open': 'opened a brief', 'frontier.brief_close': 'closed a brief',
  'chat.edit': 'edited a message', 'chat.remove': 'removed a message', 'chat.settings': 'changed the chat settings', 'support.done': 'marked a Support conversation done', 'support.reopen': 'opened a Support conversation again', 'email.recorded': 'recorded an email', 'email.opt_out': 'unsubscribed from Cupel\'s emails', 'email.auto_nudge': 'changed the automatic nudges',
  'task.replaced_by_global': 'a starter task was replaced by a newer one', 'task.repriced': 'the pay of tasks was updated', 'task.difficulty_required_all': 'paid tasks now need a difficulty test', 'task.difficulty_required': 'a task now needs a difficulty test', 'task.difficulty_started': 'started a difficulty test', 'task.difficulty_done': 'a difficulty test finished', 'task.difficulty_stopped': 'stopped a difficulty test', 'task.difficulty_settled': 'settled a difficulty test', 'task.difficulty_override': 'let a task through without the difficulty test', 'task.ai_test_started': 'tested a task with AI', 'task.starter_set': 'changed the starter tasks', 'task.solution_saved': 'saved a hidden solution', 'task.solution_removed': 'removed a hidden solution', 'task.review_overturned': 'overturned a review', 'task.claim_expire_failed': 'a held task could not be released', 'settings.difficulty_test': 'changed the difficulty test settings', 'assessment.version_archived': 'an older assessment was archived', 'assessment.auto': 'changed automatic grading', 'assessment.overturn': 'overturned an assessment',
  'work.edit': 'edited a work request', 'work.return': 'returned a work request', 'work.decline': 'declined a work request', 'work.revision_requested': 'asked for a revision', 'work.fee': 'changed the business fee', 'frontier.settings': 'changed the frontier task settings', 'frontier.brief_post': 'posted a brief', 'frontier.brief_edit': 'edited a brief', 'frontier.sale': 'recorded a sale', 'frontier.task_edit': 'edited {code}', 'frontier.trial_removed': 'removed a trial from {code}',
  'agent.version_add': 'added an agent version', 'agent.approval': 'approved an agent version', 'agent.incident': 'reported an agent incident', 'agent.security_review': 'reviewed an agent\'s security', 'agent.ownership_verified': 'verified who owns an agent', 'payment.partial_refund': 'a payment was partly refunded', 'payment.refund_unknown': 'a refund arrived for an unknown payment',
  'ai.settings': 'changed the AI settings', 'check.caps': 'changed the Task Check limits', 'task.settings': 'changed the expert work settings', 'agent.register': 'registered an agent', 'agent.emergency_stop': 'stopped an agent', 'agent.run_record': 'recorded an agent run', 'agent.passport_issue': 'issued an agent passport',
};
const ACT_SELF = /^(DeepSeek|a |an |the pay |paid tasks now|handed-in work was|\{code\} was)/;   // the sentence names its own subject
function actSentence(r) {
  const d = r.detail || {}; const t = ACT_TEXT[r.action]; const who = r.subject_id && r.subject_name ? personLink({ id: r.subject_id, name: r.subject_name }) : esc(r.subject_name || 'someone');
  const name = r.actor_id ? personLink({ id: r.actor_id, name: r.actor_name || 'Someone' }) : 'Cupel';
  if (!t) { const [a, ...b] = r.action.split('.'); return (r.actor_id ? '<b>' + name + '</b> ' : '') + esc((a + ': ' + b.join(' ')).replace(/_/g, ' ')) + (d.code ? ' ' + esc(d.code) : ''); }
  const s = t.split(/(\{\w+\})/).map((x) => (x === '{who}' ? '<b>' + who + '</b>' : x === '{role}' ? esc(d.role || '') : x === '{code}' ? '<b>' + esc(d.code || 'a task') + '</b>' : esc(x))).join('');
  return ACT_SELF.test(t) && !r.actor_id ? s.replace(/^./, (c) => c.toUpperCase()) : ACT_SELF.test(t) ? s.replace(/^./, (c) => c.toUpperCase()) + ' (' + name + ')' : '<b>' + name + '</b> ' + s;
}
function actExtra(r) {
  const d = r.detail || {}; const bits = [];
  if (d.title || d.name) bits.push(esc(d.title || d.name)); if (d.version && !/^(secure\.kit)$/.test(r.action)) bits.push('version ' + esc(d.version)); if (d.verdict) bits.push('said ' + esc(d.verdict)); if (d.applied) bits.push('now ' + esc(String(d.applied).replace(/_/g, ' ')));
  for (const k of ['pay_cents', 'amount_cents', 'bonus_cents', 'owed_cents']) if (Number(d[k])) bits.push(money(d[k]) + (k === 'owed_cents' ? ' owed' : ''));
  if (d.subject) bits.push('"' + esc(d.subject) + '"'); if (d.question) bits.push(esc(d.change || '') + ': ' + esc(d.question)); if (typeof d.on === 'boolean') bits.push(d.on ? 'on' : 'off');
  const why = d.reason || d.note; return (bits.length ? '<span>' + bits.join(' · ') + '</span>' : '') + (why ? '<span class="log-why">"' + esc(String(why).slice(0, 400)) + '"</span>' : '');
}
function actList(rows, compact) {
  let day = ''; const out = [];
  for (const r of rows) {
    const d = new Date(r.at).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }); if (d !== day) { day = d; out.push('<li class="log-day">' + esc(d) + '</li>'); }
    const x = actExtra(r);
    out.push('<li class="log-row a-' + esc(r.area) + '" data-action="' + esc(r.action) + '"><time datetime="' + esc(r.at) + '">' + new Date(r.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) + '</time><div><p>' + actSentence(r) + '</p>' + (x ? '<p class="log-x">' + x + '</p>' : '') +
      '</div>' + (compact ? '' : '<details><summary>Record</summary><pre class="ti-pre">' + esc(r.action + '\n' + r.entity + ' ' + (r.entity_id || '') + '\n' + JSON.stringify(r.detail, null, 1)) + '</pre></details>') + '</li>');
  }
  return '<ol class="acts">' + out.join('') + '</ol>';
}
const actQuery = (f, before) => { const p = new URLSearchParams({ limit: '60' }); for (const k of ['person', 'area', 'q']) if (f[k]) p.set(k, f[k]); if (f.from) p.set('from', new Date(f.from + 'T00:00:00').toISOString()); if (f.to) p.set('to', new Date(new Date(f.to + 'T00:00:00').getTime() + 86400000).toISOString()); if (before) p.set('before', before); return '/admin/activity?' + p; };
ADMIN.audit = async (person) => {
  const f = S.actF || (S.actF = {}); if (person !== undefined && person !== '') f.person = person; else if (location.hash === '#admin/audit' && S.actFrom === 'person') f.person = '';
  S.actFrom = person ? 'person' : '';
  const [x, people] = await Promise.all([api('GET', actQuery(f)), api('GET', '/admin/people')]); S.actRows = x.rows;
  return '<div class="head"><div><h1>Activity log</h1><p>Who did what, and when, newest first. Entries cannot be edited or deleted.</p></div></div><form class="act-f" data-form="actFilter"><label class="fld">Words<input type="search" name="q" maxlength="100" value="' + esc(f.q || '') + '" placeholder="SYS-0002, a name, a reason"></label>' +
    '<label class="fld">Person<select name="person">' + opt('', 'Everyone') + people.map((p) => opt(p.id, p.full_name + (p.email ? ' (' + p.email + ')' : ''), p.id === f.person)).join('') + '</select></label><label class="fld">Area<select name="area">' + opt('', 'All areas') + Object.entries(ACT_AREA).map(([k, l]) => opt(k, l, k === f.area)).join('') + '</select></label>' +
    '<label class="fld">From<input type="date" name="from" value="' + esc(f.from || '') + '"></label><label class="fld">To<input type="date" name="to" value="' + esc(f.to || '') + '"></label><div class="actions"><button class="btn sm">Show</button>' + (Object.values(f).some(Boolean) ? '<button type="button" class="linkish" data-act="actClear">Clear</button>' : '') + '</div><p class="err" role="alert"></p></form>' +
    '<div id="actBox">' + (x.rows.length ? actList(x.rows) : empty('Nothing matches.')) + '</div>' + (x.more ? '<div class="actions"><button class="btn" data-act="actMore">Show older</button></div>' : '');
};
FORMS.actFilter = async (f, v) => { S.actF = { q: v.q.trim(), person: v.person, area: v.area, from: v.from, to: v.to }; S.actFrom = ''; if (location.hash !== '#admin/audit') { location.hash = '#admin/audit'; return; } await VIEWS.admin('audit'); };
ACTS.actClear = async () => { S.actF = {}; S.actFrom = ''; if (location.hash !== '#admin/audit') { location.hash = '#admin/audit'; return; } await VIEWS.admin('audit'); };
ACTS.actMore = async (d, b) => {
  const x = await api('GET', actQuery(S.actF || {}, S.actRows[S.actRows.length - 1].id)); S.actRows = S.actRows.concat(x.rows);
  document.getElementById('actBox').innerHTML = actList(S.actRows); if (!x.more) b.parentElement.remove();
};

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
