// Automated checks on assessment submissions (Cupel 2.1).
// Two kinds of output:
//   generalChecks(): run on every submission and on a candidate's "Run checks" request. They need only the public brief.
//     hard  -> the submission is refused until fixed (empty parts, required links missing, links that are not https)
//     flags -> shown to reviewers and to the candidate; they never block
//     info  -> neutral facts (word counts, time spent, numbered findings)
//   keyHint(): needs the private answer key, so it runs only on the server after submission and is stored where only
//     administrators and the assigned reviewers can read it. It suggests a band for the objective criterion. It is a
//     hint for reviewers, never a score.
// Everything here is plain functions on strings so it can be tested without a database.

const words = (s) => (String(s || '').match(/[\p{L}\p{N}][\p{L}\p{N}'’.,%/-]*/gu) || []).length;
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

const AI_PHRASES = ['as an ai', 'as a language model', 'as an ai language model', 'i hope this helps', 'certainly! here', 'i cannot browse',
  'regenerate response', 'i don\'t have personal opinions', 'my knowledge cutoff', 'feel free to ask if you have any other questions'];

function isPrivateHost(host) {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h === '::1') return true;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h); if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

// labels (a) to (h) that a prompt asks the candidate to cover, e.g. "Give: (a) the prompt; (b) ..."
export function promptSections(prompt) {
  const out = []; const re = /\(([a-h])\)/g; let m;
  while ((m = re.exec(String(prompt || '')))) if (!out.includes(m[1])) out.push(m[1]);
  return out.length >= 3 && out[0] === 'a' ? out : [];
}
function hasSection(answer, label) {
  const re = new RegExp('(^|\\n|\\s)[\\(\\[]?' + label + '[\\)\\].:]|(^|\\n)\\s*(?:#+\\s*)?(?:\\*\\*)?\\s*(?:part\\s*)?' + label + '\\s*[\\)\\].:-]', 'i');
  return re.test(String(answer || ''));
}
function numberedItems(answer) {
  const numbered = (String(answer || '').match(/(^|\n)\s*(?:[-*]\s*)?(?:\(?\d{1,2}[).:]|\d{1,2}\s*-\s)/g) || []).length;
  return Math.max(numbered, Object.keys(segments(answer)).length); // "Response A:", "Q3.", "(b)" count as labels too
}

export function generalChecks({ brief, answers = {}, links = [], startedAt = null, submittedAt = null, minutes = null }) {
  const parts = (brief && brief.parts) || [];
  const hard = []; const flags = []; const info = [];
  let total = 0;
  for (const p of parts) {
    const a = String(answers[p.id] || ''); const w = words(a); total += w;
    const label = p.title ? p.title.replace(/\..*$/, '') : p.id;
    info.push({ id: 'words', part: p.id, message: label + ': ' + w + ' words.' });
    if (w < 30) hard.push({ id: 'empty_part', part: p.id, message: label + ' has ' + (w ? 'only ' + w + ' words' : 'no answer') + '. Every part needs a real answer before you submit.' });
    else if (p.minutes && w < p.minutes * 2) flags.push({ id: 'short_part', part: p.id, message: label + ' is short for a ' + p.minutes + '-minute part (' + w + ' words). Reviewers will check whether anything is missing.' });
    if (p.material && w >= 30) {
      const mat = String(p.material).split('\n').map((l) => norm(l)).filter((l) => l.length >= 25);
      const ans = norm(a); const copied = mat.filter((l) => ans.includes(l)).length;
      if (mat.length && copied >= 5 && copied / mat.length >= 0.4) flags.push({ id: 'pasted_material', part: p.id, message: label + ' repeats ' + copied + ' of the ' + mat.length + ' lines of the material word for word. Quote only what you need.' });
    }
    const secs = promptSections(p.prompt);
    if (secs.length && w >= 30) {
      const missing = secs.filter((s) => !hasSection(a, s));
      if (missing.length) flags.push({ id: 'sections_missing', part: p.id, message: label + ' asks for (' + secs.join('), (') + '); no clearly labelled ' + missing.map((s) => '(' + s + ')').join(', ') + ' found.' });
    }
    if (/number your findings|label your notes/i.test(p.prompt || '') && w >= 30) {
      const n = numberedItems(a);
      info.push({ id: 'numbered', part: p.id, message: label + ': ' + n + ' numbered or labelled items.' });
      if (n < 3) flags.push({ id: 'unnumbered', part: p.id, message: label + ' asks for numbered or labelled notes; reviewers find it hard to match unlabelled prose to the items.' });
    }
    const low = a.toLowerCase(); const hit = AI_PHRASES.filter((x) => low.includes(x));
    if (hit.length) flags.push({ id: 'ai_phrasing', part: p.id, message: label + ' contains phrasing typical of AI assistants ("' + hit[0] + '"). The rules ask for your own writing.' });
  }
  const linksRequired = parts.some((p) => p.linksRequired);
  const bad = []; const priv = [];
  for (const l of links) {
    let u = null; try { u = new URL(l); } catch { /* not a URL */ }
    if (!u || u.protocol !== 'https:') bad.push(l); else if (isPrivateHost(u.hostname)) priv.push(l);
  }
  if (bad.length) hard.push({ id: 'bad_links', message: 'Links must be full https:// addresses: ' + bad.slice(0, 3).join(', ') + (bad.length > 3 ? ' and ' + (bad.length - 3) + ' more' : '') + '.' });
  if (priv.length) flags.push({ id: 'private_links', message: 'Some links point to private or local addresses reviewers cannot open: ' + priv.slice(0, 3).join(', ') + '.' });
  if (linksRequired && !links.length) hard.push({ id: 'links_required', message: 'This assessment needs a link to your files (a repository or gist).' });
  if (new Set(links.map((l) => l.toLowerCase())).size < links.length) flags.push({ id: 'duplicate_links', message: 'The same link appears more than once.' });
  if (startedAt) {
    const end = submittedAt ? new Date(submittedAt) : new Date();
    const mins = Math.max(0, Math.round((end - new Date(startedAt)) / 60000));
    info.push({ id: 'elapsed', message: 'Time from start: ' + (mins < 120 ? mins + ' minutes' : Math.round(mins / 60) + ' hours') + '.' });
    if (minutes && mins < minutes * 0.25) flags.push({ id: 'very_fast', message: 'Submitted ' + mins + ' minutes after starting, against about ' + minutes + ' minutes expected.' });
  }
  info.push({ id: 'total_words', message: 'Total: ' + total + ' words.' });
  return { hard, flags, info, ok: hard.length === 0 };
}

// Split a free-text answer into the items a candidate labelled ("Q5", "Claim 2", "(b)", "Response C", "Case 3", "4.")
export function segments(answer) {
  const text = String(answer || ''); const marks = [];
  const re = /(^|\n)[ \t]*(?:[-*>#]+[ \t]*)?(?:\*\*)?[ \t]*(?:(?:q|question|item|claim|case|answer|response|statement|finding)[ \t]*)?[(\[]?([0-9]{1,2}|[a-h])[)\]]?[ \t]*(?:\*\*)?[ \t]*(?:[).:–—-]|\s(?=[A-Z(]))/gi;
  let m;
  while ((m = re.exec(text))) marks.push({ label: m[2].toLowerCase(), at: m.index + m[1].length });
  const out = {};
  marks.forEach((mk, i) => { const seg = text.slice(mk.at, i + 1 < marks.length ? marks[i + 1].at : text.length); out[mk.label] = (out[mk.label] || '') + '\n' + seg; });
  return out;
}

export function keyHint({ rubric, key, answers }) {
  const defects = (key && key.defects) || [];
  const obj = (rubric || []).find((c) => c.objective && Array.isArray(c.bands));
  if (!defects.length || !obj) return null;
  const segByPart = {}; const found = []; const detail = [];
  for (const d of defects) {
    const part = d.part || obj.part || 'p1';
    const text = String((answers || {})[part] || '');
    if (!segByPart[part]) segByPart[part] = segments(text);
    const ref = d.ref ? String(d.ref).toLowerCase() : null;
    const scope = ref && segByPart[part][ref] ? segByPart[part][ref] : text;
    const groups = Array.isArray(d.terms) ? d.terms : [];
    let ok = false; let matched = [];
    if (groups.length && scope) {
      matched = groups.map((g) => { try { const m = new RegExp(g, 'i').exec(scope); return m ? m[0] : null; } catch { return null; } });
      ok = matched.every(Boolean);
    }
    if (ok) found.push(d.id);
    detail.push({ id: d.id, ref: d.ref || null, located: Boolean(ref && segByPart[part][ref]), found: ok, evidence: ok ? matched : [] });
  }
  const n = found.length; let band = 0;
  obj.bands.forEach((t, i) => { if (n >= t) band = i + 1; });
  return { criterion: obj.id, criterion_name: obj.name, found: n, of: defects.length, suggested: band, detail,
    note: 'Keyword hint from the answer key: it suggests, the reviewer decides. Check each matched item before relying on it.' };
}
