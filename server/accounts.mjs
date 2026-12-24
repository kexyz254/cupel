// Cupel 2.10: the owner's control panel and what goes with it: one page per person (suspend, reactivate, delete, write to them), the activity
// log, the screening questions, the idea check and the Overview's data. The rules live in the database (db/migrations/0053 to 0056); these
// routes check the shape of what is sent, and do the two things only the server can: send the email, and end a deleted person's sign-in.
import { accountEmail } from './mail.mjs';
import { IDEA_FIELDS } from './idea-review.mjs';

export function accountRoutes({ route, asUser, svc, v, bad, J, mailer, identity, site, signature, forget, log }) {
  const mailOn = () => Boolean(mailer && mailer.configured);
  // tell the person what happened to their account. A notice about the account itself, so it goes out whatever they chose about other emails.
  async function tell(kind, userId, by, who, extra, live) {
    if (!who || !who.email) return { emailed: false, email_note: 'this person has no email address' };
    if (!live) return { emailed: false, email_note: 'emails are not sent from a preview' };
    if (!mailOn()) return { emailed: false, email_note: 'the email service is not connected' };
    const m = accountEmail(kind, { name: who.full_name, site, signature, ...extra });
    let out; let status = 'sent'; let id = null; let err = null;
    try { const r = await mailer.send({ to: who.email, subject: m.subject, text: m.text }); id = r.id; out = { emailed: true }; }
    catch (e) { status = 'failed'; err = String((e && e.message) || 'failed').slice(0, 300); out = { emailed: false, email_note: err }; }
    if (kind !== 'deleted') { try { await svc('select app.record_email($1::uuid, $2::uuid, $3::text, $4::text, false, $5::text, $6::text, $7::text)', [userId, by, m.subject, 'custom', status, id, err]); } catch (e) { log.error && log.error('email not recorded:', e && e.message); } }
    return out;
  }

  // ---------- people ----------
  route('GET', '/admin/people/:id', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'person');
    return { ...(await asUser(ctx, (tx) => tx.value('select app.admin_person($1::uuid)', [id]))), email_ready: mailOn() };
  });
  route('POST', '/admin/people/:id/suspend', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'person'); const reason = v.str(ctx.body.reason, 'the reason', 10, 1000); const notify = ctx.body.notify === undefined ? true : v.bool(ctx.body.notify, 'notify');
    const who = await asUser(ctx, (tx) => tx.value('select app.suspend_account($1::uuid, $2::text)', [id, reason]));
    forget(id);
    return { ok: true, ...(notify ? await tell('suspended', id, ctx.user.sub, who, { reason }, ctx.live) : { emailed: false }) };
  });
  route('POST', '/admin/people/:id/reactivate', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'person'); const note = v.optStr(ctx.body.note, 'the note', 1000) || ''; const notify = ctx.body.notify === undefined ? true : v.bool(ctx.body.notify, 'notify');
    const who = await asUser(ctx, (tx) => tx.value('select app.reactivate_account($1::uuid, $2::text)', [id, note]));
    forget(id);
    return { ok: true, ...(notify ? await tell('reactivated', id, ctx.user.sub, who, { note }, ctx.live) : { emailed: false }) };
  });
  // closed for good: typed DELETE, a reason, and (when Cupel owes money) the owner's word that it is settled elsewhere
  route('POST', '/admin/people/:id/delete', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'person'); const reason = v.str(ctx.body.reason, 'the reason', 10, 1000);
    if (ctx.body.confirm !== 'DELETE') throw bad('type DELETE to confirm');
    const notify = ctx.body.notify === undefined ? true : v.bool(ctx.body.notify, 'notify'); const settled = ctx.body.settled === undefined ? false : v.bool(ctx.body.settled, 'settled');
    const who = await asUser(ctx, (tx) => tx.value('select app.delete_account($1::uuid, $2::text, $3::boolean)', [id, reason, settled]));
    forget(id);
    const mail = notify ? await tell('deleted', id, ctx.user.sub, who, { reason }, ctx.live) : { emailed: false };
    let signin = false; let signin_note = null;
    if (!ctx.live) signin_note = 'sign-ins are not removed from a preview';
    else if (!identity) signin_note = 'remove the sign-in by hand in Netlify, Identity';
    else { try { await identity.deleteUser(id); signin = true; } catch (e) { signin_note = 'the sign-in could not be removed (' + String((e && e.message) || 'failed').slice(0, 160) + '): remove it by hand in Netlify, Identity'; log.error && log.error('identity user not removed:', e && e.message); } }
    return { ok: true, tasks_withdrawn: who.tasks_withdrawn, work_released: who.work_released, passports_ended: who.passports_ended, signin_removed: signin, signin_note, ...mail };
  });
  route('POST', '/admin/people/:id/support', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'person'); const body = v.str(ctx.body.body, 'the message', 1, 2000);
    return asUser(ctx, (tx) => tx.value('select app.support_write_to($1::uuid, $2::text)', [id, body]));
  });

  // ---------- the activity log ----------
  const AREAS = ['people', 'intake', 'work', 'assessments', 'business', 'money', 'messages', 'settings', 'agents', 'other'];
  route('GET', '/admin/activity', 'user', async (ctx) => {
    const q = ctx.query || {}; const p = { limit: v.optInt(q.limit, 'limit', 1, 200) || 50 };
    if (q.person) p.person = v.uuid(q.person, 'person');
    if (q.area) p.area = v.oneOf(q.area, 'area', AREAS);
    if (q.q) p.q = v.str(q.q, 'the words', 1, 100);
    for (const k of ['from', 'to']) if (q[k]) p[k] = v.optTimestamp(q[k], k);
    if (q.before) p.before = v.int(q.before, 'before', 1, Number.MAX_SAFE_INTEGER);
    return asUser(ctx, (tx) => tx.value('select app.admin_activity($1::jsonb)', [J(p)]));
  });

  // ---------- screening ----------
  route('GET', '/screening', 'user', async (ctx) => asUser(ctx, (tx) => tx.value('select app.my_screening()')), { open: true });
  route('POST', '/screening', 'user', async (ctx) => {
    const a = v.obj(ctx.body.answers, 'the answers', 30_000);
    const out = await asUser(ctx, (tx) => tx.value('select app.submit_screening($1::jsonb)', [J(a)]));
    forget(ctx.user.sub);
    return out;
  }, { open: true });
  route('GET', '/admin/screening', 'user', async (ctx) => asUser(ctx, (tx) => tx.value('select app.admin_screening()')));
  route('PATCH', '/admin/screening', 'user', async (ctx) => asUser(ctx, (tx) => tx.value('select app.set_screening($1::boolean)', [v.bool(ctx.body.on, 'on')])));
  const question = (b) => J({ kind: b.kind, label: b.label, help: b.help, options: v.strArr(b.options, 'the choices', 20, 200), required: b.required === undefined ? true : v.bool(b.required, 'required'), audience: b.audience, active: b.active === undefined ? true : v.bool(b.active, 'active') });
  route('POST', '/admin/screening/questions', 'user', async (ctx) => asUser(ctx, (tx) => tx.value('select app.save_screening_question(null, $1::jsonb)', [question(ctx.body)])));
  route('PUT', '/admin/screening/questions/:id', 'user', async (ctx) => { const id = v.uuid(ctx.params.id, 'question'); return asUser(ctx, (tx) => tx.value('select app.save_screening_question($1::uuid, $2::jsonb)', [id, question(ctx.body)])); });
  route('POST', '/admin/screening/questions/:id/remove', 'user', async (ctx) => { const id = v.uuid(ctx.params.id, 'question'); return asUser(ctx, (tx) => tx.value('select app.remove_screening_question($1::uuid)', [id])); });
  route('POST', '/admin/screening/questions/:id/move', 'user', async (ctx) => { const id = v.uuid(ctx.params.id, 'question'); return asUser(ctx, (tx) => tx.value('select app.move_screening_question($1::uuid, $2::boolean)', [id, v.bool(ctx.body.up, 'up')])); });
  route('POST', '/admin/screening/answers/:id/read', 'user', async (ctx) => { const id = v.uuid(ctx.params.id, 'person'); return asUser(ctx, (tx) => tx.value('select app.read_screening($1::uuid)', [id])); });

  // ---------- the idea check ----------
  route('GET', '/ideas', 'user', async (ctx) => asUser(ctx, (tx) => tx.value('select app.my_ideas()')));
  route('POST', '/ideas', 'user', async (ctx) => {
    const b = ctx.body; const lane = v.oneOf(b.lane, 'the kind of task', ['science', 'secure']); const f = v.obj(b.fields, 'the idea', 12_000);
    const fields = {}; for (const [k, [min, max, name]] of Object.entries(IDEA_FIELDS[lane])) fields[k] = v.str(f[k], name, min, max);
    const id = b.id === undefined || b.id === null ? null : v.uuid(b.id, 'idea');
    return asUser(ctx, (tx) => tx.value('select app.submit_idea($1::uuid, $2::text, $3::text, $4::jsonb)', [id, lane, v.str(b.title, 'the title', 5, 160), J(fields)]));
  });
  route('POST', '/ideas/seen', 'user', async (ctx) => { const lane = v.oneOf(ctx.body.lane, 'the kind of task', ['science', 'secure']); await asUser(ctx, (tx) => tx.value('select app.ideas_seen($1::text)', [lane])); return { ok: true }; });
  route('POST', '/ideas/:id/withdraw', 'user', async (ctx) => { const id = v.uuid(ctx.params.id, 'idea'); await asUser(ctx, (tx) => tx.value('select app.withdraw_idea($1::uuid)', [id])); return { ok: true }; });
  route('GET', '/admin/ideas', 'user', async (ctx) => asUser(ctx, (tx) => tx.value('select app.admin_ideas()')));
  route('PATCH', '/admin/ideas', 'user', async (ctx) => {
    const b = ctx.body; const p = {};
    for (const k of ['on', 'ai_on']) if (b[k] !== undefined) p[k] = v.bool(b[k], k);
    if (b.ai_cap_cents !== undefined) p.ai_cap_cents = v.int(b.ai_cap_cents, 'the monthly cap', 0, 100000);
    if (b.waiting_max !== undefined) p.waiting_max = v.int(b.waiting_max, 'the ideas waiting per expert', 1, 20);
    return asUser(ctx, (tx) => tx.value('select app.set_idea_settings($1::jsonb)', [J(p)]));
  });
  route('POST', '/admin/ideas/:id/decide', 'user', async (ctx) => {
    const id = v.uuid(ctx.params.id, 'idea'); const d = v.oneOf(ctx.body.decision, 'the answer', ['go', 'change', 'no']);
    return asUser(ctx, (tx) => tx.value('select app.decide_idea($1::uuid, $2::text, $3::text)', [id, d, v.optStr(ctx.body.note, 'the note', 2000)]));
  });
  route('POST', '/admin/ideas/:id/ai-rerun', 'user', async (ctx) => { const id = v.uuid(ctx.params.id, 'idea'); return asUser(ctx, (tx) => tx.value('select app.rerun_idea_ai($1::uuid)', [id])); });

  // ---------- the Overview ----------
  route('GET', '/home', 'user', async (ctx) => asUser(ctx, async (tx) => ({ me: await tx.value('select app.my_home()'), admin: (await tx.value('select app.is_admin()')) ? await tx.value('select app.admin_home()') : null })));
}

// the idea queue, run by its background function: DeepSeek reads one waiting idea at a time
export async function runIdeas({ svc, reviewer, log, J }, { max = 8, windowMs = 6 * 60_000 } = {}) {
  const started = Date.now(); const done = [];
  if (!reviewer || !reviewer.configured) return { ok: false, reason: 'DeepSeek is not connected (DEEPSEEK_API_KEY)', done };
  while (done.length < max && Date.now() - started < windowMs) {
    let job; try { job = await svc('select app.next_idea_ai_job()'); } catch (e) { log.error && log.error('idea queue:', e && e.message); break; }
    if (!job) break;
    if (job.wait) { done.push({ wait: job.wait }); break; }
    const i = job.idea;
    try {
      const { review, run } = await reviewer.review(job);
      done.push({ idea: i.code, verdict: review.verdict, applied: await svc('select app.record_idea_ai($1::uuid, $2::int, $3::jsonb, $4::jsonb)', [i.id, i.version, J(review), J(run)]) });
    } catch (e) {
      const why = String((e && e.message) || 'failed').slice(0, 380);
      log.error && log.error('idea ' + i.code + ' reading failed: ' + why);   // never the idea's text
      try { await svc('select app.idea_ai_failed($1::uuid, $2::int, $3::jsonb)', [i.id, i.version, J({ ...(e && e.run ? e.run : {}), model: (e && e.run && e.run.model) || reviewer.model, error: why })]); } catch (e2) { log.error && log.error('idea failure not recorded:', e2 && e2.message); }
      done.push({ idea: i.code, error: why });
      if (/ 40[13]/.test(why)) break;
    }
  }
  return { ok: true, done };
}
