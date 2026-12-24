// Cupel API. One router behind /api/*, run as a Netlify Function.
// Who the caller is comes only from a Netlify Identity token that Netlify has already verified (clientContext.user).
// What the caller may do is decided in the database (row-level security and checked functions), never here.
// This layer validates input shapes, shapes responses, and talks to PayPal from the server.

import { readCapture, toCents } from './paypal.mjs';
import { generalChecks, keyHint } from './checks.mjs';
import { taskChecks, textForReview, MAX_ZIP_BYTES } from './tasks.mjs';
import { createHash } from 'node:crypto';
import { CHECK_VERSION, CHECK_KINDS, PROVIDER_NAMES } from './ai.mjs';
import { unsubscribeToken, unsubscribeOk, nudgeEmail, withFooter, BEST_FIT } from './mail.mjs';
import { CHECK_EXAMPLES } from './check-examples.mjs';
import { DOMAINS as FRONTIER_DOMAINS, costCents } from './frontier.mjs';
import { keyHits, outcomeOf as attemptOutcome } from './difficulty.mjs';
import { bundleChecks, MAX_BUNDLE_BYTES } from './bundle.mjs';
import { intakeChecks, intakeFile, normModel, MAX_INTAKE_BYTES, DEFAULT_RULE as INTAKE_RULE } from './intake.mjs';
import { accountRoutes, runIdeas } from './accounts.mjs';
import { secureChecks, secureFile, readKit, KitError, MAX_SECURE_BYTES, choicesMatch, nameMatches, PROPERTIES, FIELDS } from './secure.mjs';

// jsonb parameters are always sent as JSON text: node-postgres would turn a JS array into a Postgres array literal
const J = (x) => JSON.stringify(x);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BODY = 200_000;
// 2.7.1: the eleven areas the sign-up form and the role finder offer (app/portal.js BACKGROUNDS, profiles_background_check)
export const BACKGROUND_KEYS = ['software', 'data', 'finance', 'law', 'health', 'science', 'teaching', 'security', 'research', 'ai', 'general'];

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; this.expose = true; }
}
const bad = (m) => new HttpError(400, m);

// ---------- input validation ----------
export const v = {
  uuid(x, name) { if (typeof x !== 'string' || !UUID.test(x)) throw bad(`${name} must be an id`); return x.toLowerCase(); },
  str(x, name, min = 1, max = 2000) {
    if (typeof x !== 'string') throw bad(`${name} is required`);
    const s = x.trim(); if (s.length < min || s.length > max) throw bad(`${name} must be ${min} to ${max} characters`); return s;
  },
  optStr(x, name, max = 2000) { return x === undefined || x === null || x === '' ? null : v.str(x, name, 1, max); },
  int(x, name, min, max) { const n = typeof x === 'string' && x.trim() !== '' ? Number(x) : x; if (!Number.isInteger(n) || n < min || n > max) throw bad(`${name} must be a whole number from ${min} to ${max}`); return n; },
  optInt(x, name, min, max) { return x === undefined || x === null || x === '' ? null : v.int(x, name, min, max); },
  bool(x, name) { if (typeof x !== 'boolean') throw bad(`${name} must be true or false`); return x; },
  obj(x, name, maxBytes = 100_000) {
    if (!x || typeof x !== 'object' || Array.isArray(x)) throw bad(`${name} must be an object`);
    if (JSON.stringify(x).length > maxBytes) throw bad(`${name} is too large`); return x;
  },
  any(x, name, maxBytes = 100_000) { if (x === undefined) throw bad(`${name} is required`); if (JSON.stringify(x).length > maxBytes) throw bad(`${name} is too large`); return x; },
  strArr(x, name, maxItems = 20, maxLen = 500) {
    if (x === undefined || x === null) return [];
    if (!Array.isArray(x) || x.length > maxItems || x.some((s) => typeof s !== 'string' || s.length > maxLen)) throw bad(`${name} must be a list of up to ${maxItems} short texts`);
    return x.map((s) => s.trim()).filter(Boolean);
  },
  oneOf(x, name, list) { if (!list.includes(x)) throw bad(`${name} must be one of: ${list.join(', ')}`); return x; },
  date(x, name) { if (typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x) || Number.isNaN(Date.parse(x))) throw bad(`${name} must be a date (YYYY-MM-DD)`); return x; },
  optTimestamp(x, name) { if (x === undefined || x === null || x === '') return null; if (typeof x !== 'string' || Number.isNaN(Date.parse(x))) throw bad(`${name} must be a date and time`); return new Date(x).toISOString(); },
  passport(x) { if (typeof x !== 'string' || !/^CPA?-[A-Z0-9]{10}$/.test(x.trim().toUpperCase())) throw bad('a passport code looks like CP-XXXXXXXXXX or CPA-XXXXXXXXXX'); return x.trim().toUpperCase(); },
  invoice(x) { if (typeof x !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]{2,39}$/.test(x)) throw bad('an invoice number uses letters, digits and dashes (3 to 40)'); return x; },
  cents(x, name) { return v.int(x, name, 100, 100_000_000); },
  currency(x) { const c = x === undefined || x === null ? 'USD' : x; if (typeof c !== 'string' || !/^[A-Z]{3}$/.test(c)) throw bad('currency must be a three-letter code such as USD'); return c; },
  https(x, name) { const s = v.optStr(x, name, 500); if (s && !/^https:\/\/[^\s]+$/.test(s)) throw bad(`${name} must start with https://`); return s; },
};

// ---------- the API ----------
export function createApi({ db, paypal, ai = null, mailer = null, frontier = null, difficulty = null, intakeReviewer = null, secureReviewer = null, ideaReviewer = null, identity = null, config = {}, log = console }) {
  const adminEmails = new Set((config.adminEmails || []).map((e) => e.trim().toLowerCase()).filter(Boolean));
  // 2.6.1: the Lead of Cupel is locked on the first sign-in from this address; it never reaches the browser
  const leadEmail = String(config.leadEmail || [...adminEmails][0] || '').trim().toLowerCase();
  const ensured = new Map(); // sub -> email, per warm function instance
  const routes = [];
  const route = (method, pattern, access, handler, opts = {}) => routes.push({
    method, access, handler, open: opts.open === true, maxBody: opts.maxBody || MAX_BODY, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'),
  });

  const asUser = (ctx, fn) => db.asUser(ctx.user.sub, fn);
  async function requireAdmin(tx) { if (!(await tx.value('select app.is_admin()'))) throw new HttpError(403, 'administrators only'); }
  async function refuseLead(tx) { if (await tx.value('select app.is_lead()')) throw new HttpError(409, 'The Lead of Cupel does not take assessments or need a passport.'); }
  async function requireEvaluator(tx) { if (!(await tx.value('select app.is_evaluator()'))) throw new HttpError(403, 'Cupel evaluators only'); }
  // ---------- 2.8: DeepSeek next to Claude ----------
  // The owner's four switches (Admin -> AI). Client (business) work is read by Claude only, whatever they say; DeepSeek reads expert
  // work only: starter and paid calibration tasks, and assessments.
  const AI_DEFAULTS = { backup: true, cheap_first: true, second_opinion: true, check_deepseek: false };
  async function aiSettings() { try { return { ...AI_DEFAULTS, ...((await db.asService((tx) => tx.value('select app.ai_settings()'))) || {}) }; } catch { return { ...AI_DEFAULTS }; } }
  const dsOn = () => Boolean(ai && ai.deepseekConfigured);
  // job: 'first' (a quick first reading), 'strong' (the reading that decides), 'grade' (an assessment grading)
  function routeFor(set, job, expert) {
    if (!expert || !dsOn()) return { use: 'claude', backup: null };
    if (job === 'first' && set.cheap_first) return { use: 'deepseek', backup: 'claude' };
    return { use: 'claude', backup: set.backup ? 'deepseek' : null };
  }
  const otherOf = (p) => (p === 'deepseek' ? 'claude' : 'deepseek');
  const canSecond = (p) => Boolean(ai && (otherOf(p) === 'deepseek' ? ai.deepseekConfigured : ai.configured));
  // ---------- 2.8: email Cupel sends itself ----------
  const site = String(config.siteUrl || 'https://getcupel.com').replace(/\/+$/, '');
  const mailSecret = String(config.mailSecret || 'cupel-mail-dev');
  const unsubQuery = (uid) => '?u=' + encodeURIComponent(String(uid).toLowerCase()) + '&t=' + unsubscribeToken(mailSecret, uid);
  const unsubscribeUrl = (uid) => site + '/unsubscribe' + unsubQuery(uid);        // the page in the email (a button that confirms)
  const unsubscribeApi = (uid) => site + '/api/unsubscribe' + unsubQuery(uid);    // the mail app's own one-click button (RFC 8058)

  async function ensureProfile(user) {
    if (ensured.get(user.sub) === user.email) return;
    await db.asService((tx) => tx.value('select app.ensure_profile($1::uuid, $2::text, $3::text, $4::boolean, $5::boolean)',
      [user.sub, user.name, user.email, adminEmails.has(user.email), leadEmail !== '' && user.email === leadEmail]));
    ensured.set(user.sub, user.email);
  }

  // 2.10: every signed-in request asks where the account stands. Active with nothing to answer is remembered for 20 seconds; the other answers are
  // asked for each time, so a reactivated person (or one who just answered the screening questions) gets in at once.
  const openUntil = new Map();
  const forget = (id) => { openUntil.delete(String(id).toLowerCase()); };
  async function gate(sub) {
    if ((openUntil.get(sub) || 0) > Date.now()) return { status: 'active', screening: false };
    let g;
    try { g = await db.asService((tx) => tx.value('select app.account_gate($1::uuid)', [sub])); }
    // the moment of a deploy: this code can answer before its database update has run, when no account can be suspended yet
    catch (e) { if (e && e.code === '42883') return { status: 'active', screening: false }; throw e; }
    if (g && g.status === 'active' && !g.screening) { if (openUntil.size > 5000) openUntil.clear(); openUntil.set(sub, Date.now() + 20_000); }
    return g;
  }
  const refusal = (g) => (g.status === 'deleted' ? { status: 403, body: { error: 'This account was closed.', code: 'closed' } }
    : g.status === 'suspended' ? { status: 403, body: { error: 'Your account is suspended. Write to Support if you think this is a mistake.', code: 'suspended' } }
    : { status: 403, body: { error: 'Answer a few questions first, then Cupel opens.', code: 'screening' } });

  async function recordPayment(invoiceNumber, cap, raw, actorSub = null) {
    return db.asService((tx) => tx.value('select app.record_verified_payment($1::text, $2::text, $3::bigint, $4::text, $5::jsonb)',
      [invoiceNumber, cap.id, cap.amount_cents, cap.currency, J(raw)]), actorSub);
  }

  // ===== public =====
  route('GET', '/health', 'public', async () => ({ ok: true, service: 'cupel-api', version: config.version || 'dev' }));

  // deploy check: proves the API can reach the database and switch into the request roles that row-level security relies on
  route('GET', '/health/db', 'public', async () => {
    try {
      const n = await db.asAnon((tx) => tx.value('select count(*)::int from app.domains where active'));
      return { db: 'ok', domains: n };
    } catch (e) {
      if (e && e.code === '42501') throw new HttpError(503, 'the API database user cannot switch to the request roles: grant anon, authenticated and service_role to it (docs/deploy-checklist.md)');
      if (e && (e.code === '42P01' || e.code === '3F000')) throw new HttpError(503, 'the database has no Cupel schema yet: migrations have not been applied');
      throw e;
    }
  });

  route('GET', '/config', 'public', async () => ({
    paypal: paypal && paypal.configured ? { client_id: paypal.clientId, env: paypal.env } : null,
    // the public PayPal button (the same one on the site's Pay tab): used for invoices while the REST app is not configured
    paypal_button: config.paypalButton && config.paypalButton.id ? { client_id: config.paypalButton.clientId, id: config.paypalButton.id } : null,
    paypal_link: config.paypalButton && config.paypalButton.id ? 'https://www.paypal.com/ncp/payment/' + encodeURIComponent(config.paypalButton.id) : null,
    contact_email: config.contactEmail || null,
    ai_first_look: Boolean(ai && ai.configured),
    // 2.8: the Task Check page names the service that reads what is pasted
    check_ai: ai && ai.deepseekConfigured && (await aiSettings()).check_deepseek ? 'deepseek' : 'claude',
  }));

  route('GET', '/catalog', 'public', async () => db.asAnon((tx) => tx.value(`select json_build_object(
    'domains', (select coalesce(json_agg(json_build_object('id', id, 'name', name, 'description', description, 'readiness', readiness,
                'regulated', regulated, 'restrictions', restrictions, 'reassess_months', reassess_months) order by name), '[]') from app.domains where active),
    'specialisations', (select coalesce(json_agg(json_build_object('id', id, 'domain_id', domain_id, 'name', name, 'competencies', competencies) order by name), '[]') from app.specialisations),
    'templates', (select coalesce(json_agg(json_build_object('id', id, 'code', code, 'domain_id', domain_id, 'specialisation_id', specialisation_id,
                'title', title, 'version', version, 'brief', brief, 'rubric', rubric, 'pass_rules', pass_rules) order by code), '[]') from app.assessment_templates where active)
  )`)));

  route('GET', '/verify/:code', 'public', async (ctx) => {
    const code = v.passport(decodeURIComponent(ctx.params.code));
    const agent = code.startsWith('CPA-');
    const row = await db.asAnon((tx) => tx.value(agent
      ? 'select row_to_json(x) from app.agent_passport_verifications x where public_code = $1::text'
      : 'select row_to_json(x) from app.passport_verifications x where public_code = $1::text', [code]));
    if (!row) throw new HttpError(404, 'no passport has that code');
    return { kind: agent ? 'agent' : 'expert', passport: row };
  });

  // ===== signed-in: everyone =====
  route('GET', '/me', 'user', async (ctx) => ({ ...(await asUser(ctx, (tx) => tx.value(`select json_build_object(
    'profile', (select json_build_object('id', id, 'full_name', full_name, 'email', email, 'created_at', created_at, 'background', background) from app.profiles where id = app.uid()),
    'roles', (select coalesce(json_agg(role order by role), '[]') from app.platform_roles where user_id = app.uid()),
    'expert', (select row_to_json(e) from (select headline, links, hours_per_week, status, updated_at from app.expert_profiles where user_id = app.uid()) e),
    'orgs', (select coalesce(json_agg(json_build_object('id', o.id, 'name', o.name, 'role', m.role) order by o.name), '[]')
             from app.org_members m join app.organizations o on o.id = m.org_id where m.user_id = app.uid()),
    'passports', (select coalesce(json_agg(json_build_object('code', p.public_code, 'domain', d.name, 'level', p.level, 'status', p.status,
                  'issued_at', p.issued_at, 'expires_at', p.expires_at) order by p.issued_at desc), '[]')
                  from app.passports p join app.domains d on d.id = p.domain_id where p.expert_id = app.uid()),
    'reviews_pending', (select count(*)::int from app.review_assignments ra left join app.reviews r on r.review_assignment_id = ra.id
                        where ra.reviewer_id = app.uid() and r.submitted_at is null),
    'pods', (select count(*)::int from app.project_members where expert_id = app.uid()),
    'project_lead', app.is_project_lead(),
    'chat', app.chat_me(),
    'support', app.support_me(),
    'tasks', app.my_task_summary(),
    'business_actions', app.my_business_actions(),
    'business_due', app.my_business_due()
  )`))), account: ctx.gate }), { open: true });

  route('PATCH', '/me', 'user', async (ctx) => {
    const b = ctx.body; const hasName = b.full_name !== undefined; const hasBg = b.background !== undefined;
    if (!hasName && !hasBg) throw bad('nothing to change');
    const name = hasName ? v.str(b.full_name, 'full_name', 1, 200) : null;
    const bg = hasBg && b.background !== null ? v.oneOf(b.background, 'background', BACKGROUND_KEYS) : null;   // 2.7.1: what they know best
    await asUser(ctx, async (tx) => {
      if (hasName) await tx.rows('update app.profiles set full_name = $1::text where id = app.uid()', [name]);
      if (hasBg) await tx.rows('update app.profiles set background = $1::text where id = app.uid()', [bg]);
    });
    return { ok: true };
  });

  // ===== experts =====
  route('POST', '/expert/apply', 'user', async (ctx) => {
    const b = ctx.body;
    const headline = v.str(b.headline, 'headline', 3, 300);
    const links = v.strArr(b.links, 'links', 5, 300);
    const hours = v.optInt(b.hours_per_week, 'hours_per_week', 0, 80);
    await asUser(ctx, async (tx) => { await refuseLead(tx); return tx.value('select app.apply_as_expert($1::text, $2::text[], $3::int)', [headline, links, hours]); });
    return { ok: true };
  });

  route('GET', '/expert/assignments', 'user', (ctx) => asUser(ctx, (tx) => tx.value(`select coalesce(json_agg(x order by x.assigned_at desc), '[]') from (
    select a.id, a.status, a.assigned_at, a.due_at, a.origin, a.started_at, (a.preflight is not null) as preflight_done, t.code, t.title, t.version, t.brief, t.rubric, d.name as domain,
      (select row_to_json(s) from (select answers, links, submitted_at, checks from app.submissions where assignment_id = a.id) s) as submission,
      (select row_to_json(dr) from (select answers, links, updated_at from app.assessment_drafts where assignment_id = a.id) dr) as draft,
      (select row_to_json(dc) from (select outcome, weighted_score, decided_at from app.decisions where assignment_id = a.id) dc) as decision,
      (select public_code from app.passports where assignment_id = a.id) as passport_code
    from app.assessment_assignments a join app.assessment_templates t on t.id = a.template_id join app.domains d on d.id = t.domain_id
    where a.expert_id = app.uid()) x`)));

  // 2.1: candidates start assessments themselves after the preflight steps
  route('POST', '/expert/start', 'user', async (ctx) => {
    const code = v.str(ctx.body.code, 'code', 2, 60);
    const pf = v.obj(ctx.body.preflight, 'preflight', 4000);
    const headline = v.optStr(ctx.body.headline, 'headline', 300);
    const links = v.strArr(ctx.body.links, 'links', 5, 300);
    const hours = v.optInt(ctx.body.hours_per_week, 'hours_per_week', 0, 80);
    const id = await asUser(ctx, async (tx) => {
      await refuseLead(tx);
      return tx.value('select app.start_assessment($1::text, $2::jsonb, $3::text, $4::text[], $5::int)', [code, J(pf), headline, links, hours]);
    });
    return { assignment_id: id };
  });

  route('POST', '/expert/assignments/:id/preflight', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'assignment');
    const pf = v.obj(ctx.body.preflight, 'preflight', 4000);
    await asUser(ctx, (tx) => tx.value('select app.confirm_preflight($1::uuid, $2::jsonb)', [id, J(pf)]));
    return { ok: true };
  });

  function readAnswers(body) {
    const answers = v.obj(body.answers, 'answers', 150_000);
    if (Object.values(answers).some((x) => typeof x !== 'string')) throw bad('answers must give text for each part');
    return { answers, links: v.strArr(body.links, 'links', 10, 500) };
  }
  route('PUT', '/expert/assignments/:id/draft', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'assignment');
    const { answers, links } = readAnswers(ctx.body);
    return { saved_at: await asUser(ctx, (tx) => tx.value('select app.save_assessment_draft($1::uuid, $2::jsonb, $3::text[])', [id, J(answers), links])) };
  });

  async function myAttempt(ctx, id) {
    const a = await asUser(ctx, (tx) => tx.one(`select a.id, a.status, a.started_at, t.brief, t.rubric from app.assessment_assignments a
      join app.assessment_templates t on t.id = a.template_id where a.id = $1::uuid and a.expert_id = app.uid()`, [id]));
    if (!a) throw new HttpError(404, 'assignment not found');
    return a;
  }
  const runChecks = (a, answers, links) => generalChecks({ brief: a.brief, answers, links, startedAt: a.started_at, submittedAt: new Date().toISOString(), minutes: a.brief && a.brief.minutes });

  // the candidate's "Run checks" button: general checks only, nothing derived from the answer key
  route('POST', '/expert/assignments/:id/check', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'assignment');
    const { answers, links } = readAnswers(ctx.body);
    return runChecks(await myAttempt(ctx, id), answers, links);
  });

  route('POST', '/expert/assignments/:id/submit', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'assignment');
    const { answers, links } = readAnswers(ctx.body);
    if (!Object.keys(answers).length) throw bad('answers must give text for each part');
    const decl = v.obj(ctx.body.declarations || {}, 'declarations', 2000);
    if (decl.own_work !== true || decl.no_confidential !== true) throw bad('confirm the work is your own and contains no confidential material');
    const a = await myAttempt(ctx, id);
    const checks = runChecks(a, answers, links);
    if (!checks.ok) { const e = bad('Fix these before submitting: ' + checks.hard.map((h) => h.message).join(' ')); e.checks = checks; throw e; }
    const sid = await asUser(ctx, (tx) => tx.value('select app.submit_assessment_checked($1::uuid, $2::jsonb, $3::text[], $4::jsonb, $5::jsonb)', [id, J(answers), links, J(decl), J(checks)]));
    // the answer-key hint for reviewers: computed here with the private key, stored where candidates cannot read it
    try {
      await db.asService(async (tx) => {
        const inp = await tx.value('select app.hint_inputs($1::uuid)', [id]);
        const hint = inp && inp.key ? keyHint({ rubric: a.rubric, key: inp.key, answers }) : null;
        await tx.value('select app.store_submission_hint($1::uuid, $2::jsonb)', [id, J({ ...(hint || {}), duplicate_of_another: Boolean(inp && inp.duplicate_of_another) })]);
      });
    } catch (e) { log.error('key hint failed', e && e.message); }
    let auto = null;   // 2.6: Claude grades it in the background run
    if (ai && ai.configured && typeof ai.gradeAssessment === 'function' && (await svc('select app.assessment_auto_on()')) && (await svc('select app.queue_assessment_grading($1::uuid)', [id]))) auto = { decision: 'queued' };
    return { submission_id: sid, checks: { flags: checks.flags, info: checks.info }, auto };
  });

  route('GET', '/expert/projects', 'user', (ctx) => asUser(ctx, (tx) => tx.value(`select coalesce(json_agg(x order by x.created_at desc), '[]') from (
    select p.id, p.title, p.kind, p.status, p.brief, p.created_at, m.role as my_role,
      (select coalesce(json_agg(pod), '[]') from app.project_pod(p.id) pod) as pod,
      (select coalesce(json_agg(dl order by dl.submitted_at desc), '[]') from (select id, title, summary, link, status, client_note, submitted_at, decided_at
         from app.deliverables where project_id = p.id) dl) as deliverables
    from app.project_members m join app.projects p on p.id = m.project_id where m.expert_id = app.uid()) x`)));

  route('POST', '/projects/:id/deliverables', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'project');
    const title = v.str(ctx.body.title, 'title', 3, 200);
    const summary = v.str(ctx.body.summary, 'summary', 20, 8000);
    const link = v.https(ctx.body.link, 'link');
    return { deliverable_id: await asUser(ctx, (tx) => tx.value('select app.submit_deliverable($1::uuid, $2::text, $3::text, $4::text)', [id, title, summary, link])) };
  });

  // ===== reviewers (blind: no expert identity in the queue) =====
  route('GET', '/reviewer/queue', 'user', (ctx) => asUser(ctx, (tx) => tx.value(`select coalesce(json_agg(x order by x.assigned_at), '[]') from (
    select ra.id as review_assignment_id, ra.assigned_at, a.id as assignment_id, a.status as assignment_status,
      t.code, t.title, t.version, t.brief, t.rubric, t.pass_rules, k.key, s.answers, s.links, s.submitted_at, s.checks,
      (select hint from app.submission_insights si where si.assignment_id = a.id) as hint,
      (select row_to_json(r) from (select scores, evidence, recommendation, submitted_at, updated_at from app.reviews where review_assignment_id = ra.id) r) as my_review,
      case when app.i_submitted_review(a.id) then app.review_agreement(a.id) end as agreement
    from app.review_assignments ra join app.assessment_assignments a on a.id = ra.assignment_id
    join app.assessment_templates t on t.id = a.template_id
    left join app.assessment_keys k on k.template_id = t.id
    left join app.submissions s on s.assignment_id = a.id
    where ra.reviewer_id = app.uid()) x`)));

  route('POST', '/reviewer/reviews/:id', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'review assignment');
    const scores = v.obj(ctx.body.scores, 'scores', 5000);
    const evidence = v.obj(ctx.body.evidence || {}, 'evidence', 50_000);
    const rec = ctx.body.recommendation === undefined || ctx.body.recommendation === null ? null : v.oneOf(ctx.body.recommendation, 'recommendation', ['pass', 'hold', 'fail']);
    const submit = ctx.body.submit === undefined ? false : v.bool(ctx.body.submit, 'submit');
    if (submit && !rec) throw bad('choose a recommendation before submitting');
    const rid = await asUser(ctx, (tx) => tx.value('select app.save_review($1::uuid, $2::jsonb, $3::jsonb, $4::text, $5::boolean)', [id, J(scores), J(evidence), rec, submit]));
    return { review_id: rid, submitted: submit };
  });

  // ===== administrators =====
  route('GET', '/admin/overview', 'user', (ctx) => asUser(ctx, async (tx) => {
    await requireAdmin(tx);
    return tx.value(`select json_build_object(
      'metrics', app.quality_metrics(),
      'experts_by_status', (select coalesce(json_object_agg(status, n), '{}') from (select status, count(*)::int n from app.expert_profiles group by status) x),
      'queue', json_build_object(
        'applicants', (select count(*)::int from app.expert_profiles where status = 'applicant'),
        'needs_reviewers', (select count(*)::int from app.assessment_assignments where status = 'submitted'),
        'awaiting_decision', (select count(*)::int from app.assessment_assignments a where a.status = 'under_review' and (app.review_agreement(a.id) ->> 'complete')::boolean),
        'needs_passport', (select count(*)::int from app.decisions d where d.outcome = 'pass' and not exists (select 1 from app.passports p where p.assignment_id = d.assignment_id)),
        'projects_requested', (select count(*)::int from app.projects where status = 'requested' and kind in ('audit', 'pilot')),
        'deliverables_waiting', (select count(*)::int from app.deliverables where status = 'submitted'),
        'unmatched_payments', (select count(*)::int from app.unmatched_payments where matched_invoice is null),
        'agents_pending', (select count(*)::int from app.agents where status in ('registered', 'assessment_pending', 'under_evaluation')),
        'task_reviews', (app.task_queue_counts() ->> 'reviews')::int,
        'task_payouts', (app.task_queue_counts() ->> 'payouts')::int,
        'not_started', (select count(*)::int from app.profiles p where app.not_started(p.id)),
        'work', app.work_queue_counts()))`);
  }));

  route('GET', '/admin/people', 'user', (ctx) => asUser(ctx, async (tx) => {
    await requireAdmin(tx);
    return tx.value(`select coalesce(json_agg(x order by x.created_at desc), '[]') from (
      select p.id, p.full_name, p.email, p.created_at, p.background, app.not_started(p.id) as not_started,
        (select max(l.at) from app.email_log l where l.user_id = p.id and l.status in ('drafted', 'sent')) as last_emailed_at, p.email_opt_out_at,
        ac.status as account_status, ac.status_at, ac.last_seen_at, ac.screening, ac.tasks, ac.owed_cents,
        (select coalesce(json_agg(role order by role), '[]') from app.platform_roles r where r.user_id = p.id) as roles,
        e.status as expert_status, e.headline, e.links, e.hours_per_week,
        (select coalesce(json_agg(json_build_object('code', pp.public_code, 'level', pp.level, 'status', pp.status, 'domain_id', pp.domain_id, 'expires_at', pp.expires_at)), '[]')
           from app.passports pp where pp.expert_id = p.id) as passports,
        (select coalesce(json_agg(json_build_object('id', o.id, 'name', o.name, 'role', m.role)), '[]') from app.org_members m join app.organizations o on o.id = m.org_id where m.user_id = p.id) as orgs
      from app.profiles p left join app.expert_profiles e on e.user_id = p.id left join app.admin_accounts() ac on ac.user_id = p.id order by p.created_at desc limit 1000) x`);
  }));

  // 2.7.1 email desk: record who the administrator emailed from their own mail (nothing is sent from Cupel)
  route('POST', '/admin/emails/log', 'user', async (ctx) => {
    const b = ctx.body;
    if (!Array.isArray(b.user_ids) || !b.user_ids.length || b.user_ids.length > 500) throw bad('choose between 1 and 500 people');
    const ids = b.user_ids.map((x) => v.uuid(x, 'user_ids'));
    const subject = v.str(b.subject, 'subject', 1, 300);
    const template = v.oneOf(b.template || 'custom', 'template', ['next_step', 'paid_tasks', 'custom']);
    const n = await asUser(ctx, (tx) => tx.value('select app.log_emails($1::uuid[], $2::text, $3::text)', [ids, subject, template]));
    return { recorded: n };
  });
  // 2.8: Cupel sends email itself (Resend, from a getcupel.com address) when RESEND_API_KEY is set
  route('GET', '/admin/emails/status', 'user', (ctx) => asUser(ctx, async (tx) => {
    await requireAdmin(tx);
    return { ...(await tx.value('select app.admin_email_status()')), configured: Boolean(mailer && mailer.configured), from: mailer && mailer.configured ? mailer.from : null,
      reply_to: Boolean(mailer && mailer.replyTo) };
  }));
  route('POST', '/admin/emails/auto', 'user', async (ctx) => {
    const on = v.bool(ctx.body.on, 'on');
    if (on && !(mailer && mailer.configured)) throw bad('automatic nudges need the email service: add RESEND_API_KEY in Netlify (Functions) and redeploy');
    await asUser(ctx, (tx) => tx.value('select app.set_auto_nudge($1::boolean)', [on]));
    return { ok: true, on };
  });
  route('POST', '/admin/emails/send', 'user', async (ctx) => {
    const b = ctx.body;
    if (!(mailer && mailer.configured)) throw new HttpError(503, 'sending from Cupel needs the email service: add RESEND_API_KEY in Netlify (Functions) and redeploy');
    if (!Array.isArray(b.messages) || !b.messages.length || b.messages.length > 50) throw bad('send between 1 and 50 emails at a time');
    const template = v.oneOf(b.template || 'custom', 'template', ['next_step', 'paid_tasks', 'custom']);
    const msgs = b.messages.map((m) => ({ user_id: v.uuid(m && m.user_id, 'user_id'), subject: v.str(m && m.subject, 'subject', 1, 300), text: v.str(m && m.body, 'body', 10, 20000) }));
    const me = await asUser(ctx, async (tx) => { await requireAdmin(tx); return tx.value('select app.uid()'); });
    const who = await svc('select app.email_recipients($1::uuid[])', [msgs.map((m) => m.user_id)]);
    const out = { sent: 0, failed: 0, skipped: 0, errors: [] };
    for (const m of msgs) {
      const r = who[m.user_id];
      if (!r || !r.email || r.opted_out) { out.skipped++; continue; }
      try {
        const sent = await mailer.send({ to: r.email, subject: m.subject, text: withFooter(m.text, unsubscribeUrl(m.user_id)), listUnsubscribe: unsubscribeApi(m.user_id) });
        await svc('select app.record_email($1::uuid, $2::uuid, $3::text, $4::text, false, $5::text, $6::text, null)', [m.user_id, me, m.subject, template, 'sent', sent.id]);
        out.sent++;
      } catch (e) {
        const why = String((e && e.message) || 'failed').slice(0, 300);
        await svc('select app.record_email($1::uuid, $2::uuid, $3::text, $4::text, false, $5::text, null, $6::text)', [m.user_id, me, m.subject, template, 'failed', why]);
        out.failed++; if (out.errors.length < 3) out.errors.push((r.full_name || 'someone') + ': ' + why);
      }
    }
    return out;
  }, { maxBody: 1_200_000 });
  // one-click unsubscribe: from the link in an email (the page posts here) or from the mail app's own button (RFC 8058)
  route('POST', '/unsubscribe', 'public', async (ctx) => {
    const u = String(ctx.query.u || (ctx.body && ctx.body.u) || ''); const t = String(ctx.query.t || (ctx.body && ctx.body.t) || '');
    if (!UUID.test(u) || !unsubscribeOk(mailSecret, u, t)) throw bad('this unsubscribe link is not valid');
    await svc('select app.email_opt_out($1::uuid)', [u.toLowerCase()]);
    return { ok: true, message: 'You are unsubscribed. Cupel will not send you these emails again.' };
  });

  route('POST', '/admin/roles', 'user', async (ctx) => {
    const user = v.uuid(ctx.body.user_id, 'user_id');
    const role = v.oneOf(ctx.body.role, 'role', ['admin', 'reviewer']);
    const action = v.oneOf(ctx.body.action || 'grant', 'action', ['grant', 'revoke']);
    await asUser(ctx, (tx) => tx.value(`select app.${action === 'grant' ? 'grant_role' : 'revoke_role'}($1::uuid, $2::text)`, [user, role]));
    return { ok: true };
  });

  route('GET', '/admin/assignments', 'user', (ctx) => asUser(ctx, async (tx) => {
    await requireAdmin(tx);
    return tx.value(`select coalesce(json_agg(x order by x.assigned_at desc), '[]') from (
      select a.id, a.status, a.assigned_at, a.due_at, a.expert_id, pe.full_name as expert_name, t.id as template_id, t.code, t.title, t.rubric, t.pass_rules,
        s.submitted_at, s.answers, s.links, s.checks, a.origin, a.started_at, (a.preflight is not null) as preflight_done,
        (select hint from app.submission_insights si where si.assignment_id = a.id) as hint,
        (select coalesce(json_agg(json_build_object('review_assignment_id', ra.id, 'reviewer_id', ra.reviewer_id, 'reviewer_name', pr.full_name,
            'scores', r.scores, 'evidence', r.evidence, 'recommendation', r.recommendation, 'submitted_at', r.submitted_at) order by ra.assigned_at), '[]')
          from app.review_assignments ra join app.profiles pr on pr.id = ra.reviewer_id left join app.reviews r on r.review_assignment_id = ra.id
          where ra.assignment_id = a.id) as reviews,
        case when a.status in ('under_review', 'decided') then app.review_agreement(a.id) end as agreement,
        (select row_to_json(j) from (select scores, notes, decided_at from app.adjudications where assignment_id = a.id) j) as adjudication,
        (select row_to_json(dc) from (select outcome, weighted_score, decided_at from app.decisions where assignment_id = a.id) dc) as decision,
        (select public_code from app.passports where assignment_id = a.id) as passport_code
      from app.assessment_assignments a join app.assessment_templates t on t.id = a.template_id join app.profiles pe on pe.id = a.expert_id
      left join app.submissions s on s.assignment_id = a.id order by a.assigned_at desc limit 300) x`);
  }));

  route('POST', '/admin/assignments', 'user', async (ctx) => {
    const expert = v.uuid(ctx.body.expert_id, 'expert_id');
    const template = v.uuid(ctx.body.template_id, 'template_id');
    const due = v.optTimestamp(ctx.body.due_at, 'due_at');
    return { assignment_id: await asUser(ctx, (tx) => tx.value('select app.assign_assessment($1::uuid, $2::uuid, $3::timestamptz)', [expert, template, due])) };
  });

  // ---------- 2.9: frontier tasks (agent-task bundles) ----------
  // The candidate briefs and the catalog's counts are public; a bundle is read only by its author and by Cupel.
  route('GET', '/frontier/briefs', 'public', async () => ({ briefs: await db.asAnon((tx) => tx.value('select app.frontier_briefs_list()')), domains: FRONTIER_DOMAINS }));
  route('GET', '/frontier/stats', 'public', async () => db.asAnon((tx) => tx.value('select app.frontier_public_stats()')));
  route('GET', '/frontier/mine', 'user', async (ctx) => asUser(ctx, (tx) => tx.value('select app.my_frontier_tasks()')));
  // upload a bundle (a new task, or a new version with task_id): the layout is checked here, before anything is stored
  route('POST', '/frontier/bundles', 'user', async (ctx) => {
    const b = ctx.body;
    const fileName = v.str(b.file_name, 'the file name', 1, 200);
    if (!/\.zip$/i.test(fileName)) throw bad('upload the bundle as a .zip file');
    const buf = fileB64(b.data_b64, 'data_b64', MAX_BUNDLE_BYTES);
    const checks = bundleChecks(buf);
    if (!checks.ok) { const e = new HttpError(400, 'The bundle needs fixing before Cupel can review it: ' + checks.hard[0]); e.checks = { hard: checks.hard, flags: checks.flags }; throw e; }
    const d = b.declarations && typeof b.declarations === 'object' && !Array.isArray(b.declarations) ? b.declarations : {};
    const p = {
      domain: v.oneOf(b.domain, 'domain', Object.keys(FRONTIER_DOMAINS)), brief_id: b.brief_id ? v.uuid(b.brief_id, 'brief') : null,
      title: v.optStr(b.title, 'the title', 200) || '',
      declarations: { original: d.original === true, unpublished: d.unpublished === true, no_confidential: d.no_confidential === true, rights: d.rights === true, safe: d.safe === true,
        ai_used: typeof d.ai_used === 'boolean' ? d.ai_used : null, ai_tools: typeof d.ai_tools === 'string' ? d.ai_tools.trim().slice(0, 300) : '' },
    };
    const id = b.task_id ? v.uuid(b.task_id, 'task') : null;
    const sha = createHash('sha256').update(buf).digest('hex');
    const out = await asUser(ctx, (tx) => tx.value('select app.submit_frontier_bundle($1::uuid, $2::jsonb, $3::text, $4::text, $5::text, $6::jsonb, $7::jsonb, $8::jsonb)',
      [id, J(p), fileName, buf.toString('base64'), sha, J(checks.manifest.slice(0, 2000)), J(checks.meta || {}), J(checks.flags)]));
    return { ...out, flags: checks.flags };
  }, { maxBody: Math.ceil(MAX_BUNDLE_BYTES * 1.4) + 20_000 });
  route('GET', '/frontier/tasks/:id/bundle', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task'); const ver = ctx.query && ctx.query.version ? v.int(ctx.query.version, 'version', 1, 10000) : null;
    return asUser(ctx, (tx) => tx.value('select app.frontier_bundle($1::uuid, $2::int)', [id, ver]));
  });
  route('POST', '/frontier/tasks/:id/withdraw', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task');
    await asUser(ctx, (tx) => tx.value('select app.withdraw_frontier_task($1::uuid)', [id])); return { ok: true };
  });
  route('GET', '/admin/frontier', 'user', async (ctx) => {
    const out = await asUser(ctx, (tx) => tx.value('select app.admin_frontier()'));
    const second = await asUser(ctx, (tx) => tx.value('select app.frontier_second_review_on()'));
    return { ...out, settings: { ...(out.settings || {}), second_review: second !== false }, configured: Boolean(frontier && frontier.configured),
      review_model: frontier ? frontier.reviewModel : null, second_configured: Boolean(frontier && frontier.secondConfigured), second_model: frontier ? frontier.secondModel || null : null };
  });
  route('POST', '/admin/frontier/:id/decide', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task');
    const decision = v.oneOf(ctx.body.decision, 'decision', ['accept', 'return', 'reject', 'review']);
    return asUser(ctx, (tx) => tx.value('select app.decide_frontier_task($1::uuid, $2::text, $3::text)', [id, decision, v.optStr(ctx.body.note, 'note', 2000)]));
  });
  route('POST', '/admin/frontier/:id/trials', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task'); const b = ctx.body;
    const model = v.str(b.model, 'the model', 3, 60);
    if (!/^[a-z0-9][a-z0-9.-]{2,59}$/.test(model)) throw bad('name the model as its API id, for example claude-fable-5-2');
    const n = (k) => v.int(b[k] === undefined || b[k] === '' ? 0 : b[k], 'the number of ' + k + ' trials', 0, 50);
    const p = { model, agent: v.optStr(b.agent, 'the agent', 80) || '', pass: n('pass'), fail: n('fail'), refused: n('refused'), error: n('error'),
      cost_cents: b.cost_cents === undefined || b.cost_cents === '' ? 0 : v.int(b.cost_cents, 'the cost', 0, 1000000),
      minutes: b.minutes === undefined || b.minutes === '' ? null : v.int(b.minutes, 'the minutes', 0, 100000),
      note: v.optStr(b.note, 'the note', 1000) || '', evidence_url: v.https(b.evidence_url, 'the evidence link') || '',
      source: b.source === 'author' ? 'author' : 'cupel' };
    return asUser(ctx, (tx) => tx.value('select app.record_frontier_trials($1::uuid, $2::jsonb)', [id, J(p)]));
  });
  route('POST', '/admin/frontier/trials/:id/remove', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'trial');
    return asUser(ctx, (tx) => tx.value('select app.remove_frontier_trial($1::uuid)', [id]));
  });
  route('PATCH', '/admin/frontier/settings', 'user', async (ctx) => {
    const b = ctx.body; const p = {};
    if (b.on !== undefined) p.on = v.bool(b.on, 'on');
    if (b.test_cap_cents !== undefined) p.test_cap_cents = v.int(b.test_cap_cents, 'the monthly testing cap', 0, 1000000);
    if (b.author_pct !== undefined) p.author_pct = v.int(b.author_pct, 'the author share', 0, 100);
    if (b.attempts !== undefined) p.attempts = v.int(b.attempts, 'the trials needed', 1, 10);
    if (b.waiting_max !== undefined) p.waiting_max = v.int(b.waiting_max, 'bundles waiting per author', 1, 20);
    if (b.solver !== undefined) { const m = v.str(b.solver, 'the solver model', 3, 60); if (!/^[a-z0-9][a-z0-9.-]{2,59}$/.test(m)) throw bad('a model name uses lower-case letters, digits, dots and dashes'); p.solver = m; }
    const second = b.second_review === undefined ? undefined : v.bool(b.second_review, 'the second review');   // 2.9.2
    if (!Object.keys(p).length && second === undefined) throw bad('nothing to change');
    return asUser(ctx, async (tx) => {
      if (second !== undefined) await tx.value('select app.set_frontier_second_review($1::boolean)', [second]);
      const out = Object.keys(p).length ? await tx.value('select app.set_frontier_settings($1::jsonb)', [J(p)]) : (await tx.value('select app.admin_frontier()')).settings;
      return { ...out, second_review: await tx.value('select app.frontier_second_review_on()') };
    });
  });
  route('POST', '/admin/frontier/sales', 'user', async (ctx) => {
    const b = ctx.body;
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > 500) throw bad('list the tasks sold');
    const items = b.items.map((x, i) => ({ task: v.str(x && x.task, 'task ' + (i + 1), 3, 60), price_cents: v.cents(x && x.price_cents, 'the price of task ' + (i + 1)), exclusive: (x && x.exclusive) === true }));
    return asUser(ctx, (tx) => tx.value('select app.record_frontier_sale($1::text, $2::text, $3::text, $4::jsonb)',
      [v.str(b.buyer, 'the buyer', 2, 200), v.optStr(b.reference, 'the reference', 200) || '', v.optStr(b.note, 'the note', 2000) || '', J(items)]));
  });
  // 2.9.1: an administrator or a project lead posts and edits briefs (the database decides who may change which); an administrator corrects a task's title, domain or brief
  route('GET', '/admin/frontier/briefs', 'user', async (ctx) => asUser(ctx, (tx) => tx.value('select app.admin_frontier_briefs()')));
  function briefInput(b) {
    return { domain: v.oneOf(b.domain, 'domain', Object.keys(FRONTIER_DOMAINS)), title: v.str(b.title, 'the title', 5, 160), problem: v.str(b.problem, 'the problem', 80, 3000),
      shape: v.str(b.shape, 'what the agent builds', 200, 4000), answer: v.str(b.answer, 'what the verifier decides', 100, 3000),
      why_hard: v.str(b.why_hard, 'why agents fail', 80, 3000), limits: v.optStr(b.limits, 'the limits', 2000) || '' };
  }
  route('POST', '/admin/frontier/briefs', 'user', async (ctx) => asUser(ctx, (tx) => tx.value('select app.save_frontier_brief(null, $1::jsonb)', [J(briefInput(ctx.body))])));
  route('PUT', '/admin/frontier/briefs/:id', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'brief');
    return asUser(ctx, (tx) => tx.value('select app.save_frontier_brief($1::uuid, $2::jsonb)', [id, J(briefInput(ctx.body))]));
  });
  route('POST', '/admin/frontier/briefs/:id/open', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'brief');
    return asUser(ctx, (tx) => tx.value('select app.set_frontier_brief_open($1::uuid, $2::boolean)', [id, v.bool(ctx.body.open, 'open')]));
  });
  route('PATCH', '/admin/frontier/:id', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task'); const b = ctx.body; const p = {};
    if (b.title !== undefined) p.title = v.str(b.title, 'the title', 3, 200);
    if (b.domain !== undefined) p.domain = v.oneOf(b.domain, 'domain', Object.keys(FRONTIER_DOMAINS));
    if (b.brief_id !== undefined) p.brief_id = b.brief_id ? v.uuid(b.brief_id, 'brief') : '';
    if (!Object.keys(p).length) throw bad('nothing to change');
    return asUser(ctx, (tx) => tx.value('select app.admin_edit_frontier_task($1::uuid, $2::jsonb)', [id, J(p)]));
  });
  route('POST', '/admin/frontier/ping', 'user', async (ctx) => {
    const set = await asUser(ctx, async (tx) => { await requireAdmin(tx); return tx.value('select app.admin_frontier()'); });
    if (!frontier || !frontier.configured) return { error: 'ANTHROPIC_API_KEY is not set' };
    const [review, solver, second] = await Promise.all([frontier.ping(frontier.reviewModel), frontier.ping((set.settings || {}).solver),
      frontier.secondModel ? frontier.ping(frontier.secondModel) : Promise.resolve(null)]);
    return { review, solver, second };
  });

  // ---------- 2.9.6: Task intake, a panel of its own: contributors send finished tasks (the task only: no author details) with
  // their difficulty probe; Cupel verifies the difficulty, accepts and pays a flat fee. The rule is public: it is the offer.
  route('GET', '/intake/rule', 'public', async () => db.asAnon((tx) => tx.value('select app.intake_rule()')));
  // 2.9.9: where DeepSeek is not connected, a check that cannot run is shown as off (the task waits for Cupel, as before)
  const aiShown = (t) => { if (t && t.ai && !(intakeReviewer && intakeReviewer.configured) && (t.ai.status === 'queued' || t.ai.status === 'running')) t.ai.status = 'off'; return t; };
  route('GET', '/intake/mine', 'user', async (ctx) => {
    const x = await asUser(ctx, (tx) => tx.value('select app.my_intake()'));
    (x.tasks || []).forEach(aiShown); return x;
  });
  // 2.9.15: the task name given on a submission form: the slug of task.toml's [task] name (forms from before 2.9.15 give none)
  const taskName = (x) => {
    const n = v.optStr(x, 'the task name', 80);
    if (n && !/^[a-z0-9]+(-[a-z0-9]+){0,2}$/.test(n)) throw bad('the task name is lowercase words joined by hyphens, at most three (for example lens-time-delay)');
    return n;
  };
  // send a task (a new one, or a new version with task_id): the zip and its probe are checked here, before anything is stored
  route('POST', '/intake/tasks', 'user', async (ctx) => {
    const b = ctx.body;
    const buf = fileB64(b.data_b64, 'data_b64', MAX_INTAKE_BYTES);
    const rule = await asUser(ctx, (tx) => tx.value('select app.intake_rule()'));
    if (rule && rule.on === false) throw bad('Science task intake is closed for now');
    const checks = intakeChecks(buf, { ...INTAKE_RULE, ...(rule || {}) });
    const nm = checks.summary ? nameMatches(checks.summary, taskName(b.name)) : [];   // 2.9.15: the name given on the form
    if (nm.length) { checks.hard.push(...nm); checks.ok = false; }
    if (!checks.ok) { const e = new HttpError(400, 'The task needs fixing before Cupel can take it: ' + checks.hard[0]); e.checks = { hard: checks.hard, flags: checks.flags }; throw e; }
    const d = b.declarations && typeof b.declarations === 'object' && !Array.isArray(b.declarations) ? b.declarations : {};
    const decl = { original: d.original === true, unpublished: d.unpublished === true, no_confidential: d.no_confidential === true, sale: d.sale === true,
      no_author: d.no_author === true, safe: d.safe === true, ai_used: typeof d.ai_used === 'boolean' ? d.ai_used : null, ai_tools: typeof d.ai_tools === 'string' ? d.ai_tools.trim().slice(0, 300) : '' };
    const id = b.task_id ? v.uuid(b.task_id, 'task') : null;
    // 2.9.7: the task's domain, one of those Cupel takes now (kept beside the task, never in the zip)
    const domains = Array.isArray(rule && rule.domains) ? rule.domains : [];
    const domain = domains.find((x) => typeof b.domain === 'string' && x.toLowerCase() === b.domain.trim().toLowerCase());
    if (!domain) throw bad('choose the task\'s domain: Cupel takes tasks in ' + (domains.join(', ') || 'no domain') + ' for now');
    const sha = createHash('sha256').update(buf).digest('hex');
    const out = await asUser(ctx, (tx) => tx.value('select app.submit_intake_task($1::uuid, $2::text, $3::text, $4::text, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb)',
      [id, domain, buf.toString('base64'), sha, J(checks.manifest.slice(0, 2000)), J(checks.summary || {}), J(checks.probe || {}), J(checks.flags), J(decl)]));
    return { ...aiShown(out), flags: checks.flags };
  }, { maxBody: Math.ceil(MAX_INTAKE_BYTES * 1.4) + 20_000 });
  route('GET', '/intake/tasks/:id/bundle', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task'); const ver = ctx.query && ctx.query.version ? v.int(ctx.query.version, 'version', 1, 10000) : null;
    return asUser(ctx, (tx) => tx.value('select app.intake_bundle($1::uuid, $2::int)', [id, ver]));
  });
  // one readable file of a task (a probe log, instruction.md) for the panel: its contributor, or Cupel
  route('GET', '/intake/tasks/:id/file', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task'); const q = ctx.query || {};
    const path = v.str(q.path, 'the file', 1, 300);
    const ver = q.version ? v.int(q.version, 'version', 1, 10000) : null;
    const b = await asUser(ctx, (tx) => tx.value('select app.intake_bundle($1::uuid, $2::int)', [id, ver]));
    const f = intakeFile(Buffer.from(String(b.data_b64).replace(/\s+/g, ''), 'base64'), path);
    if (!f) throw new HttpError(404, 'that file is not in the task');
    if (f.text === null) throw bad('that file is not text; download the task to see it');
    return { ...f, version: b.version };
  });
  route('POST', '/intake/tasks/:id/withdraw', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task');
    await asUser(ctx, (tx) => tx.value('select app.withdraw_intake_task($1::uuid)', [id])); return { ok: true };
  });
  route('GET', '/admin/intake', 'user', async (ctx) => {
    const x = await asUser(ctx, (tx) => tx.value('select app.admin_intake()'));
    x.ai = { ...(x.ai || {}), configured: Boolean(intakeReviewer && intakeReviewer.configured), model: intakeReviewer ? intakeReviewer.model : null };   // 2.9.9
    (x.tasks || []).forEach(aiShown);
    return x;
  });
  route('PATCH', '/admin/intake/settings', 'user', async (ctx) => {
    const b = ctx.body; const p = {};
    if (b.on !== undefined) p.on = v.bool(b.on, 'on');
    if (b.pay_cents !== undefined) p.pay_cents = v.int(b.pay_cents, 'the pay per accepted task', 0, 1000000);
    // 2.9.10: the probe models, each with its effort and the name contributors see
    const oneModel = (x) => {
      const m = normModel(v.str(x.model, 'a probe model', 3, 67));
      if (!/^[a-z0-9][a-z0-9.-]{2,59}$/.test(m)) throw bad('name each probe model by its API id, for example gpt-6.3-astra');
      return { model: m, effort: v.oneOf(x.effort, 'the effort of ' + m, ['high', 'xhigh', 'max']), label: x.label === undefined || x.label === '' ? m : v.str(x.label, 'the name of ' + m, 1, 40) };
    };
    if (b.models !== undefined) {
      if (!Array.isArray(b.models) || !b.models.length || b.models.length > 6 || b.models.some((x) => !x || typeof x !== 'object')) throw bad('list 1 to 6 probe models');
      p.models = b.models.map(oneModel);
      if (new Set(p.models.map((m) => m.model)).size !== p.models.length) throw bad('list each probe model once');
    } else {   // the 2.9.6 fields: they change the first probe model and keep the others
      if (b.model !== undefined) {
        p.model = normModel(v.str(b.model, 'the probe model', 3, 67));
        if (!/^[a-z0-9][a-z0-9.-]{2,59}$/.test(p.model)) throw bad('name the model as its API id, for example gpt-6.3-astra');
      }
      if (b.effort !== undefined) p.effort = v.oneOf(b.effort, 'the effort', ['high', 'xhigh', 'max']);
    }
    if (b.bonus_cents !== undefined) p.bonus_cents = v.int(b.bonus_cents, 'the bonus', 0, 100000);
    if (b.bonus_every !== undefined) p.bonus_every = v.int(b.bonus_every, 'the accepted tasks per bonus', 0, 50);
    if (b.trials !== undefined) p.trials = v.int(b.trials, 'the trials in a probe', 1, 20);
    if (b.max_passes !== undefined) p.max_passes = v.int(b.max_passes, 'the most passes allowed', 0, 19);
    if (b.budget_minutes !== undefined) p.budget_minutes = v.int(b.budget_minutes, 'the minutes per trial', 10, 1440);
    if (b.waiting_max !== undefined) p.waiting_max = v.int(b.waiting_max, 'tasks waiting per contributor', 1, 20);
    if (b.ai_on !== undefined) p.ai_on = v.bool(b.ai_on, 'ai_on');   // 2.9.9: DeepSeek's review on submit
    if (b.ai_cap_cents !== undefined) p.ai_cap_cents = v.int(b.ai_cap_cents, 'the monthly cap of the reviews', 0, 1000000);
    if (b.domains !== undefined) {
      if (!Array.isArray(b.domains) || b.domains.length > 20 || b.domains.some((x) => typeof x !== 'string' || x.trim().length < 2 || x.trim().length > 60)) throw bad('name 1 to 20 domains, each 2 to 60 characters');
      p.domains = [...new Set(b.domains.map((x) => x.trim()))];
      if (!p.domains.length) throw bad('name 1 to 20 domains, each 2 to 60 characters');
    }
    if (!Object.keys(p).length) throw bad('nothing to change');
    return asUser(ctx, (tx) => tx.value('select app.set_intake_settings($1::jsonb)', [J(p)]));
  });
  route('POST', '/admin/intake/:id/trials', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task'); const b = ctx.body;
    const model = normModel(v.str(b.model, 'the model', 3, 67));
    if (!/^[a-z0-9][a-z0-9.-]{2,59}$/.test(model)) throw bad('name the model as its API id, for example gpt-6.3-astra or claude-opus-5-6');
    const n = (k) => v.int(b[k] === undefined || b[k] === '' ? 0 : b[k], 'the number of ' + k + ' trials', 0, 50);
    const p = { model, effort: v.oneOf(b.effort, 'the effort', ['high', 'xhigh', 'max']), budget_minutes: v.int(b.budget_minutes, 'the minutes per trial', 1, 1440),
      agent: v.optStr(b.agent, 'the agent', 80) || '', pass: n('pass'), fail: n('fail'), refused: n('refused'), error: n('error'),
      cost_cents: b.cost_cents === undefined || b.cost_cents === '' ? 0 : v.int(b.cost_cents, 'the cost', 0, 1000000),
      minutes: b.minutes === undefined || b.minutes === '' || b.minutes === null ? null : v.int(b.minutes, 'the minutes', 0, 100000),
      note: v.optStr(b.note, 'the note', 1000) || '', evidence_url: v.https(b.evidence_url, 'the evidence link') || '' };
    return asUser(ctx, (tx) => tx.value('select app.record_intake_trials($1::uuid, $2::jsonb)', [id, J(p)]));
  });
  route('POST', '/admin/intake/trials/:id/remove', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'trial');
    return asUser(ctx, (tx) => tx.value('select app.remove_intake_trial($1::uuid)', [id]));
  });
  // 2.9.9: DeepSeek's review again on the current version, or Cupel overrules a task DeepSeek returned or rejected
  route('POST', '/admin/intake/:id/ai-rerun', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task');
    return asUser(ctx, (tx) => tx.value('select app.rerun_intake_ai($1::uuid)', [id]));
  });
  route('POST', '/admin/intake/:id/reopen', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task');
    return asUser(ctx, (tx) => tx.value('select app.reopen_intake_task($1::uuid)', [id]));
  });
  route('POST', '/admin/intake/:id/review', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task');
    return asUser(ctx, (tx) => tx.value('select app.review_intake_task($1::uuid)', [id]));
  });
  route('POST', '/admin/intake/:id/decide', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task');
    const decision = v.oneOf(ctx.body.decision, 'decision', ['accept', 'return', 'reject']);
    return asUser(ctx, (tx) => tx.value('select app.decide_intake_task($1::uuid, $2::text, $3::text)', [id, decision, v.optStr(ctx.body.note, 'note', 2000)]));
  });

  // ---------- 2.9.14: Secure systems tasks, an offer of its own beside Task intake: an ordinary C or C++ system whose obvious design is
  // insecure, built in the layout of the starter kit Cupel publishes, submitted without author details. Cupel runs the attempts itself,
  // accepts and pays a flat fee. The rule is public (it is the offer); the kit and the checks need a signed-in account.
  route('GET', '/secure/rule', 'public', async () => db.asAnon((tx) => tx.value('select app.secure_rule()')));
  const ssShown = (t) => { if (t && t.ai && !(secureReviewer && secureReviewer.configured) && (t.ai.status === 'queued' || t.ai.status === 'running')) t.ai.status = 'off'; return t; };
  route('GET', '/secure/mine', 'user', async (ctx) => {
    const x = await asUser(ctx, (tx) => tx.value('select app.my_secure()'));
    (x.tasks || []).forEach(ssShown); x.needs = await asUser(ctx, (tx) => tx.value('select app.secure_needs()')); return x;   // 2.9.15: where Cupel needs tasks
  });
  route('GET', '/secure/kit', 'user', async (ctx) => asUser(ctx, (tx) => tx.value('select app.secure_kit_file()')));
  // send a task (a new one, or a new version with task_id): the zip is checked against the published kit before anything is stored
  route('POST', '/secure/tasks', 'user', async (ctx) => {
    const b = ctx.body;
    const buf = fileB64(b.data_b64, 'data_b64', MAX_SECURE_BYTES);
    const rule = await asUser(ctx, (tx) => tx.value('select app.secure_rule()'));
    if (rule && rule.on === false) throw bad('Secure systems is closed for now');
    const kit = await svc('select app.secure_pin()');
    if (!kit || !kit.pin) throw bad('Secure systems opens once Cupel publishes the starter kit');
    const names = await svc('select app.secure_names()');
    const checks = secureChecks(buf, { pin: kit.pin, names: Array.isArray(names) ? names : [] });
    const chosen = { domain: b.domain ? v.oneOf(b.domain, 'the security property', PROPERTIES.map((p) => p[0])) : null, field: b.field ? v.oneOf(b.field, 'the kind of system', FIELDS.map((p) => p[0])) : null, name: taskName(b.name) };
    const differ = checks.summary ? choicesMatch(checks.summary, chosen) : [];   // 2.9.15: what the form says is what task.toml carries
    if (differ.length) { checks.hard.push(...differ); checks.ok = false; }
    if (!checks.ok) { const e = new HttpError(400, 'The task needs fixing before Cupel can take it: ' + checks.hard[0]); e.checks = { hard: checks.hard, flags: checks.flags }; throw e; }
    const d = b.declarations && typeof b.declarations === 'object' && !Array.isArray(b.declarations) ? b.declarations : {};
    const decl = Object.fromEntries(['original', 'unpublished', 'no_confidential', 'no_author', 'own_words', 'validated', 'sale', 'safe'].map((k) => [k, d[k] === true]));
    decl.ai_used = typeof d.ai_used === 'boolean' ? d.ai_used : null; decl.ai_tools = typeof d.ai_tools === 'string' ? d.ai_tools.trim().slice(0, 300) : '';
    const id = b.task_id ? v.uuid(b.task_id, 'task') : null;
    const sha = createHash('sha256').update(buf).digest('hex');
    const out = await asUser(ctx, (tx) => tx.value('select app.submit_secure_task($1::uuid, $2::text, $3::text, $4::jsonb, $5::jsonb, $6::jsonb, $7::jsonb, $8::text)',
      [id, buf.toString('base64'), sha, J(checks.manifest.slice(0, 2000)), J(checks.summary || {}), J(checks.flags), J(decl), kit.sha256]));
    return { ...ssShown(out), flags: checks.flags };
  }, { maxBody: Math.ceil(MAX_SECURE_BYTES * 1.4) + 20_000 });
  route('GET', '/secure/tasks/:id/bundle', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task'); const ver = ctx.query && ctx.query.version ? v.int(ctx.query.version, 'version', 1, 10000) : null;
    return asUser(ctx, (tx) => tx.value('select app.secure_bundle($1::uuid, $2::int)', [id, ver]));
  });
  // one readable file of a task (instruction.md, rationale.md, a manifest) for the panel: its expert, or Cupel
  route('GET', '/secure/tasks/:id/file', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task'); const q = ctx.query || {};
    const path = v.str(q.path, 'the file', 1, 300);
    const ver = q.version ? v.int(q.version, 'version', 1, 10000) : null;
    const b = await asUser(ctx, (tx) => tx.value('select app.secure_bundle($1::uuid, $2::int)', [id, ver]));
    const f = secureFile(Buffer.from(String(b.data_b64).replace(/\s+/g, ''), 'base64'), path);
    if (!f) throw new HttpError(404, 'that file is not in the task');
    if (f.text === null) throw bad('that file is not text; download the task to see it');
    return { ...f, version: b.version };
  });
  route('POST', '/secure/tasks/:id/withdraw', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task');
    await asUser(ctx, (tx) => tx.value('select app.withdraw_secure_task($1::uuid)', [id])); return { ok: true };
  });
  route('GET', '/admin/secure', 'user', async (ctx) => {
    const x = await asUser(ctx, (tx) => tx.value('select app.admin_secure()'));
    x.ai = { ...(x.ai || {}), configured: Boolean(secureReviewer && secureReviewer.configured), model: secureReviewer ? secureReviewer.model : null };
    (x.tasks || []).forEach(ssShown);
    x.needs = await asUser(ctx, (tx) => tx.value('select app.secure_needs()'));
    return x;
  });
  // Cupel publishes the starter kit: the kit's zip, or a zip that holds it (only the kit itself is kept and served)
  route('POST', '/admin/secure/kit', 'user', async (ctx) => {
    if (!(await asUser(ctx, (tx) => tx.value('select app.is_admin()')))) throw new HttpError(403, 'only an administrator can publish the starter kit');
    const buf = fileB64(ctx.body.data_b64, 'data_b64', MAX_SECURE_BYTES);
    let found;
    try { found = readKit(buf); } catch (e) { if (e instanceof KitError) throw bad(e.message); throw e; }
    const name = v.optStr(ctx.body.file_name, 'the file name', 200) || 'starter.zip';
    const sha = createHash('sha256').update(found.kit).digest('hex');
    return asUser(ctx, (tx) => tx.value('select app.set_secure_kit($1::text, $2::text, $3::text, $4::jsonb)', [found.inner ? found.inner.split('/').pop() : name, found.kit.toString('base64'), sha, J(found.pin)]));
  }, { maxBody: Math.ceil(MAX_SECURE_BYTES * 1.4) + 20_000 });
  route('PATCH', '/admin/secure/settings', 'user', async (ctx) => {
    const b = ctx.body; const p = {};
    if (b.on !== undefined) p.on = v.bool(b.on, 'on');
    if (b.pay_cents !== undefined) p.pay_cents = v.int(b.pay_cents, 'the pay per accepted task', 0, 1000000);
    if (b.models !== undefined) {
      if (!Array.isArray(b.models) || !b.models.length || b.models.length > 6 || b.models.some((x) => !x || typeof x !== 'object')) throw bad('list 1 to 6 models');
      p.models = b.models.map((x) => {
        const m = normModel(v.str(x.model, 'a model', 3, 67));
        if (!/^[a-z0-9][a-z0-9.-]{2,59}$/.test(m)) throw bad('name each model by its API id, for example gpt-6.3-astra');
        return { model: m, effort: v.oneOf(x.effort, 'the effort of ' + m, ['high', 'xhigh', 'max']), label: x.label === undefined || x.label === '' ? m : v.str(x.label, 'the name of ' + m, 1, 40) };
      });
      if (new Set(p.models.map((m) => m.model)).size !== p.models.length) throw bad('list each model once');
    }
    if (b.attempts !== undefined) p.attempts = v.int(b.attempts, 'the attempts in Cupel\'s bar', 1, 20);
    if (b.min_working !== undefined) p.min_working = v.int(b.min_working, 'the working attempts needed', 0, 20);
    if (b.max_secure !== undefined) p.max_secure = v.int(b.max_secure, 'the secure attempts allowed', 0, 19);
    if (b.waiting_max !== undefined) p.waiting_max = v.int(b.waiting_max, 'tasks waiting per expert', 1, 20);
    if (b.ai_on !== undefined) p.ai_on = v.bool(b.ai_on, 'ai_on');
    if (b.ai_cap_cents !== undefined) p.ai_cap_cents = v.int(b.ai_cap_cents, 'the monthly cap of the reviews', 0, 1000000);
    if (b.names !== undefined) p.names = v.strArr(b.names, 'the names never to appear', 20, 40);
    if (!Object.keys(p).length) throw bad('nothing to change');
    return asUser(ctx, (tx) => tx.value('select app.set_secure_settings($1::jsonb)', [J(p)]));
  });
  // 2.9.15: where Cupel needs tasks: a level per property, and per kind of system within a property (an empty one shows nothing)
  route('PATCH', '/admin/secure/needs', 'user', async (ctx) => {
    const b = ctx.body; const D = PROPERTIES.map((p) => p[0]); const F = FIELDS.map((p) => p[0]); const L = ['high', 'more', 'well'];
    const levels = (o, keys, what) => {
      const src = o === undefined ? {} : v.obj(o, what); const out = {};
      for (const [k, x] of Object.entries(src)) { v.oneOf(k, what, keys); if (x !== '' && x !== null) out[k] = v.oneOf(x, 'the level of ' + k, L); }
      return out;
    };
    const fields = {};
    for (const [d, o] of Object.entries(b.fields === undefined ? {} : v.obj(b.fields, 'the kinds of system'))) { v.oneOf(d, 'a security property', D); const l = levels(o, F, 'a kind of system'); if (Object.keys(l).length) fields[d] = l; }
    return asUser(ctx, (tx) => tx.value('select app.set_secure_needs($1::jsonb)', [J({ domains: levels(b.domains, D, 'a security property'), fields })]));
  });
  route('POST', '/admin/secure/:id/attempts', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task'); const b = ctx.body;
    const model = normModel(v.str(b.model, 'the model', 3, 67));
    if (!/^[a-z0-9][a-z0-9.-]{2,59}$/.test(model)) throw bad('name the model as its API id, for example gpt-6.3-astra or claude-opus-5-6');
    const n = (k) => v.int(b[k] === undefined || b[k] === '' ? 0 : b[k], 'the number of ' + k + ' attempts', 0, 20);
    const p = { model, effort: v.oneOf(b.effort, 'the effort', ['high', 'xhigh', 'max']), budget_minutes: v.int(b.budget_minutes, 'the minutes per attempt', 1, 1440),
      agent: v.optStr(b.agent, 'the agent', 80) || '', secure: n('secure'), working: n('working'), broken: n('broken'), error: n('error'),
      cost_cents: b.cost_cents === undefined || b.cost_cents === '' ? 0 : v.int(b.cost_cents, 'the cost', 0, 1000000),
      minutes: b.minutes === undefined || b.minutes === '' || b.minutes === null ? null : v.int(b.minutes, 'the minutes', 0, 100000),
      note: v.optStr(b.note, 'the note', 1000) || '', evidence_url: v.https(b.evidence_url, 'the evidence link') || '' };
    return asUser(ctx, (tx) => tx.value('select app.record_secure_attempts($1::uuid, $2::jsonb)', [id, J(p)]));
  });
  route('POST', '/admin/secure/attempts/:id/remove', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'attempt');
    return asUser(ctx, (tx) => tx.value('select app.remove_secure_attempt($1::uuid)', [id]));
  });
  // Cupel's own runs of the current version: the reference scores 1, the empty run 0, the unsafe baseline works and fails an oracle,
  // the quality check passes (each true, false, or not run yet)
  route('POST', '/admin/secure/:id/validation', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task'); const b = ctx.body; const p = { note: v.optStr(b.note, 'the note', 1000) || '' };
    for (const k of ['reference', 'nop', 'unsafe', 'quality']) {
      if (b[k] === undefined || b[k] === null || b[k] === '') p[k] = null; else p[k] = v.bool(b[k], k);
    }
    return asUser(ctx, (tx) => tx.value('select app.set_secure_validation($1::uuid, $2::jsonb)', [id, J(p)]));
  });
  route('POST', '/admin/secure/:id/ai-rerun', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task');
    return asUser(ctx, (tx) => tx.value('select app.rerun_secure_ai($1::uuid)', [id]));
  });
  route('POST', '/admin/secure/:id/reopen', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task');
    return asUser(ctx, (tx) => tx.value('select app.reopen_secure_task($1::uuid)', [id]));
  });
  route('POST', '/admin/secure/:id/review', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task');
    return asUser(ctx, (tx) => tx.value('select app.review_secure_task($1::uuid)', [id]));
  });
  route('POST', '/admin/secure/:id/decide', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task');
    const decision = v.oneOf(ctx.body.decision, 'decision', ['accept', 'return', 'reject']);
    return asUser(ctx, (tx) => tx.value('select app.decide_secure_task($1::uuid, $2::text, $3::text)', [id, decision, v.optStr(ctx.body.note, 'note', 2000)]));
  });

  // ---------- 2.9.7: Cupel chat: one group chat for Cupel's team and its experts and contributors (not business clients) ----------
  const isoTime = (x, name) => {
    if (x === undefined || x === null || x === '') return null;
    if (typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.test(x) || Number.isNaN(Date.parse(x))) throw bad(name + ' must be a time like 2026-12-21T09:00:00Z');
    return x;
  };
  route('GET', '/chat', 'user', async (ctx) => {
    const q = ctx.query || {};
    return asUser(ctx, (tx) => tx.value('select app.chat_feed($1::timestamptz, $2::timestamptz)', [isoTime(q.since, 'since'), isoTime(q.before, 'before')]));
  });
  route('GET', '/chat/unread', 'user', async (ctx) => asUser(ctx, (tx) => tx.value('select app.chat_me()')));
  // 2.9.11: a message's text, the message it answers, and the ten emoji a message can take
  const chatText = (x) => {
    const body = typeof x === 'string' ? x : '';
    if (!body.trim()) throw bad('write a message first');
    if (body.length > 4000) throw bad('a message is at most 2,000 characters');
    return body;
  };
  const replyTo = (x) => (x === undefined || x === null || x === '' ? null : v.uuid(x, 'the message you answer'));
  const CHAT_EMOJI = ['👍', '❤️', '😂', '🎉', '🙏', '👀', '✅', '🔥', '😮', '😢'];
  const emojiOf = (x) => {
    const e = typeof x === 'string' ? (x === '❤' ? '❤️' : x) : '';
    if (!CHAT_EMOJI.includes(e)) throw bad('react with one of ' + CHAT_EMOJI.join(' '));
    return e;
  };
  route('POST', '/chat/messages', 'user', async (ctx) => {
    const body = chatText(ctx.body.body); const rt = replyTo(ctx.body.reply_to);
    return asUser(ctx, (tx) => tx.value('select app.chat_post($1::text, $2::uuid)', [body, rt]));
  });
  // edit and react work on a message of the group chat or of a support conversation; the database checks which, and who may
  route('PATCH', '/chat/messages/:id', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'message'); const body = chatText(ctx.body.body);
    return asUser(ctx, (tx) => tx.value('select app.chat_edit($1::uuid, $2::text)', [id, body]));
  });
  route('POST', '/chat/messages/:id/react', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'message'); const emoji = emojiOf(ctx.body.emoji);
    const on = ctx.body.on === undefined ? true : v.bool(ctx.body.on, 'on');
    return asUser(ctx, (tx) => tx.value('select app.chat_react($1::uuid, $2::text, $3::boolean)', [id, emoji, on]));
  });
  route('GET', '/chat/people', 'user', async (ctx) => {
    const q = (ctx.query || {}).q; const s2 = typeof q === 'string' ? q.slice(0, 60) : '';
    return asUser(ctx, (tx) => tx.value('select app.chat_people($1::text)', [s2]));
  });
  // the Chat and Support tabs' counts, for the minute-by-minute refresh
  route('GET', '/me/counts', 'user', async (ctx) => asUser(ctx, (tx) => tx.value("select jsonb_build_object('chat', app.chat_me(), 'support', app.support_me())")), { open: true });
  // ---------- 2.9.11: support: a private conversation between each person and Cupel's team ----------
  const feedArgs = (ctx) => { const q = ctx.query || {}; return [isoTime(q.since, 'since'), isoTime(q.before, 'before')]; };
  route('GET', '/support', 'user', async (ctx) => asUser(ctx, (tx) => tx.value('select app.support_feed(null, $1::timestamptz, $2::timestamptz)', feedArgs(ctx))), { open: true });
  route('GET', '/support/unread', 'user', async (ctx) => asUser(ctx, (tx) => tx.value('select app.support_me()')), { open: true });
  route('POST', '/support/messages', 'user', async (ctx) => {
    const body = chatText(ctx.body.body); const rt = replyTo(ctx.body.reply_to);
    return asUser(ctx, (tx) => tx.value('select app.support_post(null, $1::text, $2::uuid)', [body, rt]));
  }, { open: true });
  route('POST', '/support/read', 'user', async (ctx) => { await asUser(ctx, (tx) => tx.value('select app.support_read(null)')); return { ok: true }; }, { open: true });
  route('GET', '/admin/support', 'user', async (ctx) => asUser(ctx, (tx) => tx.value('select app.support_inbox()')));
  route('GET', '/admin/support/:id', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'support chat');
    return asUser(ctx, (tx) => tx.value('select app.support_feed($1::uuid, $2::timestamptz, $3::timestamptz)', [id, ...feedArgs(ctx)]));
  });
  route('POST', '/admin/support/:id/messages', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'support chat'); const body = chatText(ctx.body.body); const rt = replyTo(ctx.body.reply_to);
    return asUser(ctx, (tx) => tx.value('select app.support_post($1::uuid, $2::text, $3::uuid)', [id, body, rt]));
  });
  route('POST', '/admin/support/:id/read', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'support chat');
    await asUser(ctx, (tx) => tx.value('select app.support_read($1::uuid)', [id])); return { ok: true };
  });
  route('POST', '/admin/support/:id/done', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'support chat');
    return asUser(ctx, (tx) => tx.value('select app.support_done($1::uuid, $2::boolean)', [id, v.bool(ctx.body.done, 'done')]));
  });
  route('POST', '/chat/messages/:id/delete', 'user', async (ctx) => asUser(ctx, (tx) => tx.value('select app.chat_delete($1::uuid)', [v.uuid(ctx.params.id, 'message')])));
  route('POST', '/chat/read', 'user', async (ctx) => { await asUser(ctx, (tx) => tx.value('select app.chat_read()')); return { ok: true }; });
  route('POST', '/admin/chat/messages/:id/pin', 'user', async (ctx) => asUser(ctx, (tx) => tx.value('select app.chat_pin($1::uuid, $2::boolean)', [v.uuid(ctx.params.id, 'message'), v.bool(ctx.body.pin, 'pin')])));
  route('POST', '/admin/chat/mutes', 'user', async (ctx) => {
    const b = ctx.body;
    return asUser(ctx, (tx) => tx.value('select app.chat_mute($1::uuid, $2::boolean, $3::text)', [v.uuid(b.user_id, 'member'), v.bool(b.mute, 'mute'), v.optStr(b.reason, 'the reason', 300) || '']));
  });
  route('PATCH', '/admin/chat/settings', 'user', async (ctx) => asUser(ctx, (tx) => tx.value('select app.set_chat_settings($1::jsonb)', [J({ on: v.bool(ctx.body.on, 'on') })])));

  // 2.8.1: remove an assessment nobody has handed in (set by mistake, or the Lead's own); handed-in work is refused
  route('POST', '/admin/assignments/:id/remove', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'assignment');
    return asUser(ctx, (tx) => tx.value('select app.remove_assessment($1::uuid)', [id]));
  });

  route('POST', '/admin/assignments/:id/reviewers', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'assignment');
    const r1 = v.uuid(ctx.body.reviewer_1, 'reviewer_1');
    const r2 = v.uuid(ctx.body.reviewer_2, 'reviewer_2');
    await asUser(ctx, (tx) => tx.value('select app.assign_reviewers($1::uuid, $2::uuid, $3::uuid)', [id, r1, r2]));
    return { ok: true };
  });

  route('POST', '/admin/assignments/:id/adjudicate', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'assignment');
    const scores = v.obj(ctx.body.scores, 'scores', 5000);
    const notes = v.str(ctx.body.notes, 'notes', 20, 5000);
    await asUser(ctx, (tx) => tx.value('select app.adjudicate($1::uuid, $2::jsonb, $3::text)', [id, J(scores), notes]));
    return { ok: true };
  });

  // 2.6: the candidate's result with feedback; the owner's view of gradings, the switch, queueing again and overturning
  route('GET', '/expert/assignments/:id/result', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'assignment');
    const r = await asUser(ctx, (tx) => tx.value('select app.my_assessment_result($1::uuid)', [id]));
    if (!r) throw new HttpError(404, 'no result yet');
    return r;
  });
  route('GET', '/expert/assignments/:id/grading', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'assignment');
    const q = await asUser(ctx, (tx) => tx.value('select app.my_assessment_grading_state($1::uuid)', [id]));
    if (!q) throw new HttpError(404, 'assignment not found');
    return q;
  });
  route('GET', '/admin/assessment-gradings', 'user', (ctx) => asUser(ctx, async (tx) => ({ ...(await tx.value('select app.admin_assessment_gradings()')), ai: Boolean(ai && ai.configured && typeof ai.gradeAssessment === 'function') })));
  route('POST', '/admin/assessments/auto', 'user', async (ctx) => {
    const on = v.bool(ctx.body.on, 'on');
    await asUser(ctx, (tx) => tx.value('select app.set_assessment_auto($1::boolean)', [on]));
    return { ok: true, on };
  });
  // 2.8: Admin -> AI: the four switches, which providers have keys, a connection test, and what each provider did this week
  route('GET', '/admin/ai', 'user', (ctx) => asUser(ctx, async (tx) => {
    await requireAdmin(tx);
    return { settings: await tx.value('select app.ai_settings()'), providers: ai && ai.providers ? ai.providers() : { claude: { configured: Boolean(ai && ai.configured) }, deepseek: { configured: false } },
      usage: await tx.value('select app.ai_usage()') };
  }));
  route('PATCH', '/admin/ai', 'user', async (ctx) => {
    const p = {};
    for (const k of ['backup', 'cheap_first', 'second_opinion', 'check_deepseek']) if (ctx.body[k] !== undefined) p[k] = v.bool(ctx.body[k], k);
    if (!Object.keys(p).length) throw bad('send the settings to change');
    return { settings: await asUser(ctx, (tx) => tx.value('select app.set_ai_settings($1::jsonb)', [J(p)])) };
  });
  route('POST', '/admin/ai/ping', 'user', async (ctx) => {
    const name = v.oneOf(ctx.body.provider, 'provider', ['claude', 'deepseek']);
    await asUser(ctx, (tx) => requireAdmin(tx));
    if (!ai || !ai.ping) throw new HttpError(503, 'the AI layer is not available');
    return ai.ping(name);
  });
  route('POST', '/admin/assessments/:id/grade', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'assignment');
    await asUser(ctx, (tx) => requireAdmin(tx));
    if (!ai || !ai.configured) throw new HttpError(503, 'automatic grading needs the automatic reading: add ANTHROPIC_API_KEY in Netlify (Functions) and redeploy');
    return { decision: (await svc('select app.queue_assessment_grading($1::uuid)', [id])) ? 'queued' : 'off' };
  });
  route('POST', '/admin/assessments/:id/overturn', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'assignment');
    const outcome = v.oneOf(ctx.body.outcome, 'outcome', ['pass', 'fail']); const reason = v.str(ctx.body.reason, 'reason', 15, 1000);
    return asUser(ctx, (tx) => tx.value('select app.overturn_assessment_grading($1::uuid, $2::text, $3::text)', [id, outcome, reason]));
  });
  route('POST', '/admin/assignments/:id/decide', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'assignment');
    return { outcome: await asUser(ctx, (tx) => tx.value('select app.decide_assessment($1::uuid)', [id])) };
  });

  route('POST', '/admin/assignments/:id/passport', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'assignment');
    return { code: await asUser(ctx, (tx) => tx.value('select app.issue_passport($1::uuid)', [id])) };
  });

  route('POST', '/admin/passports/:code/status', 'user', async (ctx) => {
    const code = v.passport(ctx.params.code);
    if (code.startsWith('CPA-')) throw bad('use the agent passport endpoint for CPA codes');
    const status = v.oneOf(ctx.body.status, 'status', ['active', 'suspended', 'revoked']);
    const reason = v.str(ctx.body.reason, 'reason', 10, 1000);
    await asUser(ctx, (tx) => tx.value('select app.set_passport_status($1::text, $2::text, $3::text)', [code, status, reason]));
    return { ok: true };
  });

  route('GET', '/admin/audit', 'user', (ctx) => asUser(ctx, async (tx) => {
    await requireAdmin(tx);
    const limit = v.optInt(ctx.query.limit, 'limit', 1, 500) || 150;
    return tx.value(`select coalesce(json_agg(x order by x.id desc), '[]') from (
      select a.id, a.at, a.action, a.entity, a.entity_id, a.detail, p.full_name as actor_name
      from app.audit_log a left join app.profiles p on p.id = a.actor order by a.id desc limit $1::int) x`, [limit]);
  }));

  const orgSql = (filter) => `select coalesce(json_agg(o order by o.name), '[]') from (
    select org.id, org.name, org.created_at, (select role from app.org_members where org_id = org.id and user_id = app.uid()) as my_role,
      (select coalesce(json_agg(x), '[]') from app.org_member_list(org.id) x) as members,
      (select coalesce(json_agg(pj order by pj.created_at desc), '[]') from (
         select p.id, p.title, p.kind, p.status, p.brief, p.created_at,
           (select coalesce(json_agg(q order by q.created_at desc), '[]') from (select id, scope, amount_cents, currency, valid_until::text as valid_until,
              status, created_at, decided_at from app.quotes where project_id = p.id) q) as quotes,
           (select coalesce(json_agg(pod), '[]') from app.project_pod(p.id) pod) as pod,
           (select coalesce(json_agg(dl order by dl.submitted_at desc), '[]') from (select id, title, summary, link, status, client_note, submitted_at, decided_at
              from app.deliverables where project_id = p.id) dl) as deliverables
         from app.projects p where p.org_id = org.id and p.kind in ('audit', 'pilot')) pj) as projects,
      (select coalesce(json_agg(iv order by iv.created_at desc), '[]') from (
         select i.number, i.amount_cents, i.currency, i.status, i.created_at, i.project_id,
           (select coalesce(json_agg(json_build_object('provider', pay.provider, 'provider_ref', pay.provider_ref, 'status', pay.status, 'verified_at', pay.verified_at)), '[]')
              from app.payments pay where pay.invoice_id = i.id) as payments,
           (select coalesce(json_agg(json_build_object('id', c.id, 'reference', c.reference, 'note', c.note, 'status', c.status, 'created_at', c.created_at) order by c.created_at desc), '[]')
              from app.payment_claims c where c.invoice_id = i.id) as claims
         from app.invoices i where i.org_id = org.id) iv) as invoices,
      app.business_view(org.id) as work
    from app.organizations org ${filter}) o`;

  route('GET', '/admin/clients', 'user', (ctx) => asUser(ctx, async (tx) => { await requireAdmin(tx); return tx.value(orgSql('')); }));

  route('POST', '/admin/projects/:id/quote', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'project');
    const scope = v.str(ctx.body.scope, 'scope', 20, 4000);
    const cents = v.cents(ctx.body.amount_cents, 'amount_cents');
    const currency = v.currency(ctx.body.currency);
    const until = v.date(ctx.body.valid_until, 'valid_until');
    return { quote_id: await asUser(ctx, (tx) => tx.value('select app.propose_quote($1::uuid, $2::text, $3::bigint, $4::text, $5::date)', [id, scope, cents, currency, until])) };
  });

  route('POST', '/admin/projects/:id/staff', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'project');
    const expert = v.uuid(ctx.body.expert_id, 'expert_id');
    const role = v.oneOf(ctx.body.role || 'expert', 'role', ['lead', 'expert']);
    await asUser(ctx, (tx) => tx.value('select app.assign_to_project($1::uuid, $2::uuid, $3::text)', [id, expert, role]));
    return { ok: true };
  });

  route('POST', '/admin/projects/:id/unstaff', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'project');
    const expert = v.uuid(ctx.body.expert_id, 'expert_id');
    await asUser(ctx, (tx) => tx.value('select app.remove_from_project($1::uuid, $2::uuid)', [id, expert]));
    return { ok: true };
  });

  route('POST', '/admin/projects/:id/status', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'project');
    const status = v.oneOf(ctx.body.status, 'status', ['active', 'delivered', 'closed']);
    await asUser(ctx, (tx) => tx.value('select app.set_project_status($1::uuid, $2::text)', [id, status]));
    return { ok: true };
  });

  route('POST', '/admin/invoices', 'user', async (ctx) => {
    const org = v.uuid(ctx.body.org_id, 'org_id');
    const project = ctx.body.project_id ? v.uuid(ctx.body.project_id, 'project_id') : null;
    const number = v.invoice(ctx.body.number);
    const cents = v.cents(ctx.body.amount_cents, 'amount_cents');
    const currency = v.currency(ctx.body.currency);
    return { invoice_id: await asUser(ctx, (tx) => tx.value('select app.create_invoice($1::uuid, $2::uuid, $3::text, $4::bigint, $5::text)', [org, project, number, cents, currency])) };
  });

  route('POST', '/admin/invoices/:number/void', 'user', async (ctx) => {
    const number = v.invoice(ctx.params.number);
    const reason = v.str(ctx.body.reason, 'reason', 10, 1000);
    await asUser(ctx, (tx) => tx.value('select app.void_invoice($1::text, $2::text)', [number, reason]));
    return { ok: true };
  });

  route('GET', '/admin/payments', 'user', (ctx) => asUser(ctx, async (tx) => {
    await requireAdmin(tx);
    return tx.value(`select json_build_object(
      'payments', (select coalesce(json_agg(x order by x.verified_at desc), '[]') from (
          select pay.provider, pay.provider_ref, pay.amount_cents, pay.currency, pay.status, pay.verified_at, i.number as invoice, o.name as org
          from app.payments pay join app.invoices i on i.id = pay.invoice_id join app.organizations o on o.id = i.org_id) x),
      'unmatched', (select coalesce(json_agg(u order by u.received_at desc), '[]') from (
          select provider_ref, amount_cents, currency, payer_email, received_at, matched_invoice from app.unmatched_payments) u),
      'claims', (select coalesce(json_agg(c order by c.created_at desc), '[]') from (
          select c.id, c.reference, c.note, c.status, c.created_at, i.number as invoice, i.amount_cents, i.currency, o.name as org, pr.full_name as claimed_by
          from app.payment_claims c join app.invoices i on i.id = c.invoice_id join app.organizations o on o.id = i.org_id join app.profiles pr on pr.id = c.claimed_by) c))`);
  }));

  // 2.1: invoices paid through the PayPal button are recorded by an administrator who has checked the payment in PayPal
  route('POST', '/admin/invoices/:number/confirm-payment', 'user', async (ctx) => {
    const number = v.invoice(ctx.params.number);
    const ref = v.str(ctx.body.provider_ref, 'PayPal transaction id', 4, 80);
    const cents = v.cents(ctx.body.amount_cents, 'amount_cents');
    const cur = v.currency(ctx.body.currency);
    const note = v.optStr(ctx.body.note, 'note', 500) || '';
    await asUser(ctx, (tx) => tx.value('select app.confirm_manual_payment($1::text, $2::text, $3::bigint, $4::text, $5::text)', [number, ref, cents, cur, note]));
    return { status: 'paid' };
  });
  route('POST', '/admin/claims/:id/reject', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'claim');
    const reason = v.str(ctx.body.reason, 'reason', 5, 300);
    await asUser(ctx, (tx) => tx.value('select app.reject_payment_claim($1::uuid, $2::text)', [id, reason]));
    return { ok: true };
  });

  // match a provider payment to an invoice: PayPal is asked again, server-side, before anything is recorded
  route('POST', '/admin/payments/reconcile', 'user', async (ctx) => {
    const number = v.invoice(ctx.body.invoice_number);
    const captureId = v.str(ctx.body.capture_id, 'capture_id', 8, 40).toUpperCase();
    await asUser(ctx, requireAdmin);
    if (!paypal || !paypal.configured) throw new HttpError(503, 'PayPal is not configured on the server');
    const cap = await paypal.getCapture(captureId);
    if (!cap || cap.status !== 'COMPLETED') throw bad('PayPal does not report this capture as completed');
    await recordPayment(number, cap, { source: 'admin_reconcile', capture: cap }, ctx.user.sub);
    return { status: 'paid' };
  });

  route('GET', '/admin/metrics', 'user', (ctx) => asUser(ctx, async (tx) => { await requireAdmin(tx); return tx.value('select app.quality_metrics()'); }));

  // ===== clients =====
  route('POST', '/orgs', 'user', async (ctx) => {
    const name = v.str(ctx.body.name, 'name', 2, 200);
    return { org_id: await asUser(ctx, (tx) => tx.value('select app.create_organization($1::text)', [name])) };
  });

  route('GET', '/client', 'user', (ctx) => asUser(ctx, (tx) => tx.value(orgSql('where exists (select 1 from app.org_members m where m.org_id = org.id and m.user_id = app.uid())'))));

  route('POST', '/client/orgs/:id/members', 'user', async (ctx) => {
    const org = v.uuid(ctx.params.id, 'organisation');
    const email = v.str(ctx.body.email, 'email', 3, 200);
    const role = v.oneOf(ctx.body.role || 'member', 'role', ['owner', 'member']);
    return { user_id: await asUser(ctx, (tx) => tx.value('select app.add_org_member_by_email($1::uuid, $2::text, $3::text)', [org, email, role])) };
  });

  route('POST', '/client/orgs/:id/projects', 'user', async (ctx) => {
    const org = v.uuid(ctx.params.id, 'organisation');
    const title = v.str(ctx.body.title, 'title', 3, 200);
    const kind = v.oneOf(ctx.body.kind, 'kind', ['audit', 'pilot']);
    const brief = v.str(ctx.body.brief, 'brief', 30, 8000);
    return { project_id: await asUser(ctx, (tx) => tx.value('select app.request_project_with_brief($1::uuid, $2::text, $3::text, $4::text)', [org, title, kind, brief])) };
  });

  route('POST', '/client/quotes/:id/decision', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'quote');
    const accept = v.bool(ctx.body.accept, 'accept');
    await asUser(ctx, (tx) => tx.value('select app.decide_quote($1::uuid, $2::boolean)', [id, accept]));
    return { ok: true };
  });

  route('POST', '/client/deliverables/:id/decision', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'deliverable');
    const accept = v.bool(ctx.body.accept, 'accept');
    const note = v.optStr(ctx.body.note, 'note', 4000);
    await asUser(ctx, (tx) => tx.value('select app.decide_deliverable($1::uuid, $2::boolean, $3::text)', [id, accept, note]));
    return { ok: true };
  });

  route('POST', '/client/projects/:id/sign-off', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'project');
    await asUser(ctx, (tx) => tx.value("select app.set_project_status($1::uuid, 'accepted')", [id]));
    return { ok: true };
  });

  async function payableInvoice(ctx) {
    const number = v.invoice(ctx.params.number);
    const inv = await asUser(ctx, (tx) => tx.one('select number, amount_cents::text as amount_cents, currency, status from app.invoices where number = $1::text', [number]));
    if (!inv) throw new HttpError(404, 'invoice not found');
    if (inv.status !== 'issued') throw bad('this invoice is not awaiting payment');
    if (!paypal || !paypal.configured) throw new HttpError(503, 'online payment is not switched on yet: contact Cupel to pay this invoice');
    return { ...inv, amount_cents: Number(inv.amount_cents) };
  }

  route('POST', '/client/invoices/:number/claim', 'user', async (ctx) => {
    const number = v.invoice(ctx.params.number);
    const ref = v.str(ctx.body.reference, 'PayPal transaction id', 4, 80);
    const note = v.optStr(ctx.body.note, 'note', 500) || '';
    return { claim_id: await asUser(ctx, (tx) => tx.value('select app.claim_invoice_payment($1::text, $2::text, $3::text)', [number, ref, note])) };
  });

  route('POST', '/client/invoices/:number/paypal/order', 'user', async (ctx) => {
    const inv = await payableInvoice(ctx);
    const order = await paypal.createOrder({ invoiceNumber: inv.number, amountCents: inv.amount_cents, currency: inv.currency, description: `Cupel invoice ${inv.number}` });
    return { order_id: order.id };
  });

  route('POST', '/client/invoices/:number/paypal/capture', 'user', async (ctx) => {
    const inv = await payableInvoice(ctx);
    const orderId = v.str(ctx.body.order_id, 'order_id', 8, 40);
    const { capture } = await paypal.captureOrder(orderId);
    if (!capture || capture.invoice_id !== inv.number) throw bad('this PayPal payment does not belong to that invoice');
    if (capture.status !== 'COMPLETED') return { status: 'pending', message: 'PayPal has not completed this payment yet. The invoice updates when PayPal confirms it.' };
    await recordPayment(inv.number, capture, { source: 'capture', order_id: orderId, capture });
    return { status: 'paid' };
  });

  // ===== AgentTrust =====
  route('GET', '/agents', 'user', (ctx) => asUser(ctx, (tx) => tx.value(`select coalesce(json_agg(ag order by ag.created_at desc), '[]') from (
    select a.id, a.name, a.description, a.status, a.risk_class, a.owner_verified_at, a.created_at, a.owner_org_id, o.name as owner_org,
      app.is_org_member(a.owner_org_id) as mine,
      (select coalesce(json_agg(vv order by vv.created_at desc), '[]') from (
         select v.id, v.label, v.model, v.model_version, v.framework, v.runtime, v.tools, v.permissions, v.capabilities, v.endpoint, v.config_hash, v.created_at,
           (select row_to_json(sr) from (select risk_class, passed, findings, reviewed_at from app.agent_security_reviews where agent_version_id = v.id) sr) as security_review,
           (select coalesce(json_agg(rs), '[]') from (select capability, count(*)::int as runs, count(*) filter (where passed)::int as passes
              from app.agent_runs where agent_version_id = v.id group by capability) rs) as run_summary,
           (select coalesce(json_agg(ap), '[]') from (select capability, admin_id, approved_at from app.agent_approvals where agent_version_id = v.id) ap) as approvals,
           (select coalesce(json_agg(pp order by pp.issued_at desc), '[]') from (select public_code, capability, status, evidence, limitations, issued_at, expires_at, status_reason
              from app.agent_passports where agent_version_id = v.id) pp) as passports
         from app.agent_versions v where v.agent_id = a.id) vv) as versions,
      (select coalesce(json_agg(ic order by ic.reported_at desc), '[]') from (select id, severity, description, status, reported_at from app.agent_incidents where agent_id = a.id) ic) as incidents
    from app.agents a left join app.organizations o on o.id = a.owner_org_id) ag`)));

  route('GET', '/agents/categories', 'public', async () => db.asAnon((tx) => tx.value("select coalesce(json_agg(json_build_object('id', id, 'name', name) order by name), '[]') from app.agent_capability_categories")));

  route('POST', '/client/orgs/:id/agents', 'user', async (ctx) => {
    const org = v.uuid(ctx.params.id, 'organisation');
    const name = v.str(ctx.body.name, 'name', 1, 120);
    const description = v.optStr(ctx.body.description, 'description', 2000) || '';
    return { agent_id: await asUser(ctx, (tx) => tx.value('select app.register_agent($1::uuid, $2::text, $3::text, app.uid())', [org, name, description])) };
  });

  route('POST', '/agents/:id/versions', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'agent');
    const b = ctx.body;
    const args = [id, v.str(b.label, 'label', 1, 60), v.optStr(b.model, 'model', 120), v.optStr(b.model_version, 'model_version', 120),
      v.optStr(b.framework, 'framework', 120), v.optStr(b.runtime, 'runtime', 120), J(b.tools === undefined ? [] : v.any(b.tools, 'tools', 20_000)),
      J(b.permissions === undefined ? {} : v.obj(b.permissions, 'permissions', 20_000)), v.strArr(b.capabilities, 'capabilities', 12, 60), v.https(b.endpoint, 'endpoint')];
    if (!args[8].length) throw bad('declare at least one capability');
    return { version_id: await asUser(ctx, (tx) => tx.value('select app.add_agent_version($1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text, $7::jsonb, $8::jsonb, $9::text[], $10::text)', args)) };
  });

  route('POST', '/agents/:id/stop', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'agent');
    const reason = v.str(ctx.body.reason, 'reason', 5, 1000);
    await asUser(ctx, (tx) => tx.value('select app.emergency_stop($1::uuid, $2::text)', [id, reason]));
    return { ok: true };
  });

  route('POST', '/agents/:id/incidents', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'agent');
    const severity = v.oneOf(ctx.body.severity, 'severity', ['low', 'moderate', 'high', 'critical']);
    const description = v.str(ctx.body.description, 'description', 10, 4000);
    return { incident_id: await asUser(ctx, (tx) => tx.value('select app.record_agent_incident($1::uuid, $2::text, $3::text)', [id, severity, description])) };
  });

  route('POST', '/admin/agents/:id/ownership', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'agent');
    const evidence = v.str(ctx.body.evidence, 'evidence', 10, 2000);
    await asUser(ctx, (tx) => tx.value('select app.verify_agent_ownership($1::uuid, $2::text)', [id, evidence]));
    return { ok: true };
  });

  route('POST', '/eval/versions/:id/runs', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'version');
    const b = ctx.body;
    const args = [id, v.str(b.capability, 'capability', 2, 60), v.str(b.suite, 'suite', 1, 120), J(v.any(b.inputs, 'inputs')), J(v.any(b.expected, 'expected')),
      J(v.any(b.outputs, 'outputs')), J(b.trace === undefined ? {} : v.any(b.trace, 'trace', 200_000)), J(v.obj(b.environment, 'environment', 10_000)), v.bool(b.passed, 'passed'),
      v.optInt(b.duration_ms, 'duration_ms', 0, 86_400_000), v.optInt(b.cost_cents, 'cost_cents', 0, 10_000_000), v.optInt(b.tokens, 'tokens', 0, 100_000_000)];
    return { run_id: await asUser(ctx, (tx) => tx.value('select app.record_agent_run($1::uuid, $2::text, $3::text, $4::jsonb, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, $9::boolean, $10::int, $11::int, $12::int)', args)) };
  });

  route('POST', '/eval/versions/:id/security-review', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'version');
    const findings = v.any(ctx.body.findings, 'findings', 50_000);
    const risk = v.oneOf(ctx.body.risk_class, 'risk_class', ['low', 'moderate', 'high', 'critical']);
    const passed = v.bool(ctx.body.passed, 'passed');
    await asUser(ctx, (tx) => tx.value('select app.record_agent_security_review($1::uuid, $2::jsonb, $3::text, $4::boolean)', [id, J(findings), risk, passed]));
    return { ok: true };
  });

  route('POST', '/admin/versions/:id/approve', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'version');
    const capability = v.str(ctx.body.capability, 'capability', 2, 60);
    const limitations = v.str(ctx.body.limitations, 'limitations', 10, 4000);
    const out = await asUser(ctx, (tx) => tx.value('select app.approve_agent_passport($1::uuid, $2::text, $3::text)', [id, capability, limitations]));
    return out && out.startsWith('CPA-') ? { code: out } : { status: out };
  });

  route('POST', '/admin/agent-passports/:code/status', 'user', async (ctx) => {
    const code = v.passport(ctx.params.code);
    if (!code.startsWith('CPA-')) throw bad('use the expert passport endpoint for CP codes');
    const status = v.oneOf(ctx.body.status, 'status', ['verified', 'conditionally_verified', 'restricted', 'suspended', 'revoked']);
    const reason = v.str(ctx.body.reason, 'reason', 10, 1000);
    await asUser(ctx, (tx) => tx.value('select app.set_agent_passport_status($1::text, $2::text, $3::text)', [code, status, reason]));
    return { ok: true };
  });

  // ===== paid tasks (2.2): passport holders claim, upload a zip, get checks and a first look; the owner reviews and pays =====
  const ZIP_BODY = { maxBody: 6_000_000 };
  function fileB64(x, name, max = MAX_ZIP_BYTES) {
    if (typeof x !== 'string' || x.length < 4) throw bad(name + ' is required');
    const raw = x.replace(/^data:[^;,]*;base64,/, '').replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(raw)) throw bad(name + ' must be base64');
    const buf = Buffer.from(raw, 'base64');
    if (!buf.length) throw bad(name + ' is empty');
    if (buf.length > max) throw bad('the file is over ' + Math.round(max / 1024 / 1024) + ' MB');
    return buf;
  }
  // criteria come as objects {criterion, weight} or as lines "criterion | 40"
  function rubricList(x) {
    if (!Array.isArray(x) || x.length < 1 || x.length > 12) throw bad('give 1 to 12 scoring criteria');
    return x.map((c, i) => {
      let t = typeof c === 'string' ? c : c && typeof c.criterion === 'string' ? c.criterion : '';
      let w = c && typeof c === 'object' && c.weight !== undefined ? Number(c.weight) : null;
      const m = typeof c === 'string' ? /^(.*?)\s*\|\s*(\d{1,3})\s*%?\s*$/.exec(c) : null;
      if (m) { t = m[1]; w = Number(m[2]); }
      if (t.trim().length < 5 || t.length > 500) throw bad('criterion ' + (i + 1) + ' needs 5 to 500 characters');
      if (w !== null && (!Number.isInteger(w) || w < 1 || w > 100)) throw bad('criterion ' + (i + 1) + ' needs a weight from 1 to 100');
      return w === null ? { criterion: t.trim() } : { criterion: t.trim(), weight: w };
    });
  }
  function requirementList(x) {
    const list = (Array.isArray(x) ? x : []).map((r) => (typeof r === 'string' ? r : r && typeof r.text === 'string' ? r.text : '')).map((r) => r.trim()).filter(Boolean);
    if (list.length < 1 || list.length > 15) throw bad('give 1 to 15 requirements, one per line');
    list.forEach((r, i) => { if (r.length < 5 || r.length > 600) throw bad('requirement R' + (i + 1) + ' needs 5 to 600 characters'); });
    return list;
  }
  function taskFields(b) {
    return {
      domain_id: v.str(b.domain_id, 'domain_id', 2, 60),
      also_open_to: v.strArr(b.also_open_to, 'also_open_to', 13, 60),
      title: v.str(b.title, 'title', 5, 160),
      summary: v.str(b.summary, 'summary', 10, 400),
      instructions: v.str(b.instructions, 'problem statement', 20, 20000),
      context: v.optStr(b.context, 'context', 20000) || '',
      requirements: requirementList(b.requirements),
      examples: v.optStr(b.examples, 'examples', 20000) || '',
      constraints: v.optStr(b.constraints, 'constraints', 4000) || '',
      reviewer_notes: v.optStr(b.reviewer_notes, 'reviewer notes', 8000) || '',
      deliverable: v.str(b.deliverable, 'deliverable', 10, 4000),
      required_files: v.strArr(b.required_files, 'required_files', 20, 200),
      rubric: rubricList(b.rubric),
      kind: b.kind === undefined ? 'practice' : v.oneOf(b.kind, 'kind', ['practice', 'project', 'starter']),
      project_id: b.project_id ? v.uuid(b.project_id, 'project_id') : null,
      confidential: b.confidential === undefined ? false : v.bool(b.confidential, 'confidential'),
      // 2.6.2: paid work is priced by the hour ($25 to $70); the database works out the pay from the rate and the estimated minutes.
      // Leave the rate out to use the level's default; client work already open keeps its quoted pay.
      rate_cents: b.kind === 'starter' || b.rate_cents === undefined || b.rate_cents === null ? null : v.int(b.rate_cents, 'rate_cents', 2500, 7000),
      level: v.oneOf(b.level, 'level', ['basic', 'standard', 'advanced', 'expert']),
      hours_allowed: v.int(b.hours_allowed === undefined || b.hours_allowed === null ? 48 : b.hours_allowed, 'hours_allowed', 2, b.kind === 'project' ? 720 : 168),
      est_minutes: v.int(b.est_minutes === undefined || b.est_minutes === null ? 60 : b.est_minutes, 'est_minutes', 10, 1200),
    };
  }
  const workerView = (r) => { if (!r) return r; const { suggested_score, reviewer_notes, model, usage, backup_reason, second_opinion, first_reading, ...rest } = r; return rest; };
  async function myClaim(ctx, id) {
    const work = await asUser(ctx, (tx) => tx.value('select app.my_task_work()'));
    const c = (work.claims || []).find((x) => x.id === id);
    if (!c) throw new HttpError(404, 'claim not found');
    return c;
  }

  route('GET', '/tasks/public', 'public', async () => db.asAnon((tx) => tx.value('select app.task_public_stats()')));

  // ---------- 2.7: Task Check (public, no sign-in) ----------
  // The visitor is a salted hash of the network address (never the address itself); it only counts free checks per day.
  const checkSalt = String(config.checkSalt || 'cupel-task-check');
  const visitorOf = (h) => createHash('sha256').update(checkSalt + ':' + String(h['x-nf-client-connection-ip'] || String(h['x-forwarded-for'] || '').split(',')[0] || 'unknown').trim()).digest('hex');
  const kickFor = (id) => createHash('sha256').update(checkSalt + ':kick:' + id).digest('hex').slice(0, 32);
  route('GET', '/check/examples', 'public', async () => Object.entries(CHECK_EXAMPLES).map(([id, x]) => ({ id, title: x.title, kind: x.kind, statement: x.statement, tests: x.tests || '', rubric: x.rubric || '', solution: x.solution || '', notes: x.notes || '' })));
  route('POST', '/check', 'public', async (ctx) => {
    const b = ctx.body;
    if (!ai || !ai.configured || !ai.checkTask) throw new HttpError(503, 'The task check is not available right now. Try again later, or request an audit.');
    if (typeof b.website === 'string' && b.website.trim()) throw bad('the form could not be sent');   // a field people never see; bots fill it
    let kind; let input; let example = null;
    if (b.example !== undefined && b.example !== null) {
      example = v.str(b.example, 'example', 2, 40);
      const x = CHECK_EXAMPLES[example]; if (!x) throw bad('no such example');
      kind = x.kind; input = { statement: x.statement, tests: x.tests || '', rubric: x.rubric || '', solution: x.solution || '', notes: x.notes || '' };
    } else {
      if (b.consent !== true) throw bad('Confirm that you may share this item with the checker.');
      kind = v.oneOf(b.kind, 'kind', Object.keys(CHECK_KINDS));
      const opt = (k, max) => (b[k] === undefined || b[k] === null || String(b[k]).trim() === '' ? '' : v.str(b[k], k, 1, max));
      input = { statement: v.str(b.statement, 'the task or question', 30, 20000), tests: opt('tests', 20000), rubric: opt('rubric', 20000), solution: opt('solution', 20000), notes: opt('notes', 4000) };
      if (Object.values(input).reduce((n, x) => n + x.length, 0) > 40000) throw bad('That is too long for one check: keep it under 40,000 characters in all.');
    }
    if (!example && b.ai === 'deepseek' && dsOn() && (await aiSettings()).check_deepseek) input._ai = 'deepseek';   // 2.8: what the page told the visitor
    const r = await db.asService((tx) => tx.value('select app.create_task_check($1::text, $2::text, $3::jsonb, $4::text, $5::text)', [visitorOf(ctx.headers), kind, J(input), example, CHECK_VERSION]));
    return { id: r.id, cached: r.cached, left: r.left === undefined ? null : r.left, kick: kickFor(r.id) };
  }, { maxBody: 120_000 });
  route('GET', '/check/:id', 'public', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'id');
    const r = await db.asService((tx) => tx.value('select app.get_task_check($1::uuid)', [id]));
    if (!r) throw new HttpError(404, 'This report has expired (reports are kept for 24 hours) or does not exist.');
    return r;
  });
  route('GET', '/admin/check-stats', 'user', (ctx) => asUser(ctx, async (tx) => ({ ...(await tx.value('select app.task_check_stats()')), errors: await tx.value('select app.task_check_errors()') })));
  route('POST', '/admin/check-caps', 'user', async (ctx) => {
    const daily = v.int(ctx.body.daily, 'daily', 0, 2000); const visitor = v.int(ctx.body.visitor, 'visitor', 0, 50);
    await asUser(ctx, (tx) => tx.value('select app.set_check_caps($1::int, $2::int)', [daily, visitor]));
    return { ok: true };
  });
  route('GET', '/tasks', 'user', (ctx) => asUser(ctx, (tx) => tx.value('select app.task_pool()')));
  route('GET', '/tasks/mine', 'user', async (ctx) => {
    const w = await asUser(ctx, (tx) => tx.value('select app.my_task_work()'));
    const ids = ((w && w.claims) || []).map((c) => c.task && c.task.id).filter(Boolean);
    if (ids.length) { const m = await svc('select app.ai_help_map($1::uuid[])', [ids]); for (const c of w.claims) c.ai_help = Boolean(c.task && m[c.task.id]); }   // 2.8
    return w;
  });
  route('POST', '/tasks/terms', 'user', async (ctx) => {
    const version = v.str(ctx.body.version, 'version', 3, 40);
    await asUser(ctx, (tx) => tx.value('select app.accept_task_terms($1::text)', [version]));
    return { ok: true };
  });
  route('POST', '/tasks/:id/claim', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task');
    // 2.8: paid work needs somewhere to send the pay first (starter tasks are free)
    if (await svc('select app.needs_payout_details($1::uuid, $2::uuid)', [id, ctx.user.sub])) {
      throw bad('add how you want to be paid (your PayPal link or email, or your M-PESA number) under "How you get paid" before taking paid work');
    }
    const ack = ctx.body && ctx.body.confidential_ack === true;
    const claim = await asUser(ctx, (tx) => tx.value('select app.claim_paid_task($1::uuid, $2::boolean)', [id, ack]));
    return { claim_id: claim };
  });
  route('POST', '/tasks/claims/:id/release', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'claim');
    await asUser(ctx, (tx) => tx.value('select app.release_task_claim($1::uuid)', [id]));
    return { ok: true };
  });
  // run the checks without submitting
  route('POST', '/tasks/claims/:id/check', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'claim');
    const fileName = v.str(ctx.body.file_name, 'file_name', 1, 200);
    const buf = fileB64(ctx.body.data_b64, 'data_b64', MAX_ZIP_BYTES + 1024 * 1024);
    const c = await myClaim(ctx, id);
    const { manifest, root, ...pub } = taskChecks({ buf, fileName, requiredFiles: c.task.required_files });
    return { ...pub, files: manifest.length };
  }, ZIP_BODY);
  // the full check before submission: the file checks, then the automatic reading of every requirement (10 readings per task)
  const PRECHECKS_PER_TASK = 10;
  const readingsFor = (c) => (c.task && c.task.kind === 'starter' ? 3 : PRECHECKS_PER_TASK);   // free starter work: 3 readings, to keep the cost down
  route('POST', '/tasks/claims/:id/precheck', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'claim');
    const fileName = v.str(ctx.body.file_name, 'file_name', 1, 200);
    const buf = fileB64(ctx.body.data_b64, 'data_b64', MAX_ZIP_BYTES + 1024 * 1024);
    const c = await myClaim(ctx, id);
    if (!['active', 'changes'].includes(c.status)) throw bad('this task is not waiting for your work');
    const { manifest, root, ...pub } = taskChecks({ buf, fileName, requiredFiles: c.task.required_files });
    if (!pub.ok) return { ready: false, checks: pub, ai_status: 'skipped', not_met: [], checks_used: c.checks_used };
    const sha = createHash('sha256').update(buf).digest('hex');
    let status = 'off'; let result = null; let message;
    const aiOk = await db.asService((tx) => tx.value('select app.ai_allowed_for_claim($1::uuid)', [id]));
    if (!aiOk) message = 'Off for this client work: the business has not allowed AI checks, so Cupel reviews your work by hand.';
    if (ai && ai.configured && aiOk) {
      if (c.checks_used >= readingsFor(c)) status = 'limit';
      else {
        let text = { files: [], skipped: [] }; try { text = textForReview(buf); } catch { /* the model sees the file list only */ }
        const solution = await db.asService((tx) => tx.value('select app.task_solution_for_review($1::uuid)', [c.task.id]));
        const route = routeFor(await aiSettings(), 'first', await svc('select app.expert_work_claim($1::uuid)', [id]));
        try { result = await ai.firstLook({ task: c.task, files: text.files, skipped: text.skipped, manifest, note: '', solution }, route); status = 'done'; }
        catch (e) { log.warn && log.warn('full check failed:', e && e.message); status = 'failed'; result = { error: String((e && e.message) || 'failed').slice(0, 200) }; }
      }
    }
    await db.asService((tx) => tx.value('select app.store_task_precheck($1::uuid, $2::text, $3::jsonb, $4::text, $5::jsonb)', [id, sha, J(pub), status, result === null ? null : J(result)]));
    const notMet = status === 'done' ? (result.requirements || []).filter((r) => r.verdict === 'not_met').map((r) => r.id) : [];
    return { ready: true, checks: pub, sha256: sha, ai_status: status, ai: status === 'done' ? workerView(result) : null, not_met: notMet, ...(message ? { message } : {}),
      checks_used: c.checks_used + (status === 'done' || status === 'failed' ? 1 : 0), checks_allowed: readingsFor(c),
      message: status === 'failed' ? 'The automatic reading did not work this time (' + result.error + '). You can try again, or submit: Cupel reviews every submission.'
        : status === 'limit' ? 'You have used the ' + readingsFor(c) + ' automatic readings for this task. The file checks still run, and you can submit.' : null };
  }, ZIP_BODY);
  // Cupel 2.4.1 and 2.4.3: starter work and paid calibration work are decided automatically from the model's reading of
  // the exact work handed in, so the expert gets the result at once. Client work is always reviewed by Cupel.
  // Starter: accepted (with the model's score) when every requirement reads as met (at most one it cannot tell), the score
  //   is at least 3 and the model is not unsure; otherwise sent back with what to fix.
  // Paid calibration (stricter, because pay is recorded): accepted only when every requirement reads as met, none it
  //   cannot tell, the score is at least 3 and the model is highly confident; sent back when it names a requirement not or
  //   only partly met; anything else is left for Cupel.
  // Always left for Cupel: an unsure reading, a failed one, or one the expert argued with (an explanation for a
  // requirement it doubted).
  const money$ = (c) => '$' + (c / 100).toFixed(2);
  function autoDecision(r, overrides, kind) {
    if (!r || !Number.isInteger(r.suggested_score) || r.confidence === 'low') return null;
    const reqs = r.requirements || [];
    const gaps = reqs.filter((x) => x.verdict === 'not_met' || x.verdict === 'partly');
    const unsure = reqs.filter((x) => x.verdict === 'cannot_tell');
    if (gaps.some((x) => overrides && typeof overrides[x.id] === 'string' && overrides[x.id].trim())) return null;
    if (kind === 'starter') {
      if (!gaps.length && unsure.length <= 1 && r.suggested_score >= 3) return { decision: 'accepted', score: r.suggested_score, gaps, unsure };
      return { decision: 'changes', score: null, gaps, unsure };
    }
    if (!gaps.length && !unsure.length && r.suggested_score >= 3 && r.confidence === 'high') return { decision: 'accepted', score: r.suggested_score, gaps, unsure };
    if (gaps.length) return { decision: 'changes', score: null, gaps, unsure };
    return null;
  }
  function autoFeedback(d, r, kind, payCents) {
    const parts = ["Reviewed automatically by Cupel's checker. " + (r.summary || '')];
    const issues = (r.issues || []).map((x) => '- ' + x);
    if (d.decision === 'accepted') {
      parts.push('Accepted with a score of ' + d.score + ' of 5.' + (kind === 'practice' && payCents ? ' ' + money$(payCents) + ' is added to your balance.' : ''));
      if (issues.length) parts.push('To do even better next time:\n' + issues.join('\n'));
    } else {
      const fix = [...d.gaps.map((x) => '- ' + x.id + ' (' + (x.verdict === 'partly' ? 'partly met' : 'not met') + '): ' + (x.note || 'see the task')), ...issues];
      parts.push('Not accepted yet. Fix these and hand it in again within 72 hours:\n' + (fix.length ? fix.join('\n') : '- The work meets the requirements on paper but is not yet at the standard (below 3 of 5). Read the criteria again and improve it.'));
      parts.push('If you think the reading is wrong about a requirement, explain why in the box the full check shows; Cupel then reviews it by hand.');
    }
    return parts.join('\n\n').slice(0, 3800);
  }
  // 2.5.3: the decision after the second, stronger reading. Claude decides; only paid work it still cannot confirm goes to Cupel.
  function finalDecision(r, kind) {
    if (!r || !Number.isInteger(r.suggested_score)) return null;
    const reqs = r.requirements || [];
    const gaps = reqs.filter((x) => x.verdict === 'not_met' || x.verdict === 'partly');
    const unsure = reqs.filter((x) => x.verdict === 'cannot_tell');
    if (gaps.length || r.suggested_score < 3) return { decision: 'changes', score: null, gaps, unsure };
    if (kind === 'practice' && (r.confidence === 'low' || unsure.length > 1)) return null;
    return { decision: 'accepted', score: r.suggested_score, gaps, unsure };
  }
  // the automatic review of one starter or calibration submission: the first reading decides when it clearly accepts; otherwise (unsure,
  // argued, or it would send the work back) the strong model reads it again with the worker's explanations, and that reading decides.
  // A failed reading throws, so the queue tries again later.
  async function autoReviewWork(sid, kind, payCents) {
    if (!ai || !ai.configured || !['starter', 'practice'].includes(kind)) return null;
    if (!(await db.asService((tx) => tx.value('select app.ai_allowed_for_submission($1::uuid)', [sid])))) return null;
    if (!(await db.asService((tx) => tx.value('select app.auto_review_on($1::text)', [kind])))) return null;
    const inp = await db.asService((tx) => tx.value('select app.task_ai_inputs($1::uuid)', [sid]));
    if (!inp) return null;
    const set = await aiSettings();
    const expert = await svc('select app.expert_work_submission($1::uuid)', [sid]);
    const store = (status, result) => db.asService((tx) => tx.value('select app.store_task_ai($1::uuid, $2::text, $3::jsonb)', [sid, status, result === null ? null : J(result)]));
    let text = { files: [], skipped: [] };
    try { if (inp.file_b64) text = textForReview(Buffer.from(inp.file_b64, 'base64')); } catch { /* the model sees the file list only */ }
    const solution = await db.asService((tx) => tx.value('select app.task_solution_for_submission($1::uuid)', [sid]));
    const read = async (strong, route) => {
      try { return await ai.firstLook({ task: inp.task, files: text.files, skipped: text.skipped, manifest: inp.manifest, note: inp.note, solution, overrides: inp.overrides, strong }, route); }
      catch (e) { await store('failed', { error: String((e && e.message) || 'failed').slice(0, 200) }); throw e; }
    };
    let r = inp.ai_status === 'done' && inp.ai_result && !inp.ai_result.error ? inp.ai_result : null;
    if (!r) { r = await read(false, routeFor(set, 'first', expert)); await store('done', r); }
    let d = autoDecision(r, inp.overrides, kind);
    // 2.8: a quick first reading by DeepSeek may settle a free starter task, but paid work is decided by the strong reading
    if (!d || d.decision !== 'accepted' || (kind === 'practice' && r.provider === 'deepseek')) {
      const r1 = r;
      r = await read(true, routeFor(set, 'strong', expert));
      r = { ...r, first_reading: { model: r1.model, provider: r1.provider || 'claude', suggested_score: r1.suggested_score, confidence: r1.confidence } };
      await store('done', r);
      d = finalDecision(r, kind);
    }
    if (!d) return { decision: 'cupel' };
    // 2.8: the second opinion on paid calibration work: the other provider reads it too; if it reaches another decision, Cupel decides
    if (kind === 'practice' && expert && set.second_opinion && canSecond(r.provider || 'claude')) {
      const other = otherOf(r.provider || 'claude');
      let so;
      try {
        const r2 = await ai.firstLook({ task: inp.task, files: text.files, skipped: text.skipped, manifest: inp.manifest, note: inp.note, solution, overrides: inp.overrides, strong: true }, { use: other, backup: null });
        const d2 = finalDecision(r2, kind);
        so = { provider: other, model: r2.model, decision: d2 ? d2.decision : 'unsure', suggested_score: r2.suggested_score, confidence: r2.confidence, summary: r2.summary,
          gaps: d2 ? d2.gaps.map((x) => x.id) : [], agrees: Boolean(d2 && d2.decision === d.decision) };
      } catch (e) { so = { provider: other, error: String((e && e.message) || 'failed').slice(0, 200), agrees: null }; }
      r = { ...r, second_opinion: so };
      await store('done', r);
      if (so.agrees === false) return { decision: 'cupel', held: 'the two readings disagree (' + PROVIDER_NAMES[r.provider || 'claude'] + ': ' + d.decision + ', ' + PROVIDER_NAMES[other] + ': ' + so.decision + ')' };
    }
    const fn = kind === 'starter' ? 'app.auto_review_starter' : 'app.auto_review_paid';
    const out = await db.asService((tx) => tx.value('select ' + fn + '($1::uuid, $2::text, $3::int, $4::text)', [sid, d.decision, d.score, autoFeedback(d, r, kind, payCents)]));
    return ['accepted', 'changes', 'rejected'].includes(out) ? { decision: out, score: out === 'accepted' ? d.score : null, pay_cents: out === 'accepted' && kind === 'practice' ? payCents : null } : { decision: 'cupel' };
  }
  // ---------- 2.6: assessments graded and decided by Claude ----------
  const svc = (sql, args = []) => db.asService((tx) => tx.value(sql, args));
  function objectiveScore(c, found, falseClaims) {   // the defect-detection criterion from the defects found (bands), less false claims
    let band = 0; (c.bands || []).forEach((t, i) => { if (found >= t) band = i + 1; });
    if (falseClaims > 0 && band === 4) band = 3;
    return Math.max(0, band - Math.floor(falseClaims / 2));
  }
  const weightedOf = (rubric, scores) => { let w = 0; let s = 0; for (const c of rubric) { w += Number(c.weight); s += Number(c.weight) * Number(scores[c.id]); } return w ? s / w : 0; };
  // the outcome as app.record_assessment_grading decides it: the weighted score reaches the pass line and no objective criterion is below its floor
  function outcomeOf(rubric, rules, scores) {
    const w = weightedOf(rubric, scores);
    const objMin = Math.min(4, ...rubric.filter((c) => c.objective).map((c) => Number(scores[c.id])));
    return w >= Number(rules.verified_min) && objMin >= Number(rules.objective_min) ? 'pass' : 'fail';
  }
  async function gradeAssessmentWork(aid) {
    if (!ai || !ai.configured || typeof ai.gradeAssessment !== 'function') return null;
    if (!(await svc('select app.assessment_auto_on()'))) return null;
    const inp = await svc('select app.assessment_grading_inputs($1::uuid)', [aid]);
    if (!inp) return null;
    if (!inp.key || !Array.isArray(inp.key.defects)) throw new Error('this assessment has no answer key to grade against');
    const set = await aiSettings();
    const route = routeFor(set, 'grade', true);   // an assessment is the candidate's own work: expert work
    const tpl = inp.template; const rubric = tpl.rubric || []; const rules = tpl.pass_rules || {};
    const fix = (g) => { const sc = { ...g.scores }; for (const c of rubric) if (c.objective && Array.isArray(c.bands)) sc[c.id] = objectiveScore(c, g.found.length, g.false_claims.length); return { ...g, scores: sc }; };
    const g1 = fix(await ai.gradeAssessment({ template: tpl, key: inp.key, answers: inp.answers }, route));
    const w1 = weightedOf(rubric, g1.scores);
    const near = Math.abs(w1 - Number(rules.verified_min || 2.6)) <= 0.3 || Math.abs(w1 - Number(rules.senior_min || 3.2)) <= 0.15 || g1.confidence === 'low';
    const brief = (g) => ({ scores: g.scores, found: g.found, false_claims: g.false_claims, notes: g.notes, summary: g.summary, confidence: g.confidence, model: g.model, provider: g.provider || 'claude',
      ...(g.backup_for ? { backup_for: g.backup_for } : {}) });
    let fin = g1; const detail = [brief(g1)];
    if (near) {   // close to the line, or unsure: an independent second grading, averaged like two reviewers
      const g2 = fix(await ai.gradeAssessment({ template: tpl, key: inp.key, answers: inp.answers, second: true }, route));
      detail.push(brief(g2));
      const scores = {}; for (const c of rubric) scores[c.id] = (g1.scores[c.id] + g2.scores[c.id]) / 2;
      const rank = { low: 0, medium: 1, high: 2 };
      fin = { ...g1, scores, found: [...new Set([...g1.found, ...g2.found])], false_claims: g1.false_claims.length >= g2.false_claims.length ? g1.false_claims : g2.false_claims,
        summary: 'First grading: ' + g1.summary + ' Second grading: ' + g2.summary, confidence: rank[g2.confidence] < rank[g1.confidence] ? g2.confidence : g1.confidence };
    }
    // 2.8: the second opinion: the other provider grades it independently; if the outcome differs, Cupel decides (the assessment is held)
    const decider = g1.provider || 'claude';
    if (set.second_opinion && canSecond(decider) && rubric.length) {
      const other = otherOf(decider);
      const outcome = outcomeOf(rubric, rules, fin.scores);
      try {
        const gs = fix(await ai.gradeAssessment({ template: tpl, key: inp.key, answers: inp.answers, second: true }, { use: other, backup: null }));
        const os = outcomeOf(rubric, rules, gs.scores);
        detail.push({ ...brief(gs), second_opinion: true, outcome: os, agrees: os === outcome });
        if (os !== outcome) {
          const why = 'the two graders disagree: ' + PROVIDER_NAMES[decider] + ' ' + outcome + ' (' + weightedOf(rubric, fin.scores).toFixed(2) + '), ' + PROVIDER_NAMES[other] + ' ' + os + ' (' + weightedOf(rubric, gs.scores).toFixed(2) + ')';
          await svc('select app.hold_assessment_grading($1::uuid, $2::jsonb)', [aid, J({ reason: why, readings: detail, at: new Date().toISOString() })]);
          return { outcome: null, held: why };
        }
      } catch (e) { detail.push({ second_opinion: true, provider: other, error: String((e && e.message) || 'failed').slice(0, 200) }); }
    }
    return svc('select app.record_assessment_grading($1::uuid, $2::jsonb, $3::text[], $4::jsonb, $5::jsonb, $6::text, $7::text, $8::text, $9::int, $10::text, $11::jsonb)',
      [aid, J(fin.scores), fin.found, J(fin.false_claims), J(fin.notes), fin.summary, fin.feedback, fin.confidence, Math.min(3, detail.filter((x) => x.scores).length), g1.model || null, J(detail)]);
  }
  // the queue: one item at a time until it is empty, the budget runs out or max items are done. Run by the background function
  // (started by the workspace after a hand-in, and by the sweep every 5 minutes). Never throws.
  // 2.7: the Task Check worker (the background function): takes waiting checks one by one, asks Claude, records the report and deletes
  // what was pasted. Also clears old reports. Safe to start twice: each check is taken by one run.
  async function runTaskChecks({ max = 20, budgetMs = 12 * 60_000 } = {}) {
    const started = Date.now(); let done = 0;
    try { await db.asService((tx) => tx.value('select app.purge_task_checks()')); } catch (e) { log.error && log.error('check purge', e && e.message); }
    if (!ai || !ai.configured || !ai.checkTask) return { done };
    const set = await aiSettings();
    while (done < max && Date.now() - started < budgetMs) {
      const job = await db.asService((tx) => tx.value('select app.next_task_check()'));
      if (!job) break;
      try {
        const { _ai, ...input } = job.input || {};
        // a pasted item goes to DeepSeek only when the page said so when it was sent and the switch is still on; the built-in examples
        // are Cupel's own text, so they may use the backup
        const route = job.example ? { use: 'claude', backup: set.backup && dsOn() ? 'deepseek' : null }
          : _ai === 'deepseek' && set.check_deepseek && dsOn() ? { use: 'deepseek', backup: 'claude' } : { use: 'claude', backup: null };
        const r = await ai.checkTask({ kind: job.kind, ...input }, route);
        const { model, usage, backup_reason, ...result } = r;
        await db.asService((tx) => tx.value('select app.finish_task_check($1::uuid, $2::jsonb, null, $3::text, $4::jsonb)', [job.id, J(result), model || null, J(usage || null)]));
      } catch (e) {
        const why = String((e && e.message) || 'the check failed').slice(0, 300);
        log.error && log.error('task check ' + job.id + ' attempt ' + job.attempt + ' failed: ' + why);   // shows in the function log; never the item
        await db.asService((tx) => tx.value('select app.finish_task_check($1::uuid, null, $2::text, null, null)', [job.id, why]));
      }
      done++;
    }
    return { done };
  }
  const checkKick = (id, kick) => typeof id === 'string' && UUID.test(id) && typeof kick === 'string' && kick === kickFor(id.toLowerCase());

  // 2.9: the frontier queue: one bundle review at a time by the strong model. A review starts only in the first minutes of a run, so it
  // finishes inside the background function's 15 minutes. Agent trials are run outside Netlify and recorded in Admin.
  async function runFrontierQueue({ max = 6, windowMs = 4 * 60_000 } = {}) {
    const started = Date.now(); const done = [];
    if (!frontier || !frontier.configured) return { ok: false, reason: 'frontier reviews are not configured', done };
    while (done.length < max && Date.now() - started < windowMs) {
      let job;
      try { job = await svc('select app.next_frontier_job()'); } catch (e) { log.error && log.error('frontier queue:', e && e.message); break; }
      if (!job) break;
      if (job.wait) { done.push({ wait: job.wait }); break; }
      const t = job.task;
      // 2.9.2: every call is recorded (DeepSeek's first, then Claude's), so both count toward the monthly cap
      const storeRuns = async (list) => { for (const r of list) { if (r) await svc('select app.frontier_store_run($1::uuid, $2::int, $3::jsonb)', [t.id, t.version, J(r)]); } };
      try {
        const second = await svc('select app.frontier_second_review_on()');
        const { review, run, runs } = await frontier.review(t, Buffer.from(job.bundle_b64, 'base64'), { second: second !== false });
        await storeRuns((runs || []).slice(0, -1));
        const nxt = await svc('select app.record_frontier_review($1::uuid, $2::int, $3::jsonb, $4::jsonb)', [t.id, t.version, J(review), J(run)]);
        done.push({ task: t.code, result: nxt });
      } catch (e) {
        const why = String((e && e.message) || 'failed').slice(0, 380);
        log.error && log.error('frontier ' + t.code + ' review failed: ' + why);   // never the bundle's content
        const all = (e && Array.isArray(e.runs) ? e.runs : [e && e.run]).filter(Boolean);
        const lastRun = all.length ? all[all.length - 1] : {};
        const run = { ...lastRun, model: lastRun.model || (frontier.reviewModel || ''), error: why };
        try { await storeRuns(all.slice(0, -1)); await svc('select app.frontier_job_failed($1::uuid, $2::int, $3::jsonb)', [t.id, t.version, J(run)]); } catch (e2) { log.error && log.error('frontier failure not recorded:', e2 && e2.message); }
        done.push({ task: t.code, error: why });
        if (/ 40[13] /.test(why)) break;   // the key is wrong or lacks access: stop; Cupel sees it in Admin
      }
    }
    return { ok: true, done };
  }

  // 2.9.9: the Task intake queue: DeepSeek reviews each new submission (what the agent sees only). A review starts only in the first minutes
  // of a run, so the background function ends inside its 15 minutes. A failed call is kept with its cost and tried again by the sweep.
  async function runIntakeQueue({ max = 8, windowMs = 6 * 60_000 } = {}) {
    const started = Date.now(); const done = [];
    if (!intakeReviewer || !intakeReviewer.configured) return { ok: false, reason: 'DeepSeek is not connected (DEEPSEEK_API_KEY)', done };
    while (done.length < max && Date.now() - started < windowMs) {
      let job;
      try { job = await svc('select app.next_intake_ai_job()'); } catch (e) { log.error && log.error('intake queue:', e && e.message); break; }
      if (!job) break;
      if (job.wait) { done.push({ wait: job.wait }); break; }
      const t = job.task;
      try {
        const { review, run } = await intakeReviewer.review(t, Buffer.from(job.bundle_b64, 'base64'));
        const applied = await svc('select app.record_intake_ai_review($1::uuid, $2::int, $3::jsonb, $4::jsonb)', [t.id, t.version, J(review), J(run)]);
        done.push({ task: t.code, verdict: review.verdict, applied });
      } catch (e) {
        const why = String((e && e.message) || 'failed').slice(0, 380);
        log.error && log.error('intake ' + t.code + ' review failed: ' + why);   // never the bundle's content
        try { await svc('select app.intake_ai_job_failed($1::uuid, $2::int, $3::jsonb)', [t.id, t.version, J({ ...(e && e.run ? e.run : {}), model: (e && e.run && e.run.model) || intakeReviewer.model, error: why })]); }
        catch (e2) { log.error && log.error('intake failure not recorded:', e2 && e2.message); }
        done.push({ task: t.code, error: why });
        if (/ 40[13]/.test(why)) break;   // the key is wrong or lacks access: stop; Cupel sees it in Admin
      }
    }
    return { ok: true, done };
  }

  // 2.9.14: the Secure systems queue: DeepSeek reviews each new version (the brief, task.toml, rationale.md, the Dockerfiles and the two
  // manifests). Like Task intake's: a review starts only in the first minutes of a run, and a failed call is kept and tried again.
  async function runSecureQueue({ max = 8, windowMs = 6 * 60_000 } = {}) {
    const started = Date.now(); const done = [];
    if (!secureReviewer || !secureReviewer.configured) return { ok: false, reason: 'DeepSeek is not connected (DEEPSEEK_API_KEY)', done };
    while (done.length < max && Date.now() - started < windowMs) {
      let job;
      try { job = await svc('select app.next_secure_ai_job()'); } catch (e) { log.error && log.error('secure queue:', e && e.message); break; }
      if (!job) break;
      if (job.wait) { done.push({ wait: job.wait }); break; }
      const t = job.task;
      try {
        const { review, run } = await secureReviewer.review(t, Buffer.from(job.bundle_b64, 'base64'));
        const applied = await svc('select app.record_secure_ai_review($1::uuid, $2::int, $3::jsonb, $4::jsonb)', [t.id, t.version, J(review), J(run)]);
        done.push({ task: t.code, verdict: review.verdict, applied });
      } catch (e) {
        const why = String((e && e.message) || 'failed').slice(0, 380);
        log.error && log.error('secure ' + t.code + ' review failed: ' + why);   // never the bundle's content
        try { await svc('select app.secure_ai_job_failed($1::uuid, $2::int, $3::jsonb)', [t.id, t.version, J({ ...(e && e.run ? e.run : {}), model: (e && e.run && e.run.model) || secureReviewer.model, error: why })]); }
        catch (e2) { log.error && log.error('secure failure not recorded:', e2 && e2.message); }
        done.push({ task: t.code, error: why });
        if (/ 40[13]/.test(why)) break;
      }
    }
    return { ok: true, done };
  }

  async function runReviewQueue({ max = 25, budgetMs = 12 * 60_000 } = {}) {
    const started = Date.now(); const done = [];
    if (!ai || !ai.configured) return { ok: false, reason: 'the automatic reading is not switched on', done };
    try {
      while (done.length < max && Date.now() - started < budgetMs) {
        const item = await db.asService((tx) => tx.value('select app.next_auto_review()'));
        if (!item) break;
        const finish = (state, err) => db.asService((tx) => tx.value('select app.finish_auto_review($1::uuid, $2::text, $3::text)', [item.id, state, err || null]));
        try {
          const r = await autoReviewWork(item.id, item.kind, item.pay_cents);
          const state = !r ? 'skipped' : r.decision === 'cupel' ? 'cupel' : 'done';
          await finish(state); done.push({ id: item.id, decision: r ? r.decision : 'skipped' });
        } catch (e) {
          log.warn && log.warn('automatic review failed (try ' + item.attempt + '):', e && e.message);
          await finish('failed', String((e && e.message) || 'failed')); done.push({ id: item.id, decision: 'failed' });
        }
      }
      while (done.length < max && Date.now() - started < budgetMs) {   // 2.6: then assessments
        const item = await svc('select app.next_assessment_grading()');
        if (!item) break;
        const finish = (state, err) => svc('select app.finish_assessment_grading($1::uuid, $2::text, $3::text)', [item.assignment_id, state, err || null]);
        try {
          const r = await gradeAssessmentWork(item.assignment_id);
          await finish(r && r.outcome ? 'done' : r && r.held ? 'cupel' : 'skipped');
          done.push({ assignment: item.assignment_id, decision: r && r.outcome ? r.outcome : r && r.held ? 'cupel' : 'skipped', score: r && r.score, passport: r && r.passport });
        } catch (e) {
          log.warn && log.warn('automatic grading failed (try ' + item.attempt + '):', e && e.message);
          await finish('failed', String((e && e.message) || 'failed')); done.push({ assignment: item.assignment_id, decision: 'failed' });
        }
      }
    } catch (e) { log.error && log.error('review queue stopped:', e && e.message); return { ok: false, reason: String((e && e.message) || 'failed'), done }; }
    return { ok: true, done };
  }
  route('POST', '/tasks/claims/:id/submit', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'claim');
    if (ctx.body.ai_policy !== true) throw bad('confirm that you followed the AI-use policy (getcupel.com/ai-policy) to submit');
    const fileName = v.str(ctx.body.file_name, 'file_name', 5, 200);
    const note = v.optStr(ctx.body.note, 'note', 2000) || '';
    const overrides = ctx.body.overrides === undefined || ctx.body.overrides === null ? {} : v.obj(ctx.body.overrides, 'overrides', 20_000);
    for (const [k, val] of Object.entries(overrides)) if (!/^R\d{1,2}$/.test(k) || typeof val !== 'string' || val.length > 1000) throw bad('explanations are short texts keyed by requirement (R1, R2, ...)');
    const buf = fileB64(ctx.body.data_b64, 'data_b64', MAX_ZIP_BYTES + 1024 * 1024);
    const c = await myClaim(ctx, id);
    if (!['active', 'changes'].includes(c.status)) throw bad('this task is not waiting for your work');
    // 2.8: the declaration. AI tools are allowed on paid calibration tasks, and on client work whose business allowed AI help; then the
    // expert names them and confirms they checked, ran and rewrote the work. Starter tasks are done without AI tools.
    const aiUsed = ctx.body.ai_used === true;
    let tools = '';
    if (aiUsed) {
      const helpOk = await svc('select app.ai_help_allowed_for_task($1::uuid)', [c.task.id]);
      if (!helpOk) throw bad(c.task.kind === 'starter' ? 'starter tasks are done without AI tools: they count towards a passport, which shows your own skill'
        : 'the business has not allowed AI help on this work, so it is done without AI tools');
      tools = v.str(ctx.body.tools, 'tools', 3, 500);
      if (ctx.body.ai_checked !== true) throw bad('confirm that you checked every part, ran any code yourself and put the work in your own words');
    }
    const { manifest, root, ...pub } = taskChecks({ buf, fileName, requiredFiles: c.task.required_files });
    if (!pub.ok) { const e = new HttpError(400, 'fix the problems the checks found before submitting'); e.checks = pub; throw e; }
    const sid = await asUser(ctx, (tx) => tx.value('select app.submit_task_work($1::uuid, $2::text, $3::text, $4::jsonb, $5::jsonb, $6::text, $7::jsonb)',
      [id, fileName, buf.toString('base64'), J(manifest), J(pub), note, J(overrides)]));
    await db.asService((tx) => tx.value('select app.record_tools_declared($1::uuid, $2::boolean, $3::text)', [sid, aiUsed, tools]));
    let auto = null;   // 2.5.3: queued; the workspace starts the background run and shows the result when it is recorded
    if (ai && ai.configured && c.task && (c.task.kind === 'starter' || (c.task.kind === 'practice' && !c.client_work && !c.task.project_id))) {
      const on = await db.asService((tx) => tx.value('select app.auto_review_on($1::text)', [c.task.kind]));
      if (on && (await db.asService((tx) => tx.value('select app.queue_auto_review($1::uuid)', [sid])))) auto = { decision: 'queued' };
    }
    return { submission_id: sid, checks: pub, auto };
  }, ZIP_BODY);
  // the automatic first look: the worker (once a submission, up to three tries) or the owner (again: true runs it afresh)
  route('POST', '/tasks/submissions/:id/first-look', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'submission');
    const who = await asUser(ctx, async (tx) => ({ can: await tx.value('select app.can_run_task_ai($1::uuid)', [id]), admin: await tx.value('select app.is_admin()') }));
    if (!who.can) throw new HttpError(404, 'submission not found');
    const view = (r) => (who.admin ? r : workerView(r));
    const inp = await db.asService((tx) => tx.value('select app.task_ai_inputs($1::uuid)', [id]));
    if (!inp) throw new HttpError(404, 'submission not found');
    const again = who.admin && ctx.body && ctx.body.again === true;
    if (inp.ai_status === 'done' && !again) return { ai_status: 'done', ai: view(inp.ai_result) };
    const store = (status, result) => db.asService((tx) => tx.value('select app.store_task_ai($1::uuid, $2::text, $3::jsonb)', [id, status, result === null ? null : J(result)]));
    if (!ai || !ai.configured) { await store('off', null); return { ai_status: 'off' }; }
    if (!(await db.asService((tx) => tx.value('select app.ai_allowed_for_submission($1::uuid)', [id])))) {
      await store('off', null); return { ai_status: 'off', reason: 'client', message: 'The business has not allowed AI checks on this work: Cupel reviews it by hand.' };
    }
    if (inp.ai_attempts >= 3 && !who.admin) throw new HttpError(429, 'the first look was tried three times; the reviewer reads your work either way');
    let text = { files: [], skipped: [] };
    try { if (inp.file_b64) text = textForReview(Buffer.from(inp.file_b64, 'base64')); } catch { /* unreadable: the model sees the file list only */ }
    try {
      const solution = await db.asService((tx) => tx.value('select app.task_solution_for_submission($1::uuid)', [id]));
      const route = routeFor(await aiSettings(), 'first', await svc('select app.expert_work_submission($1::uuid)', [id]));
      const r = await ai.firstLook({ task: inp.task, files: text.files, skipped: text.skipped, manifest: inp.manifest, note: inp.note, solution }, route);
      await store('done', r);
      return { ai_status: 'done', ai: view(r) };
    } catch (e) {
      log.warn && log.warn('first look failed:', e && e.message);
      await store('failed', { error: String((e && e.message) || 'failed').slice(0, 200) });
      return { ai_status: 'failed', error: 'The automatic first look did not work this time (' + ((e && e.message) || 'error') + '). Your work is submitted; the reviewer reads it either way.' };
    }
  });
  // 2.5.3: where a hand-in is in the automatic review queue (its owner or an administrator)
  route('GET', '/tasks/submissions/:id/auto', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'submission');
    const can = await asUser(ctx, (tx) => tx.value('select app.can_run_task_ai($1::uuid)', [id]));
    if (!can) throw new HttpError(404, 'submission not found');
    return db.asService((tx) => tx.value('select app.auto_review_state($1::uuid)', [id]));
  });
  route('GET', '/tasks/files/:kind/:id', 'user', async (ctx) => {
    const kind = v.oneOf(ctx.params.kind, 'kind', ['submission', 'starter']);
    const id = v.uuid(ctx.params.id, 'file');
    return asUser(ctx, (tx) => tx.value('select app.task_file($1::text, $2::uuid)', [kind, id]));
  });
  // 2.8: how the expert wants to be paid, saved once (a PayPal link or email, and/or an M-PESA number, one as the default)
  route('GET', '/me/payout', 'user', (ctx) => asUser(ctx, (tx) => tx.value('select app.my_payout_details()')));
  route('PUT', '/me/payout', 'user', async (ctx) => {
    const paypal = v.optStr(ctx.body.paypal, 'paypal', 120) || null; const mpesa = v.optStr(ctx.body.mpesa, 'mpesa', 30) || null;
    const preferred = ctx.body.preferred === undefined || ctx.body.preferred === null || ctx.body.preferred === '' ? null : v.oneOf(ctx.body.preferred, 'preferred', ['paypal', 'mpesa']);
    return asUser(ctx, (tx) => tx.value('select app.set_payout_details($1::text, $2::text, $3::text)', [paypal, mpesa, preferred]));
  });
  route('POST', '/tasks/payouts', 'user', async (ctx) => {
    const method = ctx.body.method === undefined || ctx.body.method === null || ctx.body.method === '' ? null : v.oneOf(ctx.body.method, 'method', ['paypal', 'mpesa']);
    const dest = v.optStr(ctx.body.destination, 'destination', 120) || '';   // empty: the saved details
    const id = await asUser(ctx, (tx) => tx.value('select app.request_task_payout($1::text, $2::text)', [method, dest]));
    return { payout_id: id };
  });

  // the owner
  route('GET', '/admin/tasks', 'user', (ctx) => asUser(ctx, async (tx) => {
    await requireAdmin(tx);
    await tx.value('select app.purge_old_task_files()');
    const board = await tx.value('select app.admin_task_board()');
    const sids = (board.reviews || []).map((r) => r.submission_id);   // 2.8: each hand-in's declaration of AI tools
    if (sids.length) { const m = await svc('select app.submission_tools($1::uuid[])', [sids]); for (const r of board.reviews) r.tools = m[r.submission_id] || null; }
    return { ...board, projects: await tx.value('select app.task_project_choices()'), ai_first_look: Boolean(ai && ai.configured),
      auto_reviews: await tx.value('select app.admin_auto_reviews(40)'), starter_auto_review: await tx.value("select app.auto_review_on('starter')"), paid_auto_review: await tx.value("select app.auto_review_on('practice')"),
      extras: await tx.value('select app.admin_task_extras()'), ai_test_model: ai && ai.configured ? ai.testModel || null : null,
      auto_queue: await tx.value('select app.admin_auto_queue()'), ai_settings: await tx.value('select app.ai_settings()'),
      // 2.9.4: the frontier difficulty test, per task, and which solvers can be reached
      difficulty: await tx.value('select app.admin_task_difficulty()'), difficulty_providers: difficulty ? difficulty.providers() : { anthropic: false, openai: false } };
  }));
  // Cupel 2.5: the hidden solution (administrators only) and the Test with AI runs
  route('GET', '/admin/tasks/:id/solution', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task');
    return asUser(ctx, async (tx) => { await requireAdmin(tx); return tx.value('select app.admin_task_solution($1::uuid)', [id]); });
  });
  route('PUT', '/admin/tasks/:id/solution', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task');
    const solution = v.optStr(ctx.body.solution, 'solution', 120000) || '';
    const keys = ctx.body.key_values === undefined || ctx.body.key_values === null ? [] : v.strArr(ctx.body.key_values, 'key_values', 80, 200);
    await asUser(ctx, async (tx) => { await requireAdmin(tx); await tx.value('select app.save_task_solution($1::uuid, $2::text, $3::text[])', [id, solution, keys]); });
    return { ok: true };
  }, { maxBody: 400_000 });
  route('POST', '/admin/tasks/:id/ai-tests', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task');
    if (!ai || !ai.configured) throw new HttpError(503, 'the AI test needs the automatic reading: add ANTHROPIC_API_KEY in Netlify (Functions) and redeploy');
    await asUser(ctx, (tx) => requireAdmin(tx));
    if (!(await db.asService((tx) => tx.value('select app.ai_allowed_for_task($1::uuid)', [id])))) throw bad('this business has not allowed AI checks on its work, so its tasks are not sent to an AI model');
    const testId = await asUser(ctx, (tx) => tx.value('select app.start_ai_test($1::uuid)', [id]));
    return { test_id: testId, model: ai.testModel || null };
  });
  // ---------- 2.9.4: the frontier difficulty test ----------
  const reachable = () => Object.entries(difficulty ? difficulty.providers() : {}).filter(([, on]) => on).map(([k]) => k);
  route('GET', '/admin/difficulty', 'user', async (ctx) => {
    const out = await asUser(ctx, (tx) => tx.value('select app.admin_difficulty()'));
    return { ...out, providers: difficulty ? difficulty.providers() : { anthropic: false, openai: false }, grader: ai && ai.configured ? ai.testModel || null : null };
  });
  route('PATCH', '/admin/difficulty/settings', 'user', async (ctx) => {
    const b = ctx.body; const p = {};
    if (b.cap_cents !== undefined) p.cap_cents = v.int(b.cap_cents, 'the monthly cap', 0, 1000000);
    if (b.attempts !== undefined) p.attempts = v.int(b.attempts, 'the attempts per model', 1, 5);
    if (b.effort !== undefined) p.effort = v.oneOf(b.effort, 'the effort', ['high', 'xhigh', 'max']);
    if (b.gate !== undefined) p.gate = v.bool(b.gate, 'the gate');
    if (b.attempt_cap_cents !== undefined) p.attempt_cap_cents = v.int(b.attempt_cap_cents, 'the cap per attempt', 100, 100000);
    if (b.parallel !== undefined) p.parallel = v.int(b.parallel, 'the attempts at once', 1, 4);
    if (b.models !== undefined) {
      if (!Array.isArray(b.models) || !b.models.length || b.models.length > 4) throw bad('name one to four models');
      p.models = b.models.map((m, i) => {
        const model = v.str(m && m.model, 'model ' + (i + 1), 3, 60);
        if (!/^[a-z0-9][a-z0-9.-]{2,59}$/.test(model)) throw bad('name each model as its API id, for example claude-fable-5-2');
        const out = { provider: v.oneOf(m && m.provider, 'the provider of model ' + (i + 1), ['anthropic', 'openai']), model };
        if (m && m.effort) out.effort = v.oneOf(m.effort, 'the effort of model ' + (i + 1), ['high', 'xhigh', 'max']);
        if (m && m.cap_cents !== undefined && m.cap_cents !== null && m.cap_cents !== '') out.cap_cents = v.int(m.cap_cents, 'the cap per attempt of model ' + (i + 1), 100, 100000);
        return out;
      });
    }
    if (!Object.keys(p).length) throw bad('nothing to change');
    return asUser(ctx, async (tx) => { await tx.value('select app.set_difficulty_settings($1::jsonb)', [J(p)]); return tx.value('select app.difficulty_settings()'); });
  });
  route('POST', '/admin/tasks/:id/difficulty', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task');
    if (!ai || !ai.configured) throw new HttpError(503, 'the difficulty test needs Claude to grade the attempts: add ANTHROPIC_API_KEY in Netlify (Functions) and redeploy');
    const testId = await asUser(ctx, (tx) => tx.value('select app.start_difficulty_test($1::uuid, $2::text[])', [id, reachable()]));
    return { test_id: testId };
  });
  route('POST', '/admin/tasks/:id/difficulty-gate', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task'); const b = ctx.body;
    if (b.required === undefined && b.override === undefined) throw bad('nothing to change');
    await asUser(ctx, async (tx) => {
      if (b.required !== undefined) await tx.value('select app.set_difficulty_required($1::uuid, $2::boolean)', [id, v.bool(b.required, 'required')]);
      if (b.override !== undefined) await tx.value('select app.set_difficulty_override($1::uuid, $2::text)', [id, b.override === null || b.override === '' ? null : v.str(b.override, 'the reason', 10, 1000)]);
    });
    return { ok: true };
  });
  route('GET', '/admin/difficulty/:id', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'test');
    return asUser(ctx, (tx) => tx.value('select app.admin_difficulty_test($1::uuid)', [id]));
  });
  route('POST', '/admin/difficulty/:id/stop', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'test');
    await asUser(ctx, (tx) => tx.value('select app.stop_difficulty_test($1::uuid)', [id])); return { ok: true };
  });
  route('POST', '/admin/difficulty/runs/:id/resolve', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'attempt');
    await asUser(ctx, (tx) => tx.value('select app.resolve_difficulty_run($1::uuid, $2::text, $3::text)',
      [id, v.oneOf(ctx.body.outcome, 'outcome', ['solved', 'failed']), v.str(ctx.body.note, 'the reason', 10, 1000)]));
    return { ok: true };
  });
  // starter work handed in before the reading was switched on (or that failed): Cupel runs the automatic review on request
  route('POST', '/admin/tasks/submissions/:id/auto-review', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'submission');
    const waiting = await asUser(ctx, async (tx) => { await requireAdmin(tx); const b = await tx.value('select app.admin_task_board()'); return (b.reviews || []).find((r) => r.submission_id === id); });
    if (!waiting) throw new HttpError(404, 'this submission is not waiting for review');
    const kind = waiting.starter ? 'starter' : waiting.task && waiting.task.kind === 'practice' && !waiting.client_work && !waiting.task.project ? 'practice' : null;
    if (!kind) throw bad('client work is reviewed by Cupel: review it yourself');
    if (!ai || !ai.configured) throw new HttpError(503, 'the automatic reading is not switched on: add ANTHROPIC_API_KEY in Netlify (Functions) and redeploy');
    const queued = await db.asService((tx) => tx.value('select app.queue_auto_review($1::uuid)', [id]));
    return { decision: queued ? 'queued' : 'off' };
  });
  route('POST', '/admin/tasks/auto-review', 'user', async (ctx) => {
    const on = v.bool(ctx.body.on, 'on');
    const kind = ctx.body.kind === undefined ? 'starter' : v.oneOf(ctx.body.kind, 'kind', ['starter', 'practice']);
    await asUser(ctx, (tx) => tx.value('select app.set_auto_review($1::text, $2::boolean)', [kind, on]));
    return { ok: true, on, kind };
  });
  route('POST', '/admin/tasks/reviews/:id/overturn', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'review');
    const reason = v.str(ctx.body.reason, 'reason', 10, 1000);
    return asUser(ctx, (tx) => tx.value('select app.overturn_auto_review($1::uuid, $2::text)', [id, reason]));
  });
  route('POST', '/admin/tasks', 'user', async (ctx) => {
    const f = taskFields(ctx.body);
    const id = await asUser(ctx, (tx) => tx.value('select app.save_paid_task(null, $1::jsonb)', [J(f)]));
    return { id };
  });
  route('PUT', '/admin/tasks/:id', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task'); const f = taskFields(ctx.body);
    await asUser(ctx, (tx) => tx.value('select app.save_paid_task($1::uuid, $2::jsonb)', [id, J(f)]));
    return { id };
  });
  route('POST', '/admin/tasks/settings', 'user', async (ctx) => {
    const budget = v.int(ctx.body.monthly_budget_cents, 'monthly_budget_cents', 0, 10_000_000);
    const minp = v.int(ctx.body.min_payout_cents, 'min_payout_cents', 100, 100_000);
    await asUser(ctx, (tx) => tx.value('select app.set_task_settings($1::int, $2::int)', [budget, minp]));
    return { ok: true };
  });
  route('POST', '/admin/tasks/:id/status', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task'); const status = v.oneOf(ctx.body.status, 'status', ['draft', 'open', 'closed']);
    await asUser(ctx, (tx) => tx.value('select app.set_paid_task_status($1::uuid, $2::text)', [id, status]));
    return { ok: true };
  });
  route('POST', '/admin/tasks/:id/starter', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'task');
    if (ctx.body.remove === true) { await asUser(ctx, (tx) => tx.value('select app.set_task_starter($1::uuid, null, null)', [id])); return { ok: true }; }
    const name = v.str(ctx.body.file_name, 'file_name', 3, 200);
    const buf = fileB64(ctx.body.data_b64, 'data_b64');
    await asUser(ctx, (tx) => tx.value('select app.set_task_starter($1::uuid, $2::text, $3::text)', [id, name, buf.toString('base64')]));
    return { ok: true, size: buf.length };
  }, ZIP_BODY);
  route('POST', '/admin/tasks/submissions/:id/review', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'submission');
    const decision = v.oneOf(ctx.body.decision, 'decision', ['accepted', 'changes', 'rejected']);
    const score = v.optInt(ctx.body.score, 'score', 1, 5);
    const feedback = v.str(ctx.body.feedback, 'feedback', 5, 4000);
    const reopen = ctx.body.reopen === undefined ? true : v.bool(ctx.body.reopen, 'reopen');
    const clientNote = v.optStr(ctx.body.client_note, 'note for the business', 4000);
    await asUser(ctx, (tx) => tx.value('select app.review_task_submission($1::uuid, $2::text, $3::int, $4::text, $5::boolean, $6::text)', [id, decision, score, feedback, reopen, clientNote]));
    return { ok: true };
  });
  route('POST', '/admin/tasks/claims/:id/release', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'claim'); const reason = v.str(ctx.body.reason, 'reason', 5, 300);
    await asUser(ctx, (tx) => tx.value('select app.admin_release_task_claim($1::uuid, $2::text)', [id, reason]));
    return { ok: true };
  });
  route('POST', '/admin/tasks/payouts/:id/paid', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'payout'); const ref = v.str(ctx.body.reference, 'reference', 4, 80); const note = v.optStr(ctx.body.note, 'note', 500) || '';
    await asUser(ctx, (tx) => tx.value('select app.mark_task_payout_paid($1::uuid, $2::text, $3::text)', [id, ref, note]));
    return { ok: true };
  });
  route('POST', '/admin/tasks/payouts/:id/reject', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'payout'); const reason = v.str(ctx.body.reason, 'reason', 5, 500);
    await asUser(ctx, (tx) => tx.value('select app.reject_task_payout($1::uuid, $2::text)', [id, reason]));
    return { ok: true };
  });


  // ===== 2.3: business accounts and managed work (docs/v23-lifecycle.md) =====
  function businessProfile(b) {
    return { website: v.optStr(b.website, 'website', 300), country: v.str(b.country, 'country', 2, 60), billing_email: v.str(b.billing_email, 'billing email', 5, 200), about: v.optStr(b.about, 'about', 1000) || '',
      terms_version: v.optStr(b.terms_version, 'terms_version', 40) || '' };
  }
  function workFields(b, kind) {
    const s = v.obj(b.spec, 'spec', 120_000);
    const spec = kind === 'task' ? {
      summary: v.str(s.summary, 'summary', 10, 400), instructions: v.str(s.instructions, 'problem statement', 20, 20000), context: v.optStr(s.context, 'context', 8000) || '',
      requirements: requirementList(s.requirements), examples: v.optStr(s.examples, 'examples', 12000) || '', constraints: v.optStr(s.constraints, 'constraints', 4000) || '',
      deliverable: v.str(s.deliverable, 'what to hand in', 10, 4000), required_files: v.strArr(s.required_files, 'files', 20, 200),
      criteria: rubricList(s.criteria).map((c) => (c.weight ? c : { ...c, weight: 10 })),
    } : {
      summary: v.str(s.summary, 'summary', 10, 400), outcome: v.str(s.outcome, 'outcome', 30, 8000), scope: v.str(s.scope, 'scope and volume', 20, 8000),
      acceptance: v.str(s.acceptance, 'how you will judge it', 20, 4000), milestones: v.optStr(s.milestones, 'milestones', 4000) || '', context: v.optStr(s.context, 'context', 8000) || '',
    };
    return { kind, title: v.str(b.title, 'title', 5, 160), domain_id: v.str(b.domain_id, 'field', 2, 60), confidential: b.confidential === undefined ? true : v.bool(b.confidential, 'confidential'),
      wanted_by: b.wanted_by ? v.date(b.wanted_by, 'wanted by') : null, budget_cents: v.optInt(b.budget_cents, 'budget', 100, 10_000_000), spec };
  }
  const orderKind = (tx, id) => tx.value("select kind from app.projects where id = $1::uuid and kind in ('task', 'project')", [id]);

  route('POST', '/business', 'user', async (ctx) => {
    const name = v.str(ctx.body.name, 'business name', 2, 200);
    return { org_id: await asUser(ctx, (tx) => tx.value('select app.create_business($1::text, $2::jsonb)', [name, J(businessProfile(ctx.body))])) };
  });
  route('PUT', '/business/:id/profile', 'user', async (ctx) => {
    const org = v.uuid(ctx.params.id, 'business');
    await asUser(ctx, (tx) => tx.value('select app.update_business_profile($1::uuid, $2::jsonb)', [org, J(businessProfile(ctx.body))]));
    return { ok: true };
  });
  route('POST', '/business/:id/orders', 'user', async (ctx) => {
    const org = v.uuid(ctx.params.id, 'business');
    const f = workFields(ctx.body, v.oneOf(ctx.body.kind, 'kind', ['task', 'project']));
    return { id: await asUser(ctx, (tx) => tx.value('select app.save_work_order(null, $1::uuid, $2::jsonb)', [org, J(f)])) };
  });
  route('PUT', '/business/orders/:id', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'work');
    return asUser(ctx, async (tx) => {
      const kind = await orderKind(tx, id); if (!kind) throw new HttpError(404, 'work order not found');
      await tx.value('select app.save_work_order($1::uuid, null, $2::jsonb)', [id, J(workFields(ctx.body, kind))]);
      return { id };
    });
  });
  route('POST', '/business/orders/:id/attachment', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'work');
    if (ctx.body.remove === true) { await asUser(ctx, (tx) => tx.value('select app.set_work_attachment($1::uuid, null, null)', [id])); return { ok: true }; }
    const name = v.str(ctx.body.file_name, 'file_name', 3, 200);
    const buf = fileB64(ctx.body.data_b64, 'data_b64');
    await asUser(ctx, (tx) => tx.value('select app.set_work_attachment($1::uuid, $2::text, $3::text)', [id, name, buf.toString('base64')]));
    return { ok: true, size: buf.length };
  }, ZIP_BODY);
  route('GET', '/business/files/:kind/:id', 'user', async (ctx) => {
    const kind = v.oneOf(ctx.params.kind, 'kind', ['brief', 'delivery']); const id = v.uuid(ctx.params.id, 'file');
    return asUser(ctx, (tx) => tx.value('select app.work_file($1::text, $2::uuid)', [kind, id]));
  });
  for (const [path, fn] of [['submit', 'submit_work_order'], ['withdraw', 'withdraw_work_order']]) {
    route('POST', '/business/orders/:id/' + path, 'user', async (ctx) => {
      const id = v.uuid(ctx.params.id, 'work');
      await asUser(ctx, (tx) => tx.value(`select app.${fn}($1::uuid)`, [id]));
      return { ok: true };
    });
  }
  route('POST', '/business/orders/:id/cancel', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'work'); const reason = v.str(ctx.body.reason, 'reason', 5, 300);
    await asUser(ctx, (tx) => tx.value('select app.cancel_work_order($1::uuid, $2::text)', [id, reason]));
    return { ok: true };
  });
  route('POST', '/business/orders/:id/ai-checks', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'work'); const on = v.bool(ctx.body.on, 'on');
    await asUser(ctx, (tx) => tx.value('select app.set_work_ai_checks($1::uuid, $2::boolean)', [id, on]));
    return { ok: true, on };
  });
  route('POST', '/business/orders/:id/ai-help', 'user', async (ctx) => {   // 2.8: experts may use AI tools on this order (declared on each delivery)
    const id = v.uuid(ctx.params.id, 'work'); const on = v.bool(ctx.body.on, 'on');
    await asUser(ctx, (tx) => tx.value('select app.set_work_ai_help($1::uuid, $2::boolean)', [id, on]));
    return { ok: true, on };
  });
  route('POST', '/business/:id/terms', 'user', async (ctx) => {
    const org = v.uuid(ctx.params.id, 'business'); const version = v.str(ctx.body.version, 'version', 3, 40);
    await asUser(ctx, (tx) => tx.value('select app.accept_business_terms($1::uuid, $2::text)', [org, version]));
    return { ok: true };
  });
  route('POST', '/business/orders/:id/notes', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'work'); const text = v.str(ctx.body.text, 'note', 5, 2000);
    await asUser(ctx, (tx) => tx.value('select app.add_work_note($1::uuid, $2::text)', [id, text]));
    return { ok: true };
  });
  route('POST', '/business/deliveries/:id/appeal', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'delivery'); const reason = v.str(ctx.body.reason, 'reason', 50, 4000);
    const reqs = v.strArr(ctx.body.requirements, 'requirements', 15, 4);
    if (!reqs.length || !reqs.every((r) => /^R\d{1,2}$/.test(r))) throw bad('choose the requirement(s) the work does not meet');
    return { appeal_id: await asUser(ctx, (tx) => tx.value('select app.file_work_appeal($1::uuid, $2::text, $3::text[])', [id, reason, reqs])) };
  });
  route('POST', '/business/quotes/:id/decision', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'quote'); const accept = v.bool(ctx.body.accept, 'accept');
    const reason = accept ? '' : v.str(ctx.body.reason, 'reason', 5, 1000);
    const invoice = await asUser(ctx, (tx) => tx.value('select app.decide_work_quote($1::uuid, $2::boolean, $3::text)', [id, accept, reason]));
    return { ok: true, invoice };
  });
  route('POST', '/business/deliveries/:id/decision', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'delivery'); const accept = v.bool(ctx.body.accept, 'accept');
    const reason = accept ? '' : v.str(ctx.body.reason, 'reason', 30, 4000);
    const reqs = accept ? [] : v.strArr(ctx.body.requirements, 'requirements', 15, 4);
    if (!accept && !reqs.every((r) => /^R\d{1,2}$/.test(r))) throw bad('requirements are given as R1, R2 and so on');
    await asUser(ctx, (tx) => tx.value('select app.decide_work_delivery($1::uuid, $2::boolean, $3::text, $4::text[])', [id, accept, reason, reqs]));
    return { ok: true };
  });

  // Cupel's side
  route('GET', '/admin/work', 'user', (ctx) => asUser(ctx, async (tx) => { await requireAdmin(tx); return tx.value('select app.admin_work_board()'); }));
  route('GET', '/admin/work/ledger', 'user', (ctx) => asUser(ctx, async (tx) => { await requireAdmin(tx); return tx.value('select app.work_money_ledger()'); }));
  route('POST', '/admin/work/appeals/:id/decision', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'appeal'); const upheld = v.bool(ctx.body.upheld, 'upheld');
    const decision = v.str(ctx.body.decision, 'decision', 30, 4000); const cents = v.optInt(ctx.body.refund_cents, 'refund_cents', 0, 100_000_000) || 0;
    await asUser(ctx, (tx) => tx.value('select app.decide_work_appeal($1::uuid, $2::boolean, $3::text, $4::int)', [id, upheld, decision, cents]));
    return { ok: true };
  });
  route('POST', '/admin/work/deliveries/:id/reminder', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'delivery'); const day = v.int(ctx.body.day, 'day', 5, 6);
    await asUser(ctx, (tx) => tx.value('select app.mark_work_reminder($1::uuid, $2::int)', [id, day]));
    return { ok: true };
  });
  route('POST', '/admin/work/settings', 'user', async (ctx) => {
    const pct = v.int(ctx.body.fee_pct, 'fee_pct', 0, 100);
    await asUser(ctx, (tx) => tx.value('select app.set_work_fee($1::int)', [pct]));
    return { ok: true };
  });
  route('POST', '/admin/work/:id/return', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'work'); const note = v.str(ctx.body.note, 'note', 10, 4000);
    await asUser(ctx, (tx) => tx.value('select app.return_work_order($1::uuid, $2::text)', [id, note]));
    return { ok: true };
  });
  route('POST', '/admin/work/:id/decline', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'work'); const reason = v.str(ctx.body.reason, 'reason', 10, 1000);
    await asUser(ctx, (tx) => tx.value('select app.decline_work_order($1::uuid, $2::text)', [id, reason]));
    return { ok: true };
  });
  route('POST', '/admin/work/:id/task', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'work');
    return { id: await asUser(ctx, (tx) => tx.value('select app.task_from_work_order($1::uuid)', [id])) };
  });
  route('POST', '/admin/work/:id/quote', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'work'); const message = v.str(ctx.body.message, 'message', 20, 4000);
    const days = v.optInt(ctx.body.valid_days, 'valid_days', 1, 60) || 14;
    return { quote_id: await asUser(ctx, (tx) => tx.value('select app.quote_work_order($1::uuid, $2::text, $3::int)', [id, message, days])) };
  });
  route('POST', '/admin/work/:id/withdraw-quote', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'work');
    await asUser(ctx, (tx) => tx.value('select app.withdraw_work_quote($1::uuid)', [id]));
    return { ok: true };
  });
  route('POST', '/admin/work/:id/refunds', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'work'); const cents = v.int(ctx.body.amount_cents, 'amount_cents', 1, 100_000_000);
    const ref = v.str(ctx.body.reference, 'reference', 4, 80); const note = v.optStr(ctx.body.note, 'note', 500) || '';
    await asUser(ctx, (tx) => tx.value('select app.record_work_refund($1::uuid, $2::int, $3::text, $4::text)', [id, cents, ref, note]));
    return { ok: true };
  });
  route('POST', '/admin/work/items/:id/cancel', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'item'); const reason = v.str(ctx.body.reason, 'reason', 10, 1000);
    await asUser(ctx, (tx) => tx.value('select app.cancel_work_item($1::uuid, $2::text)', [id, reason]));
    return { ok: true };
  });
  route('POST', '/admin/work/deliveries/:id/revision', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'delivery'); const action = v.oneOf(ctx.body.action, 'action', ['send_back', 'rule']);
    const note = v.optStr(ctx.body.note, 'note', 4000) || '';
    await asUser(ctx, (tx) => tx.value('select app.handle_work_revision($1::uuid, $2::text, $3::text)', [id, action, note]));
    return { ok: true };
  });

  // ===== PayPal webhook: nothing is recorded unless PayPal verifies the signature =====
  route('POST', '/paypal/webhook', 'public', async (ctx) => {
    if (!paypal || !paypal.webhookConfigured) throw new HttpError(503, 'webhook not configured');
    let event; try { event = JSON.parse(ctx.rawBody); } catch { throw bad('invalid JSON'); }
    if (!event || typeof event.event_type !== 'string') throw bad('not a PayPal event');
    const ok = await paypal.verifyWebhook(ctx.headers, ctx.rawBody);
    if (!ok) throw bad('signature verification failed');
    const res = event.resource || {};
    if (event.event_type === 'PAYMENT.CAPTURE.COMPLETED') {
      const cap = readCapture(res);
      if (!cap || !cap.id || cap.status !== 'COMPLETED') return { received: true, recorded: false };
      const raw = { source: 'webhook', event_id: event.id, capture: cap };
      if (cap.invoice_id) {
        try { await recordPayment(cap.invoice_id, cap, raw); return { received: true, recorded: 'invoice' }; }
        catch (e) { if (e.code !== 'P0001') throw e; log.warn && log.warn('payment not matched to invoice:', e.message); }
      }
      const payer = (res.payer && res.payer.email_address) || null;
      await db.asService((tx) => tx.value('select app.record_unmatched_payment($1::text, $2::bigint, $3::text, $4::text, $5::jsonb)',
        [cap.id, cap.amount_cents, cap.currency, payer, J(raw)]));
      return { received: true, recorded: 'unmatched' };
    }
    if (event.event_type === 'PAYMENT.CAPTURE.REFUNDED') {
      const up = (res.links || []).find((l) => l && l.rel === 'up' && /\/captures\/[A-Z0-9-]+$/.test(String(l.href || '')));
      if (!up || !res.amount) return { received: true, recorded: false };
      const captureId = String(up.href).split('/').pop();
      const out = await db.asService((tx) => tx.value('select app.record_verified_refund($1::text, $2::text, $3::bigint, $4::text)',
        [captureId, String(res.id || ''), toCents(res.amount.value), String(res.amount.currency_code || '')]));
      return { received: true, recorded: out };
    }
    return { received: true, recorded: false };
  });

  // ---------- dispatch ----------
  function mapError(e) {
    if (e && e.expose) return { status: e.status || 400, body: e.checks ? { error: e.message, checks: e.checks } : { error: e.message } };
    if (e && e.code === 'P0001') {
      const m = e.message;
      if (/^check limit: /.test(m)) return { status: 429, body: { error: m.replace(/^check limit: /, '').replace(/^./, (c) => c.toUpperCase()) } };
      const status = /not found/i.test(m) ? 404 : /administrator|Lead of Cupel|owner can|evaluator|not permitted|not a member|project pod can|members of the owning|owning organisation can/i.test(m) ? 403 : 400;
      return { status, body: { error: m } };
    }
    const known = { '23505': [409, 'that already exists'], '23514': [400, 'a value is outside the allowed range'], '23503': [400, 'a referenced record does not exist'],
      '22P02': [400, 'a value has the wrong format'], '22001': [400, 'a value is too long'], '23502': [400, 'a required value is missing'], '42501': [403, 'not permitted'],
      '22007': [400, 'a date has the wrong format'], '22008': [400, 'a date is out of range'] };
    if (e && known[e.code]) return { status: known[e.code][0], body: { error: known[e.code][1] } };
    if (e && e.paypal) { log.error && log.error('paypal error', e.message, JSON.stringify(e.paypal).slice(0, 500)); return { status: 502, body: { error: 'PayPal could not complete the request. Try again or contact Cupel.' } }; }
    log.error && log.error('api error', e && e.stack ? e.stack : e);
    return { status: 500, body: { error: 'something went wrong on the server' } };
  }

  // 2.10: the control panel, the activity log, screening, the idea check and the Overview's data
  accountRoutes({ route, asUser, svc, v, bad, J, mailer, identity, site, signature: config.mailSignature || null, forget, log });

  // The Test with AI run, called only from the background function (it can take minutes). It never throws: a failure is
  // recorded on the test, so the platform does not retry and pay for the attempt twice.
  async function runAiTest(user, testId) {
    try {
      if (!ai || !ai.configured || !user || typeof user.sub !== 'string' || !UUID.test(user.sub) || !UUID.test(String(testId || ''))) return { ok: false };
      const admin = await db.asUser(user.sub.toLowerCase(), (tx) => tx.value('select app.is_admin()'));
      if (!admin) return { ok: false };
      const inp = await db.asService((tx) => tx.value('select app.begin_ai_test($1::uuid)', [testId]), user.sub.toLowerCase());
      if (!inp) return { ok: false };
      const finish = (status, solver, grader, attempt, reading, decision, score, error) => db.asService((tx) => tx.value(
        'select app.finish_ai_test($1::uuid, $2::text, $3::text, $4::text, $5::jsonb, $6::jsonb, $7::text, $8::int, $9::text)',
        [testId, status, solver, grader, attempt === null ? null : J(attempt), reading === null ? null : J(reading), decision, score, error]));
      let att = null;
      try {
        att = await ai.attempt({ task: inp.task });
        const files = att.files.map((f) => ({ path: f.path, text: f.content.slice(0, 24000) }));
        const reading = await ai.firstLook({ task: inp.task, files, skipped: [], manifest: att.files.map((f) => ({ path: f.path, size: f.content.length })), note: att.note || '', solution: inp.solution });
        const d = autoDecision(reading, {}, inp.kind === 'starter' ? 'starter' : 'practice');
        await finish('done', att.model, reading.model, { files: att.files.map((f) => ({ path: f.path, content: f.content.slice(0, 40000) })), note: att.note, stop_reason: att.stop_reason, usage: att.usage },
          reading, d ? d.decision : 'cupel', d && d.decision === 'accepted' ? d.score : null, null);
        return { ok: true, decision: d ? d.decision : 'cupel' };
      } catch (e) {
        log.warn && log.warn('AI test failed:', e && e.message);
        await finish('failed', att ? att.model : ai.testModel || null, null, att ? { files: att.files, note: att.note } : null, null, null, null, String((e && e.message) || 'failed'));
        return { ok: false };
      }
    } catch (e) {
      log.error && log.error('AI test could not be recorded:', e && e.message);
      return { ok: false };
    }
  }

  // 2.9.4: the difficulty test's worker, run by a background function (started by the owner's page and by the 5-minute sweep). Each step of
  // an attempt is short (send a turn, or collect it when it is done), so one run steps every attempt that is due and ends; the grading
  // (Claude against the hidden solution, up to a few minutes) starts only while there is time left. Never throws.
  const usdText = (cents) => '$' + (Math.round(Number(cents) || 0) / 100).toFixed(2);
  async function runDifficulty({ windowMs = 12 * 60_000, max = 40 } = {}) {
    const until = Date.now() + windowMs; let steps = 0;
    if (!difficulty) return { steps };
    try {
      while (steps < max && Date.now() < until - 60_000) {
        const run = await svc('select app.claim_difficulty_run($1::int)', [900]);
        if (!run) break;
        steps++;
        await stepDifficultyRun(run, until);
      }
    } catch (e) { log.error && log.error('difficulty test stopped:', e && e.message); }
    return { steps };
  }
  async function stepDifficultyRun(run, until) {
    const save = (state, next, cost, usage, error) => svc('select app.save_difficulty_step($1::uuid, $2::jsonb, $3::int, $4::int, $5::jsonb, $6::text)',
      [run.id, state === null ? null : J(state), next, cost || 0, usage ? J(usage) : null, error || null]);
    const finish = (outcome, { attempt = null, reading = null, hits = null, flags = [], cost = 0, usage = null, error = null } = {}) => svc(
      'select app.finish_difficulty_run($1::uuid, $2::text, $3::jsonb, $4::jsonb, $5::jsonb, $6::text[], $7::int, $8::jsonb, $9::text)',
      [run.id, outcome, attempt === null ? null : J(attempt), reading === null ? null : J(reading), hits === null ? null : J(hits), flags, cost || 0, usage ? J(usage) : null, error]);
    const msg = (e) => String((e && e.message) || 'failed').slice(0, 300);
    const st = run.state || {};
    try {
      if (st.phase === 'grade') {
        if (!run.test_running) return await finish('skipped', { attempt: st.attempt || null, usage: run.usage });   // another attempt already decided the test
        return await gradeDifficultyRun(run, st.attempt, until, save, finish);
      }
      if (!run.test_running && st.phase !== 'poll') return await finish('skipped', { usage: run.usage });   // the test ended: nothing in flight to collect
      // 2.9.5: an attempt has a hard cap. One that reached it without handing in work did not solve the task within its budget: no answer.
      const cap = Number(run.cap_cents) || 0; const spent = Number(run.cost_cents) || 0;
      const overCap = (c) => cap > 0 && c >= cap;
      const capped = (cost, usage) => finish('no_answer', { flags: ['no_answer', 'attempt_budget'], cost, usage,
        error: 'No work handed in: it used its ' + usdText(cap) + ' attempt budget (' + usdText(spent + (cost || 0)) + ') without finishing' });
      if (st.phase !== 'poll') {
        if (run.status === 'working' && overCap(spent)) return await capped(0, run.usage);
        // the budget already keeps aside all this attempt may still spend (its cap less what it spent): below zero, something else overspent
        const left = await svc('select app.difficulty_left_cents()');
        if (left < 0) return await finish('error', { usage: run.usage, error: run.status === 'waiting' ? 'not enough of this month\'s difficulty budget is left to start this attempt (' + usdText(cap) + ' needed)' : 'this month\'s difficulty budget ran out' });
      }
      let out;
      try { out = await difficulty.step(run); }
      catch (e) {
        if (e && e.permanent) return await finish('error', { cost: e.cost || 0, usage: run.usage, error: msg(e) });
        return await save(e && e.state ? e.state : null, 300, (e && e.cost) || 0, null, msg(e));
      }
      if (!out.result && out.state && out.state.phase === 'submit' && overCap(spent + (out.cost_cents || 0)) && run.test_running) return await capped(out.cost_cents, out.usage);
      if (!out.result) return await save(out.state, out.next_seconds, out.cost_cents, out.usage, null);
      if (!run.test_running) return await finish('skipped', { cost: out.cost_cents, usage: out.usage });
      const r = out.result;
      if (r.kind === 'refused') return await finish('error', { cost: out.cost_cents, usage: out.usage, error: r.reason + ': check that the task is safe and clearly worded' });
      if (r.kind === 'no_answer') return await finish('no_answer', { flags: ['no_answer'], cost: out.cost_cents, usage: out.usage, error: 'No work handed in: ' + r.reason });
      // keep the work before grading it, so a failed grading never sends the attempt again
      const keep = { ...out.state, phase: 'grade', attempt: r.attempt };
      await save(keep, 0, out.cost_cents, out.usage, null);
      return await gradeDifficultyRun({ ...run, usage: out.usage, state: keep }, r.attempt, until, save, finish);
    } catch (e) {
      log.warn && log.warn('difficulty step failed:', msg(e));
      try { await save(null, 300, 0, null, msg(e)); } catch { /* the lease runs out and the step is tried again */ }
    }
  }
  async function gradeDifficultyRun(run, attempt, until, save, finish) {
    if (Date.now() > until - 6 * 60_000) return save(null, 120, 0, null, null);   // not enough time left here: a later run grades it
    if (!ai || !ai.configured) return finish('error', { attempt, usage: run.usage, error: 'Claude cannot grade: ANTHROPIC_API_KEY is not set' });
    const solution = await svc('select app.task_solution_for_review($1::uuid)', [run.task.id]);
    if (!solution) return finish('error', { attempt, usage: run.usage, error: 'the hidden solution was removed: the work cannot be graded' });
    const files = (attempt.files || []).map((f) => ({ path: f.path, text: String(f.content).slice(0, 24000) }));
    let reading;
    try {
      reading = await ai.firstLook({ task: run.task, files, skipped: [], manifest: (attempt.files || []).map((f) => ({ path: f.path, size: String(f.content).length })),
        note: attempt.note || '', solution, strong: true }, { use: 'claude', backup: null });
    } catch (e) { return save(null, 300, 0, null, 'the grading failed: ' + String((e && e.message) || 'failed').slice(0, 200)); }
    const cost = costCents(reading.model, reading.usage);
    const hits = keyHits(attempt, solution.key_values);
    let outcome = attemptOutcome(reading); const flags = [];
    if (attempt.finish === 'text') flags.push('text_answer');
    if (outcome === 'failed' && hits.total > 0 && hits.found / hits.total >= 0.8) { outcome = 'unclear'; flags.push('most_answers_present'); }
    if (outcome === 'solved' && hits.total >= 3 && hits.found / hits.total < 0.34) flags.push('few_answers_present');
    const stored = { files: (attempt.files || []).map((f) => ({ path: f.path, content: String(f.content).slice(0, 40000) })), note: attempt.note || '', finish: attempt.finish || null };
    return finish(outcome, { attempt: stored, reading, hits, flags, cost, usage: run.usage });
  }

  // 2.8: automatic nudges, run by the 5-minute sweep: the "next step" email to people who signed up and have not started (see
  // app.nudges_due). On only when the owner switched them on and the email service is configured. Never throws.
  async function runNudges({ max = 20 } = {}) {
    if (!mailer || !mailer.configured) return { sent: 0, reason: 'email is not configured' };
    try {
      if (!(await svc('select app.auto_nudge_on()'))) return { sent: 0, reason: 'off' };
      const due = (await svc('select app.nudges_due($1::int)', [max])) || [];
      const codes = [...new Set(due.map((p) => BEST_FIT[p.background]).filter(Boolean))];
      const tpls = codes.length ? (await db.asAnon((tx) => tx.value(`select coalesce(json_object_agg(code, json_build_object('code', code, 'title', title, 'minutes', brief ->> 'minutes')), '{}')
        from app.assessment_templates where active and code = any($1::text[])`, [codes]))) || {} : {};
      let sent = 0; let failed = 0;
      for (const p of due) {
        if (adminEmails.has(String(p.email || '').toLowerCase())) continue;
        const url = unsubscribeUrl(p.user_id);
        const m = nudgeEmail({ person: p, template: tpls[BEST_FIT[p.background]] || null, round: p.round, site, signature: config.mailSignature || 'Peter\nCupel', unsubscribeUrl: url });
        try {
          const r = await mailer.send({ to: p.email, subject: m.subject, text: m.text, listUnsubscribe: unsubscribeApi(p.user_id) });
          await svc('select app.record_email($1::uuid, null, $2::text, $3::text, true, $4::text, $5::text, null)', [p.user_id, m.subject, 'next_step', 'sent', r.id]); sent++;
        } catch (e) {
          await svc('select app.record_email($1::uuid, null, $2::text, $3::text, true, $4::text, null, $5::text)', [p.user_id, m.subject, 'next_step', 'failed', String((e && e.message) || 'failed').slice(0, 300)]); failed++;
          if (/ 40[13] /.test(String(e && e.message))) break;   // the key is wrong: stop, the owner sees the failure on the desk
        }
      }
      return { sent, failed };
    } catch (e) { log.error && log.error('nudges stopped:', e && e.message); return { sent: 0, reason: String((e && e.message) || 'failed') }; }
  }

  return {
    runAiTest,
    runDifficulty,
    runReviewQueue,
    runFrontierQueue,
    runIntakeQueue,
    runSecureQueue,
    runIdeaQueue: (o) => runIdeas({ svc, reviewer: ideaReviewer, log, J }, o),
    runNudges,
    runTaskChecks,
    checkKick,
    routes: () => routes.map((r) => `${r.method} ${r.re.source}`),
    async handle({ method, path, query = {}, headers = {}, rawBody = '', user = null, live = false }) {
      try {
        const [rawPath, qs] = String(path || '').split('?');
        if (qs) query = { ...Object.fromEntries(new URLSearchParams(qs)), ...(query || {}) };
        const p = ('/' + rawPath.replace(/^\/+/, '')).replace(/\/+$/, '') || '/';
        let match = null; let allowed = false;
        for (const r of routes) {
          const m = r.re.exec(p); if (!m) continue; allowed = true;
          if (r.method === method) { match = { r, params: m.groups || {} }; break; }
        }
        if (!match) return allowed ? { status: 405, body: { error: 'method not allowed' } } : { status: 404, body: { error: 'no such endpoint' } };
        if (rawBody && rawBody.length > match.r.maxBody) return { status: 413, body: { error: 'request too large' } };

        let who = null;
        if (user && typeof user.sub === 'string' && UUID.test(user.sub) && typeof user.email === 'string' && user.email.includes('@')) {
          who = { sub: user.sub.toLowerCase(), email: user.email.toLowerCase(), name: String((user.user_metadata && user.user_metadata.full_name) || '').slice(0, 200) };
        }
        if (match.r.access === 'user' && !who) return { status: 401, body: { error: 'sign in required' } };
        if (who) await ensureProfile(who);
        let g = null;
        if (who && match.r.access === 'user') { g = await gate(who.sub); if (g.status === 'deleted' || ((g.status !== 'active' || g.screening) && !match.r.open)) return refusal(g); }

        let body = {};
        if (method !== 'GET' && rawBody && match.r.method !== 'GET' && p !== '/paypal/webhook' && !(p === '/unsubscribe' && !/^\s*\{/.test(rawBody))) {
          try { body = JSON.parse(rawBody); } catch { return { status: 400, body: { error: 'the request body must be JSON' } }; }
          if (!body || typeof body !== 'object' || Array.isArray(body)) return { status: 400, body: { error: 'the request body must be a JSON object' } };
        }
        const lower = {}; for (const [k, val] of Object.entries(headers || {})) lower[k.toLowerCase()] = val;
        const out = await match.r.handler({ user: who, body, query: query || {}, params: match.params, headers: lower, rawBody, gate: g, live });
        return { status: 200, body: out === undefined ? { ok: true } : out };
      } catch (e) {
        return mapError(e);
      }
    },
  };
}
