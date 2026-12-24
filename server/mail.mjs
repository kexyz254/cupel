// Cupel 2.8: email that Cupel sends itself (nudges and the Email desk), through Resend (resend.com), from a getcupel.com address.
// On only when RESEND_API_KEY is set in the site's environment; until then the Email desk opens Gmail drafts as before.
// Sign-in and account emails are not sent from here (Netlify Identity sends those).
import { createHmac, timingSafeEqual } from 'node:crypto';

export function makeMailer({ apiKey, from, replyTo, fetchImpl = (...a) => fetch(...a), timeoutMs = 15_000 } = {}) {
  const sender = String(from || 'Cupel <hello@getcupel.com>');
  return {
    configured: Boolean(apiKey),
    from: sender,
    replyTo: replyTo || null,
    // one email to one person. Returns the provider's id; throws with a short reason when it is not accepted.
    async send({ to, subject, text, listUnsubscribe }) {
      if (!apiKey) throw new Error('email sending is not configured');
      const body = { from: sender, to: [to], subject, text, ...(replyTo ? { reply_to: replyTo } : {}),
        ...(listUnsubscribe ? { headers: { 'List-Unsubscribe': '<' + listUnsubscribe + '>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } : {}) };
      const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs);
      let res;
      try {
        res = await fetchImpl('https://api.resend.com/emails', { method: 'POST', signal: ctl.signal,
          headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      } catch (e) { throw new Error(e && e.name === 'AbortError' ? 'the email service took too long' : 'the email service could not be reached'); }
      finally { clearTimeout(timer); }
      let j = {}; try { j = await res.json(); } catch { /* not JSON */ }
      if (!res.ok) throw new Error('the email service answered ' + res.status + (j && j.message ? ': ' + String(j.message).slice(0, 160) : ''));
      return { id: j && j.id ? String(j.id) : null };
    },
  };
}

// the signed part of a person's unsubscribe link: only Cupel can make it, and it works only for that person
export const unsubscribeToken = (secret, userId) => createHmac('sha256', String(secret)).update('unsubscribe:' + String(userId).toLowerCase()).digest('hex').slice(0, 32);
export function unsubscribeOk(secret, userId, token) {
  if (typeof token !== 'string' || !/^[0-9a-f]{32}$/.test(token)) return false;
  const want = Buffer.from(unsubscribeToken(secret, userId)); const got = Buffer.from(token);
  return want.length === got.length && timingSafeEqual(want, got);
}

// the roles a background points to first (the same order as the welcome guide in the workspace)
export const BEST_FIT = { software: 'code-tasks', data: 'data-analysis', finance: 'finance-reasoning', law: 'contract-analysis', health: 'research-methods',
  science: 'sci-tasks', teaching: 'edu-items', security: 'security-review', research: 'fact-check', ai: 'eval-items', general: 'gen-trainer' };
export const FIELD_NAMES = { software: 'software engineering', data: 'data, analytics or statistics', finance: 'finance, accounting or economics', law: 'law, contracts or compliance',
  health: 'medicine, health or life sciences', science: 'physics, chemistry, maths or engineering', teaching: 'teaching or exams', security: 'cybersecurity or IT',
  research: 'research, journalism or libraries', ai: 'AI or machine learning', general: 'writing, editing, or no specialist field' };

// the automatic "next step" email: the first one a day after signing up, the reminder three days later
export function nudgeEmail({ person, template, round, site, signature, unsubscribeUrl }) {
  const first = String(person.full_name || '').trim().split(/\s+/)[0] || 'there';
  const app = site + '/app';
  const hours = template && template.minutes ? Math.round(Number(template.minutes) / 6) / 10 : null;
  const next = template
    ? 'You told us you know ' + FIELD_NAMES[person.background] + ' best, so your best fit is the ' + template.title + ' assessment' + (hours ? ': about ' + hours + ' hours of work' : '') +
      ', with up to 7 days to hand it in. Your result usually arrives within the hour.\n\nStart it here: ' + app + '#start/' + encodeURIComponent(template.code)
    : 'To get started, pick what you know best and Cupel suggests the assessment that fits you: ' + app + '#overview';
  const subject = round > 1 ? 'Still interested in paid expert work on Cupel?' : 'Your next step on Cupel';
  const lead = round > 1
    ? 'Hi ' + first + ',\n\nA few days ago you joined Cupel but have not started yet. It takes one assessment to earn a passport, and the passport opens paid tasks in your field.'
    : 'Hi ' + first + ',\n\nThanks for joining Cupel.';
  const text = [lead, next,
    'Prefer to start small? Some fields also have free starter tasks, and three accepted earn the same passport: ' + app + '#tasks',
    'A passport opens paid tasks in your field at $25 to $70 an hour, each showing its pay before you claim it.',
    'Any questions, just reply to this email.',
    signature,
    '--\nYou get this because you signed up at getcupel.com. Unsubscribe from these emails: ' + unsubscribeUrl].join('\n\n');
  return { subject, text };
}

// what the Email desk sends: the administrator's own text for each person, with the unsubscribe line added
export const withFooter = (text, unsubscribeUrl) => String(text).trimEnd() + '\n\n--\nYou get this because you have an account at getcupel.com. Unsubscribe from these emails: ' + unsubscribeUrl;

// 2.10: what a person is told when the owner changes their account
export function accountEmail(kind, { name, reason = '', note = '', site, signature }) {
  const first = String(name || '').trim().split(/\s+/)[0] || 'there'; const hi = 'Hi ' + first + ','; const sign = signature || 'Peter\nCupel';
  if (kind === 'suspended') return { subject: 'Your Cupel account is suspended', text: [hi, 'Your Cupel account is suspended for now. The reason:', reason,
    'You can still sign in and write to us under Support: ' + site + '/app#support. If you think this is a mistake, tell us there.', sign].join('\n\n') };
  if (kind === 'reactivated') return { subject: 'Your Cupel account is open again', text: [hi, 'Your Cupel account is open again, and everything on it is as you left it.', ...(note ? [note] : []), 'Sign in here: ' + site + '/app', sign].join('\n\n') };
  return { subject: 'Your Cupel account was closed', text: [hi, 'Your Cupel account was closed and your personal details on it were erased. The reason:', reason,
    'Cupel keeps its payment records, work already handed in, and its activity log. Any questions, just reply to this email.', sign].join('\n\n') };
}
