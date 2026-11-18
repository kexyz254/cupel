/* Shared helpers for the Cupel site and console. */
(function () {
  const CupelKit = {};
  CupelKit.esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ALPHA = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  CupelKit.code4 = () => { let s = ''; const a = new Uint32Array(4); (self.crypto || {}).getRandomValues ? crypto.getRandomValues(a) : a.forEach((_, i) => a[i] = Math.random() * 1e9); a.forEach(n => s += ALPHA[n % ALPHA.length]); return s; };
  CupelKit.uid = p => (p || 'x') + '-' + Date.now().toString(36) + '-' + CupelKit.code4().toLowerCase();
  CupelKit.fnv = str => { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16).padStart(8, '0'); };
  CupelKit.b64uEncode = str => { const bytes = new TextEncoder().encode(str); let bin = ''; bytes.forEach(b => bin += String.fromCharCode(b)); return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  CupelKit.b64uDecode = s => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const bin = atob(s); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); return new TextDecoder().decode(bytes); };
  const BEGIN = '----- BEGIN CUPEL PACKET -----', END = '----- END CUPEL PACKET -----';
  CupelKit.packet = {
    encode(obj, summary) {
      const json = JSON.stringify(obj);
      const body = CupelKit.b64uEncode(json);
      const lines = body.match(/.{1,64}/g) || [];
      return (summary ? summary.trim() + '\n\n' : '') + BEGIN + '\n' + 'check ' + CupelKit.fnv(json) + '\n' + lines.join('\n') + '\n' + END + '\n';
    },
    decode(text) {
      const a = text.indexOf(BEGIN), b = text.indexOf(END);
      if (a < 0 || b < 0 || b < a) throw new Error('No packet found. Paste everything from the BEGIN line to the END line.');
      const inner = text.slice(a + BEGIN.length, b).split(/\r?\n/).map(l => l.trim().replace(/^>+\s*/, '')).filter(Boolean);
      let check = null;
      if (inner[0] && inner[0].startsWith('check ')) check = inner.shift().slice(6).trim();
      const json = CupelKit.b64uDecode(inner.join('').replace(/[^A-Za-z0-9_-]/g, ''));
      const obj = JSON.parse(json);
      obj.__checkOk = check ? CupelKit.fnv(json) === check : null;
      return obj;
    }
  };
  CupelKit.role = id => (window.CUPEL_BANK.roles.find(r => r.id === id) || null);
  CupelKit.weighted = (role, scores) => {
    if (!role || !scores) return null; let w = 0, s = 0;
    role.rubric.forEach(c => { const v = scores[c.id]; if (typeof v === 'number') { w += c.weight; s += c.weight * v; } });
    return w ? s / w : null;
  };
  CupelKit.levelFor = (score, objective, levels) => {
    levels = levels || window.CUPEL_BANK.levels;
    if (score == null) return null;
    if (objective != null && objective < 2) return null;
    const hit = levels.slice().sort((a, b) => b.min - a.min).find(l => score >= l.min);
    return hit || null;
  };
  CupelKit.dateLetter = d => { const y = new Date(d || Date.now()).getUTCFullYear(); return 'abcdefghijklmnopqrstuvwxyz'[((y - 2026) % 26 + 26) % 26]; };
  CupelKit.fmtDate = iso => { if (!iso) return ''; const d = new Date(iso); if (isNaN(d)) return ''; return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); };
  CupelKit.fmtMoney = (n, cur) => { if (n == null || isNaN(n)) return '—'; try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur || 'USD', maximumFractionDigits: 0 }).format(n); } catch (e) { return Math.round(n).toLocaleString() + ' ' + (cur || 'USD'); } };
  CupelKit.pct = n => (n == null || isNaN(n)) ? '—' : Math.round(n * 100) + '%';
  CupelKit.num1 = n => (n == null || isNaN(n)) ? '—' : (Math.round(n * 10) / 10).toFixed(1);

  /* Hallmark strip: small struck marks, like an assay office stamp. */
  const SHAPES = {
    shield: 'M7 6H53V29C53 43 42 51 30 55C18 51 7 43 7 29Z',
    oval: 'M30 6C45 6 55 17 55 30C55 43 45 54 30 54C15 54 5 43 5 30C5 17 15 6 30 6Z',
    oct: 'M20 6H40L54 20V40L40 54H20L6 40V20Z',
    cut: 'M12 8H48L54 14V46L48 52H12L6 46V14Z'
  };
  CupelKit.hallmarks = (marks, size) => {
    size = size || 46;
    return '<span class="hm-strip" role="img" aria-label="' + CupelKit.esc(marks.map(m => m.label || m.text).join(', ')) + '">' + marks.map(m => {
      const p = SHAPES[m.shape] || SHAPES.cut;
      const fs = m.text.length > 3 ? 15 : m.text.length > 2 ? 18 : 22;
      return '<svg class="hm" width="' + size + '" height="' + size + '" viewBox="0 0 60 60" aria-hidden="true">' +
        '<path d="' + p + '" class="hm-o"/><path d="' + p + '" class="hm-i" transform="translate(30 30) scale(.84) translate(-30 -30)"/>' +
        '<text x="30" y="31" text-anchor="middle" dominant-baseline="central" font-size="' + fs + '" class="hm-t">' + CupelKit.esc(m.text) + '</text></svg>';
    }).join('') + '</span>';
  };
  CupelKit.passportMarks = (roleMark, score, reviewers, date) => [
    { shape: 'shield', text: 'C', label: 'Cupel' },
    { shape: 'cut', text: roleMark, label: 'Role ' + roleMark },
    { shape: 'oval', text: CupelKit.num1(score), label: 'Score ' + CupelKit.num1(score) + ' of 4' },
    { shape: 'oct', text: reviewers + 'R', label: reviewers + ' reviewers' },
    { shape: 'shield', text: CupelKit.dateLetter(date), label: 'Date letter for ' + new Date(date || Date.now()).getUTCFullYear() }
  ];

  /* Guilloche: fine-line security pattern drawn on canvas. */
  CupelKit.guilloche = (canvas, opt) => {
    opt = Object.assign({ color: '#2C6E8F', alpha: 0.55, rings: 3 }, opt || {});
    const dpr = Math.min(2, self.devicePixelRatio || 1);
    const w = canvas.clientWidth || canvas.width, h = canvas.clientHeight || canvas.height;
    if (!w || !h) return;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h); if (opt.bg) { ctx.fillStyle = opt.bg; ctx.fillRect(0, 0, w, h); }
    ctx.strokeStyle = opt.color; ctx.globalAlpha = opt.alpha; ctx.lineWidth = 0.6;
    const cx = opt.cx != null ? opt.cx * w : w * 0.82, cy = opt.cy != null ? opt.cy * h : h * 0.5;
    const base = Math.min(w, h) * (opt.scale || 0.42);
    for (let ring = 0; ring < opt.rings; ring++) {
      const R = base * (1 - ring * 0.24), A = base * 0.09, n = 18 + ring * 6;
      for (let k = 0; k < 14; k++) {
        ctx.beginPath();
        for (let i = 0; i <= 720; i++) {
          const t = i / 720 * Math.PI * 2;
          const r = R + A * Math.sin(n * t + k * 0.45) + A * 0.35 * Math.sin((n / 2) * t - k * 0.3);
          const x = cx + r * Math.cos(t), y = cy + r * Math.sin(t);
          i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
        }
        ctx.stroke();
      }
    }
    ctx.globalAlpha = opt.alpha * 0.6;
    for (let k = 0; k < 22; k++) {
      ctx.beginPath();
      for (let i = 0; i <= 900; i++) {
        const x = i / 900 * w;
        const y = h * 0.86 + Math.sin(x / w * Math.PI * 9 + k * 0.28) * h * 0.05 + Math.sin(x / w * Math.PI * 23 - k * 0.2) * h * 0.012;
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  };
  // ---- 2.1: shared by the site and the workspace ----
  // The confirmations every candidate gives before an assessment starts (the database checks the same five ids)
  CupelKit.PREFLIGHT = [
    { id: 'rules_read', text: 'I have read the rules on AI tools, confidentiality and privacy, and I will follow them.' },
    { id: 'own_work', text: 'Everything I submit will be my own work, written for this assessment.' },
    { id: 'no_confidential', text: 'I will not include anything from employer, client or platform work that I must keep confidential.' },
    { id: 'live_call', text: 'I will join a short live call, if asked, to walk through my choices.' },
    { id: 'time_ok', text: 'I have the time this assessment needs, or I will save drafts and finish within 7 days.' }
  ];
  // ---- 2.2: paid tasks. The terms a passport holder accepts before claiming a task (the version is stored with the acceptance) ----
  CupelKit.TASK_TERMS_VERSION = 'tasks-2026-11b';
  CupelKit.TASK_TERMS = [
    ['Who takes on work', 'Holders of an active Cupel passport in the task\'s field: Cupel verifies people before they work. You hold one task at a time. Each task shows its pay and the time allowed; if the time runs out or you release the task, it goes back to the pool for someone else.'],
    ['Your own work', 'Do the work yourself. Documentation and search are fine. If an AI assistant helped with any part, say which part in your note. Work that is copied, mostly generated, or that you could not explain on a short call is not accepted. Never include anything you must keep confidential for an employer or client.'],
    ['How work is reviewed', 'Upload one zip file. Automatic checks run first, then an automatic first look reads your files and gives quick feedback: that first look uses Anthropic\'s AI service, which receives your files for this purpose only. It does not decide anything. Cupel reviews every submission and either accepts it with a score from 1 to 5, asks for changes (you get 72 more hours), or does not accept it, always with written feedback.'],
    ['Pay', 'Accepted work earns the pay shown on the task: calibration tasks pay $1 to $20, client work pays what the task shows. Ask for a payout once your balance reaches the minimum shown in your account; Cupel pays it by PayPal or M-PESA within 7 days and shows you the transaction code. Calibration tasks are limited by a monthly budget, so some months they are fully booked. You work as an independent expert, not an employee, and you handle your own taxes.'],
    ['Client work', 'Some tasks are parts of work a business has paid Cupel for. They pay more and may be confidential: you will not share, publish or reuse the task, its files or your work, and the business is not named to you. You cannot take work for a business you belong to. Cupel may ask you to sign a separate confidentiality agreement before you start.'],
    ['Client work: delivery and revisions', 'When Cupel accepts client work, it is delivered to the business and your pay is held until the business accepts it, or for 7 days at most. The business can ask for up to two revisions, only against the written requirements; Cupel reads each request first and sends it to you only if it is within the requirements. A revision gives you 72 hours. If you do not hand it in on time, the task goes back to the pool for another expert and the held pay is cancelled.'],
    ['Ownership and your record', 'When Cupel pays for accepted work, Cupel owns it and may use it, for example to assess you, to improve assessments, or in work for clients. Work that is not accepted stays yours. Uploaded files are deleted 90 days after the decision. Accepted tasks and their average score show on your passport in that field.'],
    ['Fair use', 'One account per person. Cupel can remove task access for copied work, fake details or several accounts, and can change or stop paid tasks for the future; work already accepted is still paid.'],
  ];
  // Who is signed in to the workspace on this browser, read from the session the workspace keeps (same site).
  // Only the display name and email from the token are read; nothing is sent anywhere.
  CupelKit.session = function () {
    try {
      const s = JSON.parse(localStorage.getItem('cupel.session') || 'null');
      if (!s || !s.access_token || !s.refresh_token) return null;
      const part = s.access_token.split('.')[1]; if (!part) return null;
      const b64 = part.replace(/-/g, '+').replace(/_/g, '/'); const pad = b64 + '==='.slice((b64.length + 3) % 4);
      const c = JSON.parse(decodeURIComponent(Array.prototype.map.call(atob(pad), (ch) => '%' + ('00' + ch.charCodeAt(0).toString(16)).slice(-2)).join('')));
      const name = (c.user_metadata && c.user_metadata.full_name) || (c.email ? String(c.email).split('@')[0] : '');
      return { name: String(name).slice(0, 60), email: c.email || '' };
    } catch (e) { return null; }
  };
  window.CupelKit = CupelKit;
})();
