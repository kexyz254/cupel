// Cupel Task Check (2.7): the public page at /check. Sends one item to /api/check, starts the background check, polls for the report and
// shows it. Everything that comes back is shown as text (never as HTML), because reports quote what people paste.
(function () {
  'use strict';
  const $ = (s, el) => (el || document).querySelector(s);
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const DIMS = [
    ['clarity', 'Clear specification', 'One reading only: inputs, outputs, formats, edge cases and limits are stated.'],
    ['solvability', 'Solvable and correct', 'It can be done as written, and any reference answer or solution is right.'],
    ['grader', 'Grader decides correctly', 'Tests, expected answers or criteria accept right work and reject wrong work.'],
    ['shortcuts', 'No shortcuts', 'No way to pass by hard-coding, reading the tests, gaming the format or leaked answers.'],
    ['rubric', 'Measurable criteria', 'Criteria are observable, distinct and weighted for what matters.'],
    ['difficulty', 'Worth doing', 'Hard enough to teach or measure something; unlikely to be memorised from public sources.'],
    ['environment', 'Reproducible', 'Versions, data, randomness, time and network are pinned or irrelevant.'],
  ];
  const DNAME = Object.fromEntries(DIMS.map((d) => [d[0], d[1]]));
  const VERDICT = { ship: ['Ship it', 'ok', 'Nothing major is wrong.'], fix_first: ['Fix first', 'warn', 'Specific fixes would make it sound.'], rework: ['Rework', 'bad', 'The core idea, answer or grader is broken.'] };
  const RATE = { pass: ['Pass', 'ok'], warn: ['Warning', 'warn'], fail: ['Fail', 'bad'], 'n/a': ['Not applicable', 'na'] };
  const KIND = { coding: 'Coding or RL task', eval: 'Eval question', rubric: 'Rubric', review: 'Output review item', other: 'Other item' };
  const STEPS = ['Reading the item', 'Working the answer through', 'Trying to break the grader', 'Writing the report'];
  let examples = []; let poll = null; let current = null;

  try { $('#logoMark').innerHTML = CupelKit.hallmarks([{ shape: 'shield', text: 'C', label: 'Cupel' }], 32); } catch (e) { /* the logo is decoration */ }
  $('#dimList').innerHTML = DIMS.map(([, t, d]) => '<div class="dim"><b>' + esc(t) + '</b><span>' + esc(d) + '</span></div>').join('');
  // 2.8: the service that reads what is pasted: Claude, or DeepSeek when Cupel switches it on (the page says so before anything is sent)
  const WHO = { claude: ["Claude (Anthropic's API)", 'Claude'], deepseek: ["DeepSeek's API (servers in China), or Claude (Anthropic's API) if DeepSeek is unavailable", 'DeepSeek'] };
  let checkAi = 'claude';
  fetch('/api/config').then((r) => r.json()).then((c) => {
    if (c && c.check_ai === 'deepseek') { checkAi = 'deepseek'; $('#ckWho').textContent = WHO.deepseek[0]; $('#ckWho2').textContent = WHO.deepseek[1]; }
  }).catch(() => { /* the page keeps naming Claude, which is always allowed */ });
  const byWho = (x) => (x && x.provider === 'deepseek' ? 'DeepSeek' : 'Claude');

  async function api(method, path, body) {
    const res = await fetch('/api' + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    let j = {}; try { j = await res.json(); } catch (e) { /* not JSON */ }
    if (!res.ok) { const err = new Error(j.error || 'Something went wrong (' + res.status + '). Try again.'); err.status = res.status; throw err; }
    return j;
  }
  const kick = (id, k) => fetch('/api-bg/task-check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, kick: k }) }).catch(() => { /* the 5-minute sweep starts it anyway */ });

  // ----- examples -----
  api('GET', '/check/examples').then((list) => {
    examples = list;
    $('#exList').innerHTML = list.map((x) => '<button type="button" class="ex" data-ex="' + esc(x.id) + '"><b>' + esc(x.title) + '</b><span>' + esc(x.statement.split('\n')[0].slice(0, 110)) + (x.statement.length > 110 ? '…' : '') + '</span><i>See the report →</i></button>').join('');
    const m = /^#ex=([a-z0-9-]+)$/.exec(location.hash); if (m) openExample(m[1]);
  }).catch(() => { $('#exList').innerHTML = '<p class="muted">Examples could not be loaded. Paste your own item below.</p>'; });
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ex]'); if (b) { e.preventDefault(); openExample(b.dataset.ex); return; }
    const a = e.target.closest('[data-act]'); if (!a) return;
    if (a.dataset.act === 'again') { reset(); $('#ckForm textarea[name=statement]').focus(); }
    if (a.dataset.act === 'copy') copyReport(a);
    if (a.dataset.act === 'link') { const u = location.origin + '/check#r=' + current.id; (navigator.clipboard ? navigator.clipboard.writeText(u) : Promise.reject()).then(() => { a.textContent = 'Link copied (valid 24 hours)'; }, () => { prompt('Copy this link', u); }); }
  });
  async function openExample(id) {
    const x = examples.find((e) => e.id === id); if (!x) return;
    history.replaceState(null, '', '#ex=' + id);
    stopPolling(); showWaiting({ example: x });
    try {
      const r = await api('POST', '/check', { example: id });
      if (!r.cached) kick(r.id, r.kick);
      follow(r.id, { example: x });
    } catch (e) { showError(e.message); }
  }

  // ----- the form -----
  const form = $('#ckForm');
  const total = () => ['statement', 'tests', 'rubric', 'solution', 'notes'].reduce((n, k) => n + form[k].value.length, 0);
  form.addEventListener('input', () => { const n = total(); $('#ckCount').textContent = n.toLocaleString() + ' / 40,000 characters'; $('#ckCount').classList.toggle('over', n > 40000); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); $('#ckErr').hidden = true;
    const st = form.statement.value.trim();
    if (st.length < 30) return fail('Paste the task or question (at least 30 characters).');
    if (total() > 40000) return fail('That is too long for one check: keep it under 40,000 characters in all.');
    if (!form.consent.checked) return fail('Tick the box to confirm you may share this item with the checker.');
    const body = { kind: form.kind.value, statement: st, tests: form.tests.value, rubric: form.rubric.value, solution: form.solution.value, notes: form.notes.value, consent: true, website: form.website.value, ai: checkAi };
    $('#ckGo').disabled = true;
    try {
      const r = await api('POST', '/check', body);
      kick(r.id, r.kick);
      history.replaceState(null, '', '#r=' + r.id);
      showWaiting({ left: r.left }); follow(r.id, {});
    } catch (err) { fail(err.message); } finally { $('#ckGo').disabled = false; }
  });
  function fail(m) { const el = $('#ckErr'); el.textContent = m; el.hidden = false; el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
  function reset() { stopPolling(); $('#ckOut').innerHTML = ''; form.hidden = false; history.replaceState(null, '', location.pathname); }

  // ----- waiting and polling -----
  function stopPolling() { if (poll) clearTimeout(poll); poll = null; }
  function showWaiting(o) {
    form.hidden = true;
    $('#ckOut').innerHTML = '<div class="ck-wait"><div class="spin" aria-hidden="true"></div><div><h2>' + (o.example ? 'Opening the report on “' + esc(o.example.title) + '”' : 'Checking your item') + '</h2>' +
      '<ol class="wsteps">' + STEPS.map((s, i) => '<li data-step="' + i + '">' + esc(s) + '</li>').join('') + '</ol>' +
      '<p class="muted" data-wait>A careful check takes one to three minutes. You can keep this page open; the report appears here.' + (o.left != null ? ' You have ' + o.left + ' free check' + (o.left === 1 ? '' : 's') + ' left today.' : '') + '</p></div></div>';
    $('#ckOut').scrollIntoView({ block: 'start', behavior: 'smooth' });
    let i = 0; const tick = () => { const li = document.querySelectorAll('.ck-wait [data-step]'); li.forEach((el, k) => { el.classList.toggle('on', k === i % li.length); el.classList.toggle('done', k < i % li.length); }); i++; };
    tick(); const t = setInterval(() => { if (!$('.ck-wait')) return clearInterval(t); tick(); }, 9000);
  }
  function follow(id, o) {
    const started = Date.now();
    const go = async () => {
      let r;
      try { r = await api('GET', '/check/' + id); } catch (e) { if (e.status === 404) return showError(e.message); poll = setTimeout(go, 6000); return; }
      if (r.state === 'done' && r.result) return showReport(r, o.example);
      if (r.state === 'failed') return showError('The check could not be finished this time. What you pasted has been deleted; try again in a few minutes.', r.error);
      if (Date.now() - started > 9 * 60_000) return showError('This is taking longer than it should. Leave the page open, or come back to this link within 24 hours: ' + location.origin + '/check#r=' + id);
      const w = $('[data-wait]'); if (w && r.ahead) w.textContent = r.ahead + ' check' + (r.ahead === 1 ? ' is' : 's are') + ' ahead of yours. A careful check takes one to three minutes each.';
      poll = setTimeout(go, 4000);
    };
    go();
  }
  function showError(m, why) { stopPolling(); $('#ckOut').innerHTML = '<div class="ck-msg"><p>' + esc(m) + '</p>' + (why ? '<p class="muted small">Reason: ' + esc(why) + '</p>' : '') + '<button class="btn" type="button" data-act="again">Check an item</button></div>'; }

  // ----- the report -----
  function showReport(r, ex) {
    stopPolling(); current = { id: r.id, result: r.result, kind: r.kind, example: ex || (r.example && examples.find((e) => e.id === r.example)) || null };
    const x = r.result; const v = VERDICT[x.verdict] || VERDICT.fix_first; const c = current.example;
    const counts = { critical: 0, major: 0, minor: 0 }; (x.findings || []).forEach((f) => { counts[f.severity]++; });
    const item = c ? '<details class="item"><summary>The example item</summary>' + [['statement', 'Task'], ['tests', 'Tests or grader'], ['rubric', 'Rubric'], ['solution', 'Reference solution'], ['notes', 'Notes']].filter(([k]) => c[k]).map(([k, t]) => '<h4>' + t + '</h4><pre>' + esc(c[k]) + '</pre>').join('') + '</details>' : '';
    $('#ckOut').innerHTML = '<article class="report">' +
      '<header class="verdict v-' + v[1] + '"><div><p class="eyebrow">' + esc(KIND[r.kind] || 'Item') + (c ? ' · example' : '') + ' · Task Check</p><h2>' + esc(v[0]) + '</h2><p class="headline">' + esc(x.headline) + '</p></div>' +
      '<dl class="tally"><div><dt>Critical</dt><dd>' + counts.critical + '</dd></div><div><dt>Major</dt><dd>' + counts.major + '</dd></div><div><dt>Minor</dt><dd>' + counts.minor + '</dd></div></dl></header>' +
      item + '<p class="summary">' + esc(x.summary) + '</p>' +
      '<h3>Seven checks</h3><ul class="card-dims">' + (x.dimensions || []).map((d) => { const q = RATE[d.rating] || RATE['n/a']; return '<li class="r-' + q[1] + '"><span class="pill">' + q[0] + '</span><b>' + esc(DNAME[d.id] || d.id) + '</b><span>' + esc(d.note) + '</span></li>'; }).join('') + '</ul>' +
      (x.breaker ? '<section class="breaker"><h3>A wrong answer that would still pass</h3><p>' + esc(x.breaker.idea) + '</p>' + (x.breaker.sketch ? '<pre>' + esc(x.breaker.sketch) + '</pre>' : '') + '</section>' : '') +
      ((x.findings || []).length ? '<h3>Findings</h3><ol class="findings">' + x.findings.map((f) => '<li class="s-' + esc(f.severity) + '"><p class="ft"><span class="sev">' + esc(f.severity) + '</span><b>' + esc(f.title) + '</b><span class="dimname">' + esc(DNAME[f.dimension] || '') + '</span></p>' +
        (f.evidence ? '<blockquote>' + esc(f.evidence) + '</blockquote>' : '') + '<p><b>Why it matters.</b> ' + esc(f.why) + '</p><p><b>Fix.</b> ' + esc(f.fix) + '</p></li>').join('') + '</ol>' : '<p class="muted">No findings: nothing worth changing was found.</p>') +
      ((x.questions || []).length ? '<h3>Questions a reviewer would ask you</h3><ul class="qs">' + x.questions.map((q) => '<li>' + esc(q) + '</li>').join('') + '</ul>' : '') +
      '<p class="muted small">Confidence: ' + esc(x.confidence) + '. An automated check by ' + byWho(x) + ': it reasons about the item and does not run code, so treat each finding as a lead to confirm. ' + (c ? '' : 'This report is kept for 24 hours; what you pasted has already been deleted.') + '</p>' +
      '<div class="ck-actions"><button class="btn" type="button" data-act="copy">Copy the report</button>' + (c ? '' : '<button class="btn" type="button" data-act="link">Copy a link to it</button>') + '<button class="btn" type="button" data-act="again">Check ' + (c ? 'your own item' : 'another item') + '</button></div>' +
      '<aside class="cta"><div><h3>Want twenty of these checked by people who run the code?</h3><p>A Cupel task audit: experts run every test, try to break every grader, work every answer through and confirm each finding by hand, with a report in five working days. $750 founding price for the first three clients (then $1,500). If the report gives you nothing to act on, you do not pay.</p></div>' +
      '<div class="cta-b"><a class="btn seal" href="/#pilot" data-offer="A task quality audit">Request an audit</a><a class="btn" href="/app#business">Post work from a business account</a></div></aside>' +
      '</article>';
    $('#ckOut').scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  function copyReport(btn) {
    const x = current.result; const v = VERDICT[x.verdict] || VERDICT.fix_first;
    const md = ['# Task Check: ' + v[0], '', x.headline, '', x.summary, '', '## Seven checks', ...(x.dimensions || []).map((d) => '- ' + (DNAME[d.id] || d.id) + ': ' + ((RATE[d.rating] || RATE['n/a'])[0]) + '. ' + d.note),
      ...(x.breaker ? ['', '## A wrong answer that would still pass', x.breaker.idea, ...(x.breaker.sketch ? ['', '```', x.breaker.sketch, '```'] : [])] : []),
      ...((x.findings || []).length ? ['', '## Findings', ...x.findings.flatMap((f, i) => [(i + 1) + '. [' + f.severity + '] ' + f.title + ' (' + (DNAME[f.dimension] || f.dimension) + ')', f.evidence ? '   > ' + f.evidence : '', '   Why: ' + f.why, '   Fix: ' + f.fix].filter(Boolean))] : []),
      ...((x.questions || []).length ? ['', '## Questions', ...x.questions.map((q) => '- ' + q)] : []),
      '', 'Automated check by ' + byWho(x) + ' via Cupel Task Check (getcupel.com/check). Confidence: ' + x.confidence + '.'].join('\n');
    (navigator.clipboard ? navigator.clipboard.writeText(md) : Promise.reject()).then(() => { btn.textContent = 'Copied as Markdown'; }, () => { prompt('Copy the report', md); });
  }

  // a shared link: /check#r=<id>
  const m = /^#r=([0-9a-f-]{36})$/i.exec(location.hash);
  if (m) { showWaiting({}); follow(m[1], {}); }
})();
