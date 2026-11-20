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
    { id: 'rules_read', text: 'I have read the AI-use policy (getcupel.com/ai-policy) and the rules on confidentiality and privacy, and I will follow them.' },
    { id: 'own_work', text: 'Everything I submit will be my own work, written for this assessment.' },
    { id: 'no_confidential', text: 'I will not include anything from employer, client or platform work that I must keep confidential.' },
    { id: 'live_call', text: 'I will join a short live call, if asked, to walk through my choices.' },
    { id: 'time_ok', text: 'I have the time this assessment needs, or I will save drafts and finish within 7 days.' }
  ];
  // ---- 2.2: paid tasks. The terms a passport holder accepts before claiming a task (the version is stored with the acceptance) ----
  CupelKit.TASK_TERMS_VERSION = 'tasks-2026-11e';
  CupelKit.TASK_TERMS = [
    ['Who takes on work', 'Holders of an active Cupel passport in the task\'s field: Cupel verifies people before they work. You hold one task at a time. Each task shows its pay and the time allowed; if the time runs out or you release the task, it goes back to the pool for someone else.'],
    ['Your work and AI', 'You answer for every part of what you hand in. Free starter tasks are done without AI tools: they count towards a passport, which shows your own skill. On paid calibration tasks, and on client work whose business allows AI help (the task says so), you may use AI tools and agents: you check every part of the result, run any code and tests yourself, put the work in your own words, and name the tools you used when you hand it in. Use only tools that do not train on what you paste. On client work without AI help, use no AI tools and never paste the client\'s material into one. The full rules are in the AI-use policy at getcupel.com/ai-policy. Work that is copied, that repeats a model\'s known wrong answer, that uses an AI tool you did not declare, or that you cannot explain on a short call is not accepted. Never include anything you must keep confidential for an employer or client.'],
    ['How work is reviewed', 'Upload one zip file. Automatic checks run first, then an automatic first look reads your files and gives quick feedback. On client work it runs only if the business has allowed AI checks on its order, it uses Anthropic\'s Claude only, and it never decides anything there: Cupel reviews client work by hand. On free starter tasks and paid calibration tasks the reading decides: an AI model reads your work against every requirement and Cupel\'s hidden solution within a few minutes of hand-in, and accepts it with its score or sends it back with what to fix. That reading is done by Anthropic\'s Claude or by DeepSeek (through their APIs, which receive your files for this purpose only); DeepSeek processes data in China. Before any work is sent back, when the first reading is unsure, or when you explain why a requirement it doubted is met, a second, stronger reading decides. On paid calibration work the other service reads it too, and if the two disagree, Cupel decides by hand. Cupel can overturn an automatic acceptance, with written reasons; on paid work only before the pay is in a payout request, and the pay is then cancelled. Otherwise Cupel reviews each submission and either accepts it with a score from 1 to 5, asks for changes (you get 72 more hours), or does not accept it, always with written feedback.'],
    ['Pay', 'Accepted work earns the pay shown on the task. Paid tasks are priced at $25 to $70 an hour by level (Basic $25, Standard $35, Advanced $50, Expert $70, or a rate Cupel sets within that range), times the estimated hours of work, and the task shows both before you claim it. The pay is fixed when you claim, whether the work takes you more or less time; client work already quoted pays what the task shows. Before your first paid task, save where you want to be paid (a PayPal link or email, or an M-PESA number). Ask for a payout once your balance reaches the minimum shown in your account; Cupel pays it by PayPal or M-PESA within 7 days and shows you the transaction code. Calibration tasks are limited by a monthly budget, so some months they are fully booked. You work as an independent expert, not an employee, and you handle your own taxes.'],
    ['Client work', 'Some tasks are parts of work a business has paid Cupel for. They pay more and may be confidential: you will not share, publish or reuse the task, its files or your work, and the business is not named to you. You cannot take work for a business you belong to. Cupel may ask you to sign a separate confidentiality agreement before you start.'],
    ['Client work: delivery and revisions', 'When Cupel accepts client work, it is delivered to the business and your pay is held until the business accepts it, or for 7 days at most. The business can ask for up to two revisions, only against the written requirements; Cupel reads each request first and sends it to you only if it is within the requirements. A revision gives you 72 hours. If you do not hand it in on time, the task goes back to the pool for another expert and the held pay is cancelled.'],
    ['Ownership and your record', 'When Cupel pays for accepted work, Cupel owns it and may use it, for example to assess you, to improve assessments, or in work for clients. Work that is not accepted stays yours. Uploaded files are deleted 90 days after the decision. Accepted tasks and their average score show on your passport in that field.'],
    ['Fair use', 'One account per person. Cupel can remove task access, or suspend a passport, for copied or AI-generated work, fake details or several accounts (the steps and your right to appeal are in the AI-use policy), and can change or stop paid tasks for the future; work already accepted is still paid.'],
  ];
  // ---- 2.3.1: the terms a business accepts (when opening its account, and again before a quote if they change) ----
  CupelKit.BUSINESS_TERMS_VERSION = 'business-2026-11c';
  CupelKit.BUSINESS_TERMS = [
    ['Who we are', 'Cupel is operated by Peter Ndungu in Nairobi, Kenya (company registration in progress). Cupel delivers expert work to the written requirements of each order, using independent experts who hold a Cupel passport in the field. Your agreement is with Cupel, not with the experts.'],
    ['The written requirements', 'Each order is defined by what you wrote and Cupel accepted in the quote: the problem statement, the numbered requirements, the acceptance criteria and the files to hand in. They are the standard every delivery is checked against, by Cupel before you see it and by you afterwards. Anything new or different is a new order with its own quote.'],
    ['Price and Cupel\'s fee', 'Every quote is a fixed price in US dollars. Each line shows the expert pay and Cupel\'s fee for quality assurance and management, which is 20% of the expert pay unless the quote says otherwise. A quote is valid until the date it shows. Taxes or charges that apply to you or your payment method are yours.'],
    ['Payment first', 'Accepting a quote issues an invoice for the full price. Work starts only when that invoice is paid, by PayPal or card. An invoice unpaid after 30 days may be voided, and the order closes.'],
    ['Delivery and automatic acceptance', 'Each item is delivered to your workspace after it passes Cupel QA, with Cupel\'s QA note and the expert\'s passport code. You have 7 days from delivery to accept it or to ask for a revision. Cupel shows the date on the delivery and reminds you on day 5 and day 6. If you do neither within the 7 days, the item is accepted automatically.'],
    ['Revisions', 'You can ask for up to two revisions per item. A revision request must name the requirement or requirements the work does not meet and say what fails. Cupel reads it first: if it is within the written requirements, the expert revises it (normally within 72 hours) and Cupel QA reviews it again; if it asks for more than the requirements, Cupel explains why and the delivery stands as accepted.'],
    ['Disputes, appeals and arbitration', 'You can appeal Cupel\'s ruling on a revision request, or a final delivery after both revisions, within 7 days, from the delivery in your workspace. Cupel re-reviews the work against the written requirements, where needed with a second verified expert who did not work on it, and decides within 5 working days. If the appeal is upheld, Cupel refunds up to the item\'s full price, or with your agreement has it redone at no charge. If a dispute is still not resolved, both sides will try in good faith to settle it within 14 days; after that it is settled by binding arbitration in Nairobi under the Arbitration Act, 1995 of Kenya, by a sole arbitrator agreed by both sides or, failing agreement, appointed by the Nairobi Centre for International Arbitration, in English. The full process: getcupel.com/disputes.'],
    ['Cancellations and refunds', 'You can cancel an order at no cost until you pay. After payment, Cupel can cancel an item that no expert has started, and you can ask Cupel to; that item\'s price (expert pay and fee) is refunded. Work that has started is refunded only through an upheld appeal. Refunds go back by PayPal within 10 working days and are recorded on the order.'],
    ['Confidentiality and your data', 'Orders are confidential by default: experts confirm confidentiality before they start and never see your business name. Upload only what you are allowed to share, and no personal data without a lawful basis. Delivered files are kept for 90 days after the work is decided, then deleted; the record of the order stays. Cupel checks your work by hand. It uses an AI service (Anthropic\'s Claude, through its API, and no other) to check work on an order only if an owner of your business allows AI checks on that order. Experts do your work without AI tools unless an owner of your business allows AI help on the order; then experts may use AI tools, check and rewrite the work themselves, and every delivery says which tools were used. The rules experts follow are in the AI-use policy at getcupel.com/ai-policy.'],
    ['Ownership', 'Once you have paid and an item is accepted, you own what was delivered for it, and Cupel passes to you the rights it obtains from the expert. Cupel keeps only quality records (scores, dates and decisions), not your content.'],
    ['Acceptable use', 'Do not post work that is unlawful, that would break someone else\'s terms or rights, that is academic cheating, or that asks experts for personal data or credentials. Cupel can decline or stop such work and refund what has not been started.'],
    ['Liability', 'Cupel\'s total liability for an order is limited to the amount you paid for it. Neither side is liable for indirect losses such as lost profits. Nothing here limits liability that the law does not allow to be limited.'],
    ['Changes', 'Cupel may update these terms. The version your business accepted is recorded; a new version applies to quotes you accept after accepting it. Kenyan law governs these terms.'],
  ];
  // ---- 2.3.1: how a business disputes a delivery or appeals a ruling (published at /disputes, linked from every delivery) ----
  CupelKit.DISPUTES = {
    title: 'Disputes and appeals',
    intro: 'Every Cupel order is judged against what you wrote: the numbered requirements and acceptance criteria in the quote. Most problems are fixed by a revision. If they are not, you can appeal, and if that does not settle it, there is arbitration. This page is the whole process.',
    steps: [
      ['1. Ask for a revision (within 7 days of delivery)', 'On the delivery in your workspace, choose "Ask for a revision", tick the requirement or requirements the work does not meet and say what fails and how you checked. Each item has two revision rounds. Cupel replies within one working day.'],
      ['2. Cupel reads the request', 'If the request is within the written requirements, the same expert revises it (normally within 72 hours) and Cupel QA reviews it again before you see it. If it asks for more than the requirements, Cupel gives its ruling in writing and the delivery stands as accepted; new scope is a new order.'],
      ['3. Appeal (within 7 days)', 'You can appeal Cupel\'s ruling, or a final delivery after both revisions, with the Appeal button on the delivery. Say which requirements are not met and why. While an appeal is open, the item is not accepted automatically.'],
      ['4. Re-review and decision (within 5 working days)', 'Cupel re-reviews the work against the written requirements, and where the field needs it asks a second verified expert who did not work on the item to check it. You get a written decision on the order page. Upheld: Cupel refunds up to the item\'s full price (expert pay and fee), or with your agreement has it redone at no charge. Not upheld: the decision explains why, and the item is accepted.'],
      ['5. If it is still not resolved', 'Write to Cupel from the order page within 14 days of the decision; both sides will try in good faith to settle it within 14 days. After that, the dispute is settled by binding arbitration in Nairobi under the Arbitration Act, 1995 of Kenya, by a sole arbitrator agreed by both sides or, failing agreement, appointed by the Nairobi Centre for International Arbitration, in English.'],
    ],
    facts: [
      ['Time limits', 'Revision or acceptance: 7 days from delivery (reminders on day 5 and day 6). Appeal: 7 days from Cupel\'s ruling or the final delivery. Decision on an appeal: 5 working days. Refunds: by PayPal within 10 working days.'],
      ['What is judged', 'Only the written requirements and acceptance criteria in the quote. Taste, new ideas or changed plans are new orders.'],
      ['Refunds', 'Refunds are recorded on the order with the PayPal reference, so your team can see them. Cupel checks its refund records against PayPal every week.'],
      ['Experts', 'Experts are independent passport holders. They never see your business name on confidential work, and you see their passport code, never their name. A dispute is between your business and Cupel.'],
    ],
  };
  // ---- 2.5.2: the AI-use policy (published at /ai-policy; linked from the preflight, the expert terms, the hand-in and the business terms) ----
  CupelKit.AI_POLICY = {
    version: '2026-11b',
    title: 'AI-use policy',
    lede: 'Cupel experts answer for every line they hand in. Assessments and free starter tasks are done without AI, because they are how a passport proves the holder\'s own skill. On paid calibration tasks, and on client work whose business allows it, experts may use AI tools and agents, as long as they check the work, run it, put it in their own words and say what they used.',
    rule: [
      'Assessments and free starter tasks: your own work only. No text, code, answers, ratings or reviews produced by ChatGPT, Claude, Gemini, Copilot, DeepSeek or any other AI model. A passport has to show what you can do yourself, so it is hard-earned.',
      'Paid calibration tasks: AI tools and agents are allowed. You check every part of the result, run any code and tests yourself, rewrite in your own words whatever people will read, and name the tools you used when you hand the work in.',
      'Client work: the same as calibration work, but only when the business has allowed AI help on its order (the task says so). Without it, use no AI tools, and never paste the client\'s material into one.',
      'When you use AI, use tools or settings that do not train on what you paste. You answer for the result: work that repeats a model\'s known wrong answer, that you cannot explain on a short call, or that uses an AI tool you did not declare is not accepted.',
    ],
    why: [
      ['A passport means the person can do the work', 'Assessments and starter tasks are AI-free so that buyers can rely on a passport. It proves the holder\'s own judgment, not a model\'s.'],
      ['Buyers decide about AI on their own work', 'Some buyers train models and cannot have model output in their data; others want the work done fast with every tool available. Each business chooses on each order, and every delivery says which tools were used.'],
      ['Judgment is what is paid for', 'Tasks are built so that a frontier model alone does not solve them. AI can speed up the routine parts; the expert\'s checking, testing and judgment are what earn the pay.'],
    ],
    toolsHead: ['Tool or activity', 'Assessments and starter tasks', 'Paid calibration, and client work with AI help', 'Notes'],
    tools: [
      ['Search engines, documentation, papers, textbooks, standards', 'Yes', 'Yes', 'Check the original source; do not copy wording.'],
      ['Compilers, interpreters, test runners, debuggers, linters, solvers, calculators, spreadsheets', 'Yes', 'Yes', 'Run the code you hand in yourself.'],
      ['Spelling and grammar underlines in your editor or phone', 'Yes', 'Yes', ''],
      ['AI chatbots and assistants (ChatGPT, Claude, Gemini, Copilot, Grok, DeepSeek and others)', 'No', 'Yes, declared', 'Check every part of the answer and put it in your own words.'],
      ['AI coding assistants, autocomplete and agents (GitHub Copilot, Cursor, Claude Code, Codex and others)', 'No', 'Yes, declared', 'Read and test every line before you hand it in.'],
      ['AI rewriting and paraphrasing tools', 'No', 'Yes, declared', 'The ideas and the checking must be yours.'],
      ['Open-weight models run on your own computer', 'No', 'Yes, declared', ''],
      ['Pasting a client\'s material into an AI tool', 'No', 'Only with AI help on the order', 'Only into tools or settings that do not train on it.'],
      ['Handing in AI output you have not checked, or not declaring a tool', 'No', 'No', 'This is the line that costs the work and its pay.'],
    ],
    toolsNote: 'At hand-in you say whether you used AI tools and name them. If you are unsure about a tool, ask Cupel before you use it.',
    checks: [
      ['Tasks are built for AI to fail', 'Before a starter or paid calibration task goes live, Cupel runs it against a frontier model ("Test with AI"). A task the model already solves is rewritten or withdrawn, so AI help alone does not pass it.'],
      ['Hidden reference solutions', 'Each task has a solution, with the common wrong answers models give, that only Cupel\'s owner and assigned reviewers can see. Work is graded against it, and a model\'s known wrong answer is easy to spot.'],
      ['Traps in assessments', 'Assessments plant real defects alongside sound items that look wrong. Flagging a sound item counts against you, which catches the over-eager flagging typical of AI tools.'],
      ['Graded against a hidden key, by two AI services, audited by people', 'An AI model grades every assessment against the rubric, a hidden answer key and model answers, with a second, independent grading for close calls and a second opinion from another AI service. When they disagree, Cupel decides by hand. Cupel\'s owner audits every decision and can overturn it. Cupel reviews all client work by hand.'],
      ['A short call on your own work', 'A reviewer can ask you to explain your choices on a live call. People who did not do the work, or did not check what a tool wrote, cannot defend it.'],
      ['Automatic phrase flags', 'The checks before you submit flag wording typical of AI assistants, such as "as an AI language model". The flag is a prompt to look closer, never proof.'],
    ],
    notDo: 'Cupel never treats an AI-text detector score or a phrase flag as evidence on its own. Those detectors are unreliable, and published research (Liang et al., 2023) found they wrongly flag non-native English writers far more often. Many of Cupel\'s best experts are non-native English writers.',
    consequences: [
      ['A flag or doubt, and you explain your work on a call', 'No penalty; the review goes on as normal.'],
      ['AI used on an assessment or starter task, or an AI tool used but not declared: you cannot explain the work, it repeats a model\'s known wrong answer, or you admit it', 'The work is not accepted and earns no pay; you get a written warning.'],
      ['A second time, or a clear case on client work', 'Your passport in that field is suspended; unpaid pay for the affected work is cancelled; Cupel replaces the work for the client.'],
      ['Client material pasted into an AI tool on work without AI help', 'Your passport is suspended at once and the case is treated as a confidentiality breach.'],
    ],
    paid: 'Pay already sent to you is not taken back.',
    appeals: 'Reply to the decision within 7 days. Cupel\'s owner reviews it with a second reviewer who was not involved, and decides within 5 working days.',
    cupel: [
      ['Evaluation only', 'Cupel uses AI services through their APIs to read submitted work against a task\'s requirements, to grade assessments against their answer keys, and to try tasks before they go live. Nothing a model writes is delivered to a business as Cupel\'s own work.'],
      ['Two services, and where your data goes', 'Cupel uses Anthropic\'s Claude, and DeepSeek next to it for expert work only: starter tasks, paid calibration tasks, assessments and frontier task bundles (DeepSeek processes data in China). DeepSeek steps in when Claude cannot be reached, gives cheaper first readings, and gives a second opinion on paid work and assessments. For a frontier bundle it reviews only what the agent sees (instruction.md, task.toml, README.md and environment/), never the hidden tests, the solution or the authoring evidence. A business\'s work is never sent to DeepSeek.'],
      ['Testing Cupel\'s own tasks against the strongest models', 'Before a frontier-level starter or calibration task opens, Claude (Anthropic) and GPT (OpenAI) attempt it as agents to measure how hard it is. They receive the task statement and its starter files, never the hidden solution and never anyone\'s submitted work; only Claude grades their attempts against the solution. A business\'s work is never part of this test.'],
      ['Client work stays out of AI unless the business agrees', 'Automatic checks on a business\'s work run only when an owner of the business allows AI checks on that order, and only with Claude. Without it, Cupel checks the work by hand.'],
      ['A record behind every delivery', 'Each delivery records the expert\'s passport code, the task and its version, the dates, the automatic check results, the reviewer\'s decision and the expert\'s declaration of the tools they used. A business can ask for this record for any item it bought.'],
      ['Real controls', 'Cupel can stop a delivery when the rule is broken: the work is replaced at no cost to the business, under the business terms and the disputes process.'],
      ['The free Task Check', 'At getcupel.com/check anyone can have one task, evaluation question or rubric checked automatically by an AI model; the page names the service before anything is sent. It is labelled as an automated check, it is not a Cupel audit, and what is pasted is deleted when the check is done; the report is deleted after 24 hours.'],
    ],
  };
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
